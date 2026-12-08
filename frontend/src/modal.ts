// Modal dialogs that the browser may close by itself.
//
// Chromium closes a modal <dialog> without a cancel event it lets the page
// refuse once Escape was pressed several times without other input in
// between. The page would then still consider the dialog open while nothing
// is shown. These helpers tell such a close from the page's own one and
// treat it as Escape: the dialog opens again at once, focus goes back to
// where it was, and the dialog's Escape handler decides whether it closes.
//
// Every dialog that uses them opens with `openModal`, closes with
// `closeModal`, and binds `@focusin=${noteModalFocus}` and
// `@close=${(e: Event) => modalClosed(e, escape)}`.

const ownClose = new WeakSet<HTMLDialogElement>();
const lastFocus = new WeakMap<HTMLDialogElement, HTMLElement>();

export function openModal(dialog: HTMLDialogElement | null | undefined): void {
  if (!dialog || dialog.open || !dialog.isConnected) return;
  ownClose.delete(dialog);
  if (typeof dialog.showModal !== "function") { dialog.setAttribute("open", ""); return; }
  try { dialog.showModal(); } catch { dialog.setAttribute("open", ""); }
}

export function closeModal(dialog: HTMLDialogElement | null | undefined): void {
  if (!dialog?.open) return;
  ownClose.add(dialog);
  dialog.close();
}

export function noteModalFocus(e: FocusEvent): void {
  const target = e.composedPath()[0];
  if (target instanceof HTMLElement) lastFocus.set(e.currentTarget as HTMLDialogElement, target);
}

export function modalClosed(e: Event, escape: () => void): void {
  const dialog = e.currentTarget as HTMLDialogElement;
  if (ownClose.delete(dialog) || dialog.open || !dialog.isConnected) return;
  openModal(dialog);
  const last = lastFocus.get(dialog);
  if (last?.isConnected && !last.matches(":disabled")) last.focus({ preventScroll: true });
  escape();
}
