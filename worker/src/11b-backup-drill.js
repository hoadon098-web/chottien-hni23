// V24.4: diễn tập khôi phục — đọc lại bản sao lưu trên R2, đếm ngày hỏng / tháng thiếu và báo kết quả (tách từ 11-backup-r2.js).
import { BACKUP_PREFIX } from "./01-config-http.js";
import { rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { dispatchToChannels, getEffectiveChannelConfig } from "./04-notify-channels.js";

async function gunzipToText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
async function readR2Bytes(obj) {
  if (!obj) return null;
  if (typeof obj.arrayBuffer === "function") return new Uint8Array(await obj.arrayBuffer());
  if (obj.v) return obj.v instanceof Uint8Array ? Uint8Array.from(obj.v) : new Uint8Array(obj.v);
  return null;
}

function validateMonthDays(monthObj, out) {
  const days = monthObj && monthObj.days;
  const keys = Array.isArray(days) ? days.map((x, i) => (x ? i : null)).filter(x => x !== null) : Object.keys(days || {});
  for (const dk of keys) {
    const node = Array.isArray(days) ? days[dk] : days[dk];
    if (!node) continue;
    out.days++;
    if (node.payload !== undefined) {
      try { JSON.parse(node.payload); } catch { out.badDays++; }
    }
  }
}

// V14.2 / V19.5: DIỄN TẬP KHÔI PHỤC — hỗ trợ cả bản cũ (<date>.json.gz) và bản chia theo tháng (<date>/manifest.json.gz + months/*.json.gz),
// nhận cả dạng tham số object ({ bucket, key, prefix, dateKey, storeId, live }) lẫn dạng vị trí (bucket, prefix, dateKey, opts).
/**
 * @overload
 * @param {{ bucket?: R2Bucket, key?: string, prefix?: string, dateKey?: string, storeId?: string, live?: unknown }} opts
 * @returns {Promise<any>}
 */
/**
 * @overload
 * @param {R2Bucket} bucket
 * @param {string} [prefixArg]
 * @param {string} [dateKeyArg]
 * @param {{ key?: string, storeId?: string, live?: unknown }} [optsArg]
 * @returns {Promise<unknown>}
 */
/**
 * @param {any} arg1
 * @param {string} [prefixArg]
 * @param {string} [dateKeyArg]
 * @param {{ key?: string, storeId?: string, live?: unknown }} [optsArg]
 */
export async function verifyBackupRestorable(arg1, prefixArg, dateKeyArg, optsArg) {
  let bucket;
  let key;
  let prefix;
  let dateKey;
  let storeId;
  let live;
  if (arg1 && typeof arg1 === "object" && Object.prototype.hasOwnProperty.call(arg1, "bucket")) {
    ({ bucket, key, prefix, dateKey, storeId, live } = arg1);
  } else {
    bucket = arg1;
    prefix = prefixArg;
    dateKey = dateKeyArg;
    const o = (optsArg && typeof optsArg === "object") ? optsArg : {};
    key = o.key;
    storeId = o.storeId;
    live = o.live;
  }

  const cleanPrefix = String(prefix || "").replace(/\/+$/, "");
  const cleanDate = String(dateKey || "").replace(/^\/+/, "");
  if (!storeId && cleanPrefix.startsWith(`${BACKUP_PREFIX}/`)) {
    storeId = cleanPrefix.slice(BACKUP_PREFIX.length + 1).split("/")[0] || "";
  }

  const out = { storeId: storeId || "", key: key || "", ok: false, months: 0, days: 0, badDays: 0, missingMonths: [], error: "" };
  try {
    if (!bucket || typeof bucket.get !== "function") {
      out.error = "Không đọc được file trên R2";
      return out;
    }

    let obj = null;
    if (key) {
      obj = await bucket.get(key);
    } else if (cleanPrefix && cleanDate) {
      const manifestKey = `${cleanPrefix}/${cleanDate}/manifest.json.gz`;
      const legacyKey = `${cleanPrefix}/${cleanDate}.json.gz`;
      obj = await bucket.get(manifestKey);
      if (obj) {
        key = manifestKey;
      } else {
        key = legacyKey;
        obj = await bucket.get(legacyKey);
      }
      out.key = key;
    }

    const bytes = await readR2Bytes(obj);
    if (!bytes || !bytes.length) { out.error = "Không đọc được file trên R2"; return out; }
    const json = JSON.parse(await gunzipToText(bytes));
    const expectedStoreId = storeId || (typeof json?.storeId === "string" ? json.storeId : "");
    if (!json || json.__hni23_backup !== true || !expectedStoreId || json.storeId !== expectedStoreId || !json.data || typeof json.data !== "object") {
      out.error = "File không đúng định dạng sao lưu HNI23"; return out;
    }
    if (!out.storeId) out.storeId = expectedStoreId;

    const isSplit = json.format === "split-v2" || Array.isArray(json.months) || String(key).endsWith("/manifest.json.gz");
    const liveMonths = live && live.months && typeof live.months === "object" ? Object.keys(live.months) : [];

    if (isSplit) {
      const entries = Array.isArray(json.months) ? json.months : [];
      const manifestDir = (cleanPrefix && cleanDate)
        ? `${cleanPrefix}/${cleanDate}`
        : (String(key || "").endsWith("/manifest.json.gz") ? String(key).slice(0, -"/manifest.json.gz".length) : "");
      const verifiedMonths = new Set();
      for (const entry of entries) {
        const mk = entry && typeof entry === "object" ? String(entry.monthKey || "") : String(entry || "");
        const validMk = Boolean(mk && !mk.includes("/") && mk !== "." && mk !== "..");
        const mKey = (entry && typeof entry === "object" && entry.key)
          ? String(entry.key)
          : (manifestDir && validMk ? `${manifestDir}/months/${mk}.json.gz` : "");
        if (!validMk || !mKey) {
          out.error = "Manifest sao lưu thiếu thông tin tháng";
          return out;
        }
        const mObj = await bucket.get(mKey);
        const mBytes = await readR2Bytes(mObj);
        if (!mBytes || !mBytes.length) {
          out.error = `Thiếu file tháng ${mk} trên R2`;
          return out;
        }
        const mJson = JSON.parse(await gunzipToText(mBytes));
        let monthData;
        if (mJson && mJson.__hni23_backup_month === true) {
          if (mJson.storeId !== expectedStoreId || mJson.monthKey !== mk || !mJson.data || typeof mJson.data !== "object") {
            out.error = `File tháng ${mk} không đúng định dạng sao lưu HNI23`;
            return out;
          }
          monthData = mJson.data;
        } else if (mJson && typeof mJson === "object" && !Array.isArray(mJson)) {
          if ((mJson.storeId !== undefined && expectedStoreId && mJson.storeId !== expectedStoreId)
            || (mJson.monthKey !== undefined && mJson.monthKey !== mk)) {
            out.error = `File tháng ${mk} không đúng định dạng sao lưu HNI23`;
            return out;
          }
          monthData = mJson;
        } else {
          out.error = `File tháng ${mk} không đọc được`;
          return out;
        }
        out.months++;
        verifiedMonths.add(mk);
        validateMonthDays(monthData, out);
      }
      out.missingMonths = liveMonths.filter(mk => !verifiedMonths.has(mk));
    } else {
      const months = (json.data.months && typeof json.data.months === "object") ? json.data.months : {};
      out.months = Object.keys(months).length;
      for (const mk of Object.keys(months)) {
        validateMonthDays(months[mk], out);
      }
      out.missingMonths = liveMonths.filter(mk => !hasOwnKey(months, mk));
    }

    if (!out.months) out.error = "Bản sao lưu không có tháng nào";
    else if (out.badDays) out.error = `${out.badDays} ngày không đọc được`;
    else if (out.missingMonths.length) out.error = `Thiếu tháng ${out.missingMonths.join(", ")} so với dữ liệu đang chạy`;
    out.ok = !out.error;
  } catch (e) {
    out.error = `Lỗi giải nén / đọc: ${String((e && e.message) || e).slice(0, 120)}`;
  }
  return out;
}
function hasOwnKey(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }
export function buildBackupDrillText(storeName, vn, r) {
  const mStr = `${String(vn.month).padStart(2, "0")}/${vn.year}`;
  if (r.ok) {
    return [`✅ KIỂM TRA KHÔI PHỤC SAO LƯU THÁNG ${mStr} — ${storeName}`,
      `File ${String(r.key).split("/").pop()} trên R2 đọc lại được: ${r.months} tháng, ${r.days} ngày dữ liệu, 0 lỗi.`,
      "Khi cần khôi phục: làm theo mục Khôi phục trong worker/README.md."].join("\n");
  }
  return [`🚨 KIỂM TRA KHÔI PHỤC SAO LƯU THÁNG ${mStr} THẤT BẠI — ${storeName}`,
    `File: ${String(r.key || "").split("/").pop() || "—"}`,
    `Lỗi: ${r.error}`,
    "Bản sao lưu có thể không dùng được khi cần. Hãy kiểm tra R2 / Worker sớm."].join("\n");
}
/**
 * @param {{ env: WorkerEnv, bucket: R2Bucket, accessToken: string, storeId: string, key: string, live: unknown, vn: any, nowMs: number, deps?: WorkerDeps }} opts
 */
export async function runBackupDrillForStore({ env, bucket, accessToken, storeId, key, live, vn, nowMs, deps }) {
  const dedupeKey = `r2_drill_${vn.year}_${vn.month}`;
  const sent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (sent && sent.ok) return { storeId, skipped: "DRILL_DONE" };
  const r = await verifyBackupRestorable({ bucket, key, storeId, live });
  let secPubReadFailed = false;
  const rawSecPub = await rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => {
    secPubReadFailed = true;
    return null;
  });
  const secPub = unwrapRtdbPayload(rawSecPub);
  const pubCfg = (secPub && secPub.gatewayCfg) || (rawSecPub && rawSecPub.gatewayCfg) || {};
  let channels = [];
  if (pubCfg.notifyEnabled) {
    const secCfg = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySecrets`, null, deps).catch(() => null);
    const storeName = String(pubCfg.storeName || storeId);
    channels = await dispatchToChannels(getEffectiveChannelConfig(env, pubCfg, secCfg), {
      storeId, storeName, eventType: "r2_drill", title: "Kiểm tra khôi phục sao lưu", text: buildBackupDrillText(storeName, vn, r), sentAt: new Date(nowMs).toISOString()
    }, deps);
  }
  // Đọc securityPublic lỗi tạm thời -> chưa biết có bật thông báo hay không: KHÔNG đóng dấu notifySent để lượt Cron sau thử lại.
  const notifyOk = !secPubReadFailed && (!pubCfg.notifyEnabled || channels.some(c => c.ok));
  if (notifyOk) {
    await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
      method: "PUT",
      body: { ok: true, eventType: "r2_drill", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), drillOk: r.ok, months: r.months, days: r.days, error: r.error || "", channels: channels.map(c => ({ channel: c.channel, ok: c.ok })) }
    }, deps).catch(() => {});
  }
  return { storeId, drill: true, ...r };
}
