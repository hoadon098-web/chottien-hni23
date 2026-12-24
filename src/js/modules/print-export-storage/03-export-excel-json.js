import { closeFeatureMenu, escXml } from "../core/ui-toast.js";

// ==================== EXPORT EXCEL (UTF-8 BOM) & JSON ====================
/** @param {string | number} v @param {string} [type] @param {string} [style] */
export function xmlCell(v, type="String", style="") {
  const safeVal = type === "Number" ? (Number.isFinite(Number(v)) ? Number(v) : 0) : v;
  const encoded = type === "String" ? escXml(safeVal).replace(/\r?\n/g, "&#10;") : escXml(safeVal);
  return `<Cell${style?` ss:StyleID="${style}"`:""}><Data ss:Type="${type}">${encoded}</Data></Cell>`;
}

export function closeDayActionMenus() {
  document.querySelectorAll(".day-action-menu.open").forEach(el => el.classList.remove("open"));
}
/** @param {string} menuId @param {Event} e */
export function toggleDayActionMenu(menuId, e) {
  if (e) e.stopPropagation();
  closeFeatureMenu();
  const target = document.getElementById(menuId);
  if (!target) return;
  const willOpen = !target.classList.contains("open");
  closeDayActionMenus();
  if (willOpen) target.classList.add("open");
}

/** @param {Event} e */
export function toggleFeatureMenu(e) {
  if (e) e.stopPropagation();
  closeDayActionMenus();
  const menu = document.getElementById("featureDropdownMenu");
  if (!menu) return;
  const willOpen = !menu.classList.contains("open");
  menu.classList.toggle("open", willOpen);
}

// Menu Tính năng gọn 7 mục — 4 nhóm bấm để mở danh sách con (chỉ mở 1 nhóm một lúc)
/** @param {string} key @param {Event} e */
export function toggleFeatureGroup(key, e) {
  if (e) e.stopPropagation();
  document.querySelectorAll("#featureDropdownMenu .dd-group-head").forEach(h => {
    const k = h.getAttribute("data-dd-group");
    const body = document.getElementById("ddGroup-" + k);
    const open = (k === key) ? !(body && body.classList.contains("open")) : false;
    if (body) body.classList.toggle("open", open);
    h.classList.toggle("is-open", open);
    h.setAttribute("aria-expanded", open ? "true" : "false");
  });
}



