// V24.0: số phiên bản của Gateway = số phiên bản của app. Chỉ khai báo 1 chỗ: src/js/app-version.js.
import "../../src/js/app-version.js";

/** @type {string} */
export const GATEWAY_VERSION = /** @type {{ HNI_APP_VERSION?: string }} */ (globalThis).HNI_APP_VERSION || "";
