// V24.3: gửi lỗi chạy app của máy này lên Cloud để Admin xem.
import { getAppVersion } from "./01-core-dialogs-state.js";
import { firebaseSdk, needSdk } from "./app-globals.js";
import { getCloudStoreId, getSavedCloudConfig } from "./cloud-config.js";
import { swallow } from "./diag.js";
import { getCloudRole } from "./session-role.js";
import { fbDb, needDb } from "../state/cloud-sync.js";
import { clientErrFlushTimer, clientErrQueue, setClientErrFlushTimer } from "../state/core.js";
import { cloudUser, needUser } from "../state/session.js";

export function flushClientErrors() {
  if (!clientErrQueue.length) return;
  if (!fbDb || !cloudUser || !cloudUser.email || !firebaseSdk() || !needSdk().database) {
    if (!clientErrFlushTimer) setClientErrFlushTimer(setInterval(() => { try { flushClientErrors(); } catch (e) { swallow(e, "04-late-submits-audit-backup:410"); } }, 60000));
    return;
  }
  const storeId = getCloudStoreId(getSavedCloudConfig());
  const items = clientErrQueue.splice(0, clientErrQueue.length);
  items.forEach(it => {
    try {
      needDb().ref(`stores/${storeId}/clientErrors`).push().set({
        ts: needSdk().database.ServerValue.TIMESTAMP,
        at: Number(it.at) || 0,
        by: needUser().email,
        role: String(getCloudRole() || "").slice(0, 20),
        ver: String(getAppVersion()).slice(0, 20),
        msg: it.msg,
        where: it.where || "",
        stack: it.stack || "",
        ua: it.ua || ""
      }).catch(() => {});
    } catch (e) { swallow(e, "04-late-submits-audit-backup:428"); }
  });
  if (clientErrFlushTimer) { clearInterval(clientErrFlushTimer); setClientErrFlushTimer(null); }
}
