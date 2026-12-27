// @chunk reports
// Phần 2 của 13-bank-deposit-reconcile.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal } from "../core/signals.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { safeRenderApp } from "../core/safe-render.js";
import { flushActiveInputBeforeAction } from "../core/active-input.js";
import { BANK_DEP_MAX_ITEMS } from "../pure/app-constants.js";
import { sanitizeBankDeps } from "../pure/data-sanitize.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { currentMonth, currentYear } from "../state/core.js";
import { bankRecPendingFiles, setBankRecPendingFiles } from "../state/reports-import.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { readReportFileToText } from "./03-smart-import.js";
import { BANK_REC_STATUS, bankAccLabel, bankDepDateLabel, bankRecFilter, closeBankReconcileModal, computeBankReconcileForCurrentMonth, ensureBankReconcileModalEl, mergeBankDepsForMonth, parseBankDepositStatement } from "./13-bank-deposit-reconcile.js";

export function openBankReconcileModal() {
  if (blockIfStaffCloudAccount("Đối chiếu tiền nộp ngân hàng")) return;
  flushActiveInputBeforeAction();
  const el = ensureBankReconcileModalEl();
  el.dataset.targetMk = getMonthKey();
  el.dataset.openSeq = String((parseInt(el.dataset.openSeq || "0", 10) || 0) + 1);
  const dim = new Date(currentYear, currentMonth, 0).getDate();
  bankRecFilter.from = 1; bankRecFilter.to = dim;
  renderBankReconcileBody();
  el.classList.add("open");
}
/** @param {string} field @param {string} val */
export function setBankRecFilter(field, val) {
  if (field === "acc" && ["all", "bm", "dv"].includes(val)) bankRecFilter.acc = val;
  else if (field === "status" && ["all", "issue", "ok"].includes(val)) bankRecFilter.status = val;
  else if (field === "from" || field === "to") {
    const dim = new Date(currentYear, currentMonth, 0).getDate();
    const n = Math.max(1, Math.min(dim, parseInt(val, 10) || (field === "from" ? 1 : dim)));
    bankRecFilter[field] = n;
  } else return;
  renderBankReconcileBody();
}
export function renderBankReconcileBody() {
  const box = document.getElementById("bankReconcileBody");
  if (!box) return;
  const ttl = document.getElementById("bankReconcileTitle");
  if (ttl) ttl.textContent = `🏦 Đối chiếu tiền nộp ngân hàng — Tháng ${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const m = ensureMonth();
  const bd = sanitizeBankDeps(m.bankDeps);
  const rec = computeBankReconcileForCurrentMonth();
  const f = bankRecFilter;
  const lo = Math.min(f.from, f.to), hi = Math.max(f.from, f.to);
  const rows = rec.rows.filter(r => (f.acc === "all" || r.acc === f.acc) && r.day >= lo && r.day <= hi
    && (f.status === "all" || (f.status === "ok" ? r.st.startsWith("ok") : !r.st.startsWith("ok"))));

  const pendingHtml = bankRecPendingFiles.length ? `
    <div class="u-m-8px-0_p-10px_b-1px-sol-28df">
      <div class="u-fw-700_mb-6px">Đã đọc ${bankRecPendingFiles.length} file — kiểm tra tài khoản rồi bấm Lưu:</div>
      ${bankRecPendingFiles.map((pf, i) => {
        const tt = pf.deposits.filter((/** @type {HniBankDep} */ x) => !x.crm), cr = pf.deposits.filter((/** @type {HniBankDep} */ x) => x.crm);
        const range = pf.fromP && pf.toP ? `${String(pf.fromP.d).padStart(2, "0")}/${String(pf.fromP.mo).padStart(2, "0")} → ${String(pf.toP.d).padStart(2, "0")}/${String(pf.toP.mo).padStart(2, "0")}/${pf.toP.y}` : "";
        return `<div class="${i ? "u-bt-1px-dashed-bfdbfe" : "u-bt-0"} u-d-flex_fw-wrap_g-8px_ai-5f6c">
          <span class="u-f-1_mw-220px">📄 <strong>${escXml(pf.fileName)}</strong>${range ? ` • ${range}` : ""}<br>
            <small>${tt.length} lần nộp tại quầy (${fmt(tt.reduce((/** @type {number} */ a, /** @type {HniBankDep} */ x) => a + x.amt, 0))} đ)${cr.length ? ` • ${cr.length} lần nộp CRM (${fmt(cr.reduce((/** @type {string} */ a, /** @type {HniBankDep} */ x) => a + x.amt, 0))} đ)` : ""}${pf.otherCredits ? ` • bỏ qua ${pf.otherCredits} khoản khách chuyển khoản` : ""}</small></span>
          <label class="u-d-inline-flex u-ai-center_g-4px">Tài khoản:
            <select class="u-w-auto" data-act-change="setBankRecPendingAccount(${i}, this.value)">
              <option value="bm" ${pf.account === "bm" ? "selected" : ""}>Bán máy (ERP)</option>
              <option value="dv" ${pf.account === "dv" ? "selected" : ""}>Dịch vụ (DV 098)</option>
            </select></label>
          <small class="${pf.uncertain ? "u-c-b45309 u-fw-700" : "u-c-64748b"}">${pf.uncertain ? "⚠️ " : ""}Tự nhận: ${escXml(pf.guessReason)}</small>
        </div>`;
      }).join("")}
      <div class="u-d-flex_g-6px_jc-flex-end_mt-6px">
        <button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="clearBankRecPendingFiles()">Hủy</button>
        <button type="button" class="btn-blue btn-sm" data-act-click="saveBankRecPendingFiles()">💾 Lưu &amp; đối chiếu</button>
      </div>
    </div>` : "";

  const t = rec.totals;
  /** @param {string} acc */
  const totCard = (acc) => {
    const x = t[acc];
    const d = x.tt + x.crm - x.slip;
    const showCrm = acc === "dv" || x.crm !== 0;
    return `<div class="summary-kpi-item"><div class="sk-lbl">TK ${bankAccLabel(acc)}</div>
      <div class="u-fs-12_5px_lh-1_6">Giấy nộp: <strong>${fmt(x.slip)}</strong> đ<br>Nộp tại quầy: <strong>${fmt(x.tt)}</strong> đ${showCrm ? `<br>Nộp CRM: <strong>${fmt(x.crm)}</strong> đ` : ""}<br>
      <span class="${d === 0 ? "u-c-15803d" : "u-c-b45309"}">Chênh (tiền vào − giấy nộp): <strong>${fmtSigned(d)}</strong> đ</span></div></div>`;
  };
  const c = rec.counts;
  /** @param {string} acc */
  const covTxt = (acc) => {
    const days = (bd?.rng[acc] || []).filter(r => r[0] <= 31).map(([a, b]) => `${a}–${Math.min(b, 31)}`);
    return days.length ? ` • TK ${bankAccLabel(acc)} ngày ${days.join(", ")}` : "";
  };
  const summaryHtml = bd ? `
    <div class="summary-kpi-grid u-mt-6px">
      ${totCard("bm")}${totCard("dv")}
      <div class="summary-kpi-item"><div class="sk-lbl">Trạng thái giấy nộp</div>
        <div class="u-fs-12_5px_lh-1_6">✅ Khớp: <strong>${c.ok}</strong><br>⚠️ Lệch: <strong>${c.diff}</strong><br>🚨 Chưa thấy tiền vào: <strong>${c.missing}</strong><br>⏳ Chờ sao kê: <strong>${c.pending + c.nodata}</strong></div></div>
    </div>
    <div class="u-fs-11_5px_c-64748b_mt-4px">Tổng chỉ tính tiền vào trong tháng này. Sao kê đã nạp: ${escXml(bd.files.join(", ") || "—")}${covTxt("bm")}${covTxt("dv")}</div>` : `
    <div class="u-m-8px-0_p-10px_b-f8fafc-bc9e">
      Chưa nạp sao kê cho tháng này. Tải <strong>Báo cáo chi tiết số dư tài khoản ngân hàng của siêu thị</strong> (chọn nhiều ngày cũng được) của <strong>TK Bán máy</strong> và <strong>TK Dịch vụ</strong>, rồi chọn cả 2 file ở nút bên dưới.
      App chỉ lấy tiền <strong>nộp tại quầy (mã TT…)</strong> và <strong>nộp CRM</strong>; tiền khách chuyển khoản vào TK Dịch vụ được bỏ qua.</div>`;

  /** @param {HniBankSlipRow} r */
  const depCell = (r) => {
    if (!r.deps.length) return `<span class="u-c-94a3b8">—</span>`;
    return r.deps.map(x => `${x.crm ? "🏧 CRM " : ""}<strong>${fmt(x.amt)}</strong> <small>${bankDepDateLabel(x)}${x.ref ? ` • ${escXml(x.ref)}` : ""}</small>`).join("<br>")
      + (r.st === "ok_group" ? `<br><small>(nộp chung cho ngày ${(r.groupDays || []).join(", ")})</small>` : "");
  };
  const tableHtml = bd || rec.rows.length ? `
    <div class="msearch-toolbar u-mt-10px_fw-wrap_g-8px">
      <label>Tài khoản: <select class="u-w-auto" data-act-change="setBankRecFilter('acc', this.value)">
        <option value="all" ${f.acc === "all" ? "selected" : ""}>Cả 2</option>
        <option value="bm" ${f.acc === "bm" ? "selected" : ""}>Bán máy</option>
        <option value="dv" ${f.acc === "dv" ? "selected" : ""}>Dịch vụ</option></select></label>
      <label>Trạng thái: <select class="u-w-auto" data-act-change="setBankRecFilter('status', this.value)">
        <option value="all" ${f.status === "all" ? "selected" : ""}>Tất cả</option>
        <option value="issue" ${f.status === "issue" ? "selected" : ""}>Cần xem (lệch / chưa thấy / chờ)</option>
        <option value="ok" ${f.status === "ok" ? "selected" : ""}>Đã khớp</option></select></label>
      <span>Ngày: <input type="number" aria-label="Từ ngày" min="1" max="31" value="${lo}" data-no-smart-zero="1" class="u-w-52px_mw-52px_ta-center" data-act-change="setBankRecFilter('from', this.value)">
        – <input type="number" aria-label="Đến ngày" min="1" max="31" value="${hi}" data-no-smart-zero="1" class="u-w-52px_mw-52px_ta-center" data-act-change="setBankRecFilter('to', this.value)"></span>
    </div>
    <div class="tbl-scroll u-ox-auto">
    <table id="bankReconcileTable" class="u-mt-6px">
      <thead><tr>
        <th class="u-w-70px">Giấy nộp ngày</th><th class="u-w-80px">TK</th><th class="u-w-120px">Số giấy nộp</th>
        <th class="left">Tiền vào ngân hàng</th><th class="u-w-110px">Chênh lệch</th><th class="u-w-150px">Trạng thái</th><th class="u-w-60px"><span class="ui-sr">Thao tác</span></th>
      </tr></thead>
      <tbody>
        ${rows.length ? rows.map(r => {
          const s = BANK_REC_STATUS[r.st] || BANK_REC_STATUS.pending;
          const chainTxt = r.chain && r.chain.length > 1 ? `<br><small>(gộp ngày ${r.chain.join(", ")})</small>` : "";
          const expTxt = (r.st === "missing" || r.st === "pending") ? `<br><small>dự kiến nộp ${bankDepDateLabel({ d: r.exp > new Date(currentYear, currentMonth, 0).getDate() ? r.exp - new Date(currentYear, currentMonth, 0).getDate() : r.exp, n: r.exp > new Date(currentYear, currentMonth, 0).getDate() })}</small>` : "";
          return `<tr data-bank-rec-st="${r.st}" class="${s.bg}">
            <td><strong>${r.day}</strong>${chainTxt}</td>
            <td>${bankAccLabel(r.acc)}</td>
            <td>${fmt(r.amt)}${r.fromTarget ? `<br><small title="Ngày này chưa chia mệnh giá, tạm lấy số công nợ phải nộp">(theo công nợ)</small>` : ""}${r.inDay ? `<br><small title="Số ở ô Tiền nộp trong ngày (Mục IV)">(nộp trước trong ngày)</small>` : ""}</td>
            <td class="left">${depCell(r)}</td>
            <td class="${r.diff ? "u-c-b45309 u-fw-700" : "u-c-inherit u-fw-400"}">${r.st === "diff" ? fmtSigned(r.diff) : (r.st.startsWith("ok") ? "0" : "")}</td>
            <td class="u-fw-600 ${s.cls}">${s.ico} ${s.txt}${expTxt}</td>
            <td><button type="button" class="btn-white btn-sm u-b-1px-solid-border" data-act-click="closeBankReconcileModal(); switchTab('day-${r.day}')" title="Mở ngày ${r.day}">Mở</button></td>
          </tr>`;
        }).join("") : `<tr><td colspan="7" class="u-c-64748b">Không có giấy nộp nào khớp bộ lọc.</td></tr>`}
      </tbody>
    </table></div>` : "";

  const dimRec = new Date(currentYear, currentMonth, 0).getDate();
  const crmList = Object.values(rec.crmByDay)
    .filter(x => (f.acc === "all" || x.acc === f.acc) && (x.n ? hi >= dimRec : (x.d >= lo && x.d <= hi)))
    .sort((a, b) => ((a.n ? dimRec + a.d : a.d) - (b.n ? dimRec + b.d : b.d)) || a.acc.localeCompare(b.acc));
  const crmAccs = ["dv", "bm"].filter(acc => crmList.some(x => x.acc === acc));
  const crmHtml = crmAccs.map(acc => {
    const items = crmList.filter(x => x.acc === acc);
    return `<div class="u-mt-12px"><div class="u-fw-700_c-0f766e">🏧 Nộp tiền qua máy CRM (TK ${bankAccLabel(acc)})</div>
      <ul class="u-m-4px-0-0-18px_fs-13px">${items.map(x => `<li>Ngày <strong>${x.n ? bankDepDateLabel({ d: x.d, n: true }) : x.d}</strong>: ${fmt(x.total)} đ${x.items.length > 1 ? ` (${x.items.map((/** @type {Partial<HniReconDep>} */ i) => fmt(i.amt)).join(" + ")})` : ""}${x.used ? " — đã tính vào giấy nộp" : ""}</li>`).join("")}</ul></div>`;
  }).join("");
  const um = rec.unmatched.filter(x => (f.acc === "all" || x.a === f.acc));
  const umHtml = um.length ? `
    <div class="u-mt-12px_p-8px_b-1px-soli-7dfd">
      <div class="u-fw-700_c-92400e">Tiền nộp vào ngân hàng chưa khớp giấy nộp nào (${um.length})</div>
      <ul class="u-m-4px-0-0-18px_fs-13px">${um.map(x => `<li>TK ${bankAccLabel(x.a)} • ${bankDepDateLabel(x)} • <strong>${fmt(x.amt)}</strong> đ${x.ref ? ` • ${escXml(x.ref)}` : ""}${x.prevMonthHint ? " <small>(có thể là tiền của cuối tháng trước)</small>" : ""}</li>`).join("")}</ul></div>` : "";

  setHtml(box, `
    <div class="u-d-flex_fw-wrap_g-8px_ai-center">
      <label class="btn-blue btn-sm u-d-inline-flex u-c-pointer_ai-center_g-4px">📂 Chọn file sao kê (.xlsx)
        <input type="file" id="bankReconcileFileInput" multiple accept=".xlsx,.xls,.csv,.tsv,.txt,.html,.htm" class="u-d-none" data-act-change="@reset handleBankReconcileFiles(this.files)"></label>
      ${bd ? `<button type="button" class="btn-white btn-sm u-b-1px-solid-fecaca_c-b91c1c" data-act-click="clearBankDepsForMonth()">🗑 Xóa sao kê đã nạp của tháng</button>` : ""}
      <small class="u-c-64748b">Có thể chọn cùng lúc file TK Bán máy và TK Dịch vụ. Nạp lại file trùng không bị cộng 2 lần.</small>
    </div>
    ${pendingHtml}${summaryHtml}${tableHtml}${crmHtml}${umHtml}`);
}
/** @param {number} i @param {number | string} val */
export function setBankRecPendingAccount(i, val) {
  const pf = bankRecPendingFiles[i];
  if (!pf || (val !== "bm" && val !== "dv")) return;
  pf.account = val;
}
/** @param {FileList | File[]} fileList */
export async function handleBankReconcileFiles(fileList) {
  if (blockIfStaffCloudAccount("Nạp sao kê đối chiếu tiền nộp ngân hàng")) return;
  const files = Array.from(fileList || []).filter(Boolean);
  if (!files.length) return;
  const modalEl = document.getElementById("bankReconcileModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const targetMk = (modalEl && modalEl.dataset.targetMk) || getMonthKey();
  const openSeq = (modalEl && modalEl.dataset.openSeq) || "";
  if (getMonthKey() !== targetMk) { closeBankReconcileModal(); return; }
  const isStale = () => getMonthKey() !== targetMk || (wasOpen && (!modalEl || !modalEl.classList.contains("open") || modalEl.dataset.openSeq !== openSeq));
  const errs = [];
  for (const file of files) {
    if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
    try {
      const text = await readReportFileToText(file);
      if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
      const lines = text.split(/\r\n?|\n/).filter(l => l.trim());
      const res = parseBankDepositStatement(lines, file.name || "file");
      if (!res.ok) { errs.push(`${file.name}: ${res.error}`); continue; }
      if (!res.deposits?.length && !(res.fromP && res.toP)) { errs.push(`${file.name}: không có khoản nộp tiền tại quầy / CRM nào.`); continue; }
      bankRecPendingFiles.push(res);
    } catch (e) {
      if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
      errs.push(`${file.name}: ${e && e.message ? e.message : e}`);
    }
  }
  if (isStale()) { if (getMonthKey() !== targetMk) closeBankReconcileModal(); return; }
  renderBankReconcileBody();
  if (errs.length) uiAlert("Một số file không đọc được:\n\n" + errs.join("\n"));
}
export function saveBankRecPendingFiles() {
  if (blockIfStaffCloudAccount("Lưu sao kê đối chiếu tiền nộp ngân hàng")) return;
  const modalEl = document.getElementById("bankReconcileModal");
  if (modalEl && modalEl.dataset.targetMk && getMonthKey() !== modalEl.dataset.targetMk) {
    closeBankReconcileModal();
    return;
  }
  if (!bankRecPendingFiles.length) return;
  const m = ensureMonth();
  const res = mergeBankDepsForMonth(m.bankDeps, bankRecPendingFiles, currentYear, currentMonth);
  emitSignal("undoPoint", "Nạp sao kê đối chiếu nộp ngân hàng", null, "meta");
  m.bankDeps = res.bankDeps;
  setBankRecPendingFiles([]);
  saveDB(`${getMonthKey()}/meta`);
  renderBankReconcileBody();
  try { safeRenderApp(); } catch (e) { swallow(e, "13-bank-deposit-reconcile:566"); }
  showQuickToast(`🏦 Đã lưu ${res.added} khoản nộp mới${res.skipped ? ` • bỏ qua ${res.skipped} khoản ngoài tháng ${currentMonth}` : ""}`);
  if (res.truncated) uiAlert(`⚠️ Tháng này vượt quá ${BANK_DEP_MAX_ITEMS} khoản nộp — ${res.truncated} khoản cuối KHÔNG được lưu, kết quả đối chiếu các ngày cuối có thể thiếu.\nHãy xóa sao kê đã nạp của tháng rồi chỉ nạp các file cần đối chiếu.`);
}
export async function clearBankDepsForMonth() {
  if (blockIfStaffCloudAccount("Xóa sao kê đối chiếu tiền nộp ngân hàng")) return;
  if (!ensureMonth().bankDeps) return;
  const mk = getMonthKey();
  if (!(await uiConfirm(`Xóa toàn bộ sao kê đã nạp để đối chiếu tháng ${currentMonth}/${currentYear}? (Có thể Ctrl + Z để hoàn tác)`))) return;
  if (getMonthKey() !== mk) return; // đã đổi tháng trong lúc hỏi
  const m = ensureMonth();
  if (!m.bankDeps) return;
  emitSignal("undoPoint", "Xóa sao kê đối chiếu nộp ngân hàng", null, "meta");
  m.bankDeps = null;
  saveDB(`${getMonthKey()}/meta`);
  renderBankReconcileBody();
  try { safeRenderApp(); } catch (e) { swallow(e, "13-bank-deposit-reconcile:583"); }
}
// Dòng trạng thái ngắn ngay trên Mục V của từng ngày (chỉ Quản lý, chỉ khi tháng đã nạp sao kê)
/** @param {number} [dayNum] */
export function renderBankDepositDayBadge(dayNum) {
  try {
    if (isStaffCloudAccount()) return "";
    const m = ensureMonth();
    if (!sanitizeBankDeps(m.bankDeps)) return "";
    const rec = computeBankReconcileForCurrentMonth();
    const rows = rec.rows.filter(r => r.day === dayNum);
    if (!rows.length) return "";
    const parts = rows.map(r => {
      const s = BANK_REC_STATUS[r.st] || BANK_REC_STATUS.pending;
      const extra = r.st === "diff" ? ` ${fmtSigned(r.diff)} đ` : (r.st.startsWith("ok") && r.deps[0] ? ` (${bankDepDateLabel(r.deps[0])})` : "");
      return `<span class="u-fw-600 ${s.cls}">${s.ico} ${bankAccLabel(r.acc)}: ${s.txt}${extra}</span>`;
    });
    return `<div class="no-print u-m-6px-0_p-6px-10px_b-1px-9c09" data-bank-day-badge="${dayNum}">
      <span>🏦 Ngân hàng:</span>${parts.join("<span class='u-c-cbd5e1'>•</span>")}
      <button type="button" class="btn-white btn-sm u-b-1px-solid-border_ml-auto" data-act-click="openBankReconcileModal()">Xem đối chiếu</button></div>`;
  } catch {
    return "";
  }
}
// nút bỏ các file sao kê vừa đọc (chưa lưu).
export function clearBankRecPendingFiles() {
  setBankRecPendingFiles([]);
  renderBankReconcileBody();
}
