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
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PURE = path.resolve(HERE, "../../src/js/modules/pure");
const TYPED_FILES = [
  "app-constants.js", "app-keys.js", "ckdv-merge.js", "data-sanitize.js", "day-staff.js", "deposit-split.js", "erp-hash.js",
  "format-vn.js", "html-safety.js", "password-hash.js", "report-date.js", "report-staff-names.js", "report-text.js",
  "sync-conflicts.js", "sync-core.js", "sync-merge.js", "sync-merge-slices.js", "sync-slot-projection.js", "ckdv-merge-tokens.js",
  "day-note-summary.js"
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
if (failed) { console.error(`\nKiểm tra kiểu: ${failed} lỗi.`); process.exit(1); }
console.log("Kiểm tra kiểu: đạt.");
