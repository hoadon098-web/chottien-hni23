// Kho trạng thái của nhóm app-lock/ (mật khẩu mở app, mật khẩu nhân sự, tự khóa khi không dùng). Quy ước: xem src/js/README.md.
import { lsGet } from "../core/diag.js";
import { PW_RATE_LIMIT_KEY } from "../pure/app-keys.js";

/** @type {number | null} */
export let idleTimer = null;

/**
 * @param {typeof idleTimer} v
 */
export function setIdleTimer(v) { return (idleTimer = v); }

/** @type {any} */
export let cachedAuthConfig;

/**
 * @param {typeof cachedAuthConfig} v
 */
export function setCachedAuthConfig(v) { return (cachedAuthConfig = v); }

export let isUnlockingAnim = false;

/**
 * @param {typeof isUnlockingAnim} v
 */
export function setIsUnlockingAnim(v) { return (isUnlockingAnim = v); }

export let lastIdleResetTs = 0;

/**
 * @param {typeof lastIdleResetTs} v
 */
export function setLastIdleResetTs(v) { return (lastIdleResetTs = v); }

export let staffConfigUnlocked = false;

/**
 * @param {typeof staffConfigUnlocked} v
 */
export function setStaffConfigUnlocked(v) { return (staffConfigUnlocked = v); }

export let pwRateLimitBuckets = (() => {
  try {
    const o = JSON.parse(lsGet(PW_RATE_LIMIT_KEY) || "{}");
    /** @type {Record<string, { fails: number, lockUntil: number }>} */
    const out = {};
    if (o && typeof o === "object") {
      Object.keys(o).forEach(k => {
        const v = o[k];
        if (!v || typeof v !== "object") return;
        const fails = Math.max(0, Math.min(5, Number(v.fails) || 0));
        const lockUntil = Number(v.lockUntil) || 0;
        // chặn giá trị khóa bất thường (> 1 phút tới) do sửa tay localStorage
        out[k] = { fails, lockUntil: Math.min(lockUntil, Date.now() + 60000) };
      });
    }
    return out;
  } catch { return {}; }
})();

/**
 * @param {typeof pwRateLimitBuckets} v
 */
export function setPwRateLimitBuckets(v) { return (pwRateLimitBuckets = v); }
