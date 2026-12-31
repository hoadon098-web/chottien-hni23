// @chunk reports
// Nạp báo cáo (tách từ 06-import-commit.js, V18.4): cộng NV phát sinh vào cột được gán. Phần ghi từng loại báo cáo: 19-kind-<loại>.js.
import { dedupeCsvTokens } from "../pure/data-sanitize.js";
import { buildStaffErpHashes } from "../pure/erp-hash.js";
import { isConfiguredSlot, normalizeStr } from "../pure/report-text.js";
import { addKindValues, reportKind } from "./19-report-kinds.js";

// Cộng số của các NV lạ mà Quản lý đã chọn gán vào cột (chỉ cột được phép ghi); tùy chọn lưu tên vào cấu hình
// hoặc đổi tên tạm trong ngày.
/** @param {HniExtraSumsCtx} xctx */
export function applySelectedExtraStaffToSums(xctx) {
  (xctx.selectedExtras || []).forEach((item) => {
    const slot = item.targetSlot;
    if (slot < 0 || slot > 8 || !xctx.shouldUpdateSlot(slot)) return;
    addKindValues(reportKind(xctx.type), xctx.finalSums, slot, item.values);
    xctx.totalImportedRows += item.rowCount || 1;

    const chosenName = String(item.customShortName || item.shortName || "").trim();
    if (xctx.canSaveConfig) {
      if (item.bccs) {
        if (!xctx.m.staff[slot].bccs) xctx.m.staff[slot].bccs = item.bccs;
        else if (!normalizeStr(xctx.m.staff[slot].bccs).includes(normalizeStr(item.bccs))) {
          xctx.m.staff[slot].bccs = dedupeCsvTokens(`${xctx.m.staff[slot].bccs}, ${item.bccs}`);
        }
      }
      if (item.erpCode) {
        const otherErpSet = new Set();
        for (let oi = 0; oi < 9; oi++) {
          if (oi === slot) continue;
          String(xctx.m.staff[oi]?.erpCode || "").split(/[,\s;/|]+/).forEach(c => { const cn = normalizeStr(c); if (cn) otherErpSet.add(cn); });
        }
        const safeCodes = String(item.erpCode).split(/[,\s;/|]+/).filter(c => { const cn = normalizeStr(c); return cn && !otherErpSet.has(cn); });
        if (safeCodes.length) {
          xctx.m.staff[slot].erpCode = dedupeCsvTokens([xctx.m.staff[slot].erpCode, ...safeCodes].filter(Boolean).join(", "));
          xctx.m.staff[slot].erpHashes = buildStaffErpHashes(xctx.m.staff[slot].erpCode, xctx.m.staff[slot].erpHashes);
        }
      }
      if (item.fullName && !String(xctx.m.staff[slot].fullName || "").trim()) {
        xctx.m.staff[slot].fullName = String(item.fullName).trim();
      }
      if ((/^nv[1-9]$/i.test(normalizeStr(xctx.m.staff[slot].name)) || !isConfiguredSlot(xctx.m.staff[slot])) && chosenName) {
        xctx.m.staff[slot].name = chosenName;
      }
      delete xctx.d.dayStaffOverrides[String(slot)];
    } else if (xctx.applyDayTempName && (slot >= 6 || !isConfiguredSlot(xctx.m.staff[slot])) && chosenName) {
      const prevOv = xctx.d.dayStaffOverrides[String(slot)] || {};
      const nextErp = dedupeCsvTokens([prevOv.erpCode, item.erpCode].filter(Boolean).join(", "));
      const nextBccs = dedupeCsvTokens([prevOv.bccs, item.bccs].filter(Boolean).join(", "));
      xctx.d.dayStaffOverrides[String(slot)] = {
        name: chosenName,
        fullName: String(item.fullName || prevOv.fullName || "").trim(),
        erpCode: nextErp,
        erpHashes: buildStaffErpHashes(nextErp, prevOv.erpHashes),
        bccs: nextBccs
      };
      xctx.replacedTempLog.push(`${xctx.m.staff[slot]?.name || (slot >= 6 ? ("NV" + (slot - 5)) : ("NV" + (slot + 1)))}→${chosenName}`);
    }
  });
}
