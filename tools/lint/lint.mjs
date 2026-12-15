// ESLint cho: (1) các <script> nội tuyến của web_<APP_VERSION>/index.html ghép lại đúng như trình duyệt chạy
// (APP_VERSION + khối module đã gom + script bảo vệ đổi cửa hàng, làm đẹp giao diện, công cụ tờ rơi),
// (2) từng module ES trong src/js/modules/, (3) Worker.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import globals from "globals";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const verSrc = fs.readFileSync(path.join(ROOT, "src/js/app-version.js"), "utf8");
const ver = (verSrc.match(/const APP_VERSION\s*=\s*"([^"]+)"/) || [])[1];
const htmlPath = path.join(ROOT, `web_${ver}`, "index.html");
if (!fs.existsSync(htmlPath)) {
  console.error(`Chưa có ${path.relative(ROOT, htmlPath)}. Hãy chạy python3 build.py trước.`);
  process.exit(2);
}
const html = fs.readFileSync(htmlPath, "utf8");
const parts = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)]
  .filter(m => !/src=|application\/json|octet-stream/.test(m[1]))
  .map(m => m[2]);
const bundle = parts.join("\n;\n");

const rules = {
  "no-undef": "error",
  "no-global-assign": "error",
  "no-dupe-keys": "error",
  "no-const-assign": "error",
  "no-redeclare": "error",
  "no-dupe-else-if": "error",
  "no-duplicate-case": "error",
  "no-func-assign": "error",
  "use-isnan": "error",
  "valid-typeof": "error",
  "no-compare-neg-zero": "error",
  "no-unreachable": "error",
  "no-self-assign": "error"
};
const browserGlobals = {
  ...globals.browser,
  // Thư viện nạp động / từ Firebase SDK; hộp thoại gắn lên window (modules/core); API của app cho script ngoài
  // khối module (window.HNI — modules/app-api.js, V18.0).
  firebase: "readonly", XLSX: "readonly", JSZip: "readonly",
  uiConfirm: "readonly", uiPrompt: "readonly", uiAlert: "readonly", HNI: "readonly"
};

// Module thuần: chỉ được dùng hàm có sẵn của JavaScript (không document / window / localStorage / biến của app).
const pureModuleGlobals = { ...globals.builtin };
// Module khác: thêm API trình duyệt.
const moduleGlobals = { ...globals.builtin, ...globals.browser };

const eslint = new ESLint({
  cwd: ROOT,
  overrideConfigFile: true,
  overrideConfig: [
    { files: ["**/*.js"], ignores: ["src/js/modules/**"], languageOptions: { ecmaVersion: 2023, sourceType: "script", globals: browserGlobals }, rules },
    { files: ["src/js/modules/pure/**/*.js"], languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: pureModuleGlobals }, rules },
    // V18.4: module dùng hộp thoại riêng (core/ui-dialogs.js: uiAlert / uiConfirm / uiPrompt), không dùng alert/confirm/prompt của trình duyệt.
    { files: ["src/js/modules/**/*.js"], ignores: ["src/js/modules/pure/**"], languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: moduleGlobals }, rules: { ...rules, "no-alert": "error" } },
    { files: ["worker/**/*.js"], languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.serviceworker, ...globals.node } }, rules }
  ]
});

const results = [
  ...(await eslint.lintText(bundle, { filePath: path.join(ROOT, "web-bundle.js") })),
  ...(await eslint.lintFiles(["worker/src/**/*.js"])),
  ...(await eslint.lintFiles(["src/js/modules/**/*.js"]))
];
const formatter = await eslint.loadFormatter("stylish");
const out = await formatter.format(results);
const errors = results.reduce((a, r) => a + r.errorCount, 0);
if (out) console.log(out);
if (errors) {
  console.error(`ESLint: ${errors} lỗi. (Số dòng của web-bundle.js là dòng trong bundle ghép từ index.html.)`);
  process.exit(1);
}
console.log("ESLint: không có lỗi.");
