// Điểm vào của app. build.py gom file này và mọi module nó import bằng esbuild thành một khối script.
// Không còn cầu nối gắn hàm lên globalThis: phần ngoài khối module (nút bấm HTML, công cụ tờ rơi, kiểm thử E2E)
// chỉ dùng window.HNI (modules/app-api.js).
import { HNI } from "./app-api.js";
import { init, runLoadTimeSetup } from "./boot/boot.js";

window.HNI = HNI;
runLoadTimeSetup();
init();
