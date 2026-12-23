// V24.3: báo cáo dùng chung trên Cloud còn mới hay đã quá hạn.
import { getCloudNowMs } from "./cloud-clock.js";
import { SHARED_REPORT_MAX_AGE_MS } from "../pure/app-constants.js";

/** @param {HniSharedReport} rep */
export function isSharedReportFresh(rep) {
  const up = Number(rep && rep.uploadedAt) || 0;
  const nowMs = getCloudNowMs();
  return up > 0 && (nowMs - up) <= SHARED_REPORT_MAX_AGE_MS;
}
