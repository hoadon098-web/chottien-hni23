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
| `01-cloud-config-core.js` | Cấu hình Firebase lưu trên máy (mã hóa), giờ máy chủ, danh sách tháng chờ làm lại / meta chờ đẩy. |
| `02-firebase-sdk-session.js` | Nạp SDK Firebase, cách lưu phiên đăng nhập (máy dùng chung / cá nhân), dựng gói cấu hình bảo mật. |
| `03-conflict-backup.js` | Bản "base" của gộp 3 chiều (lưu lại bản Cloud lần cuối máy đã thấy), sao lưu khi xung đột, nạp cấu hình bảo mật từ Cloud. |
| `04-cloud-profile-file.js` | Xuất/nhập file cấu hình Cloud (mã hóa bằng PIN). |
| `05b-reset-on-signout.js` | Đồng bộ tự dọn khi đăng xuất / đăng nhập lại (màn hình đăng nhập nằm ở `modules/session/`, V24.3). |
| `05-app-version-notice.js`, `05-dismiss-cloud-version-banner.js` | Báo số phiên bản, banner "có bản mới". |
| `06-remote-apply.js` | Áp 1 nhánh Cloud vào `db` của máy (meta, ngày, ô NV, phần dùng chung) và hẹn vẽ lại giao diện an toàn. |
| `07-staff-projections.js` | Bản chiếu cho NV (`metaStaff`, `dayPublic`, `daySlots/$cột`) — Quản lý ghi, NV đọc. |
| `08-staff-active-slot.js` | NV mở khóa cột: tải đầy đủ cột đó từ Cloud (`hydrateStaffSlotFromCloud`) rồi nghe thay đổi. |
| `08-apply-remote-day.js` | Áp một ngày / một tháng nhận từ Cloud vào số liệu trên máy. |
| `09-realtime-listeners.js` | Gắn bộ nghe realtime: (A) cả phiên, (B) đổi tháng, (C) theo vai trò NV / Quản lý. |
| `10-pull-auth.js` | Kéo/đẩy toàn bộ bằng tay, việc cần làm ngay sau khi đăng nhập. |
| `11-push-dirty.js` | Đẩy thay đổi của máy lên Cloud (xem mục 4): hẹn lượt đẩy, gom việc. |
| `11b-push-batch.js` | (V21.2, tách từ `11-push-dirty.js`) Chia lô và gửi lô lên Cloud, đẩy thông tin tháng của Quản lý, hoàn tất nén tháng cũ. |
| `12-conflict-history.js` | Xung đột đồng bộ và lịch sử sửa (V18.3). |
| `13-push-staff.js` | (V18.4, tách từ `11`) Áp nhánh Cloud đến trong lúc đang gửi; đẩy phần của NV (ngày, lát dùng chung, lát ô NV). |
| `14-push-manager-day-boot.js` | (V18.4, tách từ `11`) Đẩy 1 ngày của Quản lý, dọn sau khi gửi; theo dõi đăng nhập, khởi động đồng bộ lúc mở app. |
| `15-cloud-modal-ui.js` | (V18.4, tách từ `03`) Hộp Đồng bộ Cloud: thanh trạng thái, khóa/mở phần cài đặt, mật khẩu thao tác Cloud. |

## 3. Dữ liệu trên Firebase (`stores/$store/…`)

| Nhánh | Ai ghi | Ai đọc |
|---|---|---|
| `months/$mk/meta` | Quản lý | Quản lý |
| `months/$mk/days/$dk` | Quản lý (transaction + gộp 3 chiều) | Quản lý |
| `months/$mk/dayStaff/$dk/$cột` | NV đúng cột, chỉ **hôm nay, trước 23h giờ VN** (Rules V19.0) | Quản lý, NV đúng cột |
| `months/$mk/dayShared/$dk` | NV (hôm nay, trước 23h), Quản lý | Mọi người trong cửa hàng |
| `months/$mk/metaStaff`, `dayPublic/$dk`, `daySlots/$cột/$dk` | Quản lý (bản chiếu) | NV |
| `security`, `securityPublic`, `appVersion` | Quản lý / mọi máy | Theo Rules |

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
