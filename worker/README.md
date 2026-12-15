# HNI23 Cloudflare Worker Gateway (`V18.4`)

Worker miễn phí chạy trên Cloudflare Workers (đã cài sẵn cấu hình mặc định của project `chot-tien-hni23`, cửa hàng `HNI23`, giờ tổng kết `22:30`), đóng vai trò lớp trung gian bảo mật cho **Chốt Tiền HNI23**:

1. **Tạo tài khoản & Đặt lại mật khẩu trực tiếp trong ứng dụng (không cần mở Console Firebase)**
   - `POST /api/admin/create-user`: Xác thực Firebase ID token và kiểm tra quyền `region` tại `stores/<storeId>/roles/<uid>` rồi gọi Google Identity Toolkit Admin REST API để tạo tài khoản ngay cả khi đã tắt Self Sign-up trong Firebase Console.
   - `POST /api/admin/reset-password`: Đặt lại mật khẩu theo `uid` hoặc `email`, bật/tắt cờ `mustChangePw` trong RTDB, đăng xuất phiên cũ (`kick`) và ghi nhật ký `audit` tự động.
     Admin chỉ đặt lại được mật khẩu của chính mình, Quản lý và Nhân viên; với tài khoản Admin khác Worker trả `403 TARGET_IS_ADMIN`.
2. **Thông báo tự động qua Telegram / Zalo nhóm Quản lý**
   - `POST /api/notify`: Nhận thông báo chốt ca của nhân viên (`giờ chốt`, `chênh lệch`, `lý do lệch`, `ghi chú`) hoặc báo cáo tổng kết cuối ngày, chống gửi trùng bằng `dedupeKey`.
     - Chỉ Quản lý / Admin được gửi lại bỏ qua chống trùng (`force: true`). Nhân viên bị giới hạn **30 thông báo / giờ** (vượt quá trả `429 RATE_LIMITED`, bộ đếm lưu ở `stores/<storeId>/notifyRate/<uid>`, chỉ Worker đọc/ghi).
     - Secret `ZALO_WEBHOOK_SECRET` của Worker chỉ được gửi kèm `ZALO_WEBHOOK_URL` cũng cài trên Worker. URL webhook do cửa hàng tự điền phải là `https://` và chỉ dùng secret lưu trong `notifySecrets` của cửa hàng.
   - `scheduled()` Cron Trigger (`*/15 * * * *`): Tự động gửi báo cáo cuối ngày kèm ghi chú & lý do lệch của toàn bộ nhân viên theo múi giờ Việt Nam (`UTC+7`, mặc định `22:30`) dù không ai mở trình duyệt.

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
| `07-cron-eod.js`, `08-cron-weekly-remind.js` | Cron tổng kết cuối ngày, báo cáo tuần, nhắc NV |
| `09-telegram-texts.js`, `10-telegram-bot.js` | Lệnh tra cứu trong Telegram |
| `11-backup-r2.js` | Sao lưu hằng đêm lên R2 |

`hni23-gateway.js` là **file tự sinh** (`python3 build.py` gom `worker/src/` bằng esbuild) — chính là file wrangler deploy, unit test kiểm tra, và file dán vào Cloudflare ở Cách 1. Đừng sửa tay file này; CI báo lỗi nếu nó không khớp `worker/src/`.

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


## Nhắc chốt tiền lúc 21:30 (V12.4)

Khi đã bật **Tự gửi tổng kết cuối ngày qua Worker Cron**, Worker tự nhắn vào nhóm Telegram/Zalo tên các nhân viên **có số liệu hoặc đã đếm tiền nhưng chưa bấm xác nhận chốt tiền**, mỗi ngày 1 lần, từ giờ nhắc (mặc định **21:30**) tới giờ tổng kết. Ngày đã khóa sổ hoặc không ai thiếu xác nhận thì không nhắn. Đổi giờ hoặc tắt ở dòng *Nhắc sớm...* trong mục Thông báo của app. Biến `REMIND_CRON_HOUR_VN` / `REMIND_CRON_MINUTE_VN` đặt giờ mặc định cho cửa hàng chưa chỉnh.

## Lệnh tra cứu trong Telegram (V12.4)

1. Trong app, mục **Cloud Gateway & Thông báo**: điền Bot Token + Chat ID nhóm, bấm **💾 Lưu cấu hình**.
2. Bấm **🤖 Bật lệnh tra cứu Telegram** (Quản lý hoặc Admin, 1 lần). Worker gọi `setWebhook` của Telegram về `/api/telegram/webhook/<storeId>` kèm `secret_token` ngẫu nhiên (lưu ở `stores/<id>/notifyBotHook`, app không đọc được).
3. Trong nhóm gõ `/menu` (hoặc chọn **menu** từ nút Menu của Telegram) để hiện **bảng nút bấm**: `📊 Hôm nay`, `📅 Chọn ngày`, `👤 Tiền nộp NV` (chọn tên rồi chọn ngày), `⏳ Chưa chốt`, `⚖️ Lệch tháng`, `📈 Tổng tháng`, `📄 HĐ 098` (chọn ngày đã lập để xem Hóa đơn 098), `❓ Hướng dẫn`. Từ V13.2 Cron chỉ gửi 2 tin/ngày: tổng kết Ca 1 lúc 16:00 (biến `REMIND_CRON_HOUR_VN`/ cấu hình cửa hàng) và tổng kết 22:30. Từ V13.2 có thể tra cứu cả trong **chat riêng với bot** (có nút **☰ Menu** xanh cạnh khung chat; Telegram chỉ hiện nút này ở chat riêng): Quản lý nhắn riêng bot lệnh `/id` để lấy Telegram ID, điền vào ô **Telegram ID tra cứu riêng** trong app, lưu cấu hình rồi bấm lại nút ở bước 2. Chỉ ID đã cài mới được trả lời; chat riêng không nhận thông báo. Từ V13.1, `/menu` và nút **🤖 Bật lệnh tra cứu Telegram** còn gửi **bảng nút cố định dưới khung chat** (bấm biểu tượng bàn phím cạnh khung chat để ẩn/hiện). Bấm nút ở bảng này gửi chữ trên nút vào nhóm, nên bot phải là **Quản trị viên của nhóm** (hoặc tắt Privacy Mode trong BotFather) mới đọc được; app sẽ cảnh báo nếu chưa. Nút gửi qua `callback_query` nên vẫn chạy khi bot bật Privacy Mode trong nhóm. Bản V12.4 đã bật webhook trước đó cần bấm lại nút ở bước 2 để Telegram gửi cả sự kiện bấm nút.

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

Worker sao lưu toàn bộ `stores/<id>` (nén gzip) vào R2 lúc **03:00–03:59 giờ VN**, mỗi cửa hàng 1 file/ngày `hni23-backup/<storeId>/YYYY-MM-DD.json.gz`, giữ **30 ngày** gần nhất. Không cần máy Quản lý mở app.

Cách bật (1 lần):
1. Cloudflare Dashboard → **R2 Object Storage** → bật R2 (gói miễn phí 10 GB; Cloudflare có thể yêu cầu thêm thẻ thanh toán dù không tính phí).
2. API token dùng cho CI (`CLOUDFLARE_API_TOKEN`) cần thêm quyền **Workers R2 Storage: Edit**.
3. GitHub → Settings → Secrets and variables → Actions → **Variables**: thêm `R2_BACKUP` = `true` (tùy chọn `R2_BACKUP_BUCKET`, mặc định `hni23-backup`). Lần deploy Gateway kế tiếp sẽ tự tạo bucket và gắn binding `BACKUP_BUCKET`.

**Cảnh báo dung lượng:** sau mỗi lần sao lưu, Worker cộng dung lượng cả bucket. Khi đạt **80%** và **100%** của 10 GB (gói miễn phí R2), Worker nhắn vào nhóm Telegram/Zalo của cửa hàng (cần bật thông báo trong app), mỗi mức 1 lần/tháng.

Tùy chỉnh bằng biến Worker: `BACKUP_HOUR_VN` (giờ sao lưu), `BACKUP_KEEP_DAYS` (số ngày giữ), `BACKUP_QUOTA_GB` (ngưỡng cảnh báo, mặc định 10). `/api/health` có `hasBackupBucket` để kiểm tra.

**Diễn tập khôi phục (V14.2):** ngày 1 hằng tháng, ngay sau khi sao lưu, Worker tải lại file vừa lưu từ R2, giải nén, đọc từng ngày như khi khôi phục thật và so số tháng với dữ liệu đang chạy, rồi báo ✅ / 🚨 vào nhóm Telegram/Zalo (cần bật thông báo trong app). Mỗi tháng 1 lần.

**Báo cáo tuần (V14.2):** sáng thứ Hai từ 08:00 giờ VN, Worker gửi tổng phải nộp và tổng lệch theo từng NV của tuần trước (bật/tắt ở mục Thông báo trong app).

Khôi phục: tải file từ R2, giải nén (`gunzip`), lấy phần `data` rồi **Firebase Console → Realtime Database → stores/<id> → ⋮ → Import JSON** (ghi đè nhánh đó, nên tải bản sao lưu hiện tại trước khi import).
