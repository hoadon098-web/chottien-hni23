// V24.4: nhập sai mật khẩu nhiều lần thì bắt chờ (lưu trên máy này).
import { lsRemove, lsSetStrict, swallow } from "./diag.js";
import { PW_RATE_LIMIT_KEY } from "../pure/app-keys.js";
import { pwRateLimitBuckets } from "../state/app-lock.js";

export function persistPwRateLimit() {
  try {
    const keys = Object.keys(pwRateLimitBuckets);
    if (!keys.length) lsRemove(PW_RATE_LIMIT_KEY);
    else lsSetStrict(PW_RATE_LIMIT_KEY, JSON.stringify(pwRateLimitBuckets));
  } catch (e) { swallow(e, "05-file-password:39"); }
}

/** @param {string} bucket */
export function checkPwRateLimit(bucket) {
  const st = pwRateLimitBuckets[bucket];
  if (!st) return 0;
  const rem = st.lockUntil - Date.now();
  return rem > 0 ? Math.ceil(rem / 1000) : 0;
}

/** @param {string} bucket */
export function recordPwFail(bucket) {
  if (!pwRateLimitBuckets[bucket]) pwRateLimitBuckets[bucket] = { fails: 0, lockUntil: 0 };
  const st = pwRateLimitBuckets[bucket];
  st.fails++;
  if (st.fails >= 5) {
    st.lockUntil = Date.now() + 30000;
    st.fails = 0;
    persistPwRateLimit();
    return { locked: true, secLeft: 30, failsLeft: 0 };
  }
  persistPwRateLimit();
  return { locked: false, secLeft: 0, failsLeft: 5 - st.fails };
}

/** @param {string} bucket */
export function resetPwFail(bucket) {
  delete pwRateLimitBuckets[bucket];
  persistPwRateLimit();
}
