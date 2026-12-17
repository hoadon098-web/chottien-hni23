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
    mgr.wait_cloud_synced(timeout_ms=15000)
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
    staff.page.locator("#staffSlipModal.open").wait_for(state="visible", timeout=8000)
    staff.page.locator("#staffSlipModal button:has-text('Đóng')").first.click()
    staff.page.locator("#staffSlipModal.open").wait_for(state="hidden", timeout=5000)
    staff.wait_cloud_synced(timeout_ms=15000)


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
        a.page.locator("button:has-text('Đã khóa ngày')").wait_for(state="visible", timeout=6000)
        a.wait_cloud_synced(timeout_ms=15000)
        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        for s in (a, b):
            s.page.locator("#lateSubmitChip").wait_for(state="visible", timeout=8000)
        items = ns.get_tree("stores/HNI23/lateSubmits") or {}
        assert len(items) == 1, items
        k0, it0 = next(iter(items.items()))
        assert k0.startswith("ls_2026-12_6_5_"), k0
        a.page.locator("#lateSubmitChip").click()
        a.page.locator("#lateSubmitModal.open").wait_for(state="visible", timeout=8000)
        a.page.locator("#lateSubmitModal button:has-text('Đã xử lý')").first.click()
        a.accept_dialog()
        a.page.wait_for_function("() => !document.getElementById('lateSubmitChip')", timeout=6000)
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
        modal.wait_for(state="visible", timeout=8000)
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
        for _ in range(40):
            if not (ns.get_tree("stores/HNI23/conflicts/2026-12") or {}):
                break
            a.page.wait_for_timeout(150)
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


def t6_06(h: HNI23Harness) -> None:
    # CHROME_REPRO_A: NV xin nhận khoản thẻ + khoản CK DV -> NV mất mạng -> QL từ chối thẻ & chuyển CK DV sang NV khác
    # -> NV sửa ô Cước (không chạm claim) rồi có mạng lại -> KHÔNG được hồi sinh cardClaims/ckClaims cũ của NV.
    ns = h.server.create_ns("t6_06")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, allow_offline_errors=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        c_buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "700101-Nguyễn Thu Trang", "C": "Payoo", "D": 1390000, "E": 0}),
        ], filename="card_repro_a.xlsx")
        ck_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 10:00", "D": "0", "E": "450,000", "G": "111", "H": "FT_CLAIM_1", "I": "CK"}),
        ], filename="ck_repro_a.xlsx")
        mgr.upload_smart_files([c_buf, ck_buf])
        mgr.close_batch_summary_modal()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        staff.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        staff.open_ck_dv_modal()
        staff.page.locator("#ckDvDetailTbody input[type='checkbox']").first.check()
        staff.close_ck_dv_modal_if_open()
        staff.wait_cloud_synced(timeout_ms=15000)

        mgr.page.wait_for_function(
            "() => { const d = HNI.ensureMonth().days[6]; return d && Array.isArray(d.cardClaims[4]) && d.cardClaims[4].length === 1 && Array.isArray(d.ckClaims[4]) && d.ckClaims[4].length === 1; }",
            timeout=10000,
        )

        # Staff mất mạng
        staff.context.set_offline(True)
        staff.page.evaluate("() => window.dispatchEvent(new Event('offline'))")

        # Manager từ chối yêu cầu thẻ của Phương & chuyển khoản CK DV sang Toán (slot 0)
        mgr.open_card_pick_modal()
        mgr.page.locator("#cardPickTbody button:has-text('Từ chối')").first.click()
        mgr.accept_dialog()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        mgr.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)

        mgr.open_ck_dv_modal()
        mgr.page.locator("#ckDvDetailTbody select.ck-assign-sel").first.select_option("0")
        mgr.accept_dialog()
        mgr.close_ck_dv_modal_if_open()
        mgr.wait_cloud_synced(timeout_ms=15000)

        # Staff sửa ô Cước (slot 4) khi đang offline rồi có mạng lại
        staff.enter_sec1_cell(6, "cuoc", 4, "200000")
        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        _wait_server_cell(ns, staff, 6, "cuoc", 4, 200000)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_timeout(1500)

        for sess in (mgr, staff):
            sess.page.wait_for_function(
                "() => { const d = HNI.ensureMonth().days[6]; return d && Number(d.vals.cuoc[4]) === 200000 && (!d.cardClaims[4] || d.cardClaims[4].length === 0) && (!d.ckClaims[4] || d.ckClaims[4].length === 0); }",
                timeout=10000,
            )
        day_srv = json.loads(ns.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        assert day_srv["vals"]["cuoc"][4] == 200000, day_srv["vals"]["cuoc"]
        assert day_srv["cardClaims"][4] == [], day_srv["cardClaims"]
        assert day_srv["ckClaims"][4] == [], day_srv["ckClaims"]
        assert len(day_srv["ckClaims"][0]) == 1 and day_srv["vals"]["ck_dv"][0] == 450000, day_srv
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t6_07(h: HNI23Harness) -> None:
    # CHROME_REPRO_B: QL đảo 2 khoản thẻ bằng tiền nhau (MP_A: slot 4 -> 0, MP_B: slot 0 -> 4) trong lúc NV mất mạng
    # rồi NV nạp thêm file thẻ (MP_A 100k + MP_C 50k) và có mạng lại -> slot 4 phải ra đúng 150.000đ (MP_B + MP_C).
    ns = h.server.create_ns("t6_07")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, allow_offline_errors=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        c_base = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "MÃ PHIẾU", "C": "THU NGÂN", "D": "LOẠI THẺ", "E": "TIỀN THU", "F": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "MP_A", "C": "849901-Đinh Thanh Phương", "D": "Payoo", "E": 100000, "F": 0}),
            (4, {"A": "06/12/2026", "B": "MP_B", "C": "700102-Lê Ngọc Toán", "D": "Payoo", "E": 100000, "F": 0}),
        ], filename="card_base.xlsx")
        mgr.upload_smart_files([c_base])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        _wait_cell(staff, 6, "payoo", 4, 100000)
        staff.wait_cloud_synced(timeout_ms=15000)

        # Staff mất mạng
        staff.context.set_offline(True)
        staff.page.evaluate("() => window.dispatchEvent(new Event('offline'))")

        # Manager gán MP_A (4 -> 0) và MP_B (0 -> 4)
        mgr._ensure_sec1_row_visible("v-6-payoo-4")
        mgr.page.locator("button.btn-detail-badge[data-act-click*=\"openCardDetailModal(6,'payoo',4)\"]").click()
        mgr.page.locator("#cardDetailModal.open").wait_for(state="visible", timeout=5000)
        mgr.page.locator("#cardDetailTbody select").first.select_option("0")
        mgr.page.locator("#cardDetailTbody button:has-text('Gán')").first.click()
        mgr.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        mgr.page.locator("#cardDetailModal.open").wait_for(state="hidden", timeout=5000)

        mgr.page.locator("button.btn-detail-badge[data-act-click*=\"openCardDetailModal(6,'payoo',0)\"]").click()
        mgr.page.locator("#cardDetailModal.open").wait_for(state="visible", timeout=5000)
        mgr.page.wait_for_function("() => document.querySelectorAll('#cardDetailTbody tr').length === 2", timeout=5000)
        # Gán MP_B (dòng đầu tiên của Toán) sang slot 4 (Phương)
        rows0 = mgr.page.locator("#cardDetailTbody tr")
        for r_i in range(rows0.count()):
            if "MP_B" in rows0.nth(r_i).inner_text():
                rows0.nth(r_i).locator("select").select_option("4")
                rows0.nth(r_i).locator("button:has-text('Gán')").click()
                break
        mgr.page.locator("#cardDetailModal button:has-text('Đóng')").first.click()
        mgr.page.locator("#cardDetailModal.open").wait_for(state="hidden", timeout=5000)
        mgr.wait_cloud_synced(timeout_ms=15000)

        # Offline Staff nạp file thẻ mới của mình (chứa MP_A 100k + MP_C 50k -> 150k) rồi có mạng lại
        c_add = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "MÃ PHIẾU", "C": "THU NGÂN", "D": "LOẠI THẺ", "E": "TIỀN THU", "F": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "MP_A", "C": "849901-Đinh Thanh Phương", "D": "Payoo", "E": 100000, "F": 0}),
            (4, {"A": "06/12/2026", "B": "MP_C", "C": "849901-Đinh Thanh Phương", "D": "Payoo", "E": 50000, "F": 0}),
        ], filename="card_add.xlsx")
        staff.upload_smart_files([c_add])
        staff.accept_dialog()
        assert staff.page.evaluate("() => Number(HNI.ensureMonth().days[6].vals.payoo[4])") == 150000

        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        _wait_server_cell(ns, staff, 6, "payoo", 4, 150000)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_function(
            "() => { const d = HNI.ensureMonth().days[6]; return d && Number(d.vals.payoo[4]) === 150000 && Number(d.vals.payoo[0]) === 100000; }",
            timeout=10000,
        )
        staff.page.wait_for_function(
            "() => { const d = HNI.ensureMonth().days[6]; return d && Number(d.vals.payoo[4]) === 150000 && (d.cardItems || []).filter(x => x.staffIdx === 4).length === 2; }",
            timeout=10000,
        )
        day_srv = json.loads(ns.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        assert day_srv["vals"]["payoo"][4] == 150000 and day_srv["vals"]["payoo"][0] == 100000, day_srv["vals"]["payoo"]
        slot4_details = sorted(it["detail"] for it in day_srv["cardItems"] if it["staffIdx"] == 4)
        assert len(slot4_details) == 2 and any("MP_B" in s for s in slot4_details) and any("MP_C" in s for s in slot4_details), day_srv["cardItems"]
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def _ensure_sw_reports_cached(sess) -> None:
    sess.page.evaluate(
        """async () => {
            await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
            await navigator.serviceWorker.ready;
            if (!navigator.serviceWorker.controller) {
                await new Promise((resolve) => {
                    const onCtrl = () => {
                        if (navigator.serviceWorker.controller) {
                            navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
                            resolve();
                        }
                    };
                    navigator.serviceWorker.addEventListener('controllerchange', onCtrl);
                    setTimeout(resolve, 4000);
                });
            }
        }"""
    )
    sess.page.wait_for_function("() => Boolean(navigator.serviceWorker.controller)", timeout=8000)
    sess.wait_async_js(
        """async () => {
            const ks = await caches.keys();
            const k = ks.find(x => x.indexOf('hni23-') === 0);
            if (!k) return false;
            const c = await caches.open(k);
            return Boolean(await c.match('./chunk-reports.js'));
        }""",
        timeout_ms=8000,
    )


def t6_08(h: HNI23Harness) -> None:
    # CHROME_REPRO_CKDV_PRUNE_UPLOAD: tên file >=138 ký tự + nén tháng cũ (pTx + repId) vs [Gộp thêm] offline,
    # nạp lại file đã nén không cộng đúp, và [Thay hẳn] cùng tên file.
    ns = h.server.create_ns("t6_08")
    _seed_cloud_roles(ns)
    ns.seed_user("ql2@hni23.vn", "Manager234", role="manager", display_name="ql2 — Phó QL")
    meta_12 = ns.get_tree("stores/HNI23/months/2026-12/meta")
    meta_st_12 = ns.get_tree("stores/HNI23/months/2026-12/metaStaff")
    ns.seed_tree("stores/HNI23/months/2026-08/meta", meta_12)
    ns.seed_tree("stores/HNI23/months/2026-08/metaStaff", meta_st_12)
    mgr_a = h.open_session(mode="cloud_gate", ns=ns)
    mgr_b = h.open_session(mode="cloud_gate", ns=ns, service_workers="allow", allow_offline_errors=True)
    try:
        mgr_a.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr_b.cloud_login("ql2@hni23.vn", "Manager234")
        _ensure_sw_reports_cached(mgr_b)
        mgr_a.select_date(2026, 8, 6)
        mgr_b.select_date(2026, 8, 6)

        fn138 = ("a" * 133) + ".xlsx"
        assert len(fn138) == 138
        ck_base = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/08/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/08/2026 09:00", "D": "0", "E": "100,000", "G": "111", "H": "FT000001", "I": "Base1"}),
            (4, {"A": "06/08/2026 09:05", "D": "0", "E": "200,000", "G": "111", "H": "FT000002", "I": "Base2"}),
        ], filename=fn138)
        mgr_a.upload_smart_files([ck_base])
        mgr_a.accept_dialog()
        mgr_a.wait_cloud_synced(timeout_ms=15000)

        mgr_b.page.wait_for_function("() => HNI.db['2026-08']?.days?.[6]?.ckDvReport?.total === 300000", timeout=10000)
        mgr_b.page.wait_for_timeout(800)

        # mgr_b mất mạng; mgr_a nén tháng 2026-08 qua giao diện; mgr_b nạp [Gộp thêm] offline
        mgr_b.context.set_offline(True)
        mgr_b.page.evaluate("() => window.dispatchEvent(new Event('offline'))")

        mgr_a.page.evaluate("() => HNI.openMonthBackupModal()")
        mgr_a.page.locator("#monthBackupModal.open").wait_for(state="visible", timeout=5000)
        with mgr_a.page.expect_download(timeout=12000):
            mgr_a.page.locator("#monthBackupModal button[data-act-click*=\"pruneSingleOldMonthUI('2026-08')\"]").click()
            mgr_a.accept_dialog("Nén gọn")
        mgr_a.page.wait_for_function("() => !!HNI.db['2026-08']?.days?.[6]?.ckDvReport?.pruned", timeout=10000)
        mgr_a.wait_cloud_synced(timeout_ms=15000)
        mgr_a.page.locator("#monthBackupModal button:has-text('Đóng')").first.click()
        mgr_a.page.locator("#monthBackupModal.open").wait_for(state="hidden", timeout=4000)

        ck_extra = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/08/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/08/2026 10:00", "D": "0", "E": "150,000", "G": "111", "H": "FT000003", "I": "Extra1"}),
        ], filename="extra.xlsx")
        mgr_b.upload_smart_files([ck_extra])
        mgr_b.accept_dialog("Gộp thêm")
        mgr_b.accept_dialog()
        assert mgr_b.page.evaluate("() => HNI.db['2026-08'].days[6].ckDvReport.total") == 450000

        # mgr_b có mạng lại -> hội tụ 450k / 3 GD / pruned=True / pTx 3 token / repId giữ nguyên
        mgr_b.context.set_offline(False)
        mgr_b.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        mgr_b.wait_cloud_synced(timeout_ms=15000)
        for _ in range(50):
            node = ns.get_tree("stores/HNI23/months/2026-08/days/6")
            if node and isinstance(node.get("payload"), str):
                rep = json.loads(node["payload"]).get("ckDvReport") or {}
                if rep.get("total") == 450000 and rep.get("count") == 3 and rep.get("pruned") and len((rep.get("pTx") or "").split(",")) == 3:
                    break
            mgr_b.page.wait_for_timeout(200)
        srv_rep = json.loads(ns.get_tree("stores/HNI23/months/2026-08/days/6")["payload"])["ckDvReport"]
        assert srv_rep["total"] == 450000 and srv_rep["count"] == 3 and srv_rep["pruned"] is True, srv_rep
        assert len(srv_rep["pTx"].split(",")) == 3 and srv_rep.get("repId"), srv_rep
        for sess in (mgr_a, mgr_b):
            sess.page.wait_for_function("() => { const r = HNI.db['2026-08']?.days?.[6]?.ckDvReport; return r && r.total === 450000 && r.count === 3 && r.pruned; }", timeout=10000)

        # Nạp lại ck_base sau khi đã nén -> nhận diện pTx, KHÔNG cộng đúp (reconciled_only)
        mgr_a.upload_single_report("ck_dv", ck_base)
        mgr_a.accept_dialog("Gộp thêm")
        mgr_a.page.locator("#ckDvDetailModal.open").wait_for(state="visible", timeout=5000)
        mgr_a.close_ck_dv_modal_if_open()
        assert mgr_a.page.evaluate("() => HNI.db['2026-08'].days[6].ckDvReport.total") == 450000

        # [Thay hẳn] cùng tên file 138 ký tự -> thay sạch về 250k / 1 GD / pruned=False
        ck_rep = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/08/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/08/2026 11:00", "D": "0", "E": "250,000", "G": "111", "H": "FT999999", "I": "Replace"}),
        ], filename=fn138)
        mgr_a.upload_smart_files([ck_rep])
        mgr_a.cancel_dialog("Gộp thêm")
        mgr_a.accept_dialog()
        mgr_a.wait_cloud_synced(timeout_ms=15000)
        mgr_b.page.wait_for_function("() => { const r = HNI.db['2026-08']?.days?.[6]?.ckDvReport; return r && r.total === 250000 && r.count === 1 && !r.pruned; }", timeout=10000)
        mgr_a.assert_no_runtime_errors()
        mgr_b.assert_no_runtime_errors()
    finally:
        mgr_a.close()
        mgr_b.close()
        h.server.drop_ns(ns.ns)


def t6_09(h: HNI23Harness) -> None:
    # CHROME_ATK_1_REAL_ORDER (3 trình duyệt: mgr_a offline từ chối/chuyển claim vs staff sửa Cước + mgr_b đẩy)
    # & CHROME_ATK_2 (staff offline thêm ck2 300k vs mgr chuyển ck1 450k 4->0 -> 450k/300k).
    ns1 = h.server.create_ns("t6_09a")
    _seed_cloud_roles(ns1)
    ns1.seed_user("ql2@hni23.vn", "Manager234", role="manager", display_name="ql2 — Phó QL")
    mgr_a = h.open_session(mode="cloud_gate", ns=ns1, allow_offline_errors=True)
    mgr_b = h.open_session(mode="cloud_gate", ns=ns1)
    staff = h.open_session(mode="cloud_gate", ns=ns1)
    try:
        mgr_a.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr_b.cloud_login("ql2@hni23.vn", "Manager234")
        mgr_a.select_date(2026, 12, 6)
        mgr_b.select_date(2026, 12, 6)

        c_buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "700101-Nguyễn Thu Trang", "C": "Payoo", "D": 1390000, "E": 0}),
        ], filename="card_atk1.xlsx")
        ck_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 10:00", "D": "0", "E": "450,000", "G": "111", "H": "FT_ATK1", "I": "CK1"}),
        ], filename="ck_atk1.xlsx")
        mgr_a.upload_smart_files([c_buf, ck_buf])
        mgr_a.close_batch_summary_modal()
        mgr_a.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.open_card_pick_modal()
        staff.page.locator("#cardPickTbody input[type='checkbox']").first.check()
        staff.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        staff.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        staff.open_ck_dv_modal()
        staff.page.locator("#ckDvDetailTbody input[type='checkbox']").first.check()
        staff.close_ck_dv_modal_if_open()
        staff.wait_cloud_synced(timeout_ms=15000)

        for sess in (mgr_a, mgr_b):
            sess.page.wait_for_function(
                "() => { const d = HNI.ensureMonth().days[6]; return d && d.cardClaims[4]?.length === 1 && d.ckClaims[4]?.length === 1; }",
                timeout=10000,
            )
            sess.wait_cloud_synced(timeout_ms=15000)

        # mgr_a mất mạng và từ chối thẻ + chuyển CK DV sang Toán (0)
        mgr_a.context.set_offline(True)
        mgr_a.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        mgr_a.open_card_pick_modal()
        mgr_a.page.locator("#cardPickTbody button:has-text('Từ chối')").first.click()
        mgr_a.accept_dialog()
        mgr_a.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        mgr_a.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        mgr_a.open_ck_dv_modal()
        mgr_a.page.locator("#ckDvDetailTbody select.ck-assign-sel").first.select_option("0")
        mgr_a.accept_dialog()
        mgr_a.close_ck_dv_modal_if_open()

        # Trong lúc mgr_a offline: staff sửa Cước 200k, mgr_b nhận và đẩy days/6 (slotMergedAt[4] mới hơn mgr_a)
        staff.enter_sec1_cell(6, "cuoc", 4, "200000")
        staff.wait_cloud_synced(timeout_ms=15000)
        _wait_cell(mgr_b, 6, "cuoc", 4, 200000)
        _wait_server_cell(ns1, mgr_b, 6, "cuoc", 4, 200000)
        mgr_b.wait_cloud_synced(timeout_ms=15000)

        # mgr_a có mạng lại -> tất cả 3 máy & Cloud giữ quyết định của mgr_a + Cước 200k của staff
        mgr_a.context.set_offline(False)
        mgr_a.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        mgr_a.wait_cloud_synced(timeout_ms=15000)
        for sess in (mgr_a, mgr_b, staff):
            sess.page.wait_for_function(
                "() => { const d = HNI.ensureMonth().days[6]; return d && Number(d.vals.cuoc[4]) === 200000 && (!d.cardClaims[4] || !d.cardClaims[4].length) && (!d.ckClaims[4] || !d.ckClaims[4].length); }",
                timeout=12000,
            )
        day_srv1 = json.loads(ns1.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        assert day_srv1["vals"]["cuoc"][4] == 200000, day_srv1["vals"]["cuoc"]
        assert day_srv1["cardClaims"][4] == [] and day_srv1["ckClaims"][4] == []
        assert len(day_srv1["ckClaims"][0]) == 1 and day_srv1["vals"]["ck_dv"][0] == 450000 and day_srv1["vals"]["ck_dv"][4] == 0
        mgr_a.assert_no_runtime_errors(); mgr_b.assert_no_runtime_errors(); staff.assert_no_runtime_errors()
    finally:
        mgr_a.close(); mgr_b.close(); staff.close()
        h.server.drop_ns(ns1.ns)

    # Part B — CHROME_ATK_2: NV offline thêm ck2 (300k) trong lúc QL chuyển ck1 (450k) từ slot 4 -> 0
    ns2 = h.server.create_ns("t6_09b")
    _seed_cloud_roles(ns2)
    mgr2 = h.open_session(mode="cloud_gate", ns=ns2)
    staff2 = h.open_session(mode="cloud_gate", ns=ns2, allow_offline_errors=True)
    try:
        mgr2.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr2.select_date(2026, 12, 6)
        ck2_buf = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 10:00", "D": "0", "E": "450,000", "G": "111", "H": "FT_A2_1", "I": "CK1"}),
            (4, {"A": "06/12/2026 10:05", "D": "0", "E": "300,000", "G": "111", "H": "FT_A2_2", "I": "CK2"}),
        ], filename="ck_atk2.xlsx")
        mgr2.upload_smart_files([ck2_buf])
        mgr2.accept_dialog()
        mgr2.wait_cloud_synced(timeout_ms=15000)

        staff2.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff2.staff_unlock("849901")
        staff2.select_date(2026, 12, 6)
        staff2.pull_shared_if_needed()
        staff2.open_ck_dv_modal()
        staff2.page.locator("#ckDvDetailTbody input[type='checkbox']").nth(0).check()
        staff2.close_ck_dv_modal_if_open()
        staff2.wait_cloud_synced(timeout_ms=15000)
        _wait_cell(mgr2, 6, "ck_dv", 4, 450000)

        staff2.context.set_offline(True)
        staff2.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        staff2.open_ck_dv_modal()
        staff2.page.locator("#ckDvDetailTbody input[type='checkbox']").nth(1).check()
        staff2.close_ck_dv_modal_if_open()
        assert staff2.page.evaluate("() => Number(HNI.ensureMonth().days[6].vals.ck_dv[4])") == 750000

        mgr2.open_ck_dv_modal()
        mgr2.page.locator("#ckDvDetailTbody select.ck-assign-sel").first.select_option("0")
        mgr2.accept_dialog()
        mgr2.close_ck_dv_modal_if_open()
        _wait_server_cell(ns2, mgr2, 6, "ck_dv", 0, 450000)
        mgr2.wait_cloud_synced(timeout_ms=15000)

        staff2.context.set_offline(False)
        staff2.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        _wait_server_cell(ns2, staff2, 6, "ck_dv", 4, 300000)
        staff2.wait_cloud_synced(timeout_ms=15000)
        mgr2.page.wait_for_function(
            "() => { const d = HNI.ensureMonth().days[6]; return d && Number(d.vals.ck_dv[0]) === 450000 && Number(d.vals.ck_dv[4]) === 300000; }",
            timeout=10000,
        )
        staff2.page.wait_for_function(
            "() => { const d = HNI.ensureMonth().days[6]; return d && Number(d.vals.ck_dv[4]) === 300000 && d.ckClaims[0]?.length === 1 && d.ckClaims[4]?.length === 1; }",
            timeout=10000,
        )
        day_srv2 = json.loads(ns2.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        assert day_srv2["vals"]["ck_dv"][0] == 450000 and day_srv2["vals"]["ck_dv"][4] == 300000
        assert len(day_srv2["ckClaims"][0]) == 1 and len(day_srv2["ckClaims"][4]) == 1
        mgr2.assert_no_runtime_errors(); staff2.assert_no_runtime_errors()
    finally:
        mgr2.close(); staff2.close()
        h.server.drop_ns(ns2.ns)


def t6_10(h: HNI23Harness) -> None:
    # REPRO_E2E_CKORPHAN: 2 dòng CK DV giống hệt nhau -> NV offline chọn dòng 2 (#2), QL bỏ dòng 1 -> NV có mạng lại
    # phải ánh xạ #2 về ID còn lại (không mồ côi #2), giữ 100.000đ và giao diện QL hiện đã nhận & Khớp 0 đ.
    ns = h.server.create_ns("t6_10")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns, service_workers="allow", allow_offline_errors=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        ck_dup = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 09:00", "D": "0", "E": "100,000", "G": "TK1", "H": "123", "I": "Same"}),
            (4, {"A": "06/12/2026 09:00", "D": "0", "E": "100,000", "G": "TK1", "H": "123", "I": "Same"}),
        ], filename="ck_dup2.xlsx")
        mgr.upload_smart_files([ck_dup])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        _ensure_sw_reports_cached(staff)
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()

        # Staff mất mạng và chọn dòng thứ 2 (#2)
        staff.context.set_offline(True)
        staff.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        staff.open_ck_dv_modal()
        staff.page.locator("#ckDvDetailTbody input[type='checkbox']").nth(1).check()
        staff.close_ck_dv_modal_if_open()
        assert staff.page.evaluate("() => Number(HNI.ensureMonth().days[6].vals.ck_dv[4])") == 100000

        # Manager bỏ dòng 1 khỏi DS (dòng 2 dồn lên vị trí #1)
        mgr.open_ck_dv_modal()
        mgr.page.locator("#ckDvDetailTbody button:has-text('Bỏ')").first.click()
        mgr.fill_prompt_dialog("Khách chuyển nhầm")
        mgr.close_ck_dv_modal_if_open()
        mgr.wait_cloud_synced(timeout_ms=15000)

        # Staff có mạng lại -> ánh xạ #2 về ID duy nhất còn lại
        staff.context.set_offline(False)
        staff.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        _wait_server_cell(ns, staff, 6, "ck_dv", 4, 100000)
        staff.wait_cloud_synced(timeout_ms=15000)
        mgr.page.wait_for_function(
            "() => { const d = HNI.ensureMonth().days[6]; return d && d.ckDvReport?.items?.length === 1 && d.ckClaims[4]?.length === 1 && !d.ckClaims[4][0].includes('#'); }",
            timeout=10000,
        )
        day_srv = json.loads(ns.get_tree("stores/HNI23/months/2026-12/days/6")["payload"])
        assert day_srv["vals"]["ck_dv"][4] == 100000, day_srv["vals"]["ck_dv"]
        assert len(day_srv["ckClaims"][4]) == 1 and "#" not in day_srv["ckClaims"][4][0], day_srv["ckClaims"]

        mgr.open_ck_dv_modal()
        modal_txt = mgr.page.locator("#ckDvDetailModal").inner_text()
        assert "Khớp 0 đ" in modal_txt and "chưa NV nào chọn" not in modal_txt, modal_txt
        assert mgr.page.locator("#ckDvDetailTbody button:has-text('Bỏ')").count() == 0
        mgr.close_ck_dv_modal_if_open()
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def get_checks() -> list[CheckTuple]:
    return [
        ("T6-01", "SYNC", "Duyệt lệch trên máy QL A -> máy QL B hết nhắc", t6_01),
        ("T6-02", "SYNC", "Máy QL B đẩy muộn không xóa dấu duyệt lệch của máy A", t6_02),
        ("T6-03", "SYNC", "Đã xử lý số gửi sau khóa sổ đồng bộ mọi máy QL, NV gửi lại không hiện lại", t6_03),
        ("T6-04", "SYNC", "V18.3: 2 máy QL cùng sửa 1 ô -> báo xung đột, lưu Cloud, lịch sử sửa, chọn số đúng", t6_04),
        ("T6-05", "SYNC", "V18.3: còn số chưa gửi mà bấm Đăng xuất -> hỏi lại, chọn ở lại thì vẫn đăng nhập", t6_05),
        ("T6-06", "SYNC", "CHROME_REPRO_A: NV sửa Cước offline sau khi QL từ chối thẻ & chuyển CK DV không hồi sinh claim", t6_06),
        ("T6-07", "SYNC", "CHROME_REPRO_B: QL đảo 2 khoản thẻ bằng tiền vs NV thêm khoản thẻ offline -> đúng 150k", t6_07),
        ("T6-08", "SYNC", "CHROME_REPRO_CKDV_PRUNE_UPLOAD: tên file >=138 ký tự + nén tháng cũ vs Gộp thêm offline & Thay hẳn", t6_08),
        ("T6-09", "SYNC", "CHROME_ATK_1_REAL_ORDER & CHROME_ATK_2: 3 máy QL/NV xử lý claims/ck_dv đồng thời không mất số", t6_09),
        ("T6-10", "SYNC", "REPRO_E2E_CKORPHAN: NV offline chọn dòng CK trùng #2 khi QL bỏ dòng 1 -> ánh xạ sạch không mồ côi", t6_10),
    ]
