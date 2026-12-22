// Sao lưu hằng đêm lên Cloudflare R2, cảnh báo dung lượng, diễn tập khôi phục.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). wrangler deploy thẳng từ worker/src/index.js; build.py gom bản worker/hni23-gateway.js (không commit) cho unit test.
import { BACKUP_PREFIX, DEFAULT_BACKUP_HOUR_VN, DEFAULT_BACKUP_KEEP_DAYS, getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { dispatchToChannels, getEffectiveChannelConfig } from "./04-notify-channels.js";
import { discoverCronStoreIds, getVietnamDateParts, parseFiniteIntOpt } from "./07-cron-eod.js";
import { loadStoreNotifyCfg } from "./10-telegram-bot.js";

// ==================== Sao lưu hằng đêm lên Cloudflare R2 ====================
// Chạy trong Cron 15 phút/lần; chỉ làm việc trong giờ BACKUP_HOUR_VN (mặc định 03:00–03:59 giờ VN)
// và mỗi cửa hàng chỉ 1 bản/ngày (đã có file thì bỏ qua). Giữ BACKUP_KEEP_DAYS ngày gần nhất.
export const BACKUP_EXCLUDED_TOP_KEYS = new Set(["backups", "backupIndex", "aliasRate"]);

export function backupDateKeyFor(vn) {
  return `${vn.year}-${String(vn.month).padStart(2, "0")}-${String(vn.day).padStart(2, "0")}`;
}

export function backupKeyFor(storeId, vn) {
  return `${BACKUP_PREFIX}/${storeId}/${backupDateKeyFor(vn)}.json.gz`;
}

export function backupPrefixFor(storeId, vn) {
  return `${BACKUP_PREFIX}/${storeId}/${backupDateKeyFor(vn)}`;
}

export function backupManifestKeyFor(storeId, vn) {
  return `${backupPrefixFor(storeId, vn)}/manifest.json.gz`;
}

export function backupMonthKeyFor(storeId, vn, mk) {
  return `${backupPrefixFor(storeId, vn)}/months/${mk}.json.gz`;
}

export function backupKeysToPrune(keys, storeId, vn, keepDays) {
  const keep = Math.max(1, Number(keepDays) || DEFAULT_BACKUP_KEEP_DAYS);
  const todayUtc = Date.UTC(vn.year, vn.month - 1, vn.day);
  const escStore = String(storeId || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${BACKUP_PREFIX}/${escStore}/(\\d{4})-(\\d{2})-(\\d{2})(?:\\.json\\.gz|/(?:manifest\\.json\\.gz|months/[^/]+\\.json\\.gz))$`);
  return (Array.isArray(keys) ? keys : []).filter(k => {
    const m = re.exec(k);
    if (!m) return false;
    const ageDays = Math.round((todayUtc - Date.UTC(+m[1], +m[2] - 1, +m[3])) / 86400000);
    return ageDays >= keep;
  });
}

// Cảnh báo dung lượng R2 qua Telegram/Zalo: gói miễn phí của Cloudflare R2 là 10 GB lưu trữ mỗi tháng.
// Báo 1 lần/tháng cho mỗi mức (mặc định 80% và 100% của BACKUP_QUOTA_GB = 10).
const DEFAULT_BACKUP_QUOTA_GB = 10;
const BACKUP_WARN_LEVELS = [80, 100];
const MAX_R2_LIST_PAGES = 10000;

/**
 * @param {R2Bucket} bucket
 * @param {string} [prefix]
 */
async function listAllBucketKeys(bucket, prefix) {
  const keys = [];
  let cursor;
  for (let page = 0; page < MAX_R2_LIST_PAGES; page++) {
    const opts = prefix ? { prefix, limit: 1000 } : { limit: 1000 };
    if (cursor) opts.cursor = cursor;
    const res = await bucket.list(opts);
    for (const o of (res && res.objects) || []) {
      if (o && o.key) keys.push(o.key);
    }
    if (!res || !res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }
  return keys;
}

/** @param {R2Bucket} bucket */
export async function sumBucketBytes(bucket) {
  let total = 0;
  let count = 0;
  let cursor;
  for (let page = 0; page < MAX_R2_LIST_PAGES; page++) {
    const res = await bucket.list(cursor ? { cursor, limit: 1000 } : { limit: 1000 });
    for (const o of (res && res.objects) || []) {
      total += Number(o.size) || 0;
      count++;
    }
    if (!res || !res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }
  return { bytes: total, count };
}

export function quotaLevelReached(bytes, quotaGb) {
  const quotaBytes = Math.max(0.001, Number(quotaGb) || DEFAULT_BACKUP_QUOTA_GB) * 1024 ** 3;
  const pct = (bytes / quotaBytes) * 100;
  let level = 0;
  BACKUP_WARN_LEVELS.forEach(l => { if (pct >= l) level = l; });
  return { pct, level };
}

function fmtBytesVi(n) {
  const v = Number(n) || 0;
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2).replace(".", ",")} GB`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1).replace(".", ",")} MB`;
  return `${Math.round(v / 1024)} KB`;
}

export function buildQuotaWarnText({ storeName, bytes, count, quotaGb, pct, level, keepDays }) {
  return [
    `${level >= 100 ? "🚨" : "⚠️"} DUNG LƯỢNG SAO LƯU R2 ${level >= 100 ? "ĐÃ ĐẦY" : "SẮP ĐẦY"} — ${storeName}`,
    `💾 Đang dùng ${fmtBytesVi(bytes)} / ${quotaGb} GB (${Math.round(pct)}%) • ${count} file`,
    level >= 100
      ? "Vượt gói miễn phí 10 GB của Cloudflare R2: phần vượt sẽ bị tính phí."
      : "Sắp vượt gói miễn phí 10 GB của Cloudflare R2.",
    `Cách giảm: đặt biến Worker BACKUP_KEEP_DAYS nhỏ hơn (đang giữ ${keepDays} ngày) hoặc xóa bớt file cũ trong bucket.`
  ].join("\n");
}

/**
 * @param {{ env: WorkerEnv, bucket: R2Bucket, accessToken: string, storeIds: string[], vn: any, nowMs: number, deps?: WorkerDeps }} opts
 */
async function checkBackupQuota({ env, bucket, accessToken, storeIds, vn, nowMs, deps }) {
  const quotaGb = Number(env && env.BACKUP_QUOTA_GB) || DEFAULT_BACKUP_QUOTA_GB;
  const { bytes, count } = await sumBucketBytes(bucket);
  const { pct, level } = quotaLevelReached(bytes, quotaGb);
  const out = { bytes, count, pct: Math.round(pct * 10) / 10, level, sent: [] };
  if (!level) return out;
  const keepDays = parseFiniteIntOpt(env && env.BACKUP_KEEP_DAYS) ?? DEFAULT_BACKUP_KEEP_DAYS;
  for (const storeId of storeIds) {
    const dedupeKey = `r2_quota_${vn.year}_${vn.month}_p${level}`;
    const already = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
    if (already && already.ok) continue;
    const { pubCfg, channelCfg } = await loadStoreNotifyCfg(env, accessToken, storeId, deps);
    if (!pubCfg.notifyEnabled) continue;
    const storeName = String(pubCfg.storeName || storeId);
    const results = await dispatchToChannels(channelCfg, {
      storeId,
      storeName,
      eventType: "r2_quota",
      title: "Dung lượng sao lưu R2",
      text: buildQuotaWarnText({ storeName, bytes, count, quotaGb, pct, level, keepDays }),
      sentAt: new Date(nowMs).toISOString()
    }, deps);
    if (results.some(r => r.ok)) {
      await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
        method: "PUT",
        body: { ok: true, eventType: "r2_quota", by: "worker-cron", level, bytes, sentAt: new Date(nowMs).toISOString() }
      }, deps).catch(() => {});
      out.sent.push(storeId);
    }
  }
  return out;
}

async function gzipText(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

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
async function runBackupDrillForStore({ env, bucket, accessToken, storeId, key, live, vn, nowMs, deps }) {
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

/**
 * @param {(ScheduledEvent | { hniBackupRetry?: boolean }) | null} event hniBackupRetry = chạy bù ngoài giờ (15-cron-backup-watch.js)
 * @param {WorkerEnv} [env]
 * @param {WorkerDeps} [deps]
 */
export async function runScheduledBackup(event, env, deps) {
  const bucket = env && env.BACKUP_BUCKET;
  if (!bucket || typeof bucket.put !== "function") return { ok: false, skipped: "NO_BUCKET" };
  const hasSA = Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
  if (!hasSA) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };

  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const backupHour = parseFiniteIntOpt(env && env.BACKUP_HOUR_VN) ?? DEFAULT_BACKUP_HOUR_VN;
  if (vn.hour !== backupHour && !(event && "hniBackupRetry" in event)) return { ok: true, skipped: "NOT_BACKUP_HOUR" };

  const accessToken = await getGoogleAccessToken(env, deps);
  const storeIds = await discoverCronStoreIds(env, accessToken, deps);
  const keepDays = parseFiniteIntOpt(env && env.BACKUP_KEEP_DAYS) ?? DEFAULT_BACKUP_KEEP_DAYS;
  const done = [];
  const dateKey = backupDateKeyFor(vn);
  const nowIso = new Date(nowMs).toISOString();

  for (const storeId of storeIds) {
    const manifestKey = backupManifestKeyFor(storeId, vn);
    const legacyKey = backupKeyFor(storeId, vn);
    try {
      const hasManifest = Boolean(await bucket.head(manifestKey));
      const hasLegacy = !hasManifest && Boolean(await bucket.head(legacyKey));
      if (hasManifest || hasLegacy) {
        const existingKey = hasManifest ? manifestKey : legacyKey;
        done.push({ storeId, skipped: "ALREADY_BACKED_UP", key: existingKey });
        if (vn.day === 1) {
          try {
            const live = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps).catch(() => null);
            const liveMonths = await rtdbRequest(env, accessToken, `stores/${storeId}/months`, { shallow: true }, deps).catch(() => null);
            const drill = await runBackupDrillForStore({ env, bucket, accessToken, storeId, key: existingKey, live: live ? { months: liveMonths || {} } : null, vn, nowMs, deps });
            if (!drill.skipped) done.push(drill);
          } catch (e) { console.warn("backup drill lỗi", storeId, e && e.message); }
        }
        continue;
      }

      const topShallow = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps);
      if (!topShallow || typeof topShallow !== "object") {
        done.push({ storeId, skipped: "EMPTY_STORE" });
        continue;
      }
      const topKeys = Object.keys(topShallow).filter(Boolean);
      const excludedKeys = topKeys.filter(k => BACKUP_EXCLUDED_TOP_KEYS.has(k));
      const fetchKeys = topKeys.filter(k => !BACKUP_EXCLUDED_TOP_KEYS.has(k));
      if (!fetchKeys.length) {
        done.push({ storeId, skipped: "EMPTY_STORE" });
        continue;
      }

      // Đọc & nén tuần tự từng tháng (giữ RAM tối đa 1 tháng mỗi lúc, tránh vượt trần 128 MB của Worker).
      const monthEntries = [];
      let monthKeys = [];
      let totalRawBytes = 0;
      let totalGzBytes = 0;

      if (fetchKeys.includes("months")) {
        const monthsShallow = await rtdbRequest(env, accessToken, `stores/${storeId}/months`, { shallow: true }, deps);
        monthKeys = (monthsShallow && typeof monthsShallow === "object")
          ? Object.keys(monthsShallow).filter(mk => mk && !mk.includes("/") && mk !== "." && mk !== "..").sort()
          : [];
        for (const mk of monthKeys) {
          const monthVal = await rtdbRequest(env, accessToken, `stores/${storeId}/months/${encodeURIComponent(mk)}`, null, deps);
          if (monthVal === null || monthVal === undefined) continue;
          const mKey = backupMonthKeyFor(storeId, vn, mk);
          const mJson = JSON.stringify({
            __hni23_backup_month: true,
            storeId,
            path: `stores/${storeId}/months/${mk}`,
            monthKey: mk,
            createdAt: nowIso,
            data: monthVal
          });
          const mGz = await gzipText(mJson);
          await bucket.put(mKey, mGz, {
            httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
            customMetadata: { storeId, monthKey: mk, rawBytes: String(mJson.length) }
          });
          totalRawBytes += mJson.length;
          totalGzBytes += mGz.length;
          monthEntries.push({ monthKey: mk, key: mKey, rawBytes: mJson.length, gzBytes: mGz.length });
        }
      }

      const nonMonthData = {};
      for (const k of fetchKeys) {
        if (k === "months") continue;
        const val = await rtdbRequest(env, accessToken, `stores/${storeId}/${encodeURIComponent(k)}`, null, deps);
        if (val !== null && val !== undefined) nonMonthData[k] = val;
      }

      // Ghi manifest SAU CÙNG làm dấu hoàn tất nguyên tử cho bản sao lưu ngày.
      const manifestJson = JSON.stringify({
        __hni23_backup: true,
        format: "split-v2",
        storeId,
        path: `stores/${storeId}`,
        dateKey,
        createdAt: nowIso,
        excludedKeys,
        months: monthEntries,
        data: nonMonthData
      });
      const manifestGz = await gzipText(manifestJson);
      await bucket.put(manifestKey, manifestGz, {
        httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
        customMetadata: { storeId, format: "split-v2", rawBytes: String(manifestJson.length) }
      });
      totalRawBytes += manifestJson.length;
      totalGzBytes += manifestGz.length;

      const allKeys = await listAllBucketKeys(bucket, `${BACKUP_PREFIX}/${storeId}/`);
      const prune = backupKeysToPrune(allKeys, storeId, vn, keepDays);
      for (let i = 0; i < prune.length; i += 1000) {
        await bucket.delete(prune.slice(i, i + 1000));
      }
      done.push({
        storeId,
        ok: true,
        key: manifestKey,
        format: "split-v2",
        months: monthEntries.length,
        rawBytes: totalRawBytes,
        gzBytes: totalGzBytes,
        pruned: prune.length
      });

      // V14.2: ngày 1 hằng tháng: đọc lại chính bản vừa lưu như khi khôi phục thật.
      if (vn.day === 1) {
        try {
          const liveObj = monthKeys.length ? { months: Object.fromEntries(monthKeys.map(mk => [mk, true])) } : null;
          const drill = await runBackupDrillForStore({ env, bucket, accessToken, storeId, key: manifestKey, live: liveObj, vn, nowMs, deps });
          if (!drill.skipped) done.push(drill);
        } catch (e) { console.warn("backup drill lỗi", storeId, e && e.message); }
      }
    } catch (e) {
      done.push({ storeId, ok: false, key: manifestKey, error: e.message || String(e) });
    }
  }
  let quota = null;
  try {
    quota = await checkBackupQuota({ env, bucket, accessToken, storeIds, vn, nowMs, deps });
  } catch (e) {
    quota = { ok: false, error: e.message || String(e) };
  }
  return { ok: done.every(d => d.ok !== false), processed: done, quota };
}
