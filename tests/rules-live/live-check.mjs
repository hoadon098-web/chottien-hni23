// Kiểm tra Rules ĐANG CHẠY trên Firebase thật: Nhân viên chỉ sửa được số HÔM NAY, trước 23h (giờ VN).
// An toàn với số liệu thật: cửa hàng thử riêng `stores/zz-rulecheck-<mã ngẫu nhiên>` + 2 tài khoản thử tạm, xong xóa sạch
// (xem common.mjs).
// Chạy: FIREBASE_SERVICE_ACCOUNT='<json>' node live-check.mjs   (CI: job "rules-live-check")
import { expectNewRules, openLiveSession, report, restWrite, vnDay } from "./common.mjs";

const ses = await openLiveSession("rulecheck", { staff: { role: "staff", slot: "1" }, manager: { role: "manager" } });
const { S, U, adb } = ses;
const stamp = (email) => ({ payload: JSON.stringify({ v: 1, rulecheck: ses.run }), updatedAt: Date.now(), updatedBy: email, clientId: `rulecheck_${ses.run}` });

async function expectWrite(who, path, value, allowed, label) {
  const r = await restWrite(who, path, value);
  ses.check(r.ok === allowed, `${label} → ${r.ok ? "ghi được" : "bị chặn"} (mong đợi: ${allowed ? "ghi được" : "bị chặn"})`, r.ok ? "" : `HTTP ${r.status} ${r.text}`);
}

try {
  const T = vnDay(0), Y = vnDay(-1), O = vnDay(-2), F = vnDay(1), OLD = vnDay(-40);
  const nv = U.staff, ql = U.manager;
  const sNV = () => stamp(nv.email), sQL = () => stamp(ql.email);
  const slotPath = (d) => `${S}/months/${d.mk}/dayStaff/${d.dk}/1`;

  // V19.0: từ 23h giờ VN Rules tự khóa NV sửa ngày hôm nay, bỏ quyền sửa hôm qua.
  // PR đổi Rules mà chưa deploy (Firebase đang chạy Rules cũ: hôm nay + hôm qua) -> chỉ kiểm phần chung của 2 bản.
  // V19.1: tự so Rules đang chạy với Rules của nhánh (trước đây PR nào cũng coi là "Rules cũ" -> báo sai sau khi V19.0 đã deploy).
  // V20.1: Rules V19.0 (khóa 23h, bỏ quyền sửa hôm qua) đã chạy trên Firebase thật, nên bản đang chạy và bản của nhánh
  // (kể cả PR đổi Rules ở nhánh khác như lastLogin) đều phải: hôm nay ghi được trước 23h, hôm qua bị chặn.
  const { note } = await expectNewRules(adb);
  ses.results.push(`ℹ ${note}`);
  const beforeCutoff = (Date.now() + 7 * 3600000) % 86400000 < 82800000;
  const cutLabel = beforeCutoff ? "trước 23h" : "sau 23h";
  const todayOk = beforeCutoff;
  await expectWrite(nv, slotPath(T), sNV(), todayOk, `NV sửa số HÔM NAY ${cutLabel} (${T.label})`);
  await expectWrite(nv, slotPath(Y), sNV(), false, `NV sửa số HÔM QUA (${Y.label})`);
  await expectWrite(nv, slotPath(O), sNV(), false, `NV sửa số HÔM KIA (${O.label})`);
  await expectWrite(nv, slotPath(F), sNV(), false, `NV sửa số NGÀY MAI (${F.label})`);
  await expectWrite(nv, slotPath(OLD), sNV(), false, `NV sửa số 40 ngày trước (${OLD.label})`);
  await expectWrite(nv, `${S}/months/${T.mk}/dayStaff/${T.dk}/2`, sNV(), false, "NV sửa cột của người khác (hôm nay)");
  await expectWrite(nv, `${S}/months/${T.mk}/dayShared/${T.dk}`, sNV(), todayOk, `NV ghi báo cáo chung HÔM NAY ${cutLabel} (${T.label})`);
  await expectWrite(nv, `${S}/months/${O.mk}/dayShared/${O.dk}`, sNV(), false, `NV ghi báo cáo chung HÔM KIA (${O.label})`);
  await expectWrite(ql, slotPath(OLD), sQL(), true, `QL sửa số 40 ngày trước (${OLD.label})`);
  // Ngày đã khóa sổ: NV bị chặn kể cả hôm nay
  await adb.ref(`${S}/months/${T.mk}/days/${T.dk}`).set({ ...sQL(), locked: true });
  await expectWrite(nv, slotPath(T), sNV(), false, `NV sửa số HÔM NAY khi Quản lý đã khóa sổ`);
} catch (e) {
  ses.check(false, `Lỗi khi chạy kiểm tra: ${e && e.message || e}`);
} finally {
  await ses.cleanup();
}

report("Rules trên Firebase thật (cửa hàng thử riêng)", ses);
process.exit(ses.failed ? 1 : 0);
