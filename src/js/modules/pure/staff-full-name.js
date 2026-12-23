// V24.0: tên đầy đủ của nhân viên để hiện trên bảng, phiếu in và báo cáo.
import { extractBccsUserInfo, normalizeStr } from "./report-text.js";

/** * @param {number} idx @param {HniStaff | null} st */
export function getStaffFullDisplayName(st, idx) {
  if (!st) return "";
  if (st.fullName && String(st.fullName).trim()) return String(st.fullName).trim();
  const bccsInfo = extractBccsUserInfo(st.bccs || "");
  if (bccsInfo && bccsInfo.fullName) return bccsInfo.fullName.trim();
  const rawBccs = (st.bccs || "").trim();
  if (rawBccs) {
    const dashParts = rawBccs.split(/\s+-\s+/);
    if (dashParts.length > 1 && /[a-zA-ZÀ-ỹ]{2,}/.test(dashParts[dashParts.length - 1])) {
      return dashParts[dashParts.length - 1].trim();
    }
    if (!rawBccs.includes("|") && !rawBccs.includes("_") && /[a-zA-ZÀ-ỹ]{2,}/.test(rawBccs)) {
      return rawBccs;
    }
  }
  /** @type {Record<string, string>} */
  const shortMap = {
    "toán": "Lê Ngọc Toán",
    "thắng": "Phạm Văn Thắng",
    "trang": "Nguyễn Thu Trang",
    "dũng béo": "Chu Việt Dũng",
    "dũng": "Chu Việt Dũng",
    "phương": "Đinh Thanh Phương",
    "đức anh": "Nguyễn Đức Anh"
  };
  const lowName = normalizeStr(st.name || "");
  if (shortMap[lowName]) return shortMap[lowName];
  return (st.name || `Nhân viên ${idx + 1}`).trim();
}
