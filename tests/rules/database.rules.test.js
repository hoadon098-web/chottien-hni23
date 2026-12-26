"use strict";

// Kiểm thử Firebase Realtime Database Rules THẬT (src/firebase.rules.json) trên Firebase Emulator.
// Bộ E2E dùng Firebase giả viết lại bằng Python nên không bắt được lỗi trong Rules thật;
// bộ này chạy đúng file Rules sẽ được deploy lên Firebase.
//
// Chạy:  cd tests/rules && npm ci && npm test
// (cần Java 11+; firebase emulators:exec tự bật/tắt Database Emulator)

const { describe, it, before, beforeEach, after } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds
} = require("@firebase/rules-unit-testing");

const RULES_PATH = path.resolve(__dirname, "../../src/firebase.rules.json");
const S = "stores/hni23";
const MK = "2026-12";

// V19.0: Rules chỉ cho NV ghi ngày HÔM NAY (trước 23h) theo giờ Việt Nam (now + 7h) -> bài test lấy ngày theo đồng hồ thật.
function vnDay(offsetDays) {
  const d = new Date(Date.now() + 7 * 3600000 + (offsetDays || 0) * 86400000);
  return { mk: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`, dk: String(d.getUTCDate()) };
}

// V19.0: Rules tự khóa NV sửa ngày hôm nay từ 23h giờ VN -> nếu CI chạy lúc 23h–24h VN thì ghi "hôm nay" phải bị chặn.
function beforeStaffCutoff() {
  return (Date.now() + 7 * 3600000) % 86400000 < 82800000;
}
function staffTodayWrite(p) {
  return beforeStaffCutoff() ? assertSucceeds(p) : assertFails(p);
}

const USERS = {
  region: { uid: "u_region", email: "admin@hni23.local" },
  manager: { uid: "u_mgr", email: "ql@hni23.local" },
  staff1: { uid: "u_staff1", email: "nv1@hni23.local" }, // bị giới hạn slot "1"
  staff2: { uid: "u_staff2", email: "nv2@hni23.local" }, // không giới hạn slot
  staffAll: { uid: "u_staffall", email: "nv3@hni23.local" }, // slot "*"
  offStaff: { uid: "u_off", email: "off@hni23.local" },
  outsider: { uid: "u_out", email: "x@other.local" },
  temp: { uid: "u_temp", email: "nv.linh.tk1@hni23.local" }, // TK cấp bằng mã tạm (V27.3: phải có quyền ở cửa hàng mới ghi được khóa của chính mình)
  otherMgr: { uid: "u_other_mgr", email: "ql@other.local" }
};

let testEnv;

function db(who) {
  if (!who) return testEnv.unauthenticatedContext().database();
  const u = USERS[who];
  // auth_time: như token thật của Firebase (Rules V15.3 so mốc kick với auth.token.auth_time)
  return testEnv.authenticatedContext(u.uid, { email: u.email, auth_time: Math.floor(Date.now() / 1000) }).database();
}

function stamp(who, extra) {
  return {
    payload: JSON.stringify({ v: 1 }),
    updatedAt: Date.now(),
    updatedBy: USERS[who].email,
    clientId: "c_test",
    ...(extra || {})
  };
}

async function seed(pathStr, value) {
  await testEnv.withSecurityRulesDisabled(async ctx => {
    await ctx.database().ref(pathStr).set(value);
  });
}

before(async () => {
  const hostPort = process.env.FIREBASE_DATABASE_EMULATOR_HOST || "127.0.0.1:9000";
  const [host, port] = hostPort.split(":");
  testEnv = await initializeTestEnvironment({
    projectId: "demo-hni23",
    database: { host, port: Number(port), rules: fs.readFileSync(RULES_PATH, "utf8") }
  });
});

beforeEach(async () => {
  await testEnv.clearDatabase();
  await seed(S, {
    roles: {
      [USERS.region.uid]: "region",
      [USERS.manager.uid]: "manager",
      [USERS.staff1.uid]: "staff",
      [USERS.staff2.uid]: "staff",
      [USERS.staffAll.uid]: "staff",
      [USERS.offStaff.uid]: "off:staff"
    },
    staffSlots: {
      [USERS.staff1.uid]: "1",
      [USERS.staffAll.uid]: "*"
    }
  });
  await seed("stores/other/roles", { [USERS.otherMgr.uid]: "manager" });
});

after(async () => {
  if (testEnv) await testEnv.cleanup();
});

describe("Phân quyền (roles) & tài khoản", () => {
  it("Region gán manager/staff/off:* cho người khác; không gán được 'region' hay giá trị lạ", async () => {
    const r = db("region");
    await assertSucceeds(r.ref(`${S}/roles/u_new`).set("staff"));
    await assertSucceeds(r.ref(`${S}/roles/u_new`).set("manager"));
    await assertSucceeds(r.ref(`${S}/roles/u_new`).set("off:staff"));
    await assertFails(r.ref(`${S}/roles/u_new2`).set("region"));
    await assertFails(r.ref(`${S}/roles/u_new2`).set("admin"));
    await assertSucceeds(r.ref(`${S}/roles/u_new`).remove());
  });

  it("Region không tự sửa quyền của mình và không hạ quyền region khác", async () => {
    await seed(`${S}/roles/u_region2`, "region");
    const r = db("region");
    await assertFails(r.ref(`${S}/roles/${USERS.region.uid}`).set("manager"));
    await assertFails(r.ref(`${S}/roles/u_region2`).set("staff"));
    await assertFails(r.ref(`${S}/roles/u_region2`).remove());
  });

  it("Manager/Staff không ghi được roles; mỗi người chỉ đọc được quyền của chính mình", async () => {
    await assertFails(db("manager").ref(`${S}/roles/u_new`).set("staff"));
    await assertFails(db("staff1").ref(`${S}/roles/${USERS.staff1.uid}`).set("manager"));
    await assertSucceeds(db("staff1").ref(`${S}/roles/${USERS.staff1.uid}`).once("value"));
    await assertFails(db("staff1").ref(`${S}/roles/${USERS.manager.uid}`).once("value"));
    await assertFails(db("manager").ref(`${S}/roles`).once("value"));
    await assertSucceeds(db("region").ref(`${S}/roles`).once("value"));
  });

  it("staffSlots chỉ nhận '0'..'8' hoặc '*' và chỉ Region được ghi", async () => {
    const r = db("region");
    await assertSucceeds(r.ref(`${S}/staffSlots/u_new`).set("8"));
    await assertSucceeds(r.ref(`${S}/staffSlots/u_new`).set("*"));
    await assertFails(r.ref(`${S}/staffSlots/u_new`).set("9"));
    await assertFails(r.ref(`${S}/staffSlots/u_new`).set("12"));
    await assertFails(db("manager").ref(`${S}/staffSlots/u_new`).set("2"));
    await assertSucceeds(db("staff1").ref(`${S}/staffSlots/${USERS.staff1.uid}`).once("value"));
    await assertFails(db("staff1").ref(`${S}/staffSlots/${USERS.staff2.uid}`).once("value"));
  });

  it("mustChangePw: Region bật cờ (chỉ nhận true); người dùng chỉ được tự xóa cờ của mình", async () => {
    const u = USERS.staff1.uid;
    await assertSucceeds(db("region").ref(`${S}/mustChangePw/${u}`).set(true));
    await assertFails(db("region").ref(`${S}/mustChangePw/${u}`).set(false));
    await assertFails(db("manager").ref(`${S}/mustChangePw/${USERS.staff2.uid}`).set(true));
    await assertSucceeds(db("staff1").ref(`${S}/mustChangePw/${u}`).once("value"));
    await assertFails(db("staff2").ref(`${S}/mustChangePw/${u}`).once("value"));
    await assertFails(db("staff2").ref(`${S}/mustChangePw/${u}`).remove());
    await assertSucceeds(db("staff1").ref(`${S}/mustChangePw/${u}`).remove());
    await assertFails(db("staff1").ref(`${S}/mustChangePw/${u}`).set(true));
  });

  it("kick: Region đăng xuất từ xa người khác bằng mốc thời gian quá khứ; không tự kick, không mốc tương lai", async () => {
    const r = db("region");
    await assertSucceeds(r.ref(`${S}/kick/${USERS.staff1.uid}`).set(Date.now() - 1000));
    await assertFails(r.ref(`${S}/kick/${USERS.region.uid}`).set(Date.now() - 1000));
    await assertFails(r.ref(`${S}/kick/${USERS.staff2.uid}`).set(Date.now() + 3600000));
    await assertFails(db("manager").ref(`${S}/kick/${USERS.staff1.uid}`).set(Date.now() - 1000));
  });

  it("loginAlias: chỉ Region đọc (V23.1); chỉ Region ghi khóa bất kỳ; email phải @hni23.local và alias đúng định dạng", async () => {
    const r = db("region");
    const ok = { email: "nv.linh@hni23.local", at: Date.now() };
    await assertSucceeds(r.ref(`${S}/loginAlias/linh_01`).set(ok));
    // V23.1: từng khóa cũng không đọc thẳng được nữa, đăng nhập tra qua Gateway
    await assertFails(db(null).ref(`${S}/loginAlias/linh_01`).once("value"));
    await assertFails(db("manager").ref(`${S}/loginAlias/linh_01`).once("value"));
    await assertSucceeds(r.ref(`${S}/loginAlias/linh_01`).once("value"));
    // V16.0 (L1): không ai ngoài Admin liệt kê được cả danh sách
    await assertFails(db(null).ref(`${S}/loginAlias`).once("value"));
    await assertFails(db("manager").ref(`${S}/loginAlias`).once("value"));
    await assertSucceeds(r.ref(`${S}/loginAlias`).once("value"));
    await assertFails(r.ref(`${S}/loginAlias/linh_02`).set({ email: "admin.cu4@example.com", at: Date.now() }));
    await assertFails(r.ref(`${S}/loginAlias/AB`).set(ok));
    await assertFails(r.ref(`${S}/loginAlias/linh_03`).set({ email: "nv@hni23.local", at: Date.now() + 3600000 }));
    await assertFails(db("manager").ref(`${S}/loginAlias/linh_04`).set(ok));
  });

  it("V16.0 loginAlias p_: người dùng tự ghi khóa trỏ về CHÍNH email mình, xóa khóa cũ của mình; không đụng khóa người khác", async () => {
    const P1 = "p_" + "a".repeat(40);
    const P2 = "p_" + "b".repeat(40);
    const me = USERS.temp;
    const t = testEnv.authenticatedContext(me.uid, { email: me.email, auth_time: Math.floor(Date.now() / 1000) }).database();
    // V27.3: tài khoản tự đăng ký, chưa được Admin cấp quyền thì không ghi được khóa đăng nhập vào cửa hàng
    await assertFails(t.ref(`${S}/loginAlias/${P1}`).set({ email: me.email, at: Date.now() }));
    await seed(`${S}/roles/${me.uid}`, "staff");
    await assertSucceeds(t.ref(`${S}/loginAlias/${P1}`).set({ email: me.email, at: Date.now() }));
    await assertFails(db(null).ref(`${S}/loginAlias/${P1}`).once("value"));
    await assertFails(t.ref(`${S}/loginAlias/${P2}`).set({ email: "nv.khac.t1@hni23.local", at: Date.now() }));
    await assertFails(t.ref(`${S}/loginAlias/p_short`).set({ email: me.email, at: Date.now() }));
    await assertFails(t.ref(`${S}/loginAlias/linh_09`).set({ email: me.email, at: Date.now() }));
    // Khóa cũ (h_) của chính mình: được xóa; của người khác: không
    const H1 = "h_" + "c".repeat(32);
    const H2 = "h_" + "d".repeat(32);
    await seed(`${S}/loginAlias/${H1}`, { email: me.email, at: Date.now() });
    await seed(`${S}/loginAlias/${H2}`, { email: "nv.khac.t1@hni23.local", at: Date.now() });
    await assertSucceeds(t.ref(`${S}/loginAlias/${H1}`).remove());
    await assertFails(t.ref(`${S}/loginAlias/${H2}`).remove());
    // Không chiếm khóa p_ đang trỏ về người khác
    await seed(`${S}/loginAlias/${P2}`, { email: "nv.khac.t1@hni23.local", at: Date.now() });
    await assertFails(t.ref(`${S}/loginAlias/${P2}`).set({ email: me.email, at: Date.now() }));
    await assertFails(db(null).ref(`${S}/loginAlias/${P1}`).set({ email: me.email, at: Date.now() }));
    // Không xóa được khóa chưa tồn tại (data.exists() guard)
    const H_NONE = "h_" + "e".repeat(32);
    await assertFails(t.ref(`${S}/loginAlias/${H_NONE}`).remove());
  });

  it("loginAlias: người dùng đã bị kick (cả Region lẫn temp) không thể ghi hoặc xóa loginAlias", async () => {
    const P_KICK = "p_" + "f".repeat(40);
    await seed(`${S}/roles/${USERS.temp.uid}`, "staff");
    const H_KICK = "h_" + "f".repeat(32);
    await seed(`${S}/loginAlias/${H_KICK}`, { email: USERS.temp.email, at: Date.now() });
    const oldAuthTimeSec = Math.floor(Date.now() / 1000) - 60;
    const kickTs = Date.now() - 1000;
    await seed(`${S}/kick/${USERS.region.uid}`, kickTs);
    await seed(`${S}/kick/${USERS.temp.uid}`, kickTs);

    const kickedRegion = testEnv.authenticatedContext(USERS.region.uid, { email: USERS.region.email, auth_time: oldAuthTimeSec }).database();
    const kickedTemp = testEnv.authenticatedContext(USERS.temp.uid, { email: USERS.temp.email, auth_time: oldAuthTimeSec }).database();

    await assertFails(kickedRegion.ref(`${S}/loginAlias/linh_kicked`).set({ email: "nv.linh@hni23.local", at: Date.now() }));
    await assertFails(kickedRegion.ref(`${S}/loginAlias/${H_KICK}`).remove());
    await assertFails(kickedTemp.ref(`${S}/loginAlias/${P_KICK}`).set({ email: USERS.temp.email, at: Date.now() }));
    await assertFails(kickedTemp.ref(`${S}/loginAlias/${H_KICK}`).remove());
  });

  it("V24.5: Admin đã bị đăng xuất mọi máy — phiên cũ không đọc/đổi được quyền, cột, tên, cờ đổi MK, kick của người khác; phiên mới vẫn dùng được", async () => {
    const U = USERS.region, T = USERS.staff1.uid;
    await seed(`${S}/kick/${U.uid}`, Date.now() - 1000);
    const old = testEnv.authenticatedContext(U.uid, { email: U.email, auth_time: Math.floor(Date.now() / 1000) - 60 }).database();
    for (const p of ["roles", "roleNames", "staffSlots", "loginAlias", `staffSlots/${T}`]) await assertFails(old.ref(`${S}/${p}`).once("value"));
    /** @type {[string, unknown][]} */
    const writes = [[`roles/${T}`, "manager"], [`roleNames/${T}`, "Ai đó"], [`staffSlots/${T}`, "*"], [`mustChangePw/${T}`, true], [`kick/${T}`, Date.now() - 500]];
    for (const [p, v] of writes) await assertFails(old.ref(`${S}/${p}`).set(v));
    // Vẫn đọc được quyền và mốc đăng xuất của chính mình (app cần để tự thoát phiên).
    await assertSucceeds(old.ref(`${S}/roles/${U.uid}`).once("value"));
    await assertSucceeds(old.ref(`${S}/kick/${U.uid}`).once("value"));
    const fresh = db("region");
    await assertSucceeds(fresh.ref(`${S}/roles`).once("value"));
    for (const [p, v] of writes) await assertSucceeds(fresh.ref(`${S}/${p}`).set(v));
  });
});

describe("Dữ liệu ngày (days / dayStaff / dayShared / dayPublic)", () => {
  it("Manager ghi days đúng cấu trúc; sai người ghi, byStaff, thiếu locked, khóa tháng/ngày sai đều bị chặn", async () => {
    const m = db("manager");
    await assertSucceeds(m.ref(`${S}/months/${MK}/days/7`).set(stamp("manager", { locked: false })));
    await assertFails(m.ref(`${S}/months/${MK}/days/8`).set(stamp("manager")));
    await assertFails(m.ref(`${S}/months/${MK}/days/8`).set(stamp("manager", { locked: false, byStaff: true })));
    await assertFails(m.ref(`${S}/months/${MK}/days/8`).set({ ...stamp("manager", { locked: false }), updatedBy: USERS.region.email }));
    await assertFails(m.ref(`${S}/months/2026-13/days/8`).set(stamp("manager", { locked: false })));
    await assertFails(m.ref(`${S}/months/${MK}/days/32`).set(stamp("manager", { locked: false })));
    await assertFails(m.ref(`${S}/months/${MK}/days/0`).set(stamp("manager", { locked: false })));
    await assertSucceeds(m.ref(`${S}/months/${MK}/days/7`).remove());
  });

  it("Staff không đọc/ghi được days và months tổng", async () => {
    await seed(`${S}/months/${MK}/days/7`, stamp("manager", { locked: false }));
    const s = db("staff2");
    await assertFails(s.ref(`${S}/months`).once("value"));
    await assertFails(s.ref(`${S}/months/${MK}/days/7`).set(stamp("staff2", { locked: false })));
  });

  it("Staff ghi dayStaff ô của mình khi ngày chưa khóa; bị chặn sang ô khác, sai người ghi, thời gian tương lai, tự xóa", async () => {
    const T = vnDay(0);
    const s1 = db("staff1");
    await staffTodayWrite(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/1`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/2`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/1`).set({ ...stamp("staff1"), updatedBy: USERS.staff2.email }));
    await assertFails(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/1`).set(stamp("staff1", { updatedAt: Date.now() + 60000 })));
    await assertFails(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/1`).remove());
    await assertFails(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/9`).set(stamp("staff1")));

    await staffTodayWrite(db("staffAll").ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/8`).set(stamp("staffAll")));
    await assertSucceeds(db("manager").ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/1`).remove());
  });

  it("V16.0: TK Nhân viên CHƯA được gắn cột không đọc/ghi được cột NV nào (trước đây = mọi cột)", async () => {
    const T = vnDay(0);
    await seed(`${S}/months/${T.mk}/dayStaff/${T.dk}/5`, stamp("manager"));
    await seed(`${S}/months/${T.mk}/daySlots/5/${T.dk}`, stamp("manager"));
    const s2 = db("staff2");
    await assertFails(s2.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/5`).set(stamp("staff2")));
    await assertFails(s2.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/5`).once("value"));
    await assertFails(s2.ref(`${S}/months/${T.mk}/daySlots/5`).once("value"));
    // Gắn "*" (máy chung) thì dùng được mọi cột
    await seed(`${S}/staffSlots/${USERS.staff2.uid}`, "*");
    await staffTodayWrite(s2.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/5`).set(stamp("staff2")));
    await assertSucceeds(s2.ref(`${S}/months/${T.mk}/daySlots/5`).once("value"));
  });

  it("V19.0: NV chỉ ghi dayStaff/dayShared của HÔM NAY trước 23h (giờ VN); hôm qua / ngày cũ hơn / tương lai bị chặn, Quản lý không bị giới hạn", async () => {
    const T = vnDay(0), Y = vnDay(-1), O = vnDay(-2), F = vnDay(1), OLD = vnDay(-40);
    const s1 = db("staff1");
    await staffTodayWrite(s1.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/1`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${Y.mk}/dayStaff/${Y.dk}/1`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${O.mk}/dayStaff/${O.dk}/1`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${F.mk}/dayStaff/${F.dk}/1`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${OLD.mk}/dayStaff/${OLD.dk}/1`).set(stamp("staff1")));
    // Đúng số ngày nhưng sai tháng (VD tháng trước) cũng bị chặn
    const prevMonthSameDay = `${Number(T.mk.slice(0, 4)) - 1}${T.mk.slice(4)}`;
    await assertFails(s1.ref(`${S}/months/${prevMonthSameDay}/dayStaff/${T.dk}/1`).set(stamp("staff1")));
    await assertFails(s1.ref(`${S}/months/${T.mk}/dayStaff/0${T.dk}/1`).set(stamp("staff1")));
    const s2 = db("staff2");
    await staffTodayWrite(s2.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staff2")));
    await assertFails(s2.ref(`${S}/months/${Y.mk}/dayShared/${Y.dk}`).set(stamp("staff2")));
    await assertFails(s2.ref(`${S}/months/${O.mk}/dayShared/${O.dk}`).set(stamp("staff2")));
    await assertFails(s2.ref(`${S}/months/${F.mk}/dayShared/${F.dk}`).set(stamp("staff2")));
    const m = db("manager");
    await assertSucceeds(m.ref(`${S}/months/${OLD.mk}/dayStaff/${OLD.dk}/1`).set(stamp("manager")));
    await assertSucceeds(m.ref(`${S}/months/${OLD.mk}/dayShared/${OLD.dk}`).set(stamp("manager")));
  });

  it("Staff KHÔNG ghi được dayStaff/dayShared khi ngày đã khóa (days hoặc dayPublic locked)", async () => {
    const T = vnDay(0), Y = vnDay(-1);
    await seed(`${S}/months/${T.mk}/days/${T.dk}`, stamp("manager", { locked: true }));
    await seed(`${S}/months/${Y.mk}/dayPublic/${Y.dk}`, { ...stamp("manager"), locked: true });
    const s = db("staffAll");
    await assertFails(s.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/0`).set(stamp("staffAll")));
    await assertFails(s.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staffAll")));
    await assertFails(s.ref(`${S}/months/${Y.mk}/dayStaff/${Y.dk}/0`).set(stamp("staffAll")));
    await assertFails(s.ref(`${S}/months/${Y.mk}/dayShared/${Y.dk}`).set(stamp("staffAll")));
    // Mở khóa lại thì ghi được
    await seed(`${S}/months/${T.mk}/days/${T.dk}`, stamp("manager", { locked: false }));
    await staffTodayWrite(s.ref(`${S}/months/${T.mk}/dayStaff/${T.dk}/0`).set(stamp("staffAll")));
    await staffTodayWrite(s.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staffAll")));
    // Manager vẫn sửa được ngày đã khóa
    await assertSucceeds(db("manager").ref(`${S}/months/${Y.mk}/dayStaff/${Y.dk}/0`).set(stamp("manager")));
  });

  it("V15.3: Đăng xuất mọi máy — phiên đăng nhập TRƯỚC mốc kick bị Rules chặn, phiên mới (sau kick) dùng bình thường", async () => {
    const T = vnDay(0);
    await seed(`${S}/months/${T.mk}/dayShared/${T.dk}`, stamp("manager"));
    await seed(`${S}/kick/${USERS.staff2.uid}`, Date.now() - 3600 * 1000);
    await assertSucceeds(db("staff2").ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).once("value"));
    await staffTodayWrite(db("staff2").ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staff2")));
    await seed(`${S}/kick/${USERS.staff2.uid}`, Date.now() + 120000);
    const s = db("staff2");
    await assertFails(s.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).once("value"));
    await assertFails(s.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staff2")));
    await assertSucceeds(s.ref(`${S}/kick/${USERS.staff2.uid}`).once("value"));
    await seed(`${S}/kick/${USERS.manager.uid}`, Date.now() + 120000);
    await assertFails(db("manager").ref(`${S}/months/${MK}/days/8`).set(stamp("manager", { locked: false })));
  });

  it("V15.3: Staff KHÔNG giả cờ byManager trên dayShared (chống giành CCQ của NV khác)", async () => {
    const T = vnDay(0);
    const s = db("staff2");
    await assertFails(s.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staff2", { byManager: true })));
    await staffTodayWrite(s.ref(`${S}/months/${T.mk}/dayShared/${T.dk}`).set(stamp("staff2")));
    await assertSucceeds(db("manager").ref(`${S}/months/${MK}/dayShared/8`).set(stamp("manager", { byManager: true })));
  });

  it("Staff đọc dayStaff/daySlots chỉ ở ô được giao; đọc dayShared/dayPublic/metaStaff/securityPublic được", async () => {
    await seed(`${S}/months/${MK}`, {
      dayStaff: { "7": { "1": stamp("manager"), "2": stamp("manager") } },
      daySlots: { "1": { "7": stamp("manager") }, "2": { "7": stamp("manager") } },
      dayShared: { "7": stamp("manager") },
      dayPublic: { "7": stamp("manager") },
      metaStaff: stamp("manager")
    });
    await seed(`${S}/securityPublic`, stamp("manager"));
    const s1 = db("staff1");
    await assertSucceeds(s1.ref(`${S}/months/${MK}/dayStaff/7/1`).once("value"));
    await assertFails(s1.ref(`${S}/months/${MK}/dayStaff/7/2`).once("value"));
    await assertSucceeds(s1.ref(`${S}/months/${MK}/daySlots/1`).once("value"));
    await assertFails(s1.ref(`${S}/months/${MK}/daySlots/2`).once("value"));
    await assertSucceeds(s1.ref(`${S}/months/${MK}/dayShared`).once("value"));
    await assertSucceeds(s1.ref(`${S}/months/${MK}/dayPublic`).once("value"));
    await assertSucceeds(s1.ref(`${S}/months/${MK}/metaStaff`).once("value"));
    await assertSucceeds(s1.ref(`${S}/securityPublic`).once("value"));
    await assertFails(s1.ref(`${S}/security`).once("value"));
    await assertFails(db("staff2").ref(`${S}/months/${MK}/dayStaff/7/2`).once("value")); // V16.0: chưa gắn cột -> không đọc
    await assertSucceeds(db("staffAll").ref(`${S}/months/${MK}/dayStaff/7/2`).once("value"));
  });

  it("Staff không ghi daySlots/dayPublic/meta; Manager xóa cả nhánh dayStaff/dayShared để reset được", async () => {
    const s = db("staff2");
    await assertFails(s.ref(`${S}/months/${MK}/daySlots/0/7`).set(stamp("staff2")));
    await assertFails(s.ref(`${S}/months/${MK}/dayPublic/7`).set(stamp("staff2")));
    await assertFails(s.ref(`${S}/months/${MK}/meta`).set(stamp("staff2")));
    await seed(`${S}/months/${MK}/dayStaff/7/0`, stamp("staff2"));
    await seed(`${S}/months/${MK}/dayShared/7`, stamp("staff2"));
    const m = db("manager");
    await assertSucceeds(m.ref(`${S}/months/${MK}/daySlots/0/7`).set(stamp("manager")));
    await assertSucceeds(m.ref(`${S}/months/${MK}/dayStaff`).remove());
    await assertSucceeds(m.ref(`${S}/months/${MK}/dayShared`).remove());
    await assertFails(m.ref(`${S}/months/${MK}/dayShared`).set({ "7": stamp("manager") }));
  });
});

describe("Cô lập tài khoản bị tắt & cửa hàng khác", () => {
  it("off:staff và người ngoài không đọc/ghi được dữ liệu cửa hàng", async () => {
    for (const who of ["offStaff", "outsider"]) {
      const d = db(who);
      await assertFails(d.ref(`${S}/securityPublic`).once("value"));
      await assertFails(d.ref(`${S}/months/${MK}/dayShared`).once("value"));
      await assertFails(d.ref(`${S}/months/${MK}/dayStaff/7/0`).set(stamp(who)));
      await assertFails(d.ref(`${S}/audit/a1`).set({ ts: Date.now(), by: USERS[who].email, action: "x" }));
    }
  });

  it("Manager cửa hàng khác không đọc/ghi được HNI23 và ngược lại", async () => {
    await assertFails(db("otherMgr").ref(`${S}/months`).once("value"));
    await assertFails(db("otherMgr").ref(`${S}/months/${MK}/days/7`).set(stamp("otherMgr", { locked: false })));
    await assertFails(db("manager").ref(`stores/other/months`).once("value"));
    await assertFails(db("region").ref(`stores/other/roles/u_x`).set("staff"));
  });

  it("Chưa đăng nhập: bị chặn mọi thứ", async () => {
    const d = db(null);
    await assertFails(d.ref(`${S}/securityPublic`).once("value"));
    await assertFails(d.ref(`${S}/roles`).once("value"));
    await assertFails(d.ref(`${S}/months/${MK}/dayShared/7`).set({ payload: "x" }));
  });
});

describe("Cấu hình bảo mật, thiết bị, nhật ký, sao lưu", () => {
  it("security/securityPublic: chỉ Manager/Region ghi, updatedBy phải trùng email đăng nhập", async () => {
    await assertSucceeds(db("manager").ref(`${S}/securityPublic`).set(stamp("manager")));
    await assertFails(db("manager").ref(`${S}/securityPublic`).set({ ...stamp("manager"), updatedBy: "khac@hni23.local" }));
    await assertFails(db("staff2").ref(`${S}/securityPublic`).set(stamp("staff2")));
    await assertSucceeds(db("region").ref(`${S}/security`).set(stamp("region")));
    await assertFails(db("manager").ref(`${S}/security`).set({ ...stamp("manager"), payload: "x".repeat(100001) }));
  });

  it("audit chỉ ghi thêm: tạo mới đúng người ghi; không sửa/xóa; không mốc tương lai; action ≤ 80 ký tự", async () => {
    const entry = who => ({ ts: Date.now() - 10, by: USERS[who].email, action: "Khóa sổ", detail: "ngày 7" });
    await assertSucceeds(db("staff2").ref(`${S}/audit/a1`).set(entry("staff2")));
    await assertFails(db("staff2").ref(`${S}/audit/a1`).set(entry("staff2")));
    await assertFails(db("manager").ref(`${S}/audit/a1`).remove());
    await assertFails(db("staff2").ref(`${S}/audit/a2`).set({ ...entry("staff2"), by: USERS.manager.email }));
    await assertFails(db("staff2").ref(`${S}/audit/a3`).set({ ...entry("staff2"), ts: Date.now() + 60000 }));
    await assertFails(db("staff2").ref(`${S}/audit/a4`).set({ ...entry("staff2"), action: "x".repeat(81) }));
    await assertFails(db("staff2").ref(`${S}/audit`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/audit`).once("value"));
  });

  it("V14.2 clientErrors: mọi vai trò ghi lỗi của chính mình 1 lần; chỉ QL/Admin đọc và xóa; giới hạn độ dài", async () => {
    const e = who => ({ ts: Date.now() - 10, by: USERS[who].email, msg: "TypeError: x is undefined", where: "index.html:1:2", ver: "V14.2", role: "staff" });
    await assertSucceeds(db("staff2").ref(`${S}/clientErrors/e1`).set(e("staff2")));
    await assertFails(db("staff2").ref(`${S}/clientErrors/e1`).set(e("staff2")));
    await assertFails(db("staff2").ref(`${S}/clientErrors/e2`).set({ ...e("staff2"), by: USERS.manager.email }));
    await assertFails(db("staff2").ref(`${S}/clientErrors/e3`).set({ ...e("staff2"), msg: "x".repeat(301) }));
    await assertFails(db("staff2").ref(`${S}/clientErrors/e4`).set({ ...e("staff2"), stack: "x".repeat(1201) }));
    await assertFails(db("staff2").ref(`${S}/clientErrors`).once("value"));
    await assertFails(db("staff2").ref(`${S}/clientErrors/e1`).remove());
    await assertSucceeds(db("manager").ref(`${S}/clientErrors`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/clientErrors/e1`).remove());
  });

  it("V18.3 conflicts: mọi vai trò thêm bản xung đột của mình 1 lần; chỉ QL/Admin đọc và xóa; sai định dạng bị chặn", async () => {
    const v = (who, extra) => ({ at: Date.now(), by: USERS[who].email, dk: "9", reason: "Máy khác cũng vừa sửa", kind: "conflict", cells: "[]", clientId: "c_test", ...(extra || {}) });
    await assertSucceeds(db("manager").ref(`${S}/conflicts/${MK}/abc123_x`).set(v("manager")));
    await assertSucceeds(db("staff2").ref(`${S}/conflicts/${MK}/abc124_y`).set(v("staff2", { kind: "backup", day: "{}" })));
    await assertFails(db("staff2").ref(`${S}/conflicts/${MK}/abc124_y`).set(v("staff2")));
    await assertFails(db("staff2").ref(`${S}/conflicts/${MK}/abc125_z`).set(v("manager")));
    await assertFails(db("staff2").ref(`${S}/conflicts/${MK}/abc124_y`).remove());
    await assertFails(db("staff2").ref(`${S}/conflicts`).once("value"));
    await assertFails(db("manager").ref(`${S}/conflicts/${MK}/abc126_w`).set(v("manager", { kind: "khac" })));
    await assertFails(db("manager").ref(`${S}/conflicts/${MK}/abc127_w`).set(v("manager", { dk: "32" })));
    await assertFails(db("manager").ref(`${S}/conflicts/${MK}/abc128_w`).set(v("manager", { at: Date.now() + 60000 })));
    await assertFails(db("manager").ref(`${S}/conflicts/${MK}/AB`).set(v("manager")));
    await assertFails(db("manager").ref(`${S}/conflicts/2026-13/abc129_w`).set(v("manager")));
    await assertFails(db("offStaff").ref(`${S}/conflicts/${MK}/abc130_w`).set(v("offStaff")));
    await assertSucceeds(db("manager").ref(`${S}/conflicts/${MK}`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/conflicts/${MK}/abc124_y`).remove());
  });

  it("V18.3 history: thêm lịch sử sửa đúng email mình, không sửa lại; chỉ QL/Admin đọc và dọn bớt", async () => {
    const v = (who, extra) => ({ at: Date.now(), by: USERS[who].email, kind: "ql", n: 1, changes: "[]", clientId: "c_test", ...(extra || {}) });
    await assertSucceeds(db("manager").ref(`${S}/history/${MK}/9/h1`).set(v("manager")));
    await assertSucceeds(db("staff1").ref(`${S}/history/${MK}/9/h2`).set(v("staff1", { kind: "nv2" })));
    await assertFails(db("staff1").ref(`${S}/history/${MK}/9/h2`).set(v("staff1", { kind: "nv2" })));
    await assertFails(db("staff1").ref(`${S}/history/${MK}/9/h3`).set(v("manager")));
    await assertFails(db("staff1").ref(`${S}/history/${MK}/9/h1`).remove());
    await assertFails(db("staff1").ref(`${S}/history`).once("value"));
    await assertFails(db("manager").ref(`${S}/history/${MK}/9/h4`).set(v("manager", { kind: "admin" })));
    await assertFails(db("manager").ref(`${S}/history/${MK}/40/h5`).set(v("manager")));
    await assertFails(db("manager").ref(`${S}/history/${MK}/9/h6`).set(v("manager", { changes: "x".repeat(20001) })));
    await assertSucceeds(db("manager").ref(`${S}/history/${MK}/9`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/history/${MK}/9`).update({ h1: null, h2: null }));
  });

  it("lateSubmits: Staff gửi 1 lần; không ghi đè; chỉ Manager/Region xóa", async () => {
    const v = { ts: Date.now(), by: USERS.staff2.email, mk: MK, dk: "7", payload: "{}", reason: "Quên gửi" };
    await assertSucceeds(db("staff2").ref(`${S}/lateSubmits/k1`).set(v));
    await assertFails(db("staff2").ref(`${S}/lateSubmits/k1`).set(v));
    await assertFails(db("staff2").ref(`${S}/lateSubmits/k1`).remove());
    await assertFails(db("staff2").ref(`${S}/lateSubmits/k2`).set({ ...v, reason: "x".repeat(201) }));
    await assertSucceeds(db("manager").ref(`${S}/lateSubmits/k1`).remove());
  });

  it("lateSubmitsDone (V14.1): chỉ Manager/Region đánh dấu & đọc; số đã xử lý thì Staff không gửi lại được", async () => {
    const v = { ts: Date.now(), by: USERS.staff2.email, mk: MK, dk: "8", payload: "{}", reason: "Ngày đã khóa" };
    const key = "ls_2026-12_8_2_abcdef0123456789abcd";
    await assertFails(db("staff2").ref(`${S}/lateSubmitsDone/${key}`).set({ ts: Date.now() }));
    await assertFails(db("staff2").ref(`${S}/lateSubmitsDone`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/lateSubmitsDone/${key}`).set({ ts: Date.now(), by: USERS.manager.email }));
    await assertFails(db("manager").ref(`${S}/lateSubmitsDone/bad`).set({ ts: Date.now() }));
    await assertFails(db("manager").ref(`${S}/lateSubmitsDone/${key}x`).set({ by: "x" }));
    await assertSucceeds(db("manager").ref(`${S}/lateSubmitsDone`).once("value"));
    await assertFails(db("staff2").ref(`${S}/lateSubmits/${key}`).set(v));
    await assertSucceeds(db("staff2").ref(`${S}/lateSubmits/ls_2026-12_8_2_other`).set(v));
    await assertSucceeds(db("manager").ref(`${S}`).update({
      [`lateSubmitsDone/ls_2026-12_8_2_other`]: { ts: Date.now(), by: USERS.manager.email },
      [`lateSubmits/ls_2026-12_8_2_other`]: null
    }));
    await assertSucceeds(db("manager").ref(`${S}/lateSubmitsDone/${key}`).remove());
  });

  it("lastLogin: mỗi TK chỉ ghi lần đăng nhập của chính mình; chỉ Manager/Region đọc & xóa", async () => {
    const { uid } = USERS.staff2;
    await assertSucceeds(db("staff2").ref(`${S}/lastLogin/${uid}`).set({ by: USERS.staff2.email, at: Date.now() }));
    await assertFails(db("staff2").ref(`${S}/lastLogin/${USERS.manager.uid}`).set({ by: USERS.staff2.email, at: Date.now() }));
    await assertFails(db("staff2").ref(`${S}/lastLogin/${uid}`).set({ by: USERS.manager.email, at: Date.now() }));
    await assertFails(db("staff2").ref(`${S}/lastLogin/${uid}`).set({ by: USERS.staff2.email, at: Date.now(), x: 1 }));
    await assertFails(db("staff2").ref(`${S}/lastLogin`).once("value"));
    await assertFails(db("staff2").ref(`${S}/lastLogin/${uid}`).remove());
    await assertSucceeds(db("manager").ref(`${S}/lastLogin`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/lastLogin/${uid}`).remove());
  });

  it("devices: mọi vai trò ghi thiết bị với by = email; chỉ Manager/Region xóa", async () => {
    await assertSucceeds(db("staff2").ref(`${S}/devices/d1`).set({ by: USERS.staff2.email, at: Date.now() }));
    await assertFails(db("staff2").ref(`${S}/devices/d2`).set({ by: USERS.manager.email, at: Date.now() }));
    await assertFails(db("staff2").ref(`${S}/devices/d1`).remove());
    await assertFails(db("staff2").ref(`${S}/devices`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/devices/d1`).remove());
  });

  it("backups: Manager tạo 1 lần/ngày, chỉ xóa bản cũ hơn 8 ngày; Region toàn quyền", async () => {
    const now = Date.now();
    const b = createdAt => ({ payload: "{}", createdAt, by: USERS.manager.email });
    const m = db("manager");
    await assertSucceeds(m.ref(`${S}/backups/2026-12-07`).set(b(now)));
    await assertFails(m.ref(`${S}/backups/2026-12-07`).set(b(now)));
    await assertFails(m.ref(`${S}/backups/2026-12-07`).remove());
    await assertFails(m.ref(`${S}/backups/07-12-2026`).set(b(now)));
    await seed(`${S}/backups/2026-11-01`, b(now - 9 * 86400000));
    await assertSucceeds(m.ref(`${S}/backups/2026-11-01`).remove());
    await assertFails(m.ref(`${S}/backups`).once("value"));
    await assertSucceeds(db("region").ref(`${S}/backups/2026-12-07`).remove());
    await assertFails(db("staff2").ref(`${S}/backups/2026-12-08`).set({ ...b(now), by: USERS.staff2.email }));
  });
});

describe("Thông báo Telegram/Zalo (notifySecrets / notifyQueue / notifySent)", () => {
  it("notifySecrets: Staff không đọc/ghi được; Manager/Region chỉ ghi đúng schema 11 trường hợp lệ", async () => {
    await seed(`${S}/notifySecrets`, { tgBotToken: "111:AAA" });
    await assertFails(db("staff2").ref(`${S}/notifySecrets`).once("value"));
    await assertFails(db("staff2").ref(`${S}/notifySecrets/tgBotToken`).set("evil"));
    await assertSucceeds(db("manager").ref(`${S}/notifySecrets`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/notifySecrets/tgChatId`).set("-100"));
    await assertSucceeds(db("manager").ref(`${S}/notifySecrets`).set({
      tgBotToken: "111:AAA",
      tgChatId: "-100",
      tgLookupIds: "12345",
      tgLookupPrivateOnly: true,
      zaloMode: "bot",
      zaloBotToken: "z_tok",
      zaloChatId: "z_id",
      zaloWebhookUrl: "https://example.test/hook",
      zaloWebhookSecret: "sec",
      updatedAt: Date.now(),
      updatedBy: USERS.manager.email
    }));
    await assertFails(db("manager").ref(`${S}/notifySecrets`).set("not-an-object"));
    await assertFails(db("manager").ref(`${S}/notifySecrets/evilKey`).set("hack"));
    await assertFails(db("region").ref(`${S}/notifySecrets`).set({ tgBotToken: "111:AAA", evilKey: "hack" }));
    await assertFails(db("manager").ref(`${S}/notifySecrets/tgBotToken`).set("x".repeat(2001)));
    await assertFails(db("manager").ref(`${S}/notifySecrets/zaloMode`).set("sms"));
    await assertFails(db("manager").ref(`${S}/notifySecrets/tgLookupPrivateOnly`).set("true"));
    await assertFails(db("manager").ref(`${S}/notifySecrets/updatedAt`).set(Date.now() + 60000));
    await assertSucceeds(db("manager").ref(`${S}/notifySecrets`).remove());
  });

  it("notifyQueue: Staff thêm mục mới hợp lệ; không ghi đè, không mạo danh byUid, không quá 4096 ký tự, không đọc hàng đợi", async () => {
    const s = db("staff2");
    const item = { text: "NV chốt", eventType: "staff_close", byUid: USERS.staff2.uid };
    await assertSucceeds(s.ref(`${S}/notifyQueue/staff_close_2026-12_d7_s0`).set(item));
    await assertFails(s.ref(`${S}/notifyQueue/staff_close_2026-12_d7_s0`).set(item));
    await assertFails(s.ref(`${S}/notifyQueue/q_2`).set({ ...item, byUid: USERS.manager.uid }));
    await assertFails(s.ref(`${S}/notifyQueue/q_3`).set({ ...item, text: "x".repeat(4097) }));
    await assertFails(s.ref(`${S}/notifyQueue/abc`).set(item)); // khóa < 4 ký tự
    await assertFails(s.ref(`${S}/notifyQueue/q_4`).set({ text: "thiếu eventType" }));
    await assertFails(s.ref(`${S}/notifyQueue/q_5`).set({ ...item, eventType: "custom" })); // V15.3: chỉ loại tin NV chốt ca
    await assertFails(s.ref(`${S}/notifyQueue/q_6`).set({ eventType: item.eventType, text: item.text })); // V15.3: bắt buộc byUid
    // V15.5: NV không được mượn khóa chống trùng của Cron / Quản lý (VD cron_eod_…) để chặn báo cáo cuối ngày
    await assertFails(s.ref(`${S}/notifyQueue/cron_eod_2026_12_d7`).set(item));
    await assertFails(s.ref(`${S}/notifyQueue/eod_lock_2026-12_d7`).set(item));
    await assertFails(s.ref(`${S}/notifyQueue/q_1700000000000_cd`).set({ ...item, dedupeKey: "cron_eod_2026_12_d7" }));
    await assertSucceeds(s.ref(`${S}/notifyQueue/q_1700000000000_ab`).set({ ...item, dedupeKey: "staff_close_2026-12_d7_s1_1" }));
    await assertFails(s.ref(`${S}/notifyQueue`).once("value"));
    await assertSucceeds(db("manager").ref(`${S}/notifyQueue/staff_close_2026-12_d7_s0`).remove());
  });

  it("notifySent: chỉ Manager/Region ghi dấu chống trùng; Staff không giả được dấu 'đã gửi'", async () => {
    await assertFails(db("staff2").ref(`${S}/notifySent/eod_lock_2026-12_d7`).set({ ok: true }));
    await assertSucceeds(db("manager").ref(`${S}/notifySent/eod_lock_2026-12_d7`).set({ ok: true }));
    await assertFails(db("staff2").ref(`${S}/notifySent`).once("value"));
  });
});

// V23.5: không ai (kể cả NV) nhét được dữ liệu lạ, quá to hoặc lồng nhau vào các nhánh mà mọi vai trò đều ghi được.
describe("V23.5: giới hạn trường phụ ở các nhánh nhiều vai trò cùng ghi", () => {
  const big = "x".repeat(5000);
  const cases = [
    ["devices", "d1", () => ({
      by: USERS.staff2.email, at: Date.now(), online: true, loginAt: Date.now(), uid: USERS.staff2.uid, role: "staff", tab: "day-7", pinnedSlot: -1,
      staffSlot: 2, staffName: "Nguyễn Thu Trang", actAsName: "", sharedMachine: false, month: MK, pendingDays: "1,2,3", pending: 3, label: "Windows · Chrome", app: "V23.5"
    })],
    ["lateSubmits", "ls_a1b2", () => ({ ts: Date.now(), by: USERS.staff2.email, role: "staff", mk: MK, dk: "7", slots: "1,2,3,4,5,6,7,8,9", reason: "Ngày đã khóa", payload: "x".repeat(20000) })],
    ["audit", "a1b2", () => ({ ts: Date.now() - 1000, by: USERS.staff2.email, role: "staff", action: "Sửa số", detail: "x".repeat(500) })],
    ["clientErrors", "c1b2", () => ({ ts: Date.now(), at: Date.now(), by: USERS.staff2.email, role: "staff", ver: "V23.5", msg: "x".repeat(300), where: "x".repeat(200), stack: "x".repeat(1200), ua: "x".repeat(160) })],
    [`conflicts/${MK}`, "abc_123", () => ({ at: Date.now(), by: USERS.staff2.email, dk: "7", reason: "x".repeat(300), kind: "conflict", clientId: "c1", cells: "x".repeat(20000), day: "x".repeat(20000) })],
    [`history/${MK}/7`, "h1b2", () => ({ at: Date.now(), by: USERS.staff2.email, kind: "nv3", n: 4, changes: "x".repeat(20000), clientId: "c1" })],
    ["notifyQueue", "staff_close_1", () => ({ eventType: "staff_close", title: "NV chốt ca", text: "x".repeat(4096), dedupeKey: "staff_close_1", byUid: USERS.staff2.uid, createdAt: Date.now() })]
  ];
  for (const [node, key, make] of cases) {
    it(`${node}: mẫu app đang ghi thì nhận; thêm trường quá dài hoặc lồng nhau thì chặn`, async () => {
      const ref = () => db("staff2").ref(`${S}/${node}/${key}`);
      await assertFails(ref().set({ ...make(), la: big }));
      await assertFails(ref().set({ ...make(), la: { a: { b: 1 } } }));
      await assertSucceeds(ref().set({ ...make(), phu: "ngắn" }));
    });
  }

  it("lateSubmits: tháng / ngày sai định dạng thì chặn", async () => {
    const v = { ts: Date.now(), by: USERS.staff2.email, mk: MK, dk: "7", payload: "{}" };
    await assertFails(db("staff2").ref(`${S}/lateSubmits/k1`).set({ ...v, mk: "2026-13" }));
    await assertFails(db("staff2").ref(`${S}/lateSubmits/k1`).set({ ...v, dk: "32" }));
    await assertFails(db("staff2").ref(`${S}/lateSubmits/k1`).set({ ...v, dk: "../x" }));
    await assertSucceeds(db("staff2").ref(`${S}/lateSubmits/k1`).set(v));
  });

  it("Số liệu của Quản lý: mốc giờ phải là số và mã máy phải là chữ (đồng bộ dựa vào 2 trường này)", async () => {
    const day = stamp("manager", { locked: false, byStaff: false });
    for (const [p, ok] of [[`months/${MK}/days/7`, day], [`months/${MK}/meta`, stamp("manager")], [`months/${MK}/metaStaff`, stamp("manager")], ["security", stamp("manager")], ["securityPublic", stamp("manager")]]) {
      await assertFails(db("manager").ref(`${S}/${p}`).set({ ...ok, updatedAt: "hôm nay" }));
      await assertFails(db("manager").ref(`${S}/${p}`).set({ ...ok, clientId: 12 }));
      await assertSucceeds(db("manager").ref(`${S}/${p}`).set(ok));
    }
    await assertFails(db("manager").ref(`${S}/appVersion`).set({ version: "V23.5", updatedAt: "x" }));
    await assertSucceeds(db("manager").ref(`${S}/appVersion`).set({ version: "V23.5", updatedAt: Date.now(), updatedBy: USERS.manager.email }));
  });
});
