// Gắn hàm thật vào các cổng gọi ngược (core/ports.js). main.js import file này ĐẦU TIÊN.
// File do tools/lint/gen-app-api.mjs sinh ra; CI (architecture.mjs) báo lỗi khi lệch. Đừng sửa tay.
import { bindPorts } from "./core/ports.js";
import { buildWebServiceWorkerJs } from "./boot/boot.js";
import { getCloudNowMs } from "./cloud-sync/01-cloud-config-core.js";
import { applyParsedCloudBaseMap, getCloudBaseStorageKey, getCloudConflictBackups, materializeCloudBaseForDirty, persistCloudBaseMap, saveCloudConflictBackup, setMetaPseudoBase } from "./cloud-sync/03-conflict-backup.js";
import { signOutFirebaseCloud } from "./cloud-sync/05-login-gate-signout-p2.js";
import { clearStoredCloudVerifiedUid } from "./cloud-sync/05-login-gate-signout.js";
import { clearCloudStaffSlotOverlay } from "./cloud-sync/06-remote-apply-p2.js";
import { detachCloudListeners, ensureRemoteMonthContainer } from "./cloud-sync/06-remote-apply.js";
import { detachStaffActiveSlotListeners, syncActiveStaffSlotFromCloud } from "./cloud-sync/08-staff-active-slot.js";
import { attachCloudRealtimeListeners } from "./cloud-sync/09-realtime-listeners.js";
import { onCloudAuthenticated, pullAllCloudToLocal } from "./cloud-sync/10-pull-auth-p2.js";
import { cancelScheduledCloudPush, pushDirtyChangesToCloud, scheduleCloudDirtySync, takeCloudPushRetryFlag } from "./cloud-sync/11-push-dirty.js";
import { pushStaffDayItemToCloud } from "./cloud-sync/13-push-staff-p2.js";
import { applyQueuedRemoteNodesAfterPush } from "./cloud-sync/13-push-staff.js";
import { attachCloudAuthStateListener, pushManagerDayItemToCloud } from "./cloud-sync/14-push-manager-day-boot-p2.js";
import { lockCloudSetupPanel, updateCloudStatusUI } from "./cloud-sync/15-cloud-modal-ui-p2.js";
import { closeCloudActionPwModal, renderCloudSetupLockState, requireStaffPwForCloud, setCloudModalMsg, switchCloudModalTab } from "./cloud-sync/15-cloud-modal-ui.js";
import { getInheritedTemplateForNewMonth, persistDbToLocalStorage, safeStorageSet } from "./core/01-core-dialogs-state-p2.js";
import { getMonthKey } from "./core/01-core-dialogs-state.js";
import { calcDay, ensureMonth } from "./core/02-month-day-calc.js";
import { closeDepositorManagerModal, getAllDepositorsMap, getCustomDepositors } from "./core/03-depositors-mb-slip.js";
import { isDayLocked } from "./data-mutations/04-data-mutations-p2.js";
import { autoLockDaysAfterCutoff } from "./data-mutations/04b-day-lock-auto.js";
import { hideCalcPreviewTip, isCalcInputDirty } from "./data-mutations/05-money-calc-input.js";
import { parseDenomQtyInput } from "./data-mutations/06-value-updates.js";
import { closeClearDataModal } from "./data-mutations/07-clear-data.js";
import { freezeAutoDebtMerge, invalidateMergeSplitIfInRange } from "./data-mutations/08-debt-split-month-cfg.js";
import { recordCloudMonthSize } from "./print-export-storage/00-export-core-helpers.js";
import { closeHandoverModal } from "./print-export-storage/02-handover-p2.js";
import { autoSwitchToRestoredMonthIfNeeded } from "./print-export-storage/03-export-excel-json.js";
import { closePwModal, getAuthConfig } from "./print-export-storage/05-file-password.js";
import { closeStaffPwModal, getStaffAuthConfig, hashStaffPassword, isStaffProtected, openStaffPwModal, saveStaffAuthConfig } from "./print-export-storage/06-staff-password.js";
import { flushActiveInputBeforeAction, hasMeaningfulData, hasSingleDayMeaningfulData, markLocalUpdatedAndSync } from "./print-export-storage/07-folder-sync-portable.js";
import { checkForNewVersionNow, updateFolderStatusBar, writeTextToSyncedFolder } from "./print-export-storage/08-auto-update.js";
import { isHniRunningAsApp } from "./pwa-boot/08-pwa-boot.js";
import { renderApp, renderTabs } from "./render-views/02-render-views.js";
import { closeMgrReceiptModal, getMgrReceiptStatus, renderMgrReceiptFab, renderMgrReceiptModal, renderStaffConfirmFab, updateFabBodyPadding } from "./render-views/03-confirm-receipt-fab-p2.js";
import { renderDay } from "./render-views/04-day-view.js";
import { renderAuditView, renderMergeView } from "./render-views/06-merge-audit-views.js";
import { closeMonthSettingsModal, renderMonthSettingsContent, renderStaffPopupContent, scheduleMonthStaffReview } from "./render-views/07-summary-settings-views-p2.js";
import { renderStaffSettingsView, renderSummaryPopupContent, renderSummaryView } from "./render-views/07-summary-settings-views.js";
import { saveHd098ForDayFromLines } from "./reports-import/02-hd098-invoice.js";
import { pullMySharedReports, readReportFileToText, triggerSmartMultiUpload } from "./reports-import/03-smart-import.js";
import { processUploadedReportInner } from "./reports-import/09-process-uploaded-report-p2.js";
import { resolvePoolCardSuggestedSlot } from "./reports-import/11b-manager-report-assign.js";
import { commitImportPayload } from "./reports-import/17-import-commit-rows-p2.js";
import { getCloudRole, getManagerEmailsList, saveManagerEmailsList, showMgrSessionChip } from "./undo-auth-admin/02-roles-login-session.js";
import { pingDeviceStatusNow, stopActiveDevicesWatcher } from "./undo-auth-admin/03-device-presence.js";
import { auditLog, flushClientErrors, openV751Modal } from "./undo-auth-admin/04-late-submits-audit-backup.js";
import { retryCloudRoleFetchIfNeeded } from "./undo-auth-admin/05-admin-accounts-roles.js";
import { loadRegionRolesList } from "./undo-auth-admin/05b-admin-roles-ui.js";
import { blockIfNotRegion, hasFullManagerPrivilege, isAuthenticatedCloudManager, isRegionManager } from "./undo-auth-admin/06-staff-code-unlock-p2.js";
import { exitActAsStaff, isManagerActingAsStaff, isReportRowsLocked, toggleManagerStaffPreview } from "./undo-auth-admin/07-act-as-staff.js";
import { closeMgrTodoModal, commitManagerReceiptSilent, ensureV67ModalEl, flashDayTarget, isStaffDiffApproved, renderMgrTodoModal } from "./undo-auth-admin/08-manager-shortcuts-approvals.js";
import { getGatewayPublicConfig } from "./undo-auth-admin/09-gateway-notify.js";

bindPorts({
  applyParsedCloudBaseMap,
  applyQueuedRemoteNodesAfterPush,
  attachCloudAuthStateListener,
  attachCloudRealtimeListeners,
  auditLog,
  autoLockDaysAfterCutoff,
  autoSwitchToRestoredMonthIfNeeded,
  blockIfNotRegion,
  buildWebServiceWorkerJs,
  calcDay,
  cancelScheduledCloudPush,
  checkForNewVersionNow,
  clearCloudStaffSlotOverlay,
  clearStoredCloudVerifiedUid,
  closeClearDataModal,
  closeCloudActionPwModal,
  closeDepositorManagerModal,
  closeHandoverModal,
  closeMgrReceiptModal,
  closeMgrTodoModal,
  closeMonthSettingsModal,
  closePwModal,
  closeStaffPwModal,
  commitImportPayload,
  commitManagerReceiptSilent,
  detachCloudListeners,
  detachStaffActiveSlotListeners,
  ensureMonth,
  ensureRemoteMonthContainer,
  ensureV67ModalEl,
  exitActAsStaff,
  flashDayTarget,
  flushActiveInputBeforeAction,
  flushClientErrors,
  freezeAutoDebtMerge,
  getAllDepositorsMap,
  getAuthConfig,
  getCloudBaseStorageKey,
  getCloudConflictBackups,
  getCloudNowMs,
  getCloudRole,
  getCustomDepositors,
  getGatewayPublicConfig,
  getInheritedTemplateForNewMonth,
  getManagerEmailsList,
  getMgrReceiptStatus,
  getMonthKey,
  getStaffAuthConfig,
  hasFullManagerPrivilege,
  hasMeaningfulData,
  hasSingleDayMeaningfulData,
  hashStaffPassword,
  hideCalcPreviewTip,
  invalidateMergeSplitIfInRange,
  isAuthenticatedCloudManager,
  isCalcInputDirty,
  isDayLocked,
  isHniRunningAsApp,
  isManagerActingAsStaff,
  isRegionManager,
  isReportRowsLocked,
  isStaffDiffApproved,
  isStaffProtected,
  loadRegionRolesList,
  lockCloudSetupPanel,
  markLocalUpdatedAndSync,
  materializeCloudBaseForDirty,
  onCloudAuthenticated,
  openStaffPwModal,
  openV751Modal,
  parseDenomQtyInput,
  persistCloudBaseMap,
  persistDbToLocalStorage,
  pingDeviceStatusNow,
  processUploadedReportInner,
  pullAllCloudToLocal,
  pullMySharedReports,
  pushDirtyChangesToCloud,
  pushManagerDayItemToCloud,
  pushStaffDayItemToCloud,
  readReportFileToText,
  recordCloudMonthSize,
  renderApp,
  renderAuditView,
  renderCloudSetupLockState,
  renderDay,
  renderMergeView,
  renderMgrReceiptFab,
  renderMgrReceiptModal,
  renderMgrTodoModal,
  renderMonthSettingsContent,
  renderStaffConfirmFab,
  renderStaffPopupContent,
  renderStaffSettingsView,
  renderSummaryPopupContent,
  renderSummaryView,
  renderTabs,
  requireStaffPwForCloud,
  resolvePoolCardSuggestedSlot,
  retryCloudRoleFetchIfNeeded,
  safeStorageSet,
  saveCloudConflictBackup,
  saveHd098ForDayFromLines,
  saveManagerEmailsList,
  saveStaffAuthConfig,
  scheduleCloudDirtySync,
  scheduleMonthStaffReview,
  setCloudModalMsg,
  setMetaPseudoBase,
  showMgrSessionChip,
  signOutFirebaseCloud,
  stopActiveDevicesWatcher,
  switchCloudModalTab,
  syncActiveStaffSlotFromCloud,
  takeCloudPushRetryFlag,
  toggleManagerStaffPreview,
  triggerSmartMultiUpload,
  updateCloudStatusUI,
  updateFabBodyPadding,
  updateFolderStatusBar,
  writeTextToSyncedFolder,
});
