import { BM_ROWS } from "../pure/app-constants.js";
import { activeCkDvDetailDay, cardPickCtx, setActiveCkDvDetailDay, setCardPickCtx } from "../state/reports-import.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog, blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { getActiveStaffSelfEditIdx, getStaffEditBlockReason, isStaffCloudAccount, openStaffErpUnlockModal } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { escXml } from "../print-export-storage/03-export-excel-json.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { cleanIdStr, cleanTextCap, sanitizeCardClaimList, sanitizeCardPool } from "../pure/data-sanitize.js";
import { clearMgrTouchedStaffOverlays, openUploadModal } from "./01-upload-parse-files.js";
import { currentMonth, currentYear } from "../state/core.js";
import { fmt } from "../pure/format-vn.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { renderCkDvDetailModal } from "./12-ckdv-claims.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { renderApp } from "../render-views/02-render-views.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

// ==================== POPUP XEM CHI TIẾT BÁO CÁO CK DV (CHỈ ĐỌC — KHÔNG SỬA TAY) ====================

export function openCkDvDetailModal(dayNum, presetQuery) {
  // NV quầy được XEM (chỉ đọc) danh sách CK DV đã nạp để tự đối soát số nhập tay của mình
  if (isStaffCloudAccount() && getActiveStaffSelfEditIdx(getMonthKey(), dayNum) < 0) {
    if (typeof openStaffErpUnlockModal === "function") openStaffErpUnlockModal(true);
    return;
  }
  setActiveCkDvDetailDay(dayNum);
  const sEl = document.getElementById("ckDvDetailSearch");
  if (sEl) sEl.value = presetQuery || "";
  renderCkDvDetailModal();
  document.getElementById("ckDvDetailModal").classList.add("open");
}

export function closeCkDvDetailModal() {
  setActiveCkDvDetailDay(null);
  document.getElementById("ckDvDetailModal").classList.remove("open");
}

export function reuploadCkDvFromModal() {
  const dayNum = activeCkDvDetailDay;
  if (!dayNum) return;
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa. Hãy mở khóa ngày trước khi Upload lại file CK DV!`);
    return;
  }
  closeCkDvDetailModal();
  openUploadModal(dayNum, "ck_dv");
}

// ==================== NV NHẬN KHOẢN THẺ DO NV KHÁC LÊN HỘ (QUẢN LÝ DUYỆT SAU) ====================
export function ensureCardClaimsArr(d) {
  if (!Array.isArray(d.cardClaims) || d.cardClaims.length !== 9) d.cardClaims = Array.from({ length: 9 }, (_, s) => sanitizeCardClaimList(d.cardClaims?.[s], s));
  for (let s = 0; s < 9; s++) if (!Array.isArray(d.cardClaims[s])) d.cardClaims[s] = [];
}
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
// Danh sách khoản để chọn: khoản đã nạp vào bảng (cardItems) + khoản chỉ có trong báo cáo chung (NV đứng tên chưa nạp)
export function getCardPickItems(d) {
  const items = (Array.isArray(d?.cardItems) ? d.cardItems : []).filter(it => it && it.id).map(it => ({ ...it, poolOnly: false }));
  const ids = new Set(items.map(it => it.id));
  (Array.isArray(d?.cardPool) ? d.cardPool : []).forEach(p => {
    if (!p || !p.id || ids.has(p.id)) return;
    ids.add(p.id);
    items.push({ id: p.id, key: p.key, staffIdx: Number.isInteger(Number(p.owner)) ? Number(p.owner) : -1, amount: p.amount, detail: p.detail, ownerName: p.ownerName || "", poolOnly: true });
  });
  return items;
}
export function getPendingCardClaimState(d) {
  const adjVals = {};
  const list = [];
  const items = getCardPickItems(d);
  if (!items.length || !Array.isArray(d?.cardClaims)) return { adjVals, list, byId: {} };
  const itemById = new Map();
  items.forEach(x => { if (x && x.id && !itemById.has(x.id)) itemById.set(x.id, x); });
  const byId = {};
  for (let s = 0; s < 9; s++) {
    (Array.isArray(d.cardClaims[s]) ? d.cardClaims[s] : []).forEach(c => {
      const it = itemById.get(c.id);
      if (!it || Number(it.staffIdx) === s) return; // đã được duyệt / gán cho chính NV này / mất khoản -> bỏ qua
      // khoản đã nạp vào bảng: trừ tạm khỏi NV đang giữ; khoản chỉ có trong báo cáo chung: chỉ cộng tạm cho NV xin nhận
      const holder = it.poolOnly ? -1 : Number(it.staffIdx);
      (byId[c.id] = byId[c.id] || []).push({ slot: s, from: holder, ts: Number(c.ts) || 0, id: c.id, item: it });
    });
  }
  Object.values(byId).forEach(arr => {
    arr.sort((a, b) => a.ts - b.ts || a.slot - b.slot);
    arr.forEach((c, i) => {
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
export function getPendingCardAdjByStaff(d) {
  const out = Array(9).fill(0);
  const { adjVals } = getPendingCardClaimState(d);
  Object.keys(adjVals).forEach(k => adjVals[k].forEach((v, s) => { out[s] += v; }));
  return out;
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
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
        <h3 id="cardPickTitle" style="margin:0; color:#1d4ed8;">💳 Khoản thanh toán thẻ trong ngày</h3>
        <button type="button" class="btn-white btn-sm" style="border:1px solid var(--border);" data-act-click="closeCardPickModal()">✕ Đóng</button>
      </div>
      <p id="cardPickSub" style="margin:0 0 8px; color:var(--muted); font-size:13px;"></p>
      <div style="display:flex; gap:8px; margin-bottom:8px; flex-wrap:wrap; align-items:center;">
        <input type="text" id="cardPickSearch" placeholder="🔍 Tìm theo nội dung, mã giao dịch, số tiền hoặc tên NV..." data-act-input="debouncedRenderCardPickModal()" style="flex:1 1 260px; padding:6px 10px; border-radius:6px;" />
        <label id="cardPickPendWrap" style="font-size:13px; display:flex; gap:5px; align-items:center;"><input type="checkbox" id="cardPickOnlyPending" data-act-change="setCardPickOnlyPending(this.checked)" /> Chỉ hiện yêu cầu chờ duyệt</label>
      </div>
      <div class="card-pick-scroll" style="max-height:52vh; overflow:auto; border:1px solid var(--border); border-radius:6px;">
        <table>
          <thead><tr><th style="width:38px;">STT</th><th style="width:150px;">Hình thức</th><th class="left">Nội dung / chi tiết giao dịch</th><th style="width:110px;">Số tiền</th><th style="width:130px;">NV đang giữ</th><th style="width:190px;">Nhận khoản / duyệt</th></tr></thead>
          <tbody id="cardPickTbody"></tbody>
        </table>
      </div>
      <div id="cardPickFooter" style="margin-top:9px; padding:8px 10px; background:#f8fafc; border:1px solid var(--border); border-radius:6px; font-size:13px; font-weight:600; display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px;"></div>
      <div class="modal-footer"><button type="button" class="btn-white" style="border:1px solid var(--border);" data-act-click="closeCardPickModal()">Đóng</button></div>
    </div>`);
  document.body.appendChild(el);
  return el;
}
export function openCardPickModal(dayNum, onlyPending) {
  if (isStaffCloudAccount() && getActiveStaffSelfEditIdx(getMonthKey(), dayNum) < 0) {
    if (typeof openStaffErpUnlockModal === "function") openStaffErpUnlockModal(true);
    return;
  }
  const el = ensureCardPickModalEl();
  setCardPickCtx({ dayNum, onlyPending: !!onlyPending });
  const s = document.getElementById("cardPickSearch"); if (s) s.value = "";
  const op = document.getElementById("cardPickOnlyPending"); if (op) op.checked = !!onlyPending;
  renderCardPickModal();
  el.classList.add("open");
}
export function closeCardPickModal() {
  setCardPickCtx(null);
  const el = document.getElementById("cardPickModal");
  if (el) el.classList.remove("open");
}
export function renderCardPickModal() {
  if (!cardPickCtx) return;
  const { dayNum } = cardPickCtx;
  const m = ensureMonth(); const d = m.days[dayNum];
  if (!d) return;
  const isStaff = isStaffCloudAccount();
  const mySlot = isStaff ? getActiveStaffSelfEditIdx(getMonthKey(), dayNum) : -1;
  const staffCardBlk = isStaff ? getStaffEditBlockReason(dayNum) : null;
  const locked = isDayLocked(dayNum) || !!staffCardBlk;
  const st = getPendingCardClaimState(d);
  const items = getCardPickItems(d);
  const nameOf = s => (s >= 0 && s <= 8) ? getDayStaffName(m, dayNum, s) : "?";
  const ownerLabel = it => it.poolOnly
    ? `${escXml((it.staffIdx >= 0 ? nameOf(it.staffIdx) : "") || it.ownerName || "Chưa rõ NV")}<br><small style="color:#b45309;">(chưa nạp vào bảng)</small>`
    : escXml(nameOf(Number(it.staffIdx)));
  const labelOf = k => (BM_ROWS.find(r => r.key === k) || {}).label || k;
  const pendWrap = document.getElementById("cardPickPendWrap"); if (pendWrap) pendWrap.style.display = isStaff ? "none" : "";
  document.getElementById("cardPickTitle").textContent = `💳 Khoản thanh toán thẻ — Ngày ${dayNum}/${currentMonth}/${currentYear}`;
  setHtml(document.getElementById("cardPickSub"), isStaff
    ? (mySlot < 0 ? "Nhập Mã NV để chọn khoản của bạn." : `Tìm khoản thẻ do <strong>nhân viên khác lên hộ</strong> cho bạn rồi tích <strong>"Của tôi"</strong>: số tiền được tính tạm ngay vào phần chốt tiền của bạn (và trừ tạm khỏi người đang giữ). Quản lý sẽ duyệt sau để chốt chính thức.`)
    : `Các yêu cầu <strong>⏳ chờ duyệt</strong>: bấm <strong>✓ Duyệt</strong> để chuyển hẳn khoản sang NV xin nhận (tự trừ khỏi NV đang giữ), hoặc <strong>✕ Từ chối</strong> để trả khoản về như cũ.`);
  const q = stripAccentsVN((document.getElementById("cardPickSearch")?.value || "").trim());
  let rows = items.filter(it => it && it.id);
  if (!isStaff && cardPickCtx.onlyPending) rows = rows.filter(it => st.byId[it.id]);
  if (q) rows = rows.filter(it => {
    const hay = stripAccentsVN(`${it.detail || ""} ${labelOf(it.key)} ${nameOf(it.staffIdx)} ${it.ownerName || ""} ${Math.round(Number(it.amount) || 0)}`);
    return q.split(/\s+/).every(tk => hay.includes(tk.replace(/[.,]/g, "")) || hay.replace(/[.,]/g, "").includes(tk.replace(/[.,]/g, "")));
  });
  // khoản có yêu cầu lên đầu
  // NV quầy — khoản đang xin nhận lên đầu, rồi đến khoản của NV khác (để tích), khoản của chính mình xuống cuối
  const rankOf = it => (st.byId[it.id] ? 2 : 0) + ((isStaff && Number(it.staffIdx) !== mySlot) ? 1 : 0);
  rows.sort((a, b) => rankOf(b) - rankOf(a));
  const tbody = document.getElementById("cardPickTbody");
  setHtml(tbody, rows.length ? rows.map((it, i) => {
    const claims = st.byId[it.id] || [];
    const owner = Number(it.staffIdx);
    let act = "";
    if (isStaff) {
      if (mySlot < 0) act = "—";
      else if (owner === mySlot) act = `<span class="ck-claim-chip is-mine">✔ Của bạn</span>`;
      else {
        const mine = (Array.isArray(d.cardClaims?.[mySlot]) ? d.cardClaims[mySlot] : []).some(c => c.id === it.id);
        const others = claims.filter(c => c.slot !== mySlot);
        act = `<label class="ck-claim-me"><input type="checkbox" ${mine ? "checked" : ""} ${locked ? "disabled" : ""} data-act-change="toggleMyCardClaim(${dayNum}, '${escXml(it.id)}', this)"> Của tôi (lên hộ)</label>`
          + others.map(c => `<span class="ck-claim-chip">⏳ ${escXml(nameOf(c.slot))} xin nhận</span>`).join("");
      }
    } else {
      act = claims.map(c => `<div class="card-claim-req ${c.dup ? "is-dup" : ""}">⏳ <strong>${escXml(nameOf(c.slot))}</strong> xin nhận${c.dup ? (c.counted ? " (tính tạm)" : " (trùng)") : ""}
          <span style="display:inline-flex; gap:3px;"><button type="button" class="btn-green btn-sm" ${locked ? "disabled" : ""} data-act-click="managerDecideCardClaim(${dayNum}, ${c.slot}, '${escXml(it.id)}', true)">✓ Duyệt</button><button type="button" class="btn-white btn-sm" style="border:1px solid #fca5a5; color:#b91c1c;" ${locked ? "disabled" : ""} data-act-click="managerDecideCardClaim(${dayNum}, ${c.slot}, '${escXml(it.id)}', false)">✕ Từ chối</button></span></div>`).join("") || `<span style="color:#94a3b8;">—</span>`;
    }
    const rowCls = claims.length ? (claims.some(c => c.dup) ? "ck-row-dup" : "card-row-pending") : (isStaff && owner === mySlot ? "ck-row-mine" : "");
    return `<tr class="${rowCls}">
      <td class="center">${i + 1}</td>
      <td class="left">${escXml(labelOf(it.key))}</td>
      <td class="left" style="white-space:normal; word-break:break-word;">${escXml(it.detail || "(Không có mô tả)")}</td>
      <td><strong>${fmt(it.amount)}</strong></td>
      <td class="left">${ownerLabel(it)}</td>
      <td class="left">${act}</td>
    </tr>`;
  }).join("") : `<tr><td colspan="6" class="center" style="padding:16px; color:var(--muted);">${items.length ? "Không có khoản phù hợp." : "Chưa nạp báo cáo thanh toán thẻ cho ngày này."}</td></tr>`);
  const foot = document.getElementById("cardPickFooter");
  if (isStaff && mySlot >= 0) {
    const myClaims = st.list.filter(c => c.slot === mySlot);
    const sum = myClaims.filter(c => c.counted).reduce((a, c) => a + Math.round(Number(c.item.amount) || 0), 0);
    setHtml(foot, `<span>Bạn đang xin nhận <strong>${myClaims.length}</strong> khoản: <strong style="color:#1d4ed8;">${fmt(sum)} đ</strong> (đã tính tạm vào chốt tiền của bạn)</span><span style="color:#b45309;">⏳ Chờ Quản lý duyệt</span>`);
  } else {
    const ids = Object.keys(st.byId);
    const dup = Object.values(st.byId).filter(a => a.length > 1).length;
    setHtml(foot, `<span>⏳ Yêu cầu chờ duyệt: <strong>${ids.length}</strong> khoản${dup ? ` • <span style="color:#b91c1c;">⚠ ${dup} khoản bị 2 NV cùng xin</span>` : ""}</span><span>Tổng ${items.length} khoản thẻ trong ngày</span>`);
  }
}
export async function toggleMyCardClaim(dayNum, id, el) {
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
  let it = getCardPickItems(d).find(x => x && x.id === id);
  if (!it || Number(it.staffIdx) === slot) { revert(); return; }
  ensureCardClaimsArr(d);
  const mine = d.cardClaims[slot].some(c => c.id === id);
  let amt = Math.round(Number(it.amount) || 0);
  let name = getDayStaffName(m, dayNum, slot);
  let ownerName = (Number(it.staffIdx) >= 0 ? getDayStaffName(m, dayNum, it.staffIdx) : "") || it.ownerName || "NV khác";
  if (!mine) {
    const others = (getPendingCardClaimState(d).byId[id] || []).filter(c => c.slot !== slot);
    if (others.length) {
      const names = others.map(c => { const stf = getEffectiveStaffForDay(m, dayNum, c.slot); return stf.name; }).join(", ");
      if (!(await uiConfirm(`⚠️ Nhân viên ${names} đã xin nhận khoản thẻ này:\n${fmt(amt)} đ • ${it.detail || ""}\n\nBạn có muốn thay đổi (xin nhận khoản này là của bạn) không?\nKhoản sẽ bị đánh dấu TRÙNG để Quản lý quyết định.`))) { revert(); return; }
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
      it = getCardPickItems(d).find(x => x && x.id === id);
      if (!it || Number(it.staffIdx) === slot) { revert(); renderCardPickModal(); return; }
      ensureCardClaimsArr(d);
      if (d.cardClaims[slot].some(c => c.id === id) !== mine) { revert(); renderCardPickModal(); return; }
      amt = Math.round(Number(it.amount) || 0);
      name = getDayStaffName(m, dayNum, slot);
      ownerName = (Number(it.staffIdx) >= 0 ? getDayStaffName(m, dayNum, it.staffIdx) : "") || it.ownerName || "NV khác";
    }
  }
  pushUndoState(`${mine ? "Bỏ" : "Xin nhận"} khoản thẻ ${fmt(amt)}đ (${name})`, null, dayNum);
  const nowTs = (typeof getCloudNowMs === "function" ? getCloudNowMs() : Date.now());
  if (mine) d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
  else d.cardClaims[slot].push({ id, from: Number(it.staffIdx), ts: nowTs });
  d.splitBM = null; d.splitDV = null;
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  addDayActivityLog(dayNum, `💳 ${name} ${mine ? "bỏ xin nhận" : "xin nhận"} khoản thẻ ${fmt(amt)}đ do ${ownerName} lên hộ (chờ QL duyệt)`);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCardPickModal();
}
export async function managerDecideCardClaim(dayNum, slot, id, approve, noAsk) {
  if (blockIfStaffCloudAccount("Duyệt khoản thẻ lên hộ")) return;
  let m = ensureMonth(); let d = m.days[dayNum];
  if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return; }
  ensureCardClaimsArr(d);
  const claim = d.cardClaims[slot].find(c => c.id === id);
  if (!claim) return;
  const refreshAfterConfirm = () => {
    m = ensureMonth(); d = m.days[dayNum];
    if (!d || isDayLocked(dayNum)) { uiAlert("Ngày đã khóa sổ — mở khóa trước khi duyệt."); return false; }
    ensureCardClaimsArr(d);
    if (!d.cardClaims[slot].some(c => c.id === id)) { renderCardPickModal(); return false; }
    return true;
  };
  let toName = getDayStaffName(m, dayNum, slot);
  let pickIt = getCardPickItems(d).find(x => x && x.id === id);
  if (pickIt && pickIt.poolOnly && Number(pickIt.staffIdx) !== slot) {
    // khoản chỉ có trong báo cáo chung (NV đứng tên chưa nạp) -> duyệt = đưa thẳng vào cột NV xin nhận
    let amt = Math.round(Number(pickIt.amount) || 0);
    let ownerTxt = (pickIt.staffIdx >= 0 ? getDayStaffName(m, dayNum, pickIt.staffIdx) : "") || pickIt.ownerName || "NV khác";
    if (approve) {
      if (!noAsk) {
        if (!(await uiConfirm(`Duyệt khoản thẻ ${fmt(amt)} đ (${ownerTxt} lên hộ, chưa nạp vào bảng) cho ${toName}?\n${pickIt.detail || ""}\n\n• Ô thẻ của ${toName} cộng ${fmt(amt)} đ\n• Khi ${ownerTxt} nạp báo cáo, khoản này tự bỏ qua (không tính 2 lần)`))) return;
        if (!refreshAfterConfirm()) return;
        pickIt = getCardPickItems(d).find(x => x && x.id === id);
        if (!pickIt || !pickIt.poolOnly || Number(pickIt.staffIdx) === slot) { renderCardPickModal(); return; }
        amt = Math.round(Number(pickIt.amount) || 0);
        ownerTxt = (pickIt.staffIdx >= 0 ? getDayStaffName(m, dayNum, pickIt.staffIdx) : "") || pickIt.ownerName || "NV khác";
        toName = getDayStaffName(m, dayNum, slot);
      }
      pushUndoState(`Duyệt khoản thẻ ${fmt(amt)}đ → ${toName}`, null, dayNum);
      if (!Array.isArray(d.vals[pickIt.key])) d.vals[pickIt.key] = Array(9).fill(0);
      d.vals[pickIt.key][slot] = (Number(d.vals[pickIt.key][slot]) || 0) + amt;
      if (!Array.isArray(d.cardItems)) d.cardItems = [];
      d.cardItems.push({ id: pickIt.id, key: pickIt.key, staffIdx: slot, amount: amt, detail: pickIt.detail || "" });
      for (let s = 0; s < 9; s++) d.cardClaims[s] = d.cardClaims[s].filter(c => c.id !== id);
      clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
      addDayActivityLog(dayNum, `✅ QL duyệt khoản thẻ ${fmt(amt)}đ (${ownerTxt} lên hộ) → ${toName}`);
    } else {
      if (!noAsk) {
        if (!(await uiConfirm(`Từ chối yêu cầu của ${toName} nhận khoản thẻ ${fmt(amt)} đ?`))) return;
        if (!refreshAfterConfirm()) return;
        toName = getDayStaffName(m, dayNum, slot);
      }
      pushUndoState(`Từ chối khoản thẻ ${fmt(amt)}đ của ${toName}`, null, dayNum);
      d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
      clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]); // máy QL khác không gộp lại yêu cầu đã từ chối
      addDayActivityLog(dayNum, `✕ QL từ chối ${toName} nhận khoản thẻ ${fmt(amt)}đ`);
    }
    d.splitBM = null; d.splitDV = null;
    if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
    saveDB(`${getMonthKey()}/day/${dayNum}`); renderApp(); renderCardPickModal();
    return;
  }
  let it = (d.cardItems || []).find(x => x && x.id === id);
  if (!it || Number(it.staffIdx) === slot) {
    d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
    clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
    saveDB(`${getMonthKey()}/day/${dayNum}`); renderApp(); renderCardPickModal();
    return;
  }
  let amt = Math.round(Number(it.amount) || 0);
  let fromIdx = Number(it.staffIdx);
  let fromName = getDayStaffName(m, dayNum, fromIdx);
  if (approve) {
    if (!noAsk) {
      if (!(await uiConfirm(`Duyệt chuyển khoản thẻ ${fmt(amt)} đ từ ${fromName} sang ${toName}?\n${it.detail || ""}\n\n• Ô thẻ của ${fromName} tự trừ ${fmt(amt)} đ\n• Ô thẻ của ${toName} tự cộng ${fmt(amt)} đ`))) return;
      if (!refreshAfterConfirm()) return;
      it = (d.cardItems || []).find(x => x && x.id === id);
      if (!it || Number(it.staffIdx) === slot) {
        d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
        clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]);
        saveDB(`${getMonthKey()}/day/${dayNum}`); renderApp(); renderCardPickModal();
        return;
      }
      amt = Math.round(Number(it.amount) || 0);
      fromIdx = Number(it.staffIdx);
      fromName = getDayStaffName(m, dayNum, fromIdx);
      toName = getDayStaffName(m, dayNum, slot);
    }
    pushUndoState(`Duyệt khoản thẻ ${fmt(amt)}đ ${fromName} → ${toName}`, null, dayNum);
    const k = it.key;
    if (!Array.isArray(d.vals[k])) d.vals[k] = Array(9).fill(0);
    d.vals[k][fromIdx] = (Number(d.vals[k][fromIdx]) || 0) - amt;
    d.vals[k][slot] = (Number(d.vals[k][slot]) || 0) + amt;
    it.staffIdx = slot;
    // khoản đã có chủ mới -> mọi yêu cầu khác về khoản này hết hiệu lực
    for (let s = 0; s < 9; s++) d.cardClaims[s] = d.cardClaims[s].filter(c => c.id !== id);
    clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [fromIdx, slot]);
    addDayActivityLog(dayNum, `✅ QL duyệt khoản thẻ ${fmt(amt)}đ: ${fromName} → ${toName}`);
  } else {
    if (!noAsk) {
      if (!(await uiConfirm(`Từ chối yêu cầu của ${toName} nhận khoản thẻ ${fmt(amt)} đ?\nKhoản vẫn thuộc ${fromName}.`))) return;
      if (!refreshAfterConfirm()) return;
      toName = getDayStaffName(m, dayNum, slot);
    }
    pushUndoState(`Từ chối khoản thẻ ${fmt(amt)}đ của ${toName}`, null, dayNum);
    d.cardClaims[slot] = d.cardClaims[slot].filter(c => c.id !== id);
    clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [slot]); // V14.1
    addDayActivityLog(dayNum, `✕ QL từ chối ${toName} nhận khoản thẻ ${fmt(amt)}đ (giữ cho ${fromName})`);
  }
  d.splitBM = null; d.splitDV = null;
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCardPickModal();
}

// ô "Chỉ hiện khoản chờ duyệt" trong bảng chọn Thẻ.
export function setCardPickOnlyPending(checked) {
  if (cardPickCtx) cardPickCtx.onlyPending = checked;
  renderCardPickModal();
}
