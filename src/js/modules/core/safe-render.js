// V24.4: vẽ lại màn hình mà không làm mất ô đang gõ hoặc nút đang bấm.
import { emitSignal } from "./signals.js";
import { deferRenderForBtn, pendingFocusFid, setDeferRenderForBtn, setPendingFocusFid } from "../state/core.js";

/** @param {string} fid */
export function focusByFid(fid) {
  if (!fid) return;
  const nextEl = document.querySelector(`[data-fid="${fid}"]`);
  if (nextEl && !nextEl.disabled) {
    nextEl.focus();
    if (nextEl.scrollIntoView) {
      nextEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
}

export function safeRenderApp() {
  if (deferRenderForBtn) {
    setTimeout(() => {
      setDeferRenderForBtn(false);
      emitSignal("render");
    }, 70);
    return;
  }
  const fid = pendingFocusFid;
  setPendingFocusFid(null);
  const prevScrollY = window.scrollY;
  const sec1Card = document.getElementById("sec1-scroll");
  const prevSec1ScrollL = sec1Card ? sec1Card.scrollLeft : 0;
  emitSignal("render");
  const newSec1Card = document.getElementById("sec1-scroll");
  if (newSec1Card && prevSec1ScrollL > 0) newSec1Card.scrollLeft = prevSec1ScrollL;
  if (Math.abs(window.scrollY - prevScrollY) > 4) {
    window.scrollTo(window.scrollX, prevScrollY);
  }
  if (fid) {
    focusByFid(fid);
    requestAnimationFrame(() => {
      const cur = document.activeElement;
      if (!cur || cur.dataset.fid !== fid) {
        focusByFid(fid);
      }
    });
  }
}
