#!/usr/bin/env python3
"""
Unified E2E runner for Chốt Tiền HNI23 (388 checks across 10 tiers: Tiers 1..9 + Tier 10 V19.5 Phases 1..3).
Usage:
  python3 tests/e2e/run_e2e.py --tier all
  python3 tests/e2e/run_e2e.py --tier 1 --feature F14
  python3 tests/e2e/run_e2e.py --filter T2-F24 --json /tmp/e2e.json
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import multiprocessing
import re
import sys
import time
import traceback
from pathlib import Path
from typing import Callable

E2E_DIR = Path(__file__).resolve().parent
if str(E2E_DIR) not in sys.path:
    sys.path.insert(0, str(E2E_DIR))

from harness import HNI23Harness, resolve_web_dir
import tier1_features
import tier2_boundaries
import tier3_combinations
import tier4_scenarios
import tier5_v123
import tier6_sync
import tier7_staff
import tier8_v15
import tier9_mobile
import tier10_v195
import tier11_v20

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]


def collect_checks(tier: str, feature: str | None, filt: str | None) -> list[tuple[int, CheckTuple]]:
    tiers_map: dict[int, list[CheckTuple]] = {
        1: tier1_features.get_checks(),
        2: tier2_boundaries.get_checks(),
        3: tier3_combinations.get_checks(),
        4: tier4_scenarios.get_checks(),
        5: tier5_v123.get_checks(),
        6: tier6_sync.get_checks(),
        7: tier7_staff.get_checks(),
        8: tier8_v15.get_checks(),
        9: tier9_mobile.get_checks(),
        10: tier10_v195.get_checks(),
        11: tier11_v20.get_checks(),
    }
    selected_tiers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] if tier == "all" else [int(tier)]
    out: list[tuple[int, CheckTuple]] = []
    feat_re = re.compile(rf"\b{re.escape(feature.upper())}\b") if feature else None
    filt_low = filt.lower() if filt else ""

    for tnum in selected_tiers:
        for item in tiers_map[tnum]:
            cid, feat, desc, _fn = item
            if feat_re and not feat_re.search(feat.upper()):
                continue
            if filt_low and filt_low not in cid.lower() and filt_low not in desc.lower() and filt_low not in feat.lower():
                continue
            out.append((tnum, item))
    return out


def _run_check_with_recovery(harness: HNI23Harness, fn: Callable[[HNI23Harness], None]) -> None:
    try:
        fn(harness)
    except Exception as exc:
        msg = f"{type(exc).__name__}: {exc}"
        browser_dead = harness._browser is None or not harness._browser.is_connected()
        if browser_dead and ("TargetClosedError" in msg or "has been closed" in msg or "net::ERR_ABORTED" in msg):
            harness._ensure_browser()
            fn(harness)
        else:
            raise


def _run_worker_chunk(web_dir_str: str, items: list[tuple[int, int, str]], prog_q=None) -> list[dict]:
    if str(E2E_DIR) not in sys.path:
        sys.path.insert(0, str(E2E_DIR))
    tiers_lookup = {
        1: {c[0]: c for c in tier1_features.get_checks()},
        2: {c[0]: c for c in tier2_boundaries.get_checks()},
        3: {c[0]: c for c in tier3_combinations.get_checks()},
        4: {c[0]: c for c in tier4_scenarios.get_checks()},
        5: {c[0]: c for c in tier5_v123.get_checks()},
        6: {c[0]: c for c in tier6_sync.get_checks()},
        7: {c[0]: c for c in tier7_staff.get_checks()},
        8: {c[0]: c for c in tier8_v15.get_checks()},
        9: {c[0]: c for c in tier9_mobile.get_checks()},
        10: {c[0]: c for c in tier10_v195.get_checks()},
    }
    out: list[dict] = []
    with HNI23Harness(web_dir=Path(web_dir_str)) as harness:
        for order_idx, tnum, cid in items:
            _cid, feat, desc, fn = tiers_lookup[tnum][cid]
            t0 = time.monotonic()
            ok = False
            err_msg = ""
            err_tb = ""
            try:
                _run_check_with_recovery(harness, fn)
                ok = True
            except Exception as exc:
                err_msg = f"{type(exc).__name__}: {exc}"
                err_tb = traceback.format_exc()
            dt_ms = int((time.monotonic() - t0) * 1000)
            status = "PASS" if ok else "FAIL"
            row = {
                "order": order_idx,
                "tier": tnum,
                "id": cid,
                "feature": feat,
                "description": desc,
                "status": status,
                "duration_ms": dt_ms,
                "error": err_msg,
                "traceback": err_tb,
            }
            out.append(row)
            if prog_q is not None:
                try:
                    prog_q.put(row)
                except Exception:
                    pass
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Chốt Tiền HNI23 Playwright E2E suite")
    parser.add_argument("--tier", choices=["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "all"], default="all")
    parser.add_argument("--feature", default=None, help="Filter by feature tag e.g. F1..F36, SYNC, STAFF, V195")
    parser.add_argument("--filter", default=None, help="Case-insensitive substring filter on ID/description")
    parser.add_argument("--ids", default=None, help="V20.5: danh sách ID chính xác, cách nhau bằng dấu phẩy (vd T10-F36-T1-01,T10-F36-T2-04)")
    parser.add_argument("--workers", type=int, default=1, help="Number of parallel worker browsers (default: 1)")
    parser.add_argument("--shard", default=None, help="Optional 1-based shard slice K/N (e.g. 1/3)")
    parser.add_argument("--json", default=None, help="Optional path to save JSON report")
    parser.add_argument("--retries", type=int, default=1, help="Chạy lại bài lỗi N lần (mặc định 1; 0 = không chạy lại)")
    args = parser.parse_args()

    web_dir = resolve_web_dir()
    checks = collect_checks(args.tier, args.feature, args.filter)
    if args.ids:
        want = [x.strip().upper() for x in args.ids.split(",") if x.strip()]
        have = {c[1][0].upper() for c in checks}
        missing = [x for x in want if x not in have]
        if missing:
            print(f"ERROR: Không có bài E2E với ID: {', '.join(missing)}", file=sys.stderr)
            return 2
        checks = [c for c in checks if c[1][0].upper() in want]
    if args.shard:
        m_sh = re.match(r"^(\d+)/(\d+)$", args.shard.strip())
        if not m_sh:
            print(f"ERROR: Invalid --shard '{args.shard}' (expected K/N).", file=sys.stderr)
            return 2
        sh_idx, sh_tot = int(m_sh.group(1)), int(m_sh.group(2))
        if sh_idx < 1 or sh_tot < 1 or sh_idx > sh_tot:
            print(f"ERROR: Out-of-range --shard '{args.shard}'.", file=sys.stderr)
            return 2
        checks = [c for i, c in enumerate(checks) if (i % sh_tot) == (sh_idx - 1)]
    print(f"HNI23 E2E Suite | Web Dir: {web_dir} | Selected Checks: {len(checks)} | Workers: {max(1, args.workers)}", flush=True)
    if not checks:
        print("ERROR: No checks matched selection.", file=sys.stderr)
        return 1

    results: list[dict] = []
    tier_stats: dict[str, dict[str, int]] = {}
    t0_all = time.monotonic()

    workers = max(1, min(args.workers, len(checks)))
    if workers == 1:
        with HNI23Harness(web_dir=web_dir) as harness:
            for idx, (tnum, (cid, feat, desc, fn)) in enumerate(checks, 1):
                t_key = f"tier{tnum}"
                tier_stats.setdefault(t_key, {"total": 0, "passed": 0, "failed": 0})
                tier_stats[t_key]["total"] += 1
                t0 = time.monotonic()
                ok = False
                err_msg = ""
                err_tb = ""
                try:
                    _run_check_with_recovery(harness, fn)
                    ok = True
                    tier_stats[t_key]["passed"] += 1
                except Exception as exc:
                    tier_stats[t_key]["failed"] += 1
                    err_msg = f"{type(exc).__name__}: {exc}"
                    err_tb = traceback.format_exc()
                dt_ms = int((time.monotonic() - t0) * 1000)
                status = "PASS" if ok else "FAIL"
                print(f"[{idx:03d}/{len(checks):03d}] {status} {cid} ({feat}) [{dt_ms}ms] - {desc}", flush=True)
                if not ok:
                    print(f"    -> {err_msg}", flush=True)
                results.append({
                    "tier": tnum,
                    "id": cid,
                    "feature": feat,
                    "description": desc,
                    "status": status,
                    "duration_ms": dt_ms,
                    "error": err_msg,
                    "traceback": err_tb,
                })
    else:
        buckets: list[list[tuple[int, int, str]]] = [[] for _ in range(workers)]
        for idx, (tnum, (cid, _feat, _desc, _fn)) in enumerate(checks, 1):
            buckets[(idx - 1) % workers].append((idx, tnum, cid))
        ctx = multiprocessing.get_context("spawn")
        all_rows: list[dict] = []
        done_cnt = 0
        with ctx.Manager() as mgr:
            prog_q = mgr.Queue()
            with concurrent.futures.ProcessPoolExecutor(max_workers=workers, mp_context=ctx) as ex:
                futs = [ex.submit(_run_worker_chunk, str(web_dir), b, prog_q) for b in buckets if b]
                while any(not f.done() for f in futs):
                    try:
                        row = prog_q.get(timeout=0.5)
                        done_cnt += 1
                        print(f"[{done_cnt:03d}/{len(checks):03d}] {row['status']} {row['id']} ({row['feature']}) [{row['duration_ms']}ms] - {row['description']}", flush=True)
                        if row["status"] == "FAIL":
                            print(f"    -> {row['error']}", flush=True)
                    except Exception:
                        pass
                while not prog_q.empty():
                    row = prog_q.get_nowait()
                    done_cnt += 1
                    print(f"[{done_cnt:03d}/{len(checks):03d}] {row['status']} {row['id']} ({row['feature']}) [{row['duration_ms']}ms] - {row['description']}", flush=True)
                    if row["status"] == "FAIL":
                        print(f"    -> {row['error']}", flush=True)
                for fut in concurrent.futures.as_completed(futs):
                    all_rows.extend(fut.result())
        all_rows.sort(key=lambda r: r["order"])
        for row in all_rows:
            row.pop("order", None)
            t_key = f"tier{row['tier']}"
            tier_stats.setdefault(t_key, {"total": 0, "passed": 0, "failed": 0})
            tier_stats[t_key]["total"] += 1
            if row["status"] == "PASS":
                tier_stats[t_key]["passed"] += 1
            else:
                tier_stats[t_key]["failed"] += 1
            results.append(row)

    # Bài lỗi được chạy lại tuần tự (1 trình duyệt, không tranh CPU với luồng khác). Đạt khi chạy lại
    # thì ghi FLAKY (chập chờn): vẫn tính là đạt nhưng được liệt kê riêng để theo dõi và sửa sau.
    flaky_ids: list[str] = []
    retry_rounds = max(0, args.retries)
    for _round in range(retry_rounds):
        fail_rows = [r for r in results if r["status"] == "FAIL"]
        if not fail_rows:
            break
        print(f"\n=== CHẠY LẠI {len(fail_rows)} BÀI LỖI (lần {_round + 1}/{retry_rounds}) ===", flush=True)
        items = [(i, r["tier"], r["id"]) for i, r in enumerate(fail_rows, 1)]
        retry_rows = {row["id"]: row for row in _run_worker_chunk(str(web_dir), items)}
        for r in results:
            rr = retry_rows.get(r["id"]) if r["status"] == "FAIL" else None
            if rr is None:
                continue
            print(f"[retry] {rr['status']} {rr['id']} ({rr['feature']}) [{rr['duration_ms']}ms]", flush=True)
            if rr["status"] == "PASS":
                r["status"] = "FLAKY"
                r["retry_duration_ms"] = rr["duration_ms"]
                flaky_ids.append(r["id"])
                st = tier_stats[f"tier{r['tier']}"]
                st["passed"] += 1
                st["failed"] -= 1
            else:
                r["error"] = rr["error"]
                r["traceback"] = rr["traceback"]

    total_ms = int((time.monotonic() - t0_all) * 1000)
    passed = sum(1 for r in results if r["status"] in ("PASS", "FLAKY"))
    failed = len(results) - passed

    print("\n=== SUMMARY ===", flush=True)
    for tk in sorted(tier_stats.keys()):
        st = tier_stats[tk]
        print(f"  {tk}: {st['passed']}/{st['total']} passed ({st['failed']} failed)", flush=True)
    if flaky_ids:
        print(f"FLAKY (lỗi lần đầu, đạt khi chạy lại): {', '.join(flaky_ids)}", flush=True)
    print(f"TOTAL: {passed}/{len(results)} passed, {failed} failed, {len(flaky_ids)} flaky ({total_ms/1000:.1f}s)", flush=True)

    if args.json:
        report = {
            "web_dir": str(web_dir),
            "total": len(results),
            "passed": passed,
            "failed": failed,
            "flaky": flaky_ids,
            "duration_ms": total_ms,
            "tiers": tier_stats,
            "failures": [r for r in results if r["status"] == "FAIL"],
            "checks": results,
        }
        out_p = Path(args.json)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"Saved JSON report to {out_p}", flush=True)

    return 0 if (failed == 0 and len(results) > 0) else 1


if __name__ == "__main__":
    raise SystemExit(main())
