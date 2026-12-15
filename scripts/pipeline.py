#!/usr/bin/env python3
"""
Pipeline tự động Build + Test + Package + Deploy cho Chốt Tiền HNI23 (V18.1).
Ví dụ sử dụng:
  python3 scripts/pipeline.py --skip-e2e --package
  python3 scripts/pipeline.py --e2e-smoke --package --out-dir dist
  python3 scripts/pipeline.py --e2e-filter T2-F21-02 --package --deploy cloudflare
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def read_app_version() -> str:
    txt = (ROOT / "src" / "js" / "app-version.js").read_text(encoding="utf-8")
    m = re.search(r'APP_VERSION\s*=\s*"([^"]+)"', txt)
    if not m:
        raise RuntimeError("Không tìm thấy APP_VERSION trong src/js/app-version.js")
    return m.group(1)


def run_step(name: str, cmd: list[str], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    print(f"\n=== [{name}] {' '.join(cmd)} ===", flush=True)
    t0 = time.monotonic()
    res = subprocess.run(cmd, cwd=str(cwd or ROOT), env=env)
    dt = time.monotonic() - t0
    if res.returncode != 0:
        raise RuntimeError(f"Bước '{name}' thất bại với exit code {res.returncode} sau {dt:.1f}s")
    print(f"=== [{name}] HOÀN TẤT ({dt:.1f}s) ===", flush=True)


def package_release_zips(version: str, out_dir: Path) -> tuple[Path, Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    web_dir = ROOT / f"web_{version}"
    if not web_dir.is_dir():
        raise RuntimeError(f"Không thấy thư mục build {web_dir}")

    web_zip = out_dir / f"web_{version}.zip"
    if web_zip.exists():
        web_zip.unlink()
    with zipfile.ZipFile(web_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(web_dir.rglob("*")):
            if p.is_file() and "__pycache__" not in p.parts:
                zf.write(p, arcname=p.relative_to(web_dir).as_posix())

    cpy_zip = out_dir / f"CPY_{version}.zip"
    if cpy_zip.exists():
        cpy_zip.unlink()
    excluded_dirs = {".git", "__pycache__", ".pytest_cache", "node_modules", "dist"}
    with zipfile.ZipFile(cpy_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(ROOT.rglob("*")):
            rel = p.relative_to(ROOT)
            if any(part in excluded_dirs for part in rel.parts):
                continue
            if p.suffix in {".pyc", ".pyo"} or p.name.endswith(".zip"):
                continue
            if p.is_file():
                zf.write(p, arcname=f"CPY/{rel.as_posix()}")

    print(f"📦 Đã đóng gói:\n  • {web_zip} ({web_zip.stat().st_size:,} bytes)\n  • {cpy_zip} ({cpy_zip.stat().st_size:,} bytes)", flush=True)
    return web_zip, cpy_zip


def main() -> int:
    parser = argparse.ArgumentParser(description="Chốt Tiền HNI23 Automated CI/CD Pipeline")
    parser.add_argument("--skip-e2e", action="store_true", help="Bỏ qua bước E2E Playwright (chỉ chạy build + unit tests)")
    parser.add_argument("--e2e-smoke", action="store_true", help="Chạy nhóm E2E smoke nhanh (T2-F21-02 + F24)")
    parser.add_argument("--e2e-filter", default=None, help="Lọc check cụ thể theo --filter của run_e2e.py")
    parser.add_argument("--e2e-feature", default=None, help="Lọc theo feature F1..F25 cho run_e2e.py")
    parser.add_argument("--workers", type=int, default=1, help="Số browser workers khi chạy E2E")
    parser.add_argument("--minify", action="store_true", help="Build bản phát hành thu gọn JS (cần: cd tools/minify && npm ci)")
    parser.add_argument("--package", action="store_true", help="Đóng gói web_<VER>.zip và CPY_<VER>.zip")
    parser.add_argument("--out-dir", default="dist", help="Thư mục lưu file ZIP đóng gói (mặc định: dist)")
    parser.add_argument("--deploy", choices=["none", "cloudflare", "netlify", "worker", "all"], default="none", help="Tự động deploy sau khi test đạt")
    args = parser.parse_args()

    version = read_app_version()
    print(f"🚀 HNI23 Pipeline | Version: {version} | Root: {ROOT}", flush=True)

    # 1. Build PWA & chạy bộ 5 suite Unit Tests + Syntax Check trong build.py (KHÔNG --bump)
    build_cmd = [sys.executable, str(ROOT / "build.py")]
    if args.minify:
        build_cmd.append("--minify")
    run_step("Build & Unit Tests", build_cmd)

    # 2. Xác minh tệp web đầu ra
    web_dir = ROOT / f"web_{version}"
    for req_file in ("index.html", "sw.js", "manifest.webmanifest"):
        fp = web_dir / req_file
        if not fp.is_file() or fp.stat().st_size == 0:
            raise RuntimeError(f"Thiếu hoặc rỗng tệp build bắt buộc: {fp}")

    # 3. E2E Playwright Verification
    if not args.skip_e2e:
        e2e_runner = str(ROOT / "tests" / "e2e" / "run_e2e.py")
        if args.e2e_filter:
            run_step(f"E2E Filter ({args.e2e_filter})", [sys.executable, e2e_runner, "--filter", args.e2e_filter, "--workers", str(max(1, args.workers))])
        elif args.e2e_feature:
            run_step(f"E2E Feature ({args.e2e_feature})", [sys.executable, e2e_runner, "--feature", args.e2e_feature, "--workers", str(max(1, args.workers))])
        elif args.e2e_smoke:
            run_step("E2E Smoke (IndexedDB/Lock T2-F21-02)", [sys.executable, e2e_runner, "--filter", "T2-F21-02"])
            run_step("E2E Smoke (F24 Role Presence)", [sys.executable, e2e_runner, "--feature", "F24"])
            run_step("E2E Smoke (Tier 5 V12.3 workflows)", [sys.executable, e2e_runner, "--tier", "5"])
            run_step("E2E Smoke (Tier 6 đồng bộ nhiều máy QL)", [sys.executable, e2e_runner, "--tier", "6"])
            run_step("E2E Smoke (Tier 7 nhân viên thay đổi / phát sinh)", [sys.executable, e2e_runner, "--tier", "7"])
            run_step("E2E Smoke (Tier 8 V15: Tổng tháng khoảng ngày, Đối chiếu số liệu)", [sys.executable, e2e_runner, "--tier", "8"])
            run_step("E2E Smoke (Tier 9 khung điện thoại: NV & QL)", [sys.executable, e2e_runner, "--tier", "9"])
        else:
            run_step("E2E Full Suite", [sys.executable, e2e_runner, "--tier", "all", "--workers", str(max(1, args.workers))])

    # 4. Đóng gói bản phát hành
    if args.package:
        out_path = Path(args.out_dir)
        if not out_path.is_absolute():
            out_path = ROOT / out_path
        package_release_zips(version, out_path)

    # 5. Deploy (chỉ chạy khi chỉ định --deploy và có biến môi trường xác thực)
    if args.deploy != "none":
        env = os.environ.copy()
        if args.deploy in ("cloudflare", "all"):
            if not env.get("CLOUDFLARE_API_TOKEN") or not env.get("CLOUDFLARE_ACCOUNT_ID"):
                raise RuntimeError("Thiếu CLOUDFLARE_API_TOKEN hoặc CLOUDFLARE_ACCOUNT_ID để deploy Cloudflare Pages.")
            proj = env.get("CLOUDFLARE_PAGES_PROJECT", "chot-tien-hni23")
            run_step("Deploy Cloudflare Pages", ["npx", "--yes", "wrangler", "pages", "deploy", str(web_dir), f"--project-name={proj}"], env=env)
        if args.deploy in ("worker", "all"):
            if not env.get("CLOUDFLARE_API_TOKEN") or not env.get("CLOUDFLARE_ACCOUNT_ID"):
                raise RuntimeError("Thiếu CLOUDFLARE_API_TOKEN hoặc CLOUDFLARE_ACCOUNT_ID để deploy Cloudflare Worker.")
            run_step("Deploy Cloudflare Worker Gateway", ["npx", "--yes", "wrangler", "deploy"], cwd=ROOT / "worker", env=env)
        if args.deploy in ("netlify", "all"):
            if not env.get("NETLIFY_AUTH_TOKEN") or not env.get("NETLIFY_SITE_ID"):
                raise RuntimeError("Thiếu NETLIFY_AUTH_TOKEN hoặc NETLIFY_SITE_ID để deploy Netlify.")
            run_step("Deploy Netlify", ["npx", "--yes", "netlify-cli", "deploy", "--prod", f"--dir={web_dir}"], env=env)

    print(f"\n✅ PIPELINE HNI23 ({version}) HOÀN TẤT THÀNH CÔNG!", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
