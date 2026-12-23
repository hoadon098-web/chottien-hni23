// @chunk export
// ==================== V19.1: IN BẰNG PDF TRÊN ĐIỆN THOẠI ====================
// iPhone/iPad mở app đã "Thêm vào MH chính" và trình duyệt nhúng (Zalo, Facebook…) không mở được hộp thoại in.
// Thay vào đó: chụp đúng bản in (áp CSS @media print của app, khổ giấy theo #dynamic-print-page-style) thành PDF
// ngay trên máy, rồi mở bảng Chia sẻ của điện thoại — trong đó có nút In (AirPrint), gửi Zalo, lưu Tệp.
// Không gửi dữ liệu đi đâu: PDF tạo trong trình duyệt bằng html2canvas + bộ ghi PDF nhỏ bên dưới.
// html2canvas (MIT, bản 1.4.1) là file riêng ./html2canvas.min.js (build.py chép từ src/assets), chỉ tải khi in PDF
// lần đầu; Service Worker lưu sẵn để dùng khi mất mạng.
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { vnDateParts } from "../pure/format-vn.js";
import { swallow } from "../core/diag.js";

const MM_PX = 96 / 25.4; // 1mm theo CSS px
/** @type {Record<string, number[]>} */
const PAGE_SIZES_MM = { A4: [210, 297], A5: [148, 210] };

/** Đọc khổ giấy + lề từ CSS @page mà nút In vừa đặt. @returns {{w:number,h:number,margin:number}} (mm) @param {string} cssText */
export function readPrintPageSetup(cssText) {
  const txt = String(cssText || "");
  const sizeM = /size:\s*([^;}]+)/i.exec(txt);
  const marginM = /margin:\s*([\d.]+)mm/i.exec(txt);
  let w = 210, h = 297;
  if (sizeM) {
    const v = sizeM[1].trim();
    const mm = /([\d.]+)mm\s+([\d.]+)mm/i.exec(v);
    if (mm) { w = Number(mm[1]); h = Number(mm[2]); }
    else {
      const named = /(A4|A5)/i.exec(v);
      if (named) [w, h] = PAGE_SIZES_MM[named[1].toUpperCase()];
      if (/landscape/i.test(v)) [w, h] = [Math.max(w, h), Math.min(w, h)];
      else if (/portrait/i.test(v)) [w, h] = [Math.min(w, h), Math.max(w, h)];
    }
  }
  return { w, h, margin: marginM ? Number(marginM[1]) : 0 };
}

// Gom CSS của trang, coi như đang in: khối @media print được mở ra, khối @media screen bỏ đi, @page bỏ đi.
function collectPrintCss() {
  /** @type {string[]} */
  const out = [];
  /** @param {CSSRuleList} rules */
  const walk = (rules) => {
    for (const r of Array.from(rules || [])) {
      if (typeof CSSMediaRule !== "undefined" && r instanceof CSSMediaRule) {
        const m = String(r.media && r.media.mediaText || "").toLowerCase();
        if (/\bprint\b/.test(m) && !/\bnot\s+print\b/.test(m)) walk(r.cssRules);
        else if (/\bscreen\b/.test(m)) continue;
        else out.push(r.cssText);
      } else if (typeof CSSPageRule !== "undefined" && r instanceof CSSPageRule) {
        continue;
      } else {
        out.push(r.cssText);
      }
    }
  };
  for (const sh of Array.from(document.styleSheets)) {
    let rules = null;
    try { rules = sh.cssRules; } catch (e) { rules = null; }
    if (!rules) continue;
    const media = String(sh.media && sh.media.mediaText || "").toLowerCase();
    if (/\bscreen\b/.test(media) && !/\bprint\b/.test(media)) continue;
    walk(rules);
  }
  return out.join("\n");
}

// Chép trạng thái ô nhập (giá trị gõ tay không nằm trong outerHTML) sang bản sao.
/** @param {HTMLElement} src @param {HTMLElement} dst */
function syncFormState(src, dst) {
  const a = src.querySelectorAll("input, textarea, select");
  const b = dst.querySelectorAll("input, textarea, select");
  for (let i = 0; i < a.length && i < b.length; i++) {
    const s = a[i], d = b[i];
    if (s.tagName === "TEXTAREA") d.textContent = s.value;
    else if (s.tagName === "SELECT") {
      Array.from(d.options).forEach((o, k) => { if (s.options[k] && s.options[k].selected) o.setAttribute("selected", ""); else o.removeAttribute("selected"); });
    } else if (s.type === "checkbox" || s.type === "radio") {
      if (s.checked) d.setAttribute("checked", ""); else d.removeAttribute("checked");
    } else d.setAttribute("value", s.value);
  }
}

/** Chụp nhanh (đồng bộ) trang đang chuẩn bị in: HTML body + CSS in + khổ giấy. Gọi ngay khi bấm In. */
export function snapshotPrintPage() {
  const pageStyle = document.getElementById("dynamic-print-page-style");
  const setup = readPrintPageSetup(pageStyle ? pageStyle.textContent : "");
  const body = /** @type {HTMLElement} */ (document.body.cloneNode(true));
  syncFormState(document.body, body);
  body.querySelectorAll("script, iframe, noscript, #hniToast, .hni-dlg-bd").forEach(el => el.remove());
  return {
    setup,
    css: collectPrintCss(),
    htmlClass: document.documentElement.className,
    bodyClass: document.body.className,
    bodyHtml: body.innerHTML
  };
}

// Chọn chỗ ngắt trang: ưu tiên chỗ ngắt bắt buộc (break-after: page), rồi đáy dòng bảng / khối gần sát cuối trang.
/** @param {Document} doc @param {number} totalH @param {number} pageH */
function computePageSlices(doc, totalH, pageH) {
  const forced = new Set();
  /** @type {number[]} */
  const soft = [];
  const top0 = doc.body.getBoundingClientRect().top;
  doc.body.querySelectorAll("*").forEach((el) => {
    const cs = (doc.defaultView || window).getComputedStyle(el);
    if (cs.display === "none") return;
    const r = el.getBoundingClientRect();
    if (!r.height) return;
    const bottom = r.bottom - top0;
    if (cs.breakAfter === "page" || cs.pageBreakAfter === "always") forced.add(Math.round(bottom));
    if (el.tagName === "TR" || cs.display === "block" || cs.display === "flex" || cs.display === "grid") soft.push(bottom);
  });
  const forcedList = [...forced].filter(y => y > 1 && y < totalH - 1).sort((a, b) => a - b);
  soft.sort((a, b) => a - b);
  const slices = [];
  let y = 0;
  while (y < totalH - 1) {
    let end = Math.min(totalH, y + pageH);
    const f = forcedList.find(v => v > y + 1 && v <= end + 1);
    if (f) end = Math.min(f, totalH);
    else if (end < totalH) {
      // không cắt ngang dòng: lùi về đáy khối gần nhất, nhưng không ít hơn 60% trang
      const cand = soft.filter(v => v > y + pageH * 0.6 && v <= end).pop();
      if (cand) end = cand;
    }
    slices.push([y, end]);
    y = end;
  }
  return slices.length ? slices : [[0, totalH]];
}

// Bộ ghi PDF tối giản: mỗi trang 1 ảnh JPEG (DCTDecode) phủ vùng in.
/**
 * @param {{ w: any; h: any; jpeg: Uint8Array<ArrayBuffer> }[]} pages
 * @param {number} pageWmm
 * @param {number} pageHmm
 * @param {number} marginMm
 */
export function buildImagePdf(pages, pageWmm, pageHmm, marginMm) {
  /** @param {number} mm */
  const pt = (mm) => (mm * 72) / 25.4;
  const W = pt(pageWmm), H = pt(pageHmm), M = pt(marginMm);
  const enc = new TextEncoder();
  /** @type {Uint8Array[]} */
  const chunks = [];
  /** @type {number[]} */
  const offsets = [];
  let len = 0;
  /** @param {string | Uint8Array} data */
  const push = (data) => { const u = typeof data === "string" ? enc.encode(data) : data; chunks.push(u); len += u.length; };
  /** @param {number} n @param {() => void} body */
  const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n`); body(); push("\nendobj\n"); };
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const n = pages.length;
  /** @type {string[]} */
  const kids = [];
  for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);
  obj(1, () => push("<< /Type /Catalog /Pages 2 0 R >>"));
  obj(2, () => push(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${n} >>`));
  pages.forEach((p, i) => {
    const pageId = 3 + i * 3, imgId = pageId + 1, cntId = pageId + 2;
    const availW = W - 2 * M, availH = H - 2 * M;
    const drawW = availW;
    const drawH = Math.min(availH, (p.h / p.w) * availW);
    const x = M, yPos = H - M - drawH;
    const content = `q ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${yPos.toFixed(2)} cm /Im0 Do Q`;
    obj(pageId, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W.toFixed(2)} ${H.toFixed(2)}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>`));
    obj(imgId, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`);
      push(p.jpeg);
      push("\nendstream");
    });
    obj(cntId, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  });
  const total = 3 + n * 3;
  const xref = len;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  push(x);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(/** @type {BlobPart[]} */ (chunks), { type: "application/pdf" });
}

/** @param {string} url */
function dataUrlToBytes(url) {
  const b64 = url.split(",")[1] || "";
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** @type {Promise<Function> | null} */
let h2cPromise = null;
/** Nạp html2canvas khi cần. @returns {Promise<Function>} */
function loadHtml2Canvas() {
  const w = /** @type {any} */ (window);
  if (typeof w.html2canvas === "function") return Promise.resolve(w.html2canvas);
  if (!h2cPromise) {
    h2cPromise = new Promise((resolve, reject) => {
      const sc = document.createElement("script");
      sc.src = "./html2canvas.min.js";
      sc.async = true;
      sc.dataset.dynamicSdk = "1";
      sc.onload = () => (typeof w.html2canvas === "function" ? resolve(w.html2canvas) : reject(new Error("html2canvas không nạp được")));
      sc.onerror = () => { h2cPromise = null; reject(new Error("Không tải được html2canvas.min.js")); };
      document.head.appendChild(sc);
    });
  }
  return h2cPromise;
}

/** Dựng PDF từ ảnh chụp snapshotPrintPage(). @returns {Promise<Blob>} @param {{ setup: { w: number; h: number; margin: number }; css: string; htmlClass: string; bodyClass: string; bodyHtml: string }} snap */
export async function renderSnapshotToPdf(snap) {
  const html2canvas = await loadHtml2Canvas();
  const { w, h, margin } = snap.setup;
  const contentW = Math.round((w - 2 * margin) * MM_PX);
  const pageH = Math.round((h - 2 * margin) * MM_PX);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed; left:-10000px; top:0; width:${contentW}px; height:${pageH}px; border:0; visibility:hidden;`;
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument;
    if (!doc) throw new Error("Trình duyệt không tạo được khung dựng PDF");
    doc.open();
    doc.write(`<!DOCTYPE html><html class="${snap.htmlClass.replace(/"/g, "&quot;")}"><head><meta charset="utf-8"><base href="${location.href.replace(/"/g, "&quot;")}"><style>${snap.css}</style>` +
      `<style>html,body{margin:0!important;padding:0!important;background:#fff!important;width:${contentW}px;}</style></head>` +
      `<body class="${snap.bodyClass.replace(/"/g, "&quot;")}">${snap.bodyHtml}</body></html>`);
    doc.close();
    try { if (doc.fonts && doc.fonts.ready) await doc.fonts.ready; } catch (e) { swallow(e, "10-print-pdf:211"); }
    await new Promise(r => setTimeout(r, 60));
    const totalH = Math.max(1, Math.ceil(doc.body.scrollHeight));
    frame.style.height = totalH + "px";
    const slices = computePageSlices(doc, totalH, pageH);
    // iPhone giới hạn kích thước canvas: mỗi trang vẽ riêng, độ nét 2x (đủ cho máy in 200 dpi)
    const scale = 2;
    const pages = [];
    for (const [y0, y1] of slices) {
      const canvas = await html2canvas(doc.body, {
        backgroundColor: "#ffffff", scale, logging: false, useCORS: true,
        x: 0, y: y0, width: contentW, height: Math.max(1, y1 - y0),
        windowWidth: contentW, windowHeight: totalH, scrollX: 0, scrollY: 0
      });
      pages.push({ w: canvas.width, h: canvas.height, jpeg: dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.92)) });
    }
    return buildImagePdf(pages, w, h, margin);
  } finally {
    frame.remove();
  }
}

function pdfFileName() {
  const vn = vnDateParts();
  /** @param {number} n */
  const p = (n) => String(n).padStart(2, "0");
  return `HNI23-in-${p(vn.day)}${p(vn.month)}-${p(vn.h)}${p(vn.m)}.pdf`;
}

// Mở bảng Chia sẻ (có nút In). Máy không hỗ trợ chia sẻ file thì mở PDF ở thẻ mới / tải về.
/** @param {Blob} blob */
async function sharePdf(blob) {
  const file = new File([blob], pdfFileName(), { type: "application/pdf" });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return;
    } catch (e) {
      if (e && e.name === "AbortError") return; // người dùng đóng bảng Chia sẻ
      console.error(e);
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = file.name; a.target = "_blank"; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** In bằng PDF (snapOpt: ảnh chụp có sẵn từ snapshotPrintPage): chụp trang in, báo app đã in xong (gỡ giao diện in), dựng PDF rồi mở bảng Chia sẻ. @param {{ setup: { w: number; h: number; margin: number }; css: string; htmlClass: string; bodyClass: string; bodyHtml: string }} [snapOpt] */
export function hniPrintViaPdf(snapOpt) {
  let snap = snapOpt;
  if (!snap) {
    try { snap = snapshotPrintPage(); } catch (e) { console.error(e); uiAlert("⚠ Không tạo được bản in PDF."); return; }
    // App trở lại bình thường ngay (giống lúc đóng hộp thoại in)
    try { window.dispatchEvent(new Event("afterprint")); } catch (e) { swallow(e, "10-print-pdf:264"); }
    document.body.classList.remove("printing-handover", "printing-staff-slip");
  }
  renderSnapshotToPdf(snap).then(blob => {
    // Bảng Chia sẻ cần 1 lần chạm mới của người dùng (iPhone chặn nếu mở tự động sau khi chờ)
    return uiConfirm(`🖨️ Bản in PDF đã sẵn sàng.\nBấm "In / Chia sẻ" rồi chọn In (máy in AirPrint cùng Wi-Fi), hoặc gửi Zalo / lưu Tệp.`,
      { okLabel: "In / Chia sẻ", cancelLabel: "Đóng" }).then(go => { if (go) return sharePdf(blob); });
  }).catch(e => {
    console.error(e);
    uiAlert("⚠ Không tạo được bản in PDF trên máy này. Hãy mở trang bằng Safari / Chrome rồi bấm In.");
  });
}
