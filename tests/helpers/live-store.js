"use strict";
// V27.5: nhiều máy (Quản lý, Nhân viên) cùng nối vào MỘT kho Cloud giả, số của máy này tự chạy sang máy kia như Firebase thật.
// Dùng để đi hết một ca chốt tiền; các bài cũ chỉ dựng 1 máy rồi tự bơm số nên không thấy lỗi "chưa có máy Quản lý mở app".
const { makeKit, wait } = require("./app-kit.js");
const { getVnNoonMs } = require("./m5-sandbox.js");

const STARTED = Date.now();

const parts = (p) => String(p).split("/").filter(Boolean);
const clone = (v) => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v)));

/** @param {() => number} now giờ máy chủ (cùng đồng hồ ghim 12:00 của bộ thử) */
function makeLiveStore(initial = {}, now = () => getVnNoonMs() + (Date.now() - STARTED)) {
  let lastTs = 0;
  /** Máy chủ thay ServerValue.TIMESTAMP bằng giờ của nó lúc ghi. */
  const stamp = (v, ts) => (!v || typeof v !== "object" ? v : v[".sv"] ? ts : Array.isArray(v) ? v.map(x => stamp(x, ts)) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, stamp(x, ts)])));
  const tree = clone(initial);
  /** @type {{ owner: object, path: string, event: string, cb: Function }[]} */
  let listeners = [];
  let pushSeq = 0;
  const get = (p) => { let c = tree; for (const k of parts(p)) { if (!c || typeof c !== "object" || !(k in c)) return null; c = c[k]; } return clone(c); };
  const put = (p, val) => {
    const ks = parts(p), last = ks.pop(), chain = [tree];
    let c = tree;
    for (const k of ks) { if (!c[k] || typeof c[k] !== "object") { if (val === null || val === undefined) return; c[k] = {}; } c = c[k]; chain.push(c); }
    if (val === null || val === undefined) delete c[last]; else c[last] = clone(val);
    for (let i = chain.length - 1; i > 0; i--) if (!Object.keys(chain[i]).length) delete chain[i - 1][ks[i - 1]];
  };
  const snap = (key, v) => ({ key, val: () => clone(v), forEach: (cb) => Object.keys(v && typeof v === "object" ? v : {}).sort().some(k => cb(snap(k, v[k])) === true) });
  const fire = (l, before, after) => {
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    if (l.event === "value") { if (!same(before, after)) l.cb(snap(parts(l.path).pop(), after)); return; }
    const b = before || {}, a = after || {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(a)])) {
      if (l.event === "child_added" && !(k in b)) l.cb(snap(k, a[k]));
      if (l.event === "child_removed" && !(k in a)) l.cb(snap(k, b[k]));
      if (l.event === "child_changed" && k in b && k in a && !same(b[k], a[k])) l.cb(snap(k, a[k]));
    }
  };
  /** Ghi rồi báo cho mọi máy đang nghe (mỗi máy nhận ở nhịp sau, như qua mạng). */
  const write = (map) => {
    const before = listeners.filter(l => l.ready).map(l => [l, get(l.path)]);
    lastTs = Math.max(lastTs + 1, now());
    for (const [p, v] of Object.entries(map)) put(p, stamp(v, lastTs));
    before.forEach(([l, b]) => { const a = get(l.path); setTimeout(() => { if (listeners.includes(l) && l.owner.online) fire(l, b, a); }, 0); });
  };
  /** Firebase báo "ghi xong" sau khi máy đã nhận hết thay đổi có trước đó (cùng một đường truyền, đúng thứ tự). */
  const delivered = () => new Promise(r => setTimeout(r, 0));
  /** Kho Cloud nhìn từ 1 máy. deny(path): Rules từ chối ghi đường này. */
  const client = (deny, staff = false) => {
    const owner = { online: true };
    /** Rules thật: Nhân viên không ghi được vào ngày đã khóa sổ. */
    const locked = (p) => { const x = p.match(/^(stores\/[^/]+\/months\/[^/]+)\/(?:dayStaff|dayShared)\/(\d+)/); return staff && !!x && [`${x[1]}/dayPublic/${x[2]}`, `${x[1]}/days/${x[2]}`].some(q => get(q)?.locked === true); };
    const check = (ps) => { if (!owner.online) throw new Error("network"); const no = ps.filter(p => deny(p) || locked(p)); if (no.length) throw new Error("PERMISSION_DENIED: permission_denied " + no.join(", ")); };
    const ref = (p) => {
      const r = {
        path: p, key: parts(p).pop(), orderByKey: () => r, startAt: () => r, limitToLast: () => r,
        child: (k) => ref(`${p}/${k}`),
        once: async () => { check([]); return snap(parts(p).pop(), get(p)); },
        on: (event, cb) => {
          const l = { owner, path: p, event, cb, ready: false }; listeners.push(l);
          // Lần đầu nhận bản đang có trên Cloud, sau đó mới nhận từng thay đổi (đúng thứ tự như Firebase).
          setTimeout(() => {
            if (!listeners.includes(l)) return;
            l.ready = true;
            const cur = p === ".info/connected" ? owner.online : p === ".info/serverTimeOffset" ? 0 : get(p);
            if (event === "value") cb(snap(parts(p).pop(), cur)); else fire(l, null, cur);
          }, 0);
        },
        off: () => { listeners = listeners.filter(l => l.owner !== owner || l.path !== p); },
        push: (v) => { const k = `k${String(++pushSeq).padStart(8, "0")}`; const c = ref(`${p}/${k}`); c.key = k; if (v !== undefined) return c.set(v).then(() => c); return c; },
        set: async (v) => { check([p]); write({ [p]: v }); await delivered(); },
        remove: async () => { check([p]); write({ [p]: null }); await delivered(); },
        update: async (m) => { const full = Object.fromEntries(Object.entries(m).map(([k, v]) => [p ? `${p}/${k}` : k, v])); check(Object.keys(full)); write(full); await delivered(); },
        transaction: async (fn) => { check([p]); const cur = get(p), next = fn(cur); if (next === undefined) return { committed: false, snapshot: snap("", cur) }; write({ [p]: next }); const snapshot = snap(parts(p).pop(), get(p)); await delivered(); return { committed: true, snapshot }; }
      };
      return r;
    };
    /** Có mạng lại: như Firebase, mỗi bộ nghe nhận phần đã đổi trong lúc mất mạng. */
    const seen = new Map();
    const setOnline = (on) => {
      const mine = listeners.filter(l => l.owner === owner);
      if (!on) mine.forEach(l => seen.set(l, get(l.path)));
      owner.online = on;
      mine.filter(l => l.path === ".info/connected").forEach(l => l.cb(snap("connected", on)));
      if (on) mine.filter(l => !l.path.startsWith(".info")).forEach(l => fire(l, seen.has(l) ? seen.get(l) : null, get(l.path)));
    };
    return { ref, setOnline };
  };
  return { get, write, client };
}

/** Rules thật chỉ cho Nhân viên ghi cột của mình, báo cáo chung và số gửi muộn. @param {number} slot */
const staffDeny = (slot) => (p) => !(new RegExp(`/dayStaff/\\d+/${slot}(/|$)`).test(p) || /\/(dayShared|devices|lastLogin|lateSubmits|audit|clientErrors|notifyQueue|conflicts|history)(\/|$)/.test(p));

/** Bật 1 máy: đăng nhập, tải số đang có trên Cloud, nghe số mới. */
async function openDevice(store, role, { slot = 0, day, month, year } = {}) {
  const kit = makeKit();
  kit.reset({ year, month, day });
  kit.sb.firebase = { apps: [], database: { ServerValue: { TIMESTAMP: { ".sv": "timestamp" } } } };
  const cloud = store.client(role === "staff" ? staffDeny(slot) : () => false, role === "staff");
  kit.login(role, { db: cloud, slot, uid: `${role}-${slot}` });
  kit.ev("cloudLoadedMonths.clear(); cloudLastSyncedMap = {}; cloudBaseMapLoadedOnce = true; cloudBootBranchesChecked = true;");
  const dev = {
    ...kit, cloud, slot,
    day: (n = day) => JSON.parse(kit.ev(`JSON.stringify(ensureMonth().days[${n}])`)),
    calc: (n = day) => JSON.parse(kit.ev(`JSON.stringify(calcDay(${n}))`)),
    close: () => { kit.sb.detachCloudListeners(); kit.sb.__clearTimers(); }
  };
  await kit.sb.pullAllCloudToLocal(true);
  kit.sb.attachCloudRealtimeListeners();
  return dev;
}

/** Chờ các máy gửi hết và nhận hết số của nhau. */
async function settle(...devs) {
  for (let i = 0; i < 6; i++) {
    for (const d of devs) if (d.ev("cloudConnected && cloudPendingDirtyKeys.size > 0")) await d.sb.pushDirtyChangesToCloud(true);
    await wait(15);
  }
}

module.exports = { makeLiveStore, openDevice, settle, wait };
