// Logo MB trên Giấy nộp tiền (V25.4): ảnh nằm ở khối tải lười. Lần vẽ phiếu đầu tiên tải ở nền rồi điền vào các phiếu đang có trên trang,
// các lần vẽ sau có ảnh ngay.
import { getMbSlipLogoSrc } from "../pure/mb-slip-logo.js";
import { swallow } from "./diag.js";

/** @returns {HTMLImageElement[]} */
function mbLogoImgs() { return Array.from(document.querySelectorAll("img.mbx-logo")); }

/** @param {string} src */
function fillMbLogos(src) {
  mbLogoImgs().forEach((img) => { if (!img.getAttribute("src")) img.setAttribute("src", src); });
}

/** Ảnh logo để ghi vào thuộc tính src; chưa tải xong thì trả về chuỗi rỗng và tự điền sau. */
export function mbLogoSrc() {
  /** @type {unknown} */
  const v = getMbSlipLogoSrc();
  if (typeof v === "string") return v;
  Promise.resolve(v).then((src) => fillMbLogos(String(src))).catch((/** @type {unknown} */ e) => swallow(e, "mb-logo"));
  return "";
}

/** Gọi trước khi in: điền logo còn thiếu. Trả về Promise khi ảnh chưa giải mã xong, null khi in được ngay. */
export function prepareMbLogosForPrint() {
  const src = mbLogoSrc();
  if (src) fillMbLogos(src);
  const waiting = mbLogoImgs().filter((img) => img.complete === false && typeof img.decode === "function");
  if (!waiting.length) return null;
  return Promise.all(waiting.map((img) => img.decode().catch((/** @type {unknown} */ e) => swallow(e, "mb-logo:decode"))));
}
