// V24.0: module lá — tải một nội dung về máy thành file.

/** @param {string | Uint8Array} content @param {string} filename @param {string} mime */
export function downloadBlobFile(content, filename, mime) {
  const blob = new Blob([/** @type {BlobPart} */ (content)], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
