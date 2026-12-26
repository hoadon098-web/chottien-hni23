// V25.6: gộp số 1 ngày cho tin nhắn tự động và lệnh tra cứu Telegram, ra đúng số đang hiện trong app Quản lý. Tách từ 07-cron-eod.js.
import { unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { BM_ROWS, SHARED_REPORT_TYPES } from "../../src/js/modules/pure/app-constants.js";
import { getPendingCardClaimState } from "../../src/js/modules/pure/card-claims.js";
import { applyStaffSlotOverlayToDay } from "../../src/js/modules/pure/sync-slot-projection.js";

// Slot i trong days/<dk> đã có dữ liệu Quản lý nhập/gộp chưa (số, tờ tiền, ghi chú, xác nhận, claim)?
/**
 * @param {HniDay} dayObj
 * @param {number} i
 */
function cronSlotHasManagerData(dayObj, i) {
  const vals = dayObj && dayObj.vals && typeof dayObj.vals === "object" ? dayObj.vals : {};
  for (const k of Object.keys(vals)) {
    if (Array.isArray(vals[k]) && (Number(vals[k][i]) || 0) !== 0) return true;
  }
  const denoms = Array.isArray(dayObj.staffDenoms) ? dayObj.staffDenoms[i] : null;
  if (Array.isArray(denoms) && denoms.some(q => (Number(q) || 0) !== 0)) return true;
  if (Array.isArray(dayObj.staffNotes) && String(dayObj.staffNotes[i] || "").trim()) return true;
  if (Array.isArray(dayObj.staffConfirms) && dayObj.staffConfirms[i]) return true;
  for (const ck of ["ckClaims", "cardClaims"]) {
    const list = Array.isArray(dayObj[ck]) ? dayObj[ck][i] : null;
    if (Array.isArray(list) && list.length) return true;
  }
  if (Array.isArray(dayObj.cardItems) && dayObj.cardItems.some(it => it && typeof it.staffIdx !== "boolean" && String(it.staffIdx ?? "").trim() !== "" && Number(it.staffIdx) === i)) return true;
  return false;
}

// Gộp số NV tự nhập (dayStaff) vào ngày chưa khóa. V24.1: phần gộp dùng chung hàm applyStaffSlotOverlayToDay với app Quản lý
// (kể cả bù trừ khoản chuyển chủ quyền / CK DV đã đổi người nhận), ở đây chỉ còn quyết định ô nào cần gộp.
/** @param {CloudNodeRaw | null | undefined} rawDay @param {Record<string, CloudNodeRaw> | null | undefined} rawDayStaff @param {CloudNodeRaw | null} [rawDayShared] */
export function mergeCronDay(rawDay, rawDayStaff, rawDayShared) {
  return addPendingCards(mergeDayForRestore(rawDay, rawDayStaff, rawDayShared));
}

/** Ngày đã gộp nhưng CHƯA cộng khoản thẻ chờ duyệt: dùng cho file nạp lại vào app, vì app sẽ tự cộng (cộng sẵn thì thành 2 lần). @param {CloudNodeRaw | null | undefined} rawDay @param {Record<string, CloudNodeRaw> | null | undefined} rawDayStaff @param {CloudNodeRaw | null} [rawDayShared] */
export function mergeDayForRestore(rawDay, rawDayStaff, rawDayShared) {
  return mergeShared(mergeCronDaySlots(rawDay, rawDayStaff), rawDayShared);
}

/** Cùng quy tắc với app Quản lý: khoản đã quyết (đã gán cột / bỏ qua) thì giữ, còn lại lấy bản NV vừa ghi; khoản mới thì thêm. @param {HniCcqItem[] | undefined} own @param {HniCcqItem[]} incoming */
function mergeCcqItems(own, incoming) {
  const list = (Array.isArray(own) ? own : []).filter(x => x && x.id);
  const byId = new Map(incoming.filter(x => x && x.id).map(x => [x.id, x]));
  const decided = (/** @type {HniCcqItem} */ x) => (x.status === "applied" && Number(x.assignedStaffIdx ?? -1) >= 0) || x.status === "skipped";
  const have = new Set(list.map(x => x.id));
  return list.map(x => (decided(x) ? x : byId.get(x.id) || x)).concat([...byId.values()].filter(x => !have.has(x.id)));
}

// Danh sách thẻ do NV nạp (dayShared) có thể chưa được máy Quản lý gộp vào ngày nên lấy thêm từ đó.
/** @param {HniDay} dayObj @param {CloudNodeRaw | null} [rawDayShared] */
function mergeShared(dayObj, rawDayShared) {
  const shared = !dayObj.locked && rawDayShared ? unwrapRtdbPayload(rawDayShared) : null;
  const isNewer = (Number(rawDayShared && rawDayShared.updatedAt) || 0) > (Number(dayObj.sharedMergedAt) || 0);
  // V26.0: báo cáo CK DV mới hơn cũng lấy, cùng quy tắc với app (06-schedule-safe-remote-uirefresh.js), cho báo cáo Excel.
  const ck = isNewer && shared ? shared.ckDvReport : null;
  if (ck && (!dayObj.ckDvReport || (Number(ck.uploadedAt) || 0) >= (Number(dayObj.ckDvReport.uploadedAt) || 0))) dayObj.ckDvReport = ck;
  // V27.3: lấy đủ cả 3 loại báo cáo chung (ERP, BCCS2, thẻ) và khoản thu cước, trước đây chỉ lấy thẻ nên file khôi phục bị thiếu.
  for (const t of SHARED_REPORT_TYPES) {
    const rep = isNewer && shared && shared.sharedReports ? shared.sharedReports[t] : null;
    const own = dayObj.sharedReports && dayObj.sharedReports[t];
    if (rep && (!own || (Number(rep.uploadedAt) || 0) >= (Number(own.uploadedAt) || 0))) dayObj.sharedReports = { ...(dayObj.sharedReports || {}), [t]: rep };
  }
  if (isNewer && shared && Array.isArray(shared.bccsCcqItems) && !(rawDayShared && rawDayShared.byManager)) dayObj.bccsCcqItems = mergeCcqItems(dayObj.bccsCcqItems, shared.bccsCcqItems);
  if (shared && Array.isArray(shared.cardPool) && isNewer) {
    const pool = Array.isArray(dayObj.cardPool) ? dayObj.cardPool : [];
    const ids = new Set(pool.map(p => p && p.id));
    dayObj.cardPool = pool.concat(shared.cardPool.filter((/** @type {{ id?: string }} */ p) => p && p.id && !ids.has(p.id)));
  }
  return dayObj;
}

// V25.6: khoản thẻ NV xin nhận còn chờ duyệt đã được app cộng vào số của NV đó; tin Telegram phải cộng y như vậy.
/** @param {HniDay} dayObj */
function addPendingCards(dayObj) {
  const { adjVals } = getPendingCardClaimState(dayObj);
  for (const k of Object.keys(adjVals)) {
    if (!BM_ROWS.some(r => r.key === k)) continue;
    const cur = Array.isArray(dayObj.vals && dayObj.vals[k]) ? dayObj.vals[k] : [];
    dayObj.vals = { ...(dayObj.vals || {}), [k]: adjVals[k].map((a, i) => (Number(cur[i]) || 0) + a) };
  }
  return dayObj;
}

/** @param {CloudNodeRaw | null | undefined} rawDay @param {Record<string, CloudNodeRaw> | null | undefined} rawDayStaff */
function mergeCronDaySlots(rawDay, rawDayStaff) {
  const src = unwrapRtdbPayload(rawDay);
  let dayObj = (src && typeof src === "object") ? JSON.parse(JSON.stringify(src)) : {};
  if (!rawDayStaff || typeof rawDayStaff !== "object" || dayObj.locked) return dayObj;
  // Ngày chưa có ô NV nào được gộp vẫn phải đủ các mảng cho phần soạn tin phía sau.
  if (!dayObj.vals || typeof dayObj.vals !== "object") dayObj.vals = {};
  if (!Array.isArray(dayObj.staffDenoms)) dayObj.staffDenoms = Array.from({ length: 9 }, () => Array(9).fill(0));
  for (const [k, v] of [["staffNotes", ""], ["staffConfirms", null]]) if (!Array.isArray(dayObj[k])) dayObj[k] = Array(9).fill(v);
  const dayUpdatedAt = Number(rawDay && rawDay.updatedAt) || 0;
  for (let i = 0; i < 9; i++) {
    const slotNode = rawDayStaff[String(i)];
    const slotObj = unwrapRtdbPayload(slotNode);
    if (!slotObj || typeof slotObj !== "object") continue;
    const slotUpdatedAt = Number(slotNode.updatedAt) || 0;
    // slotMergedAt[i] = 0 nghĩa là Quản lý chưa từng gộp/xóa slot này (xóa luôn đóng dấu slotMergedAt > 0):
    // slot còn trống trên days/<dk> thì áp dayStaff như app Quản lý; slot đã có số Quản lý thì chỉ áp khi dayStaff mới hơn ngày.
    // Đã có dấu slotMergedAt thì applyStaffSlotOverlayToDay tự bỏ qua bản dayStaff cũ hơn.
    const slotMergedAt = Number(dayObj.slotMergedAt && dayObj.slotMergedAt[String(i)]) || 0;
    if (slotMergedAt <= 0 && dayUpdatedAt > 0 && slotUpdatedAt < dayUpdatedAt && cronSlotHasManagerData(dayObj, i)) continue;
    const res = applyStaffSlotOverlayToDay(dayObj, i, { payload: JSON.stringify(slotObj), updatedAt: slotUpdatedAt });
    if (res.applied) dayObj = res.day;
  }
  return dayObj;
}
