// V16.1: KIỂM TRA RANH GIỚI KIẾN TRÚC (chạy trong CI cùng ESLint: node architecture.mjs).
// Từ V18.0 toàn bộ app là module ES trong src/js/modules/ (điểm vào main.js); không còn code cũ chung phạm vi toàn cục
// và không còn cầu nối gắn hàm lên globalThis. Script này giữ các ranh giới:
//   A. Module thuần (src/js/modules/pure/) chỉ import module thuần khác và không chạy lệnh nào lúc nạp
//      (ESLint no-undef trong lint.mjs chặn thêm việc dùng biến toàn cục / document / localStorage).
//   B. Hằng số cấu hình viết HOA (BM_ROWS, CARD_RULES, ...) không bị sửa ở đâu cả (lõi thuần dựa vào điều này).
//   C. Mọi biến trạng thái nằm trong kho module (src/js/modules/state/<nhóm>.js), chỉ đổi qua hàm setX.
//      Hàm setX của nhóm G chỉ được gọi trong nhóm G, trừ các hàm có trong PUBLIC_STATE_SETTERS (cửa công khai).
//      (V23.5) Hàm needX chỉ đọc (ném lỗi khi chưa kết nối) thì nhóm nào cũng gọi được, nhưng không được đổi biến.
//   G. Không module nào dùng globalThis (V18.0: hết cầu nối). Phần ngoài khối module (nút bấm HTML, công cụ tờ rơi,
//      E2E) chỉ gọi app qua window.HNI — modules/app-api.js phải khớp đúng các tên HNI.x đang được dùng
//      (sinh lại bằng: node tools/lint/gen-app-api.mjs). Chỉ main.js được gắn window.HNI.
//   D. Không hàm nào dài quá 200 dòng (kể cả callback, hàm không tên). architecture-baseline.json để trống và chỉ dùng
//      khi buộc phải tạm chấp nhận 1 hàm dài (không được dài thêm).
//   H. (V18.4) Chèn chuỗi HTML vào trang chỉ qua setHtml / appendHtml (modules/core/safe-html.js — có bộ lọc): cấm gán
//      .innerHTML / .outerHTML, insertAdjacentHTML, document.write ở mọi file JS khác (kể cả công cụ tờ rơi src/toroi/host.js).
//   I. (V18.4) Module không gắn / đọc biến riêng của app trên window: chỉ dùng API có sẵn của trình duyệt (window.matchMedia,
//      window.addEventListener, ...) và vài tên ngoài khối module trong WINDOW_APP_ALLOW (V22.3: chỉ đọc trong core/app-globals.js) (Firebase SDK, cờ đổi cửa hàng của
//      00-store-switch-guard.js). Dữ liệu dùng chung giữa module → kho trạng thái (luật C); công cụ tờ rơi → core/toroi-bridge.js.
//   J. (V21.4, V22.1) Không có vòng import nào và không còn cổng gọi ngược (core/ports.js đã bỏ). Tầng dưới báo tầng trên
//      chỉ qua tín hiệu core/signals.js: tên tín hiệu phải nằm trong danh sách SignalName, mỗi tín hiệu phát ra phải có hàm nghe.
//   K. (V23.5) mustEl("id") (core/dom.js) ném lỗi khi thiếu phần tử, nên id viết thẳng phải có thật trong HTML của app.
//   L. (V24.0) Nhóm module chỉ được import những nhóm khác có trong architecture-baseline.json (mục "groups"). Muốn thêm hướng
//      phụ thuộc mới: đưa hàm dùng chung xuống pure/ hoặc core/, hoặc phát tín hiệu; chỉ khi thật cần mới --update-baseline.
//   M. (V24.1) Gateway (worker/src) chỉ dùng chung với app các module thuần (src/js/modules/pure/) và src/js/app-version.js.
//   N. (V29.2) Bản chia tờ giấy nộp (day.splitBM / splitDV) chỉ được ghi trong pure/day-split.js: nơi khác gọi dropDaySplit / setDaySplit.
//   O. (V29.3) Luồng nạp báo cáo chung không được rẽ nhánh theo loại ERP / Thẻ / BCCS2: việc riêng nằm trong
//      reports-import/19-kind-<loại>.js, và ba file đó không import lẫn nhau.
//   E. (V18.4, V21.2, V21.4, V22.0) Đếm dòng code (không tính dòng trống, chú thích, import). Không file JS nào trong
//      src/js hay worker/src quá 450 dòng code; file mới tối đa 400, file cũ dài hơn 400 chỉ được ngắn đi
//      (architecture-baseline.json, mục "files").
// Cập nhật danh sách D sau khi CHỦ ĐỘNG rút ngắn hàm: node architecture.mjs --update-baseline
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as espree from "espree";
import estraverse from "estraverse";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const JS = path.join(ROOT, "src/js");
const BASELINE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "architecture-baseline.json");
const MODULES_DIR = path.join(JS, "modules");
const PURE_DIR = path.join(MODULES_DIR, "pure");
const STATE_DIR = path.join(MODULES_DIR, "state");
// Kho trạng thái của từng nhóm: file trong modules/state -> thư mục module tính năng sở hữu nó.
const STATE_MODULE_GROUP = {
  "core.js": "core", "render.js": "render-views", "undo.js": "undo", "session.js": "session", "admin.js": "admin", "approvals.js": "approvals", "notify.js": "notify",
  "data-mutations.js": "data-mutations", "reports-import.js": "reports-import",
  "print-export-storage.js": "print-export-storage", "app-lock.js": "app-lock", "device-files.js": "device-files", "cloud-sync.js": "cloud-sync", "cloud-known.js": "cloud-sync", "pwa-boot.js": "pwa-boot"
};
// Hàm set được nhóm khác gọi (cửa công khai, có từ V16.3). Thêm vào đây = cố ý mở cho nhóm khác đổi biến đó.
const PUBLIC_STATE_SETTERS = new Set([
  "setDb", "setCurrentMonth", "setCurrentYear", "setCurrentTab", "setUploadContext", "setShowZeroPaymentRows",
  "setUndoHistoryStack", "setStaffSlipAfterPrint", "setStaffSlipOnClose", "setRedoHistoryStack", "setCloudServerRole", "setCloudServerRoleChecked", "setCloudStaffPinnedSlot",
  "setCloudStaffPinnedSlotKnown", "setCloudAccountLocked", "setCloudRoleFetchFailed", "setAuditLogCachedRows",
  "setManagerPreviewStaffMode", "setPreviewSavedRealDbJson", "setPreviewSavedUndoStack", "setPreviewSavedRedoStack",
  "setPreviewSavedNav", "setPreviewDeferredCloudPull", "setManagerActAsStaffSlot", "setMonthSettingsUnlocked",
  "setPendingFocusFid", "setDeferRenderForBtn", "setMonthSearchCorpusCache", "setStaffConfigUnlocked", "setFolderSyncTimer",
  // V24.3: cloud-sync/ báo Cloud từ chối đọc về cho session/ (V25.5: phần đăng nhập đã nằm hẳn trong session/)
  "setCloudReadDenied",
  // V29.5: core/ và sao lưu tháng vốn đã ghi thẳng vào sổ nhớ bản Cloud, nay ghi qua cửa state/cloud-known.js (luật Q)
  "rememberCloud", "forgetCloud", "forgetCloudPrefix"
]);
const MAX_FN_LINES = 200;
const MUTATING_METHODS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"]);
const isUpperConst = (name) => /^[A-Z][A-Z0-9_]*$/.test(name);

// ---- Module ES (src/js/modules/**) ----
const listJs = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? listJs(path.join(dir, e.name)) : (e.name.endsWith(".js") ? [path.join(dir, e.name)] : []));
const modules = listJs(MODULES_DIR).map(abs => ({
  abs,
  rel: path.relative(JS, abs).split(path.sep).join("/"),
  ast: espree.parse(fs.readFileSync(abs, "utf8"), { ecmaVersion: 2023, sourceType: "module", loc: true, range: true, tokens: true })
}));
const exportsOf = (ast) => ast.body.filter(st => st.type === "ExportNamedDeclaration" && st.declaration).flatMap(st => {
  const d = st.declaration;
  return d.type === "VariableDeclaration" ? d.declarations.map(x => ({ name: x.id.name, kind: d.kind, node: x })) : [{ name: d.id.name, kind: "fn", node: d }];
});

// ---- Hằng số export từ module (luật B) ----
const decls = new Map(); // name -> { rel, kind, node }
for (const m of modules) {
  for (const e of exportsOf(m.ast)) if (e.kind === "const") decls.set(e.name, { rel: m.rel, kind: "const", node: e.node });
}
const errors = [];

// ---- Tập tên được khai báo cục bộ trong 1 hàm (tham số, biến, hàm con) — để không nhầm với biến toàn cục cùng tên ----
function localNames(fnNode) {
  const out = new Set();
  const addPattern = (p) => {
    if (!p) return;
    if (p.type === "Identifier") out.add(p.name);
    else if (p.type === "ObjectPattern") p.properties.forEach(pr => addPattern(pr.type === "RestElement" ? pr.argument : pr.value));
    else if (p.type === "ArrayPattern") p.elements.forEach(addPattern);
    else if (p.type === "AssignmentPattern") addPattern(p.left);
    else if (p.type === "RestElement") addPattern(p.argument);
  };
  estraverse.traverse(fnNode, {
    enter(n) {
      if (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") {
        if (n !== fnNode && n.id) out.add(n.id.name);
        n.params.forEach(addPattern);
      } else if (n.type === "VariableDeclarator") addPattern(n.id);
      else if (n.type === "CatchClause") addPattern(n.param);
      else if (n.type === "ClassDeclaration" && n.id) out.add(n.id.name);
    }
  });
  return out;
}

// ---- A. Module thuần chỉ import module thuần, không chạy lệnh lúc nạp ----
const pureModules = modules.filter(m => m.abs.startsWith(PURE_DIR + path.sep));
for (const m of pureModules) {
  for (const st of m.ast.body) {
    if (st.type === "ImportDeclaration") {
      const target = path.resolve(path.dirname(m.abs), st.source.value);
      if (!st.source.value.startsWith("./") || path.dirname(target) !== PURE_DIR || !fs.existsSync(target)) {
        errors.push(`[A] ${m.rel}:${st.loc.start.line} module thuần chỉ được import module thuần cùng thư mục (gặp "${st.source.value}")`);
      }
    } else if (st.type === "ExpressionStatement" || st.type === "IfStatement" || st.type === "ForStatement" || st.type === "ForOfStatement" || st.type === "ForInStatement" || st.type === "WhileStatement" || st.type === "TryStatement" || st.type === "BlockStatement") {
      errors.push(`[A] ${m.rel}:${st.loc.start.line} module thuần không được chạy lệnh khi nạp (chỉ khai báo hàm/hằng số)`);
    } else if (st.type === "ExportDefaultDeclaration" || st.type === "ExportAllDeclaration") {
      errors.push(`[A] ${m.rel}:${st.loc.start.line} dùng export có tên (export function / export const), không dùng export default / export *`);
    }
  }
}

// ---- B. Hằng số viết HOA không bị sửa ----
for (const { rel, ast } of modules) {
  estraverse.traverse(ast, {
    enter(n) {
      const rootName = (e) => { while (e && e.type === "MemberExpression") e = e.object; return e && e.type === "Identifier" ? e.name : null; };
      let target = null;
      if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression") target = rootName(n.left);
      else if (n.type === "UpdateExpression" && n.argument.type === "MemberExpression") target = rootName(n.argument);
      else if (n.type === "UnaryExpression" && n.operator === "delete" && n.argument.type === "MemberExpression") target = rootName(n.argument);
      else if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && !n.callee.computed
        && n.callee.property.type === "Identifier" && MUTATING_METHODS.has(n.callee.property.name)
        && n.callee.object.type === "Identifier") target = n.callee.object.name;
      if (target && isUpperConst(target) && decls.has(target) && decls.get(target).kind === "const") {
        errors.push(`[B] ${rel}:${n.loc.start.line} sửa hằng số cấu hình ${target} — hằng số viết HOA phải giữ nguyên (lõi đồng bộ dựa vào điều này)`);
      }
    }
  });
}

// ---- C. Biến trạng thái: chỉ nằm trong kho module, chỉ nhóm sở hữu gọi hàm set (trừ cửa công khai) ----
const setterGroup = new Map(); // setX -> nhóm sở hữu
let stateVarCount = 0;
for (const m of modules.filter(x => path.dirname(x.abs) === STATE_DIR)) {
  const group = STATE_MODULE_GROUP[path.basename(m.abs)];
  if (!group) { errors.push(`[C] ${m.rel}: kho trạng thái chưa gắn nhóm trong STATE_MODULE_GROUP`); continue; }
  for (const e of exportsOf(m.ast)) {
    if (e.kind === "fn" && /^need[A-Z]/.test(e.name)) {
      // needX: cửa CHỈ ĐỌC (ném lỗi rõ nghĩa khi chưa có kết nối) — mọi nhóm được gọi, nhưng không được đổi biến trạng thái.
      const own = localNames(e.node);
      estraverse.traverse(e.node.body, { enter(n) {
        const t = n.type === "AssignmentExpression" ? n.left : (n.type === "UpdateExpression" ? n.argument : null);
        if (t && t.type === "Identifier" && !own.has(t.name)) errors.push(`[C] ${m.rel}:${n.loc.start.line} ${e.name}() chỉ được đọc, không được đổi biến ${t.name}`);
      } });
    } else if (e.kind === "fn") setterGroup.set(e.name, group);
    else if (e.kind === "let") stateVarCount++;
    else errors.push(`[C] ${m.rel}: kho trạng thái chỉ chứa export let + hàm set (gặp ${e.kind} ${e.name})`);
  }
}
for (const sname of PUBLIC_STATE_SETTERS) if (!setterGroup.has(sname)) errors.push(`[C] PUBLIC_STATE_SETTERS có ${sname} nhưng kho trạng thái không có hàm này`);
const topDir = (m) => { const parts = path.relative(MODULES_DIR, m.abs).split(path.sep); return parts.length > 1 ? parts[0] : null; };
const featureModules = modules.filter(m => topDir(m) && !["pure", "state"].includes(topDir(m)))
  .map(m => ({ rel: m.rel, ast: m.ast, group: topDir(m) }));
for (const { rel, ast, group } of featureModules) {
  const myGroup = group;
  const fnStack = [];
  estraverse.traverse(ast, {
    enter(n) {
      if (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") fnStack.push(localNames(n));
      if (n.type !== "CallExpression" || n.callee.type !== "Identifier") return;
      const name = n.callee.name, owner = setterGroup.get(name);
      if (owner && owner !== myGroup && !PUBLIC_STATE_SETTERS.has(name) && !fnStack.some(x => x.has(name))) {
        errors.push(`[C] ${rel}:${n.loc.start.line} gọi ${name}() đổi biến của nhóm ${owner} — hãy gọi hàm của nhóm đó, hoặc (nếu cố ý) thêm vào PUBLIC_STATE_SETTERS`);
      }
    },
    leave(n) {
      if (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") fnStack.pop();
    }
  });
}

// ---- G. Không globalThis trong module; window.HNI chỉ gắn ở main.js; app-api.js khớp tên HNI.x đang dùng ----
for (const m of modules) {
  estraverse.traverse(m.ast, {
    enter(n) {
      if (n.type === "Identifier" && n.name === "globalThis") errors.push(`[G] ${m.rel}:${n.loc.start.line} dùng globalThis — V18.0 không còn cầu nối: import thẳng từ module (script ngoài dùng window.HNI)`);
      if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && !n.left.computed && n.left.property.name === "HNI"
        && path.basename(m.abs) !== "main.js") errors.push(`[G] ${m.rel}:${n.loc.start.line} chỉ main.js được gắn window.HNI`);
    }
  });
}
for (const f of fs.readdirSync(JS)) {
  if (!["app-version.js", "00-store-switch-guard.js", "09-ui-polish.js", "README.md", "modules"].includes(f)) errors.push(`[G] src/js/${f}: code app phải là module trong src/js/modules/ (V18.0 không còn file ghép chung phạm vi toàn cục)`);
}
const genCheck = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "gen-app-api.mjs"), "--check"], { encoding: "utf8" });
if (genCheck.status !== 0) errors.push(`[G] ${(genCheck.stderr || genCheck.stdout).trim()}`);
const hniCount = (genCheck.stdout.match(/\((\d+) tên\)/) || [])[1] || "?";

// ---- I. Không biến riêng của app trên window ----
const WINDOW_BROWSER_API = new Set([
  "addEventListener", "removeEventListener", "dispatchEvent", "matchMedia", "print", "crypto", "navigator", "location", "history",
  "scrollX", "scrollY", "scrollTo", "scrollBy", "innerWidth", "innerHeight", "outerWidth", "outerHeight", "devicePixelRatio",
  "getSelection", "getComputedStyle", "visualViewport", "screen", "open", "close", "focus", "opener", "parent", "top", "self",
  "origin", "isSecureContext", "localStorage", "sessionStorage", "indexedDB", "caches", "performance", "fetch",
  "setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame",
  "requestIdleCallback", "showDirectoryPicker", "showSaveFilePicker", "showOpenFilePicker", "BroadcastChannel", "Notification"
]);
// Tên ngoài khối module, có chủ đích: Firebase SDK (script gstatic), window.HNI (main.js gắn — luật G), cờ đổi cửa hàng do
// src/js/00-store-switch-guard.js đặt TRƯỚC khi khối module chạy.
const WINDOW_APP_ALLOW = new Set(["firebase", "gapi", "HNI", "__hni23StoreSwitched", "__hni23StoreSwitching", "__hni23StoreSwitchError", "__hni23BlockCloud", "__hni23NoAutoLock"]); // V19.0: E2E tắt tự khóa sổ 23h (đặt từ add_init_script)
let windowRefCount = 0;
for (const m of modules) {
  estraverse.traverse(m.ast, {
    enter(n, parent) {
      if (n.type !== "MemberExpression" || n.object.type !== "Identifier" || n.object.name !== "window") return;
      if (n.computed) { errors.push(`[I] ${m.rel}:${n.loc.start.line} window[...] — không đọc/ghi tên động trên window`); return; }
      const name = n.property.name;
      const isWrite = parent && ((parent.type === "AssignmentExpression" && parent.left === n) || (parent.type === "UpdateExpression" && parent.argument === n)
        || (parent.type === "UnaryExpression" && parent.operator === "delete" && parent.argument === n));
      if (WINDOW_BROWSER_API.has(name)) {
        if (isWrite) errors.push(`[I] ${m.rel}:${n.loc.start.line} ghi đè window.${name} của trình duyệt`);
        return;
      }
      if (!WINDOW_APP_ALLOW.has(name)) {
        errors.push(`[I] ${m.rel}:${n.loc.start.line} window.${name} — biến riêng của app không đặt trên window: dùng kho trạng thái (src/js/modules/state) hoặc import thẳng`);
        return;
      }
      windowRefCount++;
      // V22.3: tên ngoài khối module chỉ đọc ở 1 chỗ (core/app-globals.js); window.HNI chỉ ở main.js (luật G).
      const rel = m.rel.replace(/\\/g, "/");
      if (name === "HNI" ? path.basename(m.abs) !== "main.js" : !rel.endsWith("modules/core/app-globals.js")) {
        errors.push(`[I] ${m.rel}:${n.loc.start.line} window.${name} — chỉ core/app-globals.js được đọc tên này: import hàm từ core/app-globals.js`);
      }
      // V22.5: window.gapi là tên của thư viện Google mà Firebase Auth tìm khi khởi động; app đặt sẵn bản rỗng (skipFirebaseAuthPopupFrame).
      if (isWrite && name !== "gapi" && !(name === "HNI" && path.basename(m.abs) === "main.js")) {
        errors.push(`[I] ${m.rel}:${n.loc.start.line} gán window.${name} — chỉ script ngoài khối module được đặt tên này`);
      }
    }
  });
}

// ---- H. Chèn HTML chỉ qua core/safe-html.js ----
const SAFE_HTML_REL = "modules/core/safe-html.js";
// Ngoại lệ có chủ đích: 09-ui-polish.js gắn biểu tượng SVG từ bảng hằng P viết sẵn trong chính file (không có dữ liệu ngoài).
const HTML_SINK_ALLOW = new Set(["09-ui-polish.js:P"]);
const htmlSinkTargets = [
  ...modules.map(m => ({ rel: m.rel, ast: m.ast })),
  ...[["toroi/host.js", path.join(ROOT, "src/toroi/host.js")], ["09-ui-polish.js", path.join(JS, "09-ui-polish.js")], ["00-store-switch-guard.js", path.join(JS, "00-store-switch-guard.js")]]
    .map(([rel, abs]) => ({ rel, ast: espree.parse(fs.readFileSync(abs, "utf8"), { ecmaVersion: 2023, sourceType: "script", loc: true, range: true }) }))
];
for (const { rel, ast } of htmlSinkTargets) {
  if (rel === SAFE_HTML_REL) continue;
  estraverse.traverse(ast, {
    enter(n) {
      let what = null;
      if (n.type === "AssignmentExpression" && n.left.type === "MemberExpression" && !n.left.computed && ["innerHTML", "outerHTML"].includes(n.left.property.name)) {
        const r = n.right;
        const key = r.type === "MemberExpression" && r.object.type === "Identifier" ? `${rel}:${r.object.name}` : "";
        if (!HTML_SINK_ALLOW.has(key)) what = `gán .${n.left.property.name}`;
      } else if (n.type === "CallExpression" && n.callee.type === "MemberExpression" && !n.callee.computed) {
        const p = n.callee.property.name;
        if (p === "insertAdjacentHTML") what = "insertAdjacentHTML";
        else if ((p === "write" || p === "writeln") && n.callee.object.type === "Identifier" && n.callee.object.name === "document") what = `document.${p}`;
      }
      if (what) errors.push(`[H] ${rel}:${n.loc.start.line} ${what} — dùng setHtml(el, html) / appendHtml(el, html) từ ${SAFE_HTML_REL} (có bộ lọc HTML)`);
    }
  });
}

// ---- E. Độ dài file ----
// V21.4 / V22.0: đếm DÒNG CODE = dòng có mã thật, KHÔNG tính dòng trống, dòng chỉ có chú thích (kể cả JSDoc kiểu dữ liệu)
// và các câu lệnh import — viết thêm chú thích / kiểu không bị coi là "file dài thêm". Bù lại mức chặn hạ mạnh:
// không file nào quá 450 dòng code (V21.4: 650), file mới tối đa 400. File cũ dài hơn 400 được ghi mức trong
// architecture-baseline.json (mục "files") và chỉ được ngắn đi. Áp cho cả worker/src/.
const MAX_FILE_LINES = 450;
const NEW_FILE_MAX_LINES = 400;
/** @param {any} ast */
const codeLines = (ast) => {
  /** @type {Set<number>} */
  const imp = new Set();
  for (const st of ast.body) if (st.type === "ImportDeclaration") for (let l = st.loc.start.line; l <= st.loc.end.line; l++) imp.add(l);
  /** @type {Set<number>} */
  const lines = new Set();
  for (const t of ast.tokens || []) for (let l = t.loc.start.line; l <= t.loc.end.line; l++) if (!imp.has(l)) lines.add(l);
  return lines.size;
};
const WORKER_SRC = path.join(ROOT, "worker/src");
const fileLengthTargets = [
  ...htmlSinkTargets.map((t) => ({ rel: t.rel, lines: t.ast.sourceType === "module" ? codeLines(t.ast) : t.ast.loc.end.line })),
  ...fs.readdirSync(WORKER_SRC).filter((f) => f.endsWith(".js")).sort()
    .map((f) => ({ rel: `worker/src/${f}`, lines: codeLines(espree.parse(fs.readFileSync(path.join(WORKER_SRC, f), "utf8"), { ecmaVersion: 2023, sourceType: "module", loc: true, tokens: true })) }))
];
/** @type {Record<string, number>} */
const longFiles = {};
for (const t of fileLengthTargets) {
  if (t.lines > MAX_FILE_LINES) errors.push(`[E] ${t.rel} dài ${t.lines} dòng (> ${MAX_FILE_LINES}) — hãy tách theo nhóm việc sang file mới cùng thư mục`);
  if (t.lines > NEW_FILE_MAX_LINES) longFiles[t.rel] = t.lines;
}

// ---- J. Không vòng phụ thuộc import (V21.4, V21.5) ----
// Module import vòng lẫn nhau (A → B → … → A) khó sửa an toàn và dễ lỗi "chưa khởi tạo" khi đổi thứ tự nạp.
// V21.5: KHÔNG cho phép vòng nào. V22.1: bỏ hẳn cổng gọi ngược core/ports.js (121 cổng → 0) — các module gọi thẳng nhau theo
// đồ thị không vòng; tầng dưới cần báo tầng trên (vẽ lại, đẩy Cloud...) thì phát tín hiệu core/signals.js.
const importGraph = new Map();
for (const m of modules) {
  const outs = [];
  for (const st of m.ast.body) {
    if (st.type !== "ImportDeclaration" || !String(st.source.value).startsWith(".")) continue;
    outs.push(path.relative(JS, path.resolve(path.dirname(m.abs), String(st.source.value))).split(path.sep).join("/"));
  }
  importGraph.set(m.rel, outs.filter((t) => t !== m.rel));
}
/** @type {string[][]} */
const sccList = [];
{
  let counter = 0; const stack = []; const onStack = new Set(); const index = new Map(); const low = new Map();
  /** @param {string} v */
  const strong = (v) => {
    index.set(v, counter); low.set(v, counter); counter++; stack.push(v); onStack.add(v);
    for (const w of importGraph.get(v) || []) {
      if (!importGraph.has(w)) continue;
      if (!index.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const comp = []; let w;
      do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
      if (comp.length > 1) sccList.push(comp.sort());
    }
  };
  for (const v of [...importGraph.keys()].sort()) if (!index.has(v)) strong(v);
}
for (const banned of ["modules/core/ports.js", "modules/ports-bind.js"]) {
  if (modules.some((m) => m.rel === banned)) errors.push(`[J] ${banned} đã bỏ từ V22.1 — không dùng lại cổng gọi ngược; đưa hàm xuống tầng dưới hoặc phát tín hiệu core/signals.js`);
}
{
  const sigMod = modules.find((m) => m.rel === "modules/core/signals.js");
  if (!sigMod) errors.push("[J] thiếu modules/core/signals.js");
  else {
    if (sigMod.ast.body.some((st) => st.type === "ImportDeclaration")) errors.push("[J] core/signals.js phải là module lá (không import gì)");
    const td = /@typedef\s*\{([^}]*)\}\s*SignalName/.exec(fs.readFileSync(sigMod.abs, "utf8"));
    const allowed = new Set(td ? [...td[1].matchAll(/"([A-Za-z]+)"/g)].map((x) => x[1]) : []);
    if (!allowed.size) errors.push("[J] core/signals.js: không đọc được danh sách SignalName");
    const emitted = new Map(); const heard = new Set();
    for (const m of modules) {
      if (m === sigMod) continue;
      estraverse.traverse(m.ast, { enter(n) {
        if (n.type !== "CallExpression" || n.callee.type !== "Identifier" || !["emitSignal", "onSignal", "hasSignalListener"].includes(n.callee.name)) return;
        const a0 = n.arguments[0];
        if (!a0 || a0.type !== "Literal" || typeof a0.value !== "string") { errors.push(`[J] ${m.rel}:${n.loc.start.line} ${n.callee.name}(...) phải ghi thẳng tên tín hiệu dạng chuỗi`); return; }
        if (!allowed.has(a0.value)) errors.push(`[J] ${m.rel}:${n.loc.start.line} tín hiệu "${a0.value}" không có trong SignalName (core/signals.js)`);
        if (n.callee.name === "onSignal") heard.add(a0.value);
        else if (!emitted.has(a0.value)) emitted.set(a0.value, `${m.rel}:${n.loc.start.line}`);
      } });
    }
    for (const [sig, where] of emitted) if (!heard.has(sig)) errors.push(`[J] tín hiệu "${sig}" được phát (${where}) nhưng không module nào onSignal("${sig}", ...)`);
    for (const sig of allowed) if (!emitted.has(sig)) errors.push(`[J] tín hiệu "${sig}" trong SignalName không còn nơi nào phát — hãy xóa khỏi core/signals.js`);
  }
}

// ---- L. Hướng phụ thuộc giữa các nhóm ----
// pure/, state/, core/ là tầng nền ai cũng dùng; file ở gốc modules/ (main.js, danh sách tự sinh) và boot/ nối mọi nhóm nên không tính.
/** @type {Record<string, string[]>} */
const groupDeps = {};
{
  const groupOf = (rel) => { const p = rel.split("/"); return p.length > 2 ? p[1] : ""; };
  const free = new Set(["", "boot", "pure", "state", "core"]);
  for (const [rel, outs] of importGraph) {
    const g = groupOf(rel);
    if (g === "" || g === "boot" || g === "pure" || g === "state") continue;
    for (const t of outs) {
      const tg = groupOf(t);
      if (tg === g || free.has(tg)) continue;
      if (!(groupDeps[g] = groupDeps[g] || []).includes(tg)) groupDeps[g].push(tg);
    }
  }
}

// ---- M. Gateway chỉ dùng chung module thuần với app ----
for (const f of fs.readdirSync(WORKER_SRC).filter((x) => x.endsWith(".js"))) {
  const ast = espree.parse(fs.readFileSync(path.join(WORKER_SRC, f), "utf8"), { ecmaVersion: 2023, sourceType: "module", loc: true });
  for (const st of ast.body) {
    if (st.type !== "ImportDeclaration") continue;
    const abs = path.resolve(WORKER_SRC, String(st.source.value));
    if (path.dirname(abs) === WORKER_SRC || path.dirname(abs) === PURE_DIR || abs === path.join(JS, "app-version.js")) continue;
    errors.push(`[M] worker/src/${f}:${st.loc.start.line} chỉ được import file trong worker/src/ hoặc module thuần src/js/modules/pure/ (gặp "${st.source.value}")`);
  }
}

// ---- K. mustEl("id"): id viết thẳng phải có trong HTML của app (index.template.html, src/html/) hoặc trong chuỗi HTML của module ----
{
  const htmlText = [];
  for (const { rel } of modules) htmlText.push(fs.readFileSync(path.join(JS, rel), "utf8"));
  const listHtml = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? listHtml(path.join(dir, e.name)) : (e.name.endsWith(".html") ? [path.join(dir, e.name)] : []));
  for (const f of listHtml(path.join(ROOT, "src"))) htmlText.push(fs.readFileSync(f, "utf8"));
  const ids = new Set();
  for (const t of htmlText) for (const x of t.matchAll(/\bid\s*=\s*\\?["']([\w-]+)\\?["']/g)) ids.add(x[1]);
  for (const { rel, ast } of modules) {
    estraverse.traverse(ast, { enter(n) {
      if (n.type !== "CallExpression" || n.callee.type !== "Identifier" || n.callee.name !== "mustEl") return;
      const lits = [];
      const collect = (a) => { if (!a) return; if (a.type === "Literal") lits.push(a.value); else if (a.type === "ConditionalExpression") { collect(a.consequent); collect(a.alternate); } };
      collect(n.arguments[0]);
      for (const id of lits) if (!ids.has(id)) errors.push(`[K] ${rel}:${n.loc.start.line} mustEl("${id}") nhưng không có phần tử id="${id}" nào trong HTML của app — nút bấm này sẽ báo lỗi`);
    } });
  }
}

// ---- N. Trường dữ liệu ngày chỉ có một cửa ghi ----
/** Tên trường -> [các file được ghi, cách ghi đúng]. @type {Record<string, [string[], string]>} */
const SINGLE_WRITER = {
  splitBM: [["modules/pure/day-split.js"], "dropDaySplit(day) khi số đổi, setDaySplit(day, bm, dv) khi chia lại"],
  splitDV: [["modules/pure/day-split.js"], "dropDaySplit(day) khi số đổi, setDaySplit(day, bm, dv) khi chia lại"],
  // data-sanitize.js chỉ gỡ khoản trùng mã khi dọn dữ liệu cũ (ccq-items.js import nó nên không gọi ngược lại được).
  bccsCcqItems: [["modules/pure/ccq-items.js", "modules/pure/data-sanitize.js"], "setCcqItemsKeepRaw(day, items, slots) để tiền đi theo, setCcqItems(day, items) nếu chỉ thay danh sách"],
  assignedStaffIdx: [["modules/pure/ccq-items.js"], "moveCcqItem(day, it, slot) để tiền đi theo, setCcqOwner / copyCcqChoice nếu chỉ đổi người nhận"]
};
/** Tên trường bị ghi bởi vế trái x.f, x["f"], x.f[i]. @param {any} t @returns {string | null} */
const writtenField = (t) => {
  while (t && t.type === "MemberExpression") {
    const name = t.computed ? (t.property.type === "Literal" ? String(t.property.value) : "") : t.property.name;
    if (Object.hasOwn(SINGLE_WRITER, name)) return name;
    t = t.object;
  }
  return null;
};
for (const { rel, ast } of modules) {
  estraverse.traverse(ast, { enter(n) {
    const target = n.type === "AssignmentExpression" ? n.left : (n.type === "UpdateExpression" || (n.type === "UnaryExpression" && n.operator === "delete")) ? n.argument : null;
    const f = target && writtenField(target);
    if (f && !SINGLE_WRITER[f][0].includes(rel)) errors.push(`[N] ${rel}:${n.loc.start.line} ghi thẳng .${f} — chỉ ${SINGLE_WRITER[f][0].join(", ")} được ghi: dùng ${SINGLE_WRITER[f][1]}`);
  } });
}

// ---- O. Mỗi loại báo cáo một file, luồng chung không rẽ nhánh theo loại ----
{
  const DIR = "modules/reports-import/";
  const COMMON = new Set(["06-import-commit.js", "06b-extra-staff-modal.js", "09-process-uploaded-report.js", "09-process-uploaded-report-p2.js",
    "17-import-commit-rows.js", "17-import-commit-rows-p2.js", "18b-keep-report.js", "19-report-kinds.js"].map(f => DIR + f));
  const isKindName = (n) => n && n.type === "Literal" && ["erp", "card", "bccs"].includes(n.value);
  for (const f of COMMON) if (!modules.some(m => m.rel === f)) errors.push(`[O] không thấy ${f} — đổi tên file thì sửa danh sách COMMON của luật O`);
  for (const { rel, ast } of modules) {
    if (COMMON.has(rel)) estraverse.traverse(ast, { enter(n) {
      if ((n.type === "BinaryExpression" && ["===", "!==", "==", "!="].includes(n.operator) && (isKindName(n.left) || isKindName(n.right))) || (n.type === "SwitchCase" && isKindName(n.test))) {
        errors.push(`[O] ${rel}:${n.loc.start.line} rẽ nhánh theo loại báo cáo ở luồng chung — đưa việc riêng vào reports-import/19-kind-<loại>.js`);
      }
    } });
    const own = /19-kind-(erp|card|bccs)/.exec(rel);
    if (own) for (const t of importGraph.get(rel) || []) {
      const other = /19-kind-(erp|card|bccs)/.exec(t);
      if (other && other[1] !== own[1]) errors.push(`[O] ${rel} import ${t} — ba loại báo cáo không được gọi lẫn nhau`);
    }
  }
}

// ---- P. Ô DV 098 có tiền CCQ bên trong: ghi thẳng vals.dv098[...] ngoài pure/ccq-items.js dễ mất hoặc cộng hai lần khoản CCQ ----
for (const { rel, ast } of modules) {
  if (rel === "modules/pure/ccq-items.js") continue;
  const isProp = (t, name) => t && t.type === "MemberExpression" && !t.computed && t.property.name === name;
  estraverse.traverse(ast, { enter(n) {
    const t = n.type === "AssignmentExpression" ? n.left : n.type === "UpdateExpression" ? n.argument : null;
    if (t && t.type === "MemberExpression" && t.computed && isProp(t.object, "dv098") && isProp(t.object.object, "vals")) {
      errors.push(`[P] ${rel}:${n.loc.start.line} ghi thẳng vals.dv098[...] — dùng writeDv098FromRaw(day, s, số gốc) hoặc moveCcqItem(day, it, slot) trong pure/ccq-items.js`);
    }
  } });
}

// ---- Q. Bảng "máy này biết gì về Cloud" chỉ có một cửa ghi (đọc thì tự do) ----
{
  const DOOR = "modules/state/cloud-known.js", QUEUE_DOOR = "modules/cloud-sync/09b-remote-queue.js";
  const KNOWN = new Set(["cloudLastSyncedMap", "cloudLastDayCommittedTsMap", "cloudLastSlotSyncedMap", "cloudLastSlotCommittedTsMap", "cloudLastSharedSyncedMap",
    "cloudRemoteDayStaffCache", "cloudRemoteDaySharedCache", "cloudRemoteDayPublicCache", "cloudRemoteDaySlotProjCache"]);
  for (const f of [DOOR, QUEUE_DOOR]) if (!modules.some(m => m.rel === f)) errors.push(`[Q] không thấy ${f} — đổi tên file thì sửa luật Q`);
  for (const { rel, ast } of modules) {
    if (rel === DOOR || rel === QUEUE_DOOR) continue;
    estraverse.traverse(ast, { enter(n) {
      let t = n.type === "AssignmentExpression" ? n.left : (n.type === "UpdateExpression" || (n.type === "UnaryExpression" && n.operator === "delete")) ? n.argument : null;
      if (t && t.type === "ChainExpression") t = t.expression;
      if (!t || t.type !== "MemberExpression") return;
      while (t.type === "MemberExpression") t = t.object;
      if (t.type === "Identifier" && KNOWN.has(t.name)) errors.push(`[Q] ${rel}:${n.loc.start.line} ghi thẳng ${t.name}[...] — dùng rememberCloud / forgetCloud trong ${DOOR}`);
      if (t.type === "Identifier" && t.name === "cloudQueuedRemoteNodes") errors.push(`[Q] ${rel}:${n.loc.start.line} ghi thẳng hàng chờ — dùng queueIfPushing(...) trong ${QUEUE_DOOR}`);
    } });
  }
}

// ---- R. Đồng bộ Cloud: phần gửi và phần nhận không gọi lẫn nhau ----
{
  const DIR = "modules/cloud-sync/";
  const SEND = ["06-remote-apply-p2.js", "07-staff-projections.js", "07b-projection-queue.js", "07c-projection-retry.js", "10c-push-all.js", "11b-push-batch.js",
    "13-push-staff.js", "13-push-staff-p2.js", "14-push-manager-day-boot.js", "14-push-manager-day-boot-p2.js"].map(f => DIR + f);
  const RECEIVE = ["06-remote-apply.js", "06-schedule-safe-remote-uirefresh.js", "07d-remote-projections.js", "08-apply-remote-day.js", "08-staff-active-slot.js", "08c-remote-removal.js",
    "09-realtime-listeners.js", "09c-apply-queued.js", "10-pull-auth.js", "10-pull-auth-p2.js", "10b-month-on-demand.js"].map(f => DIR + f);
  for (const f of [...SEND, ...RECEIVE]) if (!modules.some(m => m.rel === f)) errors.push(`[R] không thấy ${f} — đổi tên file thì sửa danh sách SEND / RECEIVE của luật R`);
  for (const [own, other, ownName, otherName] of [[SEND, RECEIVE, "gửi", "nhận"], [RECEIVE, SEND, "nhận", "gửi"]]) {
    for (const f of own) for (const t of importGraph.get(f) || []) {
      if (other.includes(t)) errors.push(`[R] ${f} (phần ${ownName}) import ${t} (phần ${otherName}) — chỉ 11-push-dirty.js điều phối cả hai; dùng chung thì để ở file chung`);
    }
  }
}

// ---- D. Độ dài hàm ----
const lengths = {};
for (const { rel, ast } of modules) {
  estraverse.traverse(ast, {
    enter(n, parent) {
      let name = null;
      if (n.type === "FunctionDeclaration") name = n.id.name;
      else if ((n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") && parent && parent.type === "VariableDeclarator" && parent.id.type === "Identifier") name = parent.id.name;
      else if (n.type === "FunctionExpression" && n.id) name = n.id.name; // VD (async function init() {...})()
      else if (n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") name = `(hàm không tên, dòng ${n.loc.start.line})`; // callback / IIFE
      if (!name) return;
      const lines = n.loc.end.line - n.loc.start.line + 1;
      if (lines > MAX_FN_LINES) lengths[`${rel}#${name}`] = Math.max(lines, lengths[`${rel}#${name}`] || 0);
    }
  });
}
if (process.argv.includes("--update-baseline")) {
  const sorted = Object.fromEntries(Object.entries(lengths).sort((a, b) => b[1] - a[1]));
  const sortedFiles = Object.fromEntries(Object.entries(longFiles).sort((a, b) => b[1] - a[1]));
  const sortedGroups = Object.fromEntries(Object.keys(groupDeps).sort().map(g => [g, groupDeps[g].sort()]));
  fs.writeFileSync(BASELINE_PATH, JSON.stringify({
    _comment: `Hàm cũ dài hơn ${MAX_FN_LINES} dòng và file cũ dài hơn ${NEW_FILE_MAX_LINES} dòng code, không tính import (số dòng tối đa cho phép). Chỉ được giảm, không được tăng.`,
    functions: sorted,
    files: sortedFiles,
    groups: sortedGroups
  }, null, 2) + "\n");
  console.log(`Đã ghi ${Object.keys(sorted).length} hàm và ${Object.keys(sortedFiles).length} file vào ${path.relative(ROOT, BASELINE_PATH)}`);
} else {
  const baseAll = fs.existsSync(BASELINE_PATH) ? JSON.parse(fs.readFileSync(BASELINE_PATH, "utf8")) : {};
  const base = baseAll.functions || {};
  const baseFiles = baseAll.files || {};
  for (const [rel, n] of Object.entries(longFiles)) {
    if (!(rel in baseFiles)) errors.push(`[E] ${rel} dài ${n} dòng (> ${NEW_FILE_MAX_LINES}, file mới / chưa có mức cũ) — hãy tách theo nhóm việc sang file mới cùng thư mục`);
    else if (n > baseFiles[rel]) errors.push(`[E] ${rel} dài ${n} dòng, vượt mức cũ ${baseFiles[rel]} — không được làm file dài thêm, hãy đưa phần mới sang file khác`);
  }
  const baseGroups = baseAll.groups || {};
  for (const [g, outs] of Object.entries(groupDeps)) for (const t of outs) {
    if (!(baseGroups[g] || []).includes(t)) errors.push(`[L] nhóm ${g}/ bắt đầu import nhóm ${t}/ — đưa hàm dùng chung xuống pure/ hoặc core/, hoặc phát tín hiệu core/signals.js`);
  }
  for (const c of sccList) errors.push(`[J] vòng import: ${c.join(" → ")} — tầng dưới không import thẳng tầng trên; đưa hàm dùng chung xuống tầng dưới, hoặc để tầng dưới phát tín hiệu core/signals.js (onSignal ở module tầng trên)`);
  const shrunkFiles = Object.entries(baseFiles).filter(([k, v]) => !(k in longFiles) || longFiles[k] < v);
  if (shrunkFiles.length) console.log(`ℹ️ ${shrunkFiles.length} file đã ngắn lại so với architecture-baseline.json — chạy "node architecture.mjs --update-baseline" để khóa mức mới.`);
  for (const [k, v] of Object.entries(lengths)) {
    if (!(k in base)) errors.push(`[D] ${k} dài ${v} dòng (> ${MAX_FN_LINES}) — hãy tách thành các hàm nhỏ`);
    else if (v > base[k]) errors.push(`[D] ${k} dài ${v} dòng, vượt mức cũ ${base[k]} — không được làm hàm dài thêm, hãy tách phần mới ra hàm riêng`);
  }
  const shrunk = Object.entries(base).filter(([k, v]) => !(k in lengths) || lengths[k] < v);
  if (shrunk.length) console.log(`ℹ️ ${shrunk.length} hàm đã ngắn lại so với architecture-baseline.json — chạy "node architecture.mjs --update-baseline" để khóa mức mới.`);
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\nKiểm tra kiến trúc: ${errors.length} lỗi.`);
  process.exit(1);
}
console.log(`Kiểm tra kiến trúc: đạt (${pureModules.length} module thuần, ${featureModules.length} module tính năng, ${stateVarCount} biến trạng thái trong kho, ${windowRefCount} chỗ dùng tên ngoài khối module trên window, ${hniCount} tên trong window.HNI, ${Object.keys(lengths).length} hàm > ${MAX_FN_LINES} dòng và ${Object.keys(longFiles).length} file > ${NEW_FILE_MAX_LINES} dòng đang bị khóa mức).`);
