// @vitest-environment happy-dom
import { render } from "lit";
import { describe, expect, it } from "vitest";
import { ENGLISH, createLocalizer } from "./localize.js";
import { columnsFor } from "./timeline-width.js";
import type { CareEvent } from "./types.js";
import { photoButton } from "./photo-button.js";
import { renderCareTimeline } from "./views/care-timeline.js";

const hex = (n: number) => n.toString(16).padStart(32, "0");
const entry = (id: number, date: string, patch: Partial<CareEvent> = {}): CareEvent => ({
  schema_version: 2, id: `e${id}`, kind: "note", provenance: "manual", task_id: null, occurred_at: `${date}T10:00:00Z`, local_date: date,
  created_at: `${date}T10:00:00Z`, updated_at: `${date}T10:00:00Z`, payload: { text: `Leaf ${id}` }, ...patch,
});
const show = (events: CareEvent[], more = false, columns = 3): HTMLElement => {
  const root = document.createElement("div");
  render(renderCareTimeline({ l: createLocalizer(ENGLISH), hass: undefined, plantId: "aloe", events, photos: {}, acquiredAt: null, title: event => event.kind, onOpen: () => undefined, level: 3, columns, more }), root);
  return root;
};
const ids = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-event]")].map(item => item.dataset.event);

describe("the care timeline on a wide screen", () => {
  it("fits three photos side by side, two on a narrower page, none on a phone", () => {
    expect([1136, 960, 959, 560, 559, 0].map(columnsFor)).toEqual([3, 3, 2, 2, 0, 0]);
  });

  it("shows one photo per entry with how many there are, and finds the entry of a hidden one", () => {
    const root = show([entry(1, "2026-12-09", { photos: [hex(1), hex(2), hex(3)] }), entry(2, "2026-12-08", { photos: [hex(4)] })]);
    const buttons = [...root.querySelectorAll<HTMLElement>(".tl-photos button")];
    expect(buttons.map(b => b.dataset.photo)).toEqual([hex(1), hex(4)]);
    expect(buttons[0]!.getAttribute("aria-label")).toMatch(/^Open photo 1 of 3: /);
    expect([...root.querySelectorAll(".tl-count")].map(c => c.textContent)).toEqual(["3"]);
    expect(photoButton(root, hex(3))).toBe(buttons[0]);
    expect(photoButton(root, hex(4))).toBe(buttons[1]);
    expect(photoButton(root, hex(9))).toBeNull();
    // One column of entries shows every photo.
    expect(show([entry(1, "2026-12-09", { photos: [hex(1), hex(2), hex(3)] })], false, 0).querySelectorAll(".tl-photos button")).toHaveLength(3);
  });

  it("heads a plant's photos with the year and each of them with its date and what was done", () => {
    const root = document.createElement("div");
    const events = [entry(1, "2026-12-09", { photos: [hex(1)] }), entry(2, "2026-03-08", { kind: "pruning", payload: {}, photos: [hex(2)] })];
    render(renderCareTimeline({ l: createLocalizer(ENGLISH), hass: undefined, plantId: "aloe", events, photos: {}, acquiredAt: null, title: event => event.kind, onOpen: () => undefined, level: 3, columns: 3, years: true }), root);
    expect([...root.querySelectorAll(".tl-month-h")].map(h => h.textContent!.trim())).toEqual(["2026"]);
    expect([...root.querySelectorAll(".tl-day-h")].map(h => h.textContent!.trim())).toEqual(["Dec 9", "Mar 8"]);
    // A note says for itself what it is.
    expect([...root.querySelectorAll(".tl-text")].map(text => text.textContent!.trim())).toEqual(["Leaf 1", "pruning"]);
  });

  it("only adds below what is shown when older entries load", () => {
    const events = Array.from({ length: 60 }, (_, i) => entry(i, new Date(Date.UTC(2026, 11, 30) - i * 4 * 86_400_000).toISOString().slice(0, 10), i % 5 === 1 || i % 7 === 3 ? { photos: [hex(i)] } : i % 3 ? {} : { kind: "pruning", payload: {} }));
    const all = ids(show(events));
    expect([...all].sort()).toEqual(events.map(e => e.id).sort());
    for (let count = 1; count <= events.length; count++) {
      const shown = ids(show(events.slice(0, count), true));
      expect(shown).toEqual(all.slice(0, shown.length));
    }
  });

  it("shows a month nothing of which can be placed yet only once it is complete", () => {
    const events = [entry(1, "2026-12-09"), entry(2, "2026-11-09")];
    expect(show(events, true).querySelectorAll(".tl-month")).toHaveLength(1);
    expect(show(events).querySelectorAll(".tl-month")).toHaveLength(2);
  });
});
