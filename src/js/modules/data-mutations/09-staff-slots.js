// Đổi người / nghỉ ở cột Nhân viên, lịch sử đổi cột, cài đặt Nhân viên.
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { escXml } from "../core/ui-toast.js";
import { isStaffProtected } from "../print-export-storage/06-is-staff-protected.js";
import { DEFAULT_STAFF } from "../pure/app-constants.js";
import { cleanTextCap, hasOwn } from "../pure/data-sanitize.js";
import { getEffectiveStaffForDay, parseStrictIntIndex } from "../pure/day-staff.js";
import { buildStaffErpHashes, doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { vnDateParts } from "../pure/format-vn.js";
import { normalizeStr } from "../pure/report-text.js";
import { renderApp } from "../render-views/02-render-app.js";
import { hasStaffDayData, renderTabs } from "../render-views/02-render-views.js";
import { cloudUser } from "../state/cloud-sync.js";
import { currentMonth, currentTab, currentYear } from "../state/core.js";
import { staffConfigUnlocked } from "../state/print-export-storage.js";
import { pushUndoState } from "../undo-auth-admin/01-undo-redo.js";
import { auditLog, openV751Modal } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege } from "../undo-auth-admin/07-act-as-staff.js";
import { addDayActivityLog } from "../undo-auth-admin/07-add-day-activity-log.js";

// ĐỔI NGƯỜI giữa tháng (NV nghỉ / NV mới vào thay cùng STT). Trước đây sửa tên ở bảng Nhân sự
// làm MỌI ngày trong tháng (kể cả ngày người cũ đã làm) đổi sang tên người mới: phiếu in, xuất Excel,
// tra cứu, báo cáo Telegram đều ghi nhầm người. Nay các ngày TRƯỚC ngày bắt đầu được "chốt" lại người cũ
// (ghi vào dayStaffOverrides của từng ngày có số liệu), còn từ ngày bắt đầu trở đi dùng người mới.
export function applyStaffReplacementFromDay(m, idx, fromDay) {
  const idxN = parseStrictIntIndex(idx), fromN = parseStrictIntIndex(fromDay);
  if (!m || !Array.isArray(m.staff) || !Number.isInteger(idxN) || idxN < 0 || idxN > 8 || !Number.isInteger(fromN) || fromN < 1 || fromN > 32) return [];
  const old = m.staff[idxN] || {};
  const oldName = String(old.name || "").trim();
  if (!oldName) return [];
  const snap = {
    name: oldName,
    fullName: String(old.fullName || "").trim(),
    erpCode: String(old.erpCode || "").trim(),
    erpHashes: Array.isArray(old.erpHashes) ? old.erpHashes.slice() : [],
    bccs: String(old.bccs || "").trim()
  };
  const keptDays = [];
  Object.keys(m.days || {}).forEach(dk => {
    const dN = Number(dk);
    if (!Number.isInteger(dN) || dN < 1 || dN >= fromN) return;
    const d = m.days[dk];
    if (!d || typeof d !== "object") return;
    if (!hasStaffDayData(dN, idxN)) return;
    if (!d.dayStaffOverrides || typeof d.dayStaffOverrides !== "object" || Array.isArray(d.dayStaffOverrides)) d.dayStaffOverrides = {};
    const cur = d.dayStaffOverrides[String(idxN)];
    if (cur && typeof cur === "object" && String(cur.name || "").trim()) return; // ngày đó đã có NV tạm riêng -> giữ nguyên
    d.dayStaffOverrides[String(idxN)] = JSON.parse(JSON.stringify(snap));
    keptDays.push(dN);
  });
  return keptDays.sort((a, b) => a - b);
}
export function findStaffErpConflict(m, idxN, erpVal) {
  const newTokens = String(erpVal || "").split(/[,\s;/|]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
  if (!newTokens.length || !m || !Array.isArray(m.staff)) return "";
  for (let i = 0; i < 9; i++) {
    if (i === idxN || !m.staff[i]) continue;
    const otherTokens = String(m.staff[i].erpCode || "").split(/[,\s;/|]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
    const conflictTok = newTokens.find(tok => otherTokens.includes(tok) || (typeof doesStaffMatchErpToken === "function" && doesStaffMatchErpToken(m.staff[i], tok)));
    if (conflictTok) {
      const otherName = m.staff[i].name || ("NV #" + (i + 1));
      return `✖ Mã ERP "${conflictTok}" đã được gán cho [${otherName}] (STT ${i + 1})! Mỗi nhân viên cần dùng Mã ERP riêng để tránh nhầm cột khi đăng nhập.`;
    }
  }
  return "";
}
export function defaultStaffSlotName(idxN) {
  return (Array.isArray(DEFAULT_STAFF) && DEFAULT_STAFF[idxN] && DEFAULT_STAFF[idxN].name) ? DEFAULT_STAFF[idxN].name : ("NV" + (idxN + 1));
}
// thực hiện ĐỔI NGƯỜI cho 1 STT từ ngày fromDay (dùng chung cho: sửa tên ở bảng Nhân sự, nút 👥 "Người mới vào thay", "Nghỉ từ ngày").
// info = { name, erpCode?, bccs? }. Người cũ được giữ tên trên các ngày < fromDay có số liệu. Trả về { kept, oldName }.
export function performStaffSwap(m, idxN, fromDay, info) {
  const old = m.staff[idxN] || {};
  const oldName = String(old.name || "").trim();
  const newName = cleanTextCap(String((info && info.name) || "").trim(), 40) || defaultStaffSlotName(idxN);
  pushUndoState(`Đổi người STT ${idxN + 1}: ${oldName} → ${newName} (từ ngày ${fromDay})`, null, null);
  const kept = isRealStaffNameForSwap(oldName, idxN) ? applyStaffReplacementFromDay(m, idxN, fromDay) : [];
  m.staff[idxN].name = newName;
  // Người mới: bỏ mã ERP / User BCCS2 / họ tên đầy đủ của người cũ để báo cáo không gán nhầm.
  const erp = cleanTextCap(String((info && info.erpCode) || "").trim(), 60);
  m.staff[idxN].erpCode = erp;
  delete m.staff[idxN].erpHashes;
  if (erp && typeof buildStaffErpHashes === "function") {
    const h = buildStaffErpHashes(erp, null);
    if (h.length) m.staff[idxN].erpHashes = h;
  }
  m.staff[idxN].bccs = cleanTextCap(String((info && info.bccs) || "").trim(), 180);
  if (hasOwn(m.staff[idxN], "fullName")) m.staff[idxN].fullName = "";
  kept.forEach(dN => { try { addDayActivityLog(dN, `👥 STT ${idxN + 1} giữ tên ${oldName} (từ ngày ${fromDay} là ${newName})`); } catch (e) { swallow(e, "09-staff-slots:91"); } });
  saveDB([`${getMonthKey()}/meta`, ...kept.map(dN => `${getMonthKey()}/day/${dN}`)]);
  try { auditLog("Đổi người cùng STT", `STT ${idxN + 1}: ${oldName} → ${newName} từ ngày ${fromDay}/${currentMonth} (giữ tên cũ ${kept.length} ngày)`); } catch (e) { swallow(e, "09-staff-slots:93"); }
  renderTabs(); renderApp();
  return { kept, oldName, newName };
}
// lịch sử 1 STT trong tháng: các đoạn ngày liên tiếp (theo ngày có số liệu) cùng 1 người.
export function computeStaffSlotHistory(m, idx) {
  const idxN = parseStrictIntIndex(idx);
  const runs = [];
  if (!m || !Number.isInteger(idxN) || idxN < 0 || idxN > 8) return runs;
  for (let dN = 1; dN <= 31; dN++) {
    if (!(m.days && hasOwn(m.days, String(dN)) && hasStaffDayData(dN, idxN))) continue;
    const eff = getEffectiveStaffForDay(m, dN, idxN);
    const last = runs[runs.length - 1];
    if (last && normalizeStr(last.name) === normalizeStr(eff.name)) { last.to = dN; last.days.push(dN); }
    else runs.push({ name: eff.name, from: dN, to: dN, days: [dN], kept: !!eff.isDayTemp });
  }
  return runs;
}
// lần đổi người gần nhất của 1 STT = người được "giữ tên" ở ngày muộn nhất (khác người hiện tại).
export function findLatestStaffSwap(m, idxN) {
  if (!m || !m.days || !Array.isArray(m.staff) || !m.staff[idxN]) return null;
  const curName = normalizeStr(m.staff[idxN].name || "");
  let lastDay = 0, snap = null;
  for (let dN = 31; dN >= 1; dN--) {
    const d = hasOwn(m.days, String(dN)) ? m.days[dN] : null;
    const ov = d && d.dayStaffOverrides && typeof d.dayStaffOverrides === "object" ? d.dayStaffOverrides[String(idxN)] : null;
    if (ov && typeof ov === "object" && String(ov.name || "").trim() && normalizeStr(ov.name) !== curName) { lastDay = dN; snap = ov; break; }
  }
  if (!snap) return null;
  const key = normalizeStr(snap.name);
  const days = [];
  for (let dN = 1; dN <= 31; dN++) {
    const d = hasOwn(m.days, String(dN)) ? m.days[dN] : null;
    const ov = d && d.dayStaffOverrides && typeof d.dayStaffOverrides === "object" ? d.dayStaffOverrides[String(idxN)] : null;
    if (ov && typeof ov === "object" && normalizeStr(ov.name || "") === key) days.push(dN);
  }
  return { snap: JSON.parse(JSON.stringify(snap)), days, lastDay };
}
export function undoStaffSwapData(m, idxN, latest) {
  const st = m.staff[idxN];
  st.name = cleanTextCap(String(latest.snap.name || "").trim(), 40) || defaultStaffSlotName(idxN);
  st.erpCode = String(latest.snap.erpCode || "").trim();
  if (Array.isArray(latest.snap.erpHashes) && latest.snap.erpHashes.length) st.erpHashes = latest.snap.erpHashes.slice();
  else delete st.erpHashes;
  st.bccs = String(latest.snap.bccs || "").trim();
  const fn = String(latest.snap.fullName || "").trim();
  if (fn) st.fullName = fn; else if (hasOwn(st, "fullName")) st.fullName = "";
  latest.days.forEach(dN => { const d = m.days[dN]; if (d && d.dayStaffOverrides) delete d.dayStaffOverrides[String(idxN)]; });
}
export function canEditStaffSlotsNow(label) {
  if (blockIfStaffCloudAccount(label)) return false;
  if (isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege()) {
    uiAlert("Phần Nhân sự đang được khóa bằng mật khẩu! Bấm [🔓 Mở khóa sửa] trước.");
    return false;
  }
  return true;
}
export function staffSwapDefaultDay() {
  const vn = vnDateParts(getCloudNowMs());
  const tabDay = (typeof currentTab === "string" && /^day-\d+$/.test(currentTab)) ? Number(currentTab.slice(4)) : 0;
  return Math.min(31, Math.max(1, tabDay || ((vn.month === currentMonth && vn.year === currentYear) ? vn.day : 1)));
}
// ---- Hộp thoại 👥 Đổi người / Lịch sử (bảng Nhân sự) ----
export function openStaffSlotModal(idx) {
  const idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  const m = ensureMonth();
  const st = m.staff[idxN] || {};
  const runs = computeStaffSlotHistory(m, idxN);
  const canEdit = !isStaffCloudAccount() && !(isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege());
  const latest = findLatestStaffSwap(m, idxN);
  const mm = String(currentMonth).padStart(2, "0");
  const hist = runs.length
    ? `<table class="rr-table" style="width:100%;"><thead><tr><th>Ngày</th><th class="left">Người làm</th><th>Số ngày có số liệu</th></tr></thead><tbody>${
        runs.map(r => `<tr><td class="center" style="white-space:nowrap;">${r.from === r.to ? `${r.from}/${mm}` : `${r.from}–${r.to}/${mm}`}</td><td class="left"><strong>${escXml(r.name)}</strong>${r.kept ? ` <span class="cfg-muted" style="font-size:12px;">(người trước)</span>` : ""}</td><td class="center">${r.days.length}</td></tr>`).join("")
      }</tbody></table>`
    : `<div class="cfg-muted">Tháng này STT ${idxN + 1} chưa có số liệu ngày nào.</div>`;
  const defDay = staffSwapDefaultDay();
  const editHtml = canEdit ? `
    <div style="margin-top:14px; padding:10px; border:1px solid #bfdbfe; background:#eff6ff; border-radius:8px;">
      <div style="font-weight:700; margin-bottom:6px;">🔁 Người mới vào thay</div>
      <div class="cfg-muted" style="font-size:12px; margin-bottom:8px;">Các ngày trước ngày bắt đầu vẫn ghi tên ${escXml(st.name || "")}. Từ ngày bắt đầu, số liệu STT ${idxN + 1} tính cho người mới.</div>
      <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); gap:8px;">
        <label style="font-size:13px;">Tên người mới<input type="text" id="ssmName" maxlength="40" class="yellow-input" style="width:100%;" /></label>
        <label style="font-size:13px;">Mã NV ERP<input type="text" id="ssmErp" maxlength="60" class="yellow-input" style="width:100%;" /></label>
        <label style="font-size:13px;">User BCCS2<input type="text" id="ssmBccs" maxlength="180" class="yellow-input" style="width:100%;" /></label>
        <label style="font-size:13px;">Bắt đầu từ ngày<input type="number" id="ssmFrom" min="1" max="31" value="${defDay}" class="yellow-input" style="width:100%;" /></label>
      </div>
      <div style="margin-top:8px; text-align:right;"><button type="button" class="btn-blue btn-sm" data-act-click="submitStaffSlotSwap(${idxN})">✅ Đổi người</button></div>
    </div>
    <div style="margin-top:10px; padding:10px; border:1px solid #fde68a; background:#fffbeb; border-radius:8px; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
      <span style="font-weight:700;">🚪 ${escXml(st.name || "")} nghỉ từ ngày</span>
      <input type="number" id="ssmLeaveFrom" aria-label="Nghỉ từ ngày" min="1" max="31" value="${defDay}" class="yellow-input" style="width:70px;" />
      <span class="cfg-muted" style="font-size:12px;">(STT ${idxN + 1} để trống, các ngày trước vẫn ghi tên ${escXml(st.name || "")})</span>
      <button type="button" class="btn-amber btn-sm" style="margin-left:auto;" data-act-click="submitStaffSlotLeave(${idxN})">Xác nhận nghỉ</button>
    </div>
    ${latest ? `<div style="margin-top:10px; display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
      <span class="cfg-muted" style="font-size:12px;">Lần đổi gần nhất: ${escXml(latest.snap.name)} → ${escXml(st.name || "")}</span>
      <button type="button" class="btn-white btn-sm" style="border:1px solid #fca5a5; color:#b91c1c;" data-act-click="undoLatestStaffSwap(${idxN})">↩️ Hoàn tác lần đổi gần nhất</button>
    </div>` : ""}
  ` : `<div class="cfg-muted" style="margin-top:12px;">🔒 Chỉ Quản lý (đã mở khóa Nhân sự) mới đổi người được.</div>`;
  openV751Modal("staffSlotModal", `👥 STT ${idxN + 1}: ${escXml(st.name || "")} — tháng ${mm}/${currentYear}`, `
    <div style="font-weight:700; margin-bottom:6px;">Lịch sử trong tháng</div>
    ${hist}
    ${editHtml}`, 640);
}
export function closeStaffSlotModal() {
  const bd = document.getElementById("staffSlotModal");
  if (bd) bd.classList.remove("open");
}
export function readStaffSlotDay(id) {
  const el = document.getElementById(id);
  const v = parseInt(String(el ? el.value : "").trim(), 10);
  return (Number.isInteger(v) && v >= 1 && v <= 31) ? v : 0;
}
export async function submitStaffSlotSwap(idx) {
  const idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (!canEditStaffSlotsNow("Đổi người trong Nhân sự")) return;
  const targetMk = getMonthKey();
  let m = ensureMonth();
  const name = cleanTextCap(String((document.getElementById("ssmName") || {}).value || "").trim(), 40);
  const erp = cleanTextCap(String((document.getElementById("ssmErp") || {}).value || "").trim(), 60);
  const bccs = cleanTextCap(String((document.getElementById("ssmBccs") || {}).value || "").trim(), 180);
  const fromDay = readStaffSlotDay("ssmFrom");
  if (!name) { uiAlert("Nhập tên người mới."); return; }
  if (!fromDay) { uiAlert("Ngày bắt đầu không hợp lệ (1–31)."); return; }
  if (normalizeStr(name) === normalizeStr(m.staff[idxN].name || "")) { uiAlert(`STT ${idxN + 1} đang là ${name} rồi. Nếu chỉ sửa mã ERP / BCCS2, sửa trực tiếp ở bảng Nhân sự.`); return; }
  const dupIdx = m.staff.findIndex((s, i) => i !== idxN && s && normalizeStr(s.name || "") === normalizeStr(name));
  if (dupIdx >= 0) {
    if (!(await uiConfirm(`Tên "${name}" đang có ở STT ${dupIdx + 1}. Vẫn đặt cho STT ${idxN + 1}?`))) return;
    if (getMonthKey() !== targetMk || !canEditStaffSlotsNow("Đổi người trong Nhân sự")) { renderApp(); return; }
    m = ensureMonth();
  }
  const conflictMsg = erp ? findStaffErpConflict(m, idxN, erp) : "";
  if (conflictMsg) { uiAlert(conflictMsg); return; }
  const oldName = m.staff[idxN].name || "";
  if (!(await uiConfirm(`STT ${idxN + 1}: ${name} vào thay ${oldName} từ ngày ${fromDay}/${currentMonth}.\nCác ngày trước đó vẫn ghi tên ${oldName}. Đồng ý?`, { okLabel: "Đổi người" }))) return;
  if (getMonthKey() !== targetMk || !canEditStaffSlotsNow("Đổi người trong Nhân sự")) { renderApp(); return; }
  m = ensureMonth();
  if (!Array.isArray(m.staff) || !m.staff[idxN]) return;
  const conflictMsg2 = erp ? findStaffErpConflict(m, idxN, erp) : "";
  if (conflictMsg2) { uiAlert(conflictMsg2); return; }
  const res = performStaffSwap(m, idxN, fromDay, { name, erpCode: erp, bccs });
  openStaffSlotModal(idxN);
  uiAlert(`✅ Từ ngày ${fromDay}, STT ${idxN + 1} là ${res.newName}. ${res.kept.length} ngày trước đó vẫn ghi ${res.oldName}.${cloudUser ? "\n\nNếu dùng Cloud: vào Cấu hình & Phân quyền gán tài khoản cho người mới và khóa tài khoản người cũ." : ""}`);
}
export async function submitStaffSlotLeave(idx) {
  const idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (!canEditStaffSlotsNow("Đổi người trong Nhân sự")) return;
  const targetMk = getMonthKey();
  let m = ensureMonth();
  const fromDay = readStaffSlotDay("ssmLeaveFrom");
  if (!fromDay) { uiAlert("Ngày không hợp lệ (1–31)."); return; }
  const oldName = m.staff[idxN].name || "";
  if (!isRealStaffNameForSwap(oldName, idxN)) { uiAlert(`STT ${idxN + 1} đang để trống rồi.`); return; }
  if (!(await uiConfirm(`${oldName} nghỉ từ ngày ${fromDay}/${currentMonth}.\nSTT ${idxN + 1} sẽ để trống (tên ${defaultStaffSlotName(idxN)}); các ngày trước vẫn ghi tên ${oldName}. Đồng ý?`, { okLabel: "Xác nhận nghỉ" }))) return;
  if (getMonthKey() !== targetMk || !canEditStaffSlotsNow("Đổi người trong Nhân sự")) { renderApp(); return; }
  m = ensureMonth();
  if (!Array.isArray(m.staff) || !m.staff[idxN] || !isRealStaffNameForSwap(m.staff[idxN].name || "", idxN)) { renderApp(); return; }
  const res = performStaffSwap(m, idxN, fromDay, { name: defaultStaffSlotName(idxN) });
  openStaffSlotModal(idxN);
  uiAlert(`✅ ${res.oldName} nghỉ từ ngày ${fromDay}. ${res.kept.length} ngày trước đó vẫn ghi ${res.oldName}.`);
}
export async function undoLatestStaffSwap(idx) {
  const idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  if (!canEditStaffSlotsNow("Hoàn tác đổi người")) return;
  const targetMk = getMonthKey();
  let m = ensureMonth();
  const latest = findLatestStaffSwap(m, idxN);
  if (!latest) { uiAlert("STT này không có lần đổi người nào để hoàn tác."); return; }
  const curName = m.staff[idxN].name || "";
  if (!(await uiConfirm(`Hoàn tác: STT ${idxN + 1} trở lại là ${latest.snap.name} (bỏ ${curName}).\n\nSố liệu mọi ngày của STT ${idxN + 1} sẽ lại tính cho ${latest.snap.name}. Dùng khi đổi người nhầm.`, { okLabel: "Hoàn tác" }))) return;
  if (getMonthKey() !== targetMk || !canEditStaffSlotsNow("Hoàn tác đổi người")) { renderApp(); return; }
  m = ensureMonth();
  const latestNow = findLatestStaffSwap(m, idxN);
  if (!latestNow) { renderApp(); return; }
  const curNameNow = m.staff[idxN]?.name || "";
  pushUndoState(`Hoàn tác đổi người STT ${idxN + 1}: ${curNameNow} → ${latestNow.snap.name}`, null, null);
  undoStaffSwapData(m, idxN, latestNow);
  latestNow.days.forEach(dN => { try { addDayActivityLog(dN, `↩️ Hoàn tác đổi người STT ${idxN + 1} (trở lại ${latestNow.snap.name})`); } catch (e) { swallow(e, "09-staff-slots:275"); } });
  saveDB([`${targetMk}/meta`, ...latestNow.days.map(dN => `${targetMk}/day/${dN}`)]);
  try { auditLog("Hoàn tác đổi người", `STT ${idxN + 1}: ${curNameNow} → ${latestNow.snap.name} (${latestNow.days.length} ngày)`); } catch (e) { swallow(e, "09-staff-slots:277"); }
  renderTabs(); renderApp();
  openStaffSlotModal(idxN);
}
export function isRealStaffNameForSwap(name, idx) {
  const n = normalizeStr(String(name || ""));
  return !!n && !/^nv\s*\d$/.test(n) && n !== normalizeStr("NV" + (idx + 1));
}
export async function updStaffCfg(idx, field, val) {
  const idxN = parseStrictIntIndex(idx);
  if (!Number.isInteger(idxN) || idxN < 0 || idxN > 8) return;
  const maxLens = { name: 40, erpCode: 60, bccs: 180, fullName: 80 };
  if (typeof field !== "string" || !hasOwn(maxLens, field)) return;
  if (blockIfStaffCloudAccount("Thay đổi danh sách Nhân sự")) { renderApp(); return; }
  if (isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege()) {
    uiAlert("Phần Nhân sự đang được khóa bằng mật khẩu!");
    renderApp();
    return;
  }
  if (val !== null && val !== undefined && typeof val !== "string" && typeof val !== "number") {
    renderApp();
    return;
  }
  const targetMk = getMonthKey();
  const canEditStaffCfgNow = () => {
    if (getMonthKey() !== targetMk) { renderApp(); return false; }
    if (blockIfStaffCloudAccount("Thay đổi danh sách Nhân sự")) { renderApp(); return false; }
    if (isStaffProtected() && !staffConfigUnlocked && !hasFullManagerPrivilege()) {
      uiAlert("Phần Nhân sự đang được khóa bằng mật khẩu!");
      renderApp();
      return false;
    }
    return true;
  };
  let m = ensureMonth();
  if (!Array.isArray(m.staff) || !m.staff[idxN] || typeof m.staff[idxN] !== "object") return;
  const cleanVal = cleanTextCap(String(val ?? "").trim(), maxLens[field]);
  if (m.staff[idxN][field] === cleanVal) return;
  if (field === "erpCode" && cleanVal) {
    const conflictMsg = findStaffErpConflict(m, idxN, cleanVal);
    if (conflictMsg) { uiAlert(conflictMsg); renderApp(); return; }
  }
  // đổi TÊN của 1 STT đã có người và đã có số liệu -> hỏi: người khác vào thay (giữ tên cũ cho các ngày trước) hay chỉ sửa chính tả.
  if (field === "name" && cleanVal && isRealStaffNameForSwap(m.staff[idxN].name, idxN)
      && normalizeStr(m.staff[idxN].name) !== normalizeStr(cleanVal)) {
    const daysWithData = [];
    for (let dN = 1; dN <= 31; dN++) if (m.days && hasOwn(m.days, String(dN)) && hasStaffDayData(dN, idxN)) daysWithData.push(dN);
    if (daysWithData.length) {
      const oldName = m.staff[idxN].name;
      const isSwap = await uiConfirm(
        `STT ${idxN + 1}: đổi "${oldName}" thành "${cleanVal}".\n\n`
        + `"${oldName}" đã có số liệu ${daysWithData.length} ngày trong tháng.\n\n`
        + `• Nếu đây là NGƯỜI KHÁC vào thay: bấm "Người mới vào thay" để các ngày trước vẫn ghi tên ${oldName}.\n`
        + `• Nếu chỉ sửa lại cách viết tên của chính người này: bấm "Chỉ sửa tên" (đổi tên cả tháng).`,
        { okLabel: "Người mới vào thay", cancelLabel: "Chỉ sửa tên", noEscape: true }
      );
      if (!canEditStaffCfgNow()) return;
      m = ensureMonth();
      if (!Array.isArray(m.staff) || !m.staff[idxN] || typeof m.staff[idxN] !== "object") return;
      if (isSwap) {
        const vn = vnDateParts(getCloudNowMs());
        const tabDay = (typeof currentTab === "string" && /^day-\d+$/.test(currentTab)) ? Number(currentTab.slice(4)) : 0;
        const defDay = tabDay || ((vn.month === currentMonth && vn.year === currentYear) ? vn.day : (Math.max(...daysWithData) + 1));
        const ans = await uiPrompt(`"${cleanVal}" bắt đầu làm từ ngày nào (1–31)?\nCác ngày TRƯỚC ngày này vẫn ghi tên ${oldName}.`, String(Math.min(31, Math.max(1, defDay))));
        if (ans === null || ans === undefined) { renderApp(); return; }
        if (!canEditStaffCfgNow()) return;
        m = ensureMonth();
        if (!Array.isArray(m.staff) || !m.staff[idxN] || typeof m.staff[idxN] !== "object") return;
        const fromDay = parseInt(String(ans).trim(), 10);
        if (!Number.isInteger(fromDay) || fromDay < 1 || fromDay > 31) { uiAlert("Ngày không hợp lệ (1–31). Chưa đổi gì."); renderApp(); return; }
        const res = performStaffSwap(m, idxN, fromDay, { name: cleanVal });
        uiAlert(`✅ Từ ngày ${fromDay}, STT ${idxN + 1} là ${cleanVal}. ${res.kept.length} ngày trước đó vẫn ghi ${oldName}.\n\nNhớ nhập Mã NV ERP / User BCCS2 của ${cleanVal} ở bảng Nhân sự (hoặc bấm nút 👥 của STT này), và (nếu dùng Cloud) vào Cấu hình & Phân quyền gán tài khoản cho người mới, khóa tài khoản người cũ.`);
        return;
      }
    }
  }
  pushUndoState(`Sửa thông tin nhân sự (${m.staff[idxN].name || ("#" + (idxN + 1))})`, null, "meta");
  m.staff[idxN][field] = cleanVal;
  if (field === "erpCode" && typeof buildStaffErpHashes === "function") {
    const nextHashes = buildStaffErpHashes(cleanVal, null);
    if (nextHashes.length) m.staff[idxN].erpHashes = nextHashes;
    else delete m.staff[idxN].erpHashes;
  }
  saveDB(`${targetMk}/meta`); renderTabs(); renderApp();
}
