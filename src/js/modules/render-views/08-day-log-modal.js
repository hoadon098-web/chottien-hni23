// V24.3: hộp xem nhật ký thao tác của một ngày.
import { ensureMonth } from "../core/02-month-day-calc.js";
import { mustEl } from "../core/dom.js";
import { blockIfStaffCloudAccount } from "../core/manager-guard.js";
import { setHtml } from "../core/safe-html.js";
import { escXml } from "../core/ui-toast.js";
import { currentMonth, currentYear } from "../state/core.js";

/** @param {number} dayNum */
export function openDayLogModal(dayNum) {
  if (blockIfStaffCloudAccount("Xem nhật ký thao tác ngày")) return;
  const m = ensureMonth();
  const d = m.days[dayNum];
  const logs = (d && Array.isArray(d.dayLog)) ? [...d.dayLog].reverse() : [];
  const ttl = document.getElementById("dayLogTitle");
  if (ttl) ttl.textContent = `🕒 NHẬT KÝ THAO TÁC — NGÀY ${String(dayNum).padStart(2, "0")}/${String(currentMonth).padStart(2, "0")}/${currentYear}`;
  const box = document.getElementById("dayLogContent");
  if (box) {
    if (!logs.length) {
      setHtml(box, `<div class="u-p-20px_ta-center_c-muted">Chưa ghi nhận thao tác đặc biệt nào trong ngày này.</div>`);
    } else {
      setHtml(box, logs.map(item => `
        <div class="daylog-item">
          <span class="daylog-time">${escXml(item.time || "")}</span>
          <span class="daylog-who">[${escXml(item.who || "Máy quầy")}]</span>
          <span class="u-c-0f172a_fw-500">${escXml(item.msg || "")}</span>
        </div>
      `).join(""));
    }
  }
  mustEl("dayLogModal").classList.add("open");
}

export function closeDayLogModal() {
  mustEl("dayLogModal").classList.remove("open");
}
