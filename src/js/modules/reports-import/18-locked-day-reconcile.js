// @chunk reports
// V28.2: đối soát ngày ĐÃ KHÓA SỔ (chỉ Quản lý). So file mới tải với số đã chốt; ngày vẫn khóa trong lúc so.
// Quản lý duyệt lấy số mới thì app mở khóa, ghi số, gửi xong Cloud là khóa lại (hàng chờ khóa, core/pending-day-locks.js).
import { emitSignal } from "../core/signals.js";
import { getCloudNowMs } from "../core/cloud-clock.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth, isDayLocked } from "../core/02-month-day-calc.js";
import { addDayActivityLog } from "../core/activity-log.js";
import { auditLog } from "../core/audit-log.js";
import { isLockedDayAdminOnly, isPastDayCutoff } from "../core/locked-day-rules.js";
import { blockIfStaffCloudAccount, hasFullManagerPrivilege } from "../core/manager-guard.js";
import { setPendingDayLock } from "../core/pending-day-locks.js";
import { ckItemTxKey } from "../core/report-queries.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { clampMoneyInt } from "../pure/data-sanitize.js";
import { fmt, fmtSigned } from "../pure/format-vn.js";
import { currentMonth, currentYear } from "../state/core.js";
import { lockedReconcile, setLockedReconcile, setSmartUploadTargetDay } from "../state/reports-import.js";

/** Đang đối soát đúng ngày này sau khóa sổ? @param {number} day */
export function isLockedReconcile(day) {
  return !!(lockedReconcile && lockedReconcile.day === day && lockedReconcile.mk === getMonthKey());
}
/** Ngày khóa thì không nạp báo cáo, trừ lúc Quản lý đang đối soát chính ngày đó. @param {number} day */
export function isImportLocked(day) { return isDayLocked(day) && !isLockedReconcile(day); }

/** Vì sao chưa đối soát được ngày đã khóa; "" là được. @param {number} day */
function lockedReconcileBlock(day) {
  if (!hasFullManagerPrivilege()) return "🔒 Chỉ Quản lý mới đối soát được ngày đã khóa sổ. Hãy đăng nhập tài khoản Quản lý.";
  if (isLockedDayAdminOnly(day)) return `🔒 Ngày ${day}/${currentMonth} đã khóa sổ hơn 3 ngày.\nChỉ tài khoản ADMIN mới đối soát được ngày cũ (chống sửa số liệu đã chốt).`;
  return "";
}

/** Nút [⚖️ Đối soát] trên thanh ngày. @param {number} dayNum */
export function startLockedReconcile(dayNum) {
  if (blockIfStaffCloudAccount("Đối soát ngày đã khóa sổ")) return;
  const why = lockedReconcileBlock(dayNum);
  if (why) { uiAlert(why); return; }
  setSmartUploadTargetDay(dayNum);
  const inp = document.getElementById("smartMultiFileInput");
  if (inp) { inp.value = ""; inp.click(); }
}

/** Bắt đầu một lượt đối soát (đã chọn file). Trả về false khi không được phép. @param {number} day */
export function beginLockedReconcile(day) {
  if (blockIfStaffCloudAccount("Đối soát ngày đã khóa sổ")) return false;
  const why = lockedReconcileBlock(day);
  if (why) { uiAlert(why); return false; }
  setLockedReconcile({ mk: getMonthKey(), day, opened: false, note: null });
  return true;
}
/** Xong lượt đối soát: nếu đã mở khóa để ghi số thì gửi Cloud rồi khóa lại. */
export function finishLockedReconcile() {
  const opened = !!lockedReconcile?.opened;
  setLockedReconcile(null);
  if (!opened) return;
  emitSignal("cloudPushSoon");
  emitSignal("dayLockQueued");
}

/** Kết quả của file đang xử lý, để ghi vào bảng tổng kết. @param {string} status @param {string} text @param {string[]} [lines] */
export function setLockedReconcileNote(status, text, lines) {
  if (lockedReconcile) lockedReconcile.note = { status, text, msgs: lines && lines.length ? [lines.join("\n")] : [] };
}
export function takeLockedReconcileNote() {
  const n = lockedReconcile ? lockedReconcile.note : null;
  if (lockedReconcile) lockedReconcile.note = null;
  return n;
}

/** Mở khóa để ghi số vừa duyệt; đặt sẵn lệnh khóa lại nên tắt app giữa chừng vẫn khóa. @param {number} day */
export function openLockedDayToWrite(day) {
  if (!lockedReconcile || !isLockedReconcile(day)) return;
  const d = ensureMonth().days[day];
  if (!d || !d.locked) return;
  const mk = getMonthKey();
  d.locked = false;
  if (!(Number(d.autoLocked) > 0) && isPastDayCutoff(mk, day)) d.autoLocked = getCloudNowMs();
  setPendingDayLock(mk, day, { skipPreLockGuard: true, sendEodOverride: false });
  lockedReconcile.opened = true;
}
/** Ghi nhật ký số cũ và số mới. @param {number} day @param {string[]} lines */
export function logLockedReconcile(day, lines) {
  const txt = lines.join("; ");
  addDayActivityLog(day, `⚖️ Đối soát sau khóa sổ, lấy số mới: ${txt}`);
  auditLog("Đối soát sau khóa sổ", `Ngày ${day}/${currentMonth}/${currentYear}: ${txt}`);
}

/** Một dòng chi tiết lệch của 1 NV. @param {HniReconcileRow} r */
export function reconcileRowText(r) {
  return `${r.dispName}: ${r.subDiffs && r.subDiffs.length ? r.subDiffs.join(", ") : `${fmt(r.curTotal)} → ${fmt(r.incTotal)} (${fmtSigned(r.diff)})`}`;
}

/**
 * Sao kê CK DV mới so với bản đã lưu của ngày đã khóa. Trả về true khi Quản lý duyệt lấy thêm giao dịch mới.
 * @param {number} day @param {HniCkDvReport | null} oldRep @param {HniBankTxn[]} items
 */
export async function reviewLockedCkDv(day, oldRep, items) {
  if (oldRep && oldRep.pruned) {
    setLockedReconcileNote("warn", "Tháng này đã nén chi tiết CK DV nên không đối soát được từng giao dịch");
    return false;
  }
  /** Giao dịch có trong a mà không có trong b (đếm cả dòng giống hệt nhau). @param {HniBankTxn[]} a @param {HniBankTxn[]} b */
  const minus = (a, b) => {
    /** @type {Map<string, number>} */
    const left = new Map();
    b.forEach(it => { const k = ckItemTxKey(it); left.set(k, (left.get(k) || 0) + 1); });
    return a.filter(it => { const k = ckItemTxKey(it), n = left.get(k) || 0; if (n > 0) left.set(k, n - 1); return n <= 0; });
  };
  const oldItems = oldRep && Array.isArray(oldRep.items) ? oldRep.items : [];
  const fresh = minus(items, [...oldItems, ...((oldRep && oldRep.excludedItems) || [])]);
  const gone = minus(oldItems, items);
  /** @param {HniBankTxn[]} arr */
  const sum = arr => arr.reduce((a, it) => a + clampMoneyInt(it.amount), 0);
  /** @param {HniBankTxn[]} arr */
  const list = arr => arr.slice(0, 12).map(it => `• ${fmt(clampMoneyInt(it.amount))}đ — ${String(it.desc || "").slice(0, 70)}`).concat(arr.length > 12 ? [`• … và ${arr.length - 12} giao dịch nữa`] : []);
  const goneLines = gone.length ? [`⚠️ ${gone.length} giao dịch đã lưu (${fmt(sum(gone))}đ) không có trong file mới:`, ...list(gone)] : [];
  if (!fresh.length) {
    if (gone.length) setLockedReconcileNote("warn", "Không có giao dịch mới, nhưng file thiếu giao dịch đã lưu", goneLines);
    else setLockedReconcileNote("ok", `Khớp, đủ ${items.length} giao dịch`);
    return false;
  }
  const head = `${fresh.length} giao dịch mới, thêm ${fmt(sum(fresh))}đ (tổng báo cáo ${fmt(sum(oldItems))}đ → ${fmt(sum(oldItems) + sum(fresh))}đ)`;
  const ok = await uiConfirm(`⚖️ Đối soát CK DV Ngày ${day}/${currentMonth} (đã khóa sổ)\n\n${head}:\n${[...list(fresh), ...goneLines].join("\n")}\n\nLấy thêm các giao dịch này vào Ngày ${day}?`,
    { okLabel: "Lấy số mới", cancelLabel: "Bỏ qua" });
  if (!isLockedReconcile(day)) return false;
  if (!ok) { setLockedReconcileNote("info", "Có lệch, đã bỏ qua và giữ số đã chốt", [head, ...list(fresh), ...goneLines]); return false; }
  openLockedDayToWrite(day);
  logLockedReconcile(day, [`CK DV ${head}`]);
  setLockedReconcileNote("ok", "Đã lấy số mới vào bảng", [head, "Các khoản mới chưa thuộc nhân viên nào. Cần gán thì mở khóa ngày rồi mở bảng CK DV.", ...goneLines]);
  return true;
}
