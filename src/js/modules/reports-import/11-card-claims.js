// @chunk reports
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { isDayLocked } from "../core/02-month-day-calc.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { cleanIdStr, cleanTextCap, sanitizeCardPool } from "../pure/data-sanitize.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { fmt } from "../pure/format-vn.js";
import { activeCkDvDetailDay, setActiveCkDvDetailDay, setCardPickCtx, setCkDvOnlyUnclaimedFilter } from "../state/reports-import.js";
import { openStaffErpUnlockModal } from "../undo-auth-admin/06-get-staff-edit-block-reason.js";
import { ensureCardClaimsArr, getCardPickItems } from "./00-reports-core-helpers.js";
import { openUploadModal } from "./01-upload-parse-files.js";
import { matchStaffIndex } from "./05-staff-matching-p2.js";
import { renderCkDvDetailModal } from "./12-ckdv-claims.js";

// ==================== POPUP XEM CHI TIẾT BÁO CÁO CK DV (CHỈ ĐỌC — KHÔNG SỬA TAY) ====================

/** @param {number} dayNum @param {string} [presetQuery] @param {boolean} [onlyUnclaimed] */
export function openCkDvDetailModal(dayNum, presetQuery, onlyUnclaimed) {
  // NV quầy được XEM (chỉ đọc) danh sách CK DV đã nạp để tự đối soát số nhập tay của mình
  if (isStaffCloudAccount() && getActiveStaffSelfEditIdx(getMonthKey(), dayNum) < 0) {
    if (typeof openStaffErpUnlockModal === "function") openStaffErpUnlockModal(true);
    return;
  }
  setActiveCkDvDetailDay(dayNum);
  const sEl = document.getElementById("ckDvDetailSearch");
  if (sEl) sEl.value = presetQuery || "";
  const wantUnclaimed = !isStaffCloudAccount() && !!onlyUnclaimed;
  setCkDvOnlyUnclaimedFilter(wantUnclaimed);
  const chkUnclaimed = document.getElementById("ckDvOnlyUnclaimed");
  if (chkUnclaimed) chkUnclaimed.checked = wantUnclaimed;
  const ckEl = document.getElementById("ckDvDetailModal");
  if (ckEl && ckEl.dataset) ckEl.dataset.targetMk = getMonthKey();
  renderCkDvDetailModal();
  if (ckEl) ckEl.classList.add("open");
}

export function closeCkDvDetailModal() {
  setActiveCkDvDetailDay(null);
  const ckEl = document.getElementById("ckDvDetailModal");
  if (ckEl) {
    if (ckEl.dataset) delete ckEl.dataset.targetMk;
    ckEl.classList.remove("open");
  }
}

export function reuploadCkDvFromModal() {
  const dayNum = activeCkDvDetailDay;
  if (!dayNum) return;
  const ckEl = document.getElementById("ckDvDetailModal");
  if (ckEl && ckEl.dataset && ckEl.dataset.targetMk && getMonthKey() !== ckEl.dataset.targetMk) {
    closeCkDvDetailModal();
    return;
  }
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa. Hãy mở khóa ngày trước khi Upload lại file CK DV!`);
    return;
  }
  closeCkDvDetailModal();
  openUploadModal(dayNum, "ck_dv");
}

// ==================== NV NHẬN KHOẢN THẺ DO NV KHÁC LÊN HỘ (QUẢN LÝ DUYỆT SAU) ====================
/** @param {HniDay} d @param {HniCardPoolItem[]} incoming */
export function mergeCardPoolInto(d, incoming) {
  if (!d) return 0;
  const legacyToNew = new Map();
  const detailById = new Map();
  const incomingById = new Map();
  (Array.isArray(incoming) ? incoming : []).forEach(it => {
    if (!it || typeof it !== "object") return;
    const id = cleanIdStr(it.id, 64);
    const leg = it._legacyId ? cleanIdStr(it._legacyId, 64) : "";
    if (id && leg && leg !== id && !legacyToNew.has(leg)) legacyToNew.set(leg, id);
    if (id && it.detail) detailById.set(id, cleanTextCap(it.detail, 220));
    if (id && !incomingById.has(id)) {
      const ow = Number(it.owner);
      incomingById.set(id, {
        owner: (Number.isInteger(ow) && ow >= 0 && ow <= 8) ? ow : -1,
        ownerName: cleanTextCap(String(it.ownerName || ""), 60)
      });
    }
  });
  let migrated = 0;
  const migratedIds = new Set();
  const curMapped = sanitizeCardPool(d.cardPool).map(x => {
    const newId = legacyToNew.get(x.id);
    if (newId) {
      migrated++;
      migratedIds.add(newId);
      return { ...x, id: newId, detail: detailById.get(newId) || x.detail, _wasLegacy: true };
    }
    return { ...x, _wasLegacy: false };
  });
  const curById = new Map();
  curMapped.forEach(x => {
    if (!x || !x.id) return;
    const prev = curById.get(x.id);
    if (!prev) {
      curById.set(x.id, x);
    } else {
      const prevNonLeg = !prev._wasLegacy;
      const xNonLeg = !x._wasLegacy;
      let winner = prev;
      if ((xNonLeg && x.owner >= 0) && !(prevNonLeg && prev.owner >= 0)) {
        winner = x;
      } else if (!(prev.owner >= 0) && x.owner >= 0) {
        winner = x;
      } else if (prev.owner < 0 && x.owner < 0 && xNonLeg && !prevNonLeg) {
        winner = x;
      }
      const other = winner === prev ? x : prev;
      const owner = winner.owner;
      let ownerName = winner.ownerName || "";
      if (!ownerName && owner >= 0) {
        if (other.owner === owner && other.ownerName) {
          ownerName = other.ownerName;
        } else {
          const incMeta = incomingById.get(x.id);
          if (incMeta && incMeta.owner === owner && incMeta.ownerName) ownerName = incMeta.ownerName;
        }
      }
      const detail = detailById.get(x.id) || (x.detail && x.detail.length > (prev.detail || "").length ? x.detail : prev.detail);
      curById.set(x.id, { ...winner, owner, ownerName, detail, _wasLegacy: prev._wasLegacy && x._wasLegacy });
    }
  });
  const cur = sanitizeCardPool(Array.from(curById.values()));
  let itemsOrClaimsMutated = false;
  if (legacyToNew.size) {
    if (Array.isArray(d.cardItems)) {
      const itemById = new Map();
      /** @type {{ detail?: any; id: any; key: string; staffIdx: number; amount: number; _wasLegacy?: boolean; _legacyId?: string }[]} */
      const collapsedItems = [];
      let cardItemsMutated = false;
      d.cardItems.forEach(it => {
        if (!it || typeof it !== "object") {
          cardItemsMutated = true;
          return;
        }
        const origId = it.id;
        const wasLegacy = !!(origId && legacyToNew.has(origId));
        const nid = wasLegacy ? legacyToNew.get(origId) : origId;
        if (wasLegacy) cardItemsMutated = true;
        const mapped = wasLegacy
          ? { ...it, id: nid, ...(detailById.has(nid) ? { detail: detailById.get(nid) } : {}) }
          : it;
        if (!nid) {
          collapsedItems.push(mapped);
          return;
        }
        if (!itemById.has(nid)) {
          const entry = { wasLegacy, idx: collapsedItems.length };
          itemById.set(nid, entry);
          collapsedItems.push(mapped);
        } else {
          cardItemsMutated = true;
          const prevEntry = itemById.get(nid);
          if (prevEntry.wasLegacy && !wasLegacy) {
            prevEntry.wasLegacy = false;
            collapsedItems[prevEntry.idx] = mapped;
          }
        }
      });
      if (cardItemsMutated) {
        d.cardItems = collapsedItems;
        itemsOrClaimsMutated = true;
      }
    }
    if (Array.isArray(d.cardClaims)) {
      for (let s = 0; s < d.cardClaims.length; s++) {
        if (!Array.isArray(d.cardClaims[s])) continue;
        const seenClaim = new Map();
        /** @type {{ id: any; from: number; ts: number }[]} */
        const nextClaims = [];
        let slotClaimsMutated = false;
        d.cardClaims[s].forEach(c => {
          if (!c || !c.id) {
            slotClaimsMutated = true;
            return;
          }
          const mappedId = legacyToNew.get(c.id) || c.id;
          if (mappedId !== c.id) slotClaimsMutated = true;
          const nextObj = mappedId !== c.id ? { ...c, id: mappedId } : c;
          if (!seenClaim.has(mappedId)) {
            seenClaim.set(mappedId, nextClaims.length);
            nextClaims.push(nextObj);
          } else {
            slotClaimsMutated = true;
            const idx = seenClaim.get(mappedId);
            const prevRaw = nextClaims[idx] && nextClaims[idx].ts;
            const curRaw = nextObj.ts;
            const prevTs = Number.isFinite(Number(prevRaw)) ? Number(prevRaw) : Infinity;
            const curTs = Number.isFinite(Number(curRaw)) ? Number(curRaw) : Infinity;
            if (curTs < prevTs) nextClaims[idx] = nextObj;
          }
        });
        if (slotClaimsMutated) {
          d.cardClaims[s] = nextClaims;
          itemsOrClaimsMutated = true;
        }
      }
    }
  }
  const curPoolById = new Map();
  cur.forEach(x => { if (x && x.id) curPoolById.set(x.id, x); });
  let added = migrated;
  sanitizeCardPool(incoming).forEach(it => {
    const existing = curPoolById.get(it.id);
    if (!existing) {
      cur.push(it);
      curPoolById.set(it.id, it);
      added++;
      return;
    }
    let updated = false;
    if (existing.owner < 0 && it.owner >= 0) {
      existing.owner = it.owner;
      existing.ownerName = it.ownerName;
      updated = true;
    } else if (!existing.ownerName && it.ownerName && (existing.owner < 0 || existing.owner === it.owner)) {
      existing.ownerName = it.ownerName;
      updated = true;
    }
    if (it.detail && it.detail !== existing.detail) {
      existing.detail = it.detail;
      updated = true;
    }
    if (updated && !migratedIds.has(it.id)) added++;
  });
  d.cardPool = cur.slice(0, 800);
  return added > 0 ? added : (itemsOrClaimsMutated ? 1 : 0);
}

export function ensureCardPickModalEl() {
  let el = document.getElementById("cardPickModal");
  if (el) return el;
  el = document.createElement("div");
  el.className = "modal-backdrop no-print";
  el.id = "cardPickModal";
  el.addEventListener("click", e => { if (e.target === el) closeCardPickModal(); });
  setHtml(el, `
    <div class="modal">
      <div class="u-d-flex_jc-space-between-cda5">
        <h3 id="cardPickTitle" class="u-m-0_c-1d4ed8">💳 Khoản thanh toán thẻ trong ngày</h3>
        <button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="closeCardPickModal()">✕ Đóng</button>
      </div>
      <p id="cardPickSub" class="u-m-0-0-8px_c-muted_fs-13px"></p>
      <div class="u-d-flex_g-8px_mb-8px_fw-w-dde9">
        <input type="text" id="cardPickSearch" placeholder="🔍 Tìm theo nội dung, mã giao dịch, số tiền hoặc tên NV..." data-act-input="debouncedRenderCardPickModal()" class="u-f-1-1-260px_p-6px-10px_br-6px" />
        <label id="cardPickPendWrap" class="u-d-flex u-fs-13px_g-5px_ai-center"><input type="checkbox" id="cardPickOnlyPending" data-act-change="setCardPickOnlyPending(this.checked)" /> Chỉ hiện yêu cầu chờ duyệt</label>
        <label id="cardPickUnassignedWrap" class="u-d-none u-fs-13px_g-5px_ai-center"><input type="checkbox" id="cardPickOnlyUnassigned" data-act-change="setCardPickOnlyUnassigned(this.checked)" /> Chỉ hiện chưa vào bảng</label>
      </div>
      <div id="cardPickBatchBar" class="u-d-none u-mb-8px_p-7px-10px_b-eff6-93fe"></div>
      <div class="card-pick-scroll u-mh-52vh_o-auto_b-1px-sol-0ce6">
        <table>
          <thead><tr><th class="u-w-38px">STT</th><th class="u-w-150px">Hình thức</th><th class="left">Nội dung / chi tiết giao dịch</th><th class="u-w-110px">Số tiền</th><th class="u-w-130px">NV đang giữ</th><th id="cardPickActTh" class="u-w-230px">Nhận khoản / duyệt</th></tr></thead>
          <tbody id="cardPickTbody"></tbody>
        </table>
      </div>
      <div id="cardPickFooter" class="u-mt-9px_p-8px-10px_b-f8fa-00a4"></div>
      <div class="modal-footer u-jc-space-between">
        <button type="button" class="btn-blue" id="btnReuploadCard" data-act-click="reuploadCardFromModal()">⬆ Nạp file Thẻ mới</button>
        <button type="button" class="btn-white u-b-1px-solid-border" data-act-click="closeCardPickModal()">Đóng</button>
      </div>
    </div>`);
  document.body.appendChild(el);
  return el;
}
export function closeCardPickModal() {
  setCardPickCtx(null);
  const el = document.getElementById("cardPickModal");
  if (el) el.classList.remove("open");
}
/**
 * @param {HniMonth} m
 * @param {HniDay} d
 * @param {number} dayNum
 * @param {HniCardPickItem} it
 * @param {number} owner
 * @param {HniPendingCardClaim[]} claims
 * @param {boolean} locked
 * @param {boolean} isStaff
 * @param {number} mySlot
 * @param {(slot: number) => string} nameOf
 * @param {number[]} assignSlots
 */
export function renderCardPickActionCell(m, d, dayNum, it, owner, claims, locked, isStaff, mySlot, nameOf, assignSlots) {
  const escId = escXml(cleanIdStr(it.id));
  if (isStaff) {
    if (mySlot < 0) return "—";
    if (owner === mySlot && !it.poolOnly) return `<span class="ck-claim-chip is-mine">✔ Của bạn</span>`;
    const mine = (Array.isArray(d.cardClaims?.[mySlot]) ? d.cardClaims[mySlot] : []).some(c => c.id === it.id);
    const others = claims.filter(c => c.slot !== mySlot);
    return `<label class="ck-claim-me"><input type="checkbox" ${mine ? "checked" : ""} ${locked ? "disabled" : ""} data-act-change="toggleMyCardClaim(${dayNum}, '${escId}', this)"> Của tôi (lên hộ)</label>`
      + others.map(c => `<span class="ck-claim-chip">⏳ ${escXml(nameOf(c.slot))} xin nhận</span>`).join("");
  }
  const pendHtml = claims.map(c => `<div class="card-claim-req ${c.dup ? "is-dup" : ""}">⏳ <strong>${escXml(nameOf(c.slot))}</strong> xin nhận${c.dup ? (c.counted ? " (tính tạm)" : " (trùng)") : ""}
          <span class="u-d-inline-flex_g-3px"><button type="button" class="btn-green btn-sm" ${locked ? "disabled" : ""} data-act-click="managerDecideCardClaim(${dayNum}, ${c.slot}, '${escId}', true)">✓ Duyệt</button><button type="button" class="btn-white btn-sm u-b-1px-solid-fca5a5_c-b91c1c" ${locked ? "disabled" : ""} data-act-click="managerDecideCardClaim(${dayNum}, ${c.slot}, '${escId}', false)">✕ Từ chối</button></span></div>`).join("");
  if (locked) return pendHtml || `<span class="u-c-94a3b8">—</span>`;

  const sugSlot = it.poolOnly ? resolvePoolCardSuggestedSlot(m, dayNum, it) : -1;
  const quickBtn = (it.poolOnly && sugSlot >= 0 && sugSlot <= 8)
    ? `<button type="button" class="btn-blue btn-sm" data-act-click="managerQuickAssignPoolCard(${dayNum}, '${escId}', ${sugSlot})" title="Nạp ngay khoản này vào cột của ${escXml(nameOf(sugSlot))}">＋ Nạp cho ${escXml(nameOf(sugSlot))}</button>`
    : "";
  const candSlots = it.poolOnly ? assignSlots : assignSlots.filter((s) => s !== owner);
  const opts = candSlots.map((s) => `<option value="${s}">${escXml(nameOf(s))}</option>`).join("");
  const selLbl = it.poolOnly ? (sugSlot >= 0 ? "＋ Gán NV khác…" : "＋ Gán NV…") : "⇄ Chuyển NV…";
  const selHtml = opts
    ? `<select class="ck-assign-sel card-assign-sel" aria-label="Gán khoản thẻ ${fmt(it.amount)} đồng cho nhân viên" data-act-change="managerAssignCard(${dayNum}, '${escId}', this)"><option value="">${selLbl}</option>${opts}</select>`
    : "";
  const unassignBtn = !it.poolOnly
    ? `<button type="button" class="btn-white btn-sm u-b-1px-solid-cbd5e1_c-475569" data-act-click="managerUnassignCardItem(${dayNum}, '${escId}')" title="Gỡ khoản này khỏi ${escXml(nameOf(owner))} về lại danh sách chưa gán">✕ Gỡ</button>`
    : "";
  return `${pendHtml}<div class="card-owner-row${pendHtml ? " has-pending" : ""}">${quickBtn}${selHtml}${unassignBtn}</div>`;
}

// Gợi ý cột nhân viên cho khoản thẻ trong cardPool dựa trên chủ sở hữu hoặc tên thu ngân khớp bảng nhân sự.
/**
 * @param {HniMonth} m
 * @param {number} dayNum
 * @param {HniCardPickItem} it
 */
export function resolvePoolCardSuggestedSlot(m, dayNum, it) {
  if (!it || typeof it !== "object") return -1;
  const ow = Number(it.staffIdx);
  if (Number.isInteger(ow) && ow >= 0 && ow <= 8) return ow;
  const rawName = String(it.ownerName || "").trim();
  if (!rawName || !m) return -1;
  try {
    const idx = matchStaffIndex(rawName, m, dayNum);
    return (Number.isInteger(idx) && idx >= 0 && idx <= 8) ? idx : -1;
  } catch {
    return -1;
  }
}

// Gán hoặc chuyển 1 khoản thẻ (trong cardPool chưa vào bảng hoặc trong cardItems) sang cột targetSlot.
/**
 * @param {HniMonth} m
 * @param {HniDay} d
 * @param {number} dayNum
 * @param {string} id
 * @param {number} targetSlot
 */
export function applyCardAssignmentToDay(m, d, dayNum, id, targetSlot) {
  const pickIt = getCardPickItems(d).find(x => x && x.id === id);
  if (!pickIt) return { ok: false };
  if (!pickIt.poolOnly && Number(pickIt.staffIdx) === targetSlot) return { ok: false };
  ensureCardClaimsArr(d);
  if (!Array.isArray(d.vals[pickIt.key])) d.vals[pickIt.key] = Array(9).fill(0);

  const touchedSlots = new Set([targetSlot]);
  for (let s = 0; s < 9; s++) {
    if (d.cardClaims[s].some(c => c && c.id === id)) {
      touchedSlots.add(s);
      d.cardClaims[s] = d.cardClaims[s].filter(c => c && c.id !== id);
    }
  }

  const amt = Math.round(Number(pickIt.amount) || 0);
  let fromIdx = -1;
  if (pickIt.poolOnly) {
    d.vals[pickIt.key][targetSlot] = (Number(d.vals[pickIt.key][targetSlot]) || 0) + amt;
    if (!Array.isArray(d.cardItems)) d.cardItems = [];
    d.cardItems.push({ id: pickIt.id, key: pickIt.key, staffIdx: targetSlot, amount: amt, detail: pickIt.detail || "" });
  } else {
    const cardIt = (d.cardItems || []).find(x => x && x.id === id);
    if (!cardIt) return { ok: false };
    fromIdx = Number(cardIt.staffIdx);
    if (Number.isInteger(fromIdx) && fromIdx >= 0 && fromIdx <= 8) {
      d.vals[cardIt.key][fromIdx] = (Number(d.vals[cardIt.key][fromIdx]) || 0) - amt;
      touchedSlots.add(fromIdx);
    }
    d.vals[cardIt.key][targetSlot] = (Number(d.vals[cardIt.key][targetSlot]) || 0) + amt;
    cardIt.staffIdx = targetSlot;
  }

  if (Array.isArray(d.cardPool)) {
    const cleanTo = cleanTextCap(getDayStaffName(m, dayNum, targetSlot), 60);
    d.cardPool.forEach(p => {
      if (p && p.id === id) {
        p.owner = targetSlot;
        p.ownerName = cleanTo;
      }
    });
  }
  return {
    ok: true,
    amt,
    key: pickIt.key,
    fromIdx,
    targetSlot,
    poolOnly: !!pickIt.poolOnly,
    detail: pickIt.detail || "",
    touchedSlots: Array.from(touchedSlots)
  };
}

/** @param {HniDay} d @param {string} id @param {number} slot */
export function getOtherCardClaimants(d, id, slot) {
  /** @type {number[]} */
  const out = [];
  if (!Array.isArray(d?.cardClaims)) return out;
  for (let s = 0; s < 9; s++) {
    if (s === slot) continue;
    if (Array.isArray(d.cardClaims[s]) && d.cardClaims[s].some(c => c && c.id === id)) out.push(s);
  }
  return out;
}
