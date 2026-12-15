// Gom các module ES của app (src/js/modules/main.js và mọi file nó import) thành một khối script (IIFE) bằng esbuild.
// In kết quả ra stdout. Dùng bởi build.py và unit test (tests/helpers/main-script.js).
// Không thu gọn ở bước này: build.py --minify thu gọn cả index.html sau.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const res = buildSync({
  entryPoints: [path.join(ROOT, "src/js/modules/main.js")],
  bundle: true,
  format: "iife",
  platform: "browser",
  charset: "utf8",
  legalComments: "none",
  write: false,
  logLevel: "silent"
});
process.stdout.write(res.outputFiles[0].text);
