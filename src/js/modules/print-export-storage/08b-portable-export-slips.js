// @chunk export
// Xuất HTML chuyển máy / đóng gói web và In giấy nộp tiền MB (tách từ 08-auto-update.js vào chunk-export).
import { getSavedCloudConfig } from "../core/cloud-config.js";
import { setHtml } from "../core/safe-html.js";
import { HNI_CORE_FILE } from "../pure/app-keys.js";
import { DEFAULT_HNI23_FULL_ADDR } from "../pure/deposit-split.js";

/** @param {Record<string, boolean>} cloudCfgOverride @param {HniPortableSnap} snap */
export function buildCleanPortableHTMLString(snap, cloudCfgOverride) {
  const safeJson = JSON.stringify(snap).replace(/<\//g, "<\\/");
  const clone = /** @type {HTMLElement} */ (document.documentElement.cloneNode(true));
  /** @param {string} sel @returns {HTMLInputElement | null} */
  const q = (sel) => clone.querySelector(sel);
  /** @param {string} sel @param {string} v */
  const setVal = (sel, v) => {
    const el = q(sel);
    if (!el) return;
    el.value = v;
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") el.setAttribute("value", v);
    if (el.tagName === "TEXTAREA") el.textContent = v;
  };
  /** @param {string} sel @param {string} d */
  const setDisp = (sel, d) => { const el = q(sel); if (el) el.style.display = d; };
  /** @param {string} sel @param {number | string} v */
  const setSel = (sel, v) => {
    const el = q(sel);
    if (!el) return;
    el.value = String(v);
    el.querySelectorAll("option").forEach(o => { if (o.value === String(v)) o.setAttribute("selected", ""); else o.removeAttribute("selected"); });
  };
  /** @param {string} sel @param {boolean} c */
  const setChk = (sel, c) => {
    const el = q(sel);
    if (!el) return;
    el.checked = !!c;
    if (c) el.setAttribute("checked", ""); else el.removeAttribute("checked");
  };
  /** @param {string} sel @param {boolean} d */
  const setDis = (sel, d) => {
    const el = q(sel);
    if (!el) return;
    el.disabled = !!d;
    if (d) el.setAttribute("disabled", ""); else el.removeAttribute("disabled");
  };

  const cloneBody = q("body");
  if (cloneBody) {
    cloneBody.classList.remove(
      "app-locked", "app-just-unlocked", "printing-handover", "printing-staff-slip",
      "cloud-gate-locked", "role-staff-account", "role-region-account", "cloud-nonregion",
      "cloud-nonregion-strict", "acting-as-staff", "has-fab", "has-back-btn", "toroi-open"
    );
    if (cloudCfgOverride && cloudCfgOverride.requireCloudLogin) cloneBody.classList.add("cloud-gate-locked");
  }
  const px = { clone, q, snap, setVal, setDisp, setSel, setChk, setDis };
  resetPortableCloneVisibility(px);
  resetPortableCloneTextsAndInputs(px);

  /** @param {string} sel @param {string} cls */
  const setCls = (sel, cls) => { const el = q(sel); if (el) el.className = cls; };
  setCls("#managerReconcileFileCheck", "");
  setCls("#btnManagerSession", "nav-dd-item admin-only-ui");
  setCls("#cloudModalStatusCard", "cloud-status-card");
  setCls("#btnClearTabStaff", "clear-tab-btn active");
  setCls("#btnClearTabDay", "clear-tab-btn");
  setCls("#btnCloudTabConn", "cloud-tab-btn active");
  setCls("#btnCloudTabSetup", "cloud-tab-btn admin-only-ui region-only-ui");
  setCls("#btnCloudTabGuide", "cloud-tab-btn");
  setCls("#btnHoModeCa1", "ho-mode-btn");
  setCls("#btnHoModeCa2", "ho-mode-btn");
  setCls("#btnHoModeAll", "ho-mode-btn");
  const cBtn = q("#btnCloudSync");
  if (cBtn) { cBtn.className = "nav-tool-btn btn-cloud-idle"; cBtn.title = "Kết nối & đồng bộ Firebase Cloud"; }
  const se = q("#cloudSetupEditBox"); if (se) se.removeAttribute("open");
  const le = q("#cloudLegacyEmailBox"); if (le) le.removeAttribute("open");
  const cc = q("#hni23-cloud-config");
  if (cc) {
    const cfgToEmbed = (cloudCfgOverride !== undefined) ? cloudCfgOverride : getSavedCloudConfig();
    cc.textContent = cfgToEmbed ? JSON.stringify(cfgToEmbed).replace(/<\//g, "<\\/") : "{}";
  }
  const emb = q("#hni23-embedded-data");
  if (emb) emb.textContent = safeJson;

  return "\uFEFF<!DOCTYPE html>\n" + clone.outerHTML;
}

// V22.3: index.html trên web không còn nhúng 3 khối tải lười. File index.html xuất ra cho "đưa lên Web" có thể bị mở
// một mình qua file:// (không có chunk-*.js đi kèm), nên nhúng lại bản gzip + base64 như trước (core/chunk-loader.js đọc).
/** @param {string} text @returns {Promise<string>} */
async function gzipBase64(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + 0x8000)));
  return btoa(bin);
}
// V23.2: file HTML đơn lẻ không có app-core.js đi kèm -> nhúng thẳng mã lõi vào trang và thêm mã băm của nó vào CSP.
/** @param {string} html @param {string} code @returns {Promise<string>} */
async function inlineCoreScript(html, code) {
  const tag = /<script id="hniCoreScript" src="[^"]*"[^>]*><\/script>/;
  if (!tag.test(html)) return html;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code)));
  const hash = "'sha256-" + btoa(String.fromCharCode(...digest)) + "'";
  return html
    .replace(tag, () => `<script id="hniCoreScript">${code}</script>`)
    .replace(/(<meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'self' )/, (m) => m + hash + " ");
}
/**
 * @param {string} html
 * @param {HniBundleFile[]} chunkFiles
 * @returns {Promise<string>}
 */
export async function embedChunksForStandalone(html, chunkFiles) {
  if (!Array.isArray(chunkFiles)) return html;
  const core = chunkFiles.find(cf => cf && cf.name === HNI_CORE_FILE);
  if (core && core.data) html = await inlineCoreScript(html, String(core.data).replace(/\n+$/, ""));
  if (typeof CompressionStream !== "function") return html;
  let tags = "";
  for (const cf of chunkFiles) {
    const short = String((cf && cf.name) || "").replace(/^chunk-/, "").replace(/\.js$/, "");
    if (!short || cf.name === HNI_CORE_FILE || !cf.data || html.includes(`id="hni23-chunk-${short}"`)) continue;
    tags += `<script id="hni23-chunk-${short}" type="application/octet-stream">${await gzipBase64(String(cf.data).replace(/\n+$/, ""))}</script>`;
  }
  if (!tags) return html;
  const at = html.indexOf('<script id="hni23-cloud-config"');
  if (at >= 0) return html.slice(0, at) + tags + html.slice(at);
  const end = html.lastIndexOf("</body>");
  return end >= 0 ? html.slice(0, end) + tags + html.slice(end) : html + tags;
}

/** @param {HniPortableCloneCtx} px */
export function resetPortableCloneVisibility(px) {
  px.clone.querySelectorAll(".modal-backdrop").forEach((el) => el.classList.remove("open"));
  ["#cloudLoginGate", "#lockScreen"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("unlocking"); });
  ["#btnHeaderSummary", "#btnFeatureMenu"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("is-active-tab", "is-open"); });
  ["#monthSettingsModal", "#featureDropdownMenu", "#toRoiOverlay", "#ddGroup-cfg", "#ddGroup-bk", "#ddGroup-sec", "#ddGroup-clean"]
    .forEach(s => { const el = px.q(s); if (el) el.classList.remove("open"); });
  px.clone.querySelectorAll(".dd-group-body").forEach((el) => el.classList.remove("open"));
  px.clone.querySelectorAll(".dd-group-head").forEach((el) => { el.classList.remove("is-open"); el.setAttribute("aria-expanded", "false"); });
  px.clone.querySelectorAll(".dd-active-item").forEach((el) => el.classList.remove("dd-active-item"));
  ["#ddItemAudit", "#ddItemMerge", "#ddItemStaff", "#ddItemMonthCfg"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("dd-active-item"); });
  ["#folderStatusBar", "#hniToast"].forEach(s => { const el = px.q(s); if (el) el.classList.remove("is-pending", "show"); });
  const cTip = px.q("#calcPreviewTip"); if (cTip) cTip.classList.remove("is-err");
  ["#reportDropZone", "#jsonDropZone", "#hd098DropZone", "#cloudProfileDropZone", "#cloudGateCard"].forEach(s => {
    const el = px.q(s);
    if (el) el.classList.remove("is-dragover", "has-file");
  });
  ["#mgrReceiptFab", "#staffConfirmFab", "#staffEndSessionBtn", "#askPrintSlipModal", "#actAsStaffModal", "#actAsStaffBanner",
   "#cardPickModal", "#dlgBlockedBar", "#dynamic-print-page-style", "#lateSubmitChip", "#mgrSessionChip", "#monthBackupModal",
   "#monthStaffReviewModal", "#bankReconcileModal", "#cardReconcileModal", "#conflictCenterModal", "#otherTabOverlay",
   ".staff-confirm-fab", ".staff-end-session-btn", ".hni-dlg-bd", ".v751-modal", ".v67-dyn-modal",
   "[data-hni-pwa]", 'script[src*="firebasejs"]', 'link[rel="preload"][href*="firebasejs"]', 'script[src*="html2canvas"]', 'script[data-dynamic-sdk="1"]',
   'script[data-dynamic-chunk="1"]', 'script[src*="chunk-"]', 'script[src^="blob:"]']
    .forEach(sel => px.clone.querySelectorAll(sel).forEach((el) => el.remove()));

  [
    "#tabsBar", "#calGridContainer", "#handoverPrintSheet", "#staffSlipPrintSheet", "#hoStaffShiftGrid",
    "#summaryPopupContent", "#staffPopupContent", "#monthSettingsContent", "#app", "#monthSearchStaffSel",
    "#monthSearchResultsBox", "#monthSearchSummaryBar", "#depositorListBox", "#dayLogBody", "#dayLogList",
    "#monthBackupBannerText", "#folderStatusActions", "#ckDvDetailTbody", "#ckDvExcludedBox",
    "#cardDetailTbody", "#extraStaffTbody", "#bccsCcqTbody", "#selMonth", "#dayLogContent", "#managerReconcileTbody",
    "#clearDataPreviewBox", "#regionRolesList", "#clearStaffSel", "#clearStaffDaySel", "#clearWholeDaySel",
    "#calSelMonth", "#extraStaffDesc", "#managerReconcileDesc", "#cloudActionPwDesc", "#resetMonthPwDesc",
    "#bccsCcqModalDesc", "#hd098Preview", "#cloudStatusText", "#cloudStatusActions", "#cloudPwProtectNote",
    "#hoShiftSummaryCount", "#hoEmptyShiftWarn", "#cardDetailFooterInfo", "#ckDvDetailFooterInfo", "#toRoiFrameHost",
    "#calcPreviewTip", "#cloudLiveSessionsInline", "#gwHealthStatus", "#gwNotifyStatusMsg", "#gwDriveStatus",
    "#rrCreateErr", "#rrResetTargetInfo", "#rrResetPwErr",
    "#bankReconcileBody", "#cardReconcileBody", "#conflictCenterBody"
  ].forEach(s => { const el = px.q(s); if (el) setHtml(el, ""); });

  const cfBtn = px.q("#btnConflictCenter");
  if (cfBtn) {
    cfBtn.hidden = true;
    cfBtn.setAttribute("hidden", "");
    cfBtn.classList.remove("has-unseen");
    cfBtn.title = "Xung đột đồng bộ cần xem";
    const cfCnt = typeof cfBtn.querySelector === "function" ? cfBtn.querySelector(".conflict-badge-count") : null;
    if (cfCnt) cfCnt.textContent = "0";
  }

  const rrSlotSel = px.q("#rrNewStaffSlot");
  if (rrSlotSel) {
    setHtml(rrSlotSel, '<option value="*">🌐 Máy chung (mọi cột)</option>'
      + Array.from({ length: 9 }, (_, i) => `<option value="${i}">📌 Cá nhân — STT ${i + 1}</option>`).join(""));
  }

  [
    "#gateCloudErr", "#cloudVersionBannerText", "#modalLog", "#jsonModalLog", "#staffErpModalDesc", "#staffErpModalErr",
    "#hd098Log", "#hd098Period", "#managerReconcileKpi", "#managerReconcileFileCheck", "#cloudMyUidText",
    "#cloudModalMsg", "#hniToast", "#resetMonthPwHint", "#resetMonthPwErr", "#cloudActionPwHint", "#cloudActionPwErr",
    "#pwModalMsg", "#staffPwModalMsg", "#staffUnlockHint", "#staffUnlockErr", "#unlockHint", "#unlockErr",
    "#modalDesc", "#managerReconcileSelHint", "#cardDetailSub", "#ckDvDetailSub", "#lblDdStaffSub",
    "#pwModalDesc", "#staffPwModalDesc", "#lblMgrSessionSub", "#folderStatusText"
  ].forEach(s => { const el = px.q(s); if (el) el.textContent = ""; });
  ["#lblDdOnlineCnt", "#lblCloudBtnOnlineCnt"].forEach(s => { const el = px.q(s); if (el) el.textContent = "0"; });

  [
    "#gateCloudEmail", "#depEditId", "#depInpName", "#depInpIdNo", "#depInpDate", "#depInpPhone", "#monthSearchInput",
    "#cloudLoginEmail", "#cloudConfigInput", "#cloudDbUrlOverride", "#rrNewUser", "#rrNewPw", "#rrNewName",
    "#inpGatewayUrl", "#inpTgBotToken", "#inpTgChatId", "#inpTgLookupIds", "#inpZaloBotToken", "#inpZaloChatId", "#inpZaloWebhookUrl",
    "#inpZaloWebhookSecret", "#rrResetTargetUid", "#rrResetNewPw",
    "#rrUidInput", "#rrNameInput", "#cloudManagerEmailsInput", "#reportPasteArea", "#pwHintInput", "#staffPwHintInput",
    "#cardDetailSearch", "#ckDvDetailSearch", "#ssManagerCustom", "#ssNoteInp", "#hoManagerCustom", "#hoNoteInput",
    "#hoEndReceiverInput", "#calInpYear", "#inpYear", "#unlockPwInput", "#gateCloudPassword", "#cloudLoginPassword",
    "#staffUnlockInput", "#cloudActionPwInput", "#staffErpCodeInput", "#pwOldInput", "#pwNewInput", "#pwConfirmInput",
    "#staffPwOldInput", "#staffPwNewInput", "#staffPwConfirmInput", "#resetMonthPwInput"
  ].forEach(s => px.setVal(s, ""));
  px.setVal("#inpDiffAlertVnd", "200000");
  ["#inpNotifyEodHour", "#inpNotifyEodMinute"].forEach((s, i) => px.setVal(s, i === 0 ? "22" : "30"));
  ["#inpRemindHour", "#inpRemindMinute"].forEach((s, i) => px.setVal(s, i === 0 ? "16" : "0"));
  const selZalo = px.q("#selZaloMode"); if (selZalo) selZalo.value = "oa";
  ["#chkNotifyEnabled", "#chkAutoCronEod", "#chkTgLookupPrivateOnly"].forEach(s => { const el = px.q(s); if (el) el.checked = false; });
  ["#chkNotifyOnStaffClose", "#chkNotifyOnDayLock", "#chkRemindPending", "#chkWeeklyReport", "#rrNewMustChangePw", "#rrResetMustChange"]
    .forEach(s => { const el = px.q(s); if (el) el.checked = true; });

  [
    "#monthBackupBanner", "#driveDayBanner", "#monthBackupPruneBtn", "#folderStatusBar", "#calcPreviewTip", "#previewStaffBanner", "#cloudVersionBanner",
    "#ddItemInstallApp", "#btnDdCloudChangePw", "#cloudConnectedActionsBox", "#cloudLiveSessionsInline", "#cloudStatusBar", "#btnDepCancelEdit",
    "#uploadStaffFileOnlyNote", "#extraStaffLockNote", "#managerReconcileFileCheck", "#pwOldGroup", "#btnRemovePw",
    "#staffPwOldGroup", "#btnRemoveStaffPw", "#btnStaffIdentityAlt", "#hd098Preview", "#ckDvExcludedBox", "#ssManagerCustom",
    "#hoManagerCustom", "#hoEmptyShiftWarn", "#btnHdrBack", "#gateFormBox", "#cloudTabSetup", "#cloudTabGuide",
    "#cloudSetupLockShield", "#cloudSetupUnlockedBar", "#clearTabDayPanel", "#cloudLegacyEmailBox", "#btnCloudTabGuide",
    "#btnMonthSearchClear", "#rrNewStaffSlotWrap"
  ].forEach(s => px.setDisp(s, "none"));

  [
    "#cloudProfileDropZone", "#cloudLoginFormBox", "#clearStaffDayWrap", "#reportPasteWrap",
    "#cloudActionSessionWrap", "#gateCheckingBox", "#cloudSetupFieldsWrap", "#cloudTabConn", "#pwDailyNote"
  ].forEach(s => px.setDisp(s, "block"));

  ["#clearTabStaffPanel", "#btnManualImportReport", "#btnStaffIdentityCancel", "#btnApplyBccsCcq", "#btnCloudTabConn", "#btnCloudTabSetup"]
    .forEach(s => px.setDisp(s, ""));
  px.setDisp("#btnLockNow", (px.snap && px.snap.auth && px.snap.auth.hash) ? "inline-flex" : "none");
}

/** @param {HniPortableCloneCtx} px */
export function resetPortableCloneTextsAndInputs(px) {
  /** @type {Record<string, string>} */
  const txtMap = {
    "#lockIcon": "🔒", "#unlockBtn": "Mở khóa", "#btnFeatureMenu": "🛠️ Tính năng ▾",
    "#cloudRoleSummaryHint": "ℹ️ Đăng nhập để xem quyền của tài khoản.", "#btnCloudSync": "☁️ Cloud",
    "#idbStorageBadge": "💾 Bộ nhớ cục bộ: IndexedDB",
    "#lblConflictCount": "0", "#msCntAll": "0", "#msCntCard": "0", "#msCntCkDv": "0", "#msCntVal": "0", "#msCntNote": "0",
    "#btnConfirmClearData": "🗑️ Xác nhận xóa", "#depFormHeading": "➕ Thêm người nộp tiền mới:",
    "#btnDepSave": "💾 Lưu người nộp & Chọn dùng ngay", "#modalTitle": "Nạp dữ liệu báo cáo",
    "#reportDropIcon": "📂",
    "#reportDropTitle": "Kéo thả file Excel (.xlsx, .xls, .csv) vào đây",
    "#reportDropSub": "Hoặc bấm trực tiếp vào khung này để chọn file từ máy tính",
    "#btnConfirmExtraStaff": "✓ Xác nhận gán & thay tên trong ngày này",
    "#managerReconcileTitle": "⚖️ Đối soát số liệu báo cáo quản lý vs. nhân viên",
    "#btnApplyManagerReconcile": "✓ Áp dụng các cột đã chọn",
    "#cloudActionPwTitle": "🔒 Xác nhận mật khẩu Nhân sự", "#pwModalTitle": "Quản lý mật khẩu mở file",
    "#lblPwManageTitle": "Đổi mật khẩu mở file", "#pwNewLabel": "Mật khẩu mới (tối thiểu 6 ký tự):",
    "#staffPwModalTitle": "Quản lý mật khẩu Nhân sự", "#lockTitle": "Welcome",
    "#lockSub": "Nhập mật khẩu để mở bảng chốt tiền Siêu thị HNI23.", "#staffErpModalTitle": "👤 Xác nhận Mã nhân viên",
    "#btnStaffIdentitySubmit": "✓ Xác nhận mã nhân viên", "#cardDetailTitle": "Chi tiết các khoản thanh toán",
    "#ckDvDetailTitle": "🏦 Chi tiết Báo cáo Chuyển khoản dịch vụ (Ghi có)",
    "#bccsCcqModalTitle": '📡 Phát hiện "Chuyển chủ quyền không cấp SIM" (BCCS2 → DV 098)',
    "#dayLogTitle": "🕒 Nhật ký thao tác trong ngày", "#hd098ModalTitle": "📄 Hóa đơn 098",
    "#hd098DropTitle": "Kéo thả file báo cáo BCCS2 (.xlsx) vào đây",
    "#staffSlipModalTitle": "🖨️ Phiếu chốt tiền & bàn giao ca cá nhân",
    "#monthSearchTitle": "🔍 Tìm kiếm giao dịch toàn tháng (31 ngày)",
    "#staffPopupTitle": "👥 Nhân sự", "#summaryPopupTitle": "📊 TỔNG THÁNG", "#monthSettingsTitle": "⚙️ Cài đặt đầu tháng",
    "#lblMgrSessionTitle": "👑 Toàn quyền Quản lý (Đang mở)",
    "#btnHoModeCa1": "☀️ Ca 1 (15:00)", "#btnHoModeCa2": "🌙 Ca 2 (22:00)", "#btnHoModeAll": "📋 Cuối ngày (Cả 2 ca)",
    "#lblHoTimeInput": "Giờ bàn giao:",
    "#btnExportHandoverExcel": "📥 Xuất file Excel Biên bản (.xls)",
    "#btnPrintHandoverSheet": "🖨️ In Biên Bản Bàn Giao Ca",
    "#lblDdInstallSub": "Mở như ứng dụng riêng, có biểu tượng trên màn hình • dùng chung dữ liệu Cloud với web",
    "#btnCloudSignIn": "🔑 Đăng nhập & Bật đồng bộ Real-time",
    "#cloudProfileDzTitle": "⚡ Kéo thả hoặc bấm chọn File Cấu Hình Cloud (.json / .txt)",
    "#cloudProfileDzSub": "Tự động nhận diện mã Firebase + Email + Mật khẩu & đăng nhập đồng bộ ngay trong 1 chạm",
    "#gateCloudSub": "Kho dữ liệu [HNI23] được bảo vệ bởi Firebase Cloud. Nhập Tên đăng nhập (hoặc Email) & Mật khẩu được cấp để mở bảng chốt tiền.",
    "#gateLockIcon": "🔐", "#gateCloudBtn": "🔑 Đăng nhập hệ thống",
    "#cloudModalStatusCard": "⚪ Chưa đăng nhập Firebase Cloud.",
    "#monthBackupBannerBtn": "⬇ Tải sao lưu"
  };
  Object.keys(txtMap).forEach(s => { const el = px.q(s); if (el) el.textContent = txtMap[s]; });

  /** @type {Record<string, string>} */
  const htmlMap = {
    "#uploadStaffFileOnlyNote": "🛡️ <strong>Nhân viên quầy:</strong> chỉ nạp file báo cáo Excel, không sửa tay nội dung file.",
    "#lblReplaceNameDayOnly": "Đổi tên cột NV <strong>chỉ riêng ngày này</strong>",
    "#cloudSetupSummary": "<b>Trạng thái</b><span>⚪ Chưa đăng nhập</span>",
    "#pwDailyNote": "Mật khẩu = ngày + tháng hôm nay theo giờ Việt Nam. VD ngày 30/11 là <b>3011</b>, ngày 01/12 là <b>0112</b>. Tự đổi lúc 0h mỗi ngày."
  };
  Object.keys(htmlMap).forEach(s => { const el = px.q(s); if (el) setHtml(el, htmlMap[s]); });

  /** @type {Record<string, string>} */
  const valMap = {
    "#depInpPlace": "Cục trưởng Cục cảnh sát QLHC về TTXH", "#depInpIssuedBy": "Bộ Công An",
    "#depInpAddr": DEFAULT_HNI23_FULL_ADDR, "#hoTimeInput": "15:00", "#hoEndNoteInput": "Cuối ca bàn giao",
    "#monthSearchFromDay": "1", "#monthSearchToDay": "31", "#cloudStoreIdInput": "HNI23"
  };
  Object.keys(valMap).forEach(s => px.setVal(s, valMap[s]));

  /** @type {Record<string, string>} */
  const selMap = {
    "#clearStaffScopeSel": "day", "#pwIdleSelect": "0", "#ssShiftSel": "", "#ssManagerSel": "",
    "#hoManagerSelect": "Lê Ngọc Toán", "#rrNewRole": "staff", "#rrNewStaffSlot": "*", "#rrRoleSelect": "manager"
  };
  Object.keys(selMap).forEach(s => px.setSel(s, selMap[s]));

  /** @type {Record<string, boolean>} */
  const chkMap = {
    "#gateSharedMachineChk": false, "#cloudSharedMachineChk": false, "#chkSaveExtraToConfig": false,
    "#chkRememberManagerSession": false, "#chkMonthSearchExactAmt": false, "#chkAutoImportOnFile": true,
    "#chkReplaceNameDayOnly": true, "#pwDailyChk": true, "#chkIncludeEndShift": true, "#chkAutoFillManager": true
  };
  Object.keys(chkMap).forEach(s => px.setChk(s, chkMap[s]));

  /** @type {Record<string, boolean>} */
  const disMap = {
    "#chkAutoImportOnFile": false, "#chkSaveExtraToConfig": false, "#btnConfirmClearData": false,
    "#btnReuploadCkDv": false, "#btnApplyBccsCcq": false, "#gateCloudBtn": false, "#btnHd098Download": true,
    "#btnApplyManagerReconcile": false, "#btnCloudSignIn": false
  };
  Object.keys(disMap).forEach(s => px.setDis(s, disMap[s]));

  ["gateCloudPassword", "unlockPwInput", "cloudLoginPassword", "staffUnlockInput", "cloudActionPwInput", "staffErpCodeInput", "pwOldInput", "pwNewInput", "pwConfirmInput", "staffPwOldInput", "staffPwNewInput", "staffPwConfirmInput", "resetMonthPwInput"]
    .forEach(id => { const el = px.q(`#${id}`); if (el) el.setAttribute("type", "password"); });
  px.clone.querySelectorAll('input[type="password"]').forEach((el) => { el.value = ""; el.setAttribute("value", ""); });
  px.clone.querySelectorAll('img[data-vs-logo="1"]').forEach((el) => el.setAttribute("src", ""));
  px.clone.querySelectorAll(".pw-eye-btn").forEach((el) => { el.textContent = "👁"; });
}
