import { CLOUD_BACKUP_KEEP, LATE_SUBMIT_SENT_KEY, LATE_SUB_DONE_KEEP_MS } from "../pure/app-keys.js";
import { clientErrFlushTimer, cloudBackupDoneDay, cloudBackupRunning, lateSubDoneKeys, lateSubDoneLoaded, lateSubDoneRef, lateSubItems, lateSubRef, lateSubmitSent, managerPreviewStaffMode, setClientErrFlushTimer, setCloudBackupDoneDay, setCloudBackupRunning, setLateSubDoneKeys, setLateSubDoneLoaded, setLateSubDoneRef, setLateSubItems, setLateSubRef } from "../state/undo-auth-admin.js";
import { getStaffWriterSlots, isRealStaffAccount, isStaffCloudAccount } from "./06-staff-code-unlock.js";
import { isAuthenticatedCloudManager } from "./06-staff-code-unlock-p2.js";
import { extractDayForCloud } from "../pure/sync-core.js";
import { buildDayWithSingleSlotSlice, extractStaffSlotSlice, isSameStaffSlotOwnedFields, normalizeStaffSlotOwnedFields } from "../pure/sync-slot-projection.js";
import { buildFullSnapshot } from "../print-export-storage/07-folder-sync-portable.js";
import { isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { clientErrQueue, cloudPendingDirtyKeys, db } from "../state/core.js";
import { cloudLastSyncedMap, cloudPushInFlight, cloudUser, fbDb } from "../state/cloud-sync.js";
import { displayLoginName, getCloudRole } from "./02-roles-login-session.js";
import { showQuickToast } from "../core/ui-toast.js";
import { vnDateParts } from "../pure/format-vn.js";
import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { callChunkFn, getChunkFnSync } from "../core/chunk-loader.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { pullAllCloudToLocal } from "../core/ports.js";
import { sha256Hex } from "../pure/password-hash.js";
import { setHtml } from "../core/safe-html.js";
import { lsSetStrict, swallow } from "../core/diag.js";

// ==================== SỐ GỬI SAU KHÓA SỔ — QL / ADMIN THẤY ĐƯỢC (mục 26) ====================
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
export function lateSubmitContentKey(mk, dk, slotsArr, dayPayload) {
  try {
    const d = extractDayForCloud(typeof dayPayload === "string" ? JSON.parse(dayPayload) : dayPayload);
    const slots = (Array.isArray(slotsArr) ? slotsArr : []).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 8).sort((a, b) => a - b);
    if (!slots.length || !isValidMonthKey(mk) || !isValidDayKey(String(dk))) return "";
    const body = JSON.stringify(slots.map(s => normalizeStaffSlotOwnedFields(extractStaffSlotSlice(d, s), s)));
    return `ls_${mk}_${String(dk)}_${slots.map(s => s + 1).join("-")}_${sha256Hex(body).slice(0, 20)}`;
  } catch { return ""; }
}
export function lateSubmitItemContentKey(it) {
  if (!it || typeof it.payload !== "string") return "";
  if (typeof it.__ck === "string") return it.__ck;
  const slots = String(it.slots || "").split(",").map(x => Number(x) - 1).filter(x => Number.isInteger(x) && x >= 0 && x <= 8);
  const ck = lateSubmitContentKey(String(it.mk || ""), String(it.dk || ""), slots, it.payload);
  try { Object.defineProperty(it, "__ck", { value: ck, enumerable: false, configurable: true }); } catch (e) { swallow(e, "04-late-submits-audit-backup:51"); }
  return ck;
}
export function sendLateSubmitToCloud(mk, dk, payloadStr, reason) {
  if (!fbDb || !cloudUser || !cloudUser.email || !window.firebase) return;
  if (typeof isRealStaffAccount !== "function" || !isRealStaffAccount()) return;
  const writerSlots = (typeof getStaffWriterSlots === "function") ? getStaffWriterSlots(mk, dk) : [];
  if (!writerSlots.length) return;
  let sigBase = "";
  try {
    const pObj = JSON.parse(payloadStr);
    if (typeof extractStaffSlotSlice === "function") {
      sigBase = JSON.stringify(writerSlots.map(s => extractStaffSlotSlice(pObj, s)));
    } else {
      sigBase = String(payloadStr || "");
    }
  } catch {
    sigBase = String(payloadStr || "");
  }
  const sig = `${mk}/${dk}/${writerSlots.join(",")}/${sigBase.length}/${sha256Hex(sigBase).slice(0, 12)}`;
  if (lateSubmitSent.has(sig)) return;
  if (payloadStr.length > 480000) {
    // báo rõ thay vì bỏ qua im lặng (bản máy này vẫn nằm trong ⛑️ Sao lưu xung đột)
    try { showQuickToast(`⚠️ Ngày ${dk}: số bị từ chối quá lớn để gửi cho Quản lý — hãy báo Quản lý, bản trên máy đã cất vào ⛑️ Sao lưu xung đột`); } catch (e) { swallow(e, "04-late-submits-audit-backup:74"); }
    return;
  }
  rememberLateSubmitSentSig(sig);
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const slots = String(writerSlots.map(x => x + 1).join(","));
  const contentKey = lateSubmitContentKey(mk, dk, writerSlots, payloadStr);
  // Khóa cố định theo nội dung: gửi trùng (nhiều máy NV) chỉ thành 1 mục; QL đã xử lý thì Rules chặn gửi lại.
  const lateRef = contentKey ? fbDb.ref(`stores/${storeId}/lateSubmits/${contentKey}`) : fbDb.ref(`stores/${storeId}/lateSubmits`).push();
  lateRef.set({
    ts: window.firebase.database.ServerValue.TIMESTAMP, by: cloudUser.email, role: String(getCloudRole() || "").slice(0, 20),
    mk, dk: String(dk), slots: slots.slice(0, 30), reason: String(reason || "").slice(0, 200), payload: payloadStr
  }).catch(err => {
    // Mục đã có sẵn (máy khác gửi trước) hoặc QL đã đánh dấu xử lý -> Rules từ chối, bỏ qua êm.
    if (!/permission_denied/i.test(String(err && err.message ? err.message : err))) {
      console.warn("Không gửi được số bị từ chối:", err);
      // gửi lỗi (không phải bị Rules chặn) -> quên chữ ký để lần sau gửi lại được
      lateSubmitSent.delete(sig);
      try { lsSetStrict(LATE_SUBMIT_SENT_KEY, JSON.stringify(Array.from(lateSubmitSent))); } catch (e) { swallow(e, "04-late-submits-audit-backup:92"); }
    }
  });
}
// Khi KHÓA SỔ, chỉ xóa phần nháp của NV (dayStaff) đã được gộp vào ngày.
// Số NV gửi đúng lúc khóa (máy Quản lý chưa kịp nhận) KHÔNG bị xóa mất nữa: được chép vào
// danh sách "📨 Số NV gửi sau khóa sổ" rồi mới gỡ khỏi dayStaff.
// seenSlotMergedAt: mốc slotMergedAt của bản ngày trên máy QL lúc bấm khóa (trước khi đóng dấu mới).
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
export async function cleanupStaffSlotsAfterLock(storeId, mk, dk, lockedDayObj, seenSlotMergedAt, reasonOpt) {
  if (!fbDb || !cloudUser || !cloudUser.email) return { removed: 0, rescued: 0 };
  const dayPath = `stores/${storeId}/months/${mk}/dayStaff/${dk}`;
  let removed = 0, rescued = 0;
  await Promise.all(Array.from({ length: 9 }, async (_, s) => {
    const ks = String(s);
    const seenTs = Math.round(Number(seenSlotMergedAt?.[ks]) || 0);
    let keepNode = null;
    let res;
    try {
      res = await fbDb.ref(`${dayPath}/${ks}`).transaction(cur => {
        keepNode = null;
        if (!cur) return null;
        if (isStaffSlotNodeMergedIntoDay(cur, lockedDayObj, s, seenTs)) return null;
        keepNode = cur;
        return;
      });
    } catch { return; }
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
      try { slice = JSON.parse(keepNode.payload) || {}; } catch (e) { swallow(e, "04-late-submits-audit-backup:142"); }
      dayPayload = JSON.stringify(extractDayForCloud(buildDayWithSingleSlotSlice(s, slice)));
      const doneKey = lateSubmitContentKey(mk, dk, [s], dayPayload);
      if (doneKey && lateSubDoneKeys.has(doneKey)) {
        saved = true; // QL đã xử lý đúng số này trước đó -> không đưa lại vào danh sách
      } else if (dayPayload.length <= 480000) {
        const staffName = displayLoginName(String(keepNode.updatedBy || "")) || `STT ${s + 1}`;
        await fbDb.ref(`stores/${storeId}/lateSubmits/${lateKey}`).set({
          ts: window.firebase.database.ServerValue.TIMESTAMP,
          by: cloudUser.email,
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
        const existingLate = (await fbDb.ref(`stores/${storeId}/lateSubmits/${lateKey}`).once("value")).val();
        saved = !!(existingLate && typeof existingLate.payload === "string" && (!dayPayload || existingLate.payload === dayPayload));
      } catch (e) { swallow(e, "04-late-submits-audit-backup:164"); }
    }
    if (!saved) return; // Không chép được: giữ nguyên dayStaff, không xóa.
    rescued++;
    try {
      await fbDb.ref(`${dayPath}/${ks}`).transaction(cur => {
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
    try { fbDb.ref(`stores/${storeId}/lateSubmits/${k}`).remove().catch(() => {}); } catch (e) { swallow(e, "04-late-submits-audit-backup:201"); }
  });
}
export function startLateSubmitWatcher(storeId) {
  stopLateSubmitWatcher();
  const r = getCloudRole();
  if (!fbDb || !cloudUser || (r !== "manager" && r !== "region")) return;
  setLateSubDoneRef(fbDb.ref(`stores/${storeId}/lateSubmitsDone`));
  lateSubDoneRef.on("value", sn => {
    const v = (sn && sn.val()) || {};
    setLateSubDoneKeys(new Set(Object.keys(v && typeof v === "object" ? v : {})));
    setLateSubDoneLoaded(true);
    // Dọn chữ ký quá cũ cho gọn (chỉ cần nhớ ~4 tháng).
    try {
      const oldCut = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now()) - LATE_SUB_DONE_KEEP_MS;
      Object.keys(v || {}).forEach(k => {
        if ((Number(v[k] && v[k].ts) || 0) > 0 && Number(v[k].ts) < oldCut) fbDb.ref(`stores/${storeId}/lateSubmitsDone/${k}`).remove().catch(() => {});
      });
    } catch (e) { swallow(e, "04-late-submits-audit-backup:219"); }
    sweepDoneLateSubmits();
    renderLateSubmitChip();
  }, () => { setLateSubDoneLoaded(false); });
  setLateSubRef(fbDb.ref(`stores/${storeId}/lateSubmits`));
  lateSubRef.on("child_added", sn => { lateSubItems[sn.key] = sn.val() || {}; sweepDoneLateSubmits(); renderLateSubmitChip(); }, () => {});
  lateSubRef.on("child_changed", sn => { lateSubItems[sn.key] = sn.val() || {}; sweepDoneLateSubmits(); renderLateSubmitChip(); }, () => {});
  lateSubRef.on("child_removed", sn => { delete lateSubItems[sn.key]; renderLateSubmitChip(); }, () => {});
}
// V18.5: mục có số NV GIỐNG HỆT số trong ngày đã khóa trên máy QL = không có gì để xử lý -> ẩn
// (máy NV bản cũ có thể đã gửi nhầm khi mất mốc đồng bộ dù NV không sửa gì).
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
  const canShow = (typeof isAuthenticatedCloudManager === "function" ? isAuthenticatedCloudManager() : false)
    && !(typeof isStaffCloudAccount === "function" && isStaffCloudAccount());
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
export function auditLog(action, detail) {
  try {
    if (!fbDb || !cloudUser || !cloudUser.email || managerPreviewStaffMode || !window.firebase) return;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    fbDb.ref(`stores/${storeId}/audit`).push().set({
      ts: window.firebase.database.ServerValue.TIMESTAMP,
      by: cloudUser.email,
      role: String(getCloudRole() || "").slice(0, 20),
      action: String(action || "").slice(0, 80),
      detail: String(detail || "").slice(0, 500)
    }).catch(err => console.warn("Không ghi được nhật ký:", err));
  } catch (err) { console.warn("auditLog", err); }
}

export function openV751Modal(id, title, bodyHtml, maxW, onClose) {
  let bd = document.getElementById(id);
  if (!bd) {
    bd = document.createElement("div");
    bd.id = id;
    bd.className = "modal-backdrop no-print v751-modal";
    bd.setAttribute("role", "dialog");
    bd.setAttribute("aria-modal", "true");
    bd.addEventListener("click", e => {
      if (e.target === bd && !bd.classList.contains("v751-locked")) {
        if (typeof bd._onClose === "function") bd._onClose();
        else bd.classList.remove("open");
      }
    });
    document.body.appendChild(bd);
  }
  bd._onClose = (typeof onClose === "function") ? onClose : null;
  setHtml(bd, `<div class="modal" style="max-width:min(${maxW || 760}px, calc(100vw - 16px));">
    <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:8px;">
      <h3 style="margin:0; font-size:17px;">${title}</h3>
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
export function localDateKey(d) {
  return vnDateParts(d != null ? d : getCloudNowMs()).isoDate;
}
// chữ ký nội dung bản sao lưu — ngày không đổi số liệu thì không ghi thêm 1 bản ~MB y hệt vào Firebase.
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
export async function maybeRunDailyCloudBackup(force) {
  try {
    if (cloudBackupRunning || !fbDb || !cloudUser || !cloudUser.email || !window.firebase) return false;
    if (managerPreviewStaffMode || window.__hni23BlockCloud || isRealStaffAccount()) return false;
    const r = getCloudRole();
    if (r !== "manager" && r !== "region") return false;
    if (!navigator.onLine || cloudPendingDirtyKeys.size > 0 || cloudPushInFlight) {
      if (force) showQuickToast("⚠️ Chờ đồng bộ xong dữ liệu đang gửi rồi thử lại.");
      return false;
    }
    const today = localDateKey();
    if (!force && cloudBackupDoneDay === today) return false;
    const mk = getMonthKey();
    const synced = Object.keys(cloudLastSyncedMap || {}).some(k => k.indexOf(mk + "/") === 0);
    if (!force && !synced) return false; // chưa nhận xong số liệu Cloud tháng này -> chưa sao lưu
    setCloudBackupRunning(true);
    const storeId = getCloudStoreId(getSavedCloudConfig());
    // mỗi ngày CHỈ 1 bản (máy QL / Admin đầu tiên). Trước đây mỗi lần tải lại trang lại ghi đè bản của ngày hôm nay.
    if (!force) {
      const had = (await fbDb.ref(`stores/${storeId}/backupIndex/${today}`).once("value")).val();
      if (had) { setCloudBackupDoneDay(today); return false; }
    }
    // máy chỉ tải sẵn 3 tháng gần nhất -> tải đủ các tháng cũ trước khi sao lưu (trước đây bản sao lưu thiếu tháng cũ)
    try { await pullAllCloudToLocal(true, { recentOnly: false }); } catch (e) { console.warn("Sao lưu: không tải đủ tháng cũ", e); }
    if (cloudPendingDirtyKeys.size > 0 || cloudPushInFlight) {
      if (force) showQuickToast("⚠️ Có dữ liệu vừa thay đổi chưa đẩy xong — thử lại sau.");
      return false;
    }
    const snap = buildFullSnapshot();
    const payload = JSON.stringify(snap);
    if (payload.length > 9000000) {
      setCloudBackupDoneDay(today);
      showQuickToast("⚠️ Dữ liệu quá lớn (>9MB) — chưa sao lưu Cloud được, hãy tải sao lưu về máy");
      return false;
    }
    const sig = await backupPayloadSig(JSON.stringify({ ...snap, savedAt: 0 }));
    if (!force) {
      try {
        const idxAll = (await fbDb.ref(`stores/${storeId}/backupIndex`).once("value")).val() || {};
        const lastKey = Object.keys(idxAll).filter(k => k !== today).sort().pop();
        if (lastKey && idxAll[lastKey] && idxAll[lastKey].sig === sig) {
          setCloudBackupDoneDay(today); // số liệu y hệt bản gần nhất -> không ghi thêm bản trùng
          return false;
        }
      } catch (e) { swallow(e, "04-late-submits-audit-backup:380"); }
    }
    const TS = window.firebase.database.ServerValue.TIMESTAMP;
    const up = {};
    up[`backups/${today}`] = { payload, createdAt: TS, by: cloudUser.email, size: payload.length, version: getAppVersion() };
    up[`backupIndex/${today}`] = { createdAt: TS, by: cloudUser.email, size: payload.length, sig, months: Object.keys(snap.db || {}).sort().join(",").slice(0, 300) };
    await fbDb.ref(`stores/${storeId}`).update(up);
    setCloudBackupDoneDay(today);
    // Dọn bớt bản cũ, giữ 7 bản mới nhất (QL chỉ xóa được bản quá 8 ngày; Admin xóa được mọi bản)
    try {
      const idx = (await fbDb.ref(`stores/${storeId}/backupIndex`).once("value")).val() || {};
      const keys = Object.keys(idx).sort();
      const old = keys.slice(0, Math.max(0, keys.length - CLOUD_BACKUP_KEEP));
      for (const k of old) {
        try { await fbDb.ref(`stores/${storeId}`).update({ [`backups/${k}`]: null, [`backupIndex/${k}`]: null }); } catch (e) { swallow(e, "04-late-submits-audit-backup:394"); }
      }
    } catch (e) { swallow(e, "04-late-submits-audit-backup:396"); }
    return true;
  } catch (err) {
    console.warn("Sao lưu Cloud tự động lỗi:", err);
    if (force) showQuickToast("✖ Sao lưu Cloud lỗi: " + (err && err.message ? err.message : err));
    return false;
  } finally {
    setCloudBackupRunning(false);
  }
}
// ==================== LỖI TRÊN CÁC MÁY (clientErrors) ====================
export function flushClientErrors() {
  if (!clientErrQueue.length) return;
  if (!fbDb || !cloudUser || !cloudUser.email || !window.firebase || !window.firebase.database) {
    if (!clientErrFlushTimer) setClientErrFlushTimer(setInterval(() => { try { flushClientErrors(); } catch (e) { swallow(e, "04-late-submits-audit-backup:410"); } }, 60000));
    return;
  }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const items = clientErrQueue.splice(0, clientErrQueue.length);
  items.forEach(it => {
    try {
      fbDb.ref(`stores/${storeId}/clientErrors`).push().set({
        ts: window.firebase.database.ServerValue.TIMESTAMP,
        at: Number(it.at) || 0,
        by: cloudUser.email,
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

// Hẹn giờ 45 giây kiểm tra sao lưu Cloud hằng ngày (gọi từ modules/boot/boot.js).
export function startDailyCloudBackupTimer() {
  setInterval(() => { maybeRunDailyCloudBackup(false); }, 45000);
}
