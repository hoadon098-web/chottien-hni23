import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getAppVersion } from "../core/01-core-dialogs-state.js";
import { callChunkFn, getChunkFnSync } from "../core/chunk-loader.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { lsSetStrict, swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { getCloudRole, isStaffCloudAccount } from "../core/session-role.js";
import { showQuickToast } from "../core/ui-toast.js";
import { LATE_SUB_DONE_KEEP_MS, LATE_SUBMIT_SENT_KEY } from "../pure/app-keys.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { sha256Hex } from "../pure/password-hash.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { buildDayWithSingleSlotSlice, extractStaffSlotSlice, isSameStaffSlotOwnedFields, normalizeStaffSlotOwnedFields } from "../pure/sync-slot-projection.js";
import { cloudUser, fbDb, needDb, needUser } from "../state/cloud-sync.js";
import { clientErrQueue, db } from "../state/core.js";
import { clientErrFlushTimer, lateSubDoneKeys, lateSubDoneLoaded, lateSubDoneRef, lateSubItems, lateSubmitSent, lateSubRef, managerPreviewStaffMode, setClientErrFlushTimer, setLateSubDoneKeys, setLateSubDoneLoaded, setLateSubDoneRef, setLateSubItems, setLateSubRef } from "../state/undo-auth-admin.js";
import { displayLoginName } from "./02-display-login-name.js";
import { isAuthenticatedCloudManager } from "./06-staff-code-unlock-p2.js";
import { firebaseSdk, needSdk } from "../core/app-globals.js";

// ==================== SỐ GỬI SAU KHÓA SỔ — QL / ADMIN THẤY ĐƯỢC (mục 26) ====================
/** @param {string} sig */
export function rememberLateSubmitSentSig(sig) {
  if (!sig) return;
  lateSubmitSent.add(sig);
  while (lateSubmitSent.size > 120) {
    const first = lateSubmitSent.values().next().value;
    if (first === undefined) break;
    lateSubmitSent.delete(first);
  }
  try {
    lsSetStrict(LATE_SUBMIT_SENT_KEY, JSON.stringify(Array.from(lateSubmitSent)));
  } catch (e) { swallow(e, "04-late-submits-audit-backup:32"); }
}
// CHỮ KÝ NỘI DUNG của 1 mục "số gửi sau khóa sổ" (tháng + ngày + phần số NV sở hữu của các ô).
// Cùng nội dung -> cùng chữ ký trên MỌI máy: QL bấm "Đã xử lý" sẽ lưu chữ ký lên Cloud (lateSubmitsDone),
// máy QL khác ẩn ngay; máy NV (kể cả máy khác / bản cũ) gửi lại đúng số đó cũng tự bị bỏ qua.
/**
 * @param {string} mk
 * @param {number[]} slotsArr
 * @param {string} dayPayload
 * @param {string | number} dk
 */
export function lateSubmitContentKey(mk, dk, slotsArr, dayPayload) {
  try {
    const d = extractDayForCloud(typeof dayPayload === "string" ? JSON.parse(dayPayload) : dayPayload);
    const slots = (Array.isArray(slotsArr) ? slotsArr : []).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8).sort((a, b) => a - b);
    if (!slots.length || !isValidMonthKey(mk) || !isValidDayKey(String(dk))) return "";
    const body = JSON.stringify(slots.map(s => normalizeStaffSlotOwnedFields(extractStaffSlotSlice(d, s), s)));
    return `ls_${mk}_${String(dk)}_${slots.map(s => s + 1).join("-")}_${sha256Hex(body).slice(0, 20)}`;
  } catch { return ""; }
}
/** @param {HniLateSubmit} it */
export function lateSubmitItemContentKey(it) {
  if (!it || typeof it.payload !== "string") return "";
  if (typeof it.__ck === "string") return it.__ck;
  const slots = String(it.slots || "").split(",").map(x => Number(x) - 1).filter(x => Number.isInteger(x) && x >= 0 && x <= 8);
  const ck = lateSubmitContentKey(String(it.mk || ""), String(it.dk || ""), slots, it.payload);
  try { Object.defineProperty(it, "__ck", { value: ck, enumerable: false, configurable: true }); } catch (e) { swallow(e, "04-late-submits-audit-backup:51"); }
  return ck;
}
// Khi KHÓA SỔ, chỉ xóa phần nháp của NV (dayStaff) đã được gộp vào ngày.
// Số NV gửi đúng lúc khóa (máy Quản lý chưa kịp nhận) KHÔNG bị xóa mất nữa: được chép vào
// danh sách "📨 Số NV gửi sau khóa sổ" rồi mới gỡ khỏi dayStaff.
// seenSlotMergedAt: mốc slotMergedAt của bản ngày trên máy QL lúc bấm khóa (trước khi đóng dấu mới).
/** @param {HniStaffSlotNode | null} node @param {HniDay} lockedDayObj @param {number} slot @param {number} seenTs */
export function isStaffSlotNodeMergedIntoDay(node, lockedDayObj, slot, seenTs) {
  if (!node || typeof node.payload !== "string") return true;
  const nodeTs = Math.round(Number(node.updatedAt) || 0);
  if (nodeTs > 0 && nodeTs <= seenTs) return true;
  let parsed;
  try { parsed = JSON.parse(node.payload); } catch { return true; }
  if (!parsed || typeof parsed !== "object") return true;
  try {
    return isSameStaffSlotOwnedFields(parsed, extractStaffSlotSlice(lockedDayObj, slot), slot);
  } catch {
    return false;
  }
}
/**
 * @param {string} storeId
 * @param {string} mk
 * @param {string} dk
 * @param {HniDay} lockedDayObj
 * @param {Record<string, unknown>} seenSlotMergedAt
 * @param {string} [reasonOpt]
 */
export async function cleanupStaffSlotsAfterLock(storeId, mk, dk, lockedDayObj, seenSlotMergedAt, reasonOpt) {
  if (!fbDb || !cloudUser || !cloudUser.email) return { removed: 0, rescued: 0 };
  const dayPath = `stores/${storeId}/months/${mk}/dayStaff/${dk}`;
  let removed = 0, rescued = 0;
  await Promise.all(Array.from({ length: 9 }, async (_, s) => {
    const ks = String(s);
    const seenTs = Math.round(Number(seenSlotMergedAt?.[ks]) || 0);
    let kept = /** @type {HniStaffSlotNode | null} */ (null);
    let res;
    try {
      res = await needDb().ref(`${dayPath}/${ks}`).transaction(cur => {
        kept = null;
        if (!cur) return null;
        if (isStaffSlotNodeMergedIntoDay(cur, lockedDayObj, s, seenTs)) return null;
        kept = cur;
        return;
      });
    } catch { return; }
    const keepNode = kept;
    if (!keepNode) {
      if (res && res.committed) removed++;
      return;
    }
    // Chép sang lateSubmits (khóa cố định theo ô + mốc giờ: 2 máy QL cùng khóa cũng chỉ tạo 1 mục).
    const nodeTs = Math.round(Number(keepNode.updatedAt) || 0);
    const lateKey = `lock_${mk}_${dk}_${s}_${nodeTs}`;
    let saved = false;
    let dayPayload = "";
    try {
      let slice = {};
      try { slice = JSON.parse(keepNode.payload || "null") || {}; } catch (e) { swallow(e, "04-late-submits-audit-backup:142"); }
      dayPayload = JSON.stringify(extractDayForCloud(buildDayWithSingleSlotSlice(s, slice)));
      const doneKey = lateSubmitContentKey(mk, dk, [s], dayPayload);
      if (doneKey && lateSubDoneKeys.has(doneKey)) {
        saved = true; // QL đã xử lý đúng số này trước đó -> không đưa lại vào danh sách
      } else if (dayPayload.length <= 480000) {
        const staffName = displayLoginName(String(keepNode.updatedBy || "")) || `STT ${s + 1}`;
        await needDb().ref(`stores/${storeId}/lateSubmits/${lateKey}`).set({
          ts: needSdk().database.ServerValue.TIMESTAMP,
          by: needUser().email,
          role: String(getCloudRole() || "").slice(0, 20),
          mk, dk: String(dk), slots: String(s + 1),
          reason: (reasonOpt ? `${reasonOpt} (${staffName})` : `Số của ${staffName} gửi đúng lúc ngày bị khóa sổ — chưa vào bảng chính`).slice(0, 200),
          payload: dayPayload
        });
        saved = true;
      }
    } catch {
      // Máy QL khác đã chép trước (mục đã tồn tại) thì kiểm tra đúng payload rồi coi như đã lưu.
      try {
        const existingLate = (await needDb().ref(`stores/${storeId}/lateSubmits/${lateKey}`).once("value")).val();
        saved = !!(existingLate && typeof existingLate.payload === "string" && (!dayPayload || existingLate.payload === dayPayload));
      } catch (e) { swallow(e, "04-late-submits-audit-backup:164"); }
    }
    if (!saved) return; // Không chép được: giữ nguyên dayStaff, không xóa.
    rescued++;
    try {
      await needDb().ref(`${dayPath}/${ks}`).transaction(cur => {
        if (!cur) return null;
        if (Number(cur.updatedAt) === Number(keepNode.updatedAt) && cur.payload === keepNode.payload) return null;
        return;
      });
    } catch (e) { swallow(e, "04-late-submits-audit-backup:174"); }
    try { auditLog("Số NV gửi đúng lúc khóa sổ", `Ngày ${dk}/${mk} • STT ${s + 1}`); } catch (e) { swallow(e, "04-late-submits-audit-backup:175"); }
  }));
  if (rescued) {
    try { showQuickToast(`📨 Ngày ${dk}: có ${rescued} ô NV gửi đúng lúc khóa sổ — đã chuyển vào "Số gửi sau khóa sổ" để bạn xem lại`); } catch (e) { swallow(e, "04-late-submits-audit-backup:178"); }
  }
  return { removed, rescued };
}
export function stopLateSubmitWatcher() {
  try { if (lateSubRef) lateSubRef.off(); } catch (e) { swallow(e, "04-late-submits-audit-backup:183"); }
  try { if (lateSubDoneRef) lateSubDoneRef.off(); } catch (e) { swallow(e, "04-late-submits-audit-backup:184"); }
  setLateSubRef(null); setLateSubItems({});
  setLateSubDoneRef(null); setLateSubDoneKeys(new Set()); setLateSubDoneLoaded(false);
  renderLateSubmitChip();
}
/** @param {string} k @param {HniLateSubmit} it */
export function isLateSubmitItemDone(k, it) {
  if (lateSubDoneKeys.has(k)) return true;
  const ck = lateSubmitItemContentKey(it);
  return !!(ck && lateSubDoneKeys.has(ck));
}
// Mục trùng với số QL đã xử lý (VD máy NV bản cũ gửi lại) -> tự gỡ khỏi Cloud, không làm phiền QL.
export function sweepDoneLateSubmits() {
  if (!lateSubDoneLoaded || !fbDb || !cloudUser) return;
  const storeId = getCloudStoreId(getSavedCloudConfig());
  Object.keys(lateSubItems).forEach(k => {
    if (!isLateSubmitItemDone(k, lateSubItems[k])) return;
    delete lateSubItems[k];
    try { needDb().ref(`stores/${storeId}/lateSubmits/${k}`).remove().catch(() => {}); } catch (e) { swallow(e, "04-late-submits-audit-backup:201"); }
  });
}
/** @param {string} storeId */
export function startLateSubmitWatcher(storeId) {
  stopLateSubmitWatcher();
  const r = getCloudRole();
  if (!fbDb || !cloudUser || (r !== "manager" && r !== "region")) return;
  const lateSubDoneNewRef = needDb().ref(`stores/${storeId}/lateSubmitsDone`);
  setLateSubDoneRef(lateSubDoneNewRef);
  lateSubDoneNewRef.on("value", sn => {
    const v = (sn && sn.val()) || {};
    setLateSubDoneKeys(new Set(Object.keys(v && typeof v === "object" ? v : {})));
    setLateSubDoneLoaded(true);
    // Dọn chữ ký quá cũ cho gọn (chỉ cần nhớ ~4 tháng).
    try {
      const oldCut = getCloudNowMs() - LATE_SUB_DONE_KEEP_MS;
      Object.keys(v || {}).forEach(k => {
        if ((Number(v[k] && v[k].ts) || 0) > 0 && Number(v[k].ts) < oldCut) needDb().ref(`stores/${storeId}/lateSubmitsDone/${k}`).remove().catch(() => {});
      });
    } catch (e) { swallow(e, "04-late-submits-audit-backup:219"); }
    sweepDoneLateSubmits();
    renderLateSubmitChip();
  }, () => { setLateSubDoneLoaded(false); });
  const lateSubNewRef = needDb().ref(`stores/${storeId}/lateSubmits`);
  setLateSubRef(lateSubNewRef);
  lateSubNewRef.on("child_added", sn => { lateSubItems[String(sn.key)] = sn.val() || {}; sweepDoneLateSubmits(); renderLateSubmitChip(); }, () => {});
  lateSubNewRef.on("child_changed", sn => { lateSubItems[String(sn.key)] = sn.val() || {}; sweepDoneLateSubmits(); renderLateSubmitChip(); }, () => {});
  lateSubNewRef.on("child_removed", sn => { delete lateSubItems[String(sn.key)]; renderLateSubmitChip(); }, () => {});
}
// V18.5: mục có số NV GIỐNG HỆT số trong ngày đã khóa trên máy QL = không có gì để xử lý -> ẩn
// (máy NV bản cũ có thể đã gửi nhầm khi mất mốc đồng bộ dù NV không sửa gì).
/** @param {HniLateSubmit} it */
export function isLateSubmitSameAsLockedDay(it) {
  try {
    if (!it || typeof it.payload !== "string") return false;
    const mk = String(it.mk || ""), dk = String(it.dk || "");
    if (!isValidMonthKey(mk) || !isValidDayKey(dk)) return false;
    const day = db && db[mk] && db[mk].days ? db[mk].days[Number(dk)] : null;
    if (!day || !day.locked) return false;
    const slots = String(it.slots || "").split(",").map(x => Number(x) - 1).filter(x => Number.isInteger(x) && x >= 0 && x <= 8);
    if (!slots.length) return false;
    const sent = extractDayForCloud(JSON.parse(it.payload));
    return slots.every(s => isSameStaffSlotOwnedFields(extractStaffSlotSlice(sent, s), extractStaffSlotSlice(day, s), s));
  } catch { return false; }
}
export function visibleLateSubmitKeys() {
  return Object.keys(lateSubItems).filter(k => !isLateSubmitItemDone(k, lateSubItems[k]) && !isLateSubmitSameAsLockedDay(lateSubItems[k]));
}
export function renderLateSubmitChip() {
  let el = document.getElementById("lateSubmitChip");
  const canShow = isAuthenticatedCloudManager()
    && !(isStaffCloudAccount());
  const n = canShow ? visibleLateSubmitKeys().length : 0;
  if (!n) {
    if (el) el.remove();
    const modalEl = document.getElementById("lateSubmitModal");
    if (modalEl && modalEl.classList.contains("open")) modalEl.classList.remove("open");
    return;
  }
  if (!el) {
    el = document.createElement("button");
    el.type = "button";
    el.id = "lateSubmitChip";
    el.className = "no-print";
    el.addEventListener("click", () => { Promise.resolve(callChunkFn("admin", "openLateSubmitModal")).catch(err => console.warn(err)); });
    document.body.appendChild(el);
  }
  el.textContent = `📨 ${n} số gửi sau khóa sổ`;
  if (document.getElementById("lateSubmitModal")?.classList.contains("open")) {
    const fn = getChunkFnSync("admin", "openLateSubmitModal");
    if (fn) fn();
  }
}

// ==================== NHẬT KÝ THAO TÁC (Cloud, chỉ thêm, không sửa / xóa được) ====================
/** @param {string} action @param {string} detail */
export function auditLog(action, detail) {
  try {
    if (!fbDb || !cloudUser || !cloudUser.email || managerPreviewStaffMode || !firebaseSdk()) return;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    fbDb.ref(`stores/${storeId}/audit`).push().set({
      ts: needSdk().database.ServerValue.TIMESTAMP,
      by: cloudUser.email,
      role: String(getCloudRole() || "").slice(0, 20),
      action: String(action || "").slice(0, 80),
      detail: String(detail || "").slice(0, 500)
    }).catch(err => console.warn("Không ghi được nhật ký:", err));
  } catch (err) { console.warn("auditLog", err); }
}

/**
 * @param {string} id
 * @param {string} title
 * @param {string} bodyHtml
 * @param {number} maxW
 * @param {() => void} [onClose]
 */
export function openV751Modal(id, title, bodyHtml, maxW, onClose) {
  let bd = document.getElementById(id);
  if (!bd) {
    const box = bd = document.createElement("div");
    bd.id = id;
    bd.className = "modal-backdrop no-print v751-modal";
    bd.setAttribute("role", "dialog");
    bd.setAttribute("aria-modal", "true");
    bd.addEventListener("click", e => {
      if (e.target === box && !box.classList.contains("v751-locked")) {
        if (typeof box._onClose === "function") box._onClose();
        else box.classList.remove("open");
      }
    });
    document.body.appendChild(bd);
  }
  bd._onClose = (typeof onClose === "function") ? onClose : null;
  setHtml(bd, `<div class="modal" style="max-width:min(${maxW || 760}px, calc(100vw - 16px));">
    <div class="u-d-flex_ai-center_jc-spac-75f5">
      <h3 class="u-m-0_fs-17px">${title}</h3>
      <button type="button" class="btn-white btn-sm js-v751-close">✕ Đóng</button>
    </div>
    <div class="v751-body">${bodyHtml}</div>
  </div>`);
  const closeBtn = bd.querySelector(".js-v751-close");
  if (closeBtn) closeBtn.onclick = () => {
    if (typeof bd._onClose === "function") bd._onClose();
    else bd.classList.remove("open");
  };
  bd.classList.add("open");
  return bd;
}

// ==================== SAO LƯU CLOUD TỰ ĐỘNG MỖI NGÀY (giữ 7 bản) ====================
/** @param {number} [d] */
export function localDateKey(d) {
  return vnDateParts(d != null ? d : getCloudNowMs()).isoDate;
}
// chữ ký nội dung bản sao lưu — ngày không đổi số liệu thì không ghi thêm 1 bản ~MB y hệt vào Firebase.
/** @param {string} str */
export async function backupPayloadSig(str) {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
      return "s256:" + Array.from(new Uint8Array(buf).slice(0, 16)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (e) { swallow(e, "04-late-submits-audit-backup:331"); }
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return "fnv:" + str.length + ":" + h.toString(16);
}
// ==================== LỖI TRÊN CÁC MÁY (clientErrors) ====================
export function flushClientErrors() {
  if (!clientErrQueue.length) return;
  if (!fbDb || !cloudUser || !cloudUser.email || !firebaseSdk() || !needSdk().database) {
    if (!clientErrFlushTimer) setClientErrFlushTimer(setInterval(() => { try { flushClientErrors(); } catch (e) { swallow(e, "04-late-submits-audit-backup:410"); } }, 60000));
    return;
  }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const items = clientErrQueue.splice(0, clientErrQueue.length);
  items.forEach(it => {
    try {
      needDb().ref(`stores/${storeId}/clientErrors`).push().set({
        ts: needSdk().database.ServerValue.TIMESTAMP,
        at: Number(it.at) || 0,
        by: needUser().email,
        role: String(getCloudRole() || "").slice(0, 20),
        ver: String(getAppVersion()).slice(0, 20),
        msg: it.msg,
        where: it.where || "",
        stack: it.stack || "",
        ua: it.ua || ""
      }).catch(() => {});
    } catch (e) { swallow(e, "04-late-submits-audit-backup:428"); }
  });
  if (clientErrFlushTimer) { clearInterval(clientErrFlushTimer); setClientErrFlushTimer(null); }
}
