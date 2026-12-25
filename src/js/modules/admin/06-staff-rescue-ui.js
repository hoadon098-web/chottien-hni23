// @chunk admin
// V25.2: nhân viên đăng nhập lại sau khi bị đăng xuất từ xa: đưa số chưa gửi trở lại bảng, hoặc gửi cho Quản lý nếu không ghi được nữa.
import { saveDB } from "../core/01-save-db.js";
import { swallow } from "../core/diag.js";
import { isRealStaffAccount } from "../core/session-role.js";
import { emitSignal } from "../core/signals.js";
import { addStaffPendingSlot, clearStaffPendingSlots } from "../core/staff-pending.js";
import { readStaffRescueItems, staffRescueItemsFor, staffSlotOwnedText, writeStaffRescueItems } from "../core/staff-rescue.js";
import { uiAlert, uiConfirm } from "../core/ui-dialogs.js";
import { showQuickToast } from "../core/ui-toast.js";
import { DENOMS } from "../pure/app-constants.js";
import { fmt } from "../pure/format-vn.js";
import { applyStaffSlotOverlayToDay, buildDayWithSingleSlotSlice } from "../pure/sync-slot-projection.js";
import { db } from "../state/core.js";
import { cloudStaffPinnedSlot, cloudUser } from "../state/session.js";
import { sendLateSubmitToCloud } from "./04-send-late-submit-to-cloud.js";

/** @param {HniStaffRescueItem} it */
const dayLabel = (it) => `Ngày ${it.dk}/${it.mk.slice(5)} • STT ${it.slot + 1}`;

/** @param {HniStaffRescueItem} it */
function describe(it) {
  const d = buildDayWithSingleSlotSlice(it.slot, JSON.parse(it.payload));
  const nop = d.staffDenoms[it.slot].reduce((/** @type {number} */ a, /** @type {number} */ c, /** @type {number} */ k) => a + c * DENOMS[k], 0);
  const vals = Object.keys(d.vals).reduce((a, k) => a + (Number(d.vals[k][it.slot]) || 0), 0);
  return `${dayLabel(it)}: các ô tiền ${fmt(vals)}đ, tiền mặt kê ${fmt(nop)}đ`;
}

/** @param {HniStaffRescueItem[]} done */
function forget(done) {
  const sig = (/** @type {HniStaffRescueItem} */ x) => [x.owner, x.mk, x.dk, x.slot, x.at].join("|");
  const gone = new Set(done.map(sig));
  writeStaffRescueItems(readStaffRescueItems().filter(x => !gone.has(sig(x))));
}

/** Gửi Quản lý; chỉ bỏ bản cất trên máy khi Cloud đã nhận (V25.5: trước đây bỏ ngay, mạng lỗi là mất số). @param {HniStaffRescueItem[]} items */
async function sendToManager(items) {
  const sent = await Promise.all(items.map(it => {
    clearStaffPendingSlots(it.mk, it.dk, [it.slot]);
    return sendLateSubmitToCloud(it.mk, it.dk, JSON.stringify(buildDayWithSingleSlotSlice(it.slot, JSON.parse(it.payload))), "NV nhập trước khi bị đăng xuất / đổi cột, máy chưa kịp gửi", [it.slot]);
  }));
  const done = items.filter((_, i) => sent[i]), left = items.filter((_, i) => !sent[i]);
  forget(done);
  if (done.length) uiAlert(`📨 Số bạn nhập trước khi bị đăng xuất / đổi cột không ghi vào bảng được nữa, app đã gửi cho Quản lý xem:\n${done.map(x => "• " + describe(x)).join("\n")}\n\nHãy báo Quản lý kiểm tra mục "Số gửi sau khóa sổ".`);
  if (left.length) uiAlert(`⚠️ CHƯA gửi được cho Quản lý (mạng lỗi), số vẫn được giữ trên máy này:\n${left.map(x => "• " + describe(x)).join("\n")}\n\nKhi có mạng, tải lại trang để app gửi lại.`);
}

export async function offerStaffRescue() {
  if (!isRealStaffAccount() || !cloudUser) return 0;
  const uid = cloudUser.uid;
  /** @type {HniStaffRescueItem[]} */ const toTable = [];
  /** @type {HniStaffRescueItem[]} */ const toManager = [];
  /** @type {HniStaffRescueItem[]} */ const already = [];
  staffRescueItemsFor(cloudUser.email).forEach(it => {
    const day = db?.[it.mk]?.days?.[it.dk];
    const mine = staffSlotOwnedText(buildDayWithSingleSlotSlice(it.slot, JSON.parse(it.payload)), it.slot);
    if (day && staffSlotOwnedText(day, it.slot) === mine) already.push(it);
    else if (day && !day.locked && (cloudStaffPinnedSlot === "*" || cloudStaffPinnedSlot === it.slot)) toTable.push(it);
    else toManager.push(it);
  });
  if (already.length) forget(already);
  const sending = toManager.length ? sendToManager(toManager) : null; // mạng chậm thì chạy nền, không giữ hộp hỏi bên dưới
  if (!toTable.length) { await sending; return toManager.length; }
  const changed = toTable.some(it => staffSlotOwnedText(db[it.mk].days[it.dk], it.slot) !== it.base);
  const ok = await uiConfirm(`💾 Máy này còn giữ số bạn nhập nhưng CHƯA gửi được trước khi bị đăng xuất:\n${toTable.map(x => "• " + describe(x)).join("\n")}${changed ? "\n\n⚠️ Trên Cloud, cột này đã có số khác. Đưa lại thì số trên bảng được thay bằng số ở trên." : ""}\n\nĐưa các số này trở lại bảng?`,
    { okLabel: "Đưa lại vào bảng", cancelLabel: "Không dùng nữa", noEscape: true });
  if (!cloudUser || cloudUser.uid !== uid) return 0;
  if (ok) {
    const missed = toTable.filter(it => !putBack(it));
    if (missed.length) uiAlert(`⚠️ Ngày đã khóa sổ, chưa đưa lại được:\n${missed.map(x => "• " + describe(x)).join("\n")}\n\nNhờ Quản lý mở khóa rồi đăng nhập lại.`);
    else showQuickToast("✅ Đã đưa số chưa gửi trở lại bảng, đang gửi lên Cloud");
    forget(toTable.filter(it => !missed.includes(it)));
    try { emitSignal("renderTabs"); emitSignal("render"); } catch (e) { swallow(e, "staff-rescue:render"); }
  } else forget(toTable);
  return toTable.length;
}

/** @param {HniStaffRescueItem} it */
function putBack(it) {
  const m = db?.[it.mk];
  const cur = m && m.days && m.days[it.dk];
  if (!cur || cur.locked) return false;
  const keepMerged = { ...(cur.slotMergedAt || {}) };
  const res = applyStaffSlotOverlayToDay(cur, it.slot, { payload: it.payload, updatedAt: Math.max(Date.now(), (Number(keepMerged[String(it.slot)]) || 0) + 1) });
  if (!res.applied) return false;
  res.day.slotMergedAt = keepMerged; // số này chưa có trên Cloud nên không được ghi mốc "đã gộp"
  m.days[it.dk] = res.day;
  addStaffPendingSlot(it.mk, it.dk, it.slot);
  saveDB(`${it.mk}/day/${it.dk}`);
  return true;
}
