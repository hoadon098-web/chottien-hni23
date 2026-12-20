// Gắn hàm thật vào các cổng gọi ngược (core/ports.js). main.js import file này ĐẦU TIÊN.
// File do tools/lint/gen-app-api.mjs sinh ra; CI (architecture.mjs) báo lỗi khi lệch. Đừng sửa tay.
import { bindPorts } from "./core/ports.js";
import { buildWebServiceWorkerJs } from "./boot/boot.js";
import { getCloudNowMs, readPendingDirtyMetaMonths, readPendingPruneMonths, readPendingResetMonths } from "./cloud-sync/01-cloud-config-core.js";
import { getCloudStoreId, getSavedCloudConfig } from "./cloud-sync/02-firebase-sdk-session.js";
import { applyParsedCloudBaseMap, getCloudBaseStorageKey, getCloudConflictBackups, getMetaPseudoBase, loadPersistedCloudBaseMap, materializeCloudBaseForDirty, persistCloudBaseMap, saveCloudConflictBackup, setMetaPseudoBase } from "./cloud-sync/03-conflict-backup.js";
import { clearStoredCloudVerifiedUid, isPublicWebHost, signOutFirebaseCloud } from "./cloud-sync/05-login-gate-signout.js";
import { clearCloudStaffSlotOverlay, ensureRemoteMonthContainer } from "./cloud-sync/06-remote-apply.js";
import { detachStaffActiveSlotListeners, syncActiveStaffSlotFromCloud } from "./cloud-sync/08-staff-active-slot.js";
import { attachCloudRealtimeListeners } from "./cloud-sync/09-realtime-listeners.js";
import { onCloudAuthenticated, pullAllCloudToLocal, readCloudStoreBranches } from "./cloud-sync/10-pull-auth.js";
import { cancelScheduledCloudPush, pushDirtyChangesToCloud, scheduleCloudDirtySync, takeCloudPushRetryFlag } from "./cloud-sync/11-push-dirty.js";
import { applyQueuedRemoteNodesAfterPush, pushStaffDayItemToCloud } from "./cloud-sync/13-push-staff.js";
import { attachCloudAuthStateListener, pushManagerDayItemToCloud } from "./cloud-sync/14-push-manager-day-boot.js";
import { closeCloudActionPwModal, lockCloudSetupPanel, renderCloudSetupLockState, requireStaffPwForCloud, setCloudModalMsg, switchCloudModalTab, updateCloudStatusUI } from "./cloud-sync/15-cloud-modal-ui.js";
import { ensureMonth } from "./core/02-month-day-calc.js";
import { getAllDepositorsMap } from "./core/03-depositors-mb-slip.js";
import { isDayLocked } from "./data-mutations/04-data-mutations.js";
import { autoLockDaysAfterCutoff } from "./data-mutations/04b-day-lock-auto.js";
import { hideCalcPreviewTip, isCalcInputDirty } from "./data-mutations/05-money-calc-input.js";
import { parseDenomQtyInput } from "./data-mutations/06-value-updates.js";
import { closeClearDataModal } from "./data-mutations/07-clear-data.js";
import { fallbackCopyText, freezeAutoDebtMerge, getDebtMergeCarriedMap, invalidateMergeSplitIfInRange } from "./data-mutations/08-debt-split-month-cfg.js";
import { recordCloudMonthSize } from "./print-export-storage/00-export-core-helpers.js";
import { closeStaffSlipModal } from "./print-export-storage/01-staff-slip-print.js";
import { autoSwitchToRestoredMonthIfNeeded } from "./print-export-storage/03-export-excel-json.js";
import { checkPwRateLimit, closePwModal, recordPwFail, resetPwFail } from "./print-export-storage/05-file-password.js";
import { closeStaffPwModal, getStaffAuthConfig, hashStaffPassword, isStaffProtected, openStaffPwModal, saveStaffAuthConfig, verifyStaffPasswordHash } from "./print-export-storage/06-staff-password.js";
import { flushActiveInputBeforeAction, hasSingleDayMeaningfulData, markLocalUpdatedAndSync } from "./print-export-storage/07-folder-sync-portable.js";
import { checkForNewVersionNow, connectSyncFolder, refreshFolderStatusBarUI, updateFolderStatusBar, writeTextToSyncedFolder } from "./print-export-storage/08-auto-update.js";
import { isHniRunningAsApp } from "./pwa-boot/08-pwa-boot.js";
import { jumpToToday, layoutSec2Grid, renderApp, renderTabs } from "./render-views/02-render-views.js";
import { closeMgrReceiptModal, getMgrReceiptStatus, renderMgrReceiptFab, renderMgrReceiptModal, renderStaffConfirmFab, updateFabBodyPadding } from "./render-views/03-confirm-receipt-fab.js";
import { renderDay } from "./render-views/04-day-view.js";
import { closeMonthSettingsModal, renderMonthSettingsContent, renderStaffPopupContent } from "./render-views/07-summary-settings-views.js";
import { getSharedReportsForDay, getUnpulledSharedReports, isSharedReportFresh } from "./reports-import/00-reports-core-helpers.js";
import { closeUploadModal } from "./reports-import/01-upload-parse-files.js";
import { pullMySharedReports, readReportFileToText } from "./reports-import/03-smart-import.js";
import { processUploadedReportInner } from "./reports-import/09-process-uploaded-report.js";
import { resolvePoolCardSuggestedSlot } from "./reports-import/11b-manager-report-assign.js";
import { commitImportPayload } from "./reports-import/17-import-commit-rows.js";
import { noteRemoteStaffSlotArrival, pushUndoState } from "./undo-auth-admin/01-undo-redo.js";
import { getCloudRole, getManagerEmailsList, saveManagerEmailsList, showMgrSessionChip } from "./undo-auth-admin/02-roles-login-session.js";
import { pingDeviceStatusNow, stopActiveDevicesWatcher } from "./undo-auth-admin/03-device-presence.js";
import { auditLog, flushClientErrors, openV751Modal } from "./undo-auth-admin/04-late-submits-audit-backup.js";
import { retryCloudRoleFetchIfNeeded } from "./undo-auth-admin/05-admin-accounts-roles.js";
import { loadRegionRolesList } from "./undo-auth-admin/05b-admin-roles-ui.js";
import { isRealStaffAccount, recordStaffPendingFromDirty } from "./undo-auth-admin/06-staff-code-unlock.js";
import { addDayActivityLog, blockIfStaffCloudAccount, exitActAsStaff, isManagerActingAsStaff, isManagerSessionActive, toggleManagerStaffPreview } from "./undo-auth-admin/07-act-as-staff.js";
import { closeMgrTodoModal, commitManagerReceiptSilent, ensureV67ModalEl, flashDayTarget, isStaffDiffApproved, renderMgrTodoModal } from "./undo-auth-admin/08-manager-shortcuts-approvals.js";
import { getGatewayPublicConfig } from "./undo-auth-admin/09-gateway-notify.js";

bindPorts({
  addDayActivityLog,
  applyParsedCloudBaseMap,
  applyQueuedRemoteNodesAfterPush,
  attachCloudAuthStateListener,
  attachCloudRealtimeListeners,
  auditLog,
  autoLockDaysAfterCutoff,
  autoSwitchToRestoredMonthIfNeeded,
  blockIfStaffCloudAccount,
  buildWebServiceWorkerJs,
  cancelScheduledCloudPush,
  checkForNewVersionNow,
  checkPwRateLimit,
  clearCloudStaffSlotOverlay,
  clearStoredCloudVerifiedUid,
  closeClearDataModal,
  closeCloudActionPwModal,
  closeMgrReceiptModal,
  closeMgrTodoModal,
  closeMonthSettingsModal,
  closePwModal,
  closeStaffPwModal,
  closeStaffSlipModal,
  closeUploadModal,
  commitImportPayload,
  commitManagerReceiptSilent,
  connectSyncFolder,
  detachStaffActiveSlotListeners,
  ensureMonth,
  ensureRemoteMonthContainer,
  ensureV67ModalEl,
  exitActAsStaff,
  fallbackCopyText,
  flashDayTarget,
  flushActiveInputBeforeAction,
  flushClientErrors,
  freezeAutoDebtMerge,
  getAllDepositorsMap,
  getCloudBaseStorageKey,
  getCloudConflictBackups,
  getCloudNowMs,
  getCloudRole,
  getCloudStoreId,
  getDebtMergeCarriedMap,
  getGatewayPublicConfig,
  getManagerEmailsList,
  getMetaPseudoBase,
  getMgrReceiptStatus,
  getSavedCloudConfig,
  getSharedReportsForDay,
  getStaffAuthConfig,
  getUnpulledSharedReports,
  hasSingleDayMeaningfulData,
  hashStaffPassword,
  hideCalcPreviewTip,
  invalidateMergeSplitIfInRange,
  isCalcInputDirty,
  isDayLocked,
  isHniRunningAsApp,
  isManagerActingAsStaff,
  isManagerSessionActive,
  isPublicWebHost,
  isRealStaffAccount,
  isSharedReportFresh,
  isStaffDiffApproved,
  isStaffProtected,
  jumpToToday,
  layoutSec2Grid,
  loadPersistedCloudBaseMap,
  loadRegionRolesList,
  lockCloudSetupPanel,
  markLocalUpdatedAndSync,
  materializeCloudBaseForDirty,
  noteRemoteStaffSlotArrival,
  onCloudAuthenticated,
  openStaffPwModal,
  openV751Modal,
  parseDenomQtyInput,
  persistCloudBaseMap,
  pingDeviceStatusNow,
  processUploadedReportInner,
  pullAllCloudToLocal,
  pullMySharedReports,
  pushDirtyChangesToCloud,
  pushManagerDayItemToCloud,
  pushStaffDayItemToCloud,
  pushUndoState,
  readCloudStoreBranches,
  readPendingDirtyMetaMonths,
  readPendingPruneMonths,
  readPendingResetMonths,
  readReportFileToText,
  recordCloudMonthSize,
  recordPwFail,
  recordStaffPendingFromDirty,
  refreshFolderStatusBarUI,
  renderApp,
  renderCloudSetupLockState,
  renderDay,
  renderMgrReceiptFab,
  renderMgrReceiptModal,
  renderMgrTodoModal,
  renderMonthSettingsContent,
  renderStaffConfirmFab,
  renderStaffPopupContent,
  renderTabs,
  requireStaffPwForCloud,
  resetPwFail,
  resolvePoolCardSuggestedSlot,
  retryCloudRoleFetchIfNeeded,
  saveCloudConflictBackup,
  saveManagerEmailsList,
  saveStaffAuthConfig,
  scheduleCloudDirtySync,
  setCloudModalMsg,
  setMetaPseudoBase,
  showMgrSessionChip,
  signOutFirebaseCloud,
  stopActiveDevicesWatcher,
  switchCloudModalTab,
  syncActiveStaffSlotFromCloud,
  takeCloudPushRetryFlag,
  toggleManagerStaffPreview,
  updateCloudStatusUI,
  updateFabBodyPadding,
  updateFolderStatusBar,
  verifyStaffPasswordHash,
  writeTextToSyncedFolder,
});
