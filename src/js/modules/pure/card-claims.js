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
 * Cột đang giữ một khoản trên bảng. Khoản nằm ở hai cột (kể cả một bản mang mã cũ trước nâng cấp) thì không đoán: trả -1.
 * @param {HniCardItem[] | undefined} dayItems @returns {(it: { id: string, _legacyId?: string }) => number}
 */
function cardHolderOf(dayItems) {
  /** @type {Map<string, Set<number>>} */
  const slots = new Map();
  (Array.isArray(dayItems) ? dayItems : []).forEach(it => {
    if (!it || !it.id) return;
    slots.set(it.id, (slots.get(it.id) || new Set()).add(Number(it.staffIdx)));
  });
  return it => {
    const all = new Set([...(slots.get(it.id) || []), ...((it._legacyId && slots.get(it._legacyId)) || [])]);
    const s = all.size === 1 ? [...all][0] : -1;
    return s >= 0 && s <= 8 ? s : -1;
  };
}

/**
 * V28.3: thu ngân chưa có trong bảng Nhân sự nhưng khoản đó Quản lý đã duyệt / gán cho một nhân viên.
 * Tính khoản cho người đang giữ và bớt khỏi phần "nhân viên mới", để không hỏi gán lại và không trừ mất tiền của người nhận.
 * Sửa trực tiếp items, sums và unknownMap; trả về danh sách khoản đã chuyển.
 * @param {HniCardItem[] | undefined} dayItems @param {HniCardPoolItem[]} pool mọi khoản đọc từ báo cáo (owner -1: không rõ thu ngân)
 * @param {Record<string, { items?: Omit<HniCardItem, "staffIdx">[], values: Record<string, number>, total: number, rowCount: number }>} unknownMap @param {HniCardItem[]} items @param {Record<string, number[]>} sums
 * @returns {HniApprovedCard[]}
 */
export function takeApprovedUnknownCards(dayItems, pool, unknownMap, items, sums) {
  const holderOf = cardHolderOf(dayItems);
  /** @type {HniApprovedCard[]} */
  const moved = [];
  if (!Array.isArray(pool) || !Array.isArray(items) || !sums) return moved;
  pool.forEach(p => {
    if (!p || Number(p.owner) >= 0) return;
    const to = holderOf(p), col = sums[p.key];
    if (to < 0 || !col) return;
    const amt = Math.round(Number(p.amount) || 0), detail = String(p.detail || "");
    col[to] = (Number(col[to]) || 0) + amt;
    items.push({ id: p.id, key: p.key, staffIdx: to, amount: amt, detail, ...(p._legacyId ? { _legacyId: p._legacyId } : {}) });
    const u = Object.values(unknownMap || {}).find(x => (x.items || []).some(it => it.id === p.id));
    if (u) {
      u.items = (u.items || []).filter(it => it.id !== p.id);
      u.values[p.key] -= amt;
      u.total -= Math.abs(amt);
      u.rowCount--;
    }
    moved.push({ from: -1, fromName: p.ownerName || "", to, key: p.key, amt, detail });
  });
  return moved;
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
  const holderOf = cardHolderOf(dayItems);
  /** @type {HniApprovedCard[]} */
  const moved = [];
  if (!Array.isArray(items) || !sums) return moved;
  items.forEach(it => {
    if (!it) return;
    const to = holderOf(it), from = Number(it.staffIdx), col = sums[it.key];
    if (to < 0 || to === from || !col) return;
    const amt = Math.round(Number(it.amount) || 0);
    col[from] = (Number(col[from]) || 0) - amt;
    col[to] = (Number(col[to]) || 0) + amt;
    it.staffIdx = to;
    moved.push({ from, to, key: it.key, amt, detail: String(it.detail || "") });
  });
  return moved;
}
