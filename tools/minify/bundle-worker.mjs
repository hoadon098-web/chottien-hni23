// V18.3: gom mã nguồn Cloudflare Worker (worker/src/index.js + các file nó import) thành 1 file ES module
// worker/hni23-gateway.js — đúng file wrangler deploy, unit test import, và có thể dán thẳng vào Cloudflare Dashboard.
// In kết quả ra stdout; build.py ghi ra file (CI báo lỗi nếu file đã commit khác bản gom mới).
// Không thu gọn (giữ tên hàm/biến dễ đọc khi xem lỗi trên Cloudflare); chú thích đầu file lấy từ worker/src/index.js.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const entry = path.join(ROOT, "worker/src/index.js");
const head = fs.readFileSync(entry, "utf8").match(/^\/\*\*[\s\S]*?\*\//);
if (!head) throw new Error("worker/src/index.js phải mở đầu bằng khối chú thích /** ... */ (dòng 2 ghi số phiên bản)");
const banner = `${head[0]}\n// FILE TỰ SINH — đừng sửa tay. Sửa trong worker/src/ rồi chạy: python3 build.py\n`;
const res = buildSync({
  absWorkingDir: ROOT,
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  charset: "utf8",
  legalComments: "none",
  banner: { js: banner },
  write: false,
  logLevel: "silent"
});
process.stdout.write(res.outputFiles[0].text);
