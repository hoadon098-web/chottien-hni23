import fs from "node:fs"; import path from "node:path";
import { fileURLToPath } from "node:url";
const R=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../.."), MODS=R+"/src/js/modules";
const listJs = d => fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?listJs(path.join(d,e.name)):(e.name.endsWith(".js")?[path.join(d,e.name)]:[]));
const files=listJs(MODS).filter(f=>!/app-api\.js$|action-registry\.js$|main\.js$|core[\\/]ports\.js$|ports-bind\.js$/.test(f));
const exp=new Map(), kind=new Map();
for (const f of files) for (const m of fs.readFileSync(f,"utf8").matchAll(/^export (async )?(function|const|let|class) ([A-Za-z_$][\w$]*)/gm)) { exp.set(m[3],f); kind.set(m[3],m[2]); }
// Chỉ đếm tên viết dạng HNI.tênHàm; tên chưa có trong module → lỗi.
const idsIn = (txt, set, where) => { for (const m of String(txt).matchAll(/\bHNI\.([A-Za-z_$][\w$]*)/g)) { if (!exp.has(m[1])) { console.error(`HNI.${m[1]} (${where}) không phải export của module nào`); process.exitCode = 1; } else set.add(m[1]); } };
const groups = { toroi: new Set(), e2e: new Set() };
idsIn(fs.readFileSync(R+"/src/toroi/host.js","utf8"), groups.toroi, "src/toroi/host.js");
for (const f of fs.readdirSync(R+"/tests/e2e").filter(f=>f.endsWith(".py"))) { const t=fs.readFileSync(R+"/tests/e2e/"+f,"utf8");
  idsIn(t, groups.e2e, "tests/e2e/"+f); }

// V18.1: nút bấm dùng data-act-<sự kiện>="tênHàm(...); ..." (xem core/ui-actions.js). Gom mọi tên hàm trong các thuộc tính đó
// và trong chuỗi hành động `fn: \`...\`` (nút dựng động) → action-registry.js. Tên không phải export của module nào → lỗi.
const BUILTIN = new Set([...fs.readFileSync(MODS+"/core/ui-actions.js","utf8").matchAll(/^  ([A-Za-z_$][\w$]*)\(/gm)].map(m=>m[1]));
const actions = new Set();
const actNames = (v) => { const out=[]; const s=v.replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g,"0").replace(/'[^']*'|"[^"]*"/g,"''");
  for (const m of s.matchAll(/(?:^|;)\s*(?:@[a-z]+\s+)*([A-Za-z_$][\w$]*)\s*(?=\(|;|$)/g)) out.push(m[1]); return out; };
const scanActs = (t, where) => {
  const attrs=[...t.matchAll(/\bdata-act-[a-z]+=(\\?["'])([\s\S]*?)\1/g)].map(m=>m[2]);
  const fns=[...t.matchAll(/\bfn: `([^`]*)`/g)].map(m=>m[1]);
  for (const v of [...attrs, ...fns]) {
    if (/^\$\{[^}]*\}$/.test(v.trim())) continue; // chuỗi hành động động (vd ${a.fn}) — đã kiểm ở chỗ tạo
    for (const n of actNames(v)) { if (BUILTIN.has(n)) continue; if (!exp.has(n) || kind.get(n)!=="function") { console.error(`Nút gọi "${n}" (${where}) không phải hàm export của module nào`); process.exitCode = 1; } else actions.add(n); }
  }
  for (const m of t.matchAll(/\son[a-z]+=\\?["']/g)) { console.error(`${where}: còn thuộc tính ${m[0].trim()}… — dùng data-act-<sự kiện>="..." (xem core/ui-actions.js)`); process.exitCode = 1; }
};
for (const f of ["src/html/body.html","src/html/head.html"]) scanActs(fs.readFileSync(R+"/"+f,"utf8"), f);
for (const f of files.filter(f=>!/action-registry\.js$|ui-actions\.js$/.test(f))) scanActs(fs.readFileSync(f,"utf8"), path.relative(R,f));
const all = new Set([...groups.toroi, ...groups.e2e]);
const setterName = n => ({ monthSearchCategory: "setMonthSearchCategoryValue" }[n] || ("set" + n.replace(/^_+/,"")[0].toUpperCase() + n.replace(/^_+/,"").slice(1)));
const byFile = new Map();
const add = (n) => { const f=exp.get(n); (byFile.get(f)||byFile.set(f,new Set()).get(f)).add(n); };
const entries = [];
for (const n of [...all].sort()) {
  add(n);
  if (kind.get(n) === "let") { const s=setterName(n); if (!exp.has(s)) throw new Error("no setter "+s); add(s); entries.push(`  get ${n}() { return ${n}; },\n  set ${n}(v) { ${s}(v); },`); }
  else entries.push(`  ${n},`);
}
const imports = [...byFile].sort((a,b)=>a[0].localeCompare(b[0])).map(([f,ns]) => `import { ${[...ns].sort().join(", ")} } from "./${path.relative(MODS,f)}";`).join("\n");
const out = `// API của app cho phần nằm ngoài khối module.
// main.js gắn đối tượng này lên window.HNI. Từ V18.1 nút bấm không dùng nó nữa (xem core/ui-actions.js); chỉ còn 2 nơi:
//   1. Công cụ tờ rơi src/toroi/host.js (script riêng).
//   2. Kiểm thử E2E (page.evaluate) — tests/e2e/*.py.
// File do tools/lint/gen-app-api.mjs sinh ra; CI (architecture.mjs) báo lỗi khi thiếu/thừa tên. Đừng sửa tay.
// Biến trạng thái được đọc/ghi qua getter/setter (ghi đi qua hàm setX của kho trạng thái).
${imports}

export const HNI = Object.freeze({
${entries.join("\n")}
});
`;
const regByFile = new Map();
for (const n of [...actions].sort()) { const f=exp.get(n); (regByFile.get(f)||regByFile.set(f,new Set()).get(f)).add(n); }
const regImports = [...regByFile].sort((a,b)=>a[0].localeCompare(b[0])).map(([f,ns]) => `import { ${[...ns].sort().join(", ")} } from "./${path.relative(MODS,f)}";`).join("\n");
const reg = `// Danh sách hàm mà nút bấm được gọi (data-act-<sự kiện>="..."), xem core/ui-actions.js.
// File do tools/lint/gen-app-api.mjs sinh ra từ chính các thuộc tính data-act-* trong src/html và module; CI báo lỗi khi lệch. Đừng sửa tay.
${regImports}

export const ACTIONS = Object.freeze({
${[...actions].sort().map(n=>"  "+n+",").join("\n")}
});
`;
// V21.5: CỔNG GỌI NGƯỢC (core/ports.js + ports-bind.js). Tên cổng lấy từ các dòng `export const tên = port("tên");`
// đang có trong core/ports.js (thêm/bớt cổng = thêm/bớt dòng đó rồi chạy lại file này). Mỗi cổng được ghi kiểu theo hàm
// thật (JSDoc typeof import(...)), ports-bind.js import hàm thật và gắn vào cổng lúc nạp app.
const PORTS_FILE = MODS + "/core/ports.js";
const portNames = fs.existsSync(PORTS_FILE) ? [...new Set([...fs.readFileSync(PORTS_FILE, "utf8").matchAll(/^export const ([A-Za-z_$][\w$]*) = port\(/gm)].map(m => m[1]))].sort() : [];
for (const n of portNames) { if (!exp.has(n) || kind.get(n) !== "function") { console.error(`Cổng ${n} (core/ports.js) không phải hàm export của module nào`); process.exitCode = 1; } }
const portsOut = `// CỔNG GỌI NGƯỢC LÊN TẦNG TRÊN (V21.5) — module lá, không import gì, nên không tạo vòng phụ thuộc.
// Module tầng dưới (lõi, dữ liệu, đồng bộ...) cần gọi hàm của tầng trên (vẽ giao diện, hộp thoại...) thì import tên đó
// từ đây thay vì import thẳng module tầng trên. ports-bind.js (import từ main.js) gắn hàm thật vào cổng lúc nạp app.
// Luật J (tools/lint/architecture.mjs) cấm mọi vòng import; số cổng chỉ được giảm (architecture-baseline.json, "ports").
// File do tools/lint/gen-app-api.mjs sinh ra. Thêm/bớt cổng: thêm/bớt dòng \`export const tên = port("tên");\` rồi chạy lại.

/** @type {Record<string, Function>} */
const impl = Object.create(null);

/** Gắn hàm thật cho các cổng (chỉ ports-bind.js gọi). @param {Record<string, Function>} fns */
export function bindPorts(fns) {
  for (const k of Object.keys(fns)) impl[k] = fns[k];
}

/** Cổng đã được gắn hàm thật chưa. @param {string} name */
export function isPortBound(name) {
  return typeof impl[name] === "function";
}

/** @param {string} name @returns {(...args: any[]) => any} */
function port(name) {
  return (...args) => {
    const fn = impl[name];
    if (typeof fn !== "function") throw new Error("Cổng " + name + " chưa được gắn (ports-bind.js chưa chạy)");
    return fn(...args);
  };
}

${portNames.map(n => `/** @type {typeof import("${"../" + path.relative(MODS, exp.get(n) || "").split(path.sep).join("/")}").${n}} */\nexport const ${n} = port("${n}");`).join("\n")}
`;
const bindByFile = new Map();
for (const n of portNames) { const f = exp.get(n); if (!f) continue; (bindByFile.get(f) || bindByFile.set(f, new Set()).get(f)).add(n); }
const bindOut = `// Gắn hàm thật vào các cổng gọi ngược (core/ports.js). main.js import file này ĐẦU TIÊN.
// File do tools/lint/gen-app-api.mjs sinh ra; CI (architecture.mjs) báo lỗi khi lệch. Đừng sửa tay.
import { bindPorts } from "./core/ports.js";
${[...bindByFile].sort((a,b)=>a[0].localeCompare(b[0])).map(([f,ns]) => `import { ${[...ns].sort().join(", ")} } from "./${path.relative(MODS,f).split(path.sep).join("/")}";`).join("\n")}

bindPorts({
${portNames.map(n => "  " + n + ",").join("\n")}
});
`;
const check = process.argv[2] === "--check";
for (const [file, txt, label] of [["app-api.js", out, all.size+" tên"], ["action-registry.js", reg, actions.size+" hàm nút bấm"], ["core/ports.js", portsOut, portNames.length+" cổng"], ["ports-bind.js", bindOut, portNames.length+" cổng"]]) {
  if (check) { const cur=fs.existsSync(MODS+"/"+file)?fs.readFileSync(MODS+"/"+file,"utf8"):""; if (cur!==txt) { console.error(file+" chưa cập nhật: chạy node tools/lint/gen-app-api.mjs"); process.exitCode = 1; } else console.log(file+" khớp ("+label+")"); }
  else { fs.writeFileSync(MODS+"/"+file, txt); console.log(file+":", label); }
}
if (!check) console.log("HNI: tờ rơi", groups.toroi.size, ", E2E", groups.e2e.size);
