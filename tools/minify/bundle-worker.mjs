// V18.3: gom mã nguồn Cloudflare Worker (worker/src/index.js + các file nó import) thành 1 file ES module
// worker/hni23-gateway.js — file tự sinh (không commit, V21.2): unit test import và để dán thẳng vào Cloudflare Dashboard. wrangler deploy thẳng từ worker/src/index.js.
// In kết quả ra stdout; hoặc truyền --check để kiểm tra khớp byte-với-byte với worker/hni23-gateway.js (CI / test).
// Không thu gọn (giữ tên hàm/biến dễ đọc khi xem lỗi trên Cloudflare); chú thích đầu file lấy từ worker/src/index.js.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const args = process.argv.slice(2);
const extraArgs = args.filter((a) => a !== "--check");
if (extraArgs.length > 0) {
  console.error(`Tham số không hợp lệ: ${extraArgs.join(" ")}. Chỉ hỗ trợ: node tools/minify/bundle-worker.mjs [--check]`);
  process.exitCode = 1;
} else {
  const check = args.includes("--check");
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const entry = path.join(ROOT, "worker/src/index.js");
  const outPath = path.join(ROOT, "worker/hni23-gateway.js");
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
  const bundledBuf = Buffer.from(res.outputFiles[0].contents);
  if (!check) {
    process.stdout.write(res.outputFiles[0].text);
  } else if (!fs.existsSync(outPath)) {
    console.error("Thiếu worker/hni23-gateway.js — chạy: python3 build.py");
    process.exitCode = 1;
  } else {
    const actualBuf = fs.readFileSync(outPath);
    if (!bundledBuf.equals(actualBuf)) {
      console.error("worker/hni23-gateway.js chưa khớp worker/src/ — chạy: python3 build.py");
      process.exitCode = 1;
    } else {
      console.log("worker/hni23-gateway.js khớp với worker/src/");
    }
  }
}
