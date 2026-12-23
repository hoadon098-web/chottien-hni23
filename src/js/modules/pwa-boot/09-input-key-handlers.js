// Phím tắt và ô nhập số: số 0 thông minh, phím số / mũi tên / Enter, giữ tiêu điểm khi vẽ lại (tách từ 08-pwa-boot.js, V18.4).
import { isUserCurrentlyTyping } from "../cloud-sync/06-remote-apply.js";
import { scheduleSafeRemoteUIRefresh } from "../cloud-sync/06-schedule-safe-remote-uirefresh.js";
import { getCalcInputBaseValue, hasCalcOperator, hideCalcPreviewTip, isCalcInputDirty, isNumericOrCalcInput, parseCalcDisplayToRaw, previewDenomRow, updateCalcPreviewTip } from "../data-mutations/05-money-calc-input.js";
import { fmt } from "../pure/format-vn.js";
import { cloudPendingRemoteRender } from "../state/cloud-sync.js";
import { pendingFocusFid, setDeferRenderForBtn, setPendingFocusFid } from "../state/data-mutations.js";
import { evEl } from "../core/dom.js";

// Khởi động (1): ô số thông minh — bấm vào ô 0 thì xóa rỗng để gõ, ô khác 0 thì bôi đen; rời ô trống trả lại 0; chặn kéo thả số giữa các ô.
export function installSmartZeroInputHandlers() {
  /** @type {EventTarget | null} */
  let lastPointerDownEl = null;
  document.addEventListener("mousedown", function(e) {
    lastPointerDownEl = e.target;
  });

  document.addEventListener("focusin", function(e) {
    const el = /** @type {HTMLElement} */ (e.target);
    // ô cần focus đã nhận focus -> không còn gì phải trả focus về (tránh kéo con trỏ ngược lại khi rời ô bằng nút "Xong" của bàn phím điện thoại).
    if (el && el.dataset && pendingFocusFid && el.dataset.fid === pendingFocusFid) setPendingFocusFid(null);
    const focusedByMouse = (lastPointerDownEl === el);
    lastPointerDownEl = null;
    if (el && el.tagName === "TEXTAREA" && !el.disabled && !el.readOnly) {
      el.dataset.prevVal = el.value;
      return;
    }
    if (!isNumericOrCalcInput(el) || el.disabled || el.readOnly) return;
    if (el.dataset.noSmartZero === "1" || el.id === "inpYear" || el.id === "calInpYear") return;

    delete el.dataset.resolvedOnce;
    if (el.dataset.calc === "1") {
      const rawNum = getCalcInputBaseValue(el);
      el.dataset.raw = String(rawNum);
      el.dataset.prevVal = String(rawNum);
      if (rawNum === 0) {
        el.value = "";
        if (!el.placeholder) el.placeholder = "0";
      } else {
        el.value = String(rawNum);
        el.select();
        if (focusedByMouse) el.dataset.justFocused = "1";
      }
      return;
    }

    el.dataset.prevVal = el.value;
    if (el.value === "0" || (el.value.trim() !== "" && Number(el.value) === 0)) {
      el.value = "";
      if (!el.placeholder) el.placeholder = "0";
    } else {
      el.select();
      if (focusedByMouse) el.dataset.justFocused = "1";
    }
  });

  // Giữ vùng bôi đen ở lần nhả chuột đầu tiên khi click vào ô khác 0
  document.addEventListener("mouseup", function(e) {
    const el = /** @type {HTMLElement} */ (e.target);
    if (isNumericOrCalcInput(el) && el.dataset.justFocused === "1") {
      delete el.dataset.justFocused;
      e.preventDefault();
    }
  });

  // Rời ô khi chưa nhập gì -> trả lại 0; định dạng dấu chấm hàng nghìn cho ô tiền; chống kẹt phép tính chưa chạy
  document.addEventListener("focusout", function(e) {
    const el = /** @type {HTMLElement} */ (e.target);
    const schedulePendingCloud = () => {
      if (cloudPendingRemoteRender) {
        setTimeout(() => {
          if (cloudPendingRemoteRender && !isUserCurrentlyTyping()) scheduleSafeRemoteUIRefresh();
        }, 120);
      }
    };
    if (!el || el.disabled || el.readOnly) { schedulePendingCloud(); return; }
    if (el.tagName === "TEXTAREA") {
      schedulePendingCloud();
      return;
    }
    if (!isNumericOrCalcInput(el)) { schedulePendingCloud(); return; }
    if (el.dataset.noSmartZero === "1" || el.id === "inpYear" || el.id === "calInpYear") {
      schedulePendingCloud();
      return;
    }
    delete el.dataset.justFocused;
    if (el.dataset.calc === "1") {
      hideCalcPreviewTip();
      el.classList.remove("is-formula-editing");
      const trimmed = el.value.trim();
      if (hasCalcOperator(trimmed)) {
        // Trường hợp hiếm trình duyệt bỏ qua native change -> tự tính nốt để không bao giờ kẹt chuỗi "+35000+35000"
        el.dispatchEvent(new Event("change", { bubbles: true }));
      } else if (trimmed === "") {
        const baseVal = getCalcInputBaseValue(el);
        el.value = fmt(baseVal);
      } else {
        const rawNum = parseCalcDisplayToRaw(trimmed);
        el.value = fmt(rawNum);
      }
      schedulePendingCloud();
      return;
    }
    if (el.value.trim() === "") {
      el.value = "0";
    }
    schedulePendingCloud();
  });

  // 1b. CHẶN KÉO THẢ SỐ TIỀN TỪ Ô NÀY SANG Ô KHÁC (CHỐNG MẤT SỐ KHI LỠ KÉO CHUỘT TRÊN BẢNG CHỐT TIỀN)
  /** @param {any} rawTarget */
  function isProtectedCellTarget(rawTarget) {
    const el = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (!el || !el.closest) return false;
    if (el.tagName === "INPUT" && (el.dataset.calc === "1" || el.dataset.qty === "1" || el.type === "number" || el.closest("#sec1-table, .staff-denom-card, #print-zone"))) {
      return true;
    }
    return !!el.closest("#sec1-table");
  }

  document.addEventListener("dragstart", function(e) {
    if (isProtectedCellTarget(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
  }, true);

  document.addEventListener("dragover", function(e) {
    const isFiles = e && e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    if (!isFiles && isProtectedCellTarget(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    }
  }, true);

  document.addEventListener("drop", function(e) {
    const isFiles = e && e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    if (!isFiles && isProtectedCellTarget(e.target)) {
      e.preventDefault();
      e.stopPropagation();
      return false;
    }
  }, true);
}

// Khởi động (1c–2): phím trong ô số & ô tính nhanh (+ - * / k, Esc, Enter), dọn số 0 đầu, chặn con lăn chuột làm nhảy số.
export function installNumberKeyHandlers() {
  document.addEventListener("keydown", function(e) {
    const el = /** @type {HTMLElement} */ (e.target);
    if (!el || el.tagName !== "INPUT" || el.disabled || el.readOnly) return;

    if (el.dataset.calc === "1") {
      if (e.key === "Escape") {
        e.preventDefault();
        const baseVal = getCalcInputBaseValue(el);
        el.value = String(baseVal);
        el.dataset.prevVal = String(baseVal);
        hideCalcPreviewTip();
        el.classList.remove("is-formula-editing");
        el.select();
        return;
      }
      // Khi toàn bộ số gốc đang được bôi đen (VD: 75000) mà người dùng gõ + - * / -> tự nối ngay vào cuối (75000+) để nhìn rõ toàn bộ phép tính!
      if (!e.ctrlKey && !e.metaKey && !e.altKey && ["+", "-", "*", "/"].includes(e.key)) {
        const curText = el.value;
        if (curText && !hasCalcOperator(curText) && el.selectionStart === 0 && el.selectionEnd === curText.length) {
          const baseVal = getCalcInputBaseValue(el);
          if (baseVal !== 0) {
            e.preventDefault();
            el.value = String(baseVal) + e.key;
            el.setSelectionRange(el.value.length, el.value.length);
            updateCalcPreviewTip(el);
            return;
          }
        }
      }
      if (e.key === "Enter" && !el.closest("table")) {
        e.preventDefault();
        if (isCalcInputDirty(el)) {
          setPendingFocusFid(el.dataset.fid || null);
          el.dispatchEvent(new Event("change", { bubbles: true }));
        } else {
          hideCalcPreviewTip();
        }
        return;
      }
      return;
    }

    if (el.dataset.qty === "1") {
      if (e.key === "Escape") {
        e.preventDefault();
        el.value = el.dataset.prevVal !== undefined ? el.dataset.prevVal : "0";
        previewDenomRow(/** @type {HTMLInputElement} */ (el));
        el.select();
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && !/^[0-9]$/.test(e.key)) {
        e.preventDefault();
      }
      return;
    }
    if (el.type !== "number") return;
    if (["e", "E", "+", "-"].includes(e.key)) { e.preventDefault(); return; }
  });

  // Dọn số 0 đứng đầu trên ô số tờ & hiện khung xem trước phép tính trên ô tiền
  document.addEventListener("input", function(e) {
    const el = /** @type {HTMLElement} */ (e.target);
    if (!el || el.tagName !== "INPUT" || el.disabled || el.readOnly) return;
    if (el.dataset.calc === "1") {
      updateCalcPreviewTip(el);
      return;
    }
    if (el.type === "number" && el.min === "0" && /^0\d+/.test(el.value)) {
      el.value = el.value.replace(/^0+(?=\d)/, "");
    }
  });

  // 2. CHẶN CON LĂN CHUỘT (WHEEL) LÀM NHẢY SỐ TOÀN CỤC
  document.addEventListener("wheel", function() {
    const el = document.activeElement;
    if (el && el.tagName === "INPUT" && el.type === "number") {
      el.blur();
    }
  }, { passive: true });
  // Đang gõ phép tính mà trang cuộn (bàn phím điện thoại bật lên, trình duyệt tự cuộn tới ô): dời ô xem trước theo ô nhập, không ẩn mất.
  window.addEventListener("scroll", () => {
    const el = /** @type {HTMLElement | null} */ (document.activeElement);
    const box = el && el.dataset && el.dataset.calc === "1" ? el.getBoundingClientRect() : null;
    if (el && box && box.bottom > 0 && box.top < window.innerHeight) updateCalcPreviewTip(el);
    else hideCalcPreviewTip();
  }, { passive: true });
}

// Khởi động (3–4): giữ đúng ô đang sửa khi bấm ra ngoài; Enter/Tab lưu ô hiện tại và nhảy sang ô kế tiếp.
/** @param {HTMLElement} appEl */
export function installFocusAndEnterKeyHandlers(appEl) {
  document.addEventListener("pointerdown", function(e) {
    const t = e.target;
    const inp = t && t.closest ? t.closest("input[data-fid], select[data-fid], textarea[data-fid]") : null;
    if (!inp || inp.readOnly || inp.disabled) setPendingFocusFid(null);
  }, true);
  appEl.addEventListener("pointerdown", function(e) {
    const inp = evEl(e).closest("input[data-fid], select[data-fid], textarea[data-fid]");
    if (inp && inp !== document.activeElement && !inp.readOnly) {
      setPendingFocusFid(inp.dataset.fid || null);
      return;
    }
    const btn = evEl(e).closest("button");
    const cur = /** @type {HTMLElement} */ (document.activeElement);
    const isDirtyTextarea = !!(cur && cur.tagName === "TEXTAREA" && cur.dataset.prevVal !== undefined && cur.value !== cur.dataset.prevVal);
    if (btn && cur && ((cur.tagName === "INPUT" && isCalcInputDirty(cur)) || isDirtyTextarea)) {
      setDeferRenderForBtn(true);
      setTimeout(() => { setDeferRenderForBtn(false); }, 250);
    }
  });

  // 4. PHÍM ENTER & TAB: LƯU Ô HIỆN TẠI VÀ NHẢY CHÍNH XÁC XUỐNG Ô KẾ TIẾP (KHÔNG MẤT FOCUS)
  appEl.addEventListener("keydown", function(e) {
    const target = /** @type {HTMLElement} */ (e.target);
    if (!target || target.tagName !== "INPUT" || target.disabled || target.readOnly) return;
    if (target.type === "checkbox" || target.type === "button") return;

    if (e.key === "Tab") {
      setPendingFocusFid(null);
      const focusables = Array.from(appEl.querySelectorAll('input[data-fid]:not([disabled]):not([readonly]), select[data-fid]:not([disabled]), textarea[data-fid]:not([disabled]):not([readonly])'));
      const curIdx = focusables.indexOf(target);
      if (curIdx >= 0) {
        const nextEl = focusables[curIdx + (e.shiftKey ? -1 : 1)];
        if (nextEl && nextEl.dataset.fid) {
          setPendingFocusFid(nextEl.dataset.fid);
        }
      }
      return;
    }

    const isQtyArrow = (target.dataset.qty === "1" && (e.key === "ArrowDown" || e.key === "ArrowUp"));
    if (e.key !== "Enter" && !isQtyArrow) return;
    const tr = target.closest("tr");
    const table = target.closest("table");
    if (!tr || !table) return;
    const cell = /** @type {HTMLTableCellElement} */ (target.closest("td"));
    if (!cell) return;
    const colIdx = cell.cellIndex;
    const rows = /** @type {HTMLTableRowElement[]} */ (Array.from(table.querySelectorAll("tbody tr")));
    const curRowPos = rows.indexOf(tr);
    if (curRowPos < 0) return;

    const dir = (e.key === "ArrowUp" || (e.key === "Enter" && e.shiftKey)) ? -1 : 1;
    let nextInp = null;
    for (let r = curRowPos + dir; r >= 0 && r < rows.length; r += dir) {
      const nextCell = rows[r].cells[colIdx];
      if (!nextCell) continue;
      const cand = nextCell.querySelector("input:not([disabled]):not([readonly])");
      if (cand) { nextInp = cand; break; }
    }

    // Nếu đang ở dòng mệnh giá cuối (1.000đ) của 1 thẻ nhân viên -> tự động nhảy sang ô 500.000đ của thẻ nhân viên kế tiếp
    if (!nextInp) {
      const staffCard = target.closest(".staff-denom-card");
      if (staffCard) {
        const allCards = Array.from(appEl.querySelectorAll(".staff-denom-card"));
        const cardIdx = allCards.indexOf(staffCard);
        const adjCard = allCards[cardIdx + dir];
        if (adjCard) {
          const adjInputs = Array.from(adjCard.querySelectorAll('input[data-qty="1"]:not([disabled]):not([readonly]), input[type="number"]:not([disabled]):not([readonly])'));
          if (adjInputs.length) {
            nextInp = dir > 0 ? adjInputs[0] : adjInputs[adjInputs.length - 1];
          }
        }
      }
    }

    e.preventDefault();
    const nextFid = nextInp && nextInp.dataset.fid ? nextInp.dataset.fid : null;
    const isDirty = isCalcInputDirty(target);

    if (isDirty) {
      setPendingFocusFid(nextFid);
      target.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (nextInp) {
      setPendingFocusFid(null);
      nextInp.focus();
      if (nextInp.scrollIntoView) nextInp.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
}
