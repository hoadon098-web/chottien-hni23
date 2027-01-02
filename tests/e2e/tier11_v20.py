#!/usr/bin/env python3
"""
Tier 11: tính năng V20.0–V20.3 qua giao diện thật (V20.5).
  F37 (V20-ASSIGN)  — QL gán / chuyển / gỡ khoản Thẻ chưa vào bảng & khoản CK DV, lọc chưa gán, BC mới nhất
  F38 (V20-NOTE)    — Kiểm tra 31 ngày chỉ hiện ghi chú QL, Phân quyền hiện lần đăng nhập cuối
  F39 (V20-NOP2)    — Hôm nộp 2 lần: giấy nộp MB chỉ in phần còn lại
  F40 (V20-2QL)     — 2 máy Quản lý cùng mở: hết vòng đồng bộ liên tục, chip Cloud điện thoại không bị cắt
  F41 (V28.2)       — Đối soát ngày đã khóa sổ
  F42 (V30.5)       — Máy Quản lý để mở qua đêm sang tháng mới; 2 máy Quản lý cùng sửa giấy nộp
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Callable

from harness import HNI23Harness, make_in_memory_xlsx, parse_money_vn
from tier4_scenarios import _seed_cloud_roles

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]

# Golden staff: 0 Toán, 1 Dũng, 2 Trang, 3 Đức Anh, 4 Phương


def _card_buf_unknown_cashiers(day: int = 6):
    dd = f"{day:02d}/12/2026"
    return make_in_memory_xlsx([
        (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
        (2, {"A": "NGÀY", "B": "MÃ PHIẾU", "C": "SIÊU THỊ", "D": "THU NGÂN", "E": "KHÁCH HÀNG", "F": "HĐ CÀ THẺ", "G": "LOẠI THẺ", "H": "TIỀN THU", "I": "TIỀN CHI"}),
        (3, {"A": dd, "B": "CM_POOL_A", "C": "HNI23", "D": "999001-Thu ngân ngoài DS", "E": "Khach A", "F": "FT_POOL_A", "G": "Payoo", "H": 450000, "I": 0}),
        (4, {"A": dd, "B": "CM_POOL_B", "C": "HNI23", "D": "999002-Thu ngân khác", "E": "Khach B", "F": "FT_POOL_B", "G": "Payoo", "H": 550000, "I": 0}),
    ], filename=f"card_pool_{day:02d}.xlsx")


def _server_day(ns, day: int = 6) -> dict:
    node = ns.get_tree(f"stores/HNI23/months/2026-12/days/{day}") or {}
    return json.loads(node["payload"]) if node.get("payload") else {}


def _wait_server(ns, pred: Callable[[dict], bool], day: int = 6, timeout_s: float = 12.0) -> dict:
    end = time.time() + timeout_s
    last: dict = {}
    while time.time() < end:
        last = _server_day(ns, day)
        try:
            if pred(last):
                return last
        except Exception:
            pass
        time.sleep(0.25)
    raise AssertionError(f"Server day {day} chưa đạt điều kiện sau {timeout_s}s: {json.dumps(last, ensure_ascii=False)[:600]}")


def _close_extra_staff_modal(s) -> None:
    s.page.wait_for_timeout(300)
    s.drain_dialogs()
    m = s.page.locator("#extraStaffModal.open")
    if m.count() and m.first.is_visible():
        btn = s.page.locator("#extraStaffModal button:has-text('Bỏ qua'), #extraStaffModal button:has-text('Đóng')")
        btn.first.click()
        s.page.wait_for_timeout(200)
    s.drain_dialogs()


def _pool_row(s, code: str):
    return s.page.locator(f"#cardPickTbody tr:has-text('{code}')")


# ==================== F37: QL gán khoản Thẻ / CK DV ====================

def t11_f37_01(h: HNI23Harness) -> None:
    # File Thẻ có thu ngân ngoài danh sách -> vào danh sách chờ; QL gán, chuyển, gỡ trực tiếp trong bảng Thẻ
    ns = h.server.create_ns("t11_f37_01")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([_card_buf_unknown_cashiers()])
        _close_extra_staff_modal(mgr)
        mgr.wait_cloud_synced(timeout_ms=15000)
        srv = _wait_server(ns, lambda d: len(d.get("cardPool") or []) == 2)
        assert all(int(p.get("owner", -1)) == -1 for p in srv["cardPool"]), srv["cardPool"]

        mgr.open_card_pick_modal()
        assert _pool_row(mgr, "CM_POOL_A").count() == 1 and _pool_row(mgr, "CM_POOL_B").count() == 1

        # Gán A cho Phương (ô 4)
        _pool_row(mgr, "CM_POOL_A").locator("select.card-assign-sel").select_option("4")
        mgr.drain_dialogs()
        mgr.page.wait_for_function("() => (document.querySelector('#cardPickTbody')?.innerText || '').includes('Chuyển NV')", timeout=5000)
        # Lọc "Chỉ hiện chưa vào bảng" -> chỉ còn B
        mgr.page.locator("#cardPickOnlyUnassigned").check()
        mgr.page.wait_for_timeout(200)
        assert _pool_row(mgr, "CM_POOL_A").count() == 0, "Lọc chưa vào bảng vẫn hiện khoản đã gán"
        assert _pool_row(mgr, "CM_POOL_B").count() == 1
        mgr.page.locator("#cardPickOnlyUnassigned").uncheck()
        mgr.page.wait_for_timeout(200)

        # Chuyển A từ Phương sang Dũng (ô 1)
        _pool_row(mgr, "CM_POOL_A").locator("select.card-assign-sel").select_option("1")
        mgr.drain_dialogs()
        mgr.page.wait_for_timeout(300)
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 4)) == 0
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 1)) == 450000
        mgr.wait_cloud_synced(timeout_ms=15000)
        _wait_server(ns, lambda d: d["vals"]["payoo"][1] == 450000 and not d["vals"]["payoo"][4])

        # Gỡ A về danh sách chờ
        mgr.open_card_pick_modal()
        _pool_row(mgr, "CM_POOL_A").locator("button:has-text('Gỡ')").click()
        mgr.drain_dialogs()
        mgr.page.wait_for_timeout(300)
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 1)) == 0
        mgr.wait_cloud_synced(timeout_ms=15000)
        srv = _wait_server(ns, lambda d: not d["vals"]["payoo"][1] and sum(1 for p in d.get("cardPool") or [] if int(p.get("owner", -1)) == -1) == 2)
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t11_f37_02(h: HNI23Harness) -> None:
    # Thu ngân mã lạ nhưng tên khớp NV -> nút "＋ Nạp cho <NV>" và "Nạp nhanh theo tên thu ngân"
    ns = h.server.create_ns("t11_f37_02")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        buf = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "MÃ PHIẾU", "C": "SIÊU THỊ", "D": "THU NGÂN", "E": "KHÁCH HÀNG", "F": "HĐ CÀ THẺ", "G": "LOẠI THẺ", "H": "TIỀN THU", "I": "TIỀN CHI"}),
            (3, {"A": "06/12/2026", "B": "CM_SUG_TRANG", "C": "HNI23", "D": "999555-Nguyễn Thu Trang", "E": "K", "F": "FT_S1", "G": "Payoo", "H": 300000, "I": 0}),
            (4, {"A": "06/12/2026", "B": "CM_SUG_DUNG", "C": "HNI23", "D": "999556-Chu Việt Dũng", "E": "K", "F": "FT_S2", "G": "VNPay", "H": 250000, "I": 0}),
            (5, {"A": "06/12/2026", "B": "CM_NONAME", "C": "HNI23", "D": "999001-Thu ngân ngoài DS", "E": "K", "F": "FT_S3", "G": "Payoo", "H": 200000, "I": 0}),
        ], filename="card_sug_06.xlsx")
        mgr.upload_smart_files([buf])
        _close_extra_staff_modal(mgr)
        mgr.wait_cloud_synced(timeout_ms=15000)

        # Thanh "BC mới nhất" báo số khoản chưa gán
        mgr.page.wait_for_function("() => /BC Thẻ[\\s\\S]*3 chưa gán/.test(document.querySelector('.mgr-latest-reps-wrap')?.innerText || '')", timeout=8000)

        mgr.open_card_pick_modal()
        row_t = _pool_row(mgr, "CM_SUG_TRANG")
        assert row_t.locator("button:has-text('Nạp cho Trang')").count() == 1, row_t.inner_text()
        assert _pool_row(mgr, "CM_NONAME").locator("button:has-text('Nạp cho')").count() == 0
        row_t.locator("button:has-text('Nạp cho Trang')").click()
        mgr.drain_dialogs()
        mgr.page.wait_for_function("() => (document.querySelector('#cardPickTbody')?.innerText || '').match(/CM_SUG_TRANG[\\s\\S]*Chuyển NV/)", timeout=5000)

        # Nạp nhanh phần còn lại theo tên thu ngân: chỉ khoản của Dũng, khoản không tên vẫn chờ
        batch = mgr.page.locator("#cardPickBatchBar button:has-text('Nạp nhanh')")
        assert "1 khoản" in batch.inner_text(), mgr.page.locator("#cardPickBatchBar").inner_text()
        batch.click()
        mgr.accept_dialog()
        mgr.page.wait_for_timeout(300)
        assert "200.000" in mgr.page.locator("#cardPickBatchBar").inner_text(), mgr.page.locator("#cardPickBatchBar").inner_text()
        mgr.page.locator("#cardPickModal button:has-text('Đóng')").first.click()
        mgr.page.locator("#cardPickModal.open").wait_for(state="hidden", timeout=5000)
        assert parse_money_vn(mgr.read_sec1_cell(6, "payoo", 2)) == 300000
        assert parse_money_vn(mgr.read_sec1_cell(6, "vnpay", 1)) == 250000
        mgr.wait_cloud_synced(timeout_ms=15000)
        _wait_server(ns, lambda d: d["vals"]["payoo"][2] == 300000 and d["vals"]["vnpay"][1] == 250000
                     and sum(1 for p in d.get("cardPool") or [] if int(p.get("owner", -1)) == -1) == 1)
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        h.server.drop_ns(ns.ns)


def t11_f37_03(h: HNI23Harness) -> None:
    # CK DV: QL gán khoản cho NV ngay trong sao kê, lọc "chưa gán / trùng", tìm theo tên NV đã gán; NV thấy số đã gán
    ns = h.server.create_ns("t11_f37_03")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        ck = make_in_memory_xlsx([
            (1, {"A": "Từ ngày: 06/12/2026"}),
            (2, {"A": "Ngày giao dịch", "D": "Ghi nợ", "E": "Ghi có", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
            (3, {"A": "06/12/2026 09:00", "D": "0", "E": "264,000", "G": "TK1", "H": "FT_CK_UNIQ", "I": "Khach chuyen A"}),
            (4, {"A": "06/12/2026 10:00", "D": "0", "E": "35,000", "G": "TK2", "H": "FT_CK_OTHER", "I": "Khach chuyen B"}),
        ], filename="ck_v20_06.xlsx")
        mgr.upload_smart_files([ck])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        mgr.page.locator("button:has-text('Gán NV')").first.click()
        mgr.page.locator("#ckDvDetailModal.open").wait_for(state="visible", timeout=4000)
        row = mgr.page.locator("#ckDvDetailTbody tr:has-text('FT_CK_UNIQ')")
        row.locator("select.ck-assign-sel").select_option("4")
        mgr.drain_dialogs()
        mgr.page.wait_for_timeout(300)

        only = mgr.page.locator("#ckDvOnlyUnclaimed")
        if not only.is_checked():
            only.check()
        mgr.page.wait_for_timeout(200)
        body = mgr.page.locator("#ckDvDetailTbody").inner_text()
        assert "FT_CK_UNIQ" not in body and "FT_CK_OTHER" in body, body
        only.uncheck()
        mgr.page.locator("#ckDvDetailSearch").fill("Phương")
        mgr.page.wait_for_timeout(250)
        body = mgr.page.locator("#ckDvDetailTbody").inner_text()
        assert "FT_CK_UNIQ" in body and "FT_CK_OTHER" not in body, body
        mgr.close_ck_dv_modal_if_open()
        assert parse_money_vn(mgr.read_sec1_cell(6, "ck_dv", 4)) == 264000
        mgr.wait_cloud_synced(timeout_ms=15000)
        _wait_server(ns, lambda d: d["vals"]["ck_dv"][4] == 264000 and len(d["ckClaims"][4]) == 1)

        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        staff.pull_shared_if_needed()
        staff.page.wait_for_function("() => (document.querySelector(\"input[data-fid='v-6-ck_dv-4']\")?.value || '').replace(/\\D/g, '') === '264000'", timeout=10000)
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t11_f37_04(h: HNI23Harness) -> None:
    # BC ERP chung NV đẩy lên 3 giờ trước (quá 15 phút với NV) -> QL vẫn thấy ở "BC mới nhất" và áp được cho cả quầy
    ns = h.server.create_ns("t11_f37_04")
    _seed_cloud_roles(ns)
    old_ts = ns.now_ms() - 3 * 3600 * 1000
    txt = ("Từ ngày: 06/12/2026\nSTT\tMÃ NHÂN VIÊN\tHỌ TÊN NHÂN VIÊN\tDOANH SỐ BÁN\n"
           "1\t849901\tĐinh Thanh Phương\t1739000\n2\t700101\tNguyễn Thu Trang\t2500000")
    sh = {"sharedReports": {"erp": {"text": txt, "fileName": "erp_ca2.xlsx", "uploadedAt": old_ts, "by": "nv.phuong@hni23.vn"}}}
    ns.seed_tree("stores/HNI23/months/2026-12/dayShared/6", {"payload": json.dumps(sh, ensure_ascii=False), "updatedAt": old_ts, "updatedBy": "nv.phuong@hni23.vn", "clientId": "seed"})
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.select_date(2026, 12, 6)
        assert staff.page.locator(".mgr-latest-reps-wrap:visible").count() == 0, "NV không được thấy thanh BC mới nhất của QL"

        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        pill = mgr.page.locator(".mgr-latest-reps-wrap button:has-text('BC ERP')")
        pill.wait_for(state="visible", timeout=8000)
        hhmm = datetime.fromtimestamp(old_ts / 1000, timezone(timedelta(hours=7))).strftime("%H:%M")
        assert hhmm in pill.inner_text(), (hhmm, pill.inner_text())
        pill.click()
        mgr.drain_dialogs()
        mgr.page.wait_for_timeout(400)
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 4)) == 1739000
        assert parse_money_vn(mgr.read_sec1_cell(6, "erp", 2)) == 2500000
        mgr.wait_cloud_synced(timeout_ms=15000)
        _wait_server(ns, lambda d: d["vals"]["erp"][4] == 1739000 and d["vals"]["erp"][2] == 2500000)
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


# ==================== F38: ghi chú QL ở Kiểm tra 31 ngày, đăng nhập lần cuối ====================

def t11_f38_01(h: HNI23Harness) -> None:
    # Kiểm tra 31 ngày của QL chỉ hiện ghi chú QL, không hiện lý do lệch của NV
    from tier6_sync import _staff_confirm_with_diff
    ns = h.server.create_ns("t11_f38_01")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        _staff_confirm_with_diff(h, ns, staff, mgr)
        mgr.page.wait_for_function("() => HNI.getMgrTodoItems(6).some(x => x.id === 'cash')", timeout=10000)
        note = mgr.page.locator("textarea[data-fid='meta-6-note']")
        note.fill("Máy POS lỗi buổi sáng")
        note.press("Tab")
        mgr.wait_cloud_synced(timeout_ms=15000)

        mgr.page.locator("#btnFeatureMenu").click()
        mgr.page.locator("#ddItemAudit").click()
        mgr.page.wait_for_timeout(400)
        cells = mgr.page.locator(".audit-note-cell")
        txt = "\n".join(cells.all_inner_texts())
        assert "Máy POS lỗi buổi sáng" in txt, txt
        assert "Chênh lệch tiền lẻ 5k" not in txt and "Phương (" not in txt, txt
        mgr.assert_no_runtime_errors()
        staff.assert_no_runtime_errors()
    finally:
        mgr.close()
        staff.close()
        h.server.drop_ns(ns.ns)


def t11_f38_02(h: HNI23Harness) -> None:
    # Phân quyền (Admin) hiện "Đăng nhập lần cuối" theo giờ VN; tài khoản chưa đăng nhập ghi "chưa có dữ liệu"
    ns = h.server.create_ns("t11_f38_02")
    _seed_cloud_roles(ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    admin = h.open_session(mode="cloud_gate", ns=ns)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.wait_cloud_synced(timeout_ms=15000)
        admin.cloud_login("admin@hni23.vn", "Admin1234")
        admin.page.locator("#btnCloudSync").click()
        admin.unlock_cloud_setup_tab()
        admin.page.wait_for_function("() => (document.getElementById('regionRolesList')?.innerText || '').includes('nv.phuong')", timeout=8000)
        row_mgr = admin.page.locator("#regionRolesList tr:has-text('ql.toan')").first.inner_text()
        row_st = admin.page.locator("#regionRolesList tr:has-text('nv.phuong')").first.inner_text()
        assert re.search(r"Đăng nhập lần cuối: \d{2}:\d{2} \d{2}/\d{2}/\d{4}", row_mgr), row_mgr
        assert "Đăng nhập lần cuối: chưa có dữ liệu" in row_st, row_st
        admin.assert_no_runtime_errors()
        mgr.assert_no_runtime_errors()
    finally:
        mgr.close()
        admin.close()
        h.server.drop_ns(ns.ns)


# ==================== F39: hôm nộp 2 lần ====================

def t11_f39_01(h: HNI23Harness) -> None:
    # Đã nộp trước 1.000.000 trong ngày -> công nợ ghi "đã trừ nộp", giấy nộp BM chỉ chia phần còn lại (2 tờ 500k thay vì 4)
    from tier1_features import _setup_day
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.enter_denom(1, 0, 0, 4)
        s.expand_section("sec3")
        assert int(s.page.locator("input[data-fid='sp-1-bm-0']").input_value()) == 4
        s.expand_section("sec4")
        inp = s.page.locator("input[data-fid='meta-1-nopDay_ERP']")
        inp.click()
        inp.fill("1000000")
        inp.press("Enter")
        s.page.wait_for_timeout(250)
        s.expand_section("sec3")
        assert int(s.page.locator("input[data-fid='sp-1-bm-0']").input_value()) == 2
        note = s.page.locator(".debt-nopday-slip-note").first.inner_text()
        assert "1.000.000" in note and "phần còn lại" in note and "500.000đ × 2" in note, note
        assert "đã trừ nộp 1.000.000" in s.page.locator(".debt-nopday-sub").first.inner_text()
        # Xóa ô nộp trước -> giấy nộp quay về đủ 4 tờ
        s.expand_section("sec4")
        inp.click()
        inp.fill("0")
        inp.press("Enter")
        s.page.wait_for_timeout(250)
        s.expand_section("sec3")
        assert int(s.page.locator("input[data-fid='sp-1-bm-0']").input_value()) == 4
        assert s.page.locator(".debt-nopday-slip-note").count() == 0
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t11_f39_02(h: HNI23Harness) -> None:
    # V30.4: bảng "Số tờ đã nộp": nhập số tờ thật thì giấy nộp còn đúng các tờ chưa nộp; hoàn tác và lấy lại tự động được
    from tier1_features import _setup_day
    s = _setup_day(h, 1)
    try:
        s.enter_sec1_cell(1, "erp", 0, "2000000")
        s.enter_denom(1, 0, 0, 3)
        s.enter_denom(1, 0, 2, 5)
        s.expand_section("sec4")
        assert s.page.locator(".nop-notes").count() == 0

        def fill(fid: str, val: str) -> None:
            inp = s.page.locator(f"input[data-fid='{fid}']")
            inp.click()
            inp.fill(val)
            inp.press("Enter")
            s.page.wait_for_timeout(250)

        def slip() -> tuple[int, int]:
            a, b = (int(s.page.locator(f"input[data-fid='sp-1-bm-{k}']").input_value()) for k in (0, 2))
            return a, b

        fill("meta-1-nopDay_ERP", "1000000")
        box = s.page.locator(".nop-notes")
        assert "ước tính" in box.inner_text() and slip() == (1, 5), (box.inner_text(), slip())
        fill("nd-1-0", "1")
        assert "Lệch" in box.inner_text(), box.inner_text()
        fill("nd-1-2", "5")
        assert "✓ Khớp 1.000.000đ" in box.inner_text(), box.inner_text()
        assert slip() == (2, 0), slip()
        s.page.evaluate("() => document.activeElement && document.activeElement.blur()")
        s.page.keyboard.press("Control+z")
        s.page.wait_for_timeout(300)
        assert "Lệch" in box.inner_text(), box.inner_text()
        box.get_by_role("button", name="Lấy theo Ca 1").click()
        s.page.wait_for_timeout(250)
        assert "ước tính" in box.inner_text() and slip() == (1, 5), (box.inner_text(), slip())
        s.assert_no_runtime_errors()
    finally:
        s.close()


# ==================== F40: 2 máy Quản lý cùng mở ====================

def _track_writes(sess) -> list[str]:
    log: list[str] = []

    def on_req(req) -> None:
        try:
            if req.method == "POST" and "__mock_rtdb__" in req.url and "/db/" in req.url:
                body = req.post_data or ""
                if "dayShared" in body or "/days/" in body or "days\\/" in body:
                    log.append(body[:200])
        except Exception:
            pass

    sess.page.on("request", on_req)
    return log


def t11_f40_01(h: HNI23Harness) -> None:
    # V20.3: 2 máy QL cùng tài khoản mở cùng ngày; máy A nạp Thẻ (ghi dayShared byManager) -> máy B không áp lại /
    # không đẩy lại, hai máy hết vòng "Đang gửi…" liên tục.
    ns = h.server.create_ns("t11_f40_01")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns)
    b = h.open_session(mode="cloud_gate", ns=ns)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.cloud_login("ql.toan@hni23.vn", "Manager123")
        a.select_date(2026, 12, 6)
        b.select_date(2026, 12, 6)
        a.upload_smart_files([_card_buf_unknown_cashiers()])
        _close_extra_staff_modal(a)
        a.wait_cloud_synced(timeout_ms=15000)
        b.page.wait_for_function("() => (HNI.ensureMonth().days[6]?.cardPool || []).length === 2", timeout=10000)
        a.page.wait_for_timeout(2500)
        b.wait_cloud_synced(timeout_ms=15000)

        wa, wb = _track_writes(a), _track_writes(b)
        a.page.wait_for_timeout(9000)
        assert len(wa) + len(wb) <= 1, f"Vòng đồng bộ liên tục giữa 2 máy QL: A={len(wa)} B={len(wb)} {wa[:2]} {wb[:2]}"
        for s in (a, b):
            chip = s.page.locator("#btnCloudSync").inner_text()
            assert "Đang gửi" not in chip, chip
        a.assert_no_runtime_errors()
        b.assert_no_runtime_errors()
    finally:
        a.close()
        b.close()
        h.server.drop_ns(ns.ns)


def t11_f40_02(h: HNI23Harness) -> None:
    # V20.3: điện thoại 375px — chip Cloud hiện trọn chữ (không cắt "Đã đồng b"); chấm online vẽ bằng CSS, không dùng emoji
    ns = h.server.create_ns("t11_f40_02")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns, viewport=(375, 740), has_touch=True)
    try:
        s.cloud_login("ql.toan@hni23.vn", "Manager123")
        s.select_date(2026, 12, 6)
        s.wait_cloud_synced(timeout_ms=15000)
        s.page.wait_for_timeout(300)
        m = s.page.evaluate("""() => {
            const b = document.getElementById('btnCloudSync');
            const t = b.querySelector('.cloud-chip-txt') || b;
            const over = [...b.querySelectorAll('*')].concat([b]).filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible');
            return { txt: b.innerText, over: over.map(e => e.className || e.id) , w: b.getBoundingClientRect().width, vw: innerWidth,
                     right: b.getBoundingClientRect().right };
        }""")
        assert "Đã đồng bộ" in m["txt"].replace("\n", " "), m
        assert not m["over"], m
        assert m["right"] <= m["vw"] + 0.5, m
        s.page.locator("#btnCloudSync").click()
        s.page.wait_for_timeout(400)
        html = s.page.evaluate("() => (document.querySelector('header')?.innerHTML || '') + (document.getElementById('cloudSyncModal')?.innerHTML || '')")
        assert html and "🟢" not in html, "Còn emoji chấm xanh (máy cũ hiện ô vuông)"
        assert s.page.locator(".st-dot").count() >= 1
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)



# ==================== F41: đối soát sau khóa sổ (V28.2) ====================

def _bccs_buf(day: int, bank: int, printed: str):
    dd = f"{day:02d}/12/2026"
    staff = [("TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán", 100000, 0), ("DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng", 460000, bank)]
    rows = [(1, {"A": "BÁO CÁO DOANH THU THEO LOẠI HÀNG"}), (2, {"K": "Từ ngày:", "L": dd}), (3, {"K": "Đến ngày:", "L": dd}),
            (4, {"A": f"in: {printed}"}), (5, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "G": "Số lượng", "H": "Đơn giá", "I": "Tổng tiền", "K": "Tiền có VAT"})]
    r = 6
    for name, dv, bk in staff:
        rows.append((r, {"A": f"2200240005 | {name}", "I": dv + bk, "K": dv + bk}))
        rows.append((r + 1, {"A": "CTV/ĐL làm dịch vụ", "I": dv, "K": dv}))
        r += 2
        if bk:
            rows.append((r, {"A": "Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy", "I": bk, "K": bk}))
            r += 1
    rows.append((r, {"A": "TỔNG CỘNG", "I": 560000 + bank, "K": 560000 + bank}))
    return make_in_memory_xlsx(rows, filename=f"BCCS2_{day:02d}_{bank}.xlsx")


def t11_f41_01(h: HNI23Harness) -> None:
    # Hôm qua đã khóa: QL tải file mới, thấy chi tiết lệch. Bỏ qua thì giữ số; lấy số mới thì ghi Cloud và ngày tự khóa lại
    ns = h.server.create_ns("t11_f41_01")
    _seed_cloud_roles(ns)
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("ql.toan@hni23.vn", "Manager123")
        s.select_date(2026, 12, 5)
        s.upload_smart_files([_bccs_buf(5, 2550000, "05/12/2026 21:00")])
        s.page.wait_for_timeout(300)
        s.drain_dialogs()
        s.wait_cloud_synced(timeout_ms=15000)
        s.lock_day(timeout_ms=15000)
        s.wait_cloud_synced(timeout_ms=15000)
        _wait_server(ns, lambda d: d.get("locked") is True, day=5)

        new_file = _bccs_buf(5, 4550000, "06/12/2026 07:43")
        for take in (False, True):
            with s.page.expect_file_chooser() as fc:
                s.page.locator("#btnLockedReconcile").click()
            fc.value.set_files([new_file])
            box = s.page.locator("#managerReconcileModal.open")
            box.wait_for(state="visible", timeout=8000)
            txt = box.inner_text()
            assert "06/12/2026 07:43" in txt and "2.550.000 → 4.550.000" in txt, txt
            if take:
                box.locator(".mgr-reconcile-chk[data-status='diff']").check()
                s.page.locator("#btnApplyManagerReconcile").click()
            else:
                s.page.locator("#lblSkipManagerReconcile").click()
            s.close_batch_summary_modal()
            if not take:
                assert _server_day(ns, 5)["vals"]["bank"][1] == 2550000
        s.page.locator("#btnLockedReconcile").wait_for(state="visible", timeout=25000)
        s.wait_cloud_synced(timeout_ms=15000)
        srv = _wait_server(ns, lambda d: d.get("locked") is True and d["vals"]["bank"][1] == 4550000, day=5)
        assert srv["vals"]["dv098"][1] == 460000, srv["vals"]["dv098"]
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t11_f42_01(h: HNI23Harness) -> None:
    # Máy QL để mở từ tối 31/12: sáng 01/01 tự về mùng 1 và hỏi nhân sự đầu tháng, không phải chờ tải lại trang
    vn = timezone(timedelta(hours=7))
    night, morning = (int(datetime(y, m, d, hh, tzinfo=vn).timestamp() * 1000) for y, m, d, hh in ((2026, 12, 31, 22), (2027, 1, 1, 8)))
    ns = h.server.create_ns("t11_f42_01")
    _seed_cloud_roles(ns)
    ns.set_now_ms(night)
    s = h.open_session(mode="cloud_gate", ns=ns, now_ms=night)
    try:
        s.cloud_login("ql.toan@hni23.vn", "Manager123")
        s.select_date(2026, 12, 31)
        s.wait_cloud_synced(timeout_ms=15000)
        ns.set_now_ms(morning)
        s.context.clock.set_system_time(morning / 1000)
        s.page.evaluate("() => window.dispatchEvent(new Event('focus'))")
        s.page.wait_for_function("() => document.getElementById('selMonth').value === '1' && document.getElementById('inpYear').value === '2027'", timeout=8000)
        modal = s.page.locator("#monthStaffReviewModal.open")
        modal.wait_for(state="visible", timeout=12000)
        assert "tháng 1/2027" in modal.inner_text(), modal.inner_text()
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def t11_f42_02(h: HNI23Harness) -> None:
    # Máy QL 1 mất mạng, tự chia tờ; máy QL 2 sửa số tờ. Có mạng lại: bản chia cũ phải bỏ, hai phiếu bằng đúng số phải nộp
    ns = h.server.create_ns("t11_f42_02")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns, allow_offline_errors=True)
    b = h.open_session(mode="cloud_gate", ns=ns)
    try:
        for s in (a, b):
            s.cloud_login("ql.toan@hni23.vn", "Manager123")
            s.select_date(2026, 12, 6)
        a.enter_sec1_cell(6, "erp", 0, "10000000")
        a.enter_sec1_cell(6, "dv098", 0, "1000000")
        a.enter_denom(6, 0, 0, 20)
        a.enter_denom(6, 0, 2, 10)
        a.wait_cloud_synced(timeout_ms=15000)
        b.page.wait_for_function("() => HNI.calcDay(6).tongNopNV === 11000000", timeout=12000)
        a.context.set_offline(True)
        a.page.evaluate("() => window.dispatchEvent(new Event('offline'))")
        a.expand_section("sec5")
        sp = a.page.locator("input[data-fid='sp-6-bm-0']")
        sp.click()
        sp.fill("19")
        sp.press("Enter")
        b.enter_denom(6, 0, 0, 18)
        b.enter_denom(6, 0, 1, 5)
        b.wait_cloud_synced(timeout_ms=15000)
        a.context.set_offline(False)
        a.page.evaluate("() => window.dispatchEvent(new Event('online'))")
        ok = "() => { const c = HNI.calcDay(6); return c.splitPool[0] === 18 && c.splitPool[1] === 5 && c.sumSplitBM === 10000000 && c.sumSplitDV === 1000000; }"
        for s in (a, b):
            s.page.wait_for_function(ok, timeout=20000)
        a.wait_cloud_synced(timeout_ms=15000)
        assert _server_day(ns, 6)["splitBM"] is None, _server_day(ns, 6)["splitBM"]
    finally:
        a.close()
        b.close()
        h.server.drop_ns(ns.ns)


def get_checks() -> list[CheckTuple]:
    return [
        ("T11-F37-01", "F37+V20", "Thẻ ngoài DS vào danh sách chờ; QL gán, lọc chưa vào bảng, chuyển NV, gỡ — số trong bảng & Cloud đúng", t11_f37_01),
        ("T11-F37-02", "F37+V20", "Thẻ mã lạ tên khớp NV: nút Nạp cho <NV>, Nạp nhanh theo tên thu ngân, BC mới nhất đếm khoản chưa gán", t11_f37_02),
        ("T11-F37-03", "F37+V20", "CK DV: QL gán khoản cho NV, lọc chưa gán / trùng, tìm theo tên NV; NV thấy số đã gán", t11_f37_03),
        ("T11-F37-04", "F37+V20", "BC ERP chung đẩy 3 giờ trước: NV không thấy thanh BC mới nhất, QL áp được cho cả quầy", t11_f37_04),
        ("T11-F38-01", "F38+V20", "Kiểm tra 31 ngày của QL chỉ hiện ghi chú QL, không hiện lý do lệch của NV", t11_f38_01),
        ("T11-F38-02", "F38+V20", "Phân quyền hiện Đăng nhập lần cuối (giờ VN); tài khoản chưa đăng nhập ghi chưa có dữ liệu", t11_f38_02),
        ("T11-F39-01", "F39+V20", "Hôm nộp 2 lần: công nợ trừ số đã nộp, giấy nộp BM chỉ chia phần còn lại, xóa ô nộp thì về như cũ", t11_f39_01),
        ("T11-F39-02", "F39+V20", "V30.4: nhập số tờ đã nộp trong ngày, giấy nộp còn đúng tờ chưa nộp, hoàn tác và lấy theo Ca 1", t11_f39_02),
        ("T11-F40-01", "F40+SYNC+V20", "2 máy QL cùng mở: dayShared do máy QL kia ghi không gây vòng đồng bộ liên tục", t11_f40_01),
        ("T11-F40-02", "F40+V20", "Điện thoại: chip Cloud hiện trọn chữ, chấm online vẽ bằng CSS (không emoji)", t11_f40_02),
        ("T11-F41-01", "F41+V28", "Đối soát ngày đã khóa: bỏ qua giữ số cũ, lấy số mới thì ghi Cloud rồi tự khóa lại", t11_f41_01),
        ("T11-F42-01", "F42+V30", "Máy Quản lý để mở qua đêm: sáng 01/01 tự về mùng 1 và hỏi nhân sự đầu tháng", t11_f42_01),
        ("T11-F42-02", "F42+V30", "2 máy Quản lý: máy này chia tờ lúc mất mạng, máy kia sửa số tờ; giấy nộp chia lại đúng số", t11_f42_02),
    ]
