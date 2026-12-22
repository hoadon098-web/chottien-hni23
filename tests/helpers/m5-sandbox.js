"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { loadMainScriptSource } = require("./main-script.js");
const {
  MiniDOMParser,
  makeMiniTreeTools,
  createStorageMock,
  resetSandboxDayEnv,
  getVnToday
} = require("./m1-sandbox.js");
const { getVnNoonMs, makeMockFbDb } = require("./m2-sandbox.js");

const ROOT = process.env.HNI23_ROOT || path.resolve(__dirname, "../..");
const M5_SHARED_BASE = getVnNoonMs();
const M5_SHARED_START = Date.now();

function createM5Sandbox() {
  let combined = loadMainScriptSource()
    .replace(/\(async function (?:init|bootApp)\(\)\s*\{[\s\S]*?\}\)\(\);\s*$/, "");

  const elById = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const bodyClasses = new Set();

  const docOwner = {
    readyState: "complete",
    visibilityState: "visible",
    _elById: elById,
    _clickedElements: [],
    activeElement: null,
    styleSheets: [],
    fonts: { ready: Promise.resolve() }
  };

  const baseTools = makeMiniTreeTools(docOwner);

  function enhanceNode(node) {
    if (!node || node.__m5Enhanced) return node;
    node.__m5Enhanced = true;

    if (node.nodeType === 1) {
      if (!Object.getOwnPropertyDescriptor(node, "firstChild")) {
        Object.defineProperty(node, "firstChild", {
          get() { return this.childNodes[0] || null; },
          configurable: true
        });
      }
      if (!Object.getOwnPropertyDescriptor(node, "firstElementChild")) {
        Object.defineProperty(node, "firstElementChild", {
          get() { return this.childNodes.find(c => c.nodeType === 1) || null; },
          configurable: true
        });
      }
      if (!Object.getOwnPropertyDescriptor(node, "children")) {
        Object.defineProperty(node, "children", {
          get() { return this.childNodes.filter(c => c.nodeType === 1); },
          configurable: true
        });
      }
      if (!Object.getOwnPropertyDescriptor(node, "isConnected")) {
        Object.defineProperty(node, "isConnected", {
          get() {
            let cur = this;
            while (cur) {
              if (cur === docOwner.body || cur === docOwner.head || cur === docOwner.documentElement) return true;
              cur = cur.parentNode;
            }
            return false;
          },
          configurable: true
        });
      }
      if (!Object.getOwnPropertyDescriptor(node, "className")) {
        Object.defineProperty(node, "className", {
          get() { return this._className || ""; },
          set(v) {
            this._className = String(v || "").trim();
            if (this._className) this._attrMap.set("class", this._className);
            else this._attrMap.delete("class");
          },
          configurable: true
        });
      }
      if (!node.hasAttribute) {
        node.hasAttribute = function (k) { return this.getAttribute(k) !== null; };
      }
      if (node.localName === "input" && !Object.getOwnPropertyDescriptor(node, "type")) {
        Object.defineProperty(node, "type", {
          get() { return this.getAttribute("type") || "text"; },
          set(v) { this.setAttribute("type", String(v)); },
          configurable: true
        });
      }
      if (node.localName === "input" && !Object.getOwnPropertyDescriptor(node, "min")) {
        Object.defineProperty(node, "min", {
          get() { return this.getAttribute("min") || ""; },
          set(v) { this.setAttribute("min", String(v)); },
          configurable: true
        });
      }
      if (node.localName === "tr" && !Object.getOwnPropertyDescriptor(node, "cells")) {
        Object.defineProperty(node, "cells", {
          get() { return this.childNodes.filter(c => c.localName === "td" || c.localName === "th"); },
          configurable: true
        });
      }
      if ((node.localName === "td" || node.localName === "th") && !Object.getOwnPropertyDescriptor(node, "cellIndex")) {
        Object.defineProperty(node, "cellIndex", {
          get() { return (this.parentNode && Array.isArray(this.parentNode.cells)) ? this.parentNode.cells.indexOf(this) : -1; },
          configurable: true
        });
      }
      node.focus = function () { docOwner.activeElement = this; };
      node.blur = function () { if (docOwner.activeElement === this) docOwner.activeElement = null; };
      node.dispatchEvent = function (ev) {
        const e = ev || {};
        if (!e.target) e.target = this;
        const arr = (this._listeners && this._listeners.get(e.type) ? this._listeners.get(e.type) : []).slice();
        for (const fn of arr) fn.call(this, e);
        return !e.defaultPrevented;
      };
      node.getBoundingClientRect = function () {
        return { top: 10, left: 10, right: 120, bottom: 40, width: 110, height: 30 };
      };
      node.cloneNode = function (deep) {
        const clone = this.namespaceURI
          ? docOwner.createElementNS(this.namespaceURI, this.tagName || this.localName)
          : createNode(this.localName);
        for (const a of this.attributes) clone.setAttribute(a.name, a.value);
        clone.value = this.value;
        clone.checked = this.checked;
        clone.disabled = this.disabled;
        clone.readOnly = this.readOnly;
        if (deep) clone.innerHTML = this.innerHTML;
        return clone;
      };

      if (!Object.getOwnPropertyDescriptor(node, "nextSibling")) {
        Object.defineProperty(node, "nextSibling", {
          get() {
            if (!this.parentNode || !Array.isArray(this.parentNode.childNodes)) return null;
            const idx = this.parentNode.childNodes.indexOf(this);
            return idx >= 0 ? (this.parentNode.childNodes[idx + 1] || null) : null;
          },
          configurable: true
        });
      }
      const origAppendChild = node.appendChild.bind(node);
      node.appendChild = function (child) {
        if (!child) return child;
        if (child.nodeType === 11) {
          while (child.childNodes.length) {
            const first = child.childNodes[0];
            enhanceNode(first);
            origAppendChild(first);
          }
          return child;
        }
        enhanceSubtree(child);
        return origAppendChild(child);
      };
      node.insertBefore = function (newNode, refNode) {
        if (!newNode) return newNode;
        if (!refNode) return this.appendChild(newNode);
        const list = newNode.nodeType === 11 ? Array.from(newNode.childNodes) : [newNode];
        for (const item of list) {
          if (item.parentNode && typeof item.parentNode.removeChild === "function") {
            item.parentNode.removeChild(item);
          }
          enhanceSubtree(item);
          const idx = this.childNodes.indexOf(refNode);
          if (idx < 0) {
            origAppendChild(item);
          } else {
            item.parentNode = this;
            this.childNodes.splice(idx, 0, item);
            if (this.isConnected && item.id) docOwner._elById.set(item.id, item);
          }
        }
        return newNode;
      };
      node.prepend = function (...nodes) {
        const first = this.childNodes[0] || null;
        for (const n of nodes) {
          if (typeof n === "string") {
            this.insertBefore({ nodeType: 3, nodeName: "#text", data: n, parentNode: null, childNodes: [] }, first);
          } else if (n) {
            this.insertBefore(n, first);
          }
        }
      };

      node.replaceChildren = function (...nodes) {
        while (this.childNodes.length) {
          this.removeChild(this.childNodes[0]);
        }
        for (const n of nodes) {
          if (typeof n === "string") {
            this.appendChild({ nodeType: 3, nodeName: "#text", data: n, parentNode: null, childNodes: [] });
          } else if (n) {
            this.appendChild(n);
          }
        }
        baseTools.syncSelectValues(this);
      };

      node.append = function (...nodes) {
        for (const n of nodes) {
          if (typeof n === "string") {
            this.appendChild({ nodeType: 3, nodeName: "#text", data: n, parentNode: null, childNodes: [] });
          } else if (n) {
            this.appendChild(n);
          }
        }
        baseTools.syncSelectValues(this);
      };

      const origInnerDesc = Object.getOwnPropertyDescriptor(node, "innerHTML");
      if (node.localName === "template") {
        const frag = createDocFragment();
        node.content = frag;
        // Move any pre-parsed children into template.content
        while (node.childNodes.length) {
          const ch = node.childNodes.shift();
          ch.parentNode = frag;
          enhanceSubtree(ch);
          frag.childNodes.push(ch);
        }
        Object.defineProperty(node, "innerHTML", {
          get() { return frag.innerHTML; },
          set(htmlStr) {
            frag.childNodes = [];
            const parsed = baseTools.parseMarkup(String(htmlStr || ""), true, null);
            for (const ch of parsed.childNodes) {
              ch.parentNode = frag;
              enhanceSubtree(ch);
              frag.childNodes.push(ch);
            }
          },
          configurable: true
        });
      } else if (origInnerDesc && origInnerDesc.set) {
        Object.defineProperty(node, "innerHTML", {
          get: origInnerDesc.get,
          set(htmlStr) {
            origInnerDesc.set.call(this, htmlStr);
            enhanceSubtree(this);
          },
          configurable: true
        });
      }

      if (node.localName === "iframe") {
        const frameBody = createNode("body");
        frameBody.scrollHeight = 900;
        const frameDoc = {
          body: frameBody,
          defaultView: {
            getComputedStyle: () => ({ display: "block", breakAfter: "auto", pageBreakAfter: "auto" })
          },
          fonts: { ready: Promise.resolve() },
          _html: "",
          open() { this._html = ""; },
          write(s) { this._html += String(s || ""); },
          close() {
            const tr = createNode("tr");
            tr.getBoundingClientRect = () => ({ top: 0, bottom: 120, height: 120 });
            frameBody.appendChild(tr);
            frameBody.getBoundingClientRect = () => ({ top: 0, bottom: 900, height: 900 });
          }
        };
        node.contentDocument = frameDoc;
        node.contentWindow = { document: frameDoc };
      }
    }
    return node;
  }

  function enhanceSubtree(node) {
    if (!node) return node;
    enhanceNode(node);
    if (Array.isArray(node.childNodes)) {
      for (const ch of node.childNodes) enhanceSubtree(ch);
    }
    if (node.content) enhanceSubtree(node.content);
    return node;
  }

  function createDocFragment() {
    const frag = enhanceNode(baseTools.createElementNode("#document-fragment", [], new Map(), true));
    frag.nodeType = 11;
    frag.nodeName = "#document-fragment";
    return frag;
  }

  function createNode(tag) {
    const el = baseTools.createElementNode(tag, [], new Map(), true);
    return enhanceSubtree(el);
  }

  const bodyEl = createNode("body");
  const htmlEl = createNode("html");
  const headEl = createNode("head");
  htmlEl.appendChild(headEl);
  htmlEl.appendChild(bodyEl);
  docOwner._rootContainer = htmlEl;
  docOwner.documentElement = htmlEl;
  docOwner.head = headEl;
  docOwner.body = bodyEl;

  // Keep body.classList backed by bodyClasses as well as element classList
  const origBodyCls = bodyEl.classList;
  bodyEl.classList = {
    add: (...xs) => { xs.forEach(x => bodyClasses.add(x)); origBodyCls.add(...xs); },
    remove: (...xs) => { xs.forEach(x => bodyClasses.delete(x)); origBodyCls.remove(...xs); },
    toggle: (x, f) => {
      const next = origBodyCls.toggle(x, f);
      if (next) bodyClasses.add(x); else bodyClasses.delete(x);
      return next;
    },
    contains: (x) => origBodyCls.contains(x)
  };

  const bodyHtml = fs.readFileSync(path.join(ROOT, "src/html/body.html"), "utf8");
  bodyEl.innerHTML = bodyHtml;

  docOwner.getElementById = (id) => elById.get(String(id || "")) || null;
  docOwner.querySelector = (sel) => htmlEl.querySelector(sel);
  docOwner.querySelectorAll = (sel) => htmlEl.querySelectorAll(sel);
  docOwner.createElement = (tag) => createNode(tag);
  docOwner.createElementNS = (ns, tag) => {
    const isHtml = !ns || ns === "http://www.w3.org/1999/xhtml";
    const el = enhanceSubtree(baseTools.createElementNode(tag, [], new Map(), isHtml));
    el.namespaceURI = ns || null;
    if (!isHtml) {
      const full = String(tag || "");
      const col = full.indexOf(":");
      el.localName = col >= 0 ? full.slice(col + 1) : full;
    }
    return el;
  };
  docOwner.createDocumentFragment = () => createDocFragment();
  docOwner.contains = (other) => htmlEl.contains(other);
  docOwner.addEventListener = (ev, fn) => {
    if (!docListeners.has(ev)) docListeners.set(ev, []);
    docListeners.get(ev).push(fn);
  };
  docOwner.removeEventListener = (ev, fn) => {
    const arr = docListeners.get(ev);
    if (arr) docListeners.set(ev, arr.filter(f => f !== fn));
  };
  docOwner.dispatchEvent = (ev) => {
    const e = ev || {};
    const arr = (docListeners.get(e.type) || []).slice();
    for (const fn of arr) fn(e);
  };

  const objectUrls = new Map();
  let urlSeq = 1;
  class SandboxURL extends URL {
    static createObjectURL(blob) {
      const u = `blob:hni23-m5/${urlSeq++}`;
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
  const activeTimers = new Set();

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = globalThis.setTimeout((...a) => {
      activeTimers.delete(id);
      fn(...a);
    }, ms, ...args);
    activeTimers.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    activeTimers.delete(id);
    globalThis.clearTimeout(id);
  };

  class MockEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
      this.defaultPrevented = false;
      this.propagationStopped = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.propagationStopped = true; }
  }

  class MockFileReader {
    readAsText(file) {
      Promise.resolve().then(async () => {
        try {
          const txt = typeof file.text === "function" ? await file.text() : String(file || "");
          this.result = txt;
          if (typeof this.onload === "function") await this.onload({ target: this });
        } catch (err) {
          this.error = err;
          if (typeof this.onerror === "function") this.onerror({ target: this });
        }
      });
    }
  }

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
    Event: MockEvent,
    KeyboardEvent: MockEvent,
    FileReader: MockFileReader,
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
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => { if (typeof fn === "function") fn(); return 0; },
    navigator: { onLine: true, userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", platform: "Win32", maxTouchPoints: 0 },
    location: { protocol: "https:", origin: "https://example.test", hostname: "hni23.example", pathname: "/", href: "https://example.test/", hash: "", reload() {}, replace() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    scrollX: 0,
    scrollY: 0,
    innerWidth: 1280,
    scrollTo: () => {},
    localStorage: ls,
    sessionStorage: ss,
    alert: (msg) => { alertHistory.push(String(msg == null ? "" : msg)); },
    confirm: () => true,
    prompt: () => null,
    document: docOwner,
    HTMLElement: class { static [Symbol.hasInstance](/** @type {any} */ o) { return !!o && o.nodeType === 1; } },
    addEventListener(ev, fn) {
      if (!winListeners.has(ev)) winListeners.set(ev, []);
      winListeners.get(ev).push(fn);
    },
    removeEventListener(ev, fn) {
      const arr = winListeners.get(ev);
      if (arr) winListeners.set(ev, arr.filter(f => f !== fn));
    },
    dispatchEvent(ev) {
      const e = ev || {};
      const arr = (winListeners.get(e.type) || []).slice();
      for (const fn of arr) fn(e);
    },
    __objectUrls: objectUrls,
    __alertHistory: alertHistory,
    __toastHistory: toastHistory,
    __clearTimers() { activeTimers.forEach(id => globalThis.clearTimeout(id)); activeTimers.clear(); }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(`(() => {
    const RealDate = Date, start = ${M5_SHARED_START}, base = ${M5_SHARED_BASE};
    class PinnedDate extends RealDate {
      constructor(...a) { if (a.length === 0) super(base + (RealDate.now() - start)); else super(...a); }
      static now() { return base + (RealDate.now() - start); }
    }
    globalThis.Date = PinnedDate;
  })()`, sandbox);
  vm.runInContext(combined, sandbox, { filename: "hni23-m5-bundle.js" });

  sandbox.$eval = (code) => vm.runInContext(code, sandbox);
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
  `, sandbox);

  return sandbox;
}

module.exports = {
  ROOT,
  createM5Sandbox,
  resetSandboxDayEnv,
  getVnToday,
  getVnNoonMs,
  makeMockFbDb
};
