# HNI23 Cloudflare Worker Gateway

Worker miễn phí chạy trên Cloudflare Workers (đã cài sẵn cấu hình mặc định của project `chot-tien-hni23`, cửa hàng `HNI23`, tổng kết Ca 1 `16:00` và tổng kết cuối ngày `22:30` giờ Việt Nam `UTC+7`), đóng vai trò lớp trung gian bảo mật cho **Chốt Tiền HNI23**:

1. **Tạo tài khoản & Đặt lại mật khẩu trực tiếp trong ứng dụng (không cần mở Console Firebase)**
   - `POST /api/admin/create-user`: Xác thực Firebase ID token và kiểm tra quyền `region` tại `stores/<storeId>/roles/<uid>` rồi gọi Google Identity Toolkit Admin REST API để tạo tài khoản ngay cả khi đã tắt Self Sign-up trong Firebase Console.
   - `POST /api/admin/reset-password`: Đặt lại mật khẩu theo `uid` hoặc `email`, bật/tắt cờ `mustChangePw` trong RTDB, đăng xuất phiên cũ (`kick`) và ghi nhật ký `audit` tự động.
     Admin chỉ đặt lại được mật khẩu của chính mình, Quản lý và Nhân viên; với tài khoản Admin khác Worker trả `403 TARGET_IS_ADMIN`.
2. **Thông báo tự động qua Telegram / Zalo nhóm Quản lý**
   - `POST /api/notify`: Nhận thông báo chốt ca của nhân viên (`giờ chốt`, `chênh lệch`, `lý do lệch`, `ghi chú`) hoặc báo cáo tổng kết cuối ngày, chống gửi trùng bằng `dedupeKey`.
     - Chỉ Quản lý / Admin được gửi lại bỏ qua chống trùng (`force: true`). Nhân viên bị giới hạn **30 thông báo / giờ** (vượt quá trả `429 RATE_LIMITED`, bộ đếm lưu ở `stores/<storeId>/notifyRate/<uid>`, chỉ Worker đọc/ghi).
     - Secret `ZALO_WEBHOOK_SECRET` của Worker chỉ được gửi kèm `ZALO_WEBHOOK_URL` cũng cài trên Worker. URL webhook do cửa hàng tự điền phải là `https://` và chỉ dùng secret lưu trong `notifySecrets` của cửa hàng.
   - `scheduled()` Cron Trigger (`*/15 * * * *`): Tự động chạy theo múi giờ Việt Nam (`UTC+7`) dù không ai mở trình duyệt: tổng kết Ca 1 lúc `16:00`, tổng kết cuối ngày lúc `22:30` (kèm gửi bù từ `07:00` sáng hôm sau nếu lỗi), báo cáo tuần vào sáng Thứ Hai từ `08:00`, và sao lưu hằng đêm lên R2 trong khung `03:00–03:59`.
3. **Tra cứu bí danh đăng nhập & xác thực Firebase App Check tùy chọn**
   - `POST /api/auth/resolve-alias`: Tra cứu khóa bí danh (`p_*`, `h_*`, hoặc tên ngắn) sang email nội bộ `@hni23.local` mà không cần mở danh sách `loginAlias`. Kèm `loginKey` (V23.0) thì dò cả 3 kiểu khóa của 1 tên đăng nhập trong 1 yêu cầu, trả thêm `aliasKey` và `all: true`. Giới hạn tần suất 2 tầng (bộ nhớ isolate theo IP toàn cục + CAS trên RTDB theo shard 64-bit), kiểm tra cửa hàng tồn tại / `ALLOWED_STORE_IDS` để tránh ghi rác `aliasRate` cho `storeId` giả.
   - `APP_CHECK_ENFORCE`: Hỗ trợ `strict` (mặc định khi có `FIREBASE_PROJECT_NUMBER`), `soft`/`optional`, hoặc tắt tường minh bằng `false`/`0`/`off`.

## Mã nguồn (từ V18.3)

Mã nguồn Worker chia theo chức năng trong `worker/src/` (điểm vào `index.js`):

| File | Nội dung |
|---|---|
| `01-config-http.js` | Hằng số, đọc cấu hình môi trường, CORS, trả JSON |
| `02-google-auth-rtdb.js` | Access token Google (Service Account), gọi Firebase RTDB / Identity Toolkit |
| `03-caller-auth.js` | Xác thực người gọi (ID token + quyền trong cửa hàng) |
| `04-notify-channels.js` | Kênh Telegram / Zalo: chia tin dài, gửi có thử lại |
| `05-admin-users.js` | Tạo tài khoản / đặt lại mật khẩu |
| `06-notify-endpoint.js` | `POST /api/notify` |
| `07-cron-eod.js`, `07b-cron-merge-day.js`, `08-cron-weekly-remind.js` | Cron tổng kết cuối ngày, báo cáo tuần, nhắc NV |
| `09-telegram-texts.js`, `10-telegram-bot.js` | Lệnh tra cứu trong Telegram |
| `11-backup-r2.js` | Sao lưu hằng đêm lên R2 |
| `11b-backup-drill.js` | Diễn tập khôi phục bản sao lưu |
| `16-cron-cleanup.js` | Dọn nhật ký thao tác và dấu cũ mỗi đêm |
| `17-xlsx-zip.js`, `17a-xlsx-style.js`, `17b-day-report-xlsx.js`, `17c-day-report-payments.js`, `17d-month-file.js` | Tạo file `.zip` / `.xlsx`, soạn báo cáo Excel cuối ngày |
| `18-google-drive.js`, `18b-cron-drive.js`, `18c-drive-endpoints.js` | Nối Google Drive, Cron tự lưu, lệnh kết nối / kiểm tra / ngắt |
| `12-auth-appcheck.js` | Tra cứu bí danh đăng nhập (`POST /api/auth/resolve-alias`) & xác thực Firebase App Check tùy chọn |

`hni23-gateway.js` là **file tự sinh** (`python3 build.py` gom `worker/src/` bằng esbuild), **không lưu trong repo** từ V21.2. `wrangler deploy` (CI và Cách 2) đọc thẳng `worker/src/index.js` (`main` trong `wrangler.toml`). Cần file 1 khối để dán vào Cloudflare ở Cách 1 thì chạy `python3 build.py`, hoặc lấy `CPY/worker/hni23-gateway.js` trong file `CPY_<phiên bản>.zip` của bản phát hành GitHub. Mã nguồn sửa ở `worker/src/`.

## Cách 1: Cài trực tiếp trên Web (Không cần cài công cụ dòng lệnh — 4 phút)

1. Vào **Firebase Console -> Project settings (⚙️) -> tab Service accounts -> bấm `Generate new private key`** để tải file `.json`. Mở file `.json` đó lấy 2 dòng `client_email` và `private_key`.
2. Vào **Cloudflare Dashboard (`dash.cloudflare.com`) -> Workers & Pages -> Create -> Start with Hello World!** -> đặt tên `hni23-gateway` -> **Deploy**.
3. Bấm **Edit code** -> xóa hết code mẫu, copy toàn bộ nội dung file `hni23-gateway.js` dán vào -> bấm **Deploy**.
4. Vào **Settings -> Variables and Secrets -> Add** thêm 2 biến loại **Secret**:
   - `FIREBASE_CLIENT_EMAIL`: dán giá trị `client_email`.
   - `FIREBASE_PRIVATE_KEY`: dán nguyên chuỗi `private_key` (từ `-----BEGIN PRIVATE KEY-----` đến hết).
5. Vào **Settings -> Trigger Events (Cron Triggers) -> Add** -> nhập `*/15 * * * *` -> **Save**.
6. Copy URL Worker (VD: `https://hni23-gateway.<subdomain>.workers.dev`) dán vào **☁️ Cloud -> Cấu hình & Phân quyền -> ⚡ Cloud Gateway & Thông báo tự động** rồi bấm **`🔍 Kiểm tra Gateway`** -> **`💾 Lưu cấu hình Gateway & Thông báo`**.

## Cách 2: Triển khai bằng Wrangler CLI

```bash
cd worker
npx wrangler secret put FIREBASE_CLIENT_EMAIL
npx wrangler secret put FIREBASE_PRIVATE_KEY
# Tùy chọn (nếu muốn giữ token kênh chat trên Server thay vì trong RTDB):
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_CHAT_ID
npx wrangler deploy
```

> Lưu ý cấu hình trong `worker/wrangler.toml`: biến `ALLOWED_ORIGINS` phải khớp domain web thực tế (mặc định `https://chottien.hni23.workers.dev,https://hni23.netlify.app`). Nếu dùng Zalo OA / Webhook qua biến Worker thay vì lưu theo cửa hàng, có thể đặt thêm các secret `ZALO_BOT_TOKEN`, `ZALO_CHAT_ID`, `ZALO_WEBHOOK_URL`, `ZALO_WEBHOOK_SECRET`.

## Lịch chạy tự động (Worker Cron — giờ Việt Nam UTC+7)

Cron Trigger chạy mỗi 15 phút (`*/15 * * * *`) và tự điều phối theo giờ Việt Nam (`UTC+7`, đọc từ cấu hình cửa hàng trên RTDB `securityPublic/gatewayCfg` hoặc biến môi trường trong `worker/wrangler.toml`):

1. **Tổng kết Ca 1 (`16:00` VN — mặc định từ V13.2, thay cho tin nhắc `21:30` trước đây):** Khi bật **Tự gửi tổng kết cuối ngày qua Worker Cron** và **Tổng kết Ca 1 qua Worker Cron** trong app, Worker gửi 1 lần/ngày lúc `16:00` (hoặc giờ đặt trong mục Thông báo; biến `REMIND_CRON_HOUR_VN` / `REMIND_CRON_MINUTE_VN` đặt giờ mặc định `16:00` cho cửa hàng chưa chỉnh, cấu hình cũ trước `notifySchedVer: 2` tự chuyển sang `16:00 + 22:30`). Tin nhắn gồm số NV Ca 1 đã chốt / chưa chốt, tổng phải nộp Bán máy / Dịch vụ, tổng lệch và ghi chú Ca 1.
2. **Tổng kết cuối ngày (`22:30` VN) & gửi bù (`07:00` sáng hôm sau):** Gửi 1 lần/ngày từ `22:30` (biến `EOD_CRON_HOUR_VN` / `EOD_CRON_MINUTE_VN`, hoặc chỉnh trong app). Nếu đọc Firebase hoặc gửi tin lỗi kéo dài qua nửa đêm, Worker tự **gửi bù** (`⏪ GỬI BÙ`) từ `07:00` sáng hôm sau (tối đa 8 lần thử, gửi tiếp phần còn thiếu không trùng lặp).
3. **Báo cáo tuần (Thứ Hai `08:00` VN — V14.2):** Khi bật trong mục Thông báo, sáng Thứ Hai từ `08:00` Worker gửi tổng phải nộp, tổng lệch và chi tiết từng NV của 7 ngày tuần trước.
4. **Sao lưu Firebase hằng đêm lên R2 (`03:00–03:59` VN):** Khi có binding `BACKUP_BUCKET`, chạy trong khung `BACKUP_HOUR_VN` (mặc định `3`), xem chi tiết bên dưới.
5. **Dọn dữ liệu cũ (`04:00` VN — V25.3):** xóa nhật ký thao tác quá 12 tháng (chỉ khi đêm đó đã có bản sao lưu R2), dấu gửi thông báo quá 120 ngày và bộ đếm giới hạn lượt quá 1 ngày.
6. **Lưu lên Google Drive (V26.0, khi Admin đã kết nối):** báo cáo Excel của ngày từ `23:15`; từ `05:00` tới `11:00` mỗi giờ 1 lượt: cập nhật lại báo cáo hôm qua nếu số đổi và chép bản sao lưu đêm, kèm file sao lưu các tháng cũ còn thiếu hoặc đã đổi số. `23:00` ngày cuối tháng: file sao lưu cả tháng.

## Lệnh tra cứu trong Telegram (V12.4)

1. Trong app, mục **Cloud Gateway & Thông báo**: điền Bot Token + Chat ID nhóm, bấm **💾 Lưu cấu hình**.
2. Bấm **🤖 Bật lệnh tra cứu Telegram** (Quản lý hoặc Admin, 1 lần). Worker gọi `setWebhook` của Telegram về `/api/telegram/webhook/<storeId>` kèm `secret_token` ngẫu nhiên (lưu ở `stores/<id>/notifyBotHook`, app không đọc được).
3. Trong nhóm gõ `/menu` (hoặc chọn **menu** từ nút Menu của Telegram) để hiện **bảng nút bấm**: `📊 Hôm nay`, `📅 Chọn ngày`, `👤 Tiền nộp NV` (chọn tên rồi chọn ngày), `⏳ Chưa chốt`, `⚖️ Lệch tháng`, `📈 Tổng tháng`, `📄 HĐ 098` (chọn ngày đã lập để xem Hóa đơn 098), `❓ Hướng dẫn` (từ `V13.4` có thêm lệnh nhanh `/homnay`, `/chonngay`). Từ `V13.2` có thể tra cứu cả trong **chat riêng với bot** (có nút **☰ Menu** xanh cạnh khung chat; Telegram chỉ hiện nút này ở chat riêng): Quản lý nhắn riêng bot lệnh `/id` để lấy Telegram ID, điền vào ô **Telegram ID tra cứu riêng** trong app, lưu cấu hình rồi bấm lại nút ở bước 2; có thêm tùy chọn **Chỉ cho tra cứu trong chat riêng với bot** (`V14.0`). Chỉ ID đã cài mới được trả lời; chat riêng không nhận thông báo. Từ `V13.1`, `/menu` và nút **🤖 Bật lệnh tra cứu Telegram** còn gửi **bảng nút cố định dưới khung chat** (bấm biểu tượng bàn phím cạnh khung chat để ẩn/hiện). Bấm nút ở bảng này gửi chữ trên nút vào nhóm, nên bot phải là **Quản trị viên của nhóm** (hoặc tắt Privacy Mode trong BotFather) mới đọc được; app sẽ cảnh báo nếu chưa. Nút gửi qua `callback_query` nên vẫn chạy khi bot bật Privacy Mode trong nhóm. Bản `V12.4` đã bật webhook trước đó cần bấm lại nút ở bước 2 để Telegram gửi cả sự kiện bấm nút.

   Hoặc gõ lệnh:
   - `/nv An 5`: tiền nộp của NV An ngày 5 (bỏ số ngày = hôm nay).
   - `/ngay 5` hoặc `/ngay 5/11`: tổng tiền cửa hàng 1 ngày.
   - `/chuachot [ngày]`: ai chưa xác nhận chốt tiền.
   - `/lech [tháng]`: các lần nhân viên lệch tiền trong tháng, kèm lý do và tổng.
   - `/tongthang [tháng]`: tổng tiền cả tháng (BM, DV, tiền mặt, lệch theo từng NV, số ngày đã khóa).
   - `/hd098 [ngày]`: Hóa đơn 098 đã lập của 1 ngày (từng dòng hàng, số lượng, tiền có VAT, tổng). Bản V13.0 cần bấm lại nút ở bước 2 để lệnh mới hiện trong danh sách lệnh.
   - `/help`: hướng dẫn.

Bot **chỉ trả lời** trong các chat có trong Chat ID đã cài; tin từ chat khác hoặc không đúng `secret_token` bị bỏ qua. Mỗi bot chỉ có 1 webhook: nếu dùng chung 1 bot cho nhiều cửa hàng, cửa hàng bấm nút sau cùng sẽ nhận lệnh.

## Sao lưu Firebase mỗi đêm lên Cloudflare R2 (V12.4)

Worker sao lưu `stores/<id>` (nén gzip, loại bỏ `backups/`, `backupIndex/`, `aliasRate/`) vào R2 lúc **03:00–03:59 giờ VN**, mỗi cửa hàng 1 bộ/ngày theo định dạng phân mảnh theo tháng `split-v2` (`hni23-backup/<storeId>/YYYY-MM-DD/manifest.json.gz` + `months/YYYY-MM.json.gz`, tương thích ngược cả bản cũ `YYYY-MM-DD.json.gz`), giữ **30 ngày** gần nhất. Không cần máy Quản lý mở app.

Cách bật (1 lần):
1. Cloudflare Dashboard → **R2 Object Storage** → bật R2 (gói miễn phí 10 GB; Cloudflare có thể yêu cầu thêm thẻ thanh toán dù không tính phí).
2. API token dùng cho CI (`CLOUDFLARE_API_TOKEN`) cần thêm quyền **Workers R2 Storage: Edit**.
3. Từ V23.4 sao lưu **bật sẵn**: mỗi lần deploy Gateway tự tạo bucket (biến `R2_BACKUP_BUCKET`, mặc định `hni23-backup`) và gắn binding `BACKUP_BUCKET`. Gắn không được thì Gateway vẫn deploy, CI hiện cảnh báo. Muốn tắt: GitHub → Settings → Secrets and variables → Actions → **Variables** → `R2_BACKUP` = `false`.
4. Từ V24.5 Gateway đang chạy mà mất kết nối với bucket thì nhắn Telegram / Zalo lúc `07:00`, mỗi ngày 1 lần (biến `R2_BACKUP_EXPECTED` trong `wrangler.toml`; CI tự đổi thành `false` khi `R2_BACKUP` = `false`).
5. Từ V27.3 cửa hàng nhiều tháng số liệu thì bản sao lưu đêm chia ra nhiều lượt Cron (mỗi lượt tối đa 46 lần gọi mạng); tháng đã ghi ở lượt trước được dùng lại. File `manifest` chỉ được ghi khi đủ mọi tháng.
6. Từ V27.3 giới hạn tra cứu tên đăng nhập tính riêng theo tên + địa chỉ mạng (`ALIAS_KEY_RATE_LIMIT_MAX`, mặc định 20 lần / 5 phút), thêm trần chung cho mỗi tên từ mọi địa chỉ (`ALIAS_NAME_RATE_LIMIT_MAX`, mặc định 200).

**Cảnh báo dung lượng:** sau mỗi lần sao lưu, Worker cộng dung lượng cả bucket. Khi đạt **80%** và **100%** của 10 GB (gói miễn phí R2), Worker nhắn vào nhóm Telegram/Zalo của cửa hàng (cần bật thông báo trong app), mỗi mức 1 lần/tháng.

Tùy chỉnh bằng biến Worker: `BACKUP_HOUR_VN` (giờ sao lưu), `BACKUP_KEEP_DAYS` (số ngày giữ), `BACKUP_QUOTA_GB` (ngưỡng cảnh báo, mặc định 10). `/api/health` có `hasBackupBucket` để kiểm tra.

**Diễn tập khôi phục (V14.2):** ngày 1 hằng tháng, ngay sau khi sao lưu, Worker tải lại file vừa lưu từ R2, giải nén, đọc từng ngày như khi khôi phục thật và so số tháng với dữ liệu đang chạy, rồi báo ✅ / 🚨 vào nhóm Telegram/Zalo (cần bật thông báo trong app). Mỗi tháng 1 lần.

**Báo cáo tuần (V14.2):** sáng thứ Hai từ 08:00 giờ VN, Worker gửi tổng phải nộp và tổng lệch theo từng NV của tuần trước (bật/tắt ở mục Thông báo trong app).

Khôi phục: tải file từ R2, giải nén (`gunzip`), lấy phần `data` rồi **Firebase Console → Realtime Database → stores/<id> → ⋮ → Import JSON** (ghi đè nhánh đó, nên tải bản sao lưu hiện tại trước khi import).

## Tự lưu lên Google Drive (V26.0)

Admin kết nối 1 lần trong app (**Cloud → Cấu hình & Phân quyền → Tự lưu lên Google Drive**), sau đó Worker tự ghi vào Drive của tài khoản đó:

```
Chot tien <storeId>/2026-12/2026-12-25/<storeId>_BaoCao_2026-12-25.xlsx
Chot tien <storeId>/2026-12/2026-12-25/<storeId>_SaoLuu_2026-12-25.zip
Chot tien <storeId>/2026-12/2026-12-25/<storeId>_DuLieuChotTien_2026-12-25.json
Chot tien <storeId>/2026-12/Sao luu thang/<storeId>_DuLieuChotTien_2026-12.json
```

- **Mỗi ngày 1 thư mục.** Bản sao lưu chạy lúc `05:00` sáng hôm sau nhưng mang ngày của số liệu, nên nằm cùng thư mục với báo cáo của ngày đó.
- **File `DuLieuChotTien`** chứa số cả tháng tới hết hôm trước, đúng dạng "Sao lưu theo tháng" của app: Admin nạp lại bằng **Khôi phục dữ liệu (.json)** (ghi đè đúng tháng đó). File `.zip` là toàn bộ cửa hàng, dùng khi phải khôi phục cả Firebase.
- **Thư mục `Sao luu thang` (V27.1):** mỗi tháng có 1 file JSON của cả tháng, cùng dạng với file trên. Tháng đang chạy được lưu từ `23:00` ngày cuối tháng, đọc thẳng từ Firebase. Từ `05:00` sáng, các tháng đã hết mà chưa có file hoặc số còn đổi (kể cả số gửi sau 23:00) được ghi từ bản sao lưu đêm trên R2 (`monthFile/<tháng>` giữ dấu nội dung), mỗi lượt tối đa 4 tháng. Tháng bị xóa khỏi Cloud thì file trên Drive giữ nguyên; tháng đã "dọn cho nhẹ" được ghi thành file `..._SauKhiDon.json`, không đè bản đầy đủ.

- **Vì sao phải đăng nhập Google:** Service Account không có dung lượng Drive riêng, nên file phải thuộc tài khoản Google thật.
- **Quyền xin:** chỉ `drive.file`: Worker chỉ thấy file / thư mục do chính nó tạo. Vì vậy Worker tự tạo thư mục; đổi tên hoặc chuyển chỗ thư mục gốc vẫn chạy, xóa thì lần sau tạo lại.
- **Mã quyền** lưu ở `gatewayDrive/<storeId>` trên RTDB, ngoài `stores/` nên Rules chặn mọi máy và không nằm trong bản sao lưu. File `.zip` cũng bỏ `notifySecrets`, `notifyBotHook`.
- **Sửa ngày cũ (V26.3):** `reportSig/<ngày>` giữ dấu số liệu của từng báo cáo đã lưu. App (Admin, Quản lý) gọi `checkDay` để biết ngày vừa sửa có khác file không, và `saveDay` để ghi lại file ngày đó.
- **Lỗi** thì lượt sau thử lại; từ `08:00` vẫn lỗi thì nhắn Telegram / Zalo, mỗi ngày 1 lần. Buổi sáng (`05:00–12:00`) không chép được bản sao lưu thì `23:15` thử lại. Worker không tự xóa file nào trên Drive.
- **Giới hạn 50 lần gọi mạng mỗi lượt (V27.2):** gói miễn phí của Cloudflare cắt ngang lượt chạy ở lần gọi thứ 51. Cả lượt Cron dùng chung 1 bộ đếm (`withCallCount`), Drive chạy sau cùng; quá 34 lần thì việc còn lại để lượt sau (15 phút) làm tiếp.
- **Lưu bù (V27.3):** ngày nào lưu báo cáo / bản sao lưu đêm không được thì ghi vào `gatewayDrive/<cửa hàng>/missed/<report|backup>_<ngày>`; kết nối lại thì mỗi lượt lưu bù tối đa 4 việc, xong thì gạch đi. Tắt kho R2 (`R2_BACKUP` = `false`) thì bỏ qua việc chép bản sao lưu đêm, không báo lỗi.

Cài 1 lần (dùng luôn dự án Google của Firebase):
1. Google Cloud Console → bật **Google Drive API**.
2. **Google Auth Platform**: điền Branding, chọn Audience **External** rồi bấm **Publish app** (để ở Testing thì quyền hết hạn sau 7 ngày).
3. **Clients → Create client → Web application**, Authorized redirect URI: `https://<địa chỉ Gateway>/api/drive/callback`.
4. Cloudflare → Worker `hni23-gateway` → **Settings → Variables and Secrets**: thêm 2 Secret `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`.

## Bảo mật, Giám sát & Tối ưu triển khai

Các tùy chọn dưới đây là cấu hình Wrangler / Cloudflare Dashboard / Google Cloud Console khi vận hành thực tế:

1. **Bật Logs & Traces (`[observability]`):**
   - Bật trong `worker/wrangler.toml` (hoặc **Cloudflare Dashboard → Workers & Pages → `hni23-gateway` → Settings → Observability**):
     ```toml
     [observability]
     enabled = true

     [observability.traces]
     enabled = true
     ```
   - Giúp xem log lỗi Cron, Telegram/Zalo webhook, và độ trễ các lời gọi Firebase trực tiếp trên Dashboard.
2. **Đặt Worker gần Firebase Singapore (`[placement] mode = "smart"`):**
   - Bật trong `worker/wrangler.toml` (hoặc **Cloudflare Dashboard → Settings → Placement → Smart**):
     ```toml
     [placement]
     mode = "smart"
     ```
   - Vì Worker thực hiện nhiều lượt gọi tới `chot-tien-hni23-default-rtdb.asia-southeast1.firebasedatabase.app` (Singapore) và Google Identity Toolkit, Smart Placement đưa Worker chạy gần cụm Singapore thay vì PoP gần trình duyệt, giảm độ trễ rõ rệt.
3. **Khóa HTTP Referrer & `ALLOWED_ORIGINS`:**
   - Trên Cloudflare Worker: kiểm tra `ALLOWED_ORIGINS` trong `worker/wrangler.toml` chỉ liệt kê domain web chính thức (`https://chottien.hni23.workers.dev,https://hni23.netlify.app`).
   - Trên Google Cloud Console: khóa Browser API Key của app web bằng **HTTP Referrer** (`https://chottien.hni23.workers.dev/*`, `https://hni23.netlify.app/*`, `https://chot-tien-hni23.firebaseapp.com/*`). Lưu ý Worker dùng Service Account OAuth2 phía server nên không dùng Browser API Key này; đồng thời nếu mở HTML qua `file://` sẽ không gửi Referrer HTTPS (chỉ dùng chế độ offline).
4. **Firebase App Check (tùy chọn):**
   - Hỗ trợ Firebase App Check (reCAPTCHA v3 / Enterprise) là **tùy chọn**; khi chưa cấu hình/chưa bật trên Firebase Console và Worker, mọi yêu cầu hiện tại vẫn hoạt động bình thường không bị ảnh hưởng.

