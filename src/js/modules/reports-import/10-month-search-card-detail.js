import { BM_ROWS, CARD_RULES, DV_ROWS } from "../pure/app-constants.js";
import { activeCardDetailCtx, cardDetailDebounceTimer, cardPickDebounceTimer, ckDvDetailDebounceTimer, monthSearchCategory, monthSearchCorpusCache, monthSearchDebounceTimer, monthSearchDisplayLimit, monthSearchLastResults, monthSearchPresetMode, setActiveCardDetailCtx, setCardDetailDebounceTimer, setCardPickDebounceTimer, setCkDvDetailDebounceTimer, setMonthSearchCategoryValue, setMonthSearchCorpusCache, setMonthSearchDebounceTimer, setMonthSearchDisplayLimit, setMonthSearchLastResults, setMonthSearchPresetMode } from "../state/reports-import.js";
import { getMonthKey, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { addDayActivityLog, blockIfStaffCloudAccount, openDayLogModal } from "../undo-auth-admin/07-act-as-staff.js";
import { getActiveStaffSelfEditIdx, isStaffCloudAccount, isStaffSelfEditActiveFor } from "../undo-auth-admin/06-staff-code-unlock.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { renderApp, switchTab } from "../render-views/02-render-views.js";
import { escXml, showQuickToast } from "../print-export-storage/03-export-excel-json.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { invalidateMergeSplitIfInRange } from "../data-mutations/08-debt-split-month-cfg.js";
import { buildCkItemIdMap, getCkClaimantsMap, renderCkDvDetailModal } from "./12-ckdv-claims.js";
import { buildDayNoteSummary, fmt, fmtSigned } from "../pure/format-vn.js";
import { cleanIdStr } from "../pure/data-sanitize.js";
import { clearMgrTouchedStaffOverlays } from "./01-upload-parse-files.js";
import { currentMonth, currentYear, dbDataRevision } from "../state/core.js";
import { expandPaymentGroups, setShowZeroPaymentRows } from "../state/render.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { managerActAsStaffSlot, managerPreviewStaffMode, staffSelfEditCtx } from "../state/undo-auth-admin.js";
import { openBccsCcqModal } from "./07-bccs-ccq.js";
import { openCkDvDetailModal, renderCardPickModal } from "./11-card-claims.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";

// ==================== POPUP CHI TIẾT CÁC KHOẢN THẺ & GÁN SANG NHÂN VIÊN KHÁC ====================

// ==================== TÌM KIẾM GIAO DỊCH TOÀN THÁNG (SEARCH 31 NGÀY) ====================

export function parseSearchAmountToken(tok) {
  let s = String(tok || "").trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  s = s.replace(/(?:vnd|vnđ|đ|d)$/i, "");
  if (!s) return null;
  // Hỗ trợ dạng "2tr5" (= 2.500.000) hoặc "1tr25" (= 1.250.000)
  const mTrSplit = s.match(/^(-?\d+)tr(\d{1,3})$/);
  if (mTrSplit) {
    const whole = Number(mTrSplit[1]);
    const frac = Number("0." + mTrSplit[2]);
    if (Number.isFinite(whole) && Number.isFinite(frac)) {
      return Math.round((whole < 0 ? whole - frac : whole + frac) * 1000000);
    }
  }
  // Hỗ trợ dạng "500k", "1,5tr", "1.5tr", "15.490.000", "15,490,000", "15490000"
  const mTr = s.match(/^(-?\d+(?:[.,]\d+)?)(?:tr|trieu)$/);
  if (mTr) {
    const n = Number(mTr[1].replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * 1000000) : null;
  }
  const mK = s.match(/^(-?\d+(?:[.,]\d+)?)k$/);
  if (mK) {
    const n = Number(mK[1].replace(",", "."));
    return Number.isFinite(n) ? Math.round(n * 1000) : null;
  }
  if (/^-?\d{1,3}(?:[.,]\d{3})+$/.test(s)) {
    const digits = s.replace(/[.,]/g, "");
    return Number(digits);
  }
  if (/^-?\d{3,}$/.test(s)) {
    return Number(s);
  }
  return null;
}

export function prepareHighlightTokens(rawQuery) {
  const q = String(rawQuery || "").trim();
  if (!q) return [];
  const tokSet = new Set();
  q.split(/\s+/).forEach(rawTk => {
    const norm = stripAccentsVN(rawTk);
    if (norm.length >= 2) tokSet.add(norm);
    const amt = parseSearchAmountToken(rawTk);
    if (amt !== null) {
      const absAmt = Math.abs(amt);
      if (String(absAmt).length >= 3) {
        tokSet.add(String(absAmt));
        tokSet.add(fmt(absAmt));
      }
    }
  });
  return Array.from(tokSet).sort((a, b) => b.length - a.length).slice(0, 6);
}

export function highlightSearchText(rawText, rawQuery, preTokens) {
  const text = String(rawText || "");
  if (!text) return "";
  const rawTokens = Array.isArray(preTokens) ? preTokens : prepareHighlightTokens(rawQuery);
  if (!rawTokens.length) return escXml(text);

  // Fast path cho chuỗi ASCII thuần (nhanh gấp ~10x so với NFD từng ký tự)
  let normStr = "";
  let idxMap = null;
  if (/^[\x00-\x7F]*$/.test(text)) {
    normStr = text.toLowerCase();
  } else {
    idxMap = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const code = ch.charCodeAt(0);
      if (code < 128) {
        normStr += ch.toLowerCase();
        idxMap.push(i);
      } else {
        const chNorm = ch.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
        for (let j = 0; j < chNorm.length; j++) {
          normStr += chNorm[j];
          idxMap.push(i);
        }
      }
    }
  }

  const ranges = [];
  for (let t = 0; t < rawTokens.length; t++) {
    const tk = rawTokens[t];
    let pos = 0;
    while (pos <= normStr.length - tk.length) {
      const hit = normStr.indexOf(tk, pos);
      if (hit < 0) break;
      const origStart = idxMap ? idxMap[hit] : hit;
      const origEnd = (idxMap ? idxMap[hit + tk.length - 1] : (hit + tk.length - 1)) + 1;
      ranges.push([origStart, origEnd]);
      pos = hit + tk.length;
    }
  }
  if (!ranges.length) return escXml(text);

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged = [];
  for (const r of ranges) {
    if (!merged.length || r[0] > merged[merged.length - 1][1]) {
      merged.push([r[0], r[1]]);
    } else if (r[1] > merged[merged.length - 1][1]) {
      merged[merged.length - 1][1] = r[1];
    }
  }

  let out = "";
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out += escXml(text.slice(cursor, s));
    out += `<mark class="ms-mark">${escXml(text.slice(s, e))}</mark>`;
    cursor = e;
  }
  if (cursor < text.length) out += escXml(text.slice(cursor));
  return out;
}

export function buildMonthSearchCorpus() {
  const mk = getMonthKey();
  const isStaffSearch = isStaffCloudAccount();
  const baseStaffSearchIdx = isStaffSearch ? getActiveStaffSelfEditIdx(mk) : -1;
  const roleTag = isStaffSearch
    ? `S${baseStaffSearchIdx}:${managerPreviewStaffMode ? 1 : 0}:${managerActAsStaffSlot}:${String(staffSelfEditCtx?.erpCode || "").trim().toLowerCase()}`
    : "M";
  const cacheKey = `${mk}::${dbDataRevision}::${roleTag}`;
  if (monthSearchCorpusCache && monthSearchCorpusCache.key === cacheKey) {
    return monthSearchCorpusCache.items;
  }

  const m = ensureMonth();
  const daysInM = new Date(currentYear, currentMonth, 0).getDate();
  const rowLabelMap = {};
  const bmCardSet = new Set(CARD_RULES.map(r => r.key));
  const bmSet = new Set(BM_ROWS.map(r => r.key));
  [...BM_ROWS, ...DV_ROWS].forEach(r => { rowLabelMap[r.key] = r.label; });

  const corpus = [];
  const pushIndexed = (item) => {
    item._hay = stripAccentsVN(`${item.title} ${item.detail} ${item.staffName} ngay ${item.day} ${item.dateShort}`);
    item._amtNum = (item.amount !== null && item.amount !== undefined) ? Math.abs(Math.round(Number(item.amount) || 0)) : null;
    item._amtStr = item._amtNum !== null ? String(item._amtNum) : "";
    corpus.push(item);
  };

  // Dữ liệu dùng chung khi lập chỉ mục từng ngày (chỉ đọc; mục tìm kiếm được thêm qua pushIndexed).
  const sx = { bmCardSet, bmSet, isStaffSearch, m, mk, pushIndexed, rowLabelMap };
  for (let day = 1; day <= daysInM; day++) indexMonthSearchDay(sx, day);
  setMonthSearchCorpusCache({ key: cacheKey, items: corpus });
  return corpus;
}

// Lập các mục tìm kiếm của 1 ngày (số tiền theo dòng/NV, khoản thẻ, CK DV, CCQ, ghi chú...); NV chỉ thấy phần của mình.
export function indexMonthSearchDay(sx, day) {
  const d = sx.m.days[day];
  if (!d) return;
  const dateShort = `${String(day).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;
  const mySearchStaffIdx = sx.isStaffSearch ? getActiveStaffSelfEditIdx(sx.mk, day) : -1;

  // 1. Chi tiết 12 nhóm Thanh toán Thẻ / QR (cardItems)
  indexMonthSearchDayCardsCk(sx, d, day, dateShort, mySearchStaffIdx);

  // 3. Các ô số liệu Bảng I (vals) + Lịch sử tính nhanh (calcLog) + Tiền nộp N-1
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    const arr = d.vals && Array.isArray(d.vals[r.key]) ? d.vals[r.key] : [];
    arr.forEach((rawV, sIdx) => {
      if (sx.isStaffSearch && (mySearchStaffIdx < 0 || sIdx !== mySearchStaffIdx)) return;
      const amt = Math.round(Number(rawV) || 0);
      if (amt === 0) return;
      const stName = getDayStaffName(sx.m, day, sIdx);
      const logs = (d.calcLog && Array.isArray(d.calcLog[`${r.key}-${sIdx}`])) ? d.calcLog[`${r.key}-${sIdx}`] : [];
      const logTxt = logs.length
        ? (" | Lịch sử +/-: " + logs.map(l => `${l.expr}=${fmt(l.result)}`).join("; "))
        : "";
      const groupKind = sx.bmCardSet.has(r.key) ? "bm_card" : (sx.bmSet.has(r.key) ? "bm" : "dv");
      sx.pushIndexed({
        day,
        dateShort,
        cat: "val",
        subType: "val",
        badgeCls: "ms-src-val",
        badgeTxt: "📊 Bảng I",
        staffIdx: sIdx,
        staffName: stName,
        title: `${r.label} • ${stName}`,
        detail: `Ô [${r.label}] của ${stName}: ${fmt(amt)} đ${logTxt}`,
        amount: amt,
        key: r.key,
        groupKind
      });
    });
  });

  if (Array.isArray(d.bccsCcqItems)) {
    d.bccsCcqItems.forEach(it => {
      if (!it || !it.amount) return;
      if (sx.isStaffSearch) {
        if (mySearchStaffIdx < 0) return;
        if (it.status === "applied") {
          if (Number(it.assignedStaffIdx) !== mySearchStaffIdx) return;
        } else if (Number(it.hintStaffIdx) >= 0 && Number(it.hintStaffIdx) !== mySearchStaffIdx) {
          return;
        }
      }
      const stIdx = (it.status === "applied" && it.assignedStaffIdx >= 0) ? it.assignedStaffIdx : -1;
      const stName = stIdx >= 0 ? getDayStaffName(sx.m, day, stIdx) : "Chưa chọn NV";
      sx.pushIndexed({
        day, dateShort, cat: "val", subType: "bccs_ccq",
        badgeCls: "ms-src-val", badgeTxt: "📡 CCQ 098",
        staffIdx: stIdx, staffName: stIdx >= 0 ? stName : "",
        title: `${it.label || "Chuyển chủ quyền không cấp SIM"} • ${stName}`,
        detail: `BCCS2 → DV 098: ${fmt(it.amount)} đ (${it.status === "applied" ? "Đã cộng → " + stName : (it.status === "skipped" ? "Đã bỏ qua" : "Chưa chọn NV")})`,
        amount: Math.round(Number(it.amount) || 0)
      });
    });
  }

  if (!sx.isStaffSearch) {
    if (Math.round(Number(d.nopN1_ERP) || 0) !== 0) {
      const amt = Math.round(Number(d.nopN1_ERP) || 0);
      sx.pushIndexed({
        day, dateShort, cat: "val", subType: "nop_n1",
        badgeCls: "ms-src-val", badgeTxt: "📊 Nộp N-1",
        staffIdx: -1, staffName: "",
        title: "Tiền nộp N-1 ERP",
        detail: `Mục IV • Tiền nộp N-1 ERP: ${fmt(amt)} đ`,
        amount: amt,
        metaField: "nopN1_ERP"
      });
    }
    if (Math.round(Number(d.nopN1_DV) || 0) !== 0) {
      const amt = Math.round(Number(d.nopN1_DV) || 0);
      sx.pushIndexed({
        day, dateShort, cat: "val", subType: "nop_n1",
        badgeCls: "ms-src-val", badgeTxt: "📊 Nộp N-1",
        staffIdx: -1, staffName: "",
        title: "Tiền nộp N-1 DV 098",
        detail: `Mục IV • Tiền nộp N-1 DV 098: ${fmt(amt)} đ`,
        amount: amt,
        metaField: "nopN1_DV"
      });
    }
  }

  // 4. Ghi chú cuối ca (Quản lý) & Ghi chú riêng từng nhân viên
  // dùng chung cách gộp ghi chú với Kiểm tra 31 ngày / Telegram (không lặp lý do lệch, bỏ dòng QL chép trùng).
  const noteSum = buildDayNoteSummary(sx.m, day, d, -1);
  if (!sx.isStaffSearch && noteSum.mgrLines.length) {
    sx.pushIndexed({
      day, dateShort, cat: "note", subType: "note",
      badgeCls: "ms-src-note", badgeTxt: "📝 Ghi chú QL",
      staffIdx: -1, staffName: "",
      title: `Ghi chú Quản lý • ${dateShort}`,
      detail: noteSum.mgrLines.join("\n"),
      amount: null
    });
  }
  noteSum.staff.forEach(({ s: sIdx, name: stName, diff: stDiff, text: stText }) => {
    if (sx.isStaffSearch && (mySearchStaffIdx < 0 || sIdx !== mySearchStaffIdx)) return;
    sx.pushIndexed({
      day, dateShort, cat: "note", subType: "staff_note",
      badgeCls: "ms-src-note", badgeTxt: "📝 Ghi chú NV",
      staffIdx: sIdx, staffName: stName,
      title: `Ghi chú ${stName} • ${dateShort}`,
      detail: stDiff ? `Lệch ${fmtSigned(stDiff)}đ: ${stText}` : stText,
      amount: null
    });
  });

  // 5. Nhật ký thao tác trong ngày (dayLog) — riêng tư của Quản lý
  if (!sx.isStaffSearch && Array.isArray(d.dayLog)) {
    d.dayLog.forEach(lg => {
      sx.pushIndexed({
        day, dateShort, cat: "note", subType: "day_log",
        badgeCls: "ms-src-log", badgeTxt: "🕒 Nhật ký",
        staffIdx: -1, staffName: "",
        title: `${lg.time || ""} • ${lg.who || "Máy quầy"}`,
        detail: lg.msg || "",
        amount: null
      });
    });
  }
}

// Mục tìm kiếm 1 ngày — phần 1–2: khoản thẻ / QR và (chỉ Quản lý) các khoản báo cáo CK dịch vụ.
export function indexMonthSearchDayCardsCk(sx, d, day, dateShort, mySearchStaffIdx) {
  if (Array.isArray(d.cardItems)) {
    d.cardItems.forEach(it => {
      const sIdx = Number(it.staffIdx);
      if (sx.isStaffSearch && (mySearchStaffIdx < 0 || sIdx !== mySearchStaffIdx)) return;
      const stEff = getEffectiveStaffForDay(sx.m, day, sIdx); const stName = stEff.name;
      const label = sx.rowLabelMap[it.key] || it.key || "Thẻ";
      const amt = Math.round(Number(it.amount) || 0);
      sx.pushIndexed({
        day,
        dateShort,
        cat: "card",
        subType: "card",
        badgeCls: "ms-src-card",
        badgeTxt: "💳 Thẻ / QR",
        staffIdx: sIdx,
        staffName: stName,
        title: `${label}${stName ? " • " + stName : ""}`,
        detail: it.detail || "(Không có mô tả chi tiết)",
        amount: amt,
        key: it.key,
        jumpQuery: String(amt || it.detail || "")
      });
    });
  }

  // 2. Báo cáo Chuyển khoản dịch vụ (ckDvReport.items & excludedItems) — riêng tư của Quản lý
  if (!sx.isStaffSearch && d.ckDvReport && Array.isArray(d.ckDvReport.items)) {
    const ckIdMap = buildCkItemIdMap(d.ckDvReport.items);
    const ckClaimsBy = getCkClaimantsMap(d);
    d.ckDvReport.items.forEach(it => {
      const amt = Math.round(Number(it.amount) || 0);
      const cid = ckIdMap.get(it);
      const claimSlots = (cid && ckClaimsBy[cid]) ? ckClaimsBy[cid] : [];
      const claimNames = claimSlots.map(s => getDayStaffName(sx.m, day, s)).filter(Boolean);
      const parts = [];
      if (it.ref) parts.push(`Bút toán: ${it.ref}`);
      if (it.counterAcc) parts.push(`TKĐƯ: ${it.counterAcc}`);
      if (it.desc) parts.push(it.desc);
      if (claimNames.length) parts.push(`NV: ${claimNames.join(", ")}`);
      sx.pushIndexed({
        day,
        dateShort,
        cat: "ck_dv",
        subType: "ck_dv",
        badgeCls: "ms-src-ckdv",
        badgeTxt: "🏦 CK DV",
        staffIdx: claimSlots.length === 1 ? claimSlots[0] : -1,
        claimSlots,
        staffName: claimNames.join(", "),
        title: it.ref ? `Ghi có • ${it.ref}${claimNames.length ? " (" + claimNames.join(", ") + ")" : ""}` : `Ghi có CK DV${claimNames.length ? " • " + claimNames.join(", ") : ""}`,
        detail: parts.join(" | ") || "(Giao dịch ghi có)",
        amount: amt,
        jumpQuery: it.ref || String(amt || "")
      });
    });
  }
  if (!sx.isStaffSearch && d.ckDvReport && Array.isArray(d.ckDvReport.excludedItems)) {
    d.ckDvReport.excludedItems.forEach(it => {
      const amt = Math.round(Number(it.amount) || 0);
      const parts = [];
      if (it.ref) parts.push(`Bút toán: ${it.ref}`);
      if (it.reason) parts.push(it.reason);
      if (it.desc) parts.push(it.desc);
      sx.pushIndexed({
        day,
        dateShort,
        cat: "ck_dv",
        subType: "ck_dv_excl",
        badgeCls: "ms-src-excl",
        badgeTxt: "🏦 Nộp quầy (TT)",
        staffIdx: -1,
        staffName: "",
        title: it.ref ? `Loại trừ • ${it.ref}` : "Nộp tiền tại quầy (đã loại)",
        detail: parts.join(" | "),
        amount: amt,
        jumpQuery: ""
      });
    });
  }
}

export function compileSearchTokens(tokens) {
  return tokens.map(tk => {
    const numVal = parseSearchAmountToken(tk);
    return {
      raw: tk,
      numVal,
      absTarget: numVal !== null ? Math.abs(numVal) : null,
      targetStr: numVal !== null ? String(Math.abs(numVal)) : "",
      digitsOnly: tk.replace(/[^\d]/g, ""),
      noAcc: stripAccentsVN(tk)
    };
  });
}

export function doesItemMatchMonthSearch(item, compiledTokens, exactAmt) {
  if (!compiledTokens.length) return true;
  const hayNoAcc = item._hay;
  const amtNum = item._amtNum;
  const amtStr = item._amtStr;

  for (let i = 0; i < compiledTokens.length; i++) {
    const tk = compiledTokens[i];
    if (tk.numVal !== null) {
      let numMatched = false;
      if (amtNum !== null) {
        numMatched = exactAmt ? (amtNum === tk.absTarget) : amtStr.includes(tk.targetStr);
      }
      if (!numMatched && !exactAmt && tk.digitsOnly.length >= 3 && hayNoAcc.includes(tk.digitsOnly)) {
        numMatched = true;
      }
      if (!numMatched) return false;
    } else if (tk.noAcc && !hayNoAcc.includes(tk.noAcc)) {
      return false;
    }
  }
  return true;
}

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
  document.getElementById("monthSearchModal").classList.add("open");
  setTimeout(() => {
    if (inp) { inp.focus(); inp.select(); }
  }, 40);
}

export function closeMonthSearchModal() {
  if (monthSearchDebounceTimer) {
    clearTimeout(monthSearchDebounceTimer);
    setMonthSearchDebounceTimer(null);
  }
  document.getElementById("monthSearchModal").classList.remove("open");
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

export function setMonthSearchCategory(cat) {
  setMonthSearchCategoryValue(cat);
  setMonthSearchDisplayLimit(200);
  if (cat !== "all") setMonthSearchPresetMode("");
  updateMonthSearchCatButtons();
  renderMonthSearchResults();
}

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
    const setText = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    setText("msCntAll", inRange.length);
    setText("msCntCard", cntCard);
    setText("msCntCkDv", cntCkDv);
    setText("msCntVal", cntVal);
    setText("msCntNote", cntNote);

    setHtml(sumBar, `<span>📊 Dữ liệu sẵn sàng tra soát Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}: <strong>${cntCard}</strong> khoản Thẻ/QR • <strong>${cntCkDv}</strong> bút toán CK DV • <strong>${cntVal}</strong> ô số liệu • <strong>${cntNote}</strong> ghi chú/nhật ký</span>`);
    setHtml(box, `
      <div style="padding:26px 18px; text-align:center; color:#475569;">
        <div style="font-size:32px; margin-bottom:6px;">🔍</div>
        <div style="font-size:13px; font-weight:700; color:#0f172a; margin-bottom:4px;">Nhập số tiền, mã bút toán, tên nhân viên hoặc nội dung cần tìm ở ô phía trên</div>
        <div style="font-size:13px; color:#64748b;">Hỗ trợ gõ nhanh: <strong>500k</strong>, <strong>1.5tr</strong>, <strong>2tr5</strong>, <strong>FT26...</strong> hoặc chọn bộ lọc 1 chạm bên dưới:</div>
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

  const counts = { all: matchedAllCats.length, card: 0, ck_dv: 0, val: 0, note: 0 };
  for (let i = 0; i < matchedAllCats.length; i++) {
    const c = matchedAllCats[i].cat;
    if (counts[c] !== undefined) counts[c]++;
  }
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
  const totalAmt = filtered.reduce((s, x) => s + (x.amount !== null && x.subType !== "ck_dv_excl" ? x.amount : 0), 0);
  const hasAmtItems = filtered.some(x => x.amount !== null);
  const presetLabel = monthSearchPresetMode === "high10m" ? " (Bộ lọc: Giao dịch ≥ 10 triệu)" : "";

  setHtml(sumBar, `
    <span>🔎 Tìm thấy <strong>${filtered.length}</strong> kết quả trên <strong>${distinctDays}</strong> ngày${presetLabel}</span>
    ${hasAmtItems
      ? (hasMixedValAndDetail
          ? `<span style="font-size:11.5px; color:#475569;">💡 Chọn 1 nguồn cụ thể (Thẻ / CK DV / Bảng I) để cộng tổng không trùng lặp</span>`
          : `<span>Tổng số tiền khớp: <strong style="color:#15803d;">${fmt(totalAmt)} đ</strong></span>`)
      : ""}
  `);

  if (!filtered.length) {
    setHtml(box, `
      <div style="padding:28px 16px; text-align:center; color:#64748b;">
        <div style="font-size:26px; margin-bottom:5px;">😕</div>
        <div>Không tìm thấy giao dịch hay ghi chú nào khớp với "<strong>${escXml(rawQuery)}</strong>" trong khoảng Ngày ${fromD}–${toD}/${currentMonth}.</div>
        <div style="font-size:11.5px; margin-top:4px;">Mẹo: thử bỏ tick <em>"Khớp chính xác số tiền"</em> hoặc đổi bộ lọc về <strong>Tất cả</strong>.</div>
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
          <th style="width:66px;">Ngày</th>
          <th style="width:108px;">Nguồn</th>
          <th class="left" style="width:170px;">Mục / Nhân viên</th>
          <th class="left">Nội dung chi tiết</th>
          <th style="width:112px;">Số tiền (VNĐ)</th>
          <th style="width:74px;">Đi tới</th>
        </tr>
      </thead>
      <tbody>
        ${displayList.map((item, idx) => `
          <tr>
            <td class="center"><strong>${escXml(item.dateShort)}</strong></td>
            <td class="center"><span class="ms-src-badge ${item.badgeCls}">${item.badgeTxt}</span></td>
            <td class="left" style="white-space:normal; font-weight:600; color:#0f172a;">${highlightSearchText(item.title, rawQuery, hlTokens)}</td>
            <td class="left" style="white-space:normal; word-break:break-word; color:#334155;">${highlightSearchText(item.detail, rawQuery, hlTokens)}</td>
            <td style="font-weight:700; color:${item.amount !== null && item.amount < 0 ? '#b91c1c' : '#0f172a'};">${item.amount !== null ? fmt(item.amount) : "—"}</td>
            <td class="center"><button type="button" class="btn-blue btn-sm" data-act-click="jumpToMonthSearchResult(${idx})">➜ Mở</button></td>
          </tr>
        `).join("")}
      </tbody>
    </table>
    ${remCount > 0 ? `<div class="ms-loadmore-bar"><button type="button" class="btn-white btn-sm" style="border:1px solid #93c5fd; color:#1d4ed8;" data-act-click="loadMoreMonthSearchResults()">⬇️ Xem thêm (+${Math.min(200, remCount)} / còn ${remCount} kết quả)</button></div>` : ""}
  `);
}

export function flashElementByFid(fid) {
  const el = document.querySelector(`[data-fid="${fid}"]`);
  if (!el) return;
  if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("search-flash-hit");
  void el.offsetWidth;
  el.classList.add("search-flash-hit");
  if (!el.disabled && !el.readOnly) {
    try { el.focus({ preventScroll: true }); } catch {}
  }
  setTimeout(() => el.classList.remove("search-flash-hit"), 3400);
}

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
    } else if (item.subType === "nop_n1") {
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

export function openCardDetailModal(dayNum, key, staffIdx, presetQuery) {
  if (isStaffCloudAccount() && !isStaffSelfEditActiveFor(staffIdx)) {
    uiAlert("🔒 Bạn chỉ được xem chi tiết thẻ của chính mình!");
    return;
  }
  setActiveCardDetailCtx({ dayNum, key, staffIdx });
  const sEl = document.getElementById("cardDetailSearch");
  if (sEl) sEl.value = presetQuery || "";
  renderCardDetailModal();
  document.getElementById("cardDetailModal").classList.add("open");
}

export function closeCardDetailModal() {
  setActiveCardDetailCtx(null);
  document.getElementById("cardDetailModal").classList.remove("open");
}

export function debouncedRenderCardDetailModal() {
  if (cardDetailDebounceTimer) clearTimeout(cardDetailDebounceTimer);
  setCardDetailDebounceTimer(setTimeout(() => { setCardDetailDebounceTimer(null); renderCardDetailModal(); }, 120));
}
export function debouncedRenderCkDvDetailModal() {
  if (ckDvDetailDebounceTimer) clearTimeout(ckDvDetailDebounceTimer);
  setCkDvDetailDebounceTimer(setTimeout(() => { setCkDvDetailDebounceTimer(null); renderCkDvDetailModal(); }, 120));
}
export function debouncedRenderCardPickModal() {
  if (cardPickDebounceTimer) clearTimeout(cardPickDebounceTimer);
  setCardPickDebounceTimer(setTimeout(() => { setCardPickDebounceTimer(null); renderCardPickModal(); }, 120));
}

export function renderCardDetailModal() {
  if (!activeCardDetailCtx) return;
  const { dayNum, key, staffIdx } = activeCardDetailCtx;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const rowMeta = BM_ROWS.find(r => r.key === key);
  const label = rowMeta ? rowMeta.label : key;
  const staffName = getDayStaffName(m, dayNum, staffIdx);
  const locked = isDayLocked(dayNum) || isStaffCloudAccount();

  const allStaffItems = (Array.isArray(d.cardItems) ? d.cardItems : []).filter(it => it.key === key && it.staffIdx === staffIdx);
  const qRaw = (document.getElementById("cardDetailSearch")?.value || "").trim();
  const qTokens = qRaw ? compileSearchTokens(qRaw.split(/\s+/).filter(Boolean)) : [];
  const items = qTokens.length
    ? allStaffItems.filter(it => {
        const hay = stripAccentsVN(it.detail || "");
        const amtStr = String(Math.abs(Math.round(Number(it.amount) || 0)));
        return qTokens.every(tk => tk.numVal !== null
          ? (amtStr.includes(tk.targetStr) || (tk.digitsOnly.length >= 3 && hay.includes(tk.digitsOnly)))
          : hay.includes(tk.noAcc));
      })
    : allStaffItems;
  const sumItems = allStaffItems.reduce((s, it) => s + (Number(it.amount) || 0), 0);

  document.getElementById("cardDetailTitle").textContent = `📋 Chi tiết ${label} — ${staffName} (Ngày ${dayNum}/${currentMonth})`;
  document.getElementById("cardDetailSub").textContent = isStaffCloudAccount()
    ? "🛡️ Chế độ Nhân viên quầy (chỉ xem). Khoản do NV khác lên hộ cho bạn: bấm nút [🔎 Khoản thẻ NV khác lên hộ] ở dòng Tổng thanh toán thẻ để xin nhận."
    : (isDayLocked(dayNum)
        ? "🔒 Ngày này đang khóa chỉnh sửa (chỉ xem). Mở khóa ngày để chuyển khoản sang nhân viên khác."
        : "Chọn nhân viên đích rồi bấm [Gán] để chuyển từng khoản sang nhân viên khác. Tổng tiền sẽ tự động cập nhật ngay.");

  const tbody = document.getElementById("cardDetailTbody");
  if (items.length === 0) {
    setHtml(tbody, `<tr><td colspan="4" class="center" style="padding:18px; color:var(--muted);">Không còn khoản chi tiết nào của ${escXml(staffName)} trong mục ${escXml(label)}.</td></tr>`);
  } else {
    setHtml(tbody, items.map((it, i) => {
      const options = m.staff.map((_, sIdx) => {
        if (sIdx === staffIdx) return "";
        const st = getEffectiveStaffForDay(m, dayNum, sIdx);
        return `<option value="${sIdx}">STT ${sIdx + 1} — ${escXml(st.name)}${st.isDayTemp ? " (N" + dayNum + ")" : ""}</option>`;
      }).join("");
      return `
        <tr>
          <td class="center">${i + 1}</td>
          <td class="left" style="white-space:normal; word-break:break-word; font-size:11.5px;">${escXml(it.detail || "(Không có mô tả)")}</td>
          <td><strong>${fmt(it.amount)}</strong></td>
          <td>
            <div style="display:flex; gap:4px; align-items:center;">
              <select id="sel-reassign-${escXml(cleanIdStr(it.id))}" class="yellow-input" style="min-width:120px;" ${locked ? "disabled" : ""}>${options}</select>
              <button type="button" class="btn-blue btn-sm" ${locked ? "disabled" : ""} data-act-click="reassignCardItem('${escXml(cleanIdStr(it.id))}')">Gán</button>
            </div>
          </td>
        </tr>
      `;
    }).join(""));
  }

  setHtml(document.getElementById("cardDetailFooterInfo"), `
    <span>Số khoản hiện tại: <strong>${items.length}</strong> | Tổng các khoản: <strong style="color:#1d4ed8;">${fmt(sumItems)} đ</strong></span>
    <span>Giá trị ô trên bảng: <strong>${fmt(d.vals[key][staffIdx])} đ</strong></span>
  `);
}

export function reassignCardItem(itemId) {
  if (blockIfStaffCloudAccount("Gán chuyển khoản thẻ sang nhân viên khác")) return;
  if (!activeCardDetailCtx) return;
  const { dayNum, key, staffIdx } = activeCardDetailCtx;
  if (isDayLocked(dayNum)) {
    uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa!`);
    return;
  }
  const m = ensureMonth();
  const d = m.days[dayNum];
  if (!Array.isArray(d.cardItems)) return;
  const item = d.cardItems.find(it => it.id === itemId);
  if (!item) return;

  const sel = document.getElementById(`sel-reassign-${cleanIdStr(itemId)}`);
  if (!sel) return;
  const targetIdx = Number(sel.value);
  if (isNaN(targetIdx) || targetIdx < 0 || targetIdx > 8 || targetIdx === staffIdx) return;

  pushUndoState(`Gán khoản thẻ sang ${getDayStaffName(m, dayNum, targetIdx)}`, null, dayNum);
  // Chuyển khoản sang nhân viên mới & cập nhật chính xác tổng tiền 2 cột
  const amt = Number(item.amount) || 0;
  item.staffIdx = targetIdx;
  if (!Array.isArray(d.vals[key])) d.vals[key] = Array(9).fill(0);
  d.vals[key][staffIdx] = (Number(d.vals[key][staffIdx]) || 0) - amt;
  d.vals[key][targetIdx] = (Number(d.vals[key][targetIdx]) || 0) + amt;
  if (Array.isArray(d.cardClaims)) {
    for (let s = 0; s < 9; s++) {
      if (Array.isArray(d.cardClaims[s])) d.cardClaims[s] = d.cardClaims[s].filter(c => !c || c.id !== itemId);
    }
  }
  d.splitBM = null;
  d.splitDV = null;
  if (typeof invalidateMergeSplitIfInRange === "function") invalidateMergeSplitIfInRange(dayNum);
  clearMgrTouchedStaffOverlays(getMonthKey(), dayNum, [staffIdx, targetIdx]);
  addDayActivityLog(dayNum, `⇄ Gán khoản thẻ ${fmt(amt)}đ từ ${getDayStaffName(m, dayNum, staffIdx)} → ${getDayStaffName(m, dayNum, targetIdx)}`);

  saveDB(`${getMonthKey()}/day/${dayNum}`);
  renderApp();
  renderCardDetailModal();
}
