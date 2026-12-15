# Chốt Tiền HNI23 — Test Fixtures Inventory

Generated deterministically by `python3 tests/fixtures/generate_fixtures.py` using pure Python 3 stdlib (`zipfile`, `xml.sax.saxutils`, `json`).
Original uploaded files under `/home/antigravity/upload/*.xlsx` and `image*.png` are untouched.

## Synthetic vs Production Data Notes
- Real staff identities & ERP codes verified from `/home/antigravity/upload/Báo_cáo_thanh_toán_thẻ.xlsx` & `BCCS2_REPORT_SALE_DOANHTHU_XNK_20261206_(1).xlsx`: Toán (`700102`), Dũng (`700104`), Trang (`700101`), Đức Anh (`700103`).
- **Synthetic field (`Phương`)**: Đinh Thanh Phương had 0 card transactions in the uploaded `Báo_cáo_thanh_toán_thẻ.xlsx`, so her BCCS2 identity is real (`2200240005 | PHUONGNV02_HNI_NVBH_DLXNK - Đinh Thanh Phương`), while her ERP code `849901` in `baseline_erp_per_staff_20261201.xlsx` is a synthetic non-colliding 6-digit test code.
- **Synthetic PII**: All CCCD/phone/password values in depositor and JSON backup fixtures are non-PII synthetic test strings.

## Generated Files & SHA-256 Checksums

| Category | File | Size (bytes) | SHA-256 |
|---|---|---:|---|
| `baseline` | `baseline/baseline_bccs2_20261201.xlsx` | 8190 | `6986ecfa0669e6316752ad6ecd239c859eb526d2d80e3ca7dc4f95242423e97c` |
| `baseline` | `baseline/baseline_card_20261201.xlsx` | 5153 | `fc3a20afdea4b352a90f21ec6fc27404fd9c05c80381f71975ce11ece9803051` |
| `baseline` | `baseline/baseline_ck_dv_20261201.xlsx` | 4523 | `ca74d3d71f12305b93d6e9783ba272a17390e4cf9a57933a01bed98709b57ef4` |
| `baseline` | `baseline/baseline_erp_per_staff_20261201.xlsx` | 3268 | `8b17e5000cd33f383f75e31a5ed703bb88e524f97658679222b06e24369156df` |
| `baseline` | `baseline/baseline_erp_product_summary_20261201.xlsx` | 4736 | `2bdc6a8843c4dd3248bb6b382457a5d709a881e3aef0b58e7ea293a6bb9a297e` |
| `edge` | `edge/edge_bccs2_edges.xlsx` | 3844 | `efda166de6ae71b1c97bc1016af470ea47319bae6050d66ce3565624aa5b8666` |
| `edge` | `edge/edge_card_long_store_split_dup.xlsx` | 3544 | `306de731d36e7654b446fc4f09e636dd01b4f4ec3d76e6b80ea76ece8e798f9b` |
| `edge` | `edge/edge_ck_dv_crm_dup_debits.xlsx` | 3374 | `8110dc36fd7c16a2b8966b658d1befd2b583b94e51874b30986bcc6bb6510c50` |
| `edge` | `edge/edge_corrupt_zip.xlsx` | 34 | `436d773779f7ba168628d5dc50d5b90d2ce477993ff0feb5bab4452a0a96cb14` |
| `edge` | `edge/edge_csv_utf16be.csv` | 526 | `37daff9a3052a6e7dda5c23cd337c5029cdd66d5f3835d174d1dc663c41372b1` |
| `edge` | `edge/edge_csv_utf16le.csv` | 578 | `7fe8475f82f1e7f2bd9d5322a2aa5f2692d52565ed4305bf58ed21e5a430a12d` |
| `edge` | `edge/edge_date_compact_20261205.xlsx` | 2812 | `79f4e4fe643f941165ba1e099543c10a0038a67534da75a27309eb4e2cbae2eb` |
| `edge` | `edge/edge_header_offset_gt25.xlsx` | 3094 | `990a11f402153be6912e7a3fd87ae1785e96dca797fb794e09c838aeb28d69d7` |
| `edge` | `edge/edge_html_table.xls` | 646 | `b95e763ab792d3eec206c94cb977bd64a55572da8abf188420d92bf6033bc5ee` |
| `edge` | `edge/edge_legacy_ole2.xls` | 512 | `a899fb4496afa7230c378d5be03cf3461990994993110fd2dad3257111081275` |
| `edge` | `edge/edge_multiday_range.xlsx` | 2792 | `3b6c03f0de4cc47d931b608091cb0f5a76260b3cad8337351c9bc88229649cfc` |
| `edge` | `edge/edge_multisheet_numeric_order.xlsx` | 2863 | `9ad415c8ddd9b6e4960d8c601341d9f9057a4ec3b2ded1376ad9937d57520717` |
| `edge` | `edge/edge_multisheet_workbook_order.xlsx` | 3204 | `261448a0f9cfb9f577a52068acd0988eee818f6f786d7c2397e82c73f2490e2c` |
| `edge` | `edge/edge_spreadsheetml.xls` | 1295 | `c8f0883f91941db11066b8b1c00bd8e0cf2be5a0a17271a0ab391ac72d80e6f4` |
| `edge` | `edge/edge_time_only_serials.xlsx` | 2848 | `67d9e05865fe7b30f66b4f7a4024c91ac504bebdcc90684943f6d88791b2f766` |
| `edge` | `edge/edge_xss_depositor_backup.json` | 7474 | `17b83f1d1cac444dd2fd8f3cdda5975ace87636e3697fbbfb7e364d16d5eb4fe` |
| `golden` | `golden/golden_expected.json` | 10743 | `151d9bbb4b7041601530a59817b44b1a65154c8159ee4408b98ac0ac831a1f80` |

## Báo cáo thật đã ẩn danh (`real_anon/`, V15.4)

Tạo bằng `python3 tests/fixtures/anonymize_real_reports.py bank|card <file gốc> <file ra>` từ báo cáo thật tháng 12/2026 (file gốc không đưa vào repo). Giữ nguyên cấu trúc file và số tiền giao dịch; đổi tên khách hàng, tên thu ngân ngoài danh sách, số TK đối ứng, mã bút toán / mã giao dịch, số dư đầu/cuối.

| File | Nội dung | Kết quả mong đợi |
|---|---|---|
| `real_anon/tk_ban_may/Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_12122026.xlsx` | Sao kê MB TK Bán máy 01–12/12 | 11 lần nộp quầy = 216.307.200 đ, 0 khoản CK DV |
| `real_anon/tk_dich_vu/Bao_cao_chi_tiet_so_du_tai_khoan_ngan_hang_cua_sieu_thi_12122026.xlsx` | Sao kê MB TK Dịch vụ 01–12/12 | 11 nộp quầy + 3 CRM = 421.680.000 đ; CK DV 165 khoản = 36.392.279 đ |
| `real_anon/Báo_cáo_thanh_toán_thẻ_01-12122026.xlsx` | Báo cáo thanh toán thẻ 01–12/12 | 172 giao dịch, 7 loại thẻ, 1.717.216.120 đ |
| `real_anon/BCCS2_REPORT_SALE_DOANHTHU_XNK_20261213.xlsx` | BCCS2 doanh thu ngày 12/12 (V16.2) | DV 098 1.100.000 đ (HĐ 098 5 dòng), BankPlus 59.176.491 đ, 6 NV |
| `real_anon/Tổng_hợp_-_Doanh_số_theo_nhân_viên_bán_12122026.xlsx` | Doanh số theo NV (ERP) ngày 12/12 (V16.2) | 5 NV, tổng 110.948.000 đ |
