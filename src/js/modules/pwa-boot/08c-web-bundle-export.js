// @chunk export
// Nút "Tải bộ file đưa lên Web" (web + app). V25.4: tách khỏi khối chính (app-core.js), chỉ tải khi cần.
import { HNI_CHUNK_FILES, HNI_CORE_FILE, HNI_PWA_FILES, HNI_PWA_ICON_SPECS } from "../pure/app-keys.js";
import { blockIfNotRegion, blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { buildCleanPortableHTMLString, embedChunksForStandalone } from "../print-export-storage/08b-portable-export-slips.js";
import { buildWebServiceWorkerJs } from "../boot/boot.js";
import { downloadBlobFile } from "../core/download-file.js";
import { ensureChunkLoaded, hasFontFileLoaded, readEmbeddedChunkCode } from "../core/chunk-loader.js";
import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { openCloudSyncModal } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { showQuickToast } from "../core/ui-toast.js";
import { swallow } from "../core/diag.js";
import { switchCloudModalTab } from "../cloud-sync/15-cloud-modal-ui.js";
import { toroiApi } from "../core/toroi-bridge.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

export function buildWebManifestJson() {
  return JSON.stringify({
    id: "./",
    name: "Chốt Tiền HNI23",
    short_name: "Chốt Tiền",
    description: "Chốt tiền Viettel Store HNI23 — dùng chung dữ liệu Cloud với bản web",
    lang: "vi",
    start_url: "./",
    scope: "./",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#16324f",
    icons: [
      { src: "icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
    ]
  }, null, 2);
}

export function buildPwaHeadTagsHtml() {
  return '\n  <link rel="manifest" href="manifest.webmanifest" data-hni-pwa="1">'
    + '\n  <link rel="apple-touch-icon" href="apple-touch-icon.png" data-hni-pwa="1">'
    + '\n  <meta name="mobile-web-app-capable" content="yes" data-hni-pwa="1">'
    + '\n  <meta name="apple-mobile-web-app-capable" content="yes" data-hni-pwa="1">'
    + '\n  <meta name="apple-mobile-web-app-title" content="Chốt Tiền" data-hni-pwa="1">'
    + '\n  <meta name="apple-mobile-web-app-status-bar-style" content="default" data-hni-pwa="1">\n';
}

/** @param {string} b64 */
export function hniBase64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** @param {number} size */
export function hniBuildCanvasFallbackIconBytes(size) {
  try {
    if (typeof document !== "undefined") {
      const cv = document.createElement("canvas");
      cv.width = size; cv.height = size;
      const ctx = cv.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#16324f";
        ctx.fillRect(0, 0, size, size);
        ctx.fillStyle = "#10b981";
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, Math.round(size * 0.36), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = `bold ${Math.round(size * 0.24)}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("H23", size / 2, size / 2);
        const dataUrl = cv.toDataURL("image/png");
        const b64 = dataUrl.split(",")[1] || "";
        if (b64) return hniBase64ToBytes(b64);
      }
    }
  } catch (e) { swallow(e, "08-pwa-boot:91"); }
  // Minimal 1x1 valid RGBA PNG fallback (Node / headless without canvas)
  return hniBase64ToBytes("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
}

export async function loadHniPwaIconFiles() {
  const out = [];
  for (const spec of HNI_PWA_ICON_SPECS) {
    let bytes = null;
    if (typeof fetch === "function" && typeof location !== "undefined" && location.protocol !== "file:") {
      try {
        const res = await fetch(`./${spec.name}`, { cache: "force-cache" });
        if (res && res.ok) bytes = new Uint8Array(await res.arrayBuffer());
      } catch (e) { swallow(e, "08-pwa-boot:104"); }
    }
    if (!bytes || bytes.length < 32) bytes = hniBuildCanvasFallbackIconBytes(spec.size);
    out.push({ name: spec.name, data: bytes, mime: "image/png" });
  }
  return out;
}

export function extractFontsCssFromStyleSheets() {
  try {
    if (typeof document === "undefined" || !document.styleSheets) return "";
    for (let i = 0; i < document.styleSheets.length; i++) {
      const ss = document.styleSheets[i];
      const ownerId = ss && ss.ownerNode && ss.ownerNode.id;
      const href = String((ss && ss.href) || "");
      if (ownerId !== "hniFontEmbed" && !href.includes("hni-fonts.css")) continue;
      try {
        const rules = ss.cssRules;
        if (!rules || !rules.length) continue;
        const texts = [];
        for (let r = 0; r < rules.length; r++) {
          if (rules[r] && rules[r].cssText) texts.push(rules[r].cssText);
        }
        if (texts.length) return texts.join("\n");
      } catch (e) { swallow(e, "08-pwa-boot:128"); }
    }
  } catch (e) { swallow(e, "08-pwa-boot:130"); }
  return "";
}

// Tạo đủ bộ file của bản web + app (HNI_PWA_FILES; dùng chung cho nút xuất và cho kiểm tra)
/**
 * @param {string} webHtml
 * @param {string} toroiFallbackB64
 * @param {HniBundleFile[]} iconFilesOpt
 * @param {string} fontsCssOpt
 * @param {string} html2canvasJsOpt
 * @param {HniBundleFile[]} chunkFilesOpt
 * @param {{ allowEmptyToroi: boolean }} opts
 */
export function buildWebAppBundleFiles(webHtml, toroiFallbackB64, iconFilesOpt, fontsCssOpt, html2canvasJsOpt, chunkFilesOpt, opts) {
  // Gắn ngay sau <meta charset> (khai báo bảng mã vẫn nằm trong 1024 byte đầu)
  const src = String(webHtml);
  const html = /<meta charset="UTF-8">/i.test(src)
    ? src.replace(/<meta charset="UTF-8">/i, m => m + buildPwaHeadTagsHtml())
    : src.replace("<head>", "<head>" + buildPwaHeadTagsHtml());
  // công cụ Tờ rơi (~840KB) tách ra file riêng toroi.b64 -> trang web mở nhanh hơn, chỉ tải khi bấm mở Tờ rơi
  let toroiB64 = "";
  const html2 = html.replace(/(<script id="hni23-toroi-gz" type="application\/octet-stream">)([\s\S]*?)(<\/script>)/, (all, a, b, c) => { toroiB64 = b.trim(); return a + c; });
  // bản web không nhúng sẵn Tờ rơi -> lấy từ file toroi.b64 đang chạy (trước đây xuất ra toroi.b64 RỖNG)
  if (!toroiB64 && toroiFallbackB64) toroiB64 = String(toroiFallbackB64).trim();
  const toroi = toroiApi();
    toroiB64 = toroi ? toroi.unwrapB64(toroiB64) : String(toroiB64 || "").trim();
  const toroiFileData = toroiB64 ? `window.__HNI_TOROI_B64="${toroiB64}";` : "";
  const allowEmptyToroi = !!(opts && opts.allowEmptyToroi);
  /** @type {HniBundleFile[]} */
  const files = [
    { name: "index.html", data: html2, mime: "text/html;charset=utf-8" },
    ...(toroiFileData || allowEmptyToroi ? [{ name: "toroi.b64", data: toroiFileData, mime: "application/javascript;charset=utf-8" }] : []),
    { name: "sw.js", data: buildWebServiceWorkerJs(), mime: "application/javascript;charset=utf-8" },
    { name: "manifest.webmanifest", data: buildWebManifestJson(), mime: "application/manifest+json;charset=utf-8" }
  ];
  const iconList = Array.isArray(iconFilesOpt) && iconFilesOpt.length
    ? iconFilesOpt
    : HNI_PWA_ICON_SPECS.map(s => ({ name: s.name, data: hniBuildCanvasFallbackIconBytes(s.size), mime: "image/png" }));
  iconList.forEach(ic => files.push({ name: ic.name, data: ic.data, mime: ic.mime || "image/png" }));
  // font chữ (file riêng từ V18.2); không lấy được thì bỏ qua — trang vẫn chạy bằng font hệ thống
  if (fontsCssOpt) files.push({ name: "hni-fonts.css", data: String(fontsCssOpt), mime: "text/css;charset=utf-8" });
  if (html2canvasJsOpt) files.push({ name: "html2canvas.min.js", data: String(html2canvasJsOpt), mime: "application/javascript;charset=utf-8" });
  if (Array.isArray(chunkFilesOpt)) {
    chunkFilesOpt.forEach(cf => {
      if (cf && cf.name && cf.data) files.push({ name: cf.name, data: String(cf.data), mime: cf.mime || "application/javascript;charset=utf-8" });
    });
  }
  return files;
}

/** @param {Record<string, boolean>} cfg */
export function buildWebAppHtmlForExport(cfg) {
  // File index.html đưa lên Web KHÔNG nhúng sẵn dữ liệu nhạy cảm (trống {}),
  // chỉ nhúng sẵn cấu hình kết nối Firebase để bắt buộc đăng nhập Email/Mật khẩu mới tải dữ liệu!
  /** @type {Record<string, unknown>} */
  const blankSnap = {
    __hni23_snapshot: true,
    version: getAppVersion(),
    savedAt: 0,
    db: {},
    auth: null,
    staffAuth: null,
    lockReportRows: false,
    customDepositors: [],
    managerEmails: []
  };
  /** @type {Record<string, boolean>} */
  const webCfg = { requireCloudLogin: true };
  ["apiKey", "authDomain", "databaseURL", "projectId", "storageBucket", "messagingSenderId", "appId", "measurementId", "storeId", "appCheckSiteKey", "appCheckProvider", "gatewayUrl"].forEach(k => {
    if (cfg && cfg[k]) webCfg[k] = cfg[k];
  });
  return buildCleanPortableHTMLString(blankSnap, webCfg);
}

// ghi TỪNG file; file nào trình duyệt không cho ghi (VD Chrome trên Windows chặn ghi sw.js) thì trả về để tải riêng
/** @param {HniBundleFile[]} files @param {FileSystemDirectoryHandle} dirHandle */
export async function writeWebAppBundleToFolder(dirHandle, files) {
  const failed = [];
  const order = files.filter(f => !/\.js$/i.test(f.name)).concat(files.filter(f => /\.js$/i.test(f.name)));
  for (const f of order) {
    try {
      const fh = await dirHandle.getFileHandle(f.name, { create: true });
      const w = await fh.createWritable();
      await w.write(new Blob([/** @type {BlobPart} */ (f.data)], { type: f.mime }));
      await w.close();
    } catch (err) {
      failed.push(f);
    }
  }
  return failed;
}

/** @param {HniBundleFile[]} files */
export async function downloadWebAppBundleFiles(files) {
  for (const f of files) {
    downloadBlobFile(f.data, f.name, f.mime);
    await new Promise(r => setTimeout(r, 700));
  }
}

export function exportWebNetlifyHTML() {
  if (blockIfStaffCloudAccount("Xuất bộ file đưa lên Web")) return;
  if (blockIfNotRegion("Tải bộ file đưa lên Web (web + app)")) return;
  const cfg = getSavedCloudConfig();
  if (!cfg) {
    uiAlert("Bạn chưa dán cấu hình Firebase!\nHãy mở tab [⚙️ Cấu hình & Phân quyền] → Kết nối Firebase → Thay đổi kết nối, dán mã rồi bấm [💾 Lưu kết nối] trước khi xuất bộ file đưa lên Web.");
    openCloudSyncModal();
    switchCloudModalTab("setup");
    return;
  }
  requireStaffPwForCloud("Tải bộ file đưa lên Web (web + app)", async () => {
    // Chọn thư mục NGAY khi bấm (trình duyệt chỉ cho mở hộp chọn thư mục ngay sau cú bấm)
    let dirHandle = null;
    let usedFolder = false;
    if (typeof window.showDirectoryPicker === "function") {
      try {
        showQuickToast(`📁 Chọn / tạo 1 thư mục trống (VD web_chot_tien ngoài Desktop) để lưu ${HNI_PWA_FILES.length} file`);
        dirHandle = await window.showDirectoryPicker({ id: "hni23-web-app", mode: "readwrite", startIn: "desktop" });
      } catch (err) {
        if (err && err.name === "AbortError") { showQuickToast("Đã hủy xuất bộ file web."); return; }
        dirHandle = null; // trình duyệt không cho chọn thư mục → tải từng file
      }
    }
    const isHttp = typeof fetch === "function" && typeof location !== "undefined" && location.protocol !== "file:";
    const hasInlineToroi = !!(((document.getElementById("hni23-toroi-gz") || {}).textContent || "").trim());
    const hasFolderAssets = isHttp || !!extractFontsCssFromStyleSheets()
      || hasFontFileLoaded();
    const prepPromise = (async () => {
      const [, iconFiles, fetchedFontsCss, html2canvasJs, chunkFiles] = await Promise.all([
        ensureChunkLoaded("export"),
        loadHniPwaIconFiles(),
        isHttp ? fetch("./hni-fonts.css", { cache: "force-cache" }).then(r => (r && r.ok ? r.text() : "")).catch(() => "") : Promise.resolve(""),
        isHttp ? fetch("./html2canvas.min.js", { cache: "force-cache" }).then(r => (r && r.ok ? r.text() : "")).catch(() => "") : Promise.resolve(""),
        Promise.all([HNI_CORE_FILE, ...HNI_CHUNK_FILES].map(async fn => {
          let code = "";
          if (isHttp) {
            try { const r = await fetch(`./${fn}`, { cache: "force-cache" }); if (r && r.ok) code = await r.text(); } catch (e) { swallow(e, "08-pwa-boot:251"); }
          }
          if (!code && fn === HNI_CORE_FILE) {
            // file HTML đơn lẻ: mã lõi nằm sẵn trong trang
            const el = document.getElementById("hniCoreScript");
            code = (el && !el.getAttribute("src") && el.textContent) || "";
          } else if (!code) {
            const chunkName = fn.replace(/^chunk-/, "").replace(/\.js$/, "");
            try { code = await readEmbeddedChunkCode(chunkName); } catch (e) { swallow(e, "08-pwa-boot:255"); }
          }
          return code ? { name: fn, data: code, mime: "application/javascript;charset=utf-8" } : null;
        })).then(xs => xs.filter(x => !!x))
      ]);
      const fontsCss = fetchedFontsCss || extractFontsCssFromStyleSheets();
      return { err: /** @type {unknown} */ (null), iconFiles, fontsCss, html2canvasJs, chunkFiles };
    })().catch(err => ({ err, iconFiles: /** @type {HniBundleFile[]} */ ([]), fontsCss: "", html2canvasJs: "", chunkFiles: /** @type {HniBundleFile[]} */ ([]) }));
    // lấy công cụ Tờ rơi từ file toroi.b64 hiện tại nếu trang này không nhúng sẵn (hỗ trợ cả file:// lẫn web, bỏ qua khi file đơn lẻ không có thư mục đi kèm)
    let toroiFallback = "";
    let toroiConfirmedEmpty = false;
    if (!hasInlineToroi) {
      if (hasFolderAssets) {
        try { toroiFallback = (await toroiApi()?.fetchOrLoadB64()) || ""; } catch (e) { swallow(e, "08-pwa-boot:268"); }
      }
      if (!toroiFallback) {
        if (!(await uiConfirm("⚠️ Không lấy được công cụ Tờ rơi (toroi.b64 trống hoặc không tải được).\nNếu vẫn xuất, file toroi.b64 sẽ RỖNG và nút Tạo tờ rơi trên web sẽ không mở được.\n\nVẫn xuất bộ file?"))) return;
        toroiConfirmedEmpty = true;
      }
    }
    /** @type {HniBundleFile[]} */
    let files;
    try {
      const prep = await prepPromise;
      if (prep.err) throw prep.err;
      files = buildWebAppBundleFiles(await embedChunksForStandalone(buildWebAppHtmlForExport(cfg), prep.chunkFiles), toroiFallback, prep.iconFiles, prep.fontsCss, prep.html2canvasJs, prep.chunkFiles, { allowEmptyToroi: toroiConfirmedEmpty });
    } catch (err) {
      uiAlert("Không tạo được bộ file web: " + (err && err.message ? err.message : err));
      return;
    }
    let failed = files;
    if (dirHandle) {
      try { failed = await writeWebAppBundleToFolder(dirHandle, files); } catch { failed = files; }
      usedFolder = failed.length < files.length;
    }
    if (failed.length) await downloadWebAppBundleFiles(failed);
    const failedNames = failed.map(f => f.name);
    const nonEmptyNames = new Set(files.filter(f => f && (typeof f.data === "string" ? f.data.length > 0 : (f.data && f.data.length > 0))).map(f => f.name));
    const missingPwaFiles = HNI_PWA_FILES.filter(fn => !nonEmptyNames.has(fn));
    const isCompleteBundle = missingPwaFiles.length === 0;
    const countLabel = isCompleteBundle ? `ĐỦ ${files.length} file` : `${files.length}/${HNI_PWA_FILES.length} file`;
    let how;
    if (!usedFolder) {
      how = `Đã tải ${countLabel} vào thư mục Tải về (Downloads) — nếu Chrome hỏi "Tải nhiều file" hãy bấm Cho phép.\n` +
        `→ Tạo 1 thư mục mới, chuyển ${isCompleteBundle ? `ĐỦ ${files.length} file` : `các file`} sau từ Tải về vào thư mục đó:\n` + files.map(f => "  • " + f.name).join("\n");
    } else if (failedNames.length) {
      how = `Đã ghi ${files.length - failedNames.length} file vào thư mục [${dirHandle.name}].\n` +
        `Trình duyệt không cho ghi thẳng ${failedNames.join(", ")} → đã TẢI file này về thư mục Tải về (Downloads).\n` +
        `→ Chuyển ${failedNames.join(", ")} từ Tải về vào thư mục [${dirHandle.name}] (Chrome báo "có thể gây hại" thì bấm Giữ lại / Keep).\n` +
        `→ Thư mục ${isCompleteBundle ? `phải có ĐỦ ${files.length} file` : `hiện có ${files.length}/${HNI_PWA_FILES.length} file`}: ` + files.map(f => f.name).join(", ");
    } else {
      how = `Đã ghi ${countLabel} vào thư mục [${dirHandle.name}]: ` + files.map(f => f.name).join(", ");
    }
    const missingWarn = isCompleteBundle ? "" :
      `\n• ⚠️ Thiếu/trống ${missingPwaFiles.length} file (${missingPwaFiles.join(", ")})${!isHttp ? " do trình duyệt chặn đọc file cục bộ qua file://" : ""}: hãy copy thêm các file này từ thư mục gốc web_${getAppVersion()}/ hoặc xuất lại từ bản web HTTPS để đủ ${HNI_PWA_FILES.length} file.`;
    showQuickToast(failedNames.length && usedFolder ? `⚠️ Còn ${failedNames.join(", ")} nằm ở Tải về — chuyển vào thư mục ${dirHandle.name}` : (isCompleteBundle ? `🚀 Đã xuất bộ file web + app ${getAppVersion()}` : `⚠️ Đã xuất ${files.length}/${HNI_PWA_FILES.length} file web (thiếu ${missingPwaFiles.join(", ")})`));
    uiAlert(
      `Bộ file web + app ${getAppVersion()}:\n${how}\n\n` +
      `• index.html đã nhúng sẵn cấu hình Firebase [${getCloudStoreId(cfg)}], KHÔNG chứa dữ liệu tiền; mở link phải đăng nhập Email & Mật khẩu.${missingWarn}\n` +
      `• Đưa CẢ THƯ MỤC (${isCompleteBundle ? `đủ ${files.length} file` : `sau khi bổ sung đủ ${HNI_PWA_FILES.length} file`}) lên web như mỗi lần cập nhật (giữ nguyên đường link). Các máy & app tự lên bản mới trong khoảng 1 phút.\n` +
      `• Cài app: mở link web → Tính năng → 📱 Cài app lên máy này.`
    );
  }, { alwaysPrompt: true });
}
