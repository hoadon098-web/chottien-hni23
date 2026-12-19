# Chốt Tiền HNI23 — Mã nguồn & Quy trình Build

Dự án PWA hỗ trợ chốt tiền cuối ngày, đối chiếu báo cáo và đồng bộ Firebase Realtime Database cho cửa hàng **Viettel Store HNI23 (282 Minh Khai)**.

## Cấu trúc thư mục

- `src/` — Mã nguồn đã tách theo chức năng:
  - `src/html/` — Phần `<head>` (`head.html`) và toàn bộ giao diện / modal (`body.html`)
  - `src/css/` — CSS chia theo vai trò: `fonts.css`, `base/` (8 phần), `theme.css`, `features.css`, `phone.css`, `sync.css` — xem `src/css/README.md`
  - `src/js/` — Mã nguồn app. Từ `V18.0` toàn bộ là module ES trong `src/js/modules/` (điểm vào `main.js`, gom bằng esbuild); ngoài ra chỉ còn `app-version.js` (`APP_VERSION`), `00-store-switch-guard.js` và `09-ui-polish.js`. Xem `src/js/README.md`.
  - `src/toroi/` — Khung nhúng công cụ Tạo tờ rơi (`overlay.css`, `overlay.html`, `host.js`)
  - `src/config/` — Cấu hình nhúng (`embedded-data.json`, `cloud-config.json`)
  - `src/assets/` — Tệp tĩnh PWA (`manifest.webmanifest`, `toroi.b64`, `html2canvas.min.js`, 4 biểu tượng `.png`)
  - `src/firebase.rules.src.json` → `src/firebase.rules.json` — Nguồn macro và bản Rules bảo mật chuẩn cho Firebase Realtime Database (`scripts/gen_firebase_rules.py` sinh đồng bộ vào `src/firebase.rules.json` + `firebase.rules.json`, và `build.py` tự động bơm vào `#firebaseRulesPreview` trong app)
  - `src/sw.template.js` — Mẫu Service Worker (dùng chung 1 nguồn cho cả build script và tính năng tự xuất Web trong app)
- `worker/` — **Cloudflare Worker Gateway (`V21.1`)** (`hni23-gateway.js`, `wrangler.toml`) hỗ trợ Admin tạo/đặt lại mật khẩu trực tiếp không cần mở Console Firebase, gửi thông báo **Telegram / Zalo** chống trùng (`dedupeKey`), tra cứu Telegram webhook, tra cứu bí danh đăng nhập (`/api/auth/resolve-alias`) + xác thực Firebase App Check tùy chọn, và Cron Trigger tự tổng kết Ca 1 (`16:00`), cuối ngày (`22:30`), báo cáo tuần (Thứ Hai `08:00`) và sao lưu R2 phân mảnh theo tháng (`03:00`) theo giờ Việt Nam (`UTC+7`).
- `scripts/pipeline.py` & `.github/workflows/ci-deploy.yml` — Pipeline tự động **Build + Syntax Check + 17 Unit Test Suites + Playwright E2E + Đóng gói ZIP + Deploy** lên Cloudflare Workers Assets / Cloudflare Worker / Netlify.
- `tests/*.test.js` — Bộ **17 unit test suites Node** (`core`, `m1-card-ckdv-claims`, `m1-parsers-xlsx`, `m1-reconcile-fixtures`, `m1-staff-matching`, `m2-auth-security-config`, `m2-ccq-kiosk-history`, `m2-lock-late-rules`, `m2-month-reset`, `m2-staff-slot-sync`, `m3-ui-state`, `m5-cloud-admin-coverage`, `m5-core-print-coverage`, `m5-reports-mutations-coverage`, `m6-manager-shared-loop`, `m6-nopday-debt`, `worker-gateway`, chạy qua `node --test`) và bộ kiểm thử E2E Playwright (`tests/e2e/`).
- `build.py` — Script build bằng **Python 3 thuần** ghép `src/` thành đúng **13 file PWA** (10 file nền gồm `index.html`, `sw.js`, `hni-fonts.css`, `toroi.b64`, `html2canvas.min.js`, `manifest.webmanifest`, 4 biểu tượng `.png` + 3 gói JS tải lười `chunk-reports.js`, `chunk-export.js`, `chunk-admin.js` kèm bản nén gzip dự phòng để chạy 100% offline `file://`; `--minify` thu gọn JS cho bản phát hành, xem bên dưới), kiểm tra cú pháp JS/JSON (bao gồm `worker/hni23-gateway.js`), kiểm tra CSP, kiểm tra `HUONG_DAN_SU_DUNG.md` và chạy tự động tất cả 17 bộ Node unit test.
- `firebase.rules.json` — Bản Rules xuất ra ở thư mục gốc để tiện copy/publish lên Firebase Console (đã bổ sung `notifySecrets`, `notifyQueue`, `notifySent`).
- `HUONG_DAN_SU_DUNG.md` — Tài liệu hướng dẫn sử dụng chi tiết cho Nhân viên quầy, Quản lý cửa hàng và Admin (*tài liệu sống*: luôn cập nhật kèm mỗi khi thay đổi giao diện, nút bấm, phân quyền hoặc cách dùng).
- `HUONG_DAN_NHAN_VIEN.md` — Bản hướng dẫn nhanh 1 trang để in/dán tại quầy cho Nhân viên.
- `CHANGELOG.md` — Lịch sử các phiên bản cũ (`V19.3` trở về trước); `README.md` giữ các bản mới nhất (`V19.4+`).

## Cách build & chạy kiểm thử

Cài đặt dependencies 1 lần cho cả 4 thư mục Node (`tools/minify`, `tools/lint`, `tests/e2e`, `tests/rules`) bằng script bootstrap:

```bash
./scripts/bootstrap.sh
```

*(Hoặc chạy thủ công `npm ci` lần lượt tại 4 thư mục `tools/minify`, `tools/lint`, `tests/e2e`, `tests/rules`; để chạy E2E Playwright cần cài thêm Python `playwright` + Chromium `python3 -m playwright install --with-deps chromium`, và chạy `tests/rules` cần Java 25 cho Firebase Emulator.)*

Các lệnh build và kiểm tra chất lượng:

```bash
# 1. Build gói web_<APP_VERSION>/, gom worker/hni23-gateway.js, kiểm tra cú pháp/CSP & chạy 17 bộ Node unit test
python3 build.py
python3 build.py --minify   # Bản phát hành thu gọn JS bằng esbuild
TZ=Asia/Ho_Chi_Minh node --test tests/*.test.js

# 2. Kiểm tra công cụ phát hành Python (đọc ghi chú từ README.md / CHANGELOG.md, kiểm tra đồng bộ phiên bản)
python3 -m unittest discover -s tests/scripts -v
python3 scripts/release_tools.py check-version
python3 scripts/release_tools.py release-notes --version V21.1

# 3. Kiểm tra tĩnh, kiến trúc (luật A–I), CSS guard, kiểu dữ liệu (TypeScript/JSDoc) & độ phủ unit test
(cd tools/lint && node lint.mjs && node architecture.mjs && node css-guard.mjs && node typecheck.mjs && node coverage.mjs)

# 4. Kiểm thử Firebase Realtime Database Rules trên Emulator (cần Java 25)
(cd tests/rules && npm test)

# 5. Chạy E2E Playwright & pipeline đầy đủ (build minify + E2E smoke + đóng gói ZIP vào dist/)
python3 tests/e2e/run_e2e.py --tier 9
python3 scripts/pipeline.py --minify --e2e-smoke --package --out-dir dist
```

`build.py` (cả khi có và không có `--minify`) dùng `esbuild` trong `tools/minify/` để gom module ES (`src/js/modules/`) và Worker (`worker/src/`); riêng `--minify` thu gọn thêm JS nội tuyến (chỉ bỏ khoảng trắng & chú thích, giữ nguyên tên hàm/biến, giảm ~10% dung lượng) dùng cho bản phát hành CI. Khi cần gỡ lỗi theo số dòng, build không có `--minify`.

Kết quả build mặc định nằm trong thư mục `web_<APP_VERSION>/` (hiện tại là `web_V21.1/`), gồm đúng **13 file PWA**:
`index.html`, `sw.js`, `hni-fonts.css`, `toroi.b64`, `html2canvas.min.js`, `manifest.webmanifest`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `chunk-reports.js`, `chunk-export.js`, `chunk-admin.js`.

Có thể mở trực tiếp `web_<APP_VERSION>/index.html` trên máy (qua `file://`) hoặc đưa cả thư mục lên Cloudflare Workers Assets / Cloudflare Pages / Netlify Drop / hosting HTTPS.

## Thứ tự triển khai bản mới không gián đoạn

1. Đưa thư mục `web_<APP_VERSION>/` (VD `web_V20.4/`) lên web/hosting (hoặc chạy pipeline tự động `.github/workflows/ci-deploy.yml`).
2. Rules Firebase được **deploy tự động** bởi job `deploy-firebase` trong `.github/workflows/ci-deploy.yml` mỗi khi push lên `master` có thay đổi `src/firebase.rules.json` / `firebase.json` (cần secret `FIREBASE_SERVICE_ACCOUNT`, xem mục *Tự động deploy Firebase* bên dưới). Cách thủ công: vào **Firebase Console → Realtime Database → Rules**, bấm nút **📋 Copy Rules Firebase** trong app (hoặc copy từ `firebase.rules.json`) rồi dán đè & **Publish** (bổ sung nhánh `notifySecrets`, `notifyQueue`, `notifySent` và `mustChangePw`).
3. *(Tùy chọn khuyến nghị)* Deploy `worker/hni23-gateway.js` lên Cloudflare Workers theo hướng dẫn `worker/README.md`, sau đó dán URL Worker vào **Cấu hình & Phân quyền → ⚡ Cloud Gateway & Thông báo tự động** để bật tạo/đặt lại MK không cần Console và Cron báo cáo cuối ngày UTC+7.

## Tự động hóa trong CI (V12.4)

- **Chặn quên nâng số:** PR có sửa `src/` hoặc `worker/` mà `APP_VERSION` không cao hơn nhánh gốc thì CI báo lỗi. Số phiên bản ở app, `worker/hni23-gateway.js` và `worker/package.json` phải khớp nhau (`scripts/release_tools.py check-version`).
- **Link xem thử cho mỗi PR:** CI tải bản build lên Cloudflare dưới dạng phiên bản xem thử (`wrangler versions upload --preview-alias pr-<số>`), bản chính thức giữ nguyên, rồi ghi link vào PR. Từ V14.2 bản xem thử **không dùng dữ liệu Firebase thật** (project thử riêng qua biến `PREVIEW_FIREBASE_CONFIG`, hoặc chỉ lưu trên máy).
- **Kiểm tra trang thật sau deploy:** mở trang chính, `sw.js` (và `/api/health` của Gateway nếu vừa deploy) tới khi đúng số phiên bản mới, tối đa ~2 phút. Sai thì tự `wrangler rollback` về bản trước và báo lỗi.
- **Bản phát hành GitHub:** deploy thành công trên `master` thì tự tạo tag + Release `V<số>` kèm 2 file zip, ghi chú lấy từ mục *Điểm mới* trong `README.md` (hoặc `CHANGELOG.md` với các bản cũ; mỗi số chỉ tạo 1 lần).
- **E2E tự chạy lại bài lỗi 1 lần** (`run_e2e.py --retries 1`): đạt khi chạy lại thì ghi là *FLAKY* (chập chờn) thay vì làm hỏng cả lần chạy.
- **Tự cập nhật thư viện:** Dependabot mở PR hằng tuần cho GitHub Actions và công cụ build/test; workflow `weekly-checks.yml` mỗi thứ Hai kiểm tra Firebase JS SDK có bản mới thì mở issue nhắc.
- **Báo Telegram:** thêm secret `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` trong GitHub Actions để nhận tin khi deploy xong hoặc khi CI/test hằng tuần lỗi. Thiếu secret thì bỏ qua.
- **Sao lưu Firebase lên R2:** xem `worker/README.md`.

Biến tùy chọn (GitHub Actions → Variables): `WEB_URL`, `GATEWAY_URL` (địa chỉ dùng để kiểm tra sau deploy), `CLOUDFLARE_WEB_WORKER`, `R2_BACKUP`, `R2_BACKUP_BUCKET`, `PREVIEW_FIREBASE_CONFIG` (V14.2: JSON cấu hình project Firebase thử cho bản xem thử PR).

## Tự động deploy Firebase

- `firebase.json` + `.firebaserc` trỏ tới project `chot-tien-hni23`, Rules lấy từ `src/firebase.rules.json` (nguồn gốc, `build.py` chép ra `firebase.rules.json` ở gốc).
- Job `deploy-firebase` chạy sau khi build + test đạt, chỉ khi push lên `master` có đổi file Firebase (`src/firebase.rules.json`, `firebase.rules.json`, `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`, `storage.rules`) hoặc khi chạy tay workflow với `deploy_target` = `firebase` / `all`.
- Job tự deploy mọi phần có khai báo trong `firebase.json` (`database` Rules; `firestore`, `storage` nếu sau này thêm). Cấu hình Authentication (Email/Password) KHÔNG deploy tự động: `firebase deploy --only auth` đòi service account có quyền bật API (`serviceusage.services.enable`), quá rộng cho CI; chỉnh Auth trên Firebase Console.
- Cần secret GitHub `FIREBASE_SERVICE_ACCOUNT` = nội dung file JSON khóa service account (Firebase Console → Project settings → Service accounts → Generate new private key). Thiếu secret thì job chỉ cảnh báo và bỏ qua.

## Tự động deploy Netlify (V14.4)

- **Netlify cần duyệt:** push lên `master` chỉ tự deploy Cloudflare. Muốn lên Netlify: GitHub → Actions → *HNI23 Build, Test & Deploy* → *Run workflow* (nhánh `master`), chọn `deploy_target` = `netlify` (chỉ Netlify) hoặc `all`. Job `deploy-netlify` dùng đúng bản build đã test (đã thu gọn JS) và cùng file `_headers` bảo mật.
- Lỗi ở Netlify **không** làm hỏng deploy Cloudflare / Firebase / bản phát hành (2 job độc lập).
- Sau deploy, job mở trang Netlify tới khi đúng số phiên bản mới (tối đa ~2 phút). Sai thì tự khôi phục bản Netlify trước đó (API `restore`) và báo lỗi.
- Cần 2 secret GitHub: `NETLIFY_AUTH_TOKEN` (Netlify → User settings → Applications → Personal access tokens) và `NETLIFY_SITE_ID` (Netlify → Project configuration → Project ID). Thiếu secret thì job bỏ qua. Biến tùy chọn `NETLIFY_URL` (mặc định `https://hni23.netlify.app`).
- Gateway cho phép thêm tên miền `https://hni23.netlify.app` (`ALLOWED_ORIGINS` trong `worker/wrangler.toml`). Đăng nhập Firebase trên tên miền Netlify cần thêm `hni23.netlify.app` vào **Firebase Console → Authentication → Settings → Authorized domains**.

## Bảo mật Firebase API Key (HTTP Referrer) & App Check (tùy chọn)

Cấu hình trong `src/config/cloud-config.json` (được nhúng vào `#hni23-cloud-config`) là thông tin kết nối Web SDK công khai của Firebase. Bảo mật dữ liệu thực tế dựa trên Firebase Authentication kết hợp `src/firebase.rules.json`; tuy nhiên nên khóa Browser API Key theo HTTP Referrer để bảo vệ hạn mức (quota) và chặn trang web lạ dùng lại API Key của dự án:

1. **Khóa HTTP Referrer trên Google Cloud Console** (`APIs & Services → Credentials` → Browser key của project `chot-tien-hni23`):
   - **Application restrictions → Websites (HTTP referrers):** thêm các địa chỉ chính thức:
     - `https://chottien.hni23.workers.dev/*`
     - `https://hni23.netlify.app/*`
     - `https://chot-tien-hni23.firebaseapp.com/*`
     - *(Chỉ thêm khi cần test local nối Firebase thật:)* `http://localhost:*/*` và `http://127.0.0.1:*/*`
     - *(Bản xem thử PR nên dùng project thử riêng qua biến `PREVIEW_FIREBASE_CONFIG` thay vì mở wildcard cho domain preview.)*
   - **API restrictions → Restrict key:** giới hạn đúng các API cần dùng: `Identity Toolkit API`, `Token Service API`, `Firebase Realtime Database API` (và `Firebase Installations API`, `Firebase App Check API` nếu bật App Check).
   - **Lưu ý khi chạy `file://` offline:** mở file HTML trực tiếp từ ổ cứng (`file://`) không gửi HTTP `Referer` dạng `https://...`, nên khi khóa HTTP Referrer chỉ các địa chỉ HTTPS hợp lệ (hoặc app PWA cài từ web) mới gọi được Cloud; chế độ offline thuần trên `file://` vẫn hoạt động bình thường.
   - Kiểm tra **Firebase Console → Authentication → Settings → Authorized domains** có `chottien.hni23.workers.dev` và `hni23.netlify.app`, đồng thời tắt **User actions → Enable create (sign-up)** khi đã vận hành tạo/đặt lại tài khoản qua Cloudflare Worker Gateway.
2. **Firebase App Check (tùy chọn, tương thích ngược):**
   - Có thể đăng ký ứng dụng Web trong **Firebase Console → App Check** với **reCAPTCHA v3** hoặc Enterprise cho các domain HTTPS chính thức để lấy Site Key.
   - **Ghi chú tương thích ngược:** App Check là **tùy chọn** — các bản triển khai hiện tại **chưa cấu hình / chưa bật App Check vẫn hoạt động hoàn toàn bình thường (no-op)** không bị gián đoạn. Chỉ bật **Enforce** trên Firebase Console (Realtime Database / Authentication) sau khi đã cấu hình đầy đủ Site Key cho môi trường HTTPS và xác nhận không dùng đăng nhập Cloud qua `file://`.

## Điểm mới V21.1

- **E2E không dùng Site Key App Check thật:** từ V21.0 bản build gắn sẵn Site Key, làm 3 bài trong lượt E2E đầy đủ lỗi (`T10-F35-T1-03` thấy App Check vẫn nạp khi "chưa có khóa"; `T1-F18-01`, `T2-F13-03` chậm vì Firebase giả phải chờ mã App Check). `harness.py` giờ luôn viết lại cấu hình Cloud nhúng và bỏ `appCheckSiteKey`; bài nào cần App Check tự đặt khóa giả qua `cloud_config_overrides`. App không đổi.

## Điểm mới V21.0

- **Sửa lượt E2E đầy đủ hằng tuần bị hỏng:** khi chạy song song nhiều worker (`--workers 2`), `run_e2e.py` thiếu Tier 11 trong bảng tra nên báo `KeyError: 11` sau khi 388 bài Tier 1–10 đã đạt. Danh sách tier giờ khai báo một chỗ (`TIER_MODULES`) dùng chung cho chạy tuần tự và song song.
- **Firebase JS SDK 13.5.1** (từ 13.4.0); test Rules trên Emulator dùng cùng bản.
- **Thư viện dùng cho test không còn cảnh báo bảo mật:** `tests/rules` lên `firebase-tools` 16.0.1 (cần Java 25 cho Emulator, CI đã đổi), `firebase` 13.5.1; `tests/rules` và `tools/lint` ép `glob` 15 / `minimatch` 11 (`npm audit` = 0). Các thư viện này không nằm trong app.
- **Bật Firebase App Check bằng Fraud Defense (reCAPTCHA Enterprise):** Firebase đã ngừng nhận khóa reCAPTCHA v3 mới, nên app mặc định dùng `ReCaptchaEnterpriseProvider` (khóa v3 cũ vẫn dùng được với `appCheckProvider: "v3"`). Site Key đã gắn sẵn trong `src/config/cloud-config.json`. Firebase đang ở chế độ theo dõi (chưa Enforce).
- **Gateway bật Firebase App Check chế độ mềm** (`APP_CHECK_ENFORCE = "soft"`, `FIREBASE_PROJECT_NUMBER` trong `worker/wrangler.toml`): yêu cầu không kèm mã App Check vẫn được phục vụ, kèm mã sai thì bị chặn. Bật bắt buộc sau khi app đã có Site Key và mọi máy gửi mã hợp lệ.

## Điểm mới V20.5

- **Tờ rơi SP trọng điểm (công cụ V1.0.4):** đọc được cột KM của bảng định giá mẫu mới (cột "Nội dung KM hiển thị" gộp nhiều cột con, không còn chữ "giấy/BGG/Web") — lấy cột con đầu tiên ngay sau cột Giá khuyến mại. Bảng có dòng sản phẩm sát nhau (VD nhóm Samsung Flashsale) không còn dồn KM của nhiều máy vào một máy hay nối tên 2 máy với nhau: từng dòng chữ được gán về sản phẩm có giá gần nhất. **Ô KM gộp chung nhiều dòng SP** (VD bảng CT nội bộ/Công đoàn viên: 1 ô cho cả 15 máy iPhone; bảng tháng: nhóm iPhone 18 Pro Max màu Đỏ Burgundy) giờ chia đủ cho mọi máy trong ô. Đầu mục viết hoa ("THANH TOÁN/TRẢ GÓP:", "KM MUA KÈM:") tách thành dòng riêng; bỏ gạch đầu dòng kép "--"; giữ mã máy hãng khác ở cuối tên (Vietmap S720, Havit TW947). Đã thử với 5 bảng định giá 16/12, 17/12, 18/12, tháng 12 V4 và CT nội bộ T12: mọi SP có KM trong PDF đều có Nội dung.
- **E2E Tier 11 cho các tính năng V20.0–V20.3** (`tests/e2e/tier11_v20.py`, 9 bài, chạy trên giao diện thật): QL gán / chuyển / gỡ khoản Thẻ chưa vào bảng, nút `＋ Nạp cho <NV>` và `Nạp nhanh theo tên thu ngân`, gán khoản `CK DV` + lọc chưa gán / trùng + tìm theo tên NV, thanh `📄 BC mới nhất` áp báo cáo ERP đã đẩy quá 15 phút, Kiểm tra 31 ngày chỉ hiện ghi chú QL, `Đăng nhập lần cuối` trong Phân quyền, hôm nộp 2 lần (giấy nộp chỉ chia phần còn lại), 2 máy QL cùng mở không còn vòng đồng bộ liên tục (bài này báo lỗi ngay nếu bỏ bản sửa V20.3), chip Cloud trên điện thoại hiện trọn chữ.
- **E2E rút gọn trên mỗi PR chạy thêm 8 bài Tier 10** (SW, 13 file PWA, giờ VN, App Check, gói JS tải lười online/offline, CSP — ngoài 5 bài F24 vốn đã chạy) và **toàn bộ Tier 11** (~2 phút). Danh sách ở `E2E_SMOKE_TIER10_IDS` trong `scripts/pipeline.py`; `run_e2e.py` có thêm tham số `--ids` chạy đúng danh sách ID.
- **Test không còn ghi cứng số phiên bản:** `tests/core.test.js` và `tests/worker-gateway.test.js` đọc số từ `src/js/app-version.js` (`readAppVersion()` trong `tests/helpers/src-files.js`). Nâng phiên bản không phải sửa test nữa; việc khớp số giữa app / Worker / package.json vẫn do `release_tools.py check-version` kiểm.
- **Nút `Đang đăng nhập` trong bảng Cloud dùng chấm xanh vẽ bằng CSS** thay emoji 🟢 (sót từ V20.3), máy tính cũ không còn hiện ô vuông.

## Điểm mới V20.4

- **Ô chọn tháng / năm / Lịch trên điện thoại gọn hơn:** bỏ khung viền ngoài (chỉ còn 3 ô), số tháng căn giữa (mũi tên chọn vẽ lại bằng CSS), 3 ô và khung logo cùng cao 44px. Máy tính giữ nguyên.

## Điểm mới V20.3

- **Sửa lỗi đồng bộ liên tục khi mở 2 máy Quản lý cùng lúc** (VD máy tính + điện thoại): bản `dayShared` do máy QL ghi cho NV (`byManager: true`) không còn được máy QL khác gộp vào (dữ liệu gốc đã có ở `days/$dk`). Trước đây mỗi lần gộp làm đổi `sharedMergedAt` → máy đó đẩy lại → ghi `dayShared` mới → máy kia lại gộp… thành vòng "Đang gửi… / ☁️ Cập nhật trực tiếp Báo cáo Ngày …" cứ 2 giây một lần. Test `tests/m6-manager-shared-loop.test.js`.
- **Chấm xanh "N online" / "Đang online"** vẽ bằng CSS (`.st-dot`) thay emoji 🟢🟠⚪ — trình duyệt máy tính cũ không có font emoji màu nên hiện ô vuông.
- **Nút trạng thái Cloud trên điện thoại** luôn đủ rộng để hiện trọn "Đã đồng bộ / Đang gửi… / Chờ gửi N" (trước bị cắt còn "Đã đồng b"); "Tổng tháng" và "Chuyển sang NV" tự xuống dòng để nhường chỗ.

## Điểm mới V20.2

- **Giấy nộp MB hôm nộp 2 lần:** `calcDay` tách số đã nộp trước (`nopDay_ERP + nopDay_DV`, cộng cả các ngày trong chuỗi gộp công nợ) ra khỏi tổng tờ bằng `autoSplit` (`depositedDenoms`), rồi chia giấy nộp theo phần còn lại (`splitTargetBM/DV` = Tổng công nợ đã trừ). Mục V hiện dòng ghi rõ số tờ đã tách. Nộp gộp nhiều ngày dùng chung `removeDepositedFromPool`. Tổng tháng cộng lần nộp trước vào tiền nộp thực tế BM/DV; Đối chiếu sao kê thêm khoản "nộp trước trong ngày" (khớp tiền vào cùng ngày). Bộ test `tests/m6-nopday-debt.test.js` thêm 4 tình huống giấy nộp / sao kê.

## Điểm mới V20.1

- **Kiểm tra nhanh 31 ngày:** cột **Ghi chú ca** với tài khoản Quản lý/Admin chỉ hiện ghi chú của Quản lý, không còn hiện ghi chú của nhân viên (tài khoản NV vẫn chỉ thấy ghi chú của chính mình).
- **Cấu hình & Phân quyền:** mỗi tài khoản trong danh sách quyền hiện thêm dòng **🕒 Đăng nhập lần cuối** (giờ:phút ngày/tháng/năm, giờ Việt Nam). App ghi mốc này vào `stores/<id>/lastLogin/<uid>` mỗi lần tài khoản vào app; tài khoản chưa vào app từ bản này thì lấy tạm từ danh sách thiết bị 7 ngày gần nhất. Rules Firebase thêm nhánh `lastLogin` (mỗi TK chỉ ghi của chính mình, chỉ Quản lý/Admin đọc & xóa).
- **Sửa lỗi đồng bộ mất lần sửa thứ 2 của NV:** khi QL gộp số của NV, `stampManagerMergedTimestamps` trước đây đánh dấu `slotMergedAt` bằng giờ hiện tại của máy QL, nên bản NV mới hơn ghi lên đúng lúc đó (QL chưa đọc) bị coi là đã gộp và bị xóa. Nay nếu QL đã đọc bản NV trên Cloud thì chỉ đánh dấu đúng mốc của bản NV đó. Hết lỗi E2E chập chờn `T3-15` / `T6-01`.
- **Mục IV — Tiền nộp trong ngày:** 2 ô *Tiền nộp N-1 ERP / DV 098* (trước đây chỉ để ghi nhớ, không tham gia tính toán) đổi thành **Tiền nộp trong ngày ERP / 098** (trường mới `nopDay_ERP` / `nopDay_DV`, chỉ lưu khi khác 0). Số nhập vào được trừ vào **Tổng công nợ** cuối ngày đó (`calcDay().totalDebtERP/DV`) cho hôm đi nộp tiền 2 lần, và `N-1` tự động của ngày nghỉ kế sau (T7 không nộp / CN / lễ) cũng chỉ dồn phần chưa nộp; có dòng hướng dẫn ngay dưới 2 ô. Bỏ nút *⚡ Điền nộp N-1 từ hôm qua*. Số cũ ở trường `nopN1_*` vẫn giữ trong dữ liệu nhưng không hiện và không ảnh hưởng tính toán. Xuất Excel đổi cột thành *Đã nộp trong ngày*.

## Điểm mới V20.0

- **Quản lý gán trực tiếp từng khoản Thẻ (`#cardPickModal`)**: thêm nút **Gán nhanh theo gợi ý tên trên bill**, dropdown **Gán NV / Chuyển NV**, **Gán hàng loạt tất cả khoản khớp tên**, **Gỡ khỏi NV** về danh sách chờ, bộ lọc **Chỉ xem khoản chưa gán**, và nút **Nạp lại file báo cáo thẻ**. Tự lưu danh sách khoản thẻ (`cardPool`) ngay cả khi file nạp chưa khớp nhân sự nào.
- **Quản lý gán & lọc khoản CK DV (`#ckDvDetailModal` & bảng ngày)**: ô hiển thị badge số khoản trên dòng CK DV để mở nhanh, nút **👤 Gán NV** trên tiêu đề dòng CK DV, bộ lọc **Chỉ hiện khoản chưa gán / trùng**, tìm kiếm cả theo **tên NV đã gán**, và luôn hiển thị đầy đủ 9 ô `NV1..NV9` ngay cả khi chưa cấu hình tên.
- **Báo cáo đẩy lên cuối cùng trong ngày cho Quản lý**: thanh báo cáo ngay dưới khu upload hiển thị file **Bán hàng (ERP) / Thẻ / BCCS / CK DV** mới nhất kèm người đẩy, thời gian và nút áp dụng/xem thẳng không giới hạn 15 phút; mở rộng đồng bộ đám mây `dayShared` (`cardPool`, `ckDvReport`, `sharedReports`, `bccsCcqItems`) và nhắc việc Quản lý (`mgrTodo`) cho các khoản thẻ chưa gán.

## Điểm mới V19.5

- **Tài liệu, Bootstrap & Changelog (`M1`):** Đã thêm `./scripts/bootstrap.sh` cài đủ 4 thư mục `npm ci` (`tools/minify`, `tools/lint`, `tests/e2e`, `tests/rules`); tách lịch sử các bản cũ (`V19.3` trở về trước) sang `CHANGELOG.md` và cập nhật `scripts/release_tools.py` đọc `README.md` trước rồi fallback sang `CHANGELOG.md`; đồng bộ tài liệu vận hành (`README.md`, `worker/README.md`, `HUONG_DAN_SU_DUNG.md`, `HUONG_DAN_NHAN_VIEN.md`) và bổ sung hướng dẫn khóa HTTP Referrer API Key & App Check tùy chọn.
- **Tối ưu Service Worker & Cứng hóa Cloudflare Worker (`M2`):** Đã tách cache bền vững `EXTRAS_CACHE` theo mã nội dung cho `toroi.b64` và `html2canvas.min.js` (nạp theo nhu cầu, không tải lại ~1 MB khi nâng phiên bản PWA); bật `[observability]` + `[placement] mode = "smart"` trong `worker/wrangler.toml`; cứng hóa `verifyGatewayCaller` (đọc song song `kick` + `roles`, fail-closed khi lỗi RTDB, kiểm tra `validSince` & `auth_time`), chống race condition ghi `notifyRate` / `notifySent` bằng ETag CAS, sửa `mergeCronDay` giữ ca NV chưa gộp ở slot trống mà vẫn bảo vệ slot đã có dữ liệu Quản lý, chuyển `timingSafeEqualStr` sang SHA-256 cố định độ dài; nâng sao lưu R2 lên định dạng `split-v2` theo từng tháng (loại bỏ `backups/`, `backupIndex/`, `aliasRate/`), giữ nguyên webhook secret cũ khi `setWebhook` lỗi và chỉ ghi nhận `notifySent` khi diễn tập khôi phục đọc được cấu hình và gửi tin thành công.
- **Tra cứu bí danh & App Check tùy chọn (`M2` / `M4`):** Đã thêm endpoint `POST /api/auth/resolve-alias` với giới hạn tần suất 2 tầng (bộ nhớ isolate theo IP toàn cục + CAS RTDB theo shard 64-bit, hoàn quota IP khi `aliasKey` cạn hoặc thua cuộc đua đồng thời, kiểm tra `ALLOWED_STORE_IDS` / cửa hàng tồn tại trước khi ghi `aliasRate`) và xác thực Firebase App Check tùy chọn qua JWKS (`strict` / `soft` / `off`, giữ nguyên tương thích ngược no-op khi chưa bật).
- **Biên dịch Firebase Rules dùng macro (`M3`):** Đã tách nguồn `src/firebase.rules.src.json` biên dịch qua `scripts/gen_firebase_rules.py` ra `src/firebase.rules.json` và `firebase.rules.json` (có kiểm tra khớp trong `build.py` & CI, kèm bộ test Firebase Emulator tại `tests/rules/`).
- **Chuẩn hóa giờ Việt Nam, Kiểm tra kiểu & Độ phủ (`M4`):** Đã chuẩn hóa toàn bộ tính toán lịch / ngày khóa sổ theo múi giờ Việt Nam (`UTC+7`, độc lập múi giờ máy); mở rộng `typecheck.mjs` với `noImplicitAny` cho đủ 15 module thuần (`TYPED_FILES`) và `tsconfig.worker.json` cho toàn bộ `worker/src/`; đo độ phủ `c8` cho cả app lẫn Worker; bổ sung tự động dọn nhánh `history` và `conflicts` cũ quá hạn lưu trữ.
- **Tách khối JS tải lười & Độ tin cậy (`M5` + Tier 5 / Tier 10):** Đã tách 3 gói JS tải lười (`chunk-reports.js`, `chunk-export.js`, `chunk-admin.js`) giúp giảm kích thước khởi động ban đầu, đồng thời nhúng bản nén gzip dự phòng trong `index.html` để giữ nguyên 100% chế độ offline `file://` và xuất đủ bộ 13 file Web PWA; sửa đồng bộ nén tháng cũ (`pruneOldMonthData`) giữ nguyên mốc gộp 3 chiều khi lỗi mạng và đồng bộ khóa `loginAlias` khi đặt lại / bắt đổi mật khẩu; tính `TIỀN CHI` trong dòng `Tổng cộng` khi đối chiếu thẻ nhiều file; xét lịch nộp Thứ 7 tháng kế tiếp, tách `crmByDay` theo tài khoản, tính CRM Bán máy & CRM đầu tháng sau khi đối chiếu tiền nộp ngân hàng; loại trừ thư mục/file tạm khỏi `CPY_<VER>.zip` và bổ sung đầy đủ bộ unit test + E2E Playwright Tier 10.

## Điểm mới V19.4

- Sửa unit test hỏng từ 23h tới 24h giờ VN (từ V19.0 NV tự khóa sổ lúc 23h): ghim đồng hồ trong sandbox test lúc 12:00 giờ VN. Không đổi mã app.

## Lịch sử phiên bản cũ hơn

Lịch sử phát hành từ `V19.3` trở về trước đã được tách sang [`CHANGELOG.md`](CHANGELOG.md).
