// Kho trạng thái của nhóm session/ (tài khoản đang đăng nhập, vai trò, phiên nhân viên / Quản lý, xem thử / làm thay NV).
// Mỗi biến chỉ đổi được qua hàm set... đi kèm (module khác không gán được biến export).
// Module khác import để đọc; muốn đổi thì gọi hàm set... tương ứng (gán thẳng biến import là lỗi của ngôn ngữ).

// Quyền thật do Firebase cấp theo UID tại nút stores/<Mã kho>/roles/<UID> = "manager" | "staff"
// (chỉ chủ dự án sửa được trên Firebase Console, Rules chặn mọi tài khoản tự ghi). Danh sách Email Quản lý cũ chỉ còn là dự phòng
// cho dự án chưa nâng cấp Rules V5.3 — và KHI ĐÓ một tài khoản lạ cũng không bao giờ được coi là Quản lý.
/** @type {string | null} */
export let cloudServerRole = null; // "region" (V7.5 Admin) | "manager" | "staff" | null (chưa được cấp quyền)
/**
 * @param {typeof cloudServerRole} v
 */
export function setCloudServerRole(v) { return (cloudServerRole = v); }

export let cloudServerRoleChecked = false;
/**
 * @param {typeof cloudServerRoleChecked} v
 */
export function setCloudServerRoleChecked(v) { return (cloudServerRoleChecked = v); }

/** @type {any} */
export let cloudStaffPinnedSlot = null; // null = chưa gắn, "*" = mọi cột (máy chung), 0..8 = gắn cố định 1 cột NV
/**
 * @param {typeof cloudStaffPinnedSlot} v
 */
export function setCloudStaffPinnedSlot(v) { return (cloudStaffPinnedSlot = v); }

export let cloudStaffPinnedSlotKnown = false; // đã đọc được staffSlots (phân biệt "chưa gắn cột" với "đọc lỗi mạng")
/**
 * @param {typeof cloudStaffPinnedSlotKnown} v
 */
export function setCloudStaffPinnedSlotKnown(v) { return (cloudStaffPinnedSlotKnown = v); }

export let cloudAccountLocked = false; // Admin tạm khóa (quyền dạng "off:...")
/**
 * @param {typeof cloudAccountLocked} v
 */
export function setCloudAccountLocked(v) { return (cloudAccountLocked = v); }

export let cloudRoleFetchFailed = false;
/**
 * @param {typeof cloudRoleFetchFailed} v
 */
export function setCloudRoleFetchFailed(v) { return (cloudRoleFetchFailed = v); }

/** @type {FbReference | null} */
export let acctWatchRoleRef = null;
/**
 * @param {typeof acctWatchRoleRef} v
 */
export function setAcctWatchRoleRef(v) { return (acctWatchRoleRef = v); }

/** @type {FbReference | null} */
export let acctWatchKickRef = null;
/**
 * @param {typeof acctWatchKickRef} v
 */
export function setAcctWatchKickRef(v) { return (acctWatchKickRef = v); }

/** @type {FbReference | null} */
export let acctWatchSlotRef = null;
/**
 * @param {typeof acctWatchSlotRef} v
 */
export function setAcctWatchSlotRef(v) { return (acctWatchSlotRef = v); }

export let acctLoginTimeMs = 0;
/**
 * @param {typeof acctLoginTimeMs} v
 */
export function setAcctLoginTimeMs(v) { return (acctLoginTimeMs = v); }

/** @type {string | null} */
export let acctWatchBaselineRole = null;
/**
 * @param {typeof acctWatchBaselineRole} v
 */
export function setAcctWatchBaselineRole(v) { return (acctWatchBaselineRole = v); }

export let acctWatchRoleFailed = false;
/**
 * @param {typeof acctWatchRoleFailed} v
 */
export function setAcctWatchRoleFailed(v) { return (acctWatchRoleFailed = v); }

export let retryRoleFetchInFlight = false;
/**
 * @param {typeof retryRoleFetchInFlight} v
 */
export function setRetryRoleFetchInFlight(v) { return (retryRoleFetchInFlight = v); }

export let managerPreviewStaffMode = false;
/**
 * @param {typeof managerPreviewStaffMode} v
 */
export function setManagerPreviewStaffMode(v) { return (managerPreviewStaffMode = v); }

/** @type {string | null} */
export let previewSavedRealDbJson = null;
/**
 * @param {typeof previewSavedRealDbJson} v
 */
export function setPreviewSavedRealDbJson(v) { return (previewSavedRealDbJson = v); }

/** @type {HniUndoEntry[] | null} */
export let previewSavedUndoStack = null;
/**
 * @param {typeof previewSavedUndoStack} v
 */
export function setPreviewSavedUndoStack(v) { return (previewSavedUndoStack = v); }

/** @type {HniUndoEntry[] | null} */
export let previewSavedRedoStack = null;
/**
 * @param {typeof previewSavedRedoStack} v
 */
export function setPreviewSavedRedoStack(v) { return (previewSavedRedoStack = v); }

/** @type {any} */
export let previewSavedNav = null;
/**
 * @param {typeof previewSavedNav} v
 */
export function setPreviewSavedNav(v) { return (previewSavedNav = v); }

export let previewDeferredCloudPull = false;
/**
 * @param {typeof previewDeferredCloudPull} v
 */
export function setPreviewDeferredCloudPull(v) { return (previewDeferredCloudPull = v); }

export let managerActAsStaffSlot = -1;
/**
 * @param {typeof managerActAsStaffSlot} v
 */
export function setManagerActAsStaffSlot(v) { return (managerActAsStaffSlot = v); }

// Dòng số liệu nạp từ báo cáo LUÔN KHÓA mặc định. QL bấm [Dòng BC] mới mở sửa —
// chỉ mở cho đúng ngày đang xem, trong phiên này (đổi ngày / tải lại trang là tự khóa lại).
export let reportUnlockTagMem = ""; // chỉ trong bộ nhớ – tải lại trang là tự khóa
/**
 * @param {typeof reportUnlockTagMem} v
 */
export function setReportUnlockTagMem(v) { return (reportUnlockTagMem = v); }

export let managerSessionUntil = 0;
/**
 * @param {typeof managerSessionUntil} v
 */
export function setManagerSessionUntil(v) { return (managerSessionUntil = v); }

/** @type {number | null} */
export let managerSessionTick = null;
/**
 * @param {typeof managerSessionTick} v
 */
export function setManagerSessionTick(v) { return (managerSessionTick = v); }

export let monthSettingsUnlocked = false;
/**
 * @param {typeof monthSettingsUnlocked} v
 */
export function setMonthSettingsUnlocked(v) { return (monthSettingsUnlocked = v); }

// Phiên NV tự nhập (mã ERP, lần thao tác cuối, khóa tạm khi nhập sai) — đối tượng dùng chung, sửa thuộc tính trực tiếp.
export let staffSelfEditCtx = {
  erpCode: "",
  lastActivity: 0,
  lastTouch: 0,
  endNote: "",
  mandatoryOpen: false,
  fails: 0,
  lockUntil: 0
};
/**
 * @param {typeof staffSelfEditCtx} v
 */
export function setStaffSelfEditCtx(v) { return (staffSelfEditCtx = v); }

// Mật khẩu tạm/cũ vừa dùng để đăng nhập trong phiên hiện tại (CHỈ giữ trong RAM để xóa khóa p_ cũ khi bắt đổi MK).
export let sessionLoginPwForAlias = "";
/**
 * @param {string} v
 */
export function setSessionLoginPwForAlias(v) { return (sessionLoginPwForAlias = String(v || "")); }

/** @type {FbUser | null} */
export let cloudUser = null;

/**
 * @param {typeof cloudUser} v
 */
export function setCloudUser(v) { return (cloudUser = v); }

/** V23.5: tài khoản Cloud đang dùng — gọi khi đã chắc có kết nối; chưa có thì ném lỗi rõ nghĩa (nơi gọi bắt lỗi như mất mạng). @returns {FbUser} */
export function needUser() {
  if (!cloudUser) throw new Error("Chưa kết nối Cloud (cloudUser)");
  return cloudUser;
}

export let cloudManualSignInInProgress = false;

/**
 * @param {typeof cloudManualSignInInProgress} v
 */
export function setCloudManualSignInInProgress(v) { return (cloudManualSignInInProgress = v); }

export let isCloudGateUnlocking = false;

/**
 * @param {typeof isCloudGateUnlocking} v
 */
export function setIsCloudGateUnlocking(v) { return (isCloudGateUnlocking = v); }

export let appRenderedOnce = false;

/**
 * @param {typeof appRenderedOnce} v
 */
export function setAppRenderedOnce(v) { return (appRenderedOnce = v); }

/** @type {number | null} */
export let cloudGateUnlockTimer = null;

/**
 * @param {typeof cloudGateUnlockTimer} v
 */
export function setCloudGateUnlockTimer(v) { return (cloudGateUnlockTimer = v); }

export let cloudAuthAttemptSeq = 0;

/**
 * @param {typeof cloudAuthAttemptSeq} v
 */
export function setCloudAuthAttemptSeq(v) { return (cloudAuthAttemptSeq = v); }

// V5.3+: Rules KHÔNG cho đọc cả nút stores/<Mã kho> một lần -> đọc riêng từng nhánh theo quyền.
// Nhân viên CHỈ đọc metaStaff / dayPublic / dayShared (+ daySlots/$mySlot sau khi xác thực Mã NV), KHÔNG tải được doanh thu đồng nghiệp!
export let cloudReadDenied = false;

/**
 * @param {typeof cloudReadDenied} v
 */
export function setCloudReadDenied(v) { return (cloudReadDenied = v); }

// Đã nhắc "tài khoản chưa có vai trò" trong phiên đăng nhập này chưa (V18.4: thay window.__hni23NoRoleWarned).
export let noRoleWarned = false;

/**
 * @param {boolean} v
 */
export function setNoRoleWarned(v) { return (noRoleWarned = !!v); }
