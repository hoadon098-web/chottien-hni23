// V22.1: tách từ 06-staff-code-unlock-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: submitStaffErpUnlock, installStaffSessionGuards
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { syncActiveStaffSlotFromCloud } from "../cloud-sync/08-staff-active-slot.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { saveDB } from "../core/01-save-db.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { isPinnedPersonalStaffAccount, isRealStaffAccount, isStaffAccountWithoutSlot, isStaffCloudAccount } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { runPendingDayLocks } from "../data-mutations/04-data-mutations-p2.js";
import { autoLockDaysAfterCutoff } from "../data-mutations/04b-day-lock-auto.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { STAFF_IDLE_END_MS, STAFF_SESSION_ERP_KEY } from "../pure/app-keys.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { vnDateParts } from "../pure/format-vn.js";
import { jumpToToday } from "../render-views/02-render-views.js";
import { getSharedReportsForDay, getUnpulledSharedReports } from "../core/report-queries.js";
import { isSharedReportFresh } from "../core/shared-report.js";
import { pullMySharedReports } from "../reports-import/03-pull-my-shared-reports.js";
import { cloudServerTimeOffsetMs } from "../state/cloud-sync.js";
import { cloudStaffPinnedSlot, cloudUser, managerPreviewStaffMode, staffSelfEditCtx } from "../state/session.js";
import { currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { pingDeviceStatusNow } from "../admin/03-device-presence.js";
import { endStaffSession } from "./06-end-staff-session.js";
import { isUserCurrentlyTyping } from "../core/active-input.js";
import { closeStaffErpUnlockModal } from "../core/close-modals.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { flushStaffPendingSyncNow, noteStaffActivity } from "./06-staff-code-unlock.js";
import { STAFF_DAY_CUTOFF_HOUR_VN } from "../core/staff-day-window.js";
import { hasFullManagerPrivilege } from "../core/manager-guard.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { flashDayTarget } from "../core/focus-section.js";

export function submitStaffErpUnlock() {
  const err = document.getElementById("staffErpModalErr");
  const inp = document.getElementById("staffErpCodeInput");
  const now = Date.now();
  const rlSec = checkPwRateLimit("staff_erp_unlock"); // khóa giữ nguyên sau F5
  if (staffSelfEditCtx.lockUntil > now || rlSec > 0) {
    const secLeft = Math.max(rlSec, Math.ceil((staffSelfEditCtx.lockUntil - now) / 1000));
    if (err) err.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${secLeft} giây rồi thử lại!`;
    return;
  }

  const entered = String(inp ? inp.value : "").trim().toLowerCase();
  if (!entered) {
    if (err) err.textContent = "⚠️ Vui lòng nhập Mã nhân viên ERP của bạn!";
    if (inp) inp.focus();
    return;
  }

  let m = ensureMonth();
  const curOpenDay = (currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0;
  let matchedIdx = -1;
  for (let i = 0; i < 9; i++) {
    const st = (curOpenDay >= 1 && curOpenDay <= 31) ? getEffectiveStaffForDay(m, curOpenDay, i) : m.staff[i];
    if (doesStaffMatchErpToken(st, entered)) {
      matchedIdx = i;
      break;
    }
  }
  if (matchedIdx < 0) {
    const f = recordPwFail("staff_erp_unlock");
    if (f) {
      if (f.locked) {
        staffSelfEditCtx.lockUntil = Date.now() + (f.secLeft || 30) * 1000;
        staffSelfEditCtx.fails = 0;
        if (err) err.textContent = `🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa xác thực trong ${f.secLeft || 30} giây!`;
      } else {
        if (err) err.textContent = `✖ Không tìm thấy nhân viên nào khớp với Mã NV ERP vừa nhập! (còn ${f.failsLeft} lần thử)`;
      }
    } else {
      staffSelfEditCtx.fails++;
      if (staffSelfEditCtx.fails >= 5) {
        staffSelfEditCtx.lockUntil = Date.now() + 30000;
        staffSelfEditCtx.fails = 0;
        if (err) err.textContent = "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa xác thực trong 30 giây!";
      } else {
        if (err) err.textContent = "✖ Không tìm thấy nhân viên nào khớp với Mã NV ERP vừa nhập!";
      }
    }
    if (inp) { inp.value = ""; inp.focus(); }
    return;
  }
  // Rules chặn TK Nhân viên CHƯA được Admin gắn cột -> báo rõ thay vì cho nhập rồi Cloud từ chối.
  if (isStaffAccountWithoutSlot()) {
    if (err) err.textContent = "⛔ Tài khoản này chưa được Admin gắn cột nhân viên nên chưa nhập số được. Nhờ Admin vào Phân quyền chọn cột cho tài khoản.";
    if (inp) { inp.value = ""; inp.focus(); }
    return;
  }
  if (!managerPreviewStaffMode && Number.isInteger(cloudStaffPinnedSlot) && cloudStaffPinnedSlot >= 0 && cloudStaffPinnedSlot <= 8 && matchedIdx !== cloudStaffPinnedSlot) {
    const pinnedName = (curOpenDay >= 1 && curOpenDay <= 31 ? getDayStaffName(m, curOpenDay, cloudStaffPinnedSlot) : m.staff[cloudStaffPinnedSlot]?.name) || `NV #${cloudStaffPinnedSlot + 1}`;
    if (err) err.textContent = `⛔ Tài khoản này chỉ được Admin gắn cho cột STT ${cloudStaffPinnedSlot + 1} (${pinnedName}).`;
    if (inp) { inp.value = ""; inp.focus(); }
    return;
  }

  staffSelfEditCtx.fails = 0;
  staffSelfEditCtx.lockUntil = 0;
  try { resetPwFail("staff_erp_unlock"); } catch (e) { swallow(e, "06-staff-code-unlock:430"); }
  flushStaffPendingSyncNow();
  staffSelfEditCtx.erpCode = entered;
  staffSelfEditCtx.mandatoryOpen = false;
  staffSelfEditCtx.lastActivity = Date.now();
  staffSelfEditCtx.endNote = "";

  // nhập mã xong -> tự về đúng ngày hôm nay (nếu NV có tên trong ngày hôm nay)
  let jumpedToToday = false;
  try {
    const vn = vnDateParts(getCloudNowMs());
    const tDay = vn.day, tMon = vn.month, tYear = vn.year;
    const onToday = currentTab === `day-${tDay}` && currentMonth === tMon && currentYear === tYear;
    if (!onToday && !managerPreviewStaffMode) {
      const tMk = `${tYear}-${String(tMon).padStart(2, "0")}`;
      const sameMonth = currentMonth === tMon && currentYear === tYear;
      if (sameMonth || (db && db[tMk])) {
        const tm = sameMonth ? m : db[tMk];
        let okToday = false;
        for (let i = 0; i < 9; i++) {
          if (doesStaffMatchErpToken(getEffectiveStaffForDay(tm, tDay, i), entered)) { okToday = true; matchedIdx = i; break; }
        }
        if (okToday) { jumpToToday(); jumpedToToday = true; }
      }
    }
  } catch (e) { console.warn("V6.7 jump today:", e); }
  if (jumpedToToday) m = ensureMonth();
  const slotHydPromise = (isRealStaffAccount() && !managerPreviewStaffMode)
    ? syncActiveStaffSlotFromCloud(getMonthKey(), matchedIdx, { force: true }).catch(() => false)
    : Promise.resolve(false);

  const curDayNum = currentTab.startsWith("day-") ? Number(currentTab.replace("day-", "")) : 0;
  const stName = curDayNum ? getDayStaffName(m, curDayNum, matchedIdx) : (m.staff[matchedIdx]?.name || ("NV #" + (matchedIdx + 1)));
  if (curDayNum && m.days[curDayNum] && !m.days[curDayNum].locked && !managerPreviewStaffMode) {
    addDayActivityLog(curDayNum, `👤 [NV xác nhận ca] ${stName} (Mã NV ERP)`);
    saveDB(`${getMonthKey()}/day/${curDayNum}`);
  }

  closeStaffErpUnlockModal(true);
  emitSignal("renderTabs");
  emitSignal("render");
  emitSignal("cloudStatus");
  try { pingDeviceStatusNow(); } catch (e) { swallow(e, "06-staff-code-unlock:472"); }
  showQuickToast(`👤 Đã xác nhận nhân viên [${stName}]${jumpedToToday ? " • đã chuyển về hôm nay " + curDayNum + "/" + currentMonth : ""}`);
  // Đã có báo cáo chung chưa lấy -> TỰ lấy số của NV luôn (nếu cột hôm nay chưa khóa/soft-lock)
  if (curDayNum && m.days[curDayNum] && !getStaffEditBlockReason(curDayNum, matchedIdx)) {
    const fresh = getUnpulledSharedReports(curDayNum, matchedIdx);
    if (fresh.length) {
      setTimeout(() => {
        Promise.resolve(slotHydPromise).then(() => {
          if (getActiveStaffSelfEditIdx(getMonthKey(), curDayNum) !== matchedIdx || getStaffEditBlockReason(curDayNum, matchedIdx)) return;
          const freshNow = getUnpulledSharedReports(curDayNum, matchedIdx);
          if (freshNow.length) pullMySharedReports(curDayNum, freshNow.map(x => x.type), { auto: true });
        }).catch(() => {});
      }, 350);
    } else if (!getSharedReportsForDay(curDayNum).some(x => isSharedReportFresh(x.rep))) {
      // chưa ai nạp báo cáo (hoặc báo cáo chung đã quá 15 phút) -> chỉ ngay ô nạp file cho NV này nạp;
      // file NV này nạp sẽ thành báo cáo chung, các NV sau nhập mã là tự có số.
      setTimeout(() => {
        if (getActiveStaffSelfEditIdx(getMonthKey(), curDayNum) !== matchedIdx || getStaffEditBlockReason(curDayNum, matchedIdx)) return;
        const dz = document.querySelector(".day-inline-dropzone");
        if (dz) flashDayTarget(dz, "center");
        const anyStale = getSharedReportsForDay(curDayNum).length > 0;
        showQuickToast(anyStale ? "⏱ Báo cáo chung đã quá 15 phút — hãy xuất & nạp báo cáo mới vào ô đang nhấp nháy" : "📤 Chưa ai nạp báo cáo hôm nay — hãy nạp file ERP / BCCS2 / Thẻ vào ô đang nhấp nháy");
      }, 400);
    }
  }
}
// V25.0: trang mở từ hôm qua -> sang ngày mới tự về hôm nay, tránh nhập nhầm / tưởng máy hỏng vì ngày cũ đã khóa.
// Đang gõ dở hoặc đang mở hộp thoại thì chờ lần kiểm tra sau. NV tự mở ngày cũ để xem thì không bị kéo đi.
// V30.5: máy Quản lý / Admin cũng tự chuyển (trước đây đứng yên ở tháng cũ nên mùng 1 không hỏi cài đặt đầu tháng), nhưng chờ
// nghỉ tay 3 phút, vì sau 0 giờ Quản lý có thể còn làm nốt sổ hôm trước. Đang xem Tổng hợp tháng cũ thì sang tháng mới mới chuyển.
const NEW_DAY_IDLE_MS = 3 * 60000;
const AWAY_MS = 30 * 60000; // vắng lâu chừng này là đã nghỉ hẳn, không phải đang dừng tay đếm tiền
let staffClockDay = "";
let wasAway = false; // đã có lúc vắng lâu kể từ khi sang ngày mới
export function jumpStaffToNewDay() {
  const vn = vnDateParts(getCloudNowMs());
  const today = `${vn.year}-${vn.month}-${vn.day}`;
  if (!staffClockDay) staffClockDay = today; // lần gọi đầu lúc mở trang: ghi nhớ ngày mở
  if (today === staffClockDay) return false;
  const isStaff = isRealStaffAccount(), viewMonth = `${currentYear}-${currentMonth}-`;
  const onOldDay = String(currentTab || "").startsWith("day-")
    ? viewMonth + currentTab.slice(4) === staffClockDay
    : !isStaff && staffClockDay.startsWith(viewMonth) && !today.startsWith(viewMonth);
  if (!onOldDay) { staffClockDay = today; wasAway = false; return false; }
  // sáng ra đóng hộp thoại để quên từ tối là chuyển ngay, không bắt chờ nghỉ tay thêm lần nữa
  const idleMs = Date.now() - staffSelfEditCtx.lastTouch;
  if (idleMs >= AWAY_MS) wasAway = true;
  if (!isStaff && !wasAway && idleMs < NEW_DAY_IDLE_MS) return false;
  if (isUserCurrentlyTyping() && document.activeElement?.id !== "staffErpCodeInput") return false;
  if (document.querySelector(".modal-backdrop.open:not(#staffErpUnlockModal), .hni-dlg-bd")) return false;
  staffClockDay = today;
  wasAway = false;
  jumpToToday();
  showQuickToast(`📅 Đã sang ngày mới, tự chuyển về hôm nay (${vn.day}/${vn.month})`);
  return true;
}
// Dọn mã NV cũ, gắn bộ nghe hoạt động và hẹn giờ hết phiên NV (gọi từ modules/boot/boot.js).
export function installStaffSessionGuards() {
  // ==================== XÁC NHẬN MÃ NHÂN VIÊN KHI ĐĂNG NHẬP TÀI KHOẢN NHÂN VIÊN QUẦY ====================
  try { sessionStorage.removeItem(STAFF_SESSION_ERP_KEY); } catch (e) { swallow(e, "06-staff-code-unlock:533"); } // dọn mã NV cũ do bản trước lưu lại
  // V27.3: máy ngủ thì hẹn giờ ngừng chạy: chạm vào lại phải xét đã quá 10 phút chưa TRƯỚC khi tính là đang thao tác.
  const endIfIdleTooLong = () => {
    if (!staffSelfEditCtx.erpCode || !isStaffCloudAccount() || isPinnedPersonalStaffAccount()) return;
    if (staffSelfEditCtx.lastActivity && Date.now() - staffSelfEditCtx.lastActivity > STAFF_IDLE_END_MS) endStaffSession("idle");
  };
  const onStaffActivity = () => { endIfIdleTooLong(); noteStaffActivity(); };
  ["pointerdown", "keydown", "touchstart", "wheel"].forEach(ev => {
    try { window.addEventListener(ev, onStaffActivity, { passive: true, capture: true }); } catch (e) { swallow(e, "06-staff-code-unlock:535"); }
  });
  setInterval(endIfIdleTooLong, 30000);
  // V19.0: tới 23h (giờ VN) hoặc qua ngày mới thì vẽ lại để NV thấy ngay ngày đã tự khóa sửa.
  // V19.0: máy Quản lý tự khóa sổ ngày đã quá 23h (QL vẫn mở khóa được).
  let lastCutoffState = "";
  const checkStaffClock = () => {
    try {
      jumpStaffToNewDay();
      if (!isStaffCloudAccount()) {
        lastCutoffState = "";
        if (hasFullManagerPrivilege()) { runPendingDayLocks(); autoLockDaysAfterCutoff(); }
        return;
      }
      const vn = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0) + 7 * 3600000);
      const st = vn.toISOString().slice(0, 10) + "|" + (vn.getUTCHours() >= STAFF_DAY_CUTOFF_HOUR_VN ? 1 : 0);
      if (lastCutoffState && st !== lastCutoffState && currentTab && currentTab.startsWith("day-")) emitSignal("render");
      lastCutoffState = st;
    } catch (e) { swallow(e, "06-staff-code-unlock:557"); }
  };
  checkStaffClock();
  setInterval(checkStaffClock, 20000);
  // máy để qua đêm (tab ngủ) thì kiểm tra ngay khi mở lại, không chờ nhịp 20 giây
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { endIfIdleTooLong(); checkStaffClock(); } });
  window.addEventListener("focus", checkStaffClock);
}
