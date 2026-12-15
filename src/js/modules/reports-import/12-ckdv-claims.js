import { activeCkDvDetailDay } from "../state/reports-import.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog, blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { displayLoginName } from "../undo-auth-admin/02-roles-login-session.js";
import { getActiveStaffSelfEditIdx, getStaffEditBlockReason, isStaffCloudAccount, openStaffErpUnlockModal } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { hasStaffDayData, renderApp } from "../render-views/02-render-views.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { clearMgrTouchedStaffOverlays } from "./01-upload-parse-files.js";
import { cloudUser } from "../state/cloud-sync.js";
import { compileSearchTokens } from "./10-month-search-card-detail.js";
import { currentMonth, currentYear } from "../state/core.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { isConfiguredSlot, isCrmDepositAcc, stripAccentsVN } from "../pure/report-text.js";
import { sanitizeCkClaimList } from "../pure/data-sanitize.js";
import { appendHtml, setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";

// ==================== NV TÍCH CHỌN KHOẢN CK DV CỦA MÌNH ====================
export function ckItemBaseId(it) {
  const str = `${it.date || ""}|${it.counterAcc || ""}|${it.ref || ""}|${Math.round(Number(it.amount) || 0)}|${it.desc || ""}`;
  let h1 = 0x811c9dc5, h2 = 5381;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = ((h2 * 33) ^ c) >>> 0; }
  return (h1.toString(36) + h2.toString(36)).slice(0, 14);
}
// Khóa nhận diện CÙNG MỘT giao dịch ngân hàng. Có Mã bút toán (FT.../TT...) thì dùng Mã bút toán + số tiền
// (cùng mã = cùng giao dịch, dù cột TK đối ứng ghi tên người nộp hay số TK, ngày giờ khác định dạng...).
// Không có mã bút toán thì giữ cách cũ (so toàn bộ ngày + TK đối ứng + mô tả + số tiền).
export function ckItemTxKey(it) {
  const ref = String((it && it.ref) || "").trim().toUpperCase().replace(/\s+/g, "");
  const amt = Math.round(Number(it && it.amount) || 0);
  if (ref.length >= 6) return `R|${ref}|${amt}`;
  return `B|${ckItemBaseId(it || {})}`;
}
export function ckUniqByRef(arr) {
  const seen = new Set();
  return (arr || []).filter(it => { const k = ckItemTxKey(it); if (!k.startsWith("R|")) return true; if (seen.has(k)) return false; seen.add(k); return true; });
}
export function countCkDvTxDuplicates(items) {
  const seen = new Set(); let n = 0;
  (items || []).forEach(it => { const k = ckItemTxKey(it); if (!k.startsWith("R|")) return; if (seen.has(k)) n++; else seen.add(k); });
  return n;
}
// Gỡ khoản trùng mã giao dịch trong báo cáo CK DV đã lưu. Giữ dòng nạp trước; khoản NV đã chọn ở dòng trùng
// được chuyển sang dòng giữ lại; nếu 1 NV đã chọn cả 2 dòng thì ô CK DV của NV đó tự trừ đi phần thừa.
export function dedupeCkDvReportItems(d) {
  const res = { removed: 0, removedAmt: 0, claimFix: 0, changedSlots: [] };
  const rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.items)) return res;
  const oldItems = rep.items;
  const oldIdMap = buildCkItemIdMap(oldItems);
  const keeperByKey = {}; const kept = []; const twinOf = new Map();
  oldItems.forEach(it => {
    const k = ckItemTxKey(it);
    if (k.startsWith("R|") && keeperByKey[k]) { twinOf.set(it, keeperByKey[k]); res.removed++; res.removedAmt += Math.round(Number(it.amount) || 0); }
    else { if (k.startsWith("R|")) keeperByKey[k] = it; kept.push(it); }
  });
  if (Array.isArray(rep.excludedItems)) {
    const ex2 = ckUniqByRef(rep.excludedItems);
    if (ex2.length !== rep.excludedItems.length) { res.removed += rep.excludedItems.length - ex2.length; rep.excludedItems = ex2; rep.excludedTotal = ex2.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0); }
  }
  if (kept.length === oldItems.length) return res;
  const newIdMap = buildCkItemIdMap(kept);
  const idRemap = {}; const amtById = {};
  oldItems.forEach(it => { const keeper = twinOf.get(it) || it; idRemap[oldIdMap.get(it)] = newIdMap.get(keeper); });
  kept.forEach(it => { amtById[newIdMap.get(it)] = Math.round(Number(it.amount) || 0); });
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      const arr = d.ckClaims[s];
      if (!Array.isArray(arr) || !arr.length) continue;
      const out = []; let dropAmt = 0;
      arr.forEach(id => {
        const nid = Object.prototype.hasOwnProperty.call(idRemap, id) ? idRemap[id] : id;
        if (out.includes(nid)) { dropAmt += amtById[nid] || 0; res.claimFix++; }
        else out.push(nid);
      });
      d.ckClaims[s] = out;
      if (dropAmt && d.vals && Array.isArray(d.vals.ck_dv)) {
        d.vals.ck_dv[s] = Math.max(0, Math.round(Number(d.vals.ck_dv[s]) || 0) - dropAmt);
        res.changedSlots.push(s);
      }
    }
  }
  rep.items = kept;
  rep.count = kept.length;
  rep.total = kept.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  return res;
}
export async function managerDedupeCkDv(dayNum) {
  if (blockIfStaffCloudAccount("Gỡ khoản CK DV trùng mã giao dịch")) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || !d.ckDvReport) return;
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  const n = countCkDvTxDuplicates(d.ckDvReport.items);
  if (!n) { showQuickToast("✅ Báo cáo CK DV không có khoản trùng mã giao dịch"); return; }
  if (!(await uiConfirm(`Gỡ ${n} dòng trùng mã giao dịch (bút toán) trong Báo cáo CK DV ngày ${dayNum}?\n\nMỗi mã bút toán chỉ giữ 1 dòng. Khoản NV đã chọn ở dòng trùng sẽ chuyển sang dòng giữ lại.`))) return;
  m = ensureMonth(); d = m.days[dayNum];
  if (!d || !d.ckDvReport) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  const nNow = countCkDvTxDuplicates(d.ckDvReport.items);
  if (!nNow) { renderCkDvDetailModal(); showQuickToast("✅ Báo cáo CK DV không có khoản trùng mã giao dịch"); return; }
  pushUndoState(`Gỡ ${nNow} khoản CK DV trùng mã (Ngày ${dayNum})`, null, dayNum);
  const r = dedupeCkDvReportItems(d);
  d.splitBM = null; d.splitDV = null;
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  if (r.changedSlots && r.changedSlots.length) clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, r.changedSlots);
  addDayActivityLog(dayNum, `🏦 Gỡ ${r.removed} khoản CK DV trùng mã giao dịch (−${fmt(r.removedAmt)}đ) → BC ${fmt(d.ckDvReport.total)}đ`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
  showQuickToast(`✅ Đã gỡ ${r.removed} khoản trùng — BC CK DV: ${fmt(d.ckDvReport.total)} đ`);
}
// Quản lý gán (hoặc chuyển) 1 khoản CK DV cho nhân viên — ô CK DV của NV tự cộng / trừ theo
export function getCkAssignableSlots(m, dayNum) {
  const out = [];
  for (let s = 0; s < 9; s++) {
    if (hasStaffDayData(dayNum, s) || isConfiguredSlot(getEffectiveStaffForDay(m, dayNum, s))) out.push(s);
  }
  return out;
}
export async function managerAssignCk(dayNum, id, el) {
  const raw = el ? String(el.value || "") : "";
  if (el) el.value = "";
  if (raw === "") return;
  const slot = Number(raw);
  if (isNaN(slot)) return;
  if (blockIfStaffCloudAccount("Gán khoản CK DV cho nhân viên")) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || slot < 0 || slot > 8) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi gán khoản."); return; }
  let it = findCkItemById(d, id);
  if (!it) return;
  ensureCkClaimsArr(d);
  let amt = Math.round(Number(it.amount) || 0);
  let name = getDayStaffName(m, dayNum, slot);
  if (d.ckClaims[slot].includes(id)) { showQuickToast(`ℹ️ Khoản ${fmt(amt)}đ đã là của ${name}`); return; }
  let others = (getCkClaimantsMap(d)[id] || []).filter(s => s !== slot);
  if (others.length) {
    const names = others.map(s => getDayStaffName(m, dayNum, s)).join(", ");
    if (!(await uiConfirm(`Khoản ${fmt(amt)} đ đang thuộc ${names}.\nChuyển khoản này sang ${name}?\n\nÔ CK DV của ${names} tự trừ ${fmt(amt)} đ, của ${name} tự cộng ${fmt(amt)} đ.`))) return;
    m = ensureMonth(); d = m.days[dayNum];
    if (!d || isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi gán khoản."); return; }
    it = findCkItemById(d, id);
    if (!it) { renderCkDvDetailModal(); return; }
    ensureCkClaimsArr(d);
    amt = Math.round(Number(it.amount) || 0);
    name = getDayStaffName(m, dayNum, slot);
    if (d.ckClaims[slot].includes(id)) { renderCkDvDetailModal(); showQuickToast(`ℹ️ Khoản ${fmt(amt)}đ đã là của ${name}`); return; }
    others = (getCkClaimantsMap(d)[id] || []).filter(s => s !== slot);
  }
  pushUndoState(`QL gán khoản CK DV ${fmt(amt)}đ cho ${name}`, null, dayNum);
  if (!Array.isArray(d.vals.ck_dv)) d.vals.ck_dv = Array(9).fill(0);
  others.forEach(s => {
    d.ckClaims[s] = d.ckClaims[s].filter(x => x !== id);
    d.vals.ck_dv[s] = Math.max(0, Math.round(Number(d.vals.ck_dv[s]) || 0) - amt);
  });
  d.ckClaims[slot].push(id);
  d.vals.ck_dv[slot] = Math.max(0, Math.round(Number(d.vals.ck_dv[slot]) || 0) + amt);
  d.splitBM = null; d.splitDV = null;
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [...others, slot]);
  addDayActivityLog(dayNum, `🏦 QL gán khoản CK DV ${fmt(amt)}đ (${it.ref || it.date || ""})${others.length ? " từ " + others.map(s => getDayStaffName(m, dayNum, s)).join(", ") : ""} → ${name}`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
}
export function buildCkItemIdMap(items) {
  const map = new Map(); const seen = new Map();
  (items || []).forEach(it => {
    const b = ckItemBaseId(it);
    const cnt = (seen.get(b) || 0) + 1;
    seen.set(b, cnt);
    map.set(it, cnt > 1 ? `${b}#${cnt}` : b);
  });
  return map;
}
export function getCkClaimantsMap(d) {
  const out = {};
  for (let s = 0; s < 9; s++) {
    const arr = Array.isArray(d?.ckClaims?.[s]) ? d.ckClaims[s] : [];
    arr.forEach(id => { (out[id] = out[id] || []).push(s); });
  }
  return out;
}
export function findCkItemById(d, id) {
  const items = Array.isArray(d?.ckDvReport?.items) ? d.ckDvReport.items : [];
  const map = buildCkItemIdMap(items);
  return items.find(it => map.get(it) === id) || null;
}
export function ensureCkClaimsArr(d) {
  if (!Array.isArray(d.ckClaims) || d.ckClaims.length !== 9) d.ckClaims = Array.from({ length: 9 }, (_, s) => sanitizeCkClaimList(d.ckClaims?.[s]));
  for (let s = 0; s < 9; s++) if (!Array.isArray(d.ckClaims[s])) d.ckClaims[s] = [];
}
export async function toggleMyCkClaim(dayNum, id, el) {
  let m = ensureMonth(); let d = m.days[dayNum];
  const slot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  const revert = () => { if (el) el.checked = !el.checked; };
  if (!d) { revert(); return; }
  const blk = getStaffEditBlockReason(dayNum);
  if (blk) {
    revert();
    if (blk.code === "unverified") openStaffErpUnlockModal(true);
    else uiAlert(blk.msg);
    return;
  }
  if (slot < 0) { revert(); openStaffErpUnlockModal(true); return; }
  let it = findCkItemById(d, id);
  if (!it) { revert(); return; }
  ensureCkClaimsArr(d);
  let amt = Math.round(Number(it.amount) || 0);
  const mine = d.ckClaims[slot].includes(id);
  let name = getDayStaffName(m, dayNum, slot);
  if (!mine) {
    const others = (getCkClaimantsMap(d)[id] || []).filter(s => s !== slot);
    if (others.length) {
      const names = others.map(s => { const st = getEffectiveStaffForDay(m, dayNum, s); return st.name; }).join(", ");
      if (!(await uiConfirm(`⚠️ Nhân viên ${names} đã xác nhận khoản này là của họ:\n${fmt(amt)} đ • ${it.date || ""} • ${it.desc || ""}\n\nBạn có muốn thay đổi (nhận khoản này là của bạn) không?\nKhoản sẽ bị đánh dấu TRÙNG để Quản lý quyết định cuối cùng.`))) { revert(); return; }
      m = ensureMonth(); d = m.days[dayNum];
      if (!d) { revert(); return; }
      const postBlk = getStaffEditBlockReason(dayNum);
      if (postBlk) {
        revert();
        if (postBlk.code === "unverified") openStaffErpUnlockModal(true);
        else uiAlert(postBlk.msg);
        return;
      }
      if (getActiveStaffSelfEditIdx(getMonthKey(), dayNum) !== slot) { revert(); return; }
      it = findCkItemById(d, id);
      if (!it) { revert(); renderCkDvDetailModal(); return; }
      ensureCkClaimsArr(d);
      if (d.ckClaims[slot].includes(id) !== mine) { revert(); renderCkDvDetailModal(); return; }
      amt = Math.round(Number(it.amount) || 0);
      name = getDayStaffName(m, dayNum, slot);
    }
  }
  pushUndoState(`${mine ? "Bỏ" : "Chọn"} khoản CK DV ${fmt(amt)}đ (${name})`, null, dayNum);
  if (mine) d.ckClaims[slot] = d.ckClaims[slot].filter(x => x !== id);
  else d.ckClaims[slot].push(id);
  if (!Array.isArray(d.vals.ck_dv)) d.vals.ck_dv = Array(9).fill(0);
  d.vals.ck_dv[slot] = Math.max(0, Math.round(Number(d.vals.ck_dv[slot]) || 0) + (mine ? -amt : amt));
  d.splitBM = null; d.splitDV = null;
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  addDayActivityLog(dayNum, `🏦 ${name} ${mine ? "bỏ chọn" : "chọn"} khoản CK DV ${fmt(amt)}đ (${it.ref || it.date || ""}) → CK DV = ${fmt(d.vals.ck_dv[slot])}đ`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
}
export async function managerRemoveCkClaim(dayNum, slot, id) {
  if (blockIfStaffCloudAccount("Bỏ khoản CK DV khỏi nhân viên")) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi sửa."); return; }
  ensureCkClaimsArr(d);
  let it = findCkItemById(d, id);
  let amt = it ? Math.round(Number(it.amount) || 0) : 0;
  let name = getDayStaffName(m, dayNum, slot);
  if (!(await uiConfirm(`Bỏ khoản ${fmt(amt)} đ khỏi ${name}?\nÔ CK DV của ${name} sẽ tự trừ ${fmt(amt)} đ.`))) return;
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
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
  addDayActivityLog(dayNum, `🏦 QL bỏ khoản CK DV ${fmt(amt)}đ khỏi ${name}`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
}

// Quản lý ghi chú & bỏ khoản không ai nhận khỏi Báo cáo CK DV (có thể sửa ghi chú / khôi phục lại)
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
  const idRemap = {};
  oldItems.forEach(it => {
    if (it === target) return;
    idRemap[oldIdMap.get(it)] = newIdMap.get(it);
  });
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      if (!Array.isArray(d.ckClaims[s]) || !d.ckClaims[s].length) continue;
      d.ckClaims[s] = d.ckClaims[s]
        .filter(cid => cid !== id)
        .map(cid => (Object.prototype.hasOwnProperty.call(idRemap, cid) ? idRemap[cid] : cid));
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
  rep.count = kept.length;
  rep.total = kept.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  rep.excludedTotal = rep.excludedItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  rep.uploadedAt = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  return { ok: true, item: exclEntry, total: rep.total, count: rep.count };
}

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
  const idRemap = {};
  oldItems.forEach(it => { idRemap[oldIdMap.get(it)] = newIdMap.get(it); });
  if (Array.isArray(d.ckClaims)) {
    for (let s = 0; s < d.ckClaims.length; s++) {
      if (!Array.isArray(d.ckClaims[s]) || !d.ckClaims[s].length) continue;
      d.ckClaims[s] = d.ckClaims[s].map(cid => (Object.prototype.hasOwnProperty.call(idRemap, cid) ? idRemap[cid] : cid));
    }
  }

  rep.excludedItems.splice(idx, 1);
  rep.items = newItems;
  rep.count = newItems.length;
  rep.total = newItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  rep.excludedTotal = rep.excludedItems.reduce((a, it) => a + Math.round(Number(it.amount) || 0), 0);
  rep.uploadedAt = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  return { ok: true, item: restored, total: rep.total, count: rep.count };
}

export async function managerExcludeCkItem(dayNum, id) {
  if (blockIfStaffCloudAccount("Loại trừ khoản CK DV khỏi danh sách")) return;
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
  if (note === null) return;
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
  addDayActivityLog(dayNum, `🚫 QL bỏ khoản CK DV ${fmt(amt)}đ (${it.ref || it.date || ""}) — Ghi chú: ${res.item.reason} → BC ${fmt(d.ckDvReport.total)}đ`);
  try { auditLog("Loại trừ khoản CK DV", `Ngày ${dayNum}/${getMonthKey()} • ${fmt(amt)}đ • ${it.ref || it.date || ""} • Lý do: ${res.item.reason}`); } catch {}
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
  showQuickToast(`✅ Đã bỏ khoản ${fmt(amt)}đ khỏi danh sách — BC CK DV: ${fmt(d.ckDvReport.total)} đ`);
}

export async function managerEditExcludedCkNote(dayNum, exclIdx) {
  if (blockIfStaffCloudAccount("Sửa ghi chú khoản CK DV đã loại trừ")) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  let rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi sửa ghi chú."); return; }
  let it = rep.excludedItems[exclIdx];
  if (!it || !it.manualExcluded) return;
  const origSig = `${Math.round(Number(it.amount) || 0)}|${it.ref || ""}|${it.date || ""}|${it.desc || ""}`;
  const nextNote = await uiPrompt(`Sửa ghi chú cho khoản đã bỏ (${fmt(it.amount)} đ — ${it.ref || it.date || ""}):`, it.reason || "");
  if (nextNote === null) return;
  const cleanNextNote = String(nextNote).trim().slice(0, 200);
  if (!cleanNextNote) { uiAlert("⚠️ Ghi chú không được để trống!"); return; }
  m = ensureMonth(); d = m.days[dayNum];
  rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi sửa ghi chú."); return; }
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

export async function managerRestoreExcludedCkItem(dayNum, exclIdx) {
  if (blockIfStaffCloudAccount("Khôi phục khoản CK DV vào danh sách")) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  let rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) return;
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi khôi phục khoản."); return; }
  let it = rep.excludedItems[exclIdx];
  if (!it || !it.manualExcluded) return;
  const origSig = `${Math.round(Number(it.amount) || 0)}|${it.ref || ""}|${it.date || ""}|${it.desc || ""}`;
  if (!(await uiConfirm(`Đưa khoản ${fmt(it.amount)} đ (${it.ref || it.date || ""}) QUAY LẠI danh sách Báo cáo CK DV?\nTổng Ghi có CK DV sẽ cộng thêm ${fmt(it.amount)} đ.`))) return;
  m = ensureMonth(); d = m.days[dayNum];
  rep = d && d.ckDvReport;
  if (!rep || !Array.isArray(rep.excludedItems)) { renderCkDvDetailModal(); return; }
  if (isDayLocked(dayNum)) { uiAlert("🔒 Ngày đã khóa sổ — mở khóa trước khi khôi phục khoản."); return; }
  const matchSig = (x) => x && x.manualExcluded && `${Math.round(Number(x.amount) || 0)}|${x.ref || ""}|${x.date || ""}|${x.desc || ""}` === origSig;
  const realIdx = matchSig(rep.excludedItems[exclIdx]) ? exclIdx : rep.excludedItems.findIndex(matchSig);
  if (realIdx < 0) { renderCkDvDetailModal(); return; }
  pushUndoState(`QL khôi phục khoản CK DV ${fmt(rep.excludedItems[realIdx].amount)}đ (Ngày ${dayNum})`, null, dayNum);
  const res = restoreExcludedCkDvItemToDay(d, realIdx);
  if (!res.ok) return;
  addDayActivityLog(dayNum, `↩ QL đưa lại khoản CK DV ${fmt(res.item.amount)}đ (${res.item.ref || res.item.date || ""}) vào danh sách → BC ${fmt(d.ckDvReport.total)}đ`);
  try { auditLog("Khôi phục khoản CK DV", `Ngày ${dayNum}/${getMonthKey()} • ${fmt(res.item.amount)}đ • ${res.item.ref || res.item.date || ""}`); } catch {}
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCkDvDetailModal();
  showQuickToast(`✅ Đã đưa lại khoản ${fmt(res.item.amount)}đ vào danh sách — BC CK DV: ${fmt(d.ckDvReport.total)} đ`);
}

export function renderCkDvDetailModal() {
  if (!activeCkDvDetailDay) return;
  const dayNum = activeCkDvDetailDay;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const rep = d && d.ckDvReport;
  const locked = isDayLocked(dayNum);

  const btnRe = document.getElementById("btnReuploadCkDv");
  const isStaffViewer = isStaffCloudAccount();
  const staffCkBlk = isStaffViewer ? getStaffEditBlockReason(dayNum) : null;
  const staffCkDis = locked || !!staffCkBlk;
  if (btnRe) {
    btnRe.disabled = isStaffViewer ? staffCkDis : locked;
    btnRe.style.display = "";
    // báo cáo dùng chung — nạp thêm chỉ GỘP khoản mới, không mất khoản & lựa chọn cũ
    btnRe.textContent = rep ? "⬆ Nạp thêm file mới (chỉ khi có giao dịch mới)" : "⬆ Nạp file CK DV";
  }

  document.getElementById("ckDvDetailTitle").textContent = `🏦 Chi tiết Báo cáo CK DV (Cộng cột Ghi có) — Ngày ${dayNum}/${currentMonth}/${currentYear}`;

  const tbody = document.getElementById("ckDvDetailTbody");
  const subEl = document.getElementById("ckDvDetailSub");
  const footEl = document.getElementById("ckDvDetailFooterInfo");

  if (!rep) {
    subEl.textContent = "Chưa nạp file Báo cáo CK DV cho ngày này.";
    setHtml(tbody, `<tr><td colspan="7" class="center" style="padding:18px; color:var(--muted);">Chưa có dữ liệu. Bấm hoặc kéo thả file vào nút [⬆ Upload CK DV] để nạp báo cáo.</td></tr>`);
    const exb = document.getElementById("ckDvExcludedBox");
    if (exb) { exb.style.display = "none"; setHtml(exb, ""); }
    setHtml(footEl, "");
    return;
  }

  const timeStr = rep.uploadedAt ? new Date(rep.uploadedAt).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "";
  setHtml(subEl, isStaffViewer
    ? `☑ Tích <strong>«Của tôi»</strong> cho các khoản chuyển khoản của bạn — số tiền tự cộng vào ô CK DV ở Bảng I (vẫn sửa tay được).` + `<br/>File nguồn: <strong>${escXml(rep.fileName || "")}</strong>${timeStr ? ` • Nạp lúc: <strong>${escXml(timeStr)}</strong>` : ""}`
    : `🔒 <strong>Chế độ chỉ đọc (không sửa tay):</strong> Tổng tiền được cộng trực tiếp từ từng dòng cột <strong>Ghi có</strong> (bỏ qua dòng Tổng cộng cuối file). Có giao dịch mới thì bấm <strong>[⬆ Nạp thêm file mới]</strong> — chỉ gộp thêm khoản mới, không mất khoản cũ.` +
    `<br/>👤 Gán khoản cho NV: chọn tên ở ô <strong>«＋ Gán NV…»</strong> cuối mỗi dòng (ô CK DV của NV tự cộng); bấm ✕ trên tên để bỏ.` +
    `<br/>File nguồn: <strong>${escXml(rep.fileName || "")}</strong>${timeStr ? ` • Nạp lúc: <strong>${escXml(timeStr)}</strong>` : ""}`);

  const allItems = Array.isArray(rep.items) ? rep.items : [];
  const qRaw = (document.getElementById("ckDvDetailSearch")?.value || "").trim();
  const qTokens = qRaw ? compileSearchTokens(qRaw.split(/\s+/).filter(Boolean)) : [];
  const items = qTokens.length
    ? allItems.filter(it => {
        const hay = stripAccentsVN(`${it.date || ""} ${it.counterAcc || ""} ${it.ref || ""} ${it.desc || ""}`);
        const amtStr = String(Math.abs(Math.round(Number(it.amount) || 0)));
        return qTokens.every(tk => tk.numVal !== null
          ? (amtStr.includes(tk.targetStr) || (tk.digitsOnly.length >= 3 && hay.includes(tk.digitsOnly)))
          : hay.includes(tk.noAcc));
      })
    : allItems;

  const idMap = buildCkItemIdMap(allItems);
  const claimsBy = getCkClaimantsMap(d);
  const mySlotCk = isStaffViewer ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const assignSlots = isStaffViewer ? [] : getCkAssignableSlots(m, dayNum);
  const txDupN = countCkDvTxDuplicates(allItems);
  if (txDupN && !isStaffViewer) {
    appendHtml(subEl, `<div class="ck-txdup-box">⚠ Có <strong>${txDupN}</strong> dòng trùng mã giao dịch (cùng 1 bút toán bị nạp thành 2 dòng).${locked ? " Mở khóa ngày để gỡ." : ` <button type="button" data-act-click="managerDedupeCkDv(${dayNum})">Gỡ dòng trùng</button>`}</div>`);
  } else if (txDupN) {
    appendHtml(subEl, `<div class="ck-txdup-box">⚠ Có ${txDupN} dòng trùng mã giao dịch — báo Quản lý gỡ, đừng chọn cả 2 dòng.</div>`);
  }
  const claimCell = (it) => {
    const id = idMap.get(it);
    const who = claimsBy[id] || [];
    const chips = (list) => list.map(s => `<span class="ck-claim-chip${who.length > 1 ? " is-dup" : ""}">${escXml(getDayStaffName(m, dayNum, s))}${!isStaffViewer && !locked ? `<button type="button" title="Bỏ khoản này khỏi ${escXml(getDayStaffName(m, dayNum, s))}" data-act-click="managerRemoveCkClaim(${dayNum},${s},'${id}')">✕</button>` : ""}</span>`).join("");
    if (isStaffViewer) {
      const mine = mySlotCk >= 0 && who.includes(mySlotCk);
      const others = who.filter(s => s !== mySlotCk);
      return `<label class="ck-claim-check"><input type="checkbox" ${mine ? "checked" : ""} ${(staffCkDis || mySlotCk < 0) ? "disabled" : ""} data-act-change="toggleMyCkClaim(${dayNum},'${id}',this)"> Của tôi</label>${others.length ? `<div class="ck-claim-others">${chips(others)}</div>` : ""}`;
    }
    // Quản lý gán / chuyển khoản cho NV ngay tại đây; V10.0: khoản chưa ai nhận có nút ghi chú & bỏ khỏi DS
    const assignSel = (!locked && assignSlots.length)
      ? `<select class="ck-assign-sel" aria-label="Gán khoản ${fmt(it.amount)} đồng cho nhân viên" data-act-change="managerAssignCk(${dayNum},'${id}',this)"><option value="">${who.length ? "⇄ Chuyển NV…" : "＋ Gán NV…"}</option>${assignSlots.filter(s => !who.includes(s)).map(s => `<option value="${s}">${escXml(getDayStaffName(m, dayNum, s))}</option>`).join("")}</select>`
      : "";
    const exclBtn = (!locked && who.length === 0)
      ? `<div><button type="button" class="ck-excl-btn" data-act-click="managerExcludeCkItem(${dayNum},'${id}')" title="Ghi chú lý do và bỏ khoản không có ai nhận này ra khỏi danh sách CK DV">🚫 Bỏ khỏi DS</button></div>`
      : "";
    return (who.length ? `${who.length > 1 ? '<div class="ck-dup-flag">⚠ Trùng</div>' : ""}${chips(who)}` : (locked ? `<span style="color:#94a3b8;">—</span>` : "")) + (assignSel ? `<div>${assignSel}</div>` : "") + exclBtn;
  };
  if (items.length === 0) {
    setHtml(tbody, `<tr><td colspan="7" class="center" style="padding:18px; color:var(--muted);">${allItems.length === 0 ? "Tất cả khoản trong ngày đã được loại trừ khỏi danh sách." : "Không có giao dịch chuyển khoản Ghi có nào khớp từ khóa tìm kiếm."}</td></tr>`);
  } else {
    setHtml(tbody, items.map((it, idx) => `
      <tr class="${(claimsBy[idMap.get(it)] || []).length > 1 ? "ck-row-dup" : ((isStaffViewer && (claimsBy[idMap.get(it)] || []).includes(mySlotCk)) ? "ck-row-mine" : "")}">
        <td class="center">${idx + 1}</td>
        <td class="center" style="font-size:11.5px;">${escXml(it.date || "")}</td>
        <td class="center" style="font-size:11.5px;">${escXml(it.counterAcc || "—")}</td>
        <td class="center" style="font-size:11.5px;">${escXml(it.ref || "")}</td>
        <td class="left" style="white-space:normal; word-break:break-word; font-size:11.5px;">${escXml(it.desc || "")}</td>
        <td><strong>${fmt(it.amount)}</strong></td>
        <td class="left">${claimCell(it)}</td>
      </tr>
    `).join(""));
  }

  const exclBox = document.getElementById("ckDvExcludedBox");
  const exclItems = Array.isArray(rep.excludedItems) ? rep.excludedItems : [];
  if (exclBox) {
    if (exclItems.length > 0) {
      const exclSum = exclItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);
      exclBox.style.display = "block";
      setHtml(exclBox, `<strong>🚫 Đã loại trừ ${exclItems.length} khoản (Tổng: ${fmt(exclSum)} đ — KHÔNG tính vào Tổng CK DV):</strong><ul>` +
        exclItems.map((it, idx) => {
          if (it.manualExcluded) {
            const byMeta = it.excludedBy ? ` • ${escXml(it.excludedBy)}` : "";
            const atMeta = it.excludedAt ? ` • ${escXml(new Date(Number(it.excludedAt)).toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit" }))}` : "";
            const acts = (!isStaffViewer && !locked)
              ? `<button type="button" class="ck-excl-act-btn" data-act-click="managerEditExcludedCkNote(${dayNum},${idx})">✏️ Sửa ghi chú</button><button type="button" class="ck-excl-act-btn" data-act-click="managerRestoreExcludedCkItem(${dayNum},${idx})">↩ Đưa lại vào DS</button>`
              : "";
            return `<li class="ck-excl-manual">👤 <strong>QL bỏ khỏi DS</strong>${byMeta}${atMeta} • <strong>${escXml(it.ref || "(Không mã)")}</strong> • ${escXml(it.date || "")} • <strong>${fmt(it.amount)} đ</strong>${it.desc ? ` — ${escXml(it.desc)}` : ""}<br/>📝 <strong>Ghi chú:</strong> ${escXml(it.reason || "")} ${acts}</li>`;
          }
          return `<li>${(it.crm || isCrmDepositAcc(it.counterAcc)) ? "🏧 <strong>Nộp tiền CRM</strong> • " : ""}<strong>${escXml(it.ref || "(Không mã)")}</strong> • ${escXml(it.date || "")} • <strong>${fmt(it.amount)} đ</strong> — ${escXml(it.desc || "")}</li>`;
        }).join("") +
        `</ul>`);
    } else {
      exclBox.style.display = "none";
      setHtml(exclBox, "");
    }
  }

  if (isStaffViewer) {
    const mySlot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
    const mine = mySlot >= 0 ? Math.round(Number(d.vals.ck_dv?.[mySlot]) || 0) : 0;
    const myIds = mySlot >= 0 && Array.isArray(d.ckClaims?.[mySlot]) ? d.ckClaims[mySlot] : [];
    const myIdSet = new Set(myIds);
    const myClaimSum = allItems.filter(it => myIdSet.has(idMap.get(it))).reduce((a, it) => a + (Number(it.amount) || 0), 0);
    setHtml(footEl, `
      <span>Danh sách: <strong>${allItems.length} GD</strong></span>
      <span>Bạn đã chọn ${myIds.length} khoản: <strong style="font-size:13px; color:#15803d;">${fmt(myClaimSum)} đ</strong></span>
      <span>Ô CK DV của bạn: <strong style="font-size:13px;">${fmt(mine)} đ</strong></span>
      <span style="color:#64748b;">Tích "Của tôi" sẽ tự cộng vào ô CK DV; vẫn sửa tay được ở Bảng I.</span>`);
    return;
  }
  const manualSum = (d.vals.ck_dv || []).reduce((a, b) => a + (Number(b) || 0), 0);
  const diff = manualSum - rep.total;
  const dupCount = Object.values(claimsBy).filter(a => a.length > 1).length;
  const unclaimedCount = allItems.filter(it => !(claimsBy[idMap.get(it)] || []).length).length;
  const isMatch = (diff === 0);
  setHtml(footEl, `
    <span>🔒 Tổng Ghi có (File BC — ${allItems.length} GD): <strong style="color:#6d28d9; font-size:13px;">${fmt(rep.total)} đ</strong></span>
    <span>Tổng NV nhập tay: <strong style="font-size:13px;">${fmt(manualSum)} đ</strong></span>
    <span class="${isMatch ? 'ok' : 'err'}" style="padding:3px 8px; border-radius:5px;">${isMatch ? '✓ Khớp 0 đ' : '⚠ Lệch: ' + fmtSigned(diff) + ' đ'}</span>
    ${dupCount ? `<span class="err" style="padding:3px 8px; border-radius:5px;">⚠ ${dupCount} khoản bị 2 NV cùng chọn — bấm ✕ để bỏ khỏi người không đúng</span>` : ""}
    ${unclaimedCount ? `<span style="color:#b45309;">${unclaimedCount} khoản chưa NV nào chọn</span>` : ""}
  `);
}
