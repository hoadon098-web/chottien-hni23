import { CLOUD_BACKUP_KEEP, LATE_SUBMIT_SENT_KEY, LATE_SUB_DONE_KEEP_MS } from "../pure/app-keys.js";
import { DENOMS } from "../pure/app-constants.js";
import { auditLogCachedRows, clientErrFlushTimer, cloudBackupDoneDay, cloudBackupRunning, lateSubDoneKeys, lateSubDoneLoaded, lateSubDoneRef, lateSubItems, lateSubRef, lateSubmitBusy, lateSubmitSent, managerPreviewStaffMode, setAuditLogCachedRows, setClientErrFlushTimer, setCloudBackupDoneDay, setCloudBackupRunning, setLateSubDoneKeys, setLateSubDoneLoaded, setLateSubDoneRef, setLateSubItems, setLateSubRef, setLateSubmitBusy } from "../state/undo-auth-admin.js";
import { blockIfNotRegion, getStaffWriterSlots, isAuthenticatedCloudManager, isRealStaffAccount, isStaffCloudAccount } from "./06-staff-code-unlock.js";
import { blockIfStaffCloudAccount } from "./07-act-as-staff.js";
import { buildDayWithSingleSlotSlice, extractDayForCloud, extractStaffSlotSlice, isSameStaffSlotOwnedFields, normalizeStaffSlotOwnedFields } from "../pure/sync-core.js";
import { buildFullSnapshot, downloadBlobFile } from "../print-export-storage/07-folder-sync-portable.js";
import { cleanIdStr, isValidDayKey, isValidMonthKey } from "../pure/data-sanitize.js";
import { clientErrQueue, cloudPendingDirtyKeys, db } from "../state/core.js";
import { cloudLastSyncedMap, cloudPushInFlight, cloudUser, fbDb } from "../state/cloud-sync.js";
import { displayLoginName, getCloudRole } from "./02-roles-login-session.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { fmt } from "../pure/format-vn.js";
import { fmtBytesVN, processJsonFileObject } from "../print-export-storage/04-month-backup-storage.js";
import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getCloudStoreId, getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { pullAllCloudToLocal } from "../cloud-sync/10-pull-auth.js";
import { sha256Hex } from "../pure/password-hash.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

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
    localStorage.setItem(LATE_SUBMIT_SENT_KEY, JSON.stringify(Array.from(lateSubmitSent)));
  } catch {}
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
  try { Object.defineProperty(it, "__ck", { value: ck, enumerable: false, configurable: true }); } catch {}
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
    try { showQuickToast(`⚠️ Ngày ${dk}: số bị từ chối quá lớn để gửi cho Quản lý — hãy báo Quản lý, bản trên máy đã cất vào ⛑️ Sao lưu xung đột`); } catch {}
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
      try { localStorage.setItem(LATE_SUBMIT_SENT_KEY, JSON.stringify(Array.from(lateSubmitSent))); } catch {}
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
  for (let s = 0; s <= 8; s++) {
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
    } catch { continue; }
    if (!keepNode) {
      if (res && res.committed) removed++;
      continue;
    }
    // Chép sang lateSubmits (khóa cố định theo ô + mốc giờ: 2 máy QL cùng khóa cũng chỉ tạo 1 mục).
    const nodeTs = Math.round(Number(keepNode.updatedAt) || 0);
    const lateKey = `lock_${mk}_${dk}_${s}_${nodeTs}`;
    let saved = false;
    try {
      let slice = {};
      try { slice = JSON.parse(keepNode.payload) || {}; } catch {}
      const dayPayload = JSON.stringify(extractDayForCloud(buildDayWithSingleSlotSlice(s, slice)));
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
      // Máy QL khác đã chép trước (mục đã tồn tại) thì coi như đã lưu.
      try { saved = !!(await fbDb.ref(`stores/${storeId}/lateSubmits/${lateKey}`).once("value")).val(); } catch {}
    }
    if (!saved) continue; // Không chép được: giữ nguyên dayStaff, không xóa.
    rescued++;
    try {
      await fbDb.ref(`${dayPath}/${ks}`).transaction(cur => {
        if (!cur) return null;
        if (Number(cur.updatedAt) === Number(keepNode.updatedAt) && cur.payload === keepNode.payload) return null;
        return;
      });
    } catch {}
    try { auditLog("Số NV gửi đúng lúc khóa sổ", `Ngày ${dk}/${mk} • STT ${s + 1}`); } catch {}
  }
  if (rescued) {
    try { showQuickToast(`📨 Ngày ${dk}: có ${rescued} ô NV gửi đúng lúc khóa sổ — đã chuyển vào "Số gửi sau khóa sổ" để bạn xem lại`); } catch {}
  }
  return { removed, rescued };
}
export function stopLateSubmitWatcher() {
  try { if (lateSubRef) lateSubRef.off(); } catch {}
  try { if (lateSubDoneRef) lateSubDoneRef.off(); } catch {}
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
    try { fbDb.ref(`stores/${storeId}/lateSubmits/${k}`).remove().catch(() => {}); } catch {}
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
    } catch {}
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
    el.onclick = openLateSubmitModal;
    document.body.appendChild(el);
  }
  el.textContent = `📨 ${n} số gửi sau khóa sổ`;
  if (document.getElementById("lateSubmitModal")?.classList.contains("open")) openLateSubmitModal();
}
export function lateSubmitSummary(it) {
  try {
    const d = extractDayForCloud(JSON.parse(it.payload));
    const slots = String(it.slots || "").split(",").filter(Boolean).map(x => Number(x) - 1);
    const list = slots.length ? slots : Array.from({ length: 9 }, (_, s) => s).filter(s => (d.staffDenoms[s] || []).some(x => x > 0));
    const parts = list.map(s => {
      const nop = (d.staffDenoms[s] || []).reduce((a, c, k) => a + c * DENOMS[k], 0);
      const cf = d.staffConfirms && d.staffConfirms[s] ? " • đã bấm Xác nhận chốt" : "";
      return `STT ${s + 1}: kê nộp ${fmt(nop)} đ${cf}`;
    });
    return parts.join(" | ") || "(không có số kê tiền)";
  } catch { return "(không đọc được nội dung)"; }
}
export function openLateSubmitModal() {
  if (blockIfStaffCloudAccount("Xem số NV gửi sau khi khóa sổ")) return;
  const keys = visibleLateSubmitKeys().sort();
  const rows = keys.map(k => {
    const it = lateSubItems[k] || {};
    return `<tr><td style="white-space:nowrap;">${escXml(it.ts ? new Date(Number(it.ts)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")}</td>
      <td style="word-break:break-word;">${escXml(displayLoginName(it.by || ""))}</td>
      <td style="white-space:normal; word-break:break-word; line-height:1.45;"><strong>Ngày ${escXml(String(it.dk || ""))}/${escXml(String(it.mk || "").slice(5))}</strong><div style="font-size:12.5px; margin-top:2px;">${escXml(lateSubmitSummary(it))}</div><div class="cfg-muted" style="font-size:12px; margin-top:2px;">${escXml(it.reason || "")}</div></td>
      <td style="text-align:right; white-space:nowrap;"><div style="display:inline-flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;"><button type="button" class="btn-white btn-sm" style="min-height:30px; font-size:12.5px;" data-k="${escXml(cleanIdStr(k))}" data-act-click="downloadLateSubmit(this.dataset.k)">⬇ Tải</button>
      <button type="button" class="btn-green btn-sm" style="min-height:30px; font-size:12.5px;" data-k="${escXml(cleanIdStr(k))}" data-act-click="resolveLateSubmit(this.dataset.k)">✓ Đã xử lý</button></div></td></tr>`;
  }).join("");
  const bulkBar = keys.length >= 2
    ? `<div style="display:flex; justify-content:flex-end; margin-bottom:8px;"><button type="button" class="btn-green btn-sm" style="min-height:32px; font-size:12.5px;" data-act-click="resolveAllLateSubmits()">✓ Đã xử lý tất cả (${keys.length})</button></div>`
    : "";
  openV751Modal("lateSubmitModal", "📨 Số NV gửi sau khi khóa sổ / bị Cloud từ chối", `<div class="cfg-muted" style="font-size:13px; margin-bottom:8px;">Các số này KHÔNG vào bảng chính vì ngày đã khóa sổ. Xem số NV kê, nếu đúng thì mở khóa ngày và nhập lại (hoặc nhờ NV gửi lại). Bấm "Đã xử lý" để xóa khỏi danh sách.</div>
    ${bulkBar}${keys.length ? `<div style="overflow:auto;"><table class="rr-table"><thead><tr><th>Lúc</th><th>Tài khoản</th><th>Nội dung</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="cfg-muted">Không còn mục nào.</div>`}`, 820);
}
export function downloadLateSubmit(k) {
  if (blockIfStaffCloudAccount("Tải số NV gửi sau khóa sổ")) return;
  const it = lateSubItems[k];
  if (!it) return;
  let pretty = it.payload;
  try { pretty = JSON.stringify({ tu: it.by, luc: it.ts, thang: it.mk, ngay: it.dk, lyDo: it.reason, duLieuNgay: JSON.parse(it.payload) }, null, 2); } catch {}
  downloadBlobFile(pretty, `So_gui_sau_khoa_so_${it.mk}_ngay${it.dk}_${displayLoginName(it.by || "").replace(/[^a-z0-9._-]/gi, "_")}.json`, "application/json;charset=utf-8");
}
// "Đã xử lý" = ghi chữ ký nội dung lên Cloud (lateSubmitsDone) + xóa mục — 1 lệnh ghi nguyên tử,
// mọi máy QL / Admin cùng cập nhật; NV gửi lại đúng số đó sẽ không hiện lại.
export async function markLateSubmitsDoneOnCloud(keys) {
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const ts = window.firebase && window.firebase.database ? window.firebase.database.ServerValue.TIMESTAMP : Date.now();
  const up = {};
  keys.forEach(k => {
    const it = lateSubItems[k] || {};
    const ck = lateSubmitItemContentKey(it);
    const mark = { ts, by: String(cloudUser && cloudUser.email || "").slice(0, 120) };
    if (ck) up[`lateSubmitsDone/${ck}`] = mark;
    up[`lateSubmitsDone/${k}`] = mark;
    up[`lateSubmits/${k}`] = null;
  });
  await fbDb.ref(`stores/${storeId}`).update(up);
  keys.forEach(k => {
    lateSubDoneKeys.add(k);
    const ck = lateSubmitItemContentKey(lateSubItems[k]);
    if (ck) lateSubDoneKeys.add(ck);
  });
}
export async function resolveLateSubmit(k) {
  if (blockIfStaffCloudAccount("Xử lý số gửi sau khóa sổ")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (lateSubmitBusy || !k) return;
  if (!(await uiConfirm("Đánh dấu ĐÃ XỬ LÝ và xóa mục này khỏi danh sách?"))) return;
  setLateSubmitBusy(true);
  try {
    const it = lateSubItems[k] || {};
    await markLateSubmitsDoneOnCloud([k]);
    delete lateSubItems[k];
    renderLateSubmitChip();
    try { auditLog("Xử lý số gửi sau khóa sổ", `${displayLoginName(it.by || "")} • Ngày ${it.dk}/${it.mk}`); } catch {}
  } catch (err) {
    uiAlert("✖ Không xóa được: " + (err && err.message ? err.message : err));
  } finally {
    setLateSubmitBusy(false);
  }
}
export async function resolveAllLateSubmits() {
  if (blockIfStaffCloudAccount("Xử lý số gửi sau khóa sổ")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (lateSubmitBusy) return;
  const keys = visibleLateSubmitKeys().filter(Boolean);
  if (!keys.length) return;
  if (!(await uiConfirm(`Đánh dấu ĐÃ XỬ LÝ và xóa toàn bộ ${keys.length} mục khỏi danh sách?`))) return;
  setLateSubmitBusy(true);
  try {
    await markLateSubmitsDoneOnCloud(keys);
    keys.forEach(k => delete lateSubItems[k]);
    renderLateSubmitChip();
    try { auditLog("Xử lý tất cả số gửi sau khóa sổ", `${keys.length} mục`); } catch {}
    showQuickToast(`✅ Đã xử lý ${keys.length} mục gửi sau khóa sổ`);
  } catch (err) {
    uiAlert("✖ Không xóa được: " + (err && err.message ? err.message : err));
  } finally {
    setLateSubmitBusy(false);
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

export function normalizeAuditSearchText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .trim();
}

export function isAuditWarnRow(v) {
  const act = String((v && v.action) || "");
  return /^⚠/.test(act) || /cảnh báo|tạm khóa|thu quyền|từ chối|ngoài phạm vi|xóa/i.test(act);
}

export function auditRowLocalDateKey(v) {
  const ts = Number(v && v.ts);
  if (!(ts > 0)) return "";
  return localDateKey(new Date(ts));
}

export function getFilteredAuditLogRows() {
  const q = normalizeAuditSearchText(document.getElementById("auditSearchInput")?.value || "");
  const usr = String(document.getElementById("auditUserSelect")?.value || "");
  const timeRange = String(document.getElementById("auditTimeSelect")?.value || "");
  const dateExact = String(document.getElementById("auditDateInput")?.value || "").trim();
  const warnOnly = !!document.getElementById("auditWarnOnly")?.checked;
  const nowMs = Date.now();
  const todayKey = localDateKey(new Date(nowMs));
  const cutoffMs = timeRange === "7d" ? (nowMs - 7 * 86400000)
    : (timeRange === "30d" ? (nowMs - 30 * 86400000) : 0);

  return (auditLogCachedRows || []).filter(v => {
    if (!v || typeof v !== "object") return false;
    if (warnOnly && !isAuditWarnRow(v)) return false;
    const uname = displayLoginName(v.by || "");
    if (usr && uname !== usr) return false;
    if (dateExact && auditRowLocalDateKey(v) !== dateExact) return false;
    if (timeRange === "today" && auditRowLocalDateKey(v) !== todayKey) return false;
    if (cutoffMs > 0 && !(Number(v.ts) >= cutoffMs)) return false;
    if (q) {
      const hay = normalizeAuditSearchText(`${uname} ${v.role || ""} ${v.action || ""} ${v.detail || ""}`);
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function renderAuditLogTable() {
  const wrap = document.getElementById("auditLogTableWrap");
  const cntEl = document.getElementById("auditFilterCount");
  if (!wrap) return;
  const total = auditLogCachedRows.length;
  const filtered = getFilteredAuditLogRows();
  if (cntEl) cntEl.textContent = `Hiển thị ${filtered.length} / ${total} dòng`;
  const roleLbl = r => r === "region" ? "Admin" : (r === "manager" ? "Quản lý" : (r === "staff" ? "Nhân viên" : r));
  if (!total) {
    setHtml(wrap, `<div class="cfg-muted">Chưa có thao tác nào được ghi.</div>`);
    return;
  }
  if (!filtered.length) {
    setHtml(wrap, `<div class="cfg-muted" style="padding:12px 0;">Không có dòng nhật ký nào khớp bộ lọc hiện tại.</div>`);
    return;
  }
  setHtml(wrap, `<div style="overflow:auto; max-height:58vh;"><table class="rr-table"><thead><tr><th>Thời gian</th><th>Tài khoản</th><th>Thao tác</th><th>Chi tiết</th></tr></thead><tbody>${filtered.map(v => {
    const warn = isAuditWarnRow(v);
    return `<tr${warn ? ' style="background:#fef2f2;"' : ""}><td style="white-space:nowrap;">${escXml(v.ts ? new Date(Number(v.ts)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")}</td><td>${escXml(displayLoginName(v.by))}<div class="cfg-muted" style="font-size:12px;">${escXml(roleLbl(v.role || ""))}</div></td><td><strong>${escXml(v.action || "")}</strong></td><td style="white-space:normal; word-break:break-word;">${escXml(v.detail || "")}</td></tr>`;
  }).join("")}</tbody></table></div>`);
}

export function resetAuditLogFilters() {
  const s = document.getElementById("auditSearchInput"); if (s) s.value = "";
  const u = document.getElementById("auditUserSelect"); if (u) u.value = "";
  const t = document.getElementById("auditTimeSelect"); if (t) t.value = "";
  const d = document.getElementById("auditDateInput"); if (d) d.value = "";
  const w = document.getElementById("auditWarnOnly"); if (w) w.checked = false;
  renderAuditLogTable();
}

export function exportFilteredAuditLogCsv() {
  const filtered = getFilteredAuditLogRows();
  if (!filtered.length) { showQuickToast("⚠️ Không có dòng nào để xuất CSV"); return; }
  const csvEsc = (val) => '"' + String(val === undefined || val === null ? "" : val).replace(/"/g, '""') + '"';
  const lines = [["Thoi gian", "Tai khoan", "Quyen", "Thao tac", "Chi tiet"].map(csvEsc).join(",")];
  filtered.forEach(v => {
    const tsStr = v.ts ? new Date(Number(v.ts)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "";
    lines.push([tsStr, displayLoginName(v.by || ""), v.role || "", v.action || "", v.detail || ""].map(csvEsc).join(","));
  });
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `Nhat_Ky_Thao_Tac_HNI23_${localDateKey()}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
  showQuickToast(`✅ Đã xuất ${filtered.length} dòng nhật ký (.csv)`);
}

export async function openCloudAuditLog() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (isRealStaffAccount()) { blockIfStaffCloudAccount("Xem nhật ký thao tác"); return; }
  const bd = openV751Modal("auditLogModal", "📜 Nhật ký thao tác (tối đa 500 dòng gần nhất)", `<div class="cfg-muted">⏳ Đang tải...</div>`, 860);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const snap = await fbDb.ref(`stores/${storeId}/audit`).orderByKey().limitToLast(500).once("value");
    const rows = [];
    snap.forEach(ch => { const v = ch.val() || {}; rows.push(v); });
    rows.reverse();
    setAuditLogCachedRows(rows);
    const users = Array.from(new Set(rows.map(r => displayLoginName(r && r.by || "")).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const barHtml = `
      <div class="audit-filter-bar">
        <input type="text" id="auditSearchInput" placeholder="🔍 Tìm thao tác, chi tiết, tài khoản..." data-act-input="renderAuditLogTable()">
        <select id="auditUserSelect" data-act-change="renderAuditLogTable()" title="Lọc theo tài khoản">
          <option value="">Tất cả tài khoản</option>
          ${users.map(u => `<option value="${escXml(u)}">${escXml(u)}</option>`).join("")}
        </select>
        <select id="auditTimeSelect" data-act-change="renderAuditLogTable()" title="Lọc nhanh khoảng thời gian">
          <option value="">Tất cả thời gian</option>
          <option value="today">Hôm nay</option>
          <option value="7d">7 ngày gần đây</option>
          <option value="30d">30 ngày gần đây</option>
        </select>
        <input type="date" id="auditDateInput" data-act-change="renderAuditLogTable()" title="Lọc đúng 1 ngày">
        <label class="audit-filter-warn-lbl"><input type="checkbox" id="auditWarnOnly" data-act-change="renderAuditLogTable()"> ⚠️ Chỉ cảnh báo</label>
        <button type="button" class="btn-white btn-sm" data-act-click="resetAuditLogFilters()">✕ Xóa lọc</button>
      </div>
      <div class="audit-filter-meta">
        <span id="auditFilterCount"></span>
        <button type="button" class="btn-white btn-sm" data-act-click="exportFilteredAuditLogCsv()">⬇ Xuất CSV</button>
      </div>
      <div id="auditLogTableWrap"></div>`;
    setHtml(bd.querySelector(".v751-body"), barHtml);
    renderAuditLogTable();
  } catch (err) {
    setHtml(bd.querySelector(".v751-body"), `<div style="color:#b91c1c;">✖ Không đọc được nhật ký: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã dán Rules mới nhất lên Firebase chưa (Admin: Cài đặt → Phân quyền → 📋 Copy Rules Firebase).</div>`);
  }
}

// ==================== SAO LƯU CLOUD TỰ ĐỘNG MỖI NGÀY (giữ 7 bản) ====================
export function localDateKey(d) {
  const x = d || new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
// chữ ký nội dung bản sao lưu — ngày không đổi số liệu thì không ghi thêm 1 bản ~MB y hệt vào Firebase.
export async function backupPayloadSig(str) {
  try {
    if (typeof crypto !== "undefined" && crypto.subtle && typeof TextEncoder !== "undefined") {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
      return "s256:" + Array.from(new Uint8Array(buf).slice(0, 16)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {}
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
      } catch {}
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
        try { await fbDb.ref(`stores/${storeId}`).update({ [`backups/${k}`]: null, [`backupIndex/${k}`]: null }); } catch {}
      }
    } catch {}
    return true;
  } catch (err) {
    console.warn("Sao lưu Cloud tự động lỗi:", err);
    if (force) showQuickToast("✖ Sao lưu Cloud lỗi: " + (err && err.message ? err.message : err));
    return false;
  } finally {
    setCloudBackupRunning(false);
  }
}
export async function triggerManualCloudBackupNow(btn) {
  if (blockIfNotRegion("Sao lưu Cloud ngay bây giờ")) return;
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const ok = await maybeRunDailyCloudBackup(true);
    if (ok) showQuickToast("✅ Đã tạo bản sao lưu Cloud hôm nay!");
    await openCloudBackupList();
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

export async function openCloudBackupList() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (blockIfNotRegion("Xem & khôi phục bản sao lưu Cloud")) return;
  const bd = openV751Modal("cloudBackupModal", "🗂 Sao lưu Cloud tự động (7 ngày gần nhất)", `<div class="cfg-muted">⏳ Đang tải...</div>`, 640);
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const idx = (await fbDb.ref(`stores/${storeId}/backupIndex`).once("value")).val() || {};
    const keys = Object.keys(idx).sort().reverse();
    const rows = keys.map(k => {
      const v = idx[k] || {};
      return `<tr><td><strong>${escXml(k.split("-").reverse().join("/"))}</strong><div class="cfg-muted" style="font-size:12px;">${escXml(v.createdAt ? new Date(Number(v.createdAt)).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")} • ${escXml(displayLoginName(v.by || ""))}</div></td>
        <td style="font-size:12.5px;">${escXml(String(v.months || "").split(",").map(x => x.slice(5) + "/" + x.slice(0, 4)).join(", "))}<div class="cfg-muted" style="font-size:12px;">${escXml(fmtBytesVN(Number(v.size) || 0))}</div></td>
        <td style="text-align:right;"><button type="button" class="btn-amber btn-sm" data-bk="${escXml(cleanIdStr(k, 20))}" data-act-click="restoreCloudBackup(this.dataset.bk, this)">↩ Khôi phục</button></td></tr>`;
    }).join("");
    setHtml(bd.querySelector(".v751-body"), `<div class="cfg-muted" style="font-size:13px; margin-bottom:8px;">Mỗi ngày, máy Quản lý / Admin đầu tiên mở web sẽ tự lưu 1 bản toàn bộ số liệu lên Cloud. Giữ 7 bản gần nhất. Chỉ Admin khôi phục được.</div>
      ${keys.length ? `<div style="overflow:auto;"><table class="rr-table"><thead><tr><th>Ngày</th><th>Các tháng</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="cfg-muted">Chưa có bản sao lưu nào.</div>`}
      <div class="cfg-btn-row" style="margin-top:8px;"><button type="button" class="btn-white btn-sm" data-act-click="triggerManualCloudBackupNow(this)">💾 Sao lưu ngay bây giờ</button></div>`);
  } catch (err) {
    setHtml(bd.querySelector(".v751-body"), `<div style="color:#b91c1c;">✖ Không đọc được danh sách sao lưu: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã dán Rules mới nhất lên Firebase chưa (Admin: Cài đặt → Phân quyền → 📋 Copy Rules Firebase).</div>`);
  }
}
export async function restoreCloudBackup(key, btn) {
  if (blockIfNotRegion("Khôi phục bản sao lưu Cloud")) return;
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  const k = cleanIdStr(key, 20);
  if (!k) return;
  if (btn && btn.disabled) return;
  if (btn) btn.disabled = true;
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const v = (await fbDb.ref(`stores/${storeId}/backups/${k}`).once("value")).val();
    if (!v || typeof v.payload !== "string") { uiAlert("Không tìm thấy bản sao lưu " + k); return; }
    if (typeof processJsonFileObject !== "function") { uiAlert("Chức năng nhập JSON chưa sẵn sàng."); return; }
    const m = document.getElementById("cloudBackupModal"); if (m) m.classList.remove("open");
    processJsonFileObject(new File([v.payload], `Sao_Luu_Cloud_HNI23_${k}.json`, { type: "application/json" }));
  } catch (err) {
    uiAlert("✖ Không tải được bản sao lưu: " + (err && err.message ? err.message : err));
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

// ==================== LỖI TRÊN CÁC MÁY (clientErrors) ====================
export function flushClientErrors() {
  if (!clientErrQueue.length) return;
  if (!fbDb || !cloudUser || !cloudUser.email || !window.firebase || !window.firebase.database) {
    if (!clientErrFlushTimer) setClientErrFlushTimer(setInterval(() => { try { flushClientErrors(); } catch {} }, 60000));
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
    } catch {}
  });
  if (clientErrFlushTimer) { clearInterval(clientErrFlushTimer); setClientErrFlushTimer(null); }
}
export function groupClientErrors(rows) {
  const map = new Map();
  (rows || []).forEach(r => {
    if (!r || !r.msg) return;
    const k = `${r.msg}|${r.where || ""}`;
    const g = map.get(k) || { msg: r.msg, where: r.where || "", stack: r.stack || "", count: 0, last: 0, users: new Set(), vers: new Set() };
    g.count++;
    g.last = Math.max(g.last, Number(r.ts) || Number(r.at) || 0);
    if (r.by) g.users.add(displayLoginName(r.by));
    if (r.ver) g.vers.add(r.ver);
    if (!g.stack && r.stack) g.stack = r.stack;
    map.set(k, g);
  });
  return Array.from(map.values()).sort((a, b) => b.last - a.last);
}
export async function openClientErrorLog() {
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Cloud trước."); return; }
  if (isRealStaffAccount()) { blockIfStaffCloudAccount("Xem lỗi trên các máy"); return; }
  const bd = openV751Modal("clientErrorModal", "🐞 Lỗi trên các máy (300 lần gần nhất)", `<div class="cfg-muted">⏳ Đang tải...</div>`, 860);
  const body = bd.querySelector(".v751-body");
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const snap = await fbDb.ref(`stores/${storeId}/clientErrors`).orderByKey().limitToLast(300).once("value");
    const rows = [];
    snap.forEach(ch => { rows.push(ch.val() || {}); });
    const groups = groupClientErrors(rows);
    if (!groups.length) {
      setHtml(body, `<div class="cfg-muted">✅ Chưa có lỗi nào được ghi nhận trên các máy.</div>`);
      return;
    }
    setHtml(body, `
      <div class="cfg-muted" style="margin-bottom:8px;">Lỗi chương trình tự ghi lại từ máy NV / Quản lý (gộp các lỗi giống nhau). Gửi ảnh màn hình mục này cho người phát triển để sửa nhanh.</div>
      <div style="overflow:auto; max-height:58vh;"><table class="rr-table"><thead><tr><th>Lần cuối</th><th>Số lần</th><th>Lỗi</th><th>Máy / bản</th></tr></thead><tbody>${
        groups.map(g => `<tr><td style="white-space:nowrap;">${escXml(g.last ? new Date(g.last).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "")}</td>
          <td class="center"><strong>${g.count}</strong></td>
          <td style="white-space:normal; word-break:break-word;"><strong>${escXml(g.msg)}</strong>${g.where ? `<div class="cfg-muted" style="font-size:12px;">${escXml(g.where)}</div>` : ""}${g.stack ? `<details><summary style="font-size:12px;">Chi tiết</summary><pre style="white-space:pre-wrap; font-size:11px;">${escXml(g.stack)}</pre></details>` : ""}</td>
          <td style="white-space:normal; font-size:12px;">${escXml(Array.from(g.users).join(", "))}<div class="cfg-muted">${escXml(Array.from(g.vers).join(", "))}</div></td></tr>`).join("")
      }</tbody></table></div>
      <div style="margin-top:10px; display:flex; justify-content:flex-end;"><button type="button" class="btn-white btn-sm" style="border:1px solid #fca5a5; color:#b91c1c;" data-act-click="clearClientErrorLog()">🗑 Xóa hết (đã xử lý)</button></div>`);
  } catch (err) {
    setHtml(body, `<div style="color:#b91c1c;">✖ Không đọc được danh sách lỗi: ${escXml(err && err.message ? err.message : String(err))}<br/>Kiểm tra đã đưa Rules mới nhất lên Firebase chưa.</div>`);
  }
}
export async function clearClientErrorLog() {
  if (!fbDb || !cloudUser || isRealStaffAccount()) return;
  if (!(await uiConfirm("Xóa toàn bộ danh sách lỗi trên các máy (đánh dấu đã xử lý)?"))) return;
  try {
    const storeId = getCloudStoreId(getSavedCloudConfig());
    const snap = await fbDb.ref(`stores/${storeId}/clientErrors`).once("value");
    const up = {};
    snap.forEach(ch => { up[ch.key] = null; });
    if (Object.keys(up).length) await fbDb.ref(`stores/${storeId}/clientErrors`).update(up);
    try { auditLog("Xóa danh sách lỗi trên các máy", `${Object.keys(up).length} mục`); } catch {}
    openClientErrorLog();
  } catch (err) {
    uiAlert("Không xóa được: " + (err && err.message ? err.message : String(err)));
  }
}

// Hẹn giờ 45 giây kiểm tra sao lưu Cloud hằng ngày (gọi từ modules/boot/boot.js).
export function startDailyCloudBackupTimer() {
  setInterval(() => { maybeRunDailyCloudBackup(false); }, 45000);
}
