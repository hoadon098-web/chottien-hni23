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
- `worker/` — **Cloudflare Worker Gateway (`V21.3`)** (mã nguồn `worker/src/`, `wrangler.toml`; `hni23-gateway.js` là bản gom tự sinh, không lưu trong repo) hỗ trợ Admin tạo/đặt lại mật khẩu trực tiếp không cần mở Console Firebase, gửi thông báo **Telegram / Zalo** chống trùng (`dedupeKey`), tra cứu Telegram webhook, tra cứu bí danh đăng nhập (`/api/auth/resolve-alias`) + xác thực Firebase App Check tùy chọn, và Cron Trigger tự tổng kết Ca 1 (`16:00`), cuối ngày (`22:30`), báo cáo tuần (Thứ Hai `08:00`), tóm tắt lỗi trên các máy (`08:00`, khi bật) và sao lưu R2 phân mảnh theo tháng (`03:00`) theo giờ Việt Nam (`UTC+7`).
- `scripts/pipeline.py` & `.github/workflows/ci-deploy.yml` — Pipeline tự động **Build + Syntax Check + 18 Unit Test Suites + Playwright E2E + Đóng gói ZIP + Deploy** lên Cloudflare Workers Assets / Cloudflare Worker / Netlify.
- `tests/*.test.js` — Bộ **18 unit test suites Node** (`core`, `m1-card-ckdv-claims`, `m1-parsers-xlsx`, `m1-reconcile-fixtures`, `m1-staff-matching`, `m2-auth-security-config`, `m2-ccq-kiosk-history`, `m2-lock-late-rules`, `m2-month-reset`, `m2-staff-slot-sync`, `m3-ui-state`, `m5-cloud-admin-coverage`, `m5-core-print-coverage`, `m5-reports-mutations-coverage`, `m6-manager-shared-loop`, `m6-nopday-debt`, `m7-pure-robustness`, `worker-gateway`, chạy qua `node --test`) và bộ kiểm thử E2E Playwright (`tests/e2e/`).
- `build.py` — Script build bằng **Python 3 thuần** ghép `src/` thành đúng **13 file PWA** (10 file nền gồm `index.html`, `sw.js`, `hni-fonts.css`, `toroi.b64`, `html2canvas.min.js`, `manifest.webmanifest`, 4 biểu tượng `.png` + 3 gói JS tải lười `chunk-reports.js`, `chunk-export.js`, `chunk-admin.js` kèm bản nén gzip dự phòng để chạy 100% offline `file://`; `--minify` thu gọn JS cho bản phát hành, xem bên dưới), kiểm tra cú pháp JS/JSON (bao gồm `worker/hni23-gateway.js` do build gom từ `worker/src/`), kiểm tra CSP, kiểm tra ngân sách dung lượng (`tools/size-budget.json`, khi `--minify`), kiểm tra `HUONG_DAN_SU_DUNG.md` và chạy tự động tất cả 18 bộ Node unit test.
- `firebase.rules.json` — Bản Rules xuất ra ở thư mục gốc để tiện copy/publish lên Firebase Console (đã bổ sung `notifySecrets`, `notifyQueue`, `notifySent`).
- `HUONG_DAN_SU_DUNG.md` — Tài liệu hướng dẫn sử dụng chi tiết cho Nhân viên quầy, Quản lý cửa hàng và Admin (*tài liệu sống*: luôn cập nhật kèm mỗi khi thay đổi giao diện, nút bấm, phân quyền hoặc cách dùng).
- `HUONG_DAN_NHAN_VIEN.md` — Bản hướng dẫn nhanh 1 trang để in/dán tại quầy cho Nhân viên.
- `CHANGELOG.md` — Lịch sử các phiên bản cũ (`V21.0` trở về trước); `README.md` chỉ giữ 3 bản mới nhất.

## Cách build & chạy kiểm thử

Cài đặt dependencies 1 lần cho cả 4 thư mục Node (`tools/minify`, `tools/lint`, `tests/e2e`, `tests/rules`) bằng script bootstrap:

```bash
./scripts/bootstrap.sh
```

*(Hoặc chạy thủ công `npm ci` lần lượt tại 4 thư mục `tools/minify`, `tools/lint`, `tests/e2e`, `tests/rules`; để chạy E2E Playwright cần cài thêm Python `playwright` + Chromium `python3 -m playwright install --with-deps chromium`, và chạy `tests/rules` cần Java 25 cho Firebase Emulator.)*

Các lệnh build và kiểm tra chất lượng:

```bash
# 1. Build gói web_<APP_VERSION>/, gom worker/hni23-gateway.js, kiểm tra cú pháp/CSP & chạy 18 bộ Node unit test
python3 build.py
python3 build.py --minify   # Bản phát hành thu gọn JS bằng esbuild
TZ=Asia/Ho_Chi_Minh node --test tests/*.test.js

# 2. Kiểm tra công cụ phát hành Python (đọc ghi chú từ README.md / CHANGELOG.md, kiểm tra đồng bộ phiên bản)
python3 -m unittest discover -s tests/scripts -v
python3 scripts/release_tools.py check-version
python3 scripts/release_tools.py release-notes --version V21.3

# 3. Kiểm tra tĩnh, kiến trúc (luật A–I), CSS guard, kiểu dữ liệu (TypeScript/JSDoc) & độ phủ unit test
(cd tools/lint && node lint.mjs && node architecture.mjs && node css-guard.mjs && node typecheck.mjs && node coverage.mjs)

# 4. Kiểm thử Firebase Realtime Database Rules trên Emulator (cần Java 25)
(cd tests/rules && npm test)

# 5. Chạy E2E Playwright & pipeline đầy đủ (build minify + E2E smoke + đóng gói ZIP vào dist/)
python3 tests/e2e/run_e2e.py --tier 9
python3 scripts/pipeline.py --minify --e2e-smoke --package --out-dir dist
```

`build.py` (cả khi có và không có `--minify`) dùng `esbuild` trong `tools/minify/` để gom module ES (`src/js/modules/`) và Worker (`worker/src/`); riêng `--minify` thu gọn thêm JS nội tuyến (chỉ bỏ khoảng trắng & chú thích, giữ nguyên tên hàm/biến, giảm ~10% dung lượng) dùng cho bản phát hành CI. Khi cần gỡ lỗi theo số dòng, build không có `--minify`.

Kết quả build mặc định nằm trong thư mục `web_<APP_VERSION>/` (hiện tại là `web_V21.3/`), gồm đúng **13 file PWA**:
`index.html`, `sw.js`, `hni-fonts.css`, `toroi.b64`, `html2canvas.min.js`, `manifest.webmanifest`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `chunk-reports.js`, `chunk-export.js`, `chunk-admin.js`.

Có thể mở trực tiếp `web_<APP_VERSION>/index.html` trên máy (qua `file://`) hoặc đưa cả thư mục lên Cloudflare Workers Assets / Cloudflare Pages / Netlify Drop / hosting HTTPS.

## Thứ tự triển khai bản mới không gián đoạn

1. Đưa thư mục `web_<APP_VERSION>/` (VD `web_V20.4/`) lên web/hosting (hoặc chạy pipeline tự động `.github/workflows/ci-deploy.yml`).
2. Rules Firebase được **deploy tự động** bởi job `deploy-firebase` trong `.github/workflows/ci-deploy.yml` mỗi khi push lên `master` có thay đổi `src/firebase.rules.json` / `firebase.json` (cần secret `FIREBASE_SERVICE_ACCOUNT`, xem mục *Tự động deploy Firebase* bên dưới). Cách thủ công: vào **Firebase Console → Realtime Database → Rules**, bấm nút **📋 Copy Rules Firebase** trong app (hoặc copy từ `firebase.rules.json`) rồi dán đè & **Publish** (bổ sung nhánh `notifySecrets`, `notifyQueue`, `notifySent` và `mustChangePw`).
3. *(Tùy chọn khuyến nghị)* Deploy Gateway (`worker/`, `wrangler deploy` đọc thẳng `worker/src/index.js`) lên Cloudflare Workers theo hướng dẫn `worker/README.md`, sau đó dán URL Worker vào **Cấu hình & Phân quyền → ⚡ Cloud Gateway & Thông báo tự động** để bật tạo/đặt lại MK không cần Console và Cron báo cáo cuối ngày UTC+7.

## Tự động hóa trong CI (V12.4)

- **Chặn quên nâng số:** PR có sửa `src/` hoặc `worker/` mà `APP_VERSION` không cao hơn nhánh gốc thì CI báo lỗi. Số phiên bản ở app, `worker/src/index.js` và `worker/package.json` phải khớp nhau (`scripts/release_tools.py check-version`).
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

## Điểm mới V21.4

Bản giảm rủi ro kiến trúc và chất lượng mã (không đổi dữ liệu, không đổi cách tính tiền). Kiểm tra tự động chặt hơn:

- **Không còn lỗi bị nuốt im lặng:** 406 khối `catch {}` rỗng trong app được thay bằng `swallow(e, "file:dòng")` (`src/js/modules/core/diag.js`). Hành vi giữ nguyên (lỗi vẫn được bỏ qua), nhưng lỗi được ghi vào bộ đệm trên máy (gộp lỗi trùng, tối đa 60 mục). Xem ở **🐞 Lỗi trên các máy** → mục *Máy này: … lỗi đã bỏ qua*. 5 chỗ trong Worker ghi `console.warn` hoặc có chú thích lý do. ESLint bật `no-empty` (cấm cả catch rỗng) cho module app và `worker/src`.
- **localStorage qua một cửa:** 113 chỗ gọi `localStorage` trực tiếp đổi sang `lsGet` / `lsSet` / `lsSetStrict` / `lsRemove` / `lsKeys` (`core/diag.js`). Bộ nhớ bị chặn (chế độ riêng tư) hoặc đầy được xử lý thống nhất. Chỗ cần tự xử lý lỗi bộ nhớ đầy dùng `lsSetStrict` (ném lỗi như cũ). ESLint chặn gọi `localStorage` trực tiếp trong module.
- **Luật J — vòng phụ thuộc import** (`tools/lint/architecture.mjs`): module mới không được nằm trong vòng import; số cạnh import trong vòng chỉ được giảm (mức khóa trong `architecture-baseline.json`, mục `cycles`). Tách `showQuickToast` / `escXml` / `closeFeatureMenu` sang module lá `core/ui-toast.js`, nên 73 module không còn import ngược lên nhóm xuất file. Số cạnh import trong vòng giảm khoảng 4%.
- **Luật E đếm dòng code** (không tính dòng `import`), mức chặn hạ còn 650 dòng (file mới 450). Tách `reports-import/06-import-commit.js` → thêm `06b-extra-staff-modal.js`, `data-mutations/04-data-mutations.js` → thêm `04b-day-lock-auto.js`.
- **Kiểm tra kiểu:** kho trạng thái `state/` và `core/diag.js`, `core/ui-toast.js` vào tầng `strictNullChecks`; 2 module mới vào tầng `noImplicitAny`.
- **Test mô phỏng 2 máy cùng sửa** (`tests/m8-sync-two-devices.test.js`): dữ liệu ngẫu nhiên có hạt giống cố định, 300 lượt mỗi tính chất. Hai máy sửa ô khác nhau thì giữ đủ cả hai, bất kể thứ tự đẩy. Máy không sửa thì không đổi Cloud. Đẩy trùng không đổi kết quả. Máy NV không ghi được ô NV khác. Ghi chú hai ô khác nhau giữ cả hai. Có thêm test cho `core/diag.js`.

## Điểm mới V21.3

- **Biết khi nào bật bắt buộc App Check được:** Gateway đếm theo ngày (giờ VN) số yêu cầu tới các API được bảo vệ (`/api/auth/resolve-alias`, `/api/notify`, tạo / đặt lại tài khoản, bật lệnh Telegram) có mã App Check **hợp lệ / thiếu / sai** (`gatewayStats/appCheck/<yyyy-mm-dd>`, giữ 14 ngày, `worker/src/14-appcheck-stats.js`). Nút **🔍 Kiểm tra Gateway** trong app hiện thêm dòng *App Check (theo dõi) 7 ngày: …% hợp lệ / N yêu cầu* và báo **✓ đủ điều kiện bật bắt buộc** khi có từ 20 yêu cầu và ≥ 99% hợp lệ. `/api/health?appcheck=1` trả `appCheckMode` + `appCheckStats`.
- **Cách bật bắt buộc khi đã đủ điều kiện:** (1) đổi `APP_CHECK_ENFORCE = "strict"` trong `worker/wrangler.toml` (CI deploy lại Gateway); (2) Firebase Console → App Check → APIs → **Realtime Database** và **Authentication** → **Enforce**. Lỗi thì đổi lại `"soft"` và bấm **Unenforce**, không mất dữ liệu.
- Unit test: thống kê App Check (cộng dồn CAS theo ETag, giữ 14 ngày, ngày theo giờ VN, đánh giá sẵn sàng, `/api/health?appcheck=1`, yêu cầu chế độ mềm được đếm).

## Điểm mới V21.2

Bản làm gọn mã và vận hành (không đổi dữ liệu, không đổi cách tính tiền):

- **Tóm tắt lỗi trên các máy qua Telegram / Zalo mỗi sáng (tùy chọn, mặc định tắt):** Cấu hình & Phân quyền → ⚡ Cloud Gateway & Thông báo tự động → **🐞 Tóm tắt lỗi trên các máy mỗi sáng 08:00**. Worker Cron (`worker/src/13-cron-client-errors.js`) đọc `clientErrors` 24 giờ qua, gộp lỗi giống nhau (tối đa 8 loại), che bớt tên tài khoản (`tra…`), chỉ gửi khi có lỗi, mỗi ngày 1 lần (`notifySent/cron_err_<năm>_<tháng>_d<ngày>`), thử lại tới 12:00. Xem đủ chi tiết vẫn ở nút **🐞 Lỗi trên các máy**.
- **Tách 6 file dài nhất** (không đổi hành vi): `pure/sync-core.js` → thêm `pure/sync-slot-projection.js`; `pure/sync-merge.js` → thêm `pure/sync-merge-slices.js`; `pure/ckdv-merge.js` → thêm `pure/ckdv-merge-tokens.js`; `render-views/05-day-tables.js` → thêm `05b-day-deposit-bottom.js`; `reports-import/10-month-search-card-detail.js` → thêm `10b-month-search-modal.js`; `cloud-sync/11-push-dirty.js` → thêm `11b-push-batch.js`.
- **Luật E chặt hơn** (`tools/lint/architecture.mjs`): không file JS nào trong `src/js` hay `worker/src` quá 700 dòng (trước 900); file mới tối đa 500 dòng; 38 file cũ dài hơn 500 dòng bị khóa mức trong `architecture-baseline.json` (mục `files`), chỉ được ngắn đi.
- **Bỏ file Worker gom sẵn khỏi repo:** `worker/hni23-gateway.js` thành file tự sinh (`.gitignore`). `wrangler deploy` (CI và tay) đọc thẳng `worker/src/index.js`; `release_tools.py check-version` đọc số phiên bản ở `worker/src/index.js`. File 1 khối để dán vào Cloudflare Dashboard: chạy `python3 build.py` hoặc lấy trong `CPY_<phiên bản>.zip` của bản phát hành.
- **Ngân sách dung lượng:** `build.py --minify` báo lỗi khi `index.html`, 3 gói JS tải lười, `sw.js`, `hni-fonts.css` (tính sau nén gzip) hoặc `toroi.b64`, `html2canvas.min.js` vượt mức trong `tools/size-budget.json`.
- **Độ phủ nhánh unit test 76,3% → 80,0%** (dòng 87,4% → 88,9%, hàm 88,6% → 89,9%; mốc mới khóa trong `tools/lint/coverage-baseline.json`): bộ mới `tests/m7-pure-robustness.test.js` gọi **mọi** hàm export của module thuần và các hàm dựng tin nhắn của Worker với dữ liệu hỏng (Cloud / file / localStorage ghi sai kiểu) và kiểm không làm vỡ app; thêm bài cho tách / ghép lát NV, gộp báo cáo đẩy lên, khoản CCQ, thông tin tháng, tổng kết ca 1 và báo cáo tuần với ngày đầy đủ; 8 bài cho Cron tóm tắt lỗi.
- **README chỉ giữ 3 bản gần nhất**, phần cũ chuyển sang `CHANGELOG.md`. `HUONG_DAN_NHAN_VIEN.md` có mục **Có gì mới** ngắn cho nhân viên.

## Lịch sử phiên bản cũ hơn

Lịch sử phát hành từ `V21.0` trở về trước nằm ở [`CHANGELOG.md`](CHANGELOG.md). README chỉ giữ 3 bản gần nhất.
