#!/usr/bin/env python3
"""
Deterministic zero-dependency fixture generator for Chốt Tiền HNI23 E2E tests.
Generates:
  - tests/fixtures/baseline/ (5 realistic Day 01/12/2026 workbooks modeled on /home/antigravity/upload/*.xlsx)
  - tests/fixtures/edge/     (16 edge-case, encoding, malformed, and security fixtures)
  - tests/fixtures/golden/golden_expected.json
  - tests/fixtures/README.md (checksums & inventory)

Uses pure Python 3 stdlib (zipfile, xml.sax.saxutils, json, hashlib) with fixed ZIP timestamps
so repeated runs produce byte-identical outputs.
"""

from __future__ import annotations

import hashlib
import json
import os
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

FIXTURES_DIR = Path(__file__).resolve().parent
BASELINE_DIR = FIXTURES_DIR / "baseline"
EDGE_DIR = FIXTURES_DIR / "edge"
GOLDEN_DIR = FIXTURES_DIR / "golden"

FIXED_ZIP_TIME = (2026, 12, 6, 10, 0, 0)

STAFF_ROSTER = [
    {
        "slot": 0,
        "name": "Toán",
        "fullName": "Lê Ngọc Toán",
        "erpCode": "700102",
        "erpCodeSource": "real_upload_card_xlsx",
        "bccs": "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán",
    },
    {
        "slot": 1,
        "name": "Dũng",
        "fullName": "Chu Việt Dũng",
        "erpCode": "700104",
        "erpCodeSource": "real_upload_card_xlsx",
        "bccs": "2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng",
    },
    {
        "slot": 2,
        "name": "Trang",
        "fullName": "Nguyễn Thu Trang",
        "erpCode": "700101",
        "erpCodeSource": "real_upload_card_xlsx",
        "bccs": "2200240005 | TRANGNV903_HNI_NVBH_DLXNK - Nguyễn Thu Trang",
    },
    {
        "slot": 3,
        "name": "Đức Anh",
        "fullName": "Nguyễn Đức Anh",
        "erpCode": "700103",
        "erpCodeSource": "real_upload_card_xlsx",
        "bccs": "2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh",
    },
    {
        "slot": 4,
        "name": "Phương",
        "fullName": "Đinh Thanh Phương",
        "erpCode": "849901",
        "erpCodeSource": "synthetic_non_colliding_code (0 card tx in uploaded Báo_cáo_thanh_toán_thẻ.xlsx)",
        "bccs": "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương",
    },
]

STYLES_XML = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="4">
    <numFmt numFmtId="166" formatCode="&quot;&quot;#,##0"/>
    <numFmt numFmtId="167" formatCode="[$-1010409]dd/MM/yyyy"/>
    <numFmt numFmtId="168" formatCode="hh:mm:ss"/>
    <numFmt numFmtId="169" formatCode="dd/MM/yyyy hh:mm"/>
  </numFmts>
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="2">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
  </fills>
  <borders count="1">
    <border><left/><right/><top/><bottom/><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="8">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="45" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="46" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="47" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="168" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="169" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
</styleSheet>
"""


def _col_sort_key(col_letters: str) -> tuple[int, str]:
    n = 0
    for ch in col_letters.upper():
        n = n * 26 + (ord(ch) - 64)
    return (n, col_letters)


def _zip_write_entry(zf: zipfile.ZipFile, name: str, data: bytes) -> None:
    zi = zipfile.ZipInfo(filename=name, date_time=FIXED_ZIP_TIME)
    zi.compress_type = zipfile.ZIP_DEFLATED
    zi.external_attr = 0o600 << 16
    zf.writestr(zi, data)


def write_xlsx(
    out_path: Path,
    sheets: list[dict],
    *,
    include_workbook_xml: bool = True,
    date1904: bool = False,
    zip_sheet_order: list[str] | None = None,
) -> None:
    """
    Minimal deterministic OpenXML .xlsx generator.
    Each sheet dict: {
      "path": "xl/worksheets/sheet1.xml",
      "name": "Sheet0",
      "sheetId": 1,
      "rId": "rId1",
      "state": "visible",   # optional
      "rows": [(row_num, {"A": val, ...}), ...],
      "mergeCells": ["A1:I1", ...],  # optional
    }
    Cell values:
      - str -> sharedStrings (t="s")
      - ("DATE", float_val) -> numeric t="n" s="1" (numFmtId=167 dd/MM/yyyy)
      - ("NUM", val) -> numeric t="n" s="0"
      - ("STYLE_NUM", val, style_idx) -> numeric t="n" s=str(style_idx)
      - ("INLINE", text) or ("INLINE_RPH", text, ruby_text) -> t="inlineStr"
      - ("RPH_SHARED", text, ruby_text) -> sharedStrings with <rPh> phonetic ruby
    """
    ss_entries: list[tuple[str, str | None]] = []
    ss_index: dict[tuple[str, str | None], int] = {}

    def get_ss_idx(text: str, ruby: str | None = None) -> int:
        key = (text, ruby)
        if key not in ss_index:
            ss_index[key] = len(ss_entries)
            ss_entries.append(key)
        return ss_index[key]

    sheet_xml_map: dict[str, str] = {}
    for sh in sheets:
        row_xml_parts: list[str] = []
        for rnum, cols_dict in sorted(sh["rows"], key=lambda x: x[0]):
            cell_parts: list[str] = []
            for col_name in sorted(cols_dict.keys(), key=_col_sort_key):
                raw_val = cols_dict[col_name]
                ref = f"{col_name}{rnum}"
                if isinstance(raw_val, str):
                    idx = get_ss_idx(raw_val, None)
                    cell_parts.append(f'<c r="{ref}" t="s" s="0"><v>{idx}</v></c>')
                elif isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool):
                    cell_parts.append(f'<c r="{ref}" t="n" s="0"><v>{raw_val}</v></c>')
                elif isinstance(raw_val, (tuple, list)):
                    kind = raw_val[0]
                    if kind == "DATE":
                        cell_parts.append(f'<c r="{ref}" t="n" s="1"><v>{raw_val[1]}</v></c>')
                    elif kind == "NUM":
                        cell_parts.append(f'<c r="{ref}" t="n" s="0"><v>{raw_val[1]}</v></c>')
                    elif kind == "STYLE_NUM":
                        cell_parts.append(f'<c r="{ref}" t="n" s="{int(raw_val[2])}"><v>{raw_val[1]}</v></c>')
                    elif kind == "RPH_SHARED":
                        idx = get_ss_idx(str(raw_val[1]), str(raw_val[2]))
                        cell_parts.append(f'<c r="{ref}" t="s" s="0"><v>{idx}</v></c>')
                    elif kind == "INLINE":
                        txt = escape(str(raw_val[1]))
                        cell_parts.append(f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{txt}</t></is></c>')
                    elif kind == "INLINE_RPH":
                        txt = escape(str(raw_val[1]))
                        rph = escape(str(raw_val[2]))
                        cell_parts.append(
                            f'<c r="{ref}" t="inlineStr"><is><t xml:space="preserve">{txt}</t>'
                            f'<rPh sb="0" eb="1"><t>{rph}</t></rPh></is></c>'
                        )
                    else:
                        raise ValueError(f"Unsupported cell tuple kind: {kind}")
                else:
                    raise TypeError(f"Unsupported cell value type at {ref}: {type(raw_val)}")
            row_xml_parts.append(f'<row r="{rnum}">' + "".join(cell_parts) + "</row>")

        merges = sh.get("mergeCells") or []
        merge_xml = ""
        if merges:
            merge_xml = (
                f'<mergeCells count="{len(merges)}">'
                + "".join(f'<mergeCell ref="{escape(m)}"/>' for m in merges)
                + "</mergeCells>"
            )

        ws_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            f'<sheetData>{"".join(row_xml_parts)}</sheetData>{merge_xml}</worksheet>'
        )
        sheet_xml_map[sh["path"]] = ws_xml

    si_parts = []
    for text, ruby in ss_entries:
        escaped_t = escape(text)
        if ruby is not None:
            si_parts.append(
                f'<si><t xml:space="preserve">{escaped_t}</t>'
                f'<rPh sb="0" eb="1"><t>{escape(ruby)}</t></rPh></si>'
            )
        else:
            si_parts.append(f'<si><t xml:space="preserve">{escaped_t}</t></si>')
    sst_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        f'<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        f'count="{len(ss_entries)}" uniqueCount="{len(ss_entries)}">'
        + "".join(si_parts)
        + "</sst>"
    )

    ct_overrides = [
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
        '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>',
    ]
    if include_workbook_xml:
        ct_overrides.append(
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        )
    for sh in sheets:
        ct_overrides.append(
            f'<Override PartName="/{sh["path"]}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        + "".join(ct_overrides)
        + "</Types>"
    )

    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )

    wb_rels_parts = [
        '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
        '<Relationship Id="rIdSS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>',
    ]
    wb_sheet_parts = []
    for sh in sheets:
        rel_target = sh["path"][3:] if sh["path"].startswith("xl/") else sh["path"]
        wb_rels_parts.append(
            f'<Relationship Id="{escape(sh["rId"])}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="{escape(rel_target)}"/>'
        )
        state_attr = f' state="{escape(sh["state"])}"' if sh.get("state") else ""
        wb_sheet_parts.append(
            f'<sheet name="{escape(sh["name"])}" sheetId="{int(sh["sheetId"])}"{state_attr} r:id="{escape(sh["rId"])}"/>'
        )

    wb_rels_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + "".join(wb_rels_parts)
        + "</Relationships>"
    )
    wb_pr = '<workbookPr date1904="1"/>' if date1904 else '<workbookPr/>'
    wb_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        f"{wb_pr}<sheets>{''.join(wb_sheet_parts)}</sheets></workbook>"
    )

    ordered_sheet_paths = zip_sheet_order or [sh["path"] for sh in sheets]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(out_path, "w") as zf:
        _zip_write_entry(zf, "[Content_Types].xml", content_types_xml.encode("utf-8"))
        _zip_write_entry(zf, "_rels/.rels", rels_xml.encode("utf-8"))
        if include_workbook_xml:
            _zip_write_entry(zf, "xl/workbook.xml", wb_xml.encode("utf-8"))
        _zip_write_entry(zf, "xl/_rels/workbook.xml.rels", wb_rels_xml.encode("utf-8"))
        _zip_write_entry(zf, "xl/styles.xml", STYLES_XML.encode("utf-8"))
        _zip_write_entry(zf, "xl/sharedStrings.xml", sst_xml.encode("utf-8"))
        for sp in ordered_sheet_paths:
            _zip_write_entry(zf, sp, sheet_xml_map[sp].encode("utf-8"))


BASELINE_DATA = {
    "ck_dv": {
        "mergeCells": ['A1:I1', 'A2:G2'],
        "rows": [
            (1, {'A': 'BÁO CÁO CHI TIẾT SỐ DƯ TÀI KHOẢN NGÂN HÀNG CỦA SIÊU THỊ'}),
            (2, {'A': 'Từ ngày: 01/12/2026 00:00    Đến ngày: 01/12/2026 23:59'}),
            (5, {'A': 'Ngày giao dịch', 'B': 'Ngày tiền về TK', 'C': 'Số dư đầu', 'D': 'Ghi nợ', 'E': 'Ghi có', 'F': 'Số dư cuối', 'G': 'Tài khoản đối ứng', 'H': 'Bút toán', 'I': 'Mô tả'}),
            (6, {'A': '01/12/2026 08:59', 'B': '01/12/2026 00:00', 'C': '16,039,501', 'D': '0', 'E': '4,789,000', 'F': '20,828,501', 'H': 'TT26553551237204', 'I': '3301351201 HNI23'}),
            (7, {'A': '01/12/2026 10:10', 'B': '01/12/2026 00:00', 'C': '20,828,501', 'D': '7,000,000', 'E': '0', 'F': '13,828,501', 'G': '0051561382365', 'H': 'FT26052969504584', 'I': 'VCMDUYETCONGNO 261201550054953 H004 2200240005 DLTT 01 12 2026'}),
            (8, {'A': '01/12/2026 12:12', 'B': '01/12/2026 00:00', 'C': '13,828,501', 'D': '0', 'E': '35,000', 'F': '13,863,501', 'G': '13681934252223', 'H': 'FT26251232431033', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE FT26862135194256 k23NMHYP/190571'}),
            (9, {'A': '01/12/2026 12:14', 'B': '01/12/2026 00:00', 'C': '13,863,501', 'D': '0', 'E': '264,000', 'F': '14,127,501', 'G': '102006529296', 'H': 'FT26195088334704', 'I': 'Q0001pmqee  VTCOM185 1  QR   VIETTEL COMMERCE- Ma GD ACSP/ Sl181063'}),
            (10, {'A': '01/12/2026 14:20', 'B': '01/12/2026 00:00', 'C': '14,127,501', 'D': '0', 'E': '35,000', 'F': '14,162,501', 'G': '0001854745370', 'H': 'FT26301758396303', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE'}),
            (11, {'A': '01/12/2026 14:51', 'B': '01/12/2026 00:00', 'C': '14,162,501', 'D': '0', 'E': '25,000', 'F': '14,187,501', 'G': '99991230135321', 'H': 'FT26469832459927', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE FT26634365140542 k2XQ7CE6/028111'}),
            (12, {'A': '01/12/2026 15:03', 'B': '01/12/2026 00:00', 'C': '14,187,501', 'D': '0', 'E': '35,000', 'F': '14,222,501', 'G': '0705137508', 'H': 'FT26809427250163', 'I': 'Q0001pmqee  VTCOM185 1  NPS68690816VIETTEL COMMERCE I246BR3G/029180'}),
            (13, {'A': '01/12/2026 18:01', 'B': '01/12/2026 00:00', 'C': '14,222,501', 'D': '0', 'E': '1,190,000', 'F': '15,412,501', 'G': '19030241814245', 'H': 'FT26023365867950', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE FT26122003300530 k2XJBFGH/250501'}),
            (14, {'A': '01/12/2026 19:03', 'B': '01/12/2026 00:00', 'C': '15,412,501', 'D': '0', 'E': '890,000', 'F': '16,302,501', 'G': '0379347052', 'H': 'FT26434139325642', 'I': 'Q0001pmqee  VTCOM185 1  NPS68690816VIETTEL COMMERCE I247JJ4J/614083'}),
            (15, {'A': '01/12/2026 19:36', 'B': '01/12/2026 00:00', 'C': '16,302,501', 'D': '0', 'E': '35,000', 'F': '16,337,501', 'G': '212354047', 'H': 'FT26423800051156', 'I': 'Q0001pmqee  VTCOM185 1  ZP263350787639 VIETTEL COMMERCE I247UDDL/828610'}),
            (16, {'A': '01/12/2026 20:13', 'B': '01/12/2026 00:00', 'C': '16,337,501', 'D': '0', 'E': '500,000', 'F': '16,837,501', 'G': '19036890024430', 'H': 'FT26444307194457', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE FT26627775210521 k2X1T3G9/103655'}),
            (17, {'A': '01/12/2026 20:31', 'B': '01/12/2026 00:00', 'C': '16,837,501', 'D': '0', 'E': '35,000', 'F': '16,872,501', 'G': '0989186542', 'H': 'FT26813361474742', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE'}),
            (18, {'A': '01/12/2026 20:39', 'B': '01/12/2026 00:00', 'C': '16,872,501', 'D': '0', 'E': '75,000', 'F': '16,947,501', 'G': '9998924721', 'H': 'FT26545203707919', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE FT26333363171129 k2XCJRBY/256051'}),
            (19, {'A': '01/12/2026 20:44', 'B': '01/12/2026 00:00', 'C': '16,947,501', 'D': '0', 'E': '25,000', 'F': '16,972,501', 'G': '0344149016', 'H': 'FT26456590111345', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE'}),
            (20, {'A': '01/12/2026 20:49', 'B': '01/12/2026 00:00', 'C': '16,972,501', 'D': '1,000,000', 'E': '0', 'F': '15,972,501', 'G': '9994521864543', 'H': 'FT26342284345515', 'I': '649001 HNI 261201283433330 2200240005 261201695838539'}),
            (21, {'A': '01/12/2026 21:21', 'B': '01/12/2026 00:00', 'C': '15,972,501', 'D': '0', 'E': '550,000', 'F': '16,522,501', 'G': '2111967533', 'H': 'FT26851753513234', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE- Ma GD ACSP/ 1d462588'}),
            (22, {'A': '01/12/2026 22:19', 'B': '02/12/2026 00:00', 'C': '16,522,501', 'D': '0', 'E': '70,000', 'F': '16,592,501', 'G': '90094325274', 'H': 'FT26503404406042', 'I': 'Q0001pmqee  VTCOM185 1  VIETTEL COMMERCE FT26212164429821 k2XCL9EL/715421'}),
            (23, {'A': 'TỔNG CỘNG:', 'C': '16,039,501', 'D': '8,000,000', 'E': '8,553,000', 'F': '16,592,501'}),
        ],
    },
    "card": {
        "mergeCells": ['A1:C1', 'J1:K1', 'A2:C2', 'A6:K6', 'F7:G7', 'A8:A9', 'B8:B9', 'C8:C9', 'D8:D9', 'E8:E9', 'F8:F9', 'G8:G9', 'H8:I8', 'J8:K8', 'A37:G37', 'A38:G38', 'H38:K38'],
        "rows": [
            (1, {'A': 'Công ty TNHH MTV Tổng công ty TM và XNK Viettel', 'J': 'Ngày in báo cáo: 06/12/2026'}),
            (2, {'A': 'Số 1, ngõ 11, phố Duy Tân, Phường Cầu Giấy, Thành phố Hà Nội, Việt Nam'}),
            (3, {'A': 'Điện thoại:', 'B': '', 'D': 'Fax: ', 'E': ''}),
            (4, {'A': 'Email:', 'B': ''}),
            (5, {'A': 'Website:', 'B': ''}),
            (6, {'A': 'BÁO CÁO THANH TOÁN THẺ'}),
            (7, {'E': 'Tồn tiền đầu kỳ: ', 'F': ['NUM', '0.0']}),
            (8, {'A': 'NGÀY', 'B': 'MÃ PHIẾU', 'C': 'SIÊU THỊ', 'D': 'THU NGÂN', 'E': 'KHÁCH HÀNG', 'F': 'HĐ CÀ THẺ', 'G': 'LOẠI THẺ', 'H': 'TIỀN THU', 'J': 'TIỀN CHI'}),
            (9, {'H': 'SỐ TIỀN', 'I': 'PHÍ THẺ', 'J': 'SỐ TIỀN', 'K': 'PHÍ THẺ'}),
            (10, {'A': ['DATE', 46357.0], 'B': '330135CM2612093956  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Chị Tú Anh', 'F': 'FT26933117335133                                  ', 'G': 'MB QR Code', 'H': ['NUM', '2.629E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (11, {'A': ['DATE', 46357.0], 'B': '330135CM2612093959  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Khách hàng không cung cấp thông tin', 'F': '2612011244HNI23MB006397                           ', 'G': 'MB QR Code', 'H': ['NUM', '150000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (12, {'A': ['DATE', 46357.0], 'B': '330135CM2612093961  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Chị Tuyết', 'F': 'HNI23W84191201132134HFS                           ', 'G': 'VNPay', 'H': ['NUM', '1.0E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (13, {'A': ['DATE', 46357.0], 'B': '330135CM2612093966  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Lê Đỗ Hoàn Vũ', 'F': 'PAYOOHNI232612010910388                           ', 'G': 'Payoo', 'H': ['NUM', '1390000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (14, {'A': ['DATE', 46357.0], 'B': '330135CM2612093967  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700103-Nguyễn Đức Anh', 'E': 'Hoàng Anh', 'F': '2612011451HNI23MB711107                           ', 'G': 'MB QR Code', 'H': ['NUM', '800000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (15, {'A': ['DATE', 46357.0], 'B': '330135CM2612093969  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Khách hàng không cung cấp thông tin', 'F': '2612011400HNI23MB264093                           ', 'G': 'MB QR Code', 'H': ['NUM', '190000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (16, {'A': ['DATE', 46357.0], 'B': '330135CM2612093970  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Anh Lâm', 'F': '2612011407HNI23MB398309                           ', 'G': 'MB QR Code', 'H': ['NUM', '580000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (17, {'A': ['DATE', 46357.0], 'B': '330135CM2612093972  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700102-Lê Ngọc Toán', 'E': 'VŨ QUANG BÁCH', 'F': 'FT26266195943713                                  ', 'G': 'MB QR Code', 'H': ['NUM', '390000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (18, {'A': ['DATE', 46357.0], 'B': '330135CM2612093973  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700102-Lê Ngọc Toán', 'E': 'VŨ QUANG BÁCH', 'F': 'FT26266195943713                                  ', 'G': 'MB QR Code', 'H': ['NUM', '650000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (19, {'A': ['DATE', 46357.0], 'B': '330135CM2612093975  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700102-Lê Ngọc Toán', 'E': 'PHẠM HÙNG ANH', 'F': 'FT26266195943713                                  ', 'G': 'MB QR Code', 'H': ['NUM', '390000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (20, {'A': ['DATE', 46357.0], 'B': '330135CM2612093976  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700102-Lê Ngọc Toán', 'E': 'PHẠM HÙNG ANH', 'F': 'FT26266195943713                                  ', 'G': 'MB QR Code', 'H': ['NUM', '900000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (21, {'A': ['DATE', 46357.0], 'B': '330135CM2612093979  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700102-Lê Ngọc Toán', 'E': 'ĐẶNG THỊ MỸ BÌNH', 'F': 'FT26266195943713                                  ', 'G': 'MB QR Code', 'H': ['NUM', '200000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (22, {'A': ['DATE', 46357.0], 'B': '330135CM2612093983  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Lê Phương Thanh', 'F': 'FT26351485396510                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (23, {'A': ['DATE', 46357.0], 'B': '330135CM2612093984  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Lê Phương Thanh', 'F': 'FT26351485396510                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (24, {'A': ['DATE', 46357.0], 'B': '330135CM2612093985  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Lê Phương Thanh', 'F': 'FT26192206331702                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (25, {'A': ['DATE', 46357.0], 'B': '330135CM2612093986  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Lê Phương Thanh', 'F': 'FT26192206331702                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (26, {'A': ['DATE', 46357.0], 'B': '330135CM2612093987  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Lê Phương Thanh', 'F': 'FT26781054513400                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.699E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (27, {'A': ['DATE', 46357.0], 'B': '330135CM2612093988  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Lê Phương Thanh', 'F': 'FT26736112345412                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.699E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (28, {'A': ['DATE', 46357.0], 'B': '330135CM2612093989  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Phạm Văn Trung', 'F': 'PAYOOHNI232612011737147                           ', 'G': 'Payoo', 'H': ['NUM', '1070000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (29, {'A': ['DATE', 46357.0], 'B': '330135CM2612093994  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Lê Phương Thanh', 'F': 'FT26190584404325                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (30, {'A': ['DATE', 46357.0], 'B': '330135CM2612093995  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700104-Chu Việt Dũng', 'E': 'Nguyễn Văn Huyến', 'F': 'PAYOOHNI232612011731136                           ', 'G': 'Payoo', 'H': ['NUM', '540000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (31, {'A': ['DATE', 46357.0], 'B': '330135CM2612093996  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Lê Phương Thanh', 'F': 'FT26478627212212                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (32, {'A': ['DATE', 46357.0], 'B': '330135CM2612094001  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700101-Nguyễn Thu Trang', 'E': 'Lê Phương Thanh', 'F': 'FT26413510821015                                  ', 'G': 'MB QR Code', 'H': ['NUM', '4.049E7'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (33, {'A': ['DATE', 46357.0], 'B': '330135CM2612094002  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700102-Lê Ngọc Toán', 'E': 'Hoàng Văn Viên', 'F': '2612012048HNI23MB582160                           ', 'G': 'MB QR Code', 'H': ['NUM', '900000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (34, {'A': ['DATE', 46357.0], 'B': '330135CM2612094006  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700103-Nguyễn Đức Anh', 'E': 'Em Lâm', 'F': '2612012144HNI23MB059206                           ', 'G': 'MB QR Code', 'H': ['NUM', '130000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (35, {'A': ['DATE', 46357.0], 'B': '330135CM2612094009  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700103-Nguyễn Đức Anh', 'E': 'Bác Gấm', 'F': '2612012040HNI23MB671834                           ', 'G': 'MB QR Code', 'H': ['NUM', '130000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (36, {'A': ['DATE', 46357.0], 'B': '330135CM2612094018  ', 'C': 'HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội', 'D': '700103-Nguyễn Đức Anh', 'E': 'Tăng Hoài Đức', 'F': '2612012213HNI23MB881090                           ', 'G': 'MB QR Code', 'H': ['NUM', '910000.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (37, {'A': 'Tổng cộng        ', 'H': ['NUM', '4.2302E8'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0']}),
            (38, {'A': 'Tồn tiền cuối kỳ', 'H': '423,020,000'}),
        ],
    },
    "bccs2": {
        "mergeCells": ['A1:C1', 'R1:T1', 'A2:C2', 'R2:T2', 'A3:T3', 'A6:S6', 'A8:D8', 'A9:D9', 'A10:D10', 'A13:D13', 'A17:D17', 'A19:D19', 'A20:D20', 'A22:D22', 'A24:D24', 'A25:D25', 'A26:D26', 'A30:D30', 'A32:D32', 'A34:D34', 'A35:D35', 'A37:D37', 'A38:D38', 'A39:D39', 'A42:D42', 'A44:D44', 'A48:D48', 'A49:D49', 'A51:D51', 'A52:D52', 'A53:D53', 'A56:D56', 'A60:D60', 'A62:D62', 'A63:D63', 'A64:D64', 'A67:D67', 'A71:D71', 'A73:D73', 'A74:D74', 'A75:D75', 'A77:D77', 'A79:D79'],
        "rows": [
            (1, {'A': 'TẬP ĐOÀN VIỄN THÔNG QUÂN ĐỘI', 'R': 'CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM'}),
            (2, {'A': '2200240005 -- TRUNG TÂM KINH DOANH THIẾT BỊ SỐ - CHI NHÁNH CÔNG TY TNHH MTV TỔNG CÔNG TY TM VÀ XNK VIETTEL', 'R': 'Độc lập - Tự do - Hạnh phúc'}),
            (3, {'A': 'BÁO CÁO DOANH THU THEO LOẠI HÀNG'}),
            (4, {'K': 'Từ ngày: ', 'L': '01/12/2026'}),
            (5, {'K': 'Đến ngày: ', 'L': '01/12/2026'}),
            (6, {'A': 'in: 06/12/2026 10:01'}),
            (7, {'A': 'TT', 'B': 'Mã hàng', 'C': 'Mặt hàng', 'D': 'Mặt hàng hạch toán', 'E': 'Số lượng hạch toán', 'F': 'Đơn giá hạch toán', 'G': 'Số lượng', 'H': 'Đơn giá', 'I': 'Tổng tiền', 'J': 'Chiết khấu', 'K': 'Tiền có VAT', 'L': 'Tiền chưa VAT', 'M': 'VAT', 'N': 'Vụ việc tài chính', 'O': 'Chương trình bán hàng', 'P': 'Đơn giá kế hoạch', 'Q': 'Giá vốn', 'R': 'Loại doanh thu', 'S': 'Phân loại doanh thu', 'T': 'Hệ thống'}),
            (8, {'A': '2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh', 'E': ['NUM', '27.0'], 'G': ['NUM', '39.0'], 'I': ['NUM', '555000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '555000.0'], 'L': ['NUM', '504543.0'], 'M': ['NUM', '50457.0']}),
            (9, {'A': 'CTV/ĐL làm dịch vụ', 'E': ['NUM', '27.0'], 'G': ['NUM', '27.0'], 'I': ['NUM', '555000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '555000.0'], 'L': ['NUM', '504543.0'], 'M': ['NUM', '50457.0']}),
            (10, {'A': 'Làm dịch vụ tại CHTT', 'E': ['NUM', '12.0'], 'G': ['NUM', '12.0'], 'I': ['NUM', '315000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '315000.0'], 'L': ['NUM', '286365.0'], 'M': ['NUM', '28635.0']}),
            (11, {'A': '1', 'B': 'DS_DD', 'C': 'Khách hàng yêu cầu do mất, hỏng sim', 'E': ['NUM', '9.0'], 'F': ['NUM', '10000.0'], 'G': ['NUM', '9.0'], 'H': ['NUM', '10000.0'], 'I': ['NUM', '90000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '90000.0'], 'L': ['NUM', '81819.0'], 'M': ['NUM', '8181.0'], 'N': 'Mobile_Common_Dịch vụ sau bán', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (12, {'A': '2', 'B': 'HMXNK_TT', 'C': 'Hòa mạng gói cước trả trước cho Kênh XNK', 'E': ['NUM', '3.0'], 'F': ['NUM', '75000.0'], 'G': ['NUM', '3.0'], 'H': ['NUM', '75000.0'], 'I': ['NUM', '225000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '225000.0'], 'L': ['NUM', '204546.0'], 'M': ['NUM', '20454.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (13, {'A': 'Sim trắng di động và homephone', 'E': ['NUM', '12.0'], 'G': ['NUM', '12.0'], 'I': ['NUM', '240000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '240000.0'], 'L': ['NUM', '218178.0'], 'M': ['NUM', '21822.0']}),
            (14, {'A': '3', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '3.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '3.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '75000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '75000.0'], 'L': ['NUM', '68181.0'], 'M': ['NUM', '6819.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '12600.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (15, {'A': '4', 'B': 'ESIM_TRASNA', 'C': 'ESIM_TRASNA', 'D': 'ESIM', 'E': ['NUM', '6.0'], 'F': ['NUM', '15000.0'], 'G': ['NUM', '6.0'], 'H': ['NUM', '15000.0'], 'I': ['NUM', '90000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '90000.0'], 'L': ['NUM', '81816.0'], 'M': ['NUM', '8184.0'], 'N': 'Mobile_Esim_Esim', 'P': ['NUM', '8000.0'], 'Q': ['NUM', '48000.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (16, {'A': '5', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '3.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '3.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '75000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '75000.0'], 'L': ['NUM', '68181.0'], 'M': ['NUM', '6819.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '12600.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (17, {'A': 'Số Mobile', 'E': ['NUM', '3.0'], 'G': ['NUM', '3.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (18, {'A': '6', 'B': 'STB', 'C': 'Số thường Mobile', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '3.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '3.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': '098 Doanh thu cước ứng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (19, {'A': 'Dịch vụ SME', 'E': ['NUM', '12.0'], 'G': ['NUM', '12.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (20, {'A': 'Sản phẩm dịch vụ CNTT', 'E': ['NUM', '9.0'], 'G': ['NUM', '9.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (21, {'A': '7', 'B': 'MS_CN_APP', 'C': 'MS_CN_APP', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '9.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '9.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': 'SME IT services_Cloud CA_Cloud CA - Cước đóng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (22, {'A': 'Sản phẩm dịch vụ vas', 'E': ['NUM', '3.0'], 'G': ['NUM', '3.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (23, {'A': '8', 'B': 'CN_VAS_HCC_12M', 'C': 'CN_VAS_HCC_12M', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '3.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '3.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': 'SME IT services_Cloud CA_Cloud CA - Cước đóng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (24, {'A': '2200240005 | DUNGCV6_HNI_NVBH_DLXNK - Chu Việt Dũng', 'E': ['NUM', '8.0'], 'G': ['NUM', '1.0000008E7'], 'I': ['NUM', '1.025E7'], 'J': ['NUM', '0.0'], 'K': ['NUM', '1.025E7'], 'L': ['NUM', '9318181.0'], 'M': ['NUM', '931819.0']}),
            (25, {'A': 'CTV/ĐL làm dịch vụ', 'E': ['NUM', '8.0'], 'G': ['NUM', '8.0'], 'I': ['NUM', '250000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '250000.0'], 'L': ['NUM', '227272.0'], 'M': ['NUM', '22728.0']}),
            (26, {'A': 'Làm dịch vụ tại CHTT', 'E': ['NUM', '4.0'], 'G': ['NUM', '4.0'], 'I': ['NUM', '200000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '200000.0'], 'L': ['NUM', '181818.0'], 'M': ['NUM', '18182.0']}),
            (27, {'A': '9', 'B': 'YCCN_TT', 'C': 'Chuyển nhượng TB trả trước thu phí', 'E': ['NUM', '1.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '25000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '25000.0'], 'L': ['NUM', '22727.0'], 'M': ['NUM', '2273.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (28, {'A': '10', 'B': 'HMXNK_TT', 'C': 'Hòa mạng gói cước trả trước cho Kênh XNK', 'E': ['NUM', '2.0'], 'F': ['NUM', '75000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '75000.0'], 'I': ['NUM', '150000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '150000.0'], 'L': ['NUM', '136364.0'], 'M': ['NUM', '13636.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (29, {'A': '11', 'B': 'GSCD_BCCS2', 'C': 'GSCD- Giữ sim chuyển đổi thuê bao TS sang TT', 'E': ['NUM', '1.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '25000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '25000.0'], 'L': ['NUM', '22727.0'], 'M': ['NUM', '2273.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (30, {'A': 'Sim trắng di động và homephone', 'E': ['NUM', '2.0'], 'G': ['NUM', '2.0'], 'I': ['NUM', '50000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '50000.0'], 'L': ['NUM', '45454.0'], 'M': ['NUM', '4546.0']}),
            (31, {'A': '12', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '2.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '50000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '50000.0'], 'L': ['NUM', '45454.0'], 'M': ['NUM', '4546.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '8400.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (32, {'A': 'Số Mobile', 'E': ['NUM', '2.0'], 'G': ['NUM', '2.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (33, {'A': '13', 'B': 'STB', 'C': 'Số thường Mobile', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '2.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': '098 Doanh thu cước ứng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (34, {'A': 'Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy', 'E': ['NUM', '1.0E7'], 'G': ['NUM', '1.0E7'], 'I': ['NUM', '1.0E7'], 'J': ['NUM', '0.0'], 'K': ['NUM', '1.0E7'], 'L': ['NUM', '9090909.0'], 'M': ['NUM', '909091.0']}),
            (35, {'A': 'Mặt hàng no-serial', 'E': ['NUM', '1.0E7'], 'G': ['NUM', '1.0E7'], 'I': ['NUM', '1.0E7'], 'J': ['NUM', '0.0'], 'K': ['NUM', '1.0E7'], 'L': ['NUM', '9090909.0'], 'M': ['NUM', '909091.0']}),
            (36, {'A': '14', 'B': 'BP_A_400000', 'C': 'Nạp tiền\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '1.0E7'], 'F': ['NUM', '1.0'], 'G': ['NUM', '1.0E7'], 'H': ['NUM', '1.0'], 'I': ['NUM', '1.0E7'], 'J': ['NUM', '0.0'], 'K': ['NUM', '1.0E7'], 'L': ['NUM', '9090909.0'], 'M': ['NUM', '909091.0'], 'N': 'THU/NỘP: Bankplus các dịch vụ viễn thông', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu dịch vụ giải pháp', 'T': 'BCCS2'}),
            (37, {'A': '2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương', 'E': ['NUM', '14.0'], 'G': ['NUM', '4110014.0'], 'I': ['NUM', '4430000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '4430000.0'], 'L': ['NUM', '4027271.0'], 'M': ['NUM', '402729.0']}),
            (38, {'A': 'CTV/ĐL làm dịch vụ', 'E': ['NUM', '14.0'], 'G': ['NUM', '14.0'], 'I': ['NUM', '320000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '320000.0'], 'L': ['NUM', '290908.0'], 'M': ['NUM', '29092.0']}),
            (39, {'A': 'Làm dịch vụ tại CHTT', 'E': ['NUM', '6.0'], 'G': ['NUM', '6.0'], 'I': ['NUM', '190000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '190000.0'], 'L': ['NUM', '172728.0'], 'M': ['NUM', '17272.0']}),
            (40, {'A': '15', 'B': 'TNCM_TT', 'C': 'Phí hòa mạng', 'E': ['NUM', '2.0'], 'F': ['NUM', '75000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '75000.0'], 'I': ['NUM', '150000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '150000.0'], 'L': ['NUM', '136364.0'], 'M': ['NUM', '13636.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (41, {'A': '16', 'B': 'DS_DD', 'C': 'Khách hàng yêu cầu do mất, hỏng sim', 'E': ['NUM', '4.0'], 'F': ['NUM', '10000.0'], 'G': ['NUM', '4.0'], 'H': ['NUM', '10000.0'], 'I': ['NUM', '40000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '40000.0'], 'L': ['NUM', '36364.0'], 'M': ['NUM', '3636.0'], 'N': 'Mobile_Common_Dịch vụ sau bán', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (42, {'A': 'Mặt hàng no-serial', 'E': ['NUM', '2.0'], 'G': ['NUM', '2.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (43, {'A': '17', 'B': 'CUOC_CM', 'C': 'Giá cước tiếp nhận chuyển mạng', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '2.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': 'Doanh thu phí chuyển mạng giữ số', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (44, {'A': 'Sim trắng di động và homephone', 'E': ['NUM', '6.0'], 'G': ['NUM', '6.0'], 'I': ['NUM', '130000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '130000.0'], 'L': ['NUM', '118180.0'], 'M': ['NUM', '11820.0']}),
            (45, {'A': '18', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '2.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '50000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '50000.0'], 'L': ['NUM', '45454.0'], 'M': ['NUM', '4546.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '8400.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (46, {'A': '19', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '2.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '50000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '50000.0'], 'L': ['NUM', '45454.0'], 'M': ['NUM', '4546.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '8400.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (47, {'A': '20', 'B': 'ESIM_TRASNA', 'C': 'ESIM_TRASNA', 'D': 'ESIM', 'E': ['NUM', '2.0'], 'F': ['NUM', '15000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '15000.0'], 'I': ['NUM', '30000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '30000.0'], 'L': ['NUM', '27272.0'], 'M': ['NUM', '2728.0'], 'N': 'Mobile_Esim_Esim', 'P': ['NUM', '8000.0'], 'Q': ['NUM', '16000.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (48, {'A': 'Giao dịch Đại lý làm dịch vụ BankPlus thu tiền KH tại quầy', 'E': ['NUM', '4110000.0'], 'G': ['NUM', '4110000.0'], 'I': ['NUM', '4110000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '4110000.0'], 'L': ['NUM', '3736363.0'], 'M': ['NUM', '373637.0']}),
            (49, {'A': 'Mặt hàng no-serial', 'E': ['NUM', '4110000.0'], 'G': ['NUM', '4110000.0'], 'I': ['NUM', '4110000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '4110000.0'], 'L': ['NUM', '3736363.0'], 'M': ['NUM', '373637.0']}),
            (50, {'A': '21', 'B': 'BP_A_666003', 'C': 'Thu hộ tại quầy\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0\xa0', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '4110000.0'], 'F': ['NUM', '1.0'], 'G': ['NUM', '4110000.0'], 'H': ['NUM', '1.0'], 'I': ['NUM', '4110000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '4110000.0'], 'L': ['NUM', '3736363.0'], 'M': ['NUM', '373637.0'], 'N': 'THU/NỘP: Bankplus các dịch vụ viễn thông', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu dịch vụ giải pháp', 'T': 'BCCS2'}),
            (51, {'A': '2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán', 'E': ['NUM', '12.0'], 'G': ['NUM', '12.0'], 'I': ['NUM', '285000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '285000.0'], 'L': ['NUM', '259090.0'], 'M': ['NUM', '25910.0']}),
            (52, {'A': 'CTV/ĐL làm dịch vụ', 'E': ['NUM', '12.0'], 'G': ['NUM', '12.0'], 'I': ['NUM', '285000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '285000.0'], 'L': ['NUM', '259090.0'], 'M': ['NUM', '25910.0']}),
            (53, {'A': 'Làm dịch vụ tại CHTT', 'E': ['NUM', '5.0'], 'G': ['NUM', '5.0'], 'I': ['NUM', '180000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '180000.0'], 'L': ['NUM', '163637.0'], 'M': ['NUM', '16363.0']}),
            (54, {'A': '22', 'B': 'DS_DD', 'C': 'Khách hàng yêu cầu do mất, hỏng sim', 'E': ['NUM', '3.0'], 'F': ['NUM', '10000.0'], 'G': ['NUM', '3.0'], 'H': ['NUM', '10000.0'], 'I': ['NUM', '30000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '30000.0'], 'L': ['NUM', '27273.0'], 'M': ['NUM', '2727.0'], 'N': 'Mobile_Common_Dịch vụ sau bán', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (55, {'A': '23', 'B': 'HMXNK_TT', 'C': 'Hòa mạng gói cước trả trước cho Kênh XNK', 'E': ['NUM', '2.0'], 'F': ['NUM', '75000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '75000.0'], 'I': ['NUM', '150000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '150000.0'], 'L': ['NUM', '136364.0'], 'M': ['NUM', '13636.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (56, {'A': 'Sim trắng di động và homephone', 'E': ['NUM', '5.0'], 'G': ['NUM', '5.0'], 'I': ['NUM', '105000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '105000.0'], 'L': ['NUM', '95453.0'], 'M': ['NUM', '9547.0']}),
            (57, {'A': '24', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '1.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '25000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '25000.0'], 'L': ['NUM', '22727.0'], 'M': ['NUM', '2273.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '4200.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (58, {'A': '25', 'B': 'ESIM_TRASNA', 'C': 'ESIM_TRASNA', 'D': 'ESIM', 'E': ['NUM', '2.0'], 'F': ['NUM', '15000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '15000.0'], 'I': ['NUM', '30000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '30000.0'], 'L': ['NUM', '27272.0'], 'M': ['NUM', '2728.0'], 'N': 'Mobile_Esim_Esim', 'P': ['NUM', '8000.0'], 'Q': ['NUM', '16000.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (59, {'A': '26', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '2.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '50000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '50000.0'], 'L': ['NUM', '45454.0'], 'M': ['NUM', '4546.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '8400.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (60, {'A': 'Số Mobile', 'E': ['NUM', '2.0'], 'G': ['NUM', '2.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (61, {'A': '27', 'B': 'STB', 'C': 'Số thường Mobile', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '2.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': '098 Doanh thu cước ứng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (62, {'A': '2200240005 | TRANGNV903_HNI_NVBH_DLXNK - Nguyễn Thu Trang', 'E': ['NUM', '13.0'], 'G': ['NUM', '13.0'], 'I': ['NUM', '265000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '265000.0'], 'L': ['NUM', '240908.0'], 'M': ['NUM', '24092.0']}),
            (63, {'A': 'CTV/ĐL làm dịch vụ', 'E': ['NUM', '13.0'], 'G': ['NUM', '13.0'], 'I': ['NUM', '265000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '265000.0'], 'L': ['NUM', '240908.0'], 'M': ['NUM', '24092.0']}),
            (64, {'A': 'Làm dịch vụ tại CHTT', 'E': ['NUM', '6.0'], 'G': ['NUM', '6.0'], 'I': ['NUM', '125000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '125000.0'], 'L': ['NUM', '113637.0'], 'M': ['NUM', '11363.0']}),
            (65, {'A': '28', 'B': 'DS_DD', 'C': 'Khách hàng yêu cầu do mất, hỏng sim', 'E': ['NUM', '5.0'], 'F': ['NUM', '10000.0'], 'G': ['NUM', '5.0'], 'H': ['NUM', '10000.0'], 'I': ['NUM', '50000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '50000.0'], 'L': ['NUM', '45455.0'], 'M': ['NUM', '4545.0'], 'N': 'Mobile_Common_Dịch vụ sau bán', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (66, {'A': '29', 'B': 'HMXNK_TT', 'C': 'Hòa mạng gói cước trả trước cho Kênh XNK', 'E': ['NUM', '1.0'], 'F': ['NUM', '75000.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '75000.0'], 'I': ['NUM', '75000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '75000.0'], 'L': ['NUM', '68182.0'], 'M': ['NUM', '6818.0'], 'N': '098 Doanh thu bán hàng - Phí hòa mạng + chuyển đổi dịch vụ', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (67, {'A': 'Sim trắng di động và homephone', 'E': ['NUM', '6.0'], 'G': ['NUM', '6.0'], 'I': ['NUM', '140000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '140000.0'], 'L': ['NUM', '127271.0'], 'M': ['NUM', '12729.0']}),
            (68, {'A': '30', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '4.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '4.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '100000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '100000.0'], 'L': ['NUM', '90908.0'], 'M': ['NUM', '9092.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '16800.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (69, {'A': '31', 'B': 'ESIM_TRASNA', 'C': 'ESIM_TRASNA', 'D': 'ESIM', 'E': ['NUM', '1.0'], 'F': ['NUM', '15000.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '15000.0'], 'I': ['NUM', '15000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '15000.0'], 'L': ['NUM', '13636.0'], 'M': ['NUM', '1364.0'], 'N': 'Mobile_Esim_Esim', 'P': ['NUM', '8000.0'], 'Q': ['NUM', '8000.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (70, {'A': '32', 'B': 'SIMT_Multi_4G', 'C': 'Sim trắng multi 4G', 'D': 'Sim trắng Mobile', 'E': ['NUM', '1.0'], 'F': ['NUM', '25000.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '25000.0'], 'I': ['NUM', '25000.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '25000.0'], 'L': ['NUM', '22727.0'], 'M': ['NUM', '2273.0'], 'N': '09 Doanh thu bán sim các loại', 'P': ['NUM', '4200.0'], 'Q': ['NUM', '4200.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (71, {'A': 'Số Mobile', 'E': ['NUM', '1.0'], 'G': ['NUM', '1.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (72, {'A': '33', 'B': 'STB', 'C': 'Số thường Mobile', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '1.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '1.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': '098 Doanh thu cước ứng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'S': 'Doanh thu di động', 'T': 'BCCS2'}),
            (73, {'A': '2200240005 | null - null', 'E': ['NUM', '4.0'], 'G': ['NUM', '4.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (74, {'A': 'CTV/ĐL làm dịch vụ', 'E': ['NUM', '4.0'], 'G': ['NUM', '4.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (75, {'A': 'Làm dịch vụ tại CHTT', 'E': ['NUM', '2.0'], 'G': ['NUM', '2.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (76, {'A': '34', 'B': 'DMCM_TT', 'C': 'Hòa mạng mới thuê bao chuyển mạng trả trước', 'E': ['NUM', '2.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': 'Mobile_Prepaid - Common_Prepaid - Common - Phí hòa mạng', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (77, {'A': 'Số Mobile', 'E': ['NUM', '2.0'], 'G': ['NUM', '2.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0']}),
            (78, {'A': '35', 'B': 'STB', 'C': 'Số thường Mobile', 'D': 'Hàng hóa hợp thức (Dùng cho doanh thu không có giá vốn)', 'E': ['NUM', '2.0'], 'F': ['NUM', '0.0'], 'G': ['NUM', '2.0'], 'H': ['NUM', '0.0'], 'I': ['NUM', '0.0'], 'J': ['NUM', '0.0'], 'K': ['NUM', '0.0'], 'L': ['NUM', '0.0'], 'M': ['NUM', '0.0'], 'N': '098 Doanh thu cước ứng trước', 'P': ['NUM', '0.0'], 'Q': ['NUM', '0.0'], 'R': 'Doanh thu ban hang', 'T': 'BCCS2'}),
            (79, {'A': 'TỔNG CỘNG', 'E': ['NUM', '1.411009E7'], 'G': ['NUM', '1.411009E7'], 'I': ['NUM', '1.5785E7'], 'J': ['NUM', '0.0'], 'K': ['NUM', '1.5785E7'], 'L': ['NUM', '1.4349993E7'], 'M': ['NUM', '1435007.0']}),
        ],
    },
    "erp_prod": {
        "mergeCells": ['A1:C1', 'D1:F1', 'A2:C2', 'B3:C3', 'E3:F3', 'B4:E4', 'B5:E5', 'B6:E6', 'A7:F7', 'B8:C8', 'E8:F8', 'B9:C9', 'E9:F9', 'B10:C10', 'A35:F35', 'A36:C36', 'D36:F36'],
        "rows": [
            (1, {'A': 'Công ty TNHH MTV Tổng công ty TM và XNK Viettel', 'D': 'Ngày in báo cáo : 06/12/2026 09:58'}),
            (2, {'A': 'Số 1, ngõ 11, phố Duy Tân, Phường Cầu Giấy, Thành phố Hà Nội, Việt Nam', 'F': ' '}),
            (3, {'A': 'Điện thoại', 'B': ':', 'D': 'Fax', 'E': ':'}),
            (4, {'A': 'Email', 'B': ':'}),
            (5, {'A': 'Website', 'B': ':'}),
            (6, {'A': 'Siêu thị', 'B': ': 330135 - HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội'}),
            (7, {'A': 'BÁO CÁO TỔNG HỢP BÁN HÀNG'}),
            (8, {'A': 'Từ ngày', 'B': ': 01/12/2026 00:00', 'D': 'Hàng trưng bày', 'E': ': --Tất cả--'}),
            (9, {'A': 'Đến ngày', 'B': ': 01/12/2026 23:57', 'D': 'Mới/Cũ', 'E': ': --Tất cả--'}),
            (10, {'A': 'Ngành hàng', 'B': ': --Tất cả--'}),
            (11, {'F': ' '}),
            (12, {'A': 'STT', 'B': 'MÃ SẢN PHẨM', 'C': 'TÊN SẢN PHẨM', 'D': 'SL XUẤT', 'E': 'SL TRẢ', 'F': 'DOANH THU'}),
            (13, {'A': ['NUM', '1.0'], 'B': '1643317302824       ', 'C': 'KG- Kính cường lực Chống nhìn trộm Amigo Glass iPhone 17 Pro Max', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '290000.0']}),
            (14, {'A': ['NUM', '2.0'], 'B': '1643317302831       ', 'C': 'KG-Tấm dán cường lực Full đen IFINGER dành cho iPhone 17 Pro Max/18 Pro Max', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '190000.0']}),
            (15, {'A': ['NUM', '3.0'], 'B': '1643047200005       ', 'C': 'KG-Ốp lưng Devia từ tính chống sốc dòng Pure Clear iPhone 18 Pro Max', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '290000.0']}),
            (16, {'A': ['NUM', '4.0'], 'B': '1643017302752       ', 'C': 'KG-Ốp lưng trong silicon IFINGER iPhone 17', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '150000.0']}),
            (17, {'A': ['NUM', '5.0'], 'B': '2143629401960       ', 'C': 'KM_TUIBANHANG_GIAY', 'D': ['NUM', '11.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '0.0']}),
            (18, {'A': ['NUM', '6.0'], 'B': '2143629401962       ', 'C': 'KM_TUIBANHANG_ĐIENTHOAI', 'D': ['NUM', '9.0'], 'E': ['NUM', '1.0'], 'F': ['NUM', '0.0']}),
            (19, {'A': ['NUM', '7.0'], 'B': '666629700014        ', 'C': 'Nạp tiền', 'D': ['NUM', '4255000.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '4255000.0']}),
            (20, {'A': ['NUM', '8.0'], 'B': '1649913001862       ', 'C': 'Phụ kiện 20W USB-C POWER ADAPTER-ITS (MD3J4ZA/A)', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '450000.0']}),
            (21, {'A': ['NUM', '9.0'], 'B': '1668813001725       ', 'C': 'Phụ kiện AirPods 5 (MKFW4ZP/A)', 'D': ['NUM', '1.0'], 'E': ['NUM', '1.0'], 'F': ['NUM', '0.0']}),
            (22, {'A': ['NUM', '10.0'], 'B': '1649913001824       ', 'C': 'Phụ kiện Cáp Sạc Apple USB-C to USB-C 60W (1m) (MW493ZA/A)', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '450000.0']}),
            (23, {'A': ['NUM', '11.0'], 'B': '25529711600001      ', 'C': 'SIM', 'D': ['NUM', '8.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '4800000.0']}),
            (24, {'A': ['NUM', '12.0'], 'B': '1678930900230       ', 'C': 'VÒNG ĐEO TAY THÔNG MINH (BAND) Xiaomi Smart Band 11 Bạc (BHR09KOGL)', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '1440000.0']}),
            (25, {'A': ['NUM', '13.0'], 'B': '1031210201183       ', 'C': 'ĐTDĐ 4G Masstel Fami 60S màu đen (Black) KG', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '800000.0']}),
            (26, {'A': ['NUM', '14.0'], 'B': '1031210201174       ', 'C': 'ĐTDĐ 4G Masstel izi 15 màu đen (Black) KG', 'D': ['NUM', '1.0'], 'E': ['NUM', '1.0'], 'F': ['NUM', '0.0']}),
            (27, {'A': ['NUM', '15.0'], 'B': '1044310101342       ', 'C': 'ĐTDĐ Nokia 110 4G Pro Xanh 4G', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '910000.0']}),
            (28, {'A': ['NUM', '16.0'], 'B': '3130913003191       ', 'C': 'Điện Thoại Di Động iPhone 18 Pro Max 256GB Băng Thanh (MJXR4X/A)', 'D': ['NUM', '2.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '8.098E7']}),
            (29, {'A': ['NUM', '17.0'], 'B': '3130913003189       ', 'C': 'Điện Thoại Di Động iPhone 18 Pro Max 256GB Bạc (MJXP4X/A)', 'D': ['NUM', '2.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '8.148E7']}),
            (30, {'A': ['NUM', '18.0'], 'B': '3130913003190       ', 'C': 'Điện Thoại Di Động iPhone 18 Pro Max 256GB Đỏ Burgundy (MJXQ4X/A)', 'D': ['NUM', '4.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '1.6196E8']}),
            (31, {'A': ['NUM', '19.0'], 'B': '3130913003195       ', 'C': 'Điện Thoại Di Động iPhone 18 Pro Max 512GB Băng Thanh (MJXW4X/A)', 'D': ['NUM', '2.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '9.398E7']}),
            (32, {'A': ['NUM', '20.0'], 'B': '33100013003178      ', 'C': 'Đồng Hồ Apple Watch Series 12 Viền Gốm Cellular 42mm Trắng Ngọc Trai Dây cao su Be Cát S/M (MJGW4SA/A)', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '2.629E7']}),
            (33, {'A': ['NUM', '21.0'], 'B': '1651229700006       ', 'C': 'Đồng hồ thông minh Tammi Watch Kid Plus màu đen', 'D': ['NUM', '1.0'], 'E': ['NUM', '0.0'], 'F': ['NUM', '1070000.0']}),
            (34, {'C': 'Tổng cộng', 'D': ['NUM', '4255051.0'], 'E': ['NUM', '3.0'], 'F': ['NUM', '4.59785E8']}),
            (35, {'A': ' '}),
            (36, {'A': '', 'D': 'Trưởng Siêu Thị/Phụ trách CH'}),
        ],
    },
}


def generate_baseline_files() -> None:
    # 1. baseline_ck_dv_20261201.xlsx
    write_xlsx(
        BASELINE_DIR / "baseline_ck_dv_20261201.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Bao_cao_chi_tiet_so_du_tai_khoa",
            "sheetId": 1,
            "rId": "rId4",
            "state": "visible",
            "rows": BASELINE_DATA["ck_dv"]["rows"],
            "mergeCells": BASELINE_DATA["ck_dv"]["mergeCells"],
        }],
    )

    # 2. baseline_card_20261201.xlsx
    write_xlsx(
        BASELINE_DIR / "baseline_card_20261201.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId3",
            "rows": BASELINE_DATA["card"]["rows"],
            "mergeCells": BASELINE_DATA["card"]["mergeCells"],
        }],
    )

    # 3. baseline_bccs2_20261201.xlsx
    write_xlsx(
        BASELINE_DIR / "baseline_bccs2_20261201.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId3",
            "rows": BASELINE_DATA["bccs2"]["rows"],
            "mergeCells": BASELINE_DATA["bccs2"]["mergeCells"],
        }],
    )

    # 4. baseline_erp_product_summary_20261201.xlsx
    write_xlsx(
        BASELINE_DIR / "baseline_erp_product_summary_20261201.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId3",
            "rows": BASELINE_DATA["erp_prod"]["rows"],
            "mergeCells": BASELINE_DATA["erp_prod"]["mergeCells"],
        }],
    )

    # 5. baseline_erp_per_staff_20261201.xlsx (Viettel PRO ERP per-staff sales report)
    erp_staff_rows = [
        (1, {"A": "Công ty TNHH MTV Tổng công ty TM và XNK Viettel", "D": "Ngày in báo cáo : 06/12/2026 09:59"}),
        (2, {"A": "Số 1, ngõ 11, phố Duy Tân, Phường Cầu Giấy, Thành phố Hà Nội, Việt Nam"}),
        (6, {"A": "Siêu thị", "B": ": 330135 - HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội"}),
        (7, {"A": "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN"}),
        (8, {"A": "Từ ngày", "B": ": 01/12/2026 00:00"}),
        (9, {"A": "Đến ngày", "B": ": 01/12/2026 23:59"}),
        (11, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH SỐ BÁN"}),
        (12, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 12, "E": 0, "F": 5430000}),
        (13, {"A": 2, "B": "700104", "C": "Chu Việt Dũng", "D": 15, "E": 0, "F": ("NUM", "1.7565E8")}),
        (14, {"A": 3, "B": "700101", "C": "Nguyễn Thu Trang", "D": 22, "E": 1, "F": ("NUM", "2.5697E8")}),
        (15, {"A": 4, "B": "700103", "C": "Nguyễn Đức Anh", "D": 8, "E": 0, "F": 3970000}),
        # Synthetic non-colliding code 849901 for Phương (0 card tx in uploaded Card xlsx)
        (16, {"A": 5, "B": "849901", "C": "Đinh Thanh Phương", "D": 4254994, "E": 2, "F": 17765000}),
        (17, {"C": "Tổng cộng", "D": 4255051, "E": 3, "F": ("NUM", "4.59785E8")}),
    ]
    write_xlsx(
        BASELINE_DIR / "baseline_erp_per_staff_20261201.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": erp_staff_rows,
            "mergeCells": ["A7:F7"],
        }],
    )


def generate_edge_files() -> None:
    # 1. edge_date_compact_20261205.xlsx (YYYYMMDD in filename ONLY; body has zero dates)
    write_xlsx(
        EDGE_DIR / "edge_date_compact_20261205.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": [
                (1, {"A": "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN"}),
                (2, {"A": "Siêu thị", "B": ": 330135 - HNI23"}),
                (4, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH SỐ BÁN"}),
                (5, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 2, "E": 0, "F": 1500000}),
                (6, {"A": 2, "B": "700104", "C": "Chu Việt Dũng", "D": 1, "E": 0, "F": 2500000}),
                (7, {"C": "Tổng cộng", "D": 3, "E": 0, "F": 4000000}),
            ],
        }],
    )

    # 2. edge_header_offset_gt25.xlsx (27 metadata lines before Từ ngày on line 28)
    offset_rows = [(i, {"A": f"Thông tin tiêu đề bổ sung dòng {i}"}) for i in range(1, 28)]
    offset_rows.extend([
        (28, {"A": "Từ ngày", "B": ": 05/12/2026 00:00"}),
        (29, {"A": "Đến ngày", "B": ": 05/12/2026 23:59"}),
        (30, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH SỐ BÁN"}),
        (31, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 3, "E": 0, "F": 3200000}),
        (32, {"C": "Tổng cộng", "D": 3, "E": 0, "F": 3200000}),
    ])
    write_xlsx(
        EDGE_DIR / "edge_header_offset_gt25.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": offset_rows,
        }],
    )

    # 3. edge_multiday_range.xlsx (Từ ngày != Đến ngày -> range warning)
    write_xlsx(
        EDGE_DIR / "edge_multiday_range.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": [
                (1, {"A": "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN"}),
                (2, {"A": "Từ ngày", "B": ": 01/12/2026 00:00"}),
                (3, {"A": "Đến ngày", "B": ": 05/12/2026 23:59"}),
                (5, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH SỐ BÁN"}),
                (6, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 5, "E": 0, "F": 4800000}),
                (7, {"C": "Tổng cộng", "D": 5, "E": 0, "F": 4800000}),
            ],
        }],
    )

    # 4. edge_time_only_serials.xlsx (numFmtId 45,46,47 & custom 168 hh:mm:ss MUST NOT convert 25000 -> 10/06/1968)
    write_xlsx(
        EDGE_DIR / "edge_time_only_serials.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": [
                (1, {"A": "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN"}),
                (2, {"A": "Từ ngày", "B": ("DATE", 46361.0)}),  # 05/12/2026
                (3, {"A": "Đến ngày", "B": ("DATE", 46361.0)}),
                (4, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "GIỜ CHỐT", "E": "THỜI LƯỢNG", "F": "DOANH SỐ BÁN"}),
                (5, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": ("STYLE_NUM", 0.375, 3), "E": ("STYLE_NUM", 0.6458333333, 4), "F": ("STYLE_NUM", 25000, 3)}),
                (6, {"A": 2, "B": "700104", "C": "Chu Việt Dũng", "D": ("STYLE_NUM", 0.9166666667, 5), "E": ("STYLE_NUM", 0.5, 6), "F": ("STYLE_NUM", 25000, 6)}),
                (7, {"C": "Tổng cộng", "F": 50000}),
            ],
        }],
    )

    # 5. edge_multisheet_workbook_order.xlsx
    # workbook.xml declares sheet10.xml (BaoCaoChinh) FIRST and sheet2.xml (GhiChu) SECOND.
    write_xlsx(
        EDGE_DIR / "edge_multisheet_workbook_order.xlsx",
        [
            {
                "path": "xl/worksheets/sheet10.xml",
                "name": "BaoCaoChinh",
                "sheetId": 2,
                "rId": "rId10",
                "rows": [
                    (1, {"A": "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN"}),
                    (2, {"A": "Từ ngày", "B": ": 05/12/2026 00:00"}),
                    (3, {"A": "Đến ngày", "B": ": 05/12/2026 23:59"}),
                    (4, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH SỐ BÁN"}),
                    (5, {"A": 1, "B": "700102", "C": "Lê Ngọc Toán", "D": 4, "E": 0, "F": 5000000}),
                    (6, {"C": "Tổng cộng", "D": 4, "E": 0, "F": 5000000}),
                ],
            },
            {
                "path": "xl/worksheets/sheet2.xml",
                "name": "GhiChu",
                "sheetId": 1,
                "rId": "rId2",
                "rows": [
                    (1, {"A": "GHI CHÚ NỘI BỘ CỬA HÀNG"}),
                    (2, {"A": "Không phải báo cáo bán hàng"}),
                ],
            },
        ],
        include_workbook_xml=True,
        zip_sheet_order=["xl/worksheets/sheet2.xml", "xl/worksheets/sheet10.xml"],
    )

    # 6. edge_multisheet_numeric_order.xlsx
    # Omits workbook.xml and puts sheet10.xml before sheet2.xml in ZIP -> numeric sort picks sheet2.xml (not lexicographic sheet10.xml!)
    write_xlsx(
        EDGE_DIR / "edge_multisheet_numeric_order.xlsx",
        [
            {
                "path": "xl/worksheets/sheet2.xml",
                "name": "Sheet2",
                "sheetId": 2,
                "rId": "rId2",
                "rows": [
                    (1, {"A": "BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN"}),
                    (2, {"A": "Từ ngày", "B": ": 05/12/2026 00:00"}),
                    (3, {"A": "Đến ngày", "B": ": 05/12/2026 23:59"}),
                    (4, {"A": "STT", "B": "MÃ NHÂN VIÊN", "C": "HỌ TÊN NHÂN VIÊN", "D": "SL XUẤT", "E": "SL TRẢ", "F": "DOANH SỐ BÁN"}),
                    (5, {"A": 1, "B": "700104", "C": "Chu Việt Dũng", "D": 3, "E": 0, "F": 7000000}),
                    (6, {"C": "Tổng cộng", "D": 3, "E": 0, "F": 7000000}),
                ],
            },
            {
                "path": "xl/worksheets/sheet10.xml",
                "name": "Sheet10",
                "sheetId": 10,
                "rId": "rId10",
                "rows": [
                    (1, {"A": "TRANG PHỤ LỤC"}),
                    (2, {"A": "Không có số liệu chốt ca"}),
                ],
            },
        ],
        include_workbook_xml=False,
        zip_sheet_order=["xl/worksheets/sheet10.xml", "xl/worksheets/sheet2.xml"],
    )

    # 7. edge_card_long_store_split_dup.xlsx
    long_store = (
        "HNI23 - HNI, Số 282 Minh Khai, Tổ dân phố 20, Phường Tương Mai, Quận Hoàng Mai, "
        "Thành phố Hà Nội, Việt Nam - Trung tâm bán lẻ thiết bị viễn thông chính hãng Viettel Store HNI23"
    )
    assert len(long_store) >= 165
    card_edge_rows = [
        (1, {"A": "Công ty TNHH MTV Tổng công ty TM và XNK Viettel", "J": "Ngày in báo cáo: 06/12/2026"}),
        (6, {"A": "BÁO CÁO THANH TOÁN THẺ"}),
        (8, {"A": "NGÀY", "B": "MÃ PHIẾU", "C": "SIÊU THỊ", "D": "THU NGÂN", "E": "KHÁCH HÀNG", "F": "HĐ CÀ THẺ", "G": "LOẠI THẺ", "H": "TIỀN THU", "J": "TIỀN CHI"}),
        (9, {"H": "SỐ TIỀN", "I": "PHÍ THẺ", "J": "SỐ TIỀN", "K": "PHÍ THẺ"}),
        # Row 10: >165-char store pushes HĐ CÀ THẺ & LOẠI THẺ past 180 chars in naive join order
        (10, {"A": ("DATE", 46361.0), "B": "330135CM2612050088", "C": long_store, "D": "700102-Lê Ngọc Toán", "E": "Khách hàng Long Store", "F": "FT_LONG_STORE_180_REF", "G": "MB QR Code", "H": 1200000, "I": 0, "J": 0, "K": 0}),
        # Rows 11-12: Split payment across Payoo (10M) & MB QR Code (5M) with same MÃ PHIẾU
        (11, {"A": ("DATE", 46361.0), "B": "330135CM2612050099", "C": "HNI23", "D": "700104-Chu Việt Dũng", "E": "Khách Split Pay", "F": "PAYOO_SPLIT_01", "G": "Payoo", "H": 10000000, "I": 0, "J": 0, "K": 0}),
        (12, {"A": ("DATE", 46361.0), "B": "330135CM2612050099", "C": "HNI23", "D": "700104-Chu Việt Dũng", "E": "Khách Split Pay", "F": "MBQR_SPLIT_02", "G": "MB QR Code", "H": 5000000, "I": 0, "J": 0, "K": 0}),
        # Rows 13-14: Two identical twin transactions (500k each -> total 1,000,000, _2 ID dedupe)
        (13, {"A": ("DATE", 46361.0), "B": "330135CM2612050105", "C": "HNI23", "D": "700101-Nguyễn Thu Trang", "E": "Khách Twin", "F": "FT_TWIN_DUP_01", "G": "MB QR Code", "H": 500000, "I": 0, "J": 0, "K": 0}),
        (14, {"A": ("DATE", 46361.0), "B": "330135CM2612050105", "C": "HNI23", "D": "700101-Nguyễn Thu Trang", "E": "Khách Twin", "F": "FT_TWIN_DUP_01", "G": "MB QR Code", "H": 500000, "I": 0, "J": 0, "K": 0}),
        # Row 15: Refund row (TIỀN CHI = 200,000 -> net -200,000)
        (15, {"A": ("DATE", 46361.0), "B": "330135CM2612050109", "C": "HNI23", "D": "700103-Nguyễn Đức Anh", "E": "Khách Hoàn Thẻ", "F": "FT_REFUND_01", "G": "MB QR Code", "H": 0, "I": 0, "J": 200000, "K": 0}),
        (16, {"A": "Tổng cộng", "H": 17200000, "I": 0, "J": 200000, "K": 0}),
    ]
    write_xlsx(
        EDGE_DIR / "edge_card_long_store_split_dup.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": card_edge_rows,
            "mergeCells": ["A8:A9", "B8:B9", "C8:C9", "D8:D9", "E8:E9", "F8:F9", "G8:G9", "H8:I8", "J8:K8"],
        }],
    )

    # 8. edge_bccs2_edges.xlsx
    # Valid XML 1.0 workbook covering: null - null non-zero (25k), CCQ không cấp SIM (45k),
    # sibling Dịch vụ SME (500k) after CTV/ĐL, Phí phục vụ qty=50000/price=1, blank/N/A qty.
    bccs_edge_rows = [
        (1, {"A": "TẬP ĐOÀN VIỄN THÔNG QUÂN ĐỘI", "R": "CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM"}),
        (3, {"A": "BÁO CÁO DOANH THU THEO LOẠI HÀNG"}),
        (4, {"K": "Từ ngày: ", "L": "05/12/2026"}),
        (5, {"K": "Đến ngày: ", "L": "05/12/2026"}),
        (7, {"A": "TT", "B": "Mã hàng", "C": "Mặt hàng", "D": "Mặt hàng hạch toán", "E": "Số lượng hạch toán", "F": "Đơn giá hạch toán", "G": "Số lượng", "H": "Đơn giá", "I": "Tổng tiền", "J": "Chiết khấu", "K": "Tiền có VAT", "L": "Tiền chưa VAT", "M": "VAT", "N": "Vụ việc tài chính", "T": "Hệ thống"}),
        # Staff 1: Đức Anh (CTV/ĐL 20k + sibling non-098 Dịch vụ SME 500k)
        (8, {"A": "2200240005 | ANHNV901_HNI_NVBH_DLXNK - Nguyễn Đức Anh", "G": 3, "I": 520000, "K": 520000}),
        (9, {"A": "CTV/ĐL làm dịch vụ", "G": 2, "I": 20000, "K": 20000}),
        (10, {"A": "Làm dịch vụ tại CHTT", "G": 2, "I": 20000, "K": 20000}),
        (11, {"A": "1", "B": "DS_DD", "C": "Khách hàng yêu cầu do mất, hỏng sim", "G": 2, "H": 10000, "I": 20000, "K": 20000, "T": "BCCS2"}),
        (12, {"A": "Dịch vụ SME", "G": 1, "I": 500000, "K": 500000}),
        (13, {"A": "Sản phẩm dịch vụ CNTT", "G": 1, "I": 500000, "K": 500000}),
        (14, {"A": "2", "B": "MS_CN_APP", "C": "MS_CN_APP", "G": 1, "H": 500000, "I": 500000, "K": 500000, "T": "BCCS2"}),
        # Staff 2: Phương (CTV/ĐL 100k + CCQ không cấp SIM 45k)
        (15, {"A": "2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương", "G": 11, "I": 145000, "K": 145000}),
        (16, {"A": "CTV/ĐL làm dịch vụ", "G": 10, "I": 100000, "K": 100000}),
        (17, {"A": "Làm dịch vụ tại CHTT", "G": 10, "I": 100000, "K": 100000}),
        (18, {"A": "3", "B": "DS_DD", "C": "Khách hàng yêu cầu do mất, hỏng sim", "G": 10, "H": 10000, "I": 100000, "K": 100000, "T": "BCCS2"}),
        (19, {"A": "Dịch vụ hậu mãi", "G": 1, "I": 45000, "K": 45000}),
        (20, {"A": "4", "B": "CCQ_KSIM", "C": "Chuyển chủ quyền không cấp SIM", "G": 1, "H": 45000, "I": 45000, "K": 45000, "T": "BCCS2"}),
        # Staff 3: Toán (Phí phục vụ qty=50000/price=1, plus N/A qty row)
        (21, {"A": "2200240005 | TOANLN4_HNI_PTST_DLXNK - Lê Ngọc Toán", "G": 50001, "I": 80000, "K": 80000}),
        (22, {"A": "CTV/ĐL làm dịch vụ", "G": 50001, "I": 80000, "K": 80000}),
        (23, {"A": "Làm dịch vụ tại CHTT", "G": 50001, "I": 80000, "K": 80000}),
        (24, {"A": "5", "B": "PHI_PV", "C": "Phí phục vụ", "G": 50000, "H": 1, "I": 50000, "K": 50000, "T": "BCCS2"}),
        (25, {"A": "6", "B": "DV_NA", "C": "Dịch vụ phí không SL", "G": "N/A", "H": 30000, "I": 30000, "K": 30000, "T": "BCCS2"}),
        # Null placeholder row with NON-ZERO amount (25,000) -> MUST be ignored in V12.1
        (26, {"A": "2200240005 | null - null", "G": 1, "I": 25000, "K": 25000}),
        (27, {"A": "CTV/ĐL làm dịch vụ", "G": 1, "I": 25000, "K": 25000}),
        (28, {"A": "Làm dịch vụ tại CHTT", "G": 1, "I": 25000, "K": 25000}),
        (29, {"A": "7", "B": "DS_DD", "C": "Khách hàng yêu cầu do mất, hỏng sim", "G": 1, "H": 25000, "I": 25000, "K": 25000, "T": "BCCS2"}),
        (30, {"A": "TỔNG CỘNG", "G": 50016, "I": 770000, "K": 770000}),
    ]
    write_xlsx(
        EDGE_DIR / "edge_bccs2_edges.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet0",
            "sheetId": 1,
            "rId": "rId1",
            "rows": bccs_edge_rows,
        }],
    )

    # 9. edge_ck_dv_crm_dup_debits.xlsx
    ck_edge_rows = [
        (1, {"A": "BÁO CÁO CHI TIẾT SỐ DƯ TÀI KHOẢN NGÂN HÀNG CỦA SIÊU THỊ"}),
        (2, {"A": "Từ ngày: 05/12/2026 00:00    Đến ngày: 05/12/2026 23:59"}),
        (5, {"A": "Ngày giao dịch", "B": "Ngày tiền về TK", "C": "Số dư đầu", "D": "Ghi nợ", "E": "Ghi có", "F": "Số dư cuối", "G": "Tài khoản đối ứng", "H": "Bút toán", "I": "Mô tả"}),
        (6, {"A": "05/12/2026 09:00", "B": "05/12/2026 00:00", "C": "10,000,000", "D": "0", "E": "4,789,000", "F": "14,789,000", "H": "TT264217238006", "I": "3301351201 HNI23"}),
        (7, {"A": "05/12/2026 09:30", "B": "05/12/2026 00:00", "C": "14,789,000", "D": "7,000,000", "E": "0", "F": "7,789,000", "G": "0051561382365", "H": "FT26339DEBIT01", "I": "VCMDUYETCONGNO"}),
        (8, {"A": "05/12/2026 10:15", "B": "05/12/2026 00:00", "C": "7,789,000", "D": "0", "E": "35,000", "F": "7,824,000", "G": "13681934252223", "H": "FT26251232431033", "I": "VIETTEL COMMERCE CK 1"}),
        # Duplicate FT26251232431033 within same file -> deduped
        (9, {"A": "05/12/2026 10:15", "B": "05/12/2026 00:00", "C": "7,824,000", "D": "0", "E": "35,000", "F": "7,859,000", "G": "13681934252223", "H": "FT26251232431033", "I": "VIETTEL COMMERCE CK 1"}),
        (10, {"A": "05/12/2026 11:45", "B": "05/12/2026 00:00", "C": "7,859,000", "D": "0", "E": "1,190,000", "F": "9,049,000", "G": "19030241814245", "H": "FT26023365867950", "I": "VIETTEL COMMERCE CK 2"}),
        # CRM deposit (8151185191557) -> excluded + auto-notes "Hôm nay nộp CRM 5.000K"
        (11, {"A": "05/12/2026 17:10", "B": "05/12/2026 00:00", "C": "9,049,000", "D": "0", "E": "5,000,000", "F": "14,049,000", "G": "8151185191557", "H": "CRM26339000999", "I": "NOP TIEN MAY CRM HNI23"}),
        (12, {"A": "TỔNG CỘNG:", "C": "10,000,000", "D": "7,000,000", "E": "11,049,000", "F": "14,049,000"}),
    ]
    write_xlsx(
        EDGE_DIR / "edge_ck_dv_crm_dup_debits.xlsx",
        [{
            "path": "xl/worksheets/sheet1.xml",
            "name": "Sheet1",
            "sheetId": 1,
            "rId": "rId1",
            "rows": ck_edge_rows,
            "mergeCells": ["A1:I1", "A2:G2"],
        }],
    )

    # 10. edge_legacy_ole2.xls (512-byte OLE2 binary stub)
    ole2_header = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 504
    (EDGE_DIR / "edge_legacy_ole2.xls").write_bytes(ole2_header)

    # 11. edge_corrupt_zip.xlsx (truncated invalid ZIP payload)
    (EDGE_DIR / "edge_corrupt_zip.xlsx").write_bytes(b"PK\x03\x04\x14\x00\x00\x00corrupt_hni23_xlsx_payload")

    # 12 & 13. edge_csv_utf16le.csv & edge_csv_utf16be.csv
    csv_le_text = (
        "BÁO CÁO THANH TOÁN THẺ\r\n"
        "Ngày in báo cáo: 06/12/2026\r\n"
        "NGÀY,MÃ PHIẾU,SIÊU THỊ,THU NGÂN,KHÁCH HÀNG,HĐ CÀ THẺ,LOẠI THẺ,TIỀN THU,TIỀN CHI\r\n"
        '05/12/2026,330135CM2612050201,"HNI23\n282 Minh Khai",700101-Nguyễn Thu Trang,Khách CSV LE,PAYOO_LE_01,Payoo,"1,390,000",0\r\n'
        'Tổng cộng,,,,,,, "1,390,000",0\r\n'
    )
    (EDGE_DIR / "edge_csv_utf16le.csv").write_bytes(b"\xff\xfe" + csv_le_text.encode("utf-16-le"))

    csv_be_text = (
        "BÁO CÁO THANH TOÁN THẺ\r\n"
        "NGÀY,MÃ PHIẾU,SIÊU THỊ,THU NGÂN,KHÁCH HÀNG,HĐ CÀ THẺ,LOẠI THẺ,TIỀN THU,TIỀN CHI\r\n"
        '05/12/2026,330135CM2612050202,"HNI23 - 282 Minh Khai",700104-Chu Việt Dũng,Khách CSV BE,MBQR_BE_01,MB QR Code,"2,500,000",0\r\n'
        'Tổng cộng,,,,,,, "2,500,000",0\r\n'
    )
    (EDGE_DIR / "edge_csv_utf16be.csv").write_bytes(b"\xfe\xff" + csv_be_text.encode("utf-16-be"))

    # 14. edge_html_table.xls (UTF-8 HTML table saved as .xls)
    html_xls = """<!DOCTYPE html>
<html><head><meta charset="utf-8"></head><body>
<table>
  <tr><td colspan="6">BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN</td></tr>
  <tr><td>Từ ngày</td><td colspan="5">: 05/12/2026 00:00</td></tr>
  <tr><td>Đến ngày</td><td colspan="5">: 05/12/2026 23:59</td></tr>
  <tr><th>STT</th><th>MÃ NHÂN VIÊN</th><th>HỌ TÊN NHÂN VIÊN</th><th>SL XUẤT</th><th>SL TRẢ</th><th>DOANH SỐ BÁN</th></tr>
  <tr><td>1</td><td>700102</td><td>Lê Ngọc Toán</td><td>2</td><td>0</td><td>3,100,000</td></tr>
  <tr><td></td><td></td><td>Tổng cộng</td><td>2</td><td>0</td><td>3,100,000</td></tr>
</table>
</body></html>
"""
    (EDGE_DIR / "edge_html_table.xls").write_bytes(html_xls.encode("utf-8"))

    # 15. edge_spreadsheetml.xls (Excel 2003 XML with ss:Index sparse cells)
    sml_xls = """<?xml version="1.0" encoding="UTF-8"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="ERP">
  <Table>
   <Row><Cell><Data ss:Type="String">BÁO CÁO DOANH SỐ BÁN HÀNG THEO NHÂN VIÊN</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">Từ ngày</Data></Cell><Cell><Data ss:Type="String">: 05/12/2026 00:00</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">Đến ngày</Data></Cell><Cell><Data ss:Type="String">: 05/12/2026 23:59</Data></Cell></Row>
   <Row>
    <Cell><Data ss:Type="String">STT</Data></Cell>
    <Cell><Data ss:Type="String">MÃ NHÂN VIÊN</Data></Cell>
    <Cell><Data ss:Type="String">HỌ TÊN NHÂN VIÊN</Data></Cell>
    <Cell ss:Index="6"><Data ss:Type="String">DOANH SỐ BÁN</Data></Cell>
   </Row>
   <Row>
    <Cell><Data ss:Type="Number">1</Data></Cell>
    <Cell><Data ss:Type="String">700101</Data></Cell>
    <Cell><Data ss:Type="String">Nguyễn Thu Trang</Data></Cell>
    <Cell ss:Index="6"><Data ss:Type="Number">4200000</Data></Cell>
   </Row>
   <Row>
    <Cell ss:Index="3"><Data ss:Type="String">Tổng cộng</Data></Cell>
    <Cell ss:Index="6"><Data ss:Type="Number">4200000</Data></Cell>
   </Row>
  </Table>
 </Worksheet>
</Workbook>
"""
    (EDGE_DIR / "edge_spreadsheetml.xls").write_bytes(sml_xls.encode("utf-8"))

    # 16. edge_xss_depositor_backup.json
    staff_meta = [
        {"name": s["name"], "erpCode": s["erpCode"], "bccs": s["bccs"]} for s in STAFF_ROSTER
    ] + [{"name": f"NV{i+1}", "erpCode": "", "bccs": ""} for i in range(5, 9)]

    day1_vals = {
        "erp": [5430000, 175650000, 256970000, 3970000, 17765000, 0, 0, 0, 0],
        "mb_qr_code": [3430000, 169040000, 235580000, 1970000, 0, 0, 0, 0, 0],
        "payoo": [0, 1610000, 1390000, 0, 0, 0, 0, 0, 0],
        "vnpay": [0, 0, 10000000, 0, 0, 0, 0, 0, 0],
        "dv098": [285000, 250000, 265000, 555000, 320000, 0, 0, 0, 0],
        "bank": [0, 10000000, 0, 0, 4110000, 0, 0, 0, 0],
        "ck_dv": [500000, 1190000, 0, 0, 890000, 0, 0, 0, 0],
    }
    day1_denoms = [
        [3, 1, 0, 1, 1, 1, 1, 0, 0],
        [28, 0, 0, 1, 0, 1, 0, 0, 0],
        [20, 1, 0, 1, 0, 1, 1, 0, 0],
        [5, 0, 0, 1, 0, 0, 1, 0, 0],
        [42, 1, 0, 2, 0, 0, 1, 0, 0],
        [0] * 9, [0] * 9, [0] * 9, [0] * 9,
    ]
    xss_backup = {
        "__hni23_snapshot": True,
        "version": "V12.0",
        "savedAt": 1796551200000,
        "customDepositors": [
            {
                "id": "dep1');window.__xssFired=1;//",
                "name": "NGUOI NOP XSS MOT",
                "fullNameVN": "NGƯỜI NỘP XSS MỘT",
                "signName": "Người Nộp XSS Một",
                "idNo": "001090000091",
                "issuedDate": "10/10/2024",
                "issuedBy": "Bộ Công An",
                "placeVN": "Cục trưởng Cục cảnh sát QLHC về TTXH",
                "phone": "0980000091",
                "address": "HNI23 282 MINH KHAI",
                "fullAddressVN": "HNI23 - HNI, 282 Minh khai, Tổ dân phố 20, P. Tương Mai, Hà Nội",
            },
            {
                "id": "dep_<img src=x onerror=window.__xssFired=1>",
                "name": "NGUOI NOP XSS HAI",
                "fullNameVN": "NGƯỜI NỘP <script>window.__xssFired=1</script>",
                "signName": "Người Nộp XSS Hai",
                "idNo": "001090000092",
                "issuedDate": "11/10/2024",
                "issuedBy": "Bộ Công An",
                "placeVN": "Cục trưởng Cục cảnh sát QLHC về TTXH",
                "phone": "0980000092",
                "address": "HNI23 282 MINH KHAI",
                "fullAddressVN": "HNI23 - HNI, 282 Minh khai, Tổ dân phố 20, P. Tương Mai, Hà Nội",
            },
            {
                "id": "custom_trang",
                "name": "NGUYEN THU TRANG",
                "fullNameVN": "NGUYỄN THU TRANG",
                "signName": "Nguyễn Thu Trang",
                "idNo": "001090000093",
                "issuedDate": "12/10/2024",
                "issuedBy": "Bộ Công An",
                "placeVN": "Cục trưởng Cục cảnh sát QLHC về TTXH",
                "phone": "0980000093",
                "address": "HNI23 282 MINH KHAI",
                "fullAddressVN": "HNI23 - HNI, 282 Minh khai, Tổ dân phố 20, P. Tương Mai, Hà Nội",
            },
        ],
        "db": {
            "2026-12": {
                "staff": staff_meta,
                "defaultSatSubmit": "Có",
                "depositorKey": "toan",
                "prevERP": 0,
                "prevDV": 0,
                "holidays": [],
                "mergeFrom": 1,
                "mergeTo": 1,
                "days": {
                    "1": {
                        "locked": False,
                        "isOff": False,
                        "satSubmit": "Có",
                        "note": "Ca ngày 01/12/2026 • <img src=x onerror=window.__xssFired=1>",
                        "vals": day1_vals,
                        "staffDenoms": day1_denoms,
                        "splitBM": [73, 1, 0, 1, 0, 1, 1, 0, 0],
                        "splitDV": [25, 2, 0, 5, 1, 2, 3, 0, 0],
                        "staffNotes": ["", "", "", "", "", "", "", "", ""],
                        "hd098": {
                            "fileName": "<script>window.__xssFired=1</script>.xlsx",
                            "period": "01/12/2026",
                            "total": 1675000,
                            "rows": [
                                {"code": "DS_DD", "name": "Khách hàng yêu cầu do mất, hỏng sim", "qty": 21, "price": 10000, "amt": 210000, "cat": "Làm dịch vụ tại CHTT"}
                            ],
                        },
                    }
                },
            }
        },
    }
    (EDGE_DIR / "edge_xss_depositor_backup.json").write_text(
        json.dumps(xss_backup, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def generate_golden_expected() -> None:
    golden = {
        "store": {
            "storeId": "HNI23",
            "erpStoreCode": "330135",
            "bccsUnitCode": "2200240005",
            "address": "HNI23 - HNI , P, 282 Minh khai, Tổ dân phố 20, Phường Tương Mai, Thành phố Hà Nội",
            "staff": STAFF_ROSTER,
            "depositorPresets": {
                "toan": {"fullNameVN": "LÊ NGỌC TOÁN", "signName": "Lê Ngọc Toán"},
                "thang": {"fullNameVN": "PHẠM VĂN THẮNG", "signName": "Phạm Văn Thắng"},
            },
            "mbAccounts": {
                "bm": {
                    "receiver": "CÔNG TY TNHH MTV TỔNG CÔNG TY TM VÀ XNK VIETTEL",
                    "account": "VACXNKVT2HNI23",
                    "bank": "NH TMCP Quân Đội CN Hoàng Quốc Việt",
                },
                "dv": {
                    "receiver": "TTKD THIET BI SO - CN CT TNHH MTV TCT TM VA XNK VIETTEL",
                    "account": "8151185191557",
                    "bank": "Ngân hàng TMCP Quân Đội CN Hoàng Quốc Việt",
                },
            },
        },
        "day1": {
            "date": "01/12/2026",
            "monthKey": "2026-12",
            "day": 1,
            "inputs": {
                "erp": [5430000, 175650000, 256970000, 3970000, 17765000, 0, 0, 0, 0],
                "mb_qr_code": [3430000, 169040000, 235580000, 1970000, 0, 0, 0, 0, 0],
                "payoo": [0, 1610000, 1390000, 0, 0, 0, 0, 0, 0],
                "vnpay": [0, 0, 10000000, 0, 0, 0, 0, 0, 0],
                "dv098": [285000, 250000, 265000, 555000, 320000, 0, 0, 0, 0],
                "bank": [0, 10000000, 0, 0, 4110000, 0, 0, 0, 0],
                "ck_dv": [500000, 1190000, 0, 0, 890000, 0, 0, 0, 0],
                "staffDenoms": [
                    [3, 1, 0, 1, 1, 1, 1, 0, 0],
                    [28, 0, 0, 1, 0, 1, 0, 0, 0],
                    [20, 1, 0, 1, 0, 1, 1, 0, 0],
                    [5, 0, 0, 1, 0, 0, 1, 0, 0],
                    [42, 1, 0, 2, 0, 0, 1, 0, 0],
                    [0] * 9, [0] * 9, [0] * 9, [0] * 9,
                ],
            },
            "reportSummaries": {
                "ckDvTotal": 3764000,
                "ckDvValidCount": 14,
                "ckDvExcludedTotal": 4789000,
                "ckDvExcludedRef": "TT26553551237204",
                "ckDvDebitTotal": 8000000,
                "ckDvE23Total": 8553000,
                "cardTotal": 423020000,
                "cardTxCount": 27,
                "cardByRule": {"mb_qr_code": 410020000, "payoo": 3000000, "vnpay": 10000000},
                "cardByStaff": {"0": 3430000, "1": 170650000, "2": 246970000, "3": 1970000, "4": 0},
                "bccsDv098": 1675000,
                "bccsBankPlus": 14110000,
                "bccsGrandTotal": 15785000,
                "erpProductTotal": 459785000,
                "erpProductItemCount": 21,
                "erpProductQtyOut": 4255051,
                "erpProductQtyRet": 3,
                "estimatedBmCash": 36765000,
            },
            "calcDay": {
                "bmCash": [2000000, 5000000, 10000000, 2000000, 17765000, 0, 0, 0, 0],
                "dvCash": [-215000, 9060000, 265000, 555000, 3540000, 0, 0, 0, 0],
                "staffChot": [1785000, 14060000, 10265000, 2555000, 21305000, 0, 0, 0, 0],
                "staffNop": [1785000, 14060000, 10265000, 2555000, 21305000, 0, 0, 0, 0],
                "staffDiff": [0] * 9,
                "tongBM": 36765000,
                "tongDV": 13205000,
                "tongChot": 49970000,
                "tongNopNV": 49970000,
                "tongDiffNV": 0,
                "totalDenoms": [98, 3, 0, 6, 1, 3, 4, 0, 0],
                "splitBM": [73, 1, 0, 1, 0, 1, 1, 0, 0],
                "splitDV": [25, 2, 0, 5, 1, 2, 3, 0, 0],
                "sumSplitBM": 36765000,
                "sumSplitDV": 13205000,
                "diffSplitBM": 0,
                "diffSplitDV": 0,
                "wordsBM_ngan": "Ba mươi sáu triệu bảy trăm sáu mươi lăm ngàn đồng chẵn",
                "wordsDV_ngan": "Mười ba triệu hai trăm linh năm ngàn đồng chẵn",
            },
            "hd098": {
                "fileName": "LAP_HD_098_01.12.2026.xlsx",
                "total": 1675000,
                "headers": [
                    "Tên Sản phẩm",
                    "Đơn vị tính",
                    "Số lượng",
                    "Đơn giá chưa VAT",
                    "Thành tiền chưa VAT",
                    "Thuế suất",
                    "Tiền thuế",
                    "Thành tiền có VAT",
                ],
                "rows": [
                    {"code": "DS_DD", "name": "Khách hàng yêu cầu do mất, hỏng sim", "qty": 21, "amt": 210000},
                    {"code": "GSCD_BCCS2", "name": "GSCD- Giữ sim chuyển đổi thuê bao TS sang TT", "qty": 1, "amt": 25000},
                    {"code": "HMXNK_TT", "name": "Hòa mạng gói cước trả trước cho Kênh XNK", "qty": 8, "amt": 600000},
                    {"code": "TNCM_TT", "name": "Phí hòa mạng", "qty": 2, "amt": 150000},
                    {"code": "YCCN_TT", "name": "Chuyển nhượng TB trả trước thu phí", "qty": 1, "amt": 25000},
                    {"code": "ESIM_TRASNA", "name": "ESIM_TRASNA", "qty": 11, "amt": 165000},
                    {"code": "SIMT_Multi_4G", "name": "Sim trắng multi 4G", "qty": 20, "amt": 500000},
                ],
            },
            "handoverXls": {
                "fileName": "So_Ban_Giao_CuoiNgay_HNI23_2026-12-01.xls",
                "worksheetName": "Ban_Giao_Ca",
                "totalBM": 36550000,
                "totalDV": 13420000,
                "totalCombined": 49970000,
                "blankHandwriteRows": 2,
            },
            "staffSlipXls_Phuong": {
                "fileNamePrefix": "Phieu_Chot_Tien_PHUONG_2026-12-01.xls",
                "worksheetName": "Phieu_NV",
                "totalNop": 21305000,
                "totalBills": 46,
                "words_nghin": "Hai mươi mốt triệu ba trăm linh năm nghìn đồng chẵn./.",
            },
            "monthXls": {
                "fileName": "Chot_Tien_HNI23_2026-12.xls",
                "sheetCount": 32,
                "firstSheet": "KIEM_TRA_NHANH",
            },
        },
        "image_png_merge": {
            "rangeLabel": "05/12-06/12/2026",
            "depositor": "PHẠM VĂN THẮNG",
            "mergeFrom": 5,
            "mergeTo": 6,
            "targetBM": 73940000,
            "targetDV": 53965482,
            "availDenoms": [204, 102, 42, 18, 13, 9, 6, 6, 14],
            "availTotal": 127906000,
            "splitBM": [147, 2, 0, 0, 2, 0, 0, 0, 0],
            "splitDV": [57, 100, 42, 18, 11, 9, 6, 6, 14],
            "sumSplitBM": 73940000,
            "sumSplitDV": 53966000,
            "wordsBM_ngan": "Bảy mươi ba triệu chín trăm bốn mươi ngàn đồng chẵn",
            "wordsDV_ngan": "Năm mươi ba triệu chín trăm sáu mươi sáu ngàn đồng chẵn",
        },
        "image_2_png_day6_phuong": {
            "date": "06/12/2026",
            "day": 6,
            "staffSlot": 4,
            "staffName": "Phương",
            "erp": 1739000,
            "mb_qr_code": 499000,
            "dv098": 14720000,
            "bmCash": 1240000,
            "dvCash": 14720000,
            "staffChot": 15960000,
            "staffDenoms": [31, 1, 1, 1, 4, 2, 2, 0, 0],
            "staffNop": 15960000,
            "staffDiff": 0,
            "confirmTime": "15:47",
            "rollingDebtExample": {
                "day5SatSubmit": "Không",
                "day5BM": 30000000,
                "day5DV": 5000000,
                "day6IsOff": True,
                "day6_n1_erp": 30000000,
                "day6_n1_dv": 5000000,
                "day6_totalDebtERP": 31240000,
                "day6_totalDebtDV": 19720000,
                "day7_n1_erp": 0,
                "day7_n1_dv": 0,
            },
        },
    }
    GOLDEN_DIR.mkdir(parents=True, exist_ok=True)
    (GOLDEN_DIR / "golden_expected.json").write_text(
        json.dumps(golden, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def write_readme_with_checksums() -> None:
    lines = [
        "# Chốt Tiền HNI23 — Test Fixtures Inventory",
        "",
        "Generated deterministically by `python3 tests/fixtures/generate_fixtures.py` using pure Python 3 stdlib (`zipfile`, `xml.sax.saxutils`, `json`).",
        "Original uploaded files under `/home/antigravity/upload/*.xlsx` and `image*.png` are untouched.",
        "",
        "## Synthetic vs Production Data Notes",
        "- Real staff identities & ERP codes verified from `/home/antigravity/upload/Báo_cáo_thanh_toán_thẻ.xlsx` & `BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx`: Toán (`700102`), Dũng (`700104`), Trang (`700101`), Đức Anh (`700103`).",
        "- **Synthetic field (`Phương`)**: Đinh Thanh Phương had 0 card transactions in the uploaded `Báo_cáo_thanh_toán_thẻ.xlsx`, so her BCCS2 identity is real (`2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương`), while her ERP code `849901` in `baseline_erp_per_staff_20261201.xlsx` is a synthetic non-colliding 6-digit test code.",
        "- **Synthetic PII**: All CCCD/phone/password values in depositor and JSON backup fixtures are non-PII synthetic test strings.",
        "",
        "## Generated Files & SHA-256 Checksums",
        "",
        "| Category | File | Size (bytes) | SHA-256 |",
        "|---|---|---:|---|",
    ]
    for cat, folder in [("baseline", BASELINE_DIR), ("edge", EDGE_DIR), ("golden", GOLDEN_DIR)]:
        for p in sorted(folder.iterdir()):
            if p.is_file():
                data = p.read_bytes()
                sha = hashlib.sha256(data).hexdigest()
                lines.append(f"| `{cat}` | `{cat}/{p.name}` | {len(data)} | `{sha}` |")
    lines.append("")
    (FIXTURES_DIR / "README.md").write_text("\n".join(lines), encoding="utf-8")


def main() -> None:
    generate_baseline_files()
    generate_edge_files()
    generate_golden_expected()
    write_readme_with_checksums()
    print("Generated fixtures successfully:")
    for folder in (BASELINE_DIR, EDGE_DIR, GOLDEN_DIR):
        files = sorted(p.name for p in folder.iterdir() if p.is_file())
        print(f"  {folder.name}/: {len(files)} files")


if __name__ == "__main__":
    main()
