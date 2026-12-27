// @chunk reports
// Phần 2 của 14-card-report-reconcile.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { currentMonth, currentYear } from "../state/core.js";
import { cardRecData, setCardRecData } from "../state/reports-import.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { readReportFileToText } from "./03-smart-import.js";
import { approvedMonthHtml } from "./18c-approved-cards.js";
import { buildCardRecData, CARD_REC_CASES, CARD_REC_STATUS, cardRecDetailHtml, cardRecFilter, closeCardReconcileModal, computeCardReconcileForCurrentMonth, ensureCardReconcileModalEl, parseCardPaymentReportMulti } from "./14-card-report-reconcile.js";

export function openCardReconcileModal() {
  if (blockIfStaffCloudAccount("Đối chiếu báo cáo thanh toán thẻ")) return;
  flushActiveInputBeforeAction();
  const el = ensureCardReconcileModalEl();
  el.dataset.targetMk = getMonthKey();
  el.dataset.openSeq = String((parseInt(el.dataset.openSeq || "0", 10) || 0) + 1);
  const dim = new Date(currentYear, currentMonth, 0).getDate();
  cardRecFilter.from = 1; cardRecFilter.to = dim;
  renderCardReconcileBody();
  el.classList.add("open");
}
/** @param {string} field @param {string} val */
export function setCardRecFilter(field, val) {
  if (field === "status" && ["all", "issue", "ok"].includes(val)) cardRecFilter.status = val;
  else if (field === "view" && ["case", "day"].includes(val)) cardRecFilter.view = val;
  else if (field === "from" || field === "to") {
    const dim = new Date(currentYear, currentMonth, 0).getDate();
    cardRecFilter[field] = Math.max(1, Math.min(dim, parseInt(val, 10) || (field === "from" ? 1 : dim)));
  } else return;
  renderCardReconcileBody();
}
/** @param {HniCardRecResult} rec @param {number} lo @param {number} hi */
export function cardRecCasesHtml(rec, lo, hi) {
  /** @param {{ day: number }} x */
  const inRange = (x) => x.day >= lo && x.day <= hi;
  const cases = rec.cases.filter(inRange);
  const tx = rec.txCases.filter(inRange);
  const approved = approvedMonthHtml(rec.approved.filter(inRange));
  if (!cases.length && !tx.length) return `<div id="cardRecCases" class="u-mt-10px_p-10px_b-1px-sol-2520">✅ Không có chỗ lệch nào trong ngày ${lo} → ${hi}.</div>${approved}`;
  /** @param {number} day */
  const openBtn = (day) => `<button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="closeCardReconcileModal(); switchTab('day-${day}')" title="Mở ngày ${day}">Mở</button>`;
  const blocks = CARD_REC_CASES.map(cd => {
    const list = cases.filter((x) => x.kind === cd.kind).sort((a, b) => a.day - b.day || String(a.name).localeCompare(String(b.name)));
    if (!list.length) return "";
    const sum = list.reduce((a, x) => a + x.diff, 0);
    return `<div data-card-case="${cd.kind}" class="u-mt-10px">
      <div class="u-fw-700">${cd.ico} ${cd.title} (${list.length}) <small class="u-fw-400_c-64748b">— ${cd.hint}</small></div>
      <div class="tbl-scroll u-ox-auto"><table class="u-mt-4px">
        <thead><tr><th class="u-w-50px">Ngày</th><th class="left">Nhân viên</th><th class="left">Loại thẻ</th><th class="u-w-120px">Báo cáo</th><th class="u-w-120px">App đã nhập</th><th class="u-w-110px">Chênh (app − BC)</th><th class="u-w-56px"></th></tr></thead>
        <tbody>${list.map((x) => `<tr><td><strong>${x.day}</strong></td><td class="left">${escXml(x.name)}</td><td class="left">${escXml(x.label)}</td><td>${fmt(x.rep)}</td><td>${fmt(x.app)}</td><td class="u-c-b45309_fw-700">${fmtSigned(x.diff)}</td><td>${openBtn(x.day)}</td></tr>`).join("")}
        ${cd.kind !== "wrongStaff" ? `<tr><td colspan="5" class="left"><strong>Cộng</strong></td><td class="u-fw-700">${fmtSigned(sum)}</td><td></td></tr>` : ""}</tbody>
      </table></div></div>`;
  }).join("");
  /** @param {string} kind @param {string} title @param {string} hint */
  const txBlock = (kind, title, hint) => {
    const list = tx.filter((x) => x.kind === kind);
    if (!list.length) return "";
    return `<div data-card-case="${kind}" class="u-mt-10px">
      <div class="u-fw-700">🧾 ${title} (${list.length}) <small class="u-fw-400_c-64748b">— ${hint}</small></div>
      <div class="tbl-scroll u-ox-auto"><table class="u-mt-4px">
        <thead><tr><th class="u-w-50px">Ngày</th><th class="left">Nhân viên</th><th class="left">Loại thẻ</th><th class="u-w-120px">Số tiền</th><th class="left">Mã phiếu / HĐ cà thẻ</th><th class="left">Khách</th><th class="u-w-56px"></th></tr></thead>
        <tbody>${list.map((x) => `<tr><td><strong>${x.day}</strong></td><td class="left">${escXml(x.name || "—")}</td><td class="left">${escXml(x.label)}</td><td>${fmt(x.amt)}</td><td class="left"><small>${escXml(x.ref)}</small></td><td class="left"><small>${escXml(x.cust || "")}</small></td><td>${openBtn(x.day)}</td></tr>`).join("")}</tbody>
      </table></div></div>`;
  };
  return `<div id="cardRecCases">${blocks}
    ${txBlock("txMissing", "Giao dịch có trong báo cáo, app chưa có", "chỉ với ngày đã nạp chi tiết khoản thẻ")}
    ${txBlock("txExtra", "Giao dịch app có, báo cáo không có", "chỉ với ngày đã nạp chi tiết khoản thẻ")}${approved}</div>`;
}
export function renderCardReconcileBody() {
  const box = document.getElementById("cardReconcileBody");
  if (!box) return;
  const ttl = document.getElementById("cardReconcileTitle");
  if (ttl) ttl.textContent = `💳 Đối chiếu báo cáo thanh toán thẻ — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const data = cardRecData;
  const sameMonth = !!(data && data.y === currentYear && data.mo === currentMonth);
  const rec = computeCardReconcileForCurrentMonth();
  const f = cardRecFilter;
  const lo = Math.min(f.from, f.to), hi = Math.max(f.from, f.to);
  const rows = rec.rows.filter(r => r.day >= lo && r.day <= hi && (f.status === "all" || (f.status === "ok" ? r.st === "ok" : r.st !== "ok")));

  let infoHtml;
  if (!data) {
    infoHtml = `<div class="u-m-8px-0_p-10px_b-f8fafc-bc9e">
      Tải file <strong>Báo cáo thanh toán thẻ</strong> của siêu thị (chọn nhiều ngày hoặc cả tháng) rồi chọn ở nút bên dưới.
      App so từng ngày với số thẻ đã nhập: tổng 12 loại thẻ, từng nhân viên, và từng giao dịch nếu ngày đó đã nạp chi tiết. App chỉ đọc để so, không sửa số đã nhập.</div>`;
  } else if (!sameMonth) {
    infoHtml = `<div class="u-m-8px-0_p-10px_b-fffbeb-3255">
      File đã nạp là của tháng <strong>${String(data.mo).padStart(2, "0")}/${data.y}</strong>. Hãy chuyển sang tháng đó để xem đối chiếu, hoặc nạp file của tháng ${currentMonth}/${currentYear}.</div>`;
  } else {
    const t = rec.totals, c = rec.counts;
    const unk = Object.entries(data.unknownTypes || {});
    infoHtml = `
    <div class="summary-kpi-grid u-mt-6px">
      <div class="summary-kpi-item"><div class="sk-lbl">Ngày ${rec.minD} → ${rec.maxD}</div>
        <div class="u-fs-12_5px_lh-1_6">Báo cáo: <strong>${fmt(t.rep)}</strong> đ (${data.rows.length} GD)<br>App đã nhập: <strong>${fmt(t.app)}</strong> đ<br>
        <span class="${t.app - t.rep === 0 ? "u-c-15803d" : "u-c-b45309"}">Chênh (app − báo cáo): <strong>${fmtSigned(t.app - t.rep)}</strong> đ</span></div></div>
      <div class="summary-kpi-item"><div class="sk-lbl">Trạng thái ngày</div>
        <div class="u-fs-12_5px_lh-1_6">✅ Khớp: <strong>${c.ok}</strong><br>🔀 Lệch người nhập: <strong>${c.staff}</strong><br>⚠️ Lệch số tiền: <strong>${c.diff}</strong><br>🚨 Chưa nhập / không có: <strong>${c.missing + c.extra}</strong></div></div>
    </div>
    <div class="u-fs-11_5px_c-64748b_mt-4px">File: ${escXml(data.files.join(", "))}${Number.isFinite(data.fileTotal) ? ` • Dòng Tổng cộng trong file: ${fmt(data.fileTotal)} đ` : ""}${data.otherMonth ? ` • bỏ qua ${data.otherMonth} GD khác tháng` : ""}</div>
    ${unk.length ? `<div class="u-mt-6px_p-6px-8px_b-1px-s-8938">Loại thẻ không thuộc 12 nhóm của app (không tính vào so sánh): ${unk.map(([k, v]) => `${escXml(k)} ${fmt(v)} đ`).join(" • ")}</div>` : ""}`;
  }

  const tableHtml = sameMonth ? `
    <div class="msearch-toolbar u-mt-10px_fw-wrap_g-8px">
      <label>Xem: <select class="u-w-auto" data-act-change="setCardRecFilter('view', this.value)">
        <option value="case" ${f.view !== "day" ? "selected" : ""}>Theo trường hợp lệch</option>
        <option value="day" ${f.view === "day" ? "selected" : ""}>Theo từng ngày</option></select></label>
      ${f.view === "day" ? `<label>Trạng thái: <select class="u-w-auto" data-act-change="setCardRecFilter('status', this.value)">
        <option value="all" ${f.status === "all" ? "selected" : ""}>Tất cả</option>
        <option value="issue" ${f.status === "issue" ? "selected" : ""}>Chỉ ngày lệch</option>
        <option value="ok" ${f.status === "ok" ? "selected" : ""}>Đã khớp</option></select></label>` : ""}
      <span>Ngày: <input type="number" aria-label="Từ ngày" min="1" max="31" value="${lo}" data-no-smart-zero="1" class="u-w-52px_mw-52px_ta-center" data-act-change="setCardRecFilter('from', this.value)">
        – <input type="number" aria-label="Đến ngày" min="1" max="31" value="${hi}" data-no-smart-zero="1" class="u-w-52px_mw-52px_ta-center" data-act-change="setCardRecFilter('to', this.value)"></span>
    </div>
    ${f.view !== "day" ? cardRecCasesHtml(rec, lo, hi) : `<div class="tbl-scroll u-ox-auto">
    <table id="cardReconcileTable" class="u-mt-6px">
      <thead><tr>
        <th class="u-w-60px">Ngày</th><th class="u-w-70px">Số GD</th><th class="u-w-130px">Báo cáo thẻ</th><th class="u-w-130px">App đã nhập</th>
        <th class="u-w-110px">Chênh lệch</th><th class="left">Trạng thái</th><th class="u-w-60px"><span class="ui-sr">Thao tác</span></th>
      </tr></thead>
      <tbody>
        ${rows.length ? rows.map(r => {
          const s = CARD_REC_STATUS[r.st] || CARD_REC_STATUS.diff;
          return `<tr data-card-rec-st="${r.st}" class="${s.bg}">
            <td><strong>${r.day}</strong></td><td>${r.count}</td><td>${fmt(r.rep)}</td><td>${fmt(r.app)}</td>
            <td class="${r.diff ? "u-c-b45309 u-fw-700" : "u-c-inherit u-fw-400"}">${r.diff ? fmtSigned(r.diff) : "0"}</td>
            <td class="left u-fw-600 ${s.cls}">${s.ico} ${s.txt}</td>
            <td><button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="closeCardReconcileModal(); switchTab('day-${r.day}')" title="Mở ngày ${r.day}">Mở</button></td>
          </tr>${cardRecDetailHtml(r)}`;
        }).join("") : `<tr><td colspan="7" class="u-c-64748b">Không có ngày nào khớp bộ lọc.</td></tr>`}
      </tbody>
    </table></div>`}` : "";

  setHtml(box, `
    <div class="u-d-flex_fw-wrap_g-8px_ai-center">
      <label class="btn-blue btn-sm u-d-inline-flex u-c-pointer_ai-center_g-4px">📂 Chọn file báo cáo thẻ (.xlsx)
        <input type="file" id="cardReconcileFileInput" multiple accept=".xlsx,.xls,.csv,.tsv,.txt,.html,.htm" class="u-d-none" data-act-change="@reset handleCardReconcileFiles(this.files)"></label>
      ${data ? `<button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="clearCardRecData()">✕ Bỏ file đã nạp</button>` : ""}
      <small class="u-c-64748b">Chọn nhiều file cùng lúc được; giao dịch trùng giữa các file chỉ tính 1 lần.</small>
    </div>
    ${infoHtml}${tableHtml}${sameMonth && f.view === "day" ? approvedMonthHtml(rec.approved.filter(x => x.day >= lo && x.day <= hi)) : ""}`);
}
/** @param {FileList | File[]} fileList */
export async function handleCardReconcileFiles(fileList) {
  if (blockIfStaffCloudAccount("Nạp báo cáo thẻ để đối chiếu")) return;
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  const modalEl = document.getElementById("cardReconcileModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const targetMk = (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const openSeq = (modalEl && modalEl.dataset.openSeq) || "";
  if (getMonthKey() !== targetMk) { closeCardReconcileModal(); return; }
  const isStale = () => getMonthKey() !== targetMk || (wasOpen && (!modalEl || !modalEl.classList.contains("open") || modalEl.dataset.openSeq !== openSeq));
  const errs = [], parsed = [];
  for (const file of files) {
    if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
    try {
      const text = await readReportFileToText(file);
      if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
      const res = parseCardPaymentReportMulti(text.split(/\r\n?|\n/).filter(l => l.trim()), file.name || "file");
      if (!res.ok) { errs.push(`${file.name}: ${res.error}`); continue; }
      parsed.push(res);
    } catch (e) {
      if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
      errs.push(`${file.name}: ${e && e.message ? e.message : e}`);
    }
  }
  if (isStale()) { if (getMonthKey() !== targetMk) closeCardReconcileModal(); return; }
  if (parsed.length) applyCardRecParsedFiles(parsed);
  renderCardReconcileBody();
  if (errs.length) uiAlert("Một số file không đọc được:\n\n" + errs.join("\n"));
}
// Chọn tháng theo file (tháng có nhiều giao dịch nhất), gộp với file đã nạp trước của cùng tháng.
/** @param {HniCardRecFile[]} parsed */
export function applyCardRecParsedFiles(parsed) {
  /** @type {Record<string, number>} */
  const cnt = {};
  parsed.forEach(pf => (pf.rows || []).forEach((r) => { const k = `${r.y}-${r.mo}`; cnt[k] = (cnt[k] || 0) + 1; }));
  const best = Object.entries(cnt).sort((a, b) => b[1] - a[1])[0];
  if (!best) return;
  const [y, mo] = best[0].split("-").map(Number);
  const prev = (cardRecData && cardRecData.y === y && cardRecData.mo === mo && cardRecData._parsed) ? cardRecData._parsed : [];
  const all = [...prev, ...parsed];
  setCardRecData(buildCardRecData(all, y, mo));
  cardRecData._parsed = all;
  try { showQuickToast(`💳 Đã đọc ${cardRecData.rows.length} giao dịch thẻ tháng ${mo}/${y}`); } catch (e) { swallow(e, "14-card-report-reconcile:535"); }
}
// nút bỏ báo cáo Thẻ vừa đọc.
export function clearCardRecData() {
  setCardRecData(null);
  renderCardReconcileBody();
}
