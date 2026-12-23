// @chunk reports
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { escXml } from "../core/ui-toast.js";
import { BM_ROWS, CARD_RULES, DV_ROWS } from "../pure/app-constants.js";
import { buildCkItemIdMap } from "../pure/ckdv-merge.js";
import { buildDayNoteSummary } from "../pure/day-note-summary.js";
import { getDayStaffName, getEffectiveStaffForDay, slotOf } from "../pure/day-staff.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { stripAccentsVN } from "../pure/report-text.js";
import { currentMonth, currentYear, dbDataRevision } from "../state/core.js";
import { monthSearchCorpusCache, setMonthSearchCorpusCache } from "../state/reports-import.js";
import { managerActAsStaffSlot, managerPreviewStaffMode, staffSelfEditCtx } from "../state/undo-auth-admin.js";
import { getCkClaimantsMap } from "./00-reports-core-helpers.js";

// ==================== POPUP CHI TIẾT CÁC KHOẢN THẺ & GÁN SANG NHÂN VIÊN KHÁC ====================

// ==================== TÌM KIẾM GIAO DỊCH TOÀN THÁNG (SEARCH 31 NGÀY) ====================

/** @param {string} tok */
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

/** @param {string} rawQuery */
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

/** @param {string} rawText @param {string} rawQuery @param {string[]} preTokens */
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
  /** @type {Record<string, string>} */
  const rowLabelMap = {};
  const bmCardSet = new Set(CARD_RULES.map(r => r.key));
  const bmSet = new Set(BM_ROWS.map(r => r.key));
  [...BM_ROWS, ...DV_ROWS].forEach(r => { rowLabelMap[r.key] = r.label; });

  /** @type {HniSearchRow[]} */
  const corpus = [];
  /** @param {HniSearchRow} item */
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
/** @param {HniMonthSearchCtx} sx @param {number} day */
export function indexMonthSearchDay(sx, day) {
  const d = sx.m.days[day];
  if (!d) return;
  const dateShort = `${String(day).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}`;
  const mySearchStaffIdx = sx.isStaffSearch ? getActiveStaffSelfEditIdx(sx.mk, day) : -1;

  // 1. Chi tiết 12 nhóm Thanh toán Thẻ / QR (cardItems)
  indexMonthSearchDayCardsCk(sx, d, day, dateShort, mySearchStaffIdx);

  // 3. Các ô số liệu Bảng I (vals) + Lịch sử tính nhanh (calcLog) + Tiền nộp trong ngày
  [...BM_ROWS, ...DV_ROWS].forEach(r => {
    const arr = d.vals && Array.isArray(d.vals[r.key]) ? d.vals[r.key] : [];
    arr.forEach((rawV, sIdx) => {
      if (sx.isStaffSearch && (mySearchStaffIdx < 0 || sIdx !== mySearchStaffIdx)) return;
      const amt = Math.round(Number(rawV) || 0);
      if (amt === 0) return;
      const stName = getDayStaffName(sx.m, day, sIdx);
      const logs = (d.calcLog && Array.isArray(d.calcLog[`${r.key}-${sIdx}`])) ? d.calcLog[`${r.key}-${sIdx}`] : [];
      const logTxt = logs.length
        ? (" | Lịch sử +/-: " + logs.map((/** @type {{ time: string; expr: string; result: number }} */ l) => `${l.expr}=${fmt(l.result)}`).join("; "))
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
    d.bccsCcqItems.forEach((it) => {
      if (!it || !it.amount) return;
      if (sx.isStaffSearch) {
        if (mySearchStaffIdx < 0) return;
        if (it.status === "applied") {
          if (Number(it.assignedStaffIdx) !== mySearchStaffIdx) return;
        } else if (Number(it.hintStaffIdx) >= 0 && Number(it.hintStaffIdx) !== mySearchStaffIdx) {
          return;
        }
      }
      const stIdx = (it.status === "applied" && slotOf(it.assignedStaffIdx) >= 0) ? slotOf(it.assignedStaffIdx) : -1;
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
    if (Math.round(Number(d.nopDay_ERP) || 0) !== 0) {
      const amt = Math.round(Number(d.nopDay_ERP) || 0);
      sx.pushIndexed({
        day, dateShort, cat: "val", subType: "nop_day",
        badgeCls: "ms-src-val", badgeTxt: "📊 Nộp trong ngày",
        staffIdx: -1, staffName: "",
        title: "Tiền nộp trong ngày ERP",
        detail: `Mục IV • Tiền nộp trong ngày ERP: ${fmt(amt)} đ`,
        amount: amt,
        metaField: "nopDay_ERP"
      });
    }
    if (Math.round(Number(d.nopDay_DV) || 0) !== 0) {
      const amt = Math.round(Number(d.nopDay_DV) || 0);
      sx.pushIndexed({
        day, dateShort, cat: "val", subType: "nop_day",
        badgeCls: "ms-src-val", badgeTxt: "📊 Nộp trong ngày",
        staffIdx: -1, staffName: "",
        title: "Tiền nộp trong ngày 098",
        detail: `Mục IV • Tiền nộp trong ngày 098: ${fmt(amt)} đ`,
        amount: amt,
        metaField: "nopDay_DV"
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
/** @param {HniMonthSearchCtx} sx @param {HniDay} d @param {number} day @param {string} dateShort @param {number} mySearchStaffIdx */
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
      const claimNames = claimSlots.map((/** @type {string} */ s) => getDayStaffName(sx.m, day, s)).filter(Boolean);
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

/** @param {string[]} tokens */
export function compileSearchTokens(tokens) {
  return tokens.map((tk) => {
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

/** @param {HniSearchRow} item @param {HniSearchToken[]} compiledTokens @param {boolean} exactAmt */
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
