// @chunk admin
// Hộp thoại đặt / đổi / tắt mật khẩu mở file. V25.4: tách khỏi khối chính (app-core.js), chỉ tải khi cần.
// Phần kiểm tra mật khẩu, khóa màn hình và mở khóa vẫn ở khối chính.
import { PW_MIN_LEN } from "../pure/app-keys.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { closePwModal } from "../core/close-modals.js";
import { generateSecureSalt, getAuthConfig, isDailyPwMode } from "./05-file-password.js";
import { hashPassword } from "../pure/password-hash.js";
import { idleTimer } from "../state/app-lock.js";
import { mustEl } from "../core/dom.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { resetIdleTimer } from "./05-lock-app-now.js";
import { resetPwFieldAndEye } from "../core/pw-field.js";
import { saveAuthConfig, updateAuthButtons, verifyAppPassword } from "./05-update-auth-buttons.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";

export function openPwModalVerified() {
  const cfg = getAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  mustEl("pwModalTitle").textContent = hasPw ? "🔑 Đổi mật khẩu mở file" : "🔒 Đặt mật khẩu mở file";
  mustEl("pwModalDesc").textContent = hasPw
    ? "Nhập mật khẩu hiện tại để đổi sang mật khẩu mới hoặc tắt khóa bảo vệ."
    : "Đặt mật khẩu để yêu cầu xác thực mỗi khi mở file này trên trình duyệt.";
  mustEl("pwOldGroup").style.display = hasPw ? "block" : "none";
  mustEl("btnRemovePw").style.display = hasPw ? "inline-block" : "none";
  resetPwFieldAndEye("pwOldInput");
  resetPwFieldAndEye("pwNewInput");
  resetPwFieldAndEye("pwConfirmInput");
  mustEl("pwHintInput").value = hasPw ? (cfg.hint || "") : "";
  mustEl("pwIdleSelect").value = hasPw ? String(cfg.idleMinutes || 0) : "0";
  const dailyChk = document.getElementById("pwDailyChk");
  if (dailyChk) dailyChk.checked = hasPw ? isDailyPwMode(cfg) : true;
  mustEl("pwOldInput").placeholder = (hasPw && isDailyPwMode(cfg)) ? "Nhập mật khẩu hôm nay (DDMM)..." : "Nhập mật khẩu hiện tại...";
  syncPwDailyUI();
  mustEl("pwModalMsg").textContent = "";
  mustEl("pwModal").classList.add("open");
  setTimeout(() => mustEl(hasPw ? "pwOldInput" : "pwNewInput").focus(), 50);
}

export function syncPwDailyUI() {
  const chk = document.getElementById("pwDailyChk");
  const on = chk ? chk.checked : true;
  const note = document.getElementById("pwDailyNote");
  if (note) note.style.display = on ? "block" : "none";
  const lbl = document.getElementById("pwNewLabel");
  if (lbl) lbl.textContent = on ? "Mật khẩu cố định dự phòng (tuỳ chọn, chỉ dùng khi tắt chế độ theo ngày):" : `Mật khẩu mới (tối thiểu ${PW_MIN_LEN} ký tự):`;
}

export function openPwModal() {
  if (blockIfStaffCloudAccount("Quản lý / Đổi mật khẩu mở file (Welcome)")) return;
  requireStaffPwForCloud("Quản lý / Đổi mật khẩu mở file (Welcome)", () => {
    openPwModalVerified();
  });
}

export async function removePassword() {
  const cfg = getAuthConfig();
  if (!cfg || !cfg.hash) return;
  const msgEl = mustEl("pwModalMsg");
  msgEl.style.color = "#b91c1c";
  const waitSec = checkPwRateLimit("app_pw");
  if (waitSec > 0) {
    msgEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
    return;
  }
  const oldPw = mustEl("pwOldInput").value;
  if (!verifyAppPassword(oldPw, cfg)) {
    const failSt = recordPwFail("app_pw");
    msgEl.textContent = failSt.locked
      ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
      : `✖ Phải nhập đúng mật khẩu hiện tại mới có thể tắt khóa! (còn ${failSt.failsLeft} lần thử)`;
    return;
  }
  resetPwFail("app_pw");
  if ((await uiConfirm("Tắt mật khẩu bảo vệ? Bất kỳ ai mở file này trên máy tính sẽ xem được dữ liệu ngay."))) {
    saveAuthConfig(null);
    if (idleTimer) clearTimeout(idleTimer);
    updateAuthButtons();
    closePwModal();
    uiAlert("Đã tắt mật khẩu bảo vệ.");
  }
}

export function savePasswordSettings() {
  const cfg = getAuthConfig();
  const hasPw = !!(cfg && cfg.hash);
  const msgEl = mustEl("pwModalMsg");
  msgEl.style.color = "#b91c1c";

  if (hasPw) {
    const waitSec = checkPwRateLimit("app_pw");
    if (waitSec > 0) {
      msgEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây rồi thử lại!`;
      return;
    }
    const oldPw = mustEl("pwOldInput").value;
    if (!verifyAppPassword(oldPw, cfg)) {
      const failSt = recordPwFail("app_pw");
      msgEl.textContent = failSt.locked
        ? "🔒 Đã nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!"
        : ((isDailyPwMode(cfg) ? "✖ Mật khẩu hiện tại không đúng! (đang dùng mật khẩu theo ngày: DDMM hôm nay)" : "✖ Mật khẩu hiện tại không đúng!") + ` (còn ${failSt.failsLeft} lần thử)`);
      return;
    }
    resetPwFail("app_pw");
  }

  const newPw = mustEl("pwNewInput").value;
  const confirmPw = mustEl("pwConfirmInput").value;
  const hint = mustEl("pwHintInput").value.trim();
  const idleMinutes = parseInt(mustEl("pwIdleSelect").value, 10) || 0;
  const dailyEl = document.getElementById("pwDailyChk");
  const dailyMode = dailyEl ? !!dailyEl.checked : true;

  if (dailyMode && !newPw && !confirmPw) {
    // bật mật khẩu theo ngày — không cần nhập mật khẩu mới. Giữ hash cũ (máy bản cũ vẫn dùng mật khẩu cố định).
    const base = hasPw ? Object.assign({}, cfg) : (() => { const sl = generateSecureSalt(); return { salt: sl, hash: hashPassword(generateSecureSalt(), sl) }; })();
    base.hint = hint;
    base.idleMinutes = idleMinutes;
    base.dailyMode = true;
    saveAuthConfig(base);
    updateAuthButtons();
    resetIdleTimer();
    uiAlert("Đã bật mật khẩu mở file tự đổi theo ngày.\nMật khẩu = ngày + tháng hôm nay (giờ Việt Nam), VD 30/11 → 3011, 01/12 → 0112.");
    closePwModal();
    return;
  }

  if (!newPw && hasPw) {
    // Cho phép chỉ cập nhật gợi ý / thời gian tự khóa nếu để trống mật khẩu mới
    if (!dailyMode && isDailyPwMode(cfg)) {
      msgEl.textContent = "✖ Tắt chế độ theo ngày thì phải nhập mật khẩu cố định mới!";
      return;
    }
    cfg.hint = hint;
    cfg.idleMinutes = idleMinutes;
    saveAuthConfig(cfg);
    updateAuthButtons();
    resetIdleTimer();
    uiAlert("Đã cập nhật cài đặt bảo mật (giữ nguyên mật khẩu hiện tại).");
    closePwModal();
    return;
  }

  if (newPw.length < PW_MIN_LEN) {
    msgEl.textContent = `✖ Mật khẩu mới phải có ít nhất ${PW_MIN_LEN} ký tự!`;
    return;
  }
  if (newPw !== confirmPw) {
    msgEl.textContent = "✖ Mật khẩu nhập lại không khớp!";
    return;
  }

  const salt = generateSecureSalt();
  saveAuthConfig({
    salt,
    hash: hashPassword(newPw, salt),
    hint,
    idleMinutes,
    dailyMode
  });
  updateAuthButtons();
  resetIdleTimer();
  if (dailyMode) uiAlert("Đã lưu. Đang bật mật khẩu theo ngày (DDMM) nên mật khẩu cố định vừa nhập chỉ dùng khi tắt chế độ này.");
  else uiAlert(hasPw ? "Đổi mật khẩu thành công!" : "Đã đặt mật khẩu bảo vệ file thành công! Từ lần mở sau sẽ yêu cầu nhập mật khẩu.");
  closePwModal();
}
