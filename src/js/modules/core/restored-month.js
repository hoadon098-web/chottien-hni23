// V24.4: sau khi khôi phục dữ liệu, chuyển sang tháng có số liệu nếu tháng đang xem trống.
import { getMonthKey } from "./01-core-dialogs-state.js";
import { currentMonth, currentYear, db, setCurrentMonth, setCurrentYear } from "../state/core.js";

export function autoSwitchToRestoredMonthIfNeeded() {
  const keys = Object.keys(db || {}).filter(k => /^\d{4}-\d{2}$/.test(k)).sort();
  if (!keys.length) return;
  const curMk = getMonthKey();
  if (!db[curMk]) {
    const latestMk = keys[keys.length - 1];
    const parts = latestMk.split("-");
    setCurrentYear(Number(parts[0]) || currentYear);
    setCurrentMonth(Number(parts[1]) || currentMonth);
    const selM = document.getElementById("selMonth");
    const inpY = document.getElementById("inpYear");
    if (selM) selM.value = String(currentMonth);
    if (inpY) inpY.value = currentYear;
  }
}
