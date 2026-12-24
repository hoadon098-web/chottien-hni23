// V25.4: chuyển phần ít dùng sang khối tải lười — khối này gọi khối khác phải qua đúng chunk-loader.js của khối chính,
// logo MB tự điền khi khối tải xong.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createSandbox } = require("./helpers/m2-sandbox.js");

const BUNDLER = pathToFileURL(path.resolve(__dirname, "../tools/minify/bundle-modules.mjs")).href;

test("V25.4: khối tải lười không gom riêng chunk-loader.js, khối chính không còn phần đã chuyển", async () => {
  const { buildChunksBundle } = await import(BUNDLER);
  const { core, chunks } = await buildChunksBundle();
  const LOADER_MARK = "nạp xong nhưng không đăng ký hàm";
  assert.ok(core.includes(LOADER_MARK), "chunk-loader.js phải nằm ở khối chính");
  for (const [name, code] of Object.entries(chunks)) {
    assert.ok(!code.includes(LOADER_MARK), `${name} gom thêm một bản chunk-loader.js: gọi sang khối khác sẽ báo lỗi`);
  }
  const moved = [
    ["chunk-export.js", "ĐỦ ${files.length} file"], ["chunk-export.js", "MB_SLIP_LOGO_SRC"],
    ["chunk-admin.js", "KIỂM TRA NHANH 31 NGÀY"], ["chunk-admin.js", "Nộp gộp nhiều ngày — giấy nộp tiền"],
    ["chunk-admin.js", "🔁 Người mới vào thay"], ["chunk-admin.js", "🔑 Đổi mật khẩu mở file"], ["chunk-admin.js", "🔑 Đổi mật khẩu Nhân sự"]
  ];
  for (const [name, mark] of moved) {
    assert.ok(chunks[name].includes(mark), `${name} thiếu "${mark}"`);
    assert.ok(!core.includes(mark), `khối chính vẫn còn "${mark}"`);
  }
});

test("V25.4: in phiếu nộp MB chờ logo giải mã xong", async (t) => {
  const sb = createSandbox();
  t.after(() => sb.__clearTimers());
  const src = sb.mbLogoSrc();
  assert.match(src, /^data:image\/png;base64,/);
  /** @type {Record<string, string>} */
  const attrs = {};
  let decoded = 0;
  const img = { complete: false, getAttribute: (k) => attrs[k] || "", setAttribute: (k, v) => { attrs[k] = v; }, decode: async () => { decoded++; } };
  sb.document.querySelectorAll = (sel) => (sel === "img.mbx-logo" ? [img] : []);
  await sb.prepareMbLogosForPrint();
  assert.equal(attrs.src, src);
  assert.equal(decoded, 1);
  img.complete = true;
  assert.equal(sb.prepareMbLogosForPrint(), null, "logo đã sẵn thì in ngay, không chờ");
});
