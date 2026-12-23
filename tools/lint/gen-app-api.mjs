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
const bodyParts = fs.readdirSync(R+"/src/html/body").filter(f => f.endsWith(".html")).sort().map(f => "src/html/body/"+f);
for (const f of [...bodyParts,"src/html/head.html"]) scanActs(fs.readFileSync(R+"/"+f,"utf8"), f);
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
// V22.1: bỏ cổng gọi ngược core/ports.js + ports-bind.js — các module gọi thẳng nhau theo đồ thị không vòng;
// tầng dưới báo tầng trên qua tín hiệu core/signals.js.
const check = process.argv[2] === "--check";
for (const [file, txt, label] of [["app-api.js", out, all.size+" tên"], ["action-registry.js", reg, actions.size+" hàm nút bấm"]]) {
  if (check) { const cur=fs.existsSync(MODS+"/"+file)?fs.readFileSync(MODS+"/"+file,"utf8"):""; if (cur!==txt) { console.error(file+" chưa cập nhật: chạy node tools/lint/gen-app-api.mjs"); process.exitCode = 1; } else console.log(file+" khớp ("+label+")"); }
  else { fs.writeFileSync(MODS+"/"+file, txt); console.log(file+":", label); }
}
if (!check) console.log("HNI: tờ rơi", groups.toroi.size, ", E2E", groups.e2e.size);
