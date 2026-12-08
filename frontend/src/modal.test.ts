import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeModal, modalClosed, noteModalFocus, openModal } from "./modal.js";
import { browserClose } from "./test-helpers.js";

// The helpers that treat a dialog the browser closed by itself as Escape.
function mount(escape: () => void = () => undefined) {
  const dialog = document.createElement("dialog");
  const first = document.createElement("button"); const second = document.createElement("button");
  dialog.append(first, second);
  dialog.addEventListener("focusin", noteModalFocus);
  dialog.addEventListener("close", e => modalClosed(e, escape));
  document.body.append(dialog);
  return { dialog, first, second };
}

beforeEach(() => {
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) { this.open = true; });
  vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new Event("close")); });
});
afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

describe("modal dialogs the browser closes", () => {
  it("opens again, gives focus back to where it was and asks to close as Escape", () => {
    const escape = vi.fn();
    const { dialog, second } = mount(escape);
    openModal(dialog);
    second.focus();
    browserClose(dialog);
    expect(dialog.open).toBe(true);
    expect(document.activeElement).toBe(second);
    expect(escape).toHaveBeenCalledTimes(1);
  });

  it("closes for good when the Escape handler closes it", () => {
    const { dialog } = mount(() => closeModal(dialog));
    openModal(dialog);
    browserClose(dialog);
    expect(dialog.open).toBe(false);
  });

  it("leaves the page's own close alone", () => {
    const escape = vi.fn();
    const { dialog } = mount(escape);
    openModal(dialog);
    closeModal(dialog);
    expect(dialog.open).toBe(false);
    expect(escape).not.toHaveBeenCalled();
    // Opened again, a later close by the browser counts again.
    openModal(dialog);
    browserClose(dialog);
    expect(dialog.open).toBe(true);
    expect(escape).toHaveBeenCalledTimes(1);
  });

  it("ignores a dialog that already left the page", () => {
    const escape = vi.fn();
    const { dialog } = mount(escape);
    openModal(dialog);
    dialog.remove();
    dialog.open = false; dialog.dispatchEvent(new Event("close"));
    expect(escape).not.toHaveBeenCalled();
    expect(dialog.open).toBe(false);
  });

  it("gives focus to the heading when the last focused button turned disabled", () => {
    const { dialog, second } = mount();
    const heading = document.createElement("h2"); heading.tabIndex = -1; dialog.prepend(heading);
    openModal(dialog);
    second.focus(); second.disabled = true;
    const focus = vi.spyOn(second, "focus");
    browserClose(dialog);
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(heading);
  });
});
