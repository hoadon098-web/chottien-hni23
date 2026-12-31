// V30.1: máy dùng chung còn giữ bảng rút gọn của nhân viên (đóng trình duyệt mà không đăng xuất), sau đó Quản lý đăng nhập.
// Bảng đó chỉ có cột của nhân viên, các cột khác là 0. Nếu đem gộp thì app tưởng Quản lý đã xóa số của mọi người:
// báo xung đột nhầm ở ngày đã khóa sổ, và có thể ghi 0 đè lên ngày chưa khóa. Nên bỏ bảng đó, lấy số Cloud làm gốc.
import { invalidatePerfCaches } from "../core/01-core-dialogs-state-p2.js";
import { getStoredCloudVerifiedEntry } from "../core/cloud-login-memo.js";
import { lsGet, lsRemove, readStaffPendingSlots, swallow } from "../core/diag.js";
import { stashUnsentStaffWork } from "../core/staff-rescue.js";
import { showQuickToast } from "../core/ui-toast.js";
import { LOCAL_STAFF_VIEW_KEY } from "../pure/app-keys.js";
import { displayLoginName } from "../pure/login-name.js";
import { restoreManagerParts } from "../pure/sync-lost-edits.js";
import { clearPersistedCloudBaseMap } from "../cloud-sync/03-persist-cloud-base-map.js";
import { clearCloudSyncMemory } from "../cloud-sync/05b-reset-on-signout.js";
import { cloudLastSyncedMap } from "../state/cloud-sync.js";
import { cloudPendingDirtyKeys, db, setDb } from "../state/core.js";
import { cloudServerRole, managerPreviewStaffMode } from "../state/session.js";
import { setRedoHistoryStack, setUndoHistoryStack } from "../state/undo.js";

/** Người đang đăng nhập là Quản lý mà số trên máy là bảng của nhân viên. @param {string} storeId */
export function hasStaffViewLeftOnMachine(storeId) {
  if (managerPreviewStaffMode || (cloudServerRole !== "manager" && cloudServerRole !== "region")) return false;
  if (lsGet(LOCAL_STAFF_VIEW_KEY)) return true;
  // Máy vừa lên V30.1 chưa có dấu: dựa vào vai trò của lần đăng nhập gần nhất. Còn số chờ gửi mà không rõ của ai thì không bỏ.
  return getStoredCloudVerifiedEntry(storeId)?.role === "staff" && !Object.keys(readStaffPendingSlots()).length;
}

/** Trả về true nếu vừa bỏ bảng của nhân viên. @param {string} storeId */
export function dropStaffViewLeftOnMachine(storeId) {
  if (!hasStaffViewLeftOnMachine(storeId)) return false;
  const ownerEmail = lsGet(LOCAL_STAFF_VIEW_KEY) || "";
  const kept = ownerEmail ? stashUnsentStaffWork({ ownerEmail }) : 0;
  setDb({});
  invalidatePerfCaches();
  clearCloudSyncMemory();
  clearPersistedCloudBaseMap();
  cloudPendingDirtyKeys.clear();
  setUndoHistoryStack([]);
  setRedoHistoryStack([]);
  lsRemove("hni23_staff_pending_slots_v1");
  lsRemove(LOCAL_STAFF_VIEW_KEY);
  if (kept) showQuickToast(`⚠️ ${displayLoginName(ownerEmail)} còn số của ${kept} ngày chưa gửi trên máy này. App đã giữ lại, nhờ người đó đăng nhập lại ở máy này để gửi.`);
  return true;
}

/**
 * V30.2: số trên máy Quản lý bị bản app cũ lưu thiếu (lưu đúng lúc chưa đọc được quyền): lấy lại phần thiếu theo mốc đồng bộ trước khi gộp,
 * nếu không app tưởng Quản lý vừa xóa ghi chú, Hóa đơn 098... và xóa luôn trên Cloud. Trả về số ngày đã sửa.
 */
export function restoreManagerPartsOnMachine() {
  if (managerPreviewStaffMode || (cloudServerRole !== "manager" && cloudServerRole !== "region")) return 0;
  let fixed = 0;
  for (const [key, baseStr] of Object.entries(cloudLastSyncedMap || {})) {
    const [mk, kind, dk] = key.split("/");
    const day = kind === "day" ? db?.[mk]?.days?.[dk] : null;
    if (!day || typeof baseStr !== "string") continue;
    try {
      const full = restoreManagerParts(JSON.parse(baseStr), day);
      if (!full) continue;
      full.undoSnapshot = day.undoSnapshot || null;
      db[mk].days[dk] = full;
      fixed++;
    } catch (e) { swallow(e, "08-drop-staff-view:restore"); }
  }
  if (fixed) invalidatePerfCaches();
  return fixed;
}
