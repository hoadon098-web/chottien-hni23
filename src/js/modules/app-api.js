// API của app cho phần nằm ngoài khối module.
// main.js gắn đối tượng này lên window.HNI. Từ V18.1 nút bấm không dùng nó nữa (xem core/ui-actions.js); chỉ còn 2 nơi:
//   1. Công cụ tờ rơi src/toroi/host.js (script riêng).
//   2. Kiểm thử E2E (page.evaluate) — tests/e2e/*.py.
// File do tools/lint/gen-app-api.mjs sinh ra; CI (architecture.mjs) báo lỗi khi thiếu/thừa tên. Đừng sửa tay.
// Biến trạng thái được đọc/ghi qua getter/setter (ghi đi qua hàm setX của kho trạng thái).
import { pushDirtyChangesToCloud } from "./cloud-sync/11-push-dirty.js";
import { closeCloudSyncModal, openCloudSyncModal } from "./cloud-sync/15-cloud-modal-ui-p2.js";
import { buildCompactDbForStorage, flushPendingIdbWrites, getMonthKey } from "./core/01-core-dialogs-state.js";
import { saveDB } from "./core/01-save-db.js";
import { calcDay, ensureMonth } from "./core/02-month-day-calc.js";
import { safeStorageSet } from "./core/cloud-config.js";
import { setHtml } from "./core/safe-html.js";
import { isRealStaffAccount, isStaffCloudAccount } from "./core/session-role.js";
import { registerToroi } from "./core/toroi-bridge.js";
import { uiConfirm, uiPrompt } from "./core/ui-dialogs.js";
import { escXml, showQuickToast } from "./core/ui-toast.js";
import { updSplit } from "./data-mutations/08-debt-split-month-cfg.js";
import { getDebtMergeCarriedMap } from "./data-mutations/08-invalidate-merge-split-if-in-range.js";
import { openImportJsonModal } from "./print-export-storage/04-month-backup-storage-p2.js";
import { openMonthBackupModal } from "./print-export-storage/04-month-backup-storage.js";
import { resetIdleTimer } from "./print-export-storage/05-lock-app-now.js";
import { markLocalUpdatedAndSync } from "./print-export-storage/07-build-full-snapshot.js";
import { getDayStaffName } from "./pure/day-staff.js";
import { autoSplit } from "./pure/deposit-split.js";
import { renderApp } from "./render-views/02-render-app.js";
import { openCalendarNavModal, renderTabs, toggleAllOtherRows } from "./render-views/02-render-views.js";
import { openSummaryPopup } from "./render-views/07-summary-settings-views-p2.js";
import { openBankReconcileModal } from "./reports-import/13-bank-deposit-reconcile-p2.js";
import { closeBankReconcileModal } from "./reports-import/13-bank-deposit-reconcile.js";
import { openCardReconcileModal } from "./reports-import/14-card-report-reconcile-p2.js";
import { computeCardReconcileForCurrentMonth } from "./reports-import/14-card-report-reconcile.js";
import { cloudInFlightKeys, cloudPushInFlight, cloudUser, fbDb, setCloudInFlightKeys, setCloudPushInFlight, setCloudUser, setFbDb } from "./state/cloud-sync.js";
import { calcDayRenderCache, clientErrCount, clientErrQueue, db, dbDataRevision, setCalcDayRenderCache, setClientErrCount, setClientErrQueue, setDb, setDbDataRevision } from "./state/core.js";
import { setShowAllOtherRows, showAllOtherRows } from "./state/render.js";
import { bankRecPendingFiles, cardRecData, setBankRecPendingFiles, setCardRecData } from "./state/reports-import.js";
import { lateSubmitSent, setLateSubmitSent } from "./state/undo-auth-admin.js";
import { sendLateSubmitToCloud } from "./undo-auth-admin/04-send-late-submit-to-cloud.js";
import { openClientErrorLog } from "./undo-auth-admin/04b-audit-backup-modals.js";
import { blockIfStaffCloudAccount } from "./undo-auth-admin/07-act-as-staff.js";
import { getMgrTodoItems, mgrTodoApproveDiff } from "./undo-auth-admin/08-manager-shortcuts-approvals.js";

export const HNI = Object.freeze({
  autoSplit,
  get bankRecPendingFiles() { return bankRecPendingFiles; },
  set bankRecPendingFiles(v) { setBankRecPendingFiles(v); },
  blockIfStaffCloudAccount,
  buildCompactDbForStorage,
  calcDay,
  get calcDayRenderCache() { return calcDayRenderCache; },
  set calcDayRenderCache(v) { setCalcDayRenderCache(v); },
  get cardRecData() { return cardRecData; },
  set cardRecData(v) { setCardRecData(v); },
  get clientErrCount() { return clientErrCount; },
  set clientErrCount(v) { setClientErrCount(v); },
  get clientErrQueue() { return clientErrQueue; },
  set clientErrQueue(v) { setClientErrQueue(v); },
  closeBankReconcileModal,
  closeCloudSyncModal,
  get cloudInFlightKeys() { return cloudInFlightKeys; },
  set cloudInFlightKeys(v) { setCloudInFlightKeys(v); },
  get cloudPushInFlight() { return cloudPushInFlight; },
  set cloudPushInFlight(v) { setCloudPushInFlight(v); },
  get cloudUser() { return cloudUser; },
  set cloudUser(v) { setCloudUser(v); },
  computeCardReconcileForCurrentMonth,
  get db() { return db; },
  set db(v) { setDb(v); },
  get dbDataRevision() { return dbDataRevision; },
  set dbDataRevision(v) { setDbDataRevision(v); },
  ensureMonth,
  escXml,
  get fbDb() { return fbDb; },
  set fbDb(v) { setFbDb(v); },
  flushPendingIdbWrites,
  getDayStaffName,
  getDebtMergeCarriedMap,
  getMgrTodoItems,
  getMonthKey,
  isRealStaffAccount,
  isStaffCloudAccount,
  get lateSubmitSent() { return lateSubmitSent; },
  set lateSubmitSent(v) { setLateSubmitSent(v); },
  markLocalUpdatedAndSync,
  mgrTodoApproveDiff,
  openBankReconcileModal,
  openCalendarNavModal,
  openCardReconcileModal,
  openClientErrorLog,
  openCloudSyncModal,
  openImportJsonModal,
  openMonthBackupModal,
  openSummaryPopup,
  pushDirtyChangesToCloud,
  registerToroi,
  renderApp,
  renderTabs,
  resetIdleTimer,
  safeStorageSet,
  saveDB,
  sendLateSubmitToCloud,
  setHtml,
  get showAllOtherRows() { return showAllOtherRows; },
  set showAllOtherRows(v) { setShowAllOtherRows(v); },
  showQuickToast,
  toggleAllOtherRows,
  uiConfirm,
  uiPrompt,
  updSplit,
});
