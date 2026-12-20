// ESLint cho: (1) các <script> nội tuyến của web_<APP_VERSION>/index.html ghép lại đúng như trình duyệt chạy
// (APP_VERSION + khối module đã gom + script bảo vệ đổi cửa hàng, làm đẹp giao diện, công cụ tờ rơi),
// (2) từng module ES trong src/js/modules/, (3) Worker.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import globals from "globals";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const verSrc = fs.readFileSync(path.join(ROOT, "src/js/app-version.js"), "utf8");
const ver = (verSrc.match(/const APP_VERSION\s*=\s*"([^"]+)"/) || [])[1];
const envHtml = (process.env.HNI23_BUILD_HTML || "").trim();
const htmlPath = envHtml
  ? (path.isAbsolute(envHtml)
    ? envHtml
    : (fs.existsSync(path.resolve(process.cwd(), envHtml))
      ? path.resolve(process.cwd(), envHtml)
      : path.resolve(ROOT, envHtml)))
  : path.join(ROOT, `web_${ver}`, "index.html");
const relHtml = path.relative(ROOT, htmlPath);
const shownHtml = relHtml.startsWith("..") ? htmlPath : relHtml;
if (!fs.existsSync(htmlPath)) {
  console.error(`Chưa có ${shownHtml}. Hãy chạy python3 build.py trước.`);
  process.exit(2);
}
const html = fs.readFileSync(htmlPath, "utf8");
const htmlDir = path.dirname(htmlPath);
const scriptMatches = [...html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/gi)];
const parts = scriptMatches
  .filter(m => !/src=|application\/json|octet-stream/i.test(m[1]))
  .map(m => m[2]);
const bundle = parts.join("\n;\n");

const chunkFiles = fs.readdirSync(htmlDir).filter((f) => /^chunk-.*\.js$/.test(f)).sort();
const diskChunks = new Map();
for (const fn of chunkFiles) {
  diskChunks.set(fn, fs.readFileSync(path.join(htmlDir, fn), "utf8"));
}

const embeddedMap = new Map();
const chunkParityErrors = [];
if (chunkFiles.length === 0) {
  chunkParityErrors.push(`Không tìm thấy file chunk-*.js nào trong ${htmlDir}`);
}
for (const m of scriptMatches) {
  const attrs = m[1];
  const idMatch = attrs.match(/\bid\s*=\s*(?:"hni23-chunk-([a-z0-9_-]+)"|'hni23-chunk-([a-z0-9_-]+)')/i);
  if (!idMatch) continue;
  const shortRaw = idMatch[1] || idMatch[2];
  if (!/\btype\s*=\s*(?:"application\/octet-stream"|'application\/octet-stream')/i.test(attrs)) {
    chunkParityErrors.push(`Thẻ #hni23-chunk-${shortRaw} trong ${shownHtml} thiếu type="application/octet-stream"`);
    continue;
  }
  const fn = `chunk-${shortRaw.toLowerCase()}.js`;
  if (embeddedMap.has(fn)) {
    chunkParityErrors.push(`Trùng thẻ nhúng #hni23-chunk-${shortRaw} trong ${shownHtml}`);
    continue;
  }
  embeddedMap.set(fn, { short: shortRaw, rawBody: m[2] });
}

const missingOnDisk = [...embeddedMap.keys()].filter((fn) => !diskChunks.has(fn));
if (missingOnDisk.length) {
  chunkParityErrors.push(`Thiếu file chunk trên đĩa trong ${htmlDir}: ${missingOnDisk.join(", ")}`);
}
// V22.3: index.html bản build không nhúng lại khối tải lười (chỉ file HTML đơn lẻ do app xuất ra mới nhúng).
if (embeddedMap.size) {
  chunkParityErrors.push(`${shownHtml} không được nhúng lại khối tải lười (#hni23-chunk-*): ${[...embeddedMap.keys()].join(", ")}`);
}
for (const [fn, { short, rawBody }] of embeddedMap.entries()) {
  if (!diskChunks.has(fn)) continue;
  const b64 = rawBody.trim();
  if (!b64 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    chunkParityErrors.push(`#hni23-chunk-${short} trong ${shownHtml} có dữ liệu base64 không hợp lệ`);
    continue;
  }
  let decoded;
  try {
    decoded = zlib.gunzipSync(Buffer.from(b64, "base64")).toString("utf8");
  } catch (err) {
    chunkParityErrors.push(`#hni23-chunk-${short} giải nén gzip thất bại (${err.code || err.message})`);
    continue;
  }
  const expected = diskChunks.get(fn).replace(/\n+$/, "");
  if (decoded !== expected) {
    chunkParityErrors.push(`#hni23-chunk-${short} không khớp nội dung ${fn} trên đĩa`);
  }
}
if (chunkParityErrors.length) {
  for (const msg of chunkParityErrors) console.error(msg);
  process.exit(missingOnDisk.length && chunkParityErrors.length === 1 ? 2 : 1);
}
const relHtmlDir = path.relative(ROOT, htmlDir);
const htmlDirInsideRoot = relHtmlDir === "" || (!relHtmlDir.startsWith("..") && !path.isAbsolute(relHtmlDir));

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
// V21.4: code nguồn (module + Worker) cấm khối rỗng, kể cả catch rỗng — lỗi bỏ qua phải gọi swallow(e, "chỗ")
// (src/js/modules/core/diag.js) hoặc có chú thích giải thích. Không áp cho bundle đã nén.
const srcRules = { ...rules, "no-empty": ["error", { allowEmptyCatch: false }] };
// V21.4: module không gọi localStorage trực tiếp — dùng lsGet / lsSet / lsSetStrict / lsRemove / lsKeys trong core/diag.js.
const LS_MSG = "Dùng lsGet / lsSet / lsSetStrict / lsRemove / lsKeys từ core/diag.js (xử lý lỗi bộ nhớ thống nhất).";
const moduleRules = { ...srcRules, "no-alert": "error",
  "no-restricted-globals": ["error", { name: "localStorage", message: LS_MSG }],
  "no-restricted-properties": ["error", { object: "window", property: "localStorage", message: LS_MSG }, { object: "globalThis", property: "localStorage", message: LS_MSG }] };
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
    { files: ["src/js/modules/pure/**/*.js"], languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: pureModuleGlobals }, rules: srcRules },
    // V18.4: module dùng hộp thoại riêng (core/ui-dialogs.js: uiAlert / uiConfirm / uiPrompt), không dùng alert/confirm/prompt của trình duyệt.
    { files: ["src/js/modules/**/*.js"], ignores: ["src/js/modules/pure/**"], languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: moduleGlobals }, rules: moduleRules },
    { files: ["src/js/modules/core/diag.js"], rules: { "no-restricted-globals": "off" } },
    { files: ["worker/**/*.js"], languageOptions: { ecmaVersion: 2023, sourceType: "module", globals: { ...globals.serviceworker, ...globals.node } }, rules: srcRules }
  ]
});

const chunkResults = [];
for (const fn of chunkFiles) {
  const chunkCode = diskChunks.get(fn);
  const filePath = htmlDirInsideRoot ? path.join(htmlDir, fn) : path.join(ROOT, fn);
  chunkResults.push(...(await eslint.lintText(chunkCode, { filePath })));
}

const results = [
  ...(await eslint.lintText(bundle, { filePath: path.join(ROOT, "web-bundle.js") })),
  ...chunkResults,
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
console.log(`ESLint: không có lỗi (${chunkFiles.length} chunk JS).`);
