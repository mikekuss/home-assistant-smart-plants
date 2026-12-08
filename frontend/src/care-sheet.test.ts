import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { html, render } from "lit";
import { SpCareSheet } from "./components/sp-care-sheet.js";
import type { SheetCloseDetail } from "./components/sp-care-sheet.js";
import { settle } from "./test-helpers.js";

// The overlay frame on its own: the focus trap, closing from the backdrop,
// a dialog the browser closed by itself, and its window listeners.

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

async function mount(disabled = false) {
  const host = document.createElement("div"); document.body.append(host);
  render(html`<sp-care-sheet label="Log care">
    <h2 slot="heading" tabindex="-1">Log care</h2>
    <fieldset ?disabled=${disabled}><input class="when"><input class="note"></fieldset>
    <div slot="footer"><button type="button" class="save">Save</button></div>
  </sp-care-sheet>`, host);
  const sheet = host.querySelector("sp-care-sheet")!;
  await settle(sheet);
  const requests: SheetCloseDetail["via"][] = [];
  sheet.addEventListener("sheet-close-request", e => requests.push(e.detail.via));
  return { sheet, dialog: sheet.dialog!, requests };
}
// Tab pressed on `from`, as the dialog sees it; false when the sheet moved
// focus itself. (The test DOM does not pass events from slotted elements on
// to the dialog.)
const tab = (from: HTMLElement, shift = false) => {
  const sheet = from.closest("sp-care-sheet") ?? (from.getRootNode() as ShadowRoot).host;
  const event = new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, cancelable: true });
  Object.defineProperty(event, "composedPath", { value: () => [from] });
  (sheet as unknown as { _keydown(e: KeyboardEvent): void })._keydown(event);
  return !event.defaultPrevented;
};

describe("the care sheet", () => {
  it("opens as a modal dialog", async () => {
    const { sheet, dialog } = await mount();
    expect(sheet).toBeInstanceOf(SpCareSheet);
    expect(dialog.open).toBe(true);
  });

  it("keeps Tab inside and skips the fields of a disabled fieldset", async () => {
    // The test DOM lays nothing out; every element counts as shown.
    vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
    const { sheet } = await mount(true);
    const close = sheet.shadowRoot!.querySelector<HTMLButtonElement>("button.close")!;
    const save = sheet.querySelector<HTMLButtonElement>(".save")!;
    const toClose = vi.spyOn(close, "focus"); const toSave = vi.spyOn(save, "focus");
    // Tab from the last stop goes to the first, Shift+Tab from the first to
    // the last.
    expect(tab(save)).toBe(false);
    expect(toClose).toHaveBeenCalledTimes(1);
    expect(tab(close, true)).toBe(false);
    expect(toSave).toHaveBeenCalledTimes(1);
    // A field of the disabled fieldset is never a stop: from the close
    // button, Tab goes on to Save.
    expect(tab(close)).toBe(true);
    const note = sheet.querySelector<HTMLInputElement>(".note")!;
    const toNote = vi.spyOn(note, "focus");
    expect(tab(save)).toBe(false); expect(tab(close, true)).toBe(false);
    expect(toNote).not.toHaveBeenCalled();
  });

  it("closes from the backdrop only when the press began there", async () => {
    const { sheet, dialog, requests } = await mount();
    // A text selection dragged from a field ends on the backdrop.
    sheet.querySelector(".note")!.dispatchEvent(new Event("pointerdown", { bubbles: true, composed: true }));
    dialog.click();
    expect(requests).toEqual([]);
    dialog.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    dialog.click();
    expect(requests).toEqual(["backdrop"]);
  });

  it("opens again when the browser closed it, gives focus back and asks to close", async () => {
    const { sheet, dialog, requests } = await mount();
    const note = sheet.querySelector<HTMLInputElement>(".note")!;
    note.focus(); note.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    dialog.close();
    await settle(sheet);
    expect(dialog.open).toBe(true);
    expect(requests).toEqual(["escape"]);
    expect(document.activeElement).toBe(note);
  });

  it("removes its window listeners when it leaves the page", async () => {
    const viewport = Object.assign(new EventTarget(), { height: 600, offsetTop: 0 }) as unknown as VisualViewport;
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
    onTestFinished(() => { delete (window as { visualViewport?: VisualViewport }).visualViewport; });
    const add = vi.spyOn(viewport, "addEventListener");
    const remove = vi.spyOn(viewport, "removeEventListener");
    const { sheet } = await mount();
    expect(add.mock.calls.map(call => call[0]).sort()).toEqual(["resize", "scroll"]);
    sheet.remove();
    expect(remove.mock.calls.map(call => call[0]).sort()).toEqual(["resize", "scroll"]);
    expect(remove.mock.calls.map(call => call[1])).toEqual(add.mock.calls.map(call => call[1]));
  });
});
