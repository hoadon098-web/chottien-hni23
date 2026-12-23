// V24.3: thu gọn / mở các mục trên bảng và chia cột thẻ nhân viên ở mục II.
import { swallow } from "./diag.js";
import { SEC2_CARD_MAX, SEC2_CARD_MIN, SEC2_GAP } from "../pure/app-keys.js";
import { currentMonth, currentTab, currentYear, sec2LastW, sec2ObservedEl, sec2ResizeObs, secCollapseDayKey, secCollapseMem, setSec2LastW, setSec2ObservedEl, setSec2ResizeObs, setSecCollapseDayKey } from "../state/core.js";

export function layoutSec2Grid() {
  const grid = document.querySelector("#sec2-card .staff-grid");
  if (!grid || grid.classList.contains("is-single-staff") || document.querySelector("#sec2-card.is-collapsed")) return;
  const cards = grid.querySelectorAll(":scope > .staff-denom-card");
  const n = cards.length;
  if (!n) { grid.style.removeProperty("grid-template-columns"); grid.style.removeProperty("max-width"); return; }
  const wrap = grid.parentElement;
  if (!wrap) return;
  watchSec2GridWidth(wrap);
  const W = wrap.clientWidth - 2;
  // mục II đang bị ẩn (màn khóa mật khẩu / cổng đăng nhập Cloud / tab nền) → chưa đo được, để ResizeObserver tính lại khi hiện ra
  if (W <= 0) return;
  if (W < 560) { grid.style.gridTemplateColumns = "1fr"; grid.style.maxWidth = ""; grid.dataset.cols = "1"; return; }
  const fit = Math.max(1, Math.floor((W + SEC2_GAP) / (SEC2_CARD_MIN + SEC2_GAP)));
  const rows = Math.ceil(n / fit);
  const cols = Math.ceil(n / rows);
  grid.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  // Ít NV trên màn hình rộng: giới hạn bề rộng thẻ & căn giữa cho gọn mắt
  const maxW = cols * SEC2_CARD_MAX + (cols - 1) * SEC2_GAP;
  grid.style.maxWidth = maxW < W ? maxW + "px" : "";
  grid.style.marginLeft = grid.style.marginRight = "auto";
  grid.dataset.cols = String(cols);
}

/** @param {HTMLElement | null} el */
export function watchSec2GridWidth(el) {
  if (typeof ResizeObserver === "undefined" || !el || el === sec2ObservedEl) return;
  if (!sec2ResizeObs) {
    setSec2ResizeObs(new ResizeObserver(entries => {
      const w = Math.round(entries[entries.length - 1].contentRect.width);
      if (w === sec2LastW) return;
      setSec2LastW(w);
      requestAnimationFrame(() => { try { layoutSec2Grid(); } catch (e) { swallow(e, "02-render-views:379"); } });
    }));
  }
  if (!sec2ResizeObs) return;
  if (sec2ObservedEl) sec2ResizeObs.unobserve(sec2ObservedEl);
  setSec2ObservedEl(el); setSec2LastW(-1);
  sec2ResizeObs.observe(el);
}

export function getSecCollapseState() {
  // mỗi khi sang ngày / tháng / năm khác -> thu nhỏ lại, chỉ mở khi bấm
  let k = "";
  try { k = `${currentYear}-${currentMonth}-${currentTab}`; } catch (e) { swallow(e, "03-depositors-mb-slip:357"); }
  if (k !== secCollapseDayKey) { setSecCollapseDayKey(k); secCollapseMem.sec2 = true; secCollapseMem.sec3 = true; }
  return secCollapseMem;
}

/** @param {string} key */
export function isSecCollapsed(key) {
  if (key !== "sec2" && key !== "sec3") return false;
  return !!getSecCollapseState()[key];
}

/** @param {string} key */
export function secCollapseBtnHtml(key) {
  // giữ nút Thu nhỏ / Mở rộng, đồng thời bấm vào chỗ trống trên thanh tiêu đề cũng thu nhỏ / mở rộng
  const col = isSecCollapsed(key);
  const lbl = col ? "Mở rộng mục này" : "Thu nhỏ mục này";
  return `<button type="button" class="btn-white btn-sm sec-collapse-btn no-print" data-sec="${key}" aria-expanded="${col ? "false" : "true"}" data-act-click="@stop toggleSecCollapse('${key}')" title="${lbl} (hoặc bấm vào chỗ trống trên thanh tiêu đề)"><span class="sec-arr" aria-hidden="true">▾</span><span class="sec-lbl">${col ? "Mở rộng" : "Thu nhỏ"}</span></button>`;
}

/** @param {string | null} key */
export function toggleSecCollapse(key) {
  if (key !== "sec2" && key !== "sec3") return;
  const st = getSecCollapseState();
  st[key] = !st[key];
  const card = document.getElementById(key + "-card");
  if (card) {
    card.classList.toggle("is-collapsed", !!st[key]);
    // hiệu ứng trượt mở (chỉ khi người dùng bấm, không chạy lại mỗi lần vẽ lại màn hình)
    card.classList.remove("sec-anim-open");
    if (!st[key]) { void card.offsetWidth; card.classList.add("sec-anim-open"); setTimeout(() => card.classList.remove("sec-anim-open"), 450); }
  }
  document.querySelectorAll(`.sec-collapse-btn[data-sec="${key}"]`).forEach(b => {
    const lbl = st[key] ? "Mở rộng mục này" : "Thu nhỏ mục này";
    const lb = b.querySelector(".sec-lbl");
    if (lb) lb.textContent = st[key] ? "Mở rộng" : "Thu nhỏ"; else b.textContent = st[key] ? "▸ Mở rộng" : "▾ Thu nhỏ";
    b.title = lbl + " (hoặc bấm vào chỗ trống trên thanh tiêu đề)";
    b.setAttribute("aria-expanded", st[key] ? "false" : "true");
  });
  if (key === "sec2" && !st[key]) { try { layoutSec2Grid(); } catch (e) { swallow(e, "03-depositors-mb-slip:389"); } }
}

// bấm vào thanh tiêu đề mục (trừ các nút / ô nhập bên trong) để thu nhỏ hoặc mở rộng
// Bấm tiêu đề thẻ để thu/mở mục — gọi từ modules/boot/boot.js lúc nạp trang.
export function installSecCollapseClickListener() {
  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const title = t.closest(".card-title");
    if (!title) return;
    const btn = title.querySelector(".sec-collapse-btn[data-sec]");
    if (!btn) return;
    if (t.closest("button, a, input, select, textarea, label, [role=button], .day-action-dd-wrap")) return;
    if (window.getSelection && String(window.getSelection()).length) return;
    toggleSecCollapse(btn.getAttribute("data-sec"));
  });
}
