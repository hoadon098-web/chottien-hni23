"use strict";
// V18.1: đọc nguồn đã chia nhỏ để test kiểm tra theo nội dung, không phụ thuộc cách chia file.
const fs = require("node:fs");
const path = require("node:path");

// Ghép mọi file .js trong 1 thư mục module (vd "render-views"), theo thứ tự tên file.
function readModuleDir(root, dirName) {
  const dir = path.join(root, "src/js/modules", dirName);
  return fs.readdirSync(dir).filter(f => f.endsWith(".js")).sort().map(f => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
}

// Đọc 1 khối CSS: file src/css/<name>.css hoặc thư mục src/css/<name>/ (ghép theo thứ tự tên).
function readCss(root, name) {
  const dir = path.join(root, "src/css", name);
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    return fs.readdirSync(dir).filter(f => f.endsWith(".css")).sort().map(f => fs.readFileSync(path.join(dir, f), "utf8")).join("");
  }
  return fs.readFileSync(dir + ".css", "utf8");
}

// Mọi file .css (kể cả trong thư mục con), trả về [{ name, css }].
function listCssFiles(root) {
  const base = path.join(root, "src/css");
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (e.name.endsWith(".css")) out.push({ name: path.relative(base, p), css: fs.readFileSync(p, "utf8") });
  } };
  walk(base);
  return out;
}

// V20.5: số phiên bản lấy từ src/js/app-version.js — nâng phiên bản không phải sửa tay trong test.
// Khớp số giữa app / Worker / package.json đã do scripts/release_tools.py check-version kiểm.
function readAppVersion(root) {
  const txt = fs.readFileSync(path.join(root, "src/js/app-version.js"), "utf8");
  const m = txt.match(/APP_VERSION\s*=\s*"(V\d+\.\d+)"/);
  if (!m) throw new Error("Không đọc được APP_VERSION trong src/js/app-version.js");
  return m[1];
}

// V24.1: thân trang chia mỗi hộp thoại 1 file trong src/html/body/, build.py ghép theo thứ tự tên file.
function listBodyHtmlFiles(root) {
  const d = path.join(root, "src/html/body");
  return fs.readdirSync(d).filter((f) => f.endsWith(".html")).sort().map((f) => path.join(d, f));
}
function readBodyHtml(root) {
  return listBodyHtmlFiles(root).map((f) => fs.readFileSync(f, "utf8")).join("");
}

module.exports = { readBodyHtml, listBodyHtmlFiles, readAppVersion, readModuleDir, readCss, listCssFiles };
