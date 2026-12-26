#!/usr/bin/env python3
"""
Tier 5: Quy trình mới của V12.3 chưa có E2E trước đây.
  F26 — Pre-Lock Guard (🛡️ Kiểm tra sổ 8 hạng mục trước khi khóa ngày)
  F27 — Lưu trữ cục bộ IndexedDB (migrate từ localStorage V12.2, stub __idbPrimary)
  F28 — Cloud Gateway: Đặt lại MK trực tiếp, bắt buộc đổi MK, thông báo cuối ngày khi khóa sổ
"""

from __future__ import annotations

import json
import re
from typing import Callable

from harness import HNI23Harness, PageSession, parse_money_vn
from tier4_scenarios import _seed_cloud_roles

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]

STORAGE_KEY = "hni23_v29_offline_full_v1"
IDB_META_KEY = "hni23_local_idb_v1"
LS_META_KEY = "hni23_idb_meta_v1"

_JS_GUARD_STATUSES = """() => Array.from(document.querySelectorAll('#preLockGuardModalBody .plg-item'))
  .map(e => (e.className.match(/lv-(ok|warn|err)/) || [])[1] || '?')"""

_JS_IDB_DAY3 = """async () => await new Promise(res => {
  const r = indexedDB.open('hni23_local_idb_v1');
  r.onerror = () => res(null);
  r.onsuccess = () => {
    const c = r.result;
    if (!c.objectStoreNames.contains('kv')) { c.close(); res(null); return; }
    const g = c.transaction('kv', 'readonly').objectStore('kv').get('db::HNI23');
    g.onsuccess = () => {
      const v = g.result; c.close();
      const d3 = v && v.db && v.db['2026-12'] && v.db['2026-12'].days && v.db['2026-12'].days['3'];
      res(v ? { savedAt: v.savedAt, isDb: !!v.__hniIdbDb, cuoc0: d3 ? d3.vals.cuoc[0] : null } : null);
    };
    g.onerror = () => { c.close(); res(null); };
  };
})"""


def _offline_day(h: HNI23Harness, day: int) -> PageSession:
    s = h.open_session(mode="offline")
    s.configure_hni23_staff()
    s.select_date(2026, 12, day)
    return s


def _click_lock(s: PageSession) -> None:
    s.page.locator("button:has-text('Khóa ngày')").first.click()
    s.page.wait_for_timeout(250)


def _guard_open(s: PageSession) -> bool:
    loc = s.page.locator("#preLockGuardModal.open")
    return loc.count() > 0 and loc.first.is_visible()


def _is_locked(s: PageSession) -> bool:
    return s.page.locator("button:has-text('Đã khóa ngày')").count() > 0


def _day_log_msgs(s: PageSession, day: int) -> list[str]:
    return s.page.evaluate(f"() => ((HNI.ensureMonth().days[{day}] || {{}}).dayLog || []).map(x => x.msg)")


# ==================== F26: Pre-Lock Guard ====================

def t5_01(h: HNI23Harness) -> None:
    # Ngày trống: bấm Khóa ngày khóa ngay 1 lần, không hiện checklist
    s = _offline_day(h, 4)
    try:
        _click_lock(s)
        assert not _guard_open(s), "Ngày trống không được mở Pre-Lock Guard"
        s.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=4000)
        msgs = _day_log_msgs(s, 4)
        assert any("Khóa sổ ngày" in m for m in msgs)
        assert not any("bỏ qua" in m for m in msgs)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t5_02(h: HNI23Harness) -> None:
    # Ngày có lệch tiền: Guard chặn, đúng trạng thái 8 mục, Đóng = hủy khóa, sửa nhanh 1 chạm làm mục 6 & 7 đạt
    s = _offline_day(h, 3)
    try:
        s.enter_sec1_cell(3, "cuoc", 0, "500000")
        s.enter_denom(3, 0, 1, 1)  # NV Toán nộp 1 tờ 200.000 -> lệch -300.000
        _click_lock(s)
        assert _guard_open(s), "Ngày có phát sinh & lệch tiền phải mở Pre-Lock Guard"
        st = s.page.evaluate(_JS_GUARD_STATUSES)
        assert len(st) == 8, st
        # 1 thiếu ERP/BCCS2 (warn) • 6 NV chưa xác nhận (warn) • 7 lệch chưa duyệt (err)
        assert st[0] == "warn" and st[5] == "warn" and st[6] == "err", st
        assert st[1:5] == ["ok", "ok", "ok", "ok"], st
        body = s.page.locator("#preLockGuardModalBody").inner_text()
        assert "Toán (-300.000đ)" in body
        assert "lỗi" in s.page.locator("#btnPreLockConfirmForce").inner_text()

        # Đóng = hủy, ngày vẫn mở
        s.page.locator("#preLockGuardModalBody button:has-text('Đóng')").click()
        s.page.wait_for_timeout(150)
        assert not _guard_open(s) and not _is_locked(s)

        # Mở lại, xác nhận thay NV + duyệt lệch ngay trên Guard
        _click_lock(s)
        s.page.locator("#preLockGuardModalBody button:has-text('XN thay')").click()
        s.page.wait_for_timeout(400)
        assert s.page.evaluate(_JS_GUARD_STATUSES)[5] == "ok"
        s.page.locator("#preLockGuardModalBody button:has-text('Duyệt lệch tất cả')").click()
        s.page.wait_for_timeout(400)
        st2 = s.page.evaluate(_JS_GUARD_STATUSES)
        assert st2[5] == "ok" and st2[6] == "ok", st2
        # V23.3: thiếu 300.000đ tiền mặt -> mục 8 (chia mệnh giá MB) vẫn đỏ vì chênh từ 100.000đ
        assert [i for i, x in enumerate(st2) if x == "err"] == [7], st2
        force_lbl = s.page.locator("#btnPreLockConfirmForce").inner_text()
        assert "1 lỗi" in force_lbl and "lưu ý" in force_lbl, force_lbl

        # Vẫn khóa: nhật ký ngày ghi rõ số cảnh báo bị bỏ qua
        s.page.locator("#btnPreLockConfirmForce").click()
        s.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=4000)
        warn_n = sum(1 for x in st2 if x != "ok")
        assert any(f"bỏ qua {warn_n} cảnh báo" in m for m in _day_log_msgs(s, 3)), _day_log_msgs(s, 3)
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t5_03(h: HNI23Harness) -> None:
    # Ngày đã khóa: 🛡️ Kiểm tra sổ chỉ xem, ẩn nút sửa nhanh; "Mở khóa để duyệt ngay" mở khóa và mở lại Guard có nút duyệt
    s = _offline_day(h, 3)
    try:
        s.enter_sec1_cell(3, "cuoc", 0, "500000")
        s.enter_denom(3, 0, 1, 1)
        s.lock_day(force_if_guarded=True)
        s.page.locator("#btnPreLockCheck").click()
        s.page.wait_for_timeout(250)
        assert _guard_open(s)
        btns = [b.inner_text() for b in s.page.locator("#preLockGuardModalBody button").all()]
        assert not any("XN thay" in b or "Duyệt lệch" in b for b in btns), btns
        assert any("Mở khóa ngày" in b for b in btns), btns
        assert s.page.locator("#btnPreLockConfirmForce").count() == 0
        assert "đang KHÓA SỔ" in s.page.locator("#preLockGuardModalBody").inner_text()

        s.page.locator("#preLockGuardModalBody button:has-text('Mở khóa để duyệt ngay')").click()
        if s.has_dialog():
            s.accept_dialog()
        s.page.locator("#preLockGuardModal.open").wait_for(state="visible", timeout=4000)
        assert not _is_locked(s)
        btns2 = [b.inner_text() for b in s.page.locator("#preLockGuardModalBody button").all()]
        assert any("Duyệt lệch tất cả" in b for b in btns2), btns2
        assert any("Mở khóa chỉnh sửa" in m for m in _day_log_msgs(s, 3)), _day_log_msgs(s, 3)
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F27: IndexedDB local storage ====================

def t5_04(h: HNI23Harness) -> None:
    # Ghi IndexedDB + mirror localStorage; khi localStorage chỉ còn stub __idbPrimary (tràn hạn mức) vẫn nạp đủ dữ liệu từ IndexedDB
    s = _offline_day(h, 3)
    try:
        s.enter_sec1_cell(3, "cuoc", 0, "500000")
        s.page.wait_for_timeout(600)
        rec = s.page.evaluate(_JS_IDB_DAY3)
        assert rec and rec["isDb"] and rec["cuoc0"] == 500000, rec
        meta = json.loads(s.page.evaluate(f"() => localStorage.getItem('{LS_META_KEY}')"))
        assert meta["isPrimaryStub"] is False and meta["ts"] == rec["savedAt"], meta
        assert "IndexedDB" in (s.page.evaluate("() => document.getElementById('idbStorageBadge')?.textContent || ''"))

        s.page.evaluate(
            f"""() => {{
              localStorage.setItem('{STORAGE_KEY}', JSON.stringify({{ __idbPrimary: true, savedAt: Date.now(), storeId: 'HNI23' }}));
              const m = JSON.parse(localStorage.getItem('{LS_META_KEY}')); m.isPrimaryStub = true;
              localStorage.setItem('{LS_META_KEY}', JSON.stringify(m));
            }}"""
        )
        s.page.reload()
        s.wait_ready()
        s.select_date(2026, 12, 3)
        assert parse_money_vn(s.read_sec1_cell(3, "cuoc", 0)) == 500000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t5_05(h: HNI23Harness) -> None:
    # Người dùng V12.2 chỉ có dữ liệu localStorage (chưa có IndexedDB) -> tự migrate sang IndexedDB, không mất số
    s = _offline_day(h, 3)
    try:
        s.enter_sec1_cell(3, "cuoc", 0, "500000")
        s.page.wait_for_timeout(600)
        s.page.evaluate(
            f"""async () => {{
              if (typeof HNI.flushPendingIdbWrites === 'function') await HNI.flushPendingIdbWrites();
              const compact = HNI.buildCompactDbForStorage(HNI.db);
              compact['2026-12'].days['3'].vals.cuoc[0] = 777000;
              localStorage.setItem('{STORAGE_KEY}', JSON.stringify(compact));
              localStorage.removeItem('{LS_META_KEY}');
            }}"""
        )
        res = s.page.evaluate(
            f"""async () => await new Promise(res => {{
              const r = indexedDB.deleteDatabase('{IDB_META_KEY}');
              r.onsuccess = () => res('ok'); r.onerror = () => res('err'); r.onblocked = () => res('blocked');
            }})"""
        )
        assert res in ("ok", "blocked"), res
        s.page.reload()
        s.wait_ready()
        s.select_date(2026, 12, 3)
        s.page.wait_for_timeout(500)
        assert parse_money_vn(s.read_sec1_cell(3, "cuoc", 0)) == 777000
        rec = s.page.evaluate(_JS_IDB_DAY3)
        assert rec and rec["isDb"] and rec["cuoc0"] == 777000, rec
        meta = json.loads(s.page.evaluate(f"() => localStorage.getItem('{LS_META_KEY}')") or "null")
        assert meta and meta["ts"] == rec["savedAt"], meta
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F28: Cloud Gateway (reset MK, bắt buộc đổi MK, thông báo) ====================

def _admin_open_setup_with_gateway(admin: PageSession, ns_name: str, *, notify: bool = False, notify_on_lock: bool = False) -> None:
    admin.page.locator("#btnCloudSync").click()
    admin.unlock_cloud_setup_tab()
    admin.page.locator("#inpGatewayUrl").fill(f"/__mock_gateway__/{ns_name}")
    chk = admin.page.locator("#chkNotifyEnabled")
    if chk.is_checked() != notify:
        chk.click()
    # V13.2: tin khi khóa sổ mặc định TẮT (chỉ còn báo cáo 16:00 / 22:30 qua Worker Cron) -> bài nào cần thì bật lại.
    lock_chk = admin.page.locator("#chkNotifyOnDayLock")
    if lock_chk.is_checked() != notify_on_lock:
        lock_chk.click()
    admin.page.locator("button:has-text('Lưu cấu hình Gateway')").click()
    admin.page.wait_for_function(
        "() => (document.getElementById('gwNotifyStatusMsg')?.innerText || '').includes('Đã lưu')", timeout=5000
    )


def t5_06(h: HNI23Harness) -> None:
    # Admin 🔑 Đặt lại MK qua Gateway -> NV đăng nhập bị buộc đổi MK (kiểm tra lỗi nhập) -> đổi xong cờ bị xóa, lần sau không hỏi lại
    ns = h.server.create_ns("t5_06")
    uids = _seed_cloud_roles(ns)
    staff_uid = uids["staff_uid"]
    admin = h.open_session(mode="cloud_gate", ns=ns)
    try:
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        _admin_open_setup_with_gateway(admin, ns.ns)
        admin.page.wait_for_function("() => document.getElementById('regionRolesList')?.innerText.includes('nv.phuong')", timeout=5000)
        admin.page.locator("#regionRolesList tr:has-text('nv.phuong') button:has-text('Đặt lại MK')").click()
        admin.page.locator("#regionResetPwModal.open").wait_for(state="visible", timeout=3000)
        assert staff_uid in admin.page.locator("#rrResetTargetInfo").inner_text()
        assert admin.page.locator("#rrResetMustChange").is_checked(), "Mặc định phải bật bắt buộc đổi MK"

        admin.page.locator("#rrResetNewPw").fill("Abc1234")
        admin.page.locator("#btnSubmitRegionResetPw").click()
        admin.page.wait_for_timeout(150)
        assert "tối thiểu 8" in admin.page.locator("#rrResetPwErr").inner_text()
        assert ns.users_by_uid[staff_uid]["password"] == "Staff1234"

        admin.page.locator("#regionResetPwModal button:has-text('Tạo ngẫu nhiên')").click()
        rnd = admin.page.locator("#rrResetNewPw").input_value()
        assert len(rnd) == 8, rnd
        admin.page.locator("#rrResetNewPw").fill("Reset2026")
        admin.page.locator("#btnSubmitRegionResetPw").click()
        admin.accept_dialog("Đã đặt lại mật khẩu")
        admin.page.locator("#regionResetPwModal.open").wait_for(state="hidden", timeout=3000)
        assert ns.users_by_uid[staff_uid]["password"] == "Reset2026"
        assert ns.get_tree(f"stores/HNI23/mustChangePw/{staff_uid}") is True
        audit = json.dumps(ns.get_tree("stores/HNI23/audit") or {}, ensure_ascii=False)
        assert "Đặt lại MK trực tiếp (Gateway)" in audit
        admin.assert_no_runtime_errors()
    finally:
        admin.close()

    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Reset2026")
        staff.page.locator("#forceChangePwModal.open").wait_for(state="visible", timeout=5000)
        save_btn = staff.page.locator("#forceChangePwModal button:has-text('Lưu')")
        staff.page.locator("#fcpNew").fill("Abc1234")
        staff.page.locator("#fcpNew2").fill("Abc1234")
        save_btn.click()
        # V25.2: phần lưu mật khẩu nằm ở khối tải lười, lời báo lỗi có thể hiện sau vài mili giây
        staff.page.locator("#fcpErr:has-text('tối thiểu 8')").wait_for(state="visible", timeout=3000)
        staff.page.locator("#fcpNew").fill("CaNhan2026")
        staff.page.locator("#fcpNew2").fill("CaNhan2027")
        save_btn.click()
        staff.page.locator("#fcpErr:has-text('không khớp')").wait_for(state="visible", timeout=3000)
        assert ns.get_tree(f"stores/HNI23/mustChangePw/{staff_uid}") is True
        staff.page.locator("#fcpNew2").fill("CaNhan2026")
        save_btn.click()
        staff.accept_dialog("Đã đặt mật khẩu mới")
        staff.page.locator("#forceChangePwModal.open").wait_for(state="hidden", timeout=3000)
        assert ns.users_by_uid[staff_uid]["password"] == "CaNhan2026"
        assert ns.get_tree(f"stores/HNI23/mustChangePw/{staff_uid}") is None
        staff.assert_no_runtime_errors()
    finally:
        staff.close()

    again = h.open_session(mode="cloud_gate", ns=ns)
    try:
        again.cloud_login("nv.phuong@hni23.vn", "CaNhan2026")
        again.page.wait_for_timeout(800)
        assert again.page.locator("#forceChangePwModal.open").count() == 0, "Đã đổi MK thì không được hỏi lại"
        again.assert_no_runtime_errors()
    finally:
        again.close()
        h.server.drop_ns(ns.ns)


def t5_07(h: HNI23Harness) -> None:
    # Bật thông báo: khóa sổ tự gửi Báo cáo cuối ngày 1 lần (mở khóa/khóa lại không gửi trùng); bỏ tích trên Guard thì không gửi
    ns = h.server.create_ns("t5_07")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns)
    try:
        a.cloud_login("admin@hni23.vn", "Admin1234")
        _admin_open_setup_with_gateway(a, ns.ns, notify=True, notify_on_lock=True)
        a.page.evaluate("() => { if (typeof HNI.closeCloudSyncModal === 'function') HNI.closeCloudSyncModal(); }")

        a.select_date(2026, 12, 5)
        _click_lock(a)
        a.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=4000)
        a.page.wait_for_timeout(800)
        sent = [(n["eventType"], n["dedupeKey"]) for n in ns.sent_notifications]
        # V27.3: khóa chống trùng kèm dấu nội dung (12 ký tự): số đổi thì gửi báo cáo mới, số y nguyên thì không gửi trùng
        assert len(sent) == 1 and sent[0][0] == "eod_report" and re.fullmatch(r"eod_lock_2026-12_d5_[0-9a-f]{12}", sent[0][1]), sent
        txt = ns.sent_notifications[0]["text"]
        assert "BÁO CÁO TỔNG KẾT CUỐI NGÀY" in txt and "05/12/2026" in txt, txt

        a.page.locator("button:has-text('Đã khóa ngày')").first.click()
        # Lưu ý: has-text('Khóa ngày') cũng khớp "Đã khóa ngày" (không phân biệt hoa thường),
        # nên phải chờ nút "Đã khóa ngày" biến mất mới chắc chắn ngày đã mở khóa.
        a.page.wait_for_function(
            "() => !Array.from(document.querySelectorAll('button')).some(b => (b.innerText || '').includes('Đã khóa ngày'))",
            timeout=4000,
        )
        a.drain_dialogs()
        # Chờ app đẩy xong việc mở khóa lên Cloud (ngày trống sau khi mở khóa bị dọn khỏi Cloud rồi tạo lại);
        # bấm Khóa ngày giữa lúc đó sẽ bị bỏ qua.
        a.page.wait_for_function("() => !HNI.cloudPushInFlight && HNI.cloudInFlightKeys.size === 0", timeout=6000)
        for _ in range(40):
            d5 = ns.get_tree("stores/HNI23/months/2026-12/days/5")
            if not d5 or d5.get("locked") is False:
                break
            a.page.wait_for_timeout(100)
        a.page.wait_for_timeout(600)
        a.page.wait_for_function("() => !HNI.cloudPushInFlight && HNI.cloudInFlightKeys.size === 0", timeout=6000)
        _click_lock(a)
        a.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=4000)
        a.page.wait_for_timeout(800)
        assert len(ns.sent_notifications) == 1, "Khóa lại cùng ngày không được gửi trùng báo cáo"

        a.select_date(2026, 12, 4)
        a.enter_sec1_cell(4, "cuoc", 0, "500000")
        _click_lock(a)
        assert _guard_open(a)
        chk = a.page.locator("#chkPreLockSendEod")
        assert chk.count() == 1 and chk.is_checked(), "Guard phải có tùy chọn gửi báo cáo, mặc định bật"
        chk.uncheck()
        a.page.locator("#btnPreLockConfirmForce").click()
        a.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=4000)
        a.page.wait_for_timeout(800)
        assert len(ns.sent_notifications) == 1, [n["dedupeKey"] for n in ns.sent_notifications]
        a.drain_dialogs()
        a.assert_no_runtime_errors()
    finally:
        a.close()
        h.server.drop_ns(ns.ns)


# ==================== V14.0: bấm ô không còn "nảy" ====================

_JS_ACTIVE_FID = "() => (document.activeElement && document.activeElement.dataset && document.activeElement.dataset.fid) || (document.activeElement ? document.activeElement.tagName : '')"


def t5_08(h: HNI23Harness) -> None:
    s = _offline_day(h, 6)
    try:
        p = s.page
        fid = "v-6-bank-1"
        a = p.locator(f"input[data-fid='{fid}']")
        a.click()
        p.keyboard.type("5000")
        p.mouse.click(5, 500)  # bấm ra vùng trống
        p.wait_for_timeout(250)
        assert p.evaluate(_JS_ACTIVE_FID) != fid, "Bấm ra ngoài: con trỏ không được kéo ngược về ô vừa sửa"
        p.keyboard.type("2000")
        p.wait_for_timeout(100)
        assert parse_money_vn(s.read_sec1_cell(6, "bank", 1)) == 5000, "Gõ sau khi rời ô không được đè số cũ"

        # Bấm vào tiêu đề mục sau khi sửa ô cũng không kéo con trỏ về
        a.click()
        p.keyboard.type("7000")
        p.locator("#sec1-card .card-title").first.click(position={"x": 300, "y": 10})
        p.wait_for_timeout(250)
        assert p.evaluate(_JS_ACTIVE_FID) != fid
        assert parse_money_vn(s.read_sec1_cell(6, "bank", 1)) == 7000

        # Bấm thẳng sang ô khác vẫn nhảy đúng ô mới và gõ được
        b_fid = "v-6-bank-2"
        a.click()
        p.keyboard.type("1000")
        p.locator(f"input[data-fid='{b_fid}']").click()
        p.keyboard.type("3000")
        p.keyboard.press("Enter")
        p.wait_for_timeout(150)
        assert parse_money_vn(s.read_sec1_cell(6, "bank", 1)) == 1000
        assert parse_money_vn(s.read_sec1_cell(6, "bank", 2)) == 3000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t5_09(h: HNI23Harness) -> None:
    s = h.open_session(mode="offline", has_touch=True, viewport=(412, 860))
    try:
        s.configure_hni23_staff()
        s.select_date(2026, 12, 6)
        p = s.page
        moves = []
        for slot in range(5):
            fid = f"v-6-bank-{slot}"
            loc = p.locator(f"input[data-fid='{fid}']")
            loc.scroll_into_view_if_needed()
            p.wait_for_timeout(60)
            y1 = loc.bounding_box()["y"]
            loc.tap()
            p.wait_for_timeout(200)
            y2 = loc.bounding_box()["y"]
            assert p.evaluate(_JS_ACTIVE_FID) == fid
            p.keyboard.type("1")
            moves.append(round(y2 - y1))
        assert all(abs(d) <= 4 for d in moves), f"Chạm ô trên điện thoại không được làm bảng nhảy lên/xuống: {moves}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        ("T5-01", "F26", "Pre-Lock Guard: ngày trống khóa ngay 1 lần, không mở checklist", t5_01),
        ("T5-02", "F26", "Pre-Lock Guard: chặn ngày lệch tiền, Đóng = hủy, XN thay + duyệt lệch 1 chạm, nhật ký ghi số cảnh báo bỏ qua", t5_02),
        ("T5-03", "F26", "Pre-Lock Guard trên ngày đã khóa: chỉ xem, ẩn nút duyệt, Mở khóa để duyệt mở lại Guard", t5_03),
        ("T5-04", "F27", "IndexedDB là nguồn chính: localStorage chỉ còn stub __idbPrimary vẫn nạp đủ số sau F5", t5_04),
        ("T5-05", "F27", "Migrate dữ liệu localStorage V12.2 sang IndexedDB khi chưa có IDB", t5_05),
        ("T5-06", "F28", "Admin Đặt lại MK qua Gateway -> NV bị buộc đổi MK (lỗi ngắn/không khớp) -> cờ bị xóa, lần sau không hỏi", t5_06),
        ("T5-07", "F28", "Khóa sổ tự gửi Báo cáo cuối ngày qua Gateway 1 lần, khóa lại không trùng, bỏ tích trên Guard thì không gửi", t5_07),
        ("T5-08", "F01", "V14.0 sửa ô rồi bấm ra ngoài: con trỏ không bị kéo về ô cũ, gõ tiếp không đè số", t5_08),
        ("T5-09", "F01", "V14.0 điện thoại: chạm lần lượt các ô không làm bảng nhảy lên/xuống", t5_09),
    ]
