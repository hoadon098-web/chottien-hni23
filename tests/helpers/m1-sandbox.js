"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const crypto = require("node:crypto");
const { loadMainScriptSource } = require("./main-script.js");

const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "../..");

function getVnToday(sb) {
  const vp = sb.vnDateParts(sb.Date.now());
  const td = vp.day, tm = vp.month, ty = vp.year;
  return {
    td,
    tm,
    ty,
    mk: vp.mk,
    ddmmyyyy: `${String(td).padStart(2, "0")}/${String(tm).padStart(2, "0")}/${ty}`
  };
}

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
  const negFns = [];

  rest = rest.replace(/:not\(([^()]+)\)/g, (_, inner) => {
    const fn = parseTagSelectorPart(inner);
    if (fn) negFns.push(fn);
    return "";
  });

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
  let needChecked = false;
  if (/:checked\b/.test(rest)) {
    needChecked = true;
    rest = rest.replace(/:checked\b/g, "");
  }
  if (rest && rest !== "*") tag = rest.toLowerCase();

  return (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (tag && el.localName !== tag && el.tagName.toLowerCase() !== tag) return false;
    if (id && el.id !== id) return false;
    if (needChecked && !el.checked) return false;
    for (const cls of classes) {
      if (!el.classList.contains(cls)) return false;
    }
    for (const ac of attrChecks) {
      const av = el.getAttribute(ac.name);
      if (av === null) return false;
      if (ac.hasVal && av !== ac.val) return false;
    }
    for (const nf of negFns) {
      if (nf(el)) return false;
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
    const rawLocal = colon >= 0 ? fullName.slice(colon + 1) : fullName;
    const localName = isHtmlMode ? rawLocal.toLowerCase() : rawLocal;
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
      hasAttribute(name) { return this.getAttribute(name) !== null; },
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
              if (local === "*" || ch.localName.toLowerCase() === targetLow) out.push(ch);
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
            : (stack[k].tagName === closeTag || stack[k].localName.toLowerCase() === closeLow);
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
    HTMLElement: class { static [Symbol.hasInstance](/** @type {any} */ o) { return !!o && o.nodeType === 1; } },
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

module.exports = {
  ROOT,
  MiniDOMParser,
  makeMiniTreeTools,
  createStorageMock,
  loadM1Sandbox,
  resetSandboxDayEnv,
  getVnToday,
  buildZipBuffer,
  buildTestXlsxBuffer,
  matrixToRows,
  buildSyntheticCkDvXlsx,
  buildSyntheticCardXlsx,
  buildSyntheticBccs2Xlsx,
  buildSyntheticErpProductSummaryXlsx,
  buildSyntheticErpPerStaffXlsx,
  buildSyntheticBankStatementXlsx
};
