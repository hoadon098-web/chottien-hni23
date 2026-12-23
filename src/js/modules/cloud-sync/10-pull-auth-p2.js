// Phần 2 của 10-pull-auth.js (V22.0: tách để mỗi file dưới 450 dòng code). File này chỉ import từ file gốc, file gốc không import ngược lại.
import { invalidatePerfCaches, persistDbToLocalStorage } from "../core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { getCloudStoreId, getSavedCloudConfig, safeStorageSet } from "../core/cloud-config.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { uiAlert, uiConfirm, uiPrompt } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { autoSwitchToRestoredMonthIfNeeded } from "../print-export-storage/03-export-excel-json.js";
import { updateAuthButtons } from "../app-lock/05-update-auth-buttons.js";
import { buildFullSnapshot, syncLocalDiskOnly } from "../device-files/07-build-full-snapshot.js";
import { flushActiveInputBeforeAction } from "../data-mutations/05b-flush-active-input.js";
import { downloadBlobFile } from "../core/download-file.js";
import { hasMeaningfulData, hasSingleDayMeaningfulData } from "../pure/day-has-data.js";
import { CLOUD_CLIENT_ID, SNAPSHOT_TS_KEY } from "../pure/app-keys.js";
import { createEmptyDay, isValidMonthKey } from "../pure/data-sanitize.js";
import { vnDateParts } from "../pure/format-vn.js";
import { extractDayForCloud, extractMonthMetaForCloud, extractMonthMetaStaffForCloud } from "../pure/sync-core.js";
import { renderTabs } from "../render-views/02-render-views.js";
import { cloudForceOverwriteKeys, cloudInFlightKeys, cloudLastSyncedMap, cloudLastSyncTimeStr, cloudLoadedMonths, cloudUser, fbDb, setCloudApplyingRemote, setCloudLastSyncedMap, setCloudLastSyncTimeStr, setCloudPermissionBlocked } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db } from "../state/core.js";
import { managerPreviewStaffMode } from "../state/undo-auth-admin.js";
import { auditLog } from "../undo-auth-admin/04-late-submits-audit-backup.js";
import { getCloudUidHelpText } from "../undo-auth-admin/05-admin-accounts-roles.js";
import { blockIfNotRegion } from "../undo-auth-admin/06-staff-code-unlock-p2.js";
import { blockIfStaffCloudAccount } from "../undo-auth-admin/07-act-as-staff.js";
import { getCloudNowMs, readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMonths } from "./01-cloud-config-core.js";
import { addPendingDirtyMetaMonth, clearCloudDayCaches, hasMonthCustomMeta } from "./01-has-month-custom-meta.js";
import { applyCloudSecurityPayloadObj } from "./03-apply-cloud-security-payload-obj.js";
import { setMetaPseudoBase } from "./03-conflict-backup.js";
import { clearPersistedCloudBaseMap, persistCloudBaseMap } from "./03-persist-cloud-base-map.js";
import { requireStaffPwForCloud } from "./04-cloud-profile-file.js";
import { scheduleSafeRemoteUIRefresh } from "./06-schedule-safe-remote-uirefresh.js";
import { applyRemoteMonthObject } from "./08-staff-active-slot.js";
import { attachCloudRealtimeListeners } from "./09-realtime-listeners.js";
import { pushAllLocalToCloud, readCloudStoreBranches } from "./10-pull-auth.js";
import { clearCloudMonthStateLocal } from "./13-push-staff.js";
import { setCloudModalMsg } from "./15-cloud-modal-ui.js";
import { updateCloudStatusUI } from "./15-update-cloud-status-ui.js";

/**
 * @param {any} branches
 * @param {{ background?: boolean }} [opts] background: người dùng có thể đang gõ số, vẽ lại kiểu an toàn như khi máy khác gửi số tới
 */
export function applyCloudBranchesToLocal(branches, opts) {
  let anyApplied = false;
  let anyNeedsPushBack = false;
  const pendingResetSet = new Set(readPendingResetMonths());
  setCloudApplyingRemote(true);
  try {
    ["security", "securityPublic"].forEach(secKey => {
      const node = branches[secKey];
      if (node && typeof node.payload === "string") {
        try {
          applyCloudSecurityPayloadObj(JSON.parse(node.payload), secKey);
          cloudLastSyncedMap[secKey] = node.payload;
          anyApplied = true;
        } catch (e) { swallow(e, "10-pull-auth:310"); }
      }
    });
    if (branches.months && typeof branches.months === "object") {
      Object.keys(branches.months).forEach(mk => {
        if (pendingResetSet.has(mk)) return;
        const res = applyRemoteMonthObject(mk, branches.months[mk]);
        if (res.changed) anyApplied = true;
        if (res.needsPushBack) {
          anyNeedsPushBack = true;
          if (Array.isArray(res.pushBackKeys) && res.pushBackKeys.length) {
            res.pushBackKeys.forEach(pk => cloudPendingDirtyKeys.add(pk));
          } else {
            cloudPendingDirtyKeys.add("__ALL__");
          }
        }
      });
    }
    if (!branches.monthsDenied && (Array.isArray(branches.queriedMonths) || typeof branches.minQueriedMk === "string")) {
      const scopeMks = new Set();
      Object.keys(cloudLastSyncedMap || {}).forEach(k => {
        const mm = k.match(/^(\d{4}-\d{2})\/(?:meta|day\/\d+)$/);
        if (mm) scopeMks.add(mm[1]);
      });
      Object.keys(db || {}).forEach(mk => {
        if (isValidMonthKey(mk)) scopeMks.add(mk);
      });
      scopeMks.forEach(mk => {
        if (pendingResetSet.has(mk)) return;
        const inScope = Array.isArray(branches.queriedMonths)
          ? branches.queriedMonths.includes(mk)
          : (branches.minQueriedMk === "" || mk >= branches.minQueriedMk);
        if (!inScope) return;
        const rm = branches.months ? branches.months[mk] : null;
        if (db[mk] && db[mk].days) {
          for (let dk = 1; dk <= 31; dk++) {
            const dStr = String(dk);
            const dKey = `${mk}/day/${dStr}`;
            if (!cloudLastSyncedMap[dKey] || cloudInFlightKeys.has(dKey) || cloudForceOverwriteKeys.has(dKey)) continue;
            const rHasDay = !!(rm && (rm.__v101Projection ? (rm.dayPublic?.[dStr] || rm.dayStaff?.[dStr] || rm.dayShared?.[dStr]) : (rm.days?.[dStr] || rm.dayStaff?.[dStr] || rm.dayShared?.[dStr])));
            if (rHasDay) continue;
            const dCur = db[mk].days[dk];
            const dHas = dCur && hasSingleDayMeaningfulData(dCur);
            if (dHas && JSON.stringify(extractDayForCloud(dCur)) !== cloudLastSyncedMap[dKey]) {
              delete cloudLastSyncedMap[dKey];
            } else {
              if (dHas) { db[mk].days[dk] = createEmptyDay(); anyApplied = true; }
              clearCloudDayCaches(mk, dStr);
            }
          }
        }
        const mKey = `${mk}/meta`;
        if (!cloudInFlightKeys.has(mKey) && !cloudForceOverwriteKeys.has(mKey)) {
          const rHasMeta = !!(rm && (rm.__v101Projection ? rm.metaStaff : rm.meta));
          if (!rHasMeta) {
            if (cloudLastSyncedMap[mKey]) {
              const oldBaseMetaStr = cloudLastSyncedMap[mKey];
              const curMetaStr = db[mk]
                ? JSON.stringify(isRealStaffAccount() ? extractMonthMetaStaffForCloud(db[mk]) : extractMonthMetaForCloud(db[mk]))
                : "";
              const hasLocalMetaEdit = !!(db[mk] && !isRealStaffAccount() && oldBaseMetaStr && curMetaStr !== oldBaseMetaStr);
              delete cloudLastSyncedMap[mKey];
              setMetaPseudoBase(mk, null);
              if (hasLocalMetaEdit) {
                addPendingDirtyMetaMonth(mk);
              } else if (!hasMeaningfulData({ [mk]: db[mk] }) && !(db[mk] && !isRealStaffAccount() && (readPendingDirtyMetaMonths().includes(mk) || readPendingPruneMonths().includes(mk)))) {
                clearCloudMonthStateLocal(mk);
                delete db[mk];
                anyApplied = true;
              }
            } else if (db[mk] && !isRealStaffAccount() && hasMonthCustomMeta(mk, db[mk])) {
              addPendingDirtyMetaMonth(mk);
            }
          }
        }
      });
    }
  } finally {
    setCloudApplyingRemote(false);
  }
  if (!branches.monthsDenied) {
    const got = Array.isArray(branches.queriedMonths) ? branches.queriedMonths : Object.keys(branches.months || {});
    got.forEach((/** @type {string} */ mk) => cloudLoadedMonths.add(mk));
    // Đọc theo khoảng (từ minQueriedMk trở đi): tháng đang xem nằm trong khoảng thì đã đọc rồi, kể cả khi Cloud chưa có tháng đó.
    if (typeof branches.minQueriedMk === "string" && getMonthKey() >= branches.minQueriedMk) cloudLoadedMonths.add(getMonthKey());
  }
  if (anyApplied) {
    invalidatePerfCaches();
    persistDbToLocalStorage();
    safeStorageSet(SNAPSHOT_TS_KEY, String(Date.now()));
    persistCloudBaseMap();
    setCloudLastSyncTimeStr(new Date().toLocaleTimeString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" }));
    syncLocalDiskOnly();
    if (opts && opts.background) {
      scheduleSafeRemoteUIRefresh();
    } else {
      autoSwitchToRestoredMonthIfNeeded();
      ensureMonth();
      updateAuthButtons();
      renderTabs();
      emitSignal("render");
    }
  }
  if (anyNeedsPushBack) emitSignal("cloudPushSoon");
  return anyApplied;
}
/**
 * @param {boolean} silent
 * @param {{ recentOnly?: boolean }} [opts]
 */
export async function pullAllCloudToLocal(silent, opts) {
  if (!fbDb || !cloudUser) return false;
  const cfg = getSavedCloudConfig();
  if (!cfg) return false;
  const storeId = getCloudStoreId(cfg);
  const branches = await readCloudStoreBranches(storeId, opts);
  if (branches.monthsDenied) {
    showCloudNoRoleWarning();
    return false;
  }
  const anyApplied = applyCloudBranchesToLocal(branches);
  updateCloudStatusUI();
  if (!silent && anyApplied) {
    showQuickToast(`☁️ Đã tải dữ liệu từ Cloud [${storeId}]!`);
  }
  return anyApplied;
}
export function showCloudNoRoleWarning() {
  setCloudPermissionBlocked(true);
  updateCloudStatusUI("⛔ Tài khoản chưa được cấp quyền trên Firebase (roles) — dữ liệu chỉ lưu trên máy này!");
  const msg = "⛔ TÀI KHOẢN NÀY CHƯA ĐƯỢC CẤP QUYỀN TRÊN CLOUD\n\n" + getCloudUidHelpText() +
    "\n\nTrong lúc chờ cấp quyền, số liệu vẫn được lưu an toàn trên máy này và sẽ tự đồng bộ khi đăng nhập lại.";
  setCloudModalMsg(msg.replace(/\n/g, " "), true);
  try { uiAlert(msg); } catch (e) { swallow(e, "10-pull-auth:431"); }
}
export function manualCloudPushAll() {
  if (blockIfStaffCloudAccount("Đẩy ghi đè toàn bộ dữ liệu lên Cloud")) return;
  if (blockIfNotRegion("Đẩy ghi đè toàn bộ dữ liệu máy này lên Cloud")) return;
  try { auditLog("Đẩy ghi đè toàn bộ Cloud", "Từ máy " + CLOUD_CLIENT_ID); } catch (e) { swallow(e, "10-pull-auth:559"); }
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Firebase Cloud trước!"); return; }
  requireStaffPwForCloud("Đẩy toàn bộ dữ liệu máy này lên Cloud", async () => {
    flushActiveInputBeforeAction();
    const typed = (await uiPrompt("⚠️ ĐẨY GHI ĐÈ TOÀN BỘ CLOUD bằng dữ liệu của máy này?\n\n• Số liệu các máy khác nhập mà máy này CHƯA có sẽ BỊ MẤT.\n• Thông thường KHÔNG cần dùng nút này — app đã tự gộp từng ô.\n\nNếu chắc chắn, gõ đúng chữ: GHI DE", ""));
    if (typed === null) return;
    if (String(typed).trim().toUpperCase() !== "GHI DE") { uiAlert("Đã hủy — chưa gõ đúng chữ GHI DE."); return; }
    try {
      const vp = vnDateParts(getCloudNowMs());
      const stamp = `${vp.isoDate}-${String(vp.h).padStart(2, "0")}-${String(vp.m).padStart(2, "0")}-${String(vp.s).padStart(2, "0")}`;
      downloadBlobFile(JSON.stringify(buildFullSnapshot(), null, 2), `Truoc_Khi_Ghi_De_Cloud_${stamp}.json`, "application/json;charset=utf-8");
    } catch (e) { swallow(e, "10-pull-auth:570"); }
    try {
      setCloudModalMsg("⏳ Đang đẩy dữ liệu lên Cloud...", false);
      await pushAllLocalToCloud();
      setCloudModalMsg(`✅ Đã đẩy toàn bộ dữ liệu lên Cloud thành công lúc ${cloudLastSyncTimeStr}!`, false);
      showQuickToast("⬆️ Đã đẩy toàn bộ dữ liệu lên Cloud!");
    } catch (err) {
      setCloudModalMsg("✖ Lỗi đẩy lên Cloud: " + (err ? err.message : err), true);
    }
  }, { alwaysPrompt: true });
}
export function manualCloudPullAll() {
  if (managerPreviewStaffMode) {
    uiAlert("🔬 Đang ở chế độ Xem thử Nhân viên (Sandbox Test). Hãy bấm [↩ Thoát xem thử] để đồng bộ Cloud thật!");
    return;
  }
  if (!fbDb || !cloudUser) { uiAlert("Hãy đăng nhập Firebase Cloud trước!"); return; }
  const doPull = async () => {
    flushActiveInputBeforeAction();
    if (!(await uiConfirm("Tải TOÀN BỘ dữ liệu mới nhất từ Firebase Cloud về máy này?"))) return;
    try {
      setCloudModalMsg("⏳ Đang tải dữ liệu từ Cloud...", false);
      setCloudLastSyncedMap({});
      clearPersistedCloudBaseMap();
      const ok = await pullAllCloudToLocal(false);
      attachCloudRealtimeListeners();
      setCloudModalMsg(ok ? `✅ Đã tải xong dữ liệu từ Cloud lúc ${cloudLastSyncTimeStr}!` : "ℹ️ Chưa có dữ liệu nào trên Cloud.", false);
    } catch (err) {
      setCloudModalMsg("✖ Lỗi tải từ Cloud: " + (err ? err.message : err), true);
    }
  };
  if (isRealStaffAccount()) {
    doPull();
  } else {
    requireStaffPwForCloud("Tải toàn bộ dữ liệu từ Cloud về máy này", doPull, { alwaysPrompt: true, allowStaffWithPw: true });
  }
}
