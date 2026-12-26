// V22.1: tách từ 04-late-submits-audit-backup.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: maybeRunDailyCloudBackup, startDailyCloudBackupTimer
import { pullAllCloudToLocal } from "../cloud-sync/10-pull-auth-p2.js";
import { getAppVersion, getMonthKey } from "../core/01-core-dialogs-state.js";
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { getCloudRole, isRealStaffAccount } from "../core/session-role.js";
import { showQuickToast } from "../core/ui-toast.js";
import { buildFullSnapshot } from "../device-files/07-build-full-snapshot.js";
import { CLOUD_BACKUP_KEEP } from "../pure/app-keys.js";
import { cloudLastSyncedMap, cloudPushInFlight, fbDb } from "../state/cloud-sync.js";
import { cloudUser, managerPreviewStaffMode } from "../state/session.js";
import { cloudPendingDirtyKeys } from "../state/core.js";
import { cloudBackupDoneDay, cloudBackupRunning, setCloudBackupDoneDay, setCloudBackupRunning } from "../state/admin.js";
import { backupPayloadSig } from "./04-late-submits-audit-backup.js";
import { localDateKey } from "../core/cloud-clock.js";
import { firebaseSdk, isCloudBlockedByStoreSwitch, needSdk } from "../core/app-globals.js";

/** @param {boolean} force */
export async function maybeRunDailyCloudBackup(force) {
  if (cloudBackupRunning) return false;
  let mine = false; // V27.3: chỉ lượt nào bật cờ "đang chạy" mới được tắt, không tắt hộ lượt khác
  try {
    if (!fbDb || !cloudUser || !cloudUser.email || !firebaseSdk()) return false;
    if (managerPreviewStaffMode || isCloudBlockedByStoreSwitch() || isRealStaffAccount()) return false;
    const r = getCloudRole();
    if (r !== "manager" && r !== "region") return false;
    if (!navigator.onLine || cloudPendingDirtyKeys.size > 0 || cloudPushInFlight) {
      if (force) showQuickToast("⚠️ Chờ đồng bộ xong dữ liệu đang gửi rồi thử lại.");
      return false;
    }
    const today = localDateKey();
    if (!force && cloudBackupDoneDay === today) return false;
    const mk = getMonthKey();
    const synced = Object.keys(cloudLastSyncedMap || {}).some(k => k.indexOf(mk + "/") === 0);
    if (!force && !synced) return false; // chưa nhận xong số liệu Cloud tháng này -> chưa sao lưu
    setCloudBackupRunning(true); mine = true;
    const storeId = getCloudStoreId(getSavedCloudConfig());
    // mỗi ngày CHỈ 1 bản (máy QL / Admin đầu tiên). Trước đây mỗi lần tải lại trang lại ghi đè bản của ngày hôm nay.
    if (!force) {
      const had = (await fbDb.ref(`stores/${storeId}/backupIndex/${today}`).once("value")).val();
      if (had) { setCloudBackupDoneDay(today); return false; }
    }
    // máy chỉ tải sẵn 3 tháng gần nhất -> tải đủ các tháng cũ trước khi sao lưu (trước đây bản sao lưu thiếu tháng cũ)
    try { await pullAllCloudToLocal(true, { recentOnly: false }); } catch (e) {
      // V27.2: thiếu tháng cũ thì không lưu, vì mỗi ngày chỉ có 1 bản: bản thiếu sẽ chặn các máy khác lưu bản đủ. Lượt sau thử lại.
      console.warn("Sao lưu: không tải đủ tháng cũ", e);
      if (force) showQuickToast("⚠️ Chưa tải đủ các tháng cũ nên chưa sao lưu. Kiểm tra mạng rồi thử lại.");
      return false;
    }
    if (cloudPendingDirtyKeys.size > 0 || cloudPushInFlight) {
      if (force) showQuickToast("⚠️ Có dữ liệu vừa thay đổi chưa đẩy xong — thử lại sau.");
      return false;
    }
    const snap = buildFullSnapshot();
    const payload = JSON.stringify(snap);
    if (payload.length > 9000000) {
      setCloudBackupDoneDay(today);
      showQuickToast("⚠️ Dữ liệu quá lớn (>9MB) — chưa sao lưu Cloud được, hãy tải sao lưu về máy");
      return false;
    }
    const sig = await backupPayloadSig(JSON.stringify({ ...snap, savedAt: 0 }));
    if (!force) {
      try {
        const idxAll = (await fbDb.ref(`stores/${storeId}/backupIndex`).once("value")).val() || {};
        const lastKey = Object.keys(idxAll).filter(k => k !== today).sort().pop();
        if (lastKey && idxAll[lastKey] && idxAll[lastKey].sig === sig) {
          setCloudBackupDoneDay(today); // số liệu y hệt bản gần nhất -> không ghi thêm bản trùng
          return false;
        }
      } catch (e) { swallow(e, "04-late-submits-audit-backup:380"); }
    }
    const TS = needSdk().database.ServerValue.TIMESTAMP;
    /** @type {Record<string, unknown>} */
    const up = {};
    up[`backups/${today}`] = { payload, createdAt: TS, by: cloudUser.email, size: payload.length, version: getAppVersion() };
    up[`backupIndex/${today}`] = { createdAt: TS, by: cloudUser.email, size: payload.length, sig, months: Object.keys(snap.db || {}).sort().join(",").slice(0, 300) };
    await fbDb.ref(`stores/${storeId}`).update(up);
    setCloudBackupDoneDay(today);
    // Dọn bớt bản cũ, giữ 7 bản mới nhất (QL chỉ xóa được bản quá 8 ngày; Admin xóa được mọi bản)
    try {
      const idx = (await fbDb.ref(`stores/${storeId}/backupIndex`).once("value")).val() || {};
      const keys = Object.keys(idx).sort();
      const old = keys.slice(0, Math.max(0, keys.length - CLOUD_BACKUP_KEEP));
      for (const k of old) {
        try { await fbDb.ref(`stores/${storeId}`).update({ [`backups/${k}`]: null, [`backupIndex/${k}`]: null }); } catch (e) { swallow(e, "04-late-submits-audit-backup:394"); }
      }
    } catch (e) { swallow(e, "04-late-submits-audit-backup:396"); }
    return true;
  } catch (err) {
    console.warn("Sao lưu Cloud tự động lỗi:", err);
    if (force) showQuickToast("✖ Sao lưu Cloud lỗi: " + (err && err.message ? err.message : err));
    return false;
  } finally {
    if (mine) setCloudBackupRunning(false);
  }
}

// Hẹn giờ 45 giây kiểm tra sao lưu Cloud hằng ngày (gọi từ modules/boot/boot.js).
export function startDailyCloudBackupTimer() {
  setInterval(() => { maybeRunDailyCloudBackup(false); }, 45000);
}
