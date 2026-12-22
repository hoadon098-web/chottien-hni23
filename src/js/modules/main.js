// Điểm vào của app. build.py gom file này và mọi module nó import bằng esbuild thành một khối script.
// Không còn cầu nối gắn hàm lên globalThis: phần ngoài khối module (nút bấm HTML, công cụ tờ rơi, kiểm thử E2E)
// chỉ dùng window.HNI (modules/app-api.js).
// V22.1: không còn cổng gọi ngược (core/ports.js đã bỏ): các module import thẳng nhau theo đồ thị không vòng,
// tầng dưới báo tầng trên qua tín hiệu core/signals.js.
import { HNI } from "./app-api.js";
import { init, runLoadTimeSetup } from "./boot/app-init.js";
import { reloadIfPageAndCoreMismatch } from "./boot/core-version-guard.js";

window.HNI = HNI;
if (!reloadIfPageAndCoreMismatch()) {
  runLoadTimeSetup();
  init();
}
