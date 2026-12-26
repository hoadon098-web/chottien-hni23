// @chunk export
// Phần 2 của 04-month-backup-storage.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { emitSignal } from "../core/signals.js";
import { clearPendingMonthResetForCloud, readPendingResetMonths } from "../core/cloud-pending.js";
import { markAllMonthsForceOverwriteForCloud, markMonthForceOverwriteForCloud } from "../core/cloud-marks.js";
import { setMetaPseudoBase } from "../core/cloud-meta-base.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { markMonthRecentlyReset, markMonthResetPendingForCloud } from "../cloud-sync/01-has-month-custom-meta.js";
import { persistCloudBaseMap } from "../cloud-sync/03-persist-cloud-base-map.js";
import { applyCloudProfileFromText } from "../session/08-cloud-profile-login.js";
import { requireStaffPwForCloud } from "../core/cloud-action-pw.js";
import { cancelScheduledCloudPush } from "../cloud-sync/11-cancel-scheduled-cloud-push.js";
import { clearCloudMonthStateLocal } from "../cloud-sync/13-push-staff.js";
import { openCloudSyncModal } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey, sanitizeAndValidateDb } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { setHtml } from "../core/safe-html.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { escXml, showQuickToast } from "../core/ui-toast.js";
import { vnDateParts } from "../pure/format-vn.js";
import { buildMonthClearUpdates, extractMonthMetaForCloud } from "../pure/sync-core.js";
import { cloudConnected, cloudForceOverwriteKeys, fbDb, needAuthUser } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode, needUser } from "../state/session.js";
import { cloudPendingDirtyKeys, currentMonth, currentYear, db } from "../state/core.js";
import { resetMonthMode, setResetMonthMode } from "../state/print-export-storage.js";
import { displayLoginName } from "../pure/login-name.js";
import { auditLog } from "../core/audit-log.js";
import { blockIfNotRegion, blockIfStaffCloudAccount, isRegionManager } from "../core/manager-guard.js";
import { autoSwitchToRestoredMonthIfNeeded } from "../core/restored-month.js";
import { blockCloudRestoreIfNotAdmin } from "./04-month-backup-storage.js";
import { getAuthConfig } from "../app-lock/05-file-password.js";
import { checkPwRateLimit, recordPwFail, resetPwFail } from "../core/pw-rate-limit.js";
import { lockAppNow } from "../app-lock/05-lock-app-now.js";
import { updateAuthButtons } from "../app-lock/05-update-auth-buttons.js";
import { getStaffAuthConfig } from "../core/staff-protect.js";
import { verifyStaffPasswordHash } from "../app-lock/06-staff-password.js";
import { applyFullSnapshot, buildFullSnapshot, syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { downloadBlobFile } from "../core/download-file.js";
import { hasMeaningfulData } from "../pure/day-has-data.js";
import { needSdk } from "../core/app-globals.js";
import { mustEl } from "../core/dom.js";

export function openImportJsonModal() {
  if (blockIfStaffCloudAccount("Khôi phục dữ liệu từ file sao lưu (.json)")) return;
  if (blockCloudRestoreIfNotAdmin()) return;
  requireStaffPwForCloud("Khôi phục dữ liệu từ file sao lưu (.json)", () => {
    const logEl = document.getElementById("jsonModalLog");
    if (logEl) logEl.textContent = "";
    const dz = document.getElementById("jsonDropZone");
    if (dz) dz.classList.remove("is-dragover", "has-file");
    const modalEl = document.getElementById("importJsonModal");
    if (modalEl) {
      modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
      modalEl.classList.add("open");
    }
  }, { alwaysPrompt: true });
}
export function closeImportJsonModal() {
  const modalEl = document.getElementById("importJsonModal");
  if (modalEl) {
    modalEl.classList.remove("open");
    modalEl.dataset.openSeq = String((parseInt(modalEl.dataset.openSeq || "0", 10) || 0) + 1);
  }
}
/** @param {File} file */
export function processJsonFileObject(file) {
  if (!file) return;
  const modalEl = document.getElementById("importJsonModal");
  const wasOpen = !!(modalEl && modalEl.classList.contains("open"));
  const openSeq = (modalEl && modalEl.dataset && modalEl.dataset.openSeq) || "";
  const isStale = () => {
    if (!wasOpen) return false;
    const curEl = document.getElementById("importJsonModal");
    return !curEl || !curEl.classList.contains("open") || (curEl.dataset && (curEl.dataset.openSeq || "") !== openSeq);
  };
  const logEl = document.getElementById("jsonModalLog");
  if (!String(file.name || "").toLowerCase().endsWith(".json")) {
    if (logEl) {
      logEl.style.color = "#b91c1c";
      logEl.textContent = "⚠️ Vui lòng chọn hoặc kéo thả đúng file sao lưu định dạng .json!";
    } else {
      uiAlert("Vui lòng chọn hoặc kéo thả đúng file sao lưu định dạng .json!");
    }
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    if (isStale()) return;
    try {
      const parsed = JSON.parse(String(reader.result));
      if (!parsed || typeof parsed !== "object") throw new Error("Invalid JSON");
      if (parsed.__hni23_cloud_profile || (parsed.firebaseConfig && parsed.firebaseConfig.apiKey) || (parsed.apiKey && parsed.databaseURL)) {
        closeImportJsonModal();
        openCloudSyncModal();
        applyCloudProfileFromText(/** @type {string} */ (reader.result), file.name, "modal").catch((/** @type {unknown} */ err) => {
          console.warn(err);
          uiAlert("✖ Không nạp được file cấu hình. Vui lòng kiểm tra mạng rồi thử lại.");
        });
        return;
      }
      const hasValidStructure = (parsed.__hni23_snapshot && parsed.db && typeof parsed.db === "object")
        || Object.keys(parsed).some(k => /^\d{4}-\d{2}$/.test(k));
      if (!hasValidStructure) {
        uiAlert("File JSON không đúng định dạng dữ liệu Chốt Tiền HNI23!");
        return;
      }
      if (cloudUser && cloudUser.email && blockIfNotRegion("Khôi phục từ file sao lưu khi đang bật Cloud (ghi đè Cloud cho mọi máy)")) return;
      // Xác nhận rõ ràng trước khi khôi phục (bản V5.2 ghi đè ngay lập tức cả Cloud mà không hỏi)
      const srcDb = (parsed.__hni23_snapshot && parsed.db) ? parsed.db : parsed;
      const fileMonths = Object.keys(srcDb || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
      const savedAtTxt = Number(parsed.savedAt) > 0 ? new Date(Number(parsed.savedAt)).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }) : "không rõ";
      const isMonthOnly = !!(parsed.__hni23_snapshot && parsed.__hni23_month_backup);
      const localOnlyMonths = isMonthOnly ? [] : Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k) && !fileMonths.includes(k) && hasMeaningfulData({ [k]: db[k] })).sort();
      const warnCloud = cloudUser ? "\n\n☁️ ĐANG BẬT CLOUD: các tháng trong file sẽ GHI ĐÈ lên Cloud cho TẤT CẢ các máy!" : "";
      const warnLost = localOnlyMonths.length ? `\n\n⚠️ Các tháng đang có trên máy nhưng KHÔNG có trong file sẽ bị xóa khỏi máy: ${localOnlyMonths.join(", ")}` : "";
      const warnPw = isMonthOnly ? "" : (parsed.auth === undefined && parsed.staffAuth === undefined ? "\n• Mật khẩu mở app và Mật khẩu Nhân sự: giữ như hiện tại"
        : "\n\n🔑 File có kèm mật khẩu: Mật khẩu mở app và Mật khẩu Nhân sự sẽ đổi theo lúc lưu file!");
      if (blockCloudRestoreIfNotAdmin()) return;
      if (!(await uiConfirm(`KHÔI PHỤC TỪ FILE [${file.name}]\n• Lưu lúc: ${savedAtTxt}\n• Các tháng trong file: ${fileMonths.join(", ") || "(trống)"}${warnPw}${warnLost}${warnCloud}\n\nMáy sẽ TỰ TẢI 1 file sao lưu dữ liệu hiện tại trước khi khôi phục.\nBấm OK để khôi phục, Cancel để hủy.`))) {
        return;
      }
      if (isStale()) return;
      try {
        const vp = vnDateParts(getCloudNowMs());
        const stamp = `${vp.isoDate}-${String(vp.h).padStart(2, "0")}-${String(vp.m).padStart(2, "0")}-${String(vp.s).padStart(2, "0")}`;
        downloadBlobFile(JSON.stringify(buildFullSnapshot(), null, 2), `Truoc_Khi_Khoi_Phuc_${stamp}.json`, "application/json;charset=utf-8");
      } catch (e) { swallow(e, "04-month-backup-storage:484"); }
      const hadAuthBefore = !!(getAuthConfig() && getAuthConfig().hash);
      if (isMonthOnly) {
        // file sao lưu theo tháng -> chỉ thay đúng tháng trong file, giữ nguyên các tháng khác & mật khẩu
        invalidatePerfCaches();
        const clean = sanitizeAndValidateDb(parsed.db);
        fileMonths.forEach(k => { if (clean[k]) db[k] = clean[k]; });
        persistDbToLocalStorage();
        autoSwitchToRestoredMonthIfNeeded();
        ensureMonth(); emitSignal("renderTabs"); emitSignal("render");
        fileMonths.forEach(k => markMonthForceOverwriteForCloud(k));
        emitSignal("monthsRestored", fileMonths);
        try { auditLog("Khôi phục tháng từ file", `${fileMonths.join(", ")} • ${file.name || ""}`); } catch (e) { swallow(e, "04-month-backup-storage:495"); }
        emitSignal("localChanged");
        if (cloudUser) emitSignal("cloudListen");
        closeImportJsonModal();
        uiAlert(`Khôi phục thành công tháng: ${fileMonths.join(", ")} (các tháng khác giữ nguyên).`);
        return;
      }
      if (blockCloudRestoreIfNotAdmin()) return;
      applyFullSnapshot(parsed);
      try { auditLog("Khôi phục từ file sao lưu", String(file.name || "")); } catch (e) { swallow(e, "04-month-backup-storage:504"); }
      autoSwitchToRestoredMonthIfNeeded();
      ensureMonth();
      updateAuthButtons();
      emitSignal("renderTabs");
      emitSignal("render");
      markAllMonthsForceOverwriteForCloud();
      emitSignal("monthsRestored", fileMonths);
      emitSignal("localChanged");
      if (cloudUser) emitSignal("cloudListen");
      closeImportJsonModal();
      const restoredMonths = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
      const newAuth = getAuthConfig();
      if (!hadAuthBefore && newAuth && newAuth.hash) {
        uiAlert(`Khôi phục thành công dữ liệu (${restoredMonths.join(", ")}) và mật khẩu bảo vệ! Hệ thống sẽ khóa theo mật khẩu vừa khôi phục.`);
        lockAppNow();
      } else {
        uiAlert(`Khôi phục thành công dữ liệu các tháng: ${restoredMonths.join(", ")} (kèm cấu hình & mật khẩu nếu có)!`);
      }
    } catch {
      if (isStale()) return;
      uiAlert("File JSON không hợp lệ hoặc bị hỏng!");
    }
  };
  reader.readAsText(file, "UTF-8");
}
/** @param {Event} e */
export function importJSON(e) {
  const file = /** @type {HTMLInputElement} */ (e.target).files?.[0];
  /** @type {HTMLInputElement} */ (e.target).value = "";
  if (!file) return;
  processJsonFileObject(file);
}
// Xóa trắng tháng — đang bật Cloud: CHỈ Admin + nhập lại mật khẩu đăng nhập Firebase của Admin; không Cloud: Mật khẩu Nhân sự.
// Luôn phải gõ chữ XOA và máy tự tải file sao lưu tháng trước khi xóa.
export function resetCurrentMonth() {
  if (blockIfStaffCloudAccount("Xóa toàn bộ dữ liệu tháng")) return;
  const mk = getMonthKey();
  const cloudOn = !!(cloudUser && cloudUser.email);
  if (cloudOn && blockIfNotRegion("Xóa toàn bộ dữ liệu tháng (xóa cả trên Cloud cho mọi máy)")) return;
  const staffCfg = getStaffAuthConfig();
  setResetMonthMode(cloudOn ? "firebase" : ((staffCfg && staffCfg.hash) ? "staff" : "none"));
  if (resetMonthMode === "none") { uiAlert("🔒 Xóa toàn bộ tháng cần mật khẩu.\nMáy này chưa đặt Mật khẩu Nhân sự — hãy vào 🛠️ Tính năng → 👥 Nhân sự đặt mật khẩu trước, rồi xóa lại."); return; }
  setHtml(document.getElementById("resetMonthPwDesc"), resetMonthMode === "firebase"
    ? `Xóa toàn bộ dữ liệu <strong>Tháng ${currentMonth}/${currentYear}</strong> trên máy này <strong>và trên Cloud cho mọi máy</strong>. Nhập <strong>mật khẩu đăng nhập</strong> của tài khoản Admin <strong>${escXml(displayLoginName(needUser().email))}</strong> để xác nhận:`
    : `Bạn đang yêu cầu xóa toàn bộ dữ liệu <strong>Tháng ${currentMonth}/${currentYear}</strong>. Nhập <strong>Mật khẩu Nhân sự</strong> để xác nhận:`);
  mustEl("resetMonthPwInput").value = "";
  mustEl("resetMonthPwErr").textContent = "";
  mustEl("resetMonthPwHint").textContent = (resetMonthMode === "staff" && staffCfg.hint) ? ("Gợi ý: " + staffCfg.hint) : "";
  mustEl("resetMonthPwModal").classList.add("open");
  setTimeout(() => mustEl("resetMonthPwInput").focus(), 50);
}
export function closeResetMonthPwModal() {
  mustEl("resetMonthPwModal").classList.remove("open");
}
export async function submitResetMonthPw() {
  const waitSec = checkPwRateLimit("reset_month_pw");
  const errEl = mustEl("resetMonthPwErr");
  if (waitSec > 0) { errEl.textContent = `⏳ Nhập sai quá nhiều lần — vui lòng đợi ${waitSec} giây!`; return; }
  const entered = mustEl("resetMonthPwInput").value;
  let ok = false;
  if (resetMonthMode === "firebase") {
    errEl.textContent = "⏳ Đang kiểm tra mật khẩu...";
    try {
      const u = needAuthUser();
      const cred = needSdk().auth.EmailAuthProvider.credential(u.email || "", entered);
      await u.reauthenticateWithCredential(cred);
      ok = true;
    } catch (err) { ok = false; }
  } else {
    const staffCfg = getStaffAuthConfig();
    ok = !!(staffCfg && staffCfg.hash && verifyStaffPasswordHash(entered, staffCfg.salt, staffCfg.hash));
  }
  if (!ok) {
    const f = recordPwFail("reset_month_pw");
    errEl.textContent = f.locked ? "🔒 Nhập sai 5 lần liên tiếp — tạm khóa trong 30 giây!" : `✖ Mật khẩu không đúng (còn ${f.failsLeft} lần thử)! Không xóa gì.`;
    mustEl("resetMonthPwInput").select();
    return;
  }
  resetPwFail("reset_month_pw");
  errEl.textContent = "";
  closeResetMonthPwModal();
  finishResetMonth(getMonthKey());
}
/** @param {string} mk */
export async function finishResetMonth(mk) {
  if (isStaffCloudAccount()) return;
  const typed = (await uiPrompt(`XÓA TOÀN BỘ dữ liệu tháng ${mk}${(cloudUser && cloudUser.email) ? " (cả trên Cloud cho MỌI máy)" : ""}.\nMáy sẽ tự tải file sao lưu tháng này về trước khi xóa.\n\nGõ chữ XOA để xác nhận:`));
  if (String(typed || "").trim().toUpperCase() !== "XOA") { showQuickToast("Đã hủy — không xóa gì."); return; }
  try {
    const snap = buildFullSnapshot();
    const one = { ...snap, __hni23_month_backup: true, db: snap.db && snap.db[mk] ? { [mk]: snap.db[mk] } : {} };
    const vp = vnDateParts(getCloudNowMs());
    const stamp = `${vp.isoDate}-${String(vp.h).padStart(2, "0")}-${String(vp.m).padStart(2, "0")}-${String(vp.s).padStart(2, "0")}`;
    downloadBlobFile(JSON.stringify(one, null, 2), `Truoc_Khi_Xoa_Thang_${mk}_${stamp}.json`, "application/json;charset=utf-8");
  } catch (e) { swallow(e, "04-month-backup-storage:600"); }
  emitSignal("undoPoint", `Xóa dữ liệu Tháng ${mk}`);
  cancelScheduledCloudPush();
  clearCloudMonthStateLocal(mk);
  delete db[mk];
  ensureMonth();
  setMetaPseudoBase(mk, db[mk] ? JSON.stringify(extractMonthMetaForCloud(db[mk])) : null);
  markMonthRecentlyReset(mk);
  invalidatePerfCaches();
  persistDbToLocalStorage();
  persistCloudBaseMap();
  syncLocalDiskOnly();
  if (fbDb && cloudUser && isRegionManager() && !managerPreviewStaffMode) {
    try {
      const storeId = getCloudStoreId(getSavedCloudConfig());
      const clearUpdates = buildMonthClearUpdates(mk);
      if (clearUpdates) {
        const updP = fbDb.ref(`stores/${storeId}`).update(clearUpdates);
        if (updP && typeof updP.catch === "function") updP.catch(() => {});
        const isOfflineOrDisconn = (typeof cloudConnected === "boolean" && !cloudConnected)
          || (typeof navigator !== "undefined" && navigator.onLine === false);
        if (isOfflineOrDisconn) {
          await Promise.race([updP, new Promise((_, rej) => setTimeout(() => rej(new Error("OFFLINE_RESET_TIMEOUT")), 1500))]);
        } else {
          await updP;
        }
        clearPendingMonthResetForCloud(mk);
      }
    } catch (err) {
      console.warn("finishResetMonth cloud remove:", err);
      markMonthResetPendingForCloud(mk);
    }
  }
  if ((cloudPendingDirtyKeys.size > 0 || cloudForceOverwriteKeys.size > 0 || (readPendingResetMonths().length > 0))) {
    emitSignal("cloudPushSoon");
  }
  emitSignal("renderTabs");
  emitSignal("render");
  try { auditLog("Xóa toàn bộ dữ liệu tháng", mk); } catch (e) { swallow(e, "04-month-backup-storage:640"); }
  uiAlert(`Đã xóa toàn bộ dữ liệu tháng ${mk}. File sao lưu trước khi xóa đã được tải về máy.`);
}
