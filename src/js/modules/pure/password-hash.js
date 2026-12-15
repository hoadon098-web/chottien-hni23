// Băm SHA-256 thuần JS và băm mật khẩu kéo giãn (chạy cả trên file:// không cần crypto.subtle). Module thuần.

// Bảng hằng số SHA-256 (tính một lần ở lần gọi đầu, dùng lại về sau).
/** @type {{ h: number[], k: number[] }} */
const SHA256_TABLES = { h: [], k: [] };

// Pure-JS SHA-256 (chạy ổn định trên file:// không cần HTTPS/crypto.subtle)
/** @param {string} ascii @returns {string} */
export function sha256Hex(ascii) {
  /** @param {number} value @param {number} amount */
  function rightRotate(value, amount) { return (value >>> amount) | (value << (32 - amount)); }
  const maxWord = Math.pow(2, 32);
  let result = "";
  /** @type {number[]} */
  const words = [];
  const utf8 = unescape(encodeURIComponent(ascii));
  const asciiBitLength = utf8.length * 8;

  const hash = SHA256_TABLES.h;
  const k = SHA256_TABLES.k;
  let primeCounter = k.length;
  /** @type {Record<number, number>} */
  const isComposite = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  const padded = utf8 + "\x80";
  let msg = padded;
  while (msg.length % 64 - 56) msg += "\x00";
  for (let i = 0; i < msg.length; i++) {
    const j = msg.charCodeAt(i);
    words[i >> 2] |= j << ((3 - i) % 4) * 8;
  }
  words[words.length] = ((asciiBitLength / maxWord) | 0);
  words[words.length] = (asciiBitLength | 0);

  const h = hash.slice(0, 8);
  for (let j = 0; j < words.length;) {
    const w = words.slice(j, j += 16);
    const oldH = h.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15], w2 = w[i - 2];
      const a = h[0], e = h[4];
      const temp1 = h[7]
        + (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25))
        + ((e & h[5]) ^ ((~e) & h[6]))
        + k[i]
        + (w[i] = (i < 16) ? w[i] : (
            w[i - 16]
            + (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3))
            + w[i - 7]
            + (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))
          ) | 0
        );
      const temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22))
        + ((a & h[1]) ^ (a & h[2]) ^ (h[1] & h[2]));
      h.unshift((temp1 + temp2) | 0);
      h[4] = (h[4] + temp1) | 0;
      h.pop();
    }
    for (let i = 0; i < 8; i++) h[i] = (h[i] + oldH[i]) | 0;
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (h[i] >> (j * 8)) & 255;
      result += ((b < 16) ? "0" : "") + b.toString(16);
    }
  }
  return result;
}

// So sánh chuỗi thời gian hằng (chống timing attack)
/** @param {unknown} a @param {unknown} b @returns {boolean} */
export function timingSafeEqual(a, b) {
  const sa = String(a || "");
  const sb = String(b || "");
  if (sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

// Băm kéo giãn khóa 2.000 vòng SHA-256 — vẫn tương thích 100% kiểm tra hash V1 cũ!
/** @param {string} domain @param {string} pw @param {string} salt @returns {string} */
export function deriveStretchedHashV2(domain, pw, salt) {
  let acc = sha256Hex(`${domain}::v2::${salt}::${pw}`);
  for (let r = 0; r < 2000; r++) {
    acc = sha256Hex(`${acc}:${r}:${salt}`);
  }
  return "v2:" + acc;
}

// băm V3 — 30.000 vòng (V2 chỉ 2.000 vòng). Mật khẩu cũ (V1/V2) vẫn dùng được và tự nâng lên V3 khi nhập đúng.
export const PW_HASH_V3_ROUNDS = 30000;

/** @param {string} domain @param {string} pw @param {string} salt @returns {string} */
export function deriveStretchedHashV3(domain, pw, salt) {
  let acc = sha256Hex(`${domain}::v3::${salt}::${pw}`);
  for (let r = 0; r < PW_HASH_V3_ROUNDS; r++) {
    acc = sha256Hex(`${acc}:${r}:${salt}`);
  }
  return "v3:" + acc;
}

/** Băm mật khẩu bản mới nhất (V3). @param {string} pw @param {string} salt @returns {string} */
export function hashPassword(pw, salt) {
  return deriveStretchedHashV3("HNI23_SALT", pw, salt);
}
