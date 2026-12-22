// V22.1: tách từ 04-late-submits-audit-backup.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: sendLateSubmitToCloud
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { lsSetStrict, swallow } from "../core/diag.js";
import { getCloudRole, isRealStaffAccount } from "../core/session-role.js";
import { getStaffWriterSlots } from "../core/staff-self-edit.js";
import { showQuickToast } from "../core/ui-toast.js";
import { LATE_SUBMIT_SENT_KEY } from "../pure/app-keys.js";
import { sha256Hex } from "../pure/password-hash.js";
import { extractStaffSlotSlice } from "../pure/sync-slot-projection.js";
import { cloudUser, fbDb } from "../state/cloud-sync.js";
import { lateSubmitSent } from "../state/undo-auth-admin.js";
import { lateSubmitContentKey, rememberLateSubmitSentSig } from "./04-late-submits-audit-backup.js";
import { firebaseSdk } from "../core/app-globals.js";

/**
 * @param {string} mk
 * @param {string | number} dk
 * @param {string} payloadStr
 * @param {string} reason
 */
export function sendLateSubmitToCloud(mk, dk, payloadStr, reason) {
  if (!fbDb || !cloudUser || !cloudUser.email || !firebaseSdk()) return;
  if (typeof isRealStaffAccount !== "function" || !isRealStaffAccount()) return;
  const writerSlots = (typeof getStaffWriterSlots === "function") ? getStaffWriterSlots(mk, dk) : [];
  if (!writerSlots.length) return;
  let sigBase = "";
  try {
    const pObj = JSON.parse(payloadStr);
    if (typeof extractStaffSlotSlice === "function") {
      sigBase = JSON.stringify(writerSlots.map((/** @type {string} */ s) => extractStaffSlotSlice(pObj, s)));
    } else {
      sigBase = String(payloadStr || "");
    }
  } catch {
    sigBase = String(payloadStr || "");
  }
  const sig = `${mk}/${dk}/${writerSlots.join(",")}/${sigBase.length}/${sha256Hex(sigBase).slice(0, 12)}`;
  if (lateSubmitSent.has(sig)) return;
  if (payloadStr.length > 480000) {
    // báo rõ thay vì bỏ qua im lặng (bản máy này vẫn nằm trong ⛑️ Sao lưu xung đột)
    try { showQuickToast(`⚠️ Ngày ${dk}: số bị từ chối quá lớn để gửi cho Quản lý — hãy báo Quản lý, bản trên máy đã cất vào ⛑️ Sao lưu xung đột`); } catch (e) { swallow(e, "04-late-submits-audit-backup:74"); }
    return;
  }
  rememberLateSubmitSentSig(sig);
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const slots = String(writerSlots.map((/** @type {string} */ x) => x + 1).join(","));
  const contentKey = lateSubmitContentKey(mk, dk, writerSlots, payloadStr);
  // Khóa cố định theo nội dung: gửi trùng (nhiều máy NV) chỉ thành 1 mục; QL đã xử lý thì Rules chặn gửi lại.
  const lateRef = contentKey ? fbDb.ref(`stores/${storeId}/lateSubmits/${contentKey}`) : fbDb.ref(`stores/${storeId}/lateSubmits`).push();
  lateRef.set({
    ts: firebaseSdk().database.ServerValue.TIMESTAMP, by: cloudUser.email, role: String(getCloudRole() || "").slice(0, 20),
    mk, dk: String(dk), slots: slots.slice(0, 30), reason: String(reason || "").slice(0, 200), payload: payloadStr
  }).catch(err => {
    // Mục đã có sẵn (máy khác gửi trước) hoặc QL đã đánh dấu xử lý -> Rules từ chối, bỏ qua êm.
    if (!/permission_denied/i.test(String(err && err.message ? err.message : err))) {
      console.warn("Không gửi được số bị từ chối:", err);
      // gửi lỗi (không phải bị Rules chặn) -> quên chữ ký để lần sau gửi lại được
      lateSubmitSent.delete(sig);
      try { lsSetStrict(LATE_SUBMIT_SENT_KEY, JSON.stringify(Array.from(lateSubmitSent))); } catch (e) { swallow(e, "04-late-submits-audit-backup:92"); }
    }
  });
}
