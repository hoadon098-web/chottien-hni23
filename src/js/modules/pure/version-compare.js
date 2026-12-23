// V24.3: so sánh số phiên bản app.

/**
 * @param {string} vStr
 */
export function parseVersionNums(vStr) {
  const m = String(vStr || "").match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 10) || 0, parseInt(m[2], 10) || 0, parseInt(m[3], 10) || 0];
}

/**
 * @param {string} a
 * @param {string} b
 */
export function compareVersionStrings(a, b) {
  const pa = parseVersionNums(a), pb = parseVersionNums(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}
