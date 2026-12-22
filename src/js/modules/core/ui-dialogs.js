// Hộp thoại riêng của web (thay alert / confirm / prompt của trình duyệt): uiAlert / uiConfirm / uiPrompt.
// Không bị trình duyệt chặn, chữ to, nút to dễ bấm trên điện thoại; nhiều hộp liên tiếp thì hiện lần lượt.
// V18.4: module riêng; mọi chỗ trong app import các hàm export dưới đây (không gắn lên window, không gọi alert()).
import { setHtml } from "./safe-html.js";
import { swallow } from "./diag.js";

/** @type {Array<({ kind: string; msg: unknown } & object) | ({ kind: string; msg: unknown; def: unknown } & object)>} */
const Q = [];
let dlgSeq = 0;
let busy = false;
/** @param {string} msg */
function tone(msg) {
  const m = String(msg || "");
  if (/^\s*(✖|⛔|🚫|❌)/.test(m)) return "err";
  // nút Đồng ý màu đỏ chỉ cho việc xóa / ghi đè / thu quyền / đăng xuất; cảnh báo thường dùng màu cam.
  if (/XÓA|XOA|THU QUYỀN|GHI ĐÈ|ĐĂNG XUẤT/.test(m)) return "danger";
  if (/TẠM KHÓA|⚠/.test(m)) return "warn";
  if (/^\s*✅/.test(m)) return "ok";
  return "info";
}
function next() {
  if (busy || !Q.length) return;
  if (!document.body) { setTimeout(next, 50); return; }
  busy = true;
  show(Q.shift());
}
/** @param {HniDialogJob} job */
function show(job) {
  const lastFocus = document.activeElement;
  const bd = document.createElement("div");
  bd.className = "hni-dlg-bd no-print";
  bd.setAttribute("role", job.kind === "alert" ? "alertdialog" : "dialog");
  bd.setAttribute("aria-modal", "true");
  const t = tone(String(job.msg ?? ""));
  const okLbl = job.okLabel || (job.kind === "confirm" ? "Đồng ý" : "OK");
  const msgId = "hniDlgMsg" + (++dlgSeq);
  bd.setAttribute("aria-labelledby", msgId);
  setHtml(bd, '<div class="hni-dlg hni-tone-' + t + '">'
    + '<div class="hni-dlg-msg" id="' + msgId + '"></div>'
    + (job.kind === "prompt" ? '<input class="hni-dlg-inp" type="text" aria-labelledby="' + msgId + '" autocomplete="off" autocapitalize="none" spellcheck="false" />' : "")
    + '<div class="hni-dlg-btns">'
    + (job.kind !== "alert" ? '<button type="button" class="hni-dlg-cancel">Hủy</button>' : "")
    + '<button type="button" class="hni-dlg-okbtn"></button></div></div>');
  bd.querySelector(".hni-dlg-msg").textContent = String(job.msg == null ? "" : job.msg);
  bd.querySelector(".hni-dlg-okbtn").textContent = okLbl;
  const cBtn0 = bd.querySelector(".hni-dlg-cancel");
  if (cBtn0) cBtn0.textContent = job.cancelLabel || "Hủy";
  const inp = bd.querySelector(".hni-dlg-inp");
  if (inp) inp.value = job.def == null ? "" : String(job.def);
  let finished = false;
  /** @param {KeyboardEvent} [e] */
  function onKey(e) {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (!job.noEscape) cancel(); }
    else if (e.key === "Enter") {
      if (e.target && e.target.tagName === "BUTTON" && bd.contains(/** @type {Node} */ (e.target))) return; // để nút đang chọn tự xử lý
      e.preventDefault(); e.stopPropagation(); ok();
    } else if (e.key === "Tab") {
      const f = Array.from(bd.querySelectorAll("button, input"));
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      e.preventDefault();
      f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
    }
  }
  /** @param {unknown} val */
  function done(val) {
    if (finished) return;
    finished = true;
    document.removeEventListener("keydown", onKey, true);
    bd.remove();
    busy = false;
    try { if (lastFocus && lastFocus.focus && document.contains(lastFocus)) lastFocus.focus(); } catch (e) { swallow(e, "ui-dialogs:66"); }
    try { job.resolve(val); } catch (e) { swallow(e, "ui-dialogs:67"); }
    setTimeout(next, 0);
  }
  function ok() { done(job.kind === "confirm" ? true : (job.kind === "prompt" ? inp.value : undefined)); }
  function cancel() { done(job.kind === "confirm" ? false : (job.kind === "prompt" ? null : undefined)); }
  bd.querySelector(".hni-dlg-okbtn").onclick = ok;
  const c = bd.querySelector(".hni-dlg-cancel");
  if (c) c.onclick = cancel;
  document.addEventListener("keydown", onKey, true);
  document.body.appendChild(bd);
  setTimeout(() => { try { (inp || bd.querySelector(".hni-dlg-okbtn")).focus(); if (inp) inp.select(); } catch (e) { swallow(e, "ui-dialogs:77"); } }, 30);
}
/** @param {HniDialogJob} job */
function push(job) { return new Promise(r => { job.resolve = r; Q.push(job); next(); }); }

// Nơi nhận thông báo tạm thời (nạp báo cáo chung hàng loạt gom lời nhắn thay vì hiện từng hộp).
/** @type {null | ((msg: string) => void)} */
let alertSink = null;
/** @returns {null | ((msg: string) => void)} */
export function getAlertSink() { return alertSink; }
/** @param {null | ((msg: string) => void)} fn */
export function setAlertSink(fn) { alertSink = typeof fn === "function" ? fn : null; }

/** Hộp thông báo (chỉ nút OK). @param {unknown} msg @param {object} [o] @returns {Promise<void>} */
export function uiAlert(msg, o) {
  if (alertSink) { try { alertSink(String(msg == null ? "" : msg)); } catch (e) { swallow(e, "ui-dialogs:91"); } return Promise.resolve(); }
  return push(Object.assign({ kind: "alert", msg }, o || {}));
}
/** Hộp xác nhận. @param {unknown} msg @param {object} [o] @returns {Promise<boolean>} */
export function uiConfirm(msg, o) { return push(Object.assign({ kind: "confirm", msg }, o || {})); }
/** Hộp nhập chữ; Hủy trả null. @param {unknown} msg @param {unknown} [def] @param {object} [o] @returns {Promise<string|null>} */
export function uiPrompt(msg, def, o) { return push(Object.assign({ kind: "prompt", msg, def }, o || {})); }
