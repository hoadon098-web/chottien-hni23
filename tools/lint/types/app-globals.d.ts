// Kiểu cho tên toàn cục mà module dùng (V18.4, chỉ cho bước kiểm tra kiểu: node tools/lint/typecheck.mjs).
// Danh sách khớp luật I của architecture.mjs: ngoài API trình duyệt, module chỉ chạm vào các tên dưới đây trên window.

/** Hằng số phiên bản (src/js/app-version.js — script thường nạp trước khối module). */
declare const APP_VERSION: string;

interface Window {
  /** Firebase SDK bản compat (script gstatic). Module chỉ đọc qua core/app-globals.js. */
  firebase?: FbNamespace;
  /** Bộ nạp khung popup của Google; app đặt bản rỗng (skipFirebaseAuthPopupFrame). */
  gapi?: { load: (name: string, opts?: { ontimeout?: () => void }) => void };
  /** Danh sách khóa localStorage theo cửa hàng (00-store-switch-guard.js). */
  __HNI23_STORE_SWITCH_KEYS?: { PEND: string; STASH: string; GLOBAL_KEYS: Record<string, number> };
  /** Nội dung toroi.b64 khi nạp bằng thẻ script (chạy từ file://). */
  __HNI_TOROI_B64?: string;
  /** Cờ do src/js/00-store-switch-guard.js đặt trước khi khối module chạy (đổi cửa hàng). */
  __hni23StoreSwitched?: { from: string; to: string; restored: boolean };
  __hni23StoreSwitching?: boolean;
  __hni23StoreSwitchError?: string;
  __hni23BlockCloud?: boolean;
  /** E2E đặt từ add_init_script để tắt tự khóa sổ 23h. */
  __hni23NoAutoLock?: boolean;
  /** File System Access API (Chrome/Edge; Safari/Firefox không có). */
  showDirectoryPicker?: (opts?: any) => Promise<any>;
  showSaveFilePicker?: (opts?: any) => Promise<any>;
  showOpenFilePicker?: (opts?: any) => Promise<any[]>;
}

interface Navigator {
  /** iOS Safari: true khi mở từ màn hình chính. */
  standalone?: boolean;
}

interface Error {
  /** Mã lỗi Firebase / Gateway (VD "auth/wrong-password", "PERMISSION_DENIED"). */
  code?: string;
  /** Mã HTTP khi lỗi đến từ Gateway. */
  status?: number;
}

// File System Access API: lib.dom chưa có 2 hàm hỏi quyền (Chrome đã hỗ trợ).
interface FileSystemHandle {
  queryPermission(desc?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission(desc?: { mode?: "read" | "readwrite" }): Promise<PermissionState>;
}
