// Sao lưu hằng đêm lên Cloudflare R2, cảnh báo dung lượng, diễn tập khôi phục.
// Phần của Cloudflare Worker Gateway (worker/src/index.js là điểm vào). File deploy worker/hni23-gateway.js do build.py gom lại.
import { BACKUP_PREFIX, DEFAULT_BACKUP_HOUR_VN, DEFAULT_BACKUP_KEEP_DAYS, getNowMs, getProjectId } from "./01-config-http.js";
import { getDbBaseUrl, getGoogleAccessToken, rtdbRequest, unwrapRtdbPayload } from "./02-google-auth-rtdb.js";
import { dispatchToChannels, getEffectiveChannelConfig } from "./04-notify-channels.js";
import { discoverCronStoreIds, getVietnamDateParts, parseFiniteIntOpt } from "./07-cron-eod.js";
import { loadStoreNotifyCfg } from "./10-telegram-bot.js";

// ==================== Sao lưu hằng đêm lên Cloudflare R2 ====================
// Chạy trong Cron 15 phút/lần; chỉ làm việc trong giờ BACKUP_HOUR_VN (mặc định 03:00–03:59 giờ VN)
// và mỗi cửa hàng chỉ 1 bản/ngày (đã có file thì bỏ qua). Giữ BACKUP_KEEP_DAYS ngày gần nhất.
export function backupKeyFor(storeId, vn) {
  return `${BACKUP_PREFIX}/${storeId}/${vn.year}-${String(vn.month).padStart(2, "0")}-${String(vn.day).padStart(2, "0")}.json.gz`;
}

export function backupKeysToPrune(keys, storeId, vn, keepDays) {
  const keep = Math.max(1, Number(keepDays) || DEFAULT_BACKUP_KEEP_DAYS);
  const todayUtc = Date.UTC(vn.year, vn.month - 1, vn.day);
  const re = new RegExp(`^${BACKUP_PREFIX}/${storeId}/(\\d{4})-(\\d{2})-(\\d{2})\\.json\\.gz$`);
  return keys.filter(k => {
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

export async function sumBucketBytes(bucket) {
  let total = 0;
  let count = 0;
  let cursor;
  for (let page = 0; page < 1000; page++) {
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
  if (obj.v) return obj.v instanceof Uint8Array ? obj.v : new Uint8Array(obj.v);
  return null;
}
// V14.2: DIỄN TẬP KHÔI PHỤC — mỗi tháng (ngày 1, sau khi sao lưu) Worker tải lại bản sao lưu mới nhất từ R2,
// giải nén, đọc từng ngày như lúc khôi phục thật và so với dữ liệu đang chạy; báo kết quả qua Telegram/Zalo.
export async function verifyBackupRestorable({ bucket, key, storeId, live }) {
  const out = { storeId, key, ok: false, months: 0, days: 0, badDays: 0, missingMonths: [], error: "" };
  try {
    const obj = typeof bucket.get === "function" ? await bucket.get(key) : null;
    const bytes = await readR2Bytes(obj);
    if (!bytes || !bytes.length) { out.error = "Không đọc được file trên R2"; return out; }
    const json = JSON.parse(await gunzipToText(bytes));
    if (!json || json.__hni23_backup !== true || json.storeId !== storeId || !json.data || typeof json.data !== "object") {
      out.error = "File không đúng định dạng sao lưu HNI23"; return out;
    }
    const months = (json.data.months && typeof json.data.months === "object") ? json.data.months : {};
    out.months = Object.keys(months).length;
    for (const mk of Object.keys(months)) {
      const days = months[mk] && months[mk].days;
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
    const liveMonths = live && live.months && typeof live.months === "object" ? Object.keys(live.months) : [];
    out.missingMonths = liveMonths.filter(mk => !hasOwnKey(months, mk));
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
async function runBackupDrillForStore({ env, bucket, accessToken, storeId, key, live, vn, nowMs, deps }) {
  const dedupeKey = `r2_drill_${vn.year}_${vn.month}`;
  const sent = await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, null, deps).catch(() => null);
  if (sent && sent.ok) return { storeId, skipped: "DRILL_DONE" };
  const r = await verifyBackupRestorable({ bucket, key, storeId, live });
  const rawSecPub = await rtdbRequest(env, accessToken, `stores/${storeId}/securityPublic`, null, deps).catch(() => null);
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
  await rtdbRequest(env, accessToken, `stores/${storeId}/notifySent/${dedupeKey}`, {
    method: "PUT",
    body: { ok: true, eventType: "r2_drill", by: "worker-cron", sentAt: new Date(nowMs).toISOString(), drillOk: r.ok, months: r.months, days: r.days, error: r.error || "", channels: channels.map(c => ({ channel: c.channel, ok: c.ok })) }
  }, deps).catch(() => {});
  return { storeId, drill: true, ...r };
}

export async function runScheduledBackup(event, env, deps) {
  const bucket = env && env.BACKUP_BUCKET;
  if (!bucket || typeof bucket.put !== "function") return { ok: false, skipped: "NO_BUCKET" };
  const hasSA = Boolean(getProjectId(env) && env && env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY && getDbBaseUrl(env));
  if (!hasSA) return { ok: false, skipped: "NO_SERVICE_ACCOUNT" };

  const nowMs = getNowMs(deps);
  const vn = getVietnamDateParts(nowMs);
  const backupHour = parseFiniteIntOpt(env && env.BACKUP_HOUR_VN) ?? DEFAULT_BACKUP_HOUR_VN;
  if (vn.hour !== backupHour) return { ok: true, skipped: "NOT_BACKUP_HOUR" };

  const accessToken = await getGoogleAccessToken(env, deps);
  const storeIds = await discoverCronStoreIds(env, accessToken, deps);
  const keepDays = parseFiniteIntOpt(env && env.BACKUP_KEEP_DAYS) ?? DEFAULT_BACKUP_KEEP_DAYS;
  const done = [];
  for (const storeId of storeIds) {
    const key = backupKeyFor(storeId, vn);
    try {
      if (await bucket.head(key)) {
        done.push({ storeId, skipped: "ALREADY_BACKED_UP", key });
        if (vn.day === 1) {
          try {
            const live = await rtdbRequest(env, accessToken, `stores/${storeId}`, { shallow: true }, deps).catch(() => null);
            const liveMonths = await rtdbRequest(env, accessToken, `stores/${storeId}/months`, { shallow: true }, deps).catch(() => null);
            const drill = await runBackupDrillForStore({ env, bucket, accessToken, storeId, key, live: live ? { months: liveMonths || {} } : null, vn, nowMs, deps });
            if (!drill.skipped) done.push(drill);
          } catch {}
        }
        continue;
      }
      const data = await rtdbRequest(env, accessToken, `stores/${storeId}`, null, deps);
      if (!data || typeof data !== "object") {
        done.push({ storeId, skipped: "EMPTY_STORE" });
        continue;
      }
      const json = JSON.stringify({
        __hni23_backup: true,
        storeId,
        path: `stores/${storeId}`,
        createdAt: new Date(nowMs).toISOString(),
        data
      });
      const gz = await gzipText(json);
      await bucket.put(key, gz, {
        httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
        customMetadata: { storeId, rawBytes: String(json.length) }
      });
      const listed = await bucket.list({ prefix: `${BACKUP_PREFIX}/${storeId}/`, limit: 1000 });
      const prune = backupKeysToPrune((listed.objects || []).map(o => o.key), storeId, vn, keepDays);
      if (prune.length) await bucket.delete(prune);
      done.push({ storeId, ok: true, key, rawBytes: json.length, gzBytes: gz.length, pruned: prune.length });
      // V14.2: ngày 1 hằng tháng: đọc lại chính bản vừa lưu như khi khôi phục thật.
      if (vn.day === 1) {
        try {
          const drill = await runBackupDrillForStore({ env, bucket, accessToken, storeId, key, live: data, vn, nowMs, deps });
          if (!drill.skipped) done.push(drill);
        } catch {}
      }
    } catch (e) {
      done.push({ storeId, ok: false, key, error: e.message || String(e) });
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
