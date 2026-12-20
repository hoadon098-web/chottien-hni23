// V22.1: tách từ 05-login-gate-signout-p2.js để các module không còn vòng phụ thuộc (bỏ cổng core/ports.js).
// Gồm: dismissCloudVersionBanner
import { renderCloudVersionBanner } from "../print-export-storage/08-connect-sync-folder.js";
import { cloudRemoteVersionNotice, setCloudVersionBannerDismissed } from "../state/cloud-sync.js";

export function dismissCloudVersionBanner() {
  setCloudVersionBannerDismissed(cloudRemoteVersionNotice);
  renderCloudVersionBanner();
}
