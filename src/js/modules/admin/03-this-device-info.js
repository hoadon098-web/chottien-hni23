// V24.4: thông tin của chính máy này để báo lên Cloud: tên máy, bản app, số ngày chưa gửi (tách từ 03-device-presence.js).
import { isCloudSharedMachinePref } from "../core/this-device.js";
import { getMonthKey } from "../core/01-core-dialogs-state.js";
import { ensureMonth } from "../core/02-month-day-calc.js";
import { swallow } from "../core/diag.js";
import { getCloudRole, isManagerActingAsStaff } from "../core/session-role.js";
import { getActiveStaffSelfEditIdx } from "../core/staff-self-edit.js";
import { isHniRunningAsApp } from "../core/web-host.js";
import { getDayStaffName } from "../pure/day-staff.js";
import { currentTab, db } from "../state/core.js";
import { cloudStaffPinnedSlot, cloudUser, managerActAsStaffSlot } from "../state/session.js";


export function hniDeviceLabel() {
  const ua = navigator.userAgent || "";
  const kind = /iPad/i.test(ua) ? "iPad" : (/iPhone|iPod/i.test(ua) ? "iPhone" : (/Android/i.test(ua) ? "Android" : (/Windows/i.test(ua) ? "Máy tính Windows" : (/Mac/i.test(ua) ? "Máy Mac" : "Máy tính"))));
  return kind + (isHniRunningAsApp() ? " (app)" : "");
}

export function buildCurrentDevicePresenceMeta() {
  const role = String(getCloudRole() || "").slice(0, 20);
  const uid = String((cloudUser && cloudUser.uid) || "").slice(0, 128);
  const tab = String((typeof currentTab !== "undefined" ? currentTab : "") || "").slice(0, 24);
  const pinnedSlot = (typeof cloudStaffPinnedSlot !== "undefined" && Number.isInteger(cloudStaffPinnedSlot) && cloudStaffPinnedSlot >= 0 && cloudStaffPinnedSlot <= 8)
    ? cloudStaffPinnedSlot : -1;
  let staffSlot = -1, staffName = "", actAsName = "";
  const curDay = /^day-(\d+)$/.test(tab) ? Number(tab.slice(4)) : 0;
  try {
    const m = (typeof db !== "undefined" && db) ? ensureMonth() : null;
    if (role === "staff") {
      const mkArg = getMonthKey();
      const sIdx = getActiveStaffSelfEditIdx(mkArg, curDay || undefined);
      if (Number.isInteger(sIdx) && sIdx >= 0 && sIdx <= 8) {
        staffSlot = sIdx;
        const nm = (m && curDay)
          ? getDayStaffName(m, curDay, sIdx)
          : (m && m.staff && m.staff[sIdx] && m.staff[sIdx].name ? m.staff[sIdx].name : "");
        staffName = String(nm || ("NV #" + (sIdx + 1))).slice(0, 60);
      }
    } else if ((role === "manager" || role === "region") && isManagerActingAsStaff()) {
      const aSlot = typeof managerActAsStaffSlot !== "undefined" ? Number(managerActAsStaffSlot) : -1;
      if (Number.isInteger(aSlot) && aSlot >= 0 && aSlot <= 8) {
        const nm = (m && curDay)
          ? getDayStaffName(m, curDay, aSlot)
          : (m && m.staff && m.staff[aSlot] && m.staff[aSlot].name ? m.staff[aSlot].name : "");
        actAsName = String(nm || ("NV #" + (aSlot + 1))).slice(0, 60);
      }
    }
  } catch (e) { swallow(e, "03-device-presence:103"); }
  const sharedMachine = !!(isCloudSharedMachinePref());
  return { uid, role, tab, pinnedSlot, staffSlot, staffName, actAsName, sharedMachine };
}
