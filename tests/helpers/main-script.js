"use strict";
// Dựng khối script chính của app cho unit test (V18.0): APP_VERSION (src/js/app-version.js) rồi các module ES gom
// bằng tests/helpers/bundle-test.mjs (có cầu nối + điểm thay hàm CHỈ dành cho test). Cần esbuild: cd tools/minify && npm ci.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "../..");
let cachedModulesJs = null;

function computeExtrasVersion() {
  const h = crypto.createHash("sha256");
  for (const name of ["toroi.b64", "html2canvas.min.js"]) {
    h.update(name, "utf8");
    h.update("\0", "utf8");
    h.update(fs.readFileSync(path.join(ROOT, "src/assets", name)));
    h.update("\0", "utf8");
  }
  return h.digest("hex").slice(0, 12);
}

function loadModulesBundle() {
  if (cachedModulesJs === null) {
    const tool = path.join(__dirname, "bundle-test.mjs");
    cachedModulesJs = execFileSync(process.execPath, [tool], { cwd: __dirname, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).replace(/\n+$/, "");
  }
  return cachedModulesJs;
}

// opts.swTemplate: nội dung thay cho "@@SW_TEMPLATE_JSON@@" (mặc định: src/sw.template.js nguyên bản).
function loadMainScriptSource(opts = {}) {
  const ver = fs.readFileSync(path.join(ROOT, "src/js/app-version.js"), "utf8").replace(/\n+$/, "");
  let sw = opts.swTemplate != null ? opts.swTemplate : fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  if (sw.includes("@@EXTRAS_VERSION@@")) {
    sw = sw.replace(/@@EXTRAS_VERSION@@/g, computeExtrasVersion());
  }
  if (sw.includes("@@CHUNKS_SHELL@@")) {
    sw = sw.replace(/@@CHUNKS_SHELL@@/g, ', "./app-core.js", "./chunk-reports.js", "./chunk-export.js", "./chunk-admin.js", "./chunk-setup.js"');
  }
  const bundle = loadModulesBundle().replace('"@@SW_TEMPLATE_JSON@@"', () => JSON.stringify(sw));
  // Đo độ phủ: APP_VERSION đã nằm trong banner của bản gom (giữ đúng số dòng cho source map).
  if (process.env.HNI_COVERAGE === "1") return bundle;
  return [ver, bundle].join("\n");
}

// Đo độ phủ (HNI_COVERAGE=1, tools/lint/coverage.mjs): bản gom chạy bằng vm không có file thật nên c8 không đọc được.
// Ghi mỗi bản gom ra thư mục tạm rồi chạy với đúng tên file đó — c8 đọc file + source map nội tuyến, quy về module gốc.
if (process.env.HNI_COVERAGE === "1") {
  const vm = require("node:vm");
  const os = require("node:os");
  const dir = process.env.HNI_COVERAGE_SRC_DIR || path.join(os.tmpdir(), "hni23-coverage-src");
  fs.mkdirSync(dir, { recursive: true });
  const origRun = vm.runInContext;
  let seq = 0;
  vm.runInContext = function (code, ctx, opts) {
    if (typeof code === "string" && code.includes("//# sourceMappingURL=data:application/json;base64,")) {
      const file = path.join(dir, `bundle-${process.pid}-${seq++}.js`);
      fs.writeFileSync(file, code);
      opts = Object.assign({}, typeof opts === "string" ? { filename: opts } : opts, { filename: file });
    }
    return origRun.call(this, code, ctx, opts);
  };
}

module.exports = { loadMainScriptSource, loadModulesBundle };
