// V24.3: đổi qua lại giữa tên đăng nhập và email Firebase.
import { ALIAS_LOGIN_EMAIL_RE, LEGACY_LOGIN_DOMAIN, LOGIN_DOMAIN } from "./app-keys.js";

/** @param {string} v @param {string} [domain] */
export function normalizeLoginId(v, domain) {
  const s = String(v || "").trim();
  if (!s) return "";
  if (s.indexOf("@") >= 0) return s;
  return s.toLowerCase().replace(/[^a-z0-9._-]/g, "") + "@" + (domain || LOGIN_DOMAIN);
}

/** @param {string | null | undefined} email */
export function displayLoginName(email) {
  const e = String(email || "");
  const tempBase = aliasLoginBaseName(e); // tài khoản mã tạm: "845010.tmxbv3vqs@hni23.local" -> "845010"
  if (tempBase) return tempBase;
  const lo = e.toLowerCase();
  for (const d of [LOGIN_DOMAIN, LEGACY_LOGIN_DOMAIN]) {
    if (lo.endsWith("@" + d)) return e.slice(0, -(d.length + 1));
  }
  return e;
}

/** @param {string} v */
export function cleanUsername(v) { return String(v || "").trim().toLowerCase(); }

/** @param {string} u */
export function loginAliasKey(u) { return cleanUsername(u).replace(/[^a-z0-9._-]/g, "").replace(/\./g, ","); }

/** @param {string | null | undefined} email */
export function aliasLoginBaseName(email) {
  const m = ALIAS_LOGIN_EMAIL_RE.exec(String(email || "").trim().toLowerCase());
  return m ? m[1] : "";
}
