# Hướng Dẫn Sử Dụng Hệ Thống Chốt Tiền HNI23

> **Phiên bản áp dụng hiện tại:** `V30.5` — Siêu thị **Viettel Store HNI23 (282 Minh Khai, Hà Nội)**
>
> **Quy tắc tài liệu sống:** File `HUONG_DAN_SU_DUNG.md` nằm trực tiếp trong thư mục dự án là tài liệu hướng dẫn chuẩn cho **Nhân viên quầy**, **Quản lý cửa hàng** và **Admin**. Mỗi lần dự án cập nhật giao diện, nút bấm, phân quyền, phím tắt hoặc luồng thao tác mới, tài liệu này phải được cập nhật đồng bộ. Kiểm tra tự động báo lỗi khi số phiên bản ở đây khác số của app; thay đổi của từng bản nằm trong `release-notes/`.

---

## Sơ đồ quy trình chốt tiền hằng ngày

```mermaid
flowchart LR
  A["1. Đăng nhập Cloud & Xác nhận ca"] --> B["2. Nạp file báo cáo (ERP, Thẻ, BCCS2, CK DV)"]
  B --> C["3. NV kiểm 10 dòng mở, nhận CK DV / Thẻ / CCQ"]
  C --> D["4. NV đếm tiền mặt Mục II & ghi chú lệch"]
  D --> E["5. NV bấm Xác nhận chốt -> Tự nhắn Quản lý & In phiếu"]
  E --> F["6. Quản lý nhận tiền, đối soát & duyệt lệch"]
  F --> G["7. Chia mệnh giá MB, 🛡️ Kiểm tra sổ (Pre-Lock Guard) & Khóa ngày"]
```

---

## I. Phân biệt 3 nhóm tài khoản & Quy tắc bảo mật

### 1. Bảng phân quyền tài khoản

| Vai trò | Loại tài khoản | Quyền thao tác chính | Giới hạn & Bảo vệ |
|---|---|---|---|
| **Nhân viên quầy** (`staff`) | **🌐 Máy chung (mọi cột)** hoặc **📌 Cá nhân — STT 1..9** | Xem & nhập **đúng cột của mình** chỉ trong ngày **Hôm nay, trước 23:00 (giờ Việt Nam)** (khi chưa khóa sổ; từ 23:00 tự khóa sửa và Firebase Rules chặn ghi); nạp file Excel báo cáo; tích nhận `CK DV`, yêu cầu `Lên hộ` thẻ, tích `CCQ`; nhập **Mục II (Bảng kê mệnh giá)**; xác nhận chốt tiền (hệ thống tự gửi thông báo ca qua Telegram/Zalo cho nhóm Quản lý) & in phiếu bàn giao cá nhân. | Không thấy/sửa cột đồng nghiệp; không xem thẻ cấu hình Gateway & bí mật Telegram/Zalo (`notifySecrets`); không sửa tay dòng báo cáo (`ERP`, `Thẻ / QR`, `DV 098`, `CK DV`); tài khoản NV chưa được Admin gắn cột thì chưa nhập được số; các ngày khác (kể cả Hôm qua) và sau 23:00 chỉ xem; không xem Mục III–V, Kiểm tra 31N, Tổng tháng, Nộp gộp, Xóa tháng. |
| **Quản lý cửa hàng** (`manager`) | Tài khoản Quản lý | Toàn bộ chức năng nghiệp vụ: cài đặt Nhân sự & Đầu tháng; nạp/đối soát báo cáo; bật/tắt khóa `Dòng BC`; duyệt `Lên hộ`, `Trùng CK DV`, **`Số NV gửi sau khi khóa sổ`**; nhận tiền, sửa công nợ N-1/N-2; chia mệnh giá MB, Nộp gộp, In Biên bản bàn giao ca; dùng **`🛡️ Kiểm tra sổ` (Pre-Lock Guard)**, bật/tắt & gửi báo cáo **`✈ Gửi báo cáo`** Telegram/Zalo nhóm Quản lý; **Chuyển sang NV** hoặc **Xem thử NV**; Khóa/Mở ngày; Tìm kiếm `Ctrl + K`; Xuất Excel/JSON & Tạo tờ rơi. | Không tự cấp/thu quyền hay đặt lại mật khẩu tài khoản trong `#regionRolesCard`, không tải bộ 13 file Web PWA, không chạy **Xóa dữ liệu tháng** hoặc khôi phục **Sao lưu Cloud 7 ngày** (các thao tác này thuộc quyền Admin). |
| **Admin** (`region`) | Quản trị hệ thống | Có **toàn bộ quyền Quản lý** cộng thêm: gắn **⚡ Cloud Gateway Worker** để tạo tài khoản mới & **🔑 Đặt lại MK** trực tiếp không cần mở Firebase Console; phân quyền `Quản lý` / `Nhân viên`; cấp **Mã tạm**, xem **Nhật ký thao tác Cloud**, khôi phục **Sao lưu Cloud 7 ngày**, **Xóa dữ liệu tháng**, xuất file Cấu hình Cloud, xuất bộ 15 file Web PWA & copy Firebase Rules. | Tài khoản cấp cao nhất; quyền `region` chỉ gán trực tiếp trên Firebase Console. |

### 2. Quy tắc đăng nhập, lưu trữ IndexedDB & an toàn phiên làm việc

- **Lưu trữ cục bộ dung lượng lớn bằng IndexedDB:** Từ `V12.3`, toàn bộ số liệu tháng/ngày và bản gốc đồng bộ Cloud được lưu ưu tiên trong **`IndexedDB`** (`hni23_local_idb_v1`, thay cho giới hạn ~5MB của `localStorage`). Máy cũ nâng cấp từ `V12.2` trở về trước tự động chuyển toàn bộ dữ liệu sang `IndexedDB` ở lần mở đầu tiên; khi đăng xuất Cloud, cache cục bộ & IndexedDB được dọn sạch an toàn (kiểm tra trạng thái qua dòng **`💾 Bộ nhớ cục bộ: IndexedDB`** trong cửa sổ `☁️ Cloud`).
- **Máy dùng chung ở quầy:** Tích chọn ô **`🖥️ Máy dùng chung — tự đăng xuất khi đóng trình duyệt`** tại màn hình đăng nhập để trình duyệt không giữ phiên qua ngày hôm sau. Sau khi đăng nhập tài khoản Nhân viên máy chung, app yêu cầu nhập **Mã nhân viên ERP (6 số)**.
- **Chuyển ca an toàn trên máy chung:** Phiên tự kết thúc khi bấm **`🚪 Đổi NV`**, khi xác nhận chốt tiền rồi in phiếu hoặc bấm **`Hoàn tất, không in`**, hoặc **tự khóa sau 10 phút không thao tác**. Số liệu chưa kịp đồng bộ của người trước vẫn được hệ thống giữ lại để đẩy lên đúng cột, không bị mất khi người sau nhập mã.
- **Tài khoản cá nhân gắn cột (`📌 Cá nhân — STT 1..9`):** Sau khi bấm xác nhận chốt tiền và in xong **`🖨 In Phiếu Chốt Tiền`**, hệ thống sẽ **tự động đăng xuất tài khoản Cloud cá nhân** để tránh người khác dùng nhầm máy.
- **Quy tắc mật khẩu:** Mật khẩu Cloud đặt mới tối thiểu **8 ký tự**, mật khẩu mở file / mật khẩu nhân sự tối thiểu **6 ký tự** (hoặc bật chế độ tự đổi theo ngày `DDMM` theo giờ Việt Nam lúc 0h đối với mật khẩu mở file offline). Nhập sai liên tiếp **5 lần** sẽ bị tạm khóa **30 giây** (giữ nguyên bộ đếm ngay cả khi tải lại trang `F5`).

---

## II. Hướng dẫn dành cho NHÂN VIÊN QUẦY

> Bản 1 trang để in/dán tại quầy: [HUONG_DAN_NHAN_VIEN.md](HUONG_DAN_NHAN_VIEN.md).

Thực hiện tuần tự **6 bước** vào cuối ca làm việc:

### Bước 1: Đăng nhập & Xác nhận Mã nhân viên ERP
1. Mở ứng dụng trên web hoặc app đã cài. Nếu có sẵn **File Cấu Hình Cloud (`.json`)**, bấm hoặc kéo thả vào khung nạp nhanh; nếu không, nhập **Tên đăng nhập / Email** và **Mật khẩu**.
2. Khi hộp thoại **Xác nhận Mã nhân viên** hiện ra, nhập đúng **Mã nhân viên ERP (6 số)** của bạn rồi bấm **`✓ Xác nhận mã nhân viên`**.
3. Hệ thống tự chuyển về ngày **Hôm nay**. Bạn chỉ sửa được số liệu của ngày **Hôm nay, trước 23:00 (giờ Việt Nam)** (khi chưa bị Quản lý khóa sổ). Từ **23:00**, ngày hôm nay tự khóa sửa; **Hôm qua**, các ngày khác và ngày tương lai chỉ ở chế độ xem (nếu cần sửa sau giờ khóa hãy báo Quản lý).

### Bước 2: Lấy số liệu từ Báo cáo chung hoặc tự nạp file Excel
- **Nếu Quản lý hoặc đồng nghiệp cùng ca vừa nạp báo cáo (trong vòng 15 phút):** Hệ thống tự kéo số của bạn khi vừa xác nhận mã, hoặc hiện nút **`⬇ Lấy dữ liệu chốt của tôi`** ngay đầu trang — bấm vào để cập nhật cột của mình.
- **Nếu chưa có báo cáo mới (hoặc đã quá 15 phút):** Kéo thả file Excel (`.xlsx`, `.xls`, `.csv`) vào thanh nạp file của ngày (`ERP`, `Thẻ / QR`, `BCCS2`, `CK DV`) hoặc bấm chọn file nhiều loại cùng lúc.
  - Lưu ý: Nhân viên chỉ được **nạp file**, không dán bảng thô để sửa tay. File bạn nạp cũng tự chia sẻ thành **Báo cáo chung** cho đồng nghiệp cùng ca kéo số (chỉ chia sẻ dữ liệu báo cáo hợp lệ, không lộ số cá nhân của bạn).

### Bước 3: Kiểm tra & Nhập Mục I (`I. Bảng chốt tiền bán máy & dịch vụ`)
Trên bảng I, bạn chỉ thấy **duy nhất cột của mình**:
- **Các dòng tự động từ báo cáo (bị khóa gõ tay):** `ERP`, các dòng `Thẻ / QR` (`VNPAY`, `Payoo`, `MB QR Code`, `Trả góp thẻ`...), `DV 098`, `CK DV`. Nếu sai, hãy nạp lại file báo cáo chuẩn hoặc xử lý qua các hộp thoại đối soát dưới đây.
- **10 dòng luôn mở để bạn tự nhập tay (nếu phát sinh):**
  1. `Bank` (Chuyển khoản BankPlus / cá nhân nộp)
  2. `Cước` (Thu cước viễn thông)
  3. `Cước đóng trước`
  4. `Chuyển mạng giữ số`
  5. `Sim đã thanh toán` (trước là `SIM TT ONLINE`)
  6. `Giảm trừ tiền dịch vụ`
  7. `Thu khác dịch vụ`
  8. `Trả Góp Tài Chính`
  9. `Thu khác ERP`
  10. `Giảm trừ tiền ERP`
- **Cách nhập nhanh:** Có thể gõ công thức cộng/trừ/nhân/chia và viết tắt như `500k + 1.5tr - 250.000` hoặc `=2tr5*2` rồi bấm **`Enter`** (con trỏ tự nhảy xuống ô kế tiếp trong cột). Muốn hủy phép tính đang gõ dở, bấm **`Esc`**.
- **Xác nhận khoản `CK DV`:** Bấm huy hiệu `CK DV` trên bảng để mở danh sách giao dịch Ghi có ngân hàng, tìm giao dịch của mình và tích **`☑ Của tôi`**.
  - Nếu thấy báo có đồng nghiệp đã tích trước đó và bạn vẫn xác nhận nhận lại, hệ thống sẽ đánh dấu **`Trùng`** để Quản lý phân xử sau.
- **Xác nhận khoản `Thẻ` bị quẹt nhầm máy (`Lên hộ`):** Bấm nút chọn thẻ trên bảng để mở danh sách giao dịch thẻ trong ngày. Với giao dịch đứng tên đồng nghiệp nhưng bạn là người thu, gửi yêu cầu **`Lên hộ`**; khoản này tạm điều chỉnh để bạn đối chiếu ca, và sẽ thành chính thức khi **Quản lý duyệt**.
- **Tích `Chuyển chủ quyền không cấp SIM (CCQ)`:** Khi file `BCCS2` có dòng CCQ, mở bảng CCQ, tích **`Cộng?`** và chọn tên mình để cộng vào `DV 098`.

### Bước 4: Đếm tiền mặt & Ghi chú tại Mục II (`Bảng kê mệnh giá`)
1. Cuộn xuống **Mục II** (trên điện thoại từ `V18.2` Mục II nằm ngay đầu trang, trên Bảng I), nhập **số tờ** tương ứng từng mệnh giá từ `500.000 đ` đến `1.000 đ`. Hệ thống tự nhân thành tiền và tính tổng tiền mặt đã đếm. Từ `V25.0` ô số tờ nhận phép tính (VD `12+5`), gõ số lẻ như `1.5` thì báo và giữ số cũ.
2. Quan sát nhãn trạng thái ở góc trên bảng I hoặc ngay thẻ Mục II:
   - **`Khớp`**: chênh lệch `0 đ` (đã khớp hoàn toàn).
   - **`Thừa`** / **`Thiếu`**: kiểm tra lại số tờ vừa đếm, khoản `CK DV`, `Thẻ`, hoặc `Bank` / `Cước`.
3. Nếu còn chênh lệch thực tế, ghi lý do ở hộp thoại **✅ Xác nhận đã chốt tiền** (từ `V13.2` không còn ô ghi chú tự do dưới bảng mệnh giá; ghi chú cũ vẫn hiện để đọc). Lý do này tự gộp vào ghi chú trong ngày của Quản lý.

> Từ `V25.0`: báo cáo nạp **sau khi nhân viên đã chốt** mà có số khác thì nhân viên thấy dòng cam *Có số mới sau khi bạn chốt*, Quản lý thấy trong **Cần duyệt** và ở mục 6 của bảng kiểm tra trước khi khóa sổ.
>
> Từ `V25.1`: **Hoàn tác nạp báo cáo** chỉ trả lại phần báo cáo đó đã ghi, số nhập sau được giữ. Bấm *Giữ nguyên* khi báo cáo khác số trên bảng thì app hỏi *Lưu và nhắc lại* hay *Bỏ báo cáo này*. Bảng **Nhận tiền & khóa sổ** liệt kê việc còn sót và phải bấm hai lần mới khóa; việc còn sót vẫn nằm trong **Cần duyệt** sau khi khóa.
>
> Từ `V28.2`: tải báo cáo mới mà số khớp hết với bảng thì báo cáo mới thay báo cáo cũ ở **BC mới nhất**. Hộp đối soát ghi rõ đang so với file nào, in lúc mấy giờ.

### Bước 5: Bấm `✅ Xác nhận đã chốt tiền`
- Bấm nút nổi **`✅ Xác nhận đã chốt tiền`** ở dưới màn hình (trên điện thoại nút luôn ghi rõ chữ, chạm 1 lần là mở hộp xác nhận) (hoặc nút **`✅ Xác nhận chốt`** trên thanh trạng thái nhân viên).
- Sau khi xác nhận, cột của bạn được **tạm khóa** để tránh chạm tay sửa nhầm.
- Nếu phát hiện nhập nhầm (và Quản lý **chưa khóa sổ ngày**): bấm **`✏️ Mở sửa lại`** để chỉnh lại rồi bấm xác nhận lại.
- Nếu ngày đã bị Quản lý **khóa sổ** hoặc đã quá **23:00 giờ Việt Nam** (Cloud từ chối ghi), dữ liệu bạn xác nhận muộn nhưng chưa kịp đẩy lên sẽ được chuyển vào mục **`Số NV gửi sau khi khóa sổ`** để Quản lý kiểm tra và duyệt cộng vào sổ ngày.

### Bước 6: In phiếu cá nhân & Kết thúc phiên
1. Từ `V26.5`: xác nhận chốt xong là phiếu **tự mở ngay**, cả khi khớp tiền lẫn khi có chênh lệch. Phiếu này không có dấu X, `Esc` hay bấm ra ngoài cũng không đóng. **Chưa xác nhận chốt thì chưa in được phiếu**; số đổi sau khi chốt thì app mời xác nhận lại. Ngày đã khóa sổ hoặc hết hạn sửa vẫn in lại được bằng nút **`🖨 In phiếu`** trên thanh trạng thái.
2. Chọn đủ 2 mục bắt buộc có dấu `*`:
   - **`Ca làm việc`**: `☀️ Ca 1 (Sáng / Chiều)` hoặc `🌙 Ca 2 (Chiều / Tối)`.
   - **`Quản lý ca nhận tiền`**: chọn quản lý nhận tiền (hoặc chọn `Nhập tên quản lý khác...`).
   - Có thể kiểm tra/bổ sung **Ghi chú trên phiếu**.
3. Bấm **`🖨 In Phiếu Chốt Tiền`**, hoặc **`Hoàn tất, không in`** nếu máy không có máy in (hoặc **`Xuất Excel Phiếu NV (.xls)`** nếu cần gửi file).
4. **Kết thúc ca:**
   - Trên **máy chung**: sau khi chốt phải chọn ca và quản lý nhận, rồi in phiếu hoặc bấm **`Hoàn tất, không in`** (hoặc **`🚪 Đổi NV`**) để nhường máy cho đồng nghiệp kế tiếp.
   - Trên **tài khoản cá nhân**: in xong phiếu là hệ thống **tự động đăng xuất Cloud**.

---

## III. Hướng dẫn dành cho QUẢN LÝ CỬA HÀNG

### 1. Thiết lập đầu tháng (`🛠️ Tính năng ▾` → `Cài đặt tháng`)
1. Chọn đúng **Tháng / Năm** ở góc trên bên trái (hoặc bấm nút **`Lịch`** để xem nhanh 31 ngày, biết ngày nào đã khóa hay ngày lễ/cuối tuần).
2. Mở **`Nhân sự (ERP & BCCS2)`**: kiểm tra danh sách tối đa 9 nhân viên, nhập chính xác **Tên**, **Mã ERP (6 số)** (hỗ trợ nhiều mã ngăn cách dấu phẩy), và **User BCCS2**. (Nếu phần này có khóa bảo vệ, nhập Mật khẩu Nhân sự để mở khóa sửa).
3. Mở **`Cài đặt đầu tháng`**: cấu hình mặc định **nộp sáng Thứ 7**, cập nhật danh sách **ngày lễ** được nghỉ, và nhập **số tồn đầu tháng (ERP / DV)** chuyển từ cuối tháng trước sang.
4. Từ `V30.5`: máy Quản lý / Admin để mở qua đêm thì app **tự chuyển về hôm nay** và hỏi nhân sự đầu tháng, không cần tải lại trang. Nếu sau 0 giờ bạn còn làm nốt sổ hôm trước thì app chờ bạn nghỉ tay 3 phút mới chuyển.

### 2. Nạp gộp báo cáo thông minh & Lập Hóa đơn 098
- **Nạp gộp thông minh:** Bấm nút nạp nhiều file trên thanh công cụ ngày hoặc kéo thả cùng lúc 4–5 file báo cáo (`.xlsx`, `.xls`, `.csv`) vào màn hình ngày:
  1. **ERP bán hàng theo nhân viên** (`DOANH SỐ BÁN`)
  2. **Tổng hợp bán hàng theo sản phẩm** — tự động đối soát chéo tổng doanh thu cửa hàng với bảng ERP theo nhân viên (báo khớp `100%` hoặc chỉ rõ dòng lệch)
  3. **Báo cáo thanh toán thẻ** (phân loại đúng từng cột Thẻ / QR, nhận diện giao dịch hoàn âm `TIỀN CHI`, giữ chi tiết khi cùng mã FT)
  4. **Báo cáo BCCS2** (tính `DV 098`, `Sim đã thanh toán`, `Bank`, phát hiện các dòng **Chuyển chủ quyền không cấp SIM**; dòng chưa chọn người thì app nhắc tiếp, chỉ thôi nhắc khi Quản lý chọn `🚫 Bỏ qua, không nhắc nữa`)
  5. **Sao kê ngân hàng `CK DV`** (tự cộng cột `Ghi có`, tự động loại dòng Ghi nợ, dòng nộp quầy `TT...` và dòng nộp máy `CRM` kèm ghi chú)
- Hệ thống tự đọc **ngày báo cáo bên trong file** để cảnh báo nếu file khác ngày đang mở hoặc nếu file là báo cáo tổng hợp **nhiều ngày** (`Từ ngày ≠ Đến ngày`).
- **Xử lý nhân viên mới phát sinh:** Nếu file có nhân viên chưa nằm trong bảng Nhân sự tháng, modal **Phát sinh nhân viên mới** sẽ mở để bạn chọn: gán vào 1 cột trống chỉ **riêng ngày hôm nay** (không làm ảnh hưởng ngày khác) hoặc tích **`Lưu vào Nhân sự cả tháng`**.
- **Hóa đơn 098 (`Alt + H` hoặc modal Hóa đơn 098):** Tự động tạo từ dữ liệu BCCS2, gộp các mặt hàng trùng tên (trừ các nhóm dịch vụ anh em không thuộc HĐ 098) và xuất file **`LAP_HD_098_dd.mm.yyyy.xlsx`** chuẩn công thức để đẩy lên hệ thống xuất hóa đơn.
- **Đối chiếu tổng file BCCS2** *(V28.5)*: nạp xong app ghi `✓ Khớp dòng Tổng cộng của file`, hoặc báo số tiền nằm ngoài `DV 098`, `Bank` và chuyển chủ quyền (của ai, nhóm nào) để bạn kiểm tra. App không tự cộng khoản này cho ai.

### 3. Đối soát, phân xử tranh chấp & thao tác hộ nhân viên
- **Hộp thoại Đối soát Quản lý vs. Nhân viên (`#managerReconcileModal`):** Khi Quản lý nạp lại báo cáo mà cột nhân viên trên bảng đã có số khác, bảng đối soát sẽ hiển thị từng nhân viên lệch. Bạn có thể bấm **`☑ Chọn tất cả dòng lệch`** để ghi đè theo báo cáo, chọn từng dòng, hoặc bấm **`Chỉ xem đối soát (Không sửa gì)`**.
- **Công tắc `Dòng BC`:** Mặc định ở trạng thái **`Đã khóa`** để tránh gõ nhầm đè lên số liệu từ báo cáo ERP / Thẻ / DV 098. Khi thực sự cần chỉnh sửa tay (ví dụ điều chỉnh ngoại lệ có lý do), Quản lý gạt công tắc sang **`Mở sửa`**, sửa xong nhớ gạt khóa lại.
- **Báo cáo đẩy lên cuối cùng trong ngày (`📄 BC mới nhất`):** Ngay dưới khu vực upload ngày, Quản lý thấy trực tiếp các file **Bán hàng (`ERP`), `Thẻ`, `BCCS2`, `CK DV`** mới nhất đã đẩy lên trong ngày kèm tên người đẩy, giờ đẩy và số khoản chưa gán — bấm để xem hoặc áp dụng thẳng (không bị giới hạn 15 phút như màn Nhân viên).
- **Phân xử, gán & chuyển khoản Thẻ (`Lên hộ` & chưa vào bảng):** Bấm vào huy hiệu Thẻ trên bảng (hoặc nút **`👤 Gán thẻ NV`** / badge **`X khoản`** từng ô) để mở danh sách giao dịch thẻ trong ngày: gán nhanh **`＋ Nạp cho <NV>`** theo tên thu ngân gợi ý, **`📥 Nạp nhanh … khoản theo tên thu ngân`**, chọn **`＋ Gán NV…`** / **`⇄ Chuyển NV…`** để gán trực tiếp hoặc chuyển sang nhân viên khác, bấm **`✕ Gỡ`** để đưa về danh sách chưa gán, tick **`Chỉ hiện chưa vào bảng`**, hoặc **Duyệt / Từ chối** các yêu cầu `Lên hộ`. Kể cả khi file Thẻ nạp vào chưa khớp nhân sự nào, app vẫn tự lưu các khoản vào danh sách chờ để Quản lý gán dần.
- **Phân xử, gán & lọc khoản `CK DV`:** Bấm **`👤 Gán NV`** trên dòng `CK DV` (hoặc huy hiệu `CK DV` / badge **`X khoản`** ở từng ô nhân viên) để xem sao kê; bật **`Chỉ hiện khoản chưa gán / trùng`** để lọc nhanh giao dịch chưa ai nhận hoặc bị trùng, tìm theo cả **tên NV đã gán**; dùng **`＋ Gán NV…`** ở cuối mỗi dòng (hỗ trợ đủ cả 9 ô `NV1..NV9`) hoặc **`✕`** để chuyển/gỡ, và **`🚫 Bỏ khỏi DS`** với khoản không thuộc quầy.
- **Xóa ghi chú nhân viên:** Tại mục tổng hợp ghi chú nhân viên trong ca (hoặc trong hộp thoại nhận tiền), bấm **`✕ Xóa`** ngay cạnh ghi chú nếu muốn xóa sạch ghi chú cũ (đồng bộ xóa cả trên Cloud, không bị khôi phục ngược; có thể `Ctrl + Z` nếu bấm nhầm).
- **Phân biệt 2 chế độ chuyển giao diện nhân viên:**
  - **`Chuyển sang NV`** (trên thanh tiêu đề phải): làm việc thay mặt cho 1 nhân viên cụ thể — **mọi số liệu & xác nhận đều lưu thật và đồng bộ Cloud**. Xong việc bấm **`Về Quản lý`**.
  - **`Xem thử giao diện Nhân viên`** (`🛠️ Tính năng ▾` → `Bảo mật & quyền`): môi trường **Sandbox cách ly**, dùng để hướng dẫn hoặc chạy thử — **tự hủy khi thoát, tuyệt đối không lưu máy và không đẩy lên Cloud**.

### 4. Nhận tiền, Công nợ, Chia mệnh giá MB & Khóa ngày
- **Nhận tiền từng nhân viên & duyệt gửi muộn:** Theo dõi thanh thông báo/nút nổi nhận tiền để nắm ai đã bấm **`Xác nhận đã chốt tiền`**, số tiền thừa/thiếu và lý do của từng bạn. Nếu có huy hiệu **`Số NV gửi sau khi khóa sổ`**, mở ra để kiểm tra, duyệt nhận từng bạn hoặc dùng nút **`✓ Đã xử lý tất cả`**.
- **Mục III (`Bảng kê chốt tiền tổng`):** Tự động cộng tổng số tờ từng mệnh giá của cả quầy, đối chiếu tổng tiền mặt đếm được và tổng chênh lệch toàn cửa hàng.
- **Mục IV (`Công nợ cuối ngày, tiền nộp trong ngày & ghi chú`):**
  - Tự tính công nợ trong ngày (`ERP` và `DV 098`), cuốn chiếu `N-1` / `N-2` (tự động xử lý ngày Thứ 7 nộp/không nộp, Chủ nhật nghỉ, và ngày lễ theo cài đặt đầu tháng).
  - Bấm trực tiếp vào ô `N-1` / `N-2` để chỉnh tay (nếu đã chỉnh tay sẽ hiện nút **`↺`** để trả về tự động khi cần).
  - **Tiền nộp trong ngày ERP / 098** (từ V20.1): hôm nào đi nộp tiền 2 lần thì nhập số tiền đã nộp trước vào 2 ô này. App trừ số đó vào **Tổng công nợ** của ngày đó (dưới ô tổng hiện dòng *đã trừ nộp …*). Ngày nộp 1 lần thì để trống. Nếu hôm sau là ngày nghỉ (Thứ 7 không nộp, Chủ nhật, ngày lễ) thì ô `N-1` của ngày nghỉ cũng chỉ dồn phần chưa nộp. Từ V20.2, giấy nộp MB ở Mục V chỉ in **phần còn lại** (bằng Tổng công nợ đã trừ): app tự tách các tờ đã nộp trước ra khỏi tổng tờ rồi mới chia BM / DV, và ghi rõ đã tách bao nhiêu tờ mỗi loại ngay trên giấy nộp. Từ V30.4, dưới 2 ô này có bảng **Số tờ đã nộp**, điền sẵn theo **tiền Ca 1 đã đếm** (nhân viên ca sáng cần chọn đúng **Ca 1**). Khác thực tế thì sửa số tờ; bấm **↺ Lấy theo Ca 1** để bỏ số đã sửa. Tab Tổng tháng cộng cả lần nộp trước vào tiền nộp thực tế; Đối chiếu sao kê ngân hàng coi lần nộp trước là một khoản nộp riêng trong ngày.
- **Mục V (`Giấy nộp tiền Ngân hàng MB — Mẫu 1111`):**
  - Hệ thống tự chia tối ưu từng mệnh giá giữa 2 phiếu **Bán máy (ERP)** và **Dịch vụ (DV)**.
  - Có thể sửa tay số tờ từng phiếu, bấm **`⇄ Bù phần còn lại → DV`** để dồn nốt số tờ thừa sang phiếu Dịch vụ, hoặc **`Đặt lại mặc định`** để tính lại theo công thức tối ưu.
  - Chọn đúng **Người nộp tiền** (hoặc mở danh sách quản lý để thêm/sửa họ tên, số CCCD, ngày cấp, nơi cấp, địa chỉ), kiểm tra số tiền bằng chữ rồi bấm **`🖨 In giấy nộp tiền`**.
- **In Biên bản bàn giao ca:** Mở popup **`In biên bản bàn giao ca`**, chọn chế độ **`☀️ Ca 1 (15:00)`**, **`🌙 Ca 2 (22:00)`** hoặc **`Cuối ngày (Cả 2 ca)`**, phân bổ ca làm việc cho từng nhân viên, chọn Quản lý nhận và bấm **`In Biên Bản Bàn Giao Ca`** hoặc **`Xuất file Excel Biên bản (.xls)`**.
- **Nộp gộp tiền nhiều ngày:** Mở `🛠️ Tính năng ▾` → `Nộp gộp tiền nhiều ngày`, chọn khoảng `Từ ngày` → `Đến ngày` để cộng gộp tiền mặt nhiều ngày liên tiếp (ví dụ gom cuối tuần sang Thứ 2) và in Giấy nộp tiền MB cho cả cụm ngày đó.
- **Đối chiếu tiền nộp ngân hàng** *(V15.1)*: Mở `🛠️ Tính năng ▾` → **`🧾 Đối chiếu số liệu`** → **`🏦 Tiền nộp ngân hàng`**, bấm **`📂 Chọn file sao kê`** và chọn cùng lúc file *Báo cáo chi tiết số dư tài khoản ngân hàng của siêu thị* của **TK Bán máy** và **TK Dịch vụ** (chọn nhiều ngày một lần cũng được). Kiểm tra app nhận đúng tài khoản (đổi được; dòng **⚠️ Tự nhận** màu cam là app chưa chắc, tên file có chữ *Dịch vụ* / *Bán máy* giúp app nhận đúng) rồi bấm **`💾 Lưu & đối chiếu`**. Mỗi tháng lưu tối đa 400 khoản nộp; vượt mức app báo rõ số khoản không lưu.
  - App chỉ lấy tiền **nộp tại quầy (mã `TT…`)** và **nộp qua máy CRM**; tiền khách chuyển khoản vào TK Dịch vụ không tính.
  - Mỗi giấy nộp được so với tiền vào tài khoản ở ngày nộp kế tiếp (bỏ qua Chủ nhật, lễ, Thứ 7 không nộp): **✅ Khớp**, **✅ Khớp (nộp chung)** khi 1 lần nộp cho nhiều ngày, **✅ Khớp (có CRM)** khi tiền nộp quầy + CRM trong ngày bằng giấy nộp DV, **⚠️ Lệch số tiền**, **🚨 Chưa thấy tiền vào** (sao kê đã qua ngày nộp mà chưa có tiền), **⏳ Chờ sao kê**.
  - Lọc theo tài khoản, trạng thái (**Cần xem**) và khoảng ngày; bấm **`Mở`** để nhảy tới ngày đó. Phía dưới có danh sách **nộp CRM** theo ngày và **tiền vào chưa khớp giấy nộp nào**. Nạp lại file trùng không bị cộng 2 lần; nạp sai thì bấm `Ctrl + Z` hoặc **`🗑 Xóa sao kê đã nạp của tháng`**.
  - Mục V của mỗi ngày hiện dòng **🏦 Ngân hàng** cho biết giấy nộp BM / DV của ngày đó đã vào tài khoản chưa.
- **Đối chiếu báo cáo thanh toán thẻ** *(V15.2)*: Mở `🛠️ Tính năng ▾` → **`🧾 Đối chiếu số liệu`** → **`💳 Tổng hợp thanh toán thẻ`**, bấm **`📂 Chọn file báo cáo thẻ`** và chọn file *Báo cáo thanh toán thẻ* (xuất nhiều ngày hoặc cả tháng; chọn nhiều file một lúc cũng được, giao dịch trùng chỉ tính 1 lần).
  - Mỗi ngày trong khoảng của file được so với số thẻ đã nhập (12 nhóm thẻ, có tính khoản thẻ NV khác lên hộ đang chờ duyệt): **✅ Khớp**, **🔀 Tổng khớp, lệch người nhập**, **⚠️ Lệch số tiền**, **🚨 App chưa nhập thẻ**, **❓ Báo cáo không có thẻ**.
  - Mặc định **Xem: Theo trường hợp lệch**, mỗi chỗ lệch ghi rõ **ngày, nhân viên, loại thẻ, số báo cáo, số app, chênh**, chia nhóm: 🚨 Ngày chưa nhập số thẻ • 🚨 Nhân viên có thẻ trong báo cáo nhưng app chưa nhập • ⚠️ Nhập sai số tiền • ❓ App có nhưng báo cáo không có • 🔀 Tổng khớp nhưng ghi nhầm người • 👤 Thu ngân không có trong danh sách NV • 🧾 Giao dịch thiếu / thừa (mã phiếu, HĐ cà thẻ). Đổi sang **Theo từng ngày** để xem bảng từng ngày.
  - Ngày lệch hiện chi tiết: chênh theo **loại thẻ**, theo **nhân viên** (cột THU NGÂN), và nếu ngày đó đã nạp báo cáo thẻ trong ngày thì liệt kê **từng giao dịch có trong báo cáo mà app chưa có** (mã phiếu, HĐ cà thẻ, khách) và ngược lại.
  - Chỉ đọc để đối chiếu, không sửa số đã nhập; file giữ trong phiên làm việc (tải lại trang thì nạp lại file).
- **Khóa sổ ngày & Checklist kiểm tra tự động (`🛡️ Kiểm tra sổ` — Pre-Lock Guard):**
  - Trước khi khóa ngày, bấm **`🛡️ Kiểm tra sổ`** (hoặc bấm trực tiếp **`🔓 Khóa ngày`**): hệ thống tự quét **8 hạng mục** (`1. File ERP & BCCS2`, `2. Đối soát CK DV & Trùng`, `3. Yêu cầu Lên hộ Thẻ`, `4. BCCS2 Chuyển chủ quyền CCQ`, `5. Số NV gửi sau khi khóa sổ`, `6. Trạng thái XN chốt tiền NV`, `7. Chênh lệch tiền mặt chưa duyệt`, `8. Chia mệnh giá MB Mẫu 1111`). Mục 8 báo màu theo số tiền chênh lệch: tới 10.000đ xanh, trên 10.000đ vàng, từ 100.000đ đỏ.
  - Nếu ngày **trống hoàn toàn** (`0 đ` phát sinh), hệ thống **khóa ngay trong 1 lần bấm**. Nếu còn mục cần xử lý, cửa sổ **`Checklist kiểm tra trước khi khóa sổ`** cung cấp nút xử lý nhanh ngay trong hộp thoại (duyệt từng nhân viên **`✓ Duyệt <Tên> (...)`**, **`✓ Duyệt lệch tất cả`**, **`✓ Duyệt Lên hộ`**, **`🧾 Gỡ dòng trùng`**, **`✓ XN thay`**, **`⚡ Chia lại tối ưu`**, **`📥 Bảng Nhận tiền & Duyệt`**), hoặc bấm **`🔓 Mở khóa để duyệt ngay`** nếu ngày đó đã lỡ khóa từ trước; đồng thời ngay trên thẻ từng nhân viên ở **Mục II (Bảng kê mệnh giá)** cũng có nút **`✓ Duyệt lệch`** trực tiếp.
  - Bảng kiểm tra còn nhắc khi **ngày trước chưa khóa sổ** mà ngày đang khóa (Chủ nhật, lễ) cộng công nợ của ngày đó: nên khóa ngày trước rồi mới khóa ngày này *(V27.5)*.
- **Nút `⏳ Chờ khóa`** *(V27.0)*: bấm khóa khi máy còn số chưa gửi hoặc đang mất mạng thì app chưa khóa ngay. Cloud nhận đủ số, app mới khóa sổ và gửi báo cáo cuối ngày. Bấm nút lần nữa để bỏ chờ. Áp dụng cho khóa tay, Nhận tiền, khóa hàng loạt và tự khóa sau 23:00.
- **Đối soát sau khi đã khóa sổ (nút `Đối soát`)** *(V28.2, chỉ Quản lý và Admin)*: ngày đã khóa thì nút này hiện ở chỗ nút `✈ Gửi báo cáo`. Sáng hôm sau mở ngày hôm qua, bấm **`Đối soát`** và chọn các file báo cáo mới tải.
  - **Khớp hết:** app chỉ báo kết quả, không hỏi gì.
  - **Có lệch:** app hiện chi tiết từng nhân viên. Tích cột cần sửa rồi bấm **`Lấy số mới`**, app ghi số mới và tự khóa sổ lại; hoặc bấm **`Bỏ qua, giữ số đã chốt`**.
  - Lấy số mới xong nhớ xem lại giấy nộp của ngày đó và in lại nếu số thay đổi.
  - Ngày khóa đã quá 3 ngày thì chỉ Admin đối soát được.
- **Khoản thẻ lên hộ đã duyệt** *(V28.3)*: Quản lý đã duyệt hoặc gán khoản thẻ của A sang B thì khi nạp lại báo cáo thẻ, bấm **`Đối soát`** hay xem **`Tổng hợp thanh toán thẻ`**, app tính khoản đó cho B và không báo lệch. Khung xanh ghi ai lên, ai nhận để kiểm tra. Khoản chưa duyệt vẫn tính cho người đứng tên trong báo cáo.
- **Hoàn tác khi nhiều máy cùng nhập** *(V28.4)*: nút **`Hoàn tác`** chỉ trả lại phần máy này đã sửa. Báo cáo, số liệu và khoản thẻ mà máy khác vừa nạp hoặc vừa chuyển vẫn giữ nguyên.
- **Sửa Thứ 7 khi Chủ nhật đã khóa sổ** *(V27.5, V28.0)*: công nợ Chủ nhật (và ngày lễ) lấy số của ngày liền trước, nên sửa Thứ 7 là đổi công nợ Chủ nhật.
  - Thứ 7 **đã khóa**: bấm mở khóa Thứ 7 thì app hỏi rồi mở luôn cả Chủ nhật.
  - Thứ 7 **đang mở**: sửa số xong, app hiện công nợ Chủ nhật cũ và mới, rồi hỏi **`Mở khóa Ngày …`** hay **`Để sau`**. Sửa nhầm thì chọn **`Để sau`** rồi bấm **`Hoàn tác`**.
  - Sửa xong nhớ khóa lại từng ngày, Thứ 7 trước, và **in lại giấy nộp Chủ nhật**.
- **Giấy nộp ngày 01 đầu tháng** *(V27.5)*: khi ngày 01 là ngày nghỉ và còn công nợ cuối tháng trước, app gộp cả tờ tiền của các ngày đó và ghi rõ ngày trên giấy nộp.
- **Một bên công nợ bị âm** *(V27.4)*: ví dụ chuyển khoản dịch vụ nhiều hơn tiền mặt dịch vụ, app trừ số âm vào phiếu nộp bên kia và ghi dòng giải thích trên phiếu. Công nợ ở Mục IV giữ nguyên từng bên.
- **Đổi cài đặt đầu tháng khi đã có ngày khóa sổ** *(V27.3)*: nếu làm đổi công nợ của ngày đã khóa, app liệt kê các ngày đó và hỏi trước khi đổi.
- **Thông báo tự động nhóm Quản lý (Telegram / Zalo):**
  - **Thông báo chốt ca tức thì:** Ngay khi nhân viên bấm **`✅ Xác nhận đã chốt tiền`**, nhóm Quản lý nhận ngay tin nhắn gồm **tên NV, giờ chốt, số phải nộp, tiền thực đếm, chênh lệch kèm lý do lệch và ghi chú nhân viên**.
  - **Tổng kết cuối ngày (`✈ Gửi báo cáo`):** Hệ thống tự động gửi bản tổng kết cuối ngày + toàn bộ ghi chú & lý do lệch của từng nhân viên ngay khi Quản lý **Khóa sổ ngày** (hoặc gửi thủ công qua nút **`✈ Gửi báo cáo`** ở thanh công cụ ngày; ngày đã khóa thì gửi lại từ **`In & Báo cáo ▾`** → **`Gửi lại báo cáo cuối ngày`**, hoặc chạy tự động theo **giờ chốt VN** qua Worker Cron kể cả khi không ai mở máy).
  - **Tóm tắt lỗi trên các máy (`🐞`, V21.2, tùy chọn):** Bật ô **🐞 Tóm tắt lỗi trên các máy mỗi sáng 08:00** trong **⚡ Cloud Gateway & Thông báo tự động**. Mỗi sáng Worker gửi 1 tin gộp các lỗi chương trình 24 giờ qua (tối đa 8 loại, kèm số lần, máy và phiên bản; tên tài khoản chỉ hiện 3 ký tự đầu). Không có lỗi thì không gửi. Xem đủ chi tiết ở nút **🐞 Lỗi trên các máy**.

### 5. Tra cứu, Kiểm tra 31 ngày, Sao lưu & Dọn dữ liệu
- **Tìm kiếm giao dịch 31 ngày (`Ctrl + K`):** Tìm theo số tiền (gõ tắt `500k`, `1.5tr`, hoặc tích `Đúng số tiền`), mã bút toán (`FT...`, `TT...`), tên nhân viên, loại thẻ hoặc ghi chú; bấm vào kết quả để nhảy thẳng tới ngày đó và dùng nút **`Trở về`** (`#btnHdrBack`) trên thanh tiêu đề để quay lại.
- **`Tổng tháng`** & **`Kiểm tra 31 ngày`:** Xem tổng hợp doanh số/thẻ toàn tháng và rà soát nhanh 31 ngày xem ngày nào còn lệch tiền mặt, chưa đối soát `CK DV` hoặc chưa chia khớp mệnh giá.
- **Xuất báo cáo & Sao lưu định kỳ:**
  - **`Xuất Excel (.xls)`**: xuất file 32 sheet (1 sheet Tổng tháng + 31 sheet từng ngày).
  - **`Sao lưu dự phòng (.json)` (`Ctrl + S`)**: tải bản sao lưu toàn bộ dữ liệu các tháng và cấu hình bảo mật (khôi phục qua **`Khôi phục dữ liệu (.json)`** bằng kéo thả). *Từ V15.3: khi đang bật Cloud, chỉ tài khoản **Admin** được khôi phục, vì khôi phục sẽ ghi đè số liệu (kể cả ngày đã khóa sổ) trên mọi máy.*
  - **`Sao lưu theo tháng (.json)`** & **`🧹 Nén tháng cũ`**: tải sao lưu riêng từng tháng, xem dung lượng Cloud đã dùng, và nén các tháng cũ hơn 3 tháng (chỉ stripping dữ liệu báo cáo thô nặng, vẫn giữ nguyên số liệu bảng I, bảng kê mệnh giá và trạng thái khóa ngày).
  - **`Sao lưu xung đột Cloud`**: nếu có bản nhập cục bộ từng bị Cloud từ chối do ngày bị khóa/xóa ở máy khác, có thể tải lại từ mục này.
- **Báo cáo trên Google Drive** *(V26.0)*: khi Admin đã kết nối, mọi việc chạy trên máy chủ, không cần máy nào đang mở. Mỗi ngày có 1 thư mục, ví dụ `Chot tien HNI23 / 2026-12 / 2026-12-25`:
  - Từ **23:15**: báo cáo cuối ngày file **Excel**. Sáng hôm sau số ngày hôm trước còn sửa thì file được cập nhật lại.
  - Từ **05:00**: file dữ liệu `.json` của tháng (nạp lại bằng **Khôi phục dữ liệu (.json)**) và bản sao lưu toàn bộ `.zip`.
  - **23:00 ngày cuối tháng** *(V27.1)*: thêm 1 file `.json` của cả tháng trong thư mục `Sao luu thang`.
  - **Dải nhắc khi sửa ngày cũ** *(V26.3)*: sửa số của ngày đã có báo cáo trên Drive thì app hỏi 1 lần **`Cập nhật lên Drive`** hay **`Để sau`**. Quản lý và Admin đều bấm được.
- **Dọn & Xóa dữ liệu:**
  - **`Gỡ trùng lặp & dọn sạch dữ liệu tháng`**: dọn các bản ghi thừa (ngày lễ trùng, nhật ký trùng, khoản thẻ trùng ID...).
  - **`Xóa dữ liệu 1 ngày / 1 nhân viên`**: xóa trắng 1 ngày hoặc xóa riêng số liệu 1 nhân viên (theo ngày hoặc cả tháng các ngày chưa khóa), hỗ trợ hoàn tác bằng **`Ctrl + Z`**.
- **Theo dõi tài khoản & thiết bị đang đăng nhập (real-time):**
  - Ngay trên thanh tiêu đề góc phải, nút **`☁️ Cloud`** hiển thị số lượng đang online (`🟢 X online`).
  - Bấm **`☁️ Cloud`** để xem nhanh khung **Đang đăng nhập Cloud** (hiển thị ngay danh sách từng tài khoản & thiết bị đang mở), hoặc bấm **`🟢 Đang đăng nhập (X)`** / vào **`🛠️ Tính năng ▾` → `Bảo mật & quyền` → `Tài khoản đang đăng nhập`** để mở bảng chi tiết gồm: vai trò (`Admin` / `Quản lý` / `Nhân viên`), nhân viên đang mở ca trên máy dùng chung (`Đang mở ca: ... (STT ...)` hoặc `Chưa nhập Mã NV ERP`), màn hình/ngày đang xem, trạng thái đồng bộ (`Đã đồng bộ` / `Chờ đồng bộ`), tên thiết bị (`iPhone`, `iPad`, `Android`, `Máy tính Windows`, `Máy Mac`) và danh sách máy đã đăng xuất/mất kết nối gần đây (có nút **`🧹 Dọn máy đã thoát`**).
- **Tạo tờ rơi SP trọng điểm (`🛠️ Tính năng ▾` → `Tạo tờ rơi SP trọng điểm`):** Công cụ nhúng riêng cho phép thả PDF định giá để tự động cập nhật giá & khuyến mại, chỉnh mẫu Tiêu đề/Dòng quảng cáo/Lời chào và xuất Excel hoặc in.

---

## IV. Hướng dẫn dành riêng cho ADMIN (`region`)

Mở **`☁️ Cloud`** → tab **`Cấu hình & Phân quyền`** (Quản lý phải nhập Mật khẩu Nhân sự khi vào cấu hình, Admin mở thẳng):
1. **Cài đặt `⚡ Cloud Gateway & Thông báo tự động` (`#gatewayNotifyCard`):**
   - Dán URL **Cloudflare Worker** đã deploy (`https://hni23-gateway.<subdomain>.workers.dev` — xem cách cài qua trình duyệt không cần dòng lệnh tại `worker/README.md`) rồi bấm **`🔍 Kiểm tra Gateway`** để xác nhận Service Account & các kênh đã sẵn sàng.
   - Bật/tắt các công tắc thông báo chốt ca NV, tổng kết khi khóa sổ, hoặc **Worker Cron cuối ngày theo giờ Việt Nam (`UTC+7`, mặc định `22:30`)** để tự tổng kết kể cả khi tắt hết máy tính.
   - Nhập cấu hình kênh **Telegram Bot / Chat ID nhóm** và/hoặc **Zalo OA / Bot / Webhook relay**, bấm **`💾 Lưu cấu hình Gateway & Thông báo`** rồi thử ngay với **`📨 Gửi tin thử`**. *(Admin dùng trong tab Cấu hình & Phân quyền; nhân viên quầy bị ẩn và Rules Cloud chặn đọc `notifySecrets`.)*
2. **Tạo tài khoản & đặt lại mật khẩu trực tiếp không cần mở Console Firebase:**
   - Nhập **Tên đăng nhập** (ví dụ `nv.lan`), **Mật khẩu (≥ 8 ký tự)**, **Họ tên**, chọn quyền (`👤 Nhân viên` / `👑 Quản lý`), loại TK NV (`🌐 Máy chung` hoặc `📌 Cá nhân — STT 1..9`), tích/bỏ **`Bắt buộc đổi mật khẩu ở lần đăng nhập đầu`** rồi bấm **`🆕 Tạo & cấp quyền`**. Nếu đã gắn **Cloud Gateway**, hệ thống tạo tài khoản trực tiếp ngay cả khi Firebase Console đang tắt self sign-up (`Enable create (sign-up)` = OFF).
   - Khi nhân sự quên mật khẩu: ngay tại danh sách tài khoản (`#regionRolesList`), bấm **`🔑 Đặt lại MK`** để nhập hoặc bấm **`🎲 Tạo ngẫu nhiên`** đặt mật khẩu mới cho đúng UID đó (không làm mất quyền, tự đăng xuất phiên cũ và có tùy chọn bắt buộc đổi MK khi đăng nhập lại). Nếu chưa triển khai Worker Gateway, Admin vẫn có thể bấm **`🎲 Mã tạm`** cho tài khoản tên đăng nhập.
3. **Quản lý quyền & theo dõi online:** Admin theo dõi nhãn **`🟢 Đang online`** và dòng **`🕒 Đăng nhập lần cuối`** (từ V20.1) dưới tên từng tài khoản, đổi cột gắn cố định, bấm **`⎋ Đăng xuất mọi máy`** (hoặc **`⎋ Đăng xuất từ xa`**; từ V15.3 Firebase cũng chặn ngay phiên cũ, kể cả khi app bị chỉnh sửa), hoặc bấm **`Thu quyền`** để chặn truy cập ngay lập tức.
   - Từ `V25.2`: máy của tài khoản đó còn số chưa gửi thì app nhắc trước khi tạm khóa / đăng xuất / cấp mã tạm. Số nhân viên nhập mà chưa gửi được giữ trên máy đó 14 ngày; đăng nhập lại đúng tài khoản thì app hỏi *Đưa lại vào bảng*. Đổi quyền không tự mở khóa tài khoản đang tạm khóa.
4. **Tự lưu lên Google Drive** *(V26.0)*: mục **Tự lưu lên Google Drive** trong tab **`Cấu hình & Phân quyền`**.
   - Lần đầu cần cài mã ứng dụng Google cho Gateway (xem `worker/README.md`), rồi bấm **`Kết nối Google Drive`** và chọn tài khoản Google sẽ chứa file.
   - App chỉ thấy các file do chính nó tạo trên Drive. Dòng trạng thái ghi lần lưu gần nhất hoặc lỗi nếu có; tới 08:00 vẫn lỗi thì có tin nhắn Telegram / Zalo.
   - **`Lưu ngay lên Drive`**: tạo báo cáo hôm nay, bản sao lưu mới nhất và file các tháng cũ còn thiếu. Ngắt kết nối thì app ngừng lưu, các file đã có trên Drive vẫn còn.
5. **Giám sát, Khôi phục & Pipeline CI/CD:**
   - **`📜 Nhật ký thao tác`**, **`🗂 Sao lưu Cloud 7 ngày`**, **`Xóa dữ liệu tháng`**.
   - Từ `V25.3`: nhật ký thao tác giữ 12 tháng, dòng cũ hơn tự xóa lúc 04:00 sáng. **`Thu quyền`** xóa luôn tên tra cứu đăng nhập; muốn dùng lại tài khoản thì cấp quyền lại theo UID, không đăng nhập được bằng tên cũ thì bấm **`🎲 Mã tạm`**.
   - **`Tải bộ file đưa lên Web (web + app)`** & **`📋 Copy Rules Firebase`** (bao gồm các nhánh mới `notifySecrets`, `notifyQueue`, `notifySent`).
   - **Tự động Build + Test + Deploy:** Kỹ thuật viên/Admin có thể chạy `python3 scripts/pipeline.py --e2e-smoke --package` tại local hoặc dùng GitHub Actions (`.github/workflows/ci-deploy.yml`) để tự kiểm tra Unit Test + Playwright E2E, đóng gói và deploy lên Cloudflare Workers Assets / Cloudflare Worker / Netlify.

---

## V. Bảng tra cứu nhanh Phím tắt & Cú pháp tính nhanh

| Phím tắt / Thao tác | Tác dụng | Ghi chú |
|---|---|---|
| `Ctrl + S` | **Quản lý:** Tải file sao lưu toàn bộ `.json`<br>**Nhân viên:** Lưu & đẩy ngay lên Cloud | Ở chế độ **Xem thử NV**, chỉ báo nhắc không lưu thật |
| `Ctrl + K` | Mở **Tìm kiếm giao dịch 31 ngày** | Hỗ trợ gõ tắt `500k`, `1.5tr`, tìm đa từ |
| `Ctrl + Z` | **Hoàn tác (Undo)** thao tác gần nhất | Phía Nhân viên chỉ hoàn tác đúng cột của mình |
| `Ctrl + Y` hoặc `Ctrl + Shift + Z` | **Làm lại (Redo)** thao tác vừa hoàn tác | Không ảnh hưởng khi đang gõ dở trong ô text |
| `Alt + ←` / `Alt + →` | Chuyển lùi / tiến **1 ngày** trong tháng | Hoạt động khi đang đứng ở màn hình ngày |
| `Alt + T` | Nhảy nhanh về ngày **Hôm nay** | — |
| `Alt + H` | Tải nhanh file Excel **Hóa đơn 098** của ngày đang mở | Hoạt động ở màn hình ngày của siêu thị hỗ trợ HĐ 098 |
| `Enter` (trong ô số bảng I / Mục II) | Tính & lưu giá trị, nhảy xuống **ô tiếp theo cùng cột** | Hỗ trợ công thức: `500k + 1.5tr - 250.000`, `=2tr5*2` |
| `Esc` | Đóng hộp thoại / menu đang mở (hoặc hủy công thức đang gõ dở) | — |

---

## VI. Xử lý tình huống thường gặp (FAQ)

1. **Nhân viên mới đăng nhập nhưng chưa thấy số liệu của mình đâu?**
   - Kiểm tra xem đã nhập đúng **Mã nhân viên ERP (6 số)** chưa; nhìn xem phía trên bảng có nút lấy số từ **Báo cáo chung** không; hoặc kiểm tra xem Quản lý/Admin đã điền đúng **Mã ERP / User BCCS2** của nhân viên đó trong **Cài đặt tháng → Nhân sự** chưa.
2. **Đang dùng chung 1 máy tính ở quầy, làm sao để không bị đẩy nhầm số cho người khác?**
   - Tuyệt đối không đăng nhập bằng tài khoản cá nhân của người khác. Luôn dùng tài khoản **`🌐 Máy chung`**, tick **`🖥️ Máy dùng chung — tự đăng xuất khi đóng trình duyệt`**, và luôn bấm **`🚪 Đổi NV`** (hoặc xác nhận chốt xong kết thúc phiên) trước khi rời quầy.
3. **Báo cáo BCCS2 hoặc Thẻ vừa nạp bị lệch với tay nhân viên, hay có 2 nhân viên nhận trùng 1 khoản CK DV?**
   - Nhân viên tuyệt đối không cố sửa tay vượt dòng báo cáo. Báo Quản lý mở bảng **Đối soát**, kiểm tra mục **`Trùng CK DV`** hoặc danh sách **Lên hộ Thẻ** để Quản lý quyết định bấm chọn người đúng và khóa sổ.
4. **Chủ nhật siêu thị không nộp tiền hoặc Thứ 7 chọn "Không nộp" thì công nợ Thứ 2 tính thế nào?**
   - Hệ thống tự động cuốn chiếu công nợ qua ngày Thứ 7 (khi chọn `Không nộp`), Chủ nhật (ngày nghỉ) và các ngày lễ đã khai báo trong **Cài đặt đầu tháng** sang cột `N-1` / `N-2` của ngày làm việc tiếp theo. Không cần cộng tay.
5. **Mất mạng giữa ca khi đang nhập số liệu hoặc dữ liệu quá lớn (>5MB) thì có mất số không?**
   - Không mất. Mọi thay đổi được lưu vào **`IndexedDB`** trên thiết bị (dung lượng lớn hơn nhiều so với `localStorage`) và tự động gộp 3 chiều theo từng ô lên Cloud khi có mạng trở lại.
6. **Vì sao bấm `Khóa ngày` lại hiện cửa sổ `Checklist kiểm tra trước khi khóa sổ`?**
   - Ngày đang có số liệu chưa hoàn tất đối soát (VD: còn chênh lệch tiền mặt chưa duyệt, còn yêu cầu `Lên hộ` thẻ chờ duyệt, dòng `Trùng CK DV`, chưa chia khớp mệnh giá MB Mẫu 1111...). Hãy bấm nút xử lý nhanh ngay trên hộp thoại để dọn sạch trước khi khóa, hoặc tích xác nhận **`Vẫn khóa sổ`** nếu đã chủ động kiểm tra xong.

7. **Nhân viên nghỉ, người mới vào làm thay cùng STT giữa tháng thì sửa thế nào?** *(V14.2)*
   - Vào **Nhân sự**, sửa tên ở STT đó thành tên người mới. App hỏi: bấm **`Người mới vào thay`** rồi nhập **ngày người mới bắt đầu**. Các ngày trước vẫn ghi tên (và mã ERP / User BCCS2) của người cũ trên bảng, phiếu in, Excel, tra cứu và báo cáo Telegram; nạp lại báo cáo ngày cũ vẫn vào đúng cột. Sau đó nhập **Mã NV ERP / User BCCS2 của người mới** ở cùng dòng. Nếu dùng Cloud, Admin gán tài khoản cho người mới và khóa tài khoản người cũ.
   - Nếu chỉ sửa lại cách viết tên của chính người đó, bấm **`Chỉ sửa tên`**.
   - Hoặc bấm nút **👥** cuối dòng STT đó trong Nhân sự: xem **ai làm ngày nào** trong tháng; **Người mới vào thay** (nhập tên, Mã ERP, User BCCS2, ngày bắt đầu 1 lần); **… nghỉ từ ngày** (STT để trống, ngày trước giữ tên người cũ); **↩️ Hoàn tác lần đổi gần nhất** khi đổi nhầm.
8. **Telegram báo "🚨 LỆCH LỚN" hoặc "🚨 KIỂM TRA KHÔI PHỤC SAO LƯU THẤT BẠI" là gì?** *(V14.2)*
   - **LỆCH LỚN:** NV vừa chốt tiền lệch từ mức đặt trong mục Thông báo (mặc định 200.000 đ). Đổi mức hoặc đặt `0` để tắt.
   - **KIỂM TRA KHÔI PHỤC:** ngày 1 hằng tháng Worker tự đọc lại bản sao lưu trên R2. Báo ✅ là bản sao lưu dùng được; báo 🚨 thì cần kiểm tra R2 / Worker sớm.
9. **Thứ 7 / Chủ nhật / ngày lễ không nộp ngân hàng, giấy nộp tiền chia thế nào?** *(V14.2)*
   - Ngày không nộp (Chủ nhật, lễ, Thứ 7 chọn "Không nộp") cộng dồn công nợ N-1 / N-2. Khi có công nợ, **Mục V tự gộp**: cộng tờ tiền của các ngày chưa nộp với tiền trong ngày và chia theo **Tổng công nợ** ERP / DV 098 ở Mục IV; giấy nộp ghi khoảng ngày (VD `05/12-06/12/2026`). Ngày đã được gộp hiện dòng "đã gộp vào giấy nộp Ngày …", không cần in phiếu riêng; tổng tiền nộp tháng không bị cộng 2 lần.
   - Muốn phiếu chỉ chia tiền của riêng ngày đó: bấm **`✂️ Chỉ nộp tiền trong ngày`** ở Mục IV; bấm **`🔗 Gộp công nợ vào giấy nộp`** để gộp lại. Ngày đã khóa sổ từ trước giữ nguyên cách chia cũ.
   - Mục **Nộp gộp nhiều ngày** vẫn dùng được như cũ để gộp khoảng ngày tùy chọn.
10. **Bấm In trên điện thoại (iPhone đã cài app / mở trong Zalo) hoạt động thế nào?** *(cập nhật V19.1)*
   - Từ `V19.1`, khi mở app trên **iPhone đã Thêm vào Màn hình chính** hoặc trong trình duyệt nhúng (**Zalo / Facebook / Messenger**), bấm In sẽ **tự tạo file PDF đúng mẫu** ngay trên máy (bằng thư viện `html2canvas`) rồi mở bảng **Chia sẻ** của điện thoại: chọn **In** (máy in AirPrint cùng Wi-Fi), gửi Zalo hoặc lưu Tệp.
   - Trên trình duyệt di động thường (Chrome / Safari), máy hiện hộp thoại in (hoặc **Lưu dạng PDF**); nếu hộp thoại in không mở được sau ~2 giây, app hiện nút **Tạo PDF để in** (hoặc **Mở bằng Chrome / Safari**).
11. **Nút khóa ngày hiện `⏳ Chờ khóa` mãi không khóa?** *(V27.0)*
   - Máy còn số chưa gửi hoặc đang mất mạng. Kiểm tra mạng và nút **`☁️ Cloud`**; Cloud nhận đủ số là app tự khóa. Muốn bỏ chờ thì bấm nút lần nữa.
12. **Đăng xuất khi còn số chưa gửi thì có mất số không?** *(V27.3)*
   - App nói rõ số trên máy sẽ bị xóa và tải về một file sao lưu trước. Giữ file này và đưa Admin nạp lại bằng **Khôi phục dữ liệu (.json)** nếu cần. Tốt nhất là chờ nút Cloud báo **Đã đồng bộ** rồi mới đăng xuất.

---

## VII. Nhật ký cập nhật Hướng dẫn sử dụng theo phiên bản

Từ `V24.0`, thay đổi cách dùng của từng bản ghi trong `release-notes/V<số>.md`. Bảng dưới giữ lịch sử tới `V23.5`.

| Phiên bản | Ngày / Mốc | Nội dung thay đổi cách dùng đã cập nhật vào tài liệu |
|---|---|---|
| `V23.5` | 12/2026 | Khoản **chuyển chủ quyền** chưa có người nhận luôn nằm ở "chờ gán", không tính nhầm cho STT 1. File CSV nhật ký mở bằng Excel an toàn hơn. Cách dùng không đổi. |
| `V23.4` | 12/2026 | Số mới gửi sang máy nhân viên bị lỗi thì app **tự gửi lại**. Máy không lưu được số vừa nhập thì hiện **dải đỏ** ở đầu màn hình: đừng đóng app cho tới khi số đã lên Cloud. Hộp thoại nhỏ gọn hơn, các biểu tượng không còn hiện ô trống. |
| `V23.3` | 12/2026 | **🛡️ Kiểm tra sổ** mục 8 (chia mệnh giá MB) báo màu theo số tiền chênh lệch: tới 10.000đ xanh, trên 10.000đ vàng, từ 100.000đ đỏ. Nút `📤 Báo cáo` đổi thành **`✈ Gửi báo cáo`**. |
| `V23.2` | 12/2026 | App mở nhanh hơn, mạng yếu vẫn mở được bản đã lưu trên máy. Hộp thoại dùng được bằng bàn phím (`Tab`, `Esc`). Sao lưu đêm bị hỏng thì hệ thống tự chạy bù và nhắn Telegram. Cách dùng không đổi. |
| `V23.1` | 12/2026 | Mật khẩu Cloud đặt mới từ **8 ký tự** (mật khẩu cũ vẫn dùng được). Ngày 1 là ngày nghỉ mà **tồn tháng trước** trống hoặc lệch thì mục IV báo và có nút **⚡ Lấy lại tồn tháng trước**. Ngày 01/01, 30/4, 01/5, 02/9 chưa đánh dấu nghỉ thì có nút **📅 Đặt là ngày nghỉ lễ**. |
| `V23.0` | 12/2026 | Bấm Đăng nhập vào bảng nhanh hơn, nhất là máy đã từng đăng nhập bằng tên đó. Cách dùng không đổi. |
| `V22.5` | 12/2026 | Đăng nhập và tải lại trang nhanh hơn nhiều: vào bảng ngay, số mới tải ở nền. Mở app chỉ tải tháng này; chọn tháng khác thì app tải tháng đó. Mạng chậm thì app tự kết nối lại, không cần đăng nhập lại. |
| `V22.4` | 12/2026 | Dọn gọn phần giao diện bên trong. Màn hình, màu sắc, bản in giữ nguyên như cũ. Cách dùng không đổi. |
| `V22.3` | 12/2026 | App tải nhẹ hơn khoảng 30% khi mở trên web. File `index.html` lấy từ nút **Tải bộ file đưa lên Web** vẫn mở được một mình qua `file://` như trước. Cách dùng không đổi. |
| `V22.2` | 12/2026 | Bản bổ sung kiểu dữ liệu cho mã đồng bộ Cloud bên trong, không đổi cách dùng. |
| `V22.1` | 12/2026 | Bản sắp lại cấu trúc mã nguồn bên trong, không đổi cách dùng. |
| `V22.0` | 12/2026 | Bản nâng chất lượng mã nguồn bên trong, không đổi cách dùng. |
| `V21.5` | 12/2026 | Bản tái cấu trúc mã nguồn bên trong, không đổi cách dùng. |
| `V21.4` | 12/2026 | Bản làm chắc mã nguồn, không đổi cách dùng. Màn hình **🐞 Lỗi trên các máy** có thêm mục *Máy này: … lỗi đã bỏ qua* để chẩn đoán khi cần. |
| `V21.3` | 12/2026 | Nút **🔍 Kiểm tra Gateway** hiện thêm tỷ lệ yêu cầu có App Check hợp lệ trong 7 ngày và báo khi đủ điều kiện bật bắt buộc. Nhân viên không đổi cách dùng. |
| `V21.2` | 12/2026 | Cấu hình Gateway có ô mới **🐞 Tóm tắt lỗi trên các máy mỗi sáng 08:00** (mặc định tắt): bật thì nhóm Telegram / Zalo nhận 1 tin tóm tắt lỗi chương trình 24 giờ qua (chỉ khi có lỗi, tên tài khoản được che bớt). Nhân viên không đổi cách dùng. |
| `V21.1` | 12/2026 | Không đổi cách dùng: sửa bộ kiểm thử E2E. |
| `V21.0` | 12/2026 | Không đổi cách dùng: sửa công cụ kiểm thử, nâng Firebase SDK 13.5.1, chuẩn bị bật App Check. |
| `V20.5` | 12/2026 | Tờ rơi SP trọng điểm đọc được nội dung KM của bảng định giá mẫu mới (cột "Nội dung KM hiển thị"), không còn để trống cột Nội dung, dồn KM nhiều máy Samsung vào một máy, hay bỏ sót máy trong ô KM gộp (bảng CT nội bộ, nhóm iPhone Burgundy). Nút **Đang đăng nhập** trong bảng Cloud hiện chấm xanh đúng trên máy tính cũ. |
| `V20.4` | 12/2026 | Trên điện thoại, ô chọn tháng / năm / Lịch ở đầu trang gọn hơn: bỏ khung ngoài, số tháng căn giữa, cao bằng khung logo. |
| `V20.3` | 12/2026 | Sửa lỗi mở cùng lúc 2 máy Quản lý (máy tính + điện thoại) bị đồng bộ liên tục ("Đang gửi…" và thông báo *Cập nhật trực tiếp Báo cáo* hiện lại mỗi 2 giây). Nút trạng thái Cloud trên điện thoại hiện đủ chữ "Đã đồng bộ". Chấm xanh "online" hiện đúng trên trình duyệt máy tính cũ. |
| `V20.2` | 12/2026 | Hôm nộp tiền 2 lần: **giấy nộp MB (Mục V) chỉ in phần còn lại**, tự tách tờ đã nộp trước khỏi tổng tờ (cả khi gộp công nợ T7/CN/lễ và ở Nộp gộp nhiều ngày); Tổng tháng và Đối chiếu sao kê ngân hàng tính thêm lần nộp trước. |
| `V20.1` | 12/2026 | **Kiểm tra nhanh 31 ngày**: cột Ghi chú ca của Quản lý/Admin chỉ hiện ghi chú Quản lý (không hiện ghi chú NV). **Cấu hình & Phân quyền**: danh sách tài khoản hiện thêm **🕒 Đăng nhập lần cuối** của từng người. **Mục IV**: đổi 2 ô *Tiền nộp N-1* thành **Tiền nộp trong ngày ERP / 098**, số nhập vào được trừ vào Tổng công nợ ngày đó (dùng cho hôm nộp tiền 2 lần); bỏ nút *⚡ Điền nộp N-1 từ hôm qua*. Sửa lỗi đồng bộ: NV sửa 1 ô 2 lần liên tiếp đúng lúc Quản lý đang gộp số không còn bị mất lần sửa thứ 2. |
| `V20.0` | 12/2026 | Bổ sung chức năng cho **Quản lý**: thanh **`📄 BC mới nhất`** dưới khu upload để xem & áp trực tiếp báo cáo cuối ngày (`ERP`, `Thẻ`, `BCCS2`, `CK DV`, không giới hạn 15 phút); trong chi tiết **Thanh toán Thẻ (`#cardPickModal`)** thêm gán nhanh **`＋ Nạp cho <NV>`**, **`📥 Nạp nhanh … khoản theo tên thu ngân`**, **`＋ Gán NV…` / `⇄ Chuyển NV…`**, **`✕ Gỡ`**, bộ lọc **`Chỉ hiện chưa vào bảng`**, tự giữ danh sách khoản Thẻ chờ gán kể cả khi chưa khớp nhân sự nào và nhắc việc trong `mgrTodo`; trong chi tiết **`CK DV` (`#ckDvDetailModal`)** thêm badge **`X khoản`** từng ô, nút **`👤 Gán NV`**, lọc **`Chỉ hiện khoản chưa gán / trùng`**, tìm theo **tên NV đã gán** và hỗ trợ đủ 9 ô `NV1..NV9`; mở rộng đồng bộ Cloud `dayShared`. |
| `V19.5` | 12/2026 | Đồng bộ tài liệu hướng dẫn (`HUONG_DAN_SU_DUNG.md`, `HUONG_DAN_NHAN_VIEN.md`, `README.md`, `worker/README.md`): chuẩn hóa quy tắc NV chỉ sửa hôm nay trước **23:00** giờ VN, bộ **13 file Web PWA** (`10` file nền + `3` gói JS tải lười vẫn chạy offline `file://`), **10 dòng mở**, in PDF trên điện thoại từ `V19.1`, tách lịch sử bản cũ sang `CHANGELOG.md`, thêm hướng dẫn bootstrap & bảo mật Firebase HTTP Referrer / App Check / tra cứu mã đăng nhập qua Gateway. |
| `V19.4` | 12/2026 | Không đổi cách dùng (sửa unit test hỏng trong khung 23h–24h giờ VN). |
| `V19.3` | 12/2026 | Không đổi cách dùng (chuyển sang repo public `chottien-hni23`, làm sạch dữ liệu mẫu). |
| `V19.2` | 12/2026 | Không đổi cách dùng (tối ưu quy trình kiểm thử CI trên PR & lịch hằng tuần). |
| `V19.1` | 12/2026 | Giao diện điện thoại gọn hơn (thanh trên 2 dòng, tiến độ 3 cột, số Bảng I cùng cỡ 16px; mục *Trả góp tài chính / Thu khác ERP / Giảm trừ tiền ERP* ở màn Quản lý gom vào nút `＋ Khoản khác` khi bằng 0); **in ngay bằng PDF + bảng Chia sẻ** trong app đã cài trên iPhone và trình duyệt nhúng (Zalo / Facebook). |
| `V19.0` | 12/2026 | Tài khoản Nhân viên chỉ sửa được số **hôm nay, trước 23h** (giờ Việt Nam). Từ 23h ngày tự khóa sửa với NV (Firebase chặn), cần sửa thì nhờ Quản lý. Máy Quản lý cũng **tự khóa sổ** ngày đã quá 23h (hôm nay và tối đa 3 ngày trước); Quản lý vẫn **mở khóa** được như khóa tay, ngày đã mở lại thì không tự khóa lần nữa. Kèm sửa báo nhầm "Số NV gửi sau khi khóa sổ" khi NV không sửa gì. |
| `V18.3` | 12/2026 | Nút ⚠️ báo xung đột đồng bộ (chọn số đúng ngay trên màn hình), "Lịch sử sửa ngày đang xem" có hoàn tác, chip Cloud báo "Chưa gửi được" khi kẹt lâu, đăng xuất khi còn dữ liệu chưa gửi phải xác nhận. |
| `V18.2` | 12/2026 | Giao diện điện thoại gọn hơn: thanh trên 2 hàng, thông báo ở trên cùng (chạm để tắt), nút to hơn; Nhân viên thấy Bảng kê tiền nộp trước, nút xác nhận chạm 1 lần; Quản lý: tiến độ 1 hàng vuốt ngang, nút thao tác ngày xếp lưới. Cách làm không đổi. |
| `V18.1` | 12/2026 | Sắp xếp lại code (chia nhỏ file, đổi cách gắn nút bấm); sửa nút "Xem bảng Nhận tiền" trong hộp kiểm tra trước khóa sổ. Cách dùng không đổi. |
| `V18.0` | 12/2026 | Hoàn tất chuyển code sang module (bỏ cầu nối tạm); cách dùng không đổi. |
| `V17.5` | 12/2026 | Chuyển phần lõi và khởi động sang module, hoàn tất giai đoạn 3; cách dùng không đổi. |
| `V17.4` | 12/2026 | Chuyển phần hiển thị bảng và phần đăng nhập / quản trị sang module (giai đoạn 3); cách dùng không đổi. |
| `V17.3` | 12/2026 | Chuyển phần in, xuất file và lưu trữ sang module (giai đoạn 3); cách dùng không đổi. |
| `V17.2` | 12/2026 | Chuyển phần đồng bộ Cloud sang module (giai đoạn 3); cách dùng không đổi. |
| `V17.1` | 12/2026 | Chuyển hằng số và phần sửa dữ liệu sang module (giai đoạn 3); cách dùng không đổi. |
| `V17.0` | 12/2026 | Chuyển phần nạp báo cáo sang module (giai đoạn 3); cách dùng không đổi. |
| `V16.5` | 12/2026 | Chuyển trạng thái app vào module (giai đoạn 2); cách dùng không đổi. |
| `V16.4` | 12/2026 | Bắt đầu chuyển code sang module (phần tính toán thuần); cách dùng không đổi. |
| `V16.3` | 12/2026 | Sắp xếp lại code cho dễ bảo trì; cách dùng không đổi. |
| `V16.2` | 12/2026 | Không đổi cách dùng: bổ sung bài kiểm tra tự động theo mẫu BCCS2 (DV 098) và Tổng hợp doanh số theo NV (ERP) thật. |
| `V16.1` | 12/2026 | Sắp xếp lại code đồng bộ Cloud cho dễ bảo trì; cách dùng không đổi. |
| `V16.0` | 12/2026 | Siết bảo mật trên Firebase: tài khoản Nhân viên chỉ gửi được số **hôm nay / hôm qua** (Firebase tự chặn ngày khác, không chỉ app). Tài khoản NV **chưa được Admin gắn cột** không nhập được số — Admin vào Phân quyền chọn cột (hoặc *🌐 Mọi cột* cho máy chung). Tài khoản cấp bằng **Mã tạm**: người lạ chỉ biết tên đăng nhập không tra được email nữa; người đang dùng mã tạm cũ chỉ cần đăng nhập lại 1 lần là app tự chuyển. |
| `V15.5` | 12/2026 | Rà soát toàn bộ code: NV chỉ được sửa **hôm nay / hôm qua theo giờ Việt Nam** (không phụ thuộc múi giờ cài trên điện thoại). Tổng kết Ca 1 và lệnh tra cứu Telegram khi Firebase lỗi sẽ báo **chưa đọc được số liệu** thay vì báo 0đ. Báo cáo cuối ngày tự động không còn bị tin nhắn NV chặn nhầm. **Duyệt lệch tiền** ghi đúng số lệch đang duyệt. Đăng xuất thoát luôn chế độ *QL làm thay NV*. |
| `V15.4` | 12/2026 | Không đổi cách dùng: chỉ bổ sung bài kiểm tra tự động theo mẫu báo cáo thật (sao kê MB 2 TK, Báo cáo thanh toán thẻ cả tháng) để các bản sau không làm hỏng việc đọc file. |
| `V15.3` | 12/2026 | Sửa lỗi an toàn dữ liệu: **Xóa trắng ngày / Hoàn tác nạp báo cáo** không còn mở khóa ngày máy khác vừa khóa sổ; số NV gửi lúc đang xóa được chuyển vào **📨 Số gửi sau khóa sổ** thay vì mất. Admin → Phân quyền hiện **⚠️ Chưa gắn cột** cho TK nhân viên chưa chọn cột. Đối chiếu ngân hàng báo khi app chưa chắc tài khoản và tính ngày lễ tháng sau. Khi bật Cloud chỉ **Admin** được *Khôi phục dữ liệu (.json)*. Mở app ở 2 tab cùng trình duyệt: tab cũ tự khóa chỉ xem, bấm **Dùng tab này** để chuyển. *Khóa tất cả ngày trước hôm nay* / *Đã nhận tiền* không còn làm đổi số phiếu nộp đang gộp công nợ. Ctrl+Z của Quản lý không mở khóa ngày đã khóa sổ và không xóa số NV vừa gửi. |
| `V15.2` | 12/2026 | Gom vào mục **🧾 Đối chiếu số liệu** (`🛠️ Tính năng ▾`): **🏦 Tiền nộp ngân hàng** và mới **💳 Tổng hợp thanh toán thẻ** — nạp Báo cáo thanh toán thẻ nhiều ngày, so từng ngày theo loại thẻ, nhân viên và từng giao dịch với số đã nhập. |
| `V15.1` | 12/2026 | Thêm **🏦 Đối chiếu tiền nộp ngân hàng** (`🛠️ Tính năng ▾`): nạp sao kê TK Bán máy & Dịch vụ, so từng giấy nộp với tiền nộp tại quầy (TT) và nộp CRM, báo khớp / lệch / chưa thấy tiền vào; Mục V có dòng trạng thái 🏦 Ngân hàng. |
| `V15.0` | 12/2026 | **Tổng tháng** có thêm ô chọn **Từ ngày – đến ngày**: mặc định lũy kế từ đầu tháng đến hôm nay; bấm *Hôm nay* để xem riêng hôm nay, chọn Từ = Đến để xem 1 ngày bất kỳ, hoặc 2–3 ngày liền nhau; *Cả tháng* để xem lại toàn tháng. |
| `V14.5` | 12/2026 | Sửa lỗi kỹ thuật khi Admin chạy đưa bản lên Netlify. Cách dùng không đổi. |
| `V14.4` | 12/2026 | App có thêm địa chỉ dự phòng trên Netlify: **https://hni23.netlify.app**, cập nhật khi Admin duyệt (có thể chậm hơn trang chính). Cách dùng không đổi. |
| `V14.3` | 12/2026 | **Nút In trên điện thoại:** nếu mở web trong Zalo / Facebook hoặc app iPhone đã thêm vào Màn hình chính (những chỗ này không cho in), bấm In sẽ hiện hướng dẫn và nút **Mở bằng Chrome / Safari** để in. Mục **Dịch vụ (DV 098)** của Quản lý: Chuyển mạng giữ số, Sim đã thanh toán, Giảm trừ tiền dịch vụ, Thu khác dịch vụ gom vào nút **＋ Khoản khác**; dòng nào nhân viên có số thì tự hiện. |
| `V14.2` | 12/2026 | Mục Dịch vụ (DV 098) xếp lại thứ tự: DV 098, Bank, Cước, Cước đóng trước, Chuyển mạng giữ số, Sim đã thanh toán, Giảm trừ tiền dịch vụ, Thu khác dịch vụ, Chuyển khoản dịch vụ. `CMGS` đổi tên thành **Chuyển mạng giữ số**. `SIM TT ONLINE` đổi tên thành **Sim đã thanh toán** và nhân viên được tự sửa dòng này. **Đổi người cùng STT giữa tháng:** sửa tên ở bảng Nhân sự, chọn **Người mới vào thay** và nhập ngày bắt đầu (ngày trước giữ tên người cũ) hoặc **Chỉ sửa tên** (sửa chính tả). Gán người mới phát sinh: không cho 2 người vào cùng 1 cột, hỏi lại khi gán vào cột đã có số. Mục Thông báo có ô **🚨 Báo ngay khi NV chốt lệch từ … đ** (mặc định 200.000 đ) và **📅 Báo cáo tuần** sáng thứ Hai. Cấu hình & Phân quyền có nút **🐞 Lỗi trên các máy**. Giờ xác nhận / Ca 1-Ca 2 theo giờ Việt Nam. Nhân sự có nút **👥 Đổi người / Lịch sử** từng STT. Mục V tự **gộp công nợ N-1/N-2** (T7, CN, lễ) vào chia mệnh giá & giấy nộp, có nút **✂️ Chỉ nộp tiền trong ngày**. |
| `V14.1` | 12/2026 | Bấm **Đã xử lý** số NV gửi sau khóa sổ hoặc **Duyệt lệch / Chấp nhận số mới / QL xác nhận thay** trên 1 máy là các máy Quản lý khác cập nhật theo, không hiện lại. Hết báo nhầm các ngày đã khóa "kê nộp 0 đ". |
| `V14.0` | 12/2026 | Gõ số vào ô rồi bấm ra ngoài không còn bị kéo con trỏ về ô cũ (hết "nảy", không đè số). Trên điện thoại bảng không nhảy khi chạm ô. Telegram: báo cáo 22:30 gửi lỗi sẽ được **gửi bù** từ 07:00 sáng hôm sau; tin dài được chia nhiều tin. Mục Thông báo có ô mới **Chỉ cho tra cứu trong chat riêng với bot** (nhóm chỉ nhận thông báo); bật xong bấm 💾 Lưu cấu hình rồi bấm lại 🤖 Bật lệnh tra cứu Telegram. |
| `V13.5` | 12/2026 | Nút 🚨 Giải trình chênh lệch hiện biểu tượng cảnh báo đồng bộ (sửa lỗi kiểm thử đêm). |
| `V13.4` | 12/2026 | Nút ☰ Menu Telegram gọn như bảng nút (🏠 Menu chính, 📊 Hôm nay, 📅 Chọn ngày, 👤 Tiền nộp NV, ⏳ Chưa chốt, ⚖️ Lệch tháng, 📈 Tổng tháng, 📄 HĐ 098, ❓ Hướng dẫn), bấm là ra kết quả. Bấm lại **🤖 Bật lệnh tra cứu Telegram** 1 lần để cập nhật. |
| `V13.3` | 12/2026 | Sửa chat riêng với bot không trả lời `/menu`: Chat ID cài trong app được ưu tiên hơn Chat ID cài cứng trên Worker. Nhắn riêng bot khi ID chưa cài sẽ nhận lời nhắc cách cài. Dòng báo sau khi bật tra cứu ghi đúng nơi nhận (chat riêng / nhóm) và ID đã nhận bảng nút. |
| `V13.2` | 12/2026 | Tra cứu trong **chat riêng với bot** có nút **☰ Menu** xanh: nhắn riêng bot `/id` để lấy Telegram ID, điền vào ô **Telegram ID tra cứu riêng** ở mục Thông báo, bấm 💾 Lưu cấu hình rồi bấm lại **🤖 Bật lệnh tra cứu Telegram**. Chat riêng chỉ để tra cứu, không nhận thông báo. Thông báo vào nhóm chỉ còn **2 lần/ngày**: 16:00 tổng kết Ca 1 (số NV ca 1 đã chốt, chênh lệch từng NV, ghi chú), 22:30 tổng kết cuối ngày có thêm dòng tổng đã lập HĐ 098 (bỏ tin theo từng lần NV chốt, tin khi khóa sổ và tin nhắc 21:30). Báo cáo tách **Bán máy / Dịch vụ** (cả tổng và từng NV: `BM … • DV …`), lý do lệch chỉ ghi 1 lần ở **Ghi chú trong ngày**; cột ghi chú ở Kiểm tra nhanh 31 ngày cùng cách gộp, không lặp. Bỏ ô ghi chú tự do của NV (lý do lệch ghi ở bước xác nhận chốt tiền). NV đang thừa/thiếu: nút nổi luôn hiện **🚨 Giải trình chênh lệch & XN chốt tiền**; phải chọn *Chênh lệch tiền lẻ* hoặc *Khác* (ghi lý do) thì nút **✅ Xác nhận chốt tiền & in phiếu** mới sáng, bấm xong mở luôn phiếu in. Bấm nút không còn co/dịch nút (hết bấm hụt). |
| `V13.1` | 12/2026 | Telegram có **bảng nút cố định dưới khung chat** (Hôm nay, Chọn ngày, Tiền nộp NV, Chưa chốt, Lệch tháng, Tổng tháng, HĐ 098, Hướng dẫn). Đặt bot làm **Quản trị viên của nhóm**, rồi bấm lại **🤖 Bật lệnh tra cứu Telegram** để bảng nút hiện trong nhóm (hoặc gõ `/menu`). |
| `V13.0` | 12/2026 | Telegram có thêm nút `📄 HĐ 098` trong `/menu` (chọn ngày đã lập để xem Hóa đơn 098) và lệnh `/hd098 [ngày]`; Quản lý bấm lại **🤖 Bật lệnh tra cứu Telegram** 1 lần. Khi khóa sổ, số NV gửi đúng lúc khóa không bị mất mà hiện trong **📨 Số NV gửi sau khóa sổ**. |
| `V12.5` | 12/2026 | Tra cứu Telegram bằng **bảng nút bấm**: trong nhóm gõ `/menu` (hoặc bấm nút Menu của Telegram) rồi bấm `📊 Hôm nay`, `📅 Chọn ngày`, `👤 Tiền nộp NV` (chọn tên → chọn ngày), `⏳ Chưa chốt`, `⚖️ Lệch tháng`, `📈 Tổng tháng`. Quản lý cần bấm lại **🤖 Bật lệnh tra cứu Telegram** 1 lần để bật nút. |
| `V12.4` | 12/2026 | Thanh báo bản mới có nút **🔄 Tải lại để cập nhật** (không cần Ctrl + F5). Quản lý bấm **🤖 Bật lệnh tra cứu Telegram** để tra trong nhóm: `/nv An 5` (tiền nộp NV), `/ngay 5` (tổng tiền cửa hàng), `/chuachot`, `/lech`, `/tongthang`. Worker tự **nhắc lúc 21:30** tên NV chưa xác nhận chốt tiền (đổi giờ/tắt ở mục Thông báo). Đồng bộ Cloud nhẹ hơn (Quản lý chỉ ghi phần thay đổi), trang tải nhẹ hơn ~10%, tách nhỏ mã nguồn; từ bản này mỗi lần cập nhật đều nâng số phiên bản để dễ nhận biết máy đang chạy bản nào (xem ở nhãn phiên bản màu xanh trên thanh điều hướng). |
| `V12.3` | 12/2026 | Nâng cấp 5 tính năng lớn: (1) **Pre-Lock Guard** (`🛡️ Kiểm tra sổ` 8 hạng mục + nút xử lý nhanh 1 chạm trước khi khóa ngày); (2) **Thông báo tự động Telegram / Zalo nhóm Quản lý** khi NV chốt ca (giờ chốt, chênh lệch, lý do, ghi chú) và tổng kết cuối ngày khi khóa sổ / Cron UTC+7 / nút `📤 Báo cáo`; (3) Chuyển lưu trữ cục bộ sang **IndexedDB** tự migrate từ `V12.2` + badge `#idbStorageBadge`; (4) **Tạo TK & `🔑 Đặt lại MK` trực tiếp** không cần mở Console Firebase thông qua **Cloudflare Worker Gateway**; (5) **Pipeline tự động Build + Unit Test + Playwright E2E + Package + Deploy** (`scripts/pipeline.py`, `.github/workflows/ci-deploy.yml`). |
| `V12.2` | 12/2026 | Bổ sung tính năng cho **Quản lý & Admin** xem danh sách **tài khoản & thiết bị đang đăng nhập theo thời gian thực** (`☁️ Cloud → 🟢 Đang đăng nhập`, khung trực tiếp `#cloudLiveSessionsInline`, `🛠️ Tính năng ▾ → Bảo mật & quyền → Tài khoản đang đăng nhập`, nhãn `🟢 Đang online` trong bảng Phân quyền Admin, dọn máy đã thoát & `⎋ Đăng xuất từ xa`); sửa triệt để lỗi màu nút chọn ngày trên điện thoại (`.day-pill.active`). |
| `V12.1` | 12/2026 | Ban hành tài liệu chuẩn đầy đủ cho 3 vai trò (**Nhân viên quầy**, **Quản lý**, **Admin**): quy trình 6 bước chốt ca của nhân viên, 9 dòng luôn mở, `Lên hộ` thẻ, `CK DV` (`☑ Của tôi` & xử lý `Trùng`), `CCQ`, `Hóa đơn 098`, `Chuyển sang NV` vs `Xem thử NV (Sandbox)`, `Số NV gửi sau khi khóa sổ`, `Công nợ` & `Giấy nộp tiền MB (Mẫu 1111)`, `Nộp gộp nhiều ngày`, phím tắt và hệ thống Cloud/Backup. |
| *Mẫu cho các bản sau* | `V12.x+` | *Ghi rõ màn hình, nút bấm, phím tắt, quy tắc phân quyền hoặc luồng thao tác mới thêm/thay đổi kể từ bản trước.* |
