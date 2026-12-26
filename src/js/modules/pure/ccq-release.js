// V27.3: Nhân viên bỏ nhận khoản CCQ (tiền chờ quyết toán của BCCS2). Module thuần.
// Bản cột NV đã trừ tiền khoản đó, nên khoản cũng phải về trạng thái chờ. Nếu máy Quản lý giữ "đã nhận" thì mất tiền ở cả hai nơi.

/**
 * Các khoản ngày đang ghi NV đã nhận, nhưng chính NV đó đã bỏ: cột NV mới nhất (đã gộp vào ngày, Quản lý chưa sửa lại) không còn khoản này.
 * @param {HniDay} day @param {HniCcqItem[]} sharedItems danh sách khoản trong phần chung NV gửi @param {Record<string, { payload?: string, updatedAt?: number }>} slotNodes
 * @returns {Map<string, HniCcqItem>} mã khoản -> bản mới của khoản
 */
export function listStaffReleasedCcq(day, sharedItems, slotNodes) {
  /** @type {Map<string, HniCcqItem>} */
  const out = new Map();
  if (!day || !Array.isArray(day.bccsCcqItems) || !Array.isArray(sharedItems)) return out;
  const incById = new Map(sharedItems.filter(x => x && x.id).map(x => [x.id, x]));
  day.bccsCcqItems.forEach(x => {
    const s = Number(x && x.assignedStaffIdx);
    if (!x || !x.id || x.status !== "applied" || !(s >= 0 && s <= 8)) return;
    const inc = incById.get(x.id);
    if (!inc || (inc.status === "applied" && Number(inc.assignedStaffIdx) === s)) return;
    const node = slotNodes ? slotNodes[String(s)] : null;
    if (!node || typeof node.payload !== "string" || Number(day.slotMergedAt?.[String(s)]) !== Math.round(Number(node.updatedAt) || 0)) return;
    /** @type {{ ccqApplied?: HniCcqItem[] } | null} */
    let slice = null;
    try { slice = JSON.parse(node.payload); } catch { return; }
    if ((Array.isArray(slice?.ccqApplied) ? slice.ccqApplied : []).some(c => c && c.id === x.id)) return;
    out.set(x.id, inc);
  });
  return out;
}

/** Ghi trạng thái mới cho các khoản NV đã bỏ. @param {HniDay} day @param {Map<string, HniCcqItem>} released @returns {HniDay} */
export function releaseCcqItems(day, released) {
  if (!released || !released.size || !day || !Array.isArray(day.bccsCcqItems)) return day;
  return { ...day, bccsCcqItems: day.bccsCcqItems.map(x => (x && released.has(x.id)) ? JSON.parse(JSON.stringify(released.get(x.id))) : x) };
}
