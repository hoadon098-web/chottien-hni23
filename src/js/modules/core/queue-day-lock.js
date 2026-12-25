// V27.0: xếp ngày vào hàng chờ khóa, gửi ngay số còn lại lên Cloud và báo cho Quản lý biết đang chờ gì.
import { getMonthKey } from "./01-core-dialogs-state.js";
import { setPendingDayLock } from "./pending-day-locks.js";
import { emitSignal } from "./signals.js";
import { showQuickToast } from "./ui-toast.js";
import { cloudConnected } from "../state/cloud-sync.js";

/** @param {number} dayNum @param {HniDayLockOpts} opts */
export function queueDayLock(dayNum, opts) {
  setPendingDayLock(getMonthKey(), dayNum, opts);
  emitSignal("cloudPushSoon");
  emitSignal("dayLockQueued");
  showQuickToast((cloudConnected && navigator.onLine !== false)
    ? `⏳ Ngày ${dayNum}: đang gửi hết số lên Cloud, xong sẽ tự khóa sổ`
    : `⏳ Ngày ${dayNum}: máy đang mất mạng. Có mạng lại, app gửi hết số rồi tự khóa sổ`);
}
