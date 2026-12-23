// Nới kiểu DOM cho code JS thuần (V18.4). document.getElementById trả HTMLElement, e.target là EventTarget, còn code
// đọc .value / .checked / .dataset ... thẳng (đã đúng lúc chạy vì phần tử thật là input/select/button). Khai báo ở đây
// để bước kiểm tra kiểu tập trung vào lỗi logic (sai tên hàm, sai số tham số, gọi hàm không tồn tại...) thay vì ép kiểu
// từng chỗ. Không thêm tên mới vào đây nếu không phải thuộc tính thật của input / select / textarea / button / dialog.

interface FormLikeProps {
  value: any;
  checked: any;
  disabled: any;
  readOnly: any;
  type: any;
  placeholder: any;
  min: any;
  max: any;
  options: any;
  open: any;
  files: any;
  selectionStart: any;
  selectionEnd: any;
  select(): void;
  setSelectionRange(start: number | null, end: number | null, direction?: string): void;
}

interface Element extends FormLikeProps {
  style: CSSStyleDeclaration;
  dataset: DOMStringMap;
  title: string;
  offsetWidth: number;
  offsetLeft: number;
  onclick: any;
  focus(options?: FocusOptions): void;
  blur(): void;
  click(): void;
  select(): void;
  setSelectionRange(start: number | null, end: number | null, direction?: string): void;
  /** Hàm dọn dẹp khi đóng hộp (modal tự tạo). */
  _onClose?: (() => void) | null;
}

interface HTMLElement extends FormLikeProps {
  /** Đánh dấu phần tử đã gắn sự kiện (tránh gắn 2 lần) — modules/render-views, print-export-storage. */
  __hniBound?: boolean;
  /** Đã xét cỡ chữ tối thiểu (09-ui-polish.js). */
  __hniMf?: number;
  /** Đã gắn chạm-ngoài-để-đóng. */
  __hniTapClose?: boolean;
}

interface EventTarget {
  value?: any;
  checked?: any;
  disabled?: any;
  readOnly?: any;
  type?: any;
  placeholder?: any;
  min?: any;
  id?: string;
  tagName?: string;
  nodeType?: number;
  dataset?: DOMStringMap;
  classList?: DOMTokenList;
  selectionStart?: any;
  selectionEnd?: any;
  closest?(selectors: string): Element | null;
  hasAttribute?(name: string): boolean;
  select?(): void;
  setSelectionRange?(start: number | null, end: number | null, direction?: string): void;
}
