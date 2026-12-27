// V24.3: thẻ trong ngày và các yêu cầu nhận thẻ còn chờ duyệt.

/** @param {HniDay} d @returns {HniCardPickItem[]} */
export function getCardPickItems(d) {
  const items = (Array.isArray(d?.cardItems) ? d.cardItems : []).filter(it => it && it.id).map(it => /** @type {HniCardPickItem} */ ({ ...it, poolOnly: false }));
  const ids = new Set(items.map(it => it.id));
  (Array.isArray(d?.cardPool) ? d.cardPool : []).forEach(p => {
    if (!p || !p.id || ids.has(p.id)) return;
    ids.add(p.id);
    items.push({ id: p.id, key: p.key, staffIdx: Number.isInteger(Number(p.owner)) ? Number(p.owner) : -1, amount: p.amount, detail: p.detail, ownerName: p.ownerName || "", poolOnly: true });
  });
  return items;
}

/** @param {HniDay} d */
export function getPendingCardClaimState(d) {
  /** @type {Record<string, number[]>} */
  const adjVals = {};
  /** @type {HniPendingCardClaim[]} */ const list = [];
  const items = getCardPickItems(d);
  if (!items.length || !Array.isArray(d?.cardClaims)) return { adjVals, list, byId: {} };
  const itemById = new Map();
  items.forEach(x => { if (x && x.id && !itemById.has(x.id)) itemById.set(x.id, x); });
  /** @type {Record<string, HniPendingCardClaim[]>} */
  const byId = {};
  for (let s = 0; s < 9; s++) {
    (Array.isArray(d.cardClaims[s]) ? d.cardClaims[s] : []).forEach(c => {
      const it = itemById.get(c.id);
      if (!it || Number(it.staffIdx) === s) return;
      const holder = it.poolOnly ? -1 : Number(it.staffIdx);
      (byId[c.id] = byId[c.id] || []).push({ slot: s, from: holder, ts: Number(c.ts) || 0, id: c.id, item: it });
    });
  }
  Object.values(byId).forEach(arr => {
    arr.sort((/** @type {HniPendingCardClaim} */ a, /** @type {HniPendingCardClaim} */ b) => a.ts - b.ts || a.slot - b.slot);
    arr.forEach((/** @type {HniPendingCardClaim} */ c, /** @type {number} */ i) => {
      c.dup = arr.length > 1;
      c.counted = i === 0;
      list.push(c);
      if (!c.counted) return;
      const amt = Math.round(Number(c.item.amount) || 0);
      const k = c.item.key;
      if (!adjVals[k]) adjVals[k] = Array(9).fill(0);
      adjVals[k][c.slot] += amt;
      if (c.from >= 0 && c.from <= 8) adjVals[k][c.from] -= amt;
    });
  });
  return { adjVals, list, byId };
}

/**
 * V28.3: báo cáo thẻ ghi tên người quẹt, còn khoản lên hộ đã được Quản lý duyệt / gán thì nằm ở cột người nhận.
 * Chuyển các khoản đó trong báo cáo vừa đọc sang người nhận trước khi so, để không báo lệch và không ghi đè ngược.
 * Sửa trực tiếp sums và items; trả về danh sách khoản đã chuyển.
 * @param {HniCardItem[] | undefined} dayItems khoản thẻ đang có trên bảng
 * @param {HniCardItem[]} items khoản đọc từ báo cáo @param {Record<string, number[]>} sums tổng theo loại thẻ và cột
 * @returns {HniApprovedCard[]}
 */
export function moveApprovedCardsToHolder(dayItems, items, sums) {
  /** @type {Map<string, number>} */
  const holder = new Map();
  (Array.isArray(dayItems) ? dayItems : []).forEach(it => {
    if (!it || !it.id) return;
    const s = Number(it.staffIdx);
    // cùng một khoản nằm ở hai cột (dữ liệu cũ) thì không đoán
    holder.set(it.id, holder.has(it.id) && holder.get(it.id) !== s ? -1 : s);
  });
  /** @type {HniApprovedCard[]} */
  const moved = [];
  items.forEach(it => {
    const to = holder.get(it.id) ?? (it._legacyId ? holder.get(it._legacyId) : undefined);
    const from = Number(it.staffIdx), col = sums[it.key];
    if (to === undefined || !(to >= 0 && to <= 8) || to === from || !col) return;
    const amt = Math.round(Number(it.amount) || 0);
    col[from] = (Number(col[from]) || 0) - amt;
    col[to] = (Number(col[to]) || 0) + amt;
    it.staffIdx = to;
    moved.push({ from, to, key: it.key, amt, detail: String(it.detail || "") });
  });
  return moved;
}
