#!/usr/bin/env python3
"""Tier 7: NHÂN VIÊN thay đổi / phát sinh (V14.2).

- Người mới vào thay cùng STT giữa tháng: ngày trước vẫn ghi người cũ, nạp lại báo cáo ngày cũ vẫn đúng cột.
- "Chỉ sửa tên" (sửa chính tả) đổi tên cả tháng như trước.
- Nhiều người mới cùng xuất hiện trong 1 báo cáo + báo cáo Thẻ sau đó tự khớp đúng cột.
- Chặn gán 2 người mới vào cùng 1 cột; hỏi lại khi gán vào cột đã có số của người khác.
- 2 máy Quản lý (Cloud): máy B thấy đúng tên người cũ ở ngày cũ sau khi máy A đổi người.
- Nhân sự 👥: người mới vào thay từ ngày / nghỉ từ ngày / hoàn tác.
- Gộp công nợ N-1/N-2 vào chia mệnh giá & giấy nộp (T7, CN) trên số liệu mẫu ngày 01/12 thật.
"""
from __future__ import annotations

from typing import Callable

from harness import HNI23Harness, load_golden, make_in_memory_xlsx, parse_money_vn
from tier4_scenarios import _seed_cloud_roles

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]


def _erp(day: int, rows: list[tuple[str, str, int]], name: str):
    data = [
        (1, {"A": "Từ ngày", "B": f": {day:02d}/12/2026"}),
        (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
    ]
    for i, (code, full, amt) in enumerate(rows):
        data.append((3 + i, {"A": i + 1, "B": code, "C": full, "D": amt}))
    return make_in_memory_xlsx(data, filename=name)


def _header(s) -> str:
    return s.page.locator("#sec1-table thead").inner_text()


def _open_staff_popup(s) -> None:
    s.open_feature_group("cfg")
    s.page.locator("#ddItemStaff").click()
    s.page.locator("#staffPopupBackdrop.open").wait_for(state="visible", timeout=4000)


def _close_staff_popup(s) -> None:
    s.page.locator("#staffPopupBackdrop button:has-text('Đóng')").first.click()
    s.page.locator("#staffPopupBackdrop.open").wait_for(state="hidden", timeout=4000)
    s.page.wait_for_timeout(80)


def _set_staff_name(s, row: int, name: str) -> None:
    inp = s.page.locator("#staffPopupContent tbody tr").nth(row).locator("input").nth(0)
    inp.fill(name)
    inp.press("Tab")


def _apply_reconcile_if_open(s) -> None:
    # Ngày đã có số -> nạp lại đi qua bảng Đối soát (không tự ghi đè); chọn áp dụng tất cả.
    s.page.wait_for_timeout(300)
    if s.page.locator("#managerReconcileModal.open").count():
        s.page.locator("#managerReconcileModal button:has-text('Chọn tất cả')").click()
        s.page.locator("#btnApplyManagerReconcile").click()


def _setup(h: HNI23Harness, day: int):
    s = h.open_session(mode="offline")
    s.configure_hni23_staff()
    s.select_date(2026, 12, day)
    return s


def t7_01(h: HNI23Harness) -> None:
    # STT 1 (Toán) làm ngày 3 & 10; từ ngày 15 "Hải" vào thay -> ngày 3/10 vẫn là Toán, ngày 20 là Hải.
    s = _setup(h, 3)
    try:
        s.upload_smart_files([_erp(3, [("700102", "Lê Ngọc Toán", 1000000), ("700104", "Chu Việt Dũng", 300000)], "erp03.xlsx")])
        s.accept_dialog()
        s.select_date(2026, 12, 10)
        s.upload_smart_files([_erp(10, [("700102", "Lê Ngọc Toán", 2000000)], "erp10.xlsx")])
        s.accept_dialog()
        _open_staff_popup(s)
        _set_staff_name(s, 0, "Hải")
        msg = s.accept_dialog("đã có số liệu 2 ngày")
        assert "Toán" in msg and "Hải" in msg, msg
        s.fill_prompt_dialog("15", "từ ngày nào")
        done = s.accept_dialog("Từ ngày 15")
        assert "2 ngày" in done, done
        # Nhập mã ERP của người mới
        erp_inp = s.page.locator("#staffPopupContent tbody tr").nth(0).locator("input").nth(1)
        assert erp_inp.input_value() == "", "Mã ERP người cũ đã được bỏ khỏi STT 1"
        erp_inp.fill("861234")
        erp_inp.press("Tab")
        _close_staff_popup(s)

        s.select_date(2026, 12, 3)
        assert "Toán" in _header(s) and "Hải" not in _header(s), _header(s)
        assert parse_money_vn(s.read_sec1_cell(3, "erp", 0)) == 1000000
        s.select_date(2026, 12, 10)
        assert "Toán" in _header(s), _header(s)
        # Nạp lại báo cáo ngày cũ: mã của Toán vẫn vào STT 1, không hỏi "nhân viên mới"
        s.upload_smart_files([_erp(10, [("700102", "Lê Ngọc Toán", 2500000)], "erp10b.xlsx")])
        s.page.locator("#managerReconcileModal.open").wait_for(state="visible", timeout=4000)
        assert s.page.locator("#extraStaffModal.open").count() == 0
        assert "Toán" in s.page.locator("#managerReconcileModal").inner_text()
        _apply_reconcile_if_open(s)
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(10, "erp", 0)) == 2500000

        s.select_date(2026, 12, 20)
        s.upload_smart_files([_erp(20, [("861234", "Phạm Văn Hải", 4000000)], "erp20.xlsx")])
        s.accept_dialog()
        assert "Hải" in _header(s) and "Toán" not in _header(s), _header(s)
        assert parse_money_vn(s.read_sec1_cell(20, "erp", 0)) == 4000000
        # Toán (đã nghỉ) xuất hiện trong báo cáo ngày 20 -> là người "phát sinh", không tự cộng vào cột Hải
        s.upload_smart_files([_erp(20, [("700102", "Lê Ngọc Toán", 100000)], "erp20b.xlsx")])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        assert "Toán" in s.page.locator("#extraStaffTbody").inner_text()
        s.page.locator("#extraStaffModal button:has-text('Hủy nạp')").click()
        assert parse_money_vn(s.read_sec1_cell(20, "erp", 0)) == 4000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t7_02(h: HNI23Harness) -> None:
    # Chỉ sửa chính tả tên -> đổi tên cả tháng (như trước), không tạo tên riêng ngày cũ
    s = _setup(h, 4)
    try:
        s.upload_smart_files([_erp(4, [("700104", "Chu Việt Dũng", 700000)], "erp04.xlsx")])
        s.accept_dialog()
        _open_staff_popup(s)
        _set_staff_name(s, 1, "Việt Dũng")
        s.cancel_dialog("đã có số liệu 1 ngày")
        _close_staff_popup(s)
        s.select_date(2026, 12, 4)
        assert "Việt Dũng" in _header(s), _header(s)
        assert parse_money_vn(s.read_sec1_cell(4, "erp", 1)) == 700000
        ov = s.page.evaluate("() => (HNI.ensureMonth().days[4].dayStaffOverrides || {})['1'] || null")
        assert ov is None, ov
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t7_03(h: HNI23Harness) -> None:
    # 1 ngày có 5 NV quen + 3 người mới -> 3 người vào 3 cột trống khác nhau, báo cáo Thẻ sau đó tự khớp đúng cột
    s = _setup(h, 5)
    try:
        rows = [
            ("700102", "Lê Ngọc Toán", 1000000), ("700104", "Chu Việt Dũng", 1100000), ("700101", "Nguyễn Thu Trang", 1200000),
            ("700103", "Nguyễn Đức Anh", 1300000), ("849901", "Đinh Thanh Phương", 1400000),
            ("990101", "Trần Văn Mới", 500000), ("990102", "Lý Thị Hai", 600000), ("990103", "Đỗ Văn Ba", 700000),
        ]
        s.upload_smart_files([_erp(5, rows, "erp05_8nv.xlsx")])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        sels = s.page.locator("#extraStaffTbody select")
        assert sels.count() == 3
        picked = [sels.nth(i).input_value() for i in range(3)]
        assert len(set(picked)) == 3, f"Gợi ý 3 cột khác nhau, được {picked}"
        assert all(int(x) >= 5 for x in picked), picked
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()
        got = {}
        for sl in range(9):
            got[sl] = parse_money_vn(s.read_sec1_cell(5, "erp", sl)) if s.page.locator(f"input[data-fid='v-5-erp-{sl}']").count() else 0
        assert [got[i] for i in range(5)] == [1000000, 1100000, 1200000, 1300000, 1400000], got
        assert sorted(got[int(x)] for x in picked) == [500000, 600000, 700000], got
        hdr = _header(s)
        assert "Mới" in hdr and "Hai" in hdr and "Ba" in hdr, hdr
        # Báo cáo Thẻ cùng ngày: 3 người mới tự khớp đúng cột đã gán, không hỏi lại
        card = make_in_memory_xlsx([
            (1, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
            (2, {"A": "NGÀY", "B": "THU NGÂN", "C": "LOẠI THẺ", "D": "TIỀN THU", "E": "TIỀN CHI"}),
            (3, {"A": "05/12/2026", "B": "990101-Trần Văn Mới", "C": "MB QR Code", "D": 110000, "E": 0}),
            (4, {"A": "05/12/2026", "B": "990103-Đỗ Văn Ba", "C": "MB QR Code", "D": 330000, "E": 0}),
            (5, {"A": "05/12/2026", "B": "700102-Lê Ngọc Toán", "C": "MB QR Code", "D": 50000, "E": 0}),
        ], filename="card05.xlsx")
        s.upload_smart_files([card])
        s.accept_dialog()
        assert s.page.locator("#extraStaffModal.open").count() == 0
        slot_moi = next(int(x) for x in picked if got[int(x)] == 500000)
        slot_ba = next(int(x) for x in picked if got[int(x)] == 700000)
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", slot_moi)) == 110000
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", slot_ba)) == 330000
        assert parse_money_vn(s.read_sec1_cell(5, "mb_qr_code", 0)) == 50000
        # Ngày khác không bị dính tên người mới
        s.select_date(2026, 12, 6)
        hdr6 = _header(s)
        assert "Mới" not in hdr6 and "Ba" not in hdr6, hdr6
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t7_04(h: HNI23Harness) -> None:
    # Gán 2 người mới vào cùng 1 cột -> bị chặn; gán vào cột đã có số của Toán -> hỏi lại, "Chọn lại cột" thì chưa nạp
    s = _setup(h, 7)
    try:
        rows = [("700102", "Lê Ngọc Toán", 1000000), ("990201", "Mai Văn Một", 200000), ("990202", "Hồ Thị Hai", 300000)]
        s.upload_smart_files([_erp(7, rows, "erp07.xlsx")])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        sels = s.page.locator("#extraStaffTbody select")
        sels.nth(0).select_option("6")
        sels.nth(1).select_option("6")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog("cùng cột STT 7")
        assert s.page.locator("#extraStaffModal.open").count() == 1, "Modal vẫn mở để chọn lại"
        sels.nth(1).select_option("8")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(7, "erp", 6)) == 200000
        # Nạp thêm 1 người mới khác, gán vào cột Toán (giờ đã có số) -> phải hỏi lại
        s.upload_smart_files([_erp(7, [("700102", "Lê Ngọc Toán", 1000000), ("990203", "Vũ Văn Ba", 400000)], "erp07b.xlsx")])
        s.page.locator("#extraStaffModal.open").wait_for(state="visible", timeout=4000)
        s.page.locator("#extraStaffTbody select").nth(0).select_option("0")
        s.page.locator("#btnConfirmExtraStaff").click()
        s.cancel_dialog("CỘNG CHUNG")
        assert s.page.locator("#extraStaffModal.open").count() == 1
        s.page.locator("#extraStaffTbody select").nth(0).select_option("7")
        s.page.locator("#btnConfirmExtraStaff").click()
        _apply_reconcile_if_open(s)
        s.accept_dialog()
        assert parse_money_vn(s.read_sec1_cell(7, "erp", 7)) == 400000
        assert parse_money_vn(s.read_sec1_cell(7, "erp", 0)) == 1000000
        s.assert_no_runtime_errors()
    finally:
        s.close()


def t7_05(h: HNI23Harness) -> None:
    # Cloud 2 máy QL: máy A đổi người STT 5 (Phương -> Lan) từ ngày 15 -> máy B thấy ngày 6 vẫn là Phương, ngày 20 là Lan
    ns = h.server.create_ns("t7_05")
    _seed_cloud_roles(ns)
    a = h.open_session(mode="cloud_gate", ns=ns)
    b = h.open_session(mode="cloud_gate", ns=ns)
    try:
        a.cloud_login("ql.toan@hni23.vn", "Manager123")
        b.cloud_login("ql.toan@hni23.vn", "Manager123")
        a.select_date(2026, 12, 6)
        a.upload_smart_files([_erp(6, [("849901", "Đinh Thanh Phương", 900000)], "erp06.xlsx")])
        a.accept_dialog()
        a.wait_cloud_synced(timeout_ms=15000)
        _open_staff_popup(a)
        _set_staff_name(a, 4, "Lan")
        a.accept_dialog("đã có số liệu 1 ngày")
        a.fill_prompt_dialog("15")
        a.accept_dialog("Từ ngày 15")
        _close_staff_popup(a)
        a.wait_cloud_synced(timeout_ms=15000)
        b.select_date(2026, 12, 6)
        b.page.wait_for_function("() => HNI.getDayStaffName(HNI.ensureMonth(), 6, 4) === 'Phương'", timeout=10000)
        b.page.wait_for_function("() => HNI.ensureMonth().staff[4].name === 'Lan'", timeout=10000)
        assert b.page.evaluate("() => HNI.getDayStaffName(HNI.ensureMonth(), 20, 4)") == "Lan"
        assert "Phương" in _header(b), _header(b)
        assert parse_money_vn(b.read_sec1_cell(6, "erp", 4)) == 900000
        day6 = ns.get_tree("stores/HNI23/months/2026-12/days/6") or {}
        assert "Phương" in str(day6), "Ngày 6 trên Cloud mang tên người cũ (báo cáo Telegram đọc đúng)"
        a.assert_no_runtime_errors(); b.assert_no_runtime_errors()
    finally:
        a.close(); b.close()
        h.server.drop_ns(ns.ns)


def t7_06(h: HNI23Harness) -> None:
    # V14.2: lỗi chương trình trên máy NV tự gửi lên Cloud; QL xem ở "🐞 Lỗi trên các máy" và xóa được
    ns = h.server.create_ns("t7_06")
    _seed_cloud_roles(ns)
    staff = h.open_session(mode="cloud_gate", ns=ns)
    mgr = h.open_session(mode="cloud_gate", ns=ns)
    try:
        staff.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        staff.staff_unlock("849901")
        staff.page.evaluate("() => { const err = new TypeError('Cannot read properties of null (reading hongMatTieu)'); window.dispatchEvent(new ErrorEvent('error', { message: err.message, filename: location.origin + '/index.html', lineno: 123, colno: 4, error: err })); }")
        staff.page.wait_for_function("() => HNI.clientErrCount === 1 && !HNI.clientErrQueue.length", timeout=10000)
        staff.page.wait_for_timeout(800)
        tree = ns.get_tree("stores/HNI23/clientErrors") or {}
        assert len(tree) == 1, tree
        it = list(tree.values())[0]
        assert "hongMatTieu" in it["msg"] and it["by"] == "nv.phuong@hni23.vn", it
        # Cùng lỗi lặp lại không gửi thêm
        staff.page.evaluate("() => { const err = new TypeError('Cannot read properties of null (reading hongMatTieu)'); window.dispatchEvent(new ErrorEvent('error', { message: err.message, filename: location.origin + '/index.html', lineno: 123, colno: 4, error: err })); }")
        staff.page.wait_for_timeout(600)
        assert len(ns.get_tree("stores/HNI23/clientErrors") or {}) == 1
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.page.evaluate("() => HNI.openClientErrorLog()")
        mgr.page.locator("#clientErrorModal.open").wait_for(state="visible", timeout=8000)
        mgr.page.wait_for_function("() => document.getElementById('clientErrorModal').innerText.includes('hongMatTieu')", timeout=5000)
        assert "nv.phuong" in mgr.page.locator("#clientErrorModal").inner_text()
        mgr.page.locator("#clientErrorModal button:has-text('Xóa hết')").click()
        mgr.accept_dialog("Xóa toàn bộ")
        for _ in range(40):
            if not (ns.get_tree("stores/HNI23/clientErrors") or {}):
                break
            mgr.page.wait_for_timeout(150)
        assert not (ns.get_tree("stores/HNI23/clientErrors") or {})
        mgr.assert_no_runtime_errors()
    finally:
        staff.close(); mgr.close()
        h.server.drop_ns(ns.ns)


def t7_07(h: HNI23Harness) -> None:
    # Nút 👥 ở Nhân sự: Toán làm ngày 3; Hải vào thay từ ngày 15 (có ERP/BCCS2); hoàn tác; rồi Toán nghỉ từ ngày 20.
    s = _setup(h, 3)
    try:
        s.upload_smart_files([_erp(3, [("700102", "Lê Ngọc Toán", 1000000)], "erp03b.xlsx")])
        s.accept_dialog()
        s.select_date(2026, 12, 18)
        s.upload_smart_files([_erp(18, [("700102", "Lê Ngọc Toán", 400000)], "erp18b.xlsx")])
        s.accept_dialog()
        _open_staff_popup(s)
        s.page.locator("#staffPopupContent .staff-slot-btn[data-slot='0']").click()
        modal = s.page.locator("#staffSlotModal")
        modal.wait_for(state="visible", timeout=4000)
        assert "Toán" in modal.inner_text() and "3–18/12" in modal.inner_text(), modal.inner_text()
        modal.locator("#ssmName").fill("Hải")
        modal.locator("#ssmErp").fill("909090")
        modal.locator("#ssmBccs").fill("hai_hni23")
        modal.locator("#ssmFrom").fill("15")
        modal.locator("button:has-text('Đổi người')").click()
        s.accept_dialog("Hải vào thay Toán từ ngày 15")
        msg = s.accept_dialog("Từ ngày 15")
        assert "1 ngày trước đó vẫn ghi Toán" in msg, msg
        txt = s.page.locator("#staffSlotModal").inner_text()
        assert "Hải" in txt and "Toán" in txt and "18/12" in txt, txt
        names = s.page.evaluate("() => { const m = HNI.ensureMonth(); return [HNI.getDayStaffName(m,3,0), HNI.getDayStaffName(m,18,0), m.staff[0].erpCode, m.staff[0].bccs]; }")
        assert names == ["Toán", "Hải", "909090", "hai_hni23"], names
        # Hoàn tác lần đổi gần nhất -> STT 1 lại là Toán, mã cũ quay về
        s.page.locator("#staffSlotModal button:has-text('Hoàn tác lần đổi gần nhất')").click()
        s.accept_dialog("Hoàn tác")
        names = s.page.evaluate("() => { const m = HNI.ensureMonth(); return [HNI.getDayStaffName(m,3,0), HNI.getDayStaffName(m,18,0), m.staff[0].erpCode]; }")
        assert names == ["Toán", "Toán", "700102"], names
        # Toán nghỉ từ ngày 20 -> STT 1 trống, ngày 3 & 18 vẫn Toán
        s.page.locator("#ssmLeaveFrom").fill("20")
        s.page.locator("#staffSlotModal button:has-text('Xác nhận nghỉ')").click()
        s.accept_dialog("nghỉ từ ngày 20")
        s.accept_dialog("nghỉ từ ngày 20")
        names = s.page.evaluate("() => { const m = HNI.ensureMonth(); return [HNI.getDayStaffName(m,3,0), HNI.getDayStaffName(m,18,0), m.staff[0].name, m.staff[0].erpCode]; }")
        assert names[0] == "Toán" and names[1] == "Toán" and names[2].startswith("NV") and names[3] == "", names
        s.assert_no_runtime_errors()
    finally:
        s.close()


def _seed_golden_day(s, day: int, scale_pct: int = 100) -> None:
    golden = load_golden()["day1"]["inputs"]
    s.page.evaluate(
        """([day, inp, pct]) => {
          const m = HNI.ensureMonth();
          const d = m.days[day];
          Object.keys(inp).forEach(k => {
            if (k === 'staffDenoms') return;
            if (!d.vals[k]) return;
            for (let i = 0; i < 9; i++) d.vals[k][i] = Math.round((Number(inp[k][i]) || 0) * pct / 100 / 1000) * 1000;
          });
          for (let i = 0; i < 9; i++) d.staffDenoms[i] = (inp.staffDenoms[i] || []).map(x => Math.round(x * pct / 100));
          d.splitBM = null; d.splitDV = null;
          HNI.saveDB(`${HNI.getMonthKey()}/day/${day}`);
          HNI.renderTabs(); HNI.renderApp();
        }""",
        [day, golden, scale_pct],
    )


def t7_08(h: HNI23Harness) -> None:
    # Số liệu mẫu thật ngày 01/12 chép vào T7 05/12 và CN 06/12 (CN 50%). CN không nộp ngân hàng
    # -> giấy nộp CN tự gộp tiền T7 + CN, chia theo tổng công nợ; khớp đúng mục "Nộp gộp nhiều ngày" 05–06.
    s = _setup(h, 5)
    try:
        _seed_golden_day(s, 5, 100)
        _seed_golden_day(s, 6, 50)
        s.select_date(2026, 12, 6)
        s.page.wait_for_timeout(150)
        c = s.page.evaluate("() => { const c = HNI.calcDay(6); return {m: c.debtMerged, chain: c.debtChainDays, tBM: c.splitTargetBM, tDV: c.splitTargetDV, debtBM: c.totalDebtERP, debtDV: c.totalDebtDV, sBM: c.sumSplitBM, sDV: c.sumSplitDV, bm: c.splitBM, dv: c.splitDV, rem: c.remDenoms}; }")
        assert c["m"] is True and c["chain"] == [5, 6], c
        assert c["tBM"] == c["debtBM"] and c["tDV"] == c["debtDV"], c
        bar = s.page.locator("#sec4-card .debt-merge-bar.is-on")
        bar.wait_for(state="visible", timeout=3000)
        assert "5, 6" in bar.inner_text()
        zone = s.page.evaluate("() => document.getElementById('print-zone').textContent")
        assert "05/12-06/12/2026" in zone, zone[:400]
        assert f"{c['tBM']:,}".replace(",", ".") in zone and f"{c['tDV']:,}".replace(",", ".") in zone
        # Đối chiếu mục Nộp gộp nhiều ngày 05 -> 06: cùng số phải nộp, cùng cách chia tờ.
        mv = s.page.evaluate("""() => { const m = HNI.ensureMonth(); m.mergeFrom = 5; m.mergeTo = 6; m.mergeSplitBM = null; m.mergeSplitDV = null;
            const avail = Array(9).fill(0); let tBM = 0, tDV = 0;
            [5, 6].forEach(i => { const c = HNI.calcDay(i); tBM += c.tongBM; tDV += c.tongDV; for (let k = 0; k < 9; k++) avail[k] += c.totalDenoms[k]; });
            const bm = HNI.autoSplit(avail, tBM); return {tBM, tDV, bm, dv: avail.map((v, i) => Math.max(0, v - bm[i]))}; }""")
        assert mv["tBM"] == c["tBM"] and mv["tDV"] == c["tDV"], (mv, c)
        assert mv["bm"] == c["bm"] and mv["dv"] == c["dv"], (mv, c)
        # T7 báo đã gộp vào Ngày 6, tổng tiền nộp tháng không cộng 2 lần
        s.select_date(2026, 12, 5)
        s.page.locator("#print-zone .debt-merge-carried").wait_for(state="visible", timeout=3000)
        assert "Ngày 6" in s.page.locator("#print-zone .debt-merge-carried").inner_text()
        tot = s.page.evaluate("() => { const mp = HNI.getDebtMergeCarriedMap(); let x = 0; for (let i = 1; i <= 31; i++) { const c = HNI.calcDay(i); if (!c.meta.valid || mp[i]) continue; x += c.sumSplitBM + c.sumSplitDV; } return x; }")
        assert tot == c["sBM"] + c["sDV"], (tot, c)
        # Tắt gộp -> CN chỉ chia tiền trong ngày; bật lại -> gộp; Ctrl+Z trả lại
        s.select_date(2026, 12, 6)
        s.page.locator("#sec4-card button:has-text('Chỉ nộp tiền trong ngày')").click()
        s.page.locator("#sec4-card .debt-merge-bar.is-off").wait_for(state="visible", timeout=3000)
        one = s.page.evaluate("() => { const c = HNI.calcDay(6); return [c.debtMerged, c.splitTargetBM, c.tongBM]; }")
        assert one[0] is False and one[1] == one[2], one
        zone_one = s.page.evaluate("() => document.getElementById('print-zone').textContent")
        assert "05/12-06/12/2026" not in zone_one
        s.page.locator("#sec4-card button:has-text('Gộp công nợ vào giấy nộp')").click()
        s.page.locator("#sec4-card .debt-merge-bar.is-on").wait_for(state="visible", timeout=3000)
        # Sửa 1 ô chia tờ khi đang gộp -> vẫn gộp (không tự rơi về chỉ trong ngày)
        s.page.evaluate("() => { HNI.ensureMonth().days[6].debtMerge = ''; HNI.saveDB(`${HNI.getMonthKey()}/day/6`); HNI.renderApp(); }")
        s.page.evaluate("() => HNI.updSplit(6, 'bm', 0, String(HNI.calcDay(6).splitBM[0]))")
        s.page.evaluate("() => HNI.updSplit(6, 'bm', 8, '1')")
        assert s.page.evaluate("() => [HNI.ensureMonth().days[6].debtMerge, HNI.calcDay(6).debtMerged]") == ["on", True]
        # In giấy nộp
        before = s.get_print_calls()
        s.page.locator("#print-zone button:has-text('In giấy nộp tiền')").click()
        s.page.wait_for_timeout(300)
        assert s.get_print_calls() == before + 1
        # T7 KHÔNG nộp: chuỗi vẫn đúng (T6 trống không ghi ra)
        s.page.evaluate("() => { const d = HNI.ensureMonth().days[5]; d.satSubmit = 'Không'; d.splitBM = null; d.splitDV = null; HNI.ensureMonth().days[6].splitBM = null; HNI.ensureMonth().days[6].splitDV = null; HNI.saveDB(`${HNI.getMonthKey()}/day/5`); HNI.renderTabs(); HNI.renderApp(); }")
        c2 = s.page.evaluate("() => { const c = HNI.calcDay(6); return {m: c.debtMerged, chain: c.debtChainDays, all: c.debtChainAll, tBM: c.splitTargetBM}; }")
        assert c2["m"] is True and c2["chain"] == [5, 6] and c2["all"] == [4, 5, 6] and c2["tBM"] == c["tBM"], c2
        s.assert_no_runtime_errors()
    finally:
        s.close()


def _dv_row_visible(s, label: str) -> bool:
    return s.page.evaluate(
        "(l) => [...document.querySelectorAll('#sec1-table td.left')].some(td => td.offsetParent && td.textContent.trim() === l)",
        label,
    )


def t7_09(h: HNI23Harness) -> None:
    """V14.3: QL - 4 dòng DV gom vào Khoản khác, dòng nào NV có số thì tự hiện."""
    s = h.open_session(mode="offline")
    try:
        s.configure_hni23_staff()
        s.select_date(2026, 12, 1)
        if s.page.evaluate("() => HNI.showAllOtherRows"):
            s.page.evaluate("() => HNI.toggleAllOtherRows()")
        rows = ["Chuyển mạng giữ số", "Sim đã thanh toán", "Giảm trừ tiền dịch vụ", "Thu khác dịch vụ"]
        assert _dv_row_visible(s, "Bank (BankPlus)")
        for r in rows:
            assert not _dv_row_visible(s, r), r
        btn_txt = " ".join(s.page.locator("button.btn-other-rows").all_inner_texts())
        for r in rows:
            assert r in btn_txt, (r, btn_txt)
        s.enter_sec1_cell(1, "sim_online", 0, "50000")
        s.enter_sec1_cell(1, "thukhac_dv", 2, "10000")
        if s.page.evaluate("() => HNI.showAllOtherRows"):
            s.page.evaluate("() => HNI.toggleAllOtherRows()")
        s.page.wait_for_timeout(200)
        assert _dv_row_visible(s, "Sim đã thanh toán")
        assert _dv_row_visible(s, "Thu khác dịch vụ")
        assert not _dv_row_visible(s, "Chuyển mạng giữ số")
        assert not _dv_row_visible(s, "Giảm trừ tiền dịch vụ")
        s.assert_no_runtime_errors()
    finally:
        s.close()


_ZALO_UA = ("Mozilla/5.0 (Linux; Android 13; SM-A546E Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) "
            "Version/4.0 Chrome/120.0 Mobile Safari/537.36 Zalo android/12100668")
_CHROME_ANDROID_UA = ("Mozilla/5.0 (Linux; Android 13; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) "
                      "Chrome/120.0 Mobile Safari/537.36")


def t7_10(h: HNI23Harness) -> None:
    """V14.3 / V19.1: bấm In trong Zalo (trình duyệt nhúng không in được) -> app tạo PDF đúng mẫu in rồi mời
    "In / Chia sẻ" (bảng Chia sẻ có nút In), không gọi lệnh in; Chrome thật in được -> in như cũ, không báo."""
    for ua, print_opens in ((_ZALO_UA, False), (_CHROME_ANDROID_UA, True)):
        s = h.open_session(mode="offline", viewport=(390, 844), has_touch=True)
        try:
            cdp = s.page.context.new_cdp_session(s.page)
            cdp.send("Emulation.setUserAgentOverride", {"userAgent": ua})
            s.configure_hni23_staff()
            s.select_date(2026, 12, 1)
            if not print_opens:
                s.page.evaluate("""() => {
                    window.print = function () { window.__hniPrintCalls = (window.__hniPrintCalls || 0) + 1; };
                    navigator.canShare = () => true;
                    navigator.share = async (d) => { const f = d.files[0]; const b = new Uint8Array(await f.arrayBuffer());
                        window.__hniShared = { name: f.name, type: f.type, size: b.length, head: String.fromCharCode(...b.slice(0, 5)) }; };
                }""")
            before = s.get_print_calls()
            s.page.locator("#print-zone button:has-text('In giấy nộp tiền')").tap()
            dlg = s.page.locator(".hni-dlg-bd")
            if print_opens:
                s.page.wait_for_timeout(2400)
                assert s.get_print_calls() == before + 1
                assert dlg.count() == 0
            else:
                dlg.locator("button:has-text('In / Chia sẻ')").wait_for(state="visible", timeout=45000)
                assert s.get_print_calls() == before, "Trong Zalo không gọi lệnh in (bị bỏ qua), phải in bằng PDF"
                assert "PDF" in dlg.inner_text()
                dlg.locator("button:has-text('In / Chia sẻ')").click()
                s.page.wait_for_function("() => !!window.__hniShared", timeout=15000)
                shared = s.page.evaluate("() => window.__hniShared")
                assert shared["type"] == "application/pdf" and shared["head"] == "%PDF-" and shared["size"] > 20000, shared
            s.assert_no_runtime_errors()
        finally:
            s.close()


def t7_11(h: HNI23Harness) -> None:
    # V26.5: chưa chốt thì không in được; giải trình lệch xong phải chọn đủ ca + quản lý nhận mới thoát được phiếu
    ns = h.server.create_ns("t7_11")
    _seed_cloud_roles(ns, staff_slot="4")
    s = h.open_session(mode="cloud_gate", ns=ns)
    try:
        s.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        s.select_date(2026, 12, 6)
        s.enter_denom(6, 4, 0, 3)
        slip = s.page.locator("#staffSlipModal.open")
        s.page.locator("button.btn-print-staff-slip").first.click()
        slip.wait_for(state="visible", timeout=8000)
        before = s.get_print_calls()
        s.page.locator("#ssShiftSel").select_option("ca1")
        s.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        s.page.locator("#staffSlipModal button:has-text('In Phiếu Chốt Tiền')").click()
        s.accept_dialog("CHƯA XÁC NHẬN CHỐT")
        assert s.get_print_calls() == before
        s.page.locator("#staffDiffReasonModal.open").wait_for(state="visible", timeout=5000)
        s.page.locator("input[name='staffDiffReasonKind'][value='le']").check()
        s.page.locator("#btnStaffDiffReasonOk").click()
        slip.wait_for(state="visible", timeout=8000)
        s.page.wait_for_timeout(200)
        # Không có nút đóng; Esc và bấm ra ngoài không thoát được
        assert s.page.locator("#staffSlipModal .ss-close-btn:visible").count() == 0
        s.page.keyboard.press("Escape")
        s.page.mouse.click(5, 400)
        s.page.wait_for_timeout(200)
        assert slip.is_visible()
        finish = s.page.locator("#staffSlipModal .ss-finish-btn")
        finish.click()
        s.accept_dialog("chưa chọn Ca làm việc và Quản lý")
        s.page.locator("#ssShiftSel").select_option("ca1")
        s.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        finish.click()
        slip.wait_for(state="hidden", timeout=5000)
        assert "Đã xác nhận chốt lúc" in s.page.locator(".staff-status-strip").inner_text()
        # In sau: đã chốt nên in được, in xong tự đăng xuất như cũ
        s.page.locator("button.btn-print-staff-slip").first.click()
        slip.wait_for(state="visible", timeout=8000)
        s.page.locator("#ssShiftSel").select_option("ca1")
        s.page.locator("#ssManagerSel").select_option("Lê Ngọc Toán")
        s.page.locator("#staffSlipModal button:has-text('In Phiếu Chốt Tiền')").click()
        s.page.wait_for_function("() => document.body.classList.contains('cloud-gate-locked')", timeout=8000)
        s.assert_no_runtime_errors()
    finally:
        s.close()
        h.server.drop_ns(ns.ns)


def get_checks() -> list[CheckTuple]:
    return [
        ("T7-01", "STAFF", "Người mới vào thay cùng STT giữa tháng: ngày cũ giữ người cũ, nạp lại đúng cột", t7_01),
        ("T7-02", "STAFF", "Chỉ sửa chính tả tên: đổi tên cả tháng", t7_02),
        ("T7-03", "STAFF", "5 NV quen + 3 người mới cùng 1 báo cáo, báo cáo Thẻ sau tự khớp", t7_03),
        ("T7-04", "STAFF", "Chặn 2 người mới cùng cột, hỏi lại khi gán vào cột đã có số", t7_04),
        ("T7-05", "STAFF", "2 máy QL Cloud: đổi người ở máy A, máy B thấy đúng tên ngày cũ", t7_05),
        ("T7-06", "ERRLOG", "Lỗi trên máy NV tự gửi lên Cloud, QL xem và xóa được", t7_06),
        ("T7-07", "STAFF", "Nút 👥 Nhân sự: người mới vào thay từ ngày, hoàn tác, nghỉ từ ngày", t7_07),
        ("T7-08", "DEBT", "Gộp công nợ T7+CN vào giấy nộp trên số liệu mẫu 01/12, khớp Nộp gộp nhiều ngày", t7_08),
        ("T7-09", "DV", "QL: Chuyển mạng giữ số, Sim đã TT, Giảm trừ / Thu khác DV gom vào Khoản khác, có số thì hiện", t7_09),
        ("T7-10", "PRINT", "Điện thoại: In trong Zalo tạo PDF + In / Chia sẻ; Chrome in được thì in như cũ", t7_10),
        ("T7-11", "STAFF", "NV chưa chốt không in được phiếu; chốt xong bắt buộc chọn ca + quản lý nhận", t7_11),
    ]
