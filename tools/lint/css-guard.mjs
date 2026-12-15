// V18.3: Gác cổng CSS — giữ bộ CSS gọn, không phình thêm lớp vá.
//  1. Tên file/thư mục trong src/css không được mang số phiên bản (vd "v751", "v18") — đặt theo vai trò.
//  2. Số `!important` của từng file chỉ được giảm, không được tăng (so với css-baseline.json).
//  3. Số nhóm selector lặp lại (cùng selector, cùng @media, trong 1 file) chỉ được giảm.
//  4. Không dùng lại token cũ --v64-* / --v682-* (đã gộp thành --ui-*).
// Chạy: node css-guard.mjs            (kiểm tra)
//       node css-guard.mjs --update   (ghi lại mốc sau khi đã dọn bớt)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const CSS_DIR = path.join(ROOT, "src/css");
const BASELINE = path.join(HERE, "css-baseline.json");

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
  return { important, duplicates, legacyTokens };
}

function main() {
  const update = process.argv.includes("--update");
  const files = listCss(CSS_DIR);
  const now = {};
  for (const f of files) now[f] = measure(fs.readFileSync(path.join(CSS_DIR, f), "utf8"));
  if (update) {
    const data = { _comment: "Mốc CSS: số !important và nhóm selector lặp của từng file chỉ được giảm. Cập nhật: node css-guard.mjs --update", files: {} };
    for (const f of files) data.files[f] = { important: now[f].important, duplicates: now[f].duplicates };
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
  }
  const tot = Object.values(now).reduce((a, m) => ({ important: a.important + m.important, duplicates: a.duplicates + m.duplicates }), { important: 0, duplicates: 0 });
  if (errors.length) {
    console.error("CSS guard: LỖI\n - " + errors.join("\n - "));
    process.exit(1);
  }
  console.log(`CSS guard: OK — ${files.length} file, ${tot.important} !important, ${tot.duplicates} nhóm selector lặp (không tăng so với mốc).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
