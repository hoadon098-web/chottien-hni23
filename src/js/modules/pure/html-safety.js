// V18.4: LUẬT LỌC CHUỖI HTML trước khi chèn vào trang (dùng bởi modules/core/safe-html.js).
// Lớp bảo vệ thứ hai sau escXml(): kể cả khi một chỗ lỡ quên thoát ký tự, chuỗi HTML có thẻ chạy code
// (<script>, <iframe>...), thuộc tính on...= hay đường dẫn javascript: cũng bị gỡ trước khi vào trang.
// Thuộc tính data-act-* (nút bấm của app, xem core/ui-actions.js) được giữ nguyên.

// Thẻ có thể chạy code / nạp trang khác / đổi địa chỉ gốc của trang.
const UNSAFE_TAGS = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "base", "meta", "link", "portal"]);
// Thuộc tính chứa đường dẫn.
const URL_ATTRS = new Set(["href", "src", "action", "formaction", "xlink:href", "poster", "background", "data", "codebase", "cite"]);
const SAFE_DATA_URL = /^data:image\/(png|jpe?g|gif|webp|bmp|svg\+xml|x-icon)[;,]/;

/** Thẻ có thể chạy code / nạp trang khác? @param {unknown} tagName @returns {boolean} */
export function isUnsafeHtmlTag(tagName) {
  return UNSAFE_TAGS.has(String(tagName || "").toLowerCase());
}

/** @param {unknown} value @returns {boolean} */
function isUnsafeUrlValue(value) {
  // Trình duyệt bỏ qua khoảng trắng / ký tự điều khiển khi đọc giao thức ("java\tscript:" vẫn chạy) -> bỏ chúng trước khi so.
  const v = String(value || "").replace(/[\u0000- \u007f-\u009f]+/g, "").toLowerCase();
  if (/^(javascript|vbscript):/.test(v)) return true;
  return v.startsWith("data:") && !SAFE_DATA_URL.test(v);
}

/** @param {string} ch @returns {boolean} */
function isAsciiWs(ch) {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\r";
}

/** Thuộc tính nguy hiểm (on..., srcdoc, javascript:, data: không phải ảnh)? @param {unknown} name @param {unknown} value @returns {boolean} */
export function isUnsafeHtmlAttr(name, value) {
  const n = String(name || "").toLowerCase();
  if (n.startsWith("on") || n === "srcdoc") return true;
  if (n === "srcset") {
    // WHATWG HTML5 §4.8.4.2.1: tách từng ứng viên URL + descriptor để không bị chuỗi data:...; nuốt ứng viên kế tiếp.
    const str = String(value || "");
    const len = str.length;
    let pos = 0;
    while (pos < len) {
      while (pos < len && (isAsciiWs(str[pos]) || str[pos] === ",")) pos++;
      if (pos >= len) break;
      const candStart = pos;
      while (pos < len && !isAsciiWs(str[pos])) pos++;
      const urlSlice = str.slice(candStart, pos);
      if (urlSlice.endsWith(",")) {
        const url = urlSlice.replace(/,+$/, "");
        if (isUnsafeUrlValue(url)) return true;
        continue;
      }
      let candEnd = pos;
      /** @type {"inDescriptor" | "inParens" | "afterParens"} */
      let state = "inDescriptor";
      while (pos < len) {
        const ch = str[pos];
        if (state === "inDescriptor") {
          if (ch === "(") {
            state = "inParens";
          } else if (ch === ",") {
            candEnd = pos;
            pos++;
            break;
          }
          pos++;
        } else if (state === "inParens") {
          if (ch === ")") state = "afterParens";
          pos++;
        } else {
          state = "inDescriptor";
        }
        if (pos === len) candEnd = len;
      }
      const rawCand = str.slice(candStart, candEnd);
      if (isUnsafeUrlValue(urlSlice) || isUnsafeUrlValue(rawCand)) return true;
    }
    return false;
  }
  if (!URL_ATTRS.has(n)) return false;
  return isUnsafeUrlValue(value);
}
