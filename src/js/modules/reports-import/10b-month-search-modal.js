// @chunk reports
// Tách từ 10-month-search-card-detail.js (V21.2): hộp thoại Tìm trong tháng — mở / đóng, ô nhập, nhóm lọc, hiện kết quả và nhảy tới ô.
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { fmt } from "../pure/format-vn.js";
import { switchTab } from "../render-views/02-render-views.js";
import { currentMonth, currentYear } from "../state/core.js";
import { expandPaymentGroups, setShowZeroPaymentRows } from "../state/render.js";
import { monthSearchCategory, monthSearchDebounceTimer, monthSearchDisplayLimit, monthSearchLastResults, monthSearchPresetMode, setMonthSearchCategoryValue, setMonthSearchDebounceTimer, setMonthSearchDisplayLimit, setMonthSearchLastResults, setMonthSearchPresetMode } from "../state/reports-import.js";
import { openDayLogModal } from "../render-views/08-day-log-modal.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { buildMonthSearchCorpus, compileSearchTokens, doesItemMatchMonthSearch, highlightSearchText, prepareHighlightTokens } from "./10-month-search-card-detail.js";
import { openCardDetailModal } from "./10b-card-detail-modal.js";
import { openCkDvDetailModal } from "./11-card-claims.js";
import { openBccsCcqModal } from "./17-import-commit-rows-p2.js";
import { mustEl } from "../core/dom.js";

/** @param {string} [presetQuery] */
export function openMonthSearchModal(presetQuery) {
  if (blockIfStaffCloudAccount("Tìm kiếm giao dịch toàn tháng")) return;
  flushActiveInputBeforeAction();
  const m = ensureMonth();
  const daysInM = new Date(currentYear, currentMonth, 0).getDate();
  const ttl = document.getElementById("monthSearchTitle");
  if (ttl) ttl.textContent = `🔍 TÌM KIẾM GIAO DỊCH TOÀN THÁNG — THÁNG ${String(currentMonth).padStart(2, "0")}/${currentYear} (1 → ${daysInM})`;

  const stSel = document.getElementById("monthSearchStaffSel");
  if (stSel) {
    const prevVal = stSel.value || "all";
    setHtml(stSel, `<option value="all">👥 Tất cả nhân viên</option>` +
      m.staff.map((st, idx) => `<option value="${idx}">#${idx + 1} ${escXml(st.name)}</option>`).join(""));
    stSel.value = prevVal;
  }

  const fromEl = document.getElementById("monthSearchFromDay");
  const toEl = document.getElementById("monthSearchToDay");
  if (fromEl) { fromEl.max = String(daysInM); fromEl.value = "1"; }
  if (toEl) { toEl.max = String(daysInM); toEl.value = String(daysInM); }

  const inp = document.getElementById("monthSearchInput");
  if (inp && typeof presetQuery === "string") {
    inp.value = presetQuery;
  }
  setMonthSearchCategoryValue("all");
  setMonthSearchPresetMode("");
  setMonthSearchDisplayLimit(200);
  updateMonthSearchCatButtons();
  updateMonthSearchClearBtn();
  renderMonthSearchResults();
  mustEl("monthSearchModal").classList.add("open");
  setTimeout(() => {
    if (inp) { inp.focus(); inp.select(); }
  }, 40);
}
export function closeMonthSearchModal() {
  if (monthSearchDebounceTimer) {
    clearTimeout(monthSearchDebounceTimer);
    setMonthSearchDebounceTimer(null);
  }
  mustEl("monthSearchModal").classList.remove("open");
}
export function updateMonthSearchClearBtn() {
  const inp = document.getElementById("monthSearchInput");
  const btn = document.getElementById("btnMonthSearchClear");
  if (btn && inp) btn.style.display = inp.value.trim() ? "inline-flex" : "none";
}
export function onMonthSearchInput() {
  setMonthSearchPresetMode("");
  setMonthSearchDisplayLimit(200);
  updateMonthSearchClearBtn();
  if (monthSearchDebounceTimer) clearTimeout(monthSearchDebounceTimer);
  setMonthSearchDebounceTimer(setTimeout(() => {
    setMonthSearchDebounceTimer(null);
    renderMonthSearchResults();
  }, 150));
}
export function clearMonthSearchInput() {
  const inp = document.getElementById("monthSearchInput");
  if (inp) { inp.value = ""; inp.focus(); }
  setMonthSearchPresetMode("");
  setMonthSearchDisplayLimit(200);
  updateMonthSearchClearBtn();
  renderMonthSearchResults();
}
export function updateMonthSearchCatButtons() {
  document.querySelectorAll(".ms-cat-btn[data-mscat]").forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-mscat") === monthSearchCategory);
  });
}
/** @param {string} cat */
export function setMonthSearchCategory(cat) {
  setMonthSearchCategoryValue(cat);
  setMonthSearchDisplayLimit(200);
  if (cat !== "all") setMonthSearchPresetMode("");
  updateMonthSearchCatButtons();
  renderMonthSearchResults();
}
/** @param {string} mode */
export function applyMonthSearchQuickPreset(mode) {
  const inp = document.getElementById("monthSearchInput");
  if (inp) inp.value = "";
  updateMonthSearchClearBtn();
  setMonthSearchPresetMode(mode);
  setMonthSearchDisplayLimit(200);
  if (mode === "all_notes") setMonthSearchCategoryValue("note");
  else if (mode === "all_ckdv") setMonthSearchCategoryValue("ck_dv");
  else if (mode === "all_card") setMonthSearchCategoryValue("card");
  else setMonthSearchCategoryValue("all");
  updateMonthSearchCatButtons();
  renderMonthSearchResults();
}
export function loadMoreMonthSearchResults() {
  setMonthSearchDisplayLimit(monthSearchDisplayLimit + (200));
  renderMonthSearchResults();
}
export function renderMonthSearchResults() {
  const box = document.getElementById("monthSearchResultsBox");
  const sumBar = document.getElementById("monthSearchSummaryBar");
  if (!box || !sumBar) return;

  const daysInM = new Date(currentYear, currentMonth, 0).getDate();
  const rawQuery = (document.getElementById("monthSearchInput")?.value || "").trim();
  const staffFilter = document.getElementById("monthSearchStaffSel")?.value || "all";
  const fromD = Math.max(1, Math.min(daysInM, parseInt(document.getElementById("monthSearchFromDay")?.value, 10) || 1));
  const toD = Math.max(fromD, Math.min(daysInM, parseInt(document.getElementById("monthSearchToDay")?.value, 10) || daysInM));
  const exactAmt = !!(document.getElementById("chkMonthSearchExactAmt")?.checked);

  const corpus = buildMonthSearchCorpus();
  const staffFilterNum = staffFilter === "all" ? -999 : Number(staffFilter);
  const inRange = [];
  for (let i = 0; i < corpus.length; i++) {
    const item = corpus[i];
    if (item.day < fromD || item.day > toD) continue;
    if (staffFilterNum !== -999 && !(item.staffIdx === staffFilterNum || (Array.isArray(item.claimSlots) && item.claimSlots.includes(staffFilterNum)))) continue;
    inRange.push(item);
  }

  const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
  const compiledTokens = compileSearchTokens(tokens);
  let matchedAllCats = [];

  if (!rawQuery && !monthSearchPresetMode && staffFilter === "all" && monthSearchCategory === "all") {
    let cntCard = 0, cntCkDv = 0, cntVal = 0, cntNote = 0;
    for (let i = 0; i < inRange.length; i++) {
      const c = inRange[i].cat;
      if (c === "card") cntCard++;
      else if (c === "ck_dv") cntCkDv++;
      else if (c === "val") cntVal++;
      else if (c === "note") cntNote++;
    }
    /** @param {string} id @param {number} v */
    const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    setText("msCntAll", inRange.length);
    setText("msCntCard", cntCard);
    setText("msCntCkDv", cntCkDv);
    setText("msCntVal", cntVal);
    setText("msCntNote", cntNote);

    setHtml(sumBar, `<span>📊 Dữ liệu sẵn sàng tra soát Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}: <strong>${cntCard}</strong> khoản Thẻ/QR • <strong>${cntCkDv}</strong> bút toán CK DV • <strong>${cntVal}</strong> ô số liệu • <strong>${cntNote}</strong> ghi chú/nhật ký</span>`);
    setHtml(box, `
      <div class="u-p-26px-18px_ta-center_c-475569">
        <div class="u-fs-32px_mb-6px">🔍</div>
        <div class="u-fs-13px_fw-700_c-0f172a_mb-4px">Nhập số tiền, mã bút toán, tên nhân viên hoặc nội dung cần tìm ở ô phía trên</div>
        <div class="u-fs-13px_c-64748b">Hỗ trợ gõ nhanh: <strong>500k</strong>, <strong>1.5tr</strong>, <strong>2tr5</strong>, <strong>FT26...</strong> hoặc chọn bộ lọc 1 chạm bên dưới:</div>
        <div class="ms-quick-presets">
          <button type="button" class="btn-amber btn-sm" data-act-click="applyMonthSearchQuickPreset('high10m')">💰 Giao dịch ≥ 10 triệu</button>
          <button type="button" class="btn-purple btn-sm" data-act-click="applyMonthSearchQuickPreset('all_ckdv')">🏦 Tất cả bút toán CK DV (${cntCkDv})</button>
          <button type="button" class="btn-blue btn-sm" data-act-click="applyMonthSearchQuickPreset('all_card')">💳 Tất cả khoản Thẻ / QR (${cntCard})</button>
          <button type="button" class="btn-green btn-sm" data-act-click="applyMonthSearchQuickPreset('all_notes')">📝 Tất cả Ghi chú &amp; Nhật ký (${cntNote})</button>
        </div>
      </div>
    `);
    setMonthSearchLastResults([]);
    return;
  }

  if (monthSearchPresetMode === "high10m") {
    matchedAllCats = inRange.filter(item => item._amtNum !== null && item._amtNum >= 10000000);
  } else {
    matchedAllCats = inRange.filter(item => doesItemMatchMonthSearch(item, compiledTokens, exactAmt));
  }

  /** @type {Record<string, number>} */
  const counts = { all: matchedAllCats.length, card: 0, ck_dv: 0, val: 0, note: 0 };
  for (let i = 0; i < matchedAllCats.length; i++) {
    const c = matchedAllCats[i].cat;
    if (counts[c] !== undefined) counts[c]++;
  }
  /** @param {string} id @param {number} v */
  const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
  setText("msCntAll", counts.all);
  setText("msCntCard", counts.card);
  setText("msCntCkDv", counts.ck_dv);
  setText("msCntVal", counts.val);
  setText("msCntNote", counts.note);

  const filtered = (monthSearchCategory === "all")
    ? matchedAllCats
    : matchedAllCats.filter(item => item.cat === monthSearchCategory);

  setMonthSearchLastResults(filtered);
  const distinctDays = new Set(filtered.map(x => x.day)).size;
  const hasMixedValAndDetail = (monthSearchCategory === "all" && counts.val > 0 && (counts.card > 0 || counts.ck_dv > 0));
  // V29.0: khoản CCQ đã cộng thì nằm sẵn trong ô DV 098 của người đó, ô đó có trong kết quả thì không cộng lần nữa.
  const dv098Cells = new Set(filtered.filter(x => x.subType === "val" && x.key === "dv098").map(x => `${x.day}/${x.staffIdx}`));
  const inDv098 = (/** @type {HniSearchRow} */ x) => x.subType === "bccs_ccq" && x.staffIdx >= 0 && dv098Cells.has(`${x.day}/${x.staffIdx}`);
  const totalAmt = filtered.reduce((s, x) => s + (x.amount !== null && x.subType !== "ck_dv_excl" && !inDv098(x) ? x.amount : 0), 0);
  const hasAmtItems = filtered.some(x => x.amount !== null);
  const presetLabel = monthSearchPresetMode === "high10m" ? " (Bộ lọc: Giao dịch ≥ 10 triệu)" : "";

  setHtml(sumBar, `
    <span>🔎 Tìm thấy <strong>${filtered.length}</strong> kết quả trên <strong>${distinctDays}</strong> ngày${presetLabel}</span>
    ${hasAmtItems
      ? (hasMixedValAndDetail
          ? `<span class="u-fs-11_5px_c-475569">💡 Chọn 1 nguồn cụ thể (Thẻ / CK DV / Bảng I) để cộng tổng không trùng lặp</span>`
          : `<span>Tổng số tiền khớp: <strong class="u-c-15803d">${fmt(totalAmt)} đ</strong></span>`)
      : ""}
  `);

  if (!filtered.length) {
    setHtml(box, `
      <div class="u-p-28px-16px_ta-center_c-64748b">
        <div class="u-fs-26px_mb-5px">😕</div>
        <div>Không tìm thấy giao dịch hay ghi chú nào khớp với "<strong>${escXml(rawQuery)}</strong>" trong khoảng Ngày ${fromD}–${toD}/${currentMonth}.</div>
        <div class="u-fs-11_5px_mt-4px">Mẹo: thử bỏ tick <em>"Khớp chính xác số tiền"</em> hoặc đổi bộ lọc về <strong>Tất cả</strong>.</div>
      </div>
    `);
    return;
  }

  const hlTokens = prepareHighlightTokens(rawQuery);
  const displayList = filtered.slice(0, monthSearchDisplayLimit);
  const remCount = filtered.length - displayList.length;

  setHtml(box, `
    <table class="ms-results-table">
      <thead>
        <tr>
          <th class="u-w-66px">Ngày</th>
          <th class="u-w-108px">Nguồn</th>
          <th class="left u-w-170px">Mục / Nhân viên</th>
          <th class="left">Nội dung chi tiết</th>
          <th class="u-w-112px">Số tiền (VNĐ)</th>
          <th class="u-w-74px">Đi tới</th>
        </tr>
      </thead>
      <tbody>
        ${displayList.map((item, idx) => `
          <tr>
            <td class="center"><strong>${escXml(item.dateShort)}</strong></td>
            <td class="center"><span class="ms-src-badge ${item.badgeCls}">${item.badgeTxt}</span></td>
            <td class="left u-ws-normal_fw-600_c-0f172a">${highlightSearchText(item.title, rawQuery, hlTokens)}</td>
            <td class="left u-ws-normal_wb-break-word_c-334155">${highlightSearchText(item.detail, rawQuery, hlTokens)}</td>
            <td class="u-fw-700 ${item.amount !== null && item.amount < 0 ? 'u-c-b91c1c' : 'u-c-0f172a'}">${item.amount !== null ? fmt(item.amount) : "—"}</td>
            <td class="center"><button type="button" class="btn-blue btn-sm" data-act-click="jumpToMonthSearchResult(${idx})">➜ Mở</button></td>
          </tr>
        `).join("")}
      </tbody>
    </table>
    ${remCount > 0 ? `<div class="ms-loadmore-bar"><button type="button" class="btn-white btn-sm u-b-1px-solid-93c5fd_c-1d4ed8" data-act-click="loadMoreMonthSearchResults()">⬇️ Xem thêm (+${Math.min(200, remCount)} / còn ${remCount} kết quả)</button></div>` : ""}
  `);
}
/** @param {string} fid */
export function flashElementByFid(fid) {
  const el = document.querySelector(`[data-fid="${fid}"]`);
  if (!el) return;
  if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("search-flash-hit");
  void el.offsetWidth;
  el.classList.add("search-flash-hit");
  if (!el.disabled && !el.readOnly) {
    try { el.focus({ preventScroll: true }); } catch (e) { swallow(e, "10b-month-search-modal:261"); }
  }
  setTimeout(() => el.classList.remove("search-flash-hit"), 3400);
}
/** @param {number} idx */
export function jumpToMonthSearchResult(idx) {
  const item = monthSearchLastResults[idx];
  if (!item) return;
  closeMonthSearchModal();

  if (item.subType === "val") {
    if (item.groupKind === "bm_card") {
      expandPaymentGroups.bm = true;
      setShowZeroPaymentRows(true);
    } else if (item.groupKind === "dv") {
      expandPaymentGroups.dv = true;
    }
  } else if (item.subType === "card") {
    expandPaymentGroups.bm = true;
  }

  switchTab("day-" + item.day);

  setTimeout(() => {
    if (item.subType === "card") {
      openCardDetailModal(item.day, item.key, item.staffIdx, item.jumpQuery || "");
    } else if (item.subType === "ck_dv" || item.subType === "ck_dv_excl") {
      openCkDvDetailModal(item.day, item.jumpQuery || "");
    } else if (item.subType === "val") {
      flashElementByFid(`v-${item.day}-${item.key}-${item.staffIdx}`);
    } else if (item.subType === "nop_day") {
      flashElementByFid(`meta-${item.day}-${item.metaField}`);
    } else if (item.subType === "note") {
      flashElementByFid(`meta-${item.day}-note`);
    } else if (item.subType === "staff_note") {
      flashElementByFid(`stnote-${item.day}-${item.staffIdx}`);
    } else if (item.subType === "bccs_ccq") {
      openBccsCcqModal(item.day);
    } else if (item.subType === "day_log") {
      openDayLogModal(item.day);
    }
    showQuickToast(`📍 Đã mở kết quả tại Ngày ${item.dateShort}`);
  }, 60);
}
