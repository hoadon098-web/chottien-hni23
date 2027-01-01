// Danh sách hàm mà nút bấm được gọi (data-act-<sự kiện>="..."), xem core/ui-actions.js.
// File do tools/lint/gen-app-api.mjs sinh ra từ chính các thuộc tính data-act-* trong src/html và module; CI báo lỗi khi lệch. Đừng sửa tay.
import { regionIssueTempCode, regionKickSessions, regionToggleLock } from "./admin/02b-admin-temp-code.js";
import { cleanupOfflineDeviceRecords, openActiveSessionsModal, refreshActiveSessionsFromCloud, regionKickFromSessionsModal } from "./admin/03b-active-sessions-modal.js";
import { clearClientErrorLog, downloadLateSubmit, exportFilteredAuditLogCsv, openClientErrorLog, openCloudAuditLog, openCloudBackupList, openLateSubmitModal, renderAuditLogTable, resetAuditLogFilters, resolveAllLateSubmits, resolveLateSubmit, restoreCloudBackup, triggerManualCloudBackupNow } from "./admin/04b-audit-backup-modals.js";
import { loadRegionRolesList, regionChangeRole, regionChangeStaffSlot, regionCreateAccountFromUI, regionGrantRoleFromUI, regionRevokeRole, submitRegionDirectResetPw, toggleRrNewStaffSlotUI } from "./admin/05b-admin-roles-ui.js";
import { closeRegionDirectResetPwModal, fillRandomResetPw, openRegionDirectResetPwModal } from "./admin/05c-gateway-accounts.js";
import { lockAppNowAnimated, submitUnlock } from "./app-lock/05-lock-app-now.js";
import { lockStaffConfig, removeStaffPassword, submitStaffUnlock } from "./app-lock/06-lock-staff-config.js";
import { openStaffUnlockModal } from "./app-lock/06-staff-password.js";
import { openPwModal, removePassword, savePasswordSettings, syncPwDailyUI } from "./app-lock/07-password-settings.js";
import { openStaffPwModal, saveStaffPassword } from "./app-lock/08-staff-password-settings.js";
import { goChecklistStep, mgrTodoAcceptChanged, mgrTodoApproveAllCards, mgrTodoApproveDiff, mgrTodoConfirmForStaff, mgrTodoOpenReceipt, openMgrTodoModal } from "./approvals/08-manager-shortcuts-approvals.js";
import { setCloudSharedMachinePref, togglePwVisibility } from "./cloud-sync/02-firebase-sdk-session.js";
import { exportCloudConflictBackups } from "./cloud-sync/03-persist-cloud-base-map.js";
import { downloadCloudProfileTemplate, exportCloudProfileFile } from "./cloud-sync/04-cloud-profile-file.js";
import { dismissCloudVersionBanner } from "./cloud-sync/05-dismiss-cloud-version-banner.js";
import { manualCloudPullAll } from "./cloud-sync/10-pull-auth-p2.js";
import { manualCloudPushAll } from "./cloud-sync/10c-push-all.js";
import { applyConflictCell, closeConflictCenter, dismissConflictRecord, openConflictCenter, switchConflictCenterTab, undoHistoryEntry } from "./cloud-sync/12b-conflict-history-ui.js";
import { closeCloudSyncModal, copyFirebaseRules, openCloudSyncModal, unlockCloudSetupPanel } from "./cloud-sync/15-cloud-modal-ui-p2.js";
import { switchCloudModalTab } from "./cloud-sync/15-cloud-modal-ui.js";
import { closeCalendarNavModal, closeClearDataModal, closeDayLogModal, closeDepositorManagerModal, closeMgrTodoModal, closePwModal, closeStaffErpUnlockModal, closeStaffPwModal, closeStaffUnlockModal, closeSummaryPopup } from "./core/close-modals.js";
import { closeCloudActionPwModal } from "./core/cloud-action-pw.js";
import { toggleSecCollapse } from "./core/sec-collapse.js";
import { closeFeatureMenu } from "./core/ui-toast.js";
import { confirmPreLockAndLockDay, openPreLockGuardInspect, toggleDayLock } from "./data-mutations/04-data-mutations-p2.js";
import { closePreLockGuardModal, renderPreLockGuardModalBody } from "./data-mutations/04-data-mutations.js";
import { lockAllPastDays, preLockQuickAcceptChanged, preLockQuickApproveCards, preLockQuickApproveDiffs, preLockQuickApproveSingleDiff, preLockQuickConfirmStaff, preLockQuickDedupeCkDv, preLockQuickFixMbSplit, preLockUnlockToEdit } from "./data-mutations/04b-day-lock-auto.js";
import { previewDenomRow } from "./data-mutations/05-money-calc-input.js";
import { appendStaffNotesToManagerNote, clearStaffDenoms, updStaffDenom, updStaffNote, updVal } from "./data-mutations/06-value-updates.js";
import { executeClearDataAction, onClearStaffDayChange, onClearStaffScopeChange, openClearDataModal, renderClearDataPreview, switchClearDataTab } from "./data-mutations/07-clear-data.js";
import { autoFillMergeRemainingToDV, autoFillRemainingToDV, autoPullPrevMonthDebt, markDayHoliday, resetDebtOverride, resetMergeSplit, resetSplit, setDebtMergeMode, updDayMeta, updDebtOverride, updHolidays, updMergeRange, updMergeSplit, updMonthCfg, updMonthCfgMoney, updSplit } from "./data-mutations/08-debt-split-month-cfg.js";
import { requestEditAutoDebt } from "./data-mutations/08-invalidate-merge-split-if-in-range.js";
import { resetDepositedNotes, updDepositedNote } from "./data-mutations/08c-deposited-notes.js";
import { openStaffSlotModal, submitStaffSlotLeave, submitStaffSlotSwap, undoLatestStaffSwap, updStaffCfg } from "./data-mutations/09-staff-slots.js";
import { runManualDataDedupeAndCleanup } from "./data-mutations/10-run-manual-data-dedupe-and-cleanup.js";
import { updDepositor } from "./depositors/03-render-depositor-selector-bar.js";
import { deleteCustomDepositor, editCustomDepositor, openDepositorManagerModal, resetDepositorForm, saveCustomDepositorFromForm } from "./depositors/04-depositor-manager.js";
import { forgetRememberedHandle, reconnectRememberedHandle } from "./device-files/07-folder-sync-portable-p2.js";
import { disconnectSyncFolder } from "./device-files/08-auto-update.js";
import { connectSyncFolder, reloadToUpdateNow } from "./device-files/08-connect-sync-folder.js";
import { enableTelegramLookupFromUI, saveGatewayAndNotifyConfigFromUI, sendManualEndOfDayNotification, sendTestNotificationFromUI, testCloudGatewayFromUI } from "./notify/09b-gateway-notify-ui.js";
import { checkGoogleDriveFromUI, connectGoogleDriveFromUI, disconnectGoogleDriveFromUI, saveToGoogleDriveNowFromUI } from "./notify/09d-google-drive-ui.js";
import { snoozeDriveDayBanner, updateDriveDaysFromBanner } from "./notify/09e-drive-day-update.js";
import { confirmMonthAlreadyBackedUp, downloadBannerMonthBackup, setAutoPruneOldMonthsEnabled, snoozeMonthBackupBanner } from "./print-export-storage/00-export-core-helpers.js";
import { exportStaffSlipExcel, finishStaffSlipWithoutPrint, onStaffSlipNoteChange, onStaffSlipShiftChange, openStaffSlipModal, requestCloseStaffSlipModal } from "./print-export-storage/01-staff-slip-print-p2.js";
import { onStaffSlipManagerChange, renderStaffSlipPreview } from "./print-export-storage/01-staff-slip-print.js";
import { closeHandoverModal, exportHandoverExcel, openHandoverModal, printHandoverSheet, printSlips, printStaffSlipSheet, setHandoverShiftMode } from "./print-export-storage/02-handover-p2.js";
import { onHandoverManagerChange, onHandoverTimeInput, renderHandoverPreview, setAllHandoverStaffShift, setHandoverStaffShift } from "./print-export-storage/02-handover.js";
import { closeDayActionMenus, toggleDayActionMenu, toggleFeatureGroup, toggleFeatureMenu } from "./print-export-storage/03-export-excel-json.js";
import { exportExcelOffline, exportJSON } from "./print-export-storage/03b-export-excel-json-actions.js";
import { closeImportJsonModal, closeResetMonthPwModal, importJSON, openImportJsonModal, resetCurrentMonth, submitResetMonthPw } from "./print-export-storage/04-month-backup-storage-p2.js";
import { closeMonthBackupModal, downloadMonthBackup, openMonthBackupModal, pruneAllOldMonthsUI, pruneSingleOldMonthUI } from "./print-export-storage/04-month-backup-storage.js";
import { installHniApp } from "./pwa-boot/08-pwa-boot.js";
import { exportWebNetlifyHTML } from "./pwa-boot/08c-web-bundle-export.js";
import { goBackTab, jumpToToday, onCalMonthYearChange, openCalendarNavModal, selectCalendarDay, shiftCalMonth, switchTab, toggleAllOtherRows, toggleAllPaymentGroups, toggleAllStaffCols, togglePaymentGroup, toggleZeroPaymentRows } from "./render-views/02-render-views.js";
import { commitMgrReceiptFromModal } from "./render-views/03-commit-mgr-receipt-from-modal.js";
import { closeMgrReceiptModal, openMgrReceiptModal } from "./render-views/03-confirm-receipt-fab-p2.js";
import { confirmStaffCashClose, unlockMyStaffConfirmToEdit } from "./render-views/03-confirm-receipt-fab.js";
import { closeMonthSettingsModal, closeStaffSettingsPopup, confirmMonthStaffEdit, confirmMonthStaffSame, openSummaryPopup, snoozeMonthStaffReview } from "./render-views/07-summary-settings-views-p2.js";
import { onSummaryRangeSelect, setSummaryRangePreset } from "./render-views/07-summary-settings-views.js";
import { openMonthSettingsModal, openStaffSettingsPopup, unlockMonthSettingsEdit } from "./render-views/07b-staff-month-settings.js";
import { openDayLogModal } from "./render-views/08-day-log-modal.js";
import { closeUploadModal, openUploadModal } from "./reports-import/01-upload-parse-files.js";
import { closeHd098Modal, downloadHd098Excel, downloadHd098ForDay, hd098DragLeave, hd098DragOver, hd098Drop, openHd098Modal, processHd098File } from "./reports-import/02-hd098-invoice.js";
import { handleReportFile, handleSmartMultiFileInput, pullMySharedReports } from "./reports-import/03-pull-my-shared-reports.js";
import { triggerSmartMultiUpload } from "./reports-import/03-smart-import.js";
import { closeManagerReconcileModal, toggleAllManagerReconcileDiffs, undoDayImport, updateManagerReconcileBtnLabel } from "./reports-import/06-import-commit.js";
import { applyManagerReconcileSelection, closeExtraStaffModal, confirmExtraStaffImport } from "./reports-import/06b-extra-staff-modal.js";
import { applyBccsCcqSelection, closeBccsCcqModal, onBccsCcqChkToggle, onBccsCcqStaffPick } from "./reports-import/07-bccs-ccq.js";
import { openBccsCcqModal } from "./reports-import/07b-bccs-ccq-modal.js";
import { processUploadedReport } from "./reports-import/09-process-uploaded-report-p2.js";
import { closeCardDetailModal, debouncedRenderCardDetailModal, debouncedRenderCardPickModal, debouncedRenderCkDvDetailModal, openCardDetailModal, reassignCardItem } from "./reports-import/10b-card-detail-modal.js";
import { applyMonthSearchQuickPreset, clearMonthSearchInput, closeMonthSearchModal, jumpToMonthSearchResult, loadMoreMonthSearchResults, onMonthSearchInput, openMonthSearchModal, renderMonthSearchResults, setMonthSearchCategory } from "./reports-import/10b-month-search-modal.js";
import { managerDecideCardClaim, openCardPickModal, setCardPickOnlyPending, toggleMyCardClaim } from "./reports-import/11-card-claims-p2.js";
import { closeCardPickModal, closeCkDvDetailModal, openCkDvDetailModal, reuploadCkDvFromModal } from "./reports-import/11-card-claims.js";
import { managerApplyLatestSharedReport, managerAssignAllMatchedPoolCards, managerAssignCard, managerQuickAssignPoolCard, managerUnassignCardItem, reuploadCardFromModal, setCardPickOnlyUnassigned } from "./reports-import/11b-manager-report-assign.js";
import { managerEditExcludedCkNote, managerExcludeCkItem, managerRemoveCkClaim, managerRestoreExcludedCkItem } from "./reports-import/12-ckdv-claims-p2.js";
import { managerAssignCk, managerDedupeCkDv, setCkDvOnlyUnclaimed, toggleMyCkClaim } from "./reports-import/12-ckdv-claims.js";
import { clearBankDepsForMonth, clearBankRecPendingFiles, handleBankReconcileFiles, openBankReconcileModal, saveBankRecPendingFiles, setBankRecFilter, setBankRecPendingAccount } from "./reports-import/13-bank-deposit-reconcile-p2.js";
import { closeBankReconcileModal } from "./reports-import/13-bank-deposit-reconcile.js";
import { clearCardRecData, handleCardReconcileFiles, openCardReconcileModal, setCardRecFilter } from "./reports-import/14-card-report-reconcile-p2.js";
import { closeCardReconcileModal } from "./reports-import/14-card-report-reconcile.js";
import { startLockedReconcile } from "./reports-import/18-locked-day-reconcile.js";
import { lockManagerSessionFromChip } from "./session/02-roles-login-session.js";
import { closeCloudChangePwModal, openCloudChangePwModal, submitCloudChangePw, submitForceChangePw, toggleCloudChangePwVisibility } from "./session/02c-change-password.js";
import { copyCloudUidToClipboard } from "./session/05-admin-accounts-roles.js";
import { signOutFirebaseCloud } from "./session/05-login-gate-signout-p2.js";
import { signInFirebaseCloud, submitCloudGateLogin } from "./session/05-submit-cloud-gate-login.js";
import { endStaffSession, handleStaffIdentityAltAction } from "./session/06-end-staff-session.js";
import { openStaffErpUnlockModal } from "./session/06-get-staff-edit-block-reason.js";
import { submitStaffErpUnlock } from "./session/06-submit-staff-erp-unlock.js";
import { enterActAsStaff, exitActAsStaff, openActAsStaffPicker, saveManagerEmailsFromUI, toggleManagerStaffPreview, toggleReportRowsLock } from "./session/07-act-as-staff-mode.js";
import { fillCurrentEmailAsManager, resetManagerStaffPreviewSandbox } from "./session/07-act-as-staff.js";
import { handleManagerSessionBtnClick } from "./session/07-lock-manager-session-now.js";
import { lockCloudSetupPanelNow, submitCloudActionPw } from "./session/07b-cloud-action-pw.js";
import { clearFirebaseConfig, handleCloudProfileFileInput, saveFirebaseConfigFromUI } from "./session/08-cloud-profile-login.js";

export const ACTIONS = Object.freeze({
  appendStaffNotesToManagerNote,
  applyBccsCcqSelection,
  applyConflictCell,
  applyManagerReconcileSelection,
  applyMonthSearchQuickPreset,
  autoFillMergeRemainingToDV,
  autoFillRemainingToDV,
  autoPullPrevMonthDebt,
  checkGoogleDriveFromUI,
  cleanupOfflineDeviceRecords,
  clearBankDepsForMonth,
  clearBankRecPendingFiles,
  clearCardRecData,
  clearClientErrorLog,
  clearFirebaseConfig,
  clearMonthSearchInput,
  clearStaffDenoms,
  closeBankReconcileModal,
  closeBccsCcqModal,
  closeCalendarNavModal,
  closeCardDetailModal,
  closeCardPickModal,
  closeCardReconcileModal,
  closeCkDvDetailModal,
  closeClearDataModal,
  closeCloudActionPwModal,
  closeCloudChangePwModal,
  closeCloudSyncModal,
  closeConflictCenter,
  closeDayActionMenus,
  closeDayLogModal,
  closeDepositorManagerModal,
  closeExtraStaffModal,
  closeFeatureMenu,
  closeHandoverModal,
  closeHd098Modal,
  closeImportJsonModal,
  closeManagerReconcileModal,
  closeMgrReceiptModal,
  closeMgrTodoModal,
  closeMonthBackupModal,
  closeMonthSearchModal,
  closeMonthSettingsModal,
  closePreLockGuardModal,
  closePwModal,
  closeRegionDirectResetPwModal,
  closeResetMonthPwModal,
  closeStaffErpUnlockModal,
  closeStaffPwModal,
  closeStaffSettingsPopup,
  closeStaffUnlockModal,
  closeSummaryPopup,
  closeUploadModal,
  commitMgrReceiptFromModal,
  confirmExtraStaffImport,
  confirmMonthAlreadyBackedUp,
  confirmMonthStaffEdit,
  confirmMonthStaffSame,
  confirmPreLockAndLockDay,
  confirmStaffCashClose,
  connectGoogleDriveFromUI,
  connectSyncFolder,
  copyCloudUidToClipboard,
  copyFirebaseRules,
  debouncedRenderCardDetailModal,
  debouncedRenderCardPickModal,
  debouncedRenderCkDvDetailModal,
  deleteCustomDepositor,
  disconnectGoogleDriveFromUI,
  disconnectSyncFolder,
  dismissCloudVersionBanner,
  dismissConflictRecord,
  downloadBannerMonthBackup,
  downloadCloudProfileTemplate,
  downloadHd098Excel,
  downloadHd098ForDay,
  downloadLateSubmit,
  downloadMonthBackup,
  editCustomDepositor,
  enableTelegramLookupFromUI,
  endStaffSession,
  enterActAsStaff,
  executeClearDataAction,
  exitActAsStaff,
  exportCloudConflictBackups,
  exportCloudProfileFile,
  exportExcelOffline,
  exportFilteredAuditLogCsv,
  exportHandoverExcel,
  exportJSON,
  exportStaffSlipExcel,
  exportWebNetlifyHTML,
  fillCurrentEmailAsManager,
  fillRandomResetPw,
  finishStaffSlipWithoutPrint,
  forgetRememberedHandle,
  goBackTab,
  goChecklistStep,
  handleBankReconcileFiles,
  handleCardReconcileFiles,
  handleCloudProfileFileInput,
  handleManagerSessionBtnClick,
  handleReportFile,
  handleSmartMultiFileInput,
  handleStaffIdentityAltAction,
  hd098DragLeave,
  hd098DragOver,
  hd098Drop,
  importJSON,
  installHniApp,
  jumpToMonthSearchResult,
  jumpToToday,
  loadMoreMonthSearchResults,
  loadRegionRolesList,
  lockAllPastDays,
  lockAppNowAnimated,
  lockCloudSetupPanelNow,
  lockManagerSessionFromChip,
  lockStaffConfig,
  managerApplyLatestSharedReport,
  managerAssignAllMatchedPoolCards,
  managerAssignCard,
  managerAssignCk,
  managerDecideCardClaim,
  managerDedupeCkDv,
  managerEditExcludedCkNote,
  managerExcludeCkItem,
  managerQuickAssignPoolCard,
  managerRemoveCkClaim,
  managerRestoreExcludedCkItem,
  managerUnassignCardItem,
  manualCloudPullAll,
  manualCloudPushAll,
  markDayHoliday,
  mgrTodoAcceptChanged,
  mgrTodoApproveAllCards,
  mgrTodoApproveDiff,
  mgrTodoConfirmForStaff,
  mgrTodoOpenReceipt,
  onBccsCcqChkToggle,
  onBccsCcqStaffPick,
  onCalMonthYearChange,
  onClearStaffDayChange,
  onClearStaffScopeChange,
  onHandoverManagerChange,
  onHandoverTimeInput,
  onMonthSearchInput,
  onStaffSlipManagerChange,
  onStaffSlipNoteChange,
  onStaffSlipShiftChange,
  onSummaryRangeSelect,
  openActAsStaffPicker,
  openActiveSessionsModal,
  openBankReconcileModal,
  openBccsCcqModal,
  openCalendarNavModal,
  openCardDetailModal,
  openCardPickModal,
  openCardReconcileModal,
  openCkDvDetailModal,
  openClearDataModal,
  openClientErrorLog,
  openCloudAuditLog,
  openCloudBackupList,
  openCloudChangePwModal,
  openCloudSyncModal,
  openConflictCenter,
  openDayLogModal,
  openDepositorManagerModal,
  openHandoverModal,
  openHd098Modal,
  openImportJsonModal,
  openLateSubmitModal,
  openMgrReceiptModal,
  openMgrTodoModal,
  openMonthBackupModal,
  openMonthSearchModal,
  openMonthSettingsModal,
  openPreLockGuardInspect,
  openPwModal,
  openRegionDirectResetPwModal,
  openStaffErpUnlockModal,
  openStaffPwModal,
  openStaffSettingsPopup,
  openStaffSlipModal,
  openStaffSlotModal,
  openStaffUnlockModal,
  openSummaryPopup,
  openUploadModal,
  preLockQuickAcceptChanged,
  preLockQuickApproveCards,
  preLockQuickApproveDiffs,
  preLockQuickApproveSingleDiff,
  preLockQuickConfirmStaff,
  preLockQuickDedupeCkDv,
  preLockQuickFixMbSplit,
  preLockUnlockToEdit,
  previewDenomRow,
  printHandoverSheet,
  printSlips,
  printStaffSlipSheet,
  processHd098File,
  processUploadedReport,
  pruneAllOldMonthsUI,
  pruneSingleOldMonthUI,
  pullMySharedReports,
  reassignCardItem,
  reconnectRememberedHandle,
  refreshActiveSessionsFromCloud,
  regionChangeRole,
  regionChangeStaffSlot,
  regionCreateAccountFromUI,
  regionGrantRoleFromUI,
  regionIssueTempCode,
  regionKickFromSessionsModal,
  regionKickSessions,
  regionRevokeRole,
  regionToggleLock,
  reloadToUpdateNow,
  removePassword,
  removeStaffPassword,
  renderAuditLogTable,
  renderClearDataPreview,
  renderHandoverPreview,
  renderMonthSearchResults,
  renderPreLockGuardModalBody,
  renderStaffSlipPreview,
  requestCloseStaffSlipModal,
  requestEditAutoDebt,
  resetAuditLogFilters,
  resetCurrentMonth,
  resetDebtOverride,
  resetDepositedNotes,
  resetDepositorForm,
  resetManagerStaffPreviewSandbox,
  resetMergeSplit,
  resetSplit,
  resolveAllLateSubmits,
  resolveLateSubmit,
  restoreCloudBackup,
  reuploadCardFromModal,
  reuploadCkDvFromModal,
  runManualDataDedupeAndCleanup,
  saveBankRecPendingFiles,
  saveCustomDepositorFromForm,
  saveFirebaseConfigFromUI,
  saveGatewayAndNotifyConfigFromUI,
  saveManagerEmailsFromUI,
  savePasswordSettings,
  saveStaffPassword,
  saveToGoogleDriveNowFromUI,
  selectCalendarDay,
  sendManualEndOfDayNotification,
  sendTestNotificationFromUI,
  setAllHandoverStaffShift,
  setAutoPruneOldMonthsEnabled,
  setBankRecFilter,
  setBankRecPendingAccount,
  setCardPickOnlyPending,
  setCardPickOnlyUnassigned,
  setCardRecFilter,
  setCkDvOnlyUnclaimed,
  setCloudSharedMachinePref,
  setDebtMergeMode,
  setHandoverShiftMode,
  setHandoverStaffShift,
  setMonthSearchCategory,
  setSummaryRangePreset,
  shiftCalMonth,
  signInFirebaseCloud,
  signOutFirebaseCloud,
  snoozeDriveDayBanner,
  snoozeMonthBackupBanner,
  snoozeMonthStaffReview,
  startLockedReconcile,
  submitCloudActionPw,
  submitCloudChangePw,
  submitCloudGateLogin,
  submitForceChangePw,
  submitRegionDirectResetPw,
  submitResetMonthPw,
  submitStaffErpUnlock,
  submitStaffSlotLeave,
  submitStaffSlotSwap,
  submitStaffUnlock,
  submitUnlock,
  switchClearDataTab,
  switchCloudModalTab,
  switchConflictCenterTab,
  switchTab,
  syncPwDailyUI,
  testCloudGatewayFromUI,
  toggleAllManagerReconcileDiffs,
  toggleAllOtherRows,
  toggleAllPaymentGroups,
  toggleAllStaffCols,
  toggleCloudChangePwVisibility,
  toggleDayActionMenu,
  toggleDayLock,
  toggleFeatureGroup,
  toggleFeatureMenu,
  toggleManagerStaffPreview,
  toggleMyCardClaim,
  toggleMyCkClaim,
  togglePaymentGroup,
  togglePwVisibility,
  toggleReportRowsLock,
  toggleRrNewStaffSlotUI,
  toggleSecCollapse,
  toggleZeroPaymentRows,
  triggerManualCloudBackupNow,
  triggerSmartMultiUpload,
  undoDayImport,
  undoHistoryEntry,
  undoLatestStaffSwap,
  unlockCloudSetupPanel,
  unlockMonthSettingsEdit,
  unlockMyStaffConfirmToEdit,
  updDayMeta,
  updDebtOverride,
  updDepositedNote,
  updDepositor,
  updHolidays,
  updMergeRange,
  updMergeSplit,
  updMonthCfg,
  updMonthCfgMoney,
  updSplit,
  updStaffCfg,
  updStaffDenom,
  updStaffNote,
  updVal,
  updateDriveDaysFromBanner,
  updateManagerReconcileBtnLabel,
});
