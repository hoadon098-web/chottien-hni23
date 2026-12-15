// Cầu nối tới công cụ tờ rơi (src/toroi/host.js — script riêng nạp sau khối module).
// V18.4: host.js gọi HNI.registerToroi({...}) một lần; module trong app gọi toroiApi()?.close() ... thay cho
// window.closeToRoiTool / window.cleanToRoiPresets ... trước đây.

/**
 * @typedef {object} ToroiApi
 * @property {() => Promise<void>} open
 * @property {() => void} close
 * @property {(p: unknown) => object | null} cleanPresets
 * @property {() => object | null} getPresetsLocal
 * @property {(type: string, data: unknown) => void} post
 * @property {(raw: unknown) => string} unwrapB64
 * @property {() => Promise<string>} fetchOrLoadB64
 */

/** @type {ToroiApi | null} */
let api = null;

/** @param {ToroiApi} a */
export function registerToroi(a) { api = a && typeof a === "object" ? Object.freeze({ ...a }) : null; }

/** @returns {ToroiApi | null} */
export function toroiApi() { return api; }
