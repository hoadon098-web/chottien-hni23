// Kho trạng thái của nhóm approvals/ (việc cần Quản lý duyệt). Quy ước: xem src/js/README.md.

export let mgrTodoDay = 0;

/**
 * @param {typeof mgrTodoDay} v
 */
export function setMgrTodoDay(v) { return (mgrTodoDay = v); }
