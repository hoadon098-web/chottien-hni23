#!/usr/bin/env python3
"""Tier 6: đồng bộ thao tác duyệt / xử lý giữa NHIỀU MÁY Quản lý (V14.1)."""
from __future__ import annotations

import json
from typing import Callable

from harness import HNI23Harness, make_in_memory_xlsx
from tier4_scenarios import _seed_cloud_roles

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]


def _todo_ids(sess, day: int) -> list[str]:
    return sess.page.evaluate(f"() => HNI.getMgrTodoItems({day}).map(x => x.id)")


def _staff_confirm_with_diff(h, ns, staff, mgr, before_confirm=None):
    mgr.select_date(2026, 12, 6)
    buf = make_in_memory_xlsx([
        (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
        (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
        (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 1505000}),
    ], filename="erp_diff_06.xlsx")
    mgr.upload_smart_files([buf])
    mgr.accept_dialog()
    mgr.page.wait_for_timeout(500)
    staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
    staff.staff_unlock("849901")
    staff.select_date(2026, 12, 6)
    staff.pull_shared_if_needed()
    staff.enter_denom(6, 4, 0, 3)
    if before_confirm:
        before_confirm()
    staff.page.locator("#staffConfirmFab").click()
    staff.page.locator("#staffDiffReasonModal.open").wait_for(state="visible", timeout=3000)
    staff.page.locator("input[name='staffDiffReasonKind'][value='khac']").check()
    staff.page.locator("#staffDiffReasonInput").fill("Chênh lệch tiền lẻ 5k")
    staff.page.locator("#btnStaffDiffReasonOk").click()
    staff.page.locator("#staffSlipModal.open").wait_for(state="visible", timeout=3000)
    staff.page.locator("#staffSlipModal button:has-text('Đóng')").first.click()
    staff.page.wait_for_timeout(700)


def t6_01(h: HNI23Harness) -> None:
    # Máy QL A duyệt lệch -> máy QL B (cùng tài khoản) hết nhắc "NV lệch tiền mặt chờ duyệt"
    ns = h.server.create_ns("t6_01")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns)
    b = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.select_date(2026, 12, 6)
        _staff_confirm_with_diff(h, ns, staff, a)
        for s in (a, b):
            s.page.wait_for_function("() => HNI.getMgrTodoItems(6).some(x => x.id === 'cash')", timeout=10000)
        a.page.evaluate("() => HNI.mgrTodoApproveDiff(6, -1, true)")
        assert "cash" not in _todo_ids(a, 6)
        b.page.wait_for_function("() => !HNI.getMgrTodoItems(6).some(x => x.id === 'cash')", timeout=10000)
        # NV chạm lại máy (đăng nhập lại / mở ngày) không được làm mất dấu duyệt
        staff.page.reload()
        staff.page.wait_for_timeout(3000)
        a.page.wait_for_timeout(1500)
        assert "cash" not in _todo_ids(a, 6), _todo_ids(a, 6)
        assert "cash" not in _todo_ids(b, 6), _todo_ids(b, 6)
    finally:
        a.close(); b.close(); staff.close()
        h.server.drop_ns(ns.ns)


def t6_02(h: HNI23Harness) -> None:
    # Máy QL B để nền (chưa kịp đẩy bản gộp số NV) -> A duyệt lệch -> B đẩy muộn KHÔNG được xóa dấu duyệt của A
    ns = h.server.create_ns("t6_02")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns)
    b = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.select_date(2026, 12, 6)
        a.select_date(2026, 12, 6)
        # V18.0: không còn thay được hàm của module từ trang (từ V17.2 lệnh thay này đã không chặn được lượt đẩy
        # nội bộ). Giữ các bước gọi để kịch bản không đổi.
        _BLOCK = "() => {}"
        b.page.evaluate(_BLOCK)
        _staff_confirm_with_diff(h, ns, staff, a, before_confirm=lambda: a.page.evaluate(_BLOCK))
        for s in (a, b):
            s.page.wait_for_function("() => HNI.getMgrTodoItems(6).some(x => x.id === 'cash')", timeout=10000)
        a.page.wait_for_timeout(1500)
        a.page.evaluate("() => HNI.mgrTodoApproveDiff(6, -1, true)")
        assert "cash" not in _todo_ids(a, 6)
        a.page.wait_for_timeout(2000)
        b.page.evaluate("() => HNI.pushDirtyChangesToCloud(true)")
        b.page.wait_for_timeout(2500)
        a.page.wait_for_timeout(500)
        assert "cash" not in _todo_ids(b, 6), ("B", _todo_ids(b, 6))
        assert "cash" not in _todo_ids(a, 6), ("A", _todo_ids(a, 6))
        day = json.loads(ns.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        cf = day["staffConfirms"][4]
        assert cf and cf.get("apTs"), cf
    finally:
        a.close(); b.close(); staff.close()
        h.server.drop_ns(ns.ns)


def t6_03(h: HNI23Harness) -> None:
    # "Đã xử lý" số gửi sau khóa sổ trên máy A -> máy B hết; NV gửi lại đúng số đó (máy khác / bản cũ) không hiện lại
    ns = h.server.create_ns("t6_03")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns)
    b = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, allow_http_403=True, allow_offline_errors=True)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        a.select_date(2026, 12, 6)
        b.cloud_login("ql.toan@hni23.vn", "Manager123")
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.context.set_offline(True)
        staff.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        staff.enter_sec1_cell(6, "cuoc", 4, "15960000")
        staff.enter_denom(6, 4, 0, 32)
        a.page.locator("button:has-text('Khóa ngày')").click()
        a.page.wait_for_timeout(500)
        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        for s in (a, b):
            s.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=8000)
        items = ns.get_tree("stores/HNI23/lateSubmits") or {}
        assert len(items) == 1, items
        k0, it0 = next(iter(items.items()))
        assert k0.startswith("ls_2026-12_6_5_"), k0
        a.page.locator("#lateSubmitChip").click()
        a.page.locator("#lateSubmitModal.open").wait_for(state="visible", timeout=4000)
        a.page.locator("#lateSubmitModal button:has-text('Đã xử lý')").first.click()
        a.accept_dialog()
        a.page.wait_for_timeout(400)
        assert a.page.locator("#lateSubmitChip").count() == 0
        b.page.wait_for_function("() => !document.getElementById('lateSubmitChip')", timeout=6000)
        assert (ns.get_tree("stores/HNI23/lateSubmitsDone") or {}).get(k0), "Đã lưu dấu xử lý lên Cloud"
        # NV gửi lại đúng số đó (quên dấu đã gửi trên máy) -> Rules chặn
        staff.page.evaluate("() => { HNI.lateSubmitSent.clear(); localStorage.removeItem('hni23_late_submit_sent_v1'); }")
        staff.page.evaluate(f"() => HNI.sendLateSubmitToCloud('2026-12', '6', {json.dumps(it0['payload'])}, 'gửi lại')")
        staff.page.wait_for_timeout(800)
        assert not (ns.get_tree("stores/HNI23/lateSubmits") or {}), ns.get_tree("stores/HNI23/lateSubmits")
        # Máy NV bản cũ gửi bằng khóa ngẫu nhiên -> máy QL tự gỡ, không hiện lại
        legacy = dict(it0)
        legacy["ts"] = {".sv": "timestamp"}
        staff.page.evaluate(f"() => HNI.fbDb.ref('stores/HNI23/lateSubmits').push().set(Object.assign({json.dumps(legacy)}, {{ ts: firebase.database.ServerValue.TIMESTAMP }}))")
        staff.page.wait_for_timeout(1500)
        assert a.page.locator("#lateSubmitChip").count() == 0
        assert b.page.locator("#lateSubmitChip").count() == 0
        assert not (ns.get_tree("stores/HNI23/lateSubmits") or {}), ns.get_tree("stores/HNI23/lateSubmits")
    finally:
        a.close(); b.close(); staff.close()
        h.server.drop_ns(ns.ns)


def _wait_cell(sess, day: int, key: str, slot: int, value: int, timeout: int = 10000) -> None:
    sess.page.wait_for_function(
        f"() => {{ const m = HNI.db['2026-12']; const d = m && m.days && m.days['{day}']; return !!d && Number(d.vals['{key}'][{slot}]) === {value}; }}",
        timeout=timeout,
    )


def _wait_server_cell(ns, sess, day: int, key: str, slot: int, value: int, timeout_s: float = 10.0) -> None:
    # chờ bằng page.wait_for_timeout (không dùng time.sleep): Playwright chỉ xử lý route/mạng giả khi đang được gọi
    last = None
    for _ in range(int(timeout_s / 0.2)):
        node = ns.get_tree(f"stores/HNI23/months/2026-12/days/{day}")
        if node and isinstance(node.get("payload"), str):
            last = json.loads(node["payload"])["vals"][key][slot]
            if last == value:
                return
        sess.page.wait_for_timeout(200)
    raise AssertionError(f"Cloud ngày {day} ô {key}[{slot}] = {last}, mong đợi {value}")


def t6_04(h: HNI23Harness) -> None:
    # V18.3: 2 máy QL cùng sửa 1 ô ra 2 số khác (máy A đang mất mạng) -> máy A báo ⚠️ Xung đột, bản ghi lên Cloud,
    # lịch sử sửa ghi đủ 2 lần; trong màn hình so sánh chọn số của máy B -> mọi máy về đúng số B.
    ns = h.server.create_ns("t6_04")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns, allow_offline_errors=True)
    b = h.open_session(mode="cloud_gate", ns=ns)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.cloud_login("ql.toan@hni23.vn", "Manager123")
        a.select_date(2026, 12, 6)
        b.select_date(2026, 12, 6)
        a.enter_sec1_cell(6, "cuoc", 0, "1000000")
        _wait_cell(b, 6, "cuoc", 0, 1000000)
        a.page.wait_for_timeout(800)
        a.context.set_offline(True)
        a.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        a.enter_sec1_cell(6, "cuoc", 0, "1200000")
        b.enter_sec1_cell(6, "cuoc", 0, "1300000")
        _wait_server_cell(ns, b, 6, "cuoc", 0, 1300000)
        a.context.set_offline(False)
        a.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        a.page.locator("#btnConflictCenter.has-unseen").wait_for(state="visible", timeout=10000)
        # bản gộp giữ số của máy vừa có mạng lại (A); máy B nhận số đó, không báo xung đột; máy A KHÔNG quay về số cũ
        _wait_server_cell(ns, a, 6, "cuoc", 0, 1200000)
        _wait_cell(b, 6, "cuoc", 0, 1200000)
        a.page.wait_for_timeout(1500)
        _wait_cell(a, 6, "cuoc", 0, 1200000, timeout=1000)
        a.page.wait_for_timeout(1200)
        assert not b.page.evaluate("() => localStorage.getItem('hni23_cloud_conflict_backups_v1')"), "Máy B không tự sinh xung đột"
        conflicts = ns.get_tree("stores/HNI23/conflicts/2026-12") or {}
        assert len(conflicts) == 1, conflicts
        rec = next(iter(conflicts.values()))
        assert rec["kind"] == "conflict" and rec["dk"] == "6", rec
        cells = json.loads(rec["cells"])
        assert cells == [{"t": "v", "k": "cuoc", "s": 0, "mine": 1200000, "cloud": 1300000}], cells
        hist = ns.get_tree("stores/HNI23/history/2026-12/6") or {}
        changes = sorted(json.loads(x["changes"])[0]["to"] for x in hist.values())
        assert {1000000, 1200000, 1300000} <= set(changes), changes
        # Màn hình so sánh: chọn số của máy khác (cột Cloud)
        a.page.locator("#btnConflictCenter").click()
        modal = a.page.locator("#conflictCenterModal.open")
        modal.wait_for(state="visible", timeout=4000)
        assert "Cước" in modal.inner_text(), modal.inner_text()[:600]
        assert not a.page.locator("#btnConflictCenter.has-unseen").count(), "Mở màn hình rồi thì hết báo mới"
        modal.locator(".cf-card.cf-conflict .cf-row").first.locator(".cf-opt").nth(1).locator("button:has-text('Dùng số này')").click()
        _wait_cell(a, 6, "cuoc", 0, 1300000)
        _wait_cell(b, 6, "cuoc", 0, 1300000)
        a.page.wait_for_timeout(1500)
        day = json.loads(ns.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        assert day["vals"]["cuoc"][0] == 1300000, day["vals"]["cuoc"]
        # Tab lịch sử sửa của ngày đang xem
        modal.locator(".conflict-tabs button[data-tab='history']").click()
        a.page.wait_for_function("() => document.querySelectorAll('#conflictCenterBody .cf-hist').length >= 3", timeout=6000)
        # Bấm "Xong, ẩn" -> bản ghi mất cả trên máy lẫn Cloud
        modal.locator(".conflict-tabs button[data-tab='conflicts']").click()
        modal.locator(".cf-card button:has-text('Xong, ẩn')").first.click()
        a.page.wait_for_timeout(800)
        assert not (ns.get_tree("stores/HNI23/conflicts/2026-12") or {}), ns.get_tree("stores/HNI23/conflicts/2026-12")
    finally:
        a.close(); b.close()
        h.server.drop_ns(ns.ns)


def t6_05(h: HNI23Harness) -> None:
    # V18.3: còn số chưa gửi (mất mạng) mà bấm Đăng xuất -> hỏi lại, bấm "Ở lại chờ gửi" thì vẫn đăng nhập;
    # có mạng lại, gửi xong thì đăng xuất không hỏi.
    ns = h.server.create_ns("t6_05")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns, allow_offline_errors=True)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        a.select_date(2026, 12, 6)
        a.context.set_offline(True)
        a.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        a.enter_sec1_cell(6, "cuoc", 0, "2500000")
        chip = a.page.locator("#btnCloudSync").inner_text()
        assert "chờ gửi" in chip.lower() or "mất kết nối" in chip.lower(), chip
        a.page.evaluate("() => HNI.openCloudSyncModal()")
        a.page.locator("button[data-act-click='signOutFirebaseCloud()']").first.click()
        a.accept_dialog("Đăng xuất khỏi")
        msg = a.cancel_dialog("CHƯA gửi lên Cloud", timeout_ms=12000)
        assert "Vẫn ĐĂNG XUẤT" in msg, msg
        a.page.wait_for_timeout(300)
        assert "cloud-gate-locked" not in (a.page.locator("body").get_attribute("class") or "")
        a.context.set_offline(False)
        a.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        _wait_server_cell(ns, a, 6, "cuoc", 0, 2500000)
        a.page.wait_for_timeout(800)
        a.page.locator("button[data-act-click='signOutFirebaseCloud()']").first.click()
        a.accept_dialog("Đăng xuất khỏi")
        a.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=10000)
        assert not a.has_dialog()
    finally:
        a.close()
        h.server.drop_ns(ns.ns)


def get_checks() -> list[CheckTuple]:
    return [
        ("T6-01", "SYNC", "Duyệt lệch trên máy QL A -> máy QL B hết nhắc", t6_01),
        ("T6-02", "SYNC", "Máy QL B đẩy muộn không xóa dấu duyệt lệch của máy A", t6_02),
        ("T6-03", "SYNC", "Đã xử lý số gửi sau khóa sổ đồng bộ mọi máy QL, NV gửi lại không hiện lại", t6_03),
        ("T6-04", "SYNC", "V18.3: 2 máy QL cùng sửa 1 ô -> báo xung đột, lưu Cloud, lịch sử sửa, chọn số đúng", t6_04),
        ("T6-05", "SYNC", "V18.3: còn số chưa gửi mà bấm Đăng xuất -> hỏi lại, chọn ở lại thì vẫn đăng nhập", t6_05),
    ]
