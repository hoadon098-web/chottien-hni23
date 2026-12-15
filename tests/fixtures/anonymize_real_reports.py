#!/usr/bin/env python3
"""
Tạo bản ẨN DANH của báo cáo thật để đưa vào repo (tests/fixtures/real_anon/).

Giữ nguyên cấu trúc file gốc (styles, numFmt, ô ngày dạng số, chuỗi dùng chung,
dòng tiêu đề / tổng cộng) và giữ nguyên SỐ TIỀN giao dịch, chỉ thay:
  - Tên khách hàng (cột KHÁCH HÀNG báo cáo thẻ) -> "Khách hàng 001"...
  - Số tài khoản đối ứng, mã bút toán FT/TT, mã giao dịch trong nội dung
    và mã HĐ cà thẻ -> chữ số giả, cùng độ dài (cố định theo băm, chạy lại ra y hệt).
  - Số dư đầu / cuối sao kê -> trừ đi 1 hằng số (vẫn liên tục, không lộ số dư thật).
Không đổi: số tiền Ghi nợ / Ghi có / TIỀN THU, ngày giờ, mã cửa hàng 3301..., mã phiếu,
mã + tên thu ngân (đã có sẵn trong fixtures/README.md), tài khoản BCCS 2200240005,
TK máy CRM đã che sẵn 815118XXX1557.

Cách dùng (file gốc KHÔNG đưa vào repo):
  python3 tests/fixtures/anonymize_real_reports.py bank <sao_ke.xlsx> <out.xlsx>
  python3 tests/fixtures/anonymize_real_reports.py card <bao_cao_the.xlsx> <out.xlsx>
  python3 tests/fixtures/anonymize_real_reports.py erp  <tong_hop_doanh_so_nv.xlsx> <out.xlsx>
  python3 tests/fixtures/anonymize_real_reports.py bccs <BCCS2_REPORT_SALE_DOANHTHU_XNK.xlsx> <out.xlsx>
(erp / bccs: chỉ đổi tên NV ngoài danh sách đã có trong fixtures/README.md, giữ mã NV & số liệu.)
"""

from __future__ import annotations

import hashlib
import re
import sys
import zipfile
from xml.sax.saxutils import escape

FIXED_ZIP_TIME = (2026, 12, 12, 10, 0, 0)
KNOWN_CASHIERS = {"700102", "700104", "700101", "700103"}  # đã có trong fixtures/README.md
KEEP_DIGIT_RUNS = re.compile(r"^(3301\d{6}|2200240005|649001)$")
SST_SI = re.compile(r"<si>(.*?)</si>", re.S)
SST_T = re.compile(r"<t[^>]*>(.*?)</t>", re.S)
CELL = re.compile(r'<c r="([A-Z]+)(\d+)"([^>]*?)(?:/>|>(.*?)</c>)', re.S)


def _h(seed: str) -> str:
    return hashlib.sha256(("hni23-anon|" + seed).encode("utf-8")).hexdigest()


def fake_digits(run: str) -> str:
    h = int(_h(run), 16)
    out = []
    for _ in run:
        out.append(str(h % 10))
        h //= 10
    if run[0] != "0" and out[0] == "0":
        out[0] = "7"
    return "".join(out)


def scramble_digit_runs(s: str, min_len: int = 6, keep_prefix: int = 0) -> str:
    def rep(m: re.Match) -> str:
        run = m.group(0)
        if len(run) < min_len or KEEP_DIGIT_RUNS.match(run):
            return run
        if keep_prefix and len(run) > keep_prefix:
            return run[:keep_prefix] + fake_digits(run)[keep_prefix:]
        return fake_digits(run)
    return re.sub(r"\d+", rep, s)


def unescape_xml(s: str) -> str:
    return s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", '"').replace("&apos;", "'").replace("&amp;", "&")


def load(path: str):
    z = zipfile.ZipFile(path)
    files = {n: z.read(n) for n in z.namelist()}
    sst_xml = files["xl/sharedStrings.xml"].decode("utf-8")
    strings = ["".join(unescape_xml(t) for t in SST_T.findall(si)) for si in SST_SI.findall(sst_xml)]
    return z, files, sst_xml, strings


def save(z: zipfile.ZipFile, files: dict, out: str) -> None:
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zo:
        for info in z.infolist():
            zi = zipfile.ZipInfo(info.filename, FIXED_ZIP_TIME)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = info.external_attr
            zo.writestr(zi, files[info.filename])


def rewrite(path: str, out: str, fn) -> None:
    """fn(col, row, text) -> văn bản mới cho ô chuỗi (hoặc None giữ nguyên)."""
    z, files, sst_xml, strings = load(path)
    sheet_name = "xl/worksheets/sheet1.xml"
    sheet = files[sheet_name].decode("utf-8")
    new_strings: list[str] = []
    index: dict[str, int] = {}

    def new_idx(text: str) -> int:
        if text not in index:
            index[text] = len(strings) + len(new_strings)
            new_strings.append(text)
        return index[text]

    used_old: set[int] = set()

    def cell(m: re.Match) -> str:
        col, row, attrs, inner = m.group(1), int(m.group(2)), m.group(3), m.group(4)
        if inner is None or 't="s"' not in attrs:
            return m.group(0)
        v = re.search(r"<v>(\d+)</v>", inner)
        if not v:
            return m.group(0)
        old = int(v.group(1))
        nt = fn(col, row, strings[old])
        if nt is None or nt == strings[old]:
            used_old.add(old)
            return m.group(0)
        return m.group(0).replace(f"<v>{old}</v>", f"<v>{new_idx(nt)}</v>")

    sheet = CELL.sub(cell, sheet)
    # Chuỗi cũ không còn ô nào dùng -> xóa nội dung (tránh còn dữ liệu thật trong file)
    final = [s if i in used_old else "" for i, s in enumerate(strings)] + new_strings
    head = sst_xml[: sst_xml.index("<sst")]
    sst_open = re.search(r"<sst[^>]*>", sst_xml).group(0)
    sst_open = re.sub(r'count="\d+"', f'count="{len(final)}"', sst_open)
    sst_open = re.sub(r'uniqueCount="\d+"', f'uniqueCount="{len(final)}"', sst_open)
    body = "".join(f'<si><t xml:space="preserve">{escape(s)}</t></si>' for s in final)
    files["xl/sharedStrings.xml"] = (head + sst_open + body + "</sst>").encode("utf-8")
    files[sheet_name] = sheet.encode("utf-8")
    save(z, files, out)


def bank(path: str, out: str) -> None:
    _, _, _, strings = load(path)
    # Hằng số trừ vào số dư: làm tròn xuống tới tỉ / triệu tùy cỡ số dư nhỏ nhất
    bals = []
    sheet = zipfile.ZipFile(path).read("xl/worksheets/sheet1.xml").decode("utf-8")
    for m in CELL.finditer(sheet):
        if m.group(1) in ("C", "F") and int(m.group(2)) >= 6 and m.group(4) and 't="s"' in m.group(3):
            s = strings[int(re.search(r"<v>(\d+)</v>", m.group(4)).group(1))]
            if re.fullmatch(r"-?[\d,]+", s):
                bals.append(int(s.replace(",", "")))
    lo = min(bals) if bals else 0
    offset = max(0, lo - 1_000_000) // 1_000_000 * 1_000_000

    def fn(col: str, row: int, s: str):
        if row < 6:
            return None
        if col in ("C", "F") and re.fullmatch(r"-?[\d,]+", s):
            return f"{int(s.replace(',', '')) - offset:,}"
        if col == "G":
            if re.fullmatch(r"815118[0-9X*]*1557", s.strip()):
                return None  # TK máy nộp tiền CRM (đã che sẵn) - app dựa vào đây để nhận CRM
            return scramble_digit_runs(s, min_len=4)
        if col == "H":
            return scramble_digit_runs(s, keep_prefix=5)  # giữ "26335" (năm + thứ tự ngày)
        if col == "I":
            # giữ 5 số đầu: mã CRM "NT-63360..." / "NOPTIEN-63420..." chứa năm + thứ tự ngày
            return scramble_digit_runs(s, keep_prefix=5)
        return None

    rewrite(path, out, fn)


def card(path: str, out: str) -> None:
    names: dict[str, str] = {}

    def fn(col: str, row: int, s: str):
        if row < 10:
            return None
        if col == "E":
            if not s.strip() or s.lower().startswith("khách hàng không"):
                return None
            if s not in names:
                names[s] = f"Khách hàng {len(names) + 1:03d}"
            return names[s]
        if col == "F":
            return scramble_digit_runs(s, min_len=8, keep_prefix=6)
        if col == "D":
            m = re.match(r"\s*(\d+)\s*-", s)
            if m and m.group(1) not in KNOWN_CASHIERS:
                return f"{m.group(1)}-Thu ngân {m.group(1)[-3:]}"  # NV ngoài danh sách -> đổi tên
        return None

    rewrite(path, out, fn)


# NV ngoài danh sách (fixtures/README.md): mã ERP -> tên giả, cùng tên giả với báo cáo thẻ
OTHER_STAFF_ERP = {"700106": "Thu ngân 529", "700105": "Thu ngân 425"}
OTHER_STAFF_BCCS = {
    "THANGPV12_HNI_TST_DLXNK - Phạm Văn Thắng": "NVTEST529_HNI_TST_DLXNK - Thu ngân 529",
}


def erp(path: str, out: str) -> None:
    codes: dict[int, str] = {}
    sheet = zipfile.ZipFile(path).read("xl/worksheets/sheet1.xml").decode("utf-8")
    _, _, _, strings = load(path)
    for m in CELL.finditer(sheet):
        if m.group(1) == "B" and m.group(4) and 't="s"' in m.group(3):
            codes[int(m.group(2))] = strings[int(re.search(r"<v>(\d+)</v>", m.group(4)).group(1))].strip()

    def fn(col: str, row: int, s: str):
        if col == "C" and codes.get(row) in OTHER_STAFF_ERP:
            return OTHER_STAFF_ERP[codes[row]]
        return None

    rewrite(path, out, fn)


def bccs(path: str, out: str) -> None:
    def fn(col: str, row: int, s: str):
        for real, fake in OTHER_STAFF_BCCS.items():
            if real in s:
                return s.replace(real, fake)
        return None

    rewrite(path, out, fn)


if __name__ == "__main__":
    modes = {"bank": bank, "card": card, "erp": erp, "bccs": bccs}
    if len(sys.argv) != 4 or sys.argv[1] not in modes:
        sys.exit(__doc__)
    modes[sys.argv[1]](sys.argv[2], sys.argv[3])
    print("Đã ghi", sys.argv[3])
