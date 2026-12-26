#!/usr/bin/env python3
"""
Build script khong phu thuoc ben ngoai (chi dung Python 3 thu vien chuan)
cho du an Chot Tien HNI23.

Cach dung:
  python3 build.py                  # Tu dong doc APP_VERSION -> xuat vao web_<APP_VERSION>/
  python3 build.py --out dist_dir   # Xuat vao thu muc tuy chon
  python3 build.py --no-check       # Bo qua buoc kiem tra cu phap JSC & JSON
  python3 build.py --minify         # Ban phat hanh: thu gon <script> (can: cd tools/minify && npm ci)
"""

import argparse
import base64
import gzip
import hashlib
import html
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, "src")

CSS_FILES = [
    # V18.3: CSS chia theo vai trò (không còn tên theo phiên bản). Thứ tự = thứ tự cascade, xem src/css/README.md
    ("base", ""),  # thư mục css/base/: bố cục, bảng, form, in... (ghép theo thứ tự tên file)
    ("theme.css", ' id="css-theme"'),  # màu, token --ui-*, giao diện chung
    ("features.css", ' id="css-features"'),  # màn hình/tính năng (FAB, báo cáo, thẻ...)
    ("phone.css", ' id="css-phone"'),  # tinh chỉnh riêng điện thoại
    ("sync.css", ' id="css-sync"'),  # xung đột đồng bộ & lịch sử sửa
    ("utilities.css", ' id="css-utilities"'),  # V22.4: lớp thay style="..." nội tuyến — PHẢI nạp sau cùng
]

# V18.0: app la module ES (src/js/modules, diem vao main.js) + 1 script thuong khai bao APP_VERSION.
APP_VERSION_JS = "js/app-version.js"

# V18.2: font chữ tách ra file riêng (trước đây nhúng ~205KB vào index.html) -> trang nhẹ hơn,
# Service Worker lưu font 1 lần (cache-first), lần cập nhật sau không phải tải lại font.
FONTS_CSS_SRC = "fonts.css"
FONTS_CSS_OUT = "hni-fonts.css"

ASSET_FILES = [
    "manifest.webmanifest",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "apple-touch-icon.png",
    "toroi.b64",
    "html2canvas.min.js",  # V19.1: in PDF trên điện thoại, chỉ tải khi cần (src/js/modules/print-export-storage/10-print-pdf.js)
]
# V26.0: trang công khai (giới thiệu, quyền riêng tư, điều khoản) mà Google bắt buộc có khi xin quyền Google Drive.
# Trang tĩnh đứng riêng, không nằm trong kho offline của app. Cloudflare mở được cả khi bỏ đuôi .html.
PUBLIC_PAGES = ("gioi-thieu.html", "quyen-rieng-tu.html", "dieu-khoan.html")
EXTRAS_FILES = ("toroi.b64", "html2canvas.min.js")
# V23.2: phần lõi của app nằm ở file riêng (trước đây nhúng trong index.html) -> trang đăng nhập hiện ngay, không chờ tải hết mã app.
CORE_FILE = "app-core.js"
CHUNK_FILES = ("chunk-reports.js", "chunk-export.js", "chunk-admin.js", "chunk-setup.js")
CHUNKS_SHELL_STR = ', "./app-core.js", "./chunk-reports.js", "./chunk-export.js", "./chunk-admin.js", "./chunk-setup.js"'


def compute_extras_version():
    h = hashlib.sha256()
    for name in EXTRAS_FILES:
        h.update(name.encode("utf-8"))
        h.update(b"\0")
        with open(os.path.join(SRC, "assets", name), "rb") as f:
            h.update(f.read())
        h.update(b"\0")
    return h.hexdigest()[:12]


def read_css(name):
    """Đọc 1 khối CSS: file css/<name> hoặc thư mục css/<name>/ (ghép các file .css theo thứ tự tên)."""
    d = os.path.join(SRC, "css", name)
    if os.path.isdir(d):
        return "".join(read_text(f"css/{name}/{f}") for f in sorted(os.listdir(d)) if f.endswith(".css"))
    return read_text(f"css/{name}")


def read_text(rel_path):
    p = os.path.join(SRC, rel_path)
    with open(p, "r", encoding="utf-8-sig") as f:
        return f.read().replace("\r\n", "\n").replace("\r", "\n")


def read_body_html():
    """V24.1: thân trang chia mỗi hộp thoại 1 file trong src/html/body/, ghép theo thứ tự tên file."""
    d = os.path.join(SRC, "html", "body")
    return "".join(read_text(f"html/body/{f}") for f in sorted(os.listdir(d)) if f.endswith(".html"))


def firebase_sdk_version():
    m = re.search(r'FIREBASE_SDK_VER\s*=\s*"([\d.]+)"', read_text("js/modules/pure/app-keys.js"))
    if not m:
        raise RuntimeError("Khong tim thay FIREBASE_SDK_VER trong src/js/modules/pure/app-keys.js")
    return m.group(1)


# V25.6 là ngoại lệ duy nhất của quy tắc V<lớn>.<0..5> (bản cuối do chủ cửa hàng chọn số); sau nó là V26.0.
def next_app_version(ver_str):
    m = re.match(r"^V(?=25\.6$|\d+\.[0-5]$)(\d+)\.(\d)$", str(ver_str or "").strip(), re.ASCII)
    if not m:
        raise RuntimeError(
            f"APP_VERSION khong hop le ({ver_str!r}). Quy tac phien ban: V10.0..V10.5 -> V11.0 (chi gom 2 phan V<chinh>.<0..5>)."
        )
    major = int(m.group(1))
    minor = int(m.group(2))
    if minor >= 5:
        return f"V{major + 1}.0"
    return f"V{major}.{minor + 1}"


def detect_app_version():
    core_js = read_text(APP_VERSION_JS)
    m = re.search(r'const\s+APP_VERSION\s*=\s*"(V[\d.]+)"', core_js, re.ASCII)
    if not m:
        raise RuntimeError("Khong tim thay const APP_VERSION trong src/js/app-version.js")
    ver = m.group(1)
    if not re.match(r"^V(?:\d+\.[0-5]|25\.6)$", ver, re.ASCII):
        raise RuntimeError(
            f"APP_VERSION={ver!r} sai dinh dang! Phai theo quy tac V10.0, V10.1 ... V10.5 -> V11.0 (V<major>.<0..5>)."
        )
    return ver


def bump_app_version_in_source():
    cur_ver = detect_app_version()
    new_ver = next_app_version(cur_ver)
    core_path = os.path.join(SRC, APP_VERSION_JS)
    with open(core_path, "r", encoding="utf-8") as f:
        content = f.read()
    updated, cnt = re.subn(
        r'(const\s+APP_VERSION\s*=\s*")V[\d.]+(")',
        rf'\g<1>{new_ver}\g<2>',
        content,
        count=1,
        flags=re.ASCII,
    )
    if cnt != 1:
        raise RuntimeError("Khong the cap nhat const APP_VERSION trong src/js/app-version.js")
    with open(core_path, "w", encoding="utf-8", newline="\n") as f:
        f.write(updated)
    print(f"🔖 Tang phien ban: {cur_ver} -> {new_ver}")
    notes = os.path.join(ROOT, "release-notes", f"{new_ver}.md")
    if not os.path.exists(notes):
        with open(notes, "w", encoding="utf-8", newline="\n") as f:
            f.write(f"## Điểm mới {new_ver}\n\n")
        print(f"📝 Hay viet ghi chu phat hanh: release-notes/{new_ver}.md")
    return new_ver


MINIFY_DIR = os.path.join(ROOT, "tools", "minify")


def minify_js_snippets(snippets):
    """Thu gon JS bang esbuild (chi bo khoang trang + chu thich, giu nguyen ten ham/bien)."""
    node_bin = shutil.which("node")
    if node_bin is None:
        raise RuntimeError("--minify can Node.js (khong tim thay lenh node)")
    if not os.path.isdir(os.path.join(MINIFY_DIR, "node_modules", "esbuild")):
        raise RuntimeError("--minify can esbuild: chay 'cd tools/minify && npm ci' truoc")
    res = subprocess.run(
        [node_bin, os.path.join(MINIFY_DIR, "minify.mjs")],
        cwd=MINIFY_DIR,
        input=json.dumps({"snippets": snippets}, ensure_ascii=False),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if res.returncode != 0:
        raise RuntimeError(f"Minify JS that bai:\n{res.stderr}")
    out = json.loads(res.stdout)["snippets"]
    if len(out) != len(snippets):
        raise RuntimeError("Minify JS tra ve sai so doan")
    return out


def bundle_es_modules():
    """Gom cac module ES (src/js/modules/main.js + cac file no import) thanh 1 khoi IIFE bang esbuild."""
    node_bin = shutil.which("node")
    if node_bin is None:
        raise RuntimeError("Build can Node.js de gom module ES (khong tim thay lenh node)")
    if not os.path.isdir(os.path.join(MINIFY_DIR, "node_modules", "esbuild")):
        raise RuntimeError("Build can esbuild de gom module ES: chay 'cd tools/minify && npm ci' truoc")
    res = subprocess.run(
        [node_bin, os.path.join(MINIFY_DIR, "bundle-modules.mjs")],
        cwd=MINIFY_DIR,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if res.returncode != 0 or not res.stdout.strip():
        raise RuntimeError(f"Gom module ES that bai:\n{res.stderr}")
    return res.stdout.rstrip("\n")


def bundle_es_modules_chunks():
    """Tach cac module ES thanh phan loi (core) + 4 chunk tai luoi (chunk-reports.js, chunk-export.js, chunk-admin.js, chunk-setup.js)."""
    node_bin = shutil.which("node")
    if node_bin is None:
        raise RuntimeError("Build can Node.js de gom module ES (khong tim thay lenh node)")
    if not os.path.isdir(os.path.join(MINIFY_DIR, "node_modules", "esbuild")):
        raise RuntimeError("Build can esbuild de gom module ES: chay 'cd tools/minify && npm ci' truoc")
    res = subprocess.run(
        [node_bin, os.path.join(MINIFY_DIR, "bundle-modules.mjs"), "--chunks-json"],
        cwd=MINIFY_DIR,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    if res.returncode != 0 or not res.stdout.strip():
        raise RuntimeError(f"Tach chunk ES module that bai:\n{res.stderr}")
    data = json.loads(res.stdout)
    if not data.get("core") or not isinstance(data.get("chunks"), dict):
        raise RuntimeError("bundle-modules.mjs --chunks-json tra ve du lieu khong hop le")
    return data


def bundle_worker_gateway(node_bin, worker_js):
    """V18.3: gom worker/src/*.js -> worker/hni23-gateway.js. V21.2: file này là file tự sinh, không commit
    (.gitignore); wrangler deploy thẳng từ worker/src/index.js. Bản gom dùng cho unit test và để dán vào Cloudflare Dashboard."""
    if not os.path.isdir(os.path.join(MINIFY_DIR, "node_modules", "esbuild")):
        raise RuntimeError("Gom Worker can esbuild: chay 'cd tools/minify && npm ci' truoc")
    res = subprocess.run(
        [node_bin, os.path.join(MINIFY_DIR, "bundle-worker.mjs")],
        cwd=MINIFY_DIR, capture_output=True, text=True, encoding="utf-8",
    )
    if res.returncode != 0 or not res.stdout.strip():
        raise RuntimeError(f"Gom Worker that bai:\n{res.stderr}")
    new_txt = res.stdout
    old_txt = open(worker_js, encoding="utf-8").read() if os.path.isfile(worker_js) else ""
    if new_txt == old_txt:
        print("  ✓ worker/hni23-gateway.js khop worker/src/")
        return
    with open(worker_js, "w", encoding="utf-8", newline="\n") as f:
        f.write(new_txt)
    print("  ✓ Da gom worker/src/ -> worker/hni23-gateway.js")


def compact_css_for_bundle(css_txt):
    stripped = re.sub(
        r'("[^"\\]*(?:\\.[^"\\]*)*"|\'[^\'\\]*(?:\\.[^\'\\]*)*\')|/\*[\s\S]*?\*/',
        lambda m: m.group(1) or "",
        css_txt,
    )
    return "\n".join(ln.strip() for ln in stripped.splitlines() if ln.strip())


# ==================== V18.4: CSP (Content-Security-Policy) ====================
# Chỉ cho chạy script nội tuyến có mã băm SHA-256 build tính sẵn (của index.html và của công cụ tờ rơi chạy trong
# khung srcdoc — khung này thừa hưởng CSP của trang), script ngoài chỉ từ chính trang + Firebase.
# Không dùng 'unsafe-inline' / 'unsafe-eval' cho script: chuỗi HTML lỡ chứa <script> / onclick=... cũng không chạy.
CSP_MARKER = "<!-- @@CSP@@ -->"
CSP_SCRIPT_HOSTS = [
    "https://www.gstatic.com",  # Firebase JS SDK & reCAPTCHA
    "https://www.google.com/recaptcha/",  # Firebase App Check reCAPTCHA v3
    "https://www.recaptcha.net/recaptcha/",  # reCAPTCHA fallback domain
    "https://*.firebasedatabase.app",  # Realtime Database (kiểu long-polling nạp bằng thẻ <script>)
    "https://*.firebaseio.com",
    "https://apis.google.com",  # Firebase Auth nạp sẵn trên điện thoại / Safari
    "blob:",  # pdf.js trong công cụ tờ rơi + chunk fallback trên file://
]
CSP_CONNECT_HOSTS = [
    "https://*.googleapis.com",  # Firebase Auth & App Check (identitytoolkit, securetoken, firebaseappcheck)
    "https://www.google.com/recaptcha/",
    "https://www.recaptcha.net/recaptcha/",
    "https://*.firebasedatabase.app",
    "wss://*.firebasedatabase.app",
    "https://*.firebaseio.com",
    "wss://*.firebaseio.com",
    "https://www.gstatic.com",
    "https://*.workers.dev",  # Cloud Gateway (Cloudflare Worker)
    "https://api.telegram.org",  # gửi Telegram thẳng từ trình duyệt khi chưa có Gateway
]
_JS_SCRIPT_TYPES = ("", "text/javascript", "application/javascript", "module")


def inline_script_hashes(html_txt):
    """Mã băm 'sha256-...' của mọi <script> nội tuyến có chạy (bỏ qua khối dữ liệu JSON / octet-stream / js-worker)."""
    out = []
    for m in re.finditer(r"<script([^>]*)>([\s\S]*?)</script>", html_txt):
        attrs, body = m.group(1), m.group(2)
        if re.search(r"\bsrc\s*=", attrs):
            continue
        tm = re.search(r'\btype\s*=\s*"([^"]*)"', attrs)
        if (tm.group(1).strip().lower() if tm else "") not in _JS_SCRIPT_TYPES:
            continue
        h = "'sha256-" + base64.b64encode(hashlib.sha256(body.encode("utf-8")).digest()).decode("ascii") + "'"
        if h not in out:
            out.append(h)
    return out


def toroi_loader_js():
    """Đoạn script cố định host.js chèn vào chỗ /*@@HNI_INIT@@*/ (đọc từ hằng TOROI_INIT_LOADER trong src/toroi/host.js)."""
    m = re.search(r"^const TOROI_INIT_LOADER = '([^'\n]*)';$", read_text("toroi/host.js"), re.M)
    if not m:
        raise RuntimeError("Thieu hang TOROI_INIT_LOADER = '...'; trong src/toroi/host.js")
    return m.group(1)


def read_toroi_html():
    raw = read_text("assets/toroi.b64").strip()
    m = re.match(r"^(?:window\.)?__HNI_TOROI_B64\s*=\s*[\"']([A-Za-z0-9+/=\s]+)[\"']\s*;?$", raw)
    b64 = re.sub(r"\s+", "", m.group(1) if m else raw)
    return gzip.decompress(base64.b64decode(b64)).decode("utf-8")


def toroi_script_hashes():
    toroi_html = read_toroi_html()
    if toroi_html.count("/*@@HNI_INIT@@*/") != 1:
        raise RuntimeError("Cong cu to roi (toroi.b64) phai co dung 1 cho /*@@HNI_INIT@@*/")
    return inline_script_hashes(toroi_html.replace("/*@@HNI_INIT@@*/", toroi_loader_js()))


def build_csp(script_hashes):
    directives = [
        "default-src 'self'",
        "script-src 'self' " + " ".join(script_hashes + CSP_SCRIPT_HOSTS),
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self' data:",
        "connect-src 'self' " + " ".join(CSP_CONNECT_HOSTS),
        "frame-src 'self' https://*.firebaseapp.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/ https://www.recaptcha.net/recaptcha/",
        "worker-src 'self' blob:",
        "manifest-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ]
    return "; ".join(directives)


def inject_csp(html_txt):
    if html_txt.count(CSP_MARKER) != 1:
        raise RuntimeError("Thieu (hoac thua) marker <!-- @@CSP@@ --> trong src/html/head.html")
    csp = build_csp(inline_script_hashes(html_txt) + toroi_script_hashes())
    return html_txt.replace(CSP_MARKER, f'<meta http-equiv="Content-Security-Policy" content="{csp}">')


def assemble_html(app_version, minify=False):
    head_tpl = read_text("html/head.html").replace("@@APP_VERSION@@", app_version)

    style_blocks = []
    for fname, attrs in CSS_FILES:
        css_txt = compact_css_for_bundle(read_css(fname))
        style_blocks.append(f"<style{attrs}>\n{css_txt}\n</style>")
    # V23.2: font (~150 KB) tải song song, không chặn hiển thị: media="print" rồi chuyển sang "all" khi tải xong.
    # Trong lúc chờ dùng "HNI Sans Tam" (Arial / Roboto chỉnh cỡ bằng font thật, src/css/theme.css) nên chữ không nhảy dòng.
    font_js = (
        "(function(){var l=document.getElementById('hniFontEmbed');if(!l)return;"
        "function on(){l.media='all';}"
        "if(l.sheet)on();else{l.addEventListener('load',on);l.addEventListener('error',on);}})();"
        # Tải sẵn Firebase SDK cùng lúc với app-core.js (trước đây đợi app-core.js chạy xong mới tải).
        "(function(){if(location.protocol!=='https:')return;"
        f"['app','auth','database'].forEach(function(n){{var p=document.createElement('link');p.rel='preload';p.as='script';p.fetchPriority='low';"
        f"p.href='https://www.gstatic.com/firebasejs/{firebase_sdk_version()}/firebase-'+n+'-compat.js';document.head.appendChild(p);}});}})();"
    )
    styles_joined = "\n".join(style_blocks + [
        f'<link rel="stylesheet" id="hniFontEmbed" href="{FONTS_CSS_OUT}" media="print">',
        f"<script>{font_js}</script>",
    ])
    if "<!-- @@STYLES@@ -->" not in head_tpl:
        raise RuntimeError("Thieu marker <!-- @@STYLES@@ --> trong src/html/head.html")
    head_html = head_tpl.replace("<!-- @@STYLES@@ -->", styles_joined)

    rules_raw = read_text("firebase.rules.json")
    rules_obj = json.loads(rules_raw)
    rules_formatted = json.dumps(rules_obj, ensure_ascii=False, indent=2)
    rules_escaped = html.escape(rules_formatted, quote=False)

    body_tpl = read_body_html().replace("@@APP_VERSION@@", app_version)
    if "@@FIREBASE_RULES_PREVIEW@@" not in body_tpl:
        raise RuntimeError("Thieu marker @@FIREBASE_RULES_PREVIEW@@ trong src/html/body/")
    body_html = body_tpl.replace("@@FIREBASE_RULES_PREVIEW@@", rules_escaped).rstrip("\n")

    emb_obj = json.loads(read_text("config/embedded-data.json"))
    emb_obj["version"] = app_version
    emb_json = json.dumps(emb_obj, ensure_ascii=False, separators=(",", ":"))

    cfg_obj = json.loads(read_text("config/cloud-config.json"))
    cfg_json = json.dumps(cfg_obj, ensure_ascii=False, separators=(",", ":"))

    guard_js = read_text("js/00-store-switch-guard.js").strip("\n")
    sw_tpl_raw = (
        read_text("sw.template.js")
        .replace("@@EXTRAS_VERSION@@", compute_extras_version())
        .replace("@@CHUNKS_SHELL@@", CHUNKS_SHELL_STR)
    )
    sw_tpl_json = json.dumps(sw_tpl_raw, ensure_ascii=False)
    # APP_VERSION (script thuong) dung truoc, roi khoi module ES loi gom bang esbuild.
    chunks_bundle = bundle_es_modules_chunks()
    main_js = "\n".join([read_text(APP_VERSION_JS).rstrip("\n"), chunks_bundle["core"]])
    sw_marker = '"@@SW_TEMPLATE_JSON@@"'
    if main_js.count(sw_marker) != 1:
        raise RuntimeError("Thieu (hoac thua) chuoi giu cho \"@@SW_TEMPLATE_JSON@@\" trong src/js/modules/boot/boot.js")
    main_js = main_js.replace(sw_marker, sw_tpl_json)
    polish_js = read_text("js/09-ui-polish.js").strip("\n")

    toroi_css = read_text("toroi/overlay.css").strip("\n")
    toroi_html = read_text("toroi/overlay.html").strip("\n")
    toroi_js = read_text("toroi/host.js").strip("\n")

    chunk_names = list(CHUNK_FILES)
    chunk_codes = [chunks_bundle["chunks"][fn] for fn in chunk_names]

    if minify:
        minified = minify_js_snippets([guard_js, main_js, polish_js, toroi_js, *chunk_codes])
        guard_js, main_js, polish_js, toroi_js = minified[:4]
        chunk_codes = minified[4:]

    # Thứ tự chạy giữ như cũ: APP_VERSION + khối module -> lớp biểu tượng -> công cụ tờ rơi. Nạp bằng defer nên chạy sau khi có đủ HTML.
    chunks_out = {CORE_FILE: ";\n".join([main_js, polish_js, toroi_js])}
    chunks_out.update(zip(chunk_names, chunk_codes))
    # V22.3: index.html KHÔNG còn nhúng bản gzip của 3 khối tải lười (~180 KB gzip mỗi lần tải trang mà web không dùng tới).
    # Web / PWA / thư mục giải nén nạp ./chunk-*.js; file HTML đơn lẻ (file://) do nút "Tải bộ file đưa lên Web" xuất ra
    # tự nhúng lại khối (src/js/modules/pwa-boot/08-pwa-boot.js: embedChunksForStandalone).

    parts = [
        head_html.rstrip("\n"),
        body_html,
        f'<script id="hni23-embedded-data" type="application/json">{emb_json}</script>',
        f'<script id="hni23-cloud-config" type="application/json">{cfg_json}</script>',
        f"<script>\n{guard_js}\n</script>",
        f'<script id="hniCoreScript" src="./{CORE_FILE}?v={app_version}" defer></script>',
        "",
        "<!-- V7.4.2: Tạo tờ rơi SP trọng điểm (công cụ chạy trong khung riêng, không đụng số liệu chốt tiền) -->",
        f"<style>\n{toroi_css}\n</style>",
        toroi_html,
        "",
        "</body></html>",
    ]
    return "\ufeff" + inject_csp("\n".join(parts)), rules_formatted, chunks_out


def check_js_syntax(js_snippets):
    node_bin = shutil.which("node")
    if node_bin is not None:
        with tempfile.TemporaryDirectory(prefix="hni_build_node_") as td:
            checker = os.path.join(td, "chk_node.js")
            with open(checker, "w", encoding="utf-8") as f:
                f.write(
                    'const fs = require("fs");\n'
                    'const vm = require("vm");\n'
                    'const code = fs.readFileSync(process.argv[2], "utf8");\n'
                    'new vm.Script(code, { filename: process.argv[3] || "snippet.js" });\n'
                )
            for label, code in js_snippets:
                sp = os.path.join(td, "snippet.js")
                with open(sp, "w", encoding="utf-8") as sf:
                    sf.write(code)
                res = subprocess.run([node_bin, checker, sp, label], capture_output=True, text=True)
                if res.returncode != 0:
                    raise RuntimeError(f"Loi cu phap JS o [{label}]:\n{res.stderr.strip()}")
                print(f"  ✓ Node syntax OK: {label} ({len(code):,} chars)")
        return
    if shutil.which("osascript") is None:
        print("⚠️ Khong tim thay node hay osascript — bo qua kiem tra cu phap JS.")
        return
    with tempfile.TemporaryDirectory(prefix="hni_build_chk_") as td:
        checker = os.path.join(td, "chk.js")
        with open(checker, "w", encoding="utf-8") as f:
            f.write(
                'ObjC.import("Foundation");\n'
                "function run(argv){\n"
                "  var path = argv[0];\n"
                '  var ns = $.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, null);\n'
                '  if (!ns) throw new Error("Cannot read " + path);\n'
                "  var s = ObjC.unwrap(ns);\n"
                "  new Function(s);\n"
                '  return "OK";\n'
                "}\n"
            )
        for label, code in js_snippets:
            sp = os.path.join(td, "snippet.js")
            with open(sp, "w", encoding="utf-8") as sf:
                sf.write(code)
            res = subprocess.run(
                ["osascript", "-l", "JavaScript", checker, sp],
                capture_output=True,
                text=True,
            )
            if res.returncode != 0:
                raise RuntimeError(f"Loi cu phap JS o [{label}]:\n{res.stderr.strip()}")
            print(f"  ✓ JSC syntax OK: {label} ({len(code):,} chars)")


def check_js_with_jsc(js_snippets):
    return check_js_syntax(js_snippets)



def check_csp(html_txt):
    """V18.4: CSP phải có, script-src không có 'unsafe-inline'/'unsafe-eval', mọi script nội tuyến (trang + tờ rơi) có mã băm,
    và không còn thuộc tính on...= (CSP chặn, nút sẽ chết)."""
    m = re.search(r'<meta http-equiv="Content-Security-Policy" content="([^"]+)">', html_txt)
    assert m, "Thieu <meta http-equiv=Content-Security-Policy> trong index.html"
    csp = m.group(1)
    script_src = next((d for d in csp.split(";") if d.strip().startswith("script-src ")), "")
    assert script_src and "'unsafe-inline'" not in script_src and "'unsafe-eval'" not in script_src, "CSP script-src khong duoc co unsafe-inline/unsafe-eval"
    missing = [h for h in inline_script_hashes(html_txt) + toroi_script_hashes() if h not in script_src]
    assert not missing, f"CSP thieu ma bam cua {len(missing)} script noi tuyen"
    body_only = re.sub(r"<script([^>]*)>[\s\S]*?</script>", "", html_txt)
    handlers = re.findall(r"<[a-zA-Z][^>]*\son[a-z]+\s*=", body_only)
    assert not handlers, f"Con thuoc tinh on...= trong HTML (CSP se chan): {handlers[:3]}"
    print(f"  ✓ CSP OK (script-src khong unsafe-inline, {script_src.count('sha256-')} ma bam)")


def run_checks(out_dir, html_out, app_version, chunks_out=None):
    # 1. Validate JSON outputs
    for rel in ["firebase.rules.json", "manifest.webmanifest"]:
        p = os.path.join(ROOT if rel == "firebase.rules.json" else out_dir, rel)
        json.loads(open(p, "r", encoding="utf-8").read())
        print(f"  ✓ JSON valid: {rel}")

    # Verify #firebaseRulesPreview in HTML matches firebase.rules.json
    m_prev = re.search(
        r'<div class="cloud-code-box fs-min12" id="firebaseRulesPreview">([\s\S]*?)</div>',
        html_out,
    )
    assert m_prev, "Khong tim thay #firebaseRulesPreview trong HTML da build"
    rules_in_html = json.loads(html.unescape(m_prev.group(1)))
    rules_disk = json.loads(open(os.path.join(ROOT, "firebase.rules.json"), "r", encoding="utf-8").read())
    assert rules_in_html == rules_disk, "#firebaseRulesPreview khong khop firebase.rules.json"
    print("  ✓ #firebaseRulesPreview khop 100% firebase.rules.json")
    check_csp(html_out)

    # 2. Check toroi.b64 integrity
    toroi_path = os.path.join(out_dir, "toroi.b64")
    toroi_txt = open(toroi_path, "r", encoding="utf-8").read()
    assert len(toroi_txt) > 100_000 and 'window.__HNI_TOROI_B64="' in toroi_txt, "toroi.b64 khong hop le hoac qua nho"
    print(f"  ✓ toroi.b64 OK ({len(toroi_txt):,} bytes)")

    # 3. Extract all JS blocks from built index.html + sw.js + toroi.b64 + chunk-*.js and run cross-platform JS syntax check
    snippets = []
    idx = 0
    core_script_bytes = 0
    for m in re.finditer(r"<script([^>]*)>([\s\S]*?)</script>", html_out):
        attrs, body = m.group(1), m.group(2)
        if 'type="application/json"' in attrs or 'type="application/octet-stream"' in attrs:
            if 'type="application/json"' in attrs:
                json.loads(body)
            continue
        idx += 1
        if re.search(r"\bsrc\s*=", attrs):
            continue
        snippets.append((f"index.html script #{idx}", body))
    sw_txt = open(os.path.join(out_dir, "sw.js"), "r", encoding="utf-8").read()
    assert app_version in sw_txt, "sw.js khong chua APP_VERSION"
    assert "@@APP_VERSION@@" not in sw_txt and "@@EXTRAS_VERSION@@" not in sw_txt and "@@CHUNKS_SHELL@@" not in sw_txt, "sw.js con placeholder chua thay"
    shell_m = re.search(r"const\s+SHELL\s*=\s*\[([^\]]*)\]", sw_txt)
    assert shell_m, "sw.js thieu SHELL"
    assert "toroi.b64" not in shell_m.group(1) and "html2canvas.min.js" not in shell_m.group(1), "SHELL khong duoc precache toroi.b64/html2canvas.min.js"
    assert "hni-extras-" in sw_txt and "./toroi.b64" in sw_txt and "./html2canvas.min.js" in sw_txt, "sw.js thieu cache rieng cho toroi.b64/html2canvas.min.js"
    assert f"./{FONTS_CSS_OUT}" in sw_txt, f"sw.js thieu ./{FONTS_CSS_OUT} (cache font)"

    core_path = os.path.join(out_dir, CORE_FILE)
    core_txt = open(core_path, "r", encoding="utf-8").read().rstrip("\n")
    if chunks_out is not None:
        assert core_txt == chunks_out[CORE_FILE], f"{CORE_FILE} tren dia khong khop ket qua bundle"
    assert f"./{CORE_FILE}" in shell_m.group(1), f"sw.js SHELL thieu ./{CORE_FILE}"
    assert f'<script id="hniCoreScript" src="./{CORE_FILE}?v={app_version}" defer></script>' in html_out, f"index.html khong nap {CORE_FILE}"
    core_script_bytes = len(core_txt.encode("utf-8"))
    snippets.append((CORE_FILE, core_txt))

    total_chunk_bytes = 0
    for fn in CHUNK_FILES:
        cp = os.path.join(out_dir, fn)
        assert os.path.isfile(cp) and os.path.getsize(cp) > 0, f"Thieu hoac rong chunk file: {cp}"
        chunk_txt = open(cp, "r", encoding="utf-8").read().rstrip("\n")
        if chunks_out is not None:
            assert chunk_txt == chunks_out[fn], f"{fn} tren dia khong khop ket qua bundle"
        assert f"./{fn}" in shell_m.group(1), f"sw.js SHELL thieu ./{fn}"
        short = fn.removeprefix("chunk-").removesuffix(".js")
        assert f'id="hni23-chunk-{short}"' not in html_out, f"V22.3: index.html khong duoc nhung lai #hni23-chunk-{short}"
        total_chunk_bytes += len(chunk_txt.encode("utf-8"))
        snippets.append((fn, chunk_txt))

    assert total_chunk_bytes > 400_000, f"Tong dung luong chunk qua nho ({total_chunk_bytes} bytes)"
    assert core_script_bytes > 0 and total_chunk_bytes / (core_script_bytes + total_chunk_bytes) >= 0.25, (
        f"Ty le tach code chua dat: core={core_script_bytes:,}, chunks={total_chunk_bytes:,}"
    )
    print(f"  ✓ Code splitting OK: core {core_script_bytes:,} bytes, {len(CHUNK_FILES)} chunks {total_chunk_bytes:,} bytes (+gzip fallback)")

    fonts_txt = open(os.path.join(out_dir, FONTS_CSS_OUT), "r", encoding="utf-8").read()
    assert fonts_txt.count("@font-face") >= 8 and "font/woff2" in fonts_txt, f"{FONTS_CSS_OUT} khong hop le"
    snippets.append(("sw.js", sw_txt))
    snippets.append(("toroi.b64", toroi_txt))
    check_js_syntax(snippets)

    # 3b. Verify living user guide exists
    guide_path = os.path.join(ROOT, "HUONG_DAN_SU_DUNG.md")
    if not os.path.isfile(guide_path) or os.path.getsize(guide_path) <= 1000:
        raise RuntimeError("Thieu hoac rong file HUONG_DAN_SU_DUNG.md tai thu muc goc du an")
    print(f"  ✓ HUONG_DAN_SU_DUNG.md OK ({os.path.getsize(guide_path):,} bytes)")

    # 4. Run Node unit test suites
    tests_dir = os.path.join(ROOT, "tests")
    suite_paths = [
        os.path.join(tests_dir, name)
        for name in sorted(os.listdir(tests_dir))
        if name.endswith(".test.js") and os.path.isfile(os.path.join(tests_dir, name))
    ]
    node_bin = shutil.which("node")
    worker_js = os.path.join(ROOT, "worker", "hni23-gateway.js")
    if node_bin is not None and os.path.isdir(os.path.join(ROOT, "worker", "src")):
        bundle_worker_gateway(node_bin, worker_js)
    if node_bin is not None and os.path.isfile(worker_js):
        w_chk = subprocess.run([node_bin, "--check", worker_js], cwd=ROOT, capture_output=True, text=True)
        if w_chk.returncode != 0:
            raise RuntimeError(f"Cu phap worker/hni23-gateway.js loi:\n{w_chk.stdout}\n{w_chk.stderr}")
        print("  ✓ worker/hni23-gateway.js ES module syntax OK")
    if suite_paths and node_bin is not None:
        env = os.environ.copy()
        env["HNI23_BUILD_HTML"] = os.path.join(out_dir, "index.html")
        env["HNI23_BUILD_SW"] = os.path.join(out_dir, "sw.js")
        env["HNI23_ROOT"] = ROOT
        # V15.5: chạy test theo giờ Việt Nam như máy thật ở cửa hàng (app tính "hôm nay" của NV theo giờ VN).
        env["TZ"] = "Asia/Ho_Chi_Minh"
        # V18.4: đo độ phủ unit test khi có HNI23_COVERAGE_DIR (CI đặt) — tools/lint/coverage.mjs đọc kết quả ở đó.
        cov_dir = os.environ.get("HNI23_COVERAGE_DIR", "").strip()
        if cov_dir:
            cov_dir = os.path.abspath(cov_dir)
            shutil.rmtree(cov_dir, ignore_errors=True)
            env["HNI_COVERAGE"] = "1"
            env["NODE_V8_COVERAGE"] = os.path.join(cov_dir, "raw")
            env["HNI_COVERAGE_SRC_DIR"] = os.path.join(cov_dir, "src")
        t_res = subprocess.run(
            [node_bin, "--test", "--test-concurrency=2", *suite_paths],
            cwd=ROOT,
            env=env,
            capture_output=True,
            text=True,
        )
        if t_res.returncode != 0:
            raise RuntimeError(f"Unit tests that bai:\n{t_res.stdout}\n{t_res.stderr}")
        ran_labels = ", ".join(f"tests/{os.path.basename(p)}" for p in suite_paths)
        print(f"  ✓ Unit tests DAT ({len(suite_paths)} suites): {ran_labels}")


SIZE_BUDGET_PATH = os.path.join(ROOT, "tools", "size-budget.json")


def check_size_budget(out_dir):
    """V21.2: bản phát hành (--minify) không được vượt ngân sách dung lượng trong tools/size-budget.json."""
    with open(SIZE_BUDGET_PATH, encoding="utf-8") as f:
        budget = json.load(f)
    over = []
    rows = []
    for kind in ("gzip", "raw"):
        for fn, limit in budget.get(kind, {}).items():
            with open(os.path.join(out_dir, fn), "rb") as f:
                data = f.read()
            size = len(gzip.compress(data, 9)) if kind == "gzip" else len(data)
            rows.append(f"{fn} {size:,}/{limit:,} ({kind})")
            if size > limit:
                over.append(f"{fn}: {size:,} bytes ({kind}) > ngan sach {limit:,}")
    if over:
        raise RuntimeError("Vuot ngan sach dung luong (tools/size-budget.json):\n  " + "\n  ".join(over))
    print("  ✓ Ngan sach dung luong OK: " + "; ".join(rows))


def build(out_arg=None, run_verify=True, sync_root_rules=True, minify=False):
    app_version = detect_app_version()
    if not out_arg:
        for entry in os.listdir(ROOT):
            if entry.startswith("web_V") and entry != f"web_{app_version}":
                stale_dir = os.path.join(ROOT, entry)
                if os.path.isdir(stale_dir):
                    shutil.rmtree(stale_dir, ignore_errors=True)
    out_dir = os.path.abspath(out_arg) if out_arg else os.path.join(ROOT, f"web_{app_version}")
    os.makedirs(out_dir, exist_ok=True)

    scripts_dir = os.path.join(ROOT, "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import gen_firebase_rules  # noqa: E402
    if os.environ.get("CI"):
        mismatches, _ = gen_firebase_rules.sync_firebase_rules(check=True, sync_root=sync_root_rules)
        if mismatches:
            raise RuntimeError(
                "Firebase Rules chua khop src/firebase.rules.src.json ("
                + ", ".join(mismatches)
                + ") — chay 'python3 scripts/gen_firebase_rules.py' roi commit file nay"
            )
    else:
        gen_firebase_rules.sync_firebase_rules(check=False, sync_root=sync_root_rules)

    # Luon build ban day du truoc: kiem tra + unit test chay tren ban nay (de doc, dung so dong).
    # --minify chi thu gon JS o buoc cuoi, sau khi moi kiem tra deu dat.
    html_out, rules_formatted, chunks_out = assemble_html(app_version)
    with open(os.path.join(out_dir, "index.html"), "w", encoding="utf-8", newline="\n") as f:
        f.write(html_out)
    for fn, code in chunks_out.items():
        with open(os.path.join(out_dir, fn), "w", encoding="utf-8", newline="\n") as f:
            f.write(code + "\n")

    extras_version = compute_extras_version()
    sw_out = (
        read_text("sw.template.js")
        .replace("@@APP_VERSION@@", app_version)
        .replace("@@EXTRAS_VERSION@@", extras_version)
        .replace("@@CHUNKS_SHELL@@", CHUNKS_SHELL_STR)
    )
    with open(os.path.join(out_dir, "sw.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write(sw_out)

    for asset in ASSET_FILES:
        shutil.copy2(os.path.join(SRC, "assets", asset), os.path.join(out_dir, asset))
    for page in PUBLIC_PAGES:
        shutil.copy2(os.path.join(SRC, "html", "pages", page), os.path.join(out_dir, page))
    with open(os.path.join(out_dir, FONTS_CSS_OUT), "w", encoding="utf-8", newline="\n") as f:
        f.write(compact_css_for_bundle(read_css(FONTS_CSS_SRC)) + "\n")

    if sync_root_rules:
        with open(os.path.join(ROOT, "firebase.rules.json"), "w", encoding="utf-8", newline="\n") as f:
            f.write(rules_formatted + "\n")

    print(f"✅ Build thanh cong {app_version} -> {out_dir}")
    print(f"   15 file PWA: index.html ({len(html_out.encode('utf-8')):,} bytes), sw.js, manifest.webmanifest, toroi.b64, html2canvas.min.js, {FONTS_CSS_OUT}, 4 icon PNG, {CORE_FILE} + {len(CHUNK_FILES)} chunk JS ({', '.join(CHUNK_FILES)}); kem {len(PUBLIC_PAGES)} trang cong khai")
    if run_verify:
        print("🔍 Dang kiem tra tu dong...")
        run_checks(out_dir, html_out, app_version, chunks_out)
        print("✅ Tat ca kiem tra build deu DAT!")
    if minify:
        min_html, _, min_chunks = assemble_html(app_version, minify=True)
        if run_verify:
            snippets = [
                (f"index.html (minify) script #{i + 1}", m.group(2))
                for i, m in enumerate(re.finditer(r"<script([^>]*)>([\s\S]*?)</script>", min_html))
                if 'type="application/' not in m.group(1) and " src=" not in m.group(1)
            ] + [(f"{fn} (minify)", code) for fn, code in min_chunks.items()]
            check_js_syntax(snippets)
            for fn in CHUNK_FILES:
                short = fn.removeprefix("chunk-").removesuffix(".js")
                assert f'id="hni23-chunk-{short}"' not in min_html, f"V22.3: index.html (minify) khong duoc nhung #hni23-chunk-{short}"
        with open(os.path.join(out_dir, "index.html"), "w", encoding="utf-8", newline="\n") as f:
            f.write(min_html)
        for fn, code in min_chunks.items():
            with open(os.path.join(out_dir, fn), "w", encoding="utf-8", newline="\n") as f:
                f.write(code + "\n")
        print(f"🗜️ Da thu gon JS: index.html {len(html_out.encode('utf-8')):,} -> {len(min_html.encode('utf-8')):,} bytes")
        check_size_budget(out_dir)
    return out_dir, app_version


def main():
    parser = argparse.ArgumentParser(description="Build goi web Chot Tien HNI23 tu src/")
    parser.add_argument("--out", help="Thu muc xuat (mac dinh: web_<APP_VERSION>)")
    parser.add_argument("--no-check", action="store_true", help="Bo qua kiem tra JS/JSON sau build")
    parser.add_argument("--no-root-rules", action="store_true", help="Khong ghi de firebase.rules.json o thu muc goc")
    parser.add_argument("--bump", action="store_true", help="Tang APP_VERSION theo quy tac V10.0..V10.5 -> V11.0 truoc khi build")
    parser.add_argument("--minify", action="store_true", help="Thu gon JS (bo khoang trang/chu thich) cho ban phat hanh; can tools/minify/node_modules")
    args = parser.parse_args()
    if args.bump:
        bump_app_version_in_source()
    build(args.out, run_verify=not args.no_check, sync_root_rules=not args.no_root_rules, minify=args.minify)


if __name__ == "__main__":
    main()
