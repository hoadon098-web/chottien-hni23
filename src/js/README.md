# Cấu trúc mã nguồn app (src/js)

Từ V18.0 toàn bộ app là **module ES** trong `modules/` (có `import`/`export`, ranh giới do ngôn ngữ chặn).
`build.py` gom chúng bằng esbuild (`tools/minify/bundle-modules.mjs --chunks-json`, điểm vào `modules/main.js`) thành phần lõi nội tuyến và 4 khối tải lười (`chunk-reports.js`, `chunk-export.js`, `chunk-admin.js`, `chunk-setup.js`, từ V22.3 không nhúng lại trong `index.html`; file HTML đơn lẻ do nút "Tải bộ file đưa lên Web" xuất ra mới nhúng bản gzip để chạy offline qua `file://`).
Ngoài thư mục `modules/` chỉ còn 3 script thường:

- `app-version.js` — `const APP_VERSION = "..."` (build, release, CI và tính năng tự cập nhật dò dòng này). Module đọc
  qua `getAppVersion()` (`modules/core`).
- `00-store-switch-guard.js`, `09-ui-polish.js` — chạy trước / sau khối module, không gọi hàm nào của app.

Các thư mục module:

- `modules/main.js` — điểm vào: gắn `window.HNI`, chạy `runLoadTimeSetup()` rồi `init()` (`modules/boot/boot.js`).
- `modules/boot/` — **khởi động** (V18.0): các việc lúc nạp trang theo đúng thứ tự cũ, mẫu Service Worker
  (build chèn vào chỗ `"@@SW_TEMPLATE_JSON@@"`), hàm `init()`.
- `modules/core/ui-actions.js` — **gắn sự kiện cho nút bấm** (V18.1): HTML khai báo `data-act-click="tênHàm(đối số); hàm2()"`
  (tương tự `data-act-change/input/keydown/dragover/dragleave/drop`), cờ `@self @enter @stop @prevent @reset`. Đối số chỉ là
  giá trị cố định hoặc `this.value/this.checked/this.files/this.dataset.x/event`.
- `modules/action-registry.js` — danh sách hàm nút bấm được gọi, do `node tools/lint/gen-app-api.mjs` sinh ra từ chính
  các thuộc tính `data-act-*` (và chuỗi `fn: \`...\`` của nút dựng động); import thẳng từng hàm nên sai tên là CI/esbuild báo lỗi.
- `modules/app-api.js` — **`window.HNI`**: chỉ còn cho công cụ tờ rơi `src/toroi/host.js` và kiểm thử E2E. File do
  `node tools/lint/gen-app-api.mjs` sinh ra từ các chỗ viết `HNI.x`; CI báo lỗi nếu thiếu/thừa.
- `modules/pure/` — module thuần: chỉ nhận tham số và trả kết quả. ESLint chỉ cho dùng hàm có sẵn của JavaScript
  và những gì đã `import` (không `document`, `window`, `localStorage`, biến của app).
- `modules/state/` — **kho trạng thái** (V16.5): mỗi nhóm có 1 file, mỗi biến là `export let x` kèm
  `export function setX(v)`. Module khác chỉ đọc được, không gán được.
- `modules/core/` — **lõi**: `01-core-dialogs-state.js` (lưu/nạp dữ liệu, IndexedDB), `ui-dialogs.js` (V18.4: hộp thoại
  `uiAlert` / `uiConfirm` / `uiPrompt` — import thẳng, không dùng `alert()`), `toroi-bridge.js` (V18.4: cầu nối tới công cụ tờ rơi), `02-month-day-calc.js`
  (tạo tháng, tính số 1 ngày), `safe-html.js` (V18.4: cửa duy nhất
  chèn chuỗi HTML — `setHtml` / `appendHtml` có bộ lọc), `diag.js` (V21.4, module lá: `swallow(e, "chỗ")` thay `catch {}` rỗng;
  `lsGet` / `lsSet` / `lsSetStrict` / `lsRemove` / `lsKeys` — cửa duy nhất tới `localStorage`), `ui-toast.js` (V21.4, module lá:
  `showQuickToast`, `escXml`, `closeFeatureMenu`).
- `modules/pwa-boot/` — **PWA / cài app / tải bộ file web** (`08`), phím tắt ô nhập số (`09`), kéo thả file (`10`).
- `modules/session/` — **đăng nhập & quyền** (V24.3): cổng đăng nhập, đăng xuất, vai trò, đổi mật khẩu của mình, phiên nhân viên / Quản lý,
  xem thử / làm thay NV. Cần đồng bộ dọn dữ liệu / ghi trạng thái thì gọi hàm trong `cloud-sync/05b-reset-on-signout.js`,
  `cloud-sync/05c-session-doors.js`, không đổi biến của đồng bộ. V25.5: chỉ còn 1 chiều `session/` → `cloud-sync/`; đồng bộ không gọi ngược
  sang đăng nhập (luật L chặn), cần báo thì phát tín hiệu `staffAccountSeen`.
- `modules/depositors/` — **người nộp tiền, phiếu nộp MB** (V24.3, tách từ lõi).
- `modules/undo/` — **hoàn tác / làm lại** (V24.3).
- `modules/admin/` — **quản trị** (V24.3): tài khoản, máy đang dùng, số gửi sau khóa sổ, nhật ký, sao lưu Cloud.
- `modules/approvals/` — **việc cần Quản lý duyệt** (V24.3).
- `modules/notify/` — **tin báo Telegram / Zalo qua Gateway** (V24.3).
- `modules/render-views/` — **hiển thị**.
- `modules/print-export-storage/` — **in / xuất file / sao lưu tháng**.
- `modules/app-lock/` — **khóa app** (V24.0, tách từ nhóm in): mật khẩu mở app, mật khẩu nhân sự, tự khóa khi không dùng.
- `modules/device-files/` — **file trên máy** (V24.0, tách từ nhóm in): đồng bộ thư mục / file, bản chụp toàn bộ dữ liệu, tự cập nhật phiên bản.
- `modules/cloud-sync/` — **đồng bộ Cloud** (sơ đồ trong `modules/cloud-sync/README.md`).
- `modules/data-mutations/` — **sửa dữ liệu**.
- `modules/reports-import/` — **nạp báo cáo**. V29.3: việc riêng của ERP / Thẻ / BCCS2 nằm trong `19-kind-<loại>.js` (đọc file, ghi số, câu thông báo), luồng nạp
  chung gọi qua `19-report-kinds.js`. Mô tả các việc: `HniReportKind` trong `tools/lint/types/contexts.d.ts`.

| Module thuần | Nội dung |
|---|---|
| `app-constants.js` | Mệnh giá, dòng BM/DV, nhân viên mặc định, quy tắc thẻ, khóa hợp lệ, giới hạn |
| `app-keys.js` | Khóa lưu trữ localStorage/IndexedDB, hằng cấu hình của các nhóm, `FIREBASE_SDK_VER` (V17.1) |
| `data-sanitize.js` | Kiểm tra khóa tháng/ngày, kẹp số tiền, làm sạch & khử trùng lặp dữ liệu ngày/tháng |
| `day-staff.js` | Danh sách NV thực tế của một ngày |
| `card-claims.js` | (V24.3) Thẻ trong ngày, yêu cầu nhận thẻ còn chờ duyệt |
| `login-name.js`, `version-compare.js` | (V24.3) Đổi tên đăng nhập và email, so sánh số phiên bản |
| `format-vn.js` | Định dạng tiền, giờ VN, đọc số thành chữ, ghi chú NV |
| `deposit-split.js` | Chia mệnh giá nộp tiền, chuẩn hóa người nộp |
| `ccq-items.js` | (V29.4) Khoản CCQ và tiền của nó trong ô DV 098: nơi duy nhất được ghi `bccsCcqItems`, người nhận khoản và `vals.dv098[s]` (luật N, P) |
| `day-split.js` | (V29.2) Bản chia tờ giấy nộp MB: nơi duy nhất được ghi `splitBM` / `splitDV` (luật N) |
| `password-hash.js` | SHA-256 thuần JS, băm mật khẩu kéo giãn |
| `erp-hash.js` | Băm mã ERP của NV (mã cửa hàng do app cài qua `setErpHashStoreIdProvider`) |
| `report-text.js` | Đọc chữ báo cáo: tách dòng, số kiểu VN, đọc báo cáo CK DV / ERP |
| `report-date.js` | (V18.4, tách từ `report-text.js`) Nhận ngày của báo cáo từ nội dung hoặc tên file |
| `report-staff-names.js` | (V18.4, tách từ `report-text.js`) Nhận tên / mã NV trong báo cáo, gợi ý tên ngắn |
| `sync-conflicts.js` | (V18.4) So sánh, đóng gói và giải nén xung đột từng ô dữ liệu ngày |
| `sync-core.js` | Lõi đồng bộ: chuẩn hóa dữ liệu trước khi lên Cloud |
| `sync-slot-projection.js` | (V21.2) Tách/ghép lát NV, phần dùng chung, bản chiếu cho NV |
| `sync-merge-slices.js` | (V21.2) Gộp 3 chiều tháng, lát dùng chung, lát NV |
| `ckdv-merge-tokens.js` | (V21.2) Gộp khoản CK DV đang hoạt động theo mã (token) |
| `ckdv-sanitize.js` | (V24.4) Làm sạch báo cáo CK DV, mã rút gọn của từng bút toán |
| `report-bank-text.js` | (V24.4) Đọc báo cáo chuyển khoản ngân hàng, nhận bút toán nộp quầy / CRM |
| `sync-merge-claims.js` | (V24.4) Gộp 3 chiều khoản thẻ và khoản CK DV nhân viên nhận |
| `sync-merge-ccq.js` | (V24.4) Gộp 3 chiều danh sách khoản CCQ của ngày và của phần chung (V29.4) |
| `sync-merge.js` | (V18.4) Gộp 3 chiều, so sánh khác biệt |
| `hd098-lines.js` | (V24.4) Đọc báo cáo doanh thu theo loại hàng thành hóa đơn dịch vụ 098 |
| `firebase-auth-error.js` | (V24.4) Lời báo lỗi đăng nhập Firebase bằng tiếng Việt |
| `day-has-data.js` | (V24.0) Ngày / tháng đã có số liệu thật hay chưa |
| `staff-full-name.js` | (V24.0) Tên đầy đủ của nhân viên trên bảng, phiếu in, báo cáo |
| `html-safety.js` | (V18.4) Luật lọc chuỗi HTML (thẻ / thuộc tính nguy hiểm) cho `core/safe-html.js` |

| Lõi dùng chung (V24.4) | Nội dung |
|---|---|
| `core/active-input.js` | Ô tiền đang gõ dở: nhận biết có thay đổi chưa ghi và ghi nhận trước khi chạy thao tác khác |
| `core/close-modals.js` | Đóng hộp thoại của mọi nhóm — khóa app, đăng xuất, phím Esc đều gọi, nên đặt ở lõi (chỉ gỡ lớp hiển thị và xóa ô nhập) |
| `core/cloud-action-pw.js` | Hỏi mật khẩu trước thao tác quan trọng (xóa, khôi phục, đổi cấu hình) — mọi nhóm đều dùng |
| `core/cloud-link-watch.js` | (V30.1) Phát hiện đường nối Cloud bị treo (gửi mà không có trả lời) và tự nối lại |
| `core/cloud-login-memo.js` | Máy này đã xác nhận tài khoản nào với Cloud, khi nào phải hiện cổng đăng nhập |
| `core/cloud-marks.js` | Đánh dấu phần số cần gửi đè lên Cloud / bỏ bản của nhân viên khi Quản lý vừa sửa (chỉ ghi dấu, việc gửi do cloud-sync/) |
| `core/cloud-usage.js` | Dung lượng từng tháng trên Cloud, ghi nhớ trên máy này |
| `core/edit-guards.js` | Ô nào đang khóa, vì sao nhân viên chưa sửa được (chỉ đọc trạng thái) |
| `core/gateway-config.js` | Cấu hình Gateway (địa chỉ, bật tin báo) lưu trên máy này |
| `core/login-alias.js` | Tên đăng nhập ngắn trên Cloud: tìm và ghi lại khi đổi mật khẩu |
| `core/manager-emails.js` | Danh sách email Quản lý lưu trên máy này |
| `core/merge-split.js` | Chia tiền nộp gộp và công nợ gộp nhiều ngày: hủy bản chia cũ khi số thay đổi, đọc phần nợ đã chuyển |
| `core/pw-rate-limit.js` | Nhập sai mật khẩu nhiều lần thì bắt chờ (lưu trên máy này) |
| `core/report-queries.js` | Đọc báo cáo đã nạp trong ngày: khoản CK Dịch vụ, thẻ, hóa đơn 098, báo cáo dùng chung (chỉ đọc, không vẽ giao diện) |
| `core/restored-month.js` | Sau khi khôi phục dữ liệu, chuyển sang tháng có số liệu nếu tháng đang xem trống |
| `core/safe-render.js` | Vẽ lại màn hình mà không làm mất ô đang gõ hoặc nút đang bấm |
| `core/staff-day-status.js` | Nhân viên nào có số trong ngày, đã xác nhận chốt / nhận tiền chưa (chỉ đọc) |
| `core/staff-pending.js` | Ô nhân viên sửa mà chưa gửi: gỡ khỏi danh sách chờ, đếm ngày chưa gửi trong tháng |
| `core/staff-protect.js` | Cửa hàng có đặt mật khẩu riêng cho Nhân sự không |
| `core/this-device.js` | Mã của máy này và máy có dùng chung nhiều người không |

Ranh giới được giữ bằng ESLint (`tools/lint/lint.mjs`) và `tools/lint/architecture.mjs` (chạy trong CI):

- **A.** Module thuần chỉ import module thuần cùng thư mục và không chạy lệnh nào khi nạp.
- **B.** Hằng số viết HOA (`BM_ROWS`, `CARD_RULES`, ...) không bị sửa.
- **C.** Biến trạng thái chỉ đổi bằng `setX(...)`; hàm `setX` của nhóm nào chỉ nhóm đó gọi, trừ các cửa công khai trong
  `PUBLIC_STATE_SETTERS`.
- **G.** Không module nào dùng `globalThis` (không còn cầu nối); chỉ `main.js` gắn `window.HNI`; `app-api.js` khớp đúng
  các tên `HNI.x` đang dùng, `action-registry.js` khớp các nút `data-act-*`, không còn thuộc tính `on...=`; trong `src/js` không có file code nào khác ngoài 3 script thường ở trên.
- **D.** Không hàm nào dài quá 200 dòng (kể cả callback).
- **E.** (V18.4, V21.2, V21.4, V22.0) Đếm dòng code (không tính dòng trống, chú thích, `import`): không file nào quá 450;
  file mới tối đa 400; file cũ dài hơn bị khóa mức trong `architecture-baseline.json` (mục `files`), chỉ được ngắn đi.
  File quá dài tách thành `<tên>-p2.js` (chỉ import từ file gốc).
- **J.** (V21.4, V22.1) Không có vòng import nào (A → B → … → A) và không có cổng gọi ngược (`core/ports.js`,
  `ports-bind.js` đã bỏ). Tầng dưới cần báo tầng trên (vẽ lại, đẩy Cloud…) thì phát tín hiệu `core/signals.js`
  (`emitSignal("render")`…); module tầng trên đăng ký `onSignal("render", renderApp)` ở cuối file của mình. Tên tín hiệu phải
  nằm trong `SignalName`, tín hiệu phát ra phải có nơi nghe. Hàm dùng ở nhiều nơi đặt ở tầng lõi (`core/diag.js`,
  `core/ui-toast.js`, `core/session-role.js`, `core/manager-guard.js` (chặn khi không đủ quyền), `core/cloud-clock.js` (giờ máy chủ),
  `core/audit-log.js`, `core/activity-log.js`, `core/dyn-modal.js`, `core/staff-self-edit.js`, `core/cloud-config.js`; V24.4 thêm các file ở bảng "Lõi dùng chung").
- **L.** (V24.0) Nhóm nào được import nhóm nào ghi ở `architecture-baseline.json` (mục `groups`). Thêm hướng phụ thuộc mới là CI
  báo lỗi: đưa hàm dùng chung xuống `pure/` / `core/`, hoặc phát tín hiệu. Từ V24.3 `core/` không import nhóm tính năng nào.
- **N.** (V29.2) `day.splitBM` / `day.splitDV` chỉ được ghi trong `pure/day-split.js`. Chỗ nào làm đổi số tiền hoặc số tờ thì gọi `dropDaySplit(day)`.
- **O.** (V29.3) Luồng nạp báo cáo chung không so `type === "erp" / "card" / "bccs"`; ba file `19-kind-*` không import lẫn nhau.
- **P.** (V29.4) `vals.dv098[s]` chỉ được ghi trong `pure/ccq-items.js`, vì ô này gồm số gốc và tiền khoản CCQ. Luật N cũng áp dụng cho `bccsCcqItems` và `assignedStaffIdx`.
- **Q.** (V29.5) Các bảng máy này biết về Cloud (`cloudLast…Map`, `cloudRemoteDay…Cache`) chỉ được ghi qua `rememberCloud` / `forgetCloud` trong `state/cloud-known.js`. Hàng chờ thay đổi Cloud chỉ được ghi trong `cloud-sync/09b-remote-queue.js` (V30.0).
- **R.** (V30.0) Trong `cloud-sync/`, file phần gửi và file phần nhận không import lẫn nhau. Chỉ `11-push-dirty.js` điều phối cả hai. Danh sách file nằm trong luật R.
- **Khối tải lười** (V22.1): file thuộc khối `chunk-reports.js` / `chunk-export.js` / `chunk-admin.js` / `chunk-setup.js` ghi
  `// @chunk reports|export|admin|setup` ở dòng đầu; file không ghi thuộc khối chính.
  V25.4 chuyển thêm các phần ít dùng: `admin` nhận file cấu hình Cloud, bảng Nhân sự, đổi người, Cài đặt đầu tháng, người nộp tiền, Nộp gộp, Kiểm tra 31 ngày,
  đặt / đổi mật khẩu, gỡ trùng lặp; `export` nhận "Tải bộ file đưa lên Web" và logo MB (`core/mb-logo.js` tự điền ảnh); `reports` nhận `report-date.js`, `report-staff-names.js`.
  Hàm ở khối tải lười gọi từ khối chính trả về Promise ở lần đầu: đừng dùng ngay kết quả, xem `renderLazyScreen` trong `render-views/02-render-app.js`.
- **ESLint** (V21.4): `no-empty` cấm khối rỗng kể cả `catch {}` (module app + `worker/src`); cấm gọi `localStorage` trực tiếp
  trong module (dùng `core/diag.js`).
- **H.** (V18.4) Không gán `.innerHTML` / `.outerHTML`, không `insertAdjacentHTML` / `document.write` ngoài `core/safe-html.js`.
- **I.** (V18.4) Module không đặt / đọc biến riêng của app trên `window` (chỉ API trình duyệt + vài tên ngoài khối module
  có chủ đích: Firebase SDK, `window.HNI`, cờ đổi cửa hàng của `00-store-switch-guard.js`). ESLint `no-alert` chặn `alert()`.

Kiểm tra kiểu (`tools/lint/typecheck.mjs`, V18.4 / V19.5): TypeScript đọc JSDoc trong code JS (không có file `.ts`, không đổi cách
build) — toàn app, module thuần + kho trạng thái `state/` + `core/diag.js`, `core/ui-toast.js` thêm `strictNullChecks` (V21.4), `cloud-sync/` + `state/` thêm `noImplicitAny` (`tsconfig.sync.json`, V22.0), mọi module thuần trong `TYPED_FILES` thêm `noImplicitAny`, và `tsconfig.worker.json` cho toàn bộ `worker/src/`.
Kiểu dữ liệu chung (ngày, tháng, NV, ô đồng bộ...) khai báo ở `tools/lint/types/data.d.ts` và `tools/lint/types/worker.d.ts`. Kiểu Firebase compat ở `tools/lint/types/firebase-compat.d.ts`, kiểu luồng đồng bộ Cloud (`CloudPushCtx`, `CloudDirtyDayItem`, `CloudConflictRecord`…) ở `tools/lint/types/cloud-sync.d.ts`. Số `any` trong `cloud-sync/` + `state/` bị khóa bởi `tools/lint/any-baseline.json` (chỉ được giảm).
Độ phủ unit test (`tools/lint/coverage.mjs`, V18.4 / V19.5): CI đo bằng c8 cho cả code app và `worker/src/`, mức tối thiểu ở `tools/lint/coverage-baseline.json`.

## Kho trạng thái theo nhóm sở hữu

Tổng cộng 240 biến (gồm cả các Set/Map đệm dùng chung), nằm trong `modules/state/`. Đọc thì nhóm nào cũng được; **đổi** chỉ bằng `setX` của nhóm sở hữu.

| Nhóm (kho) | Số biến | Nội dung |
|---|---|---|
| `modules/core` (`state/core.js`) | 27 | Dữ liệu app (`db`), tháng/ngày đang xem, hộp thoại chung |
| `modules/render-views` (`state/render.js`) | 11 | Trạng thái hiển thị (ẩn/hiện cột, nhóm dòng) |
| `modules/session` (`state/session.js`) | 33 | Tài khoản đang đăng nhập (`cloudUser`), vai trò, phiên NV / Quản lý, xem thử / làm thay NV |
| `modules/undo` (`state/undo.js`) | 4 | Hoàn tác, làm lại |
| `modules/admin` (`state/admin.js`) | 27 | Máy đang dùng, số gửi sau khóa sổ, nhật ký, sao lưu Cloud |
| `modules/approvals` (`state/approvals.js`) | 1 | Việc cần duyệt |
| `modules/notify` (`state/notify.js`) | 4 | Hàng chờ tin báo |
| `modules/data-mutations` (`state/data-mutations.js`) | 2 | Ô đang nhập |
| `modules/reports-import` (`state/reports-import.js`) | 30 | Nạp báo cáo, đối chiếu, tìm kiếm tháng |
| `modules/print-export-storage` (`state/print-export-storage.js`) | 10 | In, xuất file, sao lưu tháng |
| `modules/app-lock` (`state/app-lock.js`) | 6 | Mật khẩu mở app, khóa nhân sự |
| `modules/device-files` (`state/device-files.js`) | 11 | Đồng bộ thư mục, tự cập nhật |
| `modules/cloud-sync` (`state/cloud-sync.js`) | 71 | Đồng bộ Firebase (xem `modules/cloud-sync/README.md`) |
| `modules/pwa-boot` (`state/pwa-boot.js`) | 3 | Khởi động app |

Danh sách đầy đủ: các dòng `export let` trong từng file kho. CI báo lỗi `[C]` khi nhóm khác gọi `setX` không phải cửa công khai.

## Quy ước khi sửa code

- **Unit test** (`tests/helpers/bundle-test.mjs`) gom lại các module với 2 thứ CHỈ có trong test: "cầu nối test" gắn
  mọi export lên `globalThis` của sandbox (biến trạng thái thành thuộc tính đọc/ghi qua `setX`), và "điểm thay hàm":
  hàm nào test có gán lại (VD `sb.renderApp = () => {}`) thì lời gọi hàm đó trong module được đổi thành
  `globalThis.tênHàm(...)` khi gom cho test. Code app không cần biết gì về việc này.
- Nút bấm mới trong HTML: viết `data-act-click="tênHàm(...)"` (không dùng `onclick=`), hàm phải là `export function`, rồi chạy
  `node tools/lint/gen-app-api.mjs`.
- Hàm tính toán mới không cần trạng thái app / giao diện → viết trong module thuần (`modules/pure/`) và `export` nó.

- Hàm mới ≤ 200 dòng; phần dài thì tách thành hàm con có tên nói rõ việc nó làm.
- Khi tách 1 đoạn dùng nhiều biến cục bộ, gom chúng vào 1 đối tượng ngữ cảnh (VD `pushCtx`, `mctx`) với getter/setter
  trỏ về biến cục bộ, để hàm con đọc/ghi đúng biến của lượt chạy đó.
- Biến trạng thái mới → thêm `export let x` + `export function setX(v) { return (x = v); }` vào kho của nhóm.
- Cần đổi biến → gọi `setX(...)`; biến của nhóm khác → gọi hàm của nhóm đó (hoặc cửa công khai).
