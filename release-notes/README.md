# Ghi chú phát hành

Mỗi phiên bản một file `V<số>.md`, tạo cùng lúc với `python3 build.py --bump`. Dòng đầu phải là `## Điểm mới V<số>`.
CI lấy nội dung file này làm ghi chú bản phát hành trên GitHub, và báo lỗi khi PR nâng số mà thiếu file.

Bản có đổi cách dùng thì ghi thêm mục **Cách dùng** ở cuối file và sửa đúng phần liên quan trong `HUONG_DAN_SU_DUNG.md`.
Không cần thêm dòng vào bảng nhật ký cuối tài liệu đó nữa.
