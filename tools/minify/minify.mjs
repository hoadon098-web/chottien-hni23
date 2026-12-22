// Dùng bởi build.py --minify: đọc JSON {"snippets": ["js...", ...]} từ stdin, trả JSON {"snippets": [...]} đã thu gọn.
// V23.2: thu gọn đủ (khoảng trắng + cú pháp + rút tên biến cục bộ). An toàn vì từ V18.0 app là module ES gom trong 1 IIFE:
// HTML gọi qua data-act-* (action-registry), tờ rơi / E2E gọi qua window.HNI (tên thuộc tính không bị đổi). Tên khai báo
// ở phạm vi toàn cục (APP_VERSION, ...) esbuild giữ nguyên khi không đặt `format`.
import { transformSync } from "esbuild";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const { snippets } = JSON.parse(input);
const out = snippets.map((code, i) => {
  try {
    return transformSync(code, { loader: "js", minify: true, target: "es2022", charset: "utf8", legalComments: "none" }).code.replace(/\n+$/, "");
  } catch (e) {
    throw new Error(`minify snippet #${i + 1} thất bại: ${e.message}`);
  }
});
process.stdout.write(JSON.stringify({ snippets: out }));
