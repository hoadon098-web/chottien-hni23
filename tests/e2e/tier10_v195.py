#!/usr/bin/env python3
"""
Tier 10: V19.5 Hardening, Refactoring, Modular Splitting & Runtime Invariants (58 checks).
Covers:
  F32 (V195-SW)    — Persistent EXTRAS_CACHE, on-demand toroi.b64/html2canvas, offline & SW upgrade survival (10)
  F33 (V195-PWA)   — 14-file Web PWA bundle, UI count accuracy, portable HTML scrubbing, inpRemindMinute=00 (10)
  F34 (V195-TZ)    — UTC+7 (Asia/Ho_Chi_Minh) calendar/cutoff parity under America/Los_Angeles, Asia/Tokyo, UTC (10)
  F35 (V195-AUTH)  — Real kick enforcement, RTDB rules parity, optional App Check, resolve-alias, file:// fallback, retention (10)
  F36 (V195-SPLIT) — Lazy-loaded JS chunks across HTTP, SW offline, file:// unzipped, standalone 1-file HTML, CSP/concurrency (10)
  Tier 3 Pairwise  — T10-T3-01..03 (3)
  Tier 4 Scenarios — T10-T4-01..05 (5)

Strictly opaque-box browser UI, HTTP, Cache Storage, and DOM interactions.
"""

from __future__ import annotations

import base64
import gzip
import hashlib
import json
import re
import shutil
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from harness import (
    BASELINE_DIR,
    HNI23Harness,
    PageSession,
    _make_mock_jwt,
    make_in_memory_xlsx,
    parse_money_vn,
    parse_spreadsheetml_xls,
)
from tier4_scenarios import _seed_cloud_roles

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]

ZALO_IOS_UA = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo"
)

HNI_PWA_FILES_ALL = (
    "index.html",
    "app-core.js",
    "sw.js",
    "manifest.webmanifest",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "apple-touch-icon.png",
    "toroi.b64",
    "hni-fonts.css",
    "html2canvas.min.js",
    "chunk-reports.js",
    "chunk-export.js",
    "chunk-admin.js",
)

# 2026-12-06 20:00:00Z == 2026-12-06 12:00 PST (America/Los_Angeles) == 2026-12-07 03:00 VN (UTC+7)
MS_LA_D6_VN_D7 = int(datetime(2026, 12, 6, 20, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)
# 2026-12-06 16:30:00Z == 2026-12-06 08:30 PST (LA) == 2026-12-07 01:30 JST (Tokyo) == 2026-12-06 23:30 VN
MS_VN_2330_D6 = int(datetime(2026, 12, 6, 16, 30, 0, tzinfo=timezone.utc).timestamp() * 1000)
# 2026-12-31 18:00:00Z == 2026-12-31 10:00 PST (LA) == 2027-01-01 01:00 VN
MS_LA_DEC31_VN_JAN1 = int(datetime(2026, 12, 31, 18, 0, 0, tzinfo=timezone.utc).timestamp() * 1000)


# ==================== SHARED HELPERS ====================

def _http_post_json(
    url: str,
    body: dict[str, Any],
    *,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req_hdrs = {"Content-Type": "application/json"}
    if headers:
        req_hdrs.update(headers)
    req = urllib.request.Request(url, data=data, headers=req_hdrs, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read().decode("utf-8")
            return int(resp.status), json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8")
        try:
            parsed = json.loads(raw) if raw else {}
        except Exception:
            parsed = {"raw": raw}
        return int(exc.code), parsed


def _get_jwt(sess: PageSession) -> str:
    tok = sess.page.evaluate(
        """async () => {
            const apps = window.firebase && window.firebase.apps ? window.firebase.apps : [];
            const app = apps.find(a => a && a.auth && a.auth().currentUser) || apps[0];
            if (!app || !app.auth().currentUser) return '';
            return await app.auth().currentUser.getIdToken();
        }"""
    )
    assert isinstance(tok, str) and tok.count(".") == 2, f"Expected 3-part JWT, got {tok!r}"
    return tok


def _register_sw(sess: PageSession, *, scoped: bool = False) -> None:
    sw_url = f"./sw.js?ns={urllib.parse.quote(sess.ns.ns)}" if scoped else "./sw.js"
    sess.page.evaluate(
        """async (url) => {
            await navigator.serviceWorker.register(url, { updateViaCache: 'none' });
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller) {
                await new Promise((resolve) => {
                    const onCtrl = () => {
                        if (navigator.serviceWorker.controller) {
                            navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
                            resolve();
                        }
                    };
                    navigator.serviceWorker.addEventListener('controllerchange', onCtrl);
                    setTimeout(resolve, 4000);
                });
            }
        }""",
        sw_url,
    )
    sess.page.wait_for_function("() => Boolean(navigator.serviceWorker.controller)", timeout=8000)
    sess.page.wait_for_timeout(100)


def _update_sw_and_wait_activated(sess: PageSession, expected_cache: str, timeout_ms: int = 12000) -> None:
    ok = sess.page.evaluate(
        """async ([expectedCache, timeoutMs]) => {
            const reg = await navigator.serviceWorker.getRegistration('./');
            if (!reg) throw new Error('Missing SW registration');
            const prevCtrl = navigator.serviceWorker.controller;
            let newSw = null;
            let ctrlChanged = false;
            let resolveDone;
            const donePromise = new Promise(r => { resolveDone = r; });

            const checkReady = async () => {
                const sw = newSw || reg.active;
                const curCtrl = navigator.serviceWorker.controller;
                if (!sw || sw.state !== 'activated') return false;
                if (!ctrlChanged && (!curCtrl || curCtrl === prevCtrl)) return false;
                const ks = await caches.keys();
                if (!ks.includes(expectedCache)) return false;
                const c = await caches.open(expectedCache);
                const hasRoot = Boolean(await c.match('./'));
                const hasExport = Boolean(await c.match('./chunk-export.js'));
                const hasReports = Boolean(await c.match('./chunk-reports.js'));
                const hasAdmin = Boolean(await c.match('./chunk-admin.js'));
                if (hasRoot && hasExport && hasReports && hasAdmin) {
                    resolveDone(true);
                    return true;
                }
                return false;
            };

            const onCtrl = () => {
                if (navigator.serviceWorker.controller && navigator.serviceWorker.controller !== prevCtrl) {
                    ctrlChanged = true;
                    void checkReady();
                }
            };
            navigator.serviceWorker.addEventListener('controllerchange', onCtrl);

            const trackWorker = (sw) => {
                if (!sw) return;
                newSw = sw;
                sw.addEventListener('statechange', () => { void checkReady(); });
                void checkReady();
            };
            const onUpdateFound = () => {
                trackWorker(reg.installing || reg.waiting);
            };
            reg.addEventListener('updatefound', onUpdateFound);

            await reg.update();
            if (!newSw && (reg.installing || reg.waiting)) {
                trackWorker(reg.installing || reg.waiting);
            }
            void checkReady();

            const pollTimer = setInterval(() => { void checkReady(); }, 50);
            const timeoutPromise = new Promise(r => setTimeout(() => r(false), timeoutMs));
            try {
                return await Promise.race([donePromise, timeoutPromise]);
            } finally {
                clearInterval(pollTimer);
                navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
                reg.removeEventListener('updatefound', onUpdateFound);
            }
        }""",
        [expected_cache, timeout_ms],
    )
    assert ok, f"SW upgrade to {expected_cache} did not activate and precache within {timeout_ms}ms"


def _dump_caches(sess: PageSession) -> dict[str, list[str]]:
    return sess.page.evaluate(
        """async () => {
            const keys = await caches.keys();
            const out = {};
            for (const k of keys) {
                const c = await caches.open(k);
                const reqs = await c.keys();
                out[k] = reqs.map(r => r.url).sort();
            }
            return out;
        }"""
    )


def _cache_urls_for(cache_map: dict[str, list[str]], predicate: Callable[[str], bool]) -> dict[str, list[str]]:
    return {k: urls for k, urls in cache_map.items() if predicate(k)}


def _has_url_suffix(cache_map: dict[str, list[str]], suffix: str) -> list[str]:
    hits: list[str] = []
    for k, urls in cache_map.items():
        for u in urls:
            clean = u.split("?")[0]
            if clean.endswith(suffix):
                hits.append(k)
    return hits


def _trigger_zalo_pdf_print(sess: PageSession) -> Path:
    sess.page.locator("#print-zone button:has-text('In giấy nộp tiền')").click()
    sess.page.locator(".hni-dlg-bd .hni-dlg-okbtn:has-text('In / Chia sẻ')").wait_for(state="visible", timeout=45000)
    dl_path, fname = sess.capture_download(
        lambda: sess.page.locator(".hni-dlg-bd .hni-dlg-okbtn:has-text('In / Chia sẻ')").click(),
        timeout_ms=30000,
    )
    assert fname.endswith(".pdf"), f"Expected .pdf download, got {fname!r}"
    assert dl_path.read_bytes().startswith(b"%PDF-"), "Downloaded PDF missing %PDF- header"
    return dl_path


def _assert_solo_no_runtime_errors(sess: PageSession) -> None:
    """In zero-sibling standalone file:// HTML tests, ignore only optional external ./hni-fonts.css 404."""
    sess.console_errors = [
        (txt, loc)
        for txt, loc in sess.console_errors
        if not (loc.endswith("/hni-fonts.css") and "ERR_FILE_NOT_FOUND" in txt)
    ]
    sess.assert_no_runtime_errors()


def _assert_offline_reload_ok(sess: PageSession) -> None:
    """After intentional set_offline(True) reload, allow only expected /api/load & ?vcheck= offline errors."""
    sess.console_errors = [
        (txt, loc)
        for txt, loc in sess.console_errors
        if not (
            (loc.endswith("/api/load") or "vcheck=" in loc or loc == "")
            and ("ERR_FAILED" in txt or "ERR_INTERNET_DISCONNECTED" in txt or "Failed to load resource" in txt)
        )
    ]
    sess.http_errors = [
        h for h in sess.http_errors
        if not ("/api/load -> " in h or "vcheck=" in h)
    ]
    sess.allow_offline_errors = False
    sess.assert_no_runtime_errors()


def _collect_pwa_bundle_download(sess: PageSession, trigger_fn: Callable[[], None]) -> list[str]:
    downloads: list[str] = []

    def _on_dl(dl: Any) -> None:
        dl.save_as(str(sess.tmp_dir / dl.suggested_filename))
        downloads.append(dl.suggested_filename)

    sess.page.on("download", _on_dl)
    try:
        trigger_fn()
        sess.page.wait_for_function("() => document.querySelectorAll('.hni-dlg-bd').length > 0", timeout=40000)
        sess.accept_dialog()
        sess.page.wait_for_timeout(300)
    finally:
        try:
            sess.page.remove_listener("download", _on_dl)
        except Exception:
            pass
    return downloads


def _make_standalone_offline_html(web_dir: Path, dest_dir: Path, *, filename: str = "portable.html") -> Path:
    html = (web_dir / "index.html").read_text(encoding="utf-8")
    html = re.sub(
        r'(<script\s+id="hni23-cloud-config"\s+type="application/json">)(.*?)(</script>)',
        r"\1{}\3",
        html,
        count=1,
        flags=re.S,
    )
    # V22.3: index.html bản web không nhúng 3 khối tải lười; file HTML đơn lẻ được nhúng lại giống nút xuất bộ file web
    # (embedChunksForStandalone trong print-export-storage/08b-portable-export-slips.js).
    tags = ""
    for cp in sorted(web_dir.glob("chunk-*.js")):
        short = cp.stem.removeprefix("chunk-")
        if f'id="hni23-chunk-{short}"' in html:
            continue
        code = cp.read_text(encoding="utf-8").rstrip("\n").encode("utf-8")
        tags += f'<script id="hni23-chunk-{short}" type="application/octet-stream">{base64.b64encode(gzip.compress(code, mtime=0)).decode("ascii")}</script>'
    # V23.2: mã lõi ở app-core.js -> nhúng thẳng + thêm mã băm vào CSP (giống inlineCoreScript).
    core = (web_dir / "app-core.js").read_text(encoding="utf-8").rstrip("\n")
    core_hash = "'sha256-" + base64.b64encode(hashlib.sha256(core.encode("utf-8")).digest()).decode("ascii") + "'"
    html = re.sub(r'<script id="hniCoreScript" src="[^"]*"[^>]*></script>', lambda _m: f'<script id="hniCoreScript">{core}</script>', html, count=1)
    html = html.replace("script-src 'self' ", f"script-src 'self' {core_hash} ", 1)
    if tags:
        html = html.replace('<script id="hni23-cloud-config"', tags + '<script id="hni23-cloud-config"', 1)
    dest = dest_dir / filename
    dest.write_text(html, encoding="utf-8")
    return dest


def _set_gateway_url_via_ui(admin: PageSession, ns_name: str, *, notify: bool = False) -> None:
    admin.page.locator("#btnCloudSync").click()
    admin.unlock_cloud_setup_tab()
    admin.page.locator("#inpGatewayUrl").fill(f"/__mock_gateway__/{ns_name}")
    chk = admin.page.locator("#chkNotifyEnabled")
    if chk.is_checked() != notify:
        chk.click()
    admin.page.locator("button:has-text('Lưu cấu hình Gateway')").click()
    admin.page.wait_for_function(
        "() => (document.getElementById('gwNotifyStatusMsg')?.innerText || '').includes('Đã lưu')",
        timeout=6000,
    )


def _setup_offline_staff(sess: PageSession, day: int = 1) -> None:
    sess.configure_hni23_staff()
    sess.select_date(2026, 12, day)


# ==================== F32 (V195-SW): Persistent EXTRAS_CACHE & On-Demand Assets ====================

def t10_f32_t1_01(h: HNI23Harness) -> None:
    # Clean SW install & Staff boot MUST NOT upfront-download or cache toroi.b64 / html2canvas.min.js
    ns = h.server.create_ns("t10_f32_t1_01")
    _seed_cloud_roles(ns, staff_slot="4")
    net_reqs: list[str] = []
    s = h.open_session(mode="cloud_gate", ns=ns, service_workers="allow")
    try:
        s.page.on("request", lambda req: net_reqs.append(req.url))
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        _register_sw(s)
        cache_map = _dump_caches(s)
        shell_caches = _cache_urls_for(cache_map, lambda k: k.startswith("hni23-"))
        assert shell_caches, f"Expected versioned hni23-* shell cache, got {cache_map}"
        assert _has_url_suffix(shell_caches, "/manifest.webmanifest"), f"Shell missing manifest: {shell_caches}"
        assert not _has_url_suffix(cache_map, "/toroi.b64"), f"toroi.b64 must NOT be precached on install/Staff login: {cache_map}"
        assert not _has_url_suffix(cache_map, "/html2canvas.min.js"), f"html2canvas.min.js must NOT be precached on install/Staff login: {cache_map}"
        assert not any("toroi.b64" in u or "html2canvas.min.js" in u for u in net_reqs), net_reqs
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f32_t1_02(h: HNI23Harness) -> None:
    # Manager opens Tờ rơi online -> fetches & caches toroi.b64 in persistent EXTRAS_CACHE (outside hni23-V*)
    s = h.open_session(mode="offline", service_workers="allow")
    try:
        _register_sw(s)
        pre = _dump_caches(s)
        assert not _has_url_suffix(pre, "/toroi.b64"), f"toroi.b64 unexpectedly precached: {pre}"
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        s.wait_extras_cached(("./toroi.b64",), timeout_ms=8000)
        post = _dump_caches(s)
        toroi_caches = _has_url_suffix(post, "/toroi.b64")
        assert toroi_caches, f"toroi.b64 was not cached after opening Tờ rơi: {post}"
        assert all(not k.startswith("hni23-") for k in toroi_caches), f"toroi.b64 must live in persistent extras cache, not versioned shell cache: {toroi_caches}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f32_t1_03(h: HNI23Harness) -> None:
    # Zalo UA PDF print loads html2canvas.min.js on demand, caches it in persistent EXTRAS_CACHE, and generates PDF
    s = h.open_session(mode="offline", service_workers="allow", user_agent=ZALO_IOS_UA)
    try:
        _setup_offline_staff(s, 6)
        _register_sw(s)
        pre = _dump_caches(s)
        assert not _has_url_suffix(pre, "/html2canvas.min.js"), f"html2canvas unexpectedly precached: {pre}"
        s.enter_sec1_cell(6, "erp", 0, "1000000")
        s.enter_denom(6, 0, 0, 2)
        _trigger_zalo_pdf_print(s)
        s.wait_extras_cached(("./html2canvas.min.js",), timeout_ms=8000)
        post = _dump_caches(s)
        h2c_caches = _has_url_suffix(post, "/html2canvas.min.js")
        assert h2c_caches, f"html2canvas.min.js was not cached after PDF print: {post}"
        assert all(not k.startswith("hni23-") for k in h2c_caches), f"html2canvas must live in persistent extras cache, not versioned shell cache: {h2c_caches}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f32_t1_04(h: HNI23Harness) -> None:
    # Offline reload after warming Tờ rơi + PDF print works completely offline
    s = h.open_session(mode="offline", service_workers="allow", user_agent=ZALO_IOS_UA)
    try:
        _setup_offline_staff(s, 6)
        _register_sw(s)
        s.enter_sec1_cell(6, "erp", 0, "1000000")
        s.enter_denom(6, 0, 0, 2)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        _trigger_zalo_pdf_print(s)
        s.wait_extras_cached(("./toroi.b64", "./html2canvas.min.js"), timeout_ms=8000)

        s.context.set_offline(True)
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        s.select_date(2026, 12, 6)
        assert parse_money_vn(s.read_sec1_cell(6, "erp", 0)) == 1000000
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        _trigger_zalo_pdf_print(s)
        _assert_offline_reload_ok(s)
    finally:
        s.close()


def t10_f32_t1_05(h: HNI23Harness) -> None:
    # SW upgrade (CACHE bump) deletes old hni23-* shell cache while preserving FONT_CACHE & EXTRAS_CACHE offline
    s = h.open_session(mode="offline", service_workers="allow", user_agent=ZALO_IOS_UA)
    try:
        _setup_offline_staff(s, 6)
        _register_sw(s, scoped=True)
        s.enter_sec1_cell(6, "erp", 0, "1000000")
        s.enter_denom(6, 0, 0, 2)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        _trigger_zalo_pdf_print(s)
        s.wait_extras_cached(("./toroi.b64", "./html2canvas.min.js"), timeout_ms=8000)

        old_caches = _dump_caches(s)
        old_shell_keys = [k for k in old_caches if k.startswith("hni23-")]
        old_extras_keys = _has_url_suffix(old_caches, "/toroi.b64")
        assert old_shell_keys and old_extras_keys and all(not k.startswith("hni23-") for k in old_extras_keys), old_caches

        sw_orig = (h.web_dir / "sw.js").read_text(encoding="utf-8")
        sw_next = re.sub(r'const\s+CACHE\s*=\s*"[^"]+"', 'const CACHE = "hni23-V99.9"', sw_orig, count=1)
        assert sw_next != sw_orig, "Could not bump CACHE constant in sw.js"

        with h.server.override_sw_js(sw_next, ns=s.ns.ns):
            _update_sw_and_wait_activated(s, "hni23-V99.9")

            new_caches = _dump_caches(s)
            assert "hni23-V99.9" in new_caches, f"Upgraded shell cache missing: {new_caches}"
            for ok in old_shell_keys:
                if ok != "hni23-V99.9":
                    assert ok not in new_caches, f"Old shell cache {ok} was not pruned on upgrade: {new_caches}"
            assert _has_url_suffix(new_caches, "/toroi.b64") == old_extras_keys, f"EXTRAS_CACHE lost across SW upgrade: {new_caches}"
            assert _has_url_suffix(new_caches, "/html2canvas.min.js") == old_extras_keys, f"html2canvas lost across SW upgrade: {new_caches}"
            assert _has_url_suffix(new_caches, "/hni-fonts.css"), f"FONT_CACHE lost across SW upgrade: {new_caches}"

            s.context.set_offline(True)
            s.page.reload(wait_until="domcontentloaded")
            s.wait_ready()
            s.page.locator("#btnFeatureMenu").click()
            s.page.locator("#ddItemToRoi").click()
            s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
            s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
            s.page.keyboard.press("Escape")
            s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
            _assert_offline_reload_ok(s)
    finally:
        s.close()


def t10_f32_t2_01(h: HNI23Harness) -> None:
    # Offline Staff user who never opens Tờ rơi/PDF works offline after reload without downloading extras
    ns = h.server.create_ns("t10_f32_t2_01")
    _seed_cloud_roles(ns, staff_slot="4")
    s = h.open_session(mode="cloud_gate", ns=ns, service_workers="allow", allow_offline_errors=True)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        _register_sw(s)
        c_before = _dump_caches(s)
        assert not _has_url_suffix(c_before, "/toroi.b64") and not _has_url_suffix(c_before, "/html2canvas.min.js"), c_before
        s.context.set_offline(True)
        s.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        if s.page.locator("#staffErpUnlockModal.open").is_visible():
            s.staff_unlock("849901")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "cuoc", 4, "1500000")
        assert parse_money_vn(s.read_sec1_cell(6, "cuoc", 4)) == 1500000
        assert not s.page_errors, f"Staff offline reload produced pageerror: {s.page_errors}"
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f32_t2_02(h: HNI23Harness) -> None:
    # Offline Manager with uncached toroi.b64 sees clean fallback error UI, no uncaught pageerror
    s = h.open_session(mode="offline", service_workers="allow", allow_offline_errors=True)
    try:
        _register_sw(s)
        c_before = _dump_caches(s)
        assert not _has_url_suffix(c_before, "/toroi.b64"), f"Expected uncached toroi.b64 before test: {c_before}"
        s.context.set_offline(True)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.wait_for_function(
            "() => (document.getElementById('toRoiLoading')?.innerText || '').includes('Không')",
            timeout=10000,
        )
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        assert not s.page_errors, f"Uncached offline toroi produced pageerror: {s.page_errors}"
    finally:
        s.close()


def t10_f32_t2_03(h: HNI23Harness) -> None:
    # ?v= query param deduplication in EXTRAS_CACHE and ?vcheck= exclusion
    s = h.open_session(mode="offline", service_workers="allow")
    try:
        _register_sw(s)
        s.page.evaluate(
            """async () => {
                await (await fetch('./toroi.b64?v=101')).text();
                await (await fetch('./toroi.b64?v=202')).text();
                await (await fetch('./index.html?vcheck=999')).text();
            }"""
        )
        s.wait_extras_cached(("./toroi.b64",), timeout_ms=8000)
        c_map = _dump_caches(s)
        toroi_hits = [u for urls in c_map.values() for u in urls if "toroi.b64" in u]
        assert len(toroi_hits) == 1, f"Expected single deduped toroi.b64 cache entry, got {toroi_hits}"
        assert all("vcheck" not in u for urls in c_map.values() for u in urls), f"vcheck was cached: {c_map}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f32_t2_04(h: HNI23Harness) -> None:
    # SW never caches HTTP 500 for toroi.b64/html2canvas.min.js and serves cached copy if warmed before 500
    s = h.open_session(mode="offline", service_workers="allow", allow_offline_errors=True)
    try:
        _register_sw(s)

        def _err_500(route: Any) -> None:
            if "toroi.b64" in route.request.url:
                route.fulfill(status=500, content_type="text/plain", body="err")
            else:
                route.fallback_()

        s.context.route("**/toroi.b64*", _err_500)
        st1 = s.page.evaluate("async () => { const r = await fetch('./toroi.b64'); await r.text(); return r.status; }")
        assert st1 == 500, st1
        assert not _has_url_suffix(_dump_caches(s), "/toroi.b64"), "HTTP 500 poisoned SW cache"

        s.context.unroute("**/toroi.b64*", _err_500)
        st2 = s.page.evaluate("async () => { const r = await fetch('./toroi.b64'); await r.text(); return r.status; }")
        assert st2 == 200, st2
        s.wait_extras_cached(("./toroi.b64",), timeout_ms=8000)
        assert _has_url_suffix(_dump_caches(s), "/toroi.b64"), "toroi.b64 should now be cached"

        s.context.route("**/toroi.b64*", _err_500)
        st3 = s.page.evaluate("async () => { const r = await fetch('./toroi.b64'); await r.text(); return r.status; }")
        assert st3 == 200, f"Expected SW fallback to cached copy on 500, got {st3}"
        assert not s.page_errors
    finally:
        try:
            s.context.unroute_all(behavior="ignoreErrors")
        except Exception:
            pass
        s.close()


def t10_f32_t2_05(h: HNI23Harness) -> None:
    # SW bypasses POST / mock RTDB / mock Gateway requests and never caches them
    ns = h.server.create_ns("t10_f32_t2_05")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns, service_workers="allow")
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        _register_sw(s)
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "erp", 0, "3450000")
        s.wait_cloud_synced(timeout_ms=15000)
        c_map = _dump_caches(s)
        all_cached = [u for urls in c_map.values() for u in urls]
        assert not any("__mock_rtdb__" in u or "__mock_gateway__" in u for u in all_cached), all_cached
        d6 = ns.get_tree("stores/HNI23/months/2026-12/days/6")
        assert d6 and json.loads(d6["payload"])["vals"]["erp"][0] == 3450000
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


# ==================== F33 (V195-PWA): 14-File Bundle, UI Accuracy & Portable Scrubbing ====================

def t10_f33_t1_01(h: HNI23Harness) -> None:
    # Built web_V* directory contains all 14 required PWA + chunk files
    web = h.web_dir
    for fn in HNI_PWA_FILES_ALL:
        fp = web / fn
        assert fp.is_file() and fp.stat().st_size > 0, f"Missing or empty built PWA file: {fp}"
    html = (web / "index.html").read_text(encoding="utf-8")
    for fn in re.findall(r"chunk-[A-Za-z0-9_.-]+\.js", html):
        assert (web / fn).is_file(), f"Chunk referenced in index.html missing on disk: {fn}"


def t10_f33_t1_02(h: HNI23Harness) -> None:
    # Region Admin exportWebNetlifyHTML via #cloudConnectedActionsBox exports exact 14 HNI_PWA_FILES
    ns = h.server.create_ns("t10_f33_t1_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        dls = _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        assert len(dls) == 14 and set(dls) == set(HNI_PWA_FILES_ALL), f"Expected exact 14 HNI_PWA_FILES, got {len(dls)}: {dls}"
        h2c = (s.tmp_dir / "html2canvas.min.js").read_text(encoding="utf-8")
        assert len(h2c) > 50000 and "html2canvas" in h2c
        for cf in ("chunk-reports.js", "chunk-export.js", "chunk-admin.js"):
            assert (s.tmp_dir / cf).stat().st_size > 0, f"Empty exported chunk: {cf}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t1_03(h: HNI23Harness) -> None:
    # Second UI trigger (#cloudTabSetup "Xuất bản web") exports complete 14-file bundle and updates stale "8 file" copy
    ns = h.server.create_ns("t10_f33_t1_03")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        s.unlock_cloud_setup_tab()
        setup_txt = s.page.locator("#cloudTabSetup").inner_text()
        assert "bộ 8 file" not in setup_txt.lower(), f"Stale 'bộ 8 file' copy in #cloudTabSetup: {setup_txt}"
        dls = _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudTabSetup button:has-text('Xuất bản web')").click(),
        )
        assert len(dls) == 14 and set(dls) == set(HNI_PWA_FILES_ALL), dls
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t1_04(h: HNI23Harness) -> None:
    # Portable index.html exported AFTER dynamic SDK/html2canvas/chunk loads scrubs all runtime tags & state
    ns = h.server.create_ns("t10_f33_t1_04")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns, user_agent=ZALO_IOS_UA)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "erp", 0, "1000000")
        s.enter_denom(6, 0, 0, 2)
        _trigger_zalo_pdf_print(s)
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=5000)
        s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()

        s.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert re.search(r'data-dynamic-sdk=["\']1["\']', exp_html) is None, "Leaked data-dynamic-sdk script"
        assert re.search(r'data-dynamic-chunk=["\']1["\']', exp_html) is None, "Leaked data-dynamic-chunk script"
        assert re.search(r'<script[^>]+src=["\'][^"\']*firebasejs', exp_html) is None, "Leaked firebasejs script tag"
        assert re.search(r'<script[^>]+src=["\'][^"\']*html2canvas', exp_html) is None, "Leaked html2canvas script tag"
        assert re.search(r'<script[^>]+src=["\'][^"\']*chunk-', exp_html) is None, "Leaked dynamic chunk script tag"
        assert '"db":{}' in exp_html or '"db": {}' in exp_html
        assert '"savedAt":0' in exp_html
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t1_05(h: HNI23Harness) -> None:
    # inpRemindHour=16 and inpRemindMinute=00/0 on boot AND after buildCleanPortableHTMLString reset
    ns = h.server.create_ns("t10_f33_t1_05")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        s.unlock_cloud_setup_tab()
        hr = int(s.page.locator("#inpRemindHour").input_value())
        mn = int(s.page.locator("#inpRemindMinute").input_value())
        assert (hr, mn) == (16, 0), f"Expected UI default remind time 16:00, got {hr}:{mn}"

        # Mutate to non-default before export -> exported portable index.html must reset back to 16:00
        s.page.locator("#inpRemindHour").fill("21")
        s.page.locator("#inpRemindMinute").fill("45")
        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudTabSetup button:has-text('Xuất bản web')").click(),
        )
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        m_h = re.search(r'id="inpRemindHour"[^>]*value="([^"]*)"', exp_html)
        m_m = re.search(r'id="inpRemindMinute"[^>]*value="([^"]*)"', exp_html)
        assert m_h and int(m_h.group(1)) == 16, f"Exported inpRemindHour wrong: {m_h and m_h.group(1)!r}"
        assert m_m and int(m_m.group(1)) == 0, f"Exported inpRemindMinute wrong: {m_m and m_m.group(1)!r}"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t2_01(h: HNI23Harness) -> None:
    # Exported index.html enforces requireCloudLogin:true and blocks non-region export actions
    ns = h.server.create_ns("t10_f33_t2_01")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        m_cfg = re.search(r'<script\s+id="hni23-cloud-config"\s+type="application/json">(.*?)</script>', exp_html, re.S)
        assert m_cfg, "Missing #hni23-cloud-config in exported HTML"
        cfg = json.loads(m_cfg.group(1))
        assert cfg.get("requireCloudLogin") is True, cfg
        assert 'class="cloud-gate-locked"' in exp_html or "cloud-gate-locked" in exp_html.split("<body", 1)[1].split(">", 1)[0]
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t2_02(h: HNI23Harness) -> None:
    # Exported index.html scrubs Telegram/Zalo bot tokens, custom depositors CCCD, and password inputs
    ns = h.server.create_ns("t10_f33_t2_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        s.unlock_cloud_setup_tab()
        s.page.locator("#inpTgBotToken").fill("999999:SECRET_TG_TOKEN_XYZ")
        s.page.locator("#inpZaloWebhookSecret").fill("SECRET_ZALO_XYZ")
        s.page.locator("button:has-text('Lưu cấu hình Gateway')").click()
        s.page.wait_for_function("() => (document.getElementById('gwNotifyStatusMsg')?.innerText || '').includes('Đã lưu')", timeout=5000)

        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudTabSetup button:has-text('Xuất bản web')").click(),
        )
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert "SECRET_TG_TOKEN_XYZ" not in exp_html
        assert "SECRET_ZALO_XYZ" not in exp_html
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t2_03(h: HNI23Harness) -> None:
    # Exported index.html keeps <meta charset="UTF-8"> in first 1024 bytes and valid CSP without unsafe-inline
    ns = h.server.create_ns("t10_f33_t2_03")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        head_1k = exp_html[:1024].lower()
        assert '<meta charset="utf-8">' in head_1k, "charset meta outside first 1024 bytes"
        m_csp = re.search(r'<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)">', exp_html)
        assert m_csp, "Missing CSP meta in exported HTML"
        csp = m_csp.group(1)
        script_src = next((d for d in csp.split(";") if d.strip().startswith("script-src ")), "")
        assert script_src and "'unsafe-inline'" not in script_src and "'unsafe-eval'" not in script_src
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t2_04(h: HNI23Harness) -> None:
    # Exported manifest.webmanifest, sw.js, and toroi.b64 in bundle are valid and non-empty
    ns = h.server.create_ns("t10_f33_t2_04")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        mf = json.loads((s.tmp_dir / "manifest.webmanifest").read_text(encoding="utf-8"))
        assert mf["start_url"] == "./" and mf["display"] == "standalone" and len(mf["icons"]) >= 3
        sw_txt = (s.tmp_dir / "sw.js").read_text(encoding="utf-8")
        assert "hni23-" in sw_txt and "vcheck" in sw_txt
        toroi_txt = (s.tmp_dir / "toroi.b64").read_text(encoding="utf-8")
        assert len(toroi_txt) > 100_000 and 'window.__HNI_TOROI_B64="' in toroi_txt
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f33_t2_05(h: HNI23Harness) -> None:
    # Re-opening exported index.html preserves clean default UI (16:00) and zero runtime/CSP errors
    ns = h.server.create_ns("t10_f33_t2_05")
    _seed_cloud_roles(ns)
    s1 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s1.cloud_login("admin@hni23.vn", "Admin1234")
        s1.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            s1,
            lambda: s1.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        exp_path = s1.tmp_dir / "index.html"
        s1.assert_no_runtime_errors()
    finally:
        s1.close()

    # Copy exported index.html alone into isolated folder & open via file://
    with tempfile.TemporaryDirectory(prefix="hni23_exp_reopen_") as iso:
        iso_html = Path(iso) / "index.html"
        shutil.copy2(exp_path, iso_html)
        s2 = h.open_session(mode="cloud_gate", ns=ns, entry_url=iso_html.as_uri())
        try:
            s2.cloud_login("admin@hni23.vn", "Admin1234")
            s2.page.locator("#btnCloudSync").click()
            s2.unlock_cloud_setup_tab()
            assert int(s2.page.locator("#inpRemindHour").input_value()) == 16
            assert int(s2.page.locator("#inpRemindMinute").input_value()) == 0
            _assert_solo_no_runtime_errors(s2)
        finally:
            s2.close()
    h.server.drop_ns(ns.ns)


# ==================== F34 (V195-TZ): UTC+7 Vietnam Timezone Invariants ====================

def t10_f34_t1_01(h: HNI23Harness) -> None:
    # America/Los_Angeles at 2026-12-06T20:00:00Z (= VN 2026-12-07 03:00): boots on Day 7, "Hôm nay" jumps to Day 7
    s = h.open_session(mode="offline", timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        s.configure_hni23_staff()
        active = s.page.locator(".day-pill.active").first.inner_text().strip()
        assert re.match(r"^7\b", active), f"Expected initial VN Day 7 in LA timezone, got active pill {active!r}"
        s.select_date(2026, 12, 1)
        s.page.locator("button:has-text('Lịch')").first.click()
        s.page.locator("#calendarNavModal.open").wait_for(state="visible", timeout=3000)
        s.page.locator("#calendarNavModal button:has-text('Hôm nay')").click()
        active2 = s.page.locator(".day-pill.active").first.inner_text().strip()
        assert re.match(r"^7\b", active2), f"Expected 'Hôm nay' to jump to VN Day 7, got {active2!r}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f34_t1_02(h: HNI23Harness) -> None:
    # America/Los_Angeles at VN 2026-12-07 03:00: Staff unlocks -> lands on Day 7 (editable), Day 6 locked (past_too_old)
    ns = h.server.create_ns("t10_f34_t1_02")
    _seed_cloud_roles(ns, staff_slot="4")
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        active = s.page.locator(".day-pill.active").first.inner_text().strip()
        assert re.match(r"^7\b", active), f"Expected Staff auto-landing on VN Day 7, got {active!r}"
        s._ensure_sec1_row_visible("v-7-cuoc-4")
        assert not s.page.locator("input[data-fid='v-7-cuoc-4']").is_disabled(), "VN today (Day 7) must be editable for Staff"
        s.select_date(2026, 12, 6)
        s._ensure_sec1_row_visible("v-6-cuoc-4")
        assert s.page.locator("input[data-fid='v-6-cuoc-4']").is_disabled(), "VN yesterday (Day 6) must be locked for Staff even when LA date is Dec 6"
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f34_t1_03(h: HNI23Harness) -> None:
    # America/Los_Angeles at VN 2026-12-07 03:00: lockAllPastDays locks Day 5 AND Day 6 (< VN Day 7)
    s = h.open_session(mode="offline", timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        _setup_offline_staff(s, 5)
        s.enter_sec1_cell(5, "erp", 0, "1000000")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "erp", 0, "2000000")
        s.select_date(2026, 12, 7)
        s.enter_sec1_cell(7, "erp", 0, "3000000")

        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.page.locator("button:has-text('Khóa tất cả ngày trước hôm nay')").click()
        msg = s.accept_dialog()
        assert "Ngày 6" in msg or "đến Ngày 6" in msg, f"Expected lockAllPastDays through VN Day 6, got {msg!r}"

        s.select_date(2026, 12, 6)
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text(), "VN Day 6 must be locked by lockAllPastDays"
        s.select_date(2026, 12, 7)
        assert "Đã khóa ngày" not in s.page.locator("#dayUploadBar").inner_text(), "VN today (Day 7) must remain unlocked"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f34_t1_04(h: HNI23Harness) -> None:
    # America/Los_Angeles at VN 2026-12-07 03:00: 3-day manager unlock limit blocks Day 3 (age=4 in VN) & allows Day 4 (age=3)
    ns = h.server.create_ns("t10_f34_t1_04")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        s.cloud_login("ql.toan@hni23.vn", "Manager123")
        s.select_date(2026, 12, 3)
        s.enter_sec1_cell(3, "erp", 0, "1000000")
        s.lock_day()
        s.select_date(2026, 12, 4)
        s.enter_sec1_cell(4, "erp", 0, "1000000")
        s.lock_day()

        # Day 3 is 4 VN days old (7 - 3 = 4 > 3) -> blocked for non-region Manager
        s.select_date(2026, 12, 3)
        s.page.locator("button:has-text('Đã khóa ngày')").first.click()
        s.accept_dialog("hơn 3 ngày")
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text()

        # Day 4 is 3 VN days old (7 - 4 = 3 <= 3) -> allowed for Manager
        s.select_date(2026, 12, 4)
        s.page.locator("button:has-text('Đã khóa ngày')").first.click()
        s.drain_dialogs()
        s.page.wait_for_function(
            "() => !Array.from(document.querySelectorAll('button')).some(b => (b.innerText || '').includes('Đã khóa ngày'))",
            timeout=4000,
        )
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f34_t1_05(h: HNI23Harness) -> None:
    # America/Los_Angeles at VN 2026-12-07 03:00: Daily DDMM uses 0712 (not 0612), Clear Data default day is 7
    s = h.open_session(mode="offline", timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        s.configure_hni23_staff()
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.open_feature_group("clean")
        s.page.locator("#ddGroup-clean button:has-text('Xóa dữ liệu 1 ngày')").click()
        s.page.locator("#clearDataModal.open").wait_for(state="visible", timeout=4000)
        assert s.page.locator("#clearWholeDaySel").input_value() == "7", "Clear Data modal must default to VN Day 7"
        s.page.locator("#clearDataModal button:has-text('Đóng')").first.click()

        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        if not s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").check()
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#btnLockNow").click()
        s.page.wait_for_function("() => document.body.classList.contains('app-locked')", timeout=3000)

        s.page.locator("#unlockPwInput").fill("0612")
        s.page.locator("#unlockBtn").click()
        s.page.wait_for_timeout(80)
        assert "app-locked" in (s.page.locator("body").get_attribute("class") or ""), "LA date 0612 must NOT unlock VN Day 7"

        s.page.locator("#unlockPwInput").fill("0712")
        s.page.locator("#unlockBtn").click()
        s.page.wait_for_function("() => !document.body.classList.contains('app-locked')", timeout=4000)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f34_t2_01(h: HNI23Harness) -> None:
    # America/Los_Angeles at 2026-12-06 16:30Z (= 08:30 LA, 23:30 VN): Staff blocked by 23h VN cutoff
    ns = h.server.create_ns("t10_f34_t2_01")
    _seed_cloud_roles(ns, staff_slot="4")
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="America/Los_Angeles", now_ms=MS_VN_2330_D6)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.select_date(2026, 12, 6)
        s._ensure_sec1_row_visible("v-6-cuoc-4")
        assert s.page.locator("input[data-fid='v-6-cuoc-4']").is_disabled(), "VN 23:30 cutoff must lock Staff Day 6 even at 08:30 AM LA"
        assert "23h" in s.page.locator("#dayUploadBar").inner_text() or "23h" in s.page.locator("#app").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f34_t2_02(h: HNI23Harness) -> None:
    # Asia/Tokyo (UTC+9) at 2026-12-06 16:30Z (= 2026-12-07 01:30 Tokyo, 2026-12-06 23:30 VN): boots on VN Day 6 & locked after 23h
    ns = h.server.create_ns("t10_f34_t2_02")
    _seed_cloud_roles(ns, staff_slot="4")
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="Asia/Tokyo", now_ms=MS_VN_2330_D6)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        active = s.page.locator(".day-pill.active").first.inner_text().strip()
        assert re.match(r"^6\b", active), f"Expected VN Day 6 (not Tokyo Dec 7), got {active!r}"
        s._ensure_sec1_row_visible("v-6-cuoc-4")
        assert s.page.locator("input[data-fid='v-6-cuoc-4']").is_disabled()
        s.select_date(2026, 12, 7)
        s._ensure_sec1_row_visible("v-7-cuoc-4")
        assert s.page.locator("input[data-fid='v-7-cuoc-4']").is_disabled()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f34_t2_03(h: HNI23Harness) -> None:
    # Month boundary rollover: 2026-12-31 18:00Z (= LA Dec 31 10:00, VN Jan 1 2027 01:00) boots to 01/2027 & prompts 12/2026 backup
    ns = h.server.create_ns("t10_f34_t2_03")
    _seed_cloud_roles(ns)
    ns.seed_tree(
        "stores/HNI23/months/2026-12/days/31",
        {
            "payload": json.dumps({"vals": {"erp": [5000000] + [0] * 8}}),
            "locked": True,
            "updatedAt": MS_LA_DEC31_VN_JAN1 - 3600_000,
            "updatedBy": "admin@hni23.vn",
            "clientId": "seed",
        },
    )
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="America/Los_Angeles", now_ms=MS_LA_DEC31_VN_JAN1)
    try:
        s.cloud_login("ql.toan@hni23.vn", "Manager123")
        assert s.page.locator("#inpYear").input_value() == "2027"
        assert s.page.locator("#selMonth").input_value() == "1"
        s.page.locator("#monthBackupBanner").wait_for(state="visible", timeout=6000)
        assert "12/2026" in s.page.locator("#monthBackupBannerText").inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f34_t2_04(h: HNI23Harness) -> None:
    # UTC timezone at 2026-12-06 20:00Z (= UTC Dec 6, VN Dec 7 03:00): Staff offline edit on Day 7 syncs & passes RTDB rules
    ns = h.server.create_ns("t10_f34_t2_04")
    _seed_cloud_roles(ns, staff_slot="4")
    ns.set_now_ms(MS_LA_D6_VN_D7)
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="UTC", now_ms=MS_LA_D6_VN_D7, allow_offline_errors=True)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        active = s.page.locator(".day-pill.active").first.inner_text().strip()
        assert re.match(r"^7\b", active), f"Expected VN Day 7 under UTC clock, got {active!r}"
        s.context.set_offline(True)
        s.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        s.enter_sec1_cell(7, "cuoc", 4, "2220000")
        s.context.set_offline(False)
        s.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        for _ in range(40):
            node = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/7/4")
            if node and json.loads(node["payload"]).get("vals", {}).get("cuoc") == 2220000:
                break
            s.page.wait_for_timeout(150)
        node = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/7/4")
        assert node and json.loads(node["payload"]).get("vals", {}).get("cuoc") == 2220000, node
        assert not s.page_errors
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f34_t2_05(h: HNI23Harness) -> None:
    # America/Los_Angeles at VN 2026-12-07: 5 failed attempts with 0612 trigger rate limit persisting across reload
    s = h.open_session(mode="offline", timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        s.open_feature_group("sec")
        s.page.locator("#btnPwManage").click()
        if not s.page.locator("#pwDailyChk").is_checked():
            s.page.locator("#pwDailyChk").check()
        s.page.locator("#pwModal button:has-text('Lưu mật khẩu')").click()
        s.accept_dialog()
        s.page.locator("#btnLockNow").click()
        s.page.wait_for_function("() => document.body.classList.contains('app-locked')", timeout=3000)
        for _ in range(5):
            s.page.locator("#unlockPwInput").fill("0612")
            s.page.locator("#unlockBtn").click()
            s.page.wait_for_timeout(40)
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        assert "app-locked" in (s.page.locator("body").get_attribute("class") or "")
        s.page.locator("#unlockPwInput").fill("0712")
        s.page.locator("#unlockBtn").click()
        assert "đợi" in s.page.locator("#unlockErr").inner_text().lower()
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F35 (V195-AUTH): Kick, Rules Parity, App Check, Resolve-Alias, Retention ====================

def t10_f35_t1_01(h: HNI23Harness) -> None:
    # Real kick (auth_time * 1000 < kick) enforcement across RTDB SDK, .json REST, and Gateway + fresh re-login succeeds
    ns = h.server.create_ns("t10_f35_t1_01")
    uids = _seed_cloud_roles(ns, staff_slot="4")
    staff_uid = uids["staff_uid"]
    mgr_uid = uids["mgr_uid"]
    admin = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, allow_http_403=True)
    mgr = h.open_session(mode="cloud_gate", ns=ns, allow_http_403=True)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff_jwt = _get_jwt(staff)
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr_jwt = _get_jwt(mgr)

        # Pre-kick: Staff JWT can read dayShared & call Gateway; Manager JWT can read shallow months.json
        st_get, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
            {"path": "stores/HNI23/months/2026-12/dayShared"},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        assert st_get == 200, st_get
        st_gw, _ = _http_post_json(
            f"{h.server.base_url}/__mock_gateway__/{ns.ns}/api/notify",
            {"storeId": "HNI23", "eventType": "staff_close", "text": "Pre-kick test"},
            headers={"Authorization": f"Bearer {staff_jwt}"},
        )
        assert st_gw == 200, st_gw
        rest_pre = mgr.page.evaluate(
            "async (u) => (await fetch(u)).status",
            f"https://chot-tien-hni23-default-rtdb.asia-southeast1.firebasedatabase.app/stores/HNI23/months.json?shallow=true&auth={mgr_jwt}",
        )
        assert rest_pre == 200, rest_pre

        # Admin resets Staff password via Gateway -> sets kick/{staff_uid} = now_ms
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        _set_gateway_url_via_ui(admin, ns.ns)
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=6000)
        admin.page.wait_for_timeout(120)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Đặt lại MK')").click()
        admin.page.locator("#regionResetPwModal.open").wait_for(state="visible", timeout=6000)
        admin.page.locator("#rrResetNewPw").fill("ResetKick99")
        admin.page.locator("#btnSubmitRegionResetPw").click()
        admin.accept_dialog("Đã đặt lại mật khẩu")

        # Live Staff browser session is signed out by kick listener
        staff.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=6000)
        staff.drain_dialogs()

        # Post-kick: OLD Staff JWT rejected on RTDB store branches (403) & Gateway (401 SESSION_KICKED), while own kick/roles remain readable (200)
        st_rtdb_r, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
            {"path": "stores/HNI23/months/2026-12/dayShared"},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        st_rtdb_w, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/months/2026-12/dayStaff/6/4", "val": {"payload": "{}", "updatedAt": ns.now_ms(), "updatedBy": "nv.phuong@hni23.vn", "clientId": "c1"}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        st_kick_own, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
            {"path": f"stores/HNI23/kick/{staff_uid}"},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        st_gw_post, res_gw_post = _http_post_json(
            f"{h.server.base_url}/__mock_gateway__/{ns.ns}/api/notify",
            {"storeId": "HNI23", "eventType": "staff_close", "text": "Post-kick"},
            headers={"Authorization": f"Bearer {staff_jwt}"},
        )
        assert st_rtdb_r == 403, st_rtdb_r
        assert st_rtdb_w == 403, st_rtdb_w
        assert st_kick_own == 200, st_kick_own
        assert st_gw_post == 401 and res_gw_post.get("error") == "SESSION_KICKED", (st_gw_post, res_gw_post)

        # Kick Manager -> .json REST with old Manager JWT returns 403
        ns.seed_tree(f"stores/HNI23/kick/{mgr_uid}", ns.now_ms() + 1000)
        rest_post = mgr.page.evaluate(
            "async (u) => (await fetch(u)).status",
            f"https://chot-tien-hni23-default-rtdb.asia-southeast1.firebasedatabase.app/stores/HNI23/months.json?shallow=true&auth={mgr_jwt}",
        )
        assert rest_post == 403, f"Expected kicked REST .json -> 403, got {rest_post}"
        admin.assert_no_runtime_errors()
    finally:
        admin.close()
        staff.close()
        mgr.close()

    # Fresh Staff login after reset receives new auth_time >= kick and passes forced password change cleanly
    staff2 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff2.cloud_login("nv.phuong@hni23.vn", "ResetKick99")
        staff2.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        staff2.page.locator("#fcpNew").fill("StaffFresh99")
        staff2.page.locator("#fcpNew2").fill("StaffFresh99")
        staff2.page.locator("#forceChangePwModal button:has-text('Lưu')").click()
        staff2.accept_dialog("Đã đặt mật khẩu mới")
        staff2.select_date(2026, 12, 6)
        staff2.enter_sec1_cell(6, "cuoc", 4, "1110000")
        staff2.assert_no_runtime_errors()
    finally:
        staff2.close()
        h.server.drop_ns(ns.ns)


def t10_f35_t1_02(h: HNI23Harness) -> None:
    # MockRTDBNamespace Firebase Rules parity: notifySecrets, dayShared.byManager, notifyQueue, loginAlias
    ns = h.server.create_ns("t10_f35_t1_02")
    uids = _seed_cloud_roles(ns, staff_slot="4")
    staff_uid = uids["staff_uid"]
    mgr_uid = uids["mgr_uid"]
    admin = h.open_session(mode="cloud_gate", ns=ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr_jwt = _get_jwt(mgr)
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff_jwt = _get_jwt(staff)

        # 1. Admin UI saves notifySecrets whole object; Manager RTDB child/object writes -> 200; invalid/staff -> 403
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.locator("#inpGatewayUrl").fill(f"/__mock_gateway__/{ns.ns}")
        admin.page.locator("#inpTgBotToken").fill("111222:TOKEN_OK")
        admin.page.locator("#inpTgChatId").fill("-100123456")
        admin.page.locator("button:has-text('Lưu cấu hình Gateway')").click()
        admin.page.wait_for_function("() => (document.getElementById('gwNotifyStatusMsg')?.innerText || '').includes('Đã lưu')", timeout=5000)
        assert (ns.get_tree("stores/HNI23/notifySecrets") or {}).get("tgChatId") == "-100123456"

        c_ok, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/notifySecrets/tgChatId", "val": "-100999"},
            headers={"Authorization": f"Bearer {mgr_jwt}", "X-Mock-Uid": mgr_uid},
        )
        c_bad, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/notifySecrets", "val": "not-an-object"},
            headers={"Authorization": f"Bearer {mgr_jwt}", "X-Mock-Uid": mgr_uid},
        )
        c_st_r, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
            {"path": "stores/HNI23/notifySecrets"},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        assert c_ok == 200 and c_bad == 403 and c_st_r == 403, (c_ok, c_bad, c_st_r)

        # 2. Staff spoofing dayShared.byManager:true -> 403; valid dayShared -> 200
        now_v = ns.now_ms()
        base_sh = {"payload": "{}", "updatedAt": now_v, "updatedBy": "nv.phuong@hni23.vn", "clientId": "c1"}
        sh_spoof, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/months/2026-12/dayShared/6", "val": {**base_sh, "byManager": True}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        sh_ok, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/months/2026-12/dayShared/6", "val": base_sh},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        assert sh_spoof == 403 and sh_ok == 200, (sh_spoof, sh_ok)

        # 3. Staff notifyQueue rules: custom eventType / wrong byUid / reserved dedupeKey -> 403; valid staff_close -> 200
        q_item = {"text": "NV chốt", "eventType": "staff_close", "byUid": staff_uid}
        q_bad_ev, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/notifyQueue/q_bad1", "val": {**q_item, "eventType": "custom"}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        q_bad_uid, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/notifyQueue/q_bad2", "val": {**q_item, "byUid": mgr_uid}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        q_bad_dd, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/notifyQueue/q_bad3", "val": {**q_item, "dedupeKey": "cron_eod_1"}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        q_good, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/notifyQueue/q_ok_1", "val": {**q_item, "dedupeKey": "staff_close_2026-12_d6_s4"}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        assert q_bad_ev == 403 and q_bad_uid == 403 and q_bad_dd == 403 and q_good == 200, (q_bad_ev, q_bad_uid, q_bad_dd, q_good)

        # 4. loginAlias email domain enforcement & kick enforcement on loginAlias write
        alias_uid = ns.seed_user("alias.user@hni23.local", "Pass1234", role="staff", staff_slot="1")
        alias_jwt = _make_mock_jwt(alias_uid, "alias.user@hni23.local", int(ns.now_ms() // 1000))
        pkey = "p_" + "a" * 40
        al_bad_dom, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": f"stores/HNI23/loginAlias/{pkey}", "val": {"email": "nv.phuong@hni23.vn", "at": ns.now_ms()}},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        al_ok, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": f"stores/HNI23/loginAlias/{pkey}", "val": {"email": "alias.user@hni23.local", "at": ns.now_ms()}},
            headers={"Authorization": f"Bearer {alias_jwt}", "X-Mock-Uid": alias_uid},
        )
        ns.seed_tree(f"stores/HNI23/kick/{alias_uid}", ns.now_ms() + 1000)
        al_kicked, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/loginAlias/p_" + "b" * 40, "val": {"email": "alias.user@hni23.local", "at": ns.now_ms()}},
            headers={"Authorization": f"Bearer {alias_jwt}", "X-Mock-Uid": alias_uid},
        )
        assert al_bad_dom == 403 and al_ok == 200 and al_kicked == 403, (al_bad_dom, al_ok, al_kicked)

        admin.assert_no_runtime_errors()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        admin.close()
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t10_f35_t1_03(h: HNI23Harness) -> None:
    # Optional App Check disabled (empty appCheckSiteKey): zero firebase-app-check-compat.js requests, /api/health & Gateway POST work without X-Firebase-AppCheck
    ns = h.server.create_ns("t10_f35_t1_03")
    _seed_cloud_roles(ns)
    req_log: list[tuple[str, dict[str, str]]] = []
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.page.on(
            "request",
            lambda req: req_log.append((req.url, {k.lower(): v for k, v in (req.headers or {}).items()})),
        )
        s.cloud_login("admin@hni23.vn", "Admin1234")
        assert not any("firebase-app-check-compat" in u for u, _ in req_log), (
            f"App Check loaded when site key empty: {[u for u, _ in req_log]}"
        )
        _set_gateway_url_via_ui(s, ns.ns)

        # Verify GET /api/health via UI #btnTestGateway (no Authorization or X-Firebase-AppCheck)
        s.page.locator("#btnTestGateway").click()
        s.page.wait_for_function(
            "() => (document.getElementById('gwHealthStatus')?.innerText || '').includes('Gateway hoạt động')",
            timeout=8000,
        )
        m_ver = re.match(r"^web_(V\d+\.\d+)$", h.web_dir.name)
        exp_ver = m_ver.group(1) if m_ver else "V19.5"
        gw_status = s.page.locator("#gwHealthStatus").inner_text()
        assert "Gateway hoạt động" in gw_status and exp_ver in gw_status, gw_status
        assert "✓ Service Account" in gw_status and "✓ RTDB" in gw_status, gw_status

        health_reqs = [(u, hdrs) for u, hdrs in req_log if "/api/health" in u]
        assert health_reqs, f"Expected GET /api/health request after clicking #btnTestGateway: {[u for u, _ in req_log]}"
        assert "authorization" not in health_reqs[0][1] and "x-firebase-appcheck" not in health_reqs[0][1], health_reqs[0]

        # Also verify auth-protected Gateway POST (/api/admin/reset-password) succeeds with empty App Check token
        s.page.wait_for_function(
            "() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')",
            timeout=8000,
        )
        s.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Đặt lại MK')").click()
        s.page.locator("#regionResetPwModal.open").wait_for(state="visible", timeout=5000)
        s.page.locator("#rrResetNewPw").fill("NoAppCheck9")
        s.page.locator("#btnSubmitRegionResetPw").click()
        s.accept_dialog("Đã đặt lại mật khẩu")
        assert any(
            r["op"] == "/api/admin/reset-password" and r["token"] == ""
            for r in ns.observed_app_check_headers
        ), ns.observed_app_check_headers
        assert not any("x-firebase-appcheck" in hdrs for _, hdrs in req_log), req_log
        assert not any("firebase-app-check-compat" in u for u, _ in req_log)
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f35_t1_04(h: HNI23Harness) -> None:
    # Optional App Check enabled: loads firebase-app-check-compat.js & attaches X-Firebase-AppCheck on resolve-alias + Gateway
    ns = h.server.create_ns("t10_f35_t1_04")
    _seed_cloud_roles(ns, staff_slot="4")
    ns.require_app_check = True
    ns.valid_app_check_tokens = {"mock_appcheck_6LeMockSiteKey123"}
    admin = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={
            "appCheckSiteKey": "6LeMockSiteKey123",
            "gatewayUrl": f"/__mock_gateway__/{ns.ns}",
        },
    )
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        # Hỏi thẳng trang, không nghe yêu cầu mạng: app tải thư viện này ngay lúc mở, có lúc trước khi bài test kịp nghe.
        admin.page.wait_for_function(
            "() => !!document.querySelector('script[src*=\"firebase-app-check-compat.js\"]') && typeof window.firebase?.appCheck === 'function'",
            timeout=5000,
        )
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=5000)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Đặt lại MK')").click()
        admin.page.locator("#regionResetPwModal.open").wait_for(state="visible", timeout=3000)
        admin.page.locator("#rrResetNewPw").fill("AppCheckPw9")
        admin.page.locator("#btnSubmitRegionResetPw").click()
        admin.accept_dialog("Đã đặt lại mật khẩu")
        assert any(
            h_rec["op"] == "/api/admin/reset-password" and h_rec["token"] == "mock_appcheck_6LeMockSiteKey123"
            for h_rec in ns.observed_app_check_headers
        ), ns.observed_app_check_headers
        admin.assert_no_runtime_errors()
    finally:
        admin.close()
        h.server.drop_ns(ns.ns)


def t10_f35_t1_05(h: HNI23Harness) -> None:
    # Temp-code login uses Worker POST /api/auth/resolve-alias when gatewayUrl is configured
    ns = h.server.create_ns("t10_f35_t1_05")
    _seed_cloud_roles(ns)
    admin = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={"gatewayUrl": f"/__mock_gateway__/{ns.ns}"},
    )
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=5000)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Mã tạm')").click()
        admin.accept_dialog()
        temp_msg = admin.accept_dialog()
        m_code = re.search(r"\b([A-Z0-9]{8})\b", temp_msg)
        assert m_code, f"Temp code missing: {temp_msg}"
        temp_code = m_code.group(1)
        admin.assert_no_runtime_errors()
    finally:
        admin.close()

    staff2 = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={"gatewayUrl": f"/__mock_gateway__/{ns.ns}"},
    )
    try:
        calls_before = ns.resolve_alias_calls
        staff2.cloud_login("nv.phuong", temp_code)
        staff2.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        assert ns.resolve_alias_calls > calls_before, "Expected login via /api/auth/resolve-alias"
        staff2.page.locator("#fcpNew").fill("AliasNew99")
        staff2.page.locator("#fcpNew2").fill("AliasNew99")
        staff2.page.locator("#forceChangePwModal button:has-text('Lưu')").click()
        staff2.accept_dialog("Đã đặt mật khẩu mới")
        staff2.assert_no_runtime_errors()
    finally:
        staff2.close()
        h.server.drop_ns(ns.ns)


def t10_f35_t2_01(h: HNI23Harness) -> None:
    # Missing/malformed auth_time & future kick; V24.5: Admin đã bị đăng xuất cũng không còn đọc được roleNames
    ns = h.server.create_ns("t10_f35_t2_01")
    uids = _seed_cloud_roles(ns, staff_slot="4")
    staff_uid = uids["staff_uid"]
    admin_uid = uids["admin_uid"]
    now_ms = ns.now_ms()
    ns.seed_tree(f"stores/HNI23/kick/{staff_uid}", now_ms - 5000)
    ns.seed_tree(f"stores/HNI23/backups/2026-12-01", {"payload": "{}", "createdAt": now_ms - 1000, "by": "admin@hni23.vn"})

    # Craft JWT without auth_time & legacy mock_idtoken_
    import base64
    hdr = base64.urlsafe_b64encode(b'{"alg":"RS256","typ":"JWT"}').rstrip(b"=").decode("ascii")
    pl_no_at = base64.urlsafe_b64encode(
        json.dumps({"sub": staff_uid, "user_id": staff_uid, "email": "nv.phuong@hni23.vn"}).encode()
    ).rstrip(b"=").decode("ascii")
    jwt_no_at = f"{hdr}.{pl_no_at}.sig"

    for tok in (jwt_no_at, f"mock_idtoken_{staff_uid}"):
        code_rtdb, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
            {"path": "stores/HNI23/months/2026-12/dayShared"},
            headers={"Authorization": f"Bearer {tok}", "X-Mock-Uid": staff_uid},
        )
        code_gw, body_gw = _http_post_json(
            f"{h.server.base_url}/__mock_gateway__/{ns.ns}/api/notify",
            {"storeId": "HNI23", "eventType": "staff_close", "text": "x"},
            headers={"Authorization": f"Bearer {tok}"},
        )
        assert code_rtdb == 403, (tok, code_rtdb)
        assert code_gw == 401 and body_gw.get("error") == "SESSION_KICKED", (tok, code_gw, body_gw)

    # Future kick (now_ms + 60s) blocks even fresh signIn
    ns.seed_tree(f"stores/HNI23/kick/{staff_uid}", now_ms + 60000)
    code_sign, fresh_auth = _http_post_json(
        f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/auth/signIn",
        {"email": "nv.phuong@hni23.vn", "password": "Staff1234"},
    )
    assert code_sign == 200
    fresh_tok = fresh_auth["idToken"]
    code_fut, _ = _http_post_json(
        f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
        {"path": "stores/HNI23/months/2026-12/dayShared"},
        headers={"Authorization": f"Bearer {fresh_tok}", "X-Mock-Uid": staff_uid},
    )
    assert code_fut == 403, f"Future kick must still deny: {code_fut}"

    # V24.5: Admin bị đăng xuất — roleNames và backups đều bị chặn (403), không sửa được quyền người khác
    ns.seed_tree(f"stores/HNI23/kick/{admin_uid}", now_ms + 60000)
    old_admin_jwt = _make_mock_jwt(admin_uid, "admin@hni23.vn", int(now_ms // 1000))
    c_rn, _ = _http_post_json(
        f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
        {"path": "stores/HNI23/roleNames"},
        headers={"Authorization": f"Bearer {old_admin_jwt}", "X-Mock-Uid": admin_uid},
    )
    c_bk, _ = _http_post_json(
        f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
        {"path": "stores/HNI23/backups"},
        headers={"Authorization": f"Bearer {old_admin_jwt}", "X-Mock-Uid": admin_uid},
    )
    c_role, _ = _http_post_json(
        f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
        {"path": f"stores/HNI23/roles/{staff_uid}", "val": "manager"},
        headers={"Authorization": f"Bearer {old_admin_jwt}", "X-Mock-Uid": admin_uid},
    )
    assert c_rn == 403 and c_bk == 403 and c_role == 403, (c_rn, c_bk, c_role)
    h.server.drop_ns(ns.ns)


def t10_f35_t2_02(h: HNI23Harness) -> None:
    # audit, kick, dayPublic, daySlots, dayStaff, loginAlias validation boundaries
    ns = h.server.create_ns("t10_f35_t2_02")
    uids = _seed_cloud_roles(ns, staff_slot="4")
    admin_uid, mgr_uid, staff_uid = uids["admin_uid"], uids["mgr_uid"], uids["staff_uid"]
    now_ms = ns.now_ms()
    admin_jwt = _make_mock_jwt(admin_uid, "admin@hni23.vn", int(now_ms // 1000))
    mgr_jwt = _make_mock_jwt(mgr_uid, "ql.toan@hni23.vn", int(now_ms // 1000))
    staff_jwt = _make_mock_jwt(staff_uid, "nv.phuong@hni23.vn", int(now_ms // 1000))

    cases = [
        ("audit future ts", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": "stores/HNI23/audit/a1", "val": {"ts": now_ms + 3000, "by": "ql.toan@hni23.vn", "action": "ok"}}, mgr_jwt, mgr_uid, 403),
        ("audit long action", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": "stores/HNI23/audit/a2", "val": {"ts": now_ms - 10, "by": "ql.toan@hni23.vn", "action": "x" * 81}}, mgr_jwt, mgr_uid, 403),
        ("audit long detail", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": "stores/HNI23/audit/a3", "val": {"ts": now_ms - 10, "by": "ql.toan@hni23.vn", "action": "ok", "detail": "d" * 501}}, mgr_jwt, mgr_uid, 403),
        ("kick future ts", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": f"stores/HNI23/kick/{staff_uid}", "val": now_ms + 3000}, admin_jwt, admin_uid, 403),
        ("dayPublic missing clientId", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": "stores/HNI23/months/2026-12/dayPublic/6", "val": {"payload": "{}", "updatedAt": now_ms, "updatedBy": "ql.toan@hni23.vn"}}, mgr_jwt, mgr_uid, 403),
        ("daySlots missing clientId", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": "stores/HNI23/months/2026-12/daySlots/4/6", "val": {"payload": "{}", "updatedAt": now_ms, "updatedBy": "ql.toan@hni23.vn"}}, mgr_jwt, mgr_uid, 403),
        ("dayStaff missing clientId", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set", {"path": "stores/HNI23/months/2026-12/dayStaff/6/4", "val": {"payload": "{}", "updatedAt": now_ms, "updatedBy": "nv.phuong@hni23.vn"}}, staff_jwt, staff_uid, 403),
        ("loginAlias deep path", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get", {"path": "stores/HNI23/loginAlias/abc/email"}, "", "", 403),
        ("loginAlias list non-region", f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get", {"path": "stores/HNI23/loginAlias"}, staff_jwt, staff_uid, 403),
    ]
    for label, url, payload, jwt, uid, exp_code in cases:
        hdrs = {"X-Mock-Uid": uid}
        if jwt:
            hdrs["Authorization"] = f"Bearer {jwt}"
        code, res = _http_post_json(url, payload, headers=hdrs)
        assert code == exp_code, f"{label}: expected {exp_code}, got {code} ({res})"
    h.server.drop_ns(ns.ns)


def t10_f35_t2_03(h: HNI23Harness) -> None:
    # Mock Gateway /api/auth/resolve-alias protocol + rate limit + App Check enforcement
    ns = h.server.create_ns("t10_f35_t2_03")
    _seed_cloud_roles(ns)
    pkey = "p_" + "c" * 40
    ns.seed_tree(f"stores/HNI23/loginAlias/{pkey}", {"email": "nv.temp@hni23.local", "at": ns.now_ms()})

    url = f"{h.server.base_url}/__mock_gateway__/{ns.ns}/api/auth/resolve-alias"
    c1, r1 = _http_post_json(url, {"storeId": "HNI23", "aliasKey": "p_" + "f" * 40})
    assert c1 == 200 and r1.get("ok") is False and r1.get("error") == "ALIAS_NOT_FOUND", (c1, r1)

    c2, r2 = _http_post_json(url, {"storeId": "HNI23", "aliasKey": pkey})
    assert c2 == 200 and r2.get("ok") is True and r2.get("email") == "nv.temp@hni23.local", (c2, r2)

    c3, r3 = _http_post_json(url, {"storeId": "HNI23", "aliasKey": "../bad"})
    assert c3 == 400 and r3.get("error") == "INVALID_ALIAS_KEY", (c3, r3)

    # Rate limit
    ns.resolve_alias_calls = 0
    ns.resolve_alias_rate_limit = 1
    c4a, _ = _http_post_json(url, {"storeId": "HNI23", "aliasKey": pkey})
    c4b, r4b = _http_post_json(url, {"storeId": "HNI23", "aliasKey": pkey})
    assert c4a == 200 and c4b == 429 and r4b.get("error") == "RATE_LIMITED", (c4a, c4b, r4b)

    # App Check enforcement
    ns.resolve_alias_rate_limit = None
    ns.require_app_check = True
    ns.valid_app_check_tokens = {"mock_appcheck_good"}
    c5, r5 = _http_post_json(url, {"storeId": "HNI23", "aliasKey": pkey})
    c6, r6 = _http_post_json(url, {"storeId": "HNI23", "aliasKey": pkey}, headers={"X-Firebase-AppCheck": "invalid"})
    c7, r7 = _http_post_json(url, {"storeId": "HNI23", "aliasKey": pkey}, headers={"X-Firebase-AppCheck": "mock_appcheck_good"})
    assert c5 == 401 and r5.get("error") == "INVALID_APP_CHECK", (c5, r5)
    assert c6 == 401 and r6.get("error") == "INVALID_APP_CHECK", (c6, r6)
    assert c7 == 200 and r7.get("ok") is True, (c7, r7)
    h.server.drop_ns(ns.ns)


def t10_f35_t2_04(h: HNI23Harness) -> None:
    # V23.1: file:// không có Gateway -> tên + mã tạm báo đúng lý do (không đọc loginAlias); email đầy đủ của TK mã tạm vẫn vào được
    ns = h.server.create_ns("t10_f35_t2_04")
    _seed_cloud_roles(ns)
    admin = h.open_session(mode="cloud_gate", ns=ns)
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=5000)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Mã tạm')").click()
        admin.accept_dialog()
        temp_msg = admin.accept_dialog()
        m_code = re.search(r"\b([A-Z0-9]{8})\b", temp_msg)
        assert m_code, temp_msg
        temp_code = m_code.group(1)
        admin.assert_no_runtime_errors()
    finally:
        admin.close()

    file_url = (h.web_dir / "index.html").resolve().as_uri()
    staff_file = h.open_session(mode="cloud_gate", ns=ns, entry_url=file_url)
    try:
        assert staff_file.page.evaluate("() => location.protocol") == "file:"
        staff_file.allow_http_403 = True  # lần đăng nhập sai có chủ đích bên dưới trả 400
        staff_file.page.locator("#gateFormBox").wait_for(state="visible", timeout=15000)
        staff_file.page.locator("#gateCloudEmail").fill("nv.phuong")
        staff_file.page.locator("#gateCloudPassword").fill(temp_code)
        staff_file.page.locator("#gateCloudBtn").click()
        staff_file.page.wait_for_function("() => document.body.innerText.includes('Chưa kiểm tra được mã tạm')", timeout=15000)
        temp_email = next(n["email"] for n in ns.get_tree("stores/HNI23/loginAlias").values())
        staff_file.cloud_login(temp_email, temp_code)
        staff_file.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        staff_file.page.locator("#fcpNew").fill("FileTemp99")
        staff_file.page.locator("#fcpNew2").fill("FileTemp99")
        staff_file.page.locator("#forceChangePwModal button:has-text('Lưu')").click()
        staff_file.accept_dialog("Đã đặt mật khẩu mới")
        staff_file.assert_no_runtime_errors()
    finally:
        staff_file.close()
        h.server.drop_ns(ns.ns)


def t10_f35_t2_05(h: HNI23Harness) -> None:
    # Cross-month history & conflicts retention pruning deletes aged months (> retention) while preserving recent months
    ns = h.server.create_ns("t10_f35_t2_05")
    _seed_cloud_roles(ns)
    old_ts = ns.now_ms() - 400 * 86400_000
    recent_ts = ns.now_ms() - 5 * 86400_000
    for mk, ts in (("2025-01", old_ts), ("2025-05", old_ts), ("2026-11", recent_ts), ("2026-12", recent_ts)):
        ns.seed_tree(
            f"stores/HNI23/conflicts/{mk}/cf_seed_{mk.replace('-', '')}",
            {"at": ts, "by": "ql.toan@hni23.vn", "dk": "1", "reason": "seed", "kind": "conflict", "cells": "[]", "clientId": "seed"},
        )
        ns.seed_tree(
            f"stores/HNI23/history/{mk}/1/h_seed_{mk.replace('-', '')}",
            {"at": ts, "by": "ql.toan@hni23.vn", "kind": "ql", "n": 1, "changes": "[]", "clientId": "seed"},
        )
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.page.wait_for_timeout(5500)
        assert not ns.get_tree("stores/HNI23/conflicts/2025-01"), "Aged conflicts 2025-01 not pruned"
        assert not ns.get_tree("stores/HNI23/conflicts/2025-05"), "Aged conflicts 2025-05 not pruned"
        assert not ns.get_tree("stores/HNI23/history/2025-01"), "Aged history 2025-01 not pruned"
        assert not ns.get_tree("stores/HNI23/history/2025-05"), "Aged history 2025-05 not pruned"
        assert ns.get_tree("stores/HNI23/conflicts/2026-11"), "Recent conflicts 2026-11 must stay intact"
        assert ns.get_tree("stores/HNI23/conflicts/2026-12"), "Recent conflicts 2026-12 must stay intact"
        assert ns.get_tree("stores/HNI23/history/2026-11"), "Recent history 2026-11 must stay intact"
        assert ns.get_tree("stores/HNI23/history/2026-12"), "Recent history 2026-12 must stay intact"
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


# ==================== F36 (V195-SPLIT): Lazy-Loaded Bundles Across 4 Modes & CSP ====================

def t10_f36_t1_01(h: HNI23Harness) -> None:
    # HTTP Online: emitted chunk-*.js files exist on disk, are deferred on boot, and load cleanly on demand
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir} for Phase 3.2 lazy loading"
    chunk_reqs: list[str] = []
    s = h.open_session(mode="offline")
    try:
        s.page.on("request", lambda r: chunk_reqs.append(r.url) if "chunk-" in r.url else None)
        _setup_offline_staff(s, 1)
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
            BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
            BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
        ])
        s.close_batch_summary_modal()
        assert chunk_reqs, "Expected lazy report/UI chunk requests on demand"

        # Trigger lazy features across groups: Bank Reconcile, HD 098, Month Search, Handover, Excel export
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=5000)
        s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()

        _, hd_name = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
        assert hd_name == "LAP_HD_098_01.12.2026.xlsx"

        s.page.keyboard.press("Control+k")
        s.page.locator("#monthSearchModal.open").wait_for(state="visible", timeout=3000)
        s.page.keyboard.press("Escape")

        s.open_feature_group("bk")
        xls_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
        assert len(parse_spreadsheetml_xls(xls_path)["sheets"]) == 32
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f36_t1_02(h: HNI23Harness) -> None:
    # SW Offline Mode: SW precaches core + lazy chunks; going offline and reloading before touching lazy UI still works 100%
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    s = h.open_session(mode="offline", service_workers="allow")
    try:
        _register_sw(s)
        s.context.set_offline(True)
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        _setup_offline_staff(s, 1)
        s.upload_smart_files([
            BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
            BASELINE_DIR / "baseline_card_20261201.xlsx",
        ])
        s.close_batch_summary_modal()
        s.open_feature_group("rec")
        s.page.locator("#ddItemCardReconcile").click()
        s.page.locator("#cardReconcileModal.open").wait_for(state="visible", timeout=5000)
        s.page.locator("#cardReconcileModal button:has-text('Đóng')").first.click()
        s.open_feature_group("bk")
        xls_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
        assert len(parse_spreadsheetml_xls(xls_path)["sheets"]) == 32
        _assert_offline_reload_ok(s)
    finally:
        s.close()


def t10_f36_t1_03(h: HNI23Harness) -> None:
    # file:// Unzipped Folder Mode: copy web_dir to temp dir (offline config) & run full day + Toroi + Excel over file://
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    with tempfile.TemporaryDirectory(prefix="hni23_folder_file_") as td:
        fdir = Path(td) / "app"
        shutil.copytree(h.web_dir, fdir)
        idx_p = _make_standalone_offline_html(h.web_dir, fdir, filename="index.html")
        s = h.open_session(mode="offline", entry_url=idx_p.as_uri())
        try:
            assert s.page.evaluate("() => location.protocol") == "file:"
            _setup_offline_staff(s, 1)
            s.upload_smart_files([
                BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
                BASELINE_DIR / "baseline_card_20261201.xlsx",
                BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
                BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
            ])
            s.close_batch_summary_modal()
            _, hd_name = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
            assert hd_name == "LAP_HD_098_01.12.2026.xlsx"
            s.page.locator("#btnFeatureMenu").click()
            s.page.locator("#ddItemToRoi").click()
            s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
            s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
            s.page.keyboard.press("Escape")
            s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
            s.assert_no_runtime_errors()
        finally:
            s.close()


def t10_f36_t1_04(h: HNI23Harness) -> None:
    # Standalone Portable Single-File HTML Mode (file://, ZERO sibling files, offline_network=True)
    with tempfile.TemporaryDirectory(prefix="hni23_solo_") as td:
        solo = _make_standalone_offline_html(h.web_dir, Path(td), filename="Chot_Tien_Solo.html")
        s = h.open_session(mode="offline", offline_network=True, entry_url=solo.as_uri())
        try:
            assert s.page.evaluate("() => location.protocol") == "file:"
            _setup_offline_staff(s, 1)
            s.upload_smart_files([
                BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
                BASELINE_DIR / "baseline_card_20261201.xlsx",
                BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
                BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
            ])
            s.close_batch_summary_modal()
            assert "36.765.000" in s.read_kpi_strip_text()
            _, hd_name = s.capture_download(lambda: s.page.locator("button.hd098-main").click())
            assert hd_name == "LAP_HD_098_01.12.2026.xlsx"
            s.open_feature_group("bk")
            xls_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
            assert len(parse_spreadsheetml_xls(xls_path)["sheets"]) == 32
            _assert_solo_no_runtime_errors(s)
        finally:
            s.close()


def t10_f36_t1_05(h: HNI23Harness) -> None:
    # Cold-boot all lazy UI groups (Cloud modals, Act-As-Staff, Bank/Card Reconcile, Month Backup) work on first click
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    ns = h.server.create_ns("t10_f36_t1_05")
    _seed_cloud_roles(ns)
    for label, action_fn in [
        ("audit_log", lambda s: (s.page.locator("#btnCloudSync").click(), s.page.locator("#cloudConnectedActionsBox button:has-text('Nhật ký thao tác')").click(), s.page.locator("#auditLogModal.open").wait_for(state="visible", timeout=6000))),
        ("cloud_backup", lambda s: (s.page.locator("#btnCloudSync").click(), s.page.locator("#cloudConnectedActionsBox button:has-text('Sao lưu Cloud 7 ngày')").click(), s.page.locator("#cloudBackupModal.open").wait_for(state="visible", timeout=6000))),
        ("act_as_staff", lambda s: (s.page.locator("#btnHeaderActAs").click(), s.page.locator("#actAsStaffModal.open").wait_for(state="visible", timeout=5000))),
        ("month_backup", lambda s: (s.open_feature_group("bk"), s.page.locator("#ddGroup-bk button:has-text('Sao lưu theo tháng')").click(), s.page.locator("#monthBackupModal.open").wait_for(state="visible", timeout=5000))),
    ]:
        s = h.open_session(mode="cloud_gate", ns=ns)
        try:
            s.cloud_login("admin@hni23.vn", "Admin1234")
            action_fn(s)
            s.assert_no_runtime_errors()
        finally:
            s.close()
    h.server.drop_ns(ns.ns)


def t10_f36_t2_01(h: HNI23Harness) -> None:
    # Rapid concurrent lazy triggers while chunk script is held in-flight deduplicate script load cleanly
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    chunk_reqs: list[str] = []
    held_routes: list[Any] = []
    s = h.open_session(mode="offline")
    try:
        def _hold_chunk(route: Any) -> None:
            chunk_reqs.append(route.request.url)
            held_routes.append(route)

        s.context.route("**/chunk-*.js*", _hold_chunk)
        # Trigger 1: opens Bank Reconcile -> issues chunk-reports.js request held in-flight
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        for _ in range(80):
            if held_routes:
                break
            s.page.wait_for_timeout(50)
        assert len(held_routes) == 1, f"Expected chunk request held in-flight, got {chunk_reqs}"

        # Trigger 2 (concurrent while first fetch is still pending in-flight)
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.wait_for_timeout(120)
        assert len(chunk_reqs) == 1, f"Duplicate chunk fetch fired while in-flight: {chunk_reqs}"
        # V25.4: phiếu nộp MB tải sẵn chunk-export.js (logo) từ lúc mở ngày, nên chỉ đếm thẻ của khối đang giữ lại
        assert s.page.locator("script[data-dynamic-chunk='1'][src*='chunk-reports']").count() == 1, "Duplicate <script data-dynamic-chunk='1'> tag injected!"

        while held_routes:
            held_routes.pop(0).continue_()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=8000)
        assert len(chunk_reqs) == 1 and len(chunk_reqs) == len(set(chunk_reqs)), f"Duplicate chunk fetches on concurrent click: {chunk_reqs}"
        s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="hidden", timeout=4000)
        s.assert_no_runtime_errors()
    finally:
        while held_routes:
            try:
                held_routes.pop(0).abort("failed")
            except Exception:
                pass
        try:
            s.context.unroute_all(behavior="ignoreErrors")
        except Exception:
            pass
        s.close()


def t10_f36_t2_02(h: HNI23Harness) -> None:
    # Transient network failure on lazy chunk aborts gracefully (no uncaught pageerror) and succeeds on retry
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    s = h.open_session(mode="offline", allow_offline_errors=True)
    try:
        fail_once = {"active": True}

        def _abort_chunk(route: Any) -> None:
            if fail_once["active"]:
                route.abort("failed")
            else:
                route.continue_()

        s.context.route("**/chunk-*.js*", _abort_chunk)
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.wait_for_timeout(400)
        s.drain_dialogs()
        assert not s.page_errors, f"Failed chunk load caused uncaught pageerror: {s.page_errors}"

        fail_once["active"] = False
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=5000)
        assert not s.page_errors
    finally:
        s.close()


def t10_f36_t2_03(h: HNI23Harness) -> None:
    # Exporting portable HTML after lazy chunks load scrubs all dynamic chunk tags & works offline
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    ns = h.server.create_ns("t10_f36_t2_03")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=5000)
        s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()
        assert s.page.locator("script[data-dynamic-chunk='1']").count() >= 1, "Expected live DOM to hold loaded dynamic chunk tag"

        s.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert re.search(r'data-dynamic-chunk=["\']1["\']', exp_html) is None
        assert re.search(r'<script[^>]+src=["\'][^"\']*chunk-', exp_html) is None
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_f36_t2_04(h: HNI23Harness) -> None:
    # Strict CSP verification across lazy chunks, modals, and Tờ rơi with zero securitypolicyviolation
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    s = h.open_session(mode="offline")
    try:
        _setup_offline_staff(s, 1)
        s.upload_smart_files([BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx"])
        s.accept_dialog()
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t10_f36_t2_05(h: HNI23Harness) -> None:
    # Staff role uses allowed lazy features while blocked cleanly from Manager-only lazy actions
    ns = h.server.create_ns("t10_f36_t2_05")
    _seed_cloud_roles(ns, staff_slot="4")
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        e_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
            (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
            (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 2000000}),
        ], filename="erp_s.xlsx")
        mgr.upload_smart_files([e_buf])
        mgr.accept_dialog()

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.enter_denom(6, 4, 0, 4)
        staff.page.locator("#staffConfirmFab").click()
        staff.accept_dialog()
        staff.page.locator("#askPrintSlipModal.open #btnAskPrintNo").click()
        assert not staff.page.locator("#ddItemBankReconcile").is_visible()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


# ==================== TIER 3 PAIRWISE & TIER 4 END-TO-END SCENARIOS ====================

def t10_t3_01(h: HNI23Harness) -> None:
    # F32 + F36 + F25: SW persistent EXTRAS_CACHE + lazy chunks survive offline reload
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    s = h.open_session(mode="offline", service_workers="allow", user_agent=ZALO_IOS_UA)
    try:
        _setup_offline_staff(s, 6)
        _register_sw(s)
        pre = _dump_caches(s)
        assert not _has_url_suffix(pre, "/toroi.b64") and not _has_url_suffix(pre, "/html2canvas.min.js")

        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        s.wait_extras_cached(("./toroi.b64",), timeout_ms=8000)

        s.context.set_offline(True)
        s.page.reload(wait_until="domcontentloaded")
        s.wait_ready()
        s.select_date(2026, 12, 6)
        s.open_feature_group("rec")
        s.page.locator("#ddItemBankReconcile").click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=8000)
        s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()
        s.page.locator("#bankReconcileModal.open").wait_for(state="hidden", timeout=4000)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        _assert_offline_reload_ok(s)
    finally:
        s.close()


def t10_t3_02(h: HNI23Harness) -> None:
    # F34 + F35: UTC+7 calendar alignment + kick & RTDB rules enforcement
    ns = h.server.create_ns("t10_t3_02")
    uids = _seed_cloud_roles(ns, staff_slot="4")
    staff_uid = uids["staff_uid"]
    ns.set_now_ms(MS_LA_D6_VN_D7)
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7, allow_http_403=True)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        active = s.page.locator(".day-pill.active").first.inner_text().strip()
        assert re.match(r"^7\b", active), f"Expected VN Day 7 in LA timezone, got {active!r}"
        s.enter_sec1_cell(7, "cuoc", 4, "3000000")
        s.wait_cloud_synced(timeout_ms=15000)
        d7 = ns.get_tree("stores/HNI23/months/2026-12/dayStaff/7/4")
        assert d7 and json.loads(d7["payload"])["vals"]["cuoc"] == 3000000, d7

        jwt_pre = _get_jwt(s)
        c_d6, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/months/2026-12/dayStaff/6/4", "val": {"payload": "{}", "updatedAt": ns.now_ms(), "updatedBy": "nv.phuong@hni23.vn", "clientId": "c1"}},
            headers={"Authorization": f"Bearer {jwt_pre}", "X-Mock-Uid": staff_uid},
        )
        assert c_d6 == 403, f"Staff write to VN yesterday Day 6 must fail RTDB rule: {c_d6}"

        ns.seed_tree(f"stores/HNI23/kick/{staff_uid}", ns.now_ms() + 1000)
        c_kicked, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/set",
            {"path": "stores/HNI23/months/2026-12/dayStaff/7/4", "val": {"payload": "{}", "updatedAt": ns.now_ms(), "updatedBy": "nv.phuong@hni23.vn", "clientId": "c1"}},
            headers={"Authorization": f"Bearer {jwt_pre}", "X-Mock-Uid": staff_uid},
        )
        assert c_kicked == 403, f"Kicked Staff token must be denied on Day 7 too: {c_kicked}"
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_t3_03(h: HNI23Harness) -> None:
    # F33 + F35: App Check + resolve-alias + Exported Web PWA bundle config alignment
    ns = h.server.create_ns("t10_t3_03")
    _seed_cloud_roles(ns)
    ns.require_app_check = True
    ns.valid_app_check_tokens = {"mock_appcheck_6LeComboKey"}
    admin = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={
            "appCheckSiteKey": "6LeComboKey",
            "gatewayUrl": f"/__mock_gateway__/{ns.ns}",
        },
    )
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=5000)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Mã tạm')").click()
        admin.accept_dialog()
        temp_msg = admin.accept_dialog()
        temp_code = re.search(r"\b([A-Z0-9]{8})\b", temp_msg).group(1)

        dls = _collect_pwa_bundle_download(
            admin,
            lambda: admin.page.locator("#cloudTabSetup button:has-text('Xuất bản web')").click(),
        )
        exp_html = (admin.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert len(dls) == 14 and set(dls) == set(HNI_PWA_FILES_ALL), dls
        assert "6LeComboKey" in exp_html
        admin.assert_no_runtime_errors()
    finally:
        admin.close()

    staff = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={
            "appCheckSiteKey": "6LeComboKey",
            "gatewayUrl": f"/__mock_gateway__/{ns.ns}",
        },
    )
    try:
        calls_0 = ns.resolve_alias_calls
        staff.cloud_login("nv.phuong", temp_code)
        staff.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        assert ns.resolve_alias_calls > calls_0
        assert any(
            x["op"] == "/api/auth/resolve-alias" and x["token"] == "mock_appcheck_6LeComboKey"
            for x in ns.observed_app_check_headers
        ), ns.observed_app_check_headers
        staff.page.locator("#fcpNew").fill("ComboPw99")
        staff.page.locator("#fcpNew2").fill("ComboPw99")
        staff.page.locator("#forceChangePwModal button:has-text('Lưu')").click()
        staff.accept_dialog("Đã đặt mật khẩu mới")
        staff.assert_no_runtime_errors()
    finally:
        staff.close()
        h.server.drop_ns(ns.ns)


def t10_t4_01(h: HNI23Harness) -> None:
    # Scenario 1: Staff offline entry -> sync -> Manager review/lock -> Admin kick revocation -> fresh re-login
    ns = h.server.create_ns("t10_t4_01")
    uids = _seed_cloud_roles(ns, staff_slot="4")
    staff_uid = uids["staff_uid"]
    admin = h.open_session(mode="cloud_gate", ns=ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, allow_http_403=True, allow_offline_errors=True)
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        _set_gateway_url_via_ui(admin, ns.ns)
        admin.page.locator("#cloudSyncModal button:has-text('Đóng')").first.click()

        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.select_date(2026, 12, 6)
        staff_jwt = _get_jwt(staff)
        staff.context.set_offline(True)
        staff.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        staff.enter_sec1_cell(6, "cuoc", 4, "2500000")
        staff.enter_denom(6, 4, 0, 5)

        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        mgr.page.wait_for_function("() => document.body.innerText.includes('2.500.000')", timeout=10000)
        mgr.lock_day(force_if_guarded=True)

        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=6000)
        admin.page.wait_for_timeout(120)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Đặt lại MK')").click()
        admin.page.locator("#regionResetPwModal.open").wait_for(state="visible", timeout=6000)
        admin.page.locator("#rrResetNewPw").fill("RevokeNew99")
        admin.page.locator("#btnSubmitRegionResetPw").click()
        admin.accept_dialog("Đã đặt lại mật khẩu")

        staff.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=6000)
        staff.drain_dialogs()

        c_rtdb, _ = _http_post_json(
            f"{h.server.base_url}/__mock_rtdb__/{ns.ns}/db/get",
            {"path": "stores/HNI23/months/2026-12/dayShared"},
            headers={"Authorization": f"Bearer {staff_jwt}", "X-Mock-Uid": staff_uid},
        )
        c_gw, b_gw = _http_post_json(
            f"{h.server.base_url}/__mock_gateway__/{ns.ns}/api/notify",
            {"storeId": "HNI23", "eventType": "staff_close", "text": "stale"},
            headers={"Authorization": f"Bearer {staff_jwt}"},
        )
        assert c_rtdb == 403 and c_gw == 401 and b_gw.get("error") == "SESSION_KICKED", (c_rtdb, c_gw, b_gw)
        admin.assert_no_runtime_errors()
        mgr.assert_no_runtime_errors()
    finally:
        admin.close()
        mgr.close()
        staff.close()

    staff2 = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff2.cloud_login("nv.phuong@hni23.vn", "RevokeNew99")
        staff2.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        staff2.page.locator("#fcpNew").fill("StaffFinal99")
        staff2.page.locator("#fcpNew2").fill("StaffFinal99")
        staff2.page.locator("#forceChangePwModal button:has-text('Lưu')").click()
        staff2.accept_dialog("Đã đặt mật khẩu mới")
        assert parse_money_vn(staff2.read_sec1_cell(6, "cuoc", 4)) == 2500000
        staff2.assert_no_runtime_errors()
    finally:
        staff2.close()
        h.server.drop_ns(ns.ns)


def t10_t4_02(h: HNI23Harness) -> None:
    # Scenario 2: Overseas Manager (America/Los_Angeles) cross-midnight workflow (VN Dec 7 vs LA Dec 6)
    ns = h.server.create_ns("t10_t4_02")
    _seed_cloud_roles(ns)
    ns.set_now_ms(MS_LA_D6_VN_D7)
    s = h.open_session(mode="cloud_gate", ns=ns, timezone_id="America/Los_Angeles", now_ms=MS_LA_D6_VN_D7)
    try:
        s.cloud_login("admin@hni23.vn", "Admin1234")
        assert re.match(r"^7\b", s.page.locator(".day-pill.active").first.inner_text().strip())

        s.select_date(2026, 12, 3)
        s.enter_sec1_cell(3, "erp", 0, "1000000")
        s.select_date(2026, 12, 4)
        s.enter_sec1_cell(4, "erp", 0, "1000000")
        s.select_date(2026, 12, 6)
        s.enter_sec1_cell(6, "erp", 0, "2000000")

        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemAudit").click()
        s.page.locator("button:has-text('Khóa tất cả ngày trước hôm nay')").click()
        s.accept_dialog("Ngày 6")
        s.select_date(2026, 12, 6)
        assert "Đã khóa ngày" in s.page.locator("#dayUploadBar").inner_text()

        s.page.locator("#btnCloudSync").click()
        s.unlock_cloud_setup_tab()
        assert int(s.page.locator("#inpRemindHour").input_value()) == 16
        assert int(s.page.locator("#inpRemindMinute").input_value()) == 0
        dls = _collect_pwa_bundle_download(
            s,
            lambda: s.page.locator("#cloudTabSetup button:has-text('Xuất bản web')").click(),
        )
        assert len(dls) == 14 and set(dls) == set(HNI_PWA_FILES_ALL), dls
        exp_html = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
        assert re.search(r'data-dynamic-sdk=["\']1["\']', exp_html) is None
        assert re.search(r'data-dynamic-chunk=["\']1["\']', exp_html) is None
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t10_t4_03(h: HNI23Harness) -> None:
    # Scenario 3: Standalone Portable Single-File HTML (file://, zero sibling files) store day + re-export scrubbing
    ns = h.server.create_ns("t10_t4_03")
    _seed_cloud_roles(ns)
    admin = h.open_session(mode="cloud_gate", ns=ns)
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click()
        _collect_pwa_bundle_download(
            admin,
            lambda: admin.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
        )
        exported_idx = admin.tmp_dir / "index.html"
        admin.assert_no_runtime_errors()
    finally:
        admin.close()

    with tempfile.TemporaryDirectory(prefix="hni23_portable_solo_") as td:
        solo_path = Path(td) / "portable.html"
        shutil.copy2(exported_idx, solo_path)
        s = h.open_session(mode="cloud_gate", ns=ns, entry_url=solo_path.as_uri())
        try:
            assert s.page.evaluate("() => location.protocol") == "file:"
            s.cloud_login("admin@hni23.vn", "Admin1234")
            s.select_date(2026, 12, 1)
            s.upload_smart_files([
                BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
                BASELINE_DIR / "baseline_card_20261201.xlsx",
                BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
                BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
            ])
            s.close_batch_summary_modal()
            assert "36.765.000" in s.read_kpi_strip_text()
            s.open_feature_group("bk")
            xls_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
            assert len(parse_spreadsheetml_xls(xls_path)["sheets"]) == 32

            s.page.locator("#btnCloudSync").click()
            _collect_pwa_bundle_download(
                s,
                lambda: s.page.locator("#cloudConnectedActionsBox button:has-text('Tải bộ file đưa lên Web')").click(),
            )
            re_exp = (s.tmp_dir / "index.html").read_text(encoding="utf-8")
            assert re.search(r'data-dynamic-sdk=["\']1["\']', re_exp) is None
            assert re.search(r'data-dynamic-chunk=["\']1["\']', re_exp) is None
            assert '"db":{}' in re_exp or '"db": {}' in re_exp
            _assert_solo_no_runtime_errors(s)
        finally:
            s.close()
    h.server.drop_ns(ns.ns)


def t10_t4_04(h: HNI23Harness) -> None:
    # Scenario 4: App Check + Worker Alias Proxy Onboarding & Cross-Month History/Conflicts Pruning
    ns = h.server.create_ns("t10_t4_04")
    _seed_cloud_roles(ns, staff_slot="4")
    ns.require_app_check = True
    ns.valid_app_check_tokens = {"mock_appcheck_6LeScenario4"}
    old_ts = ns.now_ms() - 400 * 86400_000
    recent_ts = ns.now_ms() - 3 * 86400_000
    for mk, ts in (("2025-01", old_ts), ("2026-11", recent_ts), ("2026-12", recent_ts)):
        ns.seed_tree(
            f"stores/HNI23/conflicts/{mk}/cf_s4_{mk.replace('-', '')}",
            {"at": ts, "by": "ql.toan@hni23.vn", "dk": "2", "reason": "seed", "kind": "conflict", "cells": "[]", "clientId": "seed"},
        )
        ns.seed_tree(
            f"stores/HNI23/history/{mk}/2/h_s4_{mk.replace('-', '')}",
            {"at": ts, "by": "ql.toan@hni23.vn", "kind": "ql", "n": 1, "changes": "[]", "clientId": "seed"},
        )

    admin = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={
            "appCheckSiteKey": "6LeScenario4",
            "gatewayUrl": f"/__mock_gateway__/{ns.ns}",
        },
    )
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=5000)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Mã tạm')").click()
        admin.accept_dialog()
        temp_code = re.search(r"\b([A-Z0-9]{8})\b", admin.accept_dialog()).group(1)
        admin.page.wait_for_timeout(5500)
        assert not ns.get_tree("stores/HNI23/conflicts/2025-01")
        assert not ns.get_tree("stores/HNI23/history/2025-01")
        assert ns.get_tree("stores/HNI23/conflicts/2026-11")
        assert ns.get_tree("stores/HNI23/history/2026-12")
        admin.assert_no_runtime_errors()
    finally:
        admin.close()

    staff = h.open_session(
        mode="cloud_gate",
        ns=ns,
        cloud_config_overrides={
            "appCheckSiteKey": "6LeScenario4",
            "gatewayUrl": f"/__mock_gateway__/{ns.ns}",
        },
    )
    try:
        calls_0 = ns.resolve_alias_calls
        staff.cloud_login("nv.phuong", temp_code)
        staff.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        assert ns.resolve_alias_calls > calls_0
        staff.page.locator("#fcpNew").fill("Scenario4Pass")
        staff.page.locator("#fcpNew2").fill("Scenario4Pass")
        staff.page.locator("#forceChangePwModal button:has-text('Lưu')").click()
        staff.accept_dialog("Đã đặt mật khẩu mới")
        assert any(x["token"] == "mock_appcheck_6LeScenario4" for x in ns.observed_app_check_headers)
        staff.assert_no_runtime_errors()
    finally:
        staff.close()
        h.server.drop_ns(ns.ns)


def t10_t4_05(h: HNI23Harness) -> None:
    # Scenario 5: PWA Service Worker upgrade & full offline survival of core, Tờ rơi, PDF print, and lazy chunks
    chunk_files = list(h.web_dir.glob("chunk-*.js"))
    assert chunk_files, f"Expected split chunk-*.js files in {h.web_dir}"
    s = h.open_session(mode="offline", service_workers="allow", user_agent=ZALO_IOS_UA)
    try:
        _setup_offline_staff(s, 6)
        _register_sw(s, scoped=True)
        s.enter_sec1_cell(6, "erp", 0, "1000000")
        s.enter_denom(6, 0, 0, 2)
        s.page.locator("#btnFeatureMenu").click()
        s.page.locator("#ddItemToRoi").click()
        s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
        s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
        s.page.keyboard.press("Escape")
        s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
        _trigger_zalo_pdf_print(s)
        s.wait_extras_cached(("./toroi.b64", "./html2canvas.min.js"), timeout_ms=8000)

        old_caches = _dump_caches(s)
        old_shell_keys = [k for k in old_caches if k.startswith("hni23-")]

        sw_orig = (h.web_dir / "sw.js").read_text(encoding="utf-8")
        sw_up = re.sub(r'const\s+CACHE\s*=\s*"[^"]+"', 'const CACHE = "hni23-V99.5"', sw_orig, count=1)
        assert sw_up != sw_orig, "Could not bump CACHE constant in sw.js"

        with h.server.override_sw_js(sw_up, ns=s.ns.ns):
            _update_sw_and_wait_activated(s, "hni23-V99.5")

            c_up = _dump_caches(s)
            assert "hni23-V99.5" in c_up, f"Upgraded shell cache missing: {c_up}"
            for ok in old_shell_keys:
                if ok != "hni23-V99.5":
                    assert ok not in c_up, f"Old shell cache {ok} not pruned: {c_up}"
            assert _has_url_suffix(c_up, "/toroi.b64")
            assert _has_url_suffix(c_up, "/html2canvas.min.js")
            assert _has_url_suffix(c_up, "/hni-fonts.css")

            s.context.set_offline(True)
            s.page.reload(wait_until="domcontentloaded")
            s.wait_ready()
            s.select_date(2026, 12, 6)
            s.open_feature_group("rec")
            s.page.locator("#ddItemBankReconcile").click()
            s.page.locator("#bankReconcileModal.open").wait_for(state="visible", timeout=8000)
            s.page.locator("#bankReconcileModal button:has-text('Đóng')").first.click()
            s.page.locator("#bankReconcileModal.open").wait_for(state="hidden", timeout=4000)
            s.page.locator("#btnFeatureMenu").click()
            s.page.locator("#ddItemToRoi").click()
            s.page.locator("#toRoiOverlay.open").wait_for(state="visible", timeout=10000)
            s.page.frame_locator("#toRoiFrameHost iframe").locator("#drop").wait_for(state="visible", timeout=15000)
            s.page.keyboard.press("Escape")
            s.page.locator("#toRoiOverlay.open").wait_for(state="hidden", timeout=5000)
            _trigger_zalo_pdf_print(s)
            s.open_feature_group("bk")
            xls_path, _ = s.capture_download(lambda: s.page.locator("#ddGroup-bk button:has-text('Xuất Excel')").click())
            assert len(parse_spreadsheetml_xls(xls_path)["sheets"]) == 32
            _assert_offline_reload_ok(s)
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        # F32: V195-SW
        ("T10-F32-T1-01", "F32+V195", "Clean SW install & Staff boot skips upfront toroi.b64 and html2canvas.min.js", t10_f32_t1_01),
        ("T10-F32-T1-02", "F32+V195", "Manager opening Tờ rơi caches toroi.b64 into persistent EXTRAS_CACHE", t10_f32_t1_02),
        ("T10-F32-T1-03", "F32+V195", "Zalo UA PDF print caches html2canvas.min.js into EXTRAS_CACHE & emits PDF", t10_f32_t1_03),
        ("T10-F32-T1-04", "F32+V195", "Offline reload after warming Tờ rơi & PDF print still works completely offline", t10_f32_t1_04),
        ("T10-F32-T1-05", "F32+V195", "SW CACHE upgrade prunes old shell cache while preserving FONT_CACHE & EXTRAS_CACHE", t10_f32_t1_05),
        ("T10-F32-T2-01", "F32+V195", "Offline Staff shift flow after SW reload without downloading extras", t10_f32_t2_01),
        ("T10-F32-T2-02", "F32+V195", "Offline Manager opening uncached toroi.b64 shows graceful fallback error", t10_f32_t2_02),
        ("T10-F32-T2-03", "F32+V195", "Query-string ?v= deduplication in EXTRAS_CACHE and ?vcheck= exclusion", t10_f32_t2_03),
        ("T10-F32-T2-04", "F32+V195", "SW never caches HTTP 500 for extras and serves warmed cache fallback", t10_f32_t2_04),
        ("T10-F32-T2-05", "F32+V195", "SW bypasses POST & RTDB/Gateway API calls without caching", t10_f32_t2_05),
        # F33: V195-PWA
        ("T10-F33-T1-01", "F33+V195", "Built web_V* directory contains all 14 PWA & chunk assets", t10_f33_t1_01),
        ("T10-F33-T1-02", "F33+V195", "Region Admin exportWebNetlifyHTML exports exact 14 PWA files including html2canvas.min.js & chunks", t10_f33_t1_02),
        ("T10-F33-T1-03", "F33+V195", "#cloudTabSetup Xuất bản web exports full bundle and removes stale 8-file copy", t10_f33_t1_03),
        ("T10-F33-T1-04", "F33+V195", "Exported portable index.html scrubs dynamic SDK, html2canvas & chunk tags", t10_f33_t1_04),
        ("T10-F33-T1-05", "F33+V195", "inpRemindHour=16 & inpRemindMinute=00 on boot and in exported portable HTML", t10_f33_t1_05),
        ("T10-F33-T2-01", "F33+V195", "Exported index.html enforces requireCloudLogin:true and locked gate class", t10_f33_t2_01),
        ("T10-F33-T2-02", "F33+V195", "Exported index.html omits notifySecrets tokens and sensitive state", t10_f33_t2_02),
        ("T10-F33-T2-03", "F33+V195", "Exported index.html preserves <meta charset> in 1KB & strict CSP", t10_f33_t2_03),
        ("T10-F33-T2-04", "F33+V195", "Exported manifest.webmanifest, sw.js, and toroi.b64 are valid & non-empty", t10_f33_t2_04),
        ("T10-F33-T2-05", "F33+V195", "Re-opening exported index.html preserves 16:00 defaults with zero runtime/CSP errors", t10_f33_t2_05),
        # F34: V195-TZ
        ("T10-F34-T1-01", "F34+V195", "America/Los_Angeles (VN Dec 7 03:00): boots on Day 7 and Hôm nay jumps to Day 7", t10_f34_t1_01),
        ("T10-F34-T1-02", "F34+V195", "America/Los_Angeles (VN Dec 7 03:00): Staff lands on Day 7 editable while Day 6 locked", t10_f34_t1_02),
        ("T10-F34-T1-03", "F34+V195", "America/Los_Angeles (VN Dec 7 03:00): lockAllPastDays locks through Day 6", t10_f34_t1_03),
        ("T10-F34-T1-04", "F34+V195", "America/Los_Angeles (VN Dec 7 03:00): 3-day manager unlock limit blocks Day 3 & allows Day 4", t10_f34_t1_04),
        ("T10-F34-T1-05", "F34+V195", "America/Los_Angeles (VN Dec 7 03:00): Daily DDMM uses 0712 and Clear Data defaults to Day 7", t10_f34_t1_05),
        ("T10-F34-T2-01", "F34+V195", "America/Los_Angeles (08:30 LA / 23:30 VN): Staff blocked by 23h VN cutoff", t10_f34_t2_01),
        ("T10-F34-T2-02", "F34+V195", "Asia/Tokyo (01:30 JST Dec 7 / 23:30 VN Dec 6): boots on VN Day 6 locked after 23h", t10_f34_t2_02),
        ("T10-F34-T2-03", "F34+V195", "America/Los_Angeles Dec 31 / VN Jan 1 2027 rollover boots to 01/2027 & prompts 12/2026 backup", t10_f34_t2_03),
        ("T10-F34-T2-04", "F34+V195", "UTC (VN Dec 7): Staff offline Day 7 sync passes RTDB UTC+7 day write rule", t10_f34_t2_04),
        ("T10-F34-T2-05", "F34+V195", "America/Los_Angeles (VN Dec 7): 5 wrong 0612 tries persist rate-limit lockout across reload", t10_f34_t2_05),
        # F35: V195-AUTH
        ("T10-F35-T1-01", "F35+F24+V195", "Real kick enforcement across RTDB SDK, .json REST, and Gateway + fresh re-login", t10_f35_t1_01),
        ("T10-F35-T1-02", "F35+F24+V195", "MockRTDBNamespace Firebase Rules parity (notifySecrets, dayShared.byManager, notifyQueue, loginAlias)", t10_f35_t1_02),
        ("T10-F35-T1-03", "F35+V195", "Optional App Check disabled skips firebase-app-check-compat.js & logs in cleanly", t10_f35_t1_03),
        ("T10-F35-T1-04", "F35+V195", "Optional App Check enabled loads SDK & attaches valid X-Firebase-AppCheck header", t10_f35_t1_04),
        ("T10-F35-T1-05", "F35+V195", "Worker POST /api/auth/resolve-alias proxy resolves temp-code login cleanly", t10_f35_t1_05),
        ("T10-F35-T2-01", "F35+F24+V195", "Missing/malformed JWT auth_time, future kick, and kicked admin denied on roleNames, backups & roles", t10_f35_t2_01),
        ("T10-F35-T2-02", "F35+F24+V195", "audit, kick, dayPublic, daySlots, dayStaff, loginAlias RTDB validation boundaries", t10_f35_t2_02),
        ("T10-F35-T2-03", "F35+F24+V195", "Mock Gateway /api/auth/resolve-alias rate-limit, invalid key & App Check boundaries", t10_f35_t2_03),
        ("T10-F35-T2-04", "F35+V195", "Temp-code login on file:// standalone reports missing Gateway; full email still works", t10_f35_t2_04),
        ("T10-F35-T2-05", "F35+V195", "Cross-month history & conflicts retention prunes aged months while keeping recent months", t10_f35_t2_05),
        # F36: V195-SPLIT
        ("T10-F36-T1-01", "F36+V195", "HTTP Online: split chunk-*.js files load lazily across Bank Reconcile, HD 098, Search & Excel", t10_f36_t1_01),
        ("T10-F36-T1-02", "F36+V195", "SW Offline Mode: lazy chunks cached and executable after offline reload", t10_f36_t1_02),
        ("T10-F36-T1-03", "F36+V195", "file:// Unzipped Folder Mode: lazy chunks + Toroi + HD 098 work over file://", t10_f36_t1_03),
        ("T10-F36-T1-04", "F36+V195", "Standalone Portable Single-File HTML (file://, zero sibling files, offline)", t10_f36_t1_04),
        ("T10-F36-T1-05", "F36+V195", "Cold-boot lazy UI modals across Cloud, Act-As-Staff & Backup open on first trigger", t10_f36_t1_05),
        ("T10-F36-T2-01", "F36+V195", "Concurrent triggers while chunk load throttled deduplicate fetch cleanly", t10_f36_t2_01),
        ("T10-F36-T2-02", "F36+V195", "Network failure on lazy chunk load recovers cleanly on retry without pageerror", t10_f36_t2_02),
        ("T10-F36-T2-03", "F36+V195", "Portable HTML export after lazy chunk load scrubs data-dynamic-chunk tags", t10_f36_t2_03),
        ("T10-F36-T2-04", "F36+V195", "Strict CSP verified with zero securitypolicyviolation across chunks, modals & Toroi", t10_f36_t2_04),
        ("T10-F36-T2-05", "F36+V195", "Staff role uses allowed lazy flows while blocked from manager-only lazy flows", t10_f36_t2_05),
        # Tier 3 Pairwise
        ("T10-T3-01", "F32+F36+F25+V195", "Pairwise: SW persistent EXTRAS_CACHE + lazy chunks survive offline reload", t10_t3_01),
        ("T10-T3-02", "F34+F35+V195", "Pairwise: UTC+7 calendar alignment + kick & RTDB day-write rule enforcement", t10_t3_02),
        ("T10-T3-03", "F33+F35+V195", "Pairwise: App Check + resolve-alias + exported Web PWA 14-file bundle", t10_t3_03),
        # Tier 4 Real-World Scenarios
        ("T10-T4-01", "F35+V195", "Scenario 1: Staff offline entry -> sync -> lock -> Admin kick revocation -> fresh re-login", t10_t4_01),
        ("T10-T4-02", "F33+F34+V195", "Scenario 2: Overseas Manager (America/Los_Angeles) cross-midnight closing & Web PWA export", t10_t4_02),
        ("T10-T4-03", "F33+F36+V195", "Scenario 3: Store day via standalone portable single-file HTML (file://, zero siblings) & re-export", t10_t4_03),
        ("T10-T4-04", "F35+V195", "Scenario 4: App Check + Worker alias proxy onboarding & cross-month retention pruning", t10_t4_04),
        ("T10-T4-05", "F32+F36+F25+V195", "Scenario 5: PWA SW upgrade & full offline feature survival (core, Toroi, PDF, lazy chunks)", t10_t4_05),
    ]
