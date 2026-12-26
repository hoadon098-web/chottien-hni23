#!/usr/bin/env python3
"""Tier 9: dùng thử trên KHUNG ĐIỆN THOẠI (390×844, cảm ứng) — cả Nhân viên và Quản lý (V18.2).

- QL nạp ERP → NV đếm thiếu, chạm nút xác nhận 1 lần mở hộp giải trình → sửa khớp → chạm 1 lần xác nhận → QL thấy ✓ và khóa sổ.
- V18.4: kiểm tra khả năng truy cập bằng axe-core (WCAG 2.2 A/AA + khuyến nghị) ở màn đăng nhập, QL (máy tính) và NV (điện thoại).
  Số lỗi mỗi loại không được vượt mốc tests/e2e/axe-baseline.json (chỉ được giảm). Ghi lại mốc: HNI_AXE_UPDATE=1.
- Bố cục điện thoại: không tràn ngang, thanh trên 2 hàng, NV thấy Bảng kê tiền nộp trước Bảng I,
  thông báo nổi ở trên (không che nút xác nhận ở đáy), nút/ô nhập đủ to để bấm.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Callable

from harness import HNI23Harness, make_in_memory_xlsx
from tier4_scenarios import _seed_cloud_roles

CheckTuple = tuple[str, str, str, Callable[[HNI23Harness], None]]
PHONE = (390, 844)


def _erp():
    return make_in_memory_xlsx([
        (1, {"A": "Từ ngày", "B": ": 06/12/2026"}),
        (2, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "DOANH SỐ BÁN"}),
        (3, {"A": 1, "B": "849901", "C": "Đinh Thanh Phương", "D": 2000000}),
        (4, {"A": 2, "B": "700101", "C": "Nguyễn Thu Trang", "D": 3000000}),
    ], filename="mobile_erp.xlsx")


def _no_hscroll(s) -> None:
    assert s.page.evaluate("() => document.documentElement.scrollWidth <= innerWidth + 1"), "Trang bị tràn ngang trên điện thoại"


def _header_height(s) -> int:
    return s.page.evaluate("() => Math.round(document.querySelector('header.nav-header').getBoundingClientRect().height)")


def t9_01(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t9_01")
    _seed_cloud_roles(ns, staff_slot="*")
    mgr = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    nv = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([_erp()])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)

        nv.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        nv.staff_unlock("849901")
        nv.select_date(2026, 12, 6)
        nv.pull_shared_if_needed()
        nv.page.wait_for_function("() => document.body.innerText.includes('2.000.000')", timeout=8000)

        # Đếm thiếu 500.000 -> chạm nút đáy 1 lần mở hộp giải trình (không cần chạm 2 lần)
        nv.enter_denom(6, 4, 0, 3)
        nv.wait_cloud_synced(timeout_ms=15000)
        nv.page.wait_for_function(
            "() => Boolean(document.querySelector('#staffConfirmFab')?.classList.contains('is-expanded'))",
            timeout=8000,
        )
        fab = nv.page.locator("#staffConfirmFab")
        assert "is-expanded" in (fab.get_attribute("class") or ""), "Nút xác nhận trên điện thoại phải luôn ghi rõ chữ"
        fab.tap()
        nv.page.locator("#staffDiffReasonModal.open").wait_for(state="visible", timeout=4000)
        nv.page.locator("#staffDiffReasonModal button:has-text('Quay lại')").first.click()
        nv.page.locator("#staffDiffReasonModal.open").wait_for(state="hidden", timeout=4000)

        # Sửa cho khớp -> chạm 1 lần ra hộp xác nhận
        nv.enter_denom(6, 4, 0, 4)
        nv.wait_cloud_synced(timeout_ms=15000)
        nv.page.wait_for_function(
            "() => (document.getElementById('staffConfirmFab')?.innerText || '').includes('2.000.000')",
            timeout=8000,
        )
        assert "2.000.000" in fab.inner_text(), "Nút đáy phải hiện số đã đếm"
        fab.tap()
        nv.accept_dialog("XÁC NHẬN ĐÃ CHỐT TIỀN", timeout_ms=15000)
        nv.finish_staff_slip()
        nv.wait_cloud_synced(timeout_ms=15000)

        mgr.page.wait_for_function(
            "() => Array.from(document.querySelectorAll('#sec1-table tr.row-staff-confirm td')).some(el => (el.textContent || '').includes('✓'))",
            timeout=15000,
        )
        mgr.lock_day()
        assert "Đã khóa ngày" in mgr.page.locator("#dayUploadBar").inner_text()
        for s in (mgr, nv):
            _no_hscroll(s)
            s.assert_no_runtime_errors()
    finally:
        nv.close()
        mgr.close()


def t9_02(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t9_02")
    _seed_cloud_roles(ns, staff_slot="*")
    mgr = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    nv = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.drain_dialogs()
        mgr.dismiss_staff_review_if_open()
        # Thanh trên tối đa 2 hàng (~≤130px); các nút bên phải nằm 1 hàng
        assert _header_height(mgr) <= 130, f"Thanh trên quá cao: {_header_height(mgr)}px"
        tops = mgr.page.evaluate("""() => [...document.querySelectorAll('header .nav-right-cluster > *')]
            .filter(e => e.offsetParent !== null && e.getBoundingClientRect().height > 0).map(e => Math.round(e.getBoundingClientRect().top))""")
        assert tops and max(tops) - min(tops) <= 8, f"Các nút thanh trên phải 1 hàng: {tops}"
        # Thông báo nổi ở nửa trên màn hình, chạm để tắt
        mgr.page.evaluate("() => HNI.showQuickToast('Thử thông báo trên điện thoại')")
        toast = mgr.page.locator("#hniToast.show")
        toast.wait_for(state="visible", timeout=2000)
        assert toast.bounding_box()["y"] < 200, "Thông báo nổi phải ở trên cùng, không che đáy"
        toast.tap()
        mgr.page.locator("#hniToast.show").wait_for(state="detached", timeout=2000)
        # 4 ô tóm tắt gọn (≤130px) và giữ chỗ cả khi ngày trống (gõ số đầu tiên không làm bảng nhảy)
        kpi_h = mgr.page.evaluate("() => Math.round(document.querySelector('.day-kpi-strip').getBoundingClientRect().height)")
        assert 0 < kpi_h <= 130, kpi_h
        # V19.1: tiến độ xếp lưới 3 cột, thấy hết các bước, không tràn ngang
        bar = mgr.page.evaluate("""() => { const b = document.querySelector('.day-checklist-bar');
            return b ? { grid: getComputedStyle(b).display, over: b.scrollWidth - b.clientWidth } : null }""")
        assert bar and bar["grid"] == "grid" and bar["over"] <= 1, bar
        _no_hscroll(mgr)

        nv.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        nv.staff_unlock("849901")
        nv.dismiss_staff_review_if_open()
        y2 = nv.page.locator("#sec2-card").bounding_box()["y"]
        y1 = nv.page.locator("#sec1-card").bounding_box()["y"]
        assert y2 < y1, "NV: Bảng kê tiền nộp phải nằm trước Bảng I trên điện thoại"
        small = nv.page.evaluate("""() => [...document.querySelectorAll('#app input.qty-input, #app .btn-sm')]
            .filter(e => e.offsetParent !== null).map(e => Math.round(e.getBoundingClientRect().height)).filter(hh => hh > 0 && hh < 40)""")
        assert not small, f"Còn nút/ô nhập thấp hơn 40px: {small}"
        _no_hscroll(nv)
        for s in (mgr, nv):
            s.assert_no_runtime_errors()
    finally:
        nv.close()
        mgr.close()


AXE_JS = Path(__file__).with_name("node_modules") / "axe-core" / "axe.min.js"
AXE_BASELINE = Path(__file__).with_name("axe-baseline.json")
AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"]


def _axe(s, label: str, counts: dict[str, int], examples: dict[str, str]) -> None:
    assert AXE_JS.is_file(), "Thiếu axe-core: chạy  cd tests/e2e && npm ci"
    # evaluate chạy ngoài CSP của trang (CSP chặn thẻ <script> chèn thêm) — chỉ dùng trong kiểm thử.
    s.page.evaluate(AXE_JS.read_text(encoding="utf-8") + "\n;void 0")
    found = s.page.evaluate(
        """async (tags) => {
          const r = await axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
          return r.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length,
            ex: v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ') }));
        }""",
        AXE_TAGS,
    )
    for v in found:
        counts[v["id"]] = counts.get(v["id"], 0) + v["n"]
        examples.setdefault(v["id"], f"{label}: {v['impact']} — {v['ex']}")


def _raf_settle(s) -> None:
    """Chờ vẽ xong và mọi hiệu ứng có điểm dừng (trang hiện dần 160ms...) chạy hết: chữ đang mờ dở bị axe tính là thiếu tương phản."""
    s.page.evaluate("""async () => {
      const raf2 = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await raf2();
      // V28.0: số từ Cloud về muộn làm trang vẽ lại; ô mới vẽ chỉ có nhãn đọc màn hình ở khung hình sau. Chờ trang đứng yên 500ms.
      await new Promise(done => {
        const app = document.getElementById('app') || document.body;
        const end = () => { mo.disconnect(); clearTimeout(cap); done(); };
        let quiet = setTimeout(end, 500);
        const cap = setTimeout(end, 6000);
        const mo = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(end, 500); });
        mo.observe(app, { childList: true, subtree: true });
      });
      await raf2();
      const finite = document.getAnimations().filter(a => a.effect && a.effect.getComputedTiming().endTime !== Infinity);
      await Promise.race([Promise.all(finite.map(a => a.finished.catch(() => {}))), new Promise(r => setTimeout(r, 3000))]);
      await raf2();
    }""")


def _wait_ui_polish_settled(s, timeout_ms: int = 12000) -> None:
    s.page.wait_for_function(
        """() => {
            const hasIco = (id) => Boolean(document.querySelector('#' + id + ' svg.ui-ico'));
            if (!hasIco('btnFeatureMenu') || !hasIco('btnCloudSync')) return false;
            if (!document.body.classList.contains('cloud-gate-locked')) {
                if (!document.querySelector('#app svg.ui-ico')) return false;
            }
            return true;
        }""",
        timeout=timeout_ms,
    )


def t9_03(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t9_03")
    _seed_cloud_roles(ns, staff_slot="*")
    counts: dict[str, int] = {}
    examples: dict[str, str] = {}
    gate = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    try:
        gate.page.wait_for_timeout(300)
        _wait_ui_polish_settled(gate, timeout_ms=12000)
        _raf_settle(gate)
        _axe(gate, "Màn đăng nhập", counts, examples)
    finally:
        gate.close()
    mgr = h.open_session(mode="cloud_gate", ns=ns, viewport=(1366, 900))
    nv = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.drain_dialogs()
        mgr.dismiss_staff_review_if_open()
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([_erp()])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)
        _wait_ui_polish_settled(mgr, timeout_ms=12000)
        _raf_settle(mgr)
        _axe(mgr, "QL máy tính", counts, examples)
        nv.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        nv.staff_unlock("849901")
        nv.dismiss_staff_review_if_open()
        nv.wait_cloud_synced(timeout_ms=15000)
        nv.page.locator("#staffConfirmFab").wait_for(state="visible", timeout=8000)
        _wait_ui_polish_settled(nv, timeout_ms=12000)
        _raf_settle(nv)
        _axe(nv, "NV điện thoại", counts, examples)
        for s in (mgr, nv):
            s.assert_no_runtime_errors()
    finally:
        nv.close()
        mgr.close()
    _check_axe_baseline(counts, examples)


# V18.4: các hộp thoại hay dùng (mỗi hộp quét riêng, chỉ trong khung hộp) — QL máy tính + NV điện thoại.
MGR_MODALS = [
    ("Lịch chọn ngày", "HNI.openCalendarNavModal()"),
    ("Tổng hợp tháng", "HNI.openSummaryPopup()"),
    ("Đối chiếu nộp ngân hàng", "HNI.openBankReconcileModal()"),
    ("Đối chiếu thẻ", "HNI.openCardReconcileModal()"),
    ("Đồng bộ Cloud", "HNI.openCloudSyncModal()"),
    ("Sao lưu tháng", "HNI.openMonthBackupModal()"),
    ("Nhập file JSON", "HNI.openImportJsonModal()"),
    # V23.2: mở qua đúng đường nút bấm của app (data-act-click) để quét thêm các hộp còn lại.
    *[(label, f"window.__hniAct({json.dumps(act)})") for label, act in [
        ("Tìm giao dịch cả tháng", "openMonthSearchModal()"),
        ("Cài đặt nhân viên", "openStaffSettingsPopup()"),
        ("Cấu hình tháng", "openMonthSettingsModal()"),
        ("Mật khẩu mở file", "openPwModal()"),
        ("Bàn giao ca", "openHandoverModal(6)"),
        ("Nạp báo cáo ERP", "openUploadModal(6,'erp')"),
        ("Phiếu nhân viên", "openStaffSlipModal(6,0)"),
        ("Nhật ký ngày", "openDayLogModal(6)"),
        ("Việc cần làm của QL", "openMgrTodoModal(6)"),
        ("Xóa dữ liệu", "openClearDataModal('day', 6)"),
        ("Chuyển sang nhân viên", "openActAsStaffPicker()"),
        ("Trung tâm xung đột", "openConflictCenter()"),
        ("Chi tiết chuyển khoản DV", "openCkDvDetailModal(6)"),
    ]],
]
# Bấm một hành động của app y như người dùng bấm nút (đi qua bộ điều phối data-act-click).
ACT_JS = """() => { window.__hniAct = (act) => { const b = document.createElement('button'); b.type = 'button';
  b.setAttribute('data-act-click', act); document.body.appendChild(b); b.click(); b.remove(); }; }"""
OPEN_MODAL_SEL = ".modal-backdrop.open, .hni-dlg-bd"


def _axe_modal(s, label: str, counts: dict[str, int], examples: dict[str, str]) -> bool:
    """Quét axe trong hộp đang mở trên cùng; trả False nếu không có hộp nào mở."""
    if not s.page.evaluate(f"() => !!document.querySelector({json.dumps(OPEN_MODAL_SEL)})"):
        return False
    found = s.page.evaluate(
        """async ([tags, sel]) => {
          const all = [...document.querySelectorAll(sel)].filter(e => e.offsetParent !== null || getComputedStyle(e).position === 'fixed');
          const top = all[all.length - 1];
          if (!top) return [];
          const r = await axe.run(top, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
          return r.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length,
            ex: v.nodes.slice(0, 6).map(n => n.target.join(' ')).join(' | ') }));
        }""",
        [AXE_TAGS, OPEN_MODAL_SEL],
    )
    for v in found:
        key = "modal:" + v["id"]
        counts[key] = counts.get(key, 0) + v["n"]
        examples.setdefault(key, f"{label}: {v['impact']} — {v['ex']}")
    return True


def _close_modals(s) -> None:
    s.page.keyboard.press("Escape")
    s.page.wait_for_timeout(150)
    s.page.evaluate("""() => { document.querySelectorAll('.modal-backdrop.open').forEach(e => e.classList.remove('open'));
      document.querySelectorAll('.hni-dlg-bd').forEach(e => e.remove()); }""")


def _wait_modal_settled(s, timeout_ms: int = 8000) -> None:
    s.page.locator(OPEN_MODAL_SEL).first.wait_for(state="visible", timeout=timeout_ms)
    s.page.wait_for_function(
        """(sel) => {
          const all = [...document.querySelectorAll(sel)].filter(e => e.offsetParent !== null || getComputedStyle(e).position === 'fixed');
          const top = all[all.length - 1];
          if (!top) return false;
          const box = top.querySelector('.modal, .hni-dlg') || top;
          if (parseFloat(getComputedStyle(top).opacity || '1') < 0.999) return false;
          if (parseFloat(getComputedStyle(box).opacity || '1') < 0.999) return false;
          const done = el => typeof el.getAnimations !== 'function' || el.getAnimations({ subtree: false }).every(a => a.playState === 'finished');
          return done(top) && done(box);
        }""",
        arg=OPEN_MODAL_SEL,
        timeout=timeout_ms,
    )
    _raf_settle(s)


def t9_04(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t9_04")
    _seed_cloud_roles(ns, staff_slot="*")
    counts: dict[str, int] = {}
    examples: dict[str, str] = {}
    opened: list[str] = []
    mgr = h.open_session(mode="cloud_gate", ns=ns, viewport=(1366, 900))
    nv = h.open_session(mode="cloud_gate", ns=ns, viewport=PHONE, has_touch=True)
    try:
        mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
        mgr.drain_dialogs()
        mgr.dismiss_staff_review_if_open()
        mgr.select_date(2026, 12, 6)
        mgr.upload_smart_files([_erp()])
        mgr.accept_dialog()
        mgr.wait_cloud_synced(timeout_ms=15000)
        _raf_settle(mgr)
        mgr.page.evaluate(AXE_JS.read_text(encoding="utf-8") + "\n;void 0")
        mgr.page.evaluate(ACT_JS)
        for label, call in MGR_MODALS:
            mgr.page.evaluate(f"async () => {{ await Promise.resolve({call}); }}")
            _wait_modal_settled(mgr, timeout_ms=8000)
            if _axe_modal(mgr, label, counts, examples):
                opened.append(label)
            _close_modals(mgr)
        # Hộp thoại riêng của app (thay confirm của trình duyệt)
        mgr.page.evaluate("() => { HNI.uiConfirm('⚠️ Kiểm tra hộp xác nhận'); }")
        _wait_modal_settled(mgr, timeout_ms=4000)
        if _axe_modal(mgr, "Hộp xác nhận", counts, examples):
            opened.append("Hộp xác nhận")
        _close_modals(mgr)
        nv.cloud_login("nv.phuong@hni23.vn", "Staff1234")
        nv.staff_unlock("849901")
        nv.dismiss_staff_review_if_open()
        nv.wait_cloud_synced(timeout_ms=15000)
        _raf_settle(nv)
        nv.page.evaluate(AXE_JS.read_text(encoding="utf-8") + "\n;void 0")
        nv.page.evaluate("() => { HNI.uiPrompt('Nhập lý do', ''); }")
        _wait_modal_settled(nv, timeout_ms=4000)
        if _axe_modal(nv, "NV: hộp nhập chữ", counts, examples):
            opened.append("NV: hộp nhập chữ")
        _close_modals(nv)
        for s in (mgr, nv):
            s.assert_no_runtime_errors()
    finally:
        nv.close()
        mgr.close()
    assert len(opened) >= len(MGR_MODALS), f"Chỉ mở được {len(opened)} hộp: {opened}"
    _check_axe_baseline(counts, examples, prefix="modal:")


def _check_axe_baseline(counts: dict[str, int], examples: dict[str, str], prefix: str = "") -> None:
    data = json.loads(AXE_BASELINE.read_text(encoding="utf-8")) if AXE_BASELINE.is_file() else {"rules": {}}
    rules = data.get("rules", {})
    mine = {k: v for k, v in rules.items() if k.startswith("modal:") == bool(prefix)}
    if os.environ.get("HNI_AXE_UPDATE") == "1":
        keep = {k: v for k, v in rules.items() if k.startswith("modal:") != bool(prefix)}
        keep.update(counts)
        AXE_BASELINE.write_text(json.dumps({
            "_comment": "V18.4: số chỗ vi phạm WCAG 2.1 A/AA (axe-core) theo từng loại: màn chính (T9-03) và hộp thoại (T9-04, mã modal:...). Chỉ được giảm. Ghi lại: HNI_AXE_UPDATE=1.",
            "rules": dict(sorted(keep.items())),
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return
    worse = [f"{k}: {n} chỗ (mốc {mine.get(k, 0)}) — {examples.get(k, '')}" for k, n in sorted(counts.items()) if n > mine.get(k, 0)]
    assert not worse, "Khả năng truy cập kém đi so với tests/e2e/axe-baseline.json:\n" + "\n".join(worse)


# V18.4: chuẩn UX đo trực tiếp trên màn hình (bổ sung cho axe — axe không đo vùng chạm / cỡ chữ ô nhập).
UX_JS = r"""(touch) => {
  const vis = e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.bottom > 0 && r.top < innerHeight * 3; };
  const desc = e => { const r = e.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height) + ' ' + e.tagName.toLowerCase()
    + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')
    + ' "' + (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().slice(0, 24) + '"'; };
  const inter = [...document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button]')].filter(vis);
  const small = inter.filter(e => { const r = e.getBoundingClientRect(); const box = e.type === 'checkbox' || e.type === 'radio';
    const field = /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !box;
    const minH = box ? 24 : (touch ? 44 : (field ? 24 : 32)); const minW = box ? 24 : (touch ? 44 : 24);
    return r.height < minH - 0.5 || r.width < minW - 0.5; });
  const smallFont = !touch ? [] : [...document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]), select, textarea')]
    .filter(vis).filter(e => parseFloat(getComputedStyle(e).fontSize) < 16);
  const tiny = []; const seen = new Set(); const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n;
  while ((n = w.nextNode())) { const p = n.parentElement; if (!p || seen.has(p) || !n.textContent.trim()) continue; seen.add(p);
    if (vis(p) && parseFloat(getComputedStyle(p).fontSize) < 11.95) tiny.push(p); }
  const emoji = inter.filter(e => /^[\p{Extended_Pictographic}✓✖○⏳▶▼▲]/u.test((e.innerText || '').trim()));
  const noName = inter.filter(e => e.tagName !== 'INPUT' && !(e.innerText || '').trim() && !e.getAttribute('aria-label') && !e.getAttribute('title')
    && !e.getAttribute('aria-labelledby') && !(e.labels && e.labels.length));
  const pick = a => a.slice(0, 6).map(desc);
  return { small: pick(small), smallFont: pick(smallFont), tiny: pick(tiny), emoji: pick(emoji), noName: pick(noName),
    hscroll: document.scrollingElement.scrollWidth - innerWidth };
}"""


def _ux_check(s, label: str, touch: bool) -> list[str]:
    s.page.wait_for_timeout(300)
    _wait_ui_polish_settled(s, timeout_ms=12000)
    _raf_settle(s)
    # App vẽ lại trang rồi 09-ui-polish.js chỉnh chữ / biểu tượng ở khung hình kế tiếp (trước khi hiện ra màn hình). Phép đo
    # có thể chen vào đúng giữa hai bước đó khi Cloud vừa đẩy số về, nên đo lại ở vài khung hình sau: lỗi thật thì khung nào cũng còn.
    r = s.page.evaluate("""async (touch) => {
      const measure = """ + UX_JS + """;
      const bad = r => r.small.length || r.smallFont.length || r.tiny.length || r.emoji.length || r.noName.length || r.hscroll > 1;
      let r = measure(touch);
      for (let i = 0; i < 10 && bad(r); i++) {
        await new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)));
        r = measure(touch);
      }
      return r;
    }""", touch)
    errs = []
    names = {"small": "nút/ô nhập nhỏ hơn chuẩn (" + ("44px cảm ứng" if touch else "32px nút, 24px ô nhập") + ", ô chọn 24px)",
             "smallFont": "ô nhập chữ < 16px (iPhone tự phóng to)", "tiny": "chữ < 12px",
             "emoji": "nút dùng ký tự/emoji làm biểu tượng (phải là SVG)", "noName": "nút không có tên cho trình đọc màn hình"}
    for k, msg in names.items():
        if r[k]:
            errs.append(f"{label}: {msg}: {r[k]}")
    if r["hscroll"] > 1:
        errs.append(f"{label}: trang tràn ngang {r['hscroll']}px")
    return errs


def t9_05(h: HNI23Harness) -> None:
    ns = h.server.create_ns("t9_05")
    _seed_cloud_roles(ns, staff_slot="*")
    errs: list[str] = []
    for vp, touch, tag in [((1366, 900), False, "máy tính"), (PHONE, True, "điện thoại"), ((320, 640), True, "điện thoại 320px")]:
        gate = h.open_session(mode="cloud_gate", ns=ns, viewport=vp, has_touch=touch)
        try:
            errs += _ux_check(gate, f"Đăng nhập ({tag})", touch)
        finally:
            gate.close()
        mgr = h.open_session(mode="cloud_gate", ns=ns, viewport=vp, has_touch=touch)
        try:
            mgr.cloud_login("ql.toan@hni23.vn", "Manager123")
            mgr.drain_dialogs()
            mgr.dismiss_staff_review_if_open()
            mgr.select_date(2026, 12, 6)
            mgr.upload_smart_files([_erp()])
            mgr.page.wait_for_function(
                "() => Boolean(document.querySelector('.hni-dlg-bd, #managerReconcileModal.open'))",
                timeout=15000,
            )
            if mgr.has_dialog():
                mgr.accept_dialog()
            elif mgr.page.locator("#managerReconcileModal.open").is_visible():
                mgr.page.locator("#managerReconcileModal.open button:has-text('Chỉ xem')").click()
                mgr.page.locator("#managerReconcileModal.open").wait_for(state="hidden", timeout=4000)
            mgr.drain_dialogs()
            mgr.wait_cloud_synced(timeout_ms=15000)
            errs += _ux_check(mgr, f"QL ({tag})", touch)
            if touch:
                nv = h.open_session(mode="cloud_gate", ns=ns, viewport=vp, has_touch=touch)
                try:
                    nv.cloud_login("nv.phuong@hni23.vn", "Staff1234")
                    nv.staff_unlock("849901")
                    nv.dismiss_staff_review_if_open()
                    nv.wait_cloud_synced(timeout_ms=15000)
                    nv.page.locator("#staffConfirmFab").wait_for(state="visible", timeout=8000)
                    errs += _ux_check(nv, f"NV ({tag})", touch)
                    nv.assert_no_runtime_errors()
                finally:
                    nv.close()
            mgr.assert_no_runtime_errors()
        finally:
            mgr.close()
    assert not errs, "Chưa đạt chuẩn UX:\n" + "\n".join(errs)


def t9_06(h: HNI23Harness) -> None:
    """V23.2: dùng hộp thoại hoàn toàn bằng bàn phím — con trỏ vào hộp, Tab chạy vòng, Esc đóng và trả về nút đã bấm."""
    s = h.open_session(mode="offline")
    try:
        s.select_date(2026, 12, 6)
        p = s.page
        # Bật chặn hộp chọn file ngay từ đầu: expect_file_chooser() bật nó không chờ xong,
        # nên phím Enter bấm liền sau có lúc tới trước và sự kiện bị mất dù app đã mở hộp chọn file.
        p.on("filechooser", lambda _fc: None)
        inside = "(sel) => document.querySelector(sel).contains(document.activeElement)"
        p.locator("button:has-text('Lịch')").first.focus()
        p.keyboard.press("Enter")
        p.locator("#calendarNavModal.open").wait_for(state="visible", timeout=4000)
        p.wait_for_function(inside, arg="#calendarNavModal", timeout=3000)
        box = p.locator("#calendarNavModal")
        assert box.get_attribute("role") == "dialog" and box.get_attribute("aria-modal") == "true"
        name = p.evaluate("() => document.getElementById(document.querySelector('#calendarNavModal').getAttribute('aria-labelledby')).textContent.trim()")
        assert name == "Chọn ngày chốt tiền", name
        for key, times in (("Tab", 60), ("Shift+Tab", 60)):
            for i in range(times):
                p.keyboard.press(key)
                assert p.evaluate(inside, "#calendarNavModal"), f"{key} lần {i + 1}: con trỏ lọt ra ngoài hộp thoại"
        p.keyboard.press("Escape")
        p.locator("#calendarNavModal.open").wait_for(state="hidden", timeout=4000)
        p.wait_for_function("() => (document.activeElement.textContent || '').includes('Lịch')", timeout=3000)

        # Vùng thả file mở được hộp chọn file bằng phím Enter.
        p.evaluate("() => HNI.openImportJsonModal()")
        p.locator("#importJsonModal.open").wait_for(state="visible", timeout=8000)
        p.locator("#jsonDropZone").focus()
        with p.expect_file_chooser(timeout=4000):
            p.keyboard.press("Enter")

        # Mọi ô nhập trong trang đều có tên cho trình đọc màn hình.
        nameless = p.evaluate("""() => [...document.querySelectorAll('input:not([type=hidden]):not([type=file]), select, textarea')]
          .filter(e => !(e.labels && e.labels.length) && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.title && !e.placeholder)
          .map(e => e.id || e.outerHTML.slice(0, 90))""")
        assert not nameless, f"Ô nhập chưa có tên: {nameless[:8]}"
        s.assert_no_runtime_errors()
    finally:
        s.close()


def get_checks() -> list[CheckTuple]:
    return [
        ("T9-01", "F31", "Điện thoại: QL nạp ERP → NV giải trình/xác nhận chạm 1 lần → QL khóa sổ", t9_01),
        ("T9-02", "F31", "Điện thoại: bố cục thanh trên, thông báo, tiến độ, NV thấy Bảng kê trước, vùng chạm ≥40px", t9_02),
        ("T9-03", "F31", "Khả năng truy cập (axe-core, WCAG 2.2 A/AA + khuyến nghị): màn đăng nhập, QL máy tính, NV điện thoại — không kém hơn mốc", t9_03),
        ("T9-04", "F31", "Khả năng truy cập (axe-core) trong 20 hộp thoại của QL + hộp nhập chữ của NV — không kém hơn mốc", t9_04),
        ("T9-05", "F31", "Chuẩn UX: vùng chạm ≥44px (cảm ứng) / ≥32px (chuột), ô nhập ≥16px trên điện thoại, chữ ≥12px, biểu tượng SVG, nút có tên — ở 1366/390/320px", t9_05),
        ("T9-06", "F31", "Bàn phím: hộp thoại giữ con trỏ, Tab chạy vòng, Esc trả về nút đã bấm; vùng thả file bấm bằng Enter; ô nhập đều có tên", t9_06),
    ]
