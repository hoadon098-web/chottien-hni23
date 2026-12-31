// V18.4: KIỂM TRA KIỂU DỮ LIỆU bằng TypeScript (tsc) trên code JS + JSDoc — không đổi cách build, không có file .ts.
// Chạy: cd tools/lint && npm ci && node typecheck.mjs   (CI chạy cùng ESLint / architecture.mjs)
// 3 tầng, tầng sau chặt hơn:
//   1. Toàn bộ app (tsconfig.json): mọi module + 3 script ngoài khối module (00-store-switch-guard, 09-ui-polish, tờ rơi).
//      Bắt gọi hàm không tồn tại, sai số tham số, sai tên thuộc tính của kiểu đã khai báo (types/*.d.ts), HNI.x sai tên
//      trong công cụ tờ rơi... DOM được nới (types/dom-loose.d.ts) để không phải ép kiểu từng ô input.
//   2. Module thuần + kho trạng thái state/ + core/diag.js, core/ui-toast.js (tsconfig.strict.json, V21.4): thêm strictNullChecks — bắt chỗ có thể đọc thuộc tính của null/undefined.
//   2b. (V22.0) cloud-sync/ + state/ (tsconfig.sync.json): noImplicitAny — mọi tham số / biến có kiểu.
//   3. Module thuần đã chú thích đủ JSDoc (TYPED_FILES, tsconfig.typed.json): thêm noImplicitAny — mọi tham số /
//      biến đều có kiểu. Thêm file vào TYPED_FILES khi đã chú thích xong (danh sách chỉ được dài thêm).
//   2c. (V23.2) Toàn bộ app (tsconfig.full.json): noImplicitAny — mọi tham số / biến của mọi module đều có kiểu.
//   4. (V22.2, V23.2 mở rộng ra toàn app + Worker) Số chữ `any` trong JSDoc chỉ được giảm (any-baseline.json, theo từng file).
//   5. (V23.2) Số chỗ chưa kiểm null của từng file chỉ được giảm (null-baseline.json).
//      Đã giảm thì chạy: node typecheck.mjs --update-baseline để khóa mức mới.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PURE = path.resolve(HERE, "../../src/js/modules/pure");
const TYPED_FILES = [
  "app-constants.js", "app-keys.js", "ccq-release.js", "ckdv-merge.js", "data-sanitize.js", "day-staff.js", "deposit-split.js", "erp-hash.js",
  "format-vn.js", "html-safety.js", "mb-slip-logo.js", "password-hash.js", "report-date.js", "report-staff-names.js", "report-text.js",
  "sync-conflicts.js", "sync-core.js", "sync-merge.js", "sync-merge-slices.js", "sync-slot-projection.js", "ckdv-merge-tokens.js",
  "day-note-summary.js", "day-has-data.js", "staff-full-name.js", "login-name.js", "version-compare.js", "card-claims.js",
  "ckdv-sanitize.js", "report-bank-text.js", "sync-merge-ccq.js", "sync-merge-claims.js", "firebase-auth-error.js", "hd098-lines.js",
  "day-undo-scope.js", "sync-lost-edits.js", "day-split.js", "ccq-items.js"
];
const tsc = path.join(HERE, "node_modules", ".bin", process.platform === "win32" ? "tsc.cmd" : "tsc");

function run(project) {
  const r = spawnSync(tsc, ["-p", path.join(HERE, project), "--pretty", "false"], { encoding: "utf8", cwd: HERE });
  if (r.error) throw r.error;
  const out = (r.stdout || "") + (r.stderr || "");
  const tsErrs = out.split("\n").filter((l) => /error TS\d+/.test(l));
  if (tsErrs.length) return tsErrs;
  if (r.status !== 0) {
    const rawLines = out.split("\n").map((l) => l.trim()).filter(Boolean);
    return rawLines.length ? rawLines : [`tsc thất bại (exit code ${r.status ?? "null"}, signal ${r.signal ?? "none"})`];
  }
  return [];
}

const pureFiles = fs.readdirSync(PURE).filter((f) => f.endsWith(".js")).sort();
const typedSet = new Set(TYPED_FILES);
const pureSet = new Set(pureFiles);

let failed = 0;
const tiers = [
  ["tsconfig.json", "toàn bộ app", null],
  ["tsconfig.full.json", "toàn bộ app + noImplicitAny", null],
  ["tsconfig.strict.json", "module thuần + kho trạng thái + core/diag, ui-toast + strictNullChecks", null],
  ["tsconfig.typed.json", `module thuần chú thích đủ (${TYPED_FILES.length}/${pureFiles.length} file) + core/diag, ui-toast + noImplicitAny`, null],
  ["tsconfig.worker.json", "Cloudflare Worker (worker/src)", null],
  // V22.0: lớp đồng bộ Cloud + kho trạng thái — mọi tham số / biến phải có kiểu (noImplicitAny). Chỉ tính lỗi trong 2 thư mục
  // này (file khác được nạp theo import vẫn kiểm ở tầng "toàn bộ app").
  ["tsconfig.sync.json", "đồng bộ Cloud (cloud-sync/) + kho trạng thái (state/) + noImplicitAny", (l) => /modules\/(cloud-sync|state)\//.test(l)]
];
for (const [project, label, filter] of tiers) {
  const errs = run(project).filter((l) => !filter || filter(l));
  if (errs.length) {
    failed += errs.length;
    console.error(`✖ ${label}: ${errs.length} lỗi kiểu`);
    console.error(errs.map((l) => "  " + l.replace(/^(\.\.\/)+/, "")).join("\n"));
  } else {
    console.log(`✓ ${label}: không có lỗi kiểu`);
  }
}
for (const f of TYPED_FILES) {
  if (!pureSet.has(f)) { console.error(`✖ TYPED_FILES có ${f} nhưng không có trong src/js/modules/pure/`); failed++; }
}
for (const f of pureFiles) {
  if (!typedSet.has(f)) { console.error(`✖ src/js/modules/pure/${f} chưa có trong TYPED_FILES`); failed++; }
}
if (TYPED_FILES.length !== typedSet.size) {
  console.error(`✖ TYPED_FILES có tên trùng lặp (${TYPED_FILES.length} vs ${typedSet.size})`);
  failed++;
}
// ---------- (V22.2, V23.2 cho toàn app + Worker) Khóa số `any`: chỉ được giảm ----------
const ROOT = path.resolve(HERE, "../..");
const ANY_DIRS = ["src/js", "worker/src"];
const ANY_BASELINE = path.join(HERE, "any-baseline.json");
/** @returns {Record<string, number>} */
function countAny() {
  /** @type {Record<string, number>} */
  const out = {};
  for (const d of ANY_DIRS) {
    for (const f of fs.readdirSync(path.join(ROOT, d), { recursive: true }).map(String).filter((x) => x.endsWith(".js")).sort()) {
      const rel = `${d}/${f.split(path.sep).join("/")}`;
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      let n = 0;
      for (const c of src.match(/\/\*\*[\s\S]*?\*\//g) || []) if (c.includes("@")) n += (c.match(/\bany\b/g) || []).length;
      if (n) out[rel] = n;
    }
  }
  return out;
}
const anyNow = countAny();
const anyTotal = Object.values(anyNow).reduce((a, b) => a + b, 0);
if (process.argv.includes("--update-baseline")) {
  fs.writeFileSync(ANY_BASELINE, JSON.stringify({ total: anyTotal, files: anyNow }, null, 2) + "\n");
  console.log(`✓ Đã ghi any-baseline.json: ${anyTotal} chữ any trong toàn app + Worker`);
} else {
  const base = fs.existsSync(ANY_BASELINE) ? JSON.parse(fs.readFileSync(ANY_BASELINE, "utf8")) : { total: 0, files: {} };
  const grew = Object.entries(anyNow).filter(([f, n]) => n > (base.files[f] || 0));
  if (grew.length) {
    failed += grew.length;
    console.error(`✖ Số \`any\` tăng (chỉ được giảm — hãy dùng kiểu thật trong types/*.d.ts):`);
    console.error(grew.map(([f, n]) => `  ${f}: ${base.files[f] || 0} → ${n}`).join("\n"));
  } else {
    const hint = anyTotal < base.total ? ` (đã giảm từ ${base.total} — chạy --update-baseline để khóa mức mới)` : "";
    console.log(`✓ \`any\` trong toàn app + Worker: ${anyTotal}, không tăng${hint}`);
  }
}

// ---------- (V23.2) Kiểm null cho toàn app: file đã sạch phải giữ sạch, file còn lỗi chỉ được giảm ----------
const NULL_BASELINE = path.join(HERE, "null-baseline.json");
/** @type {Record<string, number>} */
const nullNow = {};
for (const l of run("tsconfig.null.json")) {
  const f = (/^(?:\.\.\/)+(.+?)\(\d+,\d+\)/.exec(l) || [])[1] || "khác";
  nullNow[f] = (nullNow[f] || 0) + 1;
}
const nullTotal = Object.values(nullNow).reduce((a, b) => a + b, 0);
if (process.argv.includes("--update-baseline")) {
  const files = Object.fromEntries(Object.entries(nullNow).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(NULL_BASELINE, JSON.stringify({ total: nullTotal, files }, null, 2) + "\n");
  console.log(`✓ Đã ghi null-baseline.json: ${nullTotal} chỗ chưa kiểm null trong ${Object.keys(nullNow).length} file`);
} else {
  const base = JSON.parse(fs.readFileSync(NULL_BASELINE, "utf8"));
  const grew = Object.entries(nullNow).filter(([f, n]) => n > (base.files[f] || 0));
  if (grew.length) {
    failed += grew.length;
    console.error("✖ Số chỗ chưa kiểm null tăng (chạy tsc -p tsconfig.null.json để xem dòng):");
    console.error(grew.map(([f, n]) => `  ${f}: ${base.files[f] || 0} → ${n}`).join("\n"));
  } else console.log(`✓ chỗ chưa kiểm null: ${nullTotal}, không tăng`);
}

if (failed) { console.error(`\nKiểm tra kiểu: ${failed} lỗi.`); process.exit(1); }
console.log("Kiểm tra kiểu: đạt.");
