import { swallow } from "./diag.js";
// Nạp lười (lazy-load) các khối module tách nhỏ (reports / export / admin) — V19.5.
// Hỗ trợ 4 chế độ chạy: HTTP online, Service Worker offline, file:// giải nén thư mục, và file:// đơn lẻ (gzip+base64 -> blob:).

/* global APP_VERSION -- hằng trong src/js/app-version.js (script thường, nạp trước khối module) */

const loadedChunks = new Map();
const loadingPromises = new Map();
const chunkStateSyncListeners = new Set();
/** @type {((spec: string) => Promise<unknown>) | null} */ let chunkModuleResolver = null;

/** @param {(spec: string) => Promise<unknown>} resolver */
export function registerChunkRuntime(resolver) {
  chunkModuleResolver = (typeof resolver === "function") ? resolver : null;
}

/** @param {string} spec */
export function resolveChunkModule(spec) {
  if (typeof chunkModuleResolver !== "function") {
    throw new Error("Chunk runtime chưa sẵn sàng cho module: " + spec);
  }
  return chunkModuleResolver(spec);
}

/** @param {string} chunkName @param {Record<string, (...args: unknown[]) => unknown>} exportsObj */
export function registerChunkExports(chunkName, exportsObj) {
  const prev = loadedChunks.get(chunkName) || {};
  const merged = Object.assign({}, prev, exportsObj || {});
  loadedChunks.set(chunkName, merged);
  return merged;
}

/** @param {() => void} fn */
export function onChunkStateSync(fn) {
  if (typeof fn === "function") chunkStateSyncListeners.add(fn);
}

export function notifyChunkStateSync() {
  if (!chunkStateSyncListeners.size) return;
  for (const fn of chunkStateSyncListeners) {
    try { fn(); } catch (e) { swallow(e, "chunk-loader:36"); }
  }
}

/** @param {string} [chunkName] */
export function isChunkLoaded(chunkName) {
  return loadedChunks.has(chunkName);
}

/** @param {string} chunkName @param {string} fnName */
export function getChunkFnSync(chunkName, fnName) {
  const mod = loadedChunks.get(chunkName);
  return (mod && typeof mod[fnName] === "function") ? mod[fnName] : null;
}

function getChunkVersionTag() {
  try {
    return (typeof APP_VERSION === "string" && APP_VERSION) ? APP_VERSION : "";
  } catch {
    return "";
  }
}

/** Đã nạp được hni-fonts.css đi kèm chưa (không tính font tạm "HNI Sans Tam" có sẵn trong trang): dấu hiệu trang nằm trong đủ thư mục. */
export function hasFontFileLoaded() {
  try {
    if (typeof document === "undefined" || !document.fonts) return false;
    for (const f of document.fonts) if (/^["']?HNI (Sans|Num)["']?$/.test(f.family)) return true;
  } catch (e) { swallow(e, "chunk-loader:font"); }
  return false;
}

/** @param {string} src @param {boolean} revokeOnDone */
function loadChunkScriptTag(src, revokeOnDone) {
  return /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.dataset.dynamicChunk = "1";
    const cleanup = () => {
      if (revokeOnDone) {
        try { URL.revokeObjectURL(src); } catch (e) { swallow(e, "chunk-loader:65"); }
      }
    };
    s.onload = () => { cleanup(); resolve(); };
    s.onerror = () => {
      cleanup();
      try { s.remove(); } catch (e) { swallow(e, "chunk-loader:71"); }
      reject(new Error(`Không nạp được khối tính năng: ${src}`));
    };
    document.head.appendChild(s);
  }));
}

/** @param {string} b64 */
async function gunzipBase64Text(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (typeof DecompressionStream !== "function") {
    throw new Error("Trình duyệt không hỗ trợ DecompressionStream để giải nén khối tính năng.");
  }
  const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return await new Response(ds).text();
}

/** @param {string} chunkName */
export async function readEmbeddedChunkCode(chunkName) {
  const el = (typeof document !== "undefined") ? document.getElementById(`hni23-chunk-${chunkName}`) : null;
  const b64 = (el && el.textContent) ? el.textContent.trim() : "";
  if (!b64) return "";
  return await gunzipBase64Text(b64);
}

/** @param {string} chunkName */
async function loadChunkFromEmbeddedBlob(chunkName) {
  const jsText = await readEmbeddedChunkCode(chunkName);
  if (!jsText) {
    throw new Error(`Không tìm thấy dữ liệu nhúng cho khối "${chunkName}".`);
  }
  const blobUrl = URL.createObjectURL(new Blob([jsText], { type: "application/javascript" }));
  await loadChunkScriptTag(blobUrl, true);
}

/** @param {string} chunkName */
export function ensureChunkLoaded(chunkName) {
  if (loadedChunks.has(chunkName)) return Promise.resolve(loadedChunks.get(chunkName));
  if (loadingPromises.has(chunkName)) return loadingPromises.get(chunkName);

  const p = (async () => {
    if (typeof document === "undefined") {
      throw new Error(`Khối "${chunkName}" chưa được nạp trong môi trường này.`);
    }
    const isFileProto = (typeof location !== "undefined" && location.protocol === "file:");
    const ver = getChunkVersionTag();
    const relSrc = `./chunk-${chunkName}.js${(!isFileProto && ver) ? "?v=" + encodeURIComponent(ver) : ""}`;
    if (isFileProto) {
      const el = document.getElementById(`hni23-chunk-${chunkName}`);
      const hasEmbedded = !!(el && el.textContent && el.textContent.trim());
      const hasFolderAssets = hasFontFileLoaded();
      if (hasFolderAssets) {
        try {
          await loadChunkScriptTag(relSrc, false);
        } catch {
          if (hasEmbedded) await loadChunkFromEmbeddedBlob(chunkName);
          else throw new Error(`Không nạp được khối tính năng: ${relSrc}`);
        }
      } else if (hasEmbedded) {
        await loadChunkFromEmbeddedBlob(chunkName);
      } else {
        await loadChunkScriptTag(relSrc, false);
      }
    } else {
      await loadChunkScriptTag(relSrc, false);
    }
    if (!loadedChunks.has(chunkName)) {
      throw new Error(`Khối "${chunkName}" nạp xong nhưng không đăng ký hàm.`);
    }
    return loadedChunks.get(chunkName);
  })().finally(() => {
    loadingPromises.delete(chunkName);
  });

  loadingPromises.set(chunkName, p);
  return p;
}

/** @param {string} chunkName @param {string} fnName @param {unknown[]} args */
export function callChunkFn(chunkName, fnName, ...args) {
  const syncFn = getChunkFnSync(chunkName, fnName);
  if (syncFn) return syncFn(...args);
  return ensureChunkLoaded(chunkName).then((/** @type {any} */ mod) => {
    const fn = mod && mod[fnName];
    if (typeof fn !== "function") {
      throw new Error(`Không tìm thấy hàm "${fnName}" trong khối "${chunkName}".`);
    }
    return fn(...args);
  });
}

/** @param {string} [chunkName] @param {string} [fnName] */
export function lazyAction(chunkName, fnName) {
  return function (/** @type {unknown[]} */ ...args) {
    return callChunkFn(chunkName, fnName, ...args);
  };
}

/** @param {string} chunkName @param {string} closerFnName @param {string} modalId */
export function closeChunkModal(chunkName, closerFnName, modalId) {
  const fn = getChunkFnSync(chunkName, closerFnName);
  if (fn) {
    fn();
    return;
  }
  const el = (typeof document !== "undefined" && modalId) ? document.getElementById(modalId) : null;
  if (el) el.classList.remove("open");
}
