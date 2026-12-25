#!/usr/bin/env python3
"""
Hermetic, strictly opaque-box Playwright + HTTP test harness for Chốt Tiền HNI23.
- Resolves HNI23_WEB_DIR (or newest web_V<major>.<minor> under the repository root).
- Serves static PWA files on 127.0.0.1:0 with ThreadingHTTPServer.
- Provides stateful /__mock_rtdb__/<ns>/ Auth + RTDB broker enforcing firebase.rules.json constraints.
- Fulfills https://www.gstatic.com/firebasejs/** via ctx.route (never bypassing ensureFirebaseSDKLoaded).
- Enforces hermetic network isolation, per-test BrowserContext/namespace/download isolation,
  custom .hni-dlg-bd async dialog helpers, and zero-pageerror assertions.
"""

from __future__ import annotations

import base64
import contextlib
import copy
from datetime import datetime as _dt_mod, timezone as _tz_mod
import functools
import hashlib
import http.server
import io
import json
import mimetypes
import os
import re
import socketserver
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
import zipfile
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable
from xml.sax.saxutils import escape as xml_escape

from playwright.sync_api import Browser, BrowserContext, Page, Route, sync_playwright

CPY_ROOT = Path(__file__).resolve().parent.parent.parent
FIXTURES_DIR = CPY_ROOT / "tests" / "fixtures"
BASELINE_DIR = FIXTURES_DIR / "baseline"
EDGE_DIR = FIXTURES_DIR / "edge"
GOLDEN_PATH = FIXTURES_DIR / "golden" / "golden_expected.json"
UPLOAD_DIR = Path("/home/antigravity/upload")
CHROME_PATH = "/usr/bin/google-chrome" if Path("/usr/bin/google-chrome").is_file() else None
_UNSET = object()

# Các kịch bản E2E được viết với "hôm nay" là 06/12/2026 10:00 (VD: Nhân viên chỉ sửa được hôm nay, trước 23h).
# Cố định đồng hồ ảo (trình duyệt + mock RTDB) về mốc này để test không phụ thuộc ngày chạy thật.
# Đặt HNI23_E2E_NOW="real" để dùng đồng hồ thật.
_E2E_NOW_RAW = os.environ.get("HNI23_E2E_NOW", "2026-12-06T10:00:00+07:00").strip()
if _E2E_NOW_RAW.lower() == "real":
    E2E_CLOCK_OFFSET_MS = 0
else:
    from datetime import datetime as _dt

    E2E_CLOCK_OFFSET_MS = int(_dt.fromisoformat(_E2E_NOW_RAW).timestamp() * 1000) - int(time.time() * 1000)


def _staff_day_writable(mk: str, dk: str, now_ms: int) -> bool:
    """V19.0: như Rules thật — NV chỉ ghi ngày HÔM NAY theo giờ Việt Nam (now + 7h), trước 23h."""
    from datetime import datetime as _dtx, timedelta as _td, timezone as _tz
    vn_now = _dtx.fromtimestamp(now_ms / 1000, _tz.utc) + _td(hours=7)
    if vn_now.hour >= 23:
        return False
    d = vn_now.date()
    return mk == f"{d.year}-{d.month:02d}" and dk == str(d.day)


def e2e_now_ms() -> int:
    """Thời điểm hiện tại (ms) theo đồng hồ ảo của bộ E2E."""
    return int(time.time() * 1000) + E2E_CLOCK_OFFSET_MS


def resolve_web_dir() -> Path:
    env_dir = os.environ.get("HNI23_WEB_DIR", "").strip()
    if env_dir:
        p = Path(env_dir).resolve()
        if not p.is_dir() or not (p / "index.html").is_file():
            raise FileNotFoundError(f"Invalid HNI23_WEB_DIR: {p}")
        return p
    candidates: list[tuple[tuple[int, int], Path]] = []
    for entry in CPY_ROOT.iterdir():
        if entry.is_dir():
            m = re.match(r"^web_V(\d+)\.(\d+)$", entry.name)
            if m and (entry / "index.html").is_file():
                candidates.append(((int(m.group(1)), int(m.group(2))), entry))
    if not candidates:
        raise FileNotFoundError(f"No built web_V* directory found under {CPY_ROOT}")
    candidates.sort(key=lambda x: x[0], reverse=True)
    best = candidates[0][1]
    for req in ("index.html", "sw.js", "manifest.webmanifest", "toroi.b64"):
        if not (best / req).is_file():
            raise FileNotFoundError(f"Missing required PWA asset {best / req}")
    return best


def load_golden() -> dict[str, Any]:
    return json.loads(GOLDEN_PATH.read_text(encoding="utf-8"))


# ==================== MOCK FIREBASE RTDB & AUTH BROKER ====================

def _split_path(path: str) -> list[str]:
    return [seg for seg in str(path or "").strip("/").split("/") if seg]


def _get_at(tree: Any, parts: list[str]) -> Any:
    cur = tree
    for p in parts:
        if not isinstance(cur, dict) or p not in cur:
            return None
        cur = cur[p]
    return copy.deepcopy(cur)


def _set_at(tree: dict[str, Any], parts: list[str], val: Any) -> None:
    if not parts:
        return
    cur = tree
    for p in parts[:-1]:
        if p not in cur or not isinstance(cur[p], dict):
            if val is None:
                return
            cur[p] = {}
        cur = cur[p]
    last = parts[-1]
    if val is None:
        cur.pop(last, None)
    else:
        cur[last] = copy.deepcopy(val)
    # Prune empty dicts upward if deleting (RTDB deletes empty parent objects)
    if val is None:
        for depth in range(len(parts) - 1, 0, -1):
            parent = _get_ref_dict(tree, parts[: depth - 1])
            child_key = parts[depth - 1]
            if isinstance(parent, dict) and isinstance(parent.get(child_key), dict) and len(parent[child_key]) == 0:
                del parent[child_key]
            else:
                break


def _get_ref_dict(tree: dict[str, Any], parts: list[str]) -> Any:
    cur = tree
    for p in parts:
        if not isinstance(cur, dict) or p not in cur:
            return None
        cur = cur[p]
    return cur


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(seg: str) -> bytes:
    pad = "=" * ((4 - len(seg) % 4) % 4)
    return base64.urlsafe_b64decode(seg + pad)


def _is_num(val: Any) -> bool:
    return isinstance(val, (int, float)) and not isinstance(val, bool)


def _iso_utc_from_ms(ms: int) -> str:
    return _dt_mod.fromtimestamp(ms / 1000.0, _tz_mod.utc).isoformat().replace("+00:00", "Z")


def _make_mock_jwt(uid: str, email: str, auth_time_sec: int) -> str:
    sec = max(int(auth_time_sec), 1)
    header = _b64url_encode(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode("utf-8"))
    payload = _b64url_encode(
        json.dumps(
            {
                "iss": "https://securetoken.google.com/chot-tien-hni23",
                "aud": "chot-tien-hni23",
                "auth_time": sec,
                "user_id": uid,
                "sub": uid,
                "iat": sec,
                "exp": sec + 3600,
                "email": email,
                "email_verified": True,
            },
            separators=(",", ":"),
        ).encode("utf-8")
    )
    sig = _b64url_encode(hashlib.sha256(f"{header}.{payload}".encode("ascii")).digest())
    return f"{header}.{payload}.{sig}"


def _parse_mock_auth(
    auth_header: str | None = None,
    mock_uid_header: str | None = None,
    query_auth: str | None = None,
) -> tuple[str | None, int | None, bool]:
    """Parse mock JWT or legacy token into (uid, auth_time_ms, malformed_auth)."""
    token = ""
    raw_hdr = str(auth_header or "").strip()
    if raw_hdr:
        m_b = re.match(r"^Bearer\s+(.+)$", raw_hdr, re.I)
        if not m_b:
            return None, None, True
        token = m_b.group(1).strip()
    elif query_auth is not None and str(query_auth).strip():
        token = str(query_auth).strip()

    if token:
        m_leg = re.match(r"^mock_idtoken_(.+)$", token)
        if m_leg:
            uid = m_leg.group(1).strip() or None
            return uid, None, True
        parts = token.split(".")
        if len(parts) != 3:
            return None, None, True
        try:
            payload = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
        except Exception:
            return None, None, True
        if not isinstance(payload, dict):
            return None, None, True
        uid_val = payload.get("user_id") or payload.get("sub")
        uid = str(uid_val).strip() if isinstance(uid_val, str) and uid_val.strip() else None
        if not uid:
            return None, None, True
        at_raw = payload.get("auth_time")
        if _is_num(at_raw) and at_raw > 0:
            return uid, int(at_raw) * 1000, False
        return uid, None, True

    raw_uid = str(mock_uid_header or "").strip()
    if raw_uid:
        return raw_uid, None, False
    return None, None, False


class MockRTDBNamespace:
    def __init__(self, ns: str) -> None:
        self.ns = ns
        self.lock = threading.RLock()
        self.tree: dict[str, Any] = {"stores": {"HNI23": {}}}
        self.users_by_uid: dict[str, dict[str, str]] = {}
        self.users_by_email: dict[str, str] = {}
        self.rev: int = 1
        self.events: list[tuple[int, str, str, Any]] = []
        self.server_time_offset_ms: int = 0
        self.enforce_rules: bool = True
        self.delay_rules: list[tuple[str, float]] = []
        self.local_api_enabled: bool = False
        self.local_api_snapshot: Any = None
        self.uid_counter: int = 0
        self.disable_client_signup: bool = False
        self.sent_notifications: list[dict[str, Any]] = []
        self.require_app_check: bool = False
        self.valid_app_check_tokens: set[str] | None = None
        self.observed_app_check_headers: list[dict[str, str]] = []
        self.observed_gateway_calls: list[str] = []
        self.resolve_alias_calls: int = 0
        self.resolve_alias_rate_limit: int | None = None
        self.resolve_alias_force_429: bool = False
        self._closed_ev = threading.Event()

    def now_ms(self) -> int:
        return e2e_now_ms() + self.server_time_offset_ms

    def set_now_ms(self, target_ms: int) -> None:
        self.server_time_offset_ms = int(target_ms) - e2e_now_ms()

    def _compute_auth_time_sec(self, uid: str, store_id: str = "HNI23") -> int:
        now_ms = self.now_ms()
        auth_time_sec = int(now_ms // 1000)
        existing_kick = _get_at(self.tree, ["stores", store_id, "kick", uid])
        if _is_num(existing_kick):
            existing_kick_ms = int(existing_kick)
            if 0 < existing_kick_ms <= now_ms and auth_time_sec * 1000 < existing_kick_ms:
                auth_time_sec = (existing_kick_ms + 999) // 1000
        return max(auth_time_sec, 1)

    def mint_auth_payload(self, uid: str, store_id: str = "HNI23") -> dict[str, Any]:
        u = self.users_by_uid[uid]
        auth_time_sec = self._compute_auth_time_sec(uid, store_id=store_id)
        jwt = _make_mock_jwt(u["uid"], u["email"], auth_time_sec)
        return {
            "uid": u["uid"],
            "email": u["email"],
            "idToken": jwt,
            "authTimeSec": auth_time_sec,
            "authTime": _iso_utc_from_ms(auth_time_sec * 1000),
        }

    def _resolve_auth_user(
        self,
        uid: str | None,
        auth_time_ms: int | None = None,
        malformed_auth: bool = False,
    ) -> dict[str, Any] | None:
        if not uid or uid not in self.users_by_uid:
            return None
        info = dict(self.users_by_uid[uid])
        info["auth_time_ms"] = auth_time_ms
        info["malformed_auth"] = malformed_auth
        return info

    def _is_kicked(
        self,
        store_id: str,
        uid: str | None,
        auth_time_ms: int | None,
        malformed_auth: bool = False,
    ) -> bool:
        if not uid:
            return False
        kick_val = _get_at(self.tree, ["stores", store_id, "kick", uid])
        if not _is_num(kick_val) or kick_val <= 0:
            return False
        if malformed_auth or auth_time_ms is None or auth_time_ms <= 0:
            return True
        return int(kick_val) > int(auth_time_ms)

    def _resolve_sv(self, val: Any, now_ms: int) -> Any:
        if isinstance(val, dict):
            if val.get(".sv") == "timestamp":
                return now_ms
            return {k: self._resolve_sv(v, now_ms) for k, v in val.items() if v is not None}
        if isinstance(val, list):
            return [self._resolve_sv(x, now_ms) for x in val]
        return val

    def seed_user(self, email: str, password: str, role: str | None = None, staff_slot: str | None = None, uid: str | None = None, display_name: str = "") -> str:
        with self.lock:
            em = email.strip().lower()
            if em in self.users_by_email:
                u_id = self.users_by_email[em]
            else:
                self.uid_counter += 1
                u_id = uid or f"uid_{self.uid_counter}_{em.split('@')[0]}"
                self.users_by_uid[u_id] = {"uid": u_id, "email": em, "password": password}
                self.users_by_email[em] = u_id
            store = self.tree.setdefault("stores", {}).setdefault("HNI23", {})
            if role:
                store.setdefault("roles", {})[u_id] = role
            if display_name:
                store.setdefault("roleNames", {})[u_id] = display_name
            if staff_slot is not None:
                store.setdefault("staffSlots", {})[u_id] = str(staff_slot)
            self.rev += 1
            return u_id

    def seed_tree(self, path: str, value: Any) -> None:
        with self.lock:
            parts = _split_path(path)
            resolved = self._resolve_sv(copy.deepcopy(value), self.now_ms())
            old_val = _get_at(self.tree, parts)
            _set_at(self.tree, parts, resolved)
            self._record_change(parts, old_val, resolved)

    def get_tree(self, path: str = "") -> Any:
        with self.lock:
            parts = _split_path(path)
            if not parts:
                return copy.deepcopy(self.tree)
            return _get_at(self.tree, parts)

    def set_delay(self, path_substr: str, delay_sec: float) -> None:
        with self.lock:
            self.delay_rules = [(s, d) for (s, d) in self.delay_rules if s != path_substr]
            if delay_sec > 0:
                self.delay_rules.append((path_substr, float(delay_sec)))

    def _maybe_delay(self, path: str) -> None:
        delays: list[float] = []
        with self.lock:
            for substr, sec in self.delay_rules:
                if substr in path:
                    delays.append(sec)
        for sec in delays:
            if self._closed_ev.wait(sec):
                break

    def _user_role_raw(self, store_id: str, uid: str | None) -> str:
        if not uid:
            return ""
        v = _get_at(self.tree, ["stores", store_id, "roles", uid])
        return str(v or "").strip()

    def _user_role(self, store_id: str, uid: str | None) -> str:
        r = self._user_role_raw(store_id, uid).lower()
        return r if r in ("region", "manager", "staff") else ""

    def _user_slot(self, store_id: str, uid: str | None) -> str | None:
        if not uid:
            return None
        v = _get_at(self.tree, ["stores", store_id, "staffSlots", uid])
        return None if v is None else str(v).strip()

    def _check_read(self, auth_user: dict[str, Any] | None, parts: list[str]) -> tuple[bool, str]:
        if not self.enforce_rules or not parts:
            return True, ""
        if parts[0] == ".info":
            return True, ""
        if len(parts) < 2 or parts[0] != "stores":
            return False, "PERMISSION_DENIED"
        sid = parts[1]
        uid = auth_user["uid"] if auth_user else None
        role = self._user_role(sid, uid)
        sub = parts[2:]
        if not sub:
            return False, "PERMISSION_DENIED"
        branch = sub[0]
        # V24.5: phiên đã bị "Đăng xuất mọi máy" chỉ còn đọc được nhánh của chính mình trong roles / staffSlots / mustChangePw / kick
        is_kicked = bool(auth_user) and self._is_kicked(
            sid, uid, auth_user.get("auth_time_ms"), bool(auth_user.get("malformed_auth", False))
        )
        if branch == "loginAlias":
            # V23.1: chỉ Admin (region) đọc thẳng; đăng nhập tra khóa qua Gateway
            if role == "region" and not is_kicked:
                return True, ""
            return False, "PERMISSION_DENIED"
        if not uid:
            return False, "PERMISSION_DENIED"
        if branch == "roles":
            if role == "region" and not is_kicked:
                return True, ""
            if len(sub) >= 2 and sub[1] == uid:
                return True, ""
            return False, "PERMISSION_DENIED"
        if branch == "roleNames":
            return (role == "region" and not is_kicked, "PERMISSION_DENIED")
        if branch == "staffSlots":
            if role == "region" and not is_kicked:
                return True, ""
            if len(sub) >= 2 and (sub[1] == uid or (role == "manager" and not is_kicked)):
                return True, ""
            return False, "PERMISSION_DENIED"
        if branch in ("mustChangePw", "kick"):
            return (len(sub) >= 2 and sub[1] == uid, "PERMISSION_DENIED")

        # Tất cả nhánh dữ liệu cửa hàng bắt buộc chưa bị kick (auth_time * 1000 >= kick)
        if is_kicked:
            return False, "PERMISSION_DENIED"

        if branch == "backups":
            return (role == "region", "PERMISSION_DENIED")
        if branch in ("notifySecrets", "notifyQueue", "notifySent"):
            return role in ("manager", "region"), "PERMISSION_DENIED"
        if branch in ("security", "devices", "lastLogin", "lateSubmits", "lateSubmitsDone", "audit", "clientErrors", "conflicts", "history"):
            return (role in ("manager", "region"), "PERMISSION_DENIED")
        if branch in ("securityPublic", "appVersion", "backupIndex"):
            if branch == "backupIndex":
                return (role in ("manager", "region"), "PERMISSION_DENIED")
            return (role in ("manager", "region", "staff"), "PERMISSION_DENIED")
        if branch == "months":
            if role in ("manager", "region"):
                return True, ""
            if role == "staff" and len(sub) >= 3:
                leaf = sub[2]
                if leaf in ("metaStaff", "dayPublic", "dayShared"):
                    return True, ""
                if leaf == "daySlots" and len(sub) >= 4:
                    slot_req = sub[3]
                    my_slot = self._user_slot(sid, uid)
                    if my_slot == "*" or my_slot == slot_req:  # V16.0: chưa gắn cột -> không đọc
                        return True, ""
                if leaf == "dayStaff" and len(sub) >= 5:
                    slot_req = sub[4]
                    my_slot = self._user_slot(sid, uid)
                    if my_slot == "*" or my_slot == slot_req:  # V16.0: chưa gắn cột -> không đọc
                        return True, ""
            return False, "PERMISSION_DENIED"
        return False, "PERMISSION_DENIED"

    def _check_write(self, auth_user: dict[str, Any] | None, parts: list[str], new_val: Any, now_ms: int) -> tuple[bool, str]:
        if not self.enforce_rules:
            return True, ""
        if len(parts) < 3 or parts[0] != "stores":
            return False, "PERMISSION_DENIED"
        if not auth_user:
            return False, "PERMISSION_DENIED"
        sid = parts[1]
        uid = auth_user["uid"]
        email = auth_user["email"]
        is_kicked = self._is_kicked(
            sid,
            uid,
            auth_user.get("auth_time_ms"),
            bool(auth_user.get("malformed_auth", False)),
        )
        sub = parts[2:]
        branch = sub[0]
        role = self._user_role(sid, uid)

        # V16.0 (L1) + M3: người dùng tự ghi khóa tra cứu p_ trỏ về CHÍNH email mình / xóa khóa của mình (enforce !is_kicked)
        if branch == "loginAlias" and len(sub) == 2 and role != "region":
            if is_kicked:
                return False, "PERMISSION_DENIED"
            cur_val = _get_at(self.tree, parts)
            cur_email = cur_val.get("email") if isinstance(cur_val, dict) else None
            if new_val is None:
                return (cur_email == email, "PERMISSION_DENIED")
            if not re.match(r"^p_[0-9a-f]{40}$", sub[1]) or not isinstance(new_val, dict):
                return False, "PERMISSION_DENIED"
            em_val = new_val.get("email")
            if (
                em_val != email
                or not isinstance(em_val, str)
                or len(em_val) > 80
                or not re.match(r"^[a-z0-9._-]+@hni23[.]local$", em_val)
            ):
                return False, "PERMISSION_DENIED"
            if cur_val is not None and cur_email != email:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("at")) or new_val["at"] > now_ms + 5000:
                return False, "PERMISSION_DENIED"
            return True, ""

        if not role:
            return False, "PERMISSION_DENIED"

        # V24.5: chỉ còn việc tự xóa cờ đổi mật khẩu của chính mình là không xét kick
        if is_kicked and not (branch == "mustChangePw" and len(sub) == 2 and sub[1] == uid and new_val is None):
            return False, "PERMISSION_DENIED"

        if branch == "roles" and len(sub) == 2:
            target_uid = sub[1]
            cur_val = _get_at(self.tree, parts)
            if role != "region" or target_uid == uid or cur_val == "region":
                return False, "PERMISSION_DENIED"
            if new_val is not None and new_val not in ("manager", "staff", "off:manager", "off:staff"):
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "roleNames" and len(sub) == 2:
            if role != "region" or sub[1] == uid:
                return False, "PERMISSION_DENIED"
            if new_val is not None and (not isinstance(new_val, str) or len(new_val) > 120):
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "staffSlots" and len(sub) == 2:
            if role != "region":
                return False, "PERMISSION_DENIED"
            if new_val is not None and not (new_val == "*" or (isinstance(new_val, str) and re.match(r"^[0-8]$", new_val))):
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "mustChangePw" and len(sub) == 2:
            if role == "region" or (sub[1] == uid and new_val is None):
                if new_val is not None and new_val is not True:
                    return False, "PERMISSION_DENIED"
                return True, ""
            return False, "PERMISSION_DENIED"
        if branch == "kick" and len(sub) == 2:
            if role != "region" or sub[1] == uid:
                return False, "PERMISSION_DENIED"
            if new_val is not None and (not _is_num(new_val) or new_val > now_ms):
                return False, "PERMISSION_DENIED"
            return True, ""

        if branch == "loginAlias" and len(sub) == 2:
            if role != "region":
                return False, "PERMISSION_DENIED"
            if not re.match(r"^(p_[0-9a-f]{40}|h_[0-9a-f]{32}|[a-z0-9,_-]{3,30})$", sub[1]):
                return False, "PERMISSION_DENIED"
            if new_val is not None:
                if not isinstance(new_val, dict):
                    return False, "PERMISSION_DENIED"
                em_val = new_val.get("email")
                if (
                    not isinstance(em_val, str)
                    or len(em_val) > 80
                    or not re.match(r"^[a-z0-9._-]+@hni23[.]local$", em_val)
                    or not _is_num(new_val.get("at"))
                ):
                    return False, "PERMISSION_DENIED"
                if new_val["at"] > now_ms + 5000:
                    return False, "PERMISSION_DENIED"
            return True, ""
        if branch in ("security", "securityPublic") and len(sub) == 1:
            if role not in ("manager", "region"):
                return False, "PERMISSION_DENIED"
            if new_val is not None:
                if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 100000:
                    return False, "PERMISSION_DENIED"
                if new_val.get("updatedBy") != email:
                    return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "appVersion" and len(sub) == 1:
            if role not in ("manager", "region"):
                return False, "PERMISSION_DENIED"
            if not isinstance(new_val, dict) or not isinstance(new_val.get("version"), str):
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "lastLogin" and len(sub) == 2:
            # V20.1: mỗi TK chỉ ghi lần đăng nhập của chính mình; QL/Admin được xóa
            if new_val is None:
                return (role in ("manager", "region"), "PERMISSION_DENIED")
            if role not in ("manager", "region", "staff") or sub[1] != uid:
                return False, "PERMISSION_DENIED"
            if not isinstance(new_val, dict) or set(new_val.keys()) != {"at", "by"} or new_val.get("by") != email:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("at")) or new_val["at"] > now_ms + 5000:
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "devices" and len(sub) == 2:
            if new_val is None:
                return (role in ("manager", "region"), "PERMISSION_DENIED")
            if not isinstance(new_val, dict) or new_val.get("by") != email:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("at")) or new_val["at"] > now_ms + 5000:
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "lateSubmits" and len(sub) == 2:
            if new_val is None:
                return (role in ("manager", "region"), "PERMISSION_DENIED")
            cur_val = _get_at(self.tree, parts)
            if cur_val is not None or not isinstance(new_val, dict) or new_val.get("by") != email:
                return False, "PERMISSION_DENIED"
            if _get_at(self.tree, ["stores", sid, "lateSubmitsDone", sub[1]]) is not None:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("ts")) or new_val["ts"] > now_ms + 5000:
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "lateSubmitsDone" and len(sub) == 2:
            if role not in ("manager", "region") or not re.match(r"^[a-zA-Z0-9_.:-]{4,120}$", sub[1]):
                return False, "PERMISSION_DENIED"
            if new_val is None:
                return True, ""
            if not isinstance(new_val, dict) or not _is_num(new_val.get("ts")) or new_val["ts"] > now_ms + 5000:
                return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "clientErrors" and len(sub) == 2:
            if new_val is None:
                return (role in ("manager", "region"), "PERMISSION_DENIED")
            cur_val = _get_at(self.tree, parts)
            if role not in ("manager", "region", "staff") or cur_val is not None or not isinstance(new_val, dict) or new_val.get("by") != email:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("ts")) or new_val["ts"] > now_ms + 5000 or not isinstance(new_val.get("msg"), str) or len(new_val["msg"]) > 300:
                return False, "PERMISSION_DENIED"
            return True, ""
        # V18.3: bản xung đột (conflicts/$mk/$id) và lịch sử sửa (history/$mk/$dk/$id): ai có quyền cửa hàng cũng thêm mới
        # (đúng email mình, không ghi đè); chỉ Quản lý / Admin được xóa.
        if (branch == "conflicts" and len(sub) == 3) or (branch == "history" and len(sub) == 4):
            if not re.match(r"^[0-9]{4}-(0[1-9]|1[0-2])$", sub[1]):
                return False, "PERMISSION_DENIED"
            if new_val is None:
                return (role in ("manager", "region"), "PERMISSION_DENIED")
            cur_val = _get_at(self.tree, parts)
            if role not in ("manager", "region", "staff") or cur_val is not None or not isinstance(new_val, dict) or new_val.get("by") != email:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("at")) or new_val["at"] > now_ms + 5000:
                return False, "PERMISSION_DENIED"
            if branch == "conflicts":
                if not re.match(r"^[a-z0-9_]{6,40}$", sub[2]) or new_val.get("kind") not in ("conflict", "backup"):
                    return False, "PERMISSION_DENIED"
                if not re.match(r"^([1-9]|[12][0-9]|3[01])$", str(new_val.get("dk", ""))) or len(str(new_val.get("reason", ""))) > 300:
                    return False, "PERMISSION_DENIED"
            else:
                if not re.match(r"^(ql|nv[1-9])$", str(new_val.get("kind", ""))) or not isinstance(new_val.get("changes"), str) or len(new_val["changes"]) > 20000:
                    return False, "PERMISSION_DENIED"
            return True, ""
        if branch == "audit" and len(sub) == 2:
            cur_val = _get_at(self.tree, parts)
            if cur_val is not None or not isinstance(new_val, dict) or new_val.get("by") != email:
                return False, "PERMISSION_DENIED"
            if not _is_num(new_val.get("ts")) or new_val["ts"] > now_ms:
                return False, "PERMISSION_DENIED"
            act = new_val.get("action")
            if not isinstance(act, str) or len(act) > 80:
                return False, "PERMISSION_DENIED"
            if "detail" in new_val and new_val.get("detail") is not None:
                det = new_val.get("detail")
                if not isinstance(det, str) or len(det) > 500:
                    return False, "PERMISSION_DENIED"
            return True, ""
        if branch in ("backups", "backupIndex") and len(sub) == 2:
            day_k = sub[1]
            if not re.match(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$", day_k):
                return False, "PERMISSION_DENIED"
            if role == "region":
                if new_val is None:
                    return True, ""
                if not isinstance(new_val, dict) or not _is_num(new_val.get("createdAt")) or new_val["createdAt"] > now_ms + 5000:
                    return False, "PERMISSION_DENIED"
                if branch == "backups" and not isinstance(new_val.get("payload"), str):
                    return False, "PERMISSION_DENIED"
                return True, ""
            if role == "manager":
                cur_val = _get_at(self.tree, parts)
                if new_val is None:
                    old_ts = cur_val.get("createdAt") if isinstance(cur_val, dict) else None
                    if _is_num(old_ts) and old_ts < now_ms - 691200000:
                        return True, ""
                    return False, "PERMISSION_DENIED"
                if cur_val is not None or new_val.get("by") != email:
                    return False, "PERMISSION_DENIED"
                if not _is_num(new_val.get("createdAt")) or new_val["createdAt"] > now_ms + 5000:
                    return False, "PERMISSION_DENIED"
                return True, ""
            return False, "PERMISSION_DENIED"
        if branch == "months" and len(sub) >= 3:
            mk = sub[1]
            if not re.match(r"^[0-9]{4}-(0[1-9]|1[0-2])$", mk):
                return False, "PERMISSION_DENIED"
            leaf = sub[2]
            if leaf in ("meta", "metaStaff") and len(sub) == 3:
                if role not in ("manager", "region"):
                    return False, "PERMISSION_DENIED"
                if new_val is not None:
                    if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 100000:
                        return False, "PERMISSION_DENIED"
                    if new_val.get("updatedBy") != email:
                        return False, "PERMISSION_DENIED"
                return True, ""
            if leaf == "days" and len(sub) == 4:
                dk = sub[3]
                if role not in ("manager", "region") or not re.match(r"^([1-9]|[12][0-9]|3[01])$", dk):
                    return False, "PERMISSION_DENIED"
                if new_val is not None:
                    if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 500000:
                        return False, "PERMISSION_DENIED"
                    if new_val.get("updatedBy") != email or not isinstance(new_val.get("locked"), bool) or new_val.get("byStaff") is True:
                        return False, "PERMISSION_DENIED"
                return True, ""
            if leaf == "dayPublic":
                if role not in ("manager", "region"):
                    return False, "PERMISSION_DENIED"
                if len(sub) == 3 and new_val is None:
                    return True, ""
                if len(sub) == 4 and re.match(r"^([1-9]|[12][0-9]|3[01])$", sub[3]):
                    if new_val is not None:
                        if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 490000:
                            return False, "PERMISSION_DENIED"
                        if not _is_num(new_val.get("updatedAt")) or new_val.get("updatedBy") != email or not isinstance(new_val.get("clientId"), str):
                            return False, "PERMISSION_DENIED"
                    return True, ""
                return False, "PERMISSION_DENIED"
            if leaf == "daySlots":
                if role not in ("manager", "region"):
                    return False, "PERMISSION_DENIED"
                if len(sub) in (3, 4) and new_val is None:
                    return True, ""
                if len(sub) == 5 and re.match(r"^[0-8]$", sub[3]) and re.match(r"^([1-9]|[12][0-9]|3[01])$", sub[4]):
                    if new_val is not None:
                        if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 120000:
                            return False, "PERMISSION_DENIED"
                        if not _is_num(new_val.get("updatedAt")) or new_val.get("updatedBy") != email or not isinstance(new_val.get("clientId"), str):
                            return False, "PERMISSION_DENIED"
                    return True, ""
                return False, "PERMISSION_DENIED"
            if leaf == "dayStaff":
                if len(sub) in (3, 4) and new_val is None and role in ("manager", "region"):
                    return True, ""
                if len(sub) == 5 and re.match(r"^([1-9]|[12][0-9]|3[01])$", sub[3]) and re.match(r"^[0-8]$", sub[4]):
                    dk, slot = sub[3], sub[4]
                    if new_val is not None:
                        if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 120000:
                            return False, "PERMISSION_DENIED"
                        if not _is_num(new_val.get("updatedAt")) or new_val["updatedAt"] > now_ms + 5000:
                            return False, "PERMISSION_DENIED"
                        if not isinstance(new_val.get("updatedBy"), str) or not isinstance(new_val.get("clientId"), str):
                            return False, "PERMISSION_DENIED"
                    if role in ("manager", "region"):
                        return True, ""
                    if role == "staff" and new_val is not None and new_val.get("updatedBy") == email:
                        if _get_at(self.tree, ["stores", sid, "months", mk, "days", dk, "locked"]) is True:
                            return False, "PERMISSION_DENIED"
                        if _get_at(self.tree, ["stores", sid, "months", mk, "dayPublic", dk, "locked"]) is True:
                            return False, "PERMISSION_DENIED"
                        if not _staff_day_writable(mk, dk, now_ms):  # V19.0: chỉ hôm nay, trước 23h (giờ VN)
                            return False, "PERMISSION_DENIED"
                        my_slot = self._user_slot(sid, uid)
                        if my_slot == "*" or my_slot == slot:  # V16.0: chưa gắn cột -> không ghi
                            return True, ""
                return False, "PERMISSION_DENIED"
            if leaf == "dayShared":
                if len(sub) == 3 and new_val is None and role in ("manager", "region"):
                    return True, ""
                if len(sub) == 4 and re.match(r"^([1-9]|[12][0-9]|3[01])$", sub[3]):
                    dk = sub[3]
                    if new_val is not None:
                        if not isinstance(new_val, dict) or not isinstance(new_val.get("payload"), str) or len(new_val["payload"]) > 490000:
                            return False, "PERMISSION_DENIED"
                        if not _is_num(new_val.get("updatedAt")) or new_val["updatedAt"] > now_ms + 5000:
                            return False, "PERMISSION_DENIED"
                        if not isinstance(new_val.get("updatedBy"), str) or not isinstance(new_val.get("clientId"), str):
                            return False, "PERMISSION_DENIED"
                    if role in ("manager", "region"):
                        return True, ""
                    if role == "staff" and new_val is not None and new_val.get("updatedBy") == email:
                        if new_val.get("byManager") is True:
                            return False, "PERMISSION_DENIED"
                        if _get_at(self.tree, ["stores", sid, "months", mk, "days", dk, "locked"]) is True:
                            return False, "PERMISSION_DENIED"
                        if _get_at(self.tree, ["stores", sid, "months", mk, "dayPublic", dk, "locked"]) is True:
                            return False, "PERMISSION_DENIED"
                        if not _staff_day_writable(mk, dk, now_ms):  # V19.0: chỉ hôm nay, trước 23h (giờ VN)
                            return False, "PERMISSION_DENIED"
                        return True, ""
                return False, "PERMISSION_DENIED"
        if branch == "notifySecrets":
            if role not in ("manager", "region"):
                return False, "PERMISSION_DENIED"
            if new_val is None:
                return (len(sub) in (1, 2), "PERMISSION_DENIED")
            _allowed_str_keys = {
                "tgBotToken", "tgChatId", "tgLookupIds",
                "zaloBotToken", "zaloChatId", "zaloWebhookUrl", "zaloWebhookSecret",
                "updatedBy",
            }
            if len(sub) == 1:
                if not isinstance(new_val, dict):
                    return False, "PERMISSION_DENIED"
                for k, v in new_val.items():
                    if k == "tgLookupPrivateOnly":
                        if not isinstance(v, bool):
                            return False, "PERMISSION_DENIED"
                    elif k == "updatedAt":
                        if not _is_num(v) or v > now_ms + 5000:
                            return False, "PERMISSION_DENIED"
                    elif k == "zaloMode":
                        if v not in ("oa", "bot"):
                            return False, "PERMISSION_DENIED"
                    elif k in _allowed_str_keys:
                        if not isinstance(v, str) or len(v) > 2000:
                            return False, "PERMISSION_DENIED"
                    else:
                        return False, "PERMISSION_DENIED"
                return True, ""
            if len(sub) == 2:
                ck = sub[1]
                if ck == "tgLookupPrivateOnly":
                    return (isinstance(new_val, bool), "PERMISSION_DENIED")
                if ck == "updatedAt":
                    return (_is_num(new_val) and new_val <= now_ms + 5000, "PERMISSION_DENIED")
                if ck == "zaloMode":
                    return (new_val in ("oa", "bot"), "PERMISSION_DENIED")
                if ck in _allowed_str_keys:
                    return (isinstance(new_val, str) and len(new_val) <= 2000, "PERMISSION_DENIED")
            return False, "PERMISSION_DENIED"
        if branch == "notifySent" and len(sub) == 2 and re.match(r"^[a-zA-Z0-9_.:-]{4,120}$", sub[1]):
            return role in ("manager", "region"), "PERMISSION_DENIED"
        if branch == "notifyQueue" and len(sub) == 2 and re.match(r"^[a-zA-Z0-9_.:-]{4,120}$", sub[1]):
            if role in ("manager", "region"):
                return True, ""
            if role == "staff" and isinstance(new_val, dict):
                cur_val = _get_at(self.tree, parts)
                txt = new_val.get("text")
                ev_t = new_val.get("eventType")
                by_uid = new_val.get("byUid")
                dedupe_k = new_val.get("dedupeKey")
                key_ok = sub[1].startswith("staff_close_") or sub[1].startswith("q_")
                dedupe_ok = ("dedupeKey" not in new_val) or (
                    isinstance(dedupe_k, str) and dedupe_k.startswith("staff_close_")
                )
                if (
                    cur_val is None
                    and key_ok
                    and isinstance(txt, str)
                    and len(txt) <= 4096
                    and ev_t == "staff_close"
                    and by_uid == uid
                    and dedupe_ok
                ):
                    return True, ""
            return False, "PERMISSION_DENIED"
        return False, "PERMISSION_DENIED"

    def _record_change(self, parts: list[str], old_val: Any, new_val: Any) -> None:
        self.rev += 1
        p_str = "/".join(parts)
        if old_val is None and new_val is not None:
            self.events.append((self.rev, p_str, "added", copy.deepcopy(new_val)))
        elif old_val is not None and new_val is None:
            self.events.append((self.rev, p_str, "removed", copy.deepcopy(old_val)))
        elif old_val != new_val:
            self.events.append((self.rev, p_str, "changed", copy.deepcopy(new_val)))
        if len(self.events) > 2000:
            self.events = self.events[-1500:]

    def handle_get(
        self,
        uid: str | None,
        path: str,
        *,
        auth_time_ms: int | None = None,
        malformed_auth: bool = False,
    ) -> tuple[int, dict[str, Any]]:
        self._maybe_delay(path)
        with self.lock:
            auth_user = self._resolve_auth_user(uid, auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
            parts = _split_path(path)
            ok, err = self._check_read(auth_user, parts)
            if not ok:
                return 403, {"error": err}
            val = _get_at(self.tree, parts) if parts else copy.deepcopy(self.tree)
            return 200, {"val": val, "rev": self.rev}

    def handle_set(
        self,
        uid: str | None,
        path: str,
        val: Any,
        *,
        auth_time_ms: int | None = None,
        malformed_auth: bool = False,
    ) -> tuple[int, dict[str, Any]]:
        self._maybe_delay(path)
        with self.lock:
            auth_user = self._resolve_auth_user(uid, auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
            parts = _split_path(path)
            now_ms = self.now_ms()
            resolved = self._resolve_sv(val, now_ms)
            ok, err = self._check_write(auth_user, parts, resolved, now_ms)
            if not ok:
                return 403, {"error": err}
            old_val = _get_at(self.tree, parts)
            _set_at(self.tree, parts, resolved)
            self._record_change(parts, old_val, resolved)
            return 200, {"ok": True, "rev": self.rev}

    def handle_update(
        self,
        uid: str | None,
        base_path: str,
        updates: dict[str, Any],
        *,
        auth_time_ms: int | None = None,
        malformed_auth: bool = False,
    ) -> tuple[int, dict[str, Any]]:
        self._maybe_delay(base_path)
        with self.lock:
            auth_user = self._resolve_auth_user(uid, auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
            base_parts = _split_path(base_path)
            now_ms = self.now_ms()
            prepared: list[tuple[list[str], Any]] = []
            device_groups: dict[tuple[str, str], dict[str, Any]] = {}
            for k, v in (updates or {}).items():
                sub_parts = base_parts + _split_path(k)
                resolved = self._resolve_sv(v, now_ms)
                if len(sub_parts) == 5 and sub_parts[0] == "stores" and sub_parts[2] == "devices":
                    dkey = (sub_parts[1], sub_parts[3])
                    if dkey not in device_groups:
                        cur_dev = _get_at(self.tree, sub_parts[:4])
                        device_groups[dkey] = copy.deepcopy(cur_dev) if isinstance(cur_dev, dict) else {}
                    if resolved is None:
                        device_groups[dkey].pop(sub_parts[4], None)
                    else:
                        device_groups[dkey][sub_parts[4]] = resolved
                    prepared.append((sub_parts, resolved))
                    continue
                ok, err = self._check_write(auth_user, sub_parts, resolved, now_ms)
                if not ok:
                    return 403, {"error": f"{err} at {'/'.join(sub_parts)}"}
                prepared.append((sub_parts, resolved))
            for (sid, did), merged_dev in device_groups.items():
                ok, err = self._check_write(auth_user, ["stores", sid, "devices", did], merged_dev, now_ms)
                if not ok:
                    return 403, {"error": f"{err} at stores/{sid}/devices/{did}"}
            for sub_parts, resolved in prepared:
                old_val = _get_at(self.tree, sub_parts)
                _set_at(self.tree, sub_parts, resolved)
                self._record_change(sub_parts, old_val, resolved)
            return 200, {"ok": True, "rev": self.rev}

    def handle_cas(
        self,
        uid: str | None,
        path: str,
        expected_rev: int,
        val: Any,
        *,
        auth_time_ms: int | None = None,
        malformed_auth: bool = False,
    ) -> tuple[int, dict[str, Any]]:
        self._maybe_delay(path)
        with self.lock:
            if expected_rev != self.rev:
                cur = _get_at(self.tree, _split_path(path))
                return 200, {"conflict": True, "val": cur, "rev": self.rev}
            return self.handle_set(uid, path, val, auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)

    def handle_events(
        self,
        uid: str | None,
        since: int,
        *,
        auth_time_ms: int | None = None,
        malformed_auth: bool = False,
    ) -> dict[str, Any]:
        with self.lock:
            auth_user = self._resolve_auth_user(uid, auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
            out = []
            for seq, p_str, kind, val in self.events:
                if seq <= since:
                    continue
                parts = _split_path(p_str)
                ok, _ = self._check_read(auth_user, parts)
                if not ok:
                    continue
                out.append({"seq": seq, "path": p_str, "kind": kind, "val": val})
            return {"rev": self.rev, "events": out}


# ==================== MOCK FIREBASE SDK JS TEMPLATES ====================

def _log_db_write(op: str, uid: str, body: dict) -> None:
    """Ghi lại kích thước mỗi lần ghi RTDB (bật bằng biến môi trường HNI23_E2E_WRITE_LOG=<đường dẫn file>).

    Dùng để đo lượng dữ liệu app đẩy lên Cloud cho mỗi thao tác.
    """
    log_path = os.environ.get("HNI23_E2E_WRITE_LOG")
    if not log_path:
        return
    try:
        path = str(body.get("path") or "")
        if op == "/db/update":
            items = [(f"{path}/{k}".strip("/"), v) for k, v in (body.get("updates") or {}).items()]
        else:
            items = [(path, body.get("val"))]
        with open(log_path, "a", encoding="utf-8") as fh:
            for p, v in items:
                payload = v.get("payload") if isinstance(v, dict) else None
                rec = {"op": op, "uid": uid, "path": p, "bytes": len(json.dumps(v, ensure_ascii=False).encode("utf-8"))}
                if isinstance(payload, str):
                    rec["payloadSha"] = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:12]
                fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except Exception:
        pass


def build_mock_firebase_sdk_files(base_url: str, ns: str) -> dict[str, str]:
    api_prefix = f"{base_url}/__mock_rtdb__/{ns}"

    app_js = f"""
(function() {{
  if (!window.firebase) window.firebase = {{}};
  var apps = [];
  window.firebase.SDK_VERSION = "13.5.1";
  window.firebase.apps = apps;
  window.firebase.__authFactories = window.firebase.__authFactories || [];
  window.firebase.__dbFactories = window.firebase.__dbFactories || [];
  window.firebase.__mockCfg = {{
    ns: {json.dumps(ns)},
    apiPrefix: (typeof location !== "undefined" && location.protocol === "file:")
      ? ("https://mock-rtdb.firebasedatabase.app/__mock_rtdb__/" + {json.dumps(ns)})
      : {json.dumps(api_prefix)}
  }};

  function makeApp(options, name) {{
    var appName = name || "[DEFAULT]";
    var app = {{
      name: appName,
      options: Object.assign({{}}, options || {{}}),
      _authInst: null,
      _dbInst: null,
      _appCheckInst: null,
      auth: function() {{
        if (!app._authInst && window.firebase.__createAuthForApp) {{
          app._authInst = window.firebase.__createAuthForApp(app);
        }}
        return app._authInst;
      }},
      database: function() {{
        if (!app._dbInst && window.firebase.__createDbForApp) {{
          app._dbInst = window.firebase.__createDbForApp(app);
        }}
        return app._dbInst;
      }},
      appCheck: function() {{
        if (!app._appCheckInst && window.firebase.__createAppCheckForApp) {{
          app._appCheckInst = window.firebase.__createAppCheckForApp(app);
        }}
        return app._appCheckInst;
      }},
      delete: function() {{
        var idx = apps.indexOf(app);
        if (idx >= 0) apps.splice(idx, 1);
        if (app._dbInst && app._dbInst.__stop) app._dbInst.__stop();
        return Promise.resolve();
      }}
    }};
    return app;
  }}

  window.firebase.initializeApp = function(options, name) {{
    var appName = name || "[DEFAULT]";
    var existing = apps.find(function(a) {{ return a.name === appName; }});
    if (existing) return existing;
    var a = makeApp(options, appName);
    apps.push(a);
    return a;
  }};
  window.firebase.app = function(name) {{
    var appName = name || "[DEFAULT]";
    var found = apps.find(function(a) {{ return a.name === appName; }});
    if (!found) throw new Error("No Firebase App '" + appName + "' has been created");
    return found;
  }};
}})();
"""

    auth_js = """
(function() {
  var fb = window.firebase;
  var API = fb.__mockCfg.apiPrefix;

  function makeAuthErr(code, msg) {
    var e = new Error(msg || code);
    e.code = code;
    return e;
  }

  function createAuthForApp(app) {
    var defaultPersistence = (app.name === "[DEFAULT]" || app.name.indexOf("hni23_") === 0) ? "LOCAL" : "NONE";
    if (app.name.indexOf("hni23_tao_tk_") === 0 || app.name.indexOf("hni23_ma_tam_") === 0) {
      defaultPersistence = "NONE";
    }
    var persistence = defaultPersistence;
    var storageKey = "__mock_fb_auth_" + fb.__mockCfg.ns + "::" + app.name;
    var currentUser = null;
    var listeners = [];
    var memUser = null;

    function loadPersisted() {
      if (defaultPersistence === "NONE" || persistence === "NONE") return memUser;
      try {
        var sraw = sessionStorage.getItem(storageKey);
        if (sraw) {
          persistence = "SESSION";
          return JSON.parse(sraw);
        }
        if (persistence === "LOCAL") {
          var raw = localStorage.getItem(storageKey);
          if (raw) return JSON.parse(raw);
        }
      } catch (e) {}
      return memUser;
    }

    function savePersisted(u) {
      memUser = u ? Object.assign({}, u) : null;
      try {
        if (persistence === "LOCAL") {
          localStorage.removeItem(storageKey);
          sessionStorage.removeItem(storageKey);
          if (u) localStorage.setItem(storageKey, JSON.stringify(u));
        } else if (persistence === "SESSION") {
          localStorage.removeItem(storageKey);
          sessionStorage.removeItem(storageKey);
          if (u) sessionStorage.setItem(storageKey, JSON.stringify(u));
        } else {
          localStorage.removeItem(storageKey);
          sessionStorage.removeItem(storageKey);
        }
      } catch (e) {}
    }

    function serializeUser(u) {
      if (!u) return null;
      return {
        uid: u.uid,
        email: u.email,
        displayName: u.displayName || "",
        authTime: u._authTime,
        authTimeSec: u._authTimeSec,
        idToken: u._idToken || ""
      };
    }

    function applyTokenData(uObj, d) {
      if (!uObj || !d) return;
      if (d.idToken) uObj._idToken = String(d.idToken);
      if (typeof d.authTimeSec === "number" && d.authTimeSec > 0) {
        uObj._authTimeSec = Math.floor(d.authTimeSec);
        uObj._authTime = d.authTime || new Date(uObj._authTimeSec * 1000).toISOString();
      } else if (d.authTime) {
        uObj._authTime = String(d.authTime);
        uObj._authTimeSec = Math.floor((Date.parse(uObj._authTime) || Date.now()) / 1000);
      }
    }

    function wrapUser(raw) {
      if (!raw) return null;
      var sec = Number(raw.authTimeSec) || Math.floor((Date.parse(raw.authTime || "") || Date.now()) / 1000);
      var iso = raw.authTime || new Date(sec * 1000).toISOString();
      var uObj = {
        uid: raw.uid,
        email: raw.email,
        displayName: raw.displayName || "",
        _authTimeSec: sec,
        _authTime: iso,
        _idToken: raw.idToken || "",
        getIdToken: function(force) {
          return Promise.resolve(uObj._idToken || ("mock_idtoken_" + uObj.uid));
        },
        getIdTokenResult: function(force) {
          var tok = uObj._idToken || ("mock_tok_" + uObj.uid);
          return Promise.resolve({
            authTime: uObj._authTime,
            token: tok,
            claims: {
              auth_time: uObj._authTimeSec,
              user_id: uObj.uid,
              sub: uObj.uid,
              email: uObj.email
            }
          });
        },
        reauthenticateWithCredential: function(cred) {
          if (!cred || cred.email !== uObj.email) {
            return Promise.reject(makeAuthErr("auth/invalid-credential", "Invalid credential"));
          }
          return fetch(API + "/auth/reauth", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uid: uObj.uid, email: cred.email, password: cred.password })
          }).then(function(r) { return r.json().then(function(d) {
            if (!r.ok) throw makeAuthErr(d.code || "auth/wrong-password", d.message || "Wrong password");
            applyTokenData(uObj, d);
            if (currentUser && currentUser.uid === uObj.uid) savePersisted(serializeUser(uObj));
            return { user: uObj };
          }); });
        },
        updatePassword: function(newPw) {
          return fetch(API + "/auth/updatePassword", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uid: uObj.uid, password: newPw })
          }).then(function(r) { return r.json().then(function(d) {
            if (!r.ok) throw makeAuthErr(d.code || "auth/weak-password", d.message || "Update failed");
            applyTokenData(uObj, d);
            if (currentUser && currentUser.uid === uObj.uid) savePersisted(serializeUser(uObj));
          }); });
        },
        delete: function() {
          return fetch(API + "/auth/deleteUser", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ uid: uObj.uid })
          }).then(function() {
            if (currentUser && currentUser.uid === uObj.uid) {
              currentUser = null;
              savePersisted(null);
            }
          });
        }
      };
      return uObj;
    }

    var persisted = loadPersisted();
    if (persisted) currentUser = wrapUser(persisted);

    function emitAuth() {
      listeners.slice().forEach(function(cb) {
        try { cb(currentUser); } catch (e) {}
      });
    }

    return {
      get currentUser() { return currentUser; },
      setPersistence: function(mode) {
        persistence = mode || "LOCAL";
        if (currentUser) savePersisted(serializeUser(currentUser));
        return Promise.resolve();
      },
      onAuthStateChanged: function(cb) {
        listeners.push(cb);
        setTimeout(function() {
          try { cb(currentUser); } catch (e) {}
        }, 12);
        return function() {
          var i = listeners.indexOf(cb);
          if (i >= 0) listeners.splice(i, 1);
        };
      },
      signInWithEmailAndPassword: function(email, password) {
        return fetch(API + "/auth/signIn", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email, password: password })
        }).then(function(r) { return r.json().then(function(d) {
          if (!r.ok) throw makeAuthErr(d.code || "auth/invalid-credential", d.message || "Sign in failed");
          var raw = {
            uid: d.uid,
            email: d.email,
            displayName: d.displayName || "",
            authTime: d.authTime || new Date().toISOString(),
            authTimeSec: d.authTimeSec || Math.floor(Date.now() / 1000),
            idToken: d.idToken || ""
          };
          currentUser = wrapUser(raw);
          savePersisted(serializeUser(currentUser));
          setTimeout(emitAuth, 5);
          return { user: currentUser };
        }); });
      },
      createUserWithEmailAndPassword: function(email, password) {
        return fetch(API + "/auth/createUser", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: email, password: password })
        }).then(function(r) { return r.json().then(function(d) {
          if (!r.ok) throw makeAuthErr(d.code || "auth/email-already-in-use", d.message || "Create failed");
          var raw = {
            uid: d.uid,
            email: d.email,
            displayName: d.displayName || "",
            authTime: d.authTime || new Date().toISOString(),
            authTimeSec: d.authTimeSec || Math.floor(Date.now() / 1000),
            idToken: d.idToken || ""
          };
          currentUser = wrapUser(raw);
          savePersisted(serializeUser(currentUser));
          setTimeout(emitAuth, 5);
          return { user: currentUser };
        }); });
      },
      signOut: function() {
        currentUser = null;
        savePersisted(null);
        setTimeout(emitAuth, 5);
        return Promise.resolve();
      }
    };
  }

  fb.__createAuthForApp = createAuthForApp;
  fb.auth = function(appOpt) {
    var a = appOpt || fb.app();
    return a.auth();
  };
  fb.auth.Auth = { Persistence: { LOCAL: "LOCAL", SESSION: "SESSION", NONE: "NONE" } };
  fb.auth.EmailAuthProvider = {
    credential: function(email, password) {
      return { providerId: "password", email: email, password: password };
    }
  };
})();
"""

    appcheck_js = """
(function() {
  var fb = window.firebase;
  function makeAppCheckForApp(app) {
    var currentSiteKey = "";
    var autoRefresh = false;
    var inst = {
      activate: function(siteKeyOrProvider, isTokenAutoRefreshEnabled) {
        if (typeof siteKeyOrProvider === "string") {
          currentSiteKey = siteKeyOrProvider;
        } else if (siteKeyOrProvider && siteKeyOrProvider._siteKey) {
          currentSiteKey = siteKeyOrProvider._siteKey;
        }
        autoRefresh = !!isTokenAutoRefreshEnabled;
        window.__mockAppCheckActivated = window.__mockAppCheckActivated || [];
        window.__mockAppCheckActivated.push({
          app: app.name,
          siteKey: currentSiteKey,
          autoRefresh: autoRefresh
        });
      },
      setTokenAutoRefreshEnabled: function(v) { autoRefresh = !!v; },
      getToken: function(forceRefresh) {
        var tok = window.__mockForceInvalidAppCheck
          ? "invalid"
          : ("mock_appcheck_" + (currentSiteKey || "default"));
        return Promise.resolve({ token: tok });
      },
      onTokenChanged: function() { return function() {}; }
    };
    return inst;
  }
  fb.__createAppCheckForApp = makeAppCheckForApp;
  fb.appCheck = function(appOpt) {
    var a = appOpt || fb.app();
    return a.appCheck();
  };
  fb.appCheck.ReCaptchaV3Provider = function(siteKey) { this._siteKey = String(siteKey || ""); };
  fb.appCheck.ReCaptchaEnterpriseProvider = function(siteKey) { this._siteKey = String(siteKey || ""); };
  fb.appCheck.CustomProvider = function(opts) { this._opts = opts || {}; };
  fb.initializeAppCheck = function(app, opts) {
    var ac = fb.appCheck(app);
    if (opts && opts.provider) ac.activate(opts.provider, opts.isTokenAutoRefreshEnabled);
    return ac;
  };
})();
"""

    db_js = """
(function() {
  var fb = window.firebase;
  var API = fb.__mockCfg.apiPrefix;

  function normPath(p) {
    return String(p || "").replace(/^\\/+|\\/+$/g, "");
  }

  function makeSnap(key, val, queryOpts) {
    var objVal = val;
    if (val && typeof val === "object" && !Array.isArray(val) && queryOpts) {
      var keys = Object.keys(val).sort();
      if (queryOpts.startAt !== undefined) {
        keys = keys.filter(function(k) { return k >= String(queryOpts.startAt); });
      }
      if (queryOpts.limitToLast !== undefined) {
        var n = Number(queryOpts.limitToLast) || 0;
        if (n > 0 && keys.length > n) keys = keys.slice(keys.length - n);
      }
      var filtered = {};
      keys.forEach(function(k) { filtered[k] = val[k]; });
      objVal = Object.keys(filtered).length ? filtered : null;
    }
    return {
      key: key || null,
      val: function() { return objVal === undefined ? null : JSON.parse(JSON.stringify(objVal)); },
      exists: function() { return objVal !== null && objVal !== undefined; },
      forEach: function(cb) {
        if (!objVal || typeof objVal !== "object") return false;
        var ks = Object.keys(objVal).sort();
        for (var i = 0; i < ks.length; i++) {
          var k = ks[i];
          var res = cb(makeSnap(k, objVal[k], null));
          if (res === true) return true;
        }
        return false;
      }
    };
  }

  function createDbForApp(app) {
    var activeListeners = [];
    var lastSeq = 0;
    var pollTimer = null;
    var pushCounter = 0;

    function uidHeader() {
      var a = app._authInst;
      return (a && a.currentUser && a.currentUser.uid) ? a.currentUser.uid : "";
    }

    function idTokenHeader() {
      var a = app._authInst;
      return (a && a.currentUser && a.currentUser._idToken) ? a.currentUser._idToken : "";
    }

    function reqJson(endpoint, bodyObj) {
      var hdrs = { "Content-Type": "application/json", "X-Mock-Uid": uidHeader() };
      var tok = idTokenHeader();
      if (tok) hdrs["Authorization"] = "Bearer " + tok;
      return fetch(API + endpoint, {
        method: "POST",
        headers: hdrs,
        body: JSON.stringify(bodyObj || {})
      }).then(function(r) {
        return r.json().then(function(d) {
          if (!r.ok && r.status !== 409) {
            var err = new Error(d.error || "RTDB Error");
            err.code = d.error || "PERMISSION_DENIED";
            throw err;
          }
          d._status = r.status;
          return d;
        });
      });
    }

    function dispatchEvent(ev) {
      var evPath = normPath(ev.path);
      activeListeners.slice().forEach(function(L) {
        if (L.path === ".info/connected" || L.path === ".info/serverTimeOffset") return;
        if (L.sinceSeq === null || L.sinceSeq === undefined || ev.seq <= L.sinceSeq) return;
        if (L.evType === "value") {
          if (evPath === L.path || evPath.indexOf(L.path + "/") === 0 || L.path.indexOf(evPath + "/") === 0) {
            reqJson("/db/get", { path: L.path }).then(function(d) {
              var k = L.path ? L.path.split("/").pop() : null;
              L.cb(makeSnap(k, d.val, L.queryOpts));
            }).catch(function() {});
          }
        } else {
          // Child events watch immediate children of L.path
          var prefix = L.path ? (L.path + "/") : "";
          if (evPath.indexOf(prefix) !== 0) return;
          var rel = evPath.slice(prefix.length);
          var childKey = rel.split("/")[0];
          if (!childKey) return;
          var childFullPath = prefix + childKey;
          if (rel.indexOf("/") >= 0) {
            // Grandchild changed -> child_changed
            if (L.evType === "child_changed") {
              reqJson("/db/get", { path: childFullPath }).then(function(d) {
                if (d.val !== null && d.val !== undefined) {
                  L.cb(makeSnap(childKey, d.val, null));
                }
              }).catch(function() {});
            }
          } else {
            if (ev.kind === "added" && L.evType === "child_added") {
              L.cb(makeSnap(childKey, ev.val, null));
            } else if (ev.kind === "changed" && L.evType === "child_changed") {
              L.cb(makeSnap(childKey, ev.val, null));
            } else if (ev.kind === "removed" && L.evType === "child_removed") {
              L.cb(makeSnap(childKey, ev.val, null));
            }
          }
        }
      });
    }

    function pollEvents() {
      if (!activeListeners.length) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      var minSince = null;
      for (var j = 0; j < activeListeners.length; j++) {
        var s = activeListeners[j].sinceSeq;
        if (s !== null && s !== undefined && (minSince === null || s < minSince)) minSince = s;
      }
      if (minSince === null) return;
      var querySince = Math.max(lastSeq, minSince);
      reqJson("/db/events", { since: querySince }).then(function(d) {
        var evs = d.events || [];
        for (var i = 0; i < evs.length; i++) {
          if (evs[i].seq <= lastSeq) continue;
          lastSeq = evs[i].seq;
          dispatchEvent(evs[i]);
        }
      }).catch(function() {});
    }

    // Firebase thật giao sự kiện và kết quả đọc/ghi trên cùng một luồng có thứ tự: trước khi transaction chạy updateFn,
    // client đã nhận mọi sự kiện cũ hơn dữ liệu nó đọc. Mô phỏng bằng cách xả sự kiện tới rev vừa đọc.
    function flushEventsUpTo(rev) {
      if (!activeListeners.length || typeof rev !== "number" || rev <= lastSeq) return Promise.resolve();
      return reqJson("/db/events", { since: lastSeq }).then(function(d) {
        var evs = d.events || [];
        for (var i = 0; i < evs.length; i++) {
          if (evs[i].seq <= lastSeq) continue;
          lastSeq = evs[i].seq;
          dispatchEvent(evs[i]);
        }
      }).catch(function() {});
    }

    function ensurePoller() {
      if (!pollTimer && activeListeners.length) {
        pollTimer = setInterval(pollEvents, 110);
      } else if (pollTimer && !activeListeners.length) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function makeRef(rawPath, queryOpts) {
      var p = normPath(rawPath);
      var qOpts = queryOpts ? Object.assign({}, queryOpts) : {};
      var leafKey = p ? p.split("/").pop() : null;

      var refObj = {
        key: leafKey,
        child: function(sub) {
          var s = normPath(sub);
          return makeRef(p ? (p + "/" + s) : s, null);
        },
        orderByKey: function() { return makeRef(p, Object.assign({}, qOpts, { orderByKey: true })); },
        startAt: function(v) { return makeRef(p, Object.assign({}, qOpts, { startAt: v })); },
        limitToLast: function(n) { return makeRef(p, Object.assign({}, qOpts, { limitToLast: n })); },
        once: function(evType) {
          if (p === ".info/connected") {
            return Promise.resolve(makeSnap("connected", !(typeof navigator !== "undefined" && navigator.onLine === false), null));
          }
          if (p === ".info/serverTimeOffset") {
            return Promise.resolve(makeSnap("serverTimeOffset", 0, null));
          }
          return reqJson("/db/get", { path: p }).then(function(d) {
            return makeSnap(leafKey, d.val, qOpts);
          });
        },
        on: function(evType, cb, cancelCb) {
          var entry = { path: p, evType: evType, cb: cb, cancelCb: cancelCb, queryOpts: qOpts, sinceSeq: null };
          activeListeners.push(entry);
          ensurePoller();
          if (p === ".info/connected") {
            var onlineHandler = function() {
              if (activeListeners.indexOf(entry) >= 0) cb(makeSnap("connected", true, null));
            };
            var offlineHandler = function() {
              if (activeListeners.indexOf(entry) >= 0) cb(makeSnap("connected", false, null));
            };
            entry._online = onlineHandler;
            entry._offline = offlineHandler;
            window.addEventListener("online", onlineHandler);
            window.addEventListener("offline", offlineHandler);
            setTimeout(function() {
              if (activeListeners.indexOf(entry) >= 0) {
                cb(makeSnap("connected", !(typeof navigator !== "undefined" && navigator.onLine === false), null));
              }
            }, 8);
            return cb;
          }
          if (p === ".info/serverTimeOffset") {
            setTimeout(function() {
              if (activeListeners.indexOf(entry) >= 0) cb(makeSnap("serverTimeOffset", 0, null));
            }, 8);
            return cb;
          }
          reqJson("/db/get", { path: p }).then(function(d) {
            if (activeListeners.indexOf(entry) < 0) return;
            var initRev = Number(d.rev) || 0;
            entry.sinceSeq = initRev;
            if (evType === "value") {
              cb(makeSnap(leafKey, d.val, qOpts));
            } else if (evType === "child_added" && d.val && typeof d.val === "object") {
              var ks = Object.keys(d.val).sort();
              ks.forEach(function(k) {
                cb(makeSnap(k, d.val[k], null));
              });
            }
          }).catch(function(err) {
            if (cancelCb) cancelCb(err);
          });
          return cb;
        },
        off: function(evType, cb) {
          for (var i = activeListeners.length - 1; i >= 0; i--) {
            var L = activeListeners[i];
            if (L.path !== p) continue;
            if (evType && L.evType !== evType) continue;
            if (cb && L.cb !== cb) continue;
            if (L._online) window.removeEventListener("online", L._online);
            if (L._offline) window.removeEventListener("offline", L._offline);
            activeListeners.splice(i, 1);
          }
          ensurePoller();
        },
        set: function(val) {
          return reqJson("/db/set", { path: p, val: val }).then(function(d) { return undefined; });
        },
        update: function(obj) {
          return reqJson("/db/update", { path: p, updates: obj }).then(function(d) { return undefined; });
        },
        remove: function() {
          return reqJson("/db/set", { path: p, val: null }).then(function(d) { return undefined; });
        },
        push: function(val) {
          pushCounter++;
          var k = "-M" + Date.now().toString(36) + "_" + pushCounter + "_" + Math.random().toString(36).slice(2, 6);
          var childRef = makeRef(p ? (p + "/" + k) : k, null);
          if (val !== undefined) {
            var pr = childRef.set(val).then(function() { return childRef; });
            pr.key = k;
            return pr;
          }
          return childRef;
        },
        transaction: function(updateFn) {
          var tries = 0;
          function attempt() {
            tries++;
            return reqJson("/db/get", { path: p }).then(function(d) {
              return flushEventsUpTo(d.rev).then(function() { return d; });
            }).then(function(d) {
              var currentVal = d.val === undefined ? null : d.val;
              var nextVal = updateFn(currentVal);
              if (nextVal === undefined) {
                return { committed: false, snapshot: makeSnap(leafKey, currentVal, null) };
              }
              return reqJson("/db/cas", { path: p, expectedRev: d.rev, val: nextVal }).then(function(res) {
                if (res && (res.conflict || res._status === 409)) {
                  if (tries < 12) return attempt();
                  return { committed: false, snapshot: makeSnap(leafKey, res.val, null) };
                }
                return reqJson("/db/get", { path: p }).then(function(after) {
                  return { committed: true, snapshot: makeSnap(leafKey, after.val, null) };
                });
              });
            });
          }
          return attempt();
        },
        onDisconnect: function() {
          return {
            set: function() { return Promise.resolve(); },
            update: function() { return Promise.resolve(); },
            remove: function() { return Promise.resolve(); },
            cancel: function() { return Promise.resolve(); }
          };
        }
      };
      return refObj;
    }

    return {
      ref: function(path) { return makeRef(path, null); },
      __stop: function() {
        activeListeners.length = 0;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      }
    };
  }

  fb.__createDbForApp = createDbForApp;
  fb.database = function(appOpt) {
    var a = appOpt || fb.app();
    return a.database();
  };
  fb.database.ServerValue = { TIMESTAMP: { ".sv": "timestamp" } };
})();
"""

    return {
        "firebase-app-compat.js": app_js,
        "firebase-auth-compat.js": auth_js,
        "firebase-database-compat.js": db_js,
        "firebase-app-check-compat.js": appcheck_js,
    }


def _dispatch_mock_rtdb_op(
    ns_obj: MockRTDBNamespace,
    op: str,
    headers: dict[str, str],
    body: dict[str, Any],
) -> tuple[int, dict[str, Any]]:
    auth_hdr = headers.get("authorization") or headers.get("Authorization") or ""
    mock_uid_hdr = headers.get("x-mock-uid") or headers.get("X-Mock-Uid") or ""
    uid, auth_time_ms, malformed_auth = _parse_mock_auth(
        auth_header=auth_hdr,
        mock_uid_header=mock_uid_hdr,
    )

    if op == "/auth/signIn":
        em = str(body.get("email") or "").strip().lower()
        pw = str(body.get("password") or "")
        with ns_obj.lock:
            u_id = ns_obj.users_by_email.get(em)
            u = ns_obj.users_by_uid.get(u_id) if u_id else None
            if not u or u["password"] != pw:
                return 400, {"code": "auth/invalid-credential", "message": "Invalid email or password"}
            return 200, ns_obj.mint_auth_payload(u["uid"])

    if op == "/auth/createUser":
        em = str(body.get("email") or "").strip().lower()
        pw = str(body.get("password") or "")
        with ns_obj.lock:
            if ns_obj.disable_client_signup:
                return 400, {"code": "auth/admin-restricted-operation", "message": "Sign-up disabled"}
            if len(pw) < 6:
                return 400, {"code": "auth/weak-password", "message": "Weak password"}
            if em in ns_obj.users_by_email:
                return 400, {"code": "auth/email-already-in-use", "message": "Email already exists"}
            u_id = ns_obj.seed_user(em, pw)
            return 200, ns_obj.mint_auth_payload(u_id)

    if op == "/auth/reauth":
        req_uid = str(body.get("uid") or "")
        pw = str(body.get("password") or "")
        with ns_obj.lock:
            u = ns_obj.users_by_uid.get(req_uid)
            if not u or u["password"] != pw:
                return 400, {"code": "auth/wrong-password", "message": "Wrong password"}
            payload = ns_obj.mint_auth_payload(req_uid)
            payload["ok"] = True
            return 200, payload

    if op == "/auth/updatePassword":
        req_uid = str(body.get("uid") or "")
        pw = str(body.get("password") or "")
        if len(pw) < 6:
            return 400, {"code": "auth/weak-password", "message": "Weak password"}
        with ns_obj.lock:
            u = ns_obj.users_by_uid.get(req_uid)
            if not u:
                return 404, {"code": "auth/user-not-found", "message": "Not found"}
            u["password"] = pw
            payload = ns_obj.mint_auth_payload(req_uid)
            payload["ok"] = True
            return 200, payload

    if op == "/auth/deleteUser":
        req_uid = str(body.get("uid") or "")
        with ns_obj.lock:
            u = ns_obj.users_by_uid.pop(req_uid, None)
            if u:
                ns_obj.users_by_email.pop(u["email"], None)
            return 200, {"ok": True}

    if op == "/db/get":
        return ns_obj.handle_get(uid, str(body.get("path") or ""), auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
    if op in ("/db/set", "/db/update", "/db/cas"):
        _log_db_write(op, uid or "", body)
    if op == "/db/set":
        return ns_obj.handle_set(uid, str(body.get("path") or ""), body.get("val"), auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
    if op == "/db/update":
        return ns_obj.handle_update(uid, str(body.get("path") or ""), body.get("updates") or {}, auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
    if op == "/db/cas":
        return ns_obj.handle_cas(uid, str(body.get("path") or ""), int(body.get("expectedRev") or 0), body.get("val"), auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
    if op == "/db/events":
        return 200, ns_obj.handle_events(uid, int(body.get("since") or 0), auth_time_ms=auth_time_ms, malformed_auth=malformed_auth)
    return 404, {"error": "unknown_op"}


def _dispatch_mock_gateway_post(
    ns_obj: MockRTDBNamespace,
    gw_op: str,
    headers: dict[str, str],
    body: dict[str, Any],
) -> tuple[int, dict[str, Any]]:
    app_check_tok = str(headers.get("x-firebase-appcheck") or headers.get("X-Firebase-AppCheck") or "").strip()
    with ns_obj.lock:
        ns_obj.observed_gateway_calls.append(gw_op)
        ns_obj.observed_app_check_headers.append({"op": gw_op, "token": app_check_tok})
        if ns_obj.require_app_check:
            valid_tokens = ns_obj.valid_app_check_tokens
            bad_tok = (
                not app_check_tok
                or app_check_tok == "invalid"
                or (valid_tokens is not None and app_check_tok not in valid_tokens)
            )
            if bad_tok:
                return 401, {
                    "ok": False,
                    "error": "INVALID_APP_CHECK",
                    "message": "App Check token không hợp lệ hoặc bị thiếu.",
                }

        if gw_op == "/api/auth/resolve-alias":
            ns_obj.resolve_alias_calls += 1
            if ns_obj.resolve_alias_force_429 or (
                ns_obj.resolve_alias_rate_limit is not None
                and ns_obj.resolve_alias_calls > ns_obj.resolve_alias_rate_limit
            ):
                return 429, {
                    "ok": False,
                    "error": "RATE_LIMITED",
                    "message": "Quá nhiều yêu cầu tra cứu mã đăng nhập.",
                }
            store_id = str(body.get("storeId") or "HNI23").strip()
            alias_key = str(body.get("aliasKey") or "").strip()
            if not alias_key or not re.match(r"^(?:p_[0-9a-f]{40}|h_[0-9a-f]{32}|[a-z0-9,_-]{3,30})$", alias_key):
                return 400, {
                    "ok": False,
                    "error": "INVALID_ALIAS_KEY",
                    "message": "Khóa tra cứu không hợp lệ.",
                }
            # V23.0: kèm loginKey thì dò cả 3 kiểu khóa trong 1 yêu cầu (như worker/src/12-auth-appcheck.js)
            login_key = str(body.get("loginKey") or "").strip()
            keys = [alias_key]
            if login_key:
                h = hashlib.sha256(f"hni23_alias_v1|{store_id.upper()}|{login_key}".encode()).hexdigest()[:32]
                keys += [f"h_{h}", login_key]
            extra = {"all": True} if login_key else {}
            for k in keys:
                node = ns_obj.get_tree(f"stores/{store_id}/loginAlias/{k}")
                em = node.get("email") if isinstance(node, dict) else None
                # V23.1: khóa p_ phải trỏ về đúng tên trong loginKey
                if login_key and k.startswith("p_") and em and re.sub(r"(\.t[0-9a-z]+)?@.*$", "", str(em).lower()).replace(".", ",") != login_key:
                    continue
                if isinstance(em, str) and re.match(r"^[a-z0-9._-]+@hni23[.]local$", em, re.I):
                    return 200, {"ok": True, "email": em, **({"aliasKey": k} if login_key else {}), **extra}
            return 200, {"ok": False, "error": "ALIAS_NOT_FOUND", **extra}

    auth_hdr = headers.get("authorization") or headers.get("Authorization") or ""
    caller_uid, auth_time_ms, malformed_auth = _parse_mock_auth(auth_header=auth_hdr)
    if not caller_uid or caller_uid not in ns_obj.users_by_uid:
        return 401, {"ok": False, "error": "INVALID_ID_TOKEN", "message": "Token không hợp lệ."}
    store_id = str(body.get("storeId") or "HNI23").strip()
    with ns_obj.lock:
        if ns_obj._is_kicked(store_id, caller_uid, auth_time_ms, malformed_auth):
            return 401, {
                "ok": False,
                "error": "SESSION_KICKED",
                "message": "Phiên đăng nhập này đã bị Admin đăng xuất. Hãy đăng nhập lại.",
            }
        caller_role = ns_obj._user_role(store_id, caller_uid)
        if gw_op == "/api/admin/create-user":
            if caller_role != "region":
                return 403, {"ok": False, "error": "FORBIDDEN_ROLE", "message": "Chỉ Admin được tạo tài khoản."}
            em = str(body.get("email") or "").strip().lower()
            pw = str(body.get("password") or "")
            must_change = body.get("mustChangePw", True) is not False
            if "@" not in em or len(pw) < 8:
                return 400, {"ok": False, "error": "INVALID_INPUT", "message": "Email hoặc mật khẩu (<8 ký tự) không hợp lệ."}
            reclaimed = False
            if em in ns_obj.users_by_email:
                existing_uid = ns_obj.users_by_email[em]
                if ns_obj._user_role_raw(store_id, existing_uid):
                    return 409, {"ok": False, "error": "EMAIL_EXISTS_IN_STORE", "message": "Email đã tồn tại trong cửa hàng."}
                ns_obj.users_by_uid[existing_uid]["password"] = pw
                u_id = existing_uid
                reclaimed = True
            else:
                u_id = ns_obj.seed_user(em, pw)
            if must_change:
                ns_obj.seed_tree(f"stores/{store_id}/mustChangePw/{u_id}", True)
            else:
                ns_obj.seed_tree(f"stores/{store_id}/mustChangePw/{u_id}", None)
            return 200, {"ok": True, "uid": u_id, "email": em, "reclaimed": reclaimed, "mustChangePw": must_change}

        if gw_op == "/api/admin/reset-password":
            if caller_role != "region":
                return 403, {"ok": False, "error": "FORBIDDEN_ROLE", "message": "Chỉ Admin được đặt lại mật khẩu."}
            target_uid = str(body.get("uid") or "").strip()
            target_em = str(body.get("email") or "").strip().lower()
            if not target_uid and target_em:
                target_uid = ns_obj.users_by_email.get(target_em, "")
            new_pw = str(body.get("newPassword") or "")
            must_change = body.get("mustChangePw", True) is not False
            if not target_uid or target_uid not in ns_obj.users_by_uid or not ns_obj._user_role_raw(store_id, target_uid):
                return 404, {"ok": False, "error": "TARGET_NOT_IN_STORE", "message": "Không tìm thấy tài khoản trong cửa hàng."}
            if len(new_pw) < 8:
                return 400, {"ok": False, "error": "WEAK_PASSWORD", "message": "Mật khẩu mới tối thiểu 8 ký tự."}
            ns_obj.users_by_uid[target_uid]["password"] = new_pw
            if must_change:
                ns_obj.seed_tree(f"stores/{store_id}/mustChangePw/{target_uid}", True)
            else:
                ns_obj.seed_tree(f"stores/{store_id}/mustChangePw/{target_uid}", None)
            if target_uid != caller_uid:
                ns_obj.seed_tree(f"stores/{store_id}/kick/{target_uid}", ns_obj.now_ms())
            return 200, {"ok": True, "uid": target_uid, "mustChangePw": must_change}

        if gw_op == "/api/notify":
            if caller_role not in ("region", "manager", "staff"):
                return 403, {"ok": False, "error": "FORBIDDEN_ROLE", "message": "Không có quyền gửi thông báo."}
            dedupe_key = str(body.get("dedupeKey") or "").strip()
            if dedupe_key and not body.get("force"):
                prev = ns_obj.get_tree(f"stores/{store_id}/notifySent/{dedupe_key}")
                if isinstance(prev, dict) and prev.get("ok"):
                    return 200, {"ok": True, "deduped": True, "channels": [{"channel": "telegram", "ok": True}]}
            rec = {
                "storeId": store_id,
                "eventType": str(body.get("eventType") or "custom"),
                "title": str(body.get("title") or ""),
                "text": str(body.get("text") or ""),
                "dedupeKey": dedupe_key,
                "byUid": caller_uid,
                "sentAt": ns_obj.now_ms(),
            }
            ns_obj.sent_notifications.append(rec)
            if dedupe_key:
                ns_obj.seed_tree(f"stores/{store_id}/notifySent/{dedupe_key}", {"ok": True, "eventType": rec["eventType"], "by": caller_uid, "sentAt": rec["sentAt"]})
            return 200, {"ok": True, "deduped": False, "channels": [{"channel": "telegram", "ok": True}]}

        if gw_op == "/api/admin/telegram-webhook":
            if caller_role not in ("region", "manager"):
                return 403, {"ok": False, "error": "FORBIDDEN_ROLE", "message": "Không có quyền cấu hình Telegram."}
            return 200, {"ok": True, "keyboard": [], "privateChats": [], "commands": ["/menu", "/nv", "/ngay", "/help"]}

    return 404, {"ok": False, "error": "NOT_FOUND"}


# ==================== THREADED HTTP SERVER ====================

class _ThreadedServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 128

    def handle_error(self, request: Any, client_address: Any) -> None:
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
            return
        super().handle_error(request, client_address)


class HNI23TestServer:
    def __init__(self, web_dir: Path) -> None:
        self.web_dir = web_dir
        self._lock = threading.RLock()
        self._namespaces: dict[str, MockRTDBNamespace] = {}
        self.local_api_enabled: bool = False
        self.local_api_snapshot: Any = None
        self.vcheck_override_html: str | None = None
        self.sw_js_override: str | None = None
        self.sw_js_overrides: dict[str, str] = {}
        self._httpd: _ThreadedServer | None = None
        self.port: int = 0

    def start(self) -> int:
        server_ref = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt: str, *args: Any) -> None:
                return

            def _send_cors_headers(self) -> None:
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Mock-Uid, X-Firebase-AppCheck")

            def _send_json(self, code: int, obj: Any) -> None:
                raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                self._send_cors_headers()
                self.send_header("Connection", "close")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                self.wfile.flush()

            def _read_json(self) -> dict[str, Any]:
                ln = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(ln) if ln > 0 else b"{}"
                return json.loads(raw.decode("utf-8"))

            def do_OPTIONS(self) -> None:
                self.send_response(204)
                self._send_cors_headers()
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self) -> None:
                parsed = urllib.parse.urlparse(self.path)
                p = parsed.path

                if p == "/api/load":
                    with server_ref._lock:
                        if not server_ref.local_api_enabled:
                            self._send_json(404, {"error": "static_mode"})
                            return
                        snap = server_ref.local_api_snapshot or {}
                        self._send_json(200, snap)
                        return

                mgw_get = re.match(r"^/__mock_gateway__/([^/]+)/api/health$", p)
                if mgw_get:
                    ns_obj = server_ref.get_ns(mgw_get.group(1))
                    m_ver = re.match(r"^web_(V\d+\.\d+)$", server_ref.web_dir.name)
                    ver_str = m_ver.group(1) if m_ver else "V19.5"
                    self._send_json(200, {
                        "ok": True,
                        "service": "hni23-gateway-mock",
                        "version": ver_str,
                        "hasServiceAccount": True,
                        "hasFirebaseDb": True,
                        "hasTelegram": True,
                        "hasZaloWebhook": True,
                        "hasAppCheck": bool(ns_obj.require_app_check),
                    })
                    return

                if p in ("/", "/index.html"):
                    qs = urllib.parse.parse_qs(parsed.query)
                    with server_ref._lock:
                        vcheck_html = server_ref.vcheck_override_html
                    if "vcheck" in qs and vcheck_html is not None:
                        data = vcheck_html.encode("utf-8")
                    else:
                        data = (server_ref.web_dir / "index.html").read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Connection", "close")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    self.wfile.flush()
                    return

                if p == "/sw.js":
                    qs = urllib.parse.parse_qs(parsed.query)
                    ns_key = qs.get("ns", [""])[0].strip()
                    with server_ref._lock:
                        override_src = server_ref.sw_js_overrides.get(ns_key) if ns_key else None
                        if override_src is None:
                            override_src = server_ref.sw_js_override
                    if override_src is not None:
                        data = override_src.encode("utf-8")
                    else:
                        data = (server_ref.web_dir / "sw.js").read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/javascript; charset=utf-8")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Connection", "close")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    self.wfile.flush()
                    return

                rel = p.lstrip("/")
                target = (server_ref.web_dir / rel).resolve()
                if not str(target).startswith(str(server_ref.web_dir.resolve())) or not target.is_file():
                    self.send_response(404)
                    self.send_header("Connection", "close")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    self.wfile.flush()
                    return

                ctype, _ = mimetypes.guess_type(str(target))
                if target.name == "manifest.webmanifest":
                    ctype = "application/manifest+json; charset=utf-8"
                elif target.name == "toroi.b64":
                    ctype = "text/plain; charset=utf-8"
                elif target.suffix == ".js":
                    ctype = "application/javascript; charset=utf-8"
                elif not ctype:
                    ctype = "application/octet-stream"
                data = target.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                self.wfile.flush()

            def do_POST(self) -> None:
                parsed = urllib.parse.urlparse(self.path)
                p = parsed.path

                if p == "/api/save":
                    body = self._read_json()
                    with server_ref._lock:
                        if not server_ref.local_api_enabled:
                            self._send_json(404, {"error": "static_mode"})
                            return
                        server_ref.local_api_snapshot = body
                        self._send_json(200, {"ok": True})
                        return

                mgw_post = re.match(r"^/__mock_gateway__/([^/]+)(/api/.+)$", p)
                if mgw_post:
                    ns_name, gw_op = mgw_post.group(1), mgw_post.group(2)
                    ns_obj = server_ref.get_ns(ns_name)
                    body = self._read_json()
                    hdrs = {k.lower(): v for k, v in self.headers.items()}
                    code, res = _dispatch_mock_gateway_post(ns_obj, gw_op, hdrs, body)
                    self._send_json(code, res)
                    return

                m = re.match(r"^/__mock_rtdb__/([^/]+)(/.*)$", p)
                if not m:
                    self._send_json(404, {"error": "not_found"})
                    return
                ns_name, op = m.group(1), m.group(2)
                ns_obj = server_ref.get_ns(ns_name)
                body = self._read_json()
                hdrs = {k.lower(): v for k, v in self.headers.items()}
                code, res = _dispatch_mock_rtdb_op(ns_obj, op, hdrs, body)
                self._send_json(code, res)

        self._httpd = _ThreadedServer(("127.0.0.1", 0), Handler)
        self.port = self._httpd.server_address[1]
        t = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        t.start()
        return self.port

    def stop(self) -> None:
        with self._lock:
            for ns_obj in self._namespaces.values():
                ns_obj._closed_ev.set()
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()
            self._httpd = None

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def create_ns(self, name: str | None = None) -> MockRTDBNamespace:
        with self._lock:
            ns_name = name or f"ns_{uuid.uuid4().hex[:10]}"
            obj = MockRTDBNamespace(ns_name)
            self._namespaces[ns_name] = obj
            return obj

    def get_ns(self, name: str) -> MockRTDBNamespace:
        with self._lock:
            if name not in self._namespaces:
                self._namespaces[name] = MockRTDBNamespace(name)
            return self._namespaces[name]

    def set_sw_override(self, sw_js: str | None, *, ns: str | None = None) -> None:
        with self._lock:
            if ns is not None:
                if sw_js is None:
                    self.sw_js_overrides.pop(ns, None)
                else:
                    self.sw_js_overrides[ns] = sw_js
            else:
                self.sw_js_override = sw_js

    @contextlib.contextmanager
    def override_sw_js(self, sw_js: str, *, ns: str | None = None) -> Any:
        with self._lock:
            if ns is not None:
                had_prev = ns in self.sw_js_overrides
                prev_val = self.sw_js_overrides.get(ns)
                self.sw_js_overrides[ns] = sw_js
            else:
                had_prev = False
                prev_val = self.sw_js_override
                self.sw_js_override = sw_js
        try:
            yield
        finally:
            with self._lock:
                if ns is not None:
                    if had_prev and prev_val is not None:
                        self.sw_js_overrides[ns] = prev_val
                    else:
                        self.sw_js_overrides.pop(ns, None)
                else:
                    self.sw_js_override = prev_val

    def drop_ns(self, name: str) -> None:
        with self._lock:
            obj = self._namespaces.pop(name, None)
            self.sw_js_overrides.pop(name, None)
            if obj:
                obj._closed_ev.set()


# ==================== PLAYWRIGHT SESSION & HELPERS ====================

@dataclass
class PageSession:
    page: Page
    context: BrowserContext
    ns: MockRTDBNamespace
    tmp_dir: Path
    server: HNI23TestServer
    page_errors: list[str] = field(default_factory=list)
    console_errors: list[tuple[str, str]] = field(default_factory=list)
    http_errors: list[str] = field(default_factory=list)
    allow_http_403: bool = False
    allow_http_401: bool = False
    allow_offline_errors: bool = False

    def close(self) -> None:
        try:
            self.context.close()
        except Exception:
            pass

    def assert_no_runtime_errors(self) -> None:
        assert not self.page_errors, f"Uncaught pageerror(s): {self.page_errors}"
        if not self.allow_offline_errors:
            bad_console: list[str] = []
            for txt, loc_url in self.console_errors:
                if not self.server.local_api_enabled and loc_url.endswith("/api/load") and "404" in txt:
                    continue
                if self.allow_http_403 and ("403" in txt or "__mock_rtdb__" in loc_url):
                    continue
                if self.allow_http_401 and ("401" in txt or "__mock_gateway__" in loc_url):
                    continue
                bad_console.append(f"{txt} ({loc_url})" if loc_url else txt)
            assert not bad_console, f"Unexpected console error(s): {bad_console}"
            bad_http = [
                h for h in self.http_errors
                if not (not self.server.local_api_enabled and "/api/load -> 404" in h)
                and not (self.allow_http_403 and "-> 403" in h)
                and not (self.allow_http_401 and "-> 401" in h)
            ]
            assert not bad_http, f"Unexpected HTTP error(s): {bad_http}"
        csp_viols = self.page.evaluate("() => window.__hniCspViolations || []")
        assert not csp_viols, f"CSP violation(s): {csp_viols}"
        xss_fired = self.page.evaluate("() => Boolean(window.__xssFired)")
        assert not xss_fired, "XSS payload executed (window.__xssFired === true)!"

    def wait_ready(self, timeout_ms: int = 8000) -> None:
        self.page.wait_for_function(
            """() => {
                const locked = document.body.classList.contains('cloud-gate-locked');
                const gateForm = document.getElementById('gateFormBox');
                const gateReady = locked && gateForm && !gateForm.classList.contains('is-waiting');
                const app = document.getElementById('app');
                const appReady = !locked && app && app.innerHTML.trim().length > 20;
                const localLock = document.body.classList.contains('app-locked');
                return gateReady || appReady || localLock;
            }""",
            timeout=timeout_ms,
        )

    def wait_async_js(
        self,
        expr: str,
        arg: Any = _UNSET,
        *,
        timeout_ms: int = 8000,
        poll_ms: int = 150,
    ) -> Any:
        """Poll an async JS predicate via page.evaluate() until truthy.

        Playwright's wait_for_function() checks truthiness synchronously on the
        returned Promise (always truthy on tick 0), turning async predicates
        into no-ops. page.evaluate() properly awaits the Promise per poll.
        """
        deadline = time.monotonic() + max(0.0, timeout_ms / 1000.0)
        last_val: Any = None
        last_err: Exception | None = None
        while True:
            try:
                val = self.page.evaluate(expr) if arg is _UNSET else self.page.evaluate(expr, arg)
                last_val = val
                last_err = None
                if val:
                    return val
            except Exception as exc:
                msg = str(exc)
                if "Execution context was destroyed" in msg or "Cannot find context with specified id" in msg:
                    last_err = exc
                else:
                    raise
            if time.monotonic() >= deadline:
                if last_err is not None:
                    raise TimeoutError(
                        f"wait_async_js timed out after {timeout_ms}ms (last error: {type(last_err).__name__}: {last_err})"
                    ) from last_err
                raise TimeoutError(
                    f"wait_async_js timed out after {timeout_ms}ms (last value: {last_val!r})"
                )
            self.page.wait_for_timeout(poll_ms)

    def wait_extras_cached(
        self,
        assets: tuple[str, ...] | list[str] = ("./toroi.b64",),
        *,
        timeout_ms: int = 8000,
    ) -> Any:
        """Poll Cache Storage until hni-extras-* contains every requested asset."""
        return self.wait_async_js(
            """async (expected) => {
                const ks = await caches.keys();
                const ek = ks.find(k => k.indexOf('hni-extras-') === 0);
                if (!ek) return false;
                const ec = await caches.open(ek);
                for (const asset of expected) {
                    if (!(await ec.match(asset))) return false;
                }
                return ek;
            }""",
            list(assets),
            timeout_ms=timeout_ms,
        )

    def wait_dialog(self, timeout_ms: int = 8000) -> str:
        loc = self.page.locator(".hni-dlg-bd .hni-dlg-msg").first
        loc.wait_for(state="visible", timeout=timeout_ms)
        return loc.inner_text()

    def has_dialog(self) -> bool:
        return self.page.locator(".hni-dlg-bd").count() > 0

    def accept_dialog(self, substr: str | None = None, timeout_ms: int = 8000) -> str:
        msg = self.wait_dialog(timeout_ms=timeout_ms)
        if substr:
            assert substr.lower() in msg.lower(), f"Expected '{substr}' in dialog msg, got: {msg!r}"
        self.page.locator(".hni-dlg-bd .hni-dlg-okbtn").first.click(timeout=max(timeout_ms, 12000))
        self.page.wait_for_timeout(40)
        return msg

    def cancel_dialog(self, substr: str | None = None, timeout_ms: int = 8000) -> str:
        msg = self.wait_dialog(timeout_ms=timeout_ms)
        cancel_btn = self.page.locator(".hni-dlg-bd .hni-dlg-cancel")
        if cancel_btn.count() == 0:
            raise AssertionError(f"Expected confirm dialog with Cancel button, got alert: {msg!r}")
        if substr:
            assert substr.lower() in msg.lower(), f"Expected '{substr}' in dialog msg, got: {msg!r}"
        cancel_btn.first.click(timeout=max(timeout_ms, 12000))
        self.page.wait_for_timeout(40)
        return msg

    def fill_prompt_dialog(self, text: str, substr: str | None = None, timeout_ms: int = 8000) -> str:
        msg = self.wait_dialog(timeout_ms=timeout_ms)
        if substr:
            assert substr.lower() in msg.lower(), f"Expected '{substr}' in dialog msg, got: {msg!r}"
        inp = self.page.locator(".hni-dlg-bd .hni-dlg-inp").first
        inp.fill(text)
        self.page.locator(".hni-dlg-bd .hni-dlg-okbtn").first.click(timeout=max(timeout_ms, 12000))
        self.page.wait_for_timeout(40)
        return msg

    def finish_staff_slip(self, timeout_ms: int = 15000) -> None:
        """V26.5: phiếu mở sau khi chốt không có nút đóng: chọn đủ ca + quản lý nhận rồi bấm Hoàn tất, không in."""
        slip = self.page.locator("#staffSlipModal.open")
        slip.wait_for(state="visible", timeout=timeout_ms)
        self.page.locator("#ssShiftSel").select_option("ca1")
        self.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        self.page.locator("#staffSlipModal .ss-finish-btn").click(timeout=timeout_ms)
        slip.wait_for(state="hidden", timeout=5000)

    def drain_dialogs(self, max_count: int = 10, timeout_ms: int = 8000) -> list[str]:
        msgs: list[str] = []
        for _ in range(max_count):
            if not self.has_dialog():
                break
            msgs.append(self.accept_dialog(timeout_ms=timeout_ms))
        return msgs

    def wait_cloud_synced(self, timeout_ms: int = 12000) -> None:
        self.page.wait_for_function(
            """() => {
                const btn = document.getElementById('btnCloudSync');
                return Boolean(
                    btn
                    && btn.classList.contains('cloud-st-ok')
                    && !btn.classList.contains('cloud-st-wait')
                    && !btn.classList.contains('cloud-st-off')
                );
            }""",
            timeout=timeout_ms,
        )

    def cloud_login(self, login_id: str, password: str, *, shared_machine: bool = False, expect_locked: bool = False, timeout_ms: int = 15000) -> None:
        self.page.locator("#gateFormBox").wait_for(state="visible", timeout=timeout_ms)
        self.page.locator("#gateCloudEmail").fill(login_id)
        self.page.locator("#gateCloudPassword").fill(password)
        chk = self.page.locator("#gateSharedMachineChk")
        if chk.is_checked() != shared_machine:
            chk.click(timeout=timeout_ms)
        self.page.locator("#gateCloudBtn").click(timeout=timeout_ms)
        if expect_locked:
            self.page.wait_for_timeout(350)
            assert "cloud-gate-locked" in (self.page.locator("body").get_attribute("class") or "")
        else:
            self.page.wait_for_function(
                "() => !document.body.classList.contains('cloud-gate-locked') && document.getElementById('app').innerHTML.trim().length > 20",
                timeout=timeout_ms,
            )

    def staff_unlock(self, erp_code: str, expect_error: bool = False) -> None:
        self.page.locator("#staffErpUnlockModal.open").wait_for(state="visible", timeout=12000)
        self.page.locator("#staffErpCodeInput").fill(erp_code)
        self.page.locator("#btnStaffIdentitySubmit").click(timeout=12000)
        if expect_error:
            self.page.wait_for_function(
                "() => (document.getElementById('staffErpModalErr')?.textContent || '').trim().length > 0",
                timeout=5000,
            )
        else:
            self.page.locator("#staffErpUnlockModal.open").wait_for(state="hidden", timeout=12000)
            # Wait past submitStaffErpUnlock's 350ms auto-pull timer so sharedPullRunning settles cleanly
            self.page.wait_for_timeout(480)
            self.drain_dialogs()

    def dismiss_staff_review_if_open(self) -> None:
        self.page.wait_for_timeout(100)
        btn = self.page.locator("#monthStaffReviewModal.open button.btn-green")
        if btn.count() > 0:
            btn.first.click()
            self.page.wait_for_timeout(60)

    def select_date(self, year: int, month: int, day: int) -> None:
        inp_y = self.page.locator("#inpYear")
        if str(inp_y.input_value()) != str(year):
            inp_y.fill(str(year))
            inp_y.dispatch_event("change")
            self.page.wait_for_timeout(60)
        sel_m = self.page.locator("#selMonth")
        if str(sel_m.input_value()) != str(month):
            sel_m.select_option(str(month))
            self.page.wait_for_timeout(60)
        self.dismiss_staff_review_if_open()
        active_pill = self.page.locator(".day-pill.active")
        if active_pill.count() > 0:
            m_act = re.match(r"^(\d+)\b", active_pill.first.inner_text().strip())
            if m_act and int(m_act.group(1)) == day:
                return
        pills = self.page.locator(".day-pill")
        for i in range(pills.count()):
            txt = pills.nth(i).inner_text().strip()
            m = re.match(r"^(\d+)\b", txt)
            if m and int(m.group(1)) == day:
                pills.nth(i).click()
                break
        self.page.wait_for_timeout(60)

    def open_feature_group(self, group_key: str) -> None:
        menu = self.page.locator("#featureDropdownMenu")
        if "open" not in (menu.get_attribute("class") or ""):
            self.page.locator("#btnFeatureMenu").click()
            menu.wait_for(state="visible", timeout=3000)
        head = self.page.locator(f"button.dd-group-head[data-dd-group='{group_key}']")
        if head.get_attribute("aria-expanded") != "true":
            head.click()
            self.page.wait_for_timeout(40)

    def configure_staff_via_ui(self, staff_list: list[dict[str, str]]) -> None:
        self.open_feature_group("cfg")
        self.page.locator("#ddItemStaff").click()
        self.page.locator("#staffPopupBackdrop.open").wait_for(state="visible", timeout=4000)
        for i, st in enumerate(staff_list):
            for k, fld in enumerate(("name", "erpCode", "bccs")):
                inp = self.page.locator("#staffPopupContent tbody tr").nth(i).locator("input").nth(k)
                inp.fill(st[fld])
                inp.press("Tab")
        self.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()
        self.page.locator("#staffPopupBackdrop.open").wait_for(state="hidden", timeout=4000)
        self.page.wait_for_timeout(50)

    def configure_hni23_staff(self) -> None:
        golden = load_golden()
        cur_y = int(self.page.locator("#inpYear").input_value() or "2026")
        cur_m = int(self.page.locator("#selMonth").input_value() or "12")
        mk = f"{cur_y}-{cur_m:02d}"
        staff_meta = [{"name": s["name"], "erpCode": s["erpCode"], "bccs": s["bccs"]} for s in golden["store"]["staff"]] + [
            {"name": f"NV{i+1}", "erpCode": "", "bccs": ""} for i in range(5, 9)
        ]
        snap = {
            "__hni23_snapshot": True,
            "__hni23_month_backup": True,
            "version": "V12.0",
            "savedAt": 1796551200000,
            "db": {
                mk: {
                    "staff": staff_meta,
                    "defaultSatSubmit": "Có",
                    "depositorKey": "toan",
                    "prevERP": 0,
                    "prevDV": 0,
                    "holidays": [],
                    "mergeFrom": 1,
                    "mergeTo": 1,
                    "staffReviewedAt": 1796551200000,
                    "days": {},
                }
            },
        }
        payload = json.dumps(snap, ensure_ascii=False).encode("utf-8")
        self.open_feature_group("bk")
        self.page.locator("#ddGroup-bk button:has-text('Khôi phục dữ liệu')").click()
        self.page.locator("#importJsonModal.open").wait_for(state="visible", timeout=3000)
        with self.page.expect_download(timeout=12000):
            self.page.locator("#importJsonInput").set_input_files(
                {"name": f"hni23_staff_{mk}.json", "mimeType": "application/json", "buffer": payload}
            )
            self.accept_dialog()
        self.accept_dialog()
        self.dismiss_staff_review_if_open()

    def upload_smart_files(self, paths: list[Path | dict[str, Any]]) -> None:
        files_arg: list[Any] = []
        for p in paths:
            if isinstance(p, dict):
                files_arg.append(p)
            else:
                files_arg.append(str(p))
        self.page.locator("#smartMultiFileInput").set_input_files(files_arg)
        self.page.wait_for_timeout(150)

    def upload_single_report(self, report_type: str, file_path: Path | dict[str, Any], *, auto_import: bool = True) -> None:
        self.page.locator("button:has-text('Nạp lẻ')").click()
        self.page.locator(f"#dayUploadMenu button[data-upload-type='{report_type}']").click()
        self.page.locator("#uploadModal.open").wait_for(state="visible", timeout=4000)
        chk = self.page.locator("#chkAutoImportOnFile")
        if chk.is_checked() != auto_import:
            chk.click()
        arg = file_path if isinstance(file_path, dict) else str(file_path)
        self.page.locator("#reportFileInput").set_input_files(arg)
        self.page.wait_for_timeout(180)

    def unlock_report_rows(self) -> None:
        last_err: Exception | None = None
        for _ in range(6):
            sw = self.page.locator("button.rep-switch.is-locked")
            if sw.count() == 0:
                return
            try:
                if sw.first.is_visible():
                    sw.first.click(timeout=4000)
                    self.page.wait_for_timeout(60)
                if self.page.locator("button.rep-switch.is-locked").count() == 0:
                    return
            except Exception as exc:
                last_err = exc
                if self.page.locator("button.rep-switch.is-locked").count() == 0:
                    return
                self.page.wait_for_timeout(150)
        if self.page.locator("button.rep-switch.is-locked").count() > 0:
            if last_err is not None:
                raise last_err
            raise AssertionError("Failed to unlock report rows (button.rep-switch.is-locked remained locked)")

    def _ensure_sec1_row_visible(self, fid: str) -> None:
        inp = self.page.locator(f"input[data-fid='{fid}']")
        if inp.count() == 0:
            chi_tiet = self.page.locator("button.btn-toggle-group:has-text('Chi tiết')")
            for i in range(chi_tiet.count()):
                if chi_tiet.nth(i).is_visible():
                    chi_tiet.nth(i).click()
                    self.page.wait_for_timeout(40)
        if inp.count() == 0:
            zero_tog = self.page.locator("button.btn-toggle-group[data-act-click*='toggleZeroPaymentRows']")
            if zero_tog.count() > 0 and zero_tog.first.is_visible():
                zero_tog.first.click()
                self.page.wait_for_timeout(40)
        if inp.count() == 0:
            other_btn = self.page.locator("button.btn-other-rows")
            if other_btn.count() > 0 and other_btn.first.is_visible():
                txt = other_btn.first.inner_text()
                if "＋" in txt or "+" in txt:
                    other_btn.first.click()
                    self.page.wait_for_timeout(40)

    def enter_sec1_cell(self, day: int, key: str, slot: int, text: str, *, auto_unlock: bool = True, trigger: str = "Enter") -> None:
        fid = f"v-{day}-{key}-{slot}"
        self._ensure_sec1_row_visible(fid)
        inp = self.page.locator(f"input[data-fid='{fid}']")
        if auto_unlock and inp.is_disabled():
            self.unlock_report_rows()
        inp.click()
        inp.fill(text)
        inp.press(trigger)
        self.page.wait_for_timeout(50)

    def close_batch_summary_modal(self, timeout_ms: int = 25000) -> None:
        modal = self.page.locator("#importBatchSummaryModal.open")
        modal.wait_for(state="visible", timeout=timeout_ms)
        modal.locator("button.js-v751-close, button:has-text('Đóng')").first.click()
        modal.wait_for(state="hidden", timeout=5000)

    def lock_day(self, *, force_if_guarded: bool = True, timeout_ms: int = 4000) -> None:
        self.page.locator("button:has-text('Khóa ngày')").first.click()
        self.page.wait_for_timeout(120)
        guard = self.page.locator("#preLockGuardModal.open")
        if force_if_guarded and guard.count() > 0 and guard.first.is_visible():
            btn = self.page.locator("#btnPreLockConfirmForce")
            btn.wait_for(state="visible", timeout=timeout_ms)
            btn.click()
            guard.first.wait_for(state="hidden", timeout=timeout_ms)
            self.page.wait_for_timeout(120)
        self.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=timeout_ms)

    def expand_section(self, sec_key: str) -> None:
        card = self.page.locator(f"#{sec_key}-card.is-collapsed")
        if card.count() > 0:
            card.locator("button.sec-collapse-btn").click()
            self.page.wait_for_timeout(40)

    def enter_denom(self, day: int, slot: int, denom_idx: int, qty: int) -> None:
        self.expand_section("sec2")
        fid = f"sd-{day}-{slot}-{denom_idx}"
        inp = self.page.locator(f"input[data-fid='{fid}']")
        inp.click()
        inp.fill(str(qty))
        inp.press("Enter")
        self.page.wait_for_timeout(30)

    def capture_download(self, trigger_fn: Callable[[], None], timeout_ms: int = 12000) -> tuple[Path, str]:
        with self.page.expect_download(timeout=timeout_ms) as dl_info:
            trigger_fn()
        dl = dl_info.value
        dest = self.tmp_dir / dl.suggested_filename
        dl.save_as(str(dest))
        return dest, dl.suggested_filename

    def get_print_calls(self) -> int:
        return int(self.page.evaluate("() => Number(window.__hniPrintCalls || 0)"))

    def read_sec1_cell(self, day: int, key: str, slot: int) -> str:
        fid = f"v-{day}-{key}-{slot}"
        self._ensure_sec1_row_visible(fid)
        return self.page.locator(f"input[data-fid='{fid}']").input_value()

    def read_sec1_row_total(self, key_label_substr: str) -> str:
        rows = self.page.locator("#sec1-table tbody tr")
        for i in range(rows.count()):
            tr = rows.nth(i)
            if tr.locator("td").count() <= 2:
                continue
            txt = tr.locator("td").first.inner_text()
            if key_label_substr in txt:
                return tr.locator("td").last.inner_text().strip()
        raise AssertionError(f"Row with '{key_label_substr}' not found in #sec1-table")

    def read_kpi_strip_text(self) -> str:
        return self.page.locator(".day-kpi-strip").inner_text()

    def open_ck_dv_modal(self) -> None:
        if not self.page.locator("#ckDvDetailModal.open").is_visible():
            self.page.locator("button.ckdv-ro-badge").click()
            self.page.locator("#ckDvDetailModal.open").wait_for(state="visible", timeout=3000)

    def close_ck_dv_modal_if_open(self) -> None:
        if self.page.locator("#ckDvDetailModal.open").is_visible():
            self.page.locator("#ckDvDetailModal .btn-white:has-text('Đóng')").first.click()
            self.page.locator("#ckDvDetailModal.open").wait_for(state="hidden", timeout=3000)

    def pull_shared_if_needed(self) -> None:
        self.page.wait_for_timeout(450)
        self.drain_dialogs()
        if self.page.locator("#cardPickModal.open").is_visible():
            self.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        btn = self.page.locator("button.shared-pull-btn.has-new")
        ccq_modal = self.page.locator("#bccsCcqModal.open")
        # Máy NV có thể tự nạp báo cáo dùng chung và tự mở bảng CCQ ngay khi dữ liệu về:
        # khi đó dữ liệu đã có, không cần (và không thể) bấm nút nạp nằm dưới lớp modal.
        if ccq_modal.is_visible():
            return
        if btn.count() > 0 and btn.first.is_visible() and not btn.first.is_disabled():
            try:
                btn.first.click(timeout=4000)
            except Exception:
                if ccq_modal.is_visible():
                    return
                raise
            self.page.wait_for_timeout(300)
            self.drain_dialogs()
            if self.page.locator("#cardPickModal.open").is_visible():
                self.page.locator("#cardPickModal button:has-text('Đóng')").first.click()

    def open_card_pick_modal(self) -> None:
        self.drain_dialogs()
        if not self.page.locator("#cardPickModal.open").is_visible():
            self.page.locator("button.card-pick-btn").click()
            self.page.locator("#cardPickModal.open").wait_for(state="visible", timeout=4000)

    def unlock_cloud_setup_tab(self, timeout_ms: int = 12000) -> None:
        self.page.locator("#btnCloudTabSetup").click(timeout=timeout_ms)
        self.page.locator("#cloudTabSetup").wait_for(state="visible", timeout=timeout_ms)
        shield = self.page.locator("#cloudSetupLockShield")
        if shield.count() > 0 and shield.first.is_visible():
            tmp_btn = shield.locator("button:has-text('Tạm hiện cấu hình')")
            if tmp_btn.count() > 0 and tmp_btn.first.is_visible():
                tmp_btn.first.click(timeout=timeout_ms)
                self.accept_dialog(timeout_ms=max(timeout_ms, 15000))
            else:
                pw_btn = shield.locator("button:has-text('Mật khẩu')")
                if pw_btn.count() > 0 and pw_btn.first.is_visible():
                    pw_btn.first.click(timeout=timeout_ms)
        self.page.locator("#cloudSetupFieldsWrap").wait_for(state="visible", timeout=timeout_ms)


class HNI23Harness:
    def __init__(self, web_dir: Path | None = None) -> None:
        self.web_dir = web_dir or resolve_web_dir()
        self.server = HNI23TestServer(self.web_dir)
        self._pw = None
        self._browser: Browser | None = None
        self._tmp_dirs: list[tempfile.TemporaryDirectory[str]] = []

    def _launch_browser(self) -> None:
        if self._pw is None:
            self._pw = sync_playwright().start()
        launch_kw: dict[str, Any] = {
            "headless": True,
            "args": ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
        }
        if CHROME_PATH:
            launch_kw["executable_path"] = CHROME_PATH
        self._browser = self._pw.chromium.launch(**launch_kw)

    def _ensure_browser(self) -> Browser:
        if self._browser is None or not self._browser.is_connected():
            if self._browser is not None:
                try:
                    self._browser.close()
                except Exception:
                    pass
                self._browser = None
            self._launch_browser()
        assert self._browser is not None
        return self._browser

    def __enter__(self) -> "HNI23Harness":
        self.server.start()
        self._launch_browser()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if self._browser:
            try:
                self._browser.close()
            except Exception:
                pass
            self._browser = None
        if self._pw:
            try:
                self._pw.stop()
            except Exception:
                pass
            self._pw = None
        self.server.stop()
        for td in self._tmp_dirs:
            try:
                td.cleanup()
            except Exception:
                pass
        self._tmp_dirs.clear()

    def open_session(
        self,
        *,
        mode: str = "offline",
        ns: MockRTDBNamespace | None = None,
        viewport: tuple[int, int] = (1366, 860),
        has_touch: bool = False,
        offline_network: bool = False,
        allow_http_403: bool = False,
        allow_http_401: bool = False,
        allow_offline_errors: bool = False,
        auto_dismiss_dialogs: bool = False,
        service_workers: str = "block",
        timezone_id: str | None = None,
        now_ms: int | None = None,
        cloud_config_overrides: dict[str, Any] | None = None,
        entry_url: str | None = None,
        user_agent: str | None = None,
    ) -> PageSession:
        browser = self._ensure_browser()
        ns_obj = ns or self.server.create_ns()
        if now_ms is not None and ns is None:
            ns_obj.set_now_ms(int(now_ms))
        td = tempfile.TemporaryDirectory(prefix="hni23_dl_")
        self._tmp_dirs.append(td)
        tmp_path = Path(td.name)

        ctx_kwargs: dict[str, Any] = {
            "viewport": {"width": viewport[0], "height": viewport[1]},
            "accept_downloads": True,
            "has_touch": has_touch,
            "is_mobile": has_touch,
            "service_workers": service_workers,
        }
        if timezone_id:
            ctx_kwargs["timezone_id"] = timezone_id
        if user_agent:
            ctx_kwargs["user_agent"] = user_agent
        ctx = browser.new_context(**ctx_kwargs)
        if now_ms is not None:
            ctx.clock.set_system_time(float(now_ms) / 1000.0)
        elif E2E_CLOCK_OFFSET_MS:
            # Chỉ dời Date/Date.now(); timer vẫn chạy thật.
            ctx.clock.set_system_time(e2e_now_ms() / 1000)
        # Non-invasive window.print & showDirectoryPicker stubs so headless Chrome never hangs/aborts on OS pickers
        ctx.add_init_script(
            """
            window.__hniCspViolations = window.__hniCspViolations || [];
            document.addEventListener("securitypolicyviolation", function(ev) {
              window.__hniCspViolations.push({
                blockedURI: ev.blockedURI || "",
                violatedDirective: ev.violatedDirective || "",
                effectiveDirective: ev.effectiveDirective || ""
              });
            });
            window.print = function() {
              window.__hniPrintCalls = (window.__hniPrintCalls || 0) + 1;
              window.__hniLastPrintClasses = document.body ? document.body.className : "";
              setTimeout(function() {
                try { window.dispatchEvent(new Event("afterprint")); } catch (e) {}
              }, 30);
            };
            // V19.0: kịch bản E2E cũ viết cho khóa sổ bằng tay (đồng hồ ảo 06/12 10:00 -> ngày 2–5 sẽ bị tự khóa 23h).
            // Tắt tự khóa trong E2E; logic chọn ngày tự khóa có unit test riêng (m2: listDaysDueForAutoLock).
            window.__hni23NoAutoLock = true;
            try { delete window.showDirectoryPicker; } catch (e) {}
            try { Object.defineProperty(window, "showDirectoryPicker", { value: undefined, configurable: true, writable: true }); } catch (e) {}
            """
        )

        sdk_files = build_mock_firebase_sdk_files(self.server.base_url, ns_obj.ns)
        base_url = self.server.base_url

        def _rewrite_index_html(html: str) -> str:
            def _repl_cfg(m: re.Match[str]) -> str:
                raw_json = (m.group(2) or "").strip() or "{}"
                if mode == "offline":
                    cfg: dict[str, Any] = {}
                else:
                    try:
                        cfg = json.loads(raw_json)
                        if not isinstance(cfg, dict):
                            cfg = {}
                    except Exception:
                        cfg = {}
                    if mode == "fast_cloud_no_gate":
                        cfg["requireCloudLogin"] = False
                    # V21.0: bản build gắn sẵn Site Key App Check thật; E2E mặc định bỏ đi (như trước V21.0)
                    # để Firebase giả không phải chờ mã App Check. Bài nào cần App Check thì tự đặt qua cloud_config_overrides.
                    cfg.pop("appCheckSiteKey", None)
                if cloud_config_overrides:
                    for k, v in cloud_config_overrides.items():
                        if v is None:
                            cfg.pop(k, None)
                        else:
                            cfg[k] = v
                return m.group(1) + json.dumps(cfg, ensure_ascii=False, separators=(",", ":")) + m.group(3)

            return re.sub(
                r'(<script\s+id="hni23-cloud-config"\s+type="application/json">)(.*?)(</script>)',
                _repl_cfg,
                html,
                count=1,
                flags=re.S,
            )

        def route_handler(route: Route) -> None:
            url = route.request.url
            if url.startswith("https://www.gstatic.com/firebasejs/"):
                if offline_network:
                    route.abort("internetdisconnected")
                    return
                fname = url.rsplit("/", 1)[-1].split("?")[0]
                if fname in sdk_files:
                    route.fulfill(
                        status=200,
                        content_type="application/javascript; charset=utf-8",
                        body=sdk_files[fname],
                    )
                    return
                route.abort("failed")
                return

            m_file_rtdb = re.match(r"^https://mock-rtdb\.firebasedatabase\.app/__mock_rtdb__/([^/]+)(/.*)$", url)
            if m_file_rtdb:
                if offline_network:
                    route.abort("internetdisconnected")
                    return
                if route.request.method == "OPTIONS":
                    route.fulfill(
                        status=204,
                        headers={
                            "Access-Control-Allow-Origin": "*",
                            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                            "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Mock-Uid, X-Firebase-AppCheck",
                        },
                        body="",
                    )
                    return
                req_ns = self.server.get_ns(m_file_rtdb.group(1))
                op_path = m_file_rtdb.group(2)
                try:
                    req_body = json.loads(route.request.post_data or "{}")
                except Exception:
                    req_body = {}
                req_hdrs = {k.lower(): v for k, v in (route.request.headers or {}).items()}
                code, res = _dispatch_mock_rtdb_op(req_ns, op_path, req_hdrs, req_body)
                route.fulfill(
                    status=code,
                    headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"},
                    content_type="application/json; charset=utf-8",
                    body=json.dumps(res, ensure_ascii=False),
                )
                return

            if ".firebasedatabase.app/" in url or ".firebaseio.com/" in url:
                if offline_network:
                    route.abort("internetdisconnected")
                    return
                parsed_rtdb = urllib.parse.urlparse(url)
                if parsed_rtdb.path.endswith(".json"):
                    rtdb_path = urllib.parse.unquote(parsed_rtdb.path[:-5]).strip("/")
                    qs = urllib.parse.parse_qs(parsed_rtdb.query)
                    auth_tok = qs.get("auth", [""])[0].strip()
                    auth_hdr = (route.request.headers or {}).get("authorization", "")
                    uid, auth_time_ms, malformed_auth = _parse_mock_auth(
                        auth_header=auth_hdr or None,
                        query_auth=auth_tok or None,
                    )
                    code, res = ns_obj.handle_get(
                        uid,
                        rtdb_path,
                        auth_time_ms=auth_time_ms,
                        malformed_auth=malformed_auth,
                    )
                    if code != 200:
                        route.fulfill(
                            status=code,
                            content_type="application/json; charset=utf-8",
                            body=json.dumps({"error": res.get("error", "PERMISSION_DENIED")}),
                        )
                        return
                    node = res.get("val")
                    if qs.get("shallow", [""])[0].lower() == "true":
                        payload = {k: True for k in node.keys()} if isinstance(node, dict) else (True if node is not None else None)
                    else:
                        payload = node
                    route.fulfill(
                        status=200,
                        content_type="application/json; charset=utf-8",
                        body=json.dumps(payload),
                    )
                    return

            if url.startswith(base_url):
                parsed = urllib.parse.urlparse(url)
                if parsed.path in ("/", "/index.html") and "vcheck" not in parsed.query:
                    html = _rewrite_index_html((self.web_dir / "index.html").read_text(encoding="utf-8"))
                    route.fulfill(status=200, content_type="text/html; charset=utf-8", body=html)
                    return
                route.continue_()
                return

            if url.startswith("file://"):
                route.continue_()
                return

            if url.startswith("data:") or url.startswith("blob:"):
                route.continue_()
                return

            route.abort("blockedbyclient")

        ctx.route("**/*", route_handler)
        page = ctx.new_page()
        page.set_default_timeout(15000)
        page.set_default_navigation_timeout(20000)

        sess = PageSession(
            page=page,
            context=ctx,
            ns=ns_obj,
            tmp_dir=tmp_path,
            server=self.server,
            allow_http_403=allow_http_403,
            allow_http_401=allow_http_401,
            allow_offline_errors=allow_offline_errors,
        )

        def on_pageerror(err: Any) -> None:
            sess.page_errors.append(str(err))

        def on_console(msg: Any) -> None:
            if msg.type == "error":
                loc = msg.location or {}
                sess.console_errors.append((msg.text, str(loc.get("url") or "")))

        def on_response(resp: Any) -> None:
            if resp.status >= 400 and resp.url.startswith(base_url):
                sess.http_errors.append(f"{resp.url} -> {resp.status}")

        page.on("pageerror", on_pageerror)
        page.on("console", on_console)
        page.on("response", on_response)

        target_url = entry_url or f"{base_url}/index.html"
        page.goto(target_url, wait_until="domcontentloaded")
        sess.wait_ready()
        if auto_dismiss_dialogs:
            sess.drain_dialogs()
        return sess


# ==================== EXPORT VALIDATION HELPERS ====================

def parse_spreadsheetml_xls(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    has_bom = raw.startswith(b"\xef\xbb\xbf")
    text = raw.decode("utf-8-sig")
    root = ET.fromstring(text)
    ns = "{urn:schemas-microsoft-com:office:spreadsheet}"
    sheets: list[dict[str, Any]] = []
    for ws in root.findall(ns + "Worksheet"):
        name = ws.attrib.get(ns + "Name", "")
        rows: list[list[str]] = []
        table = ws.find(ns + "Table")
        if table is not None:
            for tr in table.findall(ns + "Row"):
                row_vals: list[str] = []
                for cell in tr.findall(ns + "Cell"):
                    idx_attr = cell.attrib.get(ns + "Index")
                    if idx_attr:
                        target_idx = int(idx_attr) - 1
                        while len(row_vals) < target_idx:
                            row_vals.append("")
                    data = cell.find(ns + "Data")
                    row_vals.append(data.text if (data is not None and data.text is not None) else "")
                rows.append(row_vals)
        sheets.append({"name": name, "rows": rows})
    return {"has_bom": has_bom, "sheets": sheets, "raw_text": text}


def parse_hd098_xlsx(path: Path) -> dict[str, Any]:
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        ss: list[str] = []
        if "xl/sharedStrings.xml" in names:
            ss_root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
            for si in ss_root.findall(ns + "si"):
                ss.append("".join(t.text or "" for t in si.iter(ns + "t")))
        ws_xml = zf.read("xl/worksheets/sheet1.xml")
        ws_root = ET.fromstring(ws_xml)
        ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
        rows: list[dict[str, Any]] = []
        for r in ws_root.findall(".//" + ns + "row"):
            rc: dict[str, Any] = {}
            for c in r.findall(ns + "c"):
                ref = c.attrib.get("r", "")
                col = "".join(ch for ch in ref if ch.isalpha())
                t = c.attrib.get("t", "")
                f_el = c.find(ns + "f")
                v_el = c.find(ns + "v")
                val = v_el.text if v_el is not None else ""
                if t == "s" and str(val).isdigit():
                    val = ss[int(val)]
                rc[col] = {"v": val, "f": f_el.text if f_el is not None else None}
            rows.append(rc)
    return {"entries": names, "shared_strings": ss, "rows": rows}


def make_in_memory_xlsx(rows: list[tuple[int, dict[str, Any]]], *, filename: str = "inline.xlsx") -> dict[str, Any]:
    """Builds a minimal valid .xlsx FilePayload dict for Playwright set_input_files."""
    ss: list[str] = []
    ss_idx: dict[str, int] = {}

    def add_ss(txt: str) -> int:
        if txt not in ss_idx:
            ss_idx[txt] = len(ss)
            ss.append(txt)
        return ss_idx[txt]

    def col_key(c: str) -> tuple[int, str]:
        n = 0
        for ch in c.upper():
            n = n * 26 + (ord(ch) - 64)
        return (n, c)

    row_xml: list[str] = []
    for rnum, cols in sorted(rows, key=lambda x: x[0]):
        c_xml: list[str] = []
        for col in sorted(cols.keys(), key=col_key):
            val = cols[col]
            ref = f"{col}{rnum}"
            if isinstance(val, str):
                c_xml.append(f'<c r="{ref}" t="s"><v>{add_ss(val)}</v></c>')
            elif isinstance(val, (int, float)) and not isinstance(val, bool):
                c_xml.append(f'<c r="{ref}" t="n"><v>{val}</v></c>')
            elif isinstance(val, tuple) and val[0] == "INLINE_RPH":
                c_xml.append(
                    f'<c r="{ref}" t="inlineStr"><is><t>{xml_escape(str(val[1]))}</t>'
                    f'<rPh sb="0" eb="1"><t>{xml_escape(str(val[2]))}</t></rPh></is></c>'
                )
            elif isinstance(val, tuple) and val[0] == "RPH_SHARED":
                # Put distinct key with ruby directly
                idx = len(ss)
                ss.append(("__RPH__", str(val[1]), str(val[2])))  # type: ignore[arg-type]
                c_xml.append(f'<c r="{ref}" t="s"><v>{idx}</v></c>')
        row_xml.append(f'<row r="{rnum}">' + "".join(c_xml) + "</row>")

    si_xml = []
    for item in ss:
        if isinstance(item, tuple) and item[0] == "__RPH__":
            si_xml.append(f'<si><t>{xml_escape(item[1])}</t><rPh sb="0" eb="1"><t>{xml_escape(item[2])}</t></rPh></si>')
        else:
            si_xml.append(f'<si><t xml:space="preserve">{xml_escape(str(item))}</t></si>')

    ws = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(row_xml)}</sheetData></worksheet>'
    )
    sst = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="{len(ss)}" uniqueCount="{len(ss)}">'
        + "".join(si_xml)
        + "</sst>"
    )
    ct = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
        '</Types>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        '</Relationships>'
    )
    wb = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    wbrels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>'
        '</Relationships>'
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, txt in [
            ("[Content_Types].xml", ct),
            ("_rels/.rels", rels),
            ("xl/workbook.xml", wb),
            ("xl/_rels/workbook.xml.rels", wbrels),
            ("xl/sharedStrings.xml", sst),
            ("xl/worksheets/sheet1.xml", ws),
        ]:
            zi = zipfile.ZipInfo(name, date_time=(2026, 12, 6, 10, 0, 0))
            zf.writestr(zi, txt.encode("utf-8"))
    return {
        "name": filename,
        "mimeType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "buffer": buf.getvalue(),
    }


def parse_money_vn(text: str) -> int:
    s = str(text or "").strip().replace("−", "-")
    m = re.search(r"([+-]?\s*\d[\d.]*)", s)
    if not m:
        raise ValueError(f"Cannot parse VN money from {text!r}")
    cleaned = m.group(1).replace(" ", "").replace(".", "")
    return int(cleaned)


def rects_overlap(a: dict[str, float], b: dict[str, float], pad: float = 0.0) -> bool:
    return not (
        a["right"] <= b["left"] + pad
        or b["right"] <= a["left"] + pad
        or a["bottom"] <= b["top"] + pad
        or b["bottom"] <= a["top"] + pad
    )


def _srgb_channel(c: int) -> float:
    x = c / 255.0
    return x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4


def parse_rgb_css(css_color: str) -> tuple[int, int, int, float]:
    m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)", str(css_color or "").strip())
    if not m:
        return (0, 0, 0, 1.0)
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), float(m.group(4)) if m.group(4) is not None else 1.0)


def contrast_ratio(fg_css: str, bg_css: str) -> float:
    r1, g1, b1, _ = parse_rgb_css(fg_css)
    r2, g2, b2, _ = parse_rgb_css(bg_css)
    l1 = 0.2126 * _srgb_channel(r1) + 0.7152 * _srgb_channel(g1) + 0.0722 * _srgb_channel(b1)
    l2 = 0.2126 * _srgb_channel(r2) + 0.7152 * _srgb_channel(g2) + 0.0722 * _srgb_channel(b2)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)

