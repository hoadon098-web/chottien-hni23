// Service Worker Chot Tien HNI23 @@APP_VERSION@@ — tu dong tao, khong can sua
const CACHE = "hni23-@@APP_VERSION@@";
// Font chữ và các gói bổ trợ nặng (~1 MB: tờ rơi, xuất PDF) để trong cache RIÊNG theo mã nội dung,
// không tải lại khi nâng APP_VERSION nếu file không đổi (tiết kiệm 4G, đặc biệt cho máy Nhân viên).
const FONT_CACHE = "hni-fonts-1";
const FONT_URL = "./hni-fonts.css";
const EXTRAS_PREFIX = "hni-extras-";
const EXTRAS_CACHE = EXTRAS_PREFIX + "@@EXTRAS_VERSION@@";
const EXTRAS_URLS = ["./toroi.b64", "./html2canvas.min.js"];
const SHELL = ["./", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./apple-touch-icon.png"@@CHUNKS_SHELL@@];
self.addEventListener("install", e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u =>
    fetch(u, { cache: "no-store" }).then(r => { if (r && r.ok && !r.redirected) return c.put(u, r); }).catch(() => {})
  ))));
  e.waitUntil(caches.open(FONT_CACHE).then(c => c.match(FONT_URL).then(hit => hit || fetch(FONT_URL).then(r => { if (r && r.ok && !r.redirected) return c.put(FONT_URL, r); }).catch(() => {}))));
});
self.addEventListener("activate", e => {
  e.waitUntil(pruneOldCaches().then(() => self.clients.claim()));
});
// V23.2: mạng yếu, bản mới tải chưa đủ (thiếu trang chính hoặc khối JS) thì GIỮ bản cũ để vẫn mở được khi mất mạng.
// Lần sau trang chính tải xong thì dọn tiếp.
const SHELL_REQUIRED = SHELL.filter(u => u === "./" || u.endsWith(".js"));
function pruneOldCaches() {
  return caches.open(CACHE)
    .then(c => Promise.all(SHELL_REQUIRED.map(u => c.match(new URL(u, self.registration.scope).href).then(hit => hit || c.match(u)))))
    .then(hits => hits.every(Boolean))
    .then(full => caches.keys().then(ks => Promise.all(ks.filter(k =>
      (full && k.indexOf("hni23-") === 0 && k !== CACHE) || (k.indexOf(EXTRAS_PREFIX) === 0 && k !== EXTRAS_CACHE)
    ).map(k => caches.delete(k)))));
}
// Trang chính đã lưu: bản mới trước, chưa có thì lấy bản cũ còn giữ lại.
function savedAppPage() {
  return caches.open(CACHE).then(c => c.match("./")).then(hit => hit || caches.keys().then(ks => {
    const olds = ks.filter(k => k.indexOf("hni23-") === 0 && k !== CACHE);
    return olds.reduce((p, k) => p.then(h => h || caches.open(k).then(c => c.match("./"))), Promise.resolve(undefined));
  }));
}
// Mạng chập chờn: quá thời gian này mà máy chủ chưa trả lời thì mở bản đã lưu; bản mới vẫn tải tiếp ở nền.
const NAV_TIMEOUT_MS = 3000;
function isAppPage(u) {
  const scopePath = new URL(self.registration.scope).pathname;
  return u.pathname === scopePath || u.pathname === scopePath + "index.html";
}
self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  // Firebase SDK (đường dẫn có số phiên bản cố định): lưu lại để mở được khi mất mạng
  if (u.hostname === "www.gstatic.com" && u.pathname.indexOf("/firebasejs/") >= 0) {
    e.respondWith(caches.open(CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      if (res && (res.ok || res.type === "opaque")) c.put(req, res.clone());
      return res;
    }))));
    return;
  }
  if (u.origin !== self.location.origin) return;
  if (req.mode === "navigate") {
    let saving = Promise.resolve();
    // Trang chính: ưu tiên mạng; lưu 1 bản duy nhất dưới khóa "./" để dùng khi mất mạng, lỗi 5xx hoặc mạng quá chậm
    const fromNet = fetch(req).then(res => {
      if (res && res.ok && !res.redirected && res.type === "basic" && isAppPage(u)) {
        const cp = res.clone();
        saving = caches.open(CACHE).then(c => c.put("./", cp)).then(pruneOldCaches).catch(() => {});
        return res;
      }
      if (res && res.status >= 500) return savedAppPage().then(hit => hit || res);
      return res;
    }).catch(() => savedAppPage().then(hit => hit || Response.error()));
    e.waitUntil(fromNet.then(() => saving));
    if (!isAppPage(u)) { e.respondWith(fromNet); return; }
    let timer = 0;
    const slow = new Promise(resolve => { timer = setTimeout(resolve, NAV_TIMEOUT_MS); })
      .then(savedAppPage).then(hit => hit || fromNet);
    e.respondWith(Promise.race([fromNet, slow]).then(res => { clearTimeout(timer); return res; }));
    return;
  }
  if (u.searchParams.has("vcheck") || isAppPage(u)) return; // kiểm tra bản mới (?vcheck=...): đi thẳng ra mạng, không lưu
  // Font chữ (hni-fonts.css) không đổi giữa các bản: lấy từ cache trước, chưa có mới tải mạng.
  if (u.pathname.endsWith("/hni-fonts.css")) {
    e.respondWith(caches.open(FONT_CACHE).then(c => c.match(FONT_URL).then(hit => hit || fetch(req).then(res => {
      if (res && res.ok && !res.redirected) { const cp = res.clone(); e.waitUntil(c.put(FONT_URL, cp).catch(() => {})); }
      return res;
    }))));
    return;
  }
  // Gói bổ trợ lớn (toroi.b64, html2canvas.min.js): cache-first theo mã nội dung EXTRAS_VERSION, bỏ ?v= khi lưu cache
  if (EXTRAS_URLS.some(x => u.pathname.endsWith(x.slice(1)))) {
    const extraUrl = new URL(req.url);
    extraUrl.searchParams.delete("v");
    const extraKey = extraUrl.href;
    e.respondWith(caches.open(EXTRAS_CACHE).then(c => c.match(extraKey).then(hit => hit || fetch(req.cache === "only-if-cached" ? req : new Request(req, { cache: "no-cache" })).then(res => {
      if (res && res.ok && !res.redirected) {
        const cp = res.clone();
        e.waitUntil(c.put(extraKey, cp).catch(() => {}));
        return res;
      }
      if (res && res.status >= 500) {
        return c.match(req, { ignoreSearch: true }).then(old => old || res);
      }
      return res;
    }).catch(() => c.match(req, { ignoreSearch: true }).then(old => old || Response.error())))));
    return;
  }
  // Mã app (app-core.js, chunk-*.js) gọi kèm ?v=<bản>: bản nào lấy đúng kho của bản đó, có sẵn thì không tải mạng nữa.
  const ver = u.searchParams.get("v");
  if (ver && /\/(app-core|chunk-[a-z]+)\.js$/.test(u.pathname)) {
    const codeKey = u.origin + u.pathname;
    const own = "hni23-" + ver;
    const fromNet = () => fetch(req).then(res => {
      if (res && res.ok && !res.redirected && own === CACHE) {
        const cp = res.clone();
        e.waitUntil(caches.open(CACHE).then(c => c.put(codeKey, cp)).catch(() => {}));
      }
      return res;
    });
    e.respondWith(caches.keys()
      .then(ks => ks.indexOf(own) >= 0 ? caches.open(own).then(c => c.match(codeKey)) : undefined)
      .then(hit => hit || fromNet().catch(() => caches.open(CACHE).then(c => c.match(codeKey)).then(h => h || Response.error()))));
    return;
  }
  // Biểu tượng, manifest: lấy từ mạng, bỏ qua ?v= khi lưu cache để tránh phình cache, lỗi mạng/5xx dùng bản đã lưu
  const cacheUrl = new URL(req.url);
  cacheUrl.searchParams.delete("v");
  const cacheKey = cacheUrl.href;
  e.respondWith(fetch(req).then(res => {
    if (res && res.ok && !res.redirected) {
      const cp = res.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(cacheKey, cp)).catch(() => {}));
      return res;
    }
    if (res && res.status >= 500) {
      return caches.open(CACHE).then(c => c.match(cacheKey).then(hit => hit || c.match(req, { ignoreSearch: true }))).then(hit => hit || res);
    }
    return res;
  }).catch(() => caches.open(CACHE).then(c => c.match(cacheKey).then(hit => hit || c.match(req, { ignoreSearch: true }))).then(hit => hit || Response.error())));
});
