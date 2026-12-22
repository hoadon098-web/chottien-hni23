"use strict";
// V23.2: lưu số liệu ra thư mục / file trên máy, máy chủ local, tự cập nhật bản mới và rời trang.
const test = require("node:test");
const assert = require("node:assert/strict");
const { makeKit, fakeFile, fakeDir, fakeIndexedDB } = require("./helpers/app-kit.js");

const kit = makeKit();
const { sb, ev, $, wait } = kit;
const DATA_FILE = ev("SYNC_DATA_FILENAME");
const PUBLIC_HOST = sb.location.hostname;
test.after(() => kit.done());
test.beforeEach(() => {
  kit.reset();
  sb.indexedDB = fakeIndexedDB();
  sb.location.hostname = "localhost";
  sb.location.protocol = "http:";
  ev(`syncedDirHandle = null; syncedFileHandle = null; pendingDirHandle = null; pendingFileHandle = null; localServerActive = false; lastFolderStatusText = "";
      autoUpdateBusy = false; autoUpdateBlockedVer = ""; if (folderSyncTimer) clearTimeout(folderSyncTimer); folderSyncTimer = null;`);
});
test.after(() => { sb.location.hostname = PUBLIC_HOST; });

/** Bản chụp dữ liệu có 1 con số nhận biết ở ngày 12. */
function snapWith(amount, savedAt, extra = {}) {
  ev(`ensureMonth().days[12].vals.cuoc[0] = ${amount}`);
  const s = JSON.parse(JSON.stringify(sb.buildFullSnapshot()));
  ev(`ensureMonth().days[12].vals.cuoc[0] = 0`);
  return { ...s, savedAt, ...extra };
}
const cuoc = () => ev(`db["2026-12"].days[12].vals.cuoc[0]`);

test("Thư mục đã nhớ: mở app tự nối lại, nạp số mới hơn từ thư mục và khóa app khi thư mục có mật khẩu", async () => {
  const snap = snapWith(125000, ev("Date.now()") + 60000, { auth: { salt: "s1", hash: "h".repeat(64), hint: "gợi ý", idleMinutes: 5, dailyMode: false }, staffAuth: { salt: "s2", hash: "k".repeat(64), hint: "nv" } });
  const dir = fakeDir("ChotTien", { [DATA_FILE]: JSON.stringify(snap) });
  await sb.saveStoredHandle("dir", dir);
  await sb.restoreRememberedHandles();
  assert.equal(ev("syncedDirHandle").name, "ChotTien");
  assert.equal(cuoc(), 125000, "số mới hơn trong thư mục được nạp vào app");
  assert.equal(sb.getStaffAuthConfig().hint, "nv");
  assert.equal(sb.getAuthConfig().idleMinutes, 5);
  assert.ok(sb.document.body.classList.contains("app-locked"), "thư mục có mật khẩu mở file thì app khóa lại");
  assert.ok(kit.said("Đã kết nối lại & đồng bộ từ thư mục [ChotTien]"));
  sb.document.body.classList.remove("app-locked");
  sb.saveAuthConfig(null);
  sb.saveStaffAuthConfig(null);
});

test("Thư mục chưa được cấp quyền: thanh trạng thái có nút nối lại 1 chạm, bấm là nối và ghi file", async () => {
  await sb.saveStoredHandle("dir", fakeDir("Kho", {}, { permission: "prompt" }));
  await sb.saveStoredHandle("file", fakeFile("so-lieu.json", "", { permission: "prompt" }));
  await sb.restoreRememberedHandles();
  assert.equal(ev("syncedDirHandle"), null);
  const bar = $("folderStatusActions") || $("folderStatusBar");
  assert.ok(String(bar.innerHTML).includes("Kết nối lại thư mục [Kho]"));
  assert.ok(String(bar.innerHTML).includes("Kết nối lại file [so-lieu.json]"));

  await sb.reconnectRememberedHandle("dir");
  assert.equal(ev("syncedDirHandle").name, "Kho");
  assert.ok(ev("syncedDirHandle").files.get(DATA_FILE).text.includes("__hni23_snapshot"), "ghi ngay bản sao vào thư mục trống");
  await sb.reconnectRememberedHandle("file");
  assert.equal(ev("syncedFileHandle").name, "so-lieu.json");
  assert.ok(ev("syncedFileHandle").text.includes("__hni23_snapshot"));

  await sb.forgetRememberedHandle("all");
  assert.equal(ev("syncedDirHandle"), null);
  assert.equal(ev("syncedFileHandle"), null);
  assert.equal(await sb.loadStoredHandle("dir"), null);
  assert.equal(await sb.loadStoredHandle("file"), null);
});

test("Nối lại bị từ chối quyền hoặc lỗi: báo rõ, không giữ thư mục", async () => {
  ev("pendingDirHandle = null");
  kit.set("pendingDirHandle", fakeDir("A", {}, { requested: "denied" }));
  await sb.reconnectRememberedHandle("dir");
  assert.ok(kit.said("chưa cấp quyền"));
  assert.equal(ev("syncedDirHandle"), null);
  const broken = fakeDir("B"); broken.requestPermission = async () => { throw new Error("mất ổ USB"); };
  kit.set("pendingDirHandle", broken);
  await sb.reconnectRememberedHandle("dir");
  assert.ok(kit.said("Không thể kết nối lại: mất ổ USB"));
  const aborted = fakeDir("C"); aborted.requestPermission = async () => { throw Object.assign(new Error("x"), { name: "AbortError" }); };
  kit.set("pendingDirHandle", aborted);
  kit.clearShown();
  await sb.reconnectRememberedHandle("dir");
  assert.equal(kit.shown.length, 0, "người dùng tự bấm Hủy thì không báo lỗi");
  // Không còn gì để nối lại thì mở luôn hộp chọn thư mục / file
  ev("pendingDirHandle = null; pendingFileHandle = null;");
  await sb.reconnectRememberedHandle("dir");
  await sb.reconnectRememberedHandle("file");
  assert.ok(kit.said("không hỗ trợ chọn thư mục"));
  assert.ok(kit.said("không hỗ trợ lưu trực tiếp vào file local"));
});

test("Chọn thư mục: hỏi Nạp hay Ghi đè khi thư mục có dữ liệu cũ hơn; lỗi mở thư mục thì báo", async () => {
  const older = snapWith(99000, 1000);
  ev(`ensureMonth().days[12].vals.cuoc[0] = 7000; saveDB();`);
  const dir = fakeDir("Cu", { [DATA_FILE]: JSON.stringify(older) });
  await kit.stub({ showDirectoryPicker: async () => dir }, async () => {
    kit.answers.confirm.push(false);
    await sb.connectSyncFolder();
    assert.ok(kit.said("đã có file dữ liệu", "confirm"));
    assert.equal(cuoc(), 7000, "chọn Ghi đè thì giữ số trên máy");
    assert.ok(dir.files.get(DATA_FILE).text.includes("7000"));
    dir.files.get(DATA_FILE).text = JSON.stringify(older);
    kit.answers.confirm.push(true);
    await sb.connectSyncFolder();
    assert.equal(cuoc(), 99000, "chọn Nạp thì lấy số trong thư mục");
    assert.ok(kit.said("Kết nối thành công thư mục [Cu]"));
  });
  await kit.stub({ showDirectoryPicker: async () => { throw new Error("bị chặn"); } }, async () => {
    await sb.connectSyncFolder();
    assert.ok(kit.said("Không thể kết nối thư mục: bị chặn"));
  });
  kit.clearShown();
  await kit.stub({ showDirectoryPicker: async () => { throw Object.assign(new Error(""), { name: "AbortError" }); } }, () => sb.connectSyncFolder());
  assert.equal(kit.shown.length, 0);
});

test("Gắn 1 file .json: mở file có sẵn nạp số vào app; tạo file mới ghi số hiện tại ra file", async () => {
  const existing = fakeFile("cu.json", JSON.stringify(snapWith(43000, ev("Date.now()"), { auth: { salt: "a", hash: "b".repeat(64), dailyMode: false } })));
  const fresh = fakeFile("moi.json");
  await kit.stub({ showOpenFilePicker: async () => [existing], showSaveFilePicker: async () => fresh }, async () => {
    kit.answers.confirm.push(true);
    await sb.connectSingleLocalFile();
    assert.equal(cuoc(), 43000);
    assert.equal(ev("syncedFileHandle").name, "cu.json");
    assert.ok(sb.document.body.classList.contains("app-locked"));
    sb.document.body.classList.remove("app-locked");
    sb.saveAuthConfig(null);
    kit.answers.confirm.push(false);
    await sb.connectSingleLocalFile();
    assert.ok(fresh.text.includes("43000"));
    assert.equal((await sb.loadStoredHandle("file")).name, "moi.json");
    // Nối lại file có số mới hơn máy thì nạp từ file
    fresh.text = JSON.stringify(snapWith(51000, ev("Date.now()") + 3600000));
    await sb.syncWithFileHandle(fresh, true);
    assert.equal(cuoc(), 51000);
    assert.ok(kit.said("Đã kết nối lại file [moi.json]"));
  });
  await kit.stub({ showOpenFilePicker: async () => [fakeFile("hong.json", "{hỏng")], showSaveFilePicker: async () => fresh }, async () => {
    kit.answers.confirm.push(true);
    await sb.connectSingleLocalFile();
    assert.ok(kit.said("Không thể gắn file local"));
  });
});

test("Sửa số khi đang gắn thư mục / file / máy chủ local: tự ghi ra cả 3 nơi", async () => {
  const dir = fakeDir("D"), file = fakeFile("f.json");
  kit.set("syncedDirHandle", dir); kit.set("syncedFileHandle", file); ev("localServerActive = true");
  const posts = [];
  await kit.stub({ fetch: async (url, init) => { posts.push([url, init.method]); return { ok: true }; } }, async () => {
    ev(`ensureMonth().days[12].vals.cuoc[0] = 61000`);
    sb.markLocalUpdatedAndSync();
    await wait(380);
  });
  assert.deepEqual(posts, [["/api/save", "POST"]]);
  assert.ok(dir.files.get(DATA_FILE).text.includes("61000"));
  assert.ok(file.text.includes("61000"));
});

test("Rời trang: gửi nốt số chưa lưu tới máy chủ local; còn số chưa lên Cloud thì trình duyệt hỏi lại", async () => {
  const beacons = [];
  ev("localServerActive = true");
  sb.navigator.sendBeacon = (url, blob) => { beacons.push([url, blob.type]); return true; };
  await kit.stub({ fetch: async () => ({ ok: true }) }, async () => {
    sb.markLocalUpdatedAndSync();
    sb.flushAllPendingBeforeLeave();
    assert.deepEqual(beacons, [["/api/save", "application/json"]]);
    assert.equal(ev("folderSyncTimer"), null);
  });
  delete sb.navigator.sendBeacon;
  const leave = () => { const e = new sb.KeyboardEvent("beforeunload"); sb.dispatchEvent(e); return e; };
  assert.equal(leave().defaultPrevented, false, "chưa đăng nhập Cloud thì đóng trang bình thường");
  kit.login("manager");
  ev(`cloudPendingDirtyKeys.add("2026-12/day/12"); cloudPushInFlight = true;`);
  assert.equal(leave().defaultPrevented, true);
  ev(`cloudPushInFlight = false; cloudPendingDirtyKeys.clear();`);
});

test("Mở 2 tab: tab kia lưu số thì tab này nhận theo; đổi mật khẩu / quyền ở tab kia cũng cập nhật", () => {
  const other = JSON.parse(JSON.stringify(ev("db")));
  other["2026-12"].days[12].vals.cuoc[0] = 77000;
  const fire = (key, newValue) => sb.dispatchEvent({ type: "storage", key, newValue });
  fire(ev("STORAGE_KEY"), JSON.stringify(other));
  assert.equal(cuoc(), 77000);
  fire(ev("STORAGE_KEY"), "{hỏng");
  assert.equal(cuoc(), 77000, "dữ liệu hỏng từ tab kia không làm mất số đang có");
  ev("managerPreviewStaffMode = true");
  other["2026-12"].days[12].vals.cuoc[0] = 1;
  fire(ev("STORAGE_KEY"), JSON.stringify(other));
  assert.equal(cuoc(), 77000, "đang Xem thử thì số thật chỉ cất lại, không đổ vào màn hình");
  assert.ok(ev("previewSavedRealDbJson").includes('"cuoc":[1,'));
  ev("managerPreviewStaffMode = false; previewSavedRealDbJson = null");
  sb.saveAuthConfig({ salt: "x", hash: "y".repeat(64), hint: "", idleMinutes: 0, dailyMode: false });
  sb.getAuthConfig();
  sb.localStorage.removeItem(ev("AUTH_STORAGE_KEY"));
  fire(ev("AUTH_STORAGE_KEY"), null);
  assert.equal(sb.getAuthConfig(), null, "bỏ mật khẩu ở tab kia thì tab này không còn giữ bản nhớ cũ");
  fire(ev("getCloudBaseStorageKey()"), "{}");
});

test("Dữ liệu nhúng trong file HTML xuất ra: chỉ nạp khi mới hơn số trên máy", () => {
  const el = sb.document.createElement("script");
  el.id = "hni23-embedded-data";
  sb.document.body.appendChild(el);
  ev(`ensureMonth().days[12].vals.cuoc[0] = 5000; saveDB();`);
  const now = Number(sb.localStorage.getItem(ev("SNAPSHOT_TS_KEY"))) || ev("Date.now()");
  el.textContent = JSON.stringify(snapWith(8000, now - 100000));
  ev(`ensureMonth().days[12].vals.cuoc[0] = 5000`);
  sb.loadEmbeddedSnapshotIfNewer();
  assert.equal(cuoc(), 5000);
  el.textContent = JSON.stringify(snapWith(8000, now + 100000));
  sb.loadEmbeddedSnapshotIfNewer();
  assert.equal(cuoc(), 8000);
  el.textContent = "{hỏng"; sb.loadEmbeddedSnapshotIfNewer();
  el.textContent = "{}"; sb.loadEmbeddedSnapshotIfNewer();
  assert.equal(cuoc(), 8000);
  el.remove();
});

test("File sao lưu bản cũ (chỉ có db) vẫn nạp được", () => {
  const plain = JSON.parse(JSON.stringify(ev("db")));
  plain["2026-12"].days[12].vals.cuoc[0] = 12000;
  sb.applyFullSnapshot(plain);
  assert.equal(cuoc(), 12000);
  assert.ok(Number(sb.localStorage.getItem(ev("SNAPSHOT_TS_KEY"))) > 0);
});

test("Máy chủ local: số trên máy chủ mới hơn thì nạp, cũ hơn thì ghi ngược lên máy chủ", async () => {
  const posts = [];
  const server = { data: snapWith(31000, ev("Date.now()") + 100000) };
  const fetchStub = async (url, init) => {
    if (init && init.method === "POST") { posts.push(JSON.parse(init.body)); return { ok: true }; }
    return { ok: true, json: async () => server.data };
  };
  await kit.stub({ fetch: fetchStub }, async () => {
    await sb.initLocalServerMode();
    assert.equal(ev("localServerActive"), true);
    assert.equal(cuoc(), 31000);
    ev(`ensureMonth().days[12].vals.cuoc[0] = 32000; saveDB();`);
    server.data = snapWith(1, 5);
    ev(`ensureMonth().days[12].vals.cuoc[0] = 32000`);
    await sb.initLocalServerMode();
    assert.equal(cuoc(), 32000);
    assert.equal(posts.at(-1).db["2026-12"].days[12].vals.cuoc[0], 32000);
  });
  await kit.stub({ fetch: async () => { throw new Error("không có máy chủ"); } }, async () => {
    assert.equal(await sb.initLocalServerMode(), false);
  });
});

test("Có bản mới: lưu số rồi tự tải lại; đang mở hộp thoại thì đợi; tải lại không lên bản mới thì hiện nút", async () => {
  const gone = [];
  sb.location.reload = () => gone.push("reload");
  sb.location.replace = (u) => gone.push(String(u));
  let swUpdated = 0;
  sb.navigator.serviceWorker = { getRegistrations: async () => [{ update: async () => { swUpdated++; } }] };
  const html = (v) => `<html><script>const APP_VERSION = "${v}";</script></html>`;
  const page = (v) => async () => ({ ok: true, text: async () => html(v) });
  const box = sb.document.querySelector(".modal-backdrop");
  await kit.stub({ fetch: page("V99.0") }, async () => {
    box.classList.add("open");
    await sb.checkForNewVersionNow();
    assert.deepEqual(gone, [], "đang mở hộp thoại thì chưa tải lại");
    box.classList.remove("open");
    await sb.checkForNewVersionNow();
    assert.deepEqual(gone, ["reload"]);
    assert.equal(swUpdated, 1);
    assert.ok(kit.said("Có phiên bản mới V99.0"));
    ev("autoUpdateBusy = false");
    await sb.checkForNewVersionNow(); ev("autoUpdateBusy = false");
    await sb.checkForNewVersionNow(); ev("autoUpdateBusy = false");
    assert.equal(ev("autoUpdateBlockedVer"), "V99.0", "thử nhiều lần vẫn bản cũ thì dừng, không lặp mãi");
    assert.equal($("cloudVersionBanner").style.display, "flex");
    const n = gone.length;
    await sb.checkForNewVersionNow();
    assert.equal(gone.length, n);
    // Người dùng tự bấm nút: bỏ qua bộ nhớ đệm
    sb.reloadToUpdateNow();
    await wait(30);
    assert.match(gone.at(-1), /^\/\?u=\d+/);
    ev("autoUpdateBusy = false; localServerActive = true;");
    kit.login("manager");
    sb.reloadToUpdateNow();
    await wait(30);
    assert.equal(gone.at(-1), "/", "máy chủ local thì mở lại trang gốc");
  });
  ev("autoUpdateBusy = false; localServerActive = false; autoUpdateBlockedVer = '';");
  await kit.stub({ fetch: async () => ({ ok: false }) }, async () => {
    const n = gone.length;
    await sb.checkForNewVersionNow();
    assert.equal(gone.length, n, "không đọc được số phiên bản thì không làm gì");
  });
  sb.location.protocol = "file:";
  sb.reloadToUpdateNow();
  assert.ok(kit.said("hãy chép file HTML bản mới nhất"));
  await sb.checkForNewVersionNow();
  delete sb.navigator.serviceWorker;
});

test("Theo dõi bản mới: quay lại tab là kiểm tra ngay", async () => {
  let asked = 0;
  await kit.stub({ fetch: async () => { asked++; return { ok: false }; } }, async () => {
    sb.startAutoUpdateWatcher();
    sb.document.visibilityState = "visible";
    sb.document.dispatchEvent({ type: "visibilitychange" });
    await wait(10);
    assert.ok(asked >= 1);
  });
  sb.location.protocol = "file:";
  sb.startAutoUpdateWatcher();
});
