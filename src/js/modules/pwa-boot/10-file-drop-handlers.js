// Kéo thả file vào trang: báo cáo (màn chính) và file cấu hình / JSON (màn đăng nhập Cloud) — tách từ 08-pwa-boot.js, V18.4.
import { processCloudProfileFileObject } from "../cloud-sync/04-cloud-profile-file-p2.js";
import { openCloudSyncModal } from "../cloud-sync/15-cloud-modal-ui-p2.js";
import { isDayLocked } from "../core/02-month-day-calc.js";
import { callChunkFn } from "../core/chunk-loader.js";
import { isStaffCloudAccount } from "../core/session-role.js";
import { uiAlert } from "../core/ui-dialogs.js";
import { ensureStaffIdentityVerifiedOnView } from "../session/06-get-staff-edit-block-reason.js";
import { getStaffEditBlockReason } from "../core/edit-guards.js";
import { dropData, evEl } from "../core/dom.js";

// Khởi động (5–5b): kéo thả file báo cáo vào cửa sổ nạp, thanh Dữ liệu ngày và 4 nút nạp báo cáo.
/** @param {HTMLElement} appEl */
export function installReportFileDropHandlers(appEl) {
  window.addEventListener("dragover", function(e) {
    if (hasDraggedFiles(e, true)) {
      e.preventDefault();
      dropData(e).dropEffect = "copy";
    }
  });
  window.addEventListener("drop", function(e) {
    if (hasDraggedFiles(e, true)) {
      e.preventDefault();
    }
  });

  // 5a. Kéo thả trong toàn bộ cửa sổ #uploadModal (gồm #reportDropZone & cả textarea)
  const uploadModalEl = document.getElementById("uploadModal");
  const reportDzEl = document.getElementById("reportDropZone");
  if (uploadModalEl && reportDzEl) {
    let reportDragDepth = 0;
    uploadModalEl.addEventListener("dragenter", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      reportDragDepth++;
      reportDzEl.classList.add("is-dragover");
    });
    uploadModalEl.addEventListener("dragover", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dropData(e).dropEffect = "copy";
      reportDzEl.classList.add("is-dragover");
    });
    uploadModalEl.addEventListener("dragleave", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      reportDragDepth = Math.max(0, reportDragDepth - 1);
      if (reportDragDepth === 0) reportDzEl.classList.remove("is-dragover");
    });
    uploadModalEl.addEventListener("drop", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      reportDragDepth = 0;
      reportDzEl.classList.remove("is-dragover");
      const file = dropData(e).files?.[0];
      if (file) Promise.resolve(callChunkFn("reports", "processReportFileObject", file, false)).catch(err => console.warn(err));
    });
  }

  // 5a-extra. Kéo thả 1 hoặc NHIỀU file trực tiếp lên thanh Dữ liệu ngày (#dayUploadBar) -> tự nhận diện loại báo cáo!
  appEl.addEventListener("dragover", function(e) {
    if (!hasDraggedFiles(e)) return;
    if (evEl(e).closest(".upload-drop-btn")) return;
    const bar = evEl(e).closest("#dayUploadBar");
    if (!bar) return;
    e.preventDefault();
    e.stopPropagation();
    const dayNum = Number(bar.dataset.smartDay);
    const staffDropBlk = (dayNum && isStaffCloudAccount()) ? getStaffEditBlockReason(dayNum) : null;
    if (dayNum && (isDayLocked(dayNum) || staffDropBlk)) {
      dropData(e).dropEffect = "none";
      bar.classList.remove("bar-dragover");
      return;
    }
    dropData(e).dropEffect = "copy";
    bar.classList.add("bar-dragover");
  });
  appEl.addEventListener("dragleave", function(e) {
    const bar = evEl(e).closest("#dayUploadBar");
    if (bar && !bar.contains(/** @type {Node} */ (e.relatedTarget))) bar.classList.remove("bar-dragover");
  });
  appEl.addEventListener("drop", function(e) {
    if (!hasDraggedFiles(e)) return;
    if (evEl(e).closest(".upload-drop-btn")) return;
    const bar = evEl(e).closest("#dayUploadBar");
    if (!bar) return;
    e.preventDefault();
    e.stopPropagation();
    bar.classList.remove("bar-dragover");
    const dayNum = Number(bar.dataset.smartDay);
    if (dayNum && isDayLocked(dayNum)) {
      uiAlert(`🔒 Ngày ${dayNum} đang khóa sổ chỉnh sửa — không thể thả file nạp báo cáo!`);
      return;
    }
    if (dayNum && isStaffCloudAccount()) {
      const blk = getStaffEditBlockReason(dayNum);
      if (blk) {
        if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
        else uiAlert(blk.msg);
        return;
      }
    }
    const files = (e.dataTransfer && e.dataTransfer.files) ? Array.from(e.dataTransfer.files).filter(Boolean) : [];
    if (dayNum && files.length) {
      Promise.resolve(callChunkFn("reports", "processSmartMultiFiles", dayNum, files)).catch(err => console.warn(err));
    }
  });

  // 5b. Kéo thả trực tiếp file báo cáo lên 4 nút Upload (ERP / Thanh Toán / BCCS Bank / CK DV) ở màn hình ngày
  appEl.addEventListener("dragover", function(e) {
    const btn = evEl(e).closest(".upload-drop-btn");
    if (!btn || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dropData(e).dropEffect = btn.disabled ? "none" : "copy";
    if (!btn.disabled) btn.classList.add("btn-dragover");
  });
  appEl.addEventListener("dragleave", function(e) {
    const btn = evEl(e).closest(".upload-drop-btn");
    if (!btn) return;
    if (!btn.contains(/** @type {Node} */ (e.relatedTarget))) btn.classList.remove("btn-dragover");
  });
  appEl.addEventListener("drop", function(e) {
    const btn = evEl(e).closest(".upload-drop-btn");
    if (!btn || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    btn.classList.remove("btn-dragover");
    const dayNum = Number(btn.dataset.uploadDay) || 1;
    const type = btn.dataset.uploadType || "erp";
    if (btn.disabled || isDayLocked(dayNum)) {
      uiAlert(`Ngày ${dayNum} đang khóa chỉnh sửa. Hãy bấm [🔓 Mở khóa để sửa] trước khi nạp báo cáo!`);
      return;
    }
    if (isStaffCloudAccount()) {
      const blk = getStaffEditBlockReason(dayNum);
      if (blk) {
        if (blk.code === "unverified") ensureStaffIdentityVerifiedOnView();
        else uiAlert(blk.msg);
        return;
      }
    }
    const file = dropData(e).files?.[0];
    if (!file) return;
    Promise.resolve()
      .then(() => callChunkFn("reports", "openUploadModal", dayNum, type))
      .then(() => callChunkFn("reports", "processReportFileObject", file, false))
      .catch(err => console.warn(err));
  });
}

// Khởi động (5c–5d): kéo thả file sao lưu JSON, file cấu hình Cloud (cửa sổ Cloud, nút Cloud, màn hình đăng nhập).
export function installJsonCloudGateDropHandlers() {
  const jsonModalEl = document.getElementById("importJsonModal");
  const jsonDzEl = document.getElementById("jsonDropZone");
  if (jsonModalEl && jsonDzEl) {
    let jsonDragDepth = 0;
    jsonModalEl.addEventListener("dragenter", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      jsonDragDepth++;
      jsonDzEl.classList.add("is-dragover");
    });
    jsonModalEl.addEventListener("dragover", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dropData(e).dropEffect = "copy";
      jsonDzEl.classList.add("is-dragover");
    });
    jsonModalEl.addEventListener("dragleave", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      jsonDragDepth = Math.max(0, jsonDragDepth - 1);
      if (jsonDragDepth === 0) jsonDzEl.classList.remove("is-dragover");
    });
    jsonModalEl.addEventListener("drop", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      jsonDragDepth = 0;
      jsonDzEl.classList.remove("is-dragover");
      const file = dropData(e).files?.[0];
      if (file) Promise.resolve(callChunkFn("export", "processJsonFileObject", file)).catch(err => console.warn(err));
    });
  }

  // 5d. Kéo thả File Cấu Hình Cloud trong #cloudSyncModal, trực tiếp lên nút Cloud Header và ngay trên Cổng Đăng Nhập Web (#cloudLoginGate)
  const cloudModalEl = document.getElementById("cloudSyncModal");
  const cloudDzEl = document.getElementById("cloudProfileDropZone");
  if (cloudModalEl && cloudDzEl) {
    let cloudDragDepth = 0;
    cloudModalEl.addEventListener("dragenter", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      cloudDragDepth++;
      cloudDzEl.classList.add("is-dragover");
    });
    cloudModalEl.addEventListener("dragover", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dropData(e).dropEffect = "copy";
      cloudDzEl.classList.add("is-dragover");
    });
    cloudModalEl.addEventListener("dragleave", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      cloudDragDepth = Math.max(0, cloudDragDepth - 1);
      if (cloudDragDepth === 0) cloudDzEl.classList.remove("is-dragover");
    });
    cloudModalEl.addEventListener("drop", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      cloudDragDepth = 0;
      cloudDzEl.classList.remove("is-dragover");
      const file = dropData(e).files?.[0];
      if (file) openDroppedCloudProfile(file, "modal");
    });
  }

  const hdrCloudBtn = document.getElementById("btnCloudSync");
  if (hdrCloudBtn) {
    hdrCloudBtn.addEventListener("dragover", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dropData(e).dropEffect = "copy";
      hdrCloudBtn.classList.add("btn-dragover");
    });
    hdrCloudBtn.addEventListener("dragleave", function() {
      hdrCloudBtn.classList.remove("btn-dragover");
    });
    hdrCloudBtn.addEventListener("drop", function(e) {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      hdrCloudBtn.classList.remove("btn-dragover");
      const file = dropData(e).files?.[0];
      if (!file) return;
      openCloudSyncModal();
      openDroppedCloudProfile(file, "modal");
    });
  }

  const gateEl = document.getElementById("cloudLoginGate");
  const gateCardEl = document.getElementById("cloudGateCard");
  const gateDzEl = document.getElementById("gateProfileDropZone");
  if (gateEl && gateCardEl) {
    let gateDragDepth = 0;
    gateEl.addEventListener("dragenter", function(e) {
      if (!hasDraggedFiles(e, true)) return;
      e.preventDefault();
      e.stopPropagation();
      gateDragDepth++;
      gateCardEl.classList.add("is-dragover");
      if (gateDzEl) gateDzEl.classList.add("is-dragover");
    });
    gateEl.addEventListener("dragover", function(e) {
      if (!hasDraggedFiles(e, true)) return;
      e.preventDefault();
      e.stopPropagation();
      dropData(e).dropEffect = "copy";
      gateCardEl.classList.add("is-dragover");
      if (gateDzEl) gateDzEl.classList.add("is-dragover");
    });
    gateEl.addEventListener("dragleave", function(e) {
      if (!hasDraggedFiles(e, true)) return;
      e.preventDefault();
      e.stopPropagation();
      gateDragDepth = Math.max(0, gateDragDepth - 1);
      if (gateDragDepth === 0) {
        gateCardEl.classList.remove("is-dragover");
        if (gateDzEl) gateDzEl.classList.remove("is-dragover");
      }
    });
    gateEl.addEventListener("drop", function(e) {
      if (!hasDraggedFiles(e, true)) return;
      e.preventDefault();
      e.stopPropagation();
      gateDragDepth = 0;
      gateCardEl.classList.remove("is-dragover");
      if (gateDzEl) gateDzEl.classList.remove("is-dragover");
      const file = dropData(e).files?.[0];
      if (file) openDroppedCloudProfile(file, "gate");
    });
  }
}

// Phần nạp file cấu hình Cloud nằm ở khối tải lười (V25.4): không tải được thì báo, không im lặng.
/** @param {File} file @param {string} mode */
function openDroppedCloudProfile(file, mode) {
  Promise.resolve(processCloudProfileFileObject(file, mode)).catch((/** @type {unknown} */ err) => {
    console.warn(err);
    uiAlert("✖ Không nạp được file cấu hình. Vui lòng kiểm tra mạng rồi thử lại.");
  });
}

// Sự kiện kéo thả có mang file không (bỏ qua khi app đang khóa; màn hình đăng nhập Cloud chỉ nhận khi allowCloudGate).
/** @param {DragEvent} e @param {boolean} [allowCloudGate] */
export function hasDraggedFiles(e, allowCloudGate) {
  if (document.body.classList.contains("app-locked")) return false;
  if (document.body.classList.contains("cloud-gate-locked") && !allowCloudGate) return false;
  if (!e || !e.dataTransfer) return false;
  const types = Array.from(e.dataTransfer.types || []);
  return types.includes("Files");
}
