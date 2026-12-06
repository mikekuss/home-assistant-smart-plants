import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SmartPlantsPanel } from "./panel.js";
import { SpPhotoCrop } from "./components/sp-photo-crop.js";
import type { CropApplyDetail } from "./components/sp-photo-crop.js";
import { cropPreview, prepareImage } from "./image.js";
import type { PrepareOptions, WorkingCopy } from "./image.js";
import { capabilities, click, deferred, harness, sample, settle } from "./test-helpers.js";
import type { CareEvent, PlantRecord } from "./types.js";

// The browser's image decoder is missing from the test DOM: preparing a
// photo hands over a working copy and returns the file, or a stand-in for
// the cropped photo.
vi.mock("./image.js", async original => ({ ...await original<typeof import("./image.js")>(), prepareImage: vi.fn(), cropPreview: vi.fn() }));

const LIMITS = { per_entry: 4, per_plant: 100, total: 2000 };
const EVENT_ID = "e6e6553a-f34c-4d88-864c-c94a74f97dfa";
const webp = (name = "leaf.webp") => new File([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80])], name, { type: "image/webp" });
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };

// Every working copy handed over, so a test can see it released.
let copies: WorkingCopy[] = [];
const workingCopy = (): WorkingCopy => {
  const copy: WorkingCopy = { image: document.createElement("canvas"), width: 1600, height: 1200, original: { width: 3200, height: 2400 }, release: vi.fn() };
  copies.push(copy); return copy;
};
const prepared = async (file: File, _l?: unknown, options: PrepareOptions = {}) => {
  options.onWorkingCopy?.(workingCopy());
  return options.crop ? new File([new Uint8Array(4)], `cropped-${file.name}`, { type: "image/webp" }) : file;
};

class FakeXhr {
  static sent: FakeXhr[] = [];
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null, onload: null };
  onload: (() => void) | null = null; onerror: (() => void) | null = null;
  status = 0; responseText = ""; url = ""; body: unknown = null;
  open(_method: string, url: string): void { this.url = url; }
  setRequestHeader(): void {}
  send(body: unknown): void { this.body = body; FakeXhr.sent.push(this); }
  abort(): void {}
}

function backend() {
  const plant: PlantRecord = { ...structuredClone(sample), care_events: [] };
  const h = harness([plant], msg => {
    switch (msg.type) {
      case "smart_plants/panel/info": return { ...capabilities, care_photo_limits: LIMITS };
      case "smart_plants/care/list": return { revision: plant.revision, events: structuredClone(plant.care_events), summary: { watering_count: 0, last_watered_at: null, last_watered_local_date: null }, care_photos: {} };
      case "smart_plants/care/add": {
        const event: CareEvent = { schema_version: 2, id: EVENT_ID, kind: msg.kind as CareEvent["kind"], provenance: "manual", task_id: null, occurred_at: msg.occurred_at as string,
          local_date: String(msg.occurred_at).slice(0, 10), created_at: "2026-11-12T09:00:00Z", updated_at: "2026-11-12T09:00:00Z", payload: msg.payload as CareEvent["payload"] };
        plant.care_events = [event]; plant.revision++;
        return { plant: structuredClone(plant), event, summary: { watering_count: 1, last_watered_at: event.occurred_at, last_watered_local_date: event.local_date }, care_photos: {} };
      }
      default: return undefined;
    }
  });
  return h;
}

// A screen without hover (a phone), or one with a mouse.
function pointer(touch: boolean) {
  vi.spyOn(window, "matchMedia").mockImplementation(query => ({
    matches: touch && query === "(hover: none)", media: query, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false,
  }) as MediaQueryList);
}

const root = (panel: SmartPlantsPanel) => panel.shadowRoot!;
const review = (panel: SmartPlantsPanel) => root(panel).querySelector("sp-photo-review");
const reviewRoot = (panel: SmartPlantsPanel) => review(panel)!.shadowRoot!;
const editor = (panel: SmartPlantsPanel) => root(panel).querySelector("sp-photo-crop");
const labels = (panel: SmartPlantsPanel) => [...root(panel).querySelectorAll("#care-form .photo-previews [role=img]")].map(item => item.getAttribute("aria-label"));
const status = (panel: SmartPlantsPanel) => root(panel).querySelector("#care-form .photo-status")?.textContent?.trim() ?? "";
const record = (panel: SmartPlantsPanel) => [...root(panel).querySelectorAll<HTMLButtonElement>("#care-form .actions button")].find(b => b.textContent?.trim() === "Record care")!;
async function open(): Promise<SmartPlantsPanel> {
  const panel = new SmartPlantsPanel(); panel.hass = backend().hass; document.body.append(panel); await settle(panel);
  await click(panel, "Aloe"); await click(panel, "Care"); await click(panel, "Log care");
  return panel;
}
async function pick(panel: SmartPlantsPanel, files: File[]) {
  const input = root(panel).querySelector<HTMLInputElement>("#care-form .photo-add input[type=file]")!;
  Object.defineProperty(input, "files", { configurable: true, value: files });
  input.dispatchEvent(new Event("change")); await flush(); await settle(panel);
}
async function press(panel: SmartPlantsPanel, element: HTMLElement | null | undefined) {
  expect(element).toBeTruthy();
  element!.click(); await flush(); await settle(panel);
}
// Crops the photo in the open editor to a square and applies it.
async function square(panel: SmartPlantsPanel) {
  const crop = editor(panel)!; await settle(crop);
  const chips = crop.shadowRoot!;
  chips.querySelector<HTMLButtonElement>("button[aria-label='Square, 1:1']")!.click(); await settle(crop);
  await press(panel, chips.querySelector<HTMLButtonElement>(".apply"));
}

beforeEach(() => {
  copies = [];
  vi.mocked(prepareImage).mockReset().mockImplementation(prepared);
  vi.mocked(cropPreview).mockReset().mockImplementation(async () => new Blob([new Uint8Array(2)], { type: "image/webp" }));
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
  FakeXhr.sent = []; vi.stubGlobal("XMLHttpRequest", FakeXhr);
});
afterEach(async () => {
  document.body.replaceChildren(); await flush();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("picked photos on a touch screen", () => {
  it("open in a review before they join the form, and Close discards them", async () => {
    pointer(true);
    const panel = await open();
    await pick(panel, [webp("a.webp"), webp("b.webp")]);
    expect(review(panel)).not.toBeNull();
    await settle(review(panel)!);
    const shadow = reviewRoot(panel);
    expect(shadow.querySelectorAll(".slide img")).toHaveLength(2);
    expect(shadow.querySelector(".slide img")!.getAttribute("alt")).toBe("Photo 1 of 2");
    expect(shadow.querySelector(".done")!.textContent).toBe("Add");
    expect(shadow.querySelector(".close")!.getAttribute("aria-label")).toBe("Discard photos");
    expect(shadow.querySelector(".crop")!.getAttribute("aria-label")).toBe("Crop photo 1");
    expect(shadow.querySelectorAll(".thumbs button")).toHaveLength(2);
    // Nothing is in the form yet.
    expect(root(panel).querySelector("#care-form .photo-previews")).toBeNull();
    expect(vi.mocked(prepareImage)).toHaveBeenCalledTimes(2);
    await press(panel, shadow.querySelector<HTMLButtonElement>(".close"));
    expect(review(panel)).toBeNull();
    expect(root(panel).querySelector("#care-form .photo-previews")).toBeNull();
    expect(status(panel)).toBe("");
    // Both working copies are let go.
    expect(copies.map(copy => vi.mocked(copy.release).mock.calls.length)).toEqual([1, 1]);
  });

  it("join the form with Add; a tap on a photo not uploaded yet opens it again, and Close keeps it", async () => {
    pointer(true);
    const panel = await open();
    await pick(panel, [webp()]);
    await settle(review(panel)!);
    expect(reviewRoot(panel).querySelector(".close")!.getAttribute("aria-label")).toBe("Discard photo");
    await press(panel, reviewRoot(panel).querySelector<HTMLButtonElement>(".done"));
    expect(review(panel)).toBeNull();
    expect(labels(panel)).toEqual(["Photo 1, not uploaded yet"]);
    // No crop button on a touch screen; the whole photo opens it.
    expect(root(panel).querySelector("#care-form .photo-previews button.crop")).toBeNull();
    const tile = root(panel).querySelector<HTMLButtonElement>("#care-form .photo-previews button.open")!;
    expect(tile.getAttribute("aria-label")).toBe("Open photo 1 to crop it");
    await press(panel, tile);
    await settle(review(panel)!);
    expect(reviewRoot(panel).querySelector(".done")!.textContent).toBe("Done");
    expect(reviewRoot(panel).querySelector(".close")!.getAttribute("aria-label")).toBe("Close");
    await press(panel, reviewRoot(panel).querySelector<HTMLButtonElement>(".close"));
    expect(review(panel)).toBeNull();
    expect(labels(panel)).toEqual(["Photo 1, not uploaded yet"]);
    expect(root(panel).activeElement).toBe(root(panel).querySelector("#care-form .photo-previews button.open"));
    expect(vi.mocked(copies[0]!.release)).not.toHaveBeenCalled();
  });

  it("crop one photo in the review from its original, and the cropped photo is what uploads", async () => {
    pointer(true);
    const panel = await open();
    const original = webp();
    await pick(panel, [original]);
    await settle(review(panel)!);
    await press(panel, reviewRoot(panel).querySelector<HTMLButtonElement>(".crop"));
    expect(editor(panel)).not.toBeNull();
    await settle(editor(panel)!);
    expect(editor(panel)!.shadowRoot!.querySelector(".hint")!.textContent).toContain("pinch to zoom");
    await square(panel);
    expect(editor(panel)).toBeNull();
    expect(vi.mocked(prepareImage)).toHaveBeenLastCalledWith(original, expect.anything(), expect.objectContaining({ crop: { rotation: 0, aspect: "1:1", x: 0.125, y: 0, width: 0.75, height: 1 } }));
    await settle(review(panel)!);
    const shadow = reviewRoot(panel);
    expect(shadow.querySelector(".slide img")!.getAttribute("alt")).toBe("Photo 1 of 1, cropped");
    expect(shadow.querySelector(".crop")!.getAttribute("aria-label")).toBe("Change crop of photo 1");
    expect(shadow.querySelector("[aria-live]")!.textContent).toBe("Photo 1 cropped");
    expect(shadow.querySelector(".slide img")!.getAttribute("src")).toMatch(/^blob:/);
    // Back in the review, the crop button has focus again.
    expect(shadow.activeElement).toBe(shadow.querySelector(".crop"));
    await press(panel, shadow.querySelector<HTMLButtonElement>(".done"));
    expect(labels(panel)).toEqual(["Photo 1, cropped, not uploaded yet"]);
    record(panel).click(); await flush(); await settle(panel);
    expect(FakeXhr.sent).toHaveLength(1);
    expect((FakeXhr.sent[0]!.body as File).name).toBe("cropped-leaf.webp");
    // Once the upload starts, the original and its working copy are let go, and no crop is offered.
    expect(vi.mocked(copies[0]!.release)).toHaveBeenCalled();
    expect(root(panel).querySelector("#care-form .photo-previews button.open")).toBeNull();
  });

  it("leave the review when they can't be used, and say why", async () => {
    pointer(true);
    vi.mocked(prepareImage).mockImplementationOnce(async () => { throw new Error("This file could not be decoded as an image."); });
    const panel = await open();
    await pick(panel, [webp("broken.webp"), webp("leaf.webp")]);
    await settle(review(panel)!);
    const shadow = reviewRoot(panel);
    expect(shadow.querySelectorAll(".slide img")).toHaveLength(1);
    expect(shadow.querySelector("[role=alert]")!.textContent).toBe("“broken.webp” can't be used: This file could not be decoded as an image.");
    await press(panel, shadow.querySelector<HTMLButtonElement>(".done"));
    expect(labels(panel)).toEqual(["Photo 1, not uploaded yet"]);
    expect(root(panel).querySelector("#care-form [role=alert]")!.textContent).toContain("broken.webp");
    // Only as many photos as still fit open in the review; the rest are named at once.
    await pick(panel, [webp(), webp(), webp(), webp()]);
    await settle(review(panel)!);
    expect(reviewRoot(panel).querySelectorAll(".slide img")).toHaveLength(3);
    expect(root(panel).querySelector("#care-form [role=alert]")!.textContent).toBe("Only 4 photos fit on one entry. 1 photo was not added.");
  });

  it("show a seedling for a photo added before it is ready, and Record care waits for it", async () => {
    pointer(true);
    const slow = deferred<File>();
    vi.mocked(prepareImage).mockImplementationOnce(() => slow.promise);
    const panel = await open();
    await pick(panel, [webp()]);
    await press(panel, reviewRoot(panel).querySelector<HTMLButtonElement>(".done"));
    expect(labels(panel)).toEqual(["Photo 1, preparing"]);
    expect(status(panel)).toBe("Preparing 1 photo…");
    expect(record(panel).disabled).toBe(true);
    slow.resolve(webp()); await flush(); await settle(panel);
    expect(labels(panel)).toEqual(["Photo 1, not uploaded yet"]);
    expect(record(panel).disabled).toBe(false);
  });
});

describe("picked photos with a mouse", () => {
  it("land in the form with a crop button; a crop prepares the photo again from the original, and Record care waits", async () => {
    pointer(false);
    const panel = await open();
    const original = webp();
    await pick(panel, [original]);
    expect(review(panel)).toBeNull();
    expect(labels(panel)).toEqual(["Photo 1, not uploaded yet"]);
    expect(root(panel).querySelector("#care-form .photo-previews button.open")).toBeNull();
    const crop = root(panel).querySelector<HTMLButtonElement>("#care-form .photo-previews button.crop")!;
    expect(crop.getAttribute("aria-label")).toBe("Crop photo 1");
    await press(panel, crop);
    await settle(editor(panel)!);
    expect(editor(panel)!.shadowRoot!.querySelector(".hint")!.textContent).toContain("mouse wheel");
    const again = deferred<File>();
    vi.mocked(prepareImage).mockImplementationOnce(() => again.promise);
    await square(panel);
    expect(vi.mocked(prepareImage)).toHaveBeenLastCalledWith(original, expect.anything(), expect.objectContaining({ crop: expect.objectContaining({ aspect: "1:1" }) }));
    expect(root(panel).querySelector("#care-form .photo-previews li.reprep svg.sprout")).not.toBeNull();
    expect(labels(panel)).toEqual(["Photo 1, preparing"]);
    expect(status(panel)).toContain("Preparing 1 photo…");
    expect(record(panel).disabled).toBe(true);
    // The quick picture of the crop shows meanwhile.
    expect(vi.mocked(cropPreview)).toHaveBeenCalledOnce();
    again.resolve(new File([new Uint8Array(4)], "square.webp", { type: "image/webp" })); await flush(); await settle(panel);
    expect(labels(panel)).toEqual(["Photo 1, cropped, not uploaded yet"]);
    expect(record(panel).disabled).toBe(false);
    expect(root(panel).querySelector("#care-form .photo-previews button.crop")!.getAttribute("aria-label")).toBe("Change crop of photo 1");
    expect(root(panel).activeElement).toBe(root(panel).querySelector("#care-form .photo-previews button.crop"));
    record(panel).click(); await flush(); await settle(panel);
    expect((FakeXhr.sent[0]!.body as File).name).toBe("square.webp");
  });

  it("leave the photo as it was when the editor is cancelled", async () => {
    pointer(false);
    const panel = await open();
    await pick(panel, [webp()]);
    await press(panel, root(panel).querySelector<HTMLButtonElement>("#care-form .photo-previews button.crop"));
    await settle(editor(panel)!);
    const calls = vi.mocked(prepareImage).mock.calls.length;
    await press(panel, editor(panel)!.shadowRoot!.querySelector<HTMLButtonElement>(".actions .text"));
    expect(editor(panel)).toBeNull();
    expect(vi.mocked(prepareImage).mock.calls.length).toBe(calls);
    expect(labels(panel)).toEqual(["Photo 1, not uploaded yet"]);
  });

  it("offer no crop once the upload started", async () => {
    pointer(false);
    const panel = await open();
    await pick(panel, [webp()]);
    expect(root(panel).querySelector("#care-form .photo-previews button.crop")).not.toBeNull();
    record(panel).click(); await flush(); await settle(panel);
    expect(FakeXhr.sent).toHaveLength(1);
    expect(root(panel).querySelector("#care-form .photo-previews button.crop")).toBeNull();
    expect(vi.mocked(copies[0]!.release)).toHaveBeenCalledOnce();
  });
});

describe("the crop editor", () => {
  async function mountEditor(crop: CropApplyDetail["crop"] = null) {
    const element = new SpPhotoCrop();
    element.work = { image: document.createElement("canvas"), width: 1600, height: 1200, original: { width: 3200, height: 2400 }, release: () => undefined };
    element.crop = crop;
    const events: Array<CropApplyDetail | "cancel"> = [];
    element.addEventListener("crop-apply", e => events.push(e.detail));
    element.addEventListener("crop-cancel", () => events.push("cancel"));
    document.body.append(element); await settle(element);
    return { element, shadow: element.shadowRoot!, events };
  }
  const key = (target: Element, name: string, shift = false) => target.dispatchEvent(new KeyboardEvent("keydown", { key: name, shiftKey: shift, bubbles: true, composed: true }));

  it("names the frame, the corners and the result size, and starts on the whole photo", async () => {
    const { shadow, events } = await mountEditor();
    expect(shadow.querySelector("dialog")!.getAttribute("aria-labelledby")).toBe("crop-title");
    expect(shadow.querySelector(".frame")!.getAttribute("aria-label")).toBe("Crop area, 2048 × 1536 pixels");
    expect([...shadow.querySelectorAll(".corner")].map(c => c.getAttribute("aria-label"))).toEqual(["Top left corner", "Top right corner", "Bottom left corner", "Bottom right corner"]);
    expect(shadow.querySelector(".result")!.textContent).toBe("Whole photo2048 × 1536 px");
    expect(shadow.querySelector("button[aria-pressed='true']")!.textContent).toBe("Free");
    expect(shadow.activeElement).toBe(shadow.querySelector(".frame"));
    shadow.querySelector<HTMLButtonElement>(".apply")!.click();
    expect(events).toEqual([{ crop: null }]);
  });

  it("moves the frame with the arrow keys and turns 4:3 into 3:4 with the photo", async () => {
    const { element, shadow, events } = await mountEditor();
    shadow.querySelector<HTMLButtonElement>("button[aria-label='Square, 1:1']")!.click(); await settle(element);
    const frame = shadow.querySelector(".frame")!;
    key(frame, "ArrowRight"); await settle(element);
    key(frame, "ArrowLeft", true); await settle(element);
    key(frame, "ArrowRight", true); key(frame, "ArrowRight", true); await settle(element);
    shadow.querySelector<HTMLButtonElement>(".apply")!.click();
    // 1200 × 1200 in the middle (x 200), then 16 px right, 160 px left and 320 px right: x 376.
    expect(events.at(-1)).toEqual({ crop: { rotation: 0, aspect: "1:1", x: 376 / 1600, y: 0, width: 0.75, height: 1 } });
    // Further right than the photo goes, the frame stops at its edge.
    for (let i = 0; i < 5; i++) key(frame, "ArrowRight", true);
    await settle(element);
    shadow.querySelector<HTMLButtonElement>(".apply")!.click();
    expect(events.at(-1)).toMatchObject({ crop: { x: 0.25 } });

    const second = await mountEditor();
    second.shadow.querySelector<HTMLButtonElement>("button[aria-label='Landscape, 4:3']")!.click(); await settle(second.element);
    second.shadow.querySelector<HTMLButtonElement>("button[aria-label='Rotate 90°']")!.click(); await settle(second.element);
    expect(second.shadow.querySelector("button[aria-pressed='true']")!.textContent).toBe("3:4");
    expect(second.shadow.querySelector("[aria-live]")!.textContent).toBe("Rotated 90 degrees");
    second.shadow.querySelector<HTMLButtonElement>(".apply")!.click();
    expect(second.events.at(-1)).toMatchObject({ crop: { rotation: 1, aspect: "3:4", width: 1, height: 1 } });
  });

  it("resizes from a focused corner, zooms with plus and minus, resets, and cancels with Escape", async () => {
    const { element, shadow, events } = await mountEditor({ rotation: 0, aspect: "free", x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    expect(shadow.querySelector(".result")!.textContent).toBe("Cropped1600 × 1200 px");
    key(shadow.querySelector(".corner.se")!, "ArrowRight"); await settle(element);
    key(shadow.querySelector(".frame")!, "+"); await settle(element);
    shadow.querySelector<HTMLButtonElement>(".apply")!.click();
    const zoomed = (events.at(-1) as CropApplyDetail).crop!;
    // The corner made it 16 px wider (816 of 1600), then zooming in made the cut-out smaller around its centre.
    expect(zoomed.width).toBeCloseTo(816 / 1600 / 1.12, 6);
    expect(zoomed.height).toBeCloseTo(0.5 / 1.12, 6);

    const again = await mountEditor({ rotation: 2, aspect: "1:1", x: 0, y: 0, width: 0.5, height: 0.5 });
    [...again.shadow.querySelectorAll<HTMLButtonElement>(".head .text")][0]!.click(); await settle(again.element);
    again.shadow.querySelector<HTMLButtonElement>(".apply")!.click();
    expect(again.events.at(-1)).toEqual({ crop: null });

    const third = await mountEditor();
    third.shadow.querySelector("dialog")!.dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(third.events).toEqual(["cancel"]);
  });

  it("keeps Tab inside the dialog", async () => {
    const { shadow } = await mountEditor();
    const buttons = [...shadow.querySelectorAll<HTMLButtonElement>("button")];
    buttons.at(-1)!.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, composed: true, cancelable: true });
    buttons.at(-1)!.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(shadow.activeElement).toBe(buttons[0]);
  });
});
