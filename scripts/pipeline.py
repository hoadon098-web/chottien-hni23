#!/usr/bin/env python3
"""
Pipeline tự động Build + Test + Package + Deploy cho Chốt Tiền HNI23.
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

# V20.5: 8 bài Tier 10 (V19.5) chạy trên mỗi PR — mỗi nhóm F32–F36 1 bài chính + CSP + 1 bài phối hợp (~30 giây).
# Không chọn bài gắn nhãn F24 vì bước smoke F24 ở trên đã chạy 5 bài đó. Đủ 58 bài Tier 10 vẫn chạy hằng tuần.
E2E_SMOKE_TIER10_IDS = (
    "T10-F32-T1-01",  # cài SW sạch, không tải trước toroi.b64 / html2canvas
    "T10-F33-T1-01",  # web_V* đủ 13 file PWA + chunk
    "T10-F34-T1-02",  # máy ở giờ Mỹ: NV vẫn vào đúng ngày theo giờ VN
    "T10-F35-T1-04",  # bật App Check: tải SDK và gắn header X-Firebase-AppCheck hợp lệ
    "T10-F36-T1-01",  # gói JS tải lười chạy được khi online
    "T10-F36-T1-02",  # gói JS tải lười chạy được khi offline
    "T10-F36-T2-04",  # CSP chặt, không lỗi securitypolicyviolation
    "T10-T3-01",      # SW + gói tải lười sống sót sau khi tải lại offline
)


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


CPY_EXCLUDED_DIRS = {".git", "__pycache__", ".pytest_cache", "node_modules", "dist", ".agents", ".wrangler"}
CPY_EXCLUDED_FILES = {"PROJECT.md", "TEST_INFRA.md", "TEST_READY.md", ".DS_Store"}
CPY_EXCLUDED_SUFFIXES = {".pyc", ".pyo", ".log"}


def should_exclude_cpy_rel(rel: Path, extra_excluded_dirs: set[str] | None = None) -> bool:
    parts = rel.parts
    if not parts:
        return False
    extra = extra_excluded_dirs or set()
    for part in parts[:-1]:
        if part in CPY_EXCLUDED_DIRS or part in extra or part.startswith("web_V"):
            return True
    name = parts[-1]
    if name in CPY_EXCLUDED_DIRS or name in extra or name.startswith("web_V"):
        return True
    if name in CPY_EXCLUDED_FILES or name.startswith("._") or name.startswith(".env"):
        return True
    if rel.suffix in CPY_EXCLUDED_SUFFIXES or name.endswith(".zip"):
        return True
    return False


def build_cloudflare_deploy_cmd(env: dict[str, str], web_dir: Path) -> list[str]:
    worker_name = (env.get("CLOUDFLARE_WEB_WORKER") or env.get("CLOUDFLARE_PAGES_PROJECT") or "chottien").strip()
    return [
        "npx",
        "--yes",
        "wrangler@4",
        "deploy",
        "--name",
        worker_name,
        "--assets",
        str(web_dir),
        "--compatibility-date",
        "2026-12-07",
    ]


def package_release_zips(version: str, out_dir: Path, root: Path | None = None) -> tuple[Path, Path]:
    base_root = ROOT if root is None else root
    out_dir.mkdir(parents=True, exist_ok=True)
    web_dir = base_root / f"web_{version}"
    if not web_dir.is_dir():
        raise RuntimeError(f"Không thấy thư mục build {web_dir}")

    web_zip = out_dir / f"web_{version}.zip"
    if web_zip.exists():
        web_zip.unlink()
    with zipfile.ZipFile(web_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for p in sorted(web_dir.rglob("*")):
            if p.is_file() and "__pycache__" not in p.parts and p.name != ".DS_Store" and not p.name.startswith("._"):
                zf.write(p, arcname=p.relative_to(web_dir).as_posix())

    cpy_zip = out_dir / f"CPY_{version}.zip"
    if cpy_zip.exists():
        cpy_zip.unlink()
    extra_dirs = {web_dir.name}
    try:
        out_rel = out_dir.resolve().relative_to(base_root.resolve())
        if out_rel.parts:
            extra_dirs.add(out_rel.parts[0])
    except ValueError:
        pass
    with zipfile.ZipFile(cpy_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for dirpath, dirnames, filenames in os.walk(base_root):
            cur_dir = Path(dirpath)
            rel_dir = cur_dir.relative_to(base_root)
            dirnames[:] = sorted(
                d for d in dirnames
                if d not in CPY_EXCLUDED_DIRS and d not in extra_dirs and not d.startswith("web_V")
            )
            for fn in sorted(filenames):
                p = cur_dir / fn
                rel = rel_dir / fn if str(rel_dir) != "." else Path(fn)
                if should_exclude_cpy_rel(rel, extra_dirs):
                    continue
                if p.is_file():
                    zf.write(p, arcname=f"CPY/{rel.as_posix()}")

    print(f"📦 Đã đóng gói:\n  • {web_zip} ({web_zip.stat().st_size:,} bytes)\n  • {cpy_zip} ({cpy_zip.stat().st_size:,} bytes)", flush=True)
    return web_zip, cpy_zip


def main() -> int:
    parser = argparse.ArgumentParser(description="Chốt Tiền HNI23 Automated CI/CD Pipeline")
    parser.add_argument("--skip-e2e", action="store_true", help="Bỏ qua bước E2E Playwright (chỉ chạy build + unit tests)")
    parser.add_argument("--e2e-smoke", action="store_true", help="Chạy nhóm E2E smoke nhanh (T2-F21-02 + F24 + Tiers 5–9 + 8 bài Tier 10 + Tier 11)")
    parser.add_argument("--e2e-filter", default=None, help="Lọc check cụ thể theo --filter của run_e2e.py")
    parser.add_argument("--e2e-feature", default=None, help="Lọc theo feature F1..F36 cho run_e2e.py")
    parser.add_argument("--workers", type=int, default=1, help="Số browser workers khi chạy E2E")
    parser.add_argument("--minify", action="store_true", help="Build bản phát hành thu gọn JS (cần: cd tools/minify && npm ci)")
    parser.add_argument("--package", action="store_true", help="Đóng gói web_<VER>.zip và CPY_<VER>.zip")
    parser.add_argument("--out-dir", default="dist", help="Thư mục lưu file ZIP đóng gói (mặc định: dist)")
    parser.add_argument("--deploy", choices=["none", "cloudflare", "netlify", "worker", "all"], default="none", help="Tự động deploy sau khi test đạt")
    args = parser.parse_args()

    version = read_app_version()
    print(f"🚀 HNI23 Pipeline | Version: {version} | Root: {ROOT}", flush=True)

    # 1. Build PWA & chạy toàn bộ các suite Unit Tests + Syntax Check trong build.py (KHÔNG --bump)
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
            run_step("E2E Smoke (Tier 10 V19.5: SW, 13 file PWA, giờ VN, đăng xuất từ xa, gói JS tải lười, CSP)",
                     [sys.executable, e2e_runner, "--tier", "10", "--ids", ",".join(E2E_SMOKE_TIER10_IDS)])
            run_step("E2E Smoke (Tier 11 V20.x: gán Thẻ/CK DV, BC mới nhất, nộp 2 lần, 2 máy QL)", [sys.executable, e2e_runner, "--tier", "11"])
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
                raise RuntimeError("Thiếu CLOUDFLARE_API_TOKEN hoặc CLOUDFLARE_ACCOUNT_ID để deploy Cloudflare Workers Assets.")
            run_step("Deploy Cloudflare Workers Assets", build_cloudflare_deploy_cmd(env, web_dir), env=env)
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
