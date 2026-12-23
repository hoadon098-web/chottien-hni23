// V18.3: Gác cổng CSS — giữ bộ CSS gọn, không phình thêm lớp vá.
//  1. Tên file/thư mục trong src/css không được mang số phiên bản (vd "v751", "v18") — đặt theo vai trò.
//  2. Số `!important` của từng file chỉ được giảm, không được tăng (so với css-baseline.json).
//  3. Số nhóm selector lặp lại (cùng selector, cùng @media, trong 1 file) chỉ được giảm.
//     V24.2: đếm thêm nhóm selector nằm ở HAI file trở lên (crossFile), cũng chỉ được giảm — chia nhỏ file không được
//     thành cách lách luật này.
//  4. Không dùng lại token cũ --v64-* / --v682-* (đã gộp thành --ui-*).
//  5. V22.4: CSS không được bắt theo chuỗi kiểu nội tuyến ([style*=...]) — gắn lớp cho phần tử thay vì dò chuỗi style.
//  6. V22.4: số thuộc tính style="..." viết thẳng trong src/html + src/js/modules chỉ được giảm (trừ file sinh Excel/XML
//     và module thuần). Kiểu cố định đặt bằng lớp (src/css/utilities.css hoặc file CSS theo vai trò); chỉ để nội tuyến
//     giá trị đổi theo dữ liệu (${...}) và thuộc tính JS tự gán.
// Chạy: node css-guard.mjs            (kiểm tra)
//       node css-guard.mjs --update   (ghi lại mốc sau khi đã dọn bớt)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CSS_DIR = path.join(ROOT, "src/css");
const BASELINE = path.join(HERE, "css-baseline.json");
const INLINE_DIRS = [path.join(ROOT, "src/html"), path.join(ROOT, "src/js/modules")];
const INLINE_SKIP = /(export-excel|upload-parse-files-p2|[\\/]pure[\\/])/;

function listFiles(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...listFiles(full));
    else if (/\.(html|js)$/.test(name)) out.push(full);
  }
  return out;
}

// Đếm thuộc tính style="..." / style='...' (kể cả dạng \" trong chuỗi JS).
export function countInlineStyles() {
  let n = 0;
  for (const dir of INLINE_DIRS) for (const f of listFiles(dir)) {
    if (INLINE_SKIP.test(f)) continue;
    n += (fs.readFileSync(f, "utf8").match(/\sstyle=\\?["']/g) || []).length;
  }
  return n;
}

function listCss(dir, rel = "") {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (fs.statSync(full).isDirectory()) out.push(...listCss(full, r));
    else if (name.endsWith(".css")) out.push(r);
  }
  return out;
}

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

// Bộ tách khối tối giản: trả về các rule {ctx, selector} (ctx = chuỗi @media/@supports bao ngoài).
export function parseRules(css) {
  const src = stripComments(css);
  const rules = [];
  const stack = [];
  let buf = "";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const end = src.indexOf(ch, i + 1);
      const stop = end < 0 ? src.length - 1 : end;
      buf += src.slice(i, stop + 1);
      i = stop;
      continue;
    }
    if (ch === "{") {
      const head = buf.trim().replace(/\s+/g, " ");
      buf = "";
      const isAt = head.startsWith("@");
      const parentIsKeyframes = stack.length && /^@(-\w+-)?keyframes/.test(stack[stack.length - 1].head);
      if (!isAt && !parentIsKeyframes) {
        const ctx = stack.filter((s) => s.at).map((s) => s.head).join(" | ");
        const selector = head.split(",").map((s) => s.trim()).filter(Boolean).sort().join(", ");
        rules.push({ ctx, selector });
      }
      stack.push({ head, at: isAt });
    } else if (ch === "}") {
      stack.pop();
      buf = "";
    } else if (ch === ";" && (!stack.length || stack[stack.length - 1].at)) {
      buf = ""; // @import/@charset… ở cấp ngoài
    } else {
      buf += ch;
    }
  }
  return rules;
}

export function measure(css) {
  const clean = stripComments(css);
  const important = (clean.match(/!\s*important/gi) || []).length;
  const seen = new Map();
  for (const r of parseRules(css)) {
    const k = `${r.ctx}§${r.selector}`;
    seen.set(k, (seen.get(k) || 0) + 1);
  }
  const duplicates = [...seen.values()].filter((n) => n > 1).length;
  const legacyTokens = (clean.match(/--v(64|682)-[\w-]+/g) || []).length;
  const styleAttrSelectors = (clean.match(/\[\s*style\s*[*^$|~]?=/gi) || []).length;
  return { important, duplicates, legacyTokens, styleAttrSelectors };
}

// Số nhóm selector (cùng selector, cùng @media) xuất hiện ở từ hai file trở lên.
export function countCrossFile(/** @type {string[]} */ sources) {
  const seen = new Map();
  for (const css of sources) for (const k of new Set(parseRules(css).map((r) => `${r.ctx}§${r.selector}`))) seen.set(k, (seen.get(k) || 0) + 1);
  return [...seen.values()].filter((n) => n > 1).length;
}

function main() {
  const update = process.argv.includes("--update");
  const files = listCss(CSS_DIR);
  const now = {};
  for (const f of files) now[f] = measure(fs.readFileSync(path.join(CSS_DIR, f), "utf8"));
  const crossFile = countCrossFile(files.filter((f) => f !== "fonts.css").map((f) => fs.readFileSync(path.join(CSS_DIR, f), "utf8")));
  if (update) {
    const data = { _comment: "Mốc CSS: số !important và nhóm selector lặp của từng file chỉ được giảm. Cập nhật: node css-guard.mjs --update", files: {} };
    for (const f of files) data.files[f] = { important: now[f].important, duplicates: now[f].duplicates };
    data.crossFile = crossFile;
    data.inlineStyles = countInlineStyles();
    fs.writeFileSync(BASELINE, JSON.stringify(data, null, 2) + "\n");
    console.log(`Đã ghi mốc cho ${files.length} file CSS.`);
    return;
  }
  const base = JSON.parse(fs.readFileSync(BASELINE, "utf8")).files || {};
  const errors = [];
  for (const f of files) {
    if (/(^|[/-])v\d/i.test(f)) errors.push(`${f}: tên file CSS không được chứa số phiên bản — đặt theo vai trò (xem src/css/README.md).`);
    const b = base[f] || { important: 0, duplicates: 0 };
    const m = now[f];
    if (m.important > b.important) errors.push(`${f}: !important tăng ${b.important} → ${m.important}. Hãy sửa đúng chỗ thay vì đè thêm.`);
    if (m.duplicates > b.duplicates) errors.push(`${f}: nhóm selector lặp tăng ${b.duplicates} → ${m.duplicates}. Gộp vào rule có sẵn.`);
    if (m.legacyTokens) errors.push(`${f}: còn ${m.legacyTokens} token cũ --v64-*/--v682-* — dùng --ui-*.`);
    if (m.styleAttrSelectors) errors.push(`${f}: có ${m.styleAttrSelectors} selector dò chuỗi kiểu nội tuyến [style...] — gắn lớp cho phần tử thay vì dò style.`);
  }
  const baseAll = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  const inline = countInlineStyles();
  const inlineBase = Number.isFinite(baseAll.inlineStyles) ? baseAll.inlineStyles : 0;
  if (inline > inlineBase) errors.push(`style="..." nội tuyến tăng ${inlineBase} → ${inline}. Kiểu cố định hãy đặt bằng lớp CSS (src/css/utilities.css hoặc file CSS theo vai trò).`);
  const crossBase = Number.isFinite(baseAll.crossFile) ? baseAll.crossFile : 0;
  if (crossFile > crossBase) errors.push(`nhóm selector khai ở nhiều file tăng ${crossBase} → ${crossFile}. Sửa thẳng rule gốc thay vì đè ở file khác.`);
  const tot = Object.values(now).reduce((a, m) => ({ important: a.important + m.important, duplicates: a.duplicates + m.duplicates }), { important: 0, duplicates: 0 });
  if (errors.length) {
    console.error("CSS guard: LỖI\n - " + errors.join("\n - "));
    process.exit(1);
  }
  console.log(`CSS guard: OK — ${files.length} file, ${tot.important} !important, ${tot.duplicates} nhóm selector lặp trong file, ${crossFile} lặp giữa các file, ${inline} style="..." nội tuyến (không tăng so với mốc), 0 selector [style...].`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
