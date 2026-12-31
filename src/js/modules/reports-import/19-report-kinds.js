// @chunk reports
// V29.3: danh sách loại báo cáo chia số theo nhân viên. Luồng nạp chung (đối soát, hoàn tác, ghi ngày, báo cáo chung) chỉ gọi qua đây;
// việc riêng của từng loại nằm trong 19-kind-<loại>.js. Luật O trong architecture.mjs chặn rẽ nhánh theo loại ở luồng chung.
// CK DV có luồng riêng (commitCkDvBankReport) vì ghi danh sách khoản, không ghi số theo nhân viên.
import { clampImportMoneyInt } from "../pure/report-text.js";
import { bccsKind } from "./19-kind-bccs.js";
import { cardKind } from "./19-kind-card.js";
import { erpKind } from "./19-kind-erp.js";

/** @type {Record<string, HniReportKind>} */
const REPORT_KINDS = { erp: erpKind, card: cardKind, bccs: bccsKind };

/** @param {string} type @returns {HniReportKind | null} */
export const findReportKind = (type) => (Object.hasOwn(REPORT_KINDS, type) ? REPORT_KINDS[type] : null);

/** @param {string} type @returns {HniReportKind} */
export function reportKind(type) {
  const kind = findReportKind(type);
  if (!kind) throw new Error(`Loại báo cáo không hỗ trợ: ${type}`);
  return kind;
}

/** Bản sao tổng từng NV của file, đủ mọi dòng của loại báo cáo. @param {HniReportKind} kind @param {Record<string, number[]>} knownSums @returns {Record<string, number[]>} */
export const copyKindSums = (kind, knownSums) => Object.fromEntries(kind.keys.map(k => [k, Array.from({ length: 9 }, (_, s) => clampImportMoneyInt(knownSums[k]?.[s]))]));

/** Cộng số của một người mới vào cột được gán. @param {HniReportKind} kind @param {Record<string, number[]>} sums @param {number} slot @param {Record<string, number>} values */
export function addKindValues(kind, sums, slot, values) {
  kind.keys.forEach(k => { sums[k][slot] = clampImportMoneyInt(sums[k][slot] + (values[k] || 0)); });
}

/** Các dòng của bảng được so với file. @param {HniReportKind} kind @param {boolean} hasBankInFile */
export const comparedKeys = (kind, hasBankInFile) => (kind.keysInFile ? kind.keysInFile(hasBankInFile) : kind.keys);
