#!/usr/bin/env python3
"""
Công cụ phát hành dùng trong CI (.github/workflows/*.yml). Chỉ dùng thư viện chuẩn Python 3.

  check-version [--base-ref origin/master]
      Số phiên bản phải khớp ở app, Worker (worker/src/index.js, worker/package.json).
      Có --base-ref: nếu PR sửa src/ hoặc worker/ thì APP_VERSION phải CAO HƠN bản ở nhánh gốc.
  release-notes --version V12.4 [--out notes.md]
      Lấy mục "## Điểm mới <version>" trong README.md (tìm README.md trước, sau đó CHANGELOG.md) làm ghi chú phát hành.
  post-deploy-check --url https://... --expect V12.4 [--gateway https://...] [--attempts 12 --delay 10]
      Mở trang thật sau deploy: index.html, sw.js (và Gateway /api/health) phải đúng số phiên bản.
  firebase-sdk-check [--latest 13.5.0]
      So FIREBASE_SDK_VER trong app với bản "firebase" mới nhất trên npm. In JSON.
  telegram --text "..."
      Gửi tin nhắn Telegram (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID). Thiếu biến thì bỏ qua, không báo lỗi.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from html import escape as html_escape
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CORE_JS = "src/js/app-version.js"
# Trước V18.0 APP_VERSION nằm ở file này (dùng khi so với nhánh gốc còn bản cũ).
LEGACY_CORE_JS = "src/js/01-core-dialogs-state.js"
SDK_JS = "src/js/modules/pure/app-keys.js"
APP_PATH_PREFIXES = ("src/", "worker/")
USER_AGENT = "hni23-release-tools"


# ---------- Phiên bản ----------

def parse_version(ver: str) -> tuple[int, int]:
    m = re.match(r"^V(\d+)\.([0-5])$", str(ver or "").strip(), re.ASCII)
    if not m:
        raise ValueError(f"Số phiên bản không hợp lệ: {ver!r} (đúng dạng V<lớn>.<0..5>, ví dụ V19.5 -> V20.0)")
    return int(m.group(1)), int(m.group(2))


def app_version_from_text(txt: str) -> str:
    m = re.search(r'const\s+APP_VERSION\s*=\s*"(V[\d.]+)"', txt)
    if not m:
        raise RuntimeError(f"Không tìm thấy APP_VERSION trong {CORE_JS}")
    return m.group(1)


def read_versions(root: Path | None = None) -> dict[str, str]:
    base = ROOT if root is None else root
    app = app_version_from_text((base / CORE_JS).read_text(encoding="utf-8"))
    # V21.2: đọc số từ mã nguồn Worker (worker/hni23-gateway.js là file tự sinh, không commit).
    gw_txt = (base / "worker/src/index.js").read_text(encoding="utf-8")
    m_hdr = re.search(r"HNI23 Cloudflare Worker Gateway \((V[\d.]+)\)", gw_txt)
    m_health = re.search(r'service:\s*"hni23-gateway",\s*version:\s*"(V[\d.]+)"', gw_txt)
    pkg = json.loads((base / "worker/package.json").read_text(encoding="utf-8"))
    pkg_ver = str(pkg.get("version", ""))
    m_pkg = re.match(r"^(\d+)\.(\d+)\.\d+$", pkg_ver)
    return {
        "app": app,
        "worker_header": m_hdr.group(1) if m_hdr else "",
        "worker_health": m_health.group(1) if m_health else "",
        "worker_package": f"V{m_pkg.group(1)}.{m_pkg.group(2)}" if m_pkg else pkg_ver,
    }


def version_consistency_errors(versions: dict[str, str]) -> list[str]:
    app = versions["app"]
    labels = {
        "worker_header": "worker/src/index.js (dòng đầu)",
        "worker_health": "worker/src/index.js (/api/health version)",
        "worker_package": "worker/package.json",
    }
    return [f"{labels[k]} = {versions[k] or '(không thấy)'} nhưng APP_VERSION = {app}"
            for k in labels if versions[k] != app]


def needs_bump(changed_files: list[str]) -> bool:
    return any(f.startswith(APP_PATH_PREFIXES) for f in changed_files)


def bump_errors(base_ver: str, head_ver: str, changed_files: list[str]) -> list[str]:
    if not needs_bump(changed_files):
        return []
    try:
        head_t = parse_version(head_ver)
        base_t = parse_version(base_ver)
    except ValueError as e:
        return [str(e)]
    if head_t <= base_t:
        return [f"PR có sửa mã app (src/ hoặc worker/) nhưng APP_VERSION = {head_ver} không cao hơn bản đang chạy {base_ver}. "
                f"Hãy nâng số: python3 build.py --bump (rồi sửa số ở worker/src/index.js, worker/package.json)."]
    return []


def _git(*args: str) -> str:
    return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout


def cmd_check_version(args) -> int:
    versions = read_versions()
    errors = version_consistency_errors(versions)
    print(f"APP_VERSION = {versions['app']}")
    head_valid = True
    try:
        parse_version(versions["app"])
    except ValueError as e:
        errors.append(str(e))
        head_valid = False
    if args.base_ref:
        try:
            base_src = _git("show", f"{args.base_ref}:{CORE_JS}")
        except subprocess.CalledProcessError:
            base_src = _git("show", f"{args.base_ref}:{LEGACY_CORE_JS}")
        base_ver = app_version_from_text(base_src)
        changed = [ln for ln in _git("diff", "--name-only", f"{args.base_ref}...HEAD").splitlines() if ln.strip()]
        print(f"Bản ở {args.base_ref} = {base_ver}; số file đổi = {len(changed)}; có sửa mã app = {needs_bump(changed)}")
        if head_valid:
            errors += bump_errors(base_ver, versions["app"], changed)
    for e in errors:
        print(f"::error::{e}")
    if not errors:
        print("✓ Số phiên bản hợp lệ")
    return 1 if errors else 0


# ---------- Ghi chú phát hành ----------

def extract_release_notes(readme_txt: str, version: str, source_name: str = "README.md") -> str:
    normalized = readme_txt.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    m = re.search(rf"^## Điểm mới {re.escape(version)}\s*$([\s\S]*?)(?=^## |\Z)", normalized, re.M)
    if not m or not m.group(1).strip():
        raise RuntimeError(f"{source_name} chưa có mục '## Điểm mới {version}'")
    return m.group(1).strip() + "\n"


def resolve_release_notes(version: str, root: Path | None = None) -> str:
    base = ROOT if root is None else root
    for rel in ("README.md", "CHANGELOG.md"):
        fp = base / rel
        if not fp.is_file():
            continue
        try:
            return extract_release_notes(fp.read_text(encoding="utf-8-sig"), version, source_name=rel)
        except RuntimeError:
            continue
    raise RuntimeError(f"README.md và CHANGELOG.md chưa có mục '## Điểm mới {version}'")


def cmd_release_notes(args) -> int:
    notes = resolve_release_notes(args.version)
    if args.out:
        Path(args.out).write_text(notes, encoding="utf-8")
    else:
        sys.stdout.write(notes)
    return 0


# ---------- Kiểm tra sau deploy ----------

def http_get(url: str, timeout: float = 20.0) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "Pragma": "no-cache", "User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")


def _bust(url: str, token: str) -> str:
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}deploy_check={urllib.parse.quote(token)}"


def check_site_once(base_url: str, expect: str, gateway_url: str | None, getter=http_get, token: str = "0") -> list[str]:
    base = base_url.rstrip("/")
    problems: list[str] = []
    st, html = getter(_bust(base + "/", token))
    if st != 200:
        problems.append(f"Trang chính trả HTTP {st}")
    elif f"({expect})</title>" not in html:
        m = re.search(r"\((V[\d.]+)\)</title>", html)
        problems.append(f"Trang chính đang chạy {m.group(1) if m else 'không rõ bản'}, cần {expect}")
    st, sw = getter(_bust(base + "/sw.js", token))
    if st != 200:
        problems.append(f"sw.js trả HTTP {st}")
    elif expect not in sw:
        problems.append(f"sw.js chưa có {expect}")
    if gateway_url:
        st, body = getter(_bust(gateway_url.rstrip("/") + "/api/health", token))
        try:
            data = json.loads(body)
        except ValueError:
            data = {}
        if st != 200 or not data.get("ok"):
            problems.append(f"Gateway /api/health trả HTTP {st}")
        elif data.get("version") != expect:
            problems.append(f"Gateway đang chạy {data.get('version')}, cần {expect}")
    return problems


def cmd_post_deploy_check(args) -> int:
    problems: list[str] = []
    for attempt in range(1, args.attempts + 1):
        problems = check_site_once(args.url, args.expect, args.gateway, token=f"{int(time.time())}-{attempt}")
        if not problems:
            print(f"✓ Lần {attempt}: trang thật{' và Gateway' if args.gateway else ''} đúng {args.expect}")
            return 0
        print(f"Lần {attempt}/{args.attempts}: " + "; ".join(problems), flush=True)
        if attempt < args.attempts:
            time.sleep(args.delay)
    for p in problems:
        print(f"::error::{p}")
    return 1


# ---------- Firebase SDK ----------

def app_firebase_sdk_version(root: Path | None = None) -> str:
    base = ROOT if root is None else root
    m = re.search(r'const FIREBASE_SDK_VER\s*=\s*"([^"]+)"', (base / SDK_JS).read_text(encoding="utf-8"))
    if not m:
        raise RuntimeError(f"Không tìm thấy FIREBASE_SDK_VER trong {SDK_JS}")
    return m.group(1)


def semver_tuple(v: str) -> tuple[int, ...]:
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)$", str(v).strip())
    if not m:
        raise ValueError(f"Phiên bản npm không hợp lệ: {v!r}")
    return tuple(int(x) for x in m.groups())


def cmd_firebase_sdk_check(args) -> int:
    current = app_firebase_sdk_version()
    latest = args.latest
    if not latest:
        st, body = http_get("https://registry.npmjs.org/firebase/latest")
        if st != 200:
            print(f"::error::npm registry trả HTTP {st}")
            return 1
        latest = json.loads(body)["version"]
    newer = semver_tuple(latest) > semver_tuple(current)
    out = {"current": current, "latest": latest, "newer": newer,
           "major": semver_tuple(latest)[0] > semver_tuple(current)[0]}
    print(json.dumps(out))
    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a", encoding="utf-8") as f:
            for k, v in out.items():
                f.write(f"{k}={str(v).lower() if isinstance(v, bool) else v}\n")
    return 0


# ---------- Telegram ----------

def build_telegram_request(token: str, chat_id: str, text: str) -> urllib.request.Request:
    body = json.dumps({"chat_id": chat_id, "text": text[:4000], "disable_web_page_preview": True}).encode("utf-8")
    return urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
        method="POST",
    )


def cmd_telegram(args) -> int:
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("TELEGRAM_CHAT_ID", "").strip()
    if not token or not chat_id:
        print("Chưa cấu hình TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID, bỏ qua thông báo.")
        return 0
    try:
        with urllib.request.urlopen(build_telegram_request(token, chat_id, args.text), timeout=20) as res:
            print(f"✓ Đã gửi Telegram (HTTP {res.status})")
    except urllib.error.HTTPError as e:
        # Không làm hỏng cả lần chạy CI chỉ vì gửi tin nhắn lỗi.
        print(f"::warning::Gửi Telegram lỗi HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:300]}")
    except urllib.error.URLError as e:
        print(f"::warning::Gửi Telegram lỗi: {e.reason}")
    return 0


# V14.2: BẢN XEM THỬ của PR không được đụng dữ liệu Firebase thật.
# - Có biến PREVIEW_FIREBASE_CONFIG (JSON cấu hình 1 project Firebase thử riêng) -> bản xem thử dùng project đó.
# - Không có -> bỏ cấu hình Cloud: bản xem thử chỉ lưu trên máy đang mở link (an toàn, không đồng bộ).
# Luôn gắn dải đỏ "BẢN XEM THỬ" ở cuối màn hình.
CLOUD_CFG_RE = re.compile(r'(<script id="hni23-cloud-config" type="application/json">)(.*?)(</script>)', re.S)


def make_preview_html(html: str, pr: str, preview_cfg_raw: str | None) -> tuple[str, str]:
    cfg_txt = "{}"
    mode = "local"
    raw = (preview_cfg_raw or "").strip()
    if raw:
        cfg = json.loads(raw)
        if not isinstance(cfg, dict) or not cfg.get("apiKey") or not cfg.get("databaseURL"):
            raise ValueError("PREVIEW_FIREBASE_CONFIG phải là JSON có apiKey và databaseURL")
        cfg_txt = json.dumps(cfg, ensure_ascii=False, separators=(",", ":"))
        mode = "test-project"
    if not CLOUD_CFG_RE.search(html):
        raise ValueError("Không thấy <script id=\"hni23-cloud-config\"> trong index.html")
    out = CLOUD_CFG_RE.sub(lambda m: m.group(1) + cfg_txt.replace("</", "<\\/") + m.group(3), html, count=1)
    note = "dùng Firebase THỬ riêng" if mode == "test-project" else "chỉ lưu trên máy này, không nối Cloud"
    banner = (
        '<div id="hni23-preview-banner" style="position:fixed;left:0;right:0;bottom:0;z-index:2147483000;'
        'background:#b91c1c;color:#fff;text-align:center;font:700 12px/1.6 system-ui,sans-serif;pointer-events:none;">'
        f'BẢN XEM THỬ PR #{html_escape(str(pr))} — {note}, không ảnh hưởng số liệu thật</div>'
    )
    out, n = re.subn(r"(<body[^>]*>)", lambda m: m.group(1) + banner, out, count=1)
    if not n:
        raise ValueError("Không thấy thẻ <body> trong index.html")
    out = re.sub(r"<title>", "<title>[THỬ] ", out, count=1)
    return out, mode


def cmd_make_preview(args) -> int:
    idx = Path(args.web_dir) / "index.html"
    html = idx.read_text(encoding="utf-8")
    out, mode = make_preview_html(html, args.pr, os.environ.get("PREVIEW_FIREBASE_CONFIG", ""))
    idx.write_text(out, encoding="utf-8")
    print(f"Bản xem thử PR #{args.pr}: {'project Firebase thử' if mode == 'test-project' else 'chỉ lưu trên máy (không nối Cloud thật)'}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Công cụ phát hành Chốt Tiền HNI23")
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("check-version")
    s.add_argument("--base-ref", default=None)
    s.set_defaults(fn=cmd_check_version)
    s = sub.add_parser("release-notes")
    s.add_argument("--version", required=True)
    s.add_argument("--out", default=None)
    s.set_defaults(fn=cmd_release_notes)
    s = sub.add_parser("post-deploy-check")
    s.add_argument("--url", required=True)
    s.add_argument("--expect", required=True)
    s.add_argument("--gateway", default=None)
    s.add_argument("--attempts", type=int, default=12)
    s.add_argument("--delay", type=float, default=10.0)
    s.set_defaults(fn=cmd_post_deploy_check)
    s = sub.add_parser("firebase-sdk-check")
    s.add_argument("--latest", default=None)
    s.set_defaults(fn=cmd_firebase_sdk_check)
    s = sub.add_parser("make-preview")
    s.add_argument("--web-dir", required=True)
    s.add_argument("--pr", required=True)
    s.set_defaults(fn=cmd_make_preview)
    s = sub.add_parser("telegram")
    s.add_argument("--text", required=True)
    s.set_defaults(fn=cmd_telegram)
    args = p.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    raise SystemExit(main())
