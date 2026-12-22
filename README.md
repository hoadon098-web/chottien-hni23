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
- `build.py` — Script build bằng **Python 3 thuần** ghép `src/` thành đúng **13 file PWA** (10 file nền gồm `index.html`, `sw.js`, `hni-fonts.css`, `toroi.b64`, `html2canvas.min.js`, `manifest.webmanifest`, 4 biểu tượng `.png` + 3 gói JS tải lười `chunk-reports.js`, `chunk-export.js`, `chunk-admin.js` tải riêng khi cần; từ V22.3 `index.html` không nhúng lại bản gzip của 3 gói này, file HTML đơn lẻ do nút "Tải bộ file đưa lên Web" xuất ra mới nhúng để chạy offline `file://`; `--minify` thu gọn JS cho bản phát hành, xem bên dưới), kiểm tra cú pháp JS/JSON (bao gồm `worker/hni23-gateway.js` do build gom từ `worker/src/`), kiểm tra CSP, kiểm tra ngân sách dung lượng (`tools/size-budget.json`, khi `--minify`), kiểm tra `HUONG_DAN_SU_DUNG.md` và chạy tự động tất cả 18 bộ Node unit test.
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
   - **Ghi chú tương thích ngược:** App Check là **tùy chọn** — các bản triển khai hiện tại **chưa cấu hình / chưa bật App Check vẫn hoạt động hoàn toàn bình thường (no-op)** không bị gián đoạn. Chỉ bật **Enforce** trên Firebase Console (Realtime Database / Authentication) sau khi đã cấu hình đầy đủ Site Key cho môi trường HTTPS và xác nhận không dùng đăng nhập Cloud qua `file://`. **Từ V22.5, trước khi Enforce Realtime Database phải** thêm `"appCheckEnforced": true` vào `src/config/cloud-config.json`, phát hành và chờ các máy lên bản mới; thiếu bước này thì app kết nối trước khi có mã App Check và bị từ chối.

## Điểm mới V22.5

Bản tăng tốc đăng nhập và tải lại trang (không đổi cách tính tiền, không đổi dữ liệu trên Cloud):

- **Mở app ngay khi máy chủ xác nhận quyền:** máy đã có số tháng này của đúng tài khoản và đúng vai trò thì vào bảng luôn (`onCloudAuthenticated` có thêm `onReady`), số mới tải và gộp ở nền. Trong lúc gộp, mọi thay đổi nằm trong hàng chờ, gộp xong mới đẩy (`cloudMergeHolds`), nên vẫn đúng thứ tự "tải về gộp trước, đẩy lên sau".
- **Chỉ tải tháng hiện tại:** trước đây lần nào mở cũng tải 3 tháng. Tháng khác tải từ Cloud khi mở xem lần đầu trong phiên (`cloud-sync/10b-month-on-demand.js`, tín hiệu `cloudMonthNeeded`). Tháng cũ đã có trên máy vẫn giữ để xem khi mất mạng. Cloud chưa có tháng này (đầu tháng mới) thì vẫn đọc 3 tháng gần nhất để chép nhân sự.
- **Tự lấy tồn cuối tháng trước** và hộp hỏi nhân sự đầu tháng lấy bản Cloud mới nhất của tháng trước trước khi tính / so sánh. Không tải được thì hỏi lại trước khi dùng số trên máy.
- **Đọc cùng lúc:** các nhánh và các ngày đọc song song thay vì nối đuôi. Quản lý bỏ 2 nhánh bản chiếu cho NV (`dayPublic`, `daySlots`).
- **App Check không còn chặn kết nối dữ liệu:** xin mã sau khi đã kết nối. Khi bật **Enforce** phải đặt `"appCheckEnforced": true` trong `src/config/cloud-config.json` và phát hành **trước** (xem mục App Check ở trên).
- **Điện thoại / Safari:** bỏ bước tải khung đăng nhập popup của Google (`apis.google.com`) mà app không dùng (`skipFirebaseAuthPopupFrame`).
- **Mạng chậm thì tự kết nối lại** (sau 1,5 / 3 / 6 / 12 / 30 giây), nối được là tự vào app. Quyền đã xác nhận mà số tải lâu quá 6 giây thì vẫn mở app và tải tiếp, không ngắt đồng bộ như trước.
- **Đo trên máy thử** (dữ liệu giả 22 ngày/tháng, trễ mạng 60 ms mỗi lượt đọc): Nhân viên 5,9 → 0,9 giây; trễ 150 ms: 6,3 → 1,6 giây. Quản lý khi App Check mất 2 giây: 2,7 → 0,7 giây.
- Unit test mới: `tests/m9-fast-login.test.js`.

## Điểm mới V22.4

Bản dọn CSS / giao diện tận gốc (không đổi dữ liệu, không đổi cách tính tiền, giao diện và bản in giữ nguyên):

- **Bỏ `style="..."` viết thẳng (1.065 → 115 chỗ):** kiểu cố định trong `src/html/body.html` và template JS chuyển sang lớp CSS trong file mới `src/css/utilities.css` (498 lớp, đặt tên theo khai báo, vd `u-fw-600_mb-4px`). 115 chỗ còn lại đều phải để nội tuyến:
  - giá trị đổi theo dữ liệu (`${...}`: độ rộng thanh %, màu theo trạng thái, màu từng NV);
  - thuộc tính JS tự gán lúc chạy (`el.style.display` bật/tắt, `color` của dòng báo lỗi…);
  - nhãn `<label>` mà JS ẩn/hiện bằng cách xóa `display`.
- **Lớp tiện ích giữ đúng quyền ưu tiên của kiểu nội tuyến cũ:** `utilities.css` nạp sau cùng và mỗi lớp có độ ưu tiên 4 id (`:not(#u-)` ×4), nên thắng mọi quy tắc thường như `style="..."` trước đây, còn quy tắc `!important` vẫn thắng như cũ.
- **Gỡ gốc các luật CSS dò chuỗi `style` (16 → 0 selector `[style*=...]`):**
  - Phần tử được gắn lớp có tên theo vai trò thay cho dò chuỗi: `.day-actions` (cụm nút thao tác ngày trên điện thoại), `.detail-scroll` (bảng chi tiết thẻ / CK DV), `.tbl-scroll` (khung cuộn bảng trong hộp thoại).
  - Nút 🔒 khóa file: JS gán thẳng `inline-flex`, bỏ luật đổi `inline-block` → `inline-flex !important`.
  - Ô "NV chưa xác nhận" ở bảng I ghi thẳng màu `#64748b`, bỏ luật `!important` đè màu.
  - Xóa 2 luật không còn tác dụng (kiểu nội tuyến luôn thắng nên luật không bao giờ áp được): đổi màu chữ `#94a3b8` trong app và ẩn `display:none` trong cụm nút đầu trang.
- **`!important` 269 → 266.** Phần còn lại vẫn cần thiết (đè thuộc tính JS gán, quy tắc in, trạng thái thao tác). Lớp tiện ích có độ ưu tiên như kiểu nội tuyến nên không làm `!important` nào thành thừa thêm.
- **Cổng chặn mới trong `tools/lint/css-guard.mjs` (chạy trong CI):** cấm selector `[style...]`, và số `style="..."` nội tuyến trong `src/html` + `src/js/modules` chỉ được giảm (mốc `inlineStyles` trong `tools/lint/css-baseline.json`; trừ file sinh Excel/XML và module thuần).
- **Cách kiểm giao diện giữ nguyên:** dựng bản V22.3 và V22.4, chạy cùng một luồng trên app thật (QL, nạp 4 file báo cáo mẫu, khổ 1366 và 390; ngày trống, bảng tổng hợp sau nạp, ngày có số liệu, menu tính năng; mỗi trạng thái thêm hộp thoại mở, nút nổi, vai trò NV, chế độ in), so toàn bộ `getComputedStyle` của khoảng 2.700 phần tử kể cả `::before` / `::after`. Kết quả khớp hết, chỉ lệch khung hình của hiệu ứng đang chạy (chuông rung, nút nhấp nháy). Bài axe-core T9-03 / T9-04 đạt.
- **Dung lượng:** `index.html` 417 → 421 KB gzip (+4 KB cho `utilities.css`), vẫn dưới ngân sách 450 KB.
- **CSP `style-src` vẫn để `'unsafe-inline'`:** bỏ được cần viết lại phần in (biên bản bàn giao tạo thẻ `<style>` theo khổ giấy, in PDF chép CSS vào khung in) và công cụ tờ rơi sang `CSSStyleSheet`, cùng 115 kiểu theo dữ liệu sang CSSOM. Rủi ro hỏng bản in cao, lợi ích bảo mật thấp vì `script-src` đã khóa chặt (không có `'unsafe-inline'`), nên để thành việc riêng.

## Điểm mới V22.3

Bản giảm dung lượng và dọn mã (không đổi dữ liệu, không đổi cách tính tiền, giao diện giữ nguyên):

- **`index.html` nhẹ hơn 30%:** từ 598 KB còn 417 KB sau nén gzip. Trước đây `index.html` nhúng thêm bản gzip + base64 của 3 khối tải lười (`chunk-reports.js`, `chunk-export.js`, `chunk-admin.js`, khoảng 180 KB). Trình duyệt tải phần này mỗi lần mở trang nhưng web không bao giờ dùng, vì web luôn nạp file `chunk-*.js` riêng. Nay `index.html` bỏ phần nhúng này. Riêng file `index.html` do nút **Tải bộ file đưa lên Web** xuất ra vẫn được nhúng lại (`embedChunksForStandalone`), nên mở file này một mình qua `file://` vẫn chạy như trước.
- **Ngân sách dung lượng (`tools/size-budget.json`):** `index.html` hạ từ 610 000 xuống **450 000** byte gzip để khóa mức mới. `chunk-export.js` nâng từ 41 000 lên **43 000**, vì khối này chứa thêm hàm nhúng khối cho file HTML đơn lẻ và trước đó đã sát mức trần (40 087).
- **CSS bớt 13 chỗ `!important` (282 → 269) và 8 nhóm selector lặp (19 → 11):**
  - Chỉ sửa khi không làm đổi kiểu hiển thị nào. Cách kiểm: so toàn bộ thuộc tính `getComputedStyle` của mọi phần tử, kể cả `::before` / `::after`, trước và sau khi sửa. Kiểm trên app thật có dữ liệu ngày (QL, khổ 1366 và 390, có hộp thoại, nút nổi, vai trò NV, chế độ in).
  - Phần lớn `!important` còn lại là cần thiết, vì chúng đè lên:
    - kiểu ghi thẳng `style="..."` trong template;
    - thuộc tính JS gán trực tiếp;
    - quy tắc in;
    - trạng thái chỉ có khi đang thao tác (kéo thả file, ô đang sửa công thức, trạng thái Cloud…).
  - Thử bỏ hàng loạt đã làm sai màu nút mở mục (bài axe-core T9-03 bắt được), nên chỉ giữ 13 chỗ đã chứng minh an toàn.
- **Tên ngoài khối module trên `window` gom về 1 chỗ (72 → 7):** `core/app-globals.js` là nơi duy nhất đọc `window.firebase` và các cờ đổi cửa hàng (`firebaseSdk()`, `isStoreSwitching()`, `isCloudBlockedByStoreSwitch()`, `getStoreSwitchResult()`, `getStoreSwitchError()`, `isAutoLockDisabledForTest()`). Firebase SDK có kiểu đầy đủ (`FbNamespace` trong `tools/lint/types/firebase-compat.d.ts`). Luật I của `architecture.mjs` chặn module khác đọc thẳng các tên này.

## Lịch sử phiên bản cũ hơn

Lịch sử phát hành từ `V22.1` trở về trước nằm ở [`CHANGELOG.md`](CHANGELOG.md). README chỉ giữ 3 bản gần nhất.
