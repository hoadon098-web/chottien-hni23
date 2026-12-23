// ==================== V7.4.2: TẠO TỜ RƠI SP TRỌNG ĐIỂM ====================
// • Công cụ tờ rơi (V1.0.3) nén sẵn trong file, mở trong khung riêng → CSS/JS không ảnh hưởng phần chốt tiền.
// • Tờ rơi đang làm: lưu trên máy (TOROI_STATE_KEY).
// • Mẫu Tiêu đề / Dòng quảng cáo / Lời chào: lưu trên máy + đồng bộ Cloud qua nút securityPublic (trường toRoiPresets,
//   Quản lý ghi – không cần sửa Rules Firebase).
const TOROI_STATE_KEY = "hni23_toroi_state_v1";
const TOROI_PRESETS_KEY = "hni23_toroi_presets_v1";
/** @type {string | null} */
let toRoiHtmlCache = null;
/** @type {HTMLIFrameElement | null} */
let toRoiFrame = null;
let toRoiLoading = false;
/** @param {any} p */
function cleanToRoiPresets(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  /** @type {Record<string, unknown>} */
  const out = { updatedAt: Math.max(0, Math.min(4102444800000, Math.round(Number(p.updatedAt) || 0))) };
  for (const k of ["header", "slogan", "footer"]) {
    out[k] = (Array.isArray(p[k]) ? p[k] : [])
      .filter(x => x && typeof x === "object" && typeof x.text === "string" && x.text.trim())
      .slice(0, 30)
      .map(x => ({
        id: (typeof x.id === "string" || typeof x.id === "number") ? String(x.id).slice(0, 20) : "",
        text: String(x.text).slice(0, 300)
      }));
  }
  return out;
}
function getToRoiPresetsLocal() {
  try { return cleanToRoiPresets(JSON.parse(localStorage.getItem(TOROI_PRESETS_KEY) || "null")); } catch { return null; }
}
function toRoiSyncInfo() {
  let cloud = false;
  try { cloud = !!(HNI.fbDb && HNI.cloudUser && !HNI.isRealStaffAccount()); } catch {}
  return { cloud, note: cloud ? "" : "chưa đăng nhập Cloud – đăng nhập Quản lý để đồng bộ sang máy khác" };
}
// V18.4: đoạn script cố định chèn vào chỗ /*@@HNI_INIT@@*/ của công cụ tờ rơi. build.py đọc đúng dòng này để tính mã băm CSP
// cho script của tờ rơi — sửa chữ ở đây thì build tự tính lại, không cần sửa nơi khác.
const TOROI_INIT_LOADER = 'window.__HNI_INIT = JSON.parse((document.getElementById("hni23-init") || {}).textContent || "null");';
/** @param {string} type @param {unknown} [data] */
function postToRoiFrame(type, data) {
  try { if (toRoiFrame && toRoiFrame.isConnected !== false && toRoiFrame.contentWindow) toRoiFrame.contentWindow.postMessage({ hni23ToRoi: type, data }, "*"); } catch {}
}
/** @param {unknown} raw */
function unwrapToRoiB64(raw) {
  let s = String(raw || "").trim();
  const m = s.match(/^(?:window\.)?__HNI_TOROI_B64\s*=\s*["']([A-Za-z0-9+/=\s]+)["']\s*;?$/);
  if (m) s = m[1];
  return s.replace(/\s+/g, "");
}
function loadToRoiViaScriptTag() {
  return new Promise((resolve, reject) => {
    if (typeof window.__HNI_TOROI_B64 === "string" && window.__HNI_TOROI_B64.trim()) {
      resolve(unwrapToRoiB64(window.__HNI_TOROI_B64));
      return;
    }
    const sc = document.createElement("script");
    const verQ = (typeof APP_VERSION === "string" && APP_VERSION) ? encodeURIComponent(APP_VERSION) : "1";
    sc.src = "toroi.b64" + (location.protocol === "file:" ? "" : "?v=" + verQ);
    sc.onload = () => {
      try { sc.remove(); } catch {}
      const val = unwrapToRoiB64(window.__HNI_TOROI_B64);
      if (!val) reject(new Error("File toroi.b64 đang TRỐNG hoặc sai định dạng — kiểm tra đã để đủ 13 file cùng thư mục."));
      else resolve(val);
    };
    sc.onerror = () => {
      try { sc.remove(); } catch {}
      reject(new Error("Không tải được file toroi.b64 — kiểm tra file toroi.b64 nằm cùng thư mục với index.html."));
    };
    document.head.appendChild(sc);
  });
}
async function fetchOrLoadToRoiB64() {
  const inline = unwrapToRoiB64((document.getElementById("hni23-toroi-gz") || {}).textContent);
  if (inline) return inline;
  if (location.protocol !== "file:") {
    try {
      const res = await fetch("toroi.b64", { cache: "no-cache" });
      if (res.ok) {
        const val = unwrapToRoiB64(await res.text());
        if (val) return val;
      }
    } catch {}
  }
  return await loadToRoiViaScriptTag();
}
async function loadToRoiHtml() {
  if (toRoiHtmlCache) return toRoiHtmlCache;
  const b64 = await fetchOrLoadToRoiB64();
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  toRoiHtmlCache = await new Response(stream).text();
  return toRoiHtmlCache;
}
async function openToRoiTool() {
  if (HNI.isStaffCloudAccount()) { HNI.blockIfStaffCloudAccount("Mở công cụ Tạo tờ rơi SP trọng điểm"); return; }
  const ov = document.getElementById("toRoiOverlay");
  const host = document.getElementById("toRoiFrameHost");
  if (!ov || !host) return;
  ov.classList.add("open");
  if (document.body) document.body.classList.add("toroi-open");
  if (toRoiFrame && (toRoiFrame.isConnected === false || !toRoiFrame.contentWindow)) {
    try { toRoiFrame.remove(); } catch {}
    toRoiFrame = null;
  }
  if (toRoiFrame || toRoiLoading) return;
  toRoiLoading = true;
  HNI.setHtml(host, '<div id="toRoiLoading">Đang mở công cụ tờ rơi…</div>');
  try {
    const html = await loadToRoiHtml();
    if (!ov.classList.contains("open")) return;
    if (typeof HNI.isStaffCloudAccount === "function" && HNI.isStaffCloudAccount()) { closeToRoiTool(); return; }
    let st = null;
    try { st = JSON.parse(localStorage.getItem(TOROI_STATE_KEY) || "null"); } catch {}
    const init = { state: st, presets: getToRoiPresetsLocal(), sync: toRoiSyncInfo(), app: APP_VERSION };
    // V18.4: CSP chỉ cho chạy script có mã băm biết trước (build.py tính sẵn) -> dữ liệu khởi tạo nằm trong khối JSON
    // (không chạy), đoạn script đọc nó là chữ cố định TOROI_INIT_LOADER nên mã băm không đổi.
    const initJson = JSON.stringify(init).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    const doc = html
      .replace("/*@@HNI_INIT@@*/", () => TOROI_INIT_LOADER)
      .replace(/<head>/i, (/** @type {string} */ m) => m + '<script type="application/json" id="hni23-init">' + initJson + "<\/script>");
    const fr = document.createElement("iframe");
    fr.title = "Tạo tờ rơi SP trọng điểm";
    fr.setAttribute("data-toroi", "1");
    fr.setAttribute("sandbox", "allow-scripts allow-modals allow-downloads");
    HNI.setHtml(host, "");
    host.appendChild(fr);
    toRoiFrame = fr;
    fr.srcdoc = doc;
  } catch (err) {
    console.error(err);
    HNI.setHtml(host, '<div id="toRoiLoading">⚠️ Không mở được công cụ tờ rơi trên trình duyệt này (' + HNI.escXml(String(err && err.message || err)) + '). Hãy dùng Chrome / Edge bản mới.</div>');
  } finally {
    toRoiLoading = false;
  }
}
function closeToRoiTool() {
  const ov = document.getElementById("toRoiOverlay");
  if (ov) ov.classList.remove("open");
  if (document.body) document.body.classList.remove("toroi-open");
  // Gỡ khung để giải phóng bộ nhớ (PDF đã thả sẽ phải thả lại; nội dung tờ rơi & mẫu đã lưu vẫn giữ)
  if (toRoiFrame) { try { toRoiFrame.remove(); } catch {} toRoiFrame = null; }
}
window.addEventListener("message", e => {
  if (!toRoiFrame || toRoiFrame.isConnected === false || !toRoiFrame.contentWindow || e.source !== toRoiFrame.contentWindow) return;
  if (e.origin && e.origin !== "null") return;
  const d = e.data;
  if (!d || typeof d.hni23ToRoi !== "string") return;
  if (typeof HNI.resetIdleTimer === "function") HNI.resetIdleTimer();
  if (d.hni23ToRoi === "state" && d.data && typeof d.data === "object" && !Array.isArray(d.data)) {
    let stateJson = "";
    try {
      stateJson = JSON.stringify(d.data);
    } catch {
      return;
    }
    if (typeof stateJson !== "string") return;
    const stateBytes = (typeof TextEncoder === "function") ? new TextEncoder().encode(stateJson).length : stateJson.length;
    if (stateJson.length <= 512 * 1024 && stateBytes <= 512 * 1024) HNI.safeStorageSet(TOROI_STATE_KEY, stateJson);
  } else if (d.hni23ToRoi === "presets") {
    if (typeof HNI.isStaffCloudAccount === "function" && HNI.isStaffCloudAccount()) return;
    const p = cleanToRoiPresets(d.data);
    if (!p) return;
    HNI.safeStorageSet(TOROI_PRESETS_KEY, JSON.stringify(p));
    HNI.markLocalUpdatedAndSync(); // đẩy mẫu lên Cloud (nút securityPublic)
    postToRoiFrame("sync", toRoiSyncInfo());
  }
});

// V18.4: đăng ký với app (module gọi qua toroiApi() thay vì window.closeToRoiTool ...).
if (typeof HNI.registerToroi === "function") {
  HNI.registerToroi({
    open: openToRoiTool,
    close: closeToRoiTool,
    cleanPresets: cleanToRoiPresets,
    getPresetsLocal: getToRoiPresetsLocal,
    post: postToRoiFrame,
    unwrapB64: unwrapToRoiB64,
    fetchOrLoadB64: fetchOrLoadToRoiB64
  });
}
