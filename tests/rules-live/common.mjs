// Phần dùng chung của các bài kiểm tra trên Firebase THẬT (live-check.mjs, sync-check.mjs).
// An toàn với số liệu thật: mỗi bài dùng 1 cửa hàng thử riêng `stores/zz-<tên>-<mã ngẫu nhiên>` (không đụng stores/HNI23),
// tạo tài khoản thử tạm bằng service account, xong thì XÓA cả tài khoản lẫn dữ liệu thử.
// Chạy thử trên Emulator: đặt FIREBASE_DATABASE_EMULATOR_HOST + FIREBASE_AUTH_EMULATOR_HOST.
import { randomBytes } from "node:crypto";
import { readFileSync, appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initializeApp, cert, deleteApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDatabase } from "firebase-admin/database";

export const cfg = JSON.parse(readFileSync(fileURLToPath(new URL("../../src/config/cloud-config.json", import.meta.url)), "utf8"));
const EMU_DB = process.env.FIREBASE_DATABASE_EMULATOR_HOST, EMU_AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
export const EMU = !!(EMU_DB && EMU_AUTH);
const DB_URL = EMU ? `http://${EMU_DB}` : cfg.databaseURL;
const DB_NS = EMU ? `?ns=${cfg.projectId}-default-rtdb&` : "?";
const AUTH_BASE = EMU ? `http://${EMU_AUTH}/identitytoolkit.googleapis.com` : "https://identitytoolkit.googleapis.com";
// Referer = tên miền app, phòng khi API key bị giới hạn tên miền.
const ORIGIN = process.env.HNI23_APP_ORIGIN || "https://chottien.hni23.workers.dev";

export function vnDay(offsetDays) {
  const d = new Date(Date.now() + 7 * 3600000 + offsetDays * 86400000);
  return { mk: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, dk: String(d.getUTCDate()), label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}` };
}

// Mở 1 phiên kiểm tra: cửa hàng thử + tài khoản thử. users: { key: { role, slot? } }.
// V19.1: Rules đang chạy trên Firebase có trùng src/firebase.rules.json của nhánh này không?
// Trùng (push master đã deploy, hoặc PR không đổi Rules) -> kiểm theo Rules mới; khác (PR đổi Rules, chưa deploy) -> phần chung.
// Không đọc được (Emulator, thiếu quyền) -> theo biến LIVE_EXPECT_NEW_RULES như trước.
export async function expectNewRules(adb) {
  const envVal = process.env.LIVE_EXPECT_NEW_RULES !== "false";
  try {
    const live = await adb.getRules();
    const repo = readFileSync(fileURLToPath(new URL("../../src/firebase.rules.json", import.meta.url)), "utf8");
    const same = JSON.stringify(JSON.parse(live)) === JSON.stringify(JSON.parse(repo));
    return { newRules: same, note: same ? "Rules trên Firebase trùng Rules của nhánh này" : "Rules của nhánh này khác Rules đang chạy (chưa deploy)" };
  } catch (e) {
    return { newRules: envVal, note: `Không đọc được Rules đang chạy (${e.message}) — theo LIVE_EXPECT_NEW_RULES=${envVal}` };
  }
}

export async function openLiveSession(tag, users) {
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!sa && !EMU) {
    console.log("::error::Thiếu secret FIREBASE_SERVICE_ACCOUNT — không kiểm tra được trên Firebase thật.");
    process.exit(1);
  }
  const run = randomBytes(5).toString("hex");
  const store = `zz-${tag}-${run}`;
  const S = `stores/${store}`;
  const pw = randomBytes(18).toString("base64url");
  const adminApp = initializeApp(EMU
    ? { projectId: cfg.projectId, databaseURL: `http://${EMU_DB}?ns=${cfg.projectId}-default-rtdb` }
    : { credential: cert(JSON.parse(sa)), databaseURL: cfg.databaseURL }, `admin-${tag}-${run}`);
  const adb = getDatabase(adminApp);
  const aauth = getAuth(adminApp);
  const created = [];
  const U = {};
  const ses = { run, store, S, adb, U, results: [], failed: 0 };
  ses.check = (pass, label, detail) => {
    if (!pass) ses.failed++;
    ses.results.push(`${pass ? "✓" : "✖"} ${label}${!pass && detail ? " — " + detail : ""}`);
    return pass;
  };
  ses.cleanup = async () => {
    try { await adb.ref(S).remove(); ses.results.push(`🧹 Đã xóa dữ liệu thử ${S}`); } catch (e) { ses.failed++; ses.results.push(`✖ Không xóa được ${S}: ${e.message}`); }
    for (const uid of created) {
      try { await aauth.deleteUser(uid); } catch (e) { ses.failed++; ses.results.push(`✖ Không xóa được tài khoản thử ${uid}: ${e.message}`); }
    }
    if (created.length) ses.results.push(`🧹 Đã xóa ${created.length} tài khoản thử`);
    await deleteApp(adminApp).catch(() => {});
  };
  try {
    const roles = {}, slots = {};
    for (const [k, u] of Object.entries(users)) {
      const email = `${tag}-${k}-${run}@hni23.invalid`.toLowerCase();
      const rec = await aauth.createUser({ email, password: pw, displayName: `${tag} ${k} ${run}` });
      created.push(rec.uid);
      U[k] = { key: k, email, uid: rec.uid, role: u.role, slot: u.slot };
      roles[rec.uid] = u.role;
      if (u.slot !== undefined) slots[rec.uid] = String(u.slot);
    }
    await adb.ref(S).set({ roles, ...(Object.keys(slots).length ? { staffSlots: slots } : {}) });
    for (const u of Object.values(U)) u.idToken = await signIn(u.email, pw);
  } catch (e) {
    await ses.cleanup();
    throw e;
  }
  return ses;
}

async function signIn(email, pw) {
  const r = await fetch(`${AUTH_BASE}/v1/accounts:signInWithPassword?key=${cfg.apiKey}`, {
    method: "POST", headers: { "Content-Type": "application/json", Referer: ORIGIN + "/" },
    body: JSON.stringify({ email, password: pw, returnSecureToken: true })
  });
  const j = await r.json();
  if (!r.ok || !j.idToken) throw new Error(`Không đăng nhập được tài khoản thử ${email}: ${JSON.stringify(j.error || j).slice(0, 200)}`);
  return j.idToken;
}

const restUrl = (who, path) => `${DB_URL}/${path}.json${DB_NS}auth=${encodeURIComponent(who.idToken)}`;

// Ghi / đọc / xóa qua REST bằng idToken của tài khoản thử -> Firebase áp đúng Rules như app.
export async function restWrite(who, path, value, method = "PUT") {
  const r = await fetch(restUrl(who, path), { method, headers: { "Content-Type": "application/json", Referer: ORIGIN + "/" }, body: value === undefined ? undefined : JSON.stringify(value) });
  return { ok: r.ok, status: r.status, text: r.ok ? "" : (await r.text()).slice(0, 160) };
}
export async function restRead(who, path) {
  const r = await fetch(restUrl(who, path), { headers: { Referer: ORIGIN + "/" } });
  return { ok: r.ok, status: r.status, val: r.ok ? await r.json() : null };
}

// Transaction qua REST đúng như SDK làm: đọc kèm ETag -> tính bản mới -> ghi có điều kiện (if-match); bị máy khác ghi
// chen giữa (412) thì đọc lại và tính lại. update(cur) trả undefined = hủy (không ghi).
export async function restTransaction(who, path, update, maxTries = 30) {
  for (let i = 0; i < maxTries; i++) {
    const g = await fetch(restUrl(who, path), { headers: { "X-Firebase-ETag": "true", Referer: ORIGIN + "/" } });
    if (!g.ok) return { committed: false, denied: g.status === 401 || g.status === 403, status: g.status, tries: i + 1 };
    const etag = g.headers.get("etag");
    const cur = await g.json();
    const next = update(cur);
    if (next === undefined) return { committed: false, aborted: true, tries: i + 1 };
    const p = await fetch(restUrl(who, path), { method: "PUT", headers: { "Content-Type": "application/json", "if-match": etag, Referer: ORIGIN + "/" }, body: JSON.stringify(next) });
    if (p.ok) return { committed: true, tries: i + 1, value: await p.json() };
    if (p.status === 412) { await new Promise(r => setTimeout(r, 20 + Math.random() * 60)); continue; }
    return { committed: false, denied: p.status === 401 || p.status === 403, status: p.status, text: (await p.text()).slice(0, 160), tries: i + 1 };
  }
  return { committed: false, tooManyRetries: true, tries: maxTries };
}

export function report(title, ses) {
  console.log(ses.results.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${title}\n\n${ses.results.map(r => "- " + r).join("\n")}\n`);
  }
}
