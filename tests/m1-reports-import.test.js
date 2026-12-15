"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadMainScriptSource } = require("./helpers/main-script.js");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "..");
const UPLOAD_DIR = "/home/antigravity/upload";

// ==================== LIGHTWEIGHT REALISTIC DOM + XML/HTML PARSER ====================

const HTML_VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr"
]);

function decodeEntities(str) {
  return String(str || "").replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, ent) => {
    const lo = ent.toLowerCase();
    if (lo === "amp") return "&";
    if (lo === "lt") return "<";
    if (lo === "gt") return ">";
    if (lo === "quot") return '"';
    if (lo === "apos") return "'";
    if (lo === "nbsp") return "\u00a0";
    if (lo.startsWith("#x")) {
      const cp = parseInt(lo.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (lo.startsWith("#")) {
      const cp = parseInt(lo.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

function parseAttributes(attrStr) {
  const attrs = [];
  const attrMap = new Map();
  const re = /([A-Za-z_:][\w:.\-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    const name = m[1];
    const rawVal = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ""));
    const value = decodeEntities(rawVal);
    attrs.push({ name, value });
    attrMap.set(name, value);
    attrMap.set(name.toLowerCase(), value);
  }
  return { attrs, attrMap };
}

function createClassList(el) {
  const getSet = () => new Set(String(el._className || "").split(/\s+/).filter(Boolean));
  const sync = (set) => {
    el._className = Array.from(set).join(" ");
    if (el._className) el._attrMap.set("class", el._className);
    else el._attrMap.delete("class");
  };
  return {
    add(...cs) { const s = getSet(); cs.forEach(c => { if (c) s.add(c); }); sync(s); },
    remove(...cs) { const s = getSet(); cs.forEach(c => s.delete(c)); sync(s); },
    toggle(c, force) {
      const s = getSet();
      const has = s.has(c);
      const next = force === true ? true : (force === false ? false : !has);
      if (next) s.add(c); else s.delete(c);
      sync(s);
      return next;
    },
    contains(c) { return getSet().has(c); }
  };
}

function parseTagSelectorPart(sel) {
  let rest = String(sel || "").trim();
  if (!rest) return null;
  let tag = null;
  let id = null;
  const classes = [];
  const attrChecks = [];

  rest = rest.replace(/\[([A-Za-z0-9_:\-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g, (_, name, v1, v2, v3) => {
    const hasVal = v1 !== undefined || v2 !== undefined || v3 !== undefined;
    const val = v1 !== undefined ? v1 : (v2 !== undefined ? v2 : (v3 !== undefined ? v3 : ""));
    attrChecks.push({ name, hasVal, val });
    return "";
  });
  const idMatch = rest.match(/#([A-Za-z0-9_\-:.]+)/);
  if (idMatch) {
    id = idMatch[1];
    rest = rest.replace(idMatch[0], "");
  }
  rest = rest.replace(/\.([A-Za-z0-9_\-]+)/g, (_, cls) => {
    classes.push(cls);
    return "";
  });
  if (rest && rest !== "*") tag = rest.toLowerCase();

  return (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (tag && el.localName !== tag && el.tagName.toLowerCase() !== tag) return false;
    if (id && el.id !== id) return false;
    for (const cls of classes) {
      if (!el.classList.contains(cls)) return false;
    }
    for (const ac of attrChecks) {
      const av = el.getAttribute(ac.name);
      if (av === null) return false;
      if (ac.hasVal && av !== ac.val) return false;
    }
    return true;
  };
}

function compileSelector(selectorStr) {
  const groups = String(selectorStr || "").split(",").map(s => s.trim()).filter(Boolean);
  const fns = groups.map(grp => {
    const parts = grp.split(/\s+/).filter(Boolean).map(parseTagSelectorPart).filter(Boolean);
    if (!parts.length) return () => false;
    return (el) => {
      if (!parts[parts.length - 1](el)) return false;
      let cur = el.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (cur && cur.nodeType === 1 && !parts[i](cur)) cur = cur.parentNode;
        if (!cur || cur.nodeType !== 1) return false;
        cur = cur.parentNode;
      }
      return true;
    };
  });
  return (el) => fns.some(fn => fn(el));
}

function makeMiniTreeTools(docOwner) {
  const elById = docOwner ? docOwner._elById : new Map();

  function registerSubtreeIds(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.id && elById) elById.set(node.id, node);
    for (const ch of node.childNodes) registerSubtreeIds(ch);
  }

  function unregisterSubtreeIds(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.id && elById && elById.get(node.id) === node) elById.delete(node.id);
    for (const ch of node.childNodes) unregisterSubtreeIds(ch);
  }

  function createTextNode(text) {
    return { nodeType: 3, nodeName: "#text", data: String(text || ""), parentNode: null, childNodes: [] };
  }

  function createElementNode(rawTag, attrsList, attrMap, isHtmlMode) {
    const fullName = String(rawTag || "div");
    const colon = fullName.indexOf(":");
    const localName = (colon >= 0 ? fullName.slice(colon + 1) : fullName).toLowerCase();
    const el = {
      nodeType: 1,
      nodeName: isHtmlMode ? localName.toUpperCase() : fullName,
      tagName: isHtmlMode ? localName.toUpperCase() : fullName,
      localName,
      parentNode: null,
      childNodes: [],
      attributes: attrsList || [],
      _attrMap: attrMap || new Map(),
      _className: (attrMap && attrMap.get("class")) || "",
      _htmlMode: !!isHtmlMode,
      style: {},
      dataset: {},
      _listeners: new Map(),
      value: "",
      checked: false,
      disabled: false,
      readOnly: false,
      _selectValueSet: false,
      get id() { return this._attrMap.get("id") || ""; },
      set id(v) {
        if (this.id && elById && elById.get(this.id) === this) elById.delete(this.id);
        if (v) {
          this._attrMap.set("id", String(v));
          if (elById && isConnectedToBody(this)) elById.set(String(v), this);
        } else {
          this._attrMap.delete("id");
        }
      },
      get textContent() {
        let out = "";
        for (const ch of this.childNodes) {
          if (ch.nodeType === 3) out += ch.data;
          else if (ch.nodeType === 1) out += ch.textContent;
        }
        return out;
      },
      set textContent(v) {
        for (const ch of this.childNodes) unregisterSubtreeIds(ch);
        this.childNodes = [];
        if (v !== null && v !== undefined && String(v) !== "") {
          const tn = createTextNode(String(v));
          tn.parentNode = this;
          this.childNodes.push(tn);
        }
      },
      get innerHTML() {
        return serializeChildren(this);
      },
      set innerHTML(htmlStr) {
        for (const ch of this.childNodes) unregisterSubtreeIds(ch);
        this.childNodes = [];
        const parsed = parseMarkup(String(htmlStr || ""), true, docOwner);
        for (const ch of parsed.childNodes) {
          ch.parentNode = this;
          this.childNodes.push(ch);
          if (isConnectedToBody(this)) registerSubtreeIds(ch);
        }
        syncSelectValues(this);
      },
      get options() {
        if (this.localName !== "select") return [];
        return this.querySelectorAll("option");
      },
      getAttribute(name) {
        if (this._attrMap.has(name)) return this._attrMap.get(name);
        const lo = String(name || "").toLowerCase();
        if (this._attrMap.has(lo)) return this._attrMap.get(lo);
        return null;
      },
      getAttributeNS(_ns, local) {
        for (const a of this.attributes) {
          const idx = a.name.indexOf(":");
          const ln = idx >= 0 ? a.name.slice(idx + 1) : a.name;
          if (ln === local || ln.toLowerCase() === String(local || "").toLowerCase()) return a.value;
        }
        return this.getAttribute(local);
      },
      setAttribute(name, val) {
        const s = String(val);
        this._attrMap.set(name, s);
        this._attrMap.set(name.toLowerCase(), s);
        const existing = this.attributes.find(a => a.name === name);
        if (existing) existing.value = s;
        else this.attributes.push({ name, value: s });
        if (name === "class") this._className = s;
        if (name.startsWith("data-")) {
          const dk = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[dk] = s;
        }
        if (name === "id" && elById && isConnectedToBody(this)) elById.set(s, this);
      },
      removeAttribute(name) {
        this._attrMap.delete(name);
        this._attrMap.delete(name.toLowerCase());
        this.attributes = this.attributes.filter(a => a.name !== name);
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        if (isConnectedToBody(this)) registerSubtreeIds(child);
        return child;
      },
      removeChild(child) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
          unregisterSubtreeIds(child);
        }
        return child;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      getElementsByTagName(tagName) {
        const target = String(tagName || "");
        const targetLow = target.toLowerCase();
        const out = [];
        const walk = (node) => {
          for (const ch of node.childNodes) {
            if (ch.nodeType === 1) {
              if (target === "*" || ch.tagName === target || (ch._htmlMode && ch.localName === targetLow)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      getElementsByTagNameNS(_ns, local) {
        const targetLow = String(local || "").toLowerCase();
        const out = [];
        const walk = (node) => {
          for (const ch of node.childNodes) {
            if (ch.nodeType === 1) {
              if (local === "*" || ch.localName === targetLow) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      querySelectorAll(sel) {
        const matcher = compileSelector(sel);
        const out = [];
        const walk = (node) => {
          for (const ch of node.childNodes) {
            if (ch.nodeType === 1) {
              if (matcher(ch)) out.push(ch);
              walk(ch);
            }
          }
        };
        walk(this);
        return out;
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      closest(sel) {
        const matcher = compileSelector(sel);
        let cur = this;
        while (cur && cur.nodeType === 1) {
          if (matcher(cur)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(ev, fn) {
        if (!this._listeners.has(ev)) this._listeners.set(ev, []);
        this._listeners.get(ev).push(fn);
      },
      removeEventListener(ev, fn) {
        const arr = this._listeners.get(ev);
        if (arr) this._listeners.set(ev, arr.filter(f => f !== fn));
      },
      focus() {},
      blur() {},
      select() {},
      scrollIntoView() {},
      click() {
        if (docOwner && Array.isArray(docOwner._clickedElements)) {
          docOwner._clickedElements.push({ tag: this.localName, href: this.href || this.getAttribute("href") || "", download: this.download || this.getAttribute("download") || "" });
        }
      }
    };
    el.classList = createClassList(el);
    if (attrsList) {
      for (const a of attrsList) {
        if (a.name.startsWith("data-")) {
          const dk = a.name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[dk] = a.value;
        }
      }
      if (attrMap.has("value")) el.value = attrMap.get("value");
      if (attrMap.has("checked")) el.checked = true;
      if (attrMap.has("disabled")) el.disabled = true;
      if (attrMap.has("readonly")) el.readOnly = true;
    }
    return el;
  }

  function isConnectedToBody(node) {
    if (!docOwner || !docOwner.body) return false;
    let cur = node;
    while (cur) {
      if (cur === docOwner.body || cur === docOwner._rootContainer) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  function syncSelectValues(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.localName === "select") {
      const opts = root.getElementsByTagName("option");
      const selOpt = opts.find(o => o._attrMap.has("selected")) || opts[0];
      if (selOpt) {
        const val = selOpt._attrMap.has("value") ? selOpt._attrMap.get("value") : selOpt.textContent.trim();
        root.value = val;
      }
    }
    for (const ch of root.childNodes) {
      if (ch.nodeType === 1) syncSelectValues(ch);
    }
  }

  function serializeChildren(node) {
    const escAttr = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const escTxt = (v) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return node.childNodes.map(ch => {
      if (ch.nodeType === 3) return escTxt(ch.data);
      if (ch.nodeType !== 1) return "";
      const tag = ch.localName;
      const attrs = ch.attributes.map(a => ` ${a.name}="${escAttr(a.value)}"`).join("");
      if (HTML_VOID_TAGS.has(tag)) return `<${tag}${attrs}>`;
      return `<${tag}${attrs}>${serializeChildren(ch)}</${tag}>`;
    }).join("");
  }

  function parseMarkup(src, isHtmlMode, ownerDoc) {
    const root = createElementNode("#root", [], new Map(), isHtmlMode);
    if (ownerDoc && !ownerDoc._rootContainer) ownerDoc._rootContainer = root;
    const stack = [root];
    const s = String(src || "");
    let i = 0;
    while (i < s.length) {
      const lt = s.indexOf("<", i);
      if (lt < 0) {
        const tail = s.slice(i);
        if (tail) {
          const tn = createTextNode(decodeEntities(tail));
          tn.parentNode = stack[stack.length - 1];
          stack[stack.length - 1].childNodes.push(tn);
        }
        break;
      }
      if (lt > i) {
        const txt = s.slice(i, lt);
        const tn = createTextNode(decodeEntities(txt));
        tn.parentNode = stack[stack.length - 1];
        stack[stack.length - 1].childNodes.push(tn);
      }
      if (s.startsWith("<!--", lt)) {
        const end = s.indexOf("-->", lt + 4);
        i = end < 0 ? s.length : end + 3;
        continue;
      }
      if (s.startsWith("<![CDATA[", lt)) {
        const end = s.indexOf("]]>", lt + 9);
        const cdata = end < 0 ? s.slice(lt + 9) : s.slice(lt + 9, end);
        const tn = createTextNode(cdata);
        tn.parentNode = stack[stack.length - 1];
        stack[stack.length - 1].childNodes.push(tn);
        i = end < 0 ? s.length : end + 3;
        continue;
      }
      if (s.startsWith("<?", lt)) {
        const end = s.indexOf("?>", lt + 2);
        i = end < 0 ? s.length : end + 2;
        continue;
      }
      if (s.startsWith("<!", lt)) {
        const end = s.indexOf(">", lt + 2);
        i = end < 0 ? s.length : end + 1;
        continue;
      }

      // Find closing '>' respecting quotes
      let j = lt + 1;
      let q = "";
      while (j < s.length) {
        const ch = s[j];
        if (q) {
          if (ch === q) q = "";
        } else {
          if (ch === '"' || ch === "'") q = ch;
          else if (ch === ">") break;
        }
        j++;
      }
      if (j >= s.length) break;
      const inside = s.slice(lt + 1, j).trim();
      i = j + 1;
      if (!inside) continue;

      if (inside.startsWith("/")) {
        const closeTag = inside.slice(1).trim();
        const closeLow = (closeTag.includes(":") ? closeTag.split(":")[1] : closeTag).toLowerCase();
        for (let k = stack.length - 1; k >= 1; k--) {
          const match = isHtmlMode
            ? stack[k].localName === closeLow
            : (stack[k].tagName === closeTag || stack[k].localName === closeLow);
          if (match) {
            stack.length = k;
            break;
          }
        }
        continue;
      }

      const selfClose = inside.endsWith("/");
      const bodyStr = selfClose ? inside.slice(0, -1).trim() : inside;
      const sp = bodyStr.search(/\s/);
      const rawTag = sp < 0 ? bodyStr : bodyStr.slice(0, sp);
      const attrPart = sp < 0 ? "" : bodyStr.slice(sp + 1);
      const { attrs, attrMap } = parseAttributes(attrPart);
      const el = createElementNode(rawTag, attrs, attrMap, isHtmlMode);
      const parent = stack[stack.length - 1];
      el.parentNode = parent;
      parent.childNodes.push(el);
      if (isHtmlMode && el.localName === "script") {
        const endScript = s.toLowerCase().indexOf("</script>", i);
        if (endScript >= 0) {
          const code = s.slice(i, endScript);
          if (code) {
            const tn = createTextNode(code);
            tn.parentNode = el;
            el.childNodes.push(tn);
          }
          i = endScript + 9;
        }
        continue;
      }
      if (!selfClose && !(isHtmlMode && HTML_VOID_TAGS.has(el.localName))) {
        stack.push(el);
      }
    }
    return root;
  }

  return { createElementNode, parseMarkup, registerSubtreeIds, syncSelectValues };
}

class MiniDOMParser {
  parseFromString(str, mimeType) {
    const isHtml = /html/i.test(String(mimeType || ""));
    const raw = String(str || "");
    if (!isHtml && /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(raw)) {
      const tools = makeMiniTreeTools(null);
      const errDoc = tools.createElementNode("#document", [], new Map(), false);
      const pe = tools.createElementNode("parsererror", [], new Map(), false);
      pe.textContent = "Invalid XML 1.0 character";
      errDoc.appendChild(pe);
      errDoc.documentElement = pe;
      return errDoc;
    }
    const tools = makeMiniTreeTools(null);
    const parsed = tools.parseMarkup(raw, isHtml, null);
    const doc = tools.createElementNode("#document", [], new Map(), isHtml);
    doc.childNodes = parsed.childNodes;
    doc.childNodes.forEach(c => { c.parentNode = doc; });
    doc.documentElement = doc.childNodes.find(c => c.nodeType === 1) || null;
    return doc;
  }
}

function createStorageMock() {
  const m = new Map();
  return {
    getItem(k) { return m.has(String(k)) ? m.get(String(k)) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); },
    key(i) { return Array.from(m.keys())[i] || null; },
    get length() { return m.size; }
  };
}

function loadM1Sandbox() {
  const swTpl = fs.readFileSync(path.join(ROOT, "src/sw.template.js"), "utf8");
  let combined = loadMainScriptSource()
    .replace("@@SW_TEMPLATE_JSON@@", JSON.stringify(swTpl))
    .replace(/\(async function (?:init|bootApp)\(\)\s*\{[\s\S]*?\}\)\(\);\s*$/, "");

  const elById = new Map();
  const docOwner = {
    readyState: "complete",
    _elById: elById,
    _clickedElements: [],
    activeElement: null,
    _listeners: new Map()
  };
  const tools = makeMiniTreeTools(docOwner);
  const bodyEl = tools.createElementNode("body", [], new Map(), true);
  const htmlEl = tools.createElementNode("html", [], new Map(), true);
  const headEl = tools.createElementNode("head", [], new Map(), true);
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);
  docOwner._rootContainer = htmlEl;
  docOwner.documentElement = htmlEl;
  docOwner.head = headEl;
  docOwner.body = bodyEl;

  // Seed live DOM tree from src/html/body.html
  const bodyHtml = fs.readFileSync(path.join(ROOT, "src/html/body.html"), "utf8");
  bodyEl.innerHTML = bodyHtml;

  docOwner.getElementById = (id) => elById.get(String(id || "")) || null;
  docOwner.querySelector = (sel) => bodyEl.querySelector(sel);
  docOwner.querySelectorAll = (sel) => bodyEl.querySelectorAll(sel);
  docOwner.createElement = (tag) => tools.createElementNode(tag, [], new Map(), true);
  docOwner.addEventListener = () => {};
  docOwner.removeEventListener = () => {};
  docOwner.dispatchEvent = () => {};

  const objectUrls = new Map();
  let urlSeq = 1;
  class SandboxURL extends URL {
    static createObjectURL(blob) {
      const u = `blob:hni23-test/${urlSeq++}`;
      objectUrls.set(u, blob);
      return u;
    }
    static revokeObjectURL(u) {
      objectUrls.delete(String(u));
    }
  }

  const ls = createStorageMock();
  const ss = createStorageMock();
  const alertHistory = [];
  const toastHistory = [];

  const sandbox = {
    console,
    Math,
    Date,
    JSON,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Set,
    Map,
    Promise,
    Uint8Array,
    Uint32Array,
    DataView,
    ArrayBuffer,
    Blob,
    File,
    Response,
    DecompressionStream,
    TextEncoder,
    TextDecoder,
    DOMParser: MiniDOMParser,
    URL: SandboxURL,
    encodeURIComponent,
    decodeURIComponent,
    escape,
    unescape,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    crypto: crypto.webcrypto,
    setTimeout: (fn, ms, ...args) => {
      const t = globalThis.setTimeout(fn, ms, ...args);
      if (t && typeof t.unref === "function") t.unref();
      return t;
    },
    clearTimeout: (id) => globalThis.clearTimeout(id),
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { if (typeof fn === "function") fn(); return 0; },
    navigator: { onLine: true, userAgent: "node-m1-test" },
    location: { protocol: "https:", origin: "https://example.test", pathname: "/", href: "https://example.test/" },
    scrollX: 0,
    scrollY: 0,
    scrollTo: () => {},
    localStorage: ls,
    sessionStorage: ss,
    alert: (msg) => { alertHistory.push(String(msg == null ? "" : msg)); },
    confirm: () => true,
    prompt: () => null,
    document: docOwner,
    addEventListener() {},
    removeEventListener() {},
    __objectUrls: objectUrls,
    __alertHistory: alertHistory,
    __toastHistory: toastHistory
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  // V19.3: ghim đồng hồ sandbox lúc 12:00 giờ VN (05:00 UTC) của ngày VN hôm nay, chạy tiếp theo thời gian thật.
  // Trước đây unit test chạy theo giờ thật nên hỏng từ 23h tới 24h giờ VN (V19.0: NV tự khóa sổ ngày hôm nay lúc 23h).
  vm.runInContext(`(() => {
    const RealDate = Date, start = RealDate.now(), n = new RealDate(start + 7 * 3600000);
    const base = RealDate.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), 5, 0, 0);
    class PinnedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(base + (RealDate.now() - start)); else super(...a); }
      static now() { return base + (RealDate.now() - start); }
    }
    globalThis.Date = PinnedDate;
  })()`, sandbox);
  vm.runInContext(combined, sandbox, { filename: "hni23-m1-bundle.js" });

  sandbox.__saveDBCalls = [];
  sandbox.__renderAppCount = 0;

  vm.runInContext(`
    var __origSaveDB = saveDB;
    var __origRenderApp = renderApp;
    saveDB = function(dirtyHint) {
      __saveDBCalls.push(dirtyHint);
      return __origSaveDB(dirtyHint);
    };
    renderApp = function() {
      __renderAppCount++;
      try { return __origRenderApp(); } catch (e) {}
    };
    showQuickToast = function(msg) {
      __toastHistory.push(String(msg == null ? "" : msg));
    };
    alert = function(msg) {
      __alertHistory.push(String(msg == null ? "" : msg));
    };
    uiAlert = function(msg) {
      __alertHistory.push(String(msg == null ? "" : msg));
      return Promise.resolve();
    };
    window.alert = alert;
    window.uiAlert = uiAlert;
    window.showQuickToast = showQuickToast;
  `, sandbox);

  return sandbox;
}

function resetSandboxDayEnv(sb, opts = {}) {
  const year = opts.year || 2026;
  const month = opts.month || 12;
  const day = opts.day || 1;
  sb.__resetOpts = { year, month, day };
  vm.runInContext(`{
    currentYear = __resetOpts.year;
    currentMonth = __resetOpts.month;
    currentTab = "day-" + __resetOpts.day;
    db = {};
    localStorage.clear();
    sessionStorage.clear();
    undoHistoryStack = [];
    redoHistoryStack = [];
    cloudUser = null;
    cloudServerRole = null;
    cloudStaffPinnedSlot = null;
    cloudServerTimeOffsetMs = 0;
    managerPreviewStaffMode = false;
    managerActAsStaffSlot = -1;
    staffSelfEditCtx.erpCode = "";
    reportUnlockTagMem = "";
    pendingImportState = null;
    pendingManagerReconcileState = null;
    activeBccsCcqDay = null;
    activeCardDetailCtx = null;
    activeCkDvDetailDay = null;
    cardPickCtx = null;
    smartMultiImportRunning = false;
    reportUploadRunning = false;
    sharedPullRunning = false;
    lastUploadCommitOutcome = "none";
    monthSearchCorpusCache = null;
    matchStaffPrepCache.clear();
    __saveDBCalls.length = 0;
    __alertHistory.length = 0;
    __toastHistory.length = 0;
    __renderAppCount = 0;
  }`, sb);
  delete sb.__resetOpts;
  sb.__objectUrls.clear();
  sb.document._clickedElements.length = 0;
  sb.document.querySelectorAll(".modal-backdrop").forEach(el => el.classList.remove("open"));
  const m = sb.ensureMonth();
  if (opts.useRealStaff !== false) {
    const staffCfg = [
      { name: "Phương", fullName: "Đinh Thanh Phương", erpCode: "842100", bccs: "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương" },
      { name: "Toán", fullName: "Lê Ngọc Toán", erpCode: "700102", bccs: "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán" },
      { name: "Trang", fullName: "Nguyễn Thu Trang", erpCode: "700101", bccs: "2200240005 | TRANGNV903_HNI_NVBH_DLXNK - Nguyễn Thu Trang" },
      { name: "Dũng", fullName: "Chu Việt Dũng", erpCode: "700104", bccs: "2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng" },
      { name: "Đức Anh", fullName: "Nguyễn Đức Anh", erpCode: "700103", bccs: "2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh" }
    ];
    staffCfg.forEach((cfg, idx) => {
      m.staff[idx] = { ...cfg, erpHashes: sb.buildStaffErpHashes(cfg.erpCode) };
    });
  }
  vm.runInContext(`{ __saveDBCalls.length = 0; __alertHistory.length = 0; __toastHistory.length = 0; __renderAppCount = 0; }`, sb);
  return m;
}

// ==================== SELF-CONTAINED XLSX ZIP BUILDER ====================

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBuffer(entries, compress = true) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameB = enc.encode(name);
    const raw = typeof content === "string" ? enc.encode(content) : new Uint8Array(content);
    const crc = crc32(raw);
    const method = compress ? 8 : 0;
    const comp = compress ? new Uint8Array(zlib.deflateRawSync(raw)) : raw;

    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, method, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, comp.length, true);
    lh.setUint32(22, raw.length, true);
    lh.setUint16(26, nameB.length, true);
    chunks.push(Buffer.from(lh.buffer), Buffer.from(nameB), Buffer.from(comp));

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, method, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, comp.length, true);
    ch.setUint32(24, raw.length, true);
    ch.setUint16(28, nameB.length, true);
    ch.setUint32(42, offset, true);
    central.push(Buffer.from(ch.buffer), Buffer.from(nameB));

    offset += 30 + nameB.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdBuf.length, true);
  end.setUint32(16, offset, true);

  const full = Buffer.concat([...chunks, cdBuf, Buffer.from(end.buffer)]);
  return full.buffer.slice(full.byteOffset, full.byteOffset + full.byteLength);
}

function xmlEscape(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function colIndexToLetter(idx) {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function buildTestXlsxBuffer(spec) {
  const compress = spec.compress !== false;
  const ss = [];
  const ssIdx = new Map();
  if (Array.isArray(spec.sharedStrings)) {
    spec.sharedStrings.forEach(entry => {
      if (typeof entry === "string") {
        ssIdx.set(entry, ss.length);
        ss.push({ t: entry });
      } else {
        ss.push(entry);
      }
    });
  }
  const addShared = (str) => {
    const s = String(str);
    if (!ssIdx.has(s)) {
      ssIdx.set(s, ss.length);
      ss.push({ t: s });
    }
    return ssIdx.get(s);
  };

  const sheets = (spec.sheets || []).map((sh, i) => ({
    name: sh.name || `Sheet${i + 1}`,
    sheetId: sh.sheetId || (i + 1),
    rId: sh.rId || `rId${i + 10}`,
    path: sh.path || `worksheets/sheet${i + 1}.xml`,
    state: sh.state || "",
    rows: sh.rows || [],
    useNsPrefix: !!sh.useNsPrefix,
    omitFromWorkbook: !!sh.omitFromWorkbook
  }));

  const sheetXmlFiles = sheets.map(sh => {
    const pfx = sh.useNsPrefix ? "x:" : "";
    const nsDecl = sh.useNsPrefix
      ? `xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`
      : `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`;
    const rowsXml = sh.rows.map((rowObj, rIdx) => {
      const rNum = rowObj.r || (rIdx + 1);
      const cells = Array.isArray(rowObj.cells)
        ? rowObj.cells
        : (Array.isArray(rowObj) ? rowObj.map((v, ci) => ({ ref: `${colIndexToLetter(ci)}${rNum}`, t: typeof v === "number" ? undefined : "s", v })) : []);
      const cellsXml = cells.map(c => {
        if (c === null || c === undefined) return "";
        const attrs = [];
        if (c.ref) attrs.push(`r="${xmlEscape(c.ref)}"`);
        if (c.s !== undefined && c.s !== null) attrs.push(`s="${c.s}"`);
        if (c.t === "inlineStr") {
          attrs.push(`t="inlineStr"`);
          const rph = c.rPh ? `<${pfx}rPh sb="0" eb="1"><${pfx}t>${xmlEscape(c.rPh)}</${pfx}t></${pfx}rPh>` : "";
          const txt = c.inlineStr !== undefined ? c.inlineStr : c.v;
          return `<${pfx}c ${attrs.join(" ")}><${pfx}is>${rph}<${pfx}t xml:space="preserve">${xmlEscape(txt)}</${pfx}t></${pfx}is></${pfx}c>`;
        }
        if (c.t === "s") {
          attrs.push(`t="s"`);
          const idx = typeof c.v === "number" && Array.isArray(spec.sharedStrings) ? c.v : addShared(c.v);
          return `<${pfx}c ${attrs.join(" ")}><${pfx}v>${idx}</${pfx}v></${pfx}c>`;
        }
        if (c.t) attrs.push(`t="${xmlEscape(c.t)}"`);
        const fTag = c.f ? `<${pfx}f>${xmlEscape(c.f)}</${pfx}f>` : "";
        const vTag = (c.v !== undefined && c.v !== null && c.v !== "") ? `<${pfx}v>${xmlEscape(c.v)}</${pfx}v>` : "";
        return `<${pfx}c ${attrs.join(" ")}>${fTag}${vTag}</${pfx}c>`;
      }).join("");
      return `<${pfx}row r="${rNum}">${cellsXml}</${pfx}row>`;
    }).join("");
    const fullPath = sh.path.startsWith("xl/") ? sh.path : `xl/${sh.path}`;
    return [fullPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${pfx}worksheet ${nsDecl}><${pfx}sheetData>${rowsXml}</${pfx}sheetData></${pfx}worksheet>`];
  });

  const numFmts = spec.numFmts || [];
  const cellXfs = spec.cellXfs || [0];
  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + (numFmts.length ? `<numFmts count="${numFmts.length}">${numFmts.map(nf => `<numFmt numFmtId="${nf.id}" formatCode="${xmlEscape(nf.code)}"/>`).join("")}</numFmts>` : "")
    + `<cellXfs count="${cellXfs.length}">${cellXfs.map(nid => `<xf numFmtId="${nid}"/>`).join("")}</cellXfs></styleSheet>`;

  const normZipPath = (p, def) => {
    if (!p) return def;
    const clean = String(p).replace(/^\/+/, "");
    return clean.startsWith("xl/") ? clean : `xl/${clean}`;
  };
  const stylesZipPath = normZipPath(spec.stylesPath, "xl/styles.xml");
  const stylesRelTarget = spec.stylesRelTarget || (spec.stylesPath
    ? (String(spec.stylesPath).startsWith("/") ? spec.stylesPath : (String(spec.stylesPath).startsWith("xl/") ? "/" + spec.stylesPath : spec.stylesPath))
    : "styles.xml");
  const ssZipPath = normZipPath(spec.sharedStringsPath, "xl/sharedStrings.xml");
  const ssRelTarget = spec.sharedStringsRelTarget || (spec.sharedStringsPath
    ? (String(spec.sharedStringsPath).startsWith("/") ? spec.sharedStringsPath : (String(spec.sharedStringsPath).startsWith("xl/") ? "/" + spec.sharedStringsPath : spec.sharedStringsPath))
    : "sharedStrings.xml");

  const entries = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    [stylesZipPath, stylesXml]
  ];

  if (spec.includeWorkbook !== false) {
    const wbPr = spec.date1904 ? `<workbookPr date1904="1"/>` : `<workbookPr date1904="false"/>`;
    const wbSheets = sheets.filter(s => !s.omitFromWorkbook);
    const sheetsXml = wbSheets.map(s => `<sheet name="${xmlEscape(s.name)}" sheetId="${s.sheetId}"${s.state ? ` state="${s.state}"` : ""} r:id="${s.rId}"/>`).join("");
    entries.push(["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${wbPr}<sheets>${sheetsXml}</sheets></workbook>`]);
    const relItems = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="${xmlEscape(stylesRelTarget)}"/>`,
      `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="${xmlEscape(ssRelTarget)}"/>`,
      ...sheets.map(s => {
        const tgt = s.path.startsWith("xl/") ? "/" + s.path : s.path;
        return `<Relationship Id="${s.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${xmlEscape(tgt)}"/>`;
      })
    ];
    entries.push(["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relItems.join("")}</Relationships>`]);
  }

  if (spec.includeSharedStrings !== false) {
    const siXml = ss.map(entry => {
      const rph = entry.rPh ? `<rPh sb="0" eb="1"><t>${xmlEscape(entry.rPh)}</t></rPh>` : "";
      return `<si><t xml:space="preserve">${xmlEscape(entry.t)}</t>${rph}</si>`;
    }).join("");
    entries.push([ssZipPath, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${ss.length}" uniqueCount="${ss.length}">${siXml}</sst>`]);
  }

  entries.push(...sheetXmlFiles);
  return buildZipBuffer(entries, compress);
}

function matrixToRows(matrix, rowOpts = {}) {
  return matrix.map((arr, rIdx) => {
    const r = (rowOpts.startRow || 1) + rIdx;
    const cells = arr.map((val, cIdx) => {
      if (val === null || val === undefined || val === "") return null;
      const ref = `${colIndexToLetter(cIdx)}${r}`;
      if (typeof val === "object" && !Array.isArray(val)) return { ref, ...val };
      if (typeof val === "number") return { ref, v: val };
      return { ref, t: "s", v: String(val) };
    }).filter(Boolean);
    return { r, cells };
  });
}

// ==================== 5 REALISTIC SYNTHETIC WORKBOOKS ====================

function buildSyntheticCkDvXlsx(opts = {}) {
  const txDate = opts.txDate || "01/12/2026";
  const fromStr = opts.fromDate || `${txDate} 00:00`;
  const toStr = opts.toDate || `${txDate} 23:59`;
  const rows = [
    ["BÁO CÁO CHI TIẾT SỐ DƯ TÀI KHOẢN NGÂN HÀNG CỦA SIÊU THỊ"],
    [`Từ ngày: ${fromStr}    Đến ngày: ${toStr}`],
    ["Ngày giao dịch", "Ngày tiền về TK", "Số dư đầu", "Ghi nợ", "Ghi có", "Số dư cuối", "Tài khoản đối ứng", "Bút toán", "Mô tả"],
    [`${txDate} 08:59`, `${txDate} 00:00`, "16,039,501", "0", "4,789,000", "20,828,501", "", "TT26553551237204", "3301351201 HNI23"],
    [`${txDate} 09:30`, `${txDate} 00:00`, "20,828,501", "0", "2,500,000", "23,328,501", "8151185191557", "FT26335999000111", "NOP TIEN CRM"],
    [`${txDate} 09:45`, `${txDate} 00:00`, "23,328,501", "0", "1,200,000", "24,528,501", "", "", "Nop tien mat tai quay"],
    [`${txDate} 10:10`, `${txDate} 00:00`, "24,528,501", "7,000,000", "0", "17,528,501", "0051561382365", "FT26052969504584", "VCMDUYETCONGNO"],
    [`${txDate} 12:12`, `${txDate} 00:00`, "17,528,501", "0", "35,000", "17,563,501", "13681934252223", "FT26251232431033", "VIETTEL COMMERCE FT1"],
    [`${txDate} 12:14`, `${txDate} 00:00`, "17,563,501", "0", "264,000", "17,827,501", "102006529296", "FT26195088334704", "QR VIETTEL COMMERCE"],
    [`${txDate} 21:21`, `${txDate} 00:00`, "17,827,501", "0", "550,000", "18,377,501", "2111967533", "FT26851753513234", "VIETTEL COMMERCE ACSP"],
    [`${txDate} 22:00`, `${txDate} 00:00`, "18,377,501", "1,000,000", "0", "17,377,501", "9994521864543", "FT26342284345515", "CHI CHUYEN KHOAN"],
    ["TỔNG CỘNG:", "", "16,039,501", "8,000,000", "9,338,000", "17,377,501"],
    ["", "Số dư cuối kỳ", "", "", "17,377,501"]
  ];
  if (opts.extraTx) {
    rows.splice(rows.length - 2, 0, opts.extraTx);
  }
  return buildTestXlsxBuffer({
    sheets: [{ name: "CK_DV", rows: matrixToRows(rows) }]
  });
}

function buildSyntheticCardXlsx(opts = {}) {
  const longSt = "HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội";
  const rows = [
    ["Công ty TNHH MTV Tổng công ty TM và XNK Viettel", "", "", "", "", "", "", "", "", "Ngày in báo cáo: 06/12/2026"],
    ["BÁO CÁO THANH TOÁN THẺ"],
    ["NGÀY", "MÃ PHIẾU", "SIÊU THỊ", "THU NGÂN", "KHÁCH HÀNG", "HĐ CÀ THẺ", "LOẠI THẺ", "TIỀN THU", "", "TIỀN CHI", ""],
    ["", "", "", "", "", "", "", "SỐ TIỀN", "PHÍ THẺ", "SỐ TIỀN", "PHÍ THẺ"],
    [{ v: 46357, s: 1 }, "330135CM2612093959", longSt, "700101-Nguyễn Thu Trang", "Khách hàng không cung cấp thông tin", "2612011244HNI23MB006397", "MB QR Code", { v: "4.049E7" }, 0, 0, 0],
    [{ v: 46357, s: 1 }, "330135CM2612093972", longSt, "700102-Lê Ngọc Toán", "VŨ QUANG BÁCH", "FT26266195943713", "MB QR Code", 390000, 0, 0, 0],
    [{ v: 46357, s: 1 }, "330135CM2612093975", longSt, "700102-Lê Ngọc Toán", "VŨ QUANG BÁCH", "FT26266195943713", "MB QR Code", 390000, 0, 0, 0],
    [{ v: 46357, s: 1 }, "330135CM2612093961", longSt, "700101-Nguyễn Thu Trang", "Chị Tuyết", "HNI23W84191201132134HFS", "VNPay", { v: "1.0E7" }, 0, 0, 0],
    [{ v: 46357, s: 1 }, "330135CM2612093966", longSt, "700104-Chu Việt Dũng", "Lê Đỗ Hoàn Vũ", "PAYOOHNI232612010910388", "Payoo", 1390000, 0, 0, 0],
    [{ v: 46357, s: 1 }, "330135CM2612093999", longSt, "700103-Nguyễn Đức Anh", "Khách trả hàng", "HNI23R999", "MB QR Code", 0, 0, 200000, 0]
  ];
  if (opts.includeUnknown) {
    rows.push([{ v: 46357, s: 1 }, "330135CM2612094010", longSt, "654321-Phạm Văn Minh", "Khách lạ", "FT_MINH_1", "Payoo", 500000, 0, 0, 0]);
  }
  const totalNet = 40490000 + 390000 + 390000 + 10000000 + 1390000 - 200000 + (opts.includeUnknown ? 500000 : 0);
  rows.push(["Tổng cộng", "", "", "", "", "", "", totalNet, 0, 0, 0]);
  rows.push(["Tồn tiền cuối kỳ", "", "", "", "", "", "", totalNet + 1000000, "", "", ""]);
  return buildTestXlsxBuffer({
    numFmts: [{ id: 165, code: "[$-1010409]dd/MM/yyyy" }, { id: 166, code: '""#,##0' }],
    cellXfs: [0, 165, 166],
    sheets: [{ name: "Sheet0", rows: matrixToRows(rows) }]
  });
}

function buildSyntheticBccs2Xlsx(opts = {}) {
  const fromD = opts.fromDate || "01/12/2026";
  const toD = opts.toDate || "01/12/2026";
  const smeAmt = opts.smeAmt || 0;
  const nullAmt = opts.nullSectionAmt || 0;
  const ccqAmt = opts.ccqAmt !== undefined ? opts.ccqAmt : 55000;

  const mkRow = (tt, code, name, qty, price, amt) => {
    const r = Array(20).fill("");
    r[0] = tt; r[1] = code; r[2] = name; r[4] = qty; r[5] = price; r[6] = qty; r[7] = price; r[8] = amt; r[9] = 0; r[10] = amt; r[19] = "BCCS2";
    return r;
  };

  const rows = [
    ["BÁO CÁO DOANH THU THEO LOẠI HÀNG"],
    ["Từ ngày", fromD],
    ["Đến ngày", toD],
    ["in: 06/12/2026 10:01"],
    ["TT", "Mã hàng", "Mặt hàng", "Mặt hàng hạch toán", "Số lượng hạch toán", "Đơn giá hạch toán", "Số lượng", "Đơn giá", "Tổng tiền", "Chiết khấu", "Tiền có VAT", "Tiền chưa VAT", "VAT", "Vụ việc tài chính", "Chương trình bán hàng", "Đơn giá kế hoạch", "Giá vốn", "Loại doanh thu", "Phân loại doanh thu", "Hệ thống"]
  ];

  if (opts.summaryOnly) {
    rows.push(mkRow("CTV/ĐL làm dịch vụ", "", "", 5, "", 350000));
    rows.push(mkRow("Làm dịch vụ tại CHTT", "", "", 5, "", 350000));
    rows.push(mkRow("1", "DS_DD", "Đổi sim", 5, 10000, 50000));
    rows.push(mkRow("2", "HMXNK_TT", "Hòa mạng mới", 4, 75000, 300000));
    if (!opts.omitBank) {
      rows.push(mkRow("Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy", "", "", 500000, "", 500000));
      rows.push(mkRow("3", "BP_A_400000", "Nạp tiền\u00a0", 500000, 1, 500000));
    }
    rows.push(mkRow("TỔNG CỘNG", "", "", 500005, "", opts.omitBank ? 350000 : 850000));
    return buildTestXlsxBuffer({ sheets: [{ name: "Sheet0", rows: matrixToRows(rows) }] });
  }

  // Staff 1: Đức Anh (slot 4) — CTV/ĐL + sibling Dịch vụ SME
  if (!opts.onlySlot) {
    rows.push(mkRow("2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh", "", "", 11, "", 165000 + smeAmt));
    rows.push(mkRow("CTV/ĐL làm dịch vụ", "", "", 10, "", 165000));
    rows.push(mkRow("Làm dịch vụ tại CHTT", "", "", 6, "", 90000));
    rows.push(mkRow("1", "DS_DD", "Khách hàng yêu cầu do mất, hỏng sim", 4, 10000, 40000));
    rows.push(mkRow("2", "PHI_PV", "Phí phục vụ", 50000, 1, 50000));
    rows.push(mkRow("Sim trắng di động và homephone", "", "", 3, "", 75000));
    rows.push(mkRow("3", "SIMT_Multi_4G", "Sim trắng multi 4G", 3, 25000, 75000));
    rows.push(mkRow("Số Mobile", "", "", 1, "", 0));
    rows.push(mkRow("4", "STB", "Số thường Mobile", 1, 0, 0));
    rows.push(mkRow("Dịch vụ SME", "", "", 1, "", smeAmt));
    rows.push(mkRow("Sản phẩm dịch vụ CNTT", "", "", 1, "", smeAmt));
    rows.push(mkRow("5", "MS_CN_APP", "MS_CN_APP", 1, smeAmt, smeAmt));
  }

  // Staff 2: Dũng (slot 3) — CTV/ĐL + BankPlus + optional CCQ + optional control char / blank qty
  if (!opts.onlySlot || opts.onlySlot === "dung") {
    rows.push(mkRow("2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng", "", "", 4, "", 200000 + (opts.omitBank ? 0 : 1000000)));
    rows.push(mkRow("CTV/ĐL làm dịch vụ", "", "", 4, "", 200000));
    rows.push(mkRow("Làm dịch vụ tại CHTT", "", "", 4, "", 200000));
    rows.push(mkRow("6", "HMXNK_TT", "Hòa mạng gói cước trả trước cho Kênh XNK", 2, 75000, 150000));
    rows.push(mkRow("7", "SIMT_Multi_4G", "Sim trắng multi 4G", 2, 25000, 50000));
    if (opts.withControlCharsAndBlankQty) {
      rows.push(mkRow("8", "CTRL_ITEM", "Dịch vụ\x07 đặc biệt\x00", "", "-", 25000));
      rows.push(mkRow("9", "BAD_AMT", "Mục lỗi tiền", 2, 10000, "N/A"));
    }
    if (!opts.omitBank) {
      rows.push(mkRow("Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy", "", "", 1000000, "", 1000000));
      rows.push(mkRow("Mặt hàng no-serial", "", "", 1000000, "", 1000000));
      rows.push(mkRow("10", "BP_A_400000", "Nạp tiền\u00a0", { v: "1.0E6" }, 1, { v: "1.0E6" }));
    }
    if (ccqAmt > 0) {
      rows.push(mkRow("Chuyển chủ quyền không cấp SIM", "", "", 1, ccqAmt, ccqAmt));
      if (opts.extraCcqAmt) {
        rows.push(mkRow("Chuyển chủ quyền không cấp SIM (Hồ sơ 2)", "", "", 1, opts.extraCcqAmt, opts.extraCcqAmt));
      }
    }
  }

  // Staff 3: Trang (slot 2) right before null - null
  if (!opts.onlySlot) {
    rows.push(mkRow("2200240005 | TRANGNV903_HNI_NVBH_DLXNK - Nguyễn Thu Trang", "", "", 2, "", 50000));
    rows.push(mkRow("CTV/ĐL làm dịch vụ", "", "", 2, "", 50000));
    rows.push(mkRow("Sim trắng di động và homephone", "", "", 2, "", 50000));
    rows.push(mkRow("11", "SIMT_Multi_4G", "Sim trắng multi 4G", 2, 25000, 50000));
  }

  // Null - null section (should NEVER leak into Trang or create unknown staff)
  if (opts.includeNullSection !== false) {
    const nullHdr = opts.sixDigitNullHeader ? "220024 | null - null" : "2200240005 | null - null";
    rows.push(mkRow(nullHdr, "", "", 1, "", nullAmt));
    rows.push(mkRow("CTV/ĐL làm dịch vụ", "", "", 1, "", nullAmt));
    rows.push(mkRow("Làm dịch vụ tại CHTT", "", "", 1, "", nullAmt));
    rows.push(mkRow("12", "DMCM_TT", "Hòa mạng mới thuê bao chuyển mạng trả trước", 1, nullAmt, nullAmt));
  }

  rows.push(mkRow("TỔNG CỘNG", "", "", { v: "1.0E6" }, "", { v: "1.415E6" }));
  return buildTestXlsxBuffer({ sheets: [{ name: "Sheet0", rows: matrixToRows(rows) }] });
}

function buildSyntheticErpProductSummaryXlsx() {
  const rows = [
    ["Công ty TNHH MTV Tổng công ty TM và XNK Viettel", "", "", "Ngày in báo cáo : 06/12/2026 09:58"],
    ["BÁO CÁO TỔNG HỢP BÁN HÀNG"],
    ["Từ ngày", ": 01/12/2026 00:00"],
    ["Đến ngày", ": 01/12/2026 23:57"],
    ["STT", "MÃ SẢN PHẨM", "TÊN SẢN PHẨM", "SL XUẤT", "SL TRẢ", "DOANH THU"],
    [1, "3130913003191", "iPhone 18 Pro Max 256GB", 2, 0, { v: "8.098E7" }],
    [2, "3130913003190", "iPhone 18 Pro Max 512GB", 4, 0, { v: "1.6196E8" }],
    [3, "666629700014", "Nạp tiền", 4255000, 0, 4255000],
    [4, "1668813001725", "AirPods 5", 1, 1, 0],
    ["", "", "Tổng cộng", 4255007, 1, 247195000]
  ];
  return buildTestXlsxBuffer({ sheets: [{ name: "Sheet0", rows: matrixToRows(rows) }] });
}

function buildSyntheticErpPerStaffXlsx(opts = {}) {
  const fromD = opts.fromDate || "01/12/2026";
  const toD = opts.toDate || "01/12/2026";
  const rows = [
    ["BÁO CÁO DOANH SỐ BÁN THEO NHÂN VIÊN"],
    [`Từ ngày: ${fromD}`, `Đến ngày: ${toD}`],
    ["STT", "MÃ NHÂN VIÊN", "HỌ TÊN NHÂN VIÊN", "SL XUẤT", "SL TRẢ", opts.colHeader || "DOANH SỐ BÁN"]
  ];
  if (opts.onlyTrang) {
    rows.push([1, "700101", "Nguyễn Thu Trang", 1, 0, 3500000]);
    rows.push(["", "", "Tổng cộng", 1, 0, 3500000]);
  } else {
    rows.push([1, "700102", "Lê Ngọc Toán", 2, 0, 12000000]);
    rows.push([2, "700101", "Nguyễn Thu Trang", 1, 0, 8000000]);
    rows.push([3, "700101", "Nguyễn Thu Trang", 0, 1, "(500.000)"]);
    rows.push([4, "700104", "Chu Việt Dũng", 1, 0, 0]); // 0đ bị bỏ qua
    if (opts.includeUnknown !== false) {
      rows.push([5, "991234", "Trần Minh Khôi", 1, 0, 2500000]);
    }
    rows.push(["", "", "Tổng cộng", 4, 1, opts.includeUnknown !== false ? 22000000 : 19500000]);
  }
  return buildTestXlsxBuffer({ sheets: [{ name: "Sheet0", rows: matrixToRows(rows) }] });
}

// ==================== TESTS ====================

const sb = loadM1Sandbox();

test("1. parseXlsxToTSV: deflate-raw, rPh, inlineStr, scientific floats, and workbook.xml/numeric sheet ordering", async () => {
  // 1a. workbook.xml orders custom sheet & sheet10.xml before sheet2.xml (skipping hidden sheet)
  const ab1 = buildTestXlsxBuffer({
    compress: true,
    sharedStrings: [{ t: "Tiêu đề", rPh: "TieuDeRuby" }, "4.2302E8"],
    sheets: [
      {
        name: "HiddenSheet",
        sheetId: 1,
        rId: "rId10",
        path: "worksheets/sheet1.xml",
        state: "hidden",
        rows: matrixToRows([["SHOULD_SKIP_HIDDEN"]])
      },
      {
        name: "CustomMain",
        sheetId: 2,
        rId: "rId11",
        path: "custom/report_main.xml",
        useNsPrefix: true,
        rows: [
          {
            r: 1,
            cells: [
              { ref: "A1", t: "s", v: 0 },
              { ref: "B1", t: "inlineStr", inlineStr: "Inline Giá trị", rPh: "PhoneticSkip" },
              { ref: "K4", v: "4.2302E8" }
            ]
          }
        ]
      },
      {
        name: "SecondSheet",
        sheetId: 3,
        rId: "rId12",
        path: "worksheets/sheet2.xml",
        rows: matrixToRows([["SECOND_SHEET_DATA"]])
      }
    ]
  });
  const tsv1 = await sb.parseXlsxToTSV(ab1);
  assert.ok(tsv1.includes("Tiêu đề\tInline Giá trị"), `Expected rPh stripped in sharedStrings & inlineStr: ${tsv1}`);
  assert.ok(!tsv1.includes("TieuDeRuby") && !tsv1.includes("PhoneticSkip"));
  assert.ok(!tsv1.includes("SHOULD_SKIP_HIDDEN") && !tsv1.includes("SECOND_SHEET_DATA"));
  assert.ok(tsv1.includes("423020000"), `Expected scientific float decoded: ${tsv1}`);
  assert.equal(tsv1.split("\t").length, 11, "Sparse cell K4 should pad intermediate columns");

  // 1b. Without workbook.xml, fallback sorts sheet2.xml before sheet10.xml (numeric, not lexical)
  const ab2 = buildTestXlsxBuffer({
    includeWorkbook: false,
    sheets: [
      { name: "S10", path: "worksheets/sheet10.xml", rows: matrixToRows([["FROM_SHEET_10"]]) },
      { name: "S2", path: "worksheets/sheet2.xml", rows: matrixToRows([["FROM_SHEET_2"]]) }
    ]
  });
  const tsv2 = await sb.parseXlsxToTSV(ab2);
  assert.equal(tsv2.trim(), "FROM_SHEET_2");
});

test("2. parseXlsxToTSV: excludes time-only built-ins (18..21, 45..47) and custom hh:mm:ss while formatting true dates", async () => {
  const ab = buildTestXlsxBuffer({
    numFmts: [
      { id: 165, code: "[$-1010409]dd/MM/yyyy" },
      { id: 166, code: '"Ngày "dd/mm/yyyy' },
      { id: 167, code: "hh:mm:ss" },
      { id: 168, code: "[h]:mm:ss" },
      { id: 169, code: "h:mm AM/PM" },
      { id: 170, code: "mm:ss" }
    ],
    // xf indices: 0=14(date), 1=22(datetime), 2=165(date), 3=166(date), 4=18(time), 5=20(time), 6=45(time), 7=46(time), 8=47(time), 9=167(hh:mm:ss), 10=168([h]:mm:ss), 11=169(h:mm AM/PM), 12=170(mm:ss)
    cellXfs: [14, 22, 165, 166, 18, 20, 45, 46, 47, 167, 168, 169, 170],
    sheets: [{
      name: "DatesVsTimes",
      rows: [
        {
          r: 1,
          cells: [
            { ref: "A1", s: 0, v: 46357 },
            { ref: "B1", s: 1, v: 46357.5 },
            { ref: "C1", s: 2, v: 46357 },
            { ref: "D1", s: 3, v: 46357 },
            { ref: "E1", s: 4, v: 0.5 },
            { ref: "F1", s: 5, v: 0.5 },
            { ref: "G1", s: 6, v: 0.5 },
            { ref: "H1", s: 7, v: 25000 },
            { ref: "I1", s: 8, v: 46357.5 },
            { ref: "J1", s: 9, v: 0.5 },
            { ref: "K1", s: 10, v: 25000 },
            { ref: "L1", s: 11, v: 0.5 },
            { ref: "M1", s: 12, v: 0.5 },
            { ref: "N1", t: "str", s: 0, v: "25000" }
          ]
        }
      ]
    }]
  });
  const tsv = await sb.parseXlsxToTSV(ab);
  const cols = tsv.split("\t");
  assert.equal(cols[0], "01/12/2026");
  assert.equal(cols[1], "01/12/2026 12:00");
  assert.equal(cols[2], "01/12/2026");
  assert.equal(cols[3], "01/12/2026");
  assert.equal(cols[4], "0.5");
  assert.equal(cols[5], "0.5");
  assert.equal(cols[6], "0.5");
  assert.equal(cols[7], "25000");
  assert.equal(cols[8], "46357.5");
  assert.equal(cols[9], "0.5");
  assert.equal(cols[10], "25000");
  assert.equal(cols[11], "0.5");
  assert.equal(cols[12], "0.5");
  assert.equal(cols[13], "25000", "t='str' cell with date style must not convert serial");
  assert.ok(!tsv.includes("1899-12-30") && !tsv.includes("30/12/1899"));
});

test("3. readReportFileToText: UTF-16LE/BE, quoted multiline CSV, SpreadsheetML (ss:Index/MergeAcross), HTML table, and OLE2/ZIP errors", async () => {
  // UTF-16LE with BOM
  const utf16LeStr = "MÃ NV\tTÊN\n700102\tToán";
  const leBuf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(utf16LeStr, "utf16le")]);
  assert.equal(await sb.readReportFileToText(new File([leBuf], "le.tsv")), utf16LeStr);

  // UTF-16BE with BOM
  const beBody = Buffer.from(utf16LeStr, "utf16le");
  for (let i = 0; i < beBody.length; i += 2) { const tmp = beBody[i]; beBody[i] = beBody[i + 1]; beBody[i + 1] = tmp; }
  const beBuf = Buffer.concat([Buffer.from([0xFE, 0xFF]), beBody]);
  assert.equal(await sb.readReportFileToText(new File([beBuf], "be.tsv")), utf16LeStr);

  // Quoted multiline CSV
  const mlCsv = `"STT","MÔ TẢ","SỐ TIỀN"\n1,"Khách hàng\nNộp tiền","1,250,000"`;
  const csvOut = await sb.readReportFileToText(new File([mlCsv], "ml.csv"));
  assert.equal(csvOut.split("\n").length, 2);
  assert.ok(csvOut.includes("Khách hàng Nộp tiền"));

  // SpreadsheetML with ss: namespace & ss:Index & ss:MergeAcross
  const ssXml = `<?xml version="1.0"?>
    <ss:Workbook xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <ss:Worksheet ss:Name="S1"><ss:Table>
        <ss:Row>
          <ss:Cell ss:MergeAcross="1"><ss:Data ss:Type="String">Gộp 2 cột</ss:Data></ss:Cell>
          <ss:Cell><ss:Data ss:Type="Number">50000</ss:Data></ss:Cell>
        </ss:Row>
        <ss:Row>
          <ss:Cell ss:Index="3"><ss:Data ss:Type="Number">75000</ss:Data></ss:Cell>
        </ss:Row>
      </ss:Table></ss:Worksheet>
    </ss:Workbook>`;
  const ssOut = await sb.readReportFileToText(new File([ssXml], "legacy.xml"));
  assert.equal(ssOut, "Gộp 2 cột\t\t50000\n\t\t75000");

  // HTML table
  const htmlTbl = `<html><body><table><tr><th>Mã</th><th>Số tiền</th></tr><tr><td>700102</td><td>100000</td></tr></table></body></html>`;
  const htmlOut = await sb.readReportFileToText(new File([htmlTbl], "rep.html"));
  assert.equal(htmlOut, "Mã\tSố tiền\n700102\t100000");

  // OLE2 .xls rejection (even if renamed .xlsx)
  const ole2 = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
  await assert.rejects(() => sb.readReportFileToText(new File([ole2], "old.xls")), /Định dạng \.xls nhị phân cũ/);
  await assert.rejects(() => sb.readReportFileToText(new File([ole2], "fake.xlsx")), /Định dạng \.xls nhị phân cũ/);

  // Corrupt .xlsx missing EOCD
  await assert.rejects(() => sb.readReportFileToText(new File([new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0])], "bad.xlsx")), /không tìm thấy cấu trúc ZIP/);
});

test("4. splitReportLine & parseNumberVN edge cases", () => {
  assert.deepEqual(Array.from(sb.splitReportLine("A\tB\tC")), ["A", "B", "C"]);
  assert.deepEqual(Array.from(sb.splitReportLine('"1";"2;3";"4"')), ["1", "2;3", "4"]);
  assert.deepEqual(Array.from(sb.splitReportLine('1,"1,234,567","hello, world"')), ["1", "1,234,567", "hello, world"]);

  assert.equal(sb.parseNumberVN("(500.000)"), -500000);
  assert.equal(sb.parseNumberVN("45000-"), -45000);
  assert.equal(sb.parseNumberVN("−125.000 vnđ"), -125000);
  assert.equal(sb.parseNumberVN("8.098E7"), 80980000);
  assert.ok(Number.isNaN(sb.parseNumberVN("06/12/2026")));
  assert.ok(Number.isNaN(sb.parseNumberVN("14:30")));
  assert.ok(Number.isNaN(sb.parseNumberVN("N/A")));
});

test("5. autoDetectReportType: content detection (no filename), doanh so + staff col, and filename fallback", async () => {
  const ckLines = (await sb.parseXlsxToTSV(buildSyntheticCkDvXlsx())).split("\n");
  const cardLines = (await sb.parseXlsxToTSV(buildSyntheticCardXlsx())).split("\n");
  const bccsLines = (await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx())).split("\n");
  const erpSumLines = (await sb.parseXlsxToTSV(buildSyntheticErpProductSummaryXlsx())).split("\n");
  const erpStaffLines = (await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ colHeader: "DOANH SỐ" }))).split("\n");

  assert.equal(sb.autoDetectReportType(ckLines, ""), "ck_dv");
  assert.equal(sb.autoDetectReportType(cardLines, ""), "card");
  assert.equal(sb.autoDetectReportType(bccsLines, ""), "bccs");
  assert.equal(sb.autoDetectReportType(erpSumLines, ""), "erp");
  assert.equal(sb.autoDetectReportType(erpStaffLines, ""), "erp");

  assert.equal(sb.autoDetectReportType(["random"], "bccs_x.xlsx"), "bccs");
  assert.equal(sb.autoDetectReportType(["random"], "thanh_toan_the.xlsx"), "card");
  assert.equal(sb.autoDetectReportType(["random"], "sao_ke_mb.xlsx"), "ck_dv");
  assert.equal(sb.autoDetectReportType(["random"], "doanh_so_ban_hang.xlsx"), "erp");
  assert.equal(sb.autoDetectReportType(["không liên quan", "abc\t123"], "unknown.xlsx"), null);
});

test("6. detectReportDateFromText & processUploadedReportInner: compact YYYYMMDD, >=60-line scan, and multi-day isRange uiConfirm", async () => {
  // Compact YYYYMMDD vs DDMMYYYY vs store/time digits
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx") },
    { day: 6, month: 12, year: 2026, source: "tên file", isRange: false }
  );
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "Bao_cao_chi_tiet_so_du_06122026_095841.xlsx") },
    { day: 6, month: 12, year: 2026, source: "tên file", isRange: false }
  );
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "Report_20062026.xlsx") },
    { day: 20, month: 6, year: 2026, source: "tên file", isRange: false }
  );
  assert.deepEqual(
    { ...sb.detectReportDateFromText([], "Store330135_20260620_095841.xlsx") },
    { day: 20, month: 6, year: 2026, source: "tên file", isRange: false }
  );

  // Header >= 60 line scan (line 45) & shared Ngày in + Từ ngày line
  const paddedLines = Array.from({ length: 44 }, (_, i) => `Dòng tiêu đề ${i + 1}`);
  paddedLines.push("Từ ngày: 01/12/2026\tNgày in: 06/12/2026\tĐến ngày: 01/12/2026");
  const dt45 = sb.detectReportDateFromText(paddedLines, "");
  assert.equal(dt45.day, 1);
  assert.equal(dt45.month, 12);
  assert.equal(dt45.year, 2026);
  assert.equal(dt45.isRange, false);

  // Multi-day Từ ngày != Đến ngày (even when fromDay === openDay === 1!)
  const rangeDt = sb.detectReportDateFromText(["Từ ngày: 01/12/2026    Đến ngày: 05/12/2026"], "");
  assert.equal(rangeDt.isRange, true);
  assert.deepEqual({ ...rangeDt.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...rangeDt.toDate }, { day: 5, month: 12, year: 2026 });

  // Multi-day transaction rows without Từ ngày / Đến ngày
  const txRange = sb.detectReportDateFromText(["01/12/2026\tA\t1000", "03/12/2026\tB\t2000"], "");
  assert.equal(txRange.isRange, true);
  assert.equal(txRange.fromDate.day, 1);
  assert.equal(txRange.toDate.day, 3);

  // Caller processUploadedReportInner: uiConfirm triggered when isRange === true even if day === 1
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const rangeBccsText = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ fromDate: "01/12/2026", toDate: "05/12/2026" }));
  const origConfirm = sb.uiConfirm;
  const confirmPrompts = [];
  try {
    sb.uiConfirm = async (msg) => { confirmPrompts.push(msg); return false; };
    vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "range.xlsx", fromFile: true }; lastUploadCommitOutcome = "none";`, sb);
    sb.document.getElementById("reportPasteArea").value = rangeBccsText;
    await sb.processUploadedReport();
    assert.equal(confirmPrompts.length, 1);
    assert.match(confirmPrompts[0], /NHIỀU NGÀY/);
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "cancelled");
    assert.equal(m.days[1].vals.dv098[4], 0);

    // Accepting uiConfirm proceeds to import
    sb.uiConfirm = async (msg) => { confirmPrompts.push(msg); return true; };
    await sb.processUploadedReport();
    assert.equal(confirmPrompts.length, 2);
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "committed");
    assert.equal(m.days[1].vals.dv098[4], 165000);
  } finally {
    sb.uiConfirm = origConfirm;
  }
});

test("7. matchStaffIndex & suggestShortStaffName: erpCode boundaries, erpHashes fallback, BCCS2, and given-name disambiguation", () => {
  const m = resetSandboxDayEnv(sb);
  // Clear plaintext erpCode on Trang (slot 2) to verify erpHashes-only matching
  m.staff[2].erpCode = "";
  vm.runInContext("matchStaffPrepCache.clear()", sb);

  assert.equal(sb.matchStaffIndex("700102 - Lê Ngọc Toán", m, 1), 1);
  assert.equal(sb.matchStaffIndex("700101 - Nguyễn Thu Trang", m, 1), 2, "erpHashes must match when erpCode is empty");
  assert.notEqual(sb.matchStaffIndex("Khách SDT 0970010299", m, 1), 1, "6-digit code must not match inside phone number");
  assert.equal(sb.matchStaffIndex("2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Viet Dung", m, 1), 3);

  // Duplicate given name disambiguation ("Đinh Thanh Phương" exists -> "Nguyễn Minh Phương" expands to "Minh Phương")
  assert.equal(sb.suggestShortStaffName("Nguyễn Minh Phương", "PHUONGNM", m, 1), "Minh Phương");
  assert.equal(sb.suggestShortStaffName("Trần Minh Khôi", "991234", m, 1), "Khôi");
});

test("8. Per-staff ERP import & openExtraStaffModal: day override vs month config, negative returns, and duplicate-slot guard", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.staff[2].erpCode = ""; // force erpHashes match for Trang
  const erpText = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx());

  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_nv.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpText;
  await sb.processUploadedReport();

  // Unknown staff "991234 - Trần Minh Khôi" opens extraStaffModal
  assert.ok(vm.runInContext("pendingImportState !== null", sb));
  assert.equal(sb.document.getElementById("extraStaffModal").classList.contains("open"), true);

  // 8a. Save as day-only override (chkSaveExtraToConfig = false, chkReplaceNameDayOnly = true)
  sb.document.getElementById("chkSaveExtraToConfig").checked = false;
  sb.document.getElementById("chkReplaceNameDayOnly").checked = true;
  sb.confirmExtraStaffImport(true);

  assert.equal(m.days[1].vals.erp[1], 12000000);
  assert.equal(m.days[1].vals.erp[2], 7500000, "8,000,000 + (-500,000) return via erpHashes");
  assert.equal(m.days[1].vals.erp[6], 2500000, "Unknown assigned to slot 6");
  assert.equal(m.days[1].dayStaffOverrides["6"].name, "Khôi");
  assert.equal(m.staff[6].erpCode, "", "Month staff config must stay unchanged on day-only override");

  // 8b. Duplicate-slot guard when chkSaveExtraToConfig is checked with 2 extras targeting same slot
  resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const m2 = sb.ensureMonth();
  const erpDupText = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t991234\tTrần Minh Khôi\t1000000",
    "2\t991235\tPhạm Minh Khang\t2000000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "erp2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpDupText;
  await sb.processUploadedReport();

  const slotSels = sb.document.querySelectorAll(".extra-staff-slot");
  assert.equal(slotSels.length, 2);
  slotSels[0].value = "6";
  slotSels[1].value = "6";
  sb.document.getElementById("chkSaveExtraToConfig").checked = true;
  sb.__alertHistory.length = 0;
  sb.confirmExtraStaffImport(true);
  assert.ok(sb.__alertHistory.some(a => /cùng cột STT 7/.test(a)), "Duplicate slot alert must fire when saving to config");
  assert.ok(vm.runInContext("pendingImportState !== null", sb), "Modal remains open after duplicate slot rejection");

  // Assign distinct slots and save to month config
  slotSels[1].value = "7";
  sb.confirmExtraStaffImport(true);
  assert.equal(m2.staff[6].erpCode, "991234");
  assert.equal(m2.staff[7].erpCode, "991235");
  assert.equal(m2.days[2].vals.erp[6], 1000000);
  assert.equal(m2.days[2].vals.erp[7], 2000000);
});

test("9. handleErpProductSummaryReport role privacy guard: staff, managerPreviewStaffMode, actAsStaff, and Manager", async () => {
  const sumLines = (await sb.parseXlsxToTSV(buildSyntheticErpProductSummaryXlsx())).split("\n");
  const parsed = sb.parseErpProductSummary(sumLines);
  assert.equal(parsed.totalRev, 247195000);
  assert.equal(parsed.itemCount, 4);

  // (a) Real Staff, (b) Manager preview staff mode, (c) Manager act-as-staff
  const modes = [
    `cloudUser = { uid: "s1", email: "nv@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0; managerPreviewStaffMode = false; managerActAsStaffSlot = -1;`,
    `cloudUser = { uid: "m1", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerPreviewStaffMode = true; managerActAsStaffSlot = -1;`,
    `cloudUser = { uid: "m1", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerPreviewStaffMode = false; managerActAsStaffSlot = 0;`
  ];

  for (const modeSetup of modes) {
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    m.days[1].vals.erp[0] = 50000000;
    vm.runInContext(modeSetup, sb);
    const handled = await sb.handleErpProductSummaryReport(1, sumLines, "Tong_hop_ban_hang.xlsx");
    assert.equal(handled, true);
    assert.equal(m.days[1].dayLog.length, 0, "Staff/preview/act-as modes must NOT mutate dayLog");
    assert.equal(sb.__saveDBCalls.length, 0, "Staff/preview/act-as modes must NOT call saveDB");
    assert.ok(sb.__alertHistory.some(a => a.includes("không chia theo từng Nhân viên")));
    assert.ok(!sb.__alertHistory.some(a => a.includes("Tiền mặt BM ước tính")));
  }

  // (d) Manager mode logs reconciliation & saves DB without overwriting d.vals.erp
  const mMgr = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  mMgr.days[1].vals.erp[0] = 100000000;
  mMgr.days[1].vals.mb_qr_code[0] = 40000000;
  const handledMgr = await sb.handleErpProductSummaryReport(1, sumLines, "Tong_hop_ban_hang.xlsx");
  assert.equal(handledMgr, true);
  assert.equal(mMgr.days[1].vals.erp[0], 100000000);
  assert.equal(mMgr.days[1].dayLog.length, 1);
  assert.equal(sb.__saveDBCalls.length, 1);
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
  assert.ok(sb.__alertHistory.some(a => a.includes("Tiền mặt BM ước tính") && a.includes("207.195.000")));
});

test("10. Card import: detailText slot ordering, stableCardId split-row uniqueness, fileReportedTotal, and _legacyId migration", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const cardText = await sb.parseXlsxToTSV(buildSyntheticCardXlsx());

  // First compute expected _legacyId for row 1 (R5 in synthetic: Trang, 40490000) to simulate pre-upgrade reassigned item & claim
  const longSt = "HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội";
  const legacyStr = ["01/12/2026", "330135CM2612093959", longSt, "700101-Nguyễn Thu Trang", "Khách hàng không cung cấp thông tin", "2612011244HNI23MB006397", "MB QR Code", "0", "0", "0"].join(" | ").slice(0, 180);
  const legacyId = "c_" + sb.sha256Hex(`mb_qr_code|40490000|${sb.stripAccentsVN(legacyStr).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  m.days[1].cardItems = [{ id: legacyId, key: "mb_qr_code", staffIdx: 0, amount: 40490000, detail: legacyStr }];
  m.days[1].cardPool = [{ id: legacyId, key: "mb_qr_code", owner: 2, ownerName: "Trang", amount: 40490000, detail: legacyStr }];
  m.days[1].cardClaims[4] = [{ id: legacyId, from: 0, ts: 1000 }];

  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "the.xlsx", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = cardText;
    await sb.processUploadedReport();
  } finally {
    sb.uiConfirm = origConfirm;
  }

  // In test setup day 1 already had cardItems so openManagerReconcileModal wasn't triggered? Wait: vals were 0 -> committed directly!
  const d = m.days[1];
  assert.equal(d.cardItems.length, 6);
  assert.equal(d.cardPool.length, 6);
  assert.equal(new Set(d.cardItems.map(x => x.id)).size, 6, "All 6 card items including split rows must have unique IDs");

  // Verify split rows (both 390,000 MB QR Code for Toán differing only by MÃ PHIẾU) have distinct IDs
  const splitRows = d.cardItems.filter(it => it.amount === 390000);
  assert.equal(splitRows.length, 2);
  assert.notEqual(splitRows[0].id, splitRows[1].id);

  // Verify detailText preserves exact pipe slots [NGÀY, MÃ PHIẾU, compact SIÊU THỊ, THU NGÂN, KHÁCH HÀNG, HĐ CÀ THẺ, LOẠI THẺ]
  // and getStaffSlipCardLines([p[1], p[4], p[5]]) reads MÃ PHIẾU, KHÁCH HÀNG, HĐ CÀ THẺ accurately
  const longCustItem = d.cardItems.find(it => it.amount === 40490000);
  assert.ok(longCustItem);
  assert.ok(longCustItem.detail.includes("2612011244HNI23MB006397") && longCustItem.detail.includes("MB QR Code"));
  assert.ok(longCustItem.detail.length <= 220);
  const parts = longCustItem.detail.split("|").map(s => s.trim());
  assert.equal(parts[1], "330135CM2612093959");
  assert.equal(parts[4], "Khách hàng không cung cấp thông tin");
  assert.equal(parts[5], "2612011244HNI23MB006397");
  assert.equal(parts[6], "MB QR Code");
  const slipLines0 = sb.getStaffSlipCardLines(d, "mb_qr_code", 0);
  assert.equal(slipLines0.length, 1);
  assert.equal(slipLines0[0].text, "330135CM2612093959 • Khách hàng không cung cấp thông tin • 2612011244HNI23MB006397");

  // Verify pre-upgrade _legacyId reassignment & claim preserved & upgraded, and _legacyId deleted from persisted objects
  assert.equal(longCustItem.staffIdx, 0, "Pre-upgrade Manager reassignment to slot 0 must be preserved via _legacyId");
  assert.notEqual(longCustItem.id, legacyId, "ID upgraded cleanly");
  assert.equal(d.cardClaims[4][0].id, longCustItem.id, "Claim ID migrated cleanly");
  assert.equal(d.cardItems.some(it => "_legacyId" in it), false, "_legacyId must be stripped before saving cardItems");
  assert.equal(d.cardPool.some(it => "_legacyId" in it), false, "_legacyId must be stripped before saving cardPool");

  // Verify sums including refund (-200,000 for Đức Anh) & Tồn tiền cuối kỳ ignored (fileReportedTotal = 52,460,000)
  assert.equal(d.vals.mb_qr_code[0], 40490000);
  assert.equal(d.vals.mb_qr_code[2], 0);
  assert.equal(d.vals.mb_qr_code[1], 780000);
  assert.equal(d.vals.mb_qr_code[4], -200000);
  assert.equal(d.vals.vnpay[2], 10000000);
  assert.equal(d.vals.payoo[3], 1390000);
  assert.ok(sb.__alertHistory.some(a => a.includes("Khớp 100% dòng Tổng cộng của file (52.460.000 đ)")));
});

test("11. Card Detail reassignment & 'Lên hộ' claims: toggleMyCardClaim, conflict, and managerDecideCardClaim", async () => {
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const d = m.days[td];
  d.vals.vnpay[2] = 1000000;
  d.cardItems = [{ id: "card_col", key: "vnpay", staffIdx: 2, amount: 1000000, detail: `${td}/${tm}/${ty} | MP1 | HNI23 | Trang | KH A | HD1 | VNPay` }];
  d.cardPool = [
    { id: "card_col", key: "vnpay", owner: 2, ownerName: "Trang", amount: 1000000, detail: `${td}/${tm}/${ty} | MP1 | HNI23 | Trang | KH A | HD1 | VNPay` },
    { id: "card_pool_only", key: "payoo", owner: 3, ownerName: "Dũng", amount: 500000, detail: `${td}/${tm}/${ty} | MP2 | HNI23 | Dũng | KH B | PAYOO2 | Payoo` }
  ];

  // Manager opens openCardDetailModal and reassigns card_col from Trang (2) -> Toán (1)
  sb.openCardDetailModal(td, "vnpay", 2);
  const sel = sb.document.getElementById("sel-reassign-card_col");
  assert.ok(sel);
  sel.value = "1";
  sb.reassignCardItem("card_col");
  assert.equal(d.vals.vnpay[2], 0);
  assert.equal(d.vals.vnpay[1], 1000000);
  assert.equal(d.cardItems[0].staffIdx, 1);

  // Staff 0 (Phương) claims both card_col (owned by 1) and card_pool_only (poolOnly)
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  sb.openCardPickModal(td);
  await sb.toggleMyCardClaim(td, "card_col");
  await sb.toggleMyCardClaim(td, "card_pool_only");
  const c0 = sb.calcDay(td);
  // Phuong gets provisional adj (-1,000,000 - 500,000 on bmCash because vnpay/payoo sign = -1)
  assert.equal(c0.bmCash[0], -1500000);
  assert.equal(c0.bmCash[1], 0, "Toán provisional adj offsets 1,000,000");

  // Staff 4 (Đức Anh) creates duplicate claim conflict on card_col
  vm.runInContext(`cloudUser = { uid: "u4", email: "ducanh@hni23.vn" }; cloudStaffPinnedSlot = 4;`, sb);
  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    await sb.toggleMyCardClaim(td, "card_col");
    const st = sb.getPendingCardClaimState(d);
    assert.equal(st.byId["card_col"].length, 2);
    assert.equal(st.byId["card_col"][0].counted, true);
    assert.equal(st.byId["card_col"][1].counted, false);
    assert.equal(st.byId["card_col"][1].dup, true);

    // Manager views openCardPickModal and approves slot 4 for card_col, approves slot 0 for card_pool_only
    vm.runInContext(`cloudUser = { uid: "mgr", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null;`, sb);
    sb.openCardPickModal(td, true);
    const tbodyHtml = sb.document.getElementById("cardPickTbody").innerHTML;
    assert.ok(tbodyHtml.includes("(trùng)"));

    await sb.managerDecideCardClaim(td, 4, "card_col", true, true);
    assert.equal(d.vals.vnpay[1], 0);
    assert.equal(d.vals.vnpay[4], 1000000);
    assert.equal(d.cardItems[0].staffIdx, 4);
    assert.equal(d.cardClaims[0].some(c => c.id === "card_col"), false, "Duplicate claims cleared after approval");

    await sb.managerDecideCardClaim(td, 0, "card_pool_only", true, true);
    assert.equal(d.vals.payoo[0], 500000);
    assert.ok(d.cardItems.some(it => it.id === "card_pool_only" && it.staffIdx === 0));
  } finally {
    sb.uiConfirm = origConfirm;
  }
});

test("12. BCCS2 parser: hasBankInFile=false preserves bank, userHeaders=0 summary rejection, and null - null isolation", async () => {
  // 12a. Summary-only BCCS2 (userHeaders === 0)
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.days[1].vals.dv098[0] = 100000;
  const sumText = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ summaryOnly: true }));
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_sum.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = sumText;
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
  assert.equal(m.days[1].vals.dv098[0], 100000);

  // 12b. Helper checks & non-zero rows under null - null (10-digit AND 6-digit prefixes)
  assert.equal(sb.extractBccsUserInfo("2200240005 | null - null"), null);
  assert.equal(sb.extractBccsUserInfo("220024 | null - null"), null);
  assert.equal(sb.extractUnknownStaffInfo("220024 | null - null", ["220024 | null - null"], -1, m, 1), null);
  assert.equal(sb.matchStaffIndex("2200240005 | null - null", m, 1), -1);

  const m2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m2.days[1].vals.bank[3] = 777000; // Existing BankPlus for Dũng (slot 3)
  const bccsNoBankNullLeak = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({
    omitBank: true,
    nullSectionAmt: 50000,
    sixDigitNullHeader: true,
    ccqAmt: 0
  }));
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_20261201.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsNoBankNullLeak;
  await sb.processUploadedReport();

  assert.equal(vm.runInContext("pendingImportState", sb), null, "null - null must NEVER create unknown staff modal");
  assert.equal(m2.days[1].vals.dv098[2], 50000, "Trang slot 2 must stay 50,000 and NEVER absorb 50,000 from null - null!");
  assert.equal(m2.days[1].vals.dv098[3], 200000);
  assert.equal(m2.days[1].vals.dv098[4], 165000);
  assert.equal(m2.days[1].vals.bank[3], 777000, "hasBankInFile=false must preserve existing bank column");
});

test("13. BCCS2 CCQ modal & partial Manager Reconcile preserves existing applied CCQ and merges new CCQ", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  try {
    // 13a. Initial BCCS2 import with ccq_1 (55,000) -> apply ccq_1 to Phương (slot 0)
    const bccs1 = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ ccqAmt: 55000 }));
    vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs1.xlsx", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = bccs1;
    await sb.processUploadedReport();

    assert.equal(vm.runInContext("activeBccsCcqDay", sb), 1);
    const sel0 = sb.document.querySelector('.bccs-ccq-staff[data-idx="0"]');
    sel0.value = "0";
    sb.applyBccsCcqSelection();
    assert.equal(d.vals.dv098[0], 55000);
    assert.equal(d.bccsCcqItems[0].status, "applied");
    assert.equal(d.bccsCcqItems[0].assignedStaffIdx, 0);

    // 13b. Re-importing exact same BCCS2 file -> openManagerReconcileModal must report slot 0 as "ok" (NOT "diff"!)
    await sb.processUploadedReport();
    assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
    const chkSlot0 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]');
    assert.equal(chkSlot0.dataset.status, "ok", "Slot 0 with applied CCQ must reconcile as ok, not diff");
    sb.closeManagerReconcileModal(true);

    // 13c. Modify Dũng (slot 3) to simulate discrepancy, then re-import BCCS2 with ccq_1 + NEW ccq_2 (75,000)
    d.vals.dv098[3] = 100000;
    const bccs2 = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ ccqAmt: 55000, extraCcqAmt: 75000 }));
    sb.document.getElementById("reportPasteArea").value = bccs2;
    await sb.processUploadedReport();

    // Select ONLY slot 3 (partial reconcile)
    const chkSlot3 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]');
    assert.equal(chkSlot3.dataset.status, "diff");
    chkSlot3.checked = true;
    sb.applyManagerReconcileSelection();

    assert.equal(d.vals.dv098[0], 55000, "Slot 0 must NOT double-count ccq_1");
    assert.equal(d.vals.dv098[3], 200000, "Slot 3 updated");
    assert.equal(d.bccsCcqItems.length, 2, "Partial reconcile must preserve ccq_1 AND merge new ccq_2");
    assert.equal(d.bccsCcqItems[0].status, "applied");
    assert.equal(d.bccsCcqItems[1].status, "pending");
    assert.equal(vm.runInContext("activeBccsCcqDay", sb), 1, "openBccsCcqModal opens for new pending ccq_2");

    // Assign ccq_2 to slot 3
    const sel1 = sb.document.querySelector('.bccs-ccq-staff[data-idx="1"]');
    sel1.value = "3";
    sb.applyBccsCcqSelection();
    assert.equal(d.vals.dv098[3], 275000);
  } finally {
    sb.uiConfirm = origConfirm;
  }
});

test("14. buildHd098FromLines & buildHd098XlsxBlob: NaN guards, XML 1.0 control chars, sibling parent reset, qty=1, and roundtrip", async () => {
  resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const bccsText = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({
    smeAmt: 200000,
    ccqAmt: 0
  }));
  const lines = bccsText.split("\n");
  // Inject TSV lines with XML 1.0 illegal control chars, blank/dash qty, and non-numeric amt inside Dũng's CTV/ĐL block (before BankPlus)
  const bpIdx = lines.findIndex(l => l.includes("BankPlus"));
  assert.ok(bpIdx > 0);
  const mkTsvRow = (tt, code, name, qty, price, amt) => {
    const r = Array(20).fill("");
    r[0] = tt; r[1] = code; r[2] = name; r[4] = qty; r[5] = price; r[6] = qty; r[7] = price; r[8] = amt; r[9] = 0; r[10] = amt; r[19] = "BCCS2";
    return r.join("\t");
  };
  lines.splice(
    bpIdx,
    0,
    mkTsvRow("8", "CTRL_ITEM", "Dịch vụ\x07 đặc biệt\x00", "", "-", "25000"),
    mkTsvRow("9", "BAD_AMT", "Mục lỗi tiền", "2", "10000", "N/A")
  );
  const res = sb.buildHd098FromLines(lines);

  // Dịch vụ SME (200,000) excluded by tightened parent state; BAD_AMT (N/A) skipped; CTRL_ITEM blank qty coerced to 0; Phí phục vụ qty=1 (qtyGoc=50000)
  assert.equal(res.totalReport, 415000, "dvTotal = 165,000 + 200,000 + 50,000 = 415,000 (excludes SME 200,000)");
  assert.equal(res.rows.some(r => /MS_CN_APP|BAD_AMT/i.test(r.name) || /MS_CN_APP/i.test(r.code)), false);
  const sum = res.rows.reduce((s, g) => s + g.amt, 0);
  assert.equal(sum, 440000, "415,000 + 25,000 CTRL_ITEM inside CTV/ĐL = 440,000");

  const phiPv = res.rows.find(r => r.name === "Phí phục vụ");
  assert.ok(phiPv && phiPv.qty === 1 && phiPv.qtyGoc === 50000);
  const ctrlRow = res.rows.find(r => r.code === "CTRL_ITEM");
  assert.ok(ctrlRow && ctrlRow.qty === 0 && Number.isFinite(ctrlRow.qty) && ctrlRow.amt === 25000);

  // Also check downloadHd098ForDay -> buildHd098XlsxBlob -> strict XML DOMParser -> parseXlsxToTSV roundtrip
  sb.saveHd098ForDayFromLines(1, lines, "bccs_ctrl.xlsx");
  sb.downloadHd098ForDay(1);
  assert.equal(sb.__objectUrls.size, 1);
  const blob = Array.from(sb.__objectUrls.values())[0];
  const ab = await blob.arrayBuffer();
  const unzipped = await sb.unzipXlsxEntries(ab);
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(unzipped["xl/sharedstrings.xml"]), false);
  assert.equal(unzipped["xl/worksheets/sheet1.xml"].includes("NaN"), false);

  const rtTsv = await sb.parseXlsxToTSV(ab);
  const rtLines = rtTsv.split("\n");
  assert.equal(rtLines.length, res.rows.length + 1);
  const rtSum = rtLines.slice(1).reduce((s, l) => s + sb.parseNumberVN(l.split("\t")[7]), 0);
  assert.equal(Math.round(rtSum), 440000);
});

test("15. CK DV parser, CRM note, exclude/restore/dedupe, and duplicate re-import undo + reconciled_only", async () => {
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const ddmmyyyy = `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const ck1Text = await sb.parseXlsxToTSV(buildSyntheticCkDvXlsx({ txDate: ddmmyyyy }));

  // 15a. Initial CK DV import
  vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "ck1.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = ck1Text;
  await sb.processUploadedReport();

  const d = m.days[td];
  assert.ok(d.ckDvReport);
  assert.equal(d.ckDvReport.count, 3);
  assert.equal(d.ckDvReport.total, 849000, "35,000 + 264,000 + 550,000");
  assert.equal(d.ckDvReport.excludedItems.length, 3, "TT..., CRM, and teller cash keyword excluded");
  assert.equal(d.ckDvReport.excludedTotal, 8489000);
  assert.match(d.note, /^Hôm nay nộp CRM 2\.500K/m);

  // 15b. Staff claim & Manager assign/remove/exclude/edit note/restore
  const idMap = sb.buildCkItemIdMap(d.ckDvReport.items);
  const id0 = idMap.get(d.ckDvReport.items[0]);
  const id1 = idMap.get(d.ckDvReport.items[1]);
  const id2 = idMap.get(d.ckDvReport.items[2]);

  vm.runInContext(`cloudUser = { uid: "s0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  await sb.toggleMyCkClaim(td, id0);
  assert.equal(d.vals.ck_dv[0], 35000);

  vm.runInContext(`cloudUser = null; cloudServerRole = null; cloudStaffPinnedSlot = null;`, sb);
  await sb.managerAssignCk(td, id1, { value: "1" });
  assert.equal(d.vals.ck_dv[1], 264000);

  const origConfirm = sb.uiConfirm;
  const origPrompt = sb.uiPrompt;
  try {
    // Cannot exclude claimed item
    sb.__alertHistory.length = 0;
    await sb.managerExcludeCkItem(td, id1);
    assert.ok(sb.__alertHistory.some(a => a.includes("đang có nhân viên nhận")));

    // Exclude unclaimed id2, edit note, then restore
    sb.uiPrompt = async () => "Khách chuyển nhầm TK";
    await sb.managerExcludeCkItem(td, id2);
    assert.equal(d.ckDvReport.total, 299000);
    assert.equal(d.ckDvReport.count, 2);

    const manualExIdx = d.ckDvReport.excludedItems.findIndex(x => x.manualExcluded);
    assert.ok(manualExIdx >= 0);
    sb.uiPrompt = async () => "Lý do đã cập nhật";
    await sb.managerEditExcludedCkNote(td, manualExIdx);
    assert.equal(d.ckDvReport.excludedItems[manualExIdx].reason, "Lý do đã cập nhật");

    sb.uiConfirm = async () => true;
    await sb.managerRestoreExcludedCkItem(td, manualExIdx);
    assert.equal(d.ckDvReport.total, 849000);
    assert.equal(d.ckDvReport.count, 3);

    // Remove claim from slot 1
    await sb.managerRemoveCkClaim(td, 1, id1);
    assert.equal(d.vals.ck_dv[1], 0);

    // 15c. Inject duplicate tx twin into saved report, then re-import identical file (Merge, added === 0)
    const twin = { ...d.ckDvReport.items[0] };
    d.ckDvReport.items.push(twin);
    d.ckDvReport.count = d.ckDvReport.items.length;
    d.ckDvReport.total += twin.amount;
    const twinId = sb.buildCkItemIdMap(d.ckDvReport.items).get(twin);
    d.ckClaims[0].push(twinId);
    d.vals.ck_dv[0] = 70000;

    const saveCallsBefore = sb.__saveDBCalls.length;
    const undoBefore = vm.runInContext("undoHistoryStack.length", sb);
    sb.uiConfirm = async () => true; // Merge mode
    vm.runInContext(`uploadContext = { day: ${td}, type: "ck_dv", fileName: "ck1_again.xlsx", fromFile: true }; lastUploadCommitOutcome = "none";`, sb);
    sb.document.getElementById("reportPasteArea").value = ck1Text;
    await sb.processUploadedReport();

    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
    assert.equal(d.ckDvReport.items.length, 3, "Duplicate twin removed");
    assert.equal(d.vals.ck_dv[0], 35000, "Duplicate claim deducted from ck_dv[0]");
    assert.ok(sb.__saveDBCalls.length > saveCallsBefore, "saveDB must be called when dedupeCkDvReportItems mutated");
    assert.ok(vm.runInContext("undoHistoryStack.length", sb) > undoBefore, "Pre-dedupe undo entry pushed");

    // 15d. Replace mode drops claims for transactions missing from replacement file
    const ckReplaceText = [
      "Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả",
      `${ddmmyyyy} 12:12\t35,000\t13681934252223\tFT26251232431033\tVIETTEL COMMERCE FT1`
    ].join("\n");
    sb.uiConfirm = async () => false; // Replace mode
    await sb.managerAssignCk(td, id1, { value: "2" }); // claim id1 on slot 2 before replace
    assert.equal(d.vals.ck_dv[2], 264000);
    sb.document.getElementById("reportPasteArea").value = ckReplaceText;
    await sb.processUploadedReport();
    assert.equal(d.ckDvReport.total, 35000);
    assert.equal(d.vals.ck_dv[2], 0, "Replace mode clears claim/value for removed tx");
    assert.equal(d.vals.ck_dv[0], 35000, "Replace mode preserves claim for retained tx");
  } finally {
    sb.uiConfirm = origConfirm;
    sb.uiPrompt = origPrompt;
  }
});

test("16. openManagerReconcileModal (new/diff/ok/missingCardDetail) & undoDayImport full snapshot restore", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  // Slot 1 (Toán) = ok (12,000,000), Slot 2 (Trang) = diff (5,000,000 vs 7,500,000), Slot 3 (Dũng) = manual only (300,000 vs 0)
  d.vals.erp[1] = 12000000;
  d.vals.erp[2] = 5000000;
  d.vals.erp[3] = 300000;
  d.note = "Ghi chú gốc trước nạp";

  const erpText = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ includeUnknown: false }));
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpText;
  await sb.processUploadedReport();

  assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').dataset.status, "ok");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="2"]').dataset.status, "diff");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="2"]').checked, false);

  // Select all diffs -> updates slot 2 and slot 3
  sb.toggleAllManagerReconcileDiffs(true);
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="2"]').checked, true);
  // Keep slot 3 unchecked to verify selective apply
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]').checked = false;
  sb.applyManagerReconcileSelection();

  assert.equal(d.vals.erp[2], 7500000);
  assert.equal(d.vals.erp[3], 300000, "Unchecked diff slot preserved");

  // missingCardDetail check on Card import when d.vals has total without d.cardItems
  d.vals.mb_qr_code[2] = 40490000;
  d.vals.vnpay[2] = 10000000;
  d.cardItems = [];
  const cardText = await sb.parseXlsxToTSV(buildSyntheticCardXlsx());
  sb.document.getElementById("reportPasteArea").value = cardText;
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card.xlsx", fromFile: true };`, sb);
  await sb.processUploadedReport();
  const vnpRows = vm.runInContext("pendingManagerReconcileState.rows", sb);
  const trangRec = vnpRows.find(r => r.sIdx === 2);
  assert.ok(trangRec && trangRec.status === "ok" && trangRec.missingCardDetail && trangRec.defaultChecked);
  sb.closeManagerReconcileModal(true);

  // undoDayImport restores full pre-import state
  await sb.undoDayImport(1);
  assert.equal(d.vals.erp[2], 5000000);
  assert.equal(d.note, "Ghi chú gốc trước nạp");
});

test("17. processSmartMultiFiles: dependency order, duplicate ck_dv status=info (no modal), JSON warn, unknown, and escaped summary", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  // Pre-load CK DV so the dropped CK DV file is a duplicate
  const ckBuf = buildSyntheticCkDvXlsx();
  const ckText = await sb.parseXlsxToTSV(ckBuf);
  vm.runInContext(`uploadContext = { day: 1, type: "ck_dv", fileName: "ck.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = ckText;
  await sb.processUploadedReport();

  const files = [
    new File([buildSyntheticErpProductSummaryXlsx()], "Tong_hop_ban_hang.xlsx"),
    new File([buildSyntheticCardXlsx()], "Bao_cao_thanh_toan_the.xlsx"),
    new File([ckBuf], "Bao_cao_so_du_01122026.xlsx"),
    new File([buildSyntheticBccs2Xlsx({ ccqAmt: 0 })], "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261201_(1).xlsx"),
    new File(['{"backup":true}'], "Sao_Luu.json"),
    new File(["random\tunknown\tdata"], "<img src=x onerror=alert(1)>.txt")
  ];

  const origConfirm = sb.uiConfirm;
  sb.uiConfirm = async () => true;
  let results;
  try {
    results = await sb.processSmartMultiFiles(1, files);
  } finally {
    sb.uiConfirm = origConfirm;
  }

  assert.equal(sb.document.getElementById("ckDvDetailModal").classList.contains("open"), false, "Duplicate ck_dv must NOT open modal during batch");
  const ckRes = results.find(r => r.name === "Bao_cao_so_du_01122026.xlsx");
  assert.equal(ckRes.status, "info", "Duplicate ck_dv reports status='info' (reconciled_only), not warn");
  assert.equal(results.find(r => r.name === "Sao_Luu.json").status, "warn");
  assert.equal(results.find(r => r.name.includes("<img")).status, "unknown");
  assert.equal(results.find(r => r.name === "Tong_hop_ban_hang.xlsx").status, "info");
  assert.equal(results.find(r => r.name === "Bao_cao_thanh_toan_the.xlsx").status, "ok");

  // Batch summary modal rendered & escaped XSS filename
  const batchModal = sb.document.getElementById("importBatchSummaryModal");
  assert.ok(batchModal && batchModal.classList.contains("open"));
  assert.equal(batchModal.querySelectorAll("img").length, 0, "Escaped filename must not render an <img> element");
  assert.ok(!batchModal.innerHTML.includes("<img src=x"));
  // Product summary ran LAST (after Card), so estBmCash = 247,195,000 - 52,460,000 = 194,735,000
  const erpSumLog = m.days[1].dayLog.find(l => l.msg.includes("Tổng hợp bán hàng"));
  assert.ok(erpSumLog);
});

test("18. Staff 0-row erp/bccs upload saves sharedReportDraft + bccsCcqItems, and pullMySharedReports respects 15m TTL", async () => {
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const ddmmyyyy = `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  // Staff A = Phương (slot 0) uploads ERP (only Trang) and BCCS2 (only Dũng + CCQ) -> !hasMyData for slot 0!
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  const erpOnlyTrang = await sb.parseXlsxToTSV(buildSyntheticErpPerStaffXlsx({ onlyTrang: true, fromDate: ddmmyyyy, toDate: ddmmyyyy }));
  vm.runInContext(`uploadContext = { day: ${td}, type: "erp", fileName: "erp_trang.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpOnlyTrang;
  await sb.processUploadedReport();

  const bccsOnlyDung = await sb.parseXlsxToTSV(buildSyntheticBccs2Xlsx({ onlySlot: "dung", ccqAmt: 55000, includeNullSection: false, fromDate: ddmmyyyy, toDate: ddmmyyyy }));
  vm.runInContext(`uploadContext = { day: ${td}, type: "bccs", fileName: "bccs_dung.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsOnlyDung;
  await sb.processUploadedReport();

  const d = m.days[td];
  assert.ok(d.sharedReports.erp && d.sharedReports.erp.text.includes("700101"), "0-row ERP upload must save sharedReports.erp");
  assert.ok(d.sharedReports.bccs && d.sharedReports.bccs.text.includes("DUNGCV6"), "0-row BCCS2 upload must save sharedReports.bccs");
  assert.equal(d.sharedReports.erp.by, "Phương");
  assert.equal(d.bccsCcqItems.length, 1, "0-row BCCS2 upload must merge unseen CCQ items");
  assert.equal(d.vals.erp[0], 0);
  assert.equal(d.vals.dv098[3], 0, "Staff A must NOT write colleague slots directly");

  // Staff B = Dũng (slot 3) pulls BCCS2 shared report within 15 min (resolves CCQ modal)
  vm.runInContext(`cloudUser = { uid: "u3", email: "dung@hni23.vn" }; cloudStaffPinnedSlot = 3;`, sb);
  const pullPromise = sb.pullMySharedReports(td, ["bccs"]);
  await new Promise(r => setTimeout(r, 25));
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), td, "CCQ modal opens during Staff B pull");
  sb.document.querySelector('.bccs-ccq-chk[data-idx="0"]').checked = true;
  sb.applyBccsCcqSelection();
  await pullPromise;
  assert.equal(d.vals.dv098[3], 255000, "200,000 CTV/ĐL + 55,000 applied CCQ");
  assert.equal(d.vals.bank[3], 1000000);

  // Staff C = Trang (slot 2) tries pulling after +16 min server clock shift -> blocked as stale
  vm.runInContext(`cloudUser = { uid: "u2", email: "trang@hni23.vn" }; cloudStaffPinnedSlot = 2; cloudServerTimeOffsetMs = 16 * 60 * 1000;`, sb);
  sb.__alertHistory.length = 0;
  await sb.pullMySharedReports(td, ["erp"]);
  assert.equal(d.vals.erp[2], 0);
  assert.ok(sb.__alertHistory.some(a => a.includes("quá 15 phút")));
});

test("19. Month-wide Search (buildMonthSearchCorpus, parseSearchAmountToken, doesItemMatchMonthSearch, staff isolation, jump)", async () => {
  const m = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  const d = m.days[3];
  d.vals.erp[1] = 12500000;
  d.calcLog["erp-1"] = [{ time: "10:00", expr: "10tr+2,5tr", result: 12500000 }];
  d.cardItems = [{ id: "c_ms_1", key: "vnpay", staffIdx: 2, amount: 1500000, detail: "03/12/2026 | MP99 | HNI23 | Trang | Nguyễn Thị Lan | FT26999 | VNPay" }];
  d.ckDvReport = {
    total: 500000, count: 1, fileName: "ck.xlsx", uploadedAt: sb.Date.now(),
    items: [{ date: "03/12/2026", counterAcc: "123", ref: "FT26335001", desc: "CK Khách Lan", amount: 500000 }],
    excludedItems: [{ date: "03/12/2026", counterAcc: "", ref: "TT260001", desc: "Quầy", amount: 2500000, reason: "TT" }],
    excludedTotal: 2500000
  };
  d.bccsCcqItems = [{ id: "ccq_ms", label: "CCQ không cấp SIM", amount: 55000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }];
  d.nopN1_ERP = 9000000;
  d.note = "Ghi chú mật quản lý";
  d.staffNotes[0] = "Ghi chú riêng Phương";
  d.staffNotes[2] = "Ghi chú riêng Trang";
  d.dayLog = [{ ts: 1000, time: "10:05", who: "QL", msg: "Đã đối soát" }];

  assert.equal(sb.parseSearchAmountToken("500k"), 500000);
  assert.equal(sb.parseSearchAmountToken("1.5tr"), 1500000);
  assert.equal(sb.parseSearchAmountToken("2tr5"), 2500000);

  const mgrCorpus = sb.buildMonthSearchCorpus();
  assert.ok(mgrCorpus.some(it => it.subType === "nop_n1"));
  assert.ok(mgrCorpus.some(it => it.subType === "note"));
  assert.ok(mgrCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 2));

  // Accent-insensitive & token search
  sb.openMonthSearchModal("1.5tr nguyen thi lan");
  const res1 = vm.runInContext("monthSearchLastResults", sb);
  assert.equal(res1.length, 1);
  assert.equal(res1[0].subType, "card");

  // Jump switches tab and opens cardDetailModal
  sb.jumpToMonthSearchResult(0);
  await new Promise(r => setTimeout(r, 90));
  assert.equal(vm.runInContext("currentTab", sb), "day-3");
  assert.equal(sb.document.getElementById("cardDetailModal").classList.contains("open"), true);
  sb.closeCardDetailModal();

  // High >=10M preset
  sb.openMonthSearchModal("");
  sb.applyMonthSearchQuickPreset("high10m");
  const highRes = vm.runInContext("monthSearchLastResults", sb);
  assert.equal(highRes.length, 1);
  assert.equal(highRes[0].amount, 12500000);

  // Staff isolation in buildMonthSearchCorpus
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0; monthSearchCorpusCache = null;`, sb);
  const staffCorpus = sb.buildMonthSearchCorpus();
  assert.equal(staffCorpus.some(it => it.subType === "nop_n1"), false);
  assert.equal(staffCorpus.some(it => it.subType === "note"), false);
  assert.equal(staffCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 2), false);
  assert.equal(staffCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 0), true);
});

// ==================== REAL PRODUCTION .XLSX INTEGRATION TESTS (READ-ONLY) ====================

const REAL_CKDV_PATH = path.join(UPLOAD_DIR, "Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_06122026_095841.xlsx");
const REAL_CARD_PATH = path.join(UPLOAD_DIR, "Báo_cáo_thanh_toán_thẻ.xlsx");
const REAL_BCCS_PATH = path.join(UPLOAD_DIR, "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx");
const REAL_ERPSUM_PATH = path.join(UPLOAD_DIR, "Tổng_hợp_bán_hàng.xlsx");

test("20. Real .xlsx (read-only): CK DV bank statement exact reconciliation", { skip: !fs.existsSync(REAL_CKDV_PATH) }, async () => {
  resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_CKDV_PATH);
  const text = await sb.readReportFileToText(new File([buf], path.basename(REAL_CKDV_PATH)));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, path.basename(REAL_CKDV_PATH)), "ck_dv");
  const dt = sb.detectReportDateFromText(lines, path.basename(REAL_CKDV_PATH));
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  const parsed = sb.parseCkDvBankReport(lines);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.count, 14);
  assert.equal(parsed.total, 3764000);
  assert.equal(parsed.excludedItems.length, 1);
  assert.equal(parsed.excludedItems[0].ref, "TT26553551237204");
  assert.equal(parsed.excludedTotal, 4789000);
  assert.equal(parsed.total + parsed.excludedTotal, 8553000);
});

test("21. Real .xlsx (read-only): Card payment report 27 tx, 423,020,000 đ, and detail retention", { skip: !fs.existsSync(REAL_CARD_PATH) }, async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_CARD_PATH);
  const text = await sb.readReportFileToText(new File([buf], path.basename(REAL_CARD_PATH)));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, path.basename(REAL_CARD_PATH)), "card");
  const dt = sb.detectReportDateFromText(lines, path.basename(REAL_CARD_PATH));
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "Báo_cáo_thanh_toán_thẻ.xlsx", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = text;
  await sb.processUploadedReport();

  const d = m.days[1];
  assert.equal(d.cardItems.length, 27);
  assert.equal(d.cardPool.length, 27);
  assert.equal(new Set(d.cardItems.map(x => x.id)).size, 27);

  const sumArr = arr => arr.reduce((a, b) => a + b, 0);
  assert.equal(sumArr(d.vals.mb_qr_code), 410020000);
  assert.equal(sumArr(d.vals.payoo), 3000000);
  assert.equal(sumArr(d.vals.vnpay), 10000000);
  const grandTotal = sumArr(d.vals.mb_qr_code) + sumArr(d.vals.payoo) + sumArr(d.vals.vnpay);
  assert.equal(grandTotal, 423020000);

  const cardRules = vm.runInContext("CARD_RULES", sb);
  const staffTotal = (s) => cardRules.reduce((a, r) => a + (d.vals[r.key][s] || 0), 0);
  assert.equal(staffTotal(1), 3430000, "Toán");
  assert.equal(staffTotal(2), 246970000, "Trang");
  assert.equal(staffTotal(3), 170650000, "Dũng");
  assert.equal(staffTotal(4), 1970000, "Đức Anh");

  for (const it of d.cardItems) {
    assert.ok(/(MB QR Code|Payoo|VNPay)/i.test(it.detail), `Missing card type in detail: ${it.detail}`);
    assert.ok(/(FT|PAYOO|HNI23)/i.test(it.detail), `Missing HĐ CÀ THẺ ref in detail: ${it.detail}`);
  }
});

test("22. Real .xlsx (read-only): BCCS2 DV 098, BankPlus, null - null isolation, and HĐ 098 7 rows = 1,675,000 đ", { skip: !fs.existsSync(REAL_BCCS_PATH) }, async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_BCCS_PATH);
  const fname = path.basename(REAL_BCCS_PATH);
  const text = await sb.readReportFileToText(new File([buf], fname));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, fname), "bccs");
  const dt = sb.detectReportDateFromText(lines, fname);
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  // Filename fallback check with YYYYMMDD
  const fnDt = sb.detectReportDateFromText([], fname);
  assert.deepEqual({ day: fnDt.day, month: fnDt.month, year: fnDt.year, source: fnDt.source }, { day: 6, month: 12, year: 2026, source: "tên file" });

  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: ${JSON.stringify(fname)}, fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = text;
  await sb.processUploadedReport();

  assert.equal(vm.runInContext("pendingImportState", sb), null, "null - null must produce zero unknown staff");
  const d = m.days[1];
  assert.equal(d.vals.dv098[0], 320000, "Phương DV 098");
  assert.equal(d.vals.dv098[1], 285000, "Toán DV 098");
  assert.equal(d.vals.dv098[2], 265000, "Trang DV 098");
  assert.equal(d.vals.dv098[3], 250000, "Dũng DV 098");
  assert.equal(d.vals.dv098[4], 555000, "Đức Anh DV 098");
  assert.equal(d.vals.dv098.reduce((a, b) => a + b, 0), 1675000);

  assert.equal(d.vals.bank[0], 4110000, "Phương BankPlus");
  assert.equal(d.vals.bank[3], 10000000, "Dũng BankPlus");
  assert.equal(d.vals.bank.reduce((a, b) => a + b, 0), 14110000);

  assert.ok(d.hd098 && d.hd098.rows.length === 7);
  assert.equal(d.hd098.rows.reduce((s, r) => s + r.amt, 0), 1675000);
  assert.equal(d.hd098.total, 1675000);

  const blob = sb.buildHd098XlsxBlob(d.hd098.rows);
  const rtText = await sb.parseXlsxToTSV(await blob.arrayBuffer());
  const rtRows = rtText.split("\n").slice(1);
  assert.equal(rtRows.length, 7);
  assert.equal(Math.round(rtRows.reduce((s, l) => s + sb.parseNumberVN(l.split("\t")[7]), 0)), 1675000);
});

test("23. Real .xlsx (read-only): Tổng hợp bán hàng 21 items = 459,785,000 đ & estimated BM cash reconciliation", { skip: !fs.existsSync(REAL_ERPSUM_PATH) }, async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const buf = fs.readFileSync(REAL_ERPSUM_PATH);
  const fname = path.basename(REAL_ERPSUM_PATH);
  const text = await sb.readReportFileToText(new File([buf], fname));
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  assert.equal(sb.autoDetectReportType(lines, fname), "erp");
  const dt = sb.detectReportDateFromText(lines, fname);
  assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, isRange: dt.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  const parsed = sb.parseErpProductSummary(lines);
  assert.ok(parsed && parsed.isProductSummary);
  assert.equal(parsed.itemCount, 21);
  assert.equal(parsed.totalRev, 459785000);
  assert.equal(parsed.itemsSum, 459785000);
  assert.equal(parsed.summaryRev, 459785000);
  assert.equal(parsed.qtyOut, 4255051);
  assert.equal(parsed.qtyRet, 3);

  // Import real Card report first if available, then run handleErpProductSummaryReport
  if (fs.existsSync(REAL_CARD_PATH)) {
    const cardText = await sb.readReportFileToText(new File([fs.readFileSync(REAL_CARD_PATH)], "card.xlsx"));
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card.xlsx", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = cardText;
    await sb.processUploadedReport();
  } else {
    m.days[1].vals.mb_qr_code[0] = 423020000;
  }

  sb.__alertHistory.length = 0;
  await sb.handleErpProductSummaryReport(1, lines, fname);
  assert.equal(m.days[1].vals.erp.reduce((a, b) => a + b, 0), 0, "handleErpProductSummaryReport must not alter d.vals.erp");
  assert.ok(sb.__alertHistory.some(a => a.includes("36.765.000")), "Expected estBmCash = 459,785,000 - 423,020,000 = 36,765,000");
});

// ==================== ITERATION 2 REGRESSION TESTS ====================

test("24. buildHd098FromLines: negative subcat offsets, offsetting pairs, Phí phục vụ qty mismatch, Level-4 blank subtotals, and control char fallback", async () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 24a. Negative return subcat inside CTV/ĐL (100,000 + -50,000 = 50,000) must NOT abort on exceedsAmt
  const r1 = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | ANHNV901 - Nguyễn Đức Anh", "", "", 1, "", 250000),
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT", "", "", 3, "", 100000),
    mk("1", "DS_DD", "Đổi sim", 3, 33333, 100000),
    mk("Hủy/Trả sim trắng", "", "", -2, "", -50000),
    mk("2", "SIMT", "Sim trắng", -2, 25000, -50000),
    mk("Dịch vụ SME", "", "", 1, "", 200000),
    mk("3", "SME_01", "SME 1", 1, 200000, 200000)
  ]);
  assert.equal(r1.rows.reduce((s, g) => s + g.amt, 0), 50000);
  assert.equal(r1.rows.some(g => g.code === "SME_01"), false);

  // 24b. Offsetting +50k / -50k pair in subsequent subcat after dvTargetAmt already reached
  const r2 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Subcat 1", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Subcat 2", "", "", 0, "", 0),
    mk("2", "SIM_A", "Sim A", 2, 25000, 50000),
    mk("3", "SIM_B", "Sim B", -2, 25000, -50000),
    mk("Dịch vụ SME", "", "", 1, "", 200000),
    mk("4", "SME_01", "SME 1", 1, 200000, 200000)
  ]);
  assert.ok(r2.rows.some(g => g.code === "SIM_A") && r2.rows.some(g => g.code === "SIM_B"));
  assert.equal(r2.rows.reduce((s, g) => s + g.amt, 0), 50000);
  assert.equal(r2.rows.some(g => g.code === "SME_01"), false);

  // 24c. Phí phục vụ qty mismatch (qty=50000 vs header qty=1) + unknown sibling L2 with blank subtotal & direct item
  const r3 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 50000),
    mk("1", "PHI_PV", "Phí phục vụ", 50000, 1, 50000),
    mk("Nhóm ngoài 098", "", "", "", "", ""),
    mk("2", "SME_01", "Dịch vụ ngoài trực tiếp", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3.rows.map(g => [g.code, g.qty, g.qtyGoc, g.amt]), [["PHI_PV", 1, 50000, 50000]]);

  // 24d. Blank-subtotal CTV/ĐL with Level-4 nested subcat AND sibling Dịch vụ SME direct item
  const r4a = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("Nhóm con cấp 4", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000)
  ]);
  assert.deepEqual(r4a.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000]]);

  const r4b = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000),
    mk("Dịch vụ SME", "", "", "", "", ""),
    mk("2", "SME_DIRECT", "SME trực tiếp", 1, 200000, 200000)
  ]);
  assert.deepEqual(r4b.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000]]);

  // 24e. Control chars stripped BEFORE grouping & name fallback to cleanCode
  const r5 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 2, "", 35000),
    mk("1", "CLEAN1", "Tên sạch", 1, 10000, 10000),
    mk("2", "CLEAN2", "Tên sạch\x00", 1, 10000, 10000),
    mk("3", "ONLY_CTRL_CODE", "\x01\x08\x1F\uD800", 1, 15000, 15000)
  ]);
  assert.equal(r5.rows.length, 2);
  const mergedClean = r5.rows.find(g => g.name === "Tên sạch");
  assert.ok(mergedClean && mergedClean.amt === 20000 && mergedClean.qty === 2);
  const fallbackRow = r5.rows.find(g => g.code === "ONLY_CTRL_CODE");
  assert.ok(fallbackRow && fallbackRow.name === "ONLY_CTRL_CODE" && fallbackRow.amt === 15000);
});

test("25. parseXlsxToTSV & parseSpreadsheetMLToTSV: fractional seconds, Standard/General exclusion, date1904, and non-ss namespace attributes", async () => {
  const ab = buildTestXlsxBuffer({
    date1904: true,
    numFmts: [
      { id: 165, code: "yyyy-mm-dd hh:mm:ss.000" },
      { id: 166, code: "dd/mm/yyyy hh:mm:ss.0" },
      { id: 167, code: "Standard" },
      { id: 168, code: "General" },
      { id: 169, code: "ddmmyyyy" },
      { id: 170, code: "hh:mm:ss.000" }
    ],
    cellXfs: [165, 166, 167, 168, 169, 170],
    sheets: [{
      name: "EdgeFormats",
      rows: [{
        r: 1,
        cells: [
          { ref: "A1", s: 0, v: 44895.5 },
          { ref: "B1", s: 1, v: 44895.5 },
          { ref: "C1", s: 2, v: 44895.5 },
          { ref: "D1", s: 3, v: 44895.5 },
          { ref: "E1", s: 4, v: 44895 },
          { ref: "F1", s: 5, v: 0.5 }
        ]
      }]
    }]
  });
  const cols = (await sb.parseXlsxToTSV(ab)).split("\t");
  assert.equal(cols[0], "01/12/2026 12:00");
  assert.equal(cols[1], "01/12/2026 12:00");
  assert.equal(cols[2], "44895.5", "Standard formatCode must NOT format numbers as dates");
  assert.equal(cols[3], "44895.5", "General formatCode must NOT format numbers as dates");
  assert.equal(cols[4], "01/12/2026", "date1904 serial 44895 must resolve to 01/12/2026");
  assert.equal(cols[5], "0.5", "Time-only fractional-second format must stay raw");

  const xXml = `<?xml version="1.0"?>
    <x:Workbook xmlns:x="urn:schemas-microsoft-com:office:spreadsheet">
      <x:Worksheet x:Name="S1"><x:Table>
        <x:Row>
          <x:Cell x:MergeAcross="2"><x:Data x:Type="String">XM3</x:Data></x:Cell>
          <x:Cell><x:Data x:Type="Number">888</x:Data></x:Cell>
        </x:Row>
        <x:Row>
          <x:Cell x:Index="4"><x:Data x:Type="Number">999</x:Data></x:Cell>
        </x:Row>
      </x:Table></x:Worksheet>
    </x:Workbook>`;
  const xOut = await sb.readReportFileToText(new File([xXml], "xns.xml"));
  assert.equal(xOut, "XM3\t\t\t888\n\t\t\t999");
});

test("26. detectReportDateFromText: 'In ngày', single-line range, col-A range past line 80, and 14-digit YYYYMMDDHHMMSS", () => {
  // 26a. "In ngày: 06/12/2026" and "Thời gian in:" must be stripped so col-A tx date wins
  const dInNgay = sb.detectReportDateFromText(["In ngày: 06/12/2026", "Thời gian in: 07/12/2026 09:00", "01/12/2026\tA\t1000"], "");
  assert.deepEqual({ day: dInNgay.day, month: dInNgay.month, year: dInNgay.year, source: dInNgay.source }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch" });

  // 26b. Single-line range without "Đến ngày"
  const dSingleRange = sb.detectReportDateFromText(["Từ ngày: 01/12/2026 - 03/12/2026"], "");
  assert.equal(dSingleRange.isRange, true);
  assert.deepEqual({ ...dSingleRange.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...dSingleRange.toDate }, { day: 3, month: 12, year: 2026 });

  // 26c. Col-A multi-day transition after line 80
  const longLines = ["Ngày\tSố tiền", ...Array(82).fill("01/12/2026\t1000"), "02/12/2026\t2000"];
  const dLong = sb.detectReportDateFromText(longLines, "");
  assert.equal(dLong.isRange, true);
  assert.equal(dLong.fromDate.day, 1);
  assert.equal(dLong.toDate.day, 2);

  // 26d. Unseparated 14-digit timestamp YYYYMMDDHHMMSS vs invalid time
  const dTs = sb.detectReportDateFromText([], "data_20261206095841.xlsx");
  assert.deepEqual({ day: dTs.day, month: dTs.month, year: dTs.year, source: dTs.source }, { day: 6, month: 12, year: 2026, source: "tên file" });
  assert.equal(sb.detectReportDateFromText([], "data_20261206999999.xlsx"), null);
});

test("27. BCCS2 edge placeholder pipe headers do not create fake unknown staff or leak to preceding staff", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const edges = [
    "2200240005 | - - null",
    "2200240005 | - - -",
    "2200240005 | null_HNI_NVBH - null",
    "2200240005 | null",
    "2200240005 |  -  ",
    "2200240005 | (null) - N/A"
  ];
  for (const h of edges) {
    assert.equal(sb.isBccsPipeHeaderStr(h), true, `Expected pipe header: ${h}`);
    assert.equal(sb.extractBccsUserInfo(h), null, `Expected null user info: ${h}`);
    assert.equal(sb.matchStaffIndex(h, m, 1), -1, `Expected -1 staff match: ${h}`);
    assert.equal(sb.extractUnknownStaffInfo(h, [h], -1, m, 1), null, `Expected null unknown info: ${h}`);
  }
  assert.ok(sb.extractBccsUserInfo("2200240005 | ANHNV901_HNI_NVBH_DLXNK - null"), "Valid user with null fullName must still match");

  const lines = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | TRANGNV903_HNI_NVBH_DLXNK - Nguyễn Thu Trang\t\t\t50000",
    "CTV/ĐL làm dịch vụ\t\t\t50000",
    ...edges.flatMap((h, i) => [
      `${h}\t\t\t99000`,
      "CTV/ĐL làm dịch vụ\t\t\t99000",
      `1\tDS_DD\tĐổi sim ${i}\t99000`
    ]),
    "TỔNG CỘNG\t\t\t50000"
  ];
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_edge.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = lines.join("\n");
  await sb.processUploadedReport();

  assert.equal(vm.runInContext("pendingImportState", sb), null, "Placeholder headers must not open extraStaffModal");
  assert.equal(m.days[1].vals.dv098[2], 50000, "Trang must remain 50,000 without any leak");
});

test("28. Staff 0-row upload via processSmartMultiFiles reports status='info' (reconciled_only), not 'warn'", async () => {
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const ddmmyyyy = `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
  const m = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  const erpBuf = buildSyntheticErpPerStaffXlsx({ onlyTrang: true, fromDate: ddmmyyyy, toDate: ddmmyyyy });
  const ckBuf = buildSyntheticCkDvXlsx({ txDate: ddmmyyyy });
  const results = await sb.processSmartMultiFiles(td, [
    new File([erpBuf], "erp_trang.xlsx"),
    new File([ckBuf], "ck_dv.xlsx")
  ]);
  const erpRes = results.find(r => r.name === "erp_trang.xlsx");
  assert.ok(erpRes && erpRes.status === "info", `Expected status='info', got ${JSON.stringify(erpRes)}`);
  assert.ok(m.days[td].sharedReports.erp && m.days[td].sharedReports.erp.text.includes("700101"));
});

test("29. Card detailText dynamic budget preserves HĐ CÀ THẺ & LOẠI THẺ inside 220 chars and sanitizes literal '|'", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const longSt = "SIÊU THỊ VIETTEL HNI23 ".repeat(5).trim();
  const longCust = "NGUYỄN THỊ KHÁCH HÀNG TÊN RẤT DÀI ĐỦ TÁM MƯƠI KÝ TỰ ĐỂ THỬ CẮT NGẮN ĐỘNG CHO ĐÚNG";
  const hdRef = "HNI23W84191201132134HFS_SPLIT_REF_20261201_99";
  const mp1 = "330135CM2612093959_EXTREME_LONG_MP_01";
  const cardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    `01/12/2026 14:30:05\t${mp1}\t${longSt}\t700101-Nguyễn Thu Trang Siêu Thị HNI23\t${longCust}\t${hdRef}\tTrả góp Payoo Online\t500000\t0`,
    `01/12/2026\tMP_PIPE_1\tHNI23 | 01\t700102-Lê Ngọc Toán\tCông ty ABC | CN Hà Nội\tHD_PIPE_1\tVNPay\t300000\t0`,
    "Tổng cộng\t\t\t\t\t\t\t800000\t0"
  ].join("\n");

  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_extreme.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardTsv;
  await sb.processUploadedReport();

  const d = m.days[1];
  const extItem = d.cardItems.find(it => it.amount === 500000);
  assert.ok(extItem);
  assert.ok(extItem.detail.length <= 220);
  const ep = extItem.detail.split("|").map(s => s.trim());
  assert.equal(ep.length, 7);
  assert.equal(ep[1], mp1);
  assert.equal(ep[5], hdRef, "HĐ CÀ THẺ must stay unclipped including _99");
  assert.equal(ep[6], "Trả góp Payoo Online", "LOẠI THẺ must not be dropped");

  const pipeItem = d.cardItems.find(it => it.amount === 300000);
  assert.ok(pipeItem);
  assert.equal(pipeItem.detail.split("|").length, 7, "Literal '|' inside cells must be sanitized");
  const slip = sb.getStaffSlipCardLines(d, "vnpay", 1);
  assert.equal(slip[0].text, "MP_PIPE_1 • Công ty ABC / CN Hà Nội • HD_PIPE_1");

  // Generic layout (no THU NGÂN column) must prioritize MÃ PHIẾU, HĐ CÀ THẺ, LOẠI THẺ before long KHÁCH HÀNG
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const genericTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    `02/12/2026\tMP_GEN_1\t${longSt}\t${longCust} 700102\t${hdRef}\tPayoo\t400000`
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_gen.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = genericTsv;
  await sb.processUploadedReport();
  const genPool = m2.days[2].cardPool[0];
  assert.ok(genPool && genPool.detail.length <= 220);
  assert.ok(genPool.detail.includes("MP_GEN_1") && genPool.detail.includes(hdRef) && genPool.detail.includes("Payoo"));
});

test("30. buildMonthSearchCorpus cacheKey isolates Manager vs Staff/Preview/ActAsStaff without cache clear or saveDB", () => {
  const m = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  const d = m.days[3];
  d.vals.erp[0] = 5000000;
  d.vals.erp[1] = 12000000;
  d.cardItems = [
    { id: "c0", key: "vnpay", staffIdx: 0, amount: 1000000, detail: "Own card" },
    { id: "c2", key: "vnpay", staffIdx: 2, amount: 2000000, detail: "Colleague card" }
  ];
  d.ckDvReport = {
    total: 500000, count: 1, fileName: "ck.xlsx", uploadedAt: sb.Date.now(),
    items: [{ date: "03/12/2026", counterAcc: "1", ref: "FT1", desc: "CK secret", amount: 500000 }],
    excludedItems: [], excludedTotal: 0
  };
  d.bccsCcqItems = [
    { id: "ccq0", label: "CCQ Phuong", amount: 50000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "ccq1", label: "CCQ Toan", amount: 60000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }
  ];
  d.nopN1_ERP = 900000;
  d.note = "Mật khẩu quản lý nội bộ";
  d.staffNotes[0] = "Note của Phương";
  d.staffNotes[1] = "Note bí mật của Toán";
  d.dayLog = [{ ts: 1000, time: "10:00", who: "QL", msg: "Log quản lý" }];

  // Warm cache in Manager mode
  const mgrCorpus = sb.buildMonthSearchCorpus();
  assert.ok(mgrCorpus.some(it => it.subType === "note"));
  assert.ok(mgrCorpus.some(it => it.subType === "ck_dv"));

  // Switch directly to Staff slot 0 WITHOUT clearing cache or calling saveDB
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  const staffCorpus = sb.buildMonthSearchCorpus();
  assert.equal(staffCorpus.some(it => it.subType === "note" || it.subType === "nop_n1" || it.subType === "ck_dv" || it.subType === "day_log"), false);
  assert.equal(staffCorpus.some(it => it.staffIdx === 1 || it.staffIdx === 2), false, "Colleague items must be excluded");
  assert.ok(staffCorpus.some(it => it.subType === "val" && it.staffIdx === 0));
  assert.ok(staffCorpus.some(it => it.subType === "card" && it.staffIdx === 0));
  assert.ok(staffCorpus.some(it => it.subType === "staff_note" && it.staffIdx === 0));
  assert.ok(staffCorpus.some(it => it.subType === "bccs_ccq" && it.staffIdx === 0));

  // Verify managerPreviewStaffMode & managerActAsStaffSlot isolation
  vm.runInContext(`cloudUser = { uid: "m1", email: "ql@hni23.vn" }; cloudServerRole = "manager"; cloudStaffPinnedSlot = null; managerPreviewStaffMode = true; staffSelfEditCtx.erpCode = "842100";`, sb);
  const previewCorpus = sb.buildMonthSearchCorpus();
  assert.equal(previewCorpus.some(it => it.staffIdx === 1 || it.staffIdx === 2 || it.subType === "note" || it.subType === "ck_dv" || it.subType === "day_log"), false);

  vm.runInContext(`managerPreviewStaffMode = false; staffSelfEditCtx.erpCode = ""; managerActAsStaffSlot = 0;`, sb);
  const actAsCorpus = sb.buildMonthSearchCorpus();
  assert.equal(actAsCorpus.some(it => it.staffIdx === 1 || it.staffIdx === 2 || it.subType === "note" || it.subType === "ck_dv" || it.subType === "day_log"), false);
});

test("31. mergeCardPoolInto deduplicates post-remap legacyId + newId collisions", () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  d.cardPool = [
    { id: "c_legacy_1", key: "vnpay", owner: 1, ownerName: "Toán", amount: 500000, detail: "Old detail" },
    { id: "c_new_1", key: "vnpay", owner: 1, ownerName: "", amount: 500000, detail: "New detail" }
  ];
  const added = sb.mergeCardPoolInto(d, [
    { id: "c_new_1", _legacyId: "c_legacy_1", key: "vnpay", owner: 1, ownerName: "Toán", amount: 500000, detail: "New detail" }
  ]);
  assert.equal(added, 1);
  assert.equal(d.cardPool.length, 1);
  assert.equal(d.cardPool[0].id, "c_new_1");
  assert.equal(d.cardPool[0].ownerName, "Toán");
});

test("32. CCQ 1-to-1 matching: duplicate-sig legacy items reconcile cleanly AND partial/0-row uploads append 2nd identical CCQ row", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  // 32a. Two identical-sig legacy CCQ items applied to slot 0 and slot 4
  d.vals.dv098[0] = 55000;
  d.vals.dv098[4] = 220000; // 165,000 + 55,000
  d.bccsCcqItems = [
    { id: "leg_ccq_1", label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "leg_ccq_2", label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: 4, status: "applied", applied: true }
  ];

  const bccsTwoIdentical = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh\t\t\t165000",
    "CTV/ĐL làm dịch vụ\t\t\t165000",
    "2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "Chuyển chủ quyền không cấp SIM\t\t\t55000",
    "Chuyển chủ quyền không cấp SIM\t\t\t55000",
    "TỔNG CỘNG\t\t\t475000"
  ].join("\n");

  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_ccq_dup.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsTwoIdentical;
  await sb.processUploadedReport();

  assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').dataset.status, "ok");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').dataset.status, "ok");

  // Apply only slot 3 (partial reconcile) -> must preserve both applied items
  const chk3 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]');
  chk3.checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d.bccsCcqItems.length, 2);
  assert.equal(d.bccsCcqItems[0].assignedStaffIdx, 0);
  assert.equal(d.bccsCcqItems[1].assignedStaffIdx, 4);

  // 32b. Partial <9-slot reconcile when d.bccsCcqItems has 1 row and incoming file adds a 2nd identical-sig row
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const d2 = m2.days[2];
  d2.vals.dv098[3] = 100000;
  d2.vals.dv098[4] = 165000;
  const ccq1Id = "ccq_" + sb.sha256Hex(`55000|3|chuyen chu quyen khong cap sim`).slice(0, 14);
  d2.bccsCcqItems = [
    { id: ccq1Id, label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  vm.runInContext(`uploadContext = { day: 2, type: "bccs", fileName: "bccs_ccq_add2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsTwoIdentical;
  await sb.processUploadedReport();
  const chk3b = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="3"]');
  chk3b.checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d2.bccsCcqItems.length, 2, "2nd identical-sig CCQ row must be appended during partial reconcile");
  assert.notEqual(d2.bccsCcqItems[0].id, d2.bccsCcqItems[1].id);
  sb.closeBccsCcqModal();

  // 32c. Staff 0-row BCCS2 upload appends 2nd identical-sig CCQ row
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const m3 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  m3.days[td].bccsCcqItems = [
    { id: ccq1Id, label: "Chuyển chủ quyền không cấp SIM", amount: 55000, hintStaffIdx: 3, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  vm.runInContext(`uploadContext = { day: ${td}, type: "bccs", fileName: "bccs_ccq_staff0.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsTwoIdentical;
  await sb.processUploadedReport();
  assert.equal(m3.days[td].bccsCcqItems.length, 2, "2nd identical-sig CCQ row must be appended in Staff 0-row upload");
});

// ==================== ITERATION 3 REGRESSION TESTS ====================

test("33. matchStaffIndex: exact BCCS2 account/full-name isolation prevents substring misattribution", async () => {
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });

  // All 5 adversarial substring pipe headers must return -1 (must NOT false-match slot 0 Phương or others)
  const shouldNotMatch = [
    "2200240005 | X_HNI_NVBH - null",
    "2200240005 | HNI_NVBH - null",
    "2200240005 | DLXNK_TEMP - Trần Văn Mới",
    "2200240005 | AN_HNI_NVBH - Nguyễn Văn An",
    "2200240005 | null - Anh"
  ];
  for (const hdr of shouldNotMatch) {
    assert.equal(sb.matchStaffIndex(hdr, m, 1), -1, `Expected -1 for adversarial BCCS header: ${hdr}`);
  }

  // Exact BCCS username & >=2-word exact fullName still match accurately
  assert.equal(sb.matchStaffIndex("2200240005 | ANHNV901 - null", m, 1), 4, "Exact uShort ANHNV901 must match Đức Anh");
  assert.equal(sb.matchStaffIndex("2200240005 | PHUONGNV02 - null", m, 1), 0, "Exact uShort PHUONGNV02 must match Phương");
  assert.equal(sb.matchStaffIndex("2200240005 | PHUONG_NEW - Đinh Thanh Phương", m, 1), 0, "Exact >=2-word fullName must match Phương");

  // Plain BCCS token in staff.bccs matches incoming pipe header uShort
  m.staff[1].bccs = "TOANLN4";
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | TOANLN4_HNI - null", m, 1), 1);

  // Unique single-word "null - Anh" matches ONLY when uniquely matching e.nameNoAcc and !bShort && !bFull
  m.staff[5].name = "Anh";
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | null - Anh", m, 1), 5);
  m.staff[6].name = "Anh"; // duplicate -> ambiguous -> -1
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | null - Anh", m, 1), -1);

  // End-to-end BCCS2 import: Phương (100k) + DLXNK_TEMP (500k) + null - Anh (300k) must prompt 2 unknowns and NOT set Phương to 900k
  const m2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const bccsLines = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t100000",
    "CTV/ĐL làm dịch vụ\t\t\t100000",
    "2200240005 | DLXNK_TEMP - Trần Văn Mới\t\t\t500000",
    "CTV/ĐL làm dịch vụ\t\t\t500000",
    "2200240005 | null - Anh\t\t\t300000",
    "CTV/ĐL làm dịch vụ\t\t\t300000",
    "TỔNG CỘNG\t\t\t900000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_iso.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsLines;
  await sb.processUploadedReport();
  const pend = vm.runInContext("pendingImportState", sb);
  assert.ok(pend && pend.unknownList.length === 2, "Unknown BCCS headers must be routed to extraStaffModal");
  assert.equal(pend.knownSums.dv098[0], 100000, "Phương must stay 100,000 without absorbing unknown staff revenue");
  assert.equal(m2.days[1].vals.dv098[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
});

test("34. readReportFileToText & flattenQuotedCsvNewlines: TSV/UTF-16LE inch marks (15\", 24\") do not collapse lines while multiline CSV works", async () => {
  const tsvProd = [
    "BÁO CÁO TỔNG HỢP BÁN HÀNG",
    "STT\tMÃ SẢN PHẨM\tTÊN SẢN PHẨM\tSL XUẤT\tSL TRẢ\tDOANH THU",
    '1\tLAP15\tLaptop Dell 15"\t1\t0\t15000000',
    '2\tMON24\tMonitor 24"\t2\t0\t30000000',
    "Tổng cộng\t\t\t3\t0\t45000000"
  ].join("\n");
  const outTsv = await sb.readReportFileToText(new File([tsvProd], "tong_hop.tsv"));
  const prodLines = outTsv.split(/\r?\n/).filter(l => l.trim());
  assert.equal(prodLines.length, 5);
  const parsedProd = sb.parseErpProductSummary(prodLines);
  assert.equal(parsedProd.itemCount, 2);
  assert.equal(parsedProd.itemsSum, 45000000);

  // UTF-16LE .txt TSV export with CRLF & inch mark in staff row
  const txtStaff = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    '1\t842100\tPhương 15"\t5000000',
    "2\t700102\tToán\t3000000"
  ].join("\r\n");
  const leBuf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(txtStaff, "utf16le")]);
  const outTxt = await sb.readReportFileToText(new File([leBuf], "erp_unicode.txt"));
  assert.equal(outTxt.split("\n").length, 3);
  assert.ok(outTxt.includes("2\t700102\tToán\t3000000"));

  // Unquoted inch mark in CSV must not flip inQ, while quoted multiline CSV still flattens
  const mixedCsv = '1,Laptop Dell 15",15000000\n2,"Khách hàng\nNộp tiền",30000000';
  const flatCsv = await sb.readReportFileToText(new File([mixedCsv], "mixed.csv"));
  assert.deepEqual(flatCsv.split("\n"), [
    '1,Laptop Dell 15",15000000',
    '2,"Khách hàng Nộp tiền",30000000'
  ]);
});

test("35. buildHd098FromLines: blank L4 2nd subcats, unknown/Bán thiết bị siblings, L4 offsetting subcats, and trailing colon headers", () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 35a. Blank-subtotal CTV/ĐL with 2nd Level-3 subcat containing Level-4 nesting (Sim trắng -> Sim trắng 4G & Mặt hàng no-serial -> Sim trắng)
  const rA1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000),
    mk("Sim trắng", "", "", "", "", ""),
    mk("Sim trắng 4G", "", "", "", "", ""),
    mk("2", "SIM4G", "Phôi sim 4G", 1, 15000, 15000)
  ]);
  assert.deepEqual(rA1.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000], ["SIM4G", 15000]]);

  const rA2 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Mặt hàng no-serial", "", "", "", "", ""),
    mk("Sim trắng", "", "", "", "", ""),
    mk("2", "SIMT", "Sim trắng", 1, 25000, 25000)
  ]);
  assert.deepEqual(rA2.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["SIMT", 25000]]);

  // 35b. Blank-subtotal CTV/ĐL followed by "Bán thiết bị viễn thông" OR arbitrary unknown sibling with non-zero own subtotal + direct item
  const rB1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_DD", "Đổi sim", 1, 40000, 40000),
    mk("Bán thiết bị viễn thông", "", "", 1, "", 200000),
    mk("2", "TB_01", "Router Wifi", 1, 200000, 200000),
    mk("Xyz lạ ngoài 098", "", "", 1, "", 300000),
    mk("3", "XYZ_01", "Hàng lạ", 1, 300000, 300000)
  ]);
  assert.deepEqual(rB1.rows.map(g => [g.code, g.amt]), [["DS_DD", 40000]]);

  // 35c. Non-blank CTV/ĐL: Level-4 nested offsetting +50k/-50k stays AND Bán thiết bị / unknown sibling +100k/-100k is excluded
  const rC = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Subcat 1", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Subcat 2", "", "", 0, "", 0),
    mk("Subcat 2 - Nhóm con L4", "", "", 0, "", 0),
    mk("2", "SIM_A", "Sim A", 2, 25000, 50000),
    mk("3", "SIM_B", "Sim B", -2, 25000, -50000),
    mk("Bán thiết bị viễn thông", "", "", 0, "", 0),
    mk("4", "TB_SALE", "Thiết bị bán", 1, 100000, 100000),
    mk("5", "TB_RET", "Thiết bị trả", -1, 100000, -100000),
    mk("Nhóm ngoài lạ hoàn toàn", "", "", 0, "", 0),
    mk("6", "EXT_A", "Ngoài A", 1, 100000, 100000),
    mk("7", "EXT_B", "Ngoài B", -1, 100000, -100000)
  ]);
  assert.deepEqual(rC.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000], ["SIM_A", 50000], ["SIM_B", -50000]]);
  assert.equal(rC.totalReport, 50000);

  // 35d. Trailing colon on "CTV/ĐL làm dịch vụ:" and "Dịch vụ SME:" (both orders)
  const rD1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ:", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT:", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Dịch vụ SME:", "", "", 1, "", 200000),
    mk("2", "SME_1", "SME 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(rD1.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000]]);
  assert.equal(rD1.totalReport, 50000);

  const rD2 = sb.buildHd098FromLines([
    ...hdr,
    mk("Dịch vụ SME:", "", "", 1, "", 200000),
    mk("1", "SME_1", "SME 1", 1, 200000, 200000),
    mk("CTV/ĐL làm dịch vụ:", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT:", "", "", 1, "", 50000),
    mk("2", "DS_DD", "Đổi sim", 1, 50000, 50000)
  ]);
  assert.deepEqual(rD2.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000]]);
  assert.equal(rD2.totalReport, 50000);
});

test("36. detectReportDateFromText: time-before-ngày print headers, 'Từ ngày... Đến:' range, >10000 col-A scan, and 12-digit YYYYMMDDHHMM", () => {
  // 36a. Time before "ngày" in Lúc in / Thời gian in must be stripped
  const dLucIn = sb.detectReportDateFromText(["Lúc in: 09:58:41 ngày 06/12/2026", "01/12/2026\tA\t1000"], "");
  const dTgIn = sb.detectReportDateFromText(["Thời gian in: 09:58 ngày 06/12/2026", "01/12/2026\tA\t1000"], "");
  assert.deepEqual({ day: dLucIn.day, month: dLucIn.month, year: dLucIn.year, source: dLucIn.source, isRange: dLucIn.isRange }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false });
  assert.deepEqual({ day: dTgIn.day, month: dTgIn.month, year: dTgIn.year, source: dTgIn.source, isRange: dTgIn.isRange }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false });

  // 36b. Single-line range without repeated "ngày" on Đến:
  const dTabRange = sb.detectReportDateFromText(["Từ ngày:\t01/12/2026\tĐến:\t03/12/2026"], "");
  assert.equal(dTabRange.isRange, true);
  assert.deepEqual({ ...dTabRange.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...dTabRange.toDate }, { day: 3, month: 12, year: 2026 });

  const dDashDen = sb.detectReportDateFromText(["Từ ngày: 01/12/2026 - Đến: 03/12/2026"], "");
  assert.equal(dDashDen.isRange, true);
  assert.equal(dDashDen.toDate.day, 3);

  // 36c. Col-A multi-day transition past row 10,000
  const bigLines = ["Ngày\tSố tiền", ...Array(10005).fill("01/12/2026\t1000"), "02/12/2026\t2000"];
  const dBig = sb.detectReportDateFromText(bigLines, "");
  assert.equal(dBig.isRange, true);
  assert.equal(dBig.fromDate.day, 1);
  assert.equal(dBig.toDate.day, 2);

  // 36d. 12-digit YYYYMMDDHHMM timestamp
  const d12 = sb.detectReportDateFromText([], "data_202612060958.xlsx");
  assert.deepEqual({ day: d12.day, month: d12.month, year: d12.year, source: d12.source, isRange: d12.isRange }, { day: 6, month: 12, year: 2026, source: "tên file", isRange: false });
  assert.equal(sb.detectReportDateFromText([], "data_202612062599.xlsx"), null);
});

test("37. parseSpreadsheetMLToTSV ignores <Comment><Data> in empty and populated <Cell> elements", async () => {
  const xmlWithComments = `<?xml version="1.0"?>
    <ns0:Workbook xmlns:ns0="urn:schemas-microsoft-com:office:spreadsheet">
      <ns0:Worksheet ns0:Name="S1"><ns0:Table>
        <ns0:Row>
          <ns0:Cell><ns0:Data ns0:Type="String">A</ns0:Data></ns0:Cell>
          <ns0:Cell><ns0:Comment><ns0:Data>SecretComment</ns0:Data></ns0:Comment></ns0:Cell>
          <ns0:Cell><ns0:Data ns0:Type="Number">100</ns0:Data></ns0:Cell>
        </ns0:Row>
        <ns0:Row>
          <ns0:Cell><ns0:Comment><ns0:Data>NoteOnly</ns0:Data></ns0:Comment><ns0:Data ns0:Type="String">RealValue</ns0:Data></ns0:Cell>
          <ns0:Cell><ns0:Data ns0:Type="Number">200</ns0:Data></ns0:Cell>
        </ns0:Row>
      </ns0:Table></ns0:Worksheet>
    </ns0:Workbook>`;
  const out = await sb.readReportFileToText(new File([xmlWithComments], "comments.xml"));
  assert.equal(out, "A\t\t100\nRealValue\t200");
});

test("38. mergeCardPoolInto keeps owner/ownerName coherent and deduplicates d.cardItems after legacy ID remap", async () => {
  // 38a. Coherent owner/ownerName when merging legacy + new entries
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  d.cardPool = [
    { id: "c_legacy_2", key: "payoo", owner: -1, ownerName: "Tạm", amount: 300000, detail: "Old" },
    { id: "c_new_2", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }
  ];
  sb.mergeCardPoolInto(d, [
    { id: "c_new_2", _legacyId: "c_legacy_2", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }
  ]);
  assert.equal(d.cardPool.length, 1);
  assert.equal(d.cardPool[0].owner, 1);
  assert.equal(d.cardPool[0].ownerName, "Toán", "Unassigned legacy ownerName must NOT bleed onto matched owner");

  // Two distinct owners: non-legacy entry wins coherently for BOTH owner and ownerName regardless of order
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const d2 = m2.days[2];
  d2.cardPool = [
    { id: "c_legacy_3", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "Old" },
    { id: "c_new_3", key: "payoo", owner: 4, ownerName: "Đức Anh", amount: 300000, detail: "New" }
  ];
  sb.mergeCardPoolInto(d2, [
    { id: "c_new_3", _legacyId: "c_legacy_3", key: "payoo", owner: 4, ownerName: "Đức Anh", amount: 300000, detail: "New" }
  ]);
  assert.equal(d2.cardPool.length, 1);
  assert.equal(d2.cardPool[0].owner, 4);
  assert.equal(d2.cardPool[0].ownerName, "Đức Anh");

  // 38b. d.cardItems deduplicated after legacyId -> newId remap (keeps entry that originally had newId)
  d2.cardItems = [
    { id: "c_legacy_3", key: "payoo", staffIdx: 4, amount: 300000, detail: "Old" },
    { id: "c_new_3", key: "payoo", staffIdx: 1, amount: 300000, detail: "New" }
  ];
  sb.mergeCardPoolInto(d2, [
    { id: "c_new_3", _legacyId: "c_legacy_3", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }
  ]);
  assert.equal(d2.cardItems.length, 1, "d.cardItems must collapse duplicate remapped IDs");
  assert.equal(d2.cardItems[0].id, "c_new_3");
  assert.equal(d2.cardItems[0].staffIdx, 1);
});

// ==================== ITERATION 4 (GEN 2) REGRESSION TESTS ====================

test("39. matchStaffIndex & extractBccsUserInfo: ERP/Card Vòng 3 anti-theft, Vòng 2 priority split, accented/longest ranking, dayNum>=1 fullName, erpHashes underscore, A_ user", async () => {
  // 39a. End-to-end ERP Vòng 3 anti-theft (headered AND headerless)
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.staff[5] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);

  const erpHeadered = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t842100\tĐinh Thanh Phương\t1000000",
    "2\t999999\tNguyễn Văn Phương\t7000000",
    "3\t848888\tHoàng Văn An\t500000",
    "4\t849999\tPhạm Thị Trang\t300000",
    "TỔNG CỘNG\t\t\t8800000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_antitheft.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpHeadered;
  await sb.processUploadedReport();
  const erpPend = vm.runInContext("pendingImportState", sb);
  assert.ok(erpPend && erpPend.unknownList.length === 3, "Colleagues sharing given names with unknown ERP codes must NOT be stolen");
  assert.equal(erpPend.knownSums.erp[0], 1000000);
  assert.equal(erpPend.knownSums.erp[2], 0);
  assert.equal(erpPend.knownSums.erp[5], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // Headerless ERP fallback (.join("\t") preserves column separation)
  const erpHeaderless = [
    "1\t842100\tĐinh Thanh Phương\t1000000",
    "2\t999999\tNguyễn Văn Phương\t7000000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_nohdr.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpHeaderless;
  await sb.processUploadedReport();
  const erpPend2 = vm.runInContext("pendingImportState", sb);
  assert.ok(erpPend2 && erpPend2.unknownList.length === 1 && erpPend2.unknownList[0].erpCode === "999999");
  assert.equal(erpPend2.knownSums.erp[0], 1000000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // 39b. End-to-end Card Vòng 3 anti-theft + generic Card layout without THU NGÂN
  const cardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "01/12/2026\tMP1\t330135\t842100-Đinh Thanh Phương\tKH1\tFT1\tVNPay\t200000\t0",
    "01/12/2026\tMP2\t330135\t999999 - Nguyễn Văn Phương\tKH2\tFT2\tPayoo\t500000\t0",
    "01/12/2026\tMP3\t330135\tTrần Quốc Dũng\tKH3\tFT3\tPayoo\t400000\t0",
    "01/12/2026\tMP4\t330135\t849999-Trần Quốc An\tKH4\tFT4\tPayoo\t300000\t0",
    "01/12/2026\tMP5\t330135\tTrần Quốc An\tKH5\tFT5\tPayoo\t150000\t0"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_antitheft.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardTsv;
  await sb.processUploadedReport();
  const cardPend = vm.runInContext("pendingImportState", sb);
  assert.ok(cardPend && cardPend.unknownList.length === 4, "All 4 unknown Card cashiers must go to extraStaffModal");
  assert.equal(cardPend.knownSums.vnpay[0], 200000);
  assert.equal(cardPend.knownSums.payoo[3], 0);
  assert.equal(cardPend.knownSums.payoo[5], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mGen = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const genericCard = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tNV\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "02/12/2026\tMP1\t330135-HNI23\tToán\tChị Lan\tFT1\tPayoo\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_gen2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = genericCard;
  await sb.processUploadedReport();
  assert.equal(mGen.days[2].vals.payoo[1], 500000, "500000/330135/Chị Lan must NOT trigger false contradiction in generic Card");

  // 39c. Explicit ERP code vs unconfigured ERP slot + 5-digit / NV_ unknown extractor
  assert.equal(sb.matchStaffIndex("849999 - An", m, 1), -1, "Configured ERP code slot rejects conflicting 849999");
  m.staff[5] = { name: "An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("849999 - An", m, 1), 5, "Unconfigured ERP slot still matches name-only input");

  const unk5 = sb.extractUnknownStaffInfo("12345 - Nguyễn Văn Mới", ["12345 - Nguyễn Văn Mới"], -1, m, 1, { codeColIdx: 0, nameColIdx: 0 });
  assert.equal(unk5.erpCode, "12345");
  assert.equal(unk5.fullName, "Nguyễn Văn Mới");
  const unkNv = sb.extractUnknownStaffInfo("NV849999 - Trần Văn Mới", ["NV849999 - Trần Văn Mới", "100000"], 1, m, 1);
  assert.equal(unkNv.erpCode, "849999");
  assert.equal(unkNv.fullName, "Trần Văn Mới");

  // 39d. Vòng 2 priority split & middle-name anti-hijack
  const mV2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  mV2.staff[0] = { name: "Anh", fullName: "Lê Thị Ánh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANH_HNI_NVBH - Lê Thị Ánh" };
  mV2.staff[4] = { name: "Đức Anh", fullName: "Nguyễn Đức Anh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANHND2_HNI_NVBH - Nguyễn Đức Anh" };
  mV2.staff[6] = { name: "Vân", fullName: "Phạm Thị Vân", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "2200240005 | VAN_HNI_NVBH - Phạm Thị Vân" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Đức Anh", mV2, 1), 4);
  assert.equal(sb.matchStaffIndex("Đức Anh", mV2, 1), 4);
  assert.equal(sb.matchStaffIndex("Anh", mV2, 1), 0);
  assert.equal(sb.matchStaffIndex("ANH_HNI_NVBH", mV2, 1), 0);
  assert.equal(sb.matchStaffIndex("849999 - Nguyễn Văn An", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn Bình", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyen Van Binh", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("Văn", mV2, 1), -1);
  assert.equal(sb.matchStaffIndex("VAN", mV2, 1), 6);

  mV2.staff[0] = { name: "Ánh", fullName: "Lê Thị Ánh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANH_HNI_NVBH - Lê Thị Ánh" };
  mV2.staff[1] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Anh", mV2, 1), 1, "Pure-letter uShort 'anh' must NOT hijack Slot 1 exact display name 'Anh'");

  // 39e. Accented, longest-name, role-prefix accent isolation, and tie ambiguity
  const mRank = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  for (let i = 0; i < 9; i++) mRank.staff[i] = { name: `NV ${i + 1}`, fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[0] = { name: "An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[1] = { name: "Đức An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[2] = { name: "Ánh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[3] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[4] = { name: "Dũng", fullName: "Chu Việt Dũng", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Đức An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("Nguyen Duc An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Đức An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyen Duc An", mRank, 1), 1);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn Anh", mRank, 1), 3);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Văn Anh", mRank, 1), 3);
  assert.equal(sb.matchStaffIndex("Anh", mRank, 1), 3);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn Ánh", mRank, 1), 2);
  assert.equal(sb.matchStaffIndex("Ánh", mRank, 1), 2);
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mRank, 1), 4, "Role prefix accents must not block unaccented full name");

  // Tie ambiguity -> -1
  mRank.staff[5] = { name: "Nguyễn Thị Ánh", fullName: "Nguyễn Thị Ánh", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[6] = { name: "Nguyễn Thị Anh", fullName: "Nguyễn Thị Anh", erpCode: "", erpHashes: [], bccs: "" };
  mRank.staff[7] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyen Thi Anh", mRank, 1), -1);
  assert.equal(sb.matchStaffIndex("Anh", mRank, 1), -1);

  // 39f. dayNum=1 fullName preservation (real + mocked blank getEffectiveStaffForDay), dayStaffOverrides isolation, NV_842100, A_HNI_NVBH, N/A
  const mDay = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  mDay.staff[5] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Trần Văn An", mDay, 1), -1);

  const origGetEff = sb.getEffectiveStaffForDay;
  try {
    vm.runInContext(`getEffectiveStaffForDay = (mObj, dNum, idx) => { const b = mObj.staff[idx] || {}; return { name: b.name || "", fullName: "", erpCode: b.erpCode || "", erpHashes: b.erpHashes || [], bccs: b.bccs || "", isDayTemp: false }; }; matchStaffPrepCache.clear();`, sb);
    assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Trần Văn An", mDay, 1), -1, "Defensive fallback must preserve base.fullName when !isDayTemp");
  } finally {
    sb.getEffectiveStaffForDay = origGetEff;
    vm.runInContext("matchStaffPrepCache.clear()", sb);
  }
  mDay.days[1].dayStaffOverrides["5"] = { name: "Bình", fullName: "", erpCode: "998866" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Văn Bình", mDay, 1), 5, "Explicit dayStaffOverrides must NOT inherit base.fullName");

  mDay.staff[0].erpCode = "";
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("NV_842100", mDay, 1), 0);
  assert.equal(sb.matchStaffIndex("NV842100", mDay, 1), 0);

  const aInfo = sb.extractBccsUserInfo("2200240005 | A_HNI_NVBH - Nguyễn Văn A");
  assert.deepEqual({ userFull: aInfo.userFull, userShort: aInfo.userShort, fullName: aInfo.fullName }, { userFull: "A_HNI_NVBH", userShort: "A", fullName: "Nguyễn Văn A" });
  mDay.staff[7] = { name: "A", fullName: "Nguyễn Văn A", erpCode: "", erpHashes: [], bccs: "2200240005 | A_HNI_NVBH - Nguyễn Văn A" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | A_HNI_NVBH - null", mDay, 1), 7);
  assert.equal(sb.matchStaffIndex("2200240005 | A_OTHER - Trần Văn A", mDay, 1), -1);
  ["N/A", "na", "n-a", "n.a", "null", "undefined", "none"].forEach(tok => assert.equal(sb.isPlaceholderBccsToken(tok), true));
  ["a", "n"].forEach(tok => assert.equal(sb.isPlaceholderBccsToken(tok), false));
});

test("40. splitReportLine atFieldStart & readReportFileToText structural TSV vs CSV with inch marks and quoted tabs", async () => {
  // 40a. Direct splitReportLine tests
  assert.deepEqual([...sb.splitReportLine('1,LAP15,Laptop Dell 15",1,0,15000000')], ["1", "LAP15", 'Laptop Dell 15"', "1", "0", "15000000"]);
  assert.deepEqual([...sb.splitReportLine('1;842100;Phương 15";5000000')], ["1", "842100", 'Phương 15"', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"Laptop 15"" Pro",5000000')], ["1", 'Laptop 15" Pro', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"Laptop 15\\" Pro",5000000')], ["1", 'Laptop 15" Pro', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"Laptop 15\\"",5000000')], ["1", 'Laptop 15"', "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,"C:\\dir\\",5000000')], ["1", "C:\\dir\\", "5000000"]);
  assert.deepEqual([...sb.splitReportLine('1,A,"mô tả\t1",1000')], ["1", "A", "mô tả\t1", "1000"]);
  assert.deepEqual([...sb.splitReportLine('1;A;"mô tả\t1";1000')], ["1", "A", "mô tả\t1", "1000"]);
  assert.deepEqual([...sb.splitReportLine('1\tSP1\t"55 inch TV\t1000')], ["1", "SP1", '"55 inch TV', "1000"]);
  assert.deepEqual([...sb.splitReportLine('"55 inch TV\tSP1\t1000')], ['"55 inch TV', "SP1", "1000"]);
  assert.deepEqual([...sb.splitReportLine('1\t"55 inch\t"65 inch\t1000')], ["1", '"55 inch', '"65 inch', "1000"]);

  // 40b. End-to-end CSV with 15" + multiline quoted fields
  const prodCsv = [
    "BÁO CÁO TỔNG HỢP BÁN HÀNG",
    "STT,MÃ SẢN PHẨM,TÊN SẢN PHẨM,SL XUẤT,SL TRẢ,DOANH THU",
    '1,LAP15,Laptop Dell 15",1,0,15000000',
    '2,MON24,"Khách hàng\nNộp tiền",2,0,30000000',
    "Tổng cộng,,,3,0,45000000"
  ].join("\n");
  const prodOut = await sb.readReportFileToText(new File([prodCsv], "prod_inch.csv"));
  const prodParsed = sb.parseErpProductSummary(prodOut.split("\n").filter(Boolean));
  assert.equal(prodParsed.itemCount, 2);
  assert.equal(prodParsed.itemsSum, 45000000);

  const mCard = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const cardCsv = [
    "NGÀY,MÃ PHIẾU,SIÊU THỊ,THU NGÂN,KHÁCH HÀNG,HĐ CÀ THẺ,LOẠI THẺ,TIỀN THU,TIỀN CHI",
    '01/12/2026,MP1,HNI23,700101-Nguyễn Thu Trang,Mua Laptop 15",FT1,VNPay,5000000,0',
    '01/12/2026,MP2,HNI23,700102-Lê Ngọc Toán,"Khách\nVIP",FT2,Payoo,3000000,0'
  ].join("\n");
  const cardOut = await sb.readReportFileToText(new File([cardCsv], "card_inch.csv"));
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_inch.csv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardOut;
  await sb.processUploadedReport();
  assert.equal(mCard.days[1].vals.vnpay[2], 5000000);
  assert.equal(mCard.days[1].vals.payoo[1], 3000000);
  assert.equal(mCard.days[1].cardItems.length, 2);

  const mErp = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const erpCsv = [
    "STT,MÃ NHÂN VIÊN,HỌ TÊN NHÂN VIÊN,DOANH SỐ BÁN",
    '1,842100,Phương 15",5000000'
  ].join("\n");
  const erpOut = await sb.readReportFileToText(new File([erpCsv], "erp_inch.csv"));
  vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "erp_inch.csv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpOut;
  await sb.processUploadedReport();
  assert.equal(mErp.days[2].vals.erp[0], 5000000);

  // 40c. Structural TSV vs CSV detection
  const tsvQuotePrefixed = [
    "STT\tMÃ\tTÊN\tTIỀN",
    '1\tSP1\t"55 inch TV\t10000000',
    "2\tSP2\tChuột\t20000000",
    "Tổng cộng\t\t\t30000000"
  ].join("\n");
  assert.equal((await sb.readReportFileToText(new File([tsvQuotePrefixed], "excel_unicode.txt"))).split("\n").length, 4);

  const tsvTwoQuotesCommas = [
    "STT\tMÃ\tTÊN\tTIỀN",
    '1\tSP1\t"55 inch TV\t10000000',
    '2\tSP2\t"65 inch TV\t20000000',
    "3\tSP3, A\tPhụ kiện\t1000000"
  ].join("\n");
  assert.equal((await sb.readReportFileToText(new File([tsvTwoQuotesCommas], "excel_two_quotes.txt"))).split("\n").length, 4);

  const csvQuotedTabs = [
    "STT,MÃ,MÔ TẢ,TIỀN",
    '1,A,"mô tả\t1",1000',
    '2,B,"mô tả\t2",2000',
    '3,C,"dòng 1\ndòng 2",3000'
  ].join("\n");
  const csvOut = await sb.readReportFileToText(new File([csvQuotedTabs], "tabs_in_csv.csv"));
  assert.equal(csvOut.split("\n").length, 4);
  assert.deepEqual([...sb.splitReportLine(csvOut.split("\n")[1])], ["1", "A", "mô tả\t1", "1000"]);

  const csvMultilineContTabs = [
    "STT,MÃ,MÔ TẢ,TIỀN",
    '1,A,"dòng 1\ndòng 2\t1",1000',
    '2,B,"dòng 3\ndòng 4\t2",2000'
  ].join("\n");
  assert.equal((await sb.readReportFileToText(new File([csvMultilineContTabs], "cont_tabs.csv"))).split("\n").length, 3);
});

test("41. Card legacy ID remap: earliest cardClaims ts, single-entry owner=-1 cardPool update without overwriting owner>=0, and partial <9-slot reconcile consistency", async () => {
  // Compute real newId & legacyId using a long SIÊU THỊ Payoo 300k row
  const mId = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const singleCardRow = `01/12/2026\tMP_REMAP_1\t${longSt}\t700102-Lê Ngọc Toán\tKhách hàng Test\tHD_REMAP_1\tPayoo\t300000\t0`;
  const singleCardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    singleCardRow
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_id.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  const realNewId = mId.days[1].cardItems[0].id;
  const colsTmp = sb.splitReportLine(singleCardRow);
  const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
  const realLegacyId = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  assert.notEqual(realLegacyId, realNewId);

  // 41a. d.cardClaims earliest ts retained in commitImportPayload (including ts: 0)
  const mA = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dA = mA.days[1];
  dA.cardClaims[0] = [
    { id: realNewId, from: 1, ts: 2000 },
    { id: realLegacyId, from: 1, ts: 1000 }
  ];
  dA.cardClaims[2] = [{ id: realNewId, from: 1, ts: 1500 }];
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_claims.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  assert.equal(dA.cardClaims[0].length, 1);
  assert.equal(dA.cardClaims[0][0].id, realNewId);
  assert.equal(dA.cardClaims[0][0].ts, 1000);
  assert.deepEqual(sb.getPendingCardAdjByStaff(dA), [300000, -300000, 0, 0, 0, 0, 0, 0, 0]);

  const mZero = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const dZero = mZero.days[2];
  dZero.cardClaims[0] = [
    { id: realNewId, from: 1, ts: 2000 },
    { id: realLegacyId, from: 1, ts: 0 }
  ];
  sb.mergeCardPoolInto(dZero, [{ id: realNewId, _legacyId: realLegacyId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" }]);
  assert.equal(dZero.cardClaims[0].length, 1);
  assert.equal(dZero.cardClaims[0][0].ts, 0, "ts: 0 must beat ts: 2000");

  // 41b. Single-entry d.cardPool owner: -1 update & owner >= 0 protection
  const mB = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dB = mB.days[1];
  dB.cardPool = [
    { id: "c_legacy_only", key: "payoo", owner: -1, ownerName: "Tạm", amount: 300000, detail: "Old" },
    { id: "c_same_1", key: "payoo", owner: -1, ownerName: "Tạm", amount: 300000, detail: "Old Same" },
    { id: "c_owned_0", key: "payoo", owner: 0, ownerName: "Phương", amount: 300000, detail: "Keep Owner" }
  ];
  const addedB = sb.mergeCardPoolInto(dB, [
    { id: "c_new_only", _legacyId: "c_legacy_only", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" },
    { id: "c_same_1", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New Same" },
    { id: "c_owned_0", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "Keep Owner" }
  ]);
  assert.equal(addedB, 2, "1 migrated legacy + 1 updated same-ID owner=-1 entry");
  assert.deepEqual({ ...dB.cardPool.find(x => x.id === "c_new_only") }, { id: "c_new_only", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New" });
  assert.deepEqual({ ...dB.cardPool.find(x => x.id === "c_same_1") }, { id: "c_same_1", key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: "New Same" });
  assert.equal(dB.cardPool.find(x => x.id === "c_owned_0").owner, 0);
  assert.equal(dB.cardPool.find(x => x.id === "c_owned_0").ownerName, "Phương");

  // 41c. Partial <9-slot reconcile with pre-existing [legacy(4), new(1)] duplicates
  const mC = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dC = mC.days[1];
  dC.vals.payoo[4] = 300000;
  dC.vals.payoo[1] = 0;
  dC.cardItems = [
    { id: realLegacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old" },
    { id: realNewId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New" }
  ];
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_partial.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb));
  sb.applyManagerReconcileSelection(); // slot 1 checked ("new"), slot 4 unchecked ("diff")
  assert.equal(dC.vals.payoo[1], 300000);
  assert.equal(dC.vals.payoo[4], 0);
  assert.equal(dC.cardItems.length, 1);
  assert.equal(dC.cardItems[0].id, realNewId);
  assert.equal(dC.cardItems[0].staffIdx, 1);

  // Variant with additional item on unselected slot 4 + undoDayImport verification
  const mC2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dC2 = mC2.days[1];
  dC2.vals.payoo[4] = 500000;
  dC2.vals.payoo[1] = 0;
  dC2.cardItems = [
    { id: realLegacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old" },
    { id: "c_other_4", key: "payoo", staffIdx: 4, amount: 200000, detail: "Other 4" },
    { id: realNewId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New" }
  ];
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  sb.applyManagerReconcileSelection();
  assert.equal(dC2.vals.payoo[4], 200000);
  assert.equal(dC2.vals.payoo[1], 300000);
  assert.equal(dC2.cardItems.length, 2);
  await sb.undoDayImport(1);
  assert.equal(dC2.vals.payoo[4], 500000);
  assert.equal(dC2.cardItems.length, 3);

  // Approved claim + re-import cycle preserves reassigned owner without double count
  const mC3 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const dC3 = mC3.days[1];
  dC3.vals.payoo[0] = 300000;
  dC3.cardItems = [{ id: realLegacyId, key: "payoo", staffIdx: 0, amount: 300000, detail: "Approved to slot 0" }];
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_reimp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  const chk0 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]');
  const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
  if (chk0) chk0.checked = true;
  if (chk1) chk1.checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(dC3.vals.payoo[0], 300000);
  assert.equal(dC3.vals.payoo[1], 0);
  assert.equal(dC3.cardItems.length, 1);
  assert.equal(dC3.cardItems[0].staffIdx, 0);
});

test("42. buildHd098FromLines: structural separation keeps unlisted CTV/ĐL subcats and excludes CNTT/vas/Cloud/non-098 siblings", () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 42a. Blank-subtotal CTV/ĐL with blank L3/L4 subcats keeps unlisted L3/L4 and excludes CNTT, vas, Cloud, Thiết bị
  const rBlank = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Mặt hàng có serial", "", "", "", "", ""),
    mk("Sim đa năng", "", "", "", "", ""),
    mk("2", "SIMDN", "Sim đa năng", 1, 25000, 25000),
    mk("Gói cước trả trước", "", "", "", "", ""),
    mk("3", "GOI_1", "Gói cước 1", 1, 50000, 50000),
    mk("Sản phẩm dịch vụ CNTT", "", "", "", "", ""),
    mk("4", "MS_CN_APP", "App CNTT", 1, 200000, 200000),
    mk("Sản phẩm dịch vụ vas", "", "", "", "", ""),
    mk("5", "CN_VAS_HCC_12M", "VAS 12M", 1, 150000, 150000),
    mk("Dịch vụ Cloud", "", "", "", "", ""),
    mk("6", "CLD_01", "Cloud 1", 1, 200000, 200000),
    mk("Bán thiết bị viễn thông", "", "", "", "", ""),
    mk("7", "TB_1", "Router", 1, 100000, 100000)
  ]);
  assert.deepEqual(rBlank.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["SIMDN", 25000], ["GOI_1", 50000]]);
  assert.equal(rBlank.totalReport, null, "Blank CTV/ĐL subtotals must return totalReport = null");

  // 42b. Blank-subtotal CTV/ĐL with numeric-subtotal L3 subcats keeps numeric L3 subcats while excluding CNTT/vas/Cloud
  const rNumSub = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Gói cước trả trước", "", "", 1, "", 50000),
    mk("2", "GOI_1", "Gói cước 1", 1, 50000, 50000),
    mk("Sản phẩm dịch vụ CNTT", "", "", 1, "", 200000),
    mk("3", "MS_CN_APP", "App CNTT", 1, 200000, 200000)
  ]);
  assert.deepEqual(rNumSub.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["GOI_1", 50000]]);

  // 42c. Blank-subtotal CTV/ĐL under staff target resets on unlisted non-zero sibling
  const rStaffTarget = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | USER - Test", "", "", 1, "", 40000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Nhóm bất kỳ ngoài 098", "", "", 1, "", 200000),
    mk("2", "UNL_1", "Ngoài", 1, 200000, 200000)
  ]);
  assert.deepEqual(rStaffTarget.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  // 42d. Non-blank CTV/ĐL keeps unlisted offsetting pairs while excluding "Dịch vụ khác ngoài 098"
  const rOffset = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 50000),
    mk("1", "DS_DD", "Đổi sim", 1, 50000, 50000),
    mk("Phôi sim", "", "", 0, "", 0),
    mk("2", "SIM_A", "Sim A", 1, 50000, 50000),
    mk("3", "SIM_B", "Sim B", -1, 50000, -50000),
    mk("Mặt hàng có serial", "", "", 0, "", 0),
    mk("4", "SER_A", "Serial A", 1, 30000, 30000),
    mk("5", "SER_B", "Serial B", -1, 30000, -30000),
    mk("Dịch vụ khác ngoài 098", "", "", 0, "", 0),
    mk("6", "EXT_A", "Ngoài A", 1, 100000, 100000),
    mk("7", "EXT_B", "Ngoài B", -1, 100000, -100000)
  ]);
  assert.deepEqual(rOffset.rows.map(g => [g.code, g.amt]), [["DS_DD", 50000], ["SIM_A", 50000], ["SIM_B", -50000], ["SER_A", 30000], ["SER_B", -30000]]);
  assert.equal(rOffset.totalReport, 50000);
});

test("43. detectReportDateFromText edge patterns & parseXlsxToTSV relocated sharedStrings/styles via workbook.xml.rels", async () => {
  // 43a. Print headers stripped without consuming sibling date columns
  for (const hdr of [
    "In lúc: 09:58 ngày 06/12/2026",
    "Xuất ngày: 06/12/2026",
    "Ngày xuất: 06/12/2026",
    "Giờ in: 09:58 ngày 06/12/2026"
  ]) {
    const dt = sb.detectReportDateFromText([hdr, "01/12/2026\tA\t1000"], "");
    assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year, source: dt.source }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch" }, hdr);
  }
  const dtSib1 = sb.detectReportDateFromText(["In lúc: 09:58\tNgày báo cáo: 01/12/2026"], "");
  assert.deepEqual({ day: dtSib1.day, month: dtSib1.month, year: dtSib1.year, source: dtSib1.source }, { day: 1, month: 12, year: 2026, source: "nội dung báo cáo" });
  const dtSib2 = sb.detectReportDateFromText(["In lúc: 09:58\tNgày: 01/12/2026"], "");
  assert.deepEqual({ day: dtSib2.day, month: dtSib2.month, year: dtSib2.year, source: dtSib2.source }, { day: 1, month: 12, year: 2026, source: "nội dung báo cáo" });

  // 43b. "Chứng từ" masking prevents false Từ match
  for (const ct of [
    "Chứng từ: 06/12/2026",
    "Số chứng từ: 06/12/2026",
    "Mã chứng từ: 06/12/2026",
    "Chứng từ ngày: 04/12/2026"
  ]) {
    const dt = sb.detectReportDateFromText([ct, "Ngày báo cáo: 01/12/2026"], "");
    assert.deepEqual({ day: dt.day, month: dt.month, year: dt.year }, { day: 1, month: 12, year: 2026 }, ct);
  }

  // 43c. CSV/TSV Từ/Đến/Tới ranges & quoted/dash Col-A dates
  const rCsvQ = sb.detectReportDateFromText(['"Từ ngày:","01/12/2026","Đến:","03/12/2026"'], "");
  assert.equal(rCsvQ.isRange, true);
  assert.equal(rCsvQ.fromDate.day, 1);
  assert.equal(rCsvQ.toDate.day, 3);

  const rCsvPlain = sb.detectReportDateFromText(["Từ ngày,01/12/2026,Đến ngày,03/12/2026"], "");
  assert.equal(rCsvPlain.isRange, true);
  assert.equal(rCsvPlain.fromDate.day, 1);
  assert.equal(rCsvPlain.toDate.day, 3);

  const rTabSep = sb.detectReportDateFromText(["Từ\t01/12/2026", "Đến\t03/12/2026"], "");
  assert.equal(rTabSep.isRange, true);
  assert.equal(rTabSep.fromDate.day, 1);
  assert.equal(rTabSep.toDate.day, 3);

  const rToi = sb.detectReportDateFromText(["Từ ngày: 01/12/2026", "Tới ngày: 03/12/2026"], "");
  assert.equal(rToi.isRange, true);
  assert.equal(rToi.fromDate.day, 1);
  assert.equal(rToi.toDate.day, 3);

  const rQuotedColA = sb.detectReportDateFromText(['"01/12/2026",A,1000'], "");
  assert.deepEqual({ day: rQuotedColA.day, month: rQuotedColA.month, year: rQuotedColA.year, source: rQuotedColA.source }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch" });

  const rDashColA = sb.detectReportDateFromText(["01-12-2026\tA\t1000", "01-12-2026-001\tIgnore"], "");
  assert.deepEqual({ day: rDashColA.day, month: rDashColA.month, year: rDashColA.year, source: rDashColA.source, isRange: rDashColA.isRange }, { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false });

  // 43d. Relocated sharedStrings & styles via workbook.xml.rels (absent default xl/sharedStrings.xml & xl/styles.xml)
  const abReloc = buildTestXlsxBuffer({
    sharedStringsPath: "customStrings.xml",
    stylesPath: "/xl/alt/customStyles.xml",
    cellXfs: [14],
    sheets: [{
      name: "Relocated",
      rows: [{
        r: 1,
        cells: [
          { ref: "A1", t: "s", v: "Relocated Text" },
          { ref: "B1", s: 0, v: 46357 }
        ]
      }]
    }]
  });
  const unzippedReloc = await sb.unzipXlsxEntries(abReloc);
  assert.equal(unzippedReloc["xl/sharedstrings.xml"], undefined);
  assert.equal(unzippedReloc["xl/styles.xml"], undefined);
  assert.ok(unzippedReloc["xl/customstrings.xml"]);
  assert.ok(unzippedReloc["xl/alt/customstyles.xml"]);
  assert.equal(await sb.parseXlsxToTSV(abReloc), "Relocated Text\t01/12/2026");
});

// ==================== ITERATION 5 (GEN 3) REGRESSION TESTS ====================

test("44. Staff matching & call-site isolation: Pass 2a guard/suffix, headerless Card/ERP, NV/TÊN KH, BCCS2 fnHits/uShort, hyphen/6-word/role/1-letter", async () => {
  // 44a. Pass 2a contradiction guard, 2-word fullName suffix shadow, and 1-word fullName tie deferral
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  m.staff[5] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("999999 - Nguyễn Văn An", m, 1), -1);

  const erpTsv = [
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t842100\tĐinh Thanh Phương\t1000000",
    "2\t999999\tĐinh Thanh Phương\t7000000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_pass2a.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = erpTsv;
  await sb.processUploadedReport();
  const pendErp = vm.runInContext("pendingImportState", sb);
  assert.ok(pendErp && pendErp.unknownList.length === 1 && pendErp.unknownList[0].erpCode === "999999");
  assert.equal(pendErp.knownSums.erp[0], 1000000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const cardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "01/12/2026\tMP1\t330135\t842100-Đinh Thanh Phương\tKH1\tFT1\tVNPay\t100000\t0",
    "01/12/2026\tMP2\t330135\t999999-Đinh Thanh Phương\tKH2\tFT2\tVNPay\t500000\t0"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_pass2a.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardTsv;
  await sb.processUploadedReport();
  const pendCard = vm.runInContext("pendingImportState", sb);
  assert.ok(pendCard && pendCard.unknownList.length === 1 && pendCard.unknownList[0].erpCode === "999999");
  assert.equal(pendCard.knownSums.vnpay[0], 100000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mSuf = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mSuf.staff[0] = { name: "Văn An", fullName: "Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  mSuf.staff[1] = { name: "Trần Văn An", fullName: "", erpCode: "841002", erpHashes: sb.buildStaffErpHashes("841002"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Văn An", mSuf, 1), 1);
  assert.equal(sb.matchStaffIndex("Phòng 1 Trần Văn An", mSuf, 1), 1);
  assert.equal(sb.matchStaffIndex("999999 - Trần Văn An", mSuf, 1), -1);
  assert.equal(sb.matchStaffIndex("Văn An", mSuf, 1), 0);

  mSuf.staff[1] = { name: "NV 2", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Văn An", mSuf, 1), -1, "2-word fullName 'Văn An' must not match contradicting 'Trần Văn An'");

  mSuf.staff[2] = { name: "Văn An", fullName: "Văn An", erpCode: "841003", erpHashes: sb.buildStaffErpHashes("841003"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Văn An", mSuf, 1), -1, "Duplicate 2-word fullName tie returns -1");

  const m1w = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  m1w.staff[0] = { name: "An", fullName: "An", erpCode: "", erpHashes: [], bccs: "" };
  m1w.staff[1] = { name: "An", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("An", m1w, 1), -1, "1-word fullName tie defers cleanly to Vòng 3");

  // 44b. Headerless Card (9-col, 7-col w/ store, 8-col w/o store), headered Card NV/MÃ NV/TÊN KH, and headerless ERP
  const mHL = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const cardHL9 = "01/12/2026\tMP1\t330135\tPhương\tKhách lẻ\tFT263355\tVNPay\t500000\t0";
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_hl9.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardHL9;
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mHL.days[1].vals.vnpay[0], 500000);

  const mHLUnk = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const cardHLUnk = "02/12/2026\tMP2\t330135\tTrần Mới\tLê Ngọc Toán\tFT263356\tVNPay\t600000\t0";
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_hl_unk.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardHLUnk;
  await sb.processUploadedReport();
  const pendHL = vm.runInContext("pendingImportState", sb);
  assert.ok(pendHL && pendHL.unknownList.length === 1 && pendHL.unknownList[0].key === "name:tran moi");
  assert.equal(pendHL.knownSums.vnpay[1], 0, "Customer Lê Ngọc Toán must NOT absorb unknown cashier Trần Mới");
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mHL7 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 3, type: "card", fileName: "card_hl7.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "03/12/2026\tMP3\t330135\tPhương\tFT263357\tVNPay\t400000";
  await sb.processUploadedReport();
  assert.equal(mHL7.days[3].vals.vnpay[0], 400000);

  const mHL8 = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 4, type: "card", fileName: "card_hl8.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "04/12/2026\tMP4\tPhương\tLê Ngọc Toán\tFT263358\tVNPay\t300000\t0";
  await sb.processUploadedReport();
  assert.equal(mHL8.days[4].vals.vnpay[0], 300000);
  assert.equal(mHL8.days[4].vals.vnpay[1], 0);

  const mHdrAlias = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  const cardHdrAlias = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tNV\tTÊN KH\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "05/12/2026\tMP5\t330135\tToán\tAnh Tuấn\tFT5\tPayoo\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_alias.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardHdrAlias;
  await sb.processUploadedReport();
  assert.equal(mHdrAlias.days[5].vals.payoo[1], 500000);

  const cardMaNv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tMÃ NV\tNV\tTÊN KH\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "05/12/2026\tMP6\t330135\t999999\tĐinh Thanh Phương\tAnh Tuấn\tFT6\tPayoo\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_manv.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = cardMaNv;
  await sb.processUploadedReport();
  const pendMaNv = vm.runInContext("pendingImportState", sb);
  assert.ok(pendMaNv && pendMaNv.unknownList.length === 1 && pendMaNv.unknownList[0].erpCode === "999999");
  assert.equal(pendMaNv.knownSums.payoo[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mErpHL = resetSandboxDayEnv(sb, { day: 6, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 6, type: "erp", fileName: "erp_hl1.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tPhương\t250000\t1000000";
  await sb.processUploadedReport();
  assert.equal(mErpHL.days[6].vals.erp[0], 1000000);

  vm.runInContext(`uploadContext = { day: 6, type: "erp", fileName: "erp_hl2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\t999999\tĐinh Thanh Phương\t250000\t1000000";
  await sb.processUploadedReport();
  const pendErpHL = vm.runInContext("pendingImportState", sb);
  assert.ok(pendErpHL && pendErpHL.unknownList.length === 1 && pendErpHL.unknownList[0].erpCode === "999999");
  assert.equal(pendErpHL.knownSums.erp[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // 44c. BCCS2 pipe-header fnHits erpCode guard, uShort === bFull 1-word/multi-word contradiction, and ANH_OTHER
  const mBccs = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  assert.equal(sb.matchStaffIndex("2200240005 | 999999_HNI - Đinh Thanh Phương", mBccs, 1), -1);
  mBccs.staff[0] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "2200240005 | AN_HNI_NVBH - Nguyễn Văn An" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | AN - Trần Văn An", mBccs, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | AN - Bình", mBccs, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | AN - null", mBccs, 1), 0);

  mBccs.staff[0] = { name: "Ánh", fullName: "Lê Thị Ánh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANH_HNI_NVBH - Lê Thị Ánh" };
  mBccs.staff[4] = { name: "Đức Anh", fullName: "Nguyễn Đức Anh", erpCode: "", erpHashes: [], bccs: "2200240005 | ANHND2_HNI_NVBH - Nguyễn Đức Anh" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("2200240005 | ANH_OTHER - Nguyễn Đức Anh", mBccs, 1), 4);

  // 44d. Hyphenated segments, 6-word personal names, role prefixes, and 1-letter unknown extraction
  const mEdge = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mEdge.staff[0] = { name: "An", fullName: "Lê Thị An", erpCode: "", erpHashes: [], bccs: "" };
  mEdge.staff[1] = { name: "Ngọc", fullName: "Phạm Thị Ngọc", erpCode: "", erpHashes: [], bccs: "" };
  mEdge.staff[2] = { name: "Anh", fullName: "Lê Thị Anh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("NVBH-Nguyễn Văn An", mEdge, 1), -1);
  assert.equal(sb.matchStaffIndex("Trần Thị Bích-Ngọc", mEdge, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Hoàng Bảo Minh Tuấn Anh", mEdge, 1), -1);
  assert.equal(sb.matchStaffIndex("Nhân viên bán hàng Nguyễn Văn An", mEdge, 1), -1);

  mEdge.staff[3] = { name: "Bích Ngọc", fullName: "Trần Thị Bích Ngọc", erpCode: "", erpHashes: [], bccs: "" };
  mEdge.staff[4] = { name: "Tuấn Anh", fullName: "Nguyễn Hoàng Bảo Minh Tuấn Anh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Trần Thị Bích-Ngọc", mEdge, 1), 3);
  assert.equal(sb.matchStaffIndex("Nguyễn Hoàng Bảo Minh Tuấn Anh", mEdge, 1), 4);

  mEdge.staff[0] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "841001", erpHashes: sb.buildStaffErpHashes("841001"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nhân viên bán hàng An", mEdge, 1), 0);
  assert.equal(sb.matchStaffIndex("NV bán hàng An", mEdge, 1), 0);
  assert.equal(sb.matchStaffIndex("NVBH-An", mEdge, 1), 0);

  const u1Letter = sb.extractUnknownStaffInfo("999999 - A", ["999999 - A"], -1, mEdge, 1, { codeColIdx: 0, nameColIdx: 0 });
  assert.deepEqual({ erpCode: u1Letter.erpCode, fullName: u1Letter.fullName, displayLabel: u1Letter.displayLabel }, { erpCode: "999999", fullName: "A", displayLabel: "999999 - A" });
  const u1Fallback = sb.extractUnknownStaffInfo("999999 - A", ["999999 - A", "100000"], 1, mEdge, 1);
  assert.deepEqual({ erpCode: u1Fallback.erpCode, fullName: u1Fallback.fullName, displayLabel: u1Fallback.displayLabel }, { erpCode: "999999", fullName: "A", displayLabel: "999999 - A" });
  const uBareCode = sb.extractUnknownStaffInfo("999999", ["999999"], -1, mEdge, 1, { codeColIdx: 0, nameColIdx: 0 });
  assert.deepEqual({ erpCode: uBareCode.erpCode, fullName: uBareCode.fullName, displayLabel: uBareCode.displayLabel }, { erpCode: "999999", fullName: "", displayLabel: "Mã NV 999999" });
});

test("45. splitReportLine, readReportFileToText & unzipXlsxEntries: TSV quoted-tab, bare-CR, backslash-space, leading-space quotes, and TargetMode External", async () => {
  // 45a. TSV with embedded tab inside quotes vs legitimate quoted TSV
  assert.deepEqual([...sb.splitReportLine('1\t"55 inch\t15"\t1000')], ["1", '"55 inch', '15"', "1000"]);
  assert.deepEqual([...sb.splitReportLine('1\t"1,000,000"\t"Hello ""World"""')], ["1", "1,000,000", 'Hello "World"']);

  // 45b. Bare-CR TSV (UTF-8 and UTF-16LE BOM)
  const bareCrTsv = 'STT\tMÃ\tTÊN\r1\tSP1\t"55 inch TV\r2\tSP2\tChuột\rTổng cộng\t\t3000';
  const outBareCr = await sb.readReportFileToText(new File([bareCrTsv], "mac_cr.txt"));
  assert.equal(outBareCr.split("\n").length, 4);
  const leCrBuf = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(bareCrTsv, "utf16le")]);
  const outLeCr = await sb.readReportFileToText(new File([leCrBuf], "mac_cr_u16.txt"));
  assert.equal(outLeCr.split("\n").length, 4);

  // 45c. Trailing backslash + space before delimiter, leading space before quotes, and unclosed safety
  assert.deepEqual([...sb.splitReportLine('1,"C:\\dir\\" ,5000')], ["1", "C:\\dir\\", "5000"]);
  const winCsv = 'STT,MÔ TẢ,TIỀN\n1,"C:\\dir\\" ,5000\n2,B,1000';
  assert.equal((await sb.readReportFileToText(new File([winCsv], "winpath.csv"))).split("\n").length, 3);
  assert.deepEqual([...sb.splitReportLine('1, "15,000", 5000')], ["1", "15,000", "5000"]);
  assert.deepEqual([...sb.splitReportLine('1, "mô tả\t1", 5000')], ["1", "mô tả\t1", "5000"]);

  assert.deepEqual([...sb.splitReportLine('1, "55 inch, 5000')], ["1", '"55 inch', "5000"]);
  assert.deepEqual([...sb.splitReportLine('1, "55 inch, "65 inch, 5000')], ["1", '"55 inch', '"65 inch', "5000"]);
  const unclosedMlCsv = '1, "55 inch TV\n2, Chuột, 2000';
  assert.equal((await sb.readReportFileToText(new File([unclosedMlCsv], "unclosed.csv"))).split("\n").length, 2);

  const spaceTabMlCsv = 'STT,MÃ,MÔ TẢ,TIỀN\n1, A, "dòng 1\ndòng 2\t1", 1000\n2, B, "dòng 3\ndòng 4\t2", 2000';
  assert.equal((await sb.readReportFileToText(new File([spaceTabMlCsv], "sp_ml.csv"))).split("\n").length, 3);

  // 45d. TargetMode=" External " with whitespace inside quotes skipped cleanly
  const abExt = buildZipBuffer([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rIdExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="evil.xml" TargetMode=" External "/></Relationships>'],
    ["xl/evil.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>EVIL</t></si></sst>'],
    ["xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Safe</t></is></c></row></sheetData></worksheet>']
  ]);
  const uzExt = await sb.unzipXlsxEntries(abExt);
  assert.equal(uzExt["xl/evil.xml"], undefined);
  assert.equal(await sb.parseXlsxToTSV(abExt), "Safe");
});

test("46. buildHd098FromLines & detectReportDateFromText: blank/numeric sibling isolation, mixed totalReport, quoted/gap date ranges, and ReDoS bound", () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // 46a (#3a): Blank-subtotal CTV/ĐL + numeric sibling with L3 subheader + 0đ CTV/ĐL + direct-item CTV/ĐL
  // (Note: Test 35b enforces that an unlisted numeric-subtotal L3 after a blank L3 is treated as an excluded L2 sibling.)
  const r3a1 = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Dịch vụ giải pháp số", "", "", 1, "", 200000),
    mk("Chi tiết giải pháp", "", "", "", "", ""),
    mk("2", "GPS_1", "Giải pháp 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3a1.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3aUnl = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Nhóm bất kỳ mới ABC", "", "", 1, "", 200000),
    mk("Chi tiết mới ABC", "", "", "", "", ""),
    mk("2", "ABC_1", "ABC 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3aUnl.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3aDirect = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Nhóm bất kỳ mới ABC", "", "", 1, "", 200000),
    mk("2", "ABC_1", "ABC 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3aDirect.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3aZero = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", 0, "", 0),
    mk("Nhóm bất kỳ mới ABC", "", "", 1, "", 200000),
    mk("Chi tiết mới ABC", "", "", "", "", ""),
    mk("1", "ABC_1", "ABC 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3aZero.rows, []);

  // 46b (#3b): Blank CTV/ĐL + numeric L3 + Dịch vụ giải pháp số (without and with staff header)
  const r3bNoStaff = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Dịch vụ giải pháp số", "", "", 1, "", 200000),
    mk("2", "GPS_1", "Giải pháp 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3bNoStaff.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r3bWithStaff = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 1, "", 240000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("Dịch vụ giải pháp số", "", "", 1, "", 200000),
    mk("2", "GPS_1", "Giải pháp 1", 1, 200000, 200000)
  ]);
  assert.deepEqual(r3bWithStaff.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  // 46c (#3c): Mixed blank + numeric CTV/ĐL staff blocks yield totalReport = null
  const r3cMixed = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 1, "", 40000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("1", "DS_1", "Dịch vụ 1", 1, 40000, 40000),
    mk("2200240005 | NV2 - Nhân viên 2", "", "", 1, "", 50000),
    mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
    mk("2", "DS_2", "Dịch vụ 2", 1, 50000, 50000)
  ]);
  assert.deepEqual(r3cMixed.rows.map(g => [g.code, g.amt]), [["DS_1", 40000], ["DS_2", 50000]]);
  assert.equal(r3cMixed.totalReport, null);

  // 46d (#4a, #4b): Quoted Từ/Tới/Đến, multi-empty-cell CSV gaps, Từ thiện exclusion, ReDoS guard
  for (const lines of [
    ['"Từ"\t"01/12/2026"', '"Tới"\t"03/12/2026"'],
    ['"Từ","01/12/2026","Đến","03/12/2026"'],
    ['"Từ": "01/12/2026"', '"Tới": "03/12/2026"'],
    ['"Từ ngày:","","01/12/2026","Đến:","","03/12/2026"'],
    ['"Từ ngày:","","01/12/2026","","Đến:","","03/12/2026"']
  ]) {
    const dt = sb.detectReportDateFromText(lines, "");
    assert.equal(dt.isRange, true, JSON.stringify(lines));
    assert.deepEqual({ ...dt.fromDate }, { day: 1, month: 12, year: 2026 }, JSON.stringify(lines));
    assert.deepEqual({ ...dt.toDate }, { day: 3, month: 12, year: 2026 }, JSON.stringify(lines));
  }
  const dtTuThien = sb.detectReportDateFromText(["Từ thiện: 06/12/2026", "01/12/2026\tA\t1000"], "");
  assert.deepEqual({ day: dtTuThien.day, month: dtTuThien.month, year: dtTuThien.year, isRange: dtTuThien.isRange, source: dtTuThien.source }, { day: 1, month: 12, year: 2026, isRange: false, source: "dòng giao dịch" });

  const t0 = Date.now();
  const dtStress = sb.detectReportDateFromText(["Từ ngày" + " ".repeat(500) + "x"], "");
  assert.equal(dtStress, null);
  assert.ok(Date.now() - t0 < 200, "detectReportDateFromText must remain immune to ReDoS");
});

test("47. BCCS2 partial <9-slot Manager Reconcile CCQ preview-vs-commit consistency & Staff isolation", async () => {
  // 47a. Exact iter4_chal2 #1 repro + undoDayImport
  const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  const d = m.days[1];
  d.vals.dv098[0] = 400000;
  d.vals.dv098[1] = 200000;
  d.bccsCcqItems = [
    { id: "ccq_old_1", label: "Chuyển chủ quyền không cấp SIM", amount: 100000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true }
  ];
  const bccsCorrected = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t300000",
    "CTV/ĐL làm dịch vụ\t\t\t300000",
    "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "TỔNG CỘNG\t\t\t500000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 1, type: "bccs", fileName: "bccs_fix1.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsCorrected;
  await sb.processUploadedReport();

  const recSt = vm.runInContext("pendingManagerReconcileState", sb);
  assert.ok(recSt && recSt.rows);
  const r0 = recSt.rows.find(r => r.sIdx === 0);
  const r1 = recSt.rows.find(r => r.sIdx === 1);
  assert.ok(r0 && r0.incTotal === 300000 && r0.status === "diff");
  assert.ok(r1 && r1.status === "ok");
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').disabled, true);

  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d.vals.dv098[0], 300000);
  assert.equal(d.bccsCcqItems.length, 0);
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), null);

  await sb.undoDayImport(1);
  assert.equal(d.vals.dv098[0], 400000);
  assert.equal(d.bccsCcqItems.length, 1);
  assert.equal(d.bccsCcqItems[0].id, "ccq_old_1");

  // 47b. Cross-hinted removed applied CCQ + newly added 55k CCQ
  const m2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  const d2 = m2.days[2];
  d2.vals.dv098[0] = 400000;
  d2.vals.dv098[1] = 200000;
  d2.bccsCcqItems = [
    { id: "ccq_old_cross", label: "Chuyển chủ quyền không cấp SIM", amount: 100000, hintStaffIdx: 3, assignedStaffIdx: 0, status: "applied", applied: true }
  ];
  const bccsWithNewCcq = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t300000",
    "CTV/ĐL làm dịch vụ\t\t\t300000",
    "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "Chuyển chủ quyền không cấp SIM\t\t\t55000",
    "TỔNG CỘNG\t\t\t555000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 2, type: "bccs", fileName: "bccs_fix2.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsWithNewCcq;
  await sb.processUploadedReport();
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d2.vals.dv098[0], 300000);
  assert.equal(d2.bccsCcqItems.length, 1);
  assert.equal(d2.bccsCcqItems[0].amount, 55000);
  assert.equal(d2.bccsCcqItems[0].status, "pending");
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), 2);
  sb.closeBccsCcqModal();

  // 47c. Partial file leaving slot 2 as unchecked "diff" preserves applied ccq_keep_2 on slot 2
  const m3 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  const d3 = m3.days[3];
  d3.vals.dv098[0] = 300000;
  d3.vals.dv098[2] = 75000;
  d3.bccsCcqItems = [
    { id: "ccq_keep_2", label: "Chuyển chủ quyền không cấp SIM", amount: 75000, hintStaffIdx: 0, assignedStaffIdx: 2, status: "applied", applied: true }
  ];
  const bccsPartial0 = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t350000",
    "CTV/ĐL làm dịch vụ\t\t\t350000",
    "TỔNG CỘNG\t\t\t350000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 3, type: "bccs", fileName: "bccs_part3.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsPartial0;
  await sb.processUploadedReport();
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  // Leave slot 2 unchecked
  sb.applyManagerReconcileSelection();
  assert.equal(d3.vals.dv098[0], 350000);
  assert.equal(d3.vals.dv098[2], 75000);
  assert.equal(d3.bccsCcqItems.length, 1);
  assert.equal(d3.bccsCcqItems[0].id, "ccq_keep_2");
  assert.equal(d3.bccsCcqItems[0].status, "applied");
  assert.equal(d3.bccsCcqItems[0].assignedStaffIdx, 2);

  // 47d. Coincidental "ok" slot & unhinted pending cleanup vs partial unchecked-diff retention
  const m4 = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  const d4 = m4.days[4];
  d4.vals.dv098[0] = 400000; // 300k + 100k ccq
  d4.vals.dv098[1] = 100000;
  d4.bccsCcqItems = [
    { id: "ccq_coinc_0", label: "CCQ cũ", amount: 100000, hintStaffIdx: 0, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "ccq_unhint_pend", label: "CCQ pending cũ", amount: 45000, hintStaffIdx: -1, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  const bccsCoinc = [
    "TT\tMã hàng\tMặt hàng\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t400000",
    "CTV/ĐL làm dịch vụ\t\t\t400000",
    "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán\t\t\t200000",
    "CTV/ĐL làm dịch vụ\t\t\t200000",
    "TỔNG CỘNG\t\t\t600000"
  ].join("\n");
  vm.runInContext(`uploadContext = { day: 4, type: "bccs", fileName: "bccs_coinc.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsCoinc;
  await sb.processUploadedReport();
  assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').dataset.status, "ok");
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d4.bccsCcqItems.length, 0);
  assert.equal(vm.runInContext("activeBccsCcqDay", sb), null);

  const m4b = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  const d4b = m4b.days[5];
  d4b.vals.dv098[0] = 300000;
  d4b.vals.dv098[2] = 90000; // unchecked diff
  d4b.bccsCcqItems = [
    { id: "ccq_unhint_keep", label: "CCQ pending giữ", amount: 45000, hintStaffIdx: -1, assignedStaffIdx: -1, status: "pending", applied: false }
  ];
  vm.runInContext(`uploadContext = { day: 5, type: "bccs", fileName: "bccs_part_pend.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsPartial0;
  await sb.processUploadedReport();
  sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
  sb.applyManagerReconcileSelection();
  assert.equal(d4b.bccsCcqItems.length, 1);
  assert.equal(d4b.bccsCcqItems[0].id, "ccq_unhint_keep");
  sb.closeBccsCcqModal();

  // 47e. Staff 1-slot BCCS2 upload preserves Manager-assigned & colleague CCQ items
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const m5 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const d5 = m5.days[td];
  d5.vals.dv098[1] = 200000;
  d5.bccsCcqItems = [
    { id: "ccq_mgr_assigned_0", label: "CCQ slot 0", amount: 100000, hintStaffIdx: 3, assignedStaffIdx: 0, status: "applied", applied: true },
    { id: "ccq_colleague_1", label: "CCQ slot 1", amount: 80000, hintStaffIdx: 1, assignedStaffIdx: 1, status: "applied", applied: true }
  ];
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
  vm.runInContext(`uploadContext = { day: ${td}, type: "bccs", fileName: "bccs_staff0.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = bccsPartial0;
  await sb.processUploadedReport();
  assert.equal(d5.vals.dv098[0], 450000, "350,000 + 100,000 Manager-assigned CCQ");
  assert.equal(d5.vals.dv098[1], 200000, "Colleague column untouched");
  assert.equal(d5.bccsCcqItems.length, 2, "Staff upload must preserve both Manager-assigned and colleague CCQ items");
});

test("48. mergeCardPoolInto & Staff 0-row Card upload persistence: saveDB, pullMySharedReports outcome, and >120KB batch status", async () => {
  // Compute real newId & legacyId for Toán 300k Payoo row
  const now = new Date();
  const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
  const ddmmyyyy = `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const singleCardRow = `${ddmmyyyy}\tMP_S0_1\t${longSt}\t700102-Lê Ngọc Toán\tKhách hàng Test\tHD_S0_1\tPayoo\t300000\t0`;
  const singleCardTsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    singleCardRow
  ].join("\n");

  const mId = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_id.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = singleCardTsv;
  await sb.processUploadedReport();
  const newId = mId.days[td].cardItems[0].id;
  const newDetail = mId.days[td].cardItems[0].detail;
  const colsTmp = sb.splitReportLine(singleCardRow);
  const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
  const legacyId = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  assert.notEqual(legacyId, newId);

  // 48a. Direct mergeCardPoolInto returns 1 when only cardItems/cardClaims mutate, then 0 on clean call
  const mA = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const dA = mA.days[td];
  dA.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  dA.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old" }];
  dA.cardClaims[0] = [{ id: legacyId, from: 1, ts: 1000 }];
  const incomingArr = [{ id: newId, _legacyId: legacyId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  assert.equal(sb.mergeCardPoolInto(dA, incomingArr), 1);
  assert.equal(dA.cardItems[0].id, newId);
  assert.equal(dA.cardClaims[0][0].id, newId);
  assert.equal(sb.mergeCardPoolInto(dA, incomingArr), 0);

  // 48b. pullMySharedReports (fromShared: true) remaps cardItems/cardClaims, saves DB, sets reconciled_only & info alert
  const mB = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const dB = mB.days[td];
  dB.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  dB.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old" }];
  dB.cardClaims[0] = [{ id: legacyId, from: 1, ts: 1000 }];
  dB.sharedReports.card = { text: singleCardTsv, fileName: "card_shared.tsv", uploadedAt: sb.Date.now(), by: "Toán" };
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  await sb.pullMySharedReports(td, ["card"]);
  assert.equal(dB.cardItems[0].id, newId);
  assert.equal(dB.cardClaims[0][0].id, newId);
  assert.ok(sb.__saveDBCalls.length >= 1, "saveDB must be called after cardItems/cardClaims remap");
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
  assert.ok(sb.__alertHistory.some(a => a.includes("đã cập nhật danh sách chung (không có số riêng của bạn)")));
  assert.equal(sb.__alertHistory.some(a => a.includes("đã điền số vào cột của bạn")), false);

  // Second pull on clean state is a true no-op
  sb.__saveDBCalls.length = 0;
  sb.__alertHistory.length = 0;
  await sb.pullMySharedReports(td, ["card"]);
  assert.equal(sb.__saveDBCalls.length, 0);
  assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "none");

  // 48c. processSmartMultiFiles with >120KB 0-row Card file (sharedReportDraft === null)
  const mC = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
  const dC = mC.days[td];
  dC.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: newDetail }];
  dC.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old" }];
  dC.cardClaims[0] = [{ id: legacyId, from: 1, ts: 1000 }];
  vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);

  const padRow = `${ddmmyyyy}\tMP_PAD\t330135\tToán\tKH\tHD_PAD\tNoCard\t0\t0`;
  const bigCardTsv = [singleCardTsv, ...Array(2600).fill(padRow)].join("\n");
  assert.ok(bigCardTsv.length > 120000, "Payload must exceed SHARED_REPORT_TEXT_CAP (120KB)");

  const batchRes = await sb.processSmartMultiFiles(td, [
    new File([bigCardTsv], "card_big.tsv"),
    new File(["random\tcol\n1\t2"], "other.txt")
  ]);
  const cardBatchRes = batchRes.find(r => r.name === "card_big.tsv");
  assert.ok(cardBatchRes && cardBatchRes.status === "info", `Expected status='info', got ${JSON.stringify(cardBatchRes)}`);
  assert.equal(dC.cardItems[0].id, newId);
  assert.equal(dC.cardClaims[0][0].id, newId);
  assert.ok(sb.__saveDBCalls.length >= 1, "saveDB must be called on >120KB Staff 0-row Card remap");
});

// ==================== ITERATION 6 (GEN 3) REGRESSION TESTS ====================

test("49. Staff matcher & ERP/Card call sites: #1a middle-name accent, #1b ERP code-after-name & trailing note, #1c unaccented tie, #1d shift/role/punct/phrase, #2a-#2c Card", async () => {
  // 49a (#1a). Middle-name accent collision in Vòng 3 & BCCS2 fbHits
  const mAcc = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mAcc.staff[0] = { name: "Ánh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Ánh Anh", mAcc, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Ánh Anh", mAcc, 1), -1);

  mAcc.staff[1] = { name: "Anh", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Ánh Anh", mAcc, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Ánh Anh", mAcc, 1), 1);

  const mThu = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mThu.staff[0] = { name: "Thu", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Thu Thư", mThu, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Thu Thư", mThu, 1), -1);

  const mDung = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mDung.staff[4] = { name: "Dũng", fullName: "Chu Việt Dũng", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mDung, 1), 4);
  mDung.staff[4] = { name: "Dũng", fullName: "", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mDung, 1), 4);

  // 49b (#1b). Headerless ERP trailing note column & code-after-name (known erpCode/erpHashes, metric amount, unknown code)
  const mErp1 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_note.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tPhương\t1000000\tCa sáng";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mErp1.days[1].vals.erp[0], 1000000);

  const mErp2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "erp_metric.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tPhương\t250000\t1000000";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mErp2.days[2].vals.erp[0], 1000000);

  const mErp3 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  mErp3.staff[1].erpCode = ""; // verify erpHashes-only matching for code-after-name too
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  vm.runInContext(`uploadContext = { day: 3, type: "erp", fileName: "erp_colleague_after.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tĐinh Thanh Phương\t700102\t1000000";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mErp3.days[3].vals.erp[1], 1000000);
  assert.equal(mErp3.days[3].vals.erp[0], 0);

  const mErp4 = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 4, type: "erp", fileName: "erp_unk_after.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tĐinh Thanh Phương\t999999\t1000000";
  await sb.processUploadedReport();
  const pendErp4 = vm.runInContext("pendingImportState", sb);
  assert.ok(pendErp4 && pendErp4.unknownList.length === 1 && pendErp4.unknownList[0].erpCode === "999999");
  assert.equal(pendErp4.unknownList[0].fullName, "Đinh Thanh Phương");
  assert.equal(pendErp4.knownSums.erp[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  // 49c (#1c). Unaccented accHit tie neutrality at rank[4]
  const mTie = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mTie.staff[0] = { name: "Anh", fullName: "Nguyễn Thị Anh", erpCode: "", erpHashes: [], bccs: "" };
  mTie.staff[1] = { name: "Ánh", fullName: "Nguyễn Thị Ánh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Thi Anh", mTie, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyen Thi Anh", mTie, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyen Thi Anh", mTie, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Thị Anh", mTie, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Thị Ánh", mTie, 1), 1);

  // 49d (#1d). Punctuation, shift/work-mode annotations, trailing role phrases, and task/note phrases
  const mAn = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mAn.staff[0] = { name: "An", fullName: "Lê Văn An", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An.", mAn, 1), -1);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An (Ca sáng)", mAn, 1), -1);
  assert.equal(sb.matchStaffIndex("Lê Văn An.", mAn, 1), 0);

  mAn.staff[0] = { name: "An", fullName: "Nguyễn Văn An", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An trưởng ca", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An kỹ thuật", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An quản lý", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An tư vấn viên", mAn, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Văn An cửa hàng trưởng", mAn, 1), 0);

  const mReal = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  assert.equal(sb.matchStaffIndex("2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (Ca sáng)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Đinh Thanh Phương (Ca sáng)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương (Ca sáng)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương - Ca sáng", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương (Full-time)", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Đinh Thanh Phương - Hành chính", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Phương\tHỗ trợ kiểm tra thông tin đơn", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Phương\tXử lý hoàn tiền đơn hàng", mReal, 1), 0);

  // 49e (#2a-#2c). Card call sites: spaced store tag, 7-col without HĐ CÀ THẺ (ruleColIdx === 4), HỌ TÊN header
  const mC1 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_sp_store.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "01/12/2026\tMP1\t330135 - Siêu thị HNI23\tPhương\tFT263355\tVNPay\t500000",
    "01/12/2026\tMP2\t330135 - HNI23 TT\tToán\tFT263356\tVNPay\t200000"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mC1.days[1].vals.vnpay[0], 500000);
  assert.equal(mC1.days[1].vals.vnpay[1], 200000);

  const mC2 = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 2, type: "card", fileName: "card_nohd7.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "02/12/2026\tMP1\t330135\tPhương\tVNPay\t500000\t0";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mC2.days[2].vals.vnpay[0], 500000);

  const mC3 = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 3, type: "card", fileName: "card_hoten.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tMÃ NV\tHỌ TÊN\tTÊN KH\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU",
    "03/12/2026\tMP1\t330135\t999999\tTrần Văn Mới\tLê Ngọc Toán\tFT1\tPayoo\t500000",
    "03/12/2026\tMP2\t330135\t842100\tĐinh Thanh Phương\tKhách lẻ\tFT2\tVNPay\t250000"
  ].join("\n");
  await sb.processUploadedReport();
  const pendC3 = vm.runInContext("pendingImportState", sb);
  assert.ok(pendC3 && pendC3.unknownList.length === 1);
  assert.deepEqual(
    { erpCode: pendC3.unknownList[0].erpCode, fullName: pendC3.unknownList[0].fullName, displayLabel: pendC3.unknownList[0].displayLabel },
    { erpCode: "999999", fullName: "Trần Văn Mới", displayLabel: "999999 - Trần Văn Mới" }
  );
  assert.equal(pendC3.knownSums.payoo[1], 0);
  assert.equal(pendC3.knownSums.vnpay[0], 250000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
});

test("50. detectReportDateFromText ReDoS (<50ms) & 'Xuất báo cáo ngày:', readReportFileToText tabs_many.csv, buildHd098FromLines #5a/#5b, unzipXlsxEntries <rel:Relationship>", async () => {
  // 50a (#3a & #3b). ReDoS immunity across space/tab/comma/quote (8000 & 32000) + midGap + "Xuất báo cáo ngày:" print header
  sb.detectReportDateFromText(["Từ ngày: 01/12/2026 - Đến ngày: 01/12/2026", "Ngày in: 06/12/2026", "01/12/2026\tA\t1000"], "");
  const sp8k = " ".repeat(8000), tab8k = "\t".repeat(8000), comma8k = ",".repeat(8000), quote8k = '"'.repeat(8000);
  const stressInputs = [
    ...["Từ ngày", "Ngày", "Đến ngày", "Từ", "Ngày in"].flatMap(p => [p + sp8k + "x", p + tab8k + "x", p + comma8k + "x", p + quote8k + "x"]),
    "Từ ngày: 01/12/2026" + sp8k + "x",
    "Từ ngày: 01/12/2026" + tab8k + "x",
    "Từ ngày: 01/12/2026" + comma8k + "x",
    "Từ ngày: 01/12/2026" + quote8k + "x",
    "In lúc: 09:58" + tab8k + "x",
    "Từ ngày" + " ".repeat(32000) + "x",
    "Từ ngày" + "\t".repeat(32000) + "x",
    "Từ ngày" + ",".repeat(32000) + "x",
    "Từ ngày" + '"'.repeat(32000) + "x"
  ];
  for (const stressLine of stressInputs) {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = sb.detectReportDateFromText([stressLine], "");
      const dt = performance.now() - t0;
      if (stressLine.startsWith("Từ ngày: 01/12/2026")) assert.equal(res && res.day, 1);
      else assert.equal(res, null);
      samples.push(dt);
    }
    samples.sort((a, b) => a - b);
    const med = samples[1], max = samples[2];
    const limit = stressLine.length > 20000 ? 100 : 50;
    assert.ok(med < limit && max < 250, `ReDoS check exceeded limit (med=${med.toFixed(2)}ms, max=${max.toFixed(2)}ms) on prefix: ${stressLine.slice(0, 22)}`);
  }
  const dtWideTab = sb.detectReportDateFromText(["Từ ngày" + "\t".repeat(30) + "01/12/2026"], "");
  assert.deepEqual({ day: dtWideTab.day, month: dtWideTab.month, year: dtWideTab.year, isRange: dtWideTab.isRange }, { day: 1, month: 12, year: 2026, isRange: false });

  const dtXuatBc = sb.detectReportDateFromText(["Xuất báo cáo ngày: 06/12/2026", "01/12/2026\tA\t1000"], "");
  assert.deepEqual(
    { day: dtXuatBc.day, month: dtXuatBc.month, year: dtXuatBc.year, source: dtXuatBc.source, isRange: dtXuatBc.isRange },
    { day: 1, month: 12, year: 2026, source: "dòng giao dịch", isRange: false }
  );

  // 50b (#4). Multiline CSV with >=3 tab-containing continuation lines and 0 unquoted tabs
  const tabsManyCsv = 'TÊN,MÔ TẢ\nSP1,"dòng 1\na\tb\nc\td\ne\tf"';
  const outCsv = await sb.readReportFileToText(new File([tabsManyCsv], "tabs_many.csv"));
  assert.deepEqual(outCsv.split("\n"), ["TÊN,MÔ TẢ", 'SP1,"dòng 1 a\tb c\td e\tf"']);

  const semiManyCsv = 'TÊN;MÔ TẢ\nSP1;"dòng 1\na\tb\nc\td\ne\tf"';
  const outSemi = await sb.readReportFileToText(new File([semiManyCsv], "tabs_many_semi.csv"));
  assert.deepEqual(outSemi.split("\n"), ["TÊN;MÔ TẢ", 'SP1;"dòng 1 a\tb c\td e\tf"']);

  // 50c (#5a & #5b). buildHd098FromLines blank CTV/ĐL + Truyền hình / non-098 service Level-2 categories
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  const r5a = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 2, "", 240000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
    mk("1", "DS_1", "Đổi sim", 1, 40000, 40000),
    mk("Dịch vụ truyền hình số", "", "", 1, "", 200000),
    mk("2", "TV_1", "Gói truyền hình", 1, 200000, 200000)
  ]);
  assert.deepEqual(r5a.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]]);

  const r5b = sb.buildHd098FromLines([
    ...hdr,
    mk("2200240005 | NV1 - Nhân viên 1", "", "", 1, "", 200000),
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Dịch vụ truyền hình", "", "", 1, "", 200000),
    mk("1", "TV_1", "Gói truyền hình", 1, 200000, 200000)
  ]);
  assert.deepEqual(r5b.rows, []);

  const r5c = sb.buildHd098FromLines([
    ...hdr,
    mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
    mk("Dịch vụ 098 mở rộng", "", "", 1, "", 30000),
    mk("1", "DV098_1", "Đổi sim 098", 1, 30000, 30000),
    mk("Dịch vụ Internet", "", "", 1, "", 200000),
    mk("2", "NET_1", "FTTH 200", 1, 200000, 200000),
    mk("Dịch vụ Camera", "", "", 1, "", 150000),
    mk("3", "CAM_1", "Camera Viettel", 1, 150000, 150000),
    mk("Dịch vụ bảo hiểm", "", "", 1, "", 100000),
    mk("4", "BH_1", "Bảo hiểm", 1, 100000, 100000)
  ]);
  assert.deepEqual(r5c.rows.map(g => [g.code, g.amt]), [["DV098_1", 30000]]);

  // 50d (#6). Namespace-prefixed <rel:Relationship> in xl/_rels/workbook.xml.rels
  const abRelNs = buildZipBuffer([
    ["[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'],
    ["_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ["xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><rel:Relationships xmlns:rel="http://schemas.openxmlformats.org/package/2006/relationships"><rel:Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="alt/sh1.xml"/><rel:Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="alt/ss.xml"/></rel:Relationships>'],
    ["xl/alt/ss.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="1" uniqueCount="1"><si><t>PrefixedRelOK</t></si></sst>'],
    ["xl/alt/sh1.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>']
  ]);
  const uzRelNs = await sb.unzipXlsxEntries(abRelNs);
  assert.ok(uzRelNs["xl/alt/sh1.xml"] && uzRelNs["xl/alt/ss.xml"]);
  assert.equal(await sb.parseXlsxToTSV(abRelNs), "PrefixedRelOK");
});

test("51. Partial <9-slot Card Reconcile preserves unchecked ok owner slot on cross-slot [legacy(1), new(4)] & [new(4), legacy(1)] duplicates", async () => {
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const row = `01/12/2026\tMP_BUG_1\t${longSt}\t700102-Lê Ngọc Toán\tKhách hàng Test\tHD_BUG_1\tPayoo\t300000\t0`;
  const tsv = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    row
  ].join("\n");

  const mId = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_id_51.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = tsv;
  await sb.processUploadedReport();
  const realNewId = mId.days[1].cardItems[0].id;
  const colsTmp = sb.splitReportLine(row);
  const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
  const realLegacyId = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
  assert.notEqual(realLegacyId, realNewId);

  for (const order of ["legacy_first", "new_first"]) {
    const dayNum = 1;
    const m = resetSandboxDayEnv(sb, { day: dayNum, month: 12, year: 2026 });
    const d = m.days[dayNum];
    d.vals.payoo[1] = 300000;
    d.vals.payoo[4] = 300000;
    const legEntry = { id: realLegacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" };
    const newEntry = { id: realNewId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" };
    d.cardItems = order === "legacy_first" ? [legEntry, newEntry] : [newEntry, legEntry];

    vm.runInContext(`uploadContext = { day: ${dayNum}, type: "card", fileName: "card_51_${order}.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsv;
    await sb.processUploadedReport();

    assert.ok(vm.runInContext("pendingManagerReconcileState !== null", sb), order);
    const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    const chk4 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]');
    assert.equal(chk1.dataset.status, "ok", order);
    assert.equal(chk1.disabled, true, order);
    assert.equal(chk4.dataset.status, "diff", order);

    chk4.checked = true;
    sb.applyManagerReconcileSelection();

    assert.equal(d.vals.payoo[1], 300000, `${order}: unchecked ok slot 1 must remain 300,000`);
    assert.equal(d.vals.payoo[4], 0, `${order}: checked diff slot 4 must become 0`);
    assert.equal(d.cardItems.length, 1, order);
    assert.equal(d.cardItems[0].id, realNewId, order);
    assert.equal(d.cardItems[0].staffIdx, 1, order);
    assert.equal(d.cardItems[0].amount, 300000, order);

    await sb.undoDayImport(dayNum);
    assert.equal(d.vals.payoo[1], 300000, `${order}: undoDayImport slot 1`);
    assert.equal(d.vals.payoo[4], 300000, `${order}: undoDayImport slot 4`);
    assert.equal(d.cardItems.length, 2, `${order}: undoDayImport restores both items`);
  }
});

// ==================== ITERATION 7 (GEN 4) REGRESSION TESTS ====================

test("52. matchStaffIndex non-personal/customer-tainted/parenthetical guards, headerless ERP 000 codes vs unit prices, & Card isHeaderlessStoreTag", async () => {
  // 52a (#2a). Non-personal phrases blocked from Vòng 3 & BCCS2 fbHits while keeping real names
  const mReal = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
  for (const np of ["Thanh toán", "Phiếu thanh toán", "Bán sim trang", "Siêu thị HNI23", "Cửa hàng Toán", "2200240005 | TEMP - Thanh toán"]) {
    assert.equal(sb.matchStaffIndex(np, mReal, 1), -1, `Must reject non-personal phrase: ${np}`);
  }
  assert.equal(sb.matchStaffIndex("Thu ngân: Chu Viet Dung", mReal, 1), 3);
  assert.equal(sb.matchStaffIndex("Phương\tHỗ trợ kiểm tra thông tin đơn", mReal, 1), 0);
  assert.equal(sb.matchStaffIndex("Toán - Thanh toán", mReal, 1), 1);

  vm.runInContext(`uploadContext = { day: 1, type: "erp", fileName: "erp_nonpersonal.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = "1\tKhách hàng\tThanh toán\t1000000";
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mReal.days[1].vals.erp[1], 0);

  const mCustom = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mCustom.staff[0] = { name: "Thanh", fullName: "Nguyễn Thị Thanh", erpCode: "", erpHashes: [], bccs: "" };
  mCustom.staff[1] = { name: "Toán", fullName: "Nguyễn Thanh Toán", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  assert.equal(sb.matchStaffIndex("Nguyễn Thị Thanh", mCustom, 1), 0);
  assert.equal(sb.matchStaffIndex("Nguyễn Thanh Toán", mCustom, 1), 1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Nguyễn Thanh Toán", mCustom, 1), 1);
  assert.equal(sb.matchStaffIndex("Thanh toán", mCustom, 1), -1);
  assert.equal(sb.matchStaffIndex("2200240005 | TEMP - Thanh toán", mCustom, 1), -1);

  // 52b (#2b). Pass 2a & customer-tainted field isolation
  const mAnh = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026, useRealStaff: false });
  mAnh.staff[0] = { name: "Ánh", fullName: "Nguyễn Ánh", erpCode: "", erpHashes: [], bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  for (const custStr of [
    "Khách hàng Nguyễn Ánh Anh",
    "Khách hàng Nguyễn Ánh",
    "Khách hàng: Nguyễn Ánh",
    "2200240005 | TEMP - Khách hàng Nguyễn Ánh",
    "2200240005 | TEMP - Khách hàng - Nguyễn Ánh"
  ]) {
    assert.equal(sb.matchStaffIndex(custStr, mAnh, 1), -1, `Customer-tainted must not match: ${custStr}`);
  }
  for (const validStr of [
    "Thu ngân: Nguyễn Ánh",
    "Thu ngân Nguyễn Ánh",
    "NV: Nguyễn Ánh",
    "NV Nguyễn Ánh",
    "Nguyễn Ánh - Hỗ trợ đơn hàng"
  ]) {
    assert.equal(sb.matchStaffIndex(validStr, mAnh, 1), 0, `Role/task prefix must match: ${validStr}`);
  }
  assert.equal(sb.matchStaffIndex("Khách hàng: Lê Ngọc Toán\tThu ngân: Đinh Thanh Phương", mReal, 1), 0);

  // 52c (#2c). BCCS2 & non-BCCS2 employment/branch parenthetical tags + getStaffSlipBccsLines
  for (const tagOk of [
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (Thử việc)",
    "Đinh Thanh Phương (Thử việc)",
    "Đinh Thanh Phương [Thử việc]",
    "Đinh Thanh Phương (NV thử việc)",
    "2200240005 | TEMP - Đinh Thanh Phương (HNI23)",
    "2200240005 | TEMP - Đinh Thanh Phương-HNI23",
    "Đinh Thanh Phương (Chính thức)",
    "Đinh Thanh Phương (Thực tập)",
    "Đinh Thanh Phương (Thực tập sinh)",
    "Đinh Thanh Phương (CN Hà Nội)",
    "Đinh Thanh Phương (Siêu thị HNI23)",
    "Đinh Thanh Phương (HNI23 - Ca 1)"
  ]) {
    assert.equal(sb.matchStaffIndex(tagOk, mReal, 1), 0, `Parenthetical tag must match slot 0: ${tagOk}`);
  }
  for (const tagReject of [
    "2200240005 | TEMP - Đinh Thanh Phương (Lê Ngọc Toán)",
    "2200240005 | TEMP - Đinh Thanh Phương (Bình)",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (999999_HNI)"
  ]) {
    assert.equal(sb.matchStaffIndex(tagReject, mReal, 1), -1, `Contradicting tag must return -1: ${tagReject}`);
  }

  mReal.days[1].sharedReports = {
    bccs: {
      text: [
        "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT",
        "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương (Thử việc)\t\t\t1\t\t50000",
        "1\tDS_01\tĐổi sim\t1\t50000\t50000",
        "2200240005 | TEMP - Lê Ngọc Toán (HNI23)\t\t\t1\t\t80000",
        "1\tHM_01\tHòa mạng\t1\t80000\t80000"
      ].join("\n")
    }
  };
  const slip0 = sb.getStaffSlipBccsLines(mReal, mReal.days[1], 1, 0);
  const slip1 = sb.getStaffSlipBccsLines(mReal, mReal.days[1], 1, 1);
  assert.equal(slip0.length, 1);
  assert.equal(slip0[0].amount, 50000);
  assert.equal(slip1.length, 1);
  assert.equal(slip1[0].amount, 80000);

  // 52d (#3). Headerless ERP unknown 000 codes vs unit prices (single-row & multi-row)
  for (const [fn, row, expCode, expName] of [
    ["erp_unk990_knownname.tsv", "1\tĐinh Thanh Phương\t990000\t1000000", "990000", "Đinh Thanh Phương"],
    ["erp_unk990_newname.tsv", "1\tTrần Mới\t990000\t1000000", "990000", "Trần Mới"],
    ["erp_unk842.tsv", "1\tĐinh Thanh Phương\t842000\t1684000", "842000", "Đinh Thanh Phương"],
    ["erp_unk_qty_gap.tsv", "1\tĐinh Thanh Phương\t1\t990000\t1000000", "990000", "Đinh Thanh Phương"]
  ]) {
    const mE = resetSandboxDayEnv(sb, { day: 2, month: 12, year: 2026 });
    vm.runInContext(`uploadContext = { day: 2, type: "erp", fileName: "${fn}", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = row;
    await sb.processUploadedReport();
    const pend = vm.runInContext("pendingImportState", sb);
    assert.ok(pend && pend.unknownList.length === 1, fn);
    assert.equal(pend.unknownList[0].erpCode, expCode, fn);
    assert.equal(pend.unknownList[0].fullName, expName, fn);
    assert.equal(pend.knownSums.erp[0], 0, fn);
    assert.equal(mE.days[2].vals.erp[0], 0, fn);
    sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
  }

  for (const unitPrice of [250000, 500000, 100000]) {
    const mP = resetSandboxDayEnv(sb, { day: 3, month: 12, year: 2026 });
    vm.runInContext(`uploadContext = { day: 3, type: "erp", fileName: "erp_price_${unitPrice}.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `1\tPhương\t${unitPrice}\t1000000`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("pendingImportState", sb), null, `Price ${unitPrice} must be excluded`);
    assert.equal(mP.days[3].vals.erp[0], 1000000);
  }

  const mMultiCode = resetSandboxDayEnv(sb, { day: 4, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 4, type: "erp", fileName: "erp_multi_code.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "1\tĐinh Thanh Phương\t100000\t1000000",
    "2\tLê Ngọc Toán\t700102\t2000000"
  ].join("\n");
  await sb.processUploadedReport();
  const pendMc = vm.runInContext("pendingImportState", sb);
  assert.ok(pendMc && pendMc.unknownList.length === 1);
  assert.equal(pendMc.unknownList[0].erpCode, "100000");
  assert.equal(pendMc.unknownList[0].fullName, "Đinh Thanh Phương");
  assert.equal(pendMc.knownSums.erp[1], 2000000);
  assert.equal(pendMc.knownSums.erp[0], 0);
  assert.equal(mMultiCode.days[4].vals.erp[0], 0);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

  const mMultiMetric = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "erp", fileName: "erp_multi_metric.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "1\tĐinh Thanh Phương\t250000\t1000000",
    "2\tLê Ngọc Toán\t250000\t500000"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mMultiMetric.days[5].vals.erp[0], 1000000);
  assert.equal(mMultiMetric.days[5].vals.erp[1], 500000);

  // 52e (#4). Card isHeaderlessStoreTag with hyphenated names, parenthetical branch tags, & store tags
  const mCardCfg = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  mCardCfg.staff[5] = { name: "Bích-Ngọc", fullName: "Bích-Ngọc", erpCode: "849999", erpHashes: sb.buildStaffErpHashes("849999"), bccs: "" };
  vm.runInContext("matchStaffPrepCache.clear()", sb);
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_hyphen_cfg.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "05/12/2026\tMP1\t849999 - Bích-Ngọc\tFT1\tVNPay\t500000",
    "05/12/2026\tMP2\t849999 - Bích-Ngọc (HNI23)\tKhách lẻ\tFT2\tVNPay\t200000\t0",
    "05/12/2026\tMP3\t849999 - Cửa hàng trưởng Bích-Ngọc\tKhách lẻ\tFT3\tPayoo\t300000\t0",
    "05/12/2026\tMP4\t330135 - Siêu thị HNI23\tPhương\tFT4\tVNPay\t100000",
    "05/12/2026\tMP5\t330135 - HNI-TT\tToán\tFT5\tPayoo\t150000",
    "05/12/2026\tMP6\t330135 - CH1\tPhương\tFT6\tVNPay\t50000"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(vm.runInContext("pendingImportState", sb), null);
  assert.equal(mCardCfg.days[5].vals.vnpay[5], 700000);
  assert.equal(mCardCfg.days[5].vals.payoo[5], 300000);
  assert.equal(mCardCfg.days[5].vals.vnpay[0], 150000);
  assert.equal(mCardCfg.days[5].vals.payoo[1], 150000);

  const mCardUnk = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_hyphen_unk.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "05/12/2026\tMP1\t849999 - Bích-Ngọc\tKhách lẻ\tFT1\tVNPay\t500000\t0",
    "05/12/2026\tMP2\t330135 - Cửa hàng trưởng Bích-Ngọc\tKhách lẻ\tFT2\tVNPay\t50000\t0",
    "05/12/2026\tMP3\t330135 - HNI23 TT\tPhương\tFT3\tVNPay\t100000"
  ].join("\n");
  await sb.processUploadedReport();
  const pendCardUnk = vm.runInContext("pendingImportState", sb);
  assert.ok(pendCardUnk && pendCardUnk.unknownList.length === 2);
  assert.equal(pendCardUnk.unknownList[0].fullName, "Bích-Ngọc");
  assert.equal(pendCardUnk.unknownList[1].fullName, "Cửa hàng trưởng Bích-Ngọc");
  assert.equal(pendCardUnk.knownSums.vnpay[0], 100000);
  sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();
});

test("53. buildHd098FromLines #6a/#6b (Dịch vụ hòa mạng/di động vs Sản phẩm dịch vụ truyền hình), readReportFileToText inch_ml3.csv, and wide-tab date range", async () => {
  const hdr = [
    "BÁO CÁO DOANH THU THEO LOẠI HÀNG",
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT"
  ];
  const mk = (tt, code, name, qty, price, amt) => `${tt}\t${code}\t${name}\t${qty}\t${price}\t${amt}`;

  // #6a: Valid CTV/ĐL L3 subcategories starting with "Dịch vụ ..."
  for (const subCat of ["Dịch vụ hòa mạng", "Dịch vụ di động"]) {
    const rNum = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", 1, "", 50000),
      mk(subCat, "", "", 1, "", 50000),
      mk("1", "HM1", "Hòa mạng", 1, 50000, 50000)
    ]);
    assert.deepEqual(rNum.rows.map(g => [g.code, g.amt]), [["HM1", 50000]], subCat);
    assert.equal(rNum.totalReport, 50000, subCat);

    const rBlank = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
      mk(subCat, "", "", "", "", ""),
      mk("1", "HM1", "Hòa mạng", 1, 50000, 50000)
    ]);
    assert.deepEqual(rBlank.rows.map(g => [g.code, g.amt]), [["HM1", 50000]], `${subCat} blank`);
  }

  // #6b: "Sản phẩm dịch vụ truyền hình" & sibling "Sản phẩm dịch vụ ..." L2 categories excluded
  for (const sib of ["Sản phẩm dịch vụ truyền hình", "Sản phẩm dịch vụ Internet", "Sản phẩm dịch vụ Camera", "Sản phẩm dịch vụ bảo hiểm"]) {
    const rSib1 = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
      mk("Làm dịch vụ tại CHTT", "", "", 1, "", 40000),
      mk("1", "DS_1", "Đổi sim", 1, 40000, 40000),
      mk(sib, "", "", 1, "", 200000),
      mk("2", "TV_1", "Gói ngoài", 1, 200000, 200000)
    ]);
    assert.deepEqual(rSib1.rows.map(g => [g.code, g.amt]), [["DS_1", 40000]], sib);

    const rSib0 = sb.buildHd098FromLines([
      ...hdr,
      mk("CTV/ĐL làm dịch vụ", "", "", "", "", ""),
      mk(sib, "", "", 1, "", 200000),
      mk("1", "TV_1", "Gói ngoài", 1, 200000, 200000)
    ]);
    assert.deepEqual(rSib0.rows, [], `${sib} 0-item`);
  }

  // #7: CSV combining badClose ("15" LED"), 1 unquoted tab, and multiline quoted tabs
  const inchMl3 = 'TEN,MOTA,GIA\n"Man hinh 15" LED",A\tB,1000\nMouse,"dong 1\na\tb\nc\td",200';
  const outInch = await sb.readReportFileToText(new File([inchMl3], "inch_ml3.csv"));
  assert.deepEqual(outInch.split("\n"), [
    "TEN,MOTA,GIA",
    '"Man hinh 15" LED",A\tB,1000',
    'Mouse,"dong 1 a\tb c\td",200'
  ]);

  const inchMl3Semi = 'TEN;MOTA;GIA\n"Man hinh 15" LED";A\tB;1000\nMouse;"dong 1\na\tb\nc\td";200';
  assert.equal((await sb.readReportFileToText(new File([inchMl3Semi], "inch_ml3_semi.csv"))).split("\n").length, 3);

  // Cross-line badClose TSV with commas + clean multiline cell must stay TSV
  const advTsv = "STT\tMÃ\tTÊN\tGHI CHÚ\tTIỀN\n1\tSP1\t\"55 inch TV\tA, B, C\t1000\n2\tSP2\t\"65 inch TV\tD, E, F\t2000\n3\tSP3\t\"Chuột\ndòng 2\"\tG, H, I, J, K, L, M, N, O, P\t3000";
  assert.equal((await sb.readReportFileToText(new File([advTsv], "adv.txt"))).split("\n").length, 5);

  // Wide >24-tab date range
  const dWideRange = sb.detectReportDateFromText(["Từ ngày" + "\t".repeat(30) + "01/12/2026" + "\t".repeat(30) + "Đến ngày" + "\t".repeat(30) + "03/12/2026"], "");
  assert.equal(dWideRange.isRange, true);
  assert.deepEqual({ ...dWideRange.fromDate }, { day: 1, month: 12, year: 2026 });
  assert.deepEqual({ ...dWideRange.toDate }, { day: 3, month: 12, year: 2026 });
});

test("54. Card Reconcile + Duplicate Collapse + Reassignment Matrix (iter6_chal2 #1/#2 & iter6_chal1 #5)", async () => {
  const longSt = "HNI23 - SIÊU THỊ VIETTEL HÀ NỘI ĐỊA CHỈ DÀI ĐỂ TẠO CHÊNH LỆCH LEGACY ID 2026";
  const hdr = "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI";
  const mkRow = (mp, staffCol, hd, cardType, thu, chi = 0) =>
    `01/12/2026\t${mp}\t${longSt}\t${staffCol}\tKhách hàng Test\t${hd}\t${cardType}\t${thu}\t${chi}`;
  const computeIds = async (rowStr, key, amt) => {
    const mTmp = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_id_tmp.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowStr}`;
    await sb.processUploadedReport();
    const newId = mTmp.days[1].cardItems[0].id;
    const detail = mTmp.days[1].cardItems[0].detail;
    const colsTmp = sb.splitReportLine(rowStr);
    const thuTmp = Math.round(sb.parseNumberVN(colsTmp[7]) || 0);
    const skipCol = thuTmp !== 0 ? 7 : 8;
    const legDetail = colsTmp.filter((_, ci) => ci !== skipCol && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
    const legacyId = "c_" + sb.sha256Hex(`${key}|${amt}|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
    assert.notEqual(legacyId, newId);
    return { newId, legacyId, detail };
  };

  const rowToan = mkRow("MP_54_1", "700102-Lê Ngọc Toán", "HD_54_1", "Payoo", 300000);
  const tsvToan = `${hdr}\n${rowToan}`;
  const { newId, legacyId, detail: detailToan } = await computeIds(rowToan, "payoo", 300000);

  // 54a (#1). Natural managerDecideCardClaim Repro A, C3c, C4c, & C7b (Staff 0)
  {
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.cardItems = [{ id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" }];
    d.cardPool = [{ id: newId, key: "payoo", owner: 1, ownerName: "Toán", amount: 300000, detail: detailToan }];
    d.cardClaims = Array.from({ length: 9 }, () => []);
    d.cardClaims[0] = [{ id: newId, from: 1, ts: 1000 }];
    await sb.managerDecideCardClaim(1, 0, newId, true, true);
    assert.equal(d.vals.payoo[0], 300000);
    assert.equal(d.vals.payoo[1], 0);
    assert.equal(d.cardItems.length, 2);

    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54a_repro.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.payoo[0], 300000);
    assert.equal(d.vals.payoo[1], 0);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[newId, 0]]);
    await sb.undoDayImport(1);
    assert.equal(d.cardItems.length, 2);
  }

  {
    // C3c: [new(4), legacy(1)], incoming slot 1, checked [1]
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.vals.payoo[4] = 300000;
    d.cardItems = [
      { id: newId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" },
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54a_c3c.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.payoo[4], 300000);
    assert.equal(d.vals.payoo[1], 0);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[newId, 4]]);
  }

  {
    // C4c: VNPay 500,000 [legacy(1), new(3)], incoming slot 1, checked [1]
    const rowVn = mkRow("MP_54_VN", "700102-Lê Ngọc Toán", "HD_54_VN", "VNPay", 500000);
    const { newId: vnNew, legacyId: vnLeg } = await computeIds(rowVn, "vnpay", 500000);
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.vals.vnpay[3] = 500000;
    d.cardItems = [
      { id: vnLeg, key: "vnpay", staffIdx: 1, amount: 500000, detail: "Old VN 1" },
      { id: vnNew, key: "vnpay", staffIdx: 3, amount: 500000, detail: "New VN 3" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54a_c4c.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowVn}`;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.vnpay[3], 500000);
    assert.equal(d.vals.vnpay[1], 0);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[vnNew, 3]]);
  }

  {
    // C7b: Staff 0 mode ([legacy(0), new(4)] w/ inc 0; [legacy(4), new(0)] w/ inc 4 + extra 0)
    const now = new Date();
    const td = now.getDate(), tm = now.getMonth() + 1, ty = now.getFullYear();
    const ddmmyyyy = `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`;
    const mkTodayRow = (mp, staffCol, hd, cardType, thu, chi = 0) =>
      `${ddmmyyyy}\t${mp}\t${longSt}\t${staffCol}\tKhách hàng Test\t${hd}\t${cardType}\t${thu}\t${chi}`;
    const computeTodayIds = async (rowStr, key, amt) => {
      const mTmp = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
      vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_id_td.tsv", fromFile: true };`, sb);
      sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowStr}`;
      await sb.processUploadedReport();
      const newIdT = mTmp.days[td].cardItems[0].id;
      const colsTmp = sb.splitReportLine(rowStr);
      const legDetail = colsTmp.filter((_, ci) => ci !== 7 && String(colsTmp[ci] || "").trim()).join(" | ").slice(0, 180);
      const legacyIdT = "c_" + sb.sha256Hex(`${key}|${amt}|${sb.stripAccentsVN(legDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);
      assert.notEqual(legacyIdT, newIdT);
      return { newId: newIdT, legacyId: legacyIdT };
    };

    const rowPhuong = mkTodayRow("MP_54_1", "842100-Đinh Thanh Phương", "HD_54_1", "Payoo", 300000);
    const { newId: pNew, legacyId: pLeg } = await computeTodayIds(rowPhuong, "payoo", 300000);
    const m1 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
    const d1 = m1.days[td];
    d1.vals.payoo[4] = 300000;
    d1.cardItems = [
      { id: pLeg, key: "payoo", staffIdx: 0, amount: 300000, detail: "Old on 0" },
      { id: pNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" }
    ];
    vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_54a_c7b_1.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowPhuong}`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "committed");
    assert.equal(d1.vals.payoo[0], 0);
    assert.equal(d1.vals.payoo[4], 300000);
    assert.deepEqual(Array.from(d1.cardItems, it => [it.id, it.staffIdx]), [[pNew, 4]]);

    const rowAnh = mkTodayRow("MP_54_1", "700103-Nguyễn Đức Anh", "HD_54_1", "Payoo", 300000);
    const { newId: aNew, legacyId: aLeg } = await computeTodayIds(rowAnh, "payoo", 300000);
    const rowPhuongVn = mkTodayRow("MP_54_PVN", "842100-Đinh Thanh Phương", "HD_54_PVN", "VNPay", 100000);
    const { newId: pVnNew } = await computeTodayIds(rowPhuongVn, "vnpay", 100000);
    const m2 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
    const d2 = m2.days[td];
    d2.vals.payoo[0] = 300000;
    d2.cardItems = [
      { id: aLeg, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old on 4" },
      { id: aNew, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }
    ];
    vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_54a_c7b_2.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowAnh}\n${rowPhuongVn}`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "committed");
    assert.equal(d2.vals.payoo[0], 300000);
    assert.equal(d2.vals.payoo[4], 0);
    assert.equal(d2.vals.vnpay[0], 100000);
    assert.deepEqual(Array.from(d2.cardItems, it => [it.id, it.staffIdx]), [[pVnNew, 0], [aNew, 0]]);

    const m3 = resetSandboxDayEnv(sb, { day: td, month: tm, year: ty });
    const d3 = m3.days[td];
    d3.vals.payoo[0] = 300000;
    d3.cardItems = [
      { id: aLeg, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old on 4" },
      { id: aNew, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }
    ];
    vm.runInContext(`cloudUser = { uid: "u0", email: "phuong@hni23.vn" }; cloudServerRole = "staff"; cloudStaffPinnedSlot = 0;`, sb);
    vm.runInContext(`uploadContext = { day: ${td}, type: "card", fileName: "card_54a_c7b_3.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowAnh}`;
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("lastUploadCommitOutcome", sb), "reconciled_only");
    assert.equal(d3.vals.payoo[0], 300000);
    assert.equal(d3.vals.payoo[4], 0);
    assert.deepEqual(Array.from(d3.cardItems, it => [it.id, it.staffIdx]), [[aNew, 0]]);
  }

  // 54b (iter6_chal1 #5 + Corner Case D)
  {
    const rowDucAnh = mkRow("MP_54_DA", "700103-Nguyễn Đức Anh", "HD_54_DA", "Payoo", 300000);
    const { newId: daNew, legacyId: daLeg } = await computeIds(rowDucAnh, "payoo", 300000);
    for (const order of ["legacy_first", "new_first"]) {
      const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
      const d = m.days[1];
      d.vals.payoo[1] = 300000;
      d.vals.payoo[4] = 600000;
      const legE = { id: daLeg, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" };
      const newE = { id: daNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" };
      d.cardItems = order === "legacy_first" ? [legE, newE] : [newE, legE];

      vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54b_${order}.tsv", fromFile: true };`, sb);
      sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowDucAnh}`;
      await sb.processUploadedReport();
      const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
      const chk4 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]');
      assert.equal(chk1.checked, false, order);
      chk4.checked = true;
      sb.applyManagerReconcileSelection();
      assert.equal(d.vals.payoo[1], 300000, `${order}: unchecked diff slot 1 must remain 300,000`);
      assert.equal(d.vals.payoo[4], 300000, `${order}: checked slot 4 becomes 300,000`);
      assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [[daNew, 4]], order);
      await sb.undoDayImport(1);
      assert.equal(d.vals.payoo[1], 300000, order);
      assert.equal(d.vals.payoo[4], 600000, order);
      assert.equal(d.cardItems.length, 2, order);
    }

    // Corner Case D: extra item raises finalW > preW while preW === keptW
    const rowOther4 = mkRow("MP_54_O4", "700103-Nguyễn Đức Anh", "HD_54_O4", "Payoo", 200000);
    const { newId: o4New } = await computeIds(rowOther4, "payoo", 200000);
    const rowExtra4 = mkRow("MP_54_E4", "700103-Nguyễn Đức Anh", "HD_54_E4", "Payoo", 100000);
    const mD = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dD = mD.days[1];
    dD.vals.payoo[1] = 300000;
    dD.vals.payoo[4] = 500000;
    dD.cardItems = [
      { id: daLeg, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" },
      { id: daNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" },
      { id: o4New, key: "payoo", staffIdx: 4, amount: 200000, detail: "Other on 4" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54b_cornerD.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowDucAnh}\n${rowOther4}\n${rowExtra4}`;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dD.vals.payoo[1], 300000, "Corner Case D must not deduct unchecked slot 1");
    assert.equal(dD.vals.payoo[4], 600000);
  }

  // 54c (#2). Manager clear in Reconcile Modal: C3b, Check 1, & [legacy(1), new(0)] C3b variant
  {
    const rowVn0 = mkRow("MP_54_VN0", "842100-Đinh Thanh Phương", "HD_54_VN0", "VNPay", 150000);
    const { newId: vn0New } = await computeIds(rowVn0, "vnpay", 150000);
    // C3b: slot 1 "ok" disabled (300k), slot 0 checked (payoo 300k -> vnpay 150k)
    const m = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const d = m.days[1];
    d.vals.payoo[0] = 300000;
    d.vals.payoo[1] = 300000;
    d.cardItems = [
      { id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" },
      { id: "c_other_1", key: "payoo", staffIdx: 1, amount: 300000, detail: "Other 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54c_c3b.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowVn0}`;
    await sb.processUploadedReport();
    const chk1 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    const chk0 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]');
    assert.equal(chk1.dataset.status, "ok");
    assert.equal(chk1.disabled, true);
    chk0.checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(d.vals.payoo[0], 0);
    assert.equal(d.vals.vnpay[0], 150000);
    assert.equal(d.vals.payoo[1], 300000);
    assert.deepEqual(Array.from(d.cardItems, it => [it.id, it.staffIdx]), [["c_other_1", 1], [vn0New, 0]]);
    await sb.undoDayImport(1);
    assert.equal(d.vals.payoo[0], 300000);
    assert.equal(d.vals.vnpay[0], 0);
    assert.equal(d.cardItems.length, 2);

    // Check 1: slot 1 "new" unchecked, slot 0 checked (300k -> 0)
    const mChk1 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dChk1 = mChk1.days[1];
    dChk1.vals.payoo[0] = 300000;
    dChk1.cardItems = [{ id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54c_chk1.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = false;
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dChk1.vals.payoo[0], 0);
    assert.equal(dChk1.vals.payoo[1], 0);
    assert.deepEqual(Array.from(dChk1.cardItems), []);

    // [legacy(1), new(0)] C3b variant: slot 1 "ok" disabled (300k), slot 0 checked (payoo 300k -> vnpay 150k)
    const mVar = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dVar = mVar.days[1];
    dVar.vals.payoo[0] = 300000;
    dVar.vals.payoo[1] = 300000;
    dVar.cardItems = [
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old on 1" },
      { id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New on 0" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54c_var.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowVn0}`;
    await sb.processUploadedReport();
    const chk1v = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    assert.equal(chk1v.dataset.status, "ok");
    assert.equal(chk1v.disabled, true);
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="0"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dVar.vals.payoo[0], 0);
    assert.equal(dVar.vals.vnpay[0], 150000);
    assert.equal(dVar.vals.payoo[1], 300000);
    assert.deepEqual(Array.from(dVar.cardItems, it => [it.id, it.staffIdx]), [[newId, 1], [vn0New, 0]]);
  }

  // 54d (Edge parity). selectedExtras [legacy(6), new(4)], negative/mixed refunds, 3-entry & C1/C2 subsets
  {
    const rowEx = mkRow("MP_54_EX", "999888-Trần Mới", "HD_54_EX", "Payoo", 300000);
    const colsEx = sb.splitReportLine(rowEx);
    const legExDetail = colsEx.filter((_, ci) => ci !== 7 && String(colsEx[ci] || "").trim()).join(" | ").slice(0, 180);
    const exLeg = "c_" + sb.sha256Hex(`payoo|300000|${sb.stripAccentsVN(legExDetail).replace(/\s+/g, " ").trim()}`).slice(0, 16);

    const mEx = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dEx = mEx.days[1];
    dEx.vals.payoo[6] = 300000;
    dEx.vals.payoo[4] = 300000;
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_ex_id.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowEx}`;
    await sb.processUploadedReport();
    const pendExId = vm.runInContext("pendingImportState", sb);
    const exNew = pendExId.unknownList[0].items[0].id;
    sb.cancelExtraStaffModal && sb.cancelExtraStaffModal();

    const mEx2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dEx2 = mEx2.days[1];
    dEx2.vals.payoo[6] = 300000;
    dEx2.vals.payoo[4] = 300000;
    dEx2.cardItems = [
      { id: exLeg, key: "payoo", staffIdx: 6, amount: 300000, detail: "Old on 6" },
      { id: exNew, key: "payoo", staffIdx: 4, amount: 300000, detail: "New on 4" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_ex.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowEx}`;
    await sb.processUploadedReport();
    sb.document.querySelector('.extra-staff-slot[data-idx="0"]').value = "6";
    sb.confirmExtraStaffImport(true);
    const chk6 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="6"]');
    const chk4 = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]');
    assert.equal(chk6.dataset.status, "ok");
    assert.equal(chk6.disabled, true);
    chk4.checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dEx2.vals.payoo[6], 300000);
    assert.equal(dEx2.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dEx2.cardItems, it => [it.id, it.staffIdx]), [[exNew, 6]]);

    // Negative refund -200,000 + mixed +300k / -200k
    const rowNeg = mkRow("MP_54_NEG", "700102-Lê Ngọc Toán", "HD_54_NEG", "Payoo", 0, 200000);
    const { newId: negNew, legacyId: negLeg } = await computeIds(rowNeg, "payoo", -200000);
    const mNeg = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dNeg = mNeg.days[1];
    dNeg.vals.payoo[4] = -200000;
    dNeg.vals.payoo[1] = 0;
    dNeg.cardItems = [
      { id: negLeg, key: "payoo", staffIdx: 4, amount: -200000, detail: "Old neg 4" },
      { id: negNew, key: "payoo", staffIdx: 1, amount: -200000, detail: "New neg 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_neg.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowNeg}`;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(dNeg.vals.payoo[1], -200000);
    assert.equal(dNeg.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dNeg.cardItems, it => [it.id, it.staffIdx]), [[negNew, 1]]);

    const mMix = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dMix = mMix.days[1];
    dMix.vals.payoo[1] = 100000;
    dMix.vals.payoo[4] = -200000;
    dMix.cardItems = [
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Pos 1" },
      { id: negLeg, key: "payoo", staffIdx: 4, amount: -200000, detail: "Old neg 4" },
      { id: negNew, key: "payoo", staffIdx: 1, amount: -200000, detail: "New neg 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_mix.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowNeg}`;
    await sb.processUploadedReport();
    assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').dataset.status, "ok");
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dMix.vals.payoo[1], 100000);
    assert.equal(dMix.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dMix.cardItems, it => [it.id, it.staffIdx]), [[newId, 1], [negNew, 1]]);

    const mMix2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dMix2 = mMix2.days[1];
    dMix2.vals.payoo[1] = 300000;
    dMix2.vals.payoo[4] = -200000;
    dMix2.cardItems = [
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Pos 1" },
      { id: negLeg, key: "payoo", staffIdx: 4, amount: -200000, detail: "Old neg 4" },
      { id: negNew, key: "payoo", staffIdx: 1, amount: -200000, detail: "New neg 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_mix2.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = `${hdr}\n${rowToan}\n${rowNeg}`;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = true;
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = false;
    sb.applyManagerReconcileSelection();
    assert.equal(dMix2.vals.payoo[1], 100000);
    assert.equal(dMix2.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dMix2.cardItems, it => [it.id, it.staffIdx]), [[newId, 1], [negNew, 1]]);

    // 3-entry [legacy(4), legacy(3), new(1)]: no double-deduction across unchecked slots 4 & 3
    const mTri = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dTri = mTri.days[1];
    dTri.vals.payoo[4] = 300000;
    dTri.vals.payoo[3] = 300000;
    dTri.cardItems = [
      { id: legacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old 4" },
      { id: legacyId, key: "payoo", staffIdx: 3, amount: 300000, detail: "Old 3" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_tri.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.applyManagerReconcileSelection();
    assert.equal(dTri.vals.payoo[1], 300000);
    assert.equal(dTri.vals.payoo[4] + dTri.vals.payoo[3], 300000, "Must deduct only once across 3-entry collapse");
    assert.deepEqual(Array.from(dTri.cardItems, it => [it.id, it.staffIdx]), [[newId, 1]]);

    // 3-entry [new(4), legacy(1), new(1)] & same-slot [legacy(1), new(1)]
    const mTri2 = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dTri2 = mTri2.days[1];
    dTri2.vals.payoo[4] = 300000;
    dTri2.vals.payoo[1] = 300000;
    dTri2.cardItems = [
      { id: newId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New 4" },
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old 1" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_tri2.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    assert.equal(sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').dataset.status, "ok");
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="4"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dTri2.vals.payoo[1], 300000);
    assert.equal(dTri2.vals.payoo[4], 0);
    assert.deepEqual(Array.from(dTri2.cardItems, it => [it.id, it.staffIdx]), [[newId, 1]]);

    const mTri2b = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dTri2b = mTri2b.days[1];
    dTri2b.vals.payoo[4] = 300000;
    dTri2b.vals.payoo[1] = 600000;
    dTri2b.cardItems = [
      { id: newId, key: "payoo", staffIdx: 4, amount: 300000, detail: "New 4" },
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old 1" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_tri2b.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]').checked = true;
    sb.applyManagerReconcileSelection();
    assert.equal(dTri2b.vals.payoo[4], 300000);
    assert.equal(dTri2b.vals.payoo[1], 0);
    assert.deepEqual(Array.from(dTri2b.cardItems, it => [it.id, it.staffIdx]), [[newId, 4]]);

    const mSame = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
    const dSame = mSame.days[1];
    dSame.vals.payoo[1] = 300000;
    dSame.cardItems = [
      { id: legacyId, key: "payoo", staffIdx: 1, amount: 300000, detail: "Old 1" },
      { id: newId, key: "payoo", staffIdx: 1, amount: 300000, detail: "New 1" }
    ];
    vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_same.tsv", fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = tsvToan;
    await sb.processUploadedReport();
    const chk1s = sb.document.querySelector('.mgr-reconcile-chk[data-sidx="1"]');
    assert.equal(chk1s.dataset.status, "ok");
    sb.applyManagerReconcileSelection();
    assert.equal(dSame.vals.payoo[1], 300000);

    // C1/C2 subsets [1], [1,4], [0], [0,1,4] across both orders of [legacy(4), new(0)]
    const expectedSubsetState = {
      "[1]": { v0: 300000, v1: 0, v4: 300000, items: [[newId, 0]] },
      "[1,4]": { v0: 300000, v1: 0, v4: 0, items: [[newId, 0]] },
      "[0]": { v0: 0, v1: 0, v4: 300000, items: [] },
      "[0,1,4]": { v0: 300000, v1: 0, v4: 0, items: [[newId, 0]] }
    };
    for (const order of ["legacy_first", "new_first"]) {
      for (const subset of [[1], [1, 4], [0], [0, 1, 4]]) {
        const mSub = resetSandboxDayEnv(sb, { day: 1, month: 12, year: 2026 });
        const dSub = mSub.days[1];
        dSub.vals.payoo[0] = 300000;
        dSub.vals.payoo[4] = 300000;
        const l4 = { id: legacyId, key: "payoo", staffIdx: 4, amount: 300000, detail: "Old 4" };
        const n0 = { id: newId, key: "payoo", staffIdx: 0, amount: 300000, detail: "New 0" };
        dSub.cardItems = order === "legacy_first" ? [l4, n0] : [n0, l4];
        vm.runInContext(`uploadContext = { day: 1, type: "card", fileName: "card_54d_sub.tsv", fromFile: true };`, sb);
        sb.document.getElementById("reportPasteArea").value = tsvToan;
        await sb.processUploadedReport();
        for (const s of [0, 1, 4]) {
          const chk = sb.document.querySelector(`.mgr-reconcile-chk[data-sidx="${s}"]`);
          if (chk && !chk.disabled) chk.checked = subset.includes(s);
        }
        sb.applyManagerReconcileSelection();
        const key = JSON.stringify(subset);
        const exp = expectedSubsetState[key];
        assert.equal(dSub.vals.payoo[0], exp.v0, `${order} ${key} slot 0`);
        assert.equal(dSub.vals.payoo[1], exp.v1, `${order} ${key} slot 1`);
        assert.equal(dSub.vals.payoo[4], exp.v4, `${order} ${key} slot 4`);
        assert.deepEqual(Array.from(dSub.cardItems, it => [it.id, it.staffIdx]), exp.items, `${order} ${key} items`);
      }
    }
  }
});

test("55. T2-F3-04 money clamping (MAX_MONEY_ABS) & non-finite rejection across ERP, Card, BCCS2, and CK DV imports", async () => {
  const cap = 1000000000000;

  // 55a. Exact T2-F3-04 ERP scenario: 9.999.999.999.999.999 clamped to 1,000,000,000,000 & Infinity -> 0
  const m1 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "erp", fileName: "", fromFile: false };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "Từ ngày: 05/12/2026",
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t700102\tLê Ngọc Toán\t9.999.999.999.999.999",
    "2\t700104\tChu Việt Dũng\tInfinity"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m1.days[5].vals.erp[1], cap);
  assert.equal(m1.days[5].vals.erp[3], 0);
  assert.ok(Number.isNaN(sb.parseNumberVN("1e999")));
  assert.ok(Number.isNaN(sb.parseNumberVN("9".repeat(400))));

  // 55b. Negative overflow, scientific Infinity, multi-row sum overflow, & normal negative refund preserved
  const m2 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "erp", fileName: "erp_clamp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "Từ ngày: 05/12/2026",
    "STT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN",
    "1\t842100\tĐinh Thanh Phương\t600000000000",
    "2\t842100\tĐinh Thanh Phương\t600000000000",
    "3\t700102\tLê Ngọc Toán\t-9.999.999.999.999.999",
    "4\t700101\tNguyễn Thu Trang\t-1200000",
    "5\t700104\tChu Việt Dũng\t1e999"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m2.days[5].vals.erp[0], cap);
  assert.equal(m2.days[5].vals.erp[1], -cap);
  assert.equal(m2.days[5].vals.erp[2], -1200000);
  assert.equal(m2.days[5].vals.erp[3], 0);

  // 55c. Card, BCCS2, and CK DV oversized amounts also clamped safely
  const m3 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "card", fileName: "card_clamp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "NGÀY\tMÃ PHIẾU\tSIÊU THỊ\tTHU NGÂN\tKHÁCH HÀNG\tHĐ CÀ THẺ\tLOẠI THẺ\tTIỀN THU\tTIỀN CHI",
    "05/12/2026\tMP1\tHNI23\t700102-Lê Ngọc Toán\tKH1\tHD1\tPayoo\t9999999999999\t0",
    "05/12/2026\tMP2\tHNI23\t842100-Đinh Thanh Phương\tKH2\tHD2\tVNPay\t0\t9999999999999"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m3.days[5].vals.payoo[1], cap);
  assert.equal(m3.days[5].vals.vnpay[0], -cap);

  const m4 = resetSandboxDayEnv(sb, { day: 5, month: 12, year: 2026 });
  vm.runInContext(`uploadContext = { day: 5, type: "bccs", fileName: "bccs_clamp.tsv", fromFile: true };`, sb);
  sb.document.getElementById("reportPasteArea").value = [
    "TT\tMã hàng\tMặt hàng\tSố lượng\tĐơn giá\tTiền có VAT",
    "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương\t\t\t1\t\t9999999999999",
    "CTV/ĐL làm dịch vụ\t\t\t1\t\t9999999999999"
  ].join("\n");
  await sb.processUploadedReport();
  assert.equal(m4.days[5].vals.dv098[0], cap);

  const ckRes = sb.parseCkDvBankReport([
    "Ngày giao dịch\tGhi có\tTài khoản đối ứng\tBút toán\tMô tả",
    "05/12/2026\t9999999999999\t0123456789\tFT123\tCK oversized",
    "05/12/2026\t500000\t0123456789\tFT124\tCK normal"
  ]);
  assert.equal(ckRes.ok, true);
  assert.equal(ckRes.items[0].amount, cap);
  assert.equal(ckRes.items[1].amount, 500000);
  assert.equal(ckRes.total, cap);
});

// ==================== V15.1: ĐỐI CHIẾU TIỀN NỘP NGÂN HÀNG ====================
function buildSyntheticBankStatementXlsx(rows, from = "01/12/2026", to = "12/12/2026") {
  const all = [
    ["BÁO CÁO CHI TIẾT SỐ DƯ TÀI KHOẢN NGÂN HÀNG CỦA SIÊU THỊ"],
    [`Từ ngày: ${from} 00:00    Đến ngày: ${to} 23:59`],
    ["Ngày giao dịch", "Ngày tiền về TK", "Số dư đầu", "Ghi nợ", "Ghi có", "Số dư cuối", "Tài khoản đối ứng", "Bút toán", "Mô tả"],
    ...rows,
    ["TỔNG CỘNG:", "", "0", "0", "0", "0"]
  ];
  return buildTestXlsxBuffer({ sheets: [{ name: "Sheet1", rows: matrixToRows(all) }] });
}

test("56. V15.1 Đối chiếu tiền nộp ngân hàng: nhận TK, chỉ lấy TT/CRM, khớp / lệch / nộp chung / CRM / chưa thấy / chờ, đồng bộ meta", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  m.defaultSatSubmit = "Có";
  const toSplit = (amt) => [Math.floor(amt / 500000), 0, 0, 0, 0, 0, 0, 0, (amt % 500000) / 1000];
  const setSlip = (day, bm, dv) => {
    const d = m.days[day];
    d.splitBM = toSplit(bm);
    d.splitDV = toSplit(dv);
  };
  setSlip(1, 25990000, 4789000);
  setSlip(2, 5775000, 12548000);
  setSlip(3, 2215000, 0);
  setSlip(4, 4270000, 0);
  setSlip(5, 1000000, 0);   // Thứ 7 (có nộp sáng T7)
  setSlip(6, 2000000, 0);   // Chủ nhật -> nộp chung với ngày 5 vào Thứ 2 (07/12)
  setSlip(11, 5470000, 0);
  setSlip(12, 18140000, 0); // nộp dự kiến 14/12 (13 là CN) -> chờ sao kê
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  const bmBuf = buildSyntheticBankStatementXlsx([
    ["01/12/2026 08:24", "01/12/2026 00:00", "1", "0", "1,000,000", "1", "", "TT2633500000051H", "3301120131 HNI23"],
    ["02/12/2026 08:24", "02/12/2026 00:00", "1", "0", "25,990,000", "1", "", "TT26336277193933", "3301120233 HNI23"],
    ["03/12/2026 08:35", "03/12/2026 00:00", "1", "0", "5,770,000", "1", "VND1000109130062", "TT2633700000051H", "HNI23 NOP TIEN"],
    ["05/12/2026 08:28", "05/12/2026 00:00", "1", "0", "4,270,000", "1", "", "TT26339860247046", "3301120530 HNI23"],
    ["07/12/2026 08:50", "07/12/2026 00:00", "1", "0", "3,000,000", "1", "", "TT2634100000051h", "3301120723 HNI23"],
    ["12/12/2026 08:35", "12/12/2026 00:00", "1", "0", "5,470,000", "1", "", "TT26346390290127", "3301121227 HNI23"]
  ]);
  const dvBuf = buildSyntheticBankStatementXlsx([
    ["01/12/2026 12:12", "01/12/2026 00:00", "1", "0", "35,000", "1", "13681934252223", "FT26251232431033", "Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE"],
    ["01/12/2026 17:30", "01/12/2026 00:00", "1", "4,110,000", "0", "1", "8888789688", "FT26336173681319", "VCMDUYETCONGNO 261202561339165"],
    ["02/12/2026 08:41", "02/12/2026 00:00", "1", "0", "4,789,000", "1", "", "TT26336019903820", "3301351202 HNI23"],
    ["02/12/2026 15:07", "02/12/2026 00:00", "1", "0", "300,000", "1", "815118XXX1557", "FT26336002881809", "HNI23 NT-633601145909"],
    ["03/12/2026 08:32", "03/12/2026 00:00", "1", "0", "12,248,000", "1", "VND1000109130062", "TT26337303585910", "HNI23 NOP TIEN"]
  ]);
  const bmText = await sb.parseXlsxToTSV(bmBuf);
  const dvText = await sb.parseXlsxToTSV(dvBuf);
  const bmP = sb.parseBankDepositStatement(bmText.split(/\n/).filter(l => l.trim()), "so_du_ban_may.xlsx");
  const dvP = sb.parseBankDepositStatement(dvText.split(/\n/).filter(l => l.trim()), "so_du_dich_vu.xlsx");
  assert.equal(bmP.ok, true);
  assert.equal(bmP.account, "bm", "TK chỉ có tiền nộp quầy -> Bán máy");
  assert.equal(bmP.deposits.length, 6);
  assert.deepEqual([bmP.toP.d, bmP.toP.mo, bmP.toP.y], [12, 12, 2026]);
  assert.equal(dvP.account, "dv", "TK có tiền khách chuyển khoản / CRM -> Dịch vụ");
  assert.equal(dvP.deposits.length, 3, "chỉ lấy 2 lần nộp quầy + 1 lần CRM, bỏ khoản khách chuyển khoản và Ghi nợ");
  assert.equal(dvP.deposits.filter(x => x.crm).length, 1);
  assert.equal(dvP.otherCredits, 1);

  sb.__bankPf = [bmP, dvP];
  vm.runInContext("bankRecPendingFiles = __bankPf.slice();", sb);
  sb.saveBankRecPendingFiles();
  assert.ok(m.bankDeps && m.bankDeps.items.length === 9);
  assert.equal(m.bankDeps.cov.bm, 12);
  assert.ok(sb.__saveDBCalls.includes("2026-12/meta"));
  // Nạp lại cùng file -> không cộng trùng
  vm.runInContext("bankRecPendingFiles = [__bankPf[0]];", sb);
  sb.saveBankRecPendingFiles();
  assert.equal(m.bankDeps.items.length, 9);

  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec = sb.computeBankReconcileForCurrentMonth();
  const row = (day, acc) => rec.rows.find(r => r.day === day && r.acc === acc);
  assert.equal(row(1, "bm").st, "ok");
  assert.equal(row(1, "bm").deps[0].d, 2);
  assert.equal(row(2, "bm").st, "diff");
  assert.equal(row(2, "bm").diff, -5000);
  assert.equal(row(3, "bm").st, "missing", "sao kê đã tới ngày 12 mà chưa thấy tiền ngày 3");
  assert.equal(row(4, "bm").st, "ok");
  assert.equal(row(4, "bm").deps[0].d, 5, "Thứ 7 có nộp sáng");
  assert.equal(row(5, "bm").st, "ok_group");
  assert.equal(row(6, "bm").st, "ok_group");
  assert.deepEqual(Array.from(row(6, "bm").groupDays), [5, 6]);
  assert.equal(row(11, "bm").st, "ok");
  assert.equal(row(12, "bm").st, "pending");
  assert.equal(row(12, "bm").exp, 14);
  assert.equal(row(1, "dv").st, "ok");
  assert.equal(row(2, "dv").st, "ok_crm", "12.248.000 nộp quầy + 300.000 CRM = giấy nộp 12.548.000");
  assert.equal(row(2, "dv").crmAmt, 300000);
  assert.equal(rec.unmatched.length, 1);
  assert.equal(rec.unmatched[0].amt, 1000000);
  assert.equal(rec.unmatched[0].prevMonthHint, true);
  assert.equal(rec.totals.dv.crm, 300000);
  assert.equal(rec.counts.missing, 1);

  // Giao diện: bảng đối chiếu + lọc + dòng trạng thái trên Mục V
  sb.openBankReconcileModal();
  const tbl = sb.document.getElementById("bankReconcileTable");
  assert.ok(tbl);
  assert.match(tbl.innerHTML, /Chưa thấy tiền vào/);
  assert.match(tbl.innerHTML, /Khớp \(có CRM\)/);
  sb.setBankRecFilter("status", "issue");
  const tbl2 = sb.document.getElementById("bankReconcileTable");
  assert.doesNotMatch(tbl2.innerHTML, /data-bank-rec-st="ok"/);
  assert.match(tbl2.innerHTML, /data-bank-rec-st="diff"/);
  sb.setBankRecFilter("status", "all");
  sb.closeBankReconcileModal();
  const badge = sb.renderBankDepositDayBadge(2);
  assert.match(badge, /Lệch số tiền -5\.000/);

  // Meta Cloud: có bankDeps, 3 chiều giữ bản sửa của máy này, hoàn tác xóa bankDeps
  const metaOut = sb.extractMonthMetaForCloud(m);
  assert.equal(metaOut.bankDeps.items.length, 9);
  assert.ok(JSON.stringify(metaOut).length < 100000);
  const base = sb.extractMonthMetaForCloud({ ...m, bankDeps: null });
  const remote = JSON.parse(JSON.stringify(base)); remote.prevERP = 123;
  const merged = sb.mergeMonthMetaThreeWay(base, metaOut, remote);
  assert.equal(merged.prevERP, 123);
  assert.equal(merged.bankDeps.items.length, 9);
  assert.equal(sb.extractMonthMetaForCloud({}).bankDeps, null);

  // Khoản của tháng sau (đầu tháng 01) được giữ để đối chiếu giấy nộp cuối tháng
  const nx = sb.mergeBankDepsForMonth(null, [{ account: "bm", fileName: "x", deposits: [{ d: 2, mo: 1, y: 2027, t: "08:30", ref: "TT1", amt: 5000, crm: false }, { d: 20, mo: 11, y: 2026, t: "", ref: "TT2", amt: 1, crm: false }] }], 2026, 12);
  assert.equal(nx.added, 1);
  assert.equal(nx.skipped, 1);
  assert.equal(nx.bankDeps.items[0].n, 1);
});

// ==================== V15.2: ĐỐI CHIẾU BÁO CÁO THANH TOÁN THẺ ====================
test("57. V15.2 Đối chiếu báo cáo thanh toán thẻ: đọc file nhiều ngày, so theo loại thẻ / nhân viên / từng giao dịch, menu Đối chiếu số liệu", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const longSt = "HNI23 - HNI , P, 282 Minh khai";
  const D1 = { v: 46357, s: 1 }, D2 = { v: 46358, s: 1 }, D3 = { v: 46359, s: 1 };
  const all = [
    ["BÁO CÁO THANH TOÁN THẺ"],
    ["NGÀY", "MÃ PHIẾU", "SIÊU THỊ", "THU NGÂN", "KHÁCH HÀNG", "HĐ CÀ THẺ", "LOẠI THẺ", "TIỀN THU", "", "TIỀN CHI", ""],
    ["", "", "", "", "", "", "", "SỐ TIỀN", "PHÍ THẺ", "SỐ TIỀN", "PHÍ THẺ"],
    [D1, "330135CM01", longSt, "700101-Nguyễn Thu Trang", "A", "FT1", "MB QR Code", 1000000, 0, 0, 0],
    [D1, "330135CM02", longSt, "700102-Lê Ngọc Toán", "B", "PAYOO1", "Payoo", 500000, 0, 0, 0],
    [D2, "330135CM03", longSt, "700101-Nguyễn Thu Trang", "C", "FT3", "MB QR Code", 300000, 0, 0, 0],
    [D2, "330135CM04", longSt, "700101-Nguyễn Thu Trang", "D", "VNP4", "VNPay", 2000000, 0, 0, 0],
    [D3, "330135CM05", longSt, "700104-Chu Việt Dũng", "E", "FT5", "MB QR Code", 700000, 0, 0, 0],
    [D3, "330135CM06", longSt, "700104-Chu Việt Dũng", "F", "X6", "Thẻ lạ XYZ", 50000, 0, 0, 0],
    ["Tổng cộng", "", "", "", "", "", "", 4550000, 0, 0, 0]
  ];
  const buf = buildTestXlsxBuffer({
    numFmts: [{ id: 165, code: "[$-1010409]dd/MM/yyyy" }],
    cellXfs: [0, 165],
    sheets: [{ name: "Sheet0", rows: matrixToRows(all) }]
  });
  const text = await sb.parseXlsxToTSV(buf);
  const p = sb.parseCardPaymentReportMulti(text.split(/\n/).filter(l => l.trim()), "bao_cao_the.xlsx");
  assert.equal(p.ok, true);
  assert.equal(p.rows.length, 6);
  assert.equal(p.fileTotal, 4550000);
  assert.equal(p.rows[0].key, "mb_qr_code");
  assert.equal(p.rows[0].cashierCode, "700101");
  assert.equal(p.rows[5].key, "", "loại thẻ ngoài 12 nhóm");
  assert.equal(sb.parseCardPaymentReportMulti(["a\tb", "c\td"], "x").ok, false);

  // Ngày 1: khớp đủ. Ngày 2: nhập sai VNPay + có chi tiết khoản thẻ thiếu 1 giao dịch. Ngày 3: chưa nhập.
  const setV = (day, key, slot, v) => { const d = m.days[day]; d.vals[key][slot] = v; };
  setV(1, "mb_qr_code", 2, 1000000);
  setV(1, "payoo", 1, 500000);
  setV(2, "mb_qr_code", 2, 300000);
  setV(2, "vnpay", 3, 1500000);
  m.days[2].cardItems = [
    { id: "c1", key: "mb_qr_code", staffIdx: 2, amount: 300000, detail: "02/12/2026 | 330135CM03 | HNI23 | Trang | C | FT3 | MB QR Code" },
    { id: "c2", key: "vnpay", staffIdx: 3, amount: 1500000, detail: "02/12/2026 | 330135CM99 | HNI23 | Dũng | Z | VNP9 | VNPay" }
  ];
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  sb.__cardPf = [p, p];
  vm.runInContext("cardRecData = null; applyCardRecParsedFiles(__cardPf);", sb);
  const data = vm.runInContext("cardRecData", sb);
  assert.equal(data.rows.length, 6, "nạp trùng cùng file không cộng 2 lần");
  const rec = sb.computeCardReconcileForCurrentMonth();
  const row = (day) => rec.rows.find(r => r.day === day);
  assert.equal(row(1).st, "ok");
  assert.equal(row(2).st, "diff");
  assert.equal(row(2).diff, -500000);
  assert.equal(row(2).keyDiffs[0].key, "vnpay");
  assert.ok(row(2).staffDiffs.some(x => x.s === 2 && x.diff === -2000000), "Trang có 2tr VNPay trong báo cáo nhưng app ghi cho người khác");
  assert.equal(row(2).repOnly.length, 1);
  assert.equal(row(2).repOnly[0].maPhieu, "330135CM04");
  assert.equal(row(2).appOnly.length, 1);
  assert.equal(row(2).appOnly[0].amt, 1500000);
  assert.equal(row(3).st, "missing");
  assert.equal(rec.totals.rep, 4500000);
  assert.equal(rec.counts.ok, 1);
  // Chia theo trường hợp: lệch ở khoản nào, ngày nào, của ai
  const cs = (kind) => JSON.parse(JSON.stringify(rec.cases.filter(c => c.kind === kind)));
  assert.deepEqual(cs("staffMissing").map(c => [c.day, c.s, c.key, c.diff]), [[2, 2, "vnpay", -2000000]]);
  assert.deepEqual(cs("appOnly").map(c => [c.day, c.s, c.key, c.diff]), [[2, 3, "vnpay", 1500000]]);
  assert.deepEqual(cs("notEntered").map(c => [c.day, c.s, c.key, c.rep]), [[3, 3, "mb_qr_code", 700000]]);
  assert.equal(rec.txCases.filter(x => x.kind === "txMissing")[0].ref, "330135CM04 • VNP4");
  assert.equal(rec.txCases.filter(x => x.kind === "txExtra")[0].ref, "330135CM99");
  // Ghi nhầm người: tổng MB QR ngày 1 đúng nhưng chuyển sang NV khác
  setV(1, "mb_qr_code", 2, 0); setV(1, "mb_qr_code", 1, 1000000);
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec2 = sb.computeCardReconcileForCurrentMonth();
  assert.equal(rec2.rows.find(r => r.day === 1).st, "staff");
  assert.deepEqual(JSON.parse(JSON.stringify(rec2.cases.filter(c => c.kind === "wrongStaff").map(c => [c.s, c.diff]).sort((a, b) => a[0] - b[0]))), [[1, 1000000], [2, -1000000]]);
  setV(1, "mb_qr_code", 2, 1000000); setV(1, "mb_qr_code", 1, 0);
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);

  // Menu: nhóm Đối chiếu số liệu chứa 2 mục con
  const grp = sb.document.getElementById("ddGroup-rec");
  assert.ok(grp);
  assert.ok(grp.querySelector("#ddItemBankReconcile"));
  assert.ok(grp.querySelector("#ddItemCardReconcile"));

  sb.openCardReconcileModal();
  const casesEl = sb.document.getElementById("cardRecCases");
  assert.ok(casesEl, "mặc định xem theo trường hợp");
  assert.match(casesEl.innerHTML, /Nhân viên có thẻ trong báo cáo nhưng app chưa nhập/);
  assert.match(casesEl.innerHTML, /data-card-case="notEntered"/);
  sb.setCardRecFilter("view", "day");
  const tbl = sb.document.getElementById("cardReconcileTable");
  assert.ok(tbl);
  assert.match(tbl.innerHTML, /App chưa nhập thẻ/);
  assert.match(tbl.innerHTML, /330135CM04/);
  sb.setCardRecFilter("status", "issue");
  assert.doesNotMatch(sb.document.getElementById("cardReconcileTable").innerHTML, /data-card-rec-st="ok"/);
  assert.match(sb.document.getElementById("cardReconcileBody").innerHTML, /Thẻ lạ XYZ/);
  sb.closeCardReconcileModal();
  assert.equal(sb.__saveDBCalls.length, 0, "chỉ đọc, không ghi dữ liệu");
});

test("V15.3 Đối chiếu ngân hàng: nhận TK theo tên file, báo chưa chắc, ngày lễ tháng sau, báo vượt 400 khoản", async () => {
  resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const buf = buildSyntheticBankStatementXlsx([
    ["02/12/2026 08:41", "02/12/2026 00:00", "1", "0", "4,789,000", "1", "", "TT26336019903820", "3301351202 HNI23"]
  ]);
  const lines = (await sb.parseXlsxToTSV(buf)).split(/\n/).filter(l => l.trim());
  const byName = sb.parseBankDepositStatement(lines, "so_du_dich_vu_T12.xlsx");
  assert.equal(byName.account, "dv", "Tên file có dich_vu -> TK Dịch vụ dù sao kê chỉ có nộp quầy");
  assert.equal(byName.uncertain, false);
  const unknown = sb.parseBankDepositStatement(lines, "sao_ke.xlsx");
  assert.equal(unknown.account, "bm");
  assert.equal(unknown.uncertain, true, "Không đủ dấu hiệu -> báo chưa chắc");

  // 31/12/2026 (thứ Năm) -> 1/1/2027 là lễ -> ngày nộp kế tiếp là 2/1 (thứ Bảy) = 33
  const meta = () => ({ valid: true, isOff: true });
  assert.equal(sb.getNextBankDepositDay(31, meta, 2026, 12), 33);

  const items = [];
  for (let d = 1; d <= 31; d++) for (let k = 0; k < 14; k++) items.push({ d, mo: 12, y: 2026, t: `08:${String(k).padStart(2, "0")}`, ref: `TT${d}_${k}`, amt: 1000 + k, crm: false });
  const res = sb.mergeBankDepsForMonth(null, [{ account: "bm", fileName: "x", deposits: items }], 2026, 12);
  assert.equal(res.bankDeps.items.length, 400);
  assert.equal(res.truncated, items.length - 400, "Báo rõ số khoản không lưu");
});

// ==================== V15.4: BÁO CÁO THẬT ĐÃ ẨN DANH (luôn chạy trên CI) ====================
// File trong tests/fixtures/real_anon/ được tạo bằng tests/fixtures/anonymize_real_reports.py từ báo cáo thật
// tháng 12/2026: giữ nguyên cấu trúc file + số tiền, đổi tên khách, số TK đối ứng, mã giao dịch, số dư.
const REAL_ANON_DIR = path.join(ROOT, "tests", "fixtures", "real_anon");
const REAL_ANON_BANK_NAME = "Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_12122026.xlsx";
const REAL_ANON_CARD_NAME = "Báo_cáo_thanh_toán_thẻ_01-12122026.xlsx";
const plainJs = (x) => JSON.parse(JSON.stringify(x));
async function readRealAnonLines(rel, fileName) {
  const buf = fs.readFileSync(path.join(REAL_ANON_DIR, rel));
  const text = await sb.readReportFileToText(new File([buf], fileName || path.basename(rel)));
  return text.split(/\r?\n/).filter(l => l.trim());
}

test("58. Sao kê MB thật (ẩn danh) 01–12/12: TK dịch vụ, TK bán máy, nhận dạng, CK DV và tiền nộp", async () => {
  resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const dv = await readRealAnonLines(`tk_dich_vu/${REAL_ANON_BANK_NAME}`);
  const bm = await readRealAnonLines(`tk_ban_may/${REAL_ANON_BANK_NAME}`);

  for (const lines of [dv, bm]) {
    assert.equal(sb.autoDetectReportType(lines, REAL_ANON_BANK_NAME), "ck_dv");
    const dt = sb.detectReportDateFromText(lines, REAL_ANON_BANK_NAME);
    assert.deepEqual(plainJs([dt.isRange, dt.fromDate.day, dt.toDate.day, dt.toDate.month, dt.toDate.year]), [true, 1, 12, 12, 2026]);
  }

  // CK DV (Nạp báo cáo): chỉ tính tiền khách chuyển khoản, bỏ nộp quầy / CRM / Ghi nợ / dòng TỔNG CỘNG
  const ckDv = sb.parseCkDvBankReport(dv);
  assert.equal(ckDv.ok, true);
  assert.equal(ckDv.count, 165);
  assert.equal(ckDv.total, 36392279);
  assert.equal(ckDv.excludedItems.length, 14);
  assert.equal(ckDv.excludedTotal, 421680000);
  // Mục 4: nạp nhầm sao kê TK bán máy vào "Nạp báo cáo" -> không cộng khoản nộp quầy nào vào CK DV
  const ckBm = sb.parseCkDvBankReport(bm);
  assert.equal(ckBm.ok, true);
  assert.equal(ckBm.count, 0);
  assert.equal(ckBm.total, 0);
  assert.equal(ckBm.excludedItems.length, 11);
  assert.equal(ckBm.excludedTotal, 216307200);

  // Đối chiếu tiền nộp ngân hàng
  const pDv = sb.parseBankDepositStatement(dv, REAL_ANON_BANK_NAME);
  assert.equal(pDv.ok, true);
  assert.equal(pDv.account, "dv");
  assert.equal(pDv.uncertain, false);
  assert.equal(pDv.otherCredits, 165);
  assert.equal(pDv.deposits.length, 14);
  assert.equal(pDv.deposits.reduce((a, x) => a + x.amt, 0), 421680000);
  assert.deepEqual(plainJs(pDv.deposits.filter(x => x.crm).map(x => [x.d, x.amt])), [[2, 300000], [8, 200000], [11, 300000]],
    "CRM gồm cả mẫu 'HNI23 NT-…' và 'HNI23NOPTIEN-…' (viết liền)");
  const byDesc = (re) => pDv.deposits.filter(x => re.test(x.desc)).map(x => [x.d, x.amt]);
  assert.deepEqual(plainJs(byDesc(/^Nop tien$/i)), [[8, 29421000]], "mẫu 'Nop tien' vẫn là nộp quầy");
  assert.deepEqual(plainJs(byDesc(/^HNI23 NOP TIEN$/)), [[3, 17312000], [9, 45870000]]);
  assert.equal(pDv.deposits.some(x => /649001|VCMDUYETCONGNO/.test(x.desc)), false, "khoản Ghi nợ không tính là tiền nộp");
  assert.deepEqual(plainJs([pDv.toP.d, pDv.toP.mo, pDv.toP.y]), [12, 12, 2026]);

  const pBm = sb.parseBankDepositStatement(bm, REAL_ANON_BANK_NAME);
  assert.equal(pBm.ok, true);
  assert.equal(pBm.account, "bm");
  assert.equal(pBm.uncertain, true, "2 TK cùng kiểu tên file -> TK chỉ có nộp quầy báo chưa chắc");
  assert.deepEqual(plainJs(pBm.deposits.map(x => [x.d, x.amt])), [
    [1, 25990000], [2, 5775000], [3, 2215000], [4, 6324200], [5, 4270000], [7, 73940000],
    [8, 12389000], [9, 9996000], [10, 51798000], [11, 5470000], [12, 18140000]
  ]);
  assert.equal(pBm.deposits.some(x => x.crm), false);

  // Lưu cả 2 TK vào tháng: đủ 25 khoản, nạp lại không cộng trùng
  sb.__bankPfReal = [pBm, pDv];
  vm.runInContext("bankRecPendingFiles = __bankPfReal.slice(); saveBankRecPendingFiles(); bankRecPendingFiles = __bankPfReal.slice(); saveBankRecPendingFiles();", sb);
  const md = vm.runInContext("ensureMonth()", sb);
  assert.equal(md.bankDeps.items.length, 25);
  assert.deepEqual(plainJs([md.bankDeps.cov.bm, md.bankDeps.cov.dv]), [12, 12]);
});

test("59. Sao kê: các mẫu nội dung thật 'Nop tien', CRM viết liền, Ghi nợ 649001, dòng TỔNG CỘNG (không cần file thật)", async () => {
  resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const buf = buildSyntheticBankStatementXlsx([
    ["01/12/2026 10:10", "01/12/2026 00:00", "1", "1,000,000", "0", "1", "0051561382365", "FT26335000000001", "649001 HNI 261201000000001 2200240005 2612016"],
    ["03/12/2026 08:30", "03/12/2026 00:00", "1", "0", "17,312,000", "1", "VND1000109130062", "TT26337000000001", "HNI23 NOP TIEN"],
    ["08/12/2026 08:31", "08/12/2026 00:00", "1", "0", "29,421,000", "1", "", "TT26342000000001", "Nop tien"],
    ["08/12/2026 15:00", "08/12/2026 00:00", "1", "0", "200,000", "1", "815118XXX1557", "FT26342000000002", "HNI23NOPTIEN-634201593765"],
    ["11/12/2026 15:00", "11/12/2026 00:00", "1", "0", "300,000", "1", "815118XXX1557", "FT26345000000003", "HNI23 NT-634501922713"],
    ["11/12/2026 16:00", "11/12/2026 00:00", "1", "0", "35,000", "1", "13681934252223", "FT26345000000004", "Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE"]
  ]);
  const lines = (await sb.parseXlsxToTSV(buf)).split(/\n/).filter(l => l.trim());
  const p = sb.parseBankDepositStatement(lines, REAL_ANON_BANK_NAME);
  assert.equal(p.ok, true);
  assert.equal(p.account, "dv");
  assert.deepEqual(plainJs(p.deposits.map(x => [x.d, x.amt, !!x.crm])), [[3, 17312000, false], [8, 29421000, false], [8, 200000, true], [11, 300000, true]]);
  assert.equal(p.otherCredits, 1);
  const ck = sb.parseCkDvBankReport(lines);
  assert.equal(ck.count, 1, "CK DV chỉ còn khoản khách chuyển khoản");
  assert.equal(ck.total, 35000);
});

test("60. Báo cáo thanh toán thẻ thật (ẩn danh) 01–12/12: 7 loại thẻ, tổng file, app nhập đủ thì cả tháng khớp", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  const lines = await readRealAnonLines(REAL_ANON_CARD_NAME);
  assert.equal(sb.autoDetectReportType(lines, REAL_ANON_CARD_NAME), "card");
  const dt = sb.detectReportDateFromText(lines, REAL_ANON_CARD_NAME);
  assert.deepEqual(plainJs([dt.isRange, dt.fromDate.day, dt.toDate.day]), [true, 1, 12], "không lấy nhầm 'Ngày in báo cáo'");

  const p = sb.parseCardPaymentReportMulti(lines, REAL_ANON_CARD_NAME);
  assert.equal(p.ok, true);
  assert.equal(p.rows.length, 172, "bỏ 5 dòng đầu công ty, Tồn tiền đầu/cuối kỳ, Tổng cộng");
  assert.equal(p.fileTotal, 1717216120);
  const sum = (arr, f) => arr.reduce((acc, r) => { acc[f(r)] = (acc[f(r)] || 0) + r.amt; return acc; }, {});
  assert.deepEqual(plainJs(sum(p.rows, r => r.key)), {
    mb_qr_code: 1054631900, vnpay: 22258000, payoo: 468050220, onepay: 167688000,
    momo_online: 499000, vnp_online: 3590000, kredivo_online: 499000
  });
  assert.equal(p.rows.filter(r => !r.key).length, 0, "ONEPAY, MoMo Online, VNP-ONLINE, Kredivo Online đều nhận đúng loại");
  const byDay = sum(p.rows, r => r.d);
  assert.equal(byDay[1], 423020000);
  assert.equal(byDay[12], 14269000);
  assert.equal(Object.keys(byDay).length, 12);

  // Thu ngân ngoài danh sách -> thêm vào 2 ô trống để nhận đủ người
  const extra = [["700105", "Thu ngân 425"], ["700106", "Thu ngân 529"]];
  extra.forEach(([code, full], i) => { m.staff[7 + i] = { name: full, fullName: full, erpCode: code, bccs: "", erpHashes: [] }; });
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  // App nhập đúng theo báo cáo (người × loại thẻ × ngày)
  p.rows.forEach(r => {
    const s = sb.matchStaffIndex(r.cashier, m, r.d);
    assert.ok(s >= 0, `nhận được thu ngân ${r.cashierCode}`);
    const d = m.days[r.d];
    d.vals[r.key][s] = (d.vals[r.key][s] || 0) + r.amt;
  });
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  sb.__cardPfReal = [p];
  vm.runInContext("cardRecData = null; applyCardRecParsedFiles(__cardPfReal);", sb);
  const rec = sb.computeCardReconcileForCurrentMonth();
  assert.equal(rec.rows.length, 12);
  assert.deepEqual(plainJs(rec.rows.filter(r => r.st !== "ok").map(r => [r.day, r.st])), []);
  assert.equal(rec.counts.ok, 12);
  assert.equal(rec.totals.rep, 1717216120);
  assert.equal(rec.totals.app, 1717216120);

  // Ghi nhầm 1 giao dịch ONEPAY sang người khác -> ngày đó báo "staff", tổng vẫn khớp
  const tx = p.rows.find(r => r.key === "onepay");
  const s0 = sb.matchStaffIndex(tx.cashier, m, tx.d);
  const sOther = s0 === 1 ? 2 : 1;
  m.days[tx.d].vals.onepay[s0] -= tx.amt;
  m.days[tx.d].vals.onepay[sOther] = (m.days[tx.d].vals.onepay[sOther] || 0) + tx.amt;
  vm.runInContext("dbDataRevision++; calcDayRenderCache = null;", sb);
  const rec2 = sb.computeCardReconcileForCurrentMonth();
  assert.equal(rec2.rows.find(r => r.day === tx.d).st, "staff");
  assert.equal(rec2.totals.app, 1717216120);
  assert.equal(sb.__saveDBCalls.length, 0, "đối chiếu thẻ chỉ đọc");
});

// ==================== V16.2: BCCS2 (DV 098) + TỔNG HỢP DOANH SỐ THEO NV (ERP) THẬT, ĐÃ ẨN DANH ====================
const REAL_ANON_BCCS_NAME = "BCCS2_REPORT_SALE_DOANHTHU_XNK_20261213.xlsx";
const REAL_ANON_ERP_NAME = "Tổng_hợp_-_Doanh_số_theo_nhân_viên_bán_12122026.xlsx";
// Cột NV trong app: Phương(0) Toán(1) Trang(2) Dũng(3) Đức Anh(4) + 1 NV ngoài danh sách gắn vào cột 5
function addRealAnonExtraStaff(m) {
  m.staff[0].erpCode = "700105";
  m.staff[5] = { name: "Thắng", fullName: "Thu ngân 529", erpCode: "700106", bccs: "2200240005 | NVTEST529_HNI_TST_DLXNK - Thu ngân 529", erpHashes: [] };
  vm.runInContext("matchStaffPrepCache.clear(); dbDataRevision++; calcDayRenderCache = null;", sb);
}

test("61. BCCS2 (DV 098) + Doanh số theo NV (ERP) thật ẩn danh ngày 12/12: nhận loại, ngày, chia đúng 6 NV, HĐ 098 khớp", async () => {
  const m = resetSandboxDayEnv(sb, { day: 12, month: 12, year: 2026 });
  addRealAnonExtraStaff(m);
  const bccs = await readRealAnonLines(REAL_ANON_BCCS_NAME);
  const erp = await readRealAnonLines(REAL_ANON_ERP_NAME);
  assert.equal(sb.autoDetectReportType(bccs, REAL_ANON_BCCS_NAME), "bccs");
  assert.equal(sb.autoDetectReportType(erp, REAL_ANON_ERP_NAME), "erp");
  for (const [lines, nm] of [[bccs, REAL_ANON_BCCS_NAME], [erp, REAL_ANON_ERP_NAME]]) {
    const dt = sb.detectReportDateFromText(lines, nm);
    assert.deepEqual(plainJs([dt.day, dt.month, dt.year, dt.isRange]), [12, 12, 2026, false],
      `${nm}: lấy ngày báo cáo 12/12, không lấy ngày in 13/12 hay ngày trong tên file`);
  }

  const upload = async (lines, nm, type) => {
    vm.runInContext(`uploadContext = { day: 12, type: ${JSON.stringify(type)}, fileName: ${JSON.stringify(nm)}, fromFile: true };`, sb);
    sb.document.getElementById("reportPasteArea").value = lines.join("\n");
    await sb.processUploadedReport();
    assert.equal(vm.runInContext("pendingImportState", sb), null, `${type}: đủ NV, không hỏi NV lạ (kể cả dòng 'null - null')`);
  };
  await upload(bccs, REAL_ANON_BCCS_NAME, "bccs");
  await upload(erp, REAL_ANON_ERP_NAME, "erp");

  const d = m.days[12];
  // Phương(0) Toán(1) Trang(2) Dũng(3) Đức Anh(4) Thắng(5)
  assert.deepEqual(plainJs(d.vals.dv098.slice(0, 6)), [275000, 85000, 0, 425000, 195000, 120000]);
  assert.deepEqual(plainJs(d.vals.bank.slice(0, 6)), [24476802, 944564, 0, 8063452, 25691673, 0],
    "BankPlus gồm Thu hộ tại quầy + Nạp tiền (BP_A_400000)");
  assert.deepEqual(plainJs(d.vals.erp.slice(0, 6)), [36830000, 350000, 0, 30729000, 42679000, 360000]);
  assert.equal(d.vals.erp.reduce((a, b) => a + b, 0), 110948000, "= dòng Tổng cộng của file ERP");
  assert.equal(d.vals.dv098.reduce((a, b) => a + b, 0) + d.vals.bank.reduce((a, b) => a + b, 0), 60276491, "= Tiền có VAT dòng TỔNG CỘNG BCCS2");

  assert.ok(d.hd098 && d.hd098.rows.length === 5);
  assert.equal(d.hd098.total, 1100000);
  assert.equal(d.hd098.rows.reduce((a, r) => a + r.amt, 0), 1100000);
  const rt = (await sb.parseXlsxToTSV(await sb.buildHd098XlsxBlob(d.hd098.rows).arrayBuffer())).split("\n").slice(1).filter(l => l.trim());
  assert.equal(rt.length, 5);
  assert.equal(Math.round(rt.reduce((a, l) => a + sb.parseNumberVN(l.split("\t")[7]), 0)), 1100000);
});
