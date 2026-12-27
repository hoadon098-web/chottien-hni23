// Kho trạng thái của nhóm undo/ (hoàn tác / làm lại). Quy ước: xem src/js/README.md.

/** @type {HniUndoEntry[]} */
export let undoHistoryStack = [];

/**
 * @param {typeof undoHistoryStack} v
 */
export function setUndoHistoryStack(v) { return (undoHistoryStack = v); }

/** @type {HniUndoEntry[]} */
export let redoHistoryStack = [];

/**
 * @param {typeof redoHistoryStack} v
 */
export function setRedoHistoryStack(v) { return (redoHistoryStack = v); }

export let isUndoRedoApplying = false;

/**
 * @param {typeof isUndoRedoApplying} v
 */
export function setIsUndoRedoApplying(v) { return (isUndoRedoApplying = v); }
