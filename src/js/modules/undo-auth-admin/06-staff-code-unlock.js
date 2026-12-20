import { STAFF_IDLE_END_MS, STAFF_PENDING_SLOTS_KEY, STAFF_SESSION_ERP_KEY } from "../pure/app-keys.js";
import { addDayActivityLog, exitActAsStaff, isManagerActingAsStaff, isManagerSessionActive, toggleManagerStaffPreview } from "./07-act-as-staff.js";
import { cancelScheduledCloudPush, pushDirtyChangesToCloud } from "../cloud-sync/11-push-dirty.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../print-export-storage/05-file-password.js";
import { cloudLastSyncedMap, cloudServerTimeOffsetMs, cloudSyncTimer, cloudUser, fbDb } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, currentMonth, currentTab, currentYear, db } from "../state/core.js";
import { cloudServerRole, cloudStaffPinnedSlot, cloudStaffPinnedSlotKnown, managerActAsStaffSlot, managerPreviewStaffMode, setRedoHistoryStack, setUndoHistoryStack, staffSelfEditCtx } from "../state/undo-auth-admin.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { detachStaffActiveSlotListeners, syncActiveStaffSlotFromCloud } from "../cloud-sync/08-staff-active-slot.js";
import { doesStaffMatchErpToken } from "../pure/erp-hash.js";
import { getCloudNowMs } from "../cloud-sync/01-cloud-config-core.js";
import { getMonthKey, persistDbToLocalStorage, saveDB } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { flashDayTarget } from "./08-manager-shortcuts-approvals.js";
import { flushActiveInputBeforeAction } from "../print-export-storage/07-folder-sync-portable.js";
import { vnDateParts } from "../pure/format-vn.js";
import { getCloudRole } from "./02-roles-login-session.js";
import { getDayStaffName, getEffectiveStaffForDay } from "../pure/day-staff.js";
import { getSavedCloudConfig } from "../cloud-sync/02-firebase-sdk-session.js";
import { getSharedReportsForDay, getUnpulledSharedReports, isSharedReportFresh } from "../reports-import/00-reports-core-helpers.js";
import { pullMySharedReports } from "../reports-import/03-smart-import.js";
import { isDayLocked } from "../data-mutations/04-data-mutations.js";
import { autoLockDaysAfterCutoff } from "../data-mutations/04b-day-lock-auto.js";
import { hideCalcPreviewTip } from "../data-mutations/05-money-calc-input.js";
import { jumpToToday, renderApp, renderTabs } from "../render-views/02-render-views.js";
import { pingDeviceStatusNow } from "./03-device-presence.js";
import { signOutFirebaseCloud } from "../cloud-sync/05-login-gate-signout.js";
import { updateCloudStatusUI } from "../cloud-sync/15-cloud-modal-ui.js";
import { setHtml } from "../core/safe-html.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { lsGet, lsSetStrict, swallow } from "../core/diag.js";


export function resetPwFieldAndEye(inputElOrId, opts) {
  const inp = typeof inputElOrId === "string" ? document.getElementById(inputElOrId) : inputElOrId;
  if (!inp) return;
  inp.type = "password";
  if (!opts || opts.keepValue !== true) inp.value = "";
  const wrap = inp.closest(".pw-eye-wrap");
  const eyeBtn = wrap ? wrap.querySelector(".pw-eye-btn") : null;
  if (eyeBtn) {
    setHtml(eyeBtn, `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" class="ui-ico solo"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>`);
  }
}

export function isPinnedPersonalStaffAccount() {
  return !managerPreviewStaffMode
    && !(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())
    && isRealStaffAccount()
    && Number.isInteger(cloudStaffPinnedSlot)
    && cloudStaffPinnedSlot >= 0
    && cloudStaffPinnedSlot <= 8;
}

// TK Nhân viên thật, đã đọc được staffSlots nhưng chưa có cột nào (Rules không cho đọc/ghi cột NV).
export function isStaffAccountWithoutSlot() {
  return !managerPreviewStaffMode
    && !(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())
    && isRealStaffAccount()
    && cloudStaffPinnedSlotKnown
    && cloudStaffPinnedSlot === null;
}

// V19.0: giờ (VN) tự khóa sửa ngày hôm nay với tài khoản Nhân viên — phải khớp Rules (82800000 ms = 23h).
export const STAFF_DAY_CUTOFF_HOUR_VN = 23;

export function getStaffDayEditRestriction(year, month, dayNum, refDate) {
  const y = Number(year), mo = Number(month), dy = Number(dayNum);
  if (!Number.isInteger(y) || !Number.isInteger(mo) || !Number.isInteger(dy) || mo < 1 || mo > 12 || dy < 1 || dy > 31) {
    return { allowed: false, code: "invalid", msg: "Ngày không hợp lệ." };
  }
  // so theo NGÀY GIỜ VIỆT NAM (UTC+7), không theo múi giờ cài trên máy — điện thoại để sai múi giờ
  // (VD UTC) trước đây chặn NV sửa ngày hôm nay từ 0h–7h sáng hoặc cho sửa nhầm ngày.
  const target = new Date(Date.UTC(y, mo - 1, dy));
  if (target.getUTCFullYear() !== y || target.getUTCMonth() !== (mo - 1) || target.getUTCDate() !== dy) {
    return { allowed: false, code: "invalid", msg: "Ngày không tồn tại trong tháng." };
  }
  const baseNow = refDate
    ? new Date(refDate)
    : new Date(getCloudNowMs());
  const baseMs = Number.isFinite(baseNow.getTime()) ? baseNow.getTime() : getCloudNowMs();
  const vnNow = new Date(baseMs + 7 * 3600000);
  const todayVnMidnight = Date.UTC(vnNow.getUTCFullYear(), vnNow.getUTCMonth(), vnNow.getUTCDate());
  const diffDays = Math.round((todayVnMidnight - target.getTime()) / 86400000);
  if (diffDays < 0) {
    return { allowed: false, code: "future", msg: "Ngày tương lai — tài khoản Nhân viên chỉ xem, không thể nhập số liệu trước ngày." };
  }
  if (diffDays > 0) {
    return { allowed: false, code: "past_too_old", msg: "Ngày đã qua — tài khoản Nhân viên chỉ được chỉnh sửa ngày hôm nay, trước " + STAFF_DAY_CUTOFF_HOUR_VN + "h (giờ Việt Nam)." };
  }
  // V19.0: tự khóa sửa ngày hôm nay từ 23h giờ VN (Rules Firebase chặn cùng mốc: (now + 7h) % 1 ngày < 23h).
  if (vnNow.getUTCHours() >= STAFF_DAY_CUTOFF_HOUR_VN) {
    return { allowed: false, code: "after_cutoff", msg: "Đã quá " + STAFF_DAY_CUTOFF_HOUR_VN + "h — ngày hôm nay đã tự khóa sửa. Cần sửa thì nhờ Quản lý." };
  }
  return { allowed: true, code: "", msg: "" };
}

export function isStaffSlotSoftLocked(dayNum, slot) {
  if (!isStaffCloudAccount() || isDayLocked(dayNum)) return false;
  const s = Number(slot);
  if (!Number.isInteger(s) || s < 0 || s > 8) return false;
  const d = (typeof db === "object" && db) ? db[getMonthKey()]?.days?.[dayNum] : null;
  const cf = (d && Array.isArray(d.staffConfirms)) ? d.staffConfirms[s] : null;
  return !!(cf && cf.ts);
}

export function getStaffEditBlockReason(dayNum, optSlot) {
  if (!isStaffCloudAccount()) return null;
  if (isDayLocked(dayNum)) {
    return { code: "day_locked", msg: `🔒 Ngày ${dayNum} đã khóa sổ — chỉ xem.` };
  }
  const activeSlot = getActiveStaffSelfEditIdx(getMonthKey(), dayNum);
  if (activeSlot < 0) {
    return { code: "unverified", msg: "🔑 Vui lòng xác nhận Mã nhân viên trước khi chỉnh sửa." };
  }
  if (optSlot !== undefined && optSlot !== null && Number(optSlot) !== activeSlot) {
    return { code: "wrong_slot", msg: "🔒 Bạn chỉ được chỉnh sửa số liệu ở cột của chính mình!" };
  }
  if (!(typeof isManagerActingAsStaff === "function" && isManagerActingAsStaff())) {
    const dr = getStaffDayEditRestriction(currentYear, currentMonth, dayNum);
    if (!dr.allowed) {
      return { code: dr.code, msg: "🔒 " + dr.msg };
    }
  }
  if (isStaffSlotSoftLocked(dayNum, activeSlot)) {
    return { code: "confirmed_soft_lock", msg: "✅ Bạn đã xác nhận chốt tiền ngày này — bấm [✏️ Mở sửa lại] ở thanh trạng thái nếu cần chỉnh sửa." };
  }
  return null;
}

export function getActiveStaffSelfEditIdx(optMk, optDayNum) {
  if (!isStaffCloudAccount()) return -1;
  if (isManagerActingAsStaff()) return managerActAsStaffSlot;
  if (isPinnedPersonalStaffAccount()) return cloudStaffPinnedSlot;
  // Không tự khôi phục mã NV của phiên trước (máy & tài khoản dùng chung) — mỗi lần mở app phải nhập lại
  const code = String(staffSelfEditCtx.erpCode || "").trim().toLowerCase();
  if (!code) return -1;
  const m = (optMk && isValidMonthKey(optMk) && db[optMk]) ? db[optMk] : ensureMonth();
  if (!m || !Array.isArray(m.staff)) return -1;
  const effDay = (typeof optDayNum === "number" && optDayNum >= 1 && optDayNum <= 31)
    ? optDayNum
    : ((currentTab && currentTab.startsWith("day-")) ? Number(currentTab.replace("day-", "")) : 0);
  for (let i = 0; i < 9; i++) {
    const st = (effDay >= 1 && effDay <= 31) ? getEffectiveStaffForDay(m, effDay, i) : m.staff[i];
    if (doesStaffMatchErpToken(st, code)) return i;
  }
  return -1;
}

export function isStaffSelfEditActiveFor(sIdx) {
  return isStaffCloudAccount() && getActiveStaffSelfEditIdx() === Number(sIdx);
}

export function lockStaffSelfEditNow(silent) {
  staffSelfEditCtx.erpCode = "";
  staffSelfEditCtx.mandatoryOpen = false;
  try { sessionStorage.removeItem(STAFF_SESSION_ERP_KEY); } catch (e) { swallow(e, "06-staff-code-unlock:157"); }
  if (isRealStaffAccount()) {
    if (typeof detachStaffActiveSlotListeners === "function") detachStaffActiveSlotListeners();
    try { persistDbToLocalStorage(); } catch (e) { swallow(e, "06-staff-code-unlock:160"); }
  }
  const modal = document.getElementById("staffErpUnlockModal");
  if (modal) modal.classList.remove("open");
  if (!silent) {
    renderApp();
  }
}

// Kết thúc phiên nhân viên (máy dùng chung): xóa mã NV, xóa lịch sử Hoàn tác, bắt người tiếp theo nhập mã
export function endStaffSession(reason, note) {
  if (!isStaffCloudAccount()) return;
  if (isManagerActingAsStaff()) { exitActAsStaff(true); showQuickToast("✅ Đã xong phần làm thay — về giao diện Quản lý"); return; }
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  if (isPinnedPersonalStaffAccount()) {
    if (reason === "confirmed") {
      renderTabs();
      renderApp();
      updateCloudStatusUI();
      showQuickToast(note || "✅ Đã xác nhận chốt tiền — cột của bạn đã tạm khóa sửa.");
    } else if (reason === "manual") {
      signOutFirebaseCloud();
    }
    return;
  }
  flushActiveInputBeforeAction();
  flushStaffPendingSyncNow();
  const m = ensureMonth();
  const dayNum = String(currentTab).startsWith("day-") ? Number(String(currentTab).replace("day-", "")) : 0;
  const idx = getActiveStaffSelfEditIdx();
  const name = idx >= 0 ? (dayNum ? getDayStaffName(m, dayNum, idx) : (m.staff[idx]?.name || "")) : "";
  lockStaffSelfEditNow(true);
  try { if (typeof hideCalcPreviewTip === "function") hideCalcPreviewTip(); } catch (e) { swallow(e, "06-staff-code-unlock:193"); }
  staffSelfEditCtx.endNote = note || (reason === "idle"
    ? `⏱️ Phiên của ${name || "nhân viên trước"} đã tự kết thúc sau 10 phút không thao tác.`
    : `🚪 ${name || "Nhân viên trước"} đã kết thúc phiên.`);
  try { window.scrollTo(0, 0); } catch (e) { swallow(e, "06-staff-code-unlock:197"); }
  renderTabs();
  renderApp();
  updateCloudStatusUI();
  try { if (typeof pingDeviceStatusNow === "function") pingDeviceStatusNow(); } catch (e) { swallow(e, "06-staff-code-unlock:201"); }
  openStaffErpUnlockModal(true);
}

export function readStaffPendingSlots() {
  try { const o = JSON.parse(lsGet(STAFF_PENDING_SLOTS_KEY) || "{}"); return (o && typeof o === "object") ? o : {}; } catch { return {}; }
}
export function addStaffPendingSlot(mk, dk, slot) {
  if (!(slot >= 0 && slot <= 8)) return;
  const o = readStaffPendingSlots(); const k = `${mk}/${dk}`;
  const arr = Array.isArray(o[k]) ? o[k] : [];
  if (!arr.includes(slot)) arr.push(slot);
  o[k] = arr;
  try { lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "06-staff-code-unlock:214"); }
}
export function clearStaffPendingSlots(mk, dk, slotsToRemoveOpt) {
  const o = readStaffPendingSlots(); const k = `${mk}/${dk}`;
  if (!(k in o)) return;
  if (slotsToRemoveOpt !== undefined && slotsToRemoveOpt !== null) {
    const rem = new Set((slotsToRemoveOpt instanceof Set ? Array.from(slotsToRemoveOpt) : (Array.isArray(slotsToRemoveOpt) ? slotsToRemoveOpt : [slotsToRemoveOpt])).map(Number));
    const kept = (Array.isArray(o[k]) ? o[k] : []).filter(s => !rem.has(Number(s)));
    if (kept.length) o[k] = kept; else delete o[k];
  } else {
    delete o[k];
  }
  try { lsSetStrict(STAFF_PENDING_SLOTS_KEY, JSON.stringify(o)); } catch (e) { swallow(e, "06-staff-code-unlock:226"); }
}
export function flushStaffPendingSyncNow() {
  if (managerPreviewStaffMode || !fbDb || !cloudUser || typeof pushDirtyChangesToCloud !== "function") return;
  const hasPending = (typeof cloudSyncTimer !== "undefined" && cloudSyncTimer)
    || cloudPendingDirtyKeys.size > 0
    || Object.keys(readStaffPendingSlots()).length > 0;
  if (!hasPending) return;
  cancelScheduledCloudPush();
  pushDirtyChangesToCloud(true);
}
export function getStaffWriterSlots(mk, dk) {
  const o = readStaffPendingSlots();
  const out = Array.isArray(o[`${mk}/${dk}`]) ? o[`${mk}/${dk}`].slice() : [];
  const cur = getActiveStaffSelfEditIdx(mk, Number(dk));
  if (cur >= 0 && !out.includes(cur)) out.push(cur);
  if (Number.isInteger(cloudStaffPinnedSlot) && cloudStaffPinnedSlot >= 0 && cloudStaffPinnedSlot <= 8) {
    return out.filter(s => s === cloudStaffPinnedSlot);
  }
  return out;
}
export function recordStaffPendingFromDirty(dirtyHint) {
  if (!isRealStaffAccount()) return;
  const list = !dirtyHint ? ["__ALL__"] : (Array.isArray(dirtyHint) ? dirtyHint : [dirtyHint]);
  list.forEach(k => {
    if (!k) return;
    const ks = String(k);
    if (ks === "all" || ks === "__ALL__") {
      Object.keys(db || {}).forEach(mk => {
        const m = db[mk];
        if (!isValidMonthKey(mk) || !m || !m.days) return;
        for (let di = 1; di <= 31; di++) {
          const s = getActiveStaffSelfEditIdx(mk, di);
          if (s < 0 || !m.days[di] || typeof extractStaffSlotSlice !== "function") continue;
          const curSl = JSON.stringify(extractStaffSlotSlice(m.days[di], s));
          const bStr = (typeof cloudLastSyncedMap === "object" && cloudLastSyncedMap) ? cloudLastSyncedMap[`${mk}/day/${di}`] : null;
          const refDay = bStr ? JSON.parse(bStr) : createEmptyDay();
          if (curSl !== JSON.stringify(extractStaffSlotSlice(refDay, s))
              || JSON.stringify(m.days[di].sharedReports || {}) !== JSON.stringify(refDay.sharedReports || {})) addStaffPendingSlot(mk, di, s);
        }
      });
      return;
    }
    const mm = ks.match(/^(\d{4}-\d{2})\/day\/(\d{1,2})$/);
    if (mm) {
      const s = getActiveStaffSelfEditIdx(mm[1], Number(mm[2]));
      if (s >= 0) addStaffPendingSlot(mm[1], mm[2], s);
    }
  });
}

export function noteStaffActivity() {
  if (staffSelfEditCtx.erpCode) staffSelfEditCtx.lastActivity = Date.now();
}

export function ensureStaffIdentityVerifiedOnView() {
  if (!isStaffCloudAccount()) return;
  if (document.body.classList.contains("app-locked") || document.body.classList.contains("cloud-gate-locked")) return;
  if (getActiveStaffSelfEditIdx() >= 0) return;
  const modal = document.getElementById("staffErpUnlockModal");
  if (modal && modal.classList.contains("open")) return;
  openStaffErpUnlockModal(true);
}

export function openStaffErpUnlockModal(isMandatory) {
  if (!isStaffCloudAccount()) return;
  flushActiveInputBeforeAction();
  const verifiedIdx = getActiveStaffSelfEditIdx();
  const mustVerify = (isMandatory === true) || (verifiedIdx < 0);
  staffSelfEditCtx.mandatoryOpen = mustVerify;

  const ttl = document.getElementById("staffErpModalTitle");
  const desc = document.getElementById("staffErpModalDesc");
  const inp = document.getElementById("staffErpCodeInput");
  const err = document.getElementById("staffErpModalErr");
  const cancelBtn = document.getElementById("btnStaffIdentityCancel");
  const altBtn = document.getElementById("btnStaffIdentityAlt");
  const submitBtn = document.getElementById("btnStaffIdentitySubmit");

  if (mustVerify) {
    if (ttl) ttl.textContent = "👤 Xác nhận Mã nhân viên";
    if (desc) {
      setHtml(desc, managerPreviewStaffMode
        ? `<strong>Chế độ xem thử Nhân viên quầy:</strong> Nhập <strong>Mã NV ERP (6 số)</strong> của bất kỳ nhân viên nào (VD: <code>123456</code>...) để xem đúng giao diện nhân viên đó thấy.`
        : `${staffSelfEditCtx.endNote ? `<div style="background:#ecfdf5; border:1px solid #86efac; color:#166534; border-radius:7px; padding:6px 9px; margin-bottom:8px; font-weight:600;">${escXml(staffSelfEditCtx.endNote)}</div>` : ""}Máy này dùng chung: mỗi người <strong>tự nhập Mã nhân viên ERP</strong> của mình để bắt đầu phiên. Bạn chỉ thấy số liệu của chính mình.`);
    }
    if (cancelBtn) cancelBtn.style.display = "none";
    if (altBtn) {
      altBtn.style.display = "inline-block";
      altBtn.textContent = managerPreviewStaffMode ? "↩ Thoát xem thử (Về QL)" : "🚪 Đăng xuất";
    }
    if (submitBtn) submitBtn.textContent = "✓ Xác nhận vào phiên làm việc";
  } else {
    const m = ensureMonth();
    const curName = m.staff[verifiedIdx]?.name || ("NV #" + (verifiedIdx + 1));
    if (ttl) ttl.textContent = "🔄 Đổi nhân viên làm việc";
    if (desc) {
      setHtml(desc, `Hiện đang làm việc với tài khoản <strong>${escXml(curName)}</strong>. Nhập <strong>Mã nhân viên ERP (6 số)</strong> của nhân viên kế tiếp để chuyển phiên làm việc:`);
    }
    if (cancelBtn) cancelBtn.style.display = "inline-block";
    if (altBtn) altBtn.style.display = "none";
    if (submitBtn) submitBtn.textContent = "✓ Xác nhận đổi nhân viên";
  }

  if (inp) resetPwFieldAndEye(inp);
  if (err) err.textContent = "";
  document.getElementById("staffErpUnlockModal").classList.add("open");
  setTimeout(() => {
    // Đang bắt đặt mật khẩu mới (mã tạm) -> không giành focus khỏi ô mật khẩu.
    if (document.querySelector("#forceChangePwModal.open")) return;
    if (inp) inp.focus();
  }, 60);
}

export function closeStaffErpUnlockModal(forceClose) {
  if (!forceClose && isStaffCloudAccount() && getActiveStaffSelfEditIdx() < 0) {
    const err = document.getElementById("staffErpModalErr");
    if (err) err.textContent = "⚠️ Vui lòng nhập Mã nhân viên ERP của bạn để tiếp tục!";
    const inp = document.getElementById("staffErpCodeInput");
    if (inp) inp.focus();
    return;
  }
  staffSelfEditCtx.mandatoryOpen = false;
  const inp = document.getElementById("staffErpCodeInput");
  if (inp) resetPwFieldAndEye(inp);
  document.getElementById("staffErpUnlockModal").classList.remove("open");
}

export function handleStaffIdentityAltAction() {
  if (managerPreviewStaffMode && !isRealStaffAccount()) {
    closeStaffErpUnlockModal(true);
    toggleManagerStaffPreview(false);
    return;
  }
  closeStaffErpUnlockModal(true);
  signOutFirebaseCloud();
}

export function submitStaffErpUnlock() {
  const err = document.getElementById("staffErpModalErr");
  const inp = document.getElementById("staffErpCodeInput");
  const now = Date.now();
  const rlSec = (typeof checkPwRateLimit === "function") ? checkPwRateLimit("staff_erp_unlock") : 0; // khóa giữ nguyên sau F5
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
    const f = (typeof recordPwFail === "function") ? recordPwFail("staff_erp_unlock") : null;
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
  try { if (typeof resetPwFail === "function") resetPwFail("staff_erp_unlock"); } catch (e) { swallow(e, "06-staff-code-unlock:430"); }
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
  const slotHydPromise = (typeof syncActiveStaffSlotFromCloud === "function" && isRealStaffAccount() && !managerPreviewStaffMode)
    ? syncActiveStaffSlotFromCloud(getMonthKey(), matchedIdx, { force: true }).catch(() => false)
    : Promise.resolve(false);

  const curDayNum = currentTab.startsWith("day-") ? Number(currentTab.replace("day-", "")) : 0;
  const stName = curDayNum ? getDayStaffName(m, curDayNum, matchedIdx) : (m.staff[matchedIdx]?.name || ("NV #" + (matchedIdx + 1)));
  if (curDayNum && m.days[curDayNum] && !m.days[curDayNum].locked && !managerPreviewStaffMode) {
    addDayActivityLog(curDayNum, `👤 [NV xác nhận ca] ${stName} (Mã NV ERP)`);
    saveDB(`${getMonthKey()}/day/${curDayNum}`);
  }

  closeStaffErpUnlockModal(true);
  renderTabs();
  renderApp();
  updateCloudStatusUI();
  try { if (typeof pingDeviceStatusNow === "function") pingDeviceStatusNow(); } catch (e) { swallow(e, "06-staff-code-unlock:472"); }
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

export function isRealStaffAccount() {
  return getCloudRole() === "staff";
}

export function isAuthenticatedCloudManager() {
  const r = getCloudRole();
  return !!(cloudUser && cloudUser.email && (r === "manager" || r === "region"));
}
// Admin = mọi quyền Quản lý + cấu hình / phân quyền / tải về / chuyển cửa hàng
export function isRegionManager() {
  return !!(cloudUser && cloudUser.email && cloudServerRole === "region");
}
export function blockIfNotRegion(actionLabel, opts) {
  const allowSignedOut = !!(opts && opts.allowSignedOut);
  if (isRegionManager()) return false;
  if (allowSignedOut && !(cloudUser && cloudUser.email) && !getSavedCloudConfig()) return false; // chỉ máy CHƯA có cấu hình mới được nạp khi chưa đăng nhập // máy mới chưa đăng nhập: vẫn được nạp cấu hình để đăng nhập
  uiAlert(
    `🚫 Chỉ tài khoản ADMIN mới được:\n• ${actionLabel}\n\n` +
    (cloudUser && cloudUser.email ? `Tài khoản đang đăng nhập (${cloudUser.email}) là ${getCloudRole() === "staff" ? "Nhân viên quầy" : "Quản lý cửa hàng"}.` : "Hãy đăng nhập Firebase Cloud bằng tài khoản Admin.")
  );
  return true;
}
export function hasFullManagerPrivilege() {
  if (isRealStaffAccount()) return false;
  return isAuthenticatedCloudManager() || isManagerSessionActive();
}

export function isStaffCloudAccount() {
  return isRealStaffAccount() || (managerPreviewStaffMode && !isRealStaffAccount()) || (managerActAsStaffSlot >= 0 && !isRealStaffAccount());
}

// Dọn mã NV cũ, gắn bộ nghe hoạt động và hẹn giờ hết phiên NV (gọi từ modules/boot/boot.js).
export function installStaffSessionGuards() {
  // ==================== XÁC NHẬN MÃ NHÂN VIÊN KHI ĐĂNG NHẬP TÀI KHOẢN NHÂN VIÊN QUẦY ====================
  try { sessionStorage.removeItem(STAFF_SESSION_ERP_KEY); } catch (e) { swallow(e, "06-staff-code-unlock:533"); } // dọn mã NV cũ do bản trước lưu lại
  ["pointerdown", "keydown", "touchstart", "wheel"].forEach(ev => {
    try { window.addEventListener(ev, noteStaffActivity, { passive: true, capture: true }); } catch (e) { swallow(e, "06-staff-code-unlock:535"); }
  });
  setInterval(() => {
    if (!staffSelfEditCtx.erpCode || !isStaffCloudAccount() || isPinnedPersonalStaffAccount()) return;
    if (staffSelfEditCtx.lastActivity && Date.now() - staffSelfEditCtx.lastActivity > STAFF_IDLE_END_MS) {
      endStaffSession("idle");
    }
  }, 30000);
  // V19.0: tới 23h (giờ VN) hoặc qua ngày mới thì vẽ lại để NV thấy ngay ngày đã tự khóa sửa.
  // V19.0: máy Quản lý tự khóa sổ ngày đã quá 23h (QL vẫn mở khóa được).
  let lastCutoffState = "";
  setInterval(() => {
    try {
      if (!isStaffCloudAccount()) {
        lastCutoffState = "";
        if (hasFullManagerPrivilege()) autoLockDaysAfterCutoff();
        return;
      }
      const vn = new Date(Date.now() + (cloudUser ? (Number(cloudServerTimeOffsetMs) || 0) : 0) + 7 * 3600000);
      const st = vn.toISOString().slice(0, 10) + "|" + (vn.getUTCHours() >= STAFF_DAY_CUTOFF_HOUR_VN ? 1 : 0);
      if (lastCutoffState && st !== lastCutoffState && currentTab && currentTab.startsWith("day-")) renderApp();
      lastCutoffState = st;
    } catch (e) { swallow(e, "06-staff-code-unlock:557"); }
  }, 20000);
}
