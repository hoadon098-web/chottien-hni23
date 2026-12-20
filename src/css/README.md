# CSS của Chốt tiền HNI23 (từ V18.3)

CSS chia theo **vai trò**, không theo phiên bản. `build.py` (danh sách `CSS_FILES`) ghép lần lượt vào `index.html`;
thứ tự dưới đây cũng là thứ tự cascade (file sau thắng file trước khi cùng độ ưu tiên).

| Thứ tự | File | Chứa gì | Thêm CSS mới vào đây khi… |
|---|---|---|---|
| — | `fonts.css` | Font chữ (tách thành `hni-fonts.css`, Service Worker lưu lâu dài) | Đổi font (nhớ nâng tên cache font trong `sw.template.js`) |
| 1 | `base/01…08-*.css` | Bố cục, bảng 31 ngày, form, nút, toast, đăng nhập, in, menu | Thêm thành phần nền dùng chung |
| 2 | `theme.css` | Token `--ui-*` (màu, bo góc, bóng, chữ số) và giao diện chung | Đổi màu/khoảng cách toàn app — sửa token, đừng đè từng chỗ |
| 3 | `features.css` | Từng màn hình/tính năng: FAB, báo cáo, thẻ, hộp thoại | Thêm màn hình hoặc tính năng mới |
| 4 | `phone.css` | Tinh chỉnh riêng điện thoại (≤ 640px, vùng chạm, safe-area) | Sửa lỗi chỉ thấy trên điện thoại |
| 5 | `sync.css` | Nút & bảng xung đột đồng bộ, lịch sử sửa, trạng thái "chưa gửi" | Giao diện đồng bộ Cloud |
| 6 | `utilities.css` | (V22.4) Lớp `u-*` thay cho `style="..."` viết thẳng, độ ưu tiên như kiểu nội tuyến. **Phải nạp sau cùng** | Hạn chế thêm tay: ưu tiên lớp theo vai trò ở file 1–5; dùng lớp `u-*` có sẵn khi chỉ cần 1–2 khai báo |

## Quy tắc

- Màu, bo góc, bóng: dùng token `var(--ui-…)` trong `theme.css`. Token cũ `--v64-*`/`--v682-*` đã bỏ.
- Không viết `style="..."` cố định trong HTML/template JS (V22.4): dùng lớp. Chỉ để nội tuyến giá trị theo dữ liệu (`${...}`) và thuộc tính JS tự gán. Không viết selector dò chuỗi `[style*=...]` — gắn lớp cho phần tử.
- Không tạo file mới kiểu "vá theo phiên bản" (`07-v19-fix.css`). Sửa thẳng ở file đúng vai trò.
- Hạn chế `!important`: sửa selector gốc thay vì đè thêm. V18.4 còn 279 chỗ (từ 734), phần lớn là bản in (đè style viết thẳng
  trên thẻ), trạng thái rê chuột / chọn ô và các chỗ thật sự phải thắng một khai báo `!important` khác.
- `tools/lint/css-guard.mjs` (chạy trong CI) chặn: tên file có số phiên bản, token cũ, và số `!important` /
  nhóm selector lặp **tăng** so với mốc `tools/lint/css-baseline.json`. Sau khi dọn bớt, chạy
  `node tools/lint/css-guard.mjs --update` để hạ mốc.
