// Khóa lưu trữ (localStorage/IndexedDB) và hằng số cấu hình của các nhóm tính năng, chuyển từ code cũ.
// Module thuần: chỉ khai báo hằng số.
import { CARD_RULES } from "./app-constants.js";

export const VIETTEL_LOGO_DATA_URI = "data:image/png;base64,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";

// TỰ GHI LỖI trên máy (đặc biệt máy NV): lỗi chương trình được giữ tạm trên máy và gửi lên Cloud
// (stores/<cửa hàng>/clientErrors) khi đã đăng nhập, để Quản lý / Admin xem ở "🐞 Lỗi trên các máy" — không cần chờ NV báo.
export const CLIENT_ERR_LOCAL_KEY = "hni23_client_errors_v1";

export const CLIENT_ERR_MAX_PER_SESSION = 15;

// V25.2: số nhân viên nhập mà chưa gửi được lúc bị đăng xuất từ xa (core/staff-rescue.js). KHÔNG xóa khi đăng xuất.
export const STAFF_RESCUE_KEY = "hni23_staff_rescue_v1";

export const STORAGE_KEY = "hni23_v29_offline_full_v1";

export const HNI_IDB_NAME = "hni23_local_idb_v1";

export const HNI_IDB_VERSION = 1;

export const HNI_IDB_STORE = "kv";

export const LOCAL_MIRROR_MAX_BYTES = 850000;

export const LOCAL_STORAGE_META_KEY = "hni23_idb_meta_v1";

export const CUSTOM_DEPOSITORS_STORAGE_KEY = "hni23_custom_depositors_v1";

// Bản in Giấy nộp tiền MB — dựng y hệt mẫu PDF của ngân hàng (A5 ngang, mỗi phiếu 1 trang).
export const MB_SLIP_LOGO_SRC = "data:image/png;base64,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";

/** @type {Record<string, string>} */
export const MB_SLIP_DETAIL = { bm: "HNI23 nop tien", dv: "HNI23 nop tien" }; // nội dung mặc định theo yêu cầu QL

// Thu gọn / mở rộng mục II & III (màn hình Quản lý) — nhớ trạng thái trên máy, không ảnh hưởng bản in
export const SEC_COLLAPSE_KEY = "hni23_sec_collapse_v1";

export const DIFF_WARN_THRESHOLD = 50000;

// Tháng mới tự chép nhân sự tháng trước. Lần đầu QL mở tháng mới (tháng hiện tại trở đi) app hỏi:
//  • Không đổi → giữ / chép nguyên nhân sự tháng trước  • Có thay đổi → mở bảng Nhân sự để sửa vài người  • Để sau
export const STAFF_REVIEW_SNOOZE_KEY = "hni23_staff_review_snooze_v1";

// Mục II tự chia cột CÂN ĐỐI theo số NV & độ rộng màn hình (không để 1 NV rơi xuống hàng dưới một mình, không chừa khoảng trống lớn)
export const SEC2_CARD_MIN = 220, SEC2_CARD_MAX = 470, SEC2_GAP = 10;

export const MAX_UNDO_STEPS = 40;

export const CLOUD_ROLES_STORAGE_KEY = "hni23_cloud_roles_v1";

// đuôi chính = @hni23.vn (tài khoản thật của cửa hàng). Gõ "thang" = thang@hni23.vn.
// Đuôi cũ @hni23.local vẫn dùng cho mã tạm (Rules loginAlias chỉ nhận .local) và tài khoản tạo từ bản V8.0–V9.0.
export const LOGIN_DOMAIN = "hni23.vn";

export const LEGACY_LOGIN_DOMAIN = "hni23.local";

// Email của TK cấp bằng mã tạm: <tên>.t<mốc>@hni23.local
// V23.1: độ dài tối thiểu của mật khẩu Cloud đặt MỚI (mật khẩu cũ ngắn hơn vẫn đăng nhập được). Khớp MIN_PASSWORD_LEN của Worker.
export const MIN_CLOUD_PW_LEN = 8;
export const ALIAS_LOGIN_EMAIL_RE = /^([a-z0-9._-]+)\.t[0-9a-z]+@hni23\.local$/;

export const CHK_PREF_KEY = "hni23_chk_prefs_v8";

export const CHK_PREF_IDS = ["chkAutoImportOnFile", "chkReplaceNameDayOnly", "chkIncludeEndShift", "chkAutoFillManager", "chkRememberManagerSession", "chkMonthSearchExactAmt"];

export const DEVICE_ONLINE_TTL_MS = 120000;

export const LATE_SUBMIT_SENT_KEY = "hni23_late_submit_sent_v1";

export const LATE_SUB_DONE_KEEP_MS = 120 * 24 * 3600 * 1000;

export const CLOUD_BACKUP_KEEP = 7;

/** @type {Record<string, string>} */
export const RR_ROLE_LABEL = { region: "🌐 Admin", manager: "👑 Quản lý", staff: "👤 Nhân viên" };

export const STAFF_SESSION_ERP_KEY = "hni23_staff_session_erp_v1";

export const STAFF_IDLE_END_MS = 10 * 60 * 1000; // 10 phút không thao tác -> tự kết thúc phiên NV

// Ghi nhớ NV nào đã nhập ngày nào trên máy này nhưng chưa đồng bộ xong — để khi phiên kết thúc / đổi NV
// thì số của người trước VẪN được gửi lên Cloud đúng cột của họ (không bị mất).
export const STAFF_PENDING_SLOTS_KEY = "hni23_staff_pending_slots_v1";

export const REPORT_LOCK_STORAGE_KEY = "hni23_lock_report_rows_v1";

export const REPORT_AUTO_KEYS = new Set(["erp", "dv098", ...CARD_RULES.map(r => r.key)]);

export const STAFF_ALWAYS_OPEN_KEYS = new Set([
  "bank",
  "cuoc",
  "cmgs",
  "sim_online", // NV tự sửa dòng Sim đã thanh toán (trước là SIM TT ONLINE)
  "thukhac_dv",
  "cuoc_truoc",
  "giamtru_dv",
  "tragop_taichinh",
  "thukhac_erp",
  "giamtru_erp"
]);

export const MANAGER_SESSION_MS = 15 * 60 * 1000;

export const HNI_GATEWAY_PUBLIC_KEY = "hni23_gateway_public_cfg_v1";

export const NOTIFY_QUEUE_RATE_KEY = "hni23_notify_queue_rate_v1";

export const NOTIFY_QUEUE_MAX_PER_HOUR = 30;

export const MONTH_BACKUP_LOG_KEY = "hni23_month_backup_log_v1";      // { "2026-11": ts đã tải }

export const MONTH_BACKUP_SNOOZE_KEY = "hni23_month_backup_snooze_v1"; // "YYYY-MM-DD" đã bấm "Để mai nhắc"

export const CLOUD_USAGE_KEY = "hni23_cloud_usage_v1";                 // { months: { mk: bytes }, monthKeys: [...], keysTs }

export const AUTO_PRUNE_PREF_KEY = "hni23_auto_prune_old_months_v1";   // "1" = tự động nén báo cáo thô tháng >3 tháng đã sao lưu

export const CLOUD_FREE_LIMIT_BYTES = 1024 * 1024 * 1024;              // Firebase Spark (miễn phí): 1 GB lưu trữ

export const CLOUD_WARN_RATIO = 0.7;

export const CLOUD_DAILY_BACKUP_LIMIT_BYTES = 9 * 1024 * 1024;         // Ngưỡng gói sao lưu Cloud tự động 7 ngày (tối đa 9 MB)

export const CLOUD_BACKUP_WARN_BYTES = Math.round(6.5 * 1024 * 1024);  // Cảnh báo từ 6,5 MB để kịp nén tháng cũ

export const PRUNE_KEEP_RECENT_MONTHS = 3;                             // Giữ nguyên 100% chi tiết 3 tháng gần nhất

export const AUTH_STORAGE_KEY = "hni23_v29_auth_v1";

// Chống dò mật khẩu brute-force đồng nhất cho TẤT CẢ màn hình mật khẩu (5 lần sai -> khóa 30 giây)
// lưu bộ đếm vào localStorage để F5 / mở lại tab không xóa được thời gian khóa
export const PW_RATE_LIMIT_KEY = "hni23_pw_rate_limit_v1";

export const PW_MIN_LEN = 6;

export const STAFF_AUTH_STORAGE_KEY = "hni23_v29_staff_auth_v1";

export const SNAPSHOT_TS_KEY = "hni23_v29_snapshot_ts";

export const SYNC_DATA_FILENAME = "hni23_data_and_auth.json";

export const HANDLE_DB_NAME = "hni23_fs_handles_v1";

export const HANDLE_STORE_NAME = "handles";

// Máy chủ local (MO_CHOT_TIEN_LOCAL): chép file Chot_Tien_HNI23_V*.html mới vào thư mục.
// Web (Cloudflare / Netlify): tải bản mới lên như cũ. Các máy đang mở tự nhận ra trong ~1 phút, lưu số đang nhập rồi tự tải lại.
export const AUTO_UPDATE_GUARD_KEY = "hni23_auto_update_guard";

// Nhận cả bản đầy đủ (const APP_VERSION = "V12.4") lẫn bản thu gọn JS (const APP_VERSION="V12.4").
export const APP_VERSION_IN_HTML_RE = /const APP_VERSION\s*=\s*"(V[\d.]+)"/;

export const CLOUD_CFG_STORAGE_KEY = "hni23_firebase_cloud_cfg_v1";

// Cấu hình Cloud lưu trên máy được XÁO TRỘN (không còn để lộ JSON trần khi mở F12 / sao chép localStorage).
// Lưu ý: cấu hình Firebase Web vốn không phải bí mật tuyệt đối — bảo vệ thật nằm ở Đăng nhập + Firebase Rules.
export const CLOUD_CFG_ENC_PREFIX = "hx1:";

export const CLOUD_BASE_MAP_PREFIX = "hni23_cloud_base_v1_";

export const CLOUD_CLIENT_ID = "cli_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);

export const FIREBASE_SDK_VER = "13.5.1";

export const PENDING_MONTH_RESETS_KEY = "hni23_pending_month_resets_v1";

export const PENDING_MONTH_PRUNES_KEY = "hni23_pending_month_prunes_v1";

export const PENDING_RESET_META_BASE_KEY = "hni23_pending_reset_meta_v1";

export const RECENTLY_RESET_META_BASE_KEY = "hni23_recently_reset_meta_v1";

export const PENDING_DIRTY_META_MONTHS_KEY = "hni23_dirty_meta_months_v1";

// "Máy dùng chung" — phiên Cloud chỉ sống trong tab hiện tại (SESSION), đóng trình duyệt là tự đăng xuất.
export const CLOUD_SHARED_MACHINE_KEY = "hni23_cloud_shared_machine_v1";

export const CLOUD_CONFLICT_STORAGE_KEY = "hni23_cloud_conflict_backups_v1";
export const CLOUD_CONFLICT_SEEN_KEY = "hni23_cloud_conflict_seen_v1";

// "Bản gốc tạm" của cấu hình tháng tạo mới trên máy (chưa từng đồng bộ) -> gộp 3 chiều đúng khi lần đầu kết nối Cloud,
// không còn để Cloud ghi đè mất danh sách NV / tồn đầu tháng / ngày lễ đã sửa lúc Offline.
export const META_PSEUDO_BASE_KEY = "hni23_meta_pseudo_base_v1";

export const CLOUD_BASE_EQ_DB_MARKER = "__EQ_DB__";

// Số vòng PBKDF2-SHA256 khi mã hóa mật khẩu trong file cấu hình Cloud (theo khuyến nghị OWASP).
// File cũ lưu kèm pinIter riêng nên vẫn giải mã đúng theo số vòng đã ghi trong file.
export const CLOUD_PIN_ITER = 600000;

export const CLOUD_VERIFIED_UID_KEY = "hni23_cloud_verified_uid_v1";

// Nhớ bản chiếu (dayPublic / daySlots) mà máy này vừa ghi để KHÔNG ghi lại nhánh không đổi.
// Trước đây mỗi lần Quản lý sửa 1 ô, app ghi lại dayPublic (~40 KB) và cả 9 nhánh daySlots dù chỉ 1 nhánh đổi.
//  • daySlots/$s: bỏ qua khi payload + slotMergedAt giống hệt lần ghi trước.
//  • dayPublic: bỏ qua khi chỉ khác slotMergedAt của những ô NV có daySlots được ghi trong CÙNG lượt
//    (máy NV luôn lấy max(dayPublic.slotMergedAt, daySlots.slotMergedAt) nên giá trị mới vẫn tới đủ).
// Bộ nhớ bị xóa khi máy khác sửa/xóa ngày đó, khi đổi phiên đăng nhập và tự hết hạn sau 5 phút để luôn tự lành.
export const CLOUD_PROJ_CACHE_TTL_MS = 5 * 60 * 1000;

// Bộ file đưa lên web: 11 file nền (index.html, app-core.js, sw.js, manifest.webmanifest, 4 biểu tượng, toroi.b64, hni-fonts.css, html2canvas.min.js) + 3 khối tải lười (chunk-reports.js, chunk-export.js, chunk-admin.js) = 14 file.
// App cài từ web chính là trang web đó (cùng địa chỉ) → dùng chung Cloud, tự lên bản mới khi web có bản mới.
export const HNI_PWA_ICON_SPECS = [
  { name: "icon-192.png", size: 192 },
  { name: "icon-512.png", size: 512 },
  { name: "icon-maskable-512.png", size: 512 },
  { name: "apple-touch-icon.png", size: 180 }
];

export const HNI_CHUNK_FILES = ["chunk-reports.js", "chunk-export.js", "chunk-admin.js"];

/** V23.2: phần lõi của app, nạp bằng thẻ #hniCoreScript. */
export const HNI_CORE_FILE = "app-core.js";

export const HNI_PWA_FILES = ["index.html", HNI_CORE_FILE, "sw.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "toroi.b64", "hni-fonts.css", "html2canvas.min.js", ...HNI_CHUNK_FILES];

// Công cụ tờ rơi (src/toroi/host.js): tờ rơi đang làm, và mẫu tiêu đề / dòng quảng cáo đồng bộ Cloud.
// Bản sao khóa mẫu tờ rơi cho đồng bộ Cloud; src/toroi/host.js (script riêng) giữ TOROI_PRESETS_KEY cùng giá trị.
/** V23.0: các tên đăng nhập (đã băm) từng vào được bằng email mặc định trên máy này, lần sau khỏi dò mã tạm. */
// V23.4: bản chiếu cho Nhân viên chưa chắc đã lên Cloud, chờ gửi lại
export const PROJ_RETRY_KEY = "hni23_proj_retry_v1";
export const DIRECT_LOGIN_IDS_KEY = "hni23_direct_login_ids_v1";
export const TOROI_PRESETS_STORAGE_KEY = "hni23_toroi_presets_v1";
