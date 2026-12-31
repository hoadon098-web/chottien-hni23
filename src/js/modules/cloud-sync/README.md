# Đồng bộ Cloud (modules/cloud-sync) — sơ đồ cấu trúc (V18.0)

Tài liệu này dành cho người bảo trì: đọc trước khi sửa bất cứ thứ gì liên quan tới Firebase.
Từ V17.2 nhóm này là module ES thật trong `src/js/modules/cloud-sync/` (trước là `src/js/07-cloud-sync/`).
Mỗi file `import` thẳng từ module thuần, kho trạng thái và module cùng nhóm; từ V18.0 mọi phần app đều là module nên gọi
thẳng qua `import`. Ranh giới còn lại (ai được đổi biến trạng thái nào) do `tools/lint/architecture.mjs` giữ.

Unit test thay được các hàm như `initFirebaseInstance`, `attachCloudRealtimeListeners` nhờ bản gom riêng cho test
(`tests/helpers/bundle-test.mjs`), code trong nhóm không cần viết gì đặc biệt.

## 1. Ba lớp

| Lớp | File | Được làm gì |
|---|---|---|
| **Lõi thuần** | `../pure/sync-core.js` (từ V16.4) | Chỉ tính toán trên dữ liệu được truyền vào: chuẩn hóa, tách/ghép nhánh, gộp 3 chiều. Là module ES thuần: không thể dùng Firebase, giao diện, `localStorage`, `db` hay biến trạng thái nào (ESLint chặn; chỉ dùng được những gì đã `import`). |
| **Trạng thái & vào/ra** | `01` → `11` (+ kho `../state/cloud-sync.js` từ V16.5) | Giữ biến trạng thái đồng bộ (trong kho, đổi bằng `setX`), đọc/ghi Firebase, áp dữ liệu Cloud vào máy, cập nhật giao diện trạng thái. |
| **Phần còn lại của app** | `01-…06`, `08-pwa-boot.js` | Chỉ **gọi hàm** của lớp trên; không được ghi trực tiếp biến trạng thái đồng bộ (quy tắc C). |

Hàm "cửa" mà phần còn lại của app dùng thay cho việc ghi biến:
`scheduleCloudDirtySync`, `pushDirtyChangesToCloud`, `cancelScheduledCloudPush`, `takeCloudPushRetryFlag`,
`withCloudApplyingRemote(fn)`, `lockCloudSetupPanel`, `noteRemoteAppVersion`, `detachCloudListeners`.

## 2. Các file

| File | Nội dung |
|---|---|
| `../pure/sync-core.js` | Lõi thuần (trước V16.4 là `00-sync-core.js`) — 4 nhóm: (1) chuẩn hóa dữ liệu ngày/tháng trước khi gửi, (2) tách/ghép ô NV, phần dùng chung, bản chiếu cho NV, (3) gộp 3 chiều, (4) so sánh khác biệt. Từ V18.4 phần (3)+(4) nằm ở `../pure/sync-merge.js`. |
| `../pure/sync-merge.js` | (V18.4, tách từ `sync-core.js`) Gộp 3 chiều ngày/tháng/ô NV/phần dùng chung và so sánh khác biệt. `mergeDayThreeWay` chia thành 6 bước có tên (`mergeDayMoneyDenomsNotes` … `mergeDayOverridesCalcLogDayLog`). |
| `../pure/sync-merge-slices.js` | (V21.2, tách từ `sync-merge.js`) Gộp 3 chiều thông tin tháng (`mergeMonthMetaThreeWay`), lát dùng chung (`mergeSharedDaySliceThreeWay`) và lát theo ô NV (`mergeStaffSlotSliceThreeWay`). |
| `../pure/sync-slot-projection.js` | (V21.2, tách từ `sync-core.js`) Tách / ghép lát theo ô NV và phần dùng chung, bản chiếu cho NV (`extractStaffSlotSlice`, `applyStaffSlotOverlayToDay`, `buildDayFromPublicAndSlotProjection`, ...). |
| `../state/cloud-known.js` | (V29.5) Cửa duy nhất ghi các bảng máy này biết về Cloud: bản nhận gần nhất và bản đã gửi (`rememberCloud`, `forgetCloud`, luật Q). Đọc thì import từ `../state/cloud-sync.js`. |
| `01-cloud-config-core.js` | Cấu hình Firebase lưu trên máy (mã hóa), giờ máy chủ, danh sách tháng chờ làm lại / meta chờ đẩy. |
| `01b-prune-pending.js` | (V30.0) Còn tháng cũ nào chờ nén mà gửi lại được không. |
| `02-firebase-sdk-session.js` | Nạp SDK Firebase, cách lưu phiên đăng nhập (máy dùng chung / cá nhân), dựng gói cấu hình bảo mật. |
| `03-conflict-backup.js` | Bản "base" của gộp 3 chiều (lưu lại bản Cloud lần cuối máy đã thấy), sao lưu khi xung đột, nạp cấu hình bảo mật từ Cloud. |
| `04-cloud-profile-file.js` | Xuất / đọc file cấu hình Cloud (mã hóa bằng PIN). Nạp file rồi đăng nhập: `modules/session/08-cloud-profile-login.js` (V25.5). |
| `04-cloud-role-class.js` | (V25.5, chuyển từ `session/`) Lớp CSS theo vai trò trên `body`, lưu danh sách email Quản lý. |
| `05b-reset-on-signout.js` | Đồng bộ tự dọn khi đăng xuất / đăng nhập lại (màn hình đăng nhập nằm ở `modules/session/`, V24.3). |
| `05c-session-doors.js` | (V25.5) Hàm cửa để `modules/session/` báo trạng thái đăng nhập / kết nối cho đồng bộ. |
| `05-app-version-notice.js`, `05-dismiss-cloud-version-banner.js` | Báo số phiên bản, banner "có bản mới". |
| `06-remote-apply.js` | Áp 1 nhánh Cloud vào `db` của máy (meta, ngày, ô NV, phần dùng chung) và hẹn vẽ lại giao diện an toàn. |
| `07-staff-projections.js` | **Gửi** bản chiếu cho NV (`metaStaff`, `dayPublic`, `daySlots/$cột`) — Quản lý ghi, NV đọc. |
| `07d-remote-projections.js` | (V30.0) **Nhận** bản chiếu: máy NV áp `metaStaff`, `dayPublic`, `daySlots`. |
| `07e-projection-write-cache.js` | (V30.0) Nhớ bản chiếu vừa ghi để không ghi lại y hệt. |
| `08-staff-active-slot.js` | NV mở khóa cột: tải đầy đủ cột đó từ Cloud (`hydrateStaffSlotFromCloud`) rồi nghe thay đổi. |
| `08-apply-remote-day.js` | Áp một ngày / một tháng nhận từ Cloud vào số liệu trên máy. |
| `08c-remote-removal.js` | (V30.0) Ngày hoặc tháng bị máy khác xóa trên Cloud. |
| `09-realtime-listeners.js` | Gắn bộ nghe realtime: (A) cả phiên, (B) đổi tháng, (C) theo vai trò NV / Quản lý. |
| `09b-remote-queue.js` | (V30.0) Hàng chờ thay đổi Cloud tới trong lúc máy đang gửi, cửa duy nhất được ghi (`queueIfPushing`). |
| `09c-apply-queued.js` | (V30.0) Gửi xong thì áp hàng chờ, mỗi loại thay đổi một hàm. |
| `10-pull-auth.js` | Tải toàn bộ về bằng tay, đọc các nhánh lúc mở app. Trình tự sau khi đăng nhập: `modules/session/08-on-cloud-authenticated.js` (V25.5). |
| `10c-push-all.js` | (V30.0) Đẩy ghi đè toàn bộ bằng tay. |
| `11-push-dirty.js` | Đẩy thay đổi của máy lên Cloud (xem mục 4): hẹn lượt đẩy, gom việc. |
| `11b-push-batch.js` | (V21.2, tách từ `11-push-dirty.js`) Chia lô và gửi lô lên Cloud, đẩy thông tin tháng của Quản lý, hoàn tất nén tháng cũ. |
| `12-conflict-history.js` | Xung đột đồng bộ và lịch sử sửa (V18.3). |
| `13-push-staff.js` | (V18.4, tách từ `11`) Đẩy phần của NV (ngày, lát dùng chung, lát ô NV). |
| `14-push-manager-day-boot.js` | (V18.4, tách từ `11`) Đẩy 1 ngày của Quản lý, dọn sau khi gửi. Theo dõi đăng nhập, khởi động lúc mở app: `modules/session/08-cloud-auth-boot.js` (V25.5). |
| `15-cloud-modal-ui.js` | (V18.4, tách từ `03`) Hộp Đồng bộ Cloud: thanh trạng thái, khóa/mở phần cài đặt. Hỏi mật khẩu thao tác Cloud: `modules/session/07b-cloud-action-pw.js` (V25.5). |

**Gửi và nhận tách nhau (V30.0).** File phần gửi không gọi file phần nhận và ngược lại (luật R trong `tools/lint/architecture.mjs`), nên sửa phần nhận không làm hỏng phần gửi.
`11-push-dirty.js` điều phối: gửi xong thì gọi `09c-apply-queued.js` áp hàng chờ. Hai phần chỉ gặp nhau ở `../state/cloud-known.js` (sổ nhớ bản Cloud) và `09b-remote-queue.js`.

## 3. Dữ liệu trên Firebase (`stores/$store/…`)

Bảng này phải đủ mọi nhánh: `tests/m31-data-branches.test.js` so nó với Rules và với đường dẫn trong mã, thiếu hoặc thừa đều báo lỗi.
"QL" là Quản lý và Admin. Gateway dùng tài khoản dịch vụ nên không qua Rules.

**Số liệu tháng** (`months/$mk/…`)

| Nhánh | Nội dung | Ai ghi | Ai đọc | Dọn |
|---|---|---|---|---|
| `months/meta` | Nhân sự, đầu tháng, cài đặt tháng | QL | QL | Theo tháng |
| `months/days` | Sổ chính từng ngày (`$dk`) | QL (transaction + gộp 3 chiều) | QL | Theo tháng; tháng cũ được nén |
| `months/dayStaff` | Ô NV tự nhập (`$dk/$cột`) | NV đúng cột, chỉ **hôm nay, trước 23h giờ VN** (Rules V19.0) | QL, NV đúng cột | Khi khóa sổ |
| `months/dayShared` | Phần NV dùng chung trong ngày (`$dk`) | NV (hôm nay, trước 23h), QL | Mọi người | Khi khóa sổ |
| `months/metaStaff` | Bản chiếu của `meta` cho NV | QL | Mọi người | Theo tháng |
| `months/dayPublic` | Bản chiếu của `days` cho NV (`$dk`) | QL | Mọi người | Theo tháng |
| `months/daySlots` | Bản chiếu từng cột (`$cột/$dk`, để NV đọc cả tháng của mình trong 1 lần) | QL | NV đúng cột | Theo tháng |

**Tài khoản**

| Nhánh | Nội dung | Ai ghi | Ai đọc | Dọn |
|---|---|---|---|---|
| `roles` | Quyền theo UID (`off:` là tạm khóa) | Admin | Admin, chính chủ | Khi thu quyền |
| `roleNames` | Tên hiển thị | Admin | Admin | Khi thu quyền |
| `staffSlots` | Cột gắn cho NV | Admin | Admin, QL, chính chủ | Khi thu quyền |
| `loginAlias` | Tra tên đăng nhập ra email | Admin, chính chủ | Admin, Gateway | Khi thu quyền |
| `mustChangePw` | Bắt đổi mật khẩu | Admin, Gateway | Chính chủ | Khi đổi xong, khi thu quyền |
| `kick` | Mốc đăng xuất từ xa | Admin, Gateway | Chính chủ | Giữ mãi: xóa thì phiên cũ dùng lại được |
| `lastLogin` | Lần đăng nhập cuối | Chính chủ | QL | Khi thu quyền |
| `devices` | Máy đang mở app | Mọi máy | QL | App QL tự dọn máy cũ |

**Cấu hình**

| Nhánh | Nội dung | Ai ghi | Ai đọc | Dọn |
|---|---|---|---|---|
| `security` | Cấu hình bảo mật của QL | QL | QL | Không cần |
| `securityPublic` | Phần cấu hình NV được thấy | QL | Mọi người | Không cần |
| `appVersion` | Phiên bản mới nhất đã dùng | QL | Mọi người | Không cần |

**Nhật ký, lịch sử, sao lưu**

| Nhánh | Nội dung | Ai ghi | Ai đọc | Dọn |
|---|---|---|---|---|
| `audit` | Nhật ký thao tác | Mọi người (chỉ thêm), Gateway | QL | Gateway xóa dòng quá 12 tháng |
| `history` | Lịch sử sửa số (`$mk/$dk`) | Mọi người (chỉ thêm) | QL | 6 tháng, 40 bản/ngày |
| `conflicts` | Bản xung đột đồng bộ (`$mk`) | Mọi người (chỉ thêm) | QL | 6 tháng |
| `lateSubmits` | Số NV gửi sau khóa sổ | Mọi người (chỉ thêm) | QL | Khi QL xử lý |
| `lateSubmitsDone` | Dấu đã xử lý | QL | QL | 120 ngày |
| `clientErrors` | Lỗi trên các máy | Mọi người (chỉ thêm) | QL, Gateway | QL bấm xóa |
| `backups` | Sao lưu trong Firebase theo ngày | QL | Admin | Hơn 7 ngày |
| `backupIndex` | Danh sách bản sao lưu | QL | QL | Cùng `backups` |

**Thông báo và phần Gateway tự dùng**

| Nhánh | Nội dung | Ai ghi | Ai đọc | Dọn |
|---|---|---|---|---|
| `notifySecrets` | Token Telegram / Zalo | QL | QL, Gateway | Không cần |
| `notifyQueue` | Tin NV chờ máy QL gửi hộ | NV, QL | QL | Khi gửi xong |
| `notifySent` | Dấu chống gửi trùng | QL, Gateway | QL, Gateway | Gateway, 120 ngày |
| `notifyFailed` | Tổng kết gửi lỗi, chờ gửi bù | Gateway | Gateway | Khi gửi được; Gateway, 120 ngày |
| `notifyRate` | Đếm lượt gửi của NV | Gateway | Gateway | Gateway, 1 ngày |
| `aliasRate` | Đếm lượt tra cứu đăng nhập | Gateway | Gateway | Gateway, 1 ngày |
| `notifyBotHook` | Mã bí mật webhook Telegram | Gateway | Gateway | Không cần |

Ngoài `stores/` chỉ có `gatewayStats/appCheck` (Gateway đếm App Check, giữ 14 ngày).

NV chưa được Admin gắn cột thì không đọc/ghi được ô NV (`dayStaff`, `daySlots`) — Rules V16.0.

## 4. Một lượt đẩy (`pushDirtyChangesToCloud`)

0. `collectCloudDirtyWork` — gom những gì đã sửa (meta, ngày, tháng chờ làm lại).
0b. `planCloudPushBatch` — mục ghi đè cứng gom vào 1 lệnh update; còn lại ghi từng mục bằng transaction.
1. `pushBatchUpdatesToCloud`.
2. `pushManagerMetaItemToCloud` cho từng tháng.
3. Từng ngày: NV → `pushStaffDayItemToCloud` (phần dùng chung + ô của mình, `fetchFreshStaffSlotProjection` lấy bản Cloud mới nhất để gộp); Quản lý → `pushManagerDayItemToCloud` (transaction gộp 3 chiều, rồi `scheduleManagerDayPostCommitCleanups` + `reconcileLocalDayAfterManagerPush`).
4. Cập nhật bản chiếu cho NV, chạy các việc dọn đã hẹn.
5. `applyQueuedRemoteNodesAfterPush` — áp các thay đổi từ Cloud đến trong lúc đang đẩy.

Mọi hàm con dùng chung một đối tượng `pushCtx` (getter/setter trỏ về biến cục bộ của lượt đẩy), nên không có
trạng thái nào của lượt đẩy bị rò ra biến toàn cục.

## 5. Khi sửa code

- Thêm phép tính mới về dữ liệu → đặt trong `src/js/modules/pure/sync-core.js` nếu nó không cần Firebase/giao diện.
- Cần đổi trạng thái đồng bộ từ phần khác của app → thêm 1 hàm cửa trong `modules/cloud-sync/`, đừng ghi biến trực tiếp.
- Hàm vượt 200 dòng sẽ bị CI chặn. Hàm cũ trong `tools/lint/architecture-baseline.json` không được dài thêm;
  sau khi rút ngắn chúng, chạy `node architecture.mjs --update-baseline` trong `tools/lint`.
- Đổi Rules (`src/firebase.rules.json`) → sửa cả Firebase giả trong `tests/e2e/harness.py` và bài test `tests/rules`.
