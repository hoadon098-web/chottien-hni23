# Lịch sử phiên bản Chốt Tiền HNI23

Lưu trữ ghi chú phát hành các phiên bản cũ. Từ V23.3 mỗi phiên bản có file riêng trong [`release-notes/`](release-notes/).

## Điểm mới V23.2

Bản nâng chất lượng: tải nhanh hơn, dễ dùng bằng bàn phím và trình đọc màn hình, canh sao lưu đêm (không đổi dữ liệu, không đổi cách tính tiền):

- **Tải trang:** phần lõi app tách ra `app-core.js`, nên `index.html` còn khoảng 81 KB (gzip). Font không còn chặn lúc hiện trang. Mạng yếu thì Service Worker mở bản đã lưu trên máy thay vì chờ.
- **Khả năng truy cập:** mọi hộp thoại dùng được bằng bàn phím (`Tab` chạy trong hộp, `Esc` đóng, đóng xong trở về nút vừa bấm), ô nhập có nhãn, trang có tiêu đề và vùng rõ ràng (`boot/dialog-a11y.js`). E2E quét WCAG 2.2 bằng axe, 0 lỗi.
- **Gateway canh sao lưu đêm:** đêm nào sao lưu R2 thiếu hoặc hỏng thì Worker tự chạy bù và nhắn Telegram (`worker/src/15-cron-backup-watch.js`). Header bảo mật gom về 1 file.
- **CSS:** gỡ khai báo thừa và `!important` không cần (266 → 168), kiểu viết thẳng còn 9 chỗ.
- **Kiểu dữ liệu:** mọi tham số trong app đều có kiểu. `typecheck.mjs` thêm tầng `noImplicitAny` cho toàn app, khóa số chữ `any` (`any-baseline.json`) và số chỗ chưa kiểm null (`null-baseline.json`), cả hai chỉ được giảm.
- **Unit test:** thêm các bộ `m11` đến `m24`, độ phủ dòng cả app và Worker lên trên 98%, `coverage-baseline.json` khóa mức mới.

## Điểm mới V23.1

Bản siết bảo mật đăng nhập và chặn sai công nợ đầu tháng (không đổi dữ liệu, không đổi cách tính tiền):

- **Tra tên đăng nhập chỉ qua Gateway:** Firebase Rules không còn cho đọc thẳng nhánh `loginAlias` (trừ Admin). Gateway tính giới hạn tần suất chặt hơn. Gateway lỗi hoặc mở file `index.html` thẳng trên máy: tài khoản thường vẫn đăng nhập được; tài khoản đang dùng mã tạm được báo "Chưa kiểm tra được mã tạm" thay vì "sai mật khẩu".
- **Mật khẩu Cloud đặt mới tối thiểu 8 ký tự** (`MIN_CLOUD_PW_LEN`, `MIN_PASSWORD_LEN` của Worker). Mật khẩu cũ ngắn hơn vẫn đăng nhập được. Mật khẩu mở file và mật khẩu nhân sự giữ mức 6 ký tự.
- **Cảnh báo tồn đầu tháng:** ngày 1 là ngày nghỉ mà tồn tháng trước trống hoặc khác công nợ cuối tháng trước thì mục IV báo cả hai số, kèm nút **⚡ Lấy lại tồn tháng trước** (`render-views/06-opening-debt-bar.js`). Tháng trước chưa tải thì app tự tải 1 lần để so.
- **Gợi ý ngày lễ cố định** (01/01, 30/4, 01/5, 02/9): chưa đánh dấu nghỉ thì mục IV có nút **📅 Đặt là ngày nghỉ lễ**. Tết Âm lịch và Giỗ Tổ vẫn nhập tay.
- Unit test mới: `tests/m10-opening-debt.test.js`.

## Điểm mới V23.0

Bản tăng tốc lúc bấm Đăng nhập (không đổi dữ liệu, không đổi cách tính tiền):

- **Dò tên đăng nhập trong 1 yêu cầu:** trước đây app hỏi Gateway 3 lần nối đuôi nhau (khóa `p_`, `h_`, tên thường) rồi mới kiểm tra mật khẩu. Nay `POST /api/auth/resolve-alias` nhận thêm `loginKey`, Gateway tự dò cả 3 kiểu và tính giới hạn tần suất theo tên đăng nhập. Gateway bản cũ vẫn dùng được. Không có Gateway thì đọc 3 khóa trên Firebase cùng lúc.
- **Máy từng đăng nhập bằng tên đó:** vào thẳng, không dò nữa (lưu tên đã băm, `hni23_direct_login_ids_v1`). Sai mật khẩu hoặc bị từ chối quyền thì dò lại như thường.
- **Hiện form đăng nhập là mở sẵn kết nối dữ liệu** và xin sẵn mã App Check (khi có Gateway), nên bấm Đăng nhập không phải chờ hai việc này.
- **Gateway không trả lời sau 5 giây** thì dò thẳng trên Firebase.
- Hiệu ứng mở khóa rút từ 0,42 xuống 0,16 giây.
- **Đo trên máy thử** (Firebase giả, trễ 60 ms mỗi lượt đọc, Gateway trả lời sau 600 ms), từ lúc bấm Đăng nhập tới khi vào bảng: Nhân viên 2,9 → 1,6 giây, lần sau trên cùng máy 0,8 giây; Quản lý 2,6 → 1,2 giây.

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

## Điểm mới V22.2

Bản nâng kiểu dữ liệu cho lớp đồng bộ (không đổi dữ liệu, không đổi cách tính tiền, không đổi giao diện):

- **`any` trong lớp đồng bộ giảm từ 501 xuống 128 (−74%):** `cloud-sync/` và `state/` dùng kiểu thật thay cho `any`.
- **Kiểu Firebase compat (`tools/lint/types/firebase-compat.d.ts`):** `FbApp`, `FbAuth`, `FbUser`, `FbDatabase`, `FbReference`, `FbQuery`, `FbDataSnapshot`, `FbOnDisconnect`, `FbTransactionResult`. Mọi biến tham chiếu Cloud (`cloudMonth*Ref`, `acctWatch*Ref`, `devStatusRef`…) có kiểu `FbReference | null`, nên gọi sai tên hàm Firebase bị bắt ngay lúc kiểm tra kiểu.
- **Kiểu luồng đồng bộ (`tools/lint/types/cloud-sync.d.ts`):** `CloudPushCtx` (ngữ cảnh 1 lượt đẩy), `CloudDirtyMetaItem` / `CloudDirtyDayItem` (mục chờ gửi), `CloudStaffDayCtx` (ngày NV đang đẩy), `CloudConflictRecord` (bản xung đột / bản cất), `CloudConfig`, `CloudPayloadNode`, `CloudSelfDeletedEntry`, `FbError`.
- **Setter trạng thái theo đúng kiểu biến:** 229 hàm `setX(v)` trong `state/` khai `@param {typeof x} v`, nên gán sai kiểu vào kho trạng thái bị báo lỗi. Bản đồ dấu vân tay (`cloudLastSyncedMap`…) là `Record<string, string>`, bản đồ mốc giờ là `Record<string, number>`.
- **Khóa số `any` chỉ được giảm:** `tools/lint/typecheck.mjs` đếm chữ `any` trong JSDoc của từng file `cloud-sync/` + `state/` và so với `tools/lint/any-baseline.json`. File nào tăng thì CI báo lỗi. Đã giảm thì chạy `node typecheck.mjs --update-baseline` để khóa mức mới.
- Phần `any` còn lại chủ yếu là nút JSON đọc thẳng từ Firebase (`Record<string, any>`) và vài biến trạng thái mang nhiều dạng giá trị (vd `cloudStaffPinnedSlot`: `null`, `"*"` hoặc số cột).

## Điểm mới V22.1

Bản tái cấu trúc tầng (không đổi dữ liệu, không đổi cách tính tiền, không đổi giao diện):

- **Bỏ hẳn cổng gọi ngược (121 → 0):** xóa `core/ports.js` và `ports-bind.js`. Mọi module giờ import thẳng nhau và đồ thị import vẫn **không có vòng nào**. Kiểu của mọi lời gọi đi thẳng theo hàm thật, không còn lớp gắn hàm lúc nạp app.
- **Đợt 1, hàm dữ liệu xuống tầng lõi:** các hàm hỏi trạng thái được nhiều nơi dùng chuyển vào `core/`: vai trò phiên (`core/session-role.js`: `isRealStaffAccount`, `isStaffCloudAccount`, `isManagerActingAsStaff`…), NV đang sửa (`core/staff-self-edit.js`: `getActiveStaffSelfEditIdx`, `getStaffWriterSlots`…), cấu hình Cloud (`core/cloud-config.js`: `getSavedCloudConfig`, `getCloudStoreId`, `safeStorageSet`…), và `isDayLocked` vào `core/02-month-day-calc.js`.
- **Đợt 2, 10 tín hiệu thay cho gọi ngược (`core/signals.js`):** tầng dưới (dữ liệu, đồng bộ, phiên đăng nhập) không gọi thẳng hàm vẽ giao diện / đẩy Cloud nữa mà phát tín hiệu: `render`, `renderTabs`, `cloudStatus`, `cloudPushNow`, `cloudPushSoon`, `localChanged`, `staffDirty`, `cloudVersion`, `cloudReconnected`, `storageFull`. Module tầng trên tự đăng ký nghe (`onSignal`) ngay trong file của mình. Tín hiệu chạy đồng bộ, nên thứ tự làm việc y như trước.
- **Đợt 3, tách file nhiều tầng:** file vừa có hàm tầng thấp (hỏi trạng thái, tính toán) vừa có hàm tầng cao (hộp thoại, vẽ lại) được tách thành các file nhỏ cùng thư mục, mỗi file một tầng (tên file theo hàm chính, vd `undo-auth-admin/06-end-staff-session.js`). Hàm nhỏ bị kẹp giữa hai tầng được chuyển sang file cùng thư mục mà nó làm việc cùng nhiều nhất. Tổng cộng 42 file mới.
- **Khối tải lười tự khai báo:** mỗi file thuộc khối tải lười ghi `// @chunk reports|export|admin` ở dòng đầu (`bundle-modules.mjs`, `bundle-test.mjs` đọc dòng này), không còn danh sách tên file trong công cụ build.
- **Luật J mới:** cấm vòng import, cấm dùng lại `core/ports.js` / `ports-bind.js`; tên tín hiệu phải nằm trong danh sách của `core/signals.js`, mỗi tín hiệu được phát phải có nơi nghe và mỗi tín hiệu trong danh sách phải còn nơi phát.

## Điểm mới V22.0

Bản nâng chất lượng mã (không đổi dữ liệu, không đổi cách tính tiền, không đổi giao diện):

- **Kiểu dữ liệu cho lớp đồng bộ Cloud:** `cloud-sync/` và kho trạng thái `state/` vào tầng kiểm tra mới `tsconfig.sync.json` (`noImplicitAny`). Mọi tham số và biến đều có kiểu, khoảng 830 chú thích. Kiểu được suy từ cách dùng (TypeScript `inferFromUsage`) rồi rút gọn: chỉ giữ kiểu đơn giản (`string`, `number`, `boolean`, `HniDay`, `Set` / `Map` / `Record`…), còn lại ghi `any` tường minh. Khoảng một nửa là `any`, có thể thu hẹp dần. Biến trạng thái khởi tạo `null` có kiểu `T | null`.
- **Tách 31 file dài:** mọi file có hơn 450 dòng code được tách thành `<tên>-p2.js`. Phần tách ra chỉ gồm các khai báo mà phần còn lại của file gốc không dùng, nên file `-p2` chỉ import từ file gốc, không có import ngược và không tạo vòng. File `-p2` thuộc cùng khối tải lười với file gốc (`bundle-modules.mjs`, `bundle-test.mjs`).
- **Luật E đếm dòng code thật:** không tính dòng trống, chú thích (kể cả JSDoc kiểu) và import. Mức chặn hạ từ 650 xuống **450** dòng code; file mới tối đa **400**. File dài nhất hiện 450 dòng code; 16 file trên 400 bị khóa mức.
- **Giảm cổng gọi ngược 128 → 121:** tính lại thứ tự tầng trên đồ thị import mới (sau khi tách file). Số cổng còn lại là các lời gọi thật từ dữ liệu / đồng bộ lên giao diện. Muốn giảm tiếp thì phải tách logic khỏi giao diện, không chuyển hàm máy móc.

## Điểm mới V21.5

Bản tái cấu trúc phụ thuộc giữa các module (không đổi dữ liệu, không đổi cách tính tiền, không đổi giao diện):

- **Gỡ hết vòng phụ thuộc import:** trước đó 86 trên 120 module import vòng lẫn nhau (lõi import giao diện, giao diện import lõi…). Giờ đồ thị import **không còn vòng nào**. Thứ tự tầng được chọn sao cho phải cắt ít import nhất. Chỉ cần cắt 123 trên 1.802 câu import.
- **Cổng gọi ngược `src/js/modules/core/ports.js`:** 128 hàm mà tầng dưới cần gọi lên tầng trên (vd `renderApp`, `pushDirtyChangesToCloud`, `requireStaffPwForCloud`) đi qua cổng. Cổng là module lá, không import gì, mỗi cổng có kiểu theo hàm thật. `ports-bind.js` (main.js import đầu tiên) gắn hàm thật vào cổng lúc nạp app. Cổng chưa gắn thì báo lỗi rõ tên. Cả hai file do `node tools/lint/gen-app-api.mjs` sinh; CI báo lỗi khi lệch.
- **Luật J chặt nhất:** cấm mọi vòng import. Số cổng khóa trong `architecture-baseline.json` (mục `ports`) và chỉ được giảm. Muốn gọi thêm hàm tầng trên thì phải đưa hàm dùng chung xuống tầng dưới.
- Bỏ vòng nhỏ trong module thuần (`format-vn` → `day-staff` → `data-sanitize` → `format-vn`): tách `buildDayNoteSummary` sang `pure/day-note-summary.js`.
- Unit test: bộ gom test (`tests/helpers/bundle-test.mjs`) bỏ qua cổng khi gắn tên lên sandbox, nên điểm thay hàm của test vẫn trỏ tới hàm thật.
- Dung lượng: `index.html` +10 KB gzip (597,7 / 610 KB) do bảng cổng.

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
- **Cách bật bắt buộc khi đã đủ điều kiện:** (0, từ V22.5) đặt `"appCheckEnforced": true` trong `src/config/cloud-config.json`, phát hành và chờ các máy lên bản mới; (1) đổi `APP_CHECK_ENFORCE = "strict"` trong `worker/wrangler.toml` (CI deploy lại Gateway); (2) Firebase Console → App Check → APIs → **Realtime Database** và **Authentication** → **Enforce**. Lỗi thì đổi lại `"soft"` và bấm **Unenforce**, không mất dữ liệu.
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

## Điểm mới V19.3

- Chuyển sang repo public mới `chottien-hni23` (chạy GitHub Actions miễn phí); dữ liệu test đã thay bằng dữ liệu giả.
- Sửa bài E2E T1-F18-04: bảng Bán máy và Dịch vụ đều có nút "Khoản khác", bài test bấm nút đầu.

## Điểm mới V19.2

- **Giảm phút GitHub Actions** (repo riêng tư chỉ có 2.000 phút miễn phí/tháng):
  - Push lên `master` (lúc merge PR) không chạy lại E2E smoke vì PR đã chạy đạt; vẫn build + unit test + deploy. E2E đầy đủ vẫn chạy hằng tuần (2h sáng Chủ nhật).
  - PR đẩy commit mới thì tự hủy lần chạy CI cũ của PR đó.
  - Chỉ sửa tài liệu (`.md`, `docs/`) thì không chạy CI.

## Điểm mới V19.1

- **Nút trên điện thoại gọn hơn**: thanh trên không còn cắt chữ "HNI2…" (chip Cloud hiện 2 dòng "HNI23 / Đã đồng bộ"), nút Khóa chỉ còn biểu tượng ổ khóa,
  các nút rộng theo chữ. Nút thao tác ngày (In & Báo cáo, Xóa, Kiểm tra sổ, Báo cáo, Khóa ngày) tự giãn, không còn ô trống lệch hàng.
  Tiến độ chốt ngày xếp lưới 3 cột, thấy hết các bước, không phải vuốt ngang.
- **Con số trong Bảng I cùng cỡ chữ** trên điện thoại (ô nhập và ô tổng đều 16px). Mọi ô nhập tiền hiện đủ số hàng trăm triệu (999.999.999);
  ô N-1 / N-2 ở mục IV Công nợ không còn bị cắt số (bảng vuốt ngang, cột Hạng mục đứng yên).
- **Trả góp tài chính, Thu khác ERP, Giảm trừ tiền ERP**: màn Nhân viên luôn hiện đủ; màn Quản lý chỉ hiện khi có NV phát sinh số,
  còn lại gom vào nút "+ Khoản khác".
- **In ngay trong app đã cài trên điện thoại** (không phải mở Safari / Chrome): trên iPhone mở từ Màn hình chính hoặc mở link trong Zalo,
  bấm In thì app tự tạo file PDF đúng mẫu in (Biên bản bàn giao A4 ngang, Giấy nộp tiền MB, Phiếu chốt tiền A5) rồi mở bảng Chia sẻ:
  chọn **In** (máy in AirPrint cùng Wi-Fi), gửi Zalo hoặc lưu Tệp. Trình duyệt thường mà hộp thoại in không mở được cũng có nút "Tạo PDF để in".
  PDF tạo ngay trên máy (thư viện `html2canvas`), không gửi dữ liệu đi đâu.
- **Kiểm thử E2E đầy đủ chạy 1 lần/tuần** lúc 02:00 sáng Chủ nhật giờ Việt Nam (thay cho chạy hằng đêm).

## Điểm mới V19.0

- **Tự khóa sửa ngày lúc 23h (giờ Việt Nam)**: tài khoản Nhân viên chỉ sửa được số của **hôm nay, trước 23h**. Từ 23h, ngày hôm nay tự khóa sửa
  với NV (không còn cho sửa "hôm qua" như từ V16.0). Firebase Rules chặn ngay trên máy chủ (`(now + 7h) % 1 ngày < 23h`), không chỉ app;
  app hiện "🔒 Đã quá 23h — tự khóa sửa" và tự vẽ lại đúng lúc 23h.
- **Quản lý cũng tự khóa sổ lúc 23h**: máy Quản lý / Khu vực đang mở app (hoặc mở lại sau đó) tự khóa sổ các ngày đã quá 23h
  (hôm nay và tối đa 3 ngày trước, ngày cũ hơn giữ nguyên), ghi nhật ký "Tự khóa sổ sau 23h". Khác Nhân viên, Quản lý **mở khóa được**
  như khóa tay (nhập mật khẩu Quản lý); ngày đã mở lại sau khi tự khóa thì không bị tự khóa lần nữa (cờ `autoLocked` trên ngày).
- Số NV sửa trên máy nhưng chưa gửi kịp trước 23h không mất: Cloud từ chối thì app gửi vào mục "Số NV gửi sau khi khóa sổ" để Quản lý duyệt.
- Gồm luôn bản sửa V18.5 bên dưới.

## Điểm mới V18.5

- **Hết báo nhầm "Số NV gửi sau khi khóa sổ"**: máy NV mất mốc đồng bộ (đăng nhập lại, Tải lại toàn bộ...) và nhận phần chung của ngày trước phần số riêng của NV
  từng tạm coi ô NV trên Cloud là trống, nên báo số NV kê (VD "kê nộp 160.000 đ") dù NV không sửa gì. Nay chỉ báo khi đã biết số thật trên Cloud
  và ô NV trên máy khác với lần đồng bộ trước (NV có sửa mà chưa gửi kịp).
- Máy QL tự ẩn mục có số giống hệt ngày đã khóa (mục báo nhầm đã gửi từ máy NV bản cũ).

## Điểm mới V18.4

An toàn hơn, code gọn hơn, dễ đọc hơn (không đổi dữ liệu, không đổi cách dùng):

- **Dễ bấm, dễ đọc hơn (UX/UI)**: trên điện thoại mọi nút và ô nhập ≥ 44px, chữ trong ô nhập 16px (iPhone không tự phóng to);
  trên máy tính nút ≥ 32px; chữ trên màn hình ≥ 12px; dấu ✓ ✖ ⏳ ▶ 🔔 trên nút đổi thành biểu tượng SVG cùng bộ;
  ô chọn 24px; máy bật "Giảm chuyển động" thì tắt hiệu ứng. Bài E2E T9-05 đo các chuẩn này ở 1366 / 390 / 320px.

- **Chặn chạy mã lạ (CSP đầy đủ)**: trang chỉ chạy đúng các đoạn script có mã băm do `build.py` tính lúc build (cả công cụ tờ rơi), script ngoài chỉ từ Firebase; kết nối mạng chỉ tới Firebase, Cloud Gateway (`*.workers.dev`) và Telegram. Chuỗi lạ lỡ lọt vào trang (`<script>`, `onclick=`...) cũng không chạy được. Build tự kiểm tra lại CSP.
- **Chèn HTML qua 1 cửa có bộ lọc**: 158 chỗ `innerHTML` chuyển sang `setHtml()` / `appendHtml()` (`src/js/modules/core/safe-html.js`), tự gỡ thẻ / thuộc tính chạy code trước khi hiển thị. Kiểm tra kiến trúc cấm viết `innerHTML` trực tiếp (luật H).
- **Không còn biến riêng của app trên `window`**: hộp thoại `uiAlert` / `uiConfirm` / `uiPrompt` thành module riêng (gọi thẳng, không qua `alert()` của trình duyệt); các cờ dùng chung chuyển vào kho trạng thái; công cụ tờ rơi nối với app qua `HNI.registerToroi`. CI chặn việc đặt lại (luật I, ESLint `no-alert`). Nút "Xóa sao kê đối chiếu" giờ hỏi bằng hộp thoại của app thay vì hộp của trình duyệt.
- **Kiểm tra kiểu dữ liệu tự động** (`tools/lint/typecheck.mjs`): TypeScript đọc chú thích JSDoc trong code JS (không đổi cách build). Đã sửa các chỗ nó bắt được: 2 hàm đồng bộ có thể đọc vào `null` khi số ô NV sai, 1 tham số thừa, 1 phép trừ ngày.
- **Đo độ phủ unit test trong CI** (`tools/lint/coverage.mjs`): hiện 69% dòng, 72% nhánh, 69% hàm; CI báo lỗi nếu tụt, báo cáo HTML tải về từ trang chạy CI.
- **Chia file lớn**: 8 file JS dài nhất được chia ra, thêm 12 file mới theo nhóm việc (lõi, gửi dữ liệu, lõi đồng bộ, nạp báo cáo, đọc chữ báo cáo, khởi động, hộp Đồng bộ Cloud); file dài nhất còn 882 dòng, CI chặn file quá 900 dòng (luật E).
- **Gọn CSS**: bỏ thêm 455 `!important` thừa (734 → 279) và 1 nhóm CSS không còn dùng. Cách làm: trình duyệt tự đi qua màn đăng nhập, Quản lý, Nhân viên, mọi hộp thoại, mọi tab, 6 cỡ màn hình (máy tính, máy tính bảng, điện thoại, điện thoại nhỏ, điện thoại xoay ngang), chế độ in, chế độ giảm chuyển động và trạng thái rê chuột / chọn ô; so style tính ra trước và sau từng chỗ, chỉ bỏ chỗ không làm đổi gì; vòng kiểm lại cuối với đúng bộ đã bỏ: 0 khác biệt.
- **Dễ đọc hơn**: số 0 trong bảng, chữ phụ trên nút xác nhận của nhân viên và ô kéo thả đậm hơn (đạt độ tương phản WCAG AA). E2E thêm bài kiểm tra khả năng truy cập bằng axe-core (T9-03): màn đăng nhập, Quản lý trên máy tính, Nhân viên trên điện thoại hiện 0 lỗi; số lỗi chỉ được giảm (`tests/e2e/axe-baseline.json`).
- **Hộp thoại dễ dùng với trình đọc màn hình**: E2E quét thêm 8 hộp thoại hay dùng của Quản lý (lịch, tổng hợp tháng, đối chiếu ngân hàng / thẻ, đồng bộ Cloud, sao lưu, nhập JSON, hộp xác nhận) và hộp nhập chữ của NV bằng axe-core; đã gắn nhãn cho 7 ô nhập thiếu nhãn — còn 0 lỗi WCAG A/AA.
- Sửa ô chia mệnh giá ở màn Gộp tháng không lưu được khi gõ (nút cũ gọi hàm không còn trong `window.HNI`).

## Điểm mới V18.3

Đồng bộ nhiều máy an toàn hơn và code gọn hơn (không đổi dữ liệu cũ):

- **Báo xung đột ngay khi xảy ra**: hai máy cùng sửa một ô ra hai số khác nhau → nút ⚠️ trên thanh trên hiện số xung đột chưa xem. Mở ra thấy từng ô: "Số máy này" và "Số máy khác", chọn **Dùng số này** để sửa, hoặc **Xong, ẩn**.
- **Bản ghi xung đột lưu lên Cloud** (`stores/<cửa hàng>/conflicts`): quản lý xem được từ máy nào cũng được, không mất khi đổi máy; vẫn tải được file sao lưu.
- **Lịch sử sửa trên server** (`stores/<cửa hàng>/history`): mỗi lần lưu ghi ai sửa ô nào, từ số nào thành số nào. Menu Tính năng → "Lịch sử sửa ngày đang xem", có nút **↩ Hoàn tác** từng thay đổi.
- **Cảnh báo dữ liệu chưa gửi**: chip Cloud ghi "Chưa gửi được N · X phút" (màu đỏ) khi kẹt quá 5 phút; đăng xuất khi còn dữ liệu chưa gửi phải xác nhận lần nữa.
- **Sửa lỗi đồng bộ**: máy vừa mất mạng rồi gửi lại có thể hiện số cũ khác với Cloud — đã sửa.
- **Kiểm tra trên Firebase thật** sau mỗi lần đưa lên: 2 máy cùng sửa, 20 lần ghi cùng lúc, mất mạng rồi gửi lại, nhân viên ghi đúng lúc quản lý khóa ngày (dùng cửa hàng và tài khoản thử, tự xóa sau khi chạy).
- **Cấu trúc code**: CSS đặt tên theo vai trò (`base/`, `theme.css`, `features.css`, `phone.css`, `sync.css`, token chung `--ui-*`) gỡ 401 `!important` thừa (1.135 → 734, đã so style trên 160 màn hình × cỡ máy, giao diện y nguyên) và có kiểm tra tự động chặn CSS phình thêm; Worker chia thành 11 file theo chức năng trong `worker/src/`.

## Điểm mới V18.2

Giao diện dễ dùng hơn trên điện thoại (cách làm nghiệp vụ giữ nguyên, không đổi dữ liệu):

- **Thanh trên gọn còn 2 hàng**: logo + tháng/năm, các nút (Tổng tháng, Chuyển sang NV, Cloud, Tính năng) xếp 1 hàng.
- **Thông báo nổi hiện ở trên cùng**, chạm để tắt, câu dài hiện lâu hơn — không còn che ô nhập số tờ và nút xác nhận ở đáy.
- **Nút & ô nhập to hơn** (≥40px; ô số tờ 44px, chữ 17px) cho dễ bấm bằng ngón tay.
- **Nhân viên**: Bảng kê tiền nộp (đếm tờ) lên ngay dưới thanh trạng thái, Bảng I xuống dưới. Nút xác nhận ở đáy luôn ghi rõ chữ và số đã đếm / thừa thiếu, **chạm 1 lần** là mở hộp xác nhận (trước đây phải chạm 2 lần).
- **Quản lý**: 4 ô tóm tắt gọn 2×2 (giữ chỗ cả khi ngày trống để bảng không nhảy khi gõ số đầu tiên); tiến độ chốt ngày 1 hàng vuốt ngang; 5 nút thao tác ngày xếp lưới 3 cột; cột tên dòng Bảng I rộng hơn (bớt xuống 3–4 dòng).
- Hộp thoại: nút Đồng ý **màu đỏ chỉ cho việc xóa / ghi đè / thu quyền / đăng xuất**; cảnh báo thường dùng màu cam.
- Hộp "Xác nhận Mã nhân viên": ô nhập to, gợi ý ngắn, nút chính rộng dễ bấm.
- Thêm biểu tượng nét (SVG) cho các nút còn dùng emoji (🔌 ⬇ ⬆ 📜 🐞 🧹) để đồng bộ giao diện.
- **Test E2E trên khung điện thoại** (`tests/e2e/tier9_mobile.py`, chạy trong CI smoke): 390×844 cảm ứng, cả 2 vai — nạp ERP → NV giải trình/xác nhận chạm 1 lần → QL khóa sổ; kiểm tra bố cục, vùng chạm ≥40px, không tràn ngang.
- **Font chữ tách ra `hni-fonts.css`** (trước nhúng ~205KB trong `index.html`): file app nén gzip giảm từ ~626KB còn ~474KB. Service Worker lưu font vào cache riêng `hni-fonts-1` (không xóa khi lên bản mới, đổi font thì nâng số). Bộ file web xuất ra thêm `hni-fonts.css` (9 file).
- **Dọn CSS**: bỏ 150 khai báo bị ghi đè hoàn toàn (cùng selector, cùng ngữ cảnh @media, có khai báo sau thắng). Đã so sánh `getComputedStyle` của ~37.000 phần tử ở 14 màn (máy tính + điện thoại, QL + NV, hộp thoại, bản in) trước/sau: không khác.
- **Màn phụ trên điện thoại**: đang mở hộp thì thông báo nổi xuống đáy (không che nút Đóng); bảng Nhân sự vuốt ngang trong khung.
- **Hướng dẫn 1 trang cho Nhân viên**: `HUONG_DAN_NHAN_VIEN.md`.
- **CI mới `rules-live-check`** (thiếu secret `FIREBASE_SERVICE_ACCOUNT` thì báo lỗi, không bỏ qua): kiểm tra Rules đang chạy trên **Firebase thật** (NV chỉ sửa số hôm nay/hôm qua, không sửa cột người khác, ngày đã khóa thì chặn, QL sửa được ngày cũ) bằng cửa hàng thử riêng `stores/zz-rulecheck-…` và 2 tài khoản thử tạm — chạy xong tự xóa sạch, không đụng `stores/HNI23`. Script: `tests/rules-live/live-check.mjs`.

## Điểm mới V18.1

Dọn cấu trúc code (không đổi cách dùng, không đổi dữ liệu):

- **Nút bấm không còn gọi hàm bằng chữ.** 533 chỗ `onclick="HNI.x(...)"` (và các sự kiện change/input/keydown/kéo thả) đổi thành `data-act-<sự kiện>="x(...)"`. `src/js/modules/core/ui-actions.js` gắn sự kiện thẳng lên từng phần tử (giữ đúng thứ tự và cách lan sự kiện như onclick cũ). Đối số chỉ được là giá trị cố định hoặc `this.value`/`this.checked`/`this.files`/`this.dataset.x`/`event`; cờ `@self @enter @stop @prevent @reset`.
- Danh sách hàm nút bấm `src/js/modules/action-registry.js` do `tools/lint/gen-app-api.mjs` sinh ra, import thẳng từng hàm: gõ sai tên → CI báo lỗi, hàm bị xóa → esbuild báo lỗi. Còn sót thuộc tính `on...=` → CI báo lỗi.
- `window.HNI` thu nhỏ từ 348 còn 41 tên, chỉ cho công cụ tờ rơi và kiểm thử E2E.
- Sửa nút "Xem bảng Nhận tiền" trong hộp kiểm tra trước khóa sổ (trước đây gọi hàm không tồn tại).
- Chia nhỏ file lớn: màn hình chính (2.930 dòng → 6 file trong `render-views/`), ghi số (2.640 dòng → 6 file trong `data-mutations/`), CSS nền 4.700 dòng → 8 phần trong `src/css/02-base/` (build ghép theo thứ tự tên, CSS ra giống hệt).
- Bỏ khoảng 440 nhãn phiên bản kiểu "V5.4:" trong chú thích code/CSS (lịch sử đã có ở README/Hướng dẫn); nội dung giải thích giữ nguyên.

## Điểm mới V18.0

Chuyển sang module ES — giai đoạn 4, hoàn tất (không đổi cách dùng, không đổi dữ liệu):

- **Bỏ hẳn cầu nối tạm**: app không còn gắn ~1.700 hàm/biến lên `globalThis`. `legacy-bridge.js`, `legacy-api.js` và `src/js/main-files.json` đã xóa; phần khởi động cuối cùng chuyển vào `src/js/modules/boot/boot.js`.
- Phần ngoài khối module chỉ gọi app qua **`window.HNI`** (`src/js/modules/app-api.js`, 338 tên): nút bấm trong HTML viết `onclick="HNI.tênHàm(...)"`, công cụ tờ rơi (`src/toroi/host.js`) và kiểm thử E2E dùng `HNI.x`. Danh sách do `tools/lint/gen-app-api.mjs` sinh ra; CI báo lỗi nếu thiếu/thừa tên.
- `APP_VERSION` nằm riêng trong `src/js/app-version.js` (script thường 1 dòng; build/CI/tự cập nhật đọc file này).
- Unit test dùng bản gom riêng `tests/helpers/bundle-test.mjs`: cầu nối và "điểm thay hàm" chỉ có trong test; code app không còn gọi `globalThis.tênHàm(...)`.
- Kiểm tra kiến trúc thêm luật **G** (không `globalThis` trong module, `window.HNI` khớp danh sách); bỏ luật E/F của cầu nối.
- E2E: 1 kịch bản đồng bộ (tier6) trước đây thay hàm đẩy Cloud từ trang; từ V17.2 lệnh thay đó đã không còn tác dụng, nay bỏ hẳn (kịch bản giữ nguyên các bước).

## Điểm mới V17.5

Chuyển sang module ES — giai đoạn 3 xong (không đổi cách dùng, không đổi dữ liệu):

- Nhóm **lõi** (`01-core-dialogs-state.js`: hộp thoại, lưu/nạp dữ liệu, IndexedDB, logo, bắt lỗi, thu/mở mục) và nhóm **khởi động** (`08-pwa-boot.js`: PWA, tải bộ file web, hướng dẫn cài) thành module `src/js/modules/core/` và `src/js/modules/pwa-boot/`.
- Code cũ chỉ còn ~140 dòng "khởi động": `01-core-dialogs-state.js` giữ `APP_VERSION` + các việc lúc nạp trang (hộp thoại, logo, bắt lỗi, nạp dữ liệu); `08-pwa-boot.js` giữ mẫu Service Worker (chèn lúc build), danh sách `install…()` của các nhóm và hàm `init()` khởi động app.
- `legacy-api.js` còn 11 hàm (hộp thoại `ui*`, công cụ tờ rơi, `getAppVersion`, `buildWebServiceWorkerJs`). Giai đoạn 4 sẽ dọn test và bỏ cầu nối tạm.

## Điểm mới V17.4

Chuyển sang module ES — giai đoạn 3e+3f (không đổi cách dùng, không đổi dữ liệu):

- Nhóm **hiển thị** (`src/js/02-render-views.js`, ~2.900 dòng: vẽ bảng tháng/ngày, thẻ NV, nút nổi) thành module `src/js/modules/render-views/`.
- Nhóm **hoàn tác / đăng nhập / quản trị** (`src/js/03-undo-auth-admin/`, 9 file: hoàn tác, vai trò & phiên đăng nhập, máy đang dùng, sao lưu Cloud, phân quyền, mã NV, làm thay NV, duyệt, thông báo Gateway) thành module `src/js/modules/undo-auth-admin/`.
- Các việc chạy lúc nạp trang của 2 nhóm này (bộ nghe sự kiện, hẹn giờ sao lưu / hết phiên NV) gói vào hàm `install…()` / `start…Timer()` và gọi ở đầu `08-pwa-boot.js`, đúng thứ tự cũ. Code cũ nay chỉ còn `01-core-dialogs-state.js` và `08-pwa-boot.js`.
- 20 hàm mà unit test cần thay tạm (VD `renderApp`, `renderTabs`, `updateAuthButtons`, `showQuickToast`, `downloadBlobFile`, `signInWithLoginId`) được module gọi qua `globalThis.` — hành vi chạy thật không đổi. Giai đoạn 4 sẽ bỏ dần cách này khi sửa lại test.
- `legacy-api.js` còn 35 hàm (chỉ còn hàm của 01 và 08).

## Điểm mới V17.3

Chuyển sang module ES — giai đoạn 3d (không đổi cách dùng, không đổi dữ liệu):

- Nhóm **in / xuất file / lưu trữ** (`src/js/06-print-export-storage/`, 9 file ~4.200 dòng: phiếu NV, bàn giao ca, xuất Excel/JSON, sao lưu tháng, mật khẩu file, đồng bộ thư mục, tự cập nhật, in trên điện thoại) thành module `src/js/modules/print-export-storage/`.
- Các bộ nghe sự kiện của nhóm (phím tắt, menu, in, rời trang, đồng bộ giữa các tab) gói vào 4 hàm `install…Listeners()` và được gắn ở đầu `08-pwa-boot.js`, giữ đúng thứ tự cũ.
- `legacy-api.js` còn 116 hàm.

## Điểm mới V17.2

Chuyển sang module ES — giai đoạn 3c (không đổi cách dùng, không đổi dữ liệu):

- Nhóm **đồng bộ Cloud** (`src/js/07-cloud-sync/`, 11 file ~9.000 dòng: cấu hình Firebase, đăng nhập bắt buộc, gộp 3 chiều, nghe realtime, đẩy/kéo dữ liệu) thành module `src/js/modules/cloud-sync/`. Sơ đồ: `src/js/modules/cloud-sync/README.md`.
- Hàm của code cũ có thể vắng mặt (công cụ tờ rơi, hộp thoại) vẫn được kiểm tra trước khi gọi như trước.
- Module đọc số phiên bản qua hàm `getAppVersion()`; `legacy-api.js` nay 130 hàm (sẽ giảm dần khi các nhóm còn lại chuyển xong).

## Điểm mới V17.1

Chuyển sang module ES — giai đoạn 3b (không đổi cách dùng, không đổi dữ liệu):

- 98 hằng số còn nằm trong code cũ chuyển vào module: 77 khóa lưu trữ / hằng cấu hình vào `src/js/modules/pure/app-keys.js` (kể cả `FIREBASE_SDK_VER`; công cụ kiểm tra bản SDK đã trỏ sang file mới), 21 đối tượng dùng chung (Set/Map đệm) vào kho trạng thái. Riêng `APP_VERSION` và mẫu Service Worker vẫn ở code cũ vì công cụ build/cập nhật đọc trực tiếp.
- Nhóm **sửa dữ liệu** (`src/js/04-data-mutations.js`, ~2.500 dòng: nhập số, khóa sổ, kiểm tra trước khóa, xóa dữ liệu ngày/NV) thành module `src/js/modules/data-mutations/`.
- Nhóm nạp báo cáo gọi thẳng module sửa dữ liệu thay vì qua cửa gọi code cũ; `legacy-api.js` còn 48 hàm.

## Điểm mới V17.0

Chuyển sang module ES — giai đoạn 3 bắt đầu: **nhóm nạp báo cáo là module thật** (không đổi cách dùng, không đổi dữ liệu):

- 14 file của `src/js/05-reports-import/` (~7.700 dòng: đọc file, nhận diện báo cáo, khớp nhân viên, ghi số, HĐ 098, BCCS/CCQ, tìm kiếm tháng, đối chiếu thẻ/CK/ngân hàng) chuyển thành module trong `src/js/modules/reports-import/`, mỗi file khai báo rõ `import` những gì nó dùng và `export` những gì nó cho ra. Code này giờ chạy ở chế độ nghiêm ngặt (strict mode) của JavaScript.
- Gọi sang phần code cũ chưa chuyển đi qua `src/js/modules/legacy-api.js` (40 hàm, mỗi dòng chuyển tiếp tới hàm cùng tên). CI (luật F) bắt xóa dòng khi phần đó đã thành module.
- 3 hằng/đối tượng dùng chung chuyển vào module (`SHARED_REPORT_MAX_AGE_MS`, `expandPaymentGroups`, `staffSelfEditCtx`). Luật C (chỉ nhóm sở hữu gọi `setX`) áp cả cho module tính năng.
- Hạn dung lượng bản build chưa thu gọn nâng lên 2,6 MB (bản phát hành thu gọn ~2,1 MB).

## Điểm mới V16.5

Chuyển sang module ES — giai đoạn 2/4: **kho trạng thái** (không đổi cách dùng, không đổi dữ liệu):

- Toàn bộ 200 biến trạng thái của app (dữ liệu `db`, tháng/ngày đang xem, đăng nhập, đồng bộ Cloud, ...) chuyển khỏi code cũ vào 8 module kho `src/js/modules/state/<nhóm>.js`. Mỗi biến là `export let` kèm hàm `setX`; module khác không gán được biến của kho (ngôn ngữ chặn).
- 606 chỗ code cũ gán thẳng biến đã đổi thành gọi `setX(...)`. ESLint (`no-global-assign`) báo lỗi nếu code cũ gán thẳng lại; CI (`architecture.mjs`, luật C) chỉ cho nhóm sở hữu gọi `setX`, trừ 28 cửa công khai có từ V16.3 (`setDb`, `setCurrentTab`, ...).
- Cầu nối gắn mỗi biến lên `globalThis` dạng thuộc tính đọc giá trị hiện tại của kho, nên nút bấm, unit test và E2E cũ vẫn đọc/đặt được trạng thái như trước.

## Điểm mới V16.4

Bắt đầu chuyển app sang **module ES thật** (giai đoạn 1/4; không đổi cách dùng, không đổi dữ liệu):

- Khoảng 3.300 dòng code thuần (hằng số, làm sạch dữ liệu, định dạng tiền/giờ VN, chia mệnh giá, băm mật khẩu & mã ERP, đọc chữ báo cáo, **lõi đồng bộ**) chuyển thành 9 module trong `src/js/modules/pure/`, có `import`/`export` rõ ràng. Lõi đồng bộ trước đây ở `07-cloud-sync/00-sync-core.js` nay là `modules/pure/sync-core.js`.
- Module thuần **không thể** dùng biến của app, `document`, `localStorage`...: ESLint báo lỗi ngay (chỉ được dùng hàm có sẵn của JavaScript và những gì đã `import`). Mã cửa hàng cho băm ERP được app cài vào qua `setErpHashStoreIdProvider` thay vì module tự đọc cấu hình.
- `build.py` gom module bằng esbuild (cần `cd tools/minify && npm ci`), chạy trước code cũ; **cầu nối** `modules/legacy-bridge.js` gắn các hàm lên `globalThis` để code cũ, nút bấm và test vẫn chạy như trước. Unit test dựng script giống hệt bản build (`tests/helpers/main-script.js`); test Worker import thẳng `BM_ROWS`/`DV_ROWS` từ module.
- CI (`architecture.mjs`): module thuần chỉ import module thuần và không chạy lệnh khi nạp; tên qua cầu nối không được khai báo lại trong code cũ. Hạn dung lượng bản build chưa thu gọn nâng lên 2,5 MB (bản phát hành thu gọn ~2,07 MB).

## Điểm mới V16.3

Sắp xếp lại code cho dễ bảo trì (không đổi cách dùng, không đổi dữ liệu):

- Không còn hàm nào dài quá 200 dòng. Các hàm lớn nhất đã được tách thành từng bước có tên: đọc báo cáo tải lên (1.198 dòng), vẽ màn hình ngày (972 dòng — HTML ra giống hệt bản cũ), khởi động app (675 dòng), ghi số nhập (471 dòng), dò nhân viên theo dòng báo cáo, hoàn tác, kiểm tra trước khóa sổ, hóa đơn 098, đọc file Excel, tìm kiếm tháng, file xuất mang đi.
- Mỗi biến dùng chung có một nhóm sở hữu; nhóm khác muốn đổi phải gọi hàm `set...` của nhóm đó (28 biến trước đây bị ghi chéo nhóm). 5 biến không bao giờ đổi chuyển thành hằng.
- CI (`tools/lint/architecture.mjs`) chặn ghi chéo nhóm và chặn hàm dài quá 200 dòng (kể cả callback). Sơ đồ: `src/js/README.md`.

## Điểm mới V16.2

- **Thêm 2 loại báo cáo thật (ẩn danh) vào bộ test luôn chạy trên CI:** *BCCS2 – Báo cáo doanh thu (DV 098 + BankPlus)* và *Tổng hợp – Doanh số theo nhân viên bán (ERP)* ngày 12/12/2026, trong `tests/fixtures/real_anon/` (chỉ đổi tên NV ngoài danh sách; giữ mã NV và số liệu). Tạo lại bằng `anonymize_real_reports.py erp|bccs`.
- Unit test `m1-reports-import` 61: nhận đúng loại + ngày báo cáo (không lấy ngày in 13/12), chia DV 098 / BankPlus / ERP đúng 6 NV, khớp dòng tổng cộng của file, HĐ 098 5 dòng = 1.100.000 đ.

## Điểm mới V16.1

Tái cấu trúc phần đồng bộ Cloud (không đổi cách dùng, không đổi dữ liệu):

- Toàn bộ phép tính gộp/tách dữ liệu đồng bộ gom vào **lõi thuần** `src/js/07-cloud-sync/00-sync-core.js` (không gọi Firebase, không chạm giao diện; từ V16.4 là module `src/js/modules/pure/sync-core.js`).
- Các hàm đồng bộ dài (đẩy Cloud ~1.100 dòng, gộp 3 chiều ~440 dòng, bộ nghe realtime ~360 dòng, tải cột NV ~240 dòng) tách thành các bước có tên; mọi hàm trong `07-cloud-sync/` nay ≤ 200 dòng.
- Phần khác của app không còn ghi thẳng biến trạng thái đồng bộ, mà gọi hàm (`cancelScheduledCloudPush`, `withCloudApplyingRemote`, ...).
- CI có thêm bước `tools/lint/architecture.mjs` giữ các ranh giới trên (lõi thuần, biến đồng bộ có chủ, độ dài hàm). Sơ đồ chi tiết: `src/js/07-cloud-sync/README.md` (từ V17.2: `src/js/modules/cloud-sync/README.md`).

## Điểm mới V16.0

Siết bảo mật ở Firebase Rules (không chỉ chặn trong app):

- **NV chỉ ghi được số của hôm nay và hôm qua (giờ Việt Nam)** ngay ở Rules: nhánh `dayStaff` / `dayShared` từ chối ngày cũ hơn hoặc ngày tương lai, kể cả khi NV vượt qua app. Rules tự tính "hôm nay" từ giờ máy chủ Firebase (`now` + 7 giờ), không tin giờ trên điện thoại; bảng năm trong Rules dùng được tới hết năm 2045. Số gửi quá hạn (VD sửa lúc 23:59 mà mất mạng tới sáng) không mất: app chuyển vào **📨 Số gửi sau khóa sổ** cho Quản lý xem như trước.
- **TK Nhân viên chưa được Admin gắn cột** không còn đọc/ghi được cột của mọi NV (trước đây "chưa gắn" = ghi được mọi cột). Admin chọn cột cụ thể, hoặc **🌐 Mọi cột (máy chung)** cho máy dùng chung. App báo rõ khi TK chưa được gắn cột.
- **Đóng tra cứu tên đăng nhập công khai (L1):** TK cấp bằng *mã tạm* giờ tra email bằng khóa `p_…` băm kéo giãn từ **tên + mật khẩu** + mã kho, nên người lạ chỉ biết tên đăng nhập không tra ra được email. Danh sách khóa chỉ Admin đọc. Khóa kiểu cũ (`h_…` / tên thường) còn đọc được để không khóa ngoài người đang dùng; người đó đăng nhập lại 1 lần là app tự chuyển sang khóa mới và xóa khóa cũ. Đổi mật khẩu, Admin đặt lại MK qua Gateway, cấp mã tạm mới đều tự ghi lại khóa.

## Điểm mới V15.5

Rà soát lại toàn bộ code (app, Gateway, Rules, CI) và sửa các lỗi tìm được:

- **Chặn tin giả chặn báo cáo cuối ngày:** Nhân viên không còn dùng được khóa chống trùng của Cron (`cron_…`, `r2_…`) hay khóa khóa sổ của Quản lý (`eod_lock_…`) — trước đây NV có thể làm Cron tổng kết cuối ngày bỏ qua vì tưởng "đã gửi". Gateway trả `RESERVED_DEDUPE_KEY`, Rules chặn hàng chờ, máy Quản lý chỉ chuyển tiếp khóa `staff_close_…`.
- **Tổng kết Ca 1 (16:00):** đọc Firebase lỗi thì không gửi "chưa có NV nào chọn Ca 1" sai sự thật, lượt Cron sau tự gửi lại.
- **Tra cứu Telegram** (`/ngay`, `/nv`, `/chuachot`, `/lech`, `/tongthang`, bảng nút): đọc Firebase lỗi thì báo "chưa đọc được số liệu" thay vì trả 0đ / chưa có số liệu.
- **NV sửa hôm nay / hôm qua theo giờ Việt Nam**, không theo múi giờ cài trên điện thoại (máy để sai múi giờ trước đây bị chặn từ 0h–7h sáng).
- **Duyệt lệch tiền** luôn ghi đúng số lệch đang duyệt (trước đây giữ số lệch cũ nếu NV đã sửa số sau khi xác nhận → báo cáo Telegram sai số lệch).
- **Đăng xuất** thoát luôn chế độ "QL làm thay NV".
- **CI:** chỉ deploy web/Gateway khi bài test Rules cũng đạt (tránh app mới lên mà Rules mới bị chặn).

## Điểm mới V15.4

- **Bài test theo báo cáo thật, luôn chạy trên CI:** thêm `tests/fixtures/real_anon/` gồm bản **ẩn danh** của sao kê MB TK Bán máy, TK Dịch vụ và *Báo cáo thanh toán thẻ* 01–12/12/2026 (giữ cấu trúc file + số tiền; đổi tên khách, số TK đối ứng, mã giao dịch, số dư). Tạo lại bằng `python3 tests/fixtures/anonymize_real_reports.py bank|card <file gốc> <file ra>` (file gốc không đưa vào repo).
- Unit test mới (`m1-reports-import` 58–60): CK DV và tiền nộp từ sao kê thật (mẫu `Nop tien`, CRM viết liền `HNI23NOPTIEN-…`, Ghi nợ `649001`, dòng TỔNG CỘNG), nạp nhầm sao kê TK Bán máy vào *Nạp báo cáo* không cộng vào CK DV, báo cáo thẻ đủ 7 loại thẻ (ONEPAY, MoMo Online, VNP-ONLINE, Kredivo Online…) và cả tháng khớp khi app nhập đủ.
- E2E smoke mới **Tier 8** (`tests/e2e/tier8_v15.py`): Tổng tháng chọn khoảng ngày trên giao diện; *Đối chiếu số liệu* nạp 2 sao kê + báo cáo thẻ qua nút trong menu.

## Điểm mới V15.3

- **Sửa lỗi mất số NV khi đồng bộ:** xóa số NV làm ngày trống không còn xóa thẳng cả ngày trên Cloud (`days` + `dayStaff` + `dayShared`) mà đi qua transaction; ngày máy khác vừa khóa sổ được giữ nguyên, số NV khác vừa gửi không bị xóa.
- **Ghi đè "mềm"** cho *Xóa trắng ngày* và *Hoàn tác nạp báo cáo*: không mở khóa ngày đã bị máy khác khóa sổ; ô NV gửi sau mốc máy Quản lý đã thấy được chuyển vào **📨 Số gửi sau khóa sổ** thay vì xóa. Chỉ *Khôi phục từ file* (đã xác nhận) mới ghi đè cứng. Nén gọn tháng cũ lỗi mạng không còn ghi đè cưỡng bức cả tháng.
- **Phân quyền:** quyền + cột NV ghi trong 1 lệnh (không còn lỗi ghi cột bị bỏ qua); danh sách hiện **⚠️ Chưa gắn cột**. Rules chặn NV giả cờ `byManager` trên `dayShared` để giành CCQ của người khác.
- Hoàn tác nạp báo cáo kiểm tra lại khóa sổ sau khi nhập mật khẩu.
- **Khôi phục từ file khi bật Cloud chỉ Admin** (ghi đè cứng mọi máy, kể cả ngày đã khóa).
- **Đăng xuất mọi máy có hiệu lực ở Rules + Gateway:** phiên đăng nhập trước mốc `kick` bị Firebase và Worker từ chối (so `auth.token.auth_time`).
- **Hàng chờ thông báo `notifyQueue`:** NV chỉ ghi loại `staff_close` kèm `byUid`; máy Quản lý chỉ chuyển tiếp loại này, tối đa 30 tin/giờ mỗi NV.
- **Chỉ 1 tab được sửa** trên mỗi trình duyệt (BroadcastChannel): tab cũ khóa chỉ xem, không ghi máy / không đẩy Cloud.
- **Đối chiếu ngân hàng:** tối đa 400 khoản/tháng và báo rõ khi vượt; ngày nộp kế tiếp sang tháng sau bỏ qua ngày lễ; nhận TK theo tên file khi sao kê không đủ dấu hiệu, báo ⚠️ khi chưa chắc.
- **Khóa sổ giữ nguyên phiếu nộp:** *Khóa tất cả ngày trước hôm nay* và *Quản lý đã nhận tiền* chốt chế độ gộp công nợ N-1/N-2 trước khi khóa (như nút 🔒), số trên giấy nộp không tự đổi sau khi khóa.
- **Ctrl+Z an toàn hơn cho Quản lý:** hoàn tác cả tháng không mở khóa ngày đang khóa sổ (mở khóa phải qua nút 🔓); hoàn tác cả tháng / cả ngày giữ số NV gửi lên sau thao tác đó.
- Số bị Cloud từ chối quá lớn để gửi cho Quản lý thì báo rõ; gửi lỗi mạng thì lần sau gửi lại. Tự cập nhật bản mới hoãn khi đang mở hộp thoại (tối đa 10 phút).
- CI tự deploy Gateway mỗi lần đưa bản mới lên master khi đã đặt biến `GATEWAY_URL`. Sao lưu Cloud hằng ngày bỏ qua bản trùng nội dung với bản gần nhất. `calcDay` có bộ nhớ đệm cho tháng khác / góc nhìn NV.

## Điểm mới V15.2

- Mục mới **🧾 Đối chiếu số liệu** trong `🛠️ Tính năng ▾` (chỉ Quản lý / Admin), gồm **🏦 Tiền nộp ngân hàng** (chuyển từ V15.1) và **💳 Tổng hợp thanh toán thẻ**.
- **Tổng hợp thanh toán thẻ**: nạp file *Báo cáo thanh toán thẻ* nhiều ngày; app so từng ngày với số thẻ đã nhập theo 12 loại thẻ và theo nhân viên (cột THU NGÂN), báo ✅ Khớp / 🔀 Lệch người nhập / ⚠️ Lệch số tiền / 🚨 App chưa nhập; ngày đã nạp chi tiết khoản thẻ thì chỉ ra từng giao dịch có trong báo cáo mà app chưa có và ngược lại. Mặc định xem **theo trường hợp lệch**: mỗi chỗ lệch ghi rõ ngày, nhân viên, loại thẻ, số báo cáo / app / chênh (chưa nhập ngày, NV chưa nhập, sai số tiền, app thừa, ghi nhầm người, thu ngân lạ, giao dịch thiếu / thừa). Chỉ đọc, không ghi dữ liệu ngày.

## Điểm mới V15.1

- **Đối chiếu tiền nộp ngân hàng** (`🛠️ Tính năng ▾` → `🏦 Đối chiếu tiền nộp ngân hàng`, chỉ Quản lý / Admin): nạp *Báo cáo chi tiết số dư tài khoản ngân hàng của siêu thị* (nhiều ngày) của TK Bán máy và TK Dịch vụ. App tự nhận file nào là TK nào, chỉ lấy tiền **nộp tại quầy (mã TT…)** và **nộp CRM**, bỏ qua tiền khách chuyển khoản. Mỗi giấy nộp (Mục V) được so với tiền vào tài khoản ở ngày nộp kế tiếp: ✅ Khớp, ✅ Khớp (nộp chung nhiều ngày / có CRM), ⚠️ Lệch số tiền, 🚨 Chưa thấy tiền vào, ⏳ Chờ sao kê. Có lọc theo tài khoản, trạng thái, khoảng ngày; danh sách nộp CRM theo ngày và các khoản tiền vào chưa khớp giấy nộp nào. Mục V của từng ngày có dòng trạng thái 🏦 Ngân hàng.
- Dữ liệu sao kê lưu gọn trong cấu hình tháng (`meta.bankDeps`, chỉ các khoản nộp tiền mặt) nên đồng bộ mọi máy Quản lý, không ghi vào ngày đã khóa sổ, hoàn tác được bằng `Ctrl + Z`.

## Điểm mới V15.0

- **Tổng tháng theo khoảng ngày:** popup *Tổng tháng* có thêm thanh **Từ ngày – đến ngày**. Mặc định **lũy kế từ ngày 1 đến hôm nay** (tháng khác: cả tháng). Nút nhanh *Lũy kế đến hôm nay*, *Hôm nay*, *Cả tháng*; chọn Từ = Đến để xem 1 ngày, hoặc vài ngày liền nhau. Mọi chỉ số chỉ cộng các ngày trong khoảng đã chọn.

## Điểm mới V14.5

- **Sửa lỗi chạy tay Netlify:** chạy workflow với `deploy_target` = `netlify` trước đây vẫn deploy lại Gateway Cloudflare (do biến `DEPLOY_WORKER`), rồi kiểm tra trang Cloudflare chưa lên bản mới nên báo lỗi và quay Gateway về bản trước. Nay chọn `netlify` thì job Cloudflare bỏ qua hẳn, chỉ deploy Netlify.

## Điểm mới V14.4

- **Đưa app lên Netlify** (`https://hni23.netlify.app`) bằng 1 lần bấm *Run workflow* (cần duyệt, không tự chạy), dùng chung bản build đã test với Cloudflare. Xem mục *Tự động deploy Netlify*.

## Điểm mới V14.3

- **Nút In trên điện thoại:** mọi nút In (giấy nộp tiền MB, phiếu chốt tiền NV, biên bản bàn giao ca) đi qua `hniRequestPrint()` (`src/js/modules/print-export-storage/09-mobile-print.js`). Trình duyệt nhúng của Zalo / Facebook (Android WebView, iOS WKWebView) và app iPhone đã "Thêm vào MH chính" bỏ qua `window.print()` mà không báo lỗi, nên trước đây bấm In không có gì xảy ra. Nay trên điện thoại, nếu sau ~2 giây hộp thoại in không mở, app báo lý do và có nút **Mở bằng Chrome** (Android, `intent://`) / **Mở bằng Safari** (iOS 17+, `x-safari-https://`) để in.
- **Mục Dịch vụ (DV 098) của Quản lý gọn hơn:** `Chuyển mạng giữ số`, `Sim đã thanh toán`, `Giảm trừ tiền dịch vụ`, `Thu khác dịch vụ` gom vào nút **＋ Khoản khác** cùng `Cước`, `Cước đóng trước`; dòng nào có nhân viên phát sinh số thì tự hiện ra. Luôn hiện: `DV 098`, `Bank (BankPlus)`, `Chuyển khoản dịch vụ` (`DV_MANAGER_ALWAYS_SHOW_KEYS`). Giao diện Nhân viên không đổi (vẫn thấy đủ mọi dòng).

## Điểm mới V14.2

- **Sắp xếp lại mục Dịch vụ (DV 098)** theo thứ tự: `DV 098`, `Bank (BankPlus)`, `Cước`, `Cước đóng trước`, `Chuyển mạng giữ số`, `Sim đã thanh toán`, `Giảm trừ tiền dịch vụ`, `Thu khác dịch vụ`, `Chuyển khoản dịch vụ` — áp dụng cho bảng chốt (QL & NV), phiếu in, xuất Excel.
- **Đổi tên `CMGS` thành `Chuyển mạng giữ số`** (dữ liệu cũ giữ nguyên, key vẫn là `cmgs`).
- **Nhân viên được tự sửa dòng `Sim đã thanh toán`** (đổi tên từ `SIM TT ONLINE`): thêm `sim_online` vào `STAFF_ALWAYS_OPEN_KEYS` (nay 10 mục luôn mở cho NV).
- **Đổi người cùng STT giữa tháng:** sửa tên ở bảng Nhân sự của 1 STT đã có số liệu, app hỏi **"Người mới vào thay"** (hỏi từ ngày nào; các ngày trước được giữ tên + mã ERP/BCCS2 người cũ qua `dayStaffOverrides`, mã của STT được xóa để nhập mã người mới) hay **"Chỉ sửa tên"** (sửa chính tả, như cũ). Trước đây đổi tên làm mọi ngày trong tháng (phiếu in, Excel, tra cứu, báo cáo Telegram) ghi nhầm sang người mới.
- **Nhân sự có nút 👥 Đổi người / Lịch sử cho từng STT:** xem ai làm ngày nào trong tháng; **Người mới vào thay** (tên, Mã ERP, User BCCS2, ngày bắt đầu trong 1 lần); **Nghỉ từ ngày** (STT để trống, ngày trước giữ người cũ); **Hoàn tác lần đổi gần nhất**.
- **Gộp công nợ N-1/N-2 vào chia mệnh giá & giấy nộp (Mục V):** ngày không nộp (CN, lễ, T7 không nộp) có công nợ thì tự cộng tờ tiền các ngày chưa nộp và chia theo Tổng công nợ ERP / DV 098; giấy nộp ghi khoảng ngày, ngày đã gộp ghi "đã gộp vào giấy nộp Ngày …" và không bị cộng 2 lần ở tổng tháng. Nút **✂️ Chỉ nộp tiền trong ngày / 🔗 Gộp công nợ vào giấy nộp** ở Mục IV (lưu `debtMerge` theo ngày, đồng bộ Cloud). Ngày đã khóa sổ hoặc đã chia tay từ trước giữ cách chia cũ.
- **Gán người mới phát sinh an toàn hơn:** chặn 2 người mới vào cùng 1 cột cả khi chỉ gán riêng ngày; gán vào cột đã có số của người khác thì hỏi lại (tránh cộng chung tiền 2 người).
- **Báo cáo Telegram / Zalo chắc chắn hơn (Worker):** đọc Firebase lỗi lúc 22:30 thì KHÔNG gửi báo cáo rỗng "0 đ" mà ghi dấu để gửi lại; tin dài gửi dở thì lần sau gửi tiếp đúng phần còn thiếu (không trùng phần đầu); nhiều nhóm nhận thì chỉ gửi lại cho nhóm bị lỗi; chờ và gửi lại khi Telegram báo 429; dấu "chờ gửi" đặt sẵn từ sáng nên cả tối Worker không chạy được thì 07:00 sáng hôm sau vẫn gửi bù (tối đa 8 lần thử). Zalo chia tin dài theo 2.000 ký tự; tin quá dài ghi rõ "… còn nữa".
- **🚨 Báo ngay khi NV chốt lệch lớn** (mặc định từ 200.000 đ, đổi / tắt trong mục Thông báo), kể cả khi tắt "Nhắn ngay khi NV xác nhận chốt".
- **📅 Báo cáo tuần** sáng thứ Hai 08:00 qua Worker Cron: tổng phải nộp, tổng lệch, từng NV (số ca, nộp, lệch, ca chưa chốt) của tuần trước. Bật/tắt trong mục Thông báo (bắt đầu chạy sau khi bấm 💾 Lưu cấu hình 1 lần).
- **Diễn tập khôi phục sao lưu R2:** ngày 1 hằng tháng, sau khi sao lưu Worker tải lại file từ R2, giải nén, đọc từng ngày như khi khôi phục thật và báo ✅ / 🚨 qua Telegram/Zalo.
- **🐞 Lỗi trên các máy** (Cài đặt & Phân quyền, cạnh Nhật ký thao tác): lỗi chương trình trên máy NV / Quản lý tự ghi lên Cloud (`clientErrors`, tối đa 15 lỗi khác nhau/lần mở app), QL / Admin xem gộp theo lỗi và xóa khi đã xử lý.
- **Giờ Việt Nam:** giờ xác nhận, tự chọn Ca 1/Ca 2 và giờ hiển thị luôn theo giờ VN, không phụ thuộc múi giờ cài trên máy.
- **Nhật ký ngày** giữ 80 dòng gần nhất (trước 25).
- **Bản xem thử của PR không dùng dữ liệu Firebase thật:** đặt biến GitHub Actions `PREVIEW_FIREBASE_CONFIG` (JSON cấu hình 1 project Firebase thử riêng) để bản xem thử dùng project đó; không đặt thì bản xem thử chỉ lưu trên máy đang mở link. Luôn có dải đỏ "BẢN XEM THỬ".
- **Mở app nhanh hơn:** 3 file Firebase SDK tải song song (trước tải lần lượt), mở sẵn kết nối tới máy chủ Firebase.
- Thêm test: E2E tầng 7 (T7-01..T7-08: đổi người giữa tháng, nhiều người mới 1 ngày, gán trùng cột, 2 máy QL, ghi lỗi, nút 👥 Nhân sự, gộp công nợ T7+CN trên số liệu mẫu 01/12), unit gộp công nợ 8 tình huống, Worker (đọc lỗi, gửi tiếp, 2 nhóm, 429, gửi bù, Zalo, báo cáo tuần, diễn tập khôi phục), Rules `clientErrors`, giờ VN, cảnh báo lệch lớn.

## Điểm mới V14.1

- **"Đã xử lý" số NV gửi sau khóa sổ đồng bộ mọi máy:** bấm trên 1 máy Quản lý / Admin là các máy khác hết ngay. Dấu đã xử lý được lưu trên Cloud (`lateSubmitsDone`), nên máy NV (kể cả máy khác hoặc bản cũ) có gửi lại đúng số đó cũng không hiện lại nữa.
- **Hết báo nhầm "kê nộp 0 đ":** trước đây chỉ cần nhật ký ngày khác (QL khóa sổ / duyệt thêm 1 dòng nhật ký) là máy NV mở lại app sẽ đẩy hàng loạt ngày đã khóa vào danh sách dù NV không đổi số nào. Nay chỉ so phần số NV thật sự nhập.
- **"Việc cần duyệt" đồng bộ giữa các máy Quản lý:** Duyệt lệch / Chấp nhận số mới / QL xác nhận thay / Từ chối khoản thẻ trên máy A không còn bị máy B (chưa kịp đẩy bản cũ) ghi đè làm hiện lại. Khi 2 máy cùng sửa 1 ô NV, máy có thao tác mới hơn được giữ.
- Thêm test: E2E T6-01..T6-03 (2 máy Quản lý + 1 máy NV), test gộp 3 chiều, test Rules `lateSubmitsDone`.

## Điểm mới V14.0

- **Sửa lỗi bấm ô bị "nảy":** gõ số vào 1 ô rồi bấm ra chỗ khác (vùng trống, tiêu đề mục, ô năm…) không còn bị kéo con trỏ ngược về ô vừa sửa (trước đây gõ tiếp sẽ đè mất số cũ).
- **Điện thoại:** chạm vào các ô không còn làm cả bảng nhảy lên/xuống (ô "Thừa/Thiếu tổng" giờ luôn nằm 1 dòng riêng trên màn hẹp).
- **Telegram gửi bù:** nếu báo cáo 22:30 gửi lỗi tới nửa đêm, Worker tự gửi bù từ 07:00 sáng hôm sau (ghi rõ "⏪ GỬI BÙ"), chỉ 1 lần.
- **Tin dài không bị cắt:** báo cáo / tra cứu dài hơn 4096 ký tự được chia thành nhiều tin có số (1/2), (2/2).
- **Tuỳ chọn mới "Chỉ cho tra cứu trong chat riêng với bot"** (mục Thông báo): nhóm chỉ nhận thông báo 16:00 / 22:30, không trả lời lệnh tra cứu và được gỡ bảng nút. Bật xong bấm 💾 Lưu cấu hình rồi bấm lại 🤖 Bật lệnh tra cứu Telegram.
- Nút **Kiểm tra Gateway** ghi rõ Telegram đang dùng cấu hình trong app hay cấu hình dự phòng trên Worker.
- Thêm test: lỗi nảy (E2E T5-08, T5-09), gửi bù, chia tin dài, chỉ tra cứu riêng, và test chặn lệch dấu +/− dòng BM/DV giữa app và Worker.

## Điểm mới V13.5

- **Sửa lỗi kiểm thử đêm:** nút 🚨 "Giải trình chênh lệch & XN chốt tiền" giờ hiện biểu tượng cảnh báo đồng bộ với các nút khác (trước đây chỉ là emoji nên bài kiểm tra độ tương phản biểu tượng bị lỗi). Không đổi cách dùng.

## Điểm mới V13.4

- **Nút ☰ Menu Telegram gọn như bảng nút:** danh sách lệnh giờ là `🏠 Menu chính`, `📊 Hôm nay`, `📅 Chọn ngày`, `👤 Tiền nộp NV`, `⏳ Chưa chốt`, `⚖️ Lệch tháng`, `📈 Tổng tháng`, `📄 HĐ 098`, `❓ Hướng dẫn`; bấm là ra kết quả hoặc nút chọn, không cần gõ thêm. Lệnh mới `/homnay`, `/chonngay`; `/nv`, `/hd098` không kèm tham số sẽ hiện nút chọn. Lệnh gõ kèm tham số vẫn như cũ. Cần bấm lại **🤖 Bật lệnh tra cứu Telegram** 1 lần để Telegram cập nhật danh sách.

## Điểm mới V13.3

- **Sửa: chat riêng với bot không trả lời `/menu`.** Telegram Chat ID cài trong app (VD ID riêng của bạn) giờ được ưu tiên hơn Chat ID cài cứng trên Worker (`TELEGRAM_CHAT_ID`, chỉ còn là dự phòng), nên đổi từ nhóm sang chat riêng trong app là có hiệu lực ngay cho cả thông báo 16:00 / 22:30 lẫn tra cứu.
- Nhắn riêng cho bot khi ID chưa được cài: bot trả lời rõ "Telegram ID … chưa được cài để tra cứu" kèm cách cài, thay vì im lặng (không lộ số liệu).
- Dòng báo sau khi bấm **🤖 Bật lệnh tra cứu Telegram** ghi đúng nơi nhận (chat riêng / nhóm) và liệt kê ID đã nhận bảng nút.

## Điểm mới V13.2

- **Nút ☰ Menu xanh trong chat riêng với bot:** Telegram chỉ hiện nút này ở chat riêng (không hiện trong nhóm). Ô mới **Telegram ID tra cứu riêng** (mục Thông báo) cho phép Quản lý tra cứu khi nhắn riêng với bot: có nút ☰ Menu (danh sách lệnh) và bảng nút dưới khung chat. Chỉ ID đã cài được trả lời; chat riêng không nhận thông báo (thông báo vẫn chỉ gửi vào nhóm).
- **Thông báo Telegram chỉ còn 2 lần/ngày:** 16:00 **tổng kết Ca 1** (số NV ca 1 đã chốt / tổng, chênh lệch từng NV kèm lý do, ghi chú NV ca 1) và 22:30 tổng kết cuối ngày (thêm dòng **tổng đã lập HĐ 098**), cả hai do Worker Cron gửi. Bỏ tin nhắn theo từng lần NV chốt ca, tin khi khóa sổ và tin nhắc 21:30. Cấu hình cũ tự chuyển sang lịch mới; Quản lý vẫn đổi giờ / bật lại được ở mục Thông báo.
- **Không cần nhóm:** điền Telegram ID của riêng bạn vào ô **Telegram Chat ID nhận thông báo** thì tin 16:00 / 22:30 gửi thẳng vào chat riêng với bot, ở đó có nút ☰ Menu và bảng nút tra cứu.
- Lệnh `/id` trong chat riêng: bot trả lại Telegram ID của chính người nhắn để điền vào app (không trả số liệu).
- **Mẫu báo cáo gọn, không lặp:** tổng nộp tách 📱 Bán máy / 🛠 Dịch vụ; mỗi NV 1 dòng `Tên giờ • BM … • DV … • lệch …`; lý do lệch và ghi chú chỉ ghi 1 lần ở **📝 Ghi chú trong ngày** (`- Tên (±lệch): lý do`), bỏ các dòng Quản lý đã chép trùng. Áp dụng cho tin 16:00, 22:30, nút `📤 Báo cáo`, tra cứu ngày, cột Ghi chú ở **Kiểm tra nhanh 31 ngày** và tìm kiếm 31 ngày.
- **Bắt buộc giải trình chênh lệch:** NV đang thừa/thiếu thì nút nổi luôn mở dài với chữ **🚨 Giải trình chênh lệch & XN chốt tiền** (không thu thành biểu tượng). Trong hộp giải trình phải chọn **Chênh lệch tiền lẻ** hoặc **Khác** (Khác thì phải ghi lý do); nút **✅ Xác nhận chốt tiền & in phiếu** chỉ sáng khi đã chọn đủ, bấm xong mở luôn phiếu in.
- **Sửa lỗi bấm hụt / ô bị nảy:** nút (VD ô chọn NV ở **Làm việc thay NV**) không còn co lại & dịch xuống khi bấm, nên bấm sát mép nút không bị mất cú bấm nữa; khi bấm chỉ tối màu nhẹ.
- **Bỏ ô ghi chú tự do của NV** dưới bảng mệnh giá: thừa/thiếu tiền giải trình ở bước **✅ Xác nhận đã chốt tiền**. Ghi chú đã lưu trước đây vẫn hiện để đọc; Quản lý vẫn có **Ghi chú cuối ca**.

## Điểm mới V13.1

- **Bảng nút cố định dưới khung chat Telegram:** 8 nút `📊 Hôm nay`, `📅 Chọn ngày`, `👤 Tiền nộp NV`, `⏳ Chưa chốt`, `⚖️ Lệch tháng`, `📈 Tổng tháng`, `📄 HĐ 098`, `❓ Hướng dẫn` nằm thay chỗ bàn phím, bấm là ra tra cứu (bấm biểu tượng bàn phím cạnh khung chat để ẩn/hiện). Bảng được gửi vào nhóm khi Quản lý bấm **🤖 Bật lệnh tra cứu Telegram** hoặc khi gõ `/menu`. Chỉ trả lời trong nhóm đã cài.
- Bot phải là **Quản trị viên của nhóm** để đọc được nút bấm ở bảng này (Telegram chỉ cho bot thường thấy lệnh `/...`). Khi bật tra cứu, app tự kiểm tra và cảnh báo nếu bot chưa là Quản trị viên.

## Điểm mới V13.0

- **Khóa sổ không còn làm mất số NV gửi đúng lúc khóa:** trước đây khi Quản lý khóa ngày, app xóa toàn bộ phần nháp của nhân viên trên Cloud; số NV gửi trong vài giây máy Quản lý chưa kịp nhận sẽ mất. Nay app chỉ xóa phần đã gộp vào ngày; phần gửi trễ được chuyển vào **📨 Số NV gửi sau khóa sổ** để Quản lý xem lại (không chép được thì giữ nguyên trên Cloud, không xóa).
- **Tra cứu Hóa đơn 098 trong Telegram:** nút `📄 HĐ 098` trong `/menu` hiện các ngày đã lập HĐ 098 của tháng (có nút sang tháng trước), bấm ngày để xem từng dòng hàng, số lượng, tiền có VAT và tổng. Hoặc gõ `/hd098 5`, `/hd098 5/11`. Quản lý bấm lại **🤖 Bật lệnh tra cứu Telegram** 1 lần để lệnh mới hiện trong danh sách lệnh của Telegram.
- Số phiên bản theo quy tắc `V<lớn>.<0..5>`: sau `V12.5` là `V13.0`.

## Điểm mới V12.5

- **Bảng nút tra cứu trong Telegram:** gõ `/menu` (hoặc chọn từ nút Menu của Telegram) để hiện bảng nút `📊 Hôm nay`, `📅 Chọn ngày`, `👤 Tiền nộp NV`, `⏳ Chưa chốt`, `⚖️ Lệch tháng`, `📈 Tổng tháng`, `❓ Hướng dẫn`. Chọn nhân viên và ngày bằng nút bấm, không cần gõ lệnh. Nút hoạt động cả khi bot bật Privacy Mode trong nhóm, chỉ trả lời trong nhóm đã cài.
- Sau khi cập nhật, Quản lý bấm lại **🤖 Bật lệnh tra cứu Telegram** 1 lần để Telegram gửi cả sự kiện bấm nút về Gateway.
- Cập nhật công cụ build/test (Dependabot): ESLint 10, GitHub Actions bản mới.

## Điểm mới V12.4

- **Quy tắc số phiên bản:** từ nay mỗi lần phát hành đều nâng số (`V12.4`, `V12.5`, rồi `V13.0`) để nhìn là biết máy đang chạy bản nào.
- **Đồng bộ Cloud nhẹ hơn:** Quản lý chỉ ghi lại phần `dayPublic` / `daySlots` thật sự thay đổi (trước đây mỗi lần sửa ghi lại toàn bộ). Đo trên ngày mẫu: mỗi lần sửa giảm từ ~96 KB xuống ~44–57 KB. Bộ nhớ đệm tự xóa khi máy khác sửa cùng ngày, khi xóa ngày, khi đăng xuất, và chỉ cập nhật sau khi ghi thành công.
- **Trang nhẹ hơn ~10%:** bản phát hành thu gọn JS (`build.py --minify`).
- **Lệnh tra cứu trong Telegram:** `/nv An 5` xem tiền nộp của nhân viên, `/ngay 5` xem tổng tiền cửa hàng 1 ngày, `/chuachot` ai chưa xác nhận, `/lech` các lần lệch trong tháng, `/tongthang` tổng tiền cả tháng, không phải lướt tìm tin cũ. Bật bằng nút `🤖 Bật lệnh tra cứu Telegram`.
- **Nhắc chốt tiền lúc 21:30:** Worker nhắn tên nhân viên chưa xác nhận chốt tiền trước giờ tổng kết (đổi giờ hoặc tắt trong mục Thông báo).
- **Sao lưu Firebase mỗi đêm lên Cloudflare R2**, giữ 30 ngày, nhắn Telegram khi dung lượng đạt 80% và 100% của 10 GB miễn phí (cần bật R2, xem `worker/README.md`).
- **Nút `🔄 Tải lại để cập nhật`** trên thanh báo bản mới, thay cho hướng dẫn bấm Ctrl + F5.
- **Tự động hóa CI:** chặn quên nâng số, link xem thử cho mỗi PR, kiểm tra trang thật sau deploy và tự quay về bản trước nếu lỗi, tự tạo bản phát hành GitHub, E2E tự chạy lại bài lỗi, Dependabot, báo Telegram.
- **Tách file code lớn:** `03`, `05`, `06`, `07` thành thư mục nhiều file nhỏ theo chức năng, thứ tự ghép ở `src/js/main-files.json`.
- **Bảo mật & ổn định (đã phát hành trong bản sửa lỗi trước):** Worker chặn sửa tài khoản Admin, giới hạn nhân viên 30 thông báo/giờ, CORS chỉ nhận trang chính thức, webhook chỉ HTTPS; mã PIN Cloud băm 600.000 vòng; Firebase SDK 13.4.0 kèm test trên Emulator; header bảo mật cho trang; CI chạy ESLint và E2E đầy đủ hằng đêm.

## Điểm mới V12.3

- **Pre-Lock Guard (`🛡️ Kiểm tra sổ`):** Quét 8 hạng mục trước khi khóa ngày (`ERP/BCCS2`, `CK DV`, `Lên hộ Thẻ`, `BCCS2 CCQ`, `Số NV gửi sau khóa sổ`, `Xác nhận NV`, `Lệch tiền mặt chưa duyệt`, `Chia mệnh giá MB Mẫu 1111`), hỗ trợ sửa nhanh 1 chạm ngay trên `#preLockGuardModal` và vẫn cho ngày trống khóa ngay trong 1 lần bấm.
- **Thông báo tự động nhóm Quản lý (Telegram / Zalo):** Nhắn ngay khi nhân viên xác nhận chốt tiền (`giờ chốt`, `chênh lệch`, `lý do lệch`, `ghi chú`), tự động gửi tổng kết cuối ngày kèm toàn bộ ghi chú khi Quản lý Khóa sổ, qua nút `📤 Báo cáo`, hoặc Worker Cron UTC+7 (hỗ trợ cả Gateway Worker lẫn fallback `notifyQueue` / trình duyệt Quản lý).
- **Chuyển lưu trữ cục bộ sang `IndexedDB` (`hni23_local_idb_v1`):** Tự migrate dữ liệu từ `localStorage` bản `V12.2`, chống tràn hạn mức ~5MB bằng `__idbPrimary` stub fallback khi `localStorage` đầy, đồng thời dọn sạch cả IndexedDB khi đăng xuất Cloud.
- **Tạo & đặt lại mật khẩu trực tiếp không cần Console Firebase:** Admin dùng `🔑 Đặt lại MK` (`#regionResetPwModal`), `#rrNewMustChangePw` và tạo tài khoản mới qua Worker `/api/admin/create-user` & `/api/admin/reset-password` ngay cả khi đã tắt Self Sign-up trên Firebase Console.
- **Pipeline tự động Build + Test + Package + Deploy:** `scripts/pipeline.py`, `.github/workflows/ci-deploy.yml`, và kiểm thử Worker `tests/worker-gateway.test.js` tích hợp trực tiếp vào `build.py`.

## Điểm mới V12.2

- **Theo dõi tài khoản & thiết bị đang đăng nhập theo thời gian thực (`Quản lý` & `Admin`):** hiển thị tổng số đang online ngay trên chip `☁️ Cloud`, khung trực tiếp trong cửa sổ Cloud (`#cloudLiveSessionsInline`), nút `🟢 Đang đăng nhập`, mục `🛠️ Tính năng → Bảo mật & quyền → Tài khoản đang đăng nhập`, và nhãn `🟢 Đang online` trong danh sách phân quyền Admin; ghi rõ vai trò, tên nhân viên đang mở ca trên máy quầy dùng chung, màn hình đang xem, trạng thái đồng bộ, dọn thiết bị offline và nút `⎋ Đăng xuất từ xa` cho Admin.
- **Sửa triệt để lỗi màu nút ngày đang chọn trên điện thoại (`.day-pill.active` & `.cal-cell.active`):** giới hạn `:hover` trong `@media (hover: hover) and (pointer: fine)` và cố định độ ưu tiên màu nền `#1d4ed8` / chữ `#ffffff` cho trạng thái `:active`, `:focus`, `:hover` để không bao giờ bị nhòe trắng chữ trên nền nhạt khi chạm trên iPhone/mobile.

## Điểm mới V12.1

- **Đồng bộ Cloud, Reset tháng & Bảo mật (`M2` + Rules):** sửa `finishResetMonth` gọi đúng `isRegionManager()` và dọn từng nhánh con hợp lệ không đẩy 342 node rỗng; bảo toàn dữ liệu chưa đẩy của nhân viên trước khi đổi ca trên máy dùng chung (`C2`); xử lý hàng đợi `cloudInFlightKeys`, `child_removed` và chuẩn hóa `slotMergedAt` trên `daySlots` (`C3`/`C4`); giữ khóa `#cloudLoginGate` fail-closed tới khi kiểm tra xong `roles/$uid`; làm sạch toàn diện PII trong HTML xuất bản; lưu bền vững mốc reset tháng qua F5 (`P1E-c2`); chặn node `dayStaff` rỗng khi chỉ có `dayLog` và đồng bộ lại `cloudLastSyncedMap` sau khi hấp thụ `daySlots`.
- **Nhập báo cáo & Hóa đơn 098 (`M1`):** chống `qty = NaN` và lọc ký tự điều khiển XML 1.0 khi xuất HĐ 098; lưu `sharedReportDraft` kể cả khi NV nạp file có 0 dòng cá nhân; xử lý nạp trùng `ck_dv` trong nạp gộp; mở rộng quét ngày 60 dòng + cảnh báo báo cáo nhiều ngày và sửa ReDoS `O(2^N)` `\t`; lọc chính xác mục anh em cấp 2; siết `matchStaffIndex` & ma trận gộp/chuyển cột Thẻ + kẹp giới hạn `MAX_MONEY_ABS`.
- **UI/UX, Responsive & Nhập liệu (`M3`):** sửa tương phản icon FAB (`.is-warn`), tách vị trí `#lateSubmitChip`/`#mgrSessionChip`/`#btnHdrBack`/FAB không chồng đè trên mobile `320–414px` & desktop, cuộn ngang `.tabs-bar` từ `<=860px`, sửa tràn `#calcPreviewTip`/`#hniToast`/`.day-action-menu`, chống XSS qua `customDepositors[].id`, chuẩn hóa NFKC fullwidth & tiền tố tiền tệ (`đ50.000`, `50kđ`), chặn vòng lặp đệ quy `#inpYear`/`#calInpYear`, và đồng bộ kiểm thử E2E 292 kịch bản trên dữ liệu thực tế.

## Điểm mới V12.0

- **Vững chắc đồng bộ & bộ nhớ cục bộ:** hiện thực hóa marker `__EQ_DB__` qua `materializeCloudBaseForDirty` ngay khi `saveDB` ghi thay đổi, merge `cloudRemoteDayStaffCache` theo `isPartial` tránh mất slot khi kéo đơn lẻ, chống race listener `staffSlotSyncSeq`, chuẩn hóa `cardItems` & `slotMergedAt`, dọn `ckExcludes` thừa.
- **Chuẩn hóa nghiệp vụ Import & Báo cáo:** phân tách Undo `scope: "meta"` không ghi đè ngày, sửa `normalizeCalcExpr`, `optimalSplit`/`splitDV` kẹp giới hạn, `parseNumberVN` và `buildHd098FromLines` lọc đúng nhóm DV + tránh `#DIV/0!`, xử lý `hasBankInFile: false` & giữ trạng thái CCQ đã áp dụng, bỏ biểu đồ cột phụ thừa và siết bảo mật/reset mắt mật khẩu đồng nhất.

## Điểm mới V11.0

- **Chặn dứt điểm cảnh báo giả «Số NV gửi sau khi khóa sổ» & tối ưu `localStorage`:** chỉ tài khoản Nhân viên thật mới gửi vào `lateSubmits` khi cột của họ thực sự có số liệu khác bản Cloud; lưu lịch sử chữ ký đã gửi (`hni23_late_submit_sent_v1`); nén khóa `cloudLastSyncedMap` bằng marker `__EQ_DB__` (giảm mạnh dung lượng tránh kẹt 5 MB trên `file://`) và tự dọn khi đầy; bổ sung nút **✓ Đã xử lý tất cả** và cho nội dung tự xuống dòng gọn trong modal.
- **Đúng 9 mục luôn mở trên giao diện Nhân viên & mở khóa dòng Bank:** luôn mở sẵn `Bank`, `Cước`, `CMGS`, `Thu khác dịch vụ`, `Cước đóng trước`, `Giảm trừ tiền dịch vụ`, `Trả Góp Tài Chính`, `Thu khác ERP`, `Giảm trừ tiền ERP` (`STAFF_ALWAYS_OPEN_KEYS`); khóa gõ tay các dòng báo cáo/tự động (`ERP`, thẻ, `DV 098`, `SIM TT ONLINE`, `CK DV`); gỡ `bank` khỏi `REPORT_AUTO_KEYS`.
- **Sửa triệt để đồng bộ xóa ghi chú nhân viên:** Quản lý xóa ghi chú (trên ô thẻ NV, nút **✕ Xóa** ngay tại «Tổng hợp ghi chú của nhân viên trong ca», phiếu in `#ssNoteInp`, hoặc khi chốt lại/chấp nhận hết chênh lệch) sẽ tự xóa sạch nhánh `dayStaff` cũ trên Cloud và không bao giờ bị gộp 3 chiều khôi phục ngược.
- **Tối giản bảng kê mệnh giá:** bỏ nút gợi ý điền nhanh tổ hợp mệnh giá (`✨` / `autoSuggestStaffDenoms`) ở Mục II.
