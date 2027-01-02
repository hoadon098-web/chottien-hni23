// ==================== V7.5: ADMIN — CHUYỂN CỬA HÀNG (tách riêng số liệu từng cửa hàng trên máy) ====================
// Chạy TRƯỚC khi app đọc localStorage: cất toàn bộ số liệu của cửa hàng cũ vào ngăn riêng, lấy số liệu cửa hàng mới ra.
// Không bao giờ để số liệu cửa hàng này lẫn sang Cloud của cửa hàng khác.
(function () {
  var PEND = "hni23_store_switch_pending_v1";
  var STASH = "hni23_store_stash_v1::";
  var GLOBAL_KEYS = {
    "hni23_firebase_cloud_cfg_v1": 1, "hni23_store_switch_pending_v1": 1, "hni23_region_stores_v1": 1,
    "hni23_sec_collapse_v1": 1, "hni23_auto_update_guard": 1, "hni23_toroi_state_v1": 1,
    "hni23_cloud_shared_machine_v1": 1, "hni23_pw_rate_limit_v1": 1, "hni23_late_submit_sent_v1": 1
  };
  window.__HNI23_STORE_SWITCH_KEYS = { PEND: PEND, STASH: STASH, GLOBAL_KEYS: GLOBAL_KEYS };
  /** @param {string} k */
  function isStoreKey(k) { return typeof k === "string" && k.indexOf("hni") === 0 && !Object.prototype.hasOwnProperty.call(GLOBAL_KEYS, k) && k.indexOf(STASH) !== 0; }
  // Tab khác vừa chuyển cửa hàng -> tab này ngừng ghi bộ nhớ ngay rồi tải lại (tránh ghi số liệu cửa hàng cũ đè lên cửa hàng mới)
  window.addEventListener("storage", function (e) {
    if (!e || e.key !== PEND || !e.newValue || window.__hni23StoreSwitching) return;
    window.__hni23StoreSwitching = true;
    try {
      Storage.prototype.setItem = function () {};
      Storage.prototype.removeItem = function () {};
    } catch (er) {}
    try {
      var d = document.createElement("div");
      d.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.88);color:#fff;display:flex;align-items:center;justify-content:center;font:700 18px system-ui;text-align:center;padding:20px";
      d.textContent = "🔁 Đã chuyển cửa hàng ở cửa sổ khác — đang tải lại...";
      document.body.appendChild(d);
    } catch (er) {}
    setTimeout(function () { location.reload(); }, 1200);
  });
  var p = null;
  try { p = JSON.parse(localStorage.getItem(PEND) || "null"); } catch (e) { p = null; }
  if (!p || typeof p.from !== "string" || typeof p.to !== "string" || !p.from || !p.to || p.from === p.to) {
    try { localStorage.removeItem(PEND); } catch (e) {}
    // V8.0: chỉ còn HNI23 — máy đang giữ số liệu cửa hàng khác (bản V7.5 đã chuyển cửa hàng) thì tự trả về HNI23
    var homeStash = null;
    try { homeStash = localStorage.getItem(STASH + "HNI23"); } catch (e) {}
    if (!homeStash) return;
    p = { from: "KHAC_" + Date.now(), to: "HNI23", backHome: true };
  }
  var keys = [];
  for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && isStoreKey(k)) keys.push(k); }
  /** @type {Record<string, unknown>} */
  var data = {};
  keys.forEach(function (k) {
    var val = localStorage.getItem(k);
    if (val !== null) data[k] = val;
  });
  try {
    localStorage.setItem(STASH + p.from, JSON.stringify({ savedAt: Date.now(), data: data }));
  } catch (err) {
    // Bộ nhớ trình duyệt đầy -> KHÔNG chuyển, trả lại cấu hình cũ, giữ nguyên số liệu
    if (p.backHome) window.__hni23BlockCloud = true; // không đưa số liệu cửa hàng khác lên Cloud HNI23
    if (!p.backHome) try {
      if (p.prevCfgRaw === null || p.prevCfgRaw === undefined) localStorage.removeItem("hni23_firebase_cloud_cfg_v1");
      else if (typeof p.prevCfgRaw === "string") localStorage.setItem("hni23_firebase_cloud_cfg_v1", p.prevCfgRaw);
      localStorage.removeItem(PEND);
    } catch (e2) {}
    window.__hni23StoreSwitchError = "Bộ nhớ trình duyệt đầy nên CHƯA chuyển được sang " + p.to + ". Số liệu " + p.from + " giữ nguyên. Hãy tải Sao lưu rồi xóa bớt dữ liệu cũ.";
    return;
  }
  keys.forEach(function (k) { localStorage.removeItem(k); });
  /** @type {any} */
  var incoming = null;
  /** @type {string | null} */
  var stashRaw = null;
  try { stashRaw = localStorage.getItem(STASH + p.to); incoming = JSON.parse(stashRaw || "null"); } catch (e) { incoming = null; }
  if (incoming && !Array.isArray(incoming) && incoming.data && typeof incoming.data === "object" && !Array.isArray(incoming.data)) {
    var names = Object.keys(incoming.data).filter(function (k) { return isStoreKey(k) && typeof incoming.data[k] === "string"; });
    var copyBack = function () {
      try { names.forEach(function (k) { localStorage.setItem(k, incoming.data[k]); }); return true; } catch (e) { return false; }
    };
    if (!copyBack()) {
      // V30.5: bộ nhớ đầy -> bỏ bản cất để lấy chỗ rồi chép lại; vẫn không đủ thì trả mọi thứ về đúng như trước khi chuyển
      localStorage.removeItem(STASH + p.to);
      if (!copyBack()) {
        names.forEach(function (k) { localStorage.removeItem(k); });
        localStorage.removeItem(STASH + p.from);
        localStorage.removeItem(PEND);
        try {
          localStorage.setItem(STASH + p.to, String(stashRaw));
          keys.forEach(function (k) { if (typeof data[k] === "string") localStorage.setItem(k, String(data[k])); });
        } catch (e) {}
        window.__hni23BlockCloud = true;
        window.__hni23StoreSwitchError = "Bộ nhớ trình duyệt đầy nên CHƯA lấy lại được số liệu " + p.to + ". Số liệu vẫn còn trên máy. Hãy tải Sao lưu rồi xóa bớt dữ liệu cũ.";
        return;
      }
    }
  }
  try { localStorage.removeItem(STASH + p.to); } catch (e) {}
  try { localStorage.removeItem(PEND); } catch (e) {}
  window.__hni23StoreSwitched = { from: p.from, to: p.to, restored: !!(incoming && incoming.data) };
})();
// ==================== V23.2: MÃ LÕI (app-core.js) TẢI LỖI -> TỰ THỬ LẠI ====================
// Mạng rớt đúng lúc tải mã app thì trang chỉ có khung đăng nhập. Thử lại 3 lần, rồi chờ có mạng.
(function () {
  var WAITS = [1500, 4000, 10000], tries = 0;
  /** @param {string} txt */
  function note(txt) { var b = document.getElementById("gateCheckingBox"); if (b) b.textContent = txt; }
  /** @param {HTMLElement} oldEl */
  function again(oldEl) {
    var s = document.createElement("script");
    s.id = "hniCoreScript";
    s.src = String(oldEl.getAttribute("src")).replace(/&retry=\d+$/, "") + "&retry=" + tries;
    if (oldEl.parentNode) oldEl.parentNode.replaceChild(s, oldEl);
  }
  window.addEventListener("error", function (e) {
    var el = /** @type {HTMLElement} */ (e.target);
    if (!el || el.id !== "hniCoreScript") return;
    var wait = WAITS[tries++];
    if (wait) { note("⏳ Mạng yếu, đang tải lại ứng dụng (lần " + tries + ")..."); setTimeout(function () { again(el); }, wait); return; }
    note("⚠️ Chưa tải được ứng dụng. Kiểm tra mạng, app sẽ tự thử lại khi có mạng.");
    window.addEventListener("online", function () { again(el); }, { once: true });
  }, true);
})();
