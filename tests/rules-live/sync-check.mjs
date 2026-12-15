// V18.3: kiểm tra ĐỒNG BỘ khi nhiều máy cùng ghi, chạy trên Firebase THẬT (cửa hàng thử riêng, tự dọn — xem common.mjs).
// Mỗi "máy" ghi đúng như app: transaction (đọc kèm ETag, ghi có điều kiện, bị chen thì làm lại) và gộp 3 chiều bằng
// CHÍNH lõi thuần của app (src/js/modules/pure/sync-core.js + sync-merge.js + sync-conflicts.js). Điều cần chứng minh:
//   1. Không mất số khi 2 máy Quản lý cùng ghi 1 ngày (khác ô), kể cả 20 lần ghi dồn dập cùng lúc.
//   2. 2 máy cùng sửa 1 ô ra 2 số khác: Cloud giữ 1 số, máy ghi sau phát hiện được xung đột (đúng 2 số).
//   3. Máy mất mạng, sửa, có mạng lại: gộp với số máy kia đã ghi trong lúc đó, không đè mất.
//   4. NV gửi đúng lúc Quản lý khóa sổ: số NV hoặc đã vào Cloud, hoặc bị chặn — không có số "lọt" sau khóa;
//      máy Quản lý khác (bản cũ) không ghi đè được ngày đã khóa.
//   5. Nhánh mới V18.3 (conflicts, history) nhận / chặn đúng trên Rules đang chạy.
// Chạy: FIREBASE_SERVICE_ACCOUNT='<json>' node sync-check.mjs   (CI: job "rules-live-check")
import { expectNewRules, openLiveSession, report, restRead, restTransaction, restWrite, vnDay } from "./common.mjs";
import { extractDayForCloud } from "../../src/js/modules/pure/sync-core.js";
import { mergeDayThreeWay } from "../../src/js/modules/pure/sync-merge.js";
import { createEmptyDay } from "../../src/js/modules/pure/data-sanitize.js";
import { findDayCellConflicts } from "../../src/js/modules/pure/sync-conflicts.js";

const ses = await openLiveSession("synccheck", {
  qlA: { role: "manager" }, qlB: { role: "manager" }, nv: { role: "staff", slot: "1" }
});
const { S, U } = ses;
const SV_TS = { ".sv": "timestamp" };
const clone = (o) => JSON.parse(JSON.stringify(o));

// 1 lượt "Quản lý ghi 1 ngày" giống pushManagerDayItemToCloud (bỏ phần giao diện).
async function managerPush(who, path, baseObj, localObj) {
  let conflicts = [], blockedByLock = false, merged = null;
  const res = await restTransaction(who, path, (remote) => {
    conflicts = []; blockedByLock = false;
    const base = extractDayForCloud(baseObj);
    let out;
    if (!remote || typeof remote.payload !== "string") out = extractDayForCloud(localObj);
    else {
      const r = extractDayForCloud(JSON.parse(remote.payload));
      if (r.locked && !!localObj.locked === !!base.locked) { blockedByLock = true; return undefined; }
      if (JSON.stringify(r) === JSON.stringify(base)) out = extractDayForCloud(localObj);
      else {
        out = mergeDayThreeWay(base, localObj, r, false, -1).merged;
        conflicts = findDayCellConflicts(base, localObj, r);
      }
    }
    merged = out;
    return { payload: JSON.stringify(out), updatedAt: SV_TS, updatedBy: who.email, clientId: `synccheck_${who.key}`, locked: !!out.locked, byStaff: false };
  });
  return { ...res, conflicts, blockedByLock, merged };
}
async function readDay(path) {
  const r = await restRead(U.qlA, path);
  return r.val && typeof r.val.payload === "string" ? extractDayForCloud(JSON.parse(r.val.payload)) : null;
}

try {
  const T = vnDay(0);
  const dayPath = (dk) => `${S}/months/${T.mk}/days/${dk}`;
  const D = ["10", "11", "12", "13", "14", "15"].filter(d => d !== T.dk);   // ngày thử, tránh trùng hôm nay (dùng ở mục 4)

  // ---- 1. Hai máy QL ghi cùng lúc, khác ô ----
  {
    const base = createEmptyDay();
    base.vals.erp[0] = 1000000;
    await managerPush(U.qlA, dayPath(D[0]), createEmptyDay(), base);
    const a = clone(base), b = clone(base);
    a.vals.erp[0] = 1100000;
    b.vals.cuoc[2] = 700000;
    const [ra, rb] = await Promise.all([managerPush(U.qlA, dayPath(D[0]), base, a), managerPush(U.qlB, dayPath(D[0]), base, b)]);
    const fin = await readDay(dayPath(D[0]));
    ses.check(ra.committed && rb.committed && fin?.vals.erp[0] === 1100000 && fin?.vals.cuoc[2] === 700000,
      "2 máy QL cùng ghi 1 ngày (khác ô) → Cloud giữ đủ cả 2 số", JSON.stringify({ ra: ra.committed, rb: rb.committed, erp0: fin?.vals.erp[0], cuoc2: fin?.vals.cuoc[2] }));
    ses.check(!ra.conflicts.length && !rb.conflicts.length, "… và không báo nhầm xung đột");
  }

  // ---- 1b. 20 lần ghi dồn dập từ 2 máy (mỗi lần 1 ô khác nhau) ----
  {
    const base = createEmptyDay();
    await managerPush(U.qlA, dayPath(D[1]), createEmptyDay(), base);
    const jobs = [];
    const rows = ["erp", "cuoc", "dv098", "bank"];
    for (let i = 0; i < 20; i++) {
      const who = i % 2 ? U.qlB : U.qlA;
      const loc = clone(base);
      loc.vals[rows[i % 4]][Math.floor(i / 4)] = 100000 * (i + 1);
      jobs.push(managerPush(who, dayPath(D[1]), base, loc));
    }
    const rs = await Promise.all(jobs);
    const fin = await readDay(dayPath(D[1]));
    let kept = 0;
    for (let i = 0; i < 20; i++) if (fin?.vals[rows[i % 4]][Math.floor(i / 4)] === 100000 * (i + 1)) kept++;
    const retries = rs.reduce((s, r) => s + (r.tries - 1), 0);
    ses.check(rs.every(r => r.committed) && kept === 20, `20 lần ghi cùng lúc từ 2 máy QL → giữ đủ ${kept}/20 số (Firebase bắt ghi lại ${retries} lần vì bị chen)`);
  }

  // ---- 2. Cùng 1 ô, 2 số khác ----
  {
    const base = createEmptyDay();
    await managerPush(U.qlA, dayPath(D[2]), createEmptyDay(), base);
    const a = clone(base), b = clone(base);
    a.vals.erp[1] = 2000000;
    b.vals.erp[1] = 2500000;
    const [ra, rb] = await Promise.all([managerPush(U.qlA, dayPath(D[2]), base, a), managerPush(U.qlB, dayPath(D[2]), base, b)]);
    const fin = await readDay(dayPath(D[2]));
    const all = [...ra.conflicts, ...rb.conflicts];
    const pair = all.length === 1 ? [all[0].mine, all[0].cloud].sort().join("/") : "";
    ses.check([2000000, 2500000].includes(fin?.vals.erp[1]) && pair === "2000000/2500000",
      "2 máy cùng sửa 1 ô ra 2 số khác → Cloud giữ 1 số, máy ghi sau báo đúng xung đột (2.000.000 ↔ 2.500.000)", JSON.stringify({ fin: fin?.vals.erp[1], all }));
  }

  // ---- 3. Mất mạng rồi có mạng lại ----
  {
    const base = createEmptyDay();
    base.vals.erp[0] = 500000;
    await managerPush(U.qlA, dayPath(D[3]), createEmptyDay(), base);
    const offline = clone(base);           // máy A mất mạng, sửa 2 ô
    offline.vals.erp[0] = 600000;
    offline.staffDenoms[0][0] = 2;
    const b = clone(base);                 // trong lúc đó máy B ghi 2 ô (1 ô trùng)
    b.vals.erp[0] = 650000;
    b.vals.cuoc[3] = 90000;
    const rb = await managerPush(U.qlB, dayPath(D[3]), base, b);
    const ra = await managerPush(U.qlA, dayPath(D[3]), base, offline);   // A có mạng lại
    const fin = await readDay(dayPath(D[3]));
    ses.check(rb.committed && ra.committed && fin?.vals.cuoc[3] === 90000 && fin?.staffDenoms[0][0] === 2 && fin?.vals.erp[0] === 600000,
      "Máy mất mạng sửa số, có mạng lại → gộp với số máy kia vừa ghi, không đè mất", JSON.stringify({ cuoc3: fin?.vals.cuoc[3], den: fin?.staffDenoms[0][0], erp0: fin?.vals.erp[0] }));
    ses.check(ra.conflicts.length === 1 && ra.conflicts[0].mine === 600000 && ra.conflicts[0].cloud === 650000,
      "… và máy vừa có mạng lại báo xung đột ô trùng (600.000 ↔ 650.000)", JSON.stringify(ra.conflicts));
  }

  // ---- 4. NV gửi đúng lúc QL khóa sổ (ngày hôm nay) ----
  {
    const dk = T.dk;
    const base = createEmptyDay();
    await managerPush(U.qlA, dayPath(dk), createEmptyDay(), base);
    const slotPath = `${S}/months/${T.mk}/dayStaff/${dk}/1`;
    const slot = (n) => ({ payload: JSON.stringify({ vals: { erp: n } }), updatedAt: SV_TS, updatedBy: U.nv.email, clientId: "synccheck_nv", slot: 1 });
    const locked = clone(base); locked.locked = true;
    const [rs, rl] = await Promise.all([restWrite(U.nv, slotPath, slot(111000)), managerPush(U.qlA, dayPath(dk), base, locked)]);
    const finSlot = (await restRead(U.qlA, slotPath)).val;
    const finDay = await readDay(dayPath(dk));
    const slotOk = rs.ok ? !!finSlot && JSON.parse(finSlot.payload).vals.erp === 111000 : !finSlot;
    ses.check(rl.committed && finDay?.locked === true && slotOk,
      `NV gửi đúng lúc QL khóa sổ → ${rs.ok ? "số NV vào trước khóa, vẫn còn trên Cloud" : "số NV bị chặn vì đã khóa"} (không mất, không lọt)`, JSON.stringify({ staff: rs.status, lock: rl.committed }));
    const after = await restWrite(U.nv, slotPath, slot(222000));
    ses.check(!after.ok, "NV gửi SAU khi khóa sổ → bị chặn", `HTTP ${after.status}`);
    const stale = clone(base); stale.vals.erp[0] = 999000;   // máy QL B còn bản cũ (chưa thấy khóa)
    const rStale = await managerPush(U.qlB, dayPath(dk), base, stale);
    const fin2 = await readDay(dayPath(dk));
    ses.check(!rStale.committed && rStale.blockedByLock && fin2?.locked && fin2?.vals.erp[0] === 0,
      "Máy QL khác còn bản cũ → không ghi đè được ngày đã khóa", JSON.stringify({ committed: rStale.committed, erp0: fin2?.vals.erp[0] }));
  }

  // ---- 5. Nhánh mới V18.3 trên Rules đang chạy ----
  if (!(await expectNewRules(ses.adb)).newRules) {
    ses.results.push("⏭ Bỏ qua kiểm tra nhánh conflicts/history (Rules V18.3 chưa deploy — sẽ kiểm sau khi merge)");
  } else {
    const rec = (who, extra) => ({ at: SV_TS, by: who.email, dk: "6", reason: "synccheck", kind: "conflict", cells: "[]", clientId: "synccheck", ...(extra || {}) });
    const h = (who, kind) => ({ at: SV_TS, by: who.email, kind, n: 1, changes: "[]", clientId: "synccheck" });
    const cPath = `${S}/conflicts/${T.mk}/sc_${ses.run}`;
    const hPath = `${S}/history/${T.mk}/6/h_${ses.run}`;
    const w1 = await restWrite(U.qlB, cPath, rec(U.qlB));
    const w2 = await restWrite(U.qlB, cPath, rec(U.qlB));
    const w3 = await restWrite(U.nv, `${S}/conflicts/${T.mk}/sn_${ses.run}`, rec(U.nv, { kind: "backup" }));
    const r1 = await restRead(U.nv, `${S}/conflicts/${T.mk}`);
    const r2 = await restRead(U.qlA, `${S}/conflicts/${T.mk}`);
    ses.check(w1.ok && !w2.ok && w3.ok && !r1.ok && r2.ok && Object.keys(r2.val || {}).length === 2,
      "Bản xung đột: QL và NV thêm được, không ghi đè; chỉ QL đọc được", JSON.stringify({ w1: w1.status, w2: w2.status, w3: w3.status, r1: r1.status, r2: r2.status }));
    const h1 = await restWrite(U.nv, hPath, h(U.nv, "nv2"));
    const h2 = await restWrite(U.nv, `${hPath}x`, h(U.qlA, "ql"));
    const h3 = await restWrite(U.nv, hPath, null, "DELETE");
    const h4 = await restWrite(U.qlA, hPath, null, "DELETE");
    ses.check(h1.ok && !h2.ok && !h3.ok && h4.ok, "Lịch sử sửa: ghi đúng tên mình; NV không xóa được, QL dọn được",
      JSON.stringify({ h1: h1.status, h2: h2.status, h3: h3.status, h4: h4.status }));
  }
} catch (e) {
  ses.check(false, `Lỗi khi chạy kiểm tra: ${e && e.stack || e}`);
} finally {
  await ses.cleanup();
}

report("Đồng bộ nhiều máy trên Firebase thật (cửa hàng thử riêng)", ses);
process.exit(ses.failed ? 1 : 0);
