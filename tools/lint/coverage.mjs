// V18.4: ĐO ĐỘ PHỦ UNIT TEST (phần trăm dòng / nhánh / hàm của src/js/modules được unit test chạy qua).
// Unit test chạy app trong vm từ 1 bản gom (tests/helpers/bundle-test.mjs); khi HNI_COVERAGE=1 bản gom có source map
// và được ghi ra file tạm (tests/helpers/main-script.js) để c8 quy số liệu về đúng file module gốc.
//   node coverage.mjs                 tự chạy toàn bộ unit test rồi báo cáo (chạy trên máy)
//   node coverage.mjs --from <dir>    chỉ báo cáo từ lần chạy có sẵn (CI: build.py chạy test với HNI23_COVERAGE_DIR=<dir>)
//   node coverage.mjs --update-baseline   ghi mức hiện tại vào coverage-baseline.json (chỉ khi độ phủ TĂNG)
// Báo lỗi khi độ phủ dòng / nhánh / hàm tụt dưới coverage-baseline.json quá 0,5 điểm (cho phép dao động nhỏ).
// Báo cáo HTML: <dir>/report/index.html (CI tải lên thành artifact).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const BASELINE = path.join(HERE, "coverage-baseline.json");
const C8 = path.join(HERE, "node_modules", ".bin", process.platform === "win32" ? "c8.cmd" : "c8");
const args = process.argv.slice(2);
const fromIdx = args.indexOf("--from");
const dir = path.resolve(fromIdx >= 0 ? args[fromIdx + 1] : path.join(os.tmpdir(), "hni23-coverage"));
const TOLERANCE = 0.5;

if (fromIdx < 0) {
  fs.rmSync(dir, { recursive: true, force: true });
  const tests = fs.readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".test.js")).map((f) => path.join("tests", f));
  const env = { ...process.env, TZ: "Asia/Ho_Chi_Minh", HNI_COVERAGE: "1", NODE_V8_COVERAGE: path.join(dir, "raw"), HNI_COVERAGE_SRC_DIR: path.join(dir, "src") };
  const t = spawnSync(process.execPath, ["--test", "--test-concurrency=2", ...tests], { cwd: ROOT, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (t.status !== 0) { console.error((t.stdout || "").slice(-4000), t.stderr); console.error("Unit test lỗi — chưa đo độ phủ."); process.exit(1); }
}
if (!fs.existsSync(path.join(dir, "raw"))) { console.error(`Không có số liệu độ phủ trong ${dir}/raw`); process.exit(1); }

const rep = spawnSync(C8, [
  "report", "--temp-directory", path.join(dir, "raw"), "--report-dir", path.join(dir, "report"),
  "--reporter", "html", "--reporter", "json-summary", "--reporter", "text-summary",
  "--allowExternal", "--exclude-after-remap", "--exclude", "**/tests/**", "--exclude", "**/tools/**", "--exclude", "**/test-entry.js",
  "--exclude", "**/worker/hni23-gateway.js", "--exclude", "**/node_modules/**"
], { cwd: ROOT, encoding: "utf8" });
if (rep.status !== 0) { console.error(rep.stdout, rep.stderr); process.exit(1); }

const sum = JSON.parse(fs.readFileSync(path.join(dir, "report", "coverage-summary.json"), "utf8"));
const files = Object.keys(sum).filter((k) => k !== "total");
const offTree = files.filter((f) => {
  const p = f.split(path.sep).join("/");
  return !p.includes("/src/js/modules/") && !p.includes("/worker/src/");
});
if (offTree.length) console.log(`ℹ️ ${offTree.length} file ngoài src/js/modules & worker/src lẫn vào báo cáo: ${offTree.slice(0, 3).join(", ")}`);
const cur = { lines: sum.total.lines.pct, branches: sum.total.branches.pct, functions: sum.total.functions.pct };
console.log(`Độ phủ unit test (${files.length} file module): dòng ${cur.lines}% • nhánh ${cur.branches}% • hàm ${cur.functions}%`);
console.log(`Báo cáo chi tiết: ${path.join(dir, "report", "index.html")}`);

if (args.includes("--update-baseline")) {
  fs.writeFileSync(BASELINE, JSON.stringify({ _comment: "Mức độ phủ unit test tối thiểu (%). Chỉ được tăng: node coverage.mjs --update-baseline sau khi thêm test.", ...cur }, null, 2) + "\n");
  console.log(`Đã ghi mức mới vào ${path.relative(ROOT, BASELINE)}`);
  process.exit(0);
}
const base = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : null;
if (!base) { console.error("Chưa có coverage-baseline.json — chạy: node coverage.mjs --update-baseline"); process.exit(1); }
const drops = Object.keys(cur).filter((k) => cur[k] < base[k] - TOLERANCE);
if (drops.length) {
  console.error(drops.map((k) => `✖ Độ phủ ${k} tụt: ${cur[k]}% < mức ${base[k]}% (cho phép lệch ${TOLERANCE})`).join("\n"));
  console.error("Hãy thêm unit test cho phần code mới (hoặc nếu cố ý xóa test: cập nhật mức bằng --update-baseline và ghi lý do trong PR).");
  process.exit(1);
}
const ups = Object.keys(cur).filter((k) => cur[k] > base[k] + TOLERANCE);
if (ups.length) console.log(`ℹ️ Độ phủ đã tăng (${ups.join(", ")}) — chạy "node coverage.mjs --update-baseline" để khóa mức mới.`);
console.log("Độ phủ unit test: đạt.");
