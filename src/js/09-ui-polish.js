/* ==================== V6.2: LỚP UI/UX — biểu tượng SVG, nhãn cho ô nhập, chữ ≥12px, thanh ngày tự cuộn ==================== */
(function () {
  "use strict";
  /** @type {Record<string, string>} */
  var P = {
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    unlock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.8-1.2"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    okc: '<circle cx="12" cy="12" r="9.5"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    down: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
    up: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    key: '<circle cx="7.5" cy="15.5" r="5"/><path d="m11 12 10-10"/><path d="m16 7 3 3"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
    user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9"/><path d="M16 3.1a4 4 0 0 1 0 7.8"/>',
    clip: '<path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
    bank: '<path d="M3 22h18"/><path d="M6 18v-7M10 18v-7M14 18v-7M18 18v-7"/><path d="M12 2 21 7H3z"/>',
    cloud: '<path d="M18 10h-1.3A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeoff: '<path d="M17.9 17.9A10 10 0 0 1 12 20c-7 0-11-8-11-8a18.5 18.5 0 0 1 5-5.9"/><path d="M9.9 4.2A9 9 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.2"/><path d="m1 1 22 22"/>',
    radio: '<path d="M4.9 19.1a10 10 0 0 1 0-14.2"/><path d="M7.8 16.2a6 6 0 0 1 0-8.4"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8a6 6 0 0 1 0 8.4"/><path d="M19.1 4.9a10 10 0 0 1 0 14.2"/>',
    printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    pencil: '<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>',
    wrench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
    chart: '<path d="M3 3v18h18"/><path d="M8 17v-5M13 17V7M18 17v-8"/>',
    crown: '<path d="m2 6 4 10h12l4-10-6 5-4-7-4 7z"/><path d="M6 20h12"/>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 13h8M8 17h5"/>',
    ban: '<circle cx="12" cy="12" r="9.5"/><path d="m5.3 5.3 13.4 13.4"/>',
    search: '<circle cx="11" cy="11" r="7.5"/><path d="m21 21-4.6-4.6"/>',
    card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
    cal: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    bulb: '<path d="M9 18h6M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
    refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.5 9a9 9 0 0 1 14.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    clock: '<circle cx="12" cy="12" r="9.5"/><path d="M12 7v5l3 2"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    box: '<path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7z"/><path d="M3.3 7 12 12l8.7-5M12 22V12"/>',
    spark: '<path d="M12 3 13.9 8.8 20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2z"/>',
    scale: '<path d="M12 3v18M6 21h12M3 7h18"/><path d="m6 7-3 7a3 3 0 0 0 6 0zM18 7l-3 7a3 3 0 0 0 6 0z"/>',
    hash: '<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>',
    swap: '<path d="m17 1 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="m7 23-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
    money: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
    back: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    plug: '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
    bug: '<rect x="8" y="6" width="8" height="14" rx="4"/><path d="M19 7l-3 2M5 7l3 2M19 19l-3-2M5 19l3-2M20 13h-4M4 13h4M10 4l1 2M14 4l-1 2"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
    checksq: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m8 12.5 2.8 2.8L16.5 9.5"/>',
    send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    xmark: '<path d="M6 6l12 12M18 6 6 18"/>',
    chevr: '<path d="m9 6 6 6-6 6"/>',
    chevl: '<path d="m15 6-6 6 6 6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.8 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    globe: '<circle cx="12" cy="12" r="9.5"/><path d="M2.5 12h19"/><path d="M12 2.5a15 15 0 0 1 0 19 15 15 0 0 1 0-19z"/>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 7 10 7L22 7"/>',
    receipt: '<path d="M5 2v20l2.5-2 2.3 2 2.2-2 2.2 2 2.3-2 2.5 2V2z"/><path d="M9 8h6M9 12h6"/>',
    news: '<path d="M4 3h13v16a2 2 0 0 0 2 2H6a2 2 0 0 1-2-2z"/><path d="M17 8h3a1 1 0 0 1 1 1v10a2 2 0 0 1-4 0M8 7h5M8 11h5M8 15h5"/>',
    square: '<rect x="3" y="3" width="18" height="18" rx="2"/>',
    chevd: '<path d="m6 9 6 6 6-6"/>',
    chevu: '<path d="m6 15 6-6 6 6"/>',
    hand: '<path d="M7 11V5a2 2 0 0 1 4 0v5"/><path d="M11 10V4a2 2 0 0 1 4 0v6"/><path d="M15 9a2 2 0 0 1 4 0v5a8 8 0 0 1-8 8H10a7 7 0 0 1-6-3l-2-4a2 2 0 0 1 3.4-2L7 15"/>'
  };
  // emoji -> [icon, tone, tên đọc màn hình]
  /** @type {Record<string, string[]>} */
  var M = {
    "🔒": ["lock", "", "Khóa"], "🔐": ["lock", "", "Khóa"], "🔓": ["unlock", "", "Mở khóa"],
    "⚠": ["alert", "t-warn", "Cảnh báo"], "🚨": ["alert", "t-warn", "Cảnh báo"], "✅": ["okc", "t-ok", "Đạt"], "⛔": ["ban", "t-bad", "Chặn"],
    "🛡": ["shield", "", "Bảo vệ"], "⛑": ["shield", "", "Bảo vệ"], "📥": ["down", "", "Tải về"], "📤": ["up", "", "Tải lên"],
    "⚡": ["zap", "", ""], "🔑": ["key", "", "Mật khẩu"], "🗑": ["trash", "", "Xóa"], "👤": ["user", "", ""], "👥": ["users", "", ""],
    "📋": ["clip", "", ""], "💾": ["save", "", "Lưu"], "💽": ["save", "", "Lưu"], "⚙": ["sliders", "", "Cài đặt"], "🏦": ["bank", "", "Ngân hàng"],
    "☁": ["cloud", "", "Cloud"], "👁": ["eye", "", "Xem"], "🙈": ["eyeoff", "", "Ẩn"], "📡": ["radio", "", ""], "🖨": ["printer", "", "In"],
    "✏": ["pencil", "", "Sửa"], "📝": ["note", "", ""], "🛠": ["wrench", "", ""], "🔧": ["wrench", "", ""], "📊": ["chart", "", ""], "👑": ["crown", "t-gold", ""],
    "📁": ["folder", "", ""], "📂": ["folder", "", ""], "🚪": ["logout", "", ""], "📄": ["file", "", ""], "🔍": ["search", "", "Tìm"], "🔎": ["search", "", "Tìm"],
    "🔬": ["search", "", ""], "💳": ["card", "", ""], "🗓": ["cal", "", ""], "📅": ["cal", "", ""], "📆": ["cal", "", ""], "💡": ["bulb", "", ""],
    "🔄": ["refresh", "", ""], "🔁": ["refresh", "", ""], "📱": ["phone", "", ""], "📍": ["pin", "", ""], "➕": ["plus", "", "Thêm"], "🕒": ["clock", "", ""], "🕐": ["clock", "", ""],
    "🖥": ["monitor", "", ""], "📦": ["box", "", ""], "✨": ["spark", "", ""], "⚖": ["scale", "", ""], "🔢": ["hash", "", ""], "🚀": ["up", "", ""],
    "💰": ["money", "", ""], "💵": ["money", "", ""], "⬅": ["back", "", "Trở về"], "🤝": ["hand", "", ""],
    "🔌": ["plug", "", ""], "⬇": ["down", "", "Tải về"], "⬆": ["up", "", "Tải lên"], "📜": ["note", "", ""], "🐞": ["bug", "t-bad", "Lỗi"], "🧹": ["spark", "", ""],
    "↩": ["undo", "", "Hoàn tác"], "☑": ["checksq", "", ""], "🔔": ["bell", "", ""], "✈": ["send", "", "Gửi"], "⏳": ["clock", "", ""], "▶": ["chevr", "", ""], "▼": ["chevd", "", ""], "▲": ["chevu", "", ""],
    // V23.4: các emoji máy Windows cũ không có font (hiện ô trống)
    "🧾": ["receipt", "", ""], "🗞": ["news", "", ""], "🔗": ["link", "", ""], "🗂": ["folder", "", ""], "🤖": ["refresh", "", "Tự động"], "📌": ["pin", "", ""],
    "🌐": ["globe", "", ""], "🚫": ["ban", "t-bad", "Không được"], "⏱": ["clock", "", ""], "⏰": ["clock", "", ""], "🏧": ["card", "", ""], "📨": ["mail", "", ""],
    "📈": ["chart", "", ""], "🔀": ["swap", "", ""], "◀": ["chevl", "", ""], "☐": ["square", "", ""]
  };
  var RE = /(🔒|🔐|🔓|⚠|🚨|✅|⛔|🛡|⛑|📥|📤|⚡|🔑|🗑|👤|👥|📋|💾|💽|⚙|🏦|☁|👁|🙈|📡|🖨|✏|📝|🛠|🔧|📊|👑|📁|📂|🚪|📄|🔍|🔎|🔬|💳|🗓|📅|📆|💡|🔄|🔁|📱|📍|➕|🕒|🕐|🖥|📦|✨|⚖|🔢|🚀|💰|💵|⬅|🤝|🔌|⬇|⬆|📜|🐞|🧹|↩|☑|🔔|✈|⏳|▶|▼|▲|🧾|🗞|🔗|🗂|🤖|📌|🌐|🚫|⏱|⏰|🏧|📨|📈|🔀|◀|☐)️?\s?/u;
  /** @type {Record<string, number>} */
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, OPTION: 1, OPTGROUP: 1, SELECT: 1, INPUT: 1, TITLE: 1, svg: 1, SVG: 1 };
  var SKIP_SEL = ".mb-form1111-sheet, .mbx-page, .print-only, [contenteditable], .no-ui-ico";
  /** @param {string} k */
  function svg(k) {
    var m = M[k], s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("focusable", "false");
    s.setAttribute("class", "ui-ico" + (m[1] ? " " + m[1] : "")); s.innerHTML = P[m[0]]; return s;
  }
  /** @param {HTMLElement} el */
  function skipEl(el) { return !el || SKIP_TAGS[el.tagName] || (el.closest && (el.closest("svg") || el.closest(SKIP_SEL))); }
  /** @param {HTMLElement} root */
  function iconize(root) {
    if (root.nodeType === 3) root = /** @type {HTMLElement} */ (root.parentNode);
    if (!root || root.nodeType !== 1 || skipEl(root)) return;
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), list = [], n;
    while ((n = w.nextNode())) if (RE.test(n.nodeValue || "")) list.push(n);
    list.forEach(function (t) {
      var p = t.parentNode; if (!p || skipEl(/** @type {HTMLElement} */ (p))) return;
      var guard = 0, m;
      while (t && (m = RE.exec(t.nodeValue || "")) && guard++ < 12) {
        var k = m[1], after = /** @type {Text} */ (t).splitText(m.index), rest = after.splitText(m[0].length);
        var host = after.parentNode, ic = svg(k);
        if (!host) break;
        host.replaceChild(ic, after);
        if (!(rest.nodeValue || "").trim() && !ic.nextSibling) ic.classList.add("solo"); else if (!(rest.nodeValue || "").trim() && ic.nextSibling === rest && !rest.nextSibling) ic.classList.add("solo");
        var btn = host.closest && host.closest("button, a, [role=button]");
        if (btn && !btn.getAttribute("aria-label") && !(btn.textContent || "").trim()) btn.setAttribute("aria-label", btn.title || M[k][2] || "Nút");
        t = rest;
      }
    });
  }
  // V18.4: dấu ✓ / ✖ ở ĐẦU chữ trên nút → biểu tượng SVG (chỉ trong nút; ✓ trong ô bảng giữ nguyên là chữ)
  /** @type {Record<string, string>} */
  var BTN_MARK = { "✓": "check", "✔": "check", "✖": "xmark", "✗": "xmark" };
  /** @param {HTMLElement} root */
  function iconizeBtnMarks(root) {
    if (!root.querySelectorAll) return;
    var btns = root.matches && root.matches("button") ? [root] : root.querySelectorAll("button");
    Array.prototype.forEach.call(btns, function (b) {
      if (skipEl(b)) return;
      var t = b.firstChild;
      while (t && t.nodeType === 3 && !t.nodeValue.trim()) t = t.nextSibling;
      if (!t || t.nodeType !== 3) return;
      var m = /^\s*([✓✔✖✗])\uFE0F?\s?/.exec(t.nodeValue); if (!m) return;
      var s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("focusable", "false");
      s.setAttribute("class", "ui-ico"); s.innerHTML = P[BTN_MARK[m[1]]];
      t.nodeValue = t.nodeValue.slice(m[0].length); b.insertBefore(s, t);
    });
  }
  // Mục 6: nhãn đọc màn hình cho ô nhập trong bảng (vd "NV1 – 500.000 – Số tờ")
  /** @param {HTMLElement} c */
  function cellText(c) { return c ? (c.innerText || c.textContent || "").split("\n")[0].replace(/\s+/g, " ").trim() : ""; }
  /** @param {HTMLElement} root */
  function labelInputs(root) {
    if (!root.querySelectorAll) return;
    var ins = root.matches && root.matches("td input") ? [root] : root.querySelectorAll("td input:not([type=hidden]):not([type=checkbox]):not([aria-label])");
    Array.prototype.forEach.call(ins, function (inp) {
      if (inp.getAttribute("aria-label") || inp.id && document.querySelector('label[for="' + inp.id + '"]')) return;
      var td = inp.closest("td"), tr = td && td.parentElement, tb = tr && tr.closest("table"); if (!tb) return;
      var row = cellText(tr.cells[0]); var col = "";
      var head = tb.tHead && tb.tHead.rows[tb.tHead.rows.length - 1];
      if (head && head.cells[td.cellIndex] && td.cellIndex > 0) col = cellText(head.cells[td.cellIndex]);
      var card = inp.closest(".staff-denom-card"), who = "";
      if (card) { var h = card.querySelector(".staff-id-left .staff-main-name, .staff-id-left strong, .staff-id-left b, .staff-name"); who = cellText(h); }
      var parts = [who, row, col].filter(function (x, i, a) { return x && a.indexOf(x) === i; });
      if (parts.length) inp.setAttribute("aria-label", parts.join(" – ").slice(0, 120));
    });
  }
  // Mục 4: chữ dưới 12px trên màn hình → 12px (không áp dụng mẫu giấy nộp tiền MB vì phải giống bản giấy)
  /** @param {HTMLElement} root */
  function minFont(root) {
    if (root.nodeType !== 1 || !root.querySelectorAll) return;
    if (SKIP_TAGS[root.tagName] && root.tagName !== "INPUT" && root.tagName !== "SELECT" && root.tagName !== "TEXTAREA") return;
    if (root.closest && root.closest(SKIP_SEL)) return;
    var els = [root].concat(Array.prototype.slice.call(root.querySelectorAll("*")));
    var toFix = [];
    // Pass 1 (pure DOM reads — tránh xen kẽ đọc/ghi gây reflow liên tiếp)
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (!e || e.__hniMf) continue;
      if (SKIP_TAGS[e.tagName] && e.tagName !== "INPUT" && e.tagName !== "SELECT" && e.tagName !== "TEXTAREA") { e.__hniMf = 1; continue; }
      if (e.classList.contains("fs-min12") || e.closest(SKIP_SEL)) { e.__hniMf = 1; continue; }
      var has = /^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName);
      if (!has) for (var c = e.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && (c.nodeValue || "").trim()) { has = true; break; }
      if (!has) continue;
      e.__hniMf = 1;
      var fs = parseFloat(getComputedStyle(e).fontSize);
      if (fs && fs < 11.95) toFix.push(e);
    }
    // Pass 2 (pure DOM writes)
    for (var j = 0; j < toFix.length; j++) toFix[j].classList.add("fs-min12");
  }
  // Mục 2: điện thoại — tự cuộn thanh ngày tới ngày đang chọn
  function centerDay() {
    var bar = document.querySelector(".tabs-bar"); if (!bar || bar.clientWidth <= 0 || bar.scrollWidth <= bar.clientWidth + 2) return;
    var a = bar.querySelector(".day-pill.active"); if (!a) return;
    var target = a.offsetLeft - (bar.clientWidth - a.offsetWidth) / 2;
    if (Math.abs(bar.scrollLeft - target) > 4) bar.scrollLeft = Math.max(0, target);
  }
  var /** @type {Array<Node | Element | HTMLElement>} */ queue = [], scheduled = false, lastActive = "";
  function syncCenterDay() {
    var barEl = document.querySelector(".tabs-bar");
    var a = barEl && barEl.querySelector(".day-pill.active"), key = a ? a.textContent : "";
    if (barEl && barEl.clientWidth > 0 && key !== lastActive) { lastActive = key; centerDay(); }
  }
  function run() {
    scheduled = false; var q = queue; queue = [];
    var seen = new Set(), roots = [];
    for (var i = 0; i < q.length; i++) {
      var r = /** @type {HTMLElement} */ (q[i]); if (r.nodeType === 3) r = /** @type {HTMLElement} */ (r.parentNode); if (!r || seen.has(r) || !r.isConnected) continue; seen.add(r); roots.push(r);
    }
    for (var k = 0; k < roots.length; k++) {
      var rt = /** @type {HTMLElement} */ (roots[k]), covered = false;
      for (var p = rt.parentNode; p && p.nodeType === 1; p = p.parentNode) { if (seen.has(p)) { covered = true; break; } }
      if (covered) continue;
      try { iconize(rt); iconizeBtnMarks(rt); labelInputs(rt); minFont(rt); } catch (e) { /* lớp giao diện: không làm hỏng nghiệp vụ */ }
    }
    syncCenterDay();
  }
  /** @param {HTMLElement | Node | Element} n */
  function enqueue(n) { queue.push(n); if (!scheduled) { scheduled = true; requestAnimationFrame(run); } }
  function start() {
    enqueue(document.body);
    new MutationObserver(function (ms) {
      for (var i = 0; i < ms.length; i++) {
        var m = ms[i];
        if (m.type === "characterData") enqueue(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) enqueue(m.addedNodes[j]);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    new MutationObserver(function () { requestAnimationFrame(syncCenterDay); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener("click", function (e) { var et = /** @type {HTMLElement} */ (e.target); if (et && et.closest && et.closest(".tabs-bar, #selMonth, #inpYear")) setTimeout(function () { lastActive = ""; enqueue(document.body.firstElementChild || document.body); }, 60); }, true);
    var rzPending = false, rzTimer = 0;
    window.addEventListener("resize", function () {
      if (typeof clearTimeout === "function") clearTimeout(rzTimer);
      rzTimer = setTimeout(function () { lastActive = ""; requestAnimationFrame(centerDay); }, 80);
      if (rzPending) return;
      rzPending = true;
      requestAnimationFrame(function () {
        rzPending = false;
        lastActive = "";
        centerDay();
        requestAnimationFrame(centerDay);
      });
    }, { passive: true });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
