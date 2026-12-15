// Dùng bởi build.py --minify: đọc JSON {"snippets": ["js...", ...]} từ stdin, trả JSON {"snippets": [...]} đã thu gọn.
// Chỉ minifyWhitespace (bỏ khoảng trắng + chú thích). KHÔNG đổi tên hàm/biến và KHÔNG bỏ code "không dùng",
// vì các file trong src/js dùng chung phạm vi toàn cục, HTML gọi hàm qua onclick="..." và E2E gọi hàm theo tên.
import { transformSync } from "esbuild";

let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const { snippets } = JSON.parse(input);
const out = snippets.map((code, i) => {
  try {
    return transformSync(code, { loader: "js", minifyWhitespace: true, charset: "utf8", legalComments: "none" }).code.replace(/\n+$/, "");
  } catch (e) {
    throw new Error(`minify snippet #${i + 1} thất bại: ${e.message}`);
  }
});
process.stdout.write(JSON.stringify({ snippets: out }));
