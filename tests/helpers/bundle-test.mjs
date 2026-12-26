// Gom module ES của app cho unit test (V18.0). In kết quả ra stdout; tests/helpers/main-script.js gọi file này.
//
// App thật không còn gắn hàm lên globalThis (chỉ có window.HNI). Unit test cũ thì gọi thẳng tên hàm / biến trên
// sandbox (sb.calcDay(...), $eval("cloudUser = ...")) và thay tạm hàm (sb.renderApp = () => {}). Vì vậy bản gom
// cho test thêm 2 việc, CHỈ trong test:
//   1. "Cầu nối test": gắn mọi export của mọi module lên globalThis; biến trạng thái (export let x) thành thuộc
//      tính đọc giá trị module, gán thì đi qua setX.
//   2. "Điểm thay hàm": hàm nào test có gán lại (tên = ... / .tên = ...) thì mọi lời gọi tên(...) trong module
//      được đổi thành globalThis.tên(...) để bản giả có tác dụng; hàm nghe tín hiệu (onSignal("...", tên)) cũng vậy.
// Không chạy init() tự động: test gọi globalThis.__testableInit() khi cần.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MODS = path.join(ROOT, "src/js/modules");
const require = createRequire(path.join(ROOT, "tools/minify/package.json"));
const esbuild = require("esbuild");

const listJs = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? listJs(path.join(d, e.name)) : (e.name.endsWith(".js") ? [path.join(d, e.name)] : []));
const files = listJs(MODS).filter((f) => path.basename(f) !== "main.js").sort();

const exportsOf = new Map();
for (const f of files) {
  for (const m of fs.readFileSync(f, "utf8").matchAll(/^export (?:async )?(function|const|let|class) ([A-Za-z_$][\w$]*)/gm)) {
    exportsOf.set(m[2], m[1]);
  }
}

// Hàm mà test gán lại (sb.tên = ...) hoặc khai ở dòng "// @seams tên1, tên2" → điểm thay hàm.
const testFiles = [
  ...fs.readdirSync(path.join(ROOT, "tests")).filter((f) => f.endsWith(".js")).map((f) => path.join(ROOT, "tests", f)),
  ...fs.readdirSync(path.join(ROOT, "tests/helpers"))
    .filter((f) => f.endsWith(".js") && f !== "bundle-test.mjs" && f !== "main-script.js")
    .map((f) => path.join(ROOT, "tests/helpers", f))
];
const testSrc = testFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
const declared = new Set([...testSrc.matchAll(/^\/\/ @seams (.+)$/gm)].flatMap((m) => m[1].split(",").map((x) => x.trim())));
const esc = (n) => n.replace(/\$/g, "\\$");
const seams = [...exportsOf].filter(([n, k]) => k === "function"
  && (declared.has(n) || new RegExp(`(?:^|[^\\w$.])${esc(n)}\\s*=(?![=>])|\\.${esc(n)}\\s*=(?![=>])`, "m").test(testSrc))).map(([n]) => n);
const seamRe = seams.length ? new RegExp(`(?<![\\w$.])(?<!function\\s)(${seams.map(esc).join("|")})\\(`, "g") : null;

const seamPlugin = {
  name: "test-seams",
  setup(build) {
    build.onLoad({ filter: /src[\\/]js[\\/]modules[\\/].*\.js$/ }, (args) => {
      let src = fs.readFileSync(args.path, "utf8");
      if (seamRe) src = src.split("\n").map((l) => (/^\s*import /.test(l) ? l : l.replace(seamRe, "globalThis.$1(")
        .replace(/^(onSignal\("\w+", )(\w+)\);/, (all, head, fn) => (seams.includes(fn) ? `${head}(...a) => globalThis.${fn}(...a));` : all)))).join("\n");
      return { contents: src, loader: "js" };
    });
  }
};

const rel = (f) => "./" + path.relative(MODS, f).split(path.sep).join("/");
// V22.1: file tự khai báo khối tải lười ở dòng đầu "// @chunk <tên>" (giống tools/minify/bundle-modules.mjs).
const chunkOf = (r) => {
  const m = /^\/\/ @chunk (reports|export|admin|setup)\b/.exec(fs.readFileSync(path.join(MODS, r), "utf8").slice(0, 64));
  return m ? m[1] : null;
};
const stateFiles = files.filter((f) => f.includes(`${path.sep}state${path.sep}`));
const entry = [
  ...files.map((f, i) => `import * as m${i} from ${JSON.stringify(rel(f))};`),
  `const NS = [${files.map((f, i) => (stateFiles.includes(f) ? null : `m${i}`)).filter(Boolean).join(", ")}];`,
  `const STATE = [${files.map((f, i) => (stateFiles.includes(f) ? `m${i}` : null)).filter(Boolean).join(", ")}];`,
  `const SETTER_EXCEPTIONS = { monthSearchCategory: "setMonthSearchCategoryValue" };`,
  `const setterName = (n) => SETTER_EXCEPTIONS[n] || ("set" + n.replace(/^_+/, "")[0].toUpperCase() + n.replace(/^_+/, "").slice(1));`,
  `for (const ns of NS) for (const k of Object.keys(ns)) globalThis[k] = ns[k];`,
  `for (const ns of STATE) {`,
  `  const names = Object.keys(ns);`,
  `  const setters = new Set(names.map(setterName).filter((n) => names.includes(n)));`,
  `  for (const k of names) {`,
  `    if (setters.has(k) || typeof ns[k] === "function") { globalThis[k] = ns[k]; continue; }`,
  `    const set = ns[setterName(k)];`,
  `    if (typeof set !== "function") throw new Error("Biến trạng thái " + k + " thiếu hàm " + setterName(k));`,
  `    Object.defineProperty(globalThis, k, { get: () => ns[k], set, enumerable: true, configurable: true });`,
  `  }`,
  `}`,
  `import { registerChunkExports as __registerChunkExports } from "./core/chunk-loader.js";`,
  `const __SEAMS = new Set(${JSON.stringify(seams)});`,
  `const __CHUNK_NS = {`,
  `  reports: [${files.map((f, i) => (chunkOf(rel(f)) === "reports" ? `m${i}` : null)).filter(Boolean).join(", ")}],`,
  `  export: [${files.map((f, i) => (chunkOf(rel(f)) === "export" ? `m${i}` : null)).filter(Boolean).join(", ")}],`,
  `  admin: [${files.map((f, i) => (chunkOf(rel(f)) === "admin" ? `m${i}` : null)).filter(Boolean).join(", ")}],`,
  `  setup: [${files.map((f, i) => (chunkOf(rel(f)) === "setup" ? `m${i}` : null)).filter(Boolean).join(", ")}]`,
  `};`,
  `for (const [__cname, __list] of Object.entries(__CHUNK_NS)) {`,
  `  const __exp = {};`,
  `  for (const __ns of __list) {`,
  `    for (const __k of Object.keys(__ns)) {`,
  `      __exp[__k] = (__SEAMS.has(__k) && typeof __ns[__k] === "function") ? ((...__a) => globalThis[__k](...__a)) : __ns[__k];`,
  `    }`,
  `  }`,
  `  __registerChunkExports(__cname, __exp);`,
  `}`,
  `import { init as __bootInit, runLoadTimeSetup as __bootSetup } from "./boot/app-init.js";`,
  `import { HNI as __HNI } from "./app-api.js";`,
  `globalThis.HNI = __HNI;`,
  `globalThis.__testableInit = __bootInit;`,
  `__bootSetup();`
].join("\n");

// Đo độ phủ (HNI_COVERAGE=1, xem tools/lint/coverage.mjs): kèm source map nội tuyến để c8 quy số dòng về file module gốc;
// APP_VERSION đi vào banner (esbuild tự tính vào source map) thay vì main-script.js ghép thêm phía trước.
const COVERAGE = process.env.HNI_COVERAGE === "1";
const res = await esbuild.build({
  stdin: { contents: entry, resolveDir: MODS, sourcefile: "test-entry.js", loader: "js" },
  bundle: true, format: "iife", platform: "browser", charset: "utf8", legalComments: "none",
  write: false, logLevel: "silent", plugins: [seamPlugin],
  ...(COVERAGE ? {
    sourcemap: "inline", sourcesContent: false, outfile: path.join(MODS, "__coverage-bundle.js"),
    banner: { js: fs.readFileSync(path.join(ROOT, "src/js/app-version.js"), "utf8").replace(/\n+$/, "") }
  } : {})
});
let out = res.outputFiles[0].text;
if (COVERAGE) {
  // Đường dẫn file gốc trong source map → đường dẫn tuyệt đối (bản gom được ghi ra thư mục tạm khi đo độ phủ).
  const MARK = "//# sourceMappingURL=data:application/json;base64,";
  const at = out.lastIndexOf(MARK);
  const map = JSON.parse(Buffer.from(out.slice(at + MARK.length).trim(), "base64").toString("utf8"));
  map.sources = map.sources.map((s) => path.resolve(MODS, s));
  out = out.slice(0, at) + MARK + Buffer.from(JSON.stringify(map)).toString("base64") + "\n";
}
process.stdout.write(out);
