// gắn sự kiện cho nút bấm, thay cho onclick="..." viết bằng chữ.
//
// Trong HTML (src/html/*.html và chuỗi HTML do module dựng) nút khai báo:
//   data-act-click="closeFeatureMenu(); openUploadModal(12, 'erp')"
//   data-act-change="updVal(3, 'payoo', 2, this.value)"
//   data-act-keydown="@enter submitUnlock()"
// Mỗi tên hàm phải có trong ACTIONS (action-registry.js, do tools/lint/gen-app-api.mjs sinh từ chính các thuộc tính này
// và import thẳng hàm từ module). Gõ sai tên → CI báo lỗi (gen-app-api --check), hàm không còn tồn tại → esbuild báo lỗi.
//
// Đối số chỉ được là giá trị cố định: số, 'chuỗi', true/false/null/undefined, mảng [...], hoặc
//   this · this.value · this.checked · this.files · this.files[0] · this.dataset.tên · event
// Cờ đặt ở đầu (có thể ghép nhiều cờ):
//   @self    chỉ chạy khi bấm đúng phần tử (nền mờ của hộp thoại), không chạy khi bấm vào phần tử con
//   @enter   (keydown) chỉ chạy khi nhấn Enter
//   @stop    chặn sự kiện lan lên phần tử cha (event.stopPropagation)
//   @prevent chặn hành vi mặc định (event.preventDefault)
//   @reset   chạy xong thì xóa giá trị ô (ô chọn file chọn lại được cùng file)
//
// Trình xử lý được gắn thẳng lên từng phần tử (không gom về document) để giữ đúng thứ tự và cách lan sự kiện như onclick cũ.
import { ACTIONS } from "../action-registry.js";
import { toroiApi } from "./toroi-bridge.js";
import { uiAlert } from "./ui-dialogs.js";
import { swallow } from "./diag.js";

export const UI_ACT_EVENTS = ["click", "change", "input", "keydown", "dragover", "dragleave", "drop"];

// Hành động có sẵn, không thuộc module nào.
/** @type {Record<string, any>} */
const BUILTIN_ACTIONS = {
  clickEl(/** @type {string} */ id) { const el = document.getElementById(id); if (el) el.click(); },
  focusEl(/** @type {string} */ id) { const el = document.getElementById(id); if (el) el.focus(); },
  closeEl(/** @type {string} */ id) { const el = document.getElementById(id); if (el) el.classList.remove("open"); },
  openToRoiTool() { toroiApi()?.open(); },
  closeToRoiTool() { toroiApi()?.close(); }
};
export const BUILTIN_ACTION_NAMES = Object.keys(BUILTIN_ACTIONS);

const compiled = new Map();

/** @param {string} s @param {number} pos @returns {[HniActArg[], number]} */
function parseArgs(s, pos) {
  // s[pos] === "(" ; trả về [args, vị trí sau ")"]
  /** @type {HniActArg[]} */ const args = [];
  let i = pos + 1;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  /** @returns {HniActArg} */
  const value = () => {
    ws();
    const ch = s[i];
    if (ch === "'" || ch === "\"") {
      let out = ""; i++;
      while (i < s.length && s[i] !== ch) { if (s[i] === "\\" && i + 1 < s.length) { i++; } out += s[i++]; }
      if (s[i] !== ch) throw new Error("thiếu dấu đóng chuỗi");
      i++;
      return { v: out };
    }
    if (ch === "[") {
      i++;
      /** @type {HniActArg[]} */
      const arr = [];
      ws();
      if (s[i] === "]") { i++; return { arr }; }
      for (;;) { arr.push(value()); ws(); if (s[i] === ",") { i++; continue; } if (s[i] === "]") { i++; break; } throw new Error("mảng sai"); }
      return { arr };
    }
    const m = /^(-?\d+(?:\.\d+)?|true|false|null|undefined|event|this(?:\.value|\.checked|\.files(?:\[0\])?|\.dataset\.[A-Za-z_$][\w$]*)?)/.exec(s.slice(i));
    if (!m) throw new Error("đối số không hợp lệ gần: " + s.slice(i, i + 20));
    i += m[0].length;
    const t = m[0];
    if (/^-?\d/.test(t)) return { v: Number(t) };
    if (t === "true") return { v: true };
    if (t === "false") return { v: false };
    if (t === "null") return { v: null };
    if (t === "undefined") return { v: undefined };
    return { ref: t };
  };
  ws();
  if (s[i] === ")") return [args, i + 1];
  for (;;) {
    args.push(value()); ws();
    if (s[i] === ",") { i++; continue; }
    if (s[i] === ")") return [args, i + 1];
    throw new Error("thiếu dấu ) gần: " + s.slice(i, i + 20));
  }
}

/** @param {string} src */
export function parseActs(src) {
  const s = String(src || "");
  if (compiled.has(s)) return compiled.get(s);
  /** @type {{ mods: Set<string>; calls: { name: string; args: HniActArg[] }[] }} */
  const out = { mods: new Set(), calls: [] };
  let i = 0;
  for (;;) {
    while (i < s.length && /[\s;]/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === "@") { const m = /^@([a-z]+)/.exec(s.slice(i)); if (!m) throw new Error("cờ sai: " + s); out.mods.add(m[1]); i += m[0].length; continue; }
    const m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
    if (!m) throw new Error("hành động sai: " + s);
    i += m[0].length;
    while (i < s.length && s[i] === " ") i++;
    /** @type {HniActArg[]} */
    let args = [];
    if (s[i] === "(") [args, i] = parseArgs(s, i);
    out.calls.push({ name: m[0], args });
  }
  compiled.set(s, out);
  return out;
}

/** @param {HniActArg} a @param {HTMLElement} el @param {Event} ev @param {HniActSnap | null} [snap] @returns {unknown} */
function argValue(a, el, ev, snap) {
  if (a.arr) return a.arr.map((x) => argValue(x, el, ev, snap));
  if (!a.ref) return a.v;
  const r = a.ref;
  if (r === "event") return (snap && snap.evProxy) ? snap.evProxy : ev;
  if (r === "this") return el;
  if (r === "this.value") return snap ? snap.val : el.value;
  if (r === "this.checked") return snap ? snap.checked : el.checked;
  if (r === "this.files") return (snap && snap.files) ? snap.files : el.files;
  if (r === "this.files[0]") return (snap && snap.files) ? snap.files[0] : (el.files ? el.files[0] : undefined);
  return el.dataset[r.slice("this.dataset.".length)];
}

/** @param {string} name */
export function lookupAction(name) {
  /** @type {Record<string, (...args: any[]) => any>} */
  const table = Object.prototype.hasOwnProperty.call(BUILTIN_ACTIONS, name) ? BUILTIN_ACTIONS : ACTIONS;
  return table[name];
}

/** @param {HTMLElement} t */
function snapEventTarget(t) {
  if (!t || !t.files) return t;
  const snapFiles = Array.from(t.files);
  const snapVal = t.value;
  const snapChecked = t.checked;
  return {
    files: snapFiles,
    get value() { return snapVal; },
    set value(v) { try { t.value = v; } catch (e) { swallow(e, "ui-actions:126"); } },
    checked: snapChecked,
    dataset: t.dataset
  };
}

/** @param {HTMLElement} el @param {HniActEvent} ev */
function makeActSnapshot(el, ev) {
  const files = (el && el.files) ? Array.from(el.files) : null;
  const dtFiles = (ev && ev.dataTransfer && ev.dataTransfer.files) ? Array.from(ev.dataTransfer.files) : null;
  const val = el ? el.value : undefined;
  const checked = el ? el.checked : undefined;
  const dtSnap = (ev && ev.dataTransfer) ? {
    files: dtFiles || [],
    types: Array.from(ev.dataTransfer.types || []),
    get dropEffect() { return ev.dataTransfer.dropEffect; },
    set dropEffect(v) { try { ev.dataTransfer.dropEffect = v; } catch (e) { swallow(e, "ui-actions:141"); } }
  } : undefined;
  const evProxy = ev ? {
    type: ev.type,
    key: ev.key,
    target: (el && ev.target === el && el.files) ? snapEventTarget(el) : snapEventTarget(ev.target),
    currentTarget: el,
    relatedTarget: ev.relatedTarget,
    dataTransfer: dtSnap || ev.dataTransfer,
    preventDefault: () => { try { ev.preventDefault(); } catch (e) { swallow(e, "ui-actions:150"); } },
    stopPropagation: () => { try { ev.stopPropagation(); } catch (e) { swallow(e, "ui-actions:151"); } }
  } : ev;
  return { files, val, checked, evProxy };
}

/** @param {HTMLElement} el @param {KeyboardEvent} ev @param {string} type */
function runActs(el, ev, type) {
  const src = el.getAttribute("data-act-" + type);
  if (!src) return;
  const p = parseActs(src);
  if (p.mods.has("self") && ev.target !== el) return;
  if (p.mods.has("enter") && ev.key !== "Enter") return;
  if (p.mods.has("stop")) ev.stopPropagation();
  if (p.mods.has("prevent")) ev.preventDefault();
  const snap = makeActSnapshot(el, ev);
  const doReset = () => {
    if (p.mods.has("reset")) { try { el.value = ""; } catch (e) { swallow(e, "ui-actions:166"); } }
  };
  let isAsync = false;
  try {
    const calls = p.calls;
    for (let idx = 0; idx < calls.length; idx++) {
      const c = calls[idx];
      const fn = lookupAction(c.name);
      if (typeof fn !== "function") throw new Error("Nút gọi hành động không tồn tại: " + c.name);
      const res = fn.apply(el, c.args.map((/** @type {HniActArg} */ a) => argValue(a, el, ev, snap)));
      if (res && typeof res.then === "function") {
        isAsync = true;
        Promise.resolve(res).then(async () => {
          for (let j = idx + 1; j < calls.length; j++) {
            const c2 = calls[j];
            const fn2 = lookupAction(c2.name);
            if (typeof fn2 !== "function") throw new Error("Nút gọi hành động không tồn tại: " + c2.name);
            await fn2.apply(el, c2.args.map((/** @type {HniActArg} */ a) => argValue(a, el, ev, snap)));
          }
        }).catch(err => {
          console.error(err);
          try {
            Promise.resolve(uiAlert("✖ Không mở được tính năng: " + (err && err.message ? err.message : "Vui lòng kiểm tra mạng rồi thử lại."))).catch(() => {});
          } catch (e) { swallow(e, "ui-actions:189"); }
        }).finally(doReset);
        break;
      }
    }
  } finally {
    if (!isAsync) doReset();
  }
}

const bound = new WeakMap();
/** @param {HTMLElement} el */
function bindEl(el) {
  let set = bound.get(el);
  for (const type of UI_ACT_EVENTS) {
    if (!el.hasAttribute("data-act-" + type) || (set && set.has(type))) continue;
    if (!set) { set = new Set(); bound.set(el, set); }
    set.add(type);
    el.addEventListener(type, function (/** @type {any} */ ev) { runActs(el, ev, type); });
  }
}

// Gọi 1 lần lúc tải trang. Mỗi sự kiện đi qua window (pha bắt) trước khi tới phần tử; lúc đó gắn trình xử lý cho các phần tử
// trên đường đi có data-act-<sự kiện> mà chưa gắn. Trình duyệt vẫn gọi trình xử lý vừa gắn khi sự kiện tới phần tử đó,
// nên HTML dựng bất cứ lúc nào (kể cả dựng xong bấm ngay trong cùng đoạn code) đều chạy như onclick cũ.
export function installUiActions() {
  for (const type of UI_ACT_EVENTS) {
    window.addEventListener(type, (ev) => {
      const path = typeof ev.composedPath === "function" ? ev.composedPath() : [];
      for (const n of /** @type {HTMLElement[]} */ (path)) if (n && n.nodeType === 1 && n.hasAttribute("data-act-" + type)) bindEl(n);
    }, true);
  }
}
