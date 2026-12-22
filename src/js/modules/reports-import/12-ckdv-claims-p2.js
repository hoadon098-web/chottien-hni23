// @chunk reports
// Phần 2 của 12-ckdv-claims.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-invalidate-merge-split-if-in-range.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { renderApp } from "../render-views/02-render-app.js";
import { cloudUser } from "../state/cloud-sync.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { displayLoginName } from "../undo-auth-admin/02-display-login-name.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { addDayActivityLog } from "../undo-auth-admin/07-add-day-activity-log.js";
import { clearMgrTouchedStaffOverlays } from "./00-clear-mgr-touched-staff-overlays.js";
import { ensureCkClaimsArr, findCkItemById, getCkClaimantsMap } from "./00-reports-core-helpers.js";
import { getCkDvActionTargetMk, renderCkDvDetailModal } from "./12-ckdv-claims.js";

/** @param {number} [dayNum] @param {number} [slot] @param {string} [id] */
export async function managerRemoveCkClaim(dayNum, slot, id) {
  if (blockIfStaffCloudAccount("Bỏ khoản CK DV khỏi nhân viên")) return;
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  ensureCkClaimsArr(d);
  let it = findCkItemById(d, id);
  let amt = it ? Math.round(Number(it.amount) || 0) : 0;
  let name = getDayStaffName(m, dayNum, slot);
  if (!(await uiConfirm(`Bỏ khoản ${fmt(amt)} đ khỏi ${name}?\nÔ CK DV của ${name} sẽ tự trừ ${fmt(amt)} đ.`))) return;
  if (getMonthKey() !== targetMk) return;
  m = ensureMonth(); d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  ensureCkClaimsArr(d);
  if (!d.ckClaims[slot].includes(id)) { renderCkDvDetailModal(); return; }
  it = findCkItemById(d, id);
  amt = it ? Math.round(Number(it.amount) || 0) : 0;
  name = getDayStaffName(m, dayNum, slot);
  pushUndoState(`QL bỏ khoản CK DV ${fmt(amt)}đ khỏi ${name}`, null, dayNum);
  d.ckClaims[slot] = d.ckClaims[slot].filter(x => x !== id);
  if (Array.isArray(d.vals.ck_dv)) d.vals.ck_dv[slot] = Math.max(0, Math.round(Number(d.vals.ck_dv[slot]) || 0) - amt);
  d.splitBM = null; d.splitDV = null;
  const mergeInv = (typeof invalidateMergeSplitIfInRange === "function") ? !!invalidateMergeSplitIfInRange(dayNum) : false;
  const mkNow = getMonthKey();
  clearMgrTouchedStaffOverlays(mkNow, dayNum, [slot]);
  addDayActivityLog(dayNum, `🏦 QL bỏ khoản CK DV ${fmt(amt)}đ khỏi ${name}`);
  saveDB(mergeInv ? [`${mkNow}/day/${dayNum}`, `${mkNow}/meta`] : `${mkNow}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
}
// Quản lý ghi chú & bỏ khoản không ai nhận khỏi Báo cáo CK DV (có thể sửa ghi chú / khôi phục lại)
/**
 * @param {HniDay} d
 * @param {string} id
 * @param {string} note
 * @param {string} byName
 */
export function excludeCkDvItemFromDay(d, id, note, byName) {
  const rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.items)) return { ok: false, error: "no_report" };
  const cleanNote = String(note || "").trim().slice(0, 200);
  if (!cleanNote) return { ok: false, error: "empty_note" };
  const claimsBy = getCkClaimantsMap(d);
  if ((claimsBy[id] || []).length > 0) return { ok: false, error: "claimed" };

  const oldItems = rep.items;
  const oldIdMap = buildCkItemIdMap(oldItems);
  const target = oldItems.find(it => oldIdMap.get(it) === id);
  if (!target) return { ok: false, error: "not_found" };

  const kept = oldItems.filter(it => it !== target);
  const newIdMap = buildCkItemIdMap(kept);
  /** @type {Record<string, any>} */
  const idRemap = {};
  oldItems.forEach(it => {
    if (it === target) return;
    idRemap[oldIdMap.get(it)] = newIdMap.get(it);
  });
  const remappedSlots = [];
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      if (!Array.isArray(d.ckClaims[s]) || !d.ckClaims[s].length) continue;
      const prev = d.ckClaims[s];
      const next = prev
        .filter((cid) => cid !== id)
        .map((cid) => (Object.prototype.hasOwnProperty.call(idRemap, cid) ? idRemap[cid] : cid));
      if (JSON.stringify(next) !== JSON.stringify(prev)) remappedSlots.push(s);
      d.ckClaims[s] = next;
    }
  }

  if (!Array.isArray(rep.excludedItems)) rep.excludedItems = [];
  const exclEntry = {
    date: String(target.date || ""),
    counterAcc: String(target.counterAcc || ""),
    ref: String(target.ref || ""),
    desc: String(target.desc || ""),
    amount: Math.round(Number(target.amount) || 0),
    reason: cleanNote,
    manualExcluded: true,
    excludedBy: String(byName || "Quản lý").trim().slice(0, 60) || "Quản lý",
    excludedAt: (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now())
  };
  rep.excludedItems.push(exclEntry);
  rep.items = kept;
  if (rep.pruned) {
    rep.count = Math.max(0, (Math.trunc(Number(rep.count)) || 0) - 1);
    rep.total = Math.max(0, Math.round(Number(rep.total) || 0) - exclEntry.amount);
  } else {
    rep.count = kept.length;
    rep.total = kept.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  }
  rep.excludedTotal = rep.excludedItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  rep.uploadedAt = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  return { ok: true, item: exclEntry, total: rep.total, count: rep.count, remappedSlots };
}
/** @param {HniDay} d @param {number} exclIdx */
export function restoreExcludedCkDvItemToDay(d, exclIdx) {
  const rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) return { ok: false, error: "no_report" };
  const idx = Number(exclIdx);
  if (!Number.isInteger(idx) || idx < 0 || idx >= rep.excludedItems.length) return { ok: false, error: "not_found" };
  const src = rep.excludedItems[idx];
  if (!src || !src.manualExcluded) return { ok: false, error: "not_manual" };

  if (!Array.isArray(rep.items)) rep.items = [];
  const oldItems = rep.items;
  const oldIdMap = buildCkItemIdMap(oldItems);
  const restored = {
    date: String(src.date || ""),
    counterAcc: String(src.counterAcc || ""),
    ref: String(src.ref || ""),
    desc: String(src.desc || ""),
    amount: Math.round(Number(src.amount) || 0)
  };
  const newItems = [...oldItems, restored];
  const newIdMap = buildCkItemIdMap(newItems);
  /** @type {Record<string, any>} */
  const idRemap = {};
  oldItems.forEach(it => { idRemap[oldIdMap.get(it)] = newIdMap.get(it); });
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      if (!Array.isArray(d.ckClaims[s]) || !d.ckClaims[s].length) continue;
      d.ckClaims[s] = d.ckClaims[s].map((cid) => (Object.prototype.hasOwnProperty.call(idRemap, cid) ? idRemap[cid] : cid));
    }
  }

  rep.excludedItems.splice(idx, 1);
  rep.items = newItems;
  if (rep.pruned) {
    rep.count = Math.max(0, Math.trunc(Number(rep.count)) || 0) + 1;
    rep.total = Math.max(0, Math.round(Number(rep.total) || 0) + restored.amount);
  } else {
    rep.count = newItems.length;
    rep.total = newItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  }
  rep.excludedTotal = rep.excludedItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  rep.uploadedAt = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  return { ok: true, item: restored, total: rep.total, count: rep.count };
}
/** @param {number} [dayNum] @param {string} [id] */
export async function managerExcludeCkItem(dayNum, id) {
  if (blockIfStaffCloudAccount("Loại trừ khoản CK DV khỏi danh sách")) return;
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || !d.ckDvReport) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi loại trừ khoản."); return; }
  let it = findCkItemById(d, id);
  if (!it) return;
  if ((getCkClaimantsMap(d)[id] || []).length) {
    uiAlert("⚠️ Khoản này đang có nhân viên nhận — hãy bấm ✕ gỡ khỏi nhân viên trước rồi mới bỏ khỏi danh sách.");
    return;
  }
  let amt = Math.round(Number(it.amount) || 0);
  const note = await uiPrompt(
    `Bỏ khoản ${fmt(amt)} đ (${it.ref || it.date || ""}) ra khỏi danh sách Báo cáo CK DV?\n` +
    `Khoản này sẽ KHÔNG tính vào Tổng Ghi có CK DV của ngày ${dayNum}.\n\n` +
    `Nhập GHI CHÚ / LÝ DO (bắt buộc — VD: Chuyển nhầm TK, khách chuyển dư...):`,
    ""
  );
  if (note === null || getMonthKey() !== targetMk) return;
  if (!String(note).trim()) {
    uiAlert("⚠️ Vui lòng nhập ghi chú / lý do trước khi bỏ khoản khỏi danh sách!");
    return;
  }
  m = ensureMonth(); d = m.days[dayNum];
  if (!d || !d.ckDvReport) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi loại trừ khoản."); return; }
  it = findCkItemById(d, id);
  if (!it) { renderCkDvDetailModal(); return; }
  if ((getCkClaimantsMap(d)[id] || []).length) {
    uiAlert("⚠️ Khoản này vừa có nhân viên nhận — hãy bấm ✕ gỡ khỏi nhân viên trước rồi mới bỏ khỏi danh sách.");
    renderCkDvDetailModal();
    return;
  }
  amt = Math.round(Number(it.amount) || 0);
  const byName = (typeof cloudUser !== "undefined" && cloudUser && cloudUser.email) ? displayLoginName(cloudUser.email) : "Quản lý";
  pushUndoState(`QL bỏ khoản CK DV ${fmt(amt)}đ (${String(note).trim().slice(0, 40)})`, null, dayNum);
  const res = excludeCkDvItemFromDay(d, id, note, byName);
  if (!res.ok) return;
  if (res.remappedSlots && res.remappedSlots.length && !isStaffCloudAccount()) {
    clearMgrTouchedStaffOverlays(targetMk, dayNum, res.remappedSlots);
  }
  addDayActivityLog(dayNum, `🚫 QL bỏ khoản CK DV ${fmt(amt)}đ (${it.ref || it.date || ""}) — Ghi chú: ${res.item.reason} → BC ${fmt(d.ckDvReport.total)}đ`);
  try { auditLog("Loại trừ khoản CK DV", `Ngày ${dayNum}/${getMonthKey()} • ${fmt(amt)}đ • ${it.ref || it.date || ""} • Lý do: ${res.item.reason}`); } catch (e) { swallow(e, "12-ckdv-claims:365"); }
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
  showQuickToast(`✅ Đã bỏ khoản ${fmt(amt)}đ khỏi danh sách — BC CK DV: ${fmt(d.ckDvReport.total)} đ`);
}
/** @param {number} [dayNum] @param {number} [exclIdx] */
export async function managerEditExcludedCkNote(dayNum, exclIdx) {
  if (blockIfStaffCloudAccount("Sửa ghi chú khoản CK DV đã loại trừ")) return;
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  let rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi sửa ghi chú."); return; }
  let it = rep.excludedItems[exclIdx];
  if (!it || !it.manualExcluded) return;
  const origSig = `${Math.round(Number(it.amount) || 0)}|${it.ref || ""}|${it.date || ""}|${it.desc || ""}`;
  const nextNote = await uiPrompt(`Sửa ghi chú cho khoản đã bỏ (${fmt(it.amount)} đ — ${it.ref || it.date || ""}):`, it.reason || "");
  if (nextNote === null || getMonthKey() !== targetMk) return;
  const cleanNextNote = String(nextNote).trim().slice(0, 200);
  if (!cleanNextNote) { uiAlert("⚠️ Ghi chú không được để trống!"); return; }
  m = ensureMonth(); d = m.days[dayNum];
  rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi sửa ghi chú."); return; }
  /** @param {HniBankTxn} [x] */
  const matchSig = (x) => x && x.manualExcluded && `${Math.round(Number(x.amount) || 0)}|${x.ref || ""}|${x.date || ""}|${x.desc || ""}` === origSig;
  it = matchSig(rep.excludedItems[exclIdx]) ? rep.excludedItems[exclIdx] : rep.excludedItems.find(matchSig);
  if (!it) { renderCkDvDetailModal(); return; }
  if (cleanNextNote === String(it.reason || "").trim()) { showQuickToast("ℹ️ Ghi chú không thay đổi"); return; }
  pushUndoState(`QL sửa ghi chú loại trừ CK DV (Ngày ${dayNum})`, null, dayNum);
  it.reason = cleanNextNote;
  rep.uploadedAt = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  addDayActivityLog(dayNum, `✏️ QL sửa ghi chú khoản CK DV đã bỏ (${fmt(it.amount)}đ): ${it.reason}`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderCkDvDetailModal();
  showQuickToast("✅ Đã cập nhật ghi chú loại trừ");
}
/** @param {number} [dayNum] @param {number} [exclIdx] */
export async function managerRestoreExcludedCkItem(dayNum, exclIdx) {
  if (blockIfStaffCloudAccount("Khôi phục khoản CK DV vào danh sách")) return;
  const modalMk = getCkDvActionTargetMk();
  const targetMk = modalMk || getMonthKey();
  if (modalMk && getMonthKey() !== modalMk) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  let rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi khôi phục khoản."); return; }
  let it = rep.excludedItems[exclIdx];
  if (!it || !it.manualExcluded) return;
  const origSig = `${Math.round(Number(it.amount) || 0)}|${it.ref || ""}|${it.date || ""}|${it.desc || ""}`;
  if (!(await uiConfirm(`Đưa khoản ${fmt(it.amount)} đ (${it.ref || it.date || ""}) QUAY LẠI danh sách Báo cáo CK DV?\nTổng Ghi có CK DV sẽ cộng thêm ${fmt(it.amount)} đ.`))) return;
  if (getMonthKey() !== targetMk) return;
  m = ensureMonth(); d = m.days[dayNum];
  rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi khôi phục khoản."); return; }
  /** @param {HniBankTxn} [x] */
  const matchSig = (x) => x && x.manualExcluded && `${Math.round(Number(x.amount) || 0)}|${x.ref || ""}|${x.date || ""}|${x.desc || ""}` === origSig;
  const realIdx = matchSig(rep.excludedItems[exclIdx]) ? exclIdx : rep.excludedItems.findIndex(matchSig);
  if (realIdx < 0) { renderCkDvDetailModal(); return; }
  pushUndoState(`QL khôi phục khoản CK DV ${fmt(rep.excludedItems[realIdx].amount)}đ (Ngày ${dayNum})`, null, dayNum);
  const res = restoreExcludedCkDvItemToDay(d, realIdx);
  if (!res.ok) return;
  addDayActivityLog(dayNum, `↩ QL đưa lại khoản CK DV ${fmt(res.item.amount)}đ (${res.item.ref || res.item.date || ""}) vào danh sách → BC ${fmt(d.ckDvReport.total)}đ`);
  try { auditLog("Khôi phục khoản CK DV", `Ngày ${dayNum}/${getMonthKey()} • ${fmt(res.item.amount)}đ • ${res.item.ref || res.item.date || ""}`); } catch (e) { swallow(e, "12-ckdv-claims:430"); }
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
  showQuickToast(`✅ Đã đưa lại khoản ${fmt(res.item.amount)}đ vào danh sách — BC CK DV: ${fmt(d.ckDvReport.total)} đ`);
}
