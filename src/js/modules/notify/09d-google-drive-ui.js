// @chunk admin
// V26.0: thẻ "Tự lưu lên Google Drive" (chỉ Admin): kết nối, kiểm tra, lưu ngay, ngắt. Việc lưu do Gateway làm (worker/src/18*.js).
import { getCloudStoreId, getSavedCloudConfig } from "../core/cloud-config.js";
import { blockIfNotRegion } from "../core/manager-guard.js";
import { uiConfirm } from "../core/ui-dialogs.js";
import { getGatewayPublicConfig } from "../core/gateway-config.js";
import { cloudUser } from "../state/session.js";
import { callHniCloudGateway } from "./09-gateway-notify-p2.js";

/** @typedef {{ ok?: boolean, error?: string, skipped?: string, job?: string }} DriveJob */
/** @typedef {{ configured?: boolean, connected?: boolean, email?: string, folderUrl?: string, lastReport?: string, lastBackup?: string, lastError?: string, redirectUri?: string, authUrl?: string, jobs?: DriveJob[], more?: boolean }} DriveStatus */

/** @param {string} color @param {string} text @param {{ href: string, label: string }} [link] */
function setDriveMsg(color, text, link) {
  const el = document.getElementById("gwDriveStatus");
  if (!el) return;
  el.style.color = color;
  el.textContent = text;
  if (!link || !/^https:\/\/(accounts|drive)\.google\.com\//.test(link.href)) return;
  const a = document.createElement("a");
  a.href = link.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = link.label;
  el.append(" ", a);
}

/** "2026-12-25" -> "25/12/2026" @param {string} [k] */
const showDate = (k) => (k ? k.split("-").reverse().join("/") : "chưa có");

/** @param {DriveStatus} st */
export function describeDriveStatus(st) {
  if (!st.configured) return { color: "#b45309", text: `⚠️ Gateway chưa có mã ứng dụng Google. Làm theo hướng dẫn cài Google Drive trước. Địa chỉ chuyển hướng cần khai báo: ${st.redirectUri || ""}` };
  if (!st.connected) return { color: "#b45309", text: "⚠️ Chưa kết nối. Bấm Kết nối Google Drive và chọn tài khoản Google sẽ chứa file." };
  const base = `Drive của ${st.email || "bạn"} • Báo cáo mới nhất: ${showDate(st.lastReport)} • Sao lưu mới nhất: ${showDate(st.lastBackup)}.`;
  return st.lastError ? { color: "#b91c1c", text: `✖ Lần lưu gần nhất bị lỗi: ${st.lastError} ${base}` } : { color: "#15803d", text: `✅ Đang tự lưu. ${base}` };
}

/** @param {DriveStatus} st @param {string} [extra] */
function showDriveStatus(st, extra) {
  const d = describeDriveStatus(st);
  setDriveMsg(d.color, extra ? `${d.text} ${extra}` : d.text, st.connected && st.folderUrl ? { href: st.folderUrl, label: "📂 Mở thư mục" } : undefined);
}

/** @param {string} action @param {string} waitText @param {(st: DriveStatus) => void} onDone */
async function runDriveAction(action, waitText, onDone) {
  if (blockIfNotRegion("Cài đặt Google Drive")) return;
  if (!cloudUser) { setDriveMsg("#b91c1c", "✖ Hãy đăng nhập Cloud bằng tài khoản Admin trước."); return; }
  if (!getGatewayPublicConfig().gatewayUrl) { setDriveMsg("#b91c1c", "✖ Chưa cài URL Cloud Gateway ở thẻ phía trên."); return; }
  setDriveMsg("#475569", waitText);
  try {
    onDone(await callHniCloudGateway("/api/admin/drive", "POST", { storeId: getCloudStoreId(getSavedCloudConfig()), action }));
  } catch (e) {
    setDriveMsg("#b91c1c", `✖ ${e instanceof Error ? e.message : String(e)}`);
  }
}

export async function checkGoogleDriveFromUI() {
  await runDriveAction("status", "⏳ Đang kiểm tra...", (st) => showDriveStatus(st));
}

// Mở trang Google bằng đường link để bấm: trình duyệt điện thoại hay chặn cửa sổ tự bật sau khi chờ mạng.
export async function connectGoogleDriveFromUI() {
  await runDriveAction("connect", "⏳ Đang chuẩn bị...", (st) => setDriveMsg("#1d4ed8",
    "Bấm vào đây, chọn tài khoản Google sẽ chứa file rồi bấm Cho phép (link dùng trong 15 phút). Xong thì quay lại bấm Kiểm tra:",
    { href: String(st.authUrl || ""), label: "👉 Mở trang cấp quyền của Google" }));
}

export async function saveToGoogleDriveNowFromUI() {
  await runDriveAction("run", "⏳ Đang lưu báo cáo hôm nay và bản sao lưu lên Drive...", (st) => {
    const empty = (st.jobs || []).some(j => j.skipped === "EMPTY_DAY");
    showDriveStatus(st, [empty ? "Hôm nay chưa có số liệu nên chưa tạo báo cáo." : "", st.more ? "Còn file của tháng cũ, app tự lưu tiếp từ 05:00 sáng." : ""].filter(Boolean).join(" "));
  });
}

export async function disconnectGoogleDriveFromUI() {
  if (blockIfNotRegion("Cài đặt Google Drive")) return;
  if (!(await uiConfirm("Ngắt kết nối Google Drive?\n\nApp sẽ ngừng tự lưu báo cáo và bản sao lưu lên Drive. Các file đã lưu vẫn còn nguyên trên Drive."))) return;
  await runDriveAction("disconnect", "⏳ Đang ngắt kết nối...", (st) => showDriveStatus(st));
}
