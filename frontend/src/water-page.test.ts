import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENGLISH } from "./localize.js";
import { wateringDetectionText } from "./editors.js";
import { SmartPlantsPanel } from "./panel.js";
import { click, harness, sample, settle } from "./test-helpers.js";
import type { CareEvent, PlantPlacement, PlantRecord } from "./types.js";
import { SmartPlantsWaterPage } from "./views/water.js";
import type { RainCheck, RainDay, WaterHistory, WaterSource } from "./water-model.js";

const NOW = Date.parse("2026-06-12T12:00:00Z");
const RAIN = "sensor.mock_rain";
const STATES = [
  { entity_id: RAIN, state: "3", attributes: { device_class: "precipitation", friendly_name: "Rain gauge" } },
  { entity_id: "binary_sensor.mock_tray", state: "off", attributes: { device_class: "moisture", friendly_name: "Tray" } },
];
const placement = (mode: string, rain_exposure: string | null = null) => ({ mode, exposure: null, rain_exposure, container: true }) as unknown as PlantPlacement;
const plant = (id: string, name: string, place: PlantPlacement | null): PlantRecord => ({ ...structuredClone(sample), id, name, placement: place });
const CHECK: RainCheck = { error: null, reading: "counter", question: null, days: [{ date: "2026-06-11", amount_mm: 8, estimated: false }] };
const SOURCE: WaterSource = { id: "0".repeat(32), kind: "rain", name: null, reading: "counter", entity_id: RAIN, plant_mode: "except", plant_ids: [], has_data: true, no_data_since: null, missing: false, last_rain: { date: "2026-06-11", amount_mm: 8 } };
const day = (date: string, amount: number, part: Partial<RainDay> = {}): RainDay => ({ date, amount_mm: amount, estimated: false, late: false, running: false, moisture_before: 22, moisture_after: 40, rise_id: `rise-${date}`, record_ids: [`r-${date}`], ...part });
const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim() ?? "";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks(); history.replaceState(null, "", "/"); });

interface Setup { plants?: PlantRecord[]; sources?: WaterSource[]; check?: (msg: Record<string, unknown>) => RainCheck; history?: WaterHistory; events?: CareEvent[]; states?: unknown[] }
async function mount(setup: Setup = {}) {
  const plants = setup.plants ?? [plant("p1", "Tomato", placement("outdoor")), plant("p2", "Aloe", placement("indoor"))];
  let sources = setup.sources ?? [];
  const h = harness(plants, msg => {
    switch (msg.type) {
      case "get_states": return (setup.states ?? STATES).map(item => ({ last_changed: "2026-06-12T10:00:00Z", last_updated: "2026-06-12T10:00:00Z", ...item as object }));
      case "smart_plants/water/sources": return { sources };
      case "smart_plants/water/check_rain_sensor": return (setup.check ?? (() => CHECK))(msg);
      case "smart_plants/water/set_rain_sensor": sources = [{ ...SOURCE, plant_ids: msg.excluded_plant_ids as string[] }]; return { source: sources[0] };
      case "smart_plants/water/remove_source": sources = []; return {};
      case "smart_plants/water/history": return setup.history ?? { rain: [], unclear: [] };
      case "smart_plants/water/answer": case "smart_plants/water/hide": return {};
      case "smart_plants/care/list": return setup.events ? { revision: 1, events: setup.events, summary: { watering_count: 1, last_watered_at: setup.events[0]!.occurred_at, last_watered_local_date: setup.events[0]!.local_date } } : undefined;
      default: return undefined;
    }
  });
  h.hass.config = { time_zone: "UTC" };
  const el = new SmartPlantsPanel(); el.hass = h.hass; document.body.append(el); await settle(el); await settle(el);
  return { el, h, root: () => el.shadowRoot! };
}
async function openPage(el: SmartPlantsPanel): Promise<SmartPlantsWaterPage> {
  const menu = el.shadowRoot!.querySelector(".panel-appbar ha-dropdown")!;
  menu.dispatchEvent(new CustomEvent("wa-select", { detail: { item: { value: "water" } } })); await settle(el);
  const page = el.shadowRoot!.querySelector("smart-plants-water-page")!; await settle(page); return page;
}
const sent = (h: { calls: Record<string, unknown>[] }, type: string) => h.calls.filter(call => call.type === `smart_plants/water/${type}`);
const save = (page: SmartPlantsWaterPage) => page.shadowRoot!.querySelector<HTMLButtonElement>("dialog .primary")!;

describe("Rain page", () => {
  it("shows one sentence and one button until there is a sensor", async () => {
    const { el } = await mount(); const page = await openPage(el);
    expect(location.pathname).toMatch(/\/water$/); expect(text(el.shadowRoot!.querySelector("h1"))).toBe("Rain");
    expect(text(page.shadowRoot!.querySelector(".water-page"))).toBe("Shows rain in the care history and doesn't mistake it for watering. Choose a rain sensor");
  });
  it("previews the only rain sensor and saves it with the plants it counts for", async () => {
    const plants = [plant("p1", "Tomato", placement("outdoor")), plant("p2", "Aloe", placement("indoor")), plant("p3", "Fern", placement("balcony")), plant("p4", "Olive", placement("outdoor", "none"))];
    const { el, h } = await mount({ plants }); const page = await openPage(el); const root = page.shadowRoot!;
    await click(page, "Choose a rain sensor"); await settle(page);
    expect(sent(h, "check_rain_sensor")).toEqual([{ type: "smart_plants/water/check_rain_sensor", entity_id: RAIN }]);
    expect([...root.querySelectorAll(".week li")].map(text)).toEqual(["no rain Sat", "no rain Sun", "no rain Mon", "no rain Tue", "no rain Wed", "8 Thu", "no rain Today"]);
    // First the open question, then the plants in the open; the others can't get rain.
    expect([...root.querySelectorAll(".reached li")].map(li => text(li.querySelector("b, label")))).toEqual(["Fern", "Tomato"]);
    root.querySelector<HTMLInputElement>("#rain-p1")!.click(); await settle(page);
    [...root.querySelectorAll<HTMLButtonElement>(".asks button")][1]!.click(); await settle(page);
    save(page).click(); await settle(page); await settle(el); await settle(page);
    expect(h.calls.find(call => call.type === "smart_plants/plants/update")).toMatchObject({ plant_id: "p3", placement: { mode: "balcony", rain_exposure: "none", container: true } });
    expect(sent(h, "set_rain_sensor")).toEqual([{ type: "smart_plants/water/set_rain_sensor", entity_id: RAIN, excluded_plant_ids: ["p1"] }]);
    expect(root.querySelector("dialog")).toBeNull();
    expect(text(root.querySelector(".source"))).toBe("Rain gaugeLast yesterday, 8 mm · 0 plants");
  });
  it("asks what the sensor shows only when its values don't tell", async () => {
    const check = (msg: Record<string, unknown>): RainCheck => msg.answer === "rolling_sum" ? { error: "rolling_sum", reading: null, question: null, days: null }
      : msg.answer ? CHECK : { error: null, reading: null, question: ["counter", "report", "rolling_sum"], days: null };
    const { el, h } = await mount({ check }); const page = await openPage(el); const root = page.shadowRoot!;
    await click(page, "Choose a rain sensor"); await settle(page);
    expect(root.querySelectorAll("input[type=radio]")).toHaveLength(3); expect(save(page).disabled).toBe(true); expect(root.querySelector(".week")).toBeNull();
    const choose = async (value: string) => { const radio = root.querySelector<HTMLInputElement>(`input[value=${value}]`)!; radio.checked = true; radio.dispatchEvent(new Event("change")); await settle(page); await settle(page); };
    await choose("rolling_sum");
    expect(text(root.querySelector("[role=alert]"))).toContain("always shows the last 24 hours"); expect(save(page).disabled).toBe(true);
    await choose("counter");
    expect(root.querySelector("[role=alert]")).toBeNull(); expect(root.querySelector(".week")).not.toBeNull();
    save(page).click(); await settle(page);
    expect(sent(h, "set_rain_sensor")[0]).toMatchObject({ answer: "counter" });
  });
  it("never offers a plant's water tray, and picks nothing when there are several sensors", async () => {
    const tomato = plant("p1", "Tomato", placement("outdoor"));
    (tomato.roles as Record<string, unknown>).water_presence = { sources: [{ entity_id: "binary_sensor.mock_tray", registry_id: null }] };
    const more = [...STATES, { entity_id: "sensor.mock_rate", state: "0", attributes: { device_class: "precipitation_intensity", friendly_name: "Rain rate" } }];
    const { el, h } = await mount({ plants: [tomato], states: more }); const page = await openPage(el);
    await click(page, "Choose a rain sensor"); await settle(page);
    expect([...page.shadowRoot!.querySelectorAll("#rain-sensor option")].map(text)).toEqual(["Choose a rain sensor", "Rain gauge", "Rain rate"]);
    expect(sent(h, "check_rain_sensor")).toEqual([]);
  });
  it("says when the sensor sends nothing or is gone", async () => {
    for (const [part, expected] of [[{ has_data: false, no_data_since: "2026-06-12T07:30:00Z" }, "No data since today 7:30 AM"], [{ missing: true }, "This sensor no longer exists"]] as const) {
      const { el } = await mount({ sources: [{ ...SOURCE, ...part }] }); const page = await openPage(el);
      expect(text(page.shadowRoot!.querySelector(".li-sub"))).toBe(expected); el.remove(); history.replaceState(null, "", "/");
    }
  });
  it("removes the sensor after a confirmation", async () => {
    const confirm = vi.fn(() => false); vi.stubGlobal("confirm", confirm);
    const { el, h } = await mount({ sources: [SOURCE] }); const page = await openPage(el);
    page.shadowRoot!.querySelector<HTMLButtonElement>(".source")!.click(); await settle(page);
    await click(page, "Remove"); expect(sent(h, "remove_source")).toEqual([]);
    confirm.mockReturnValue(true); await click(page, "Remove"); await settle(el); await settle(page);
    expect(sent(h, "remove_source")).toEqual([{ type: "smart_plants/water/remove_source", source_id: SOURCE.id }]);
    expect(page.shadowRoot!.querySelector(".water-empty")).not.toBeNull();
    vi.unstubAllGlobals();
  });
});

describe("rain in a plant's care history", () => {
  const watering = { schema_version: 2, id: "e6e6553a-f34c-4d88-864c-000000000001", kind: "watering", provenance: "manual", task_id: null, occurred_at: "2026-06-05T08:00:00+00:00", local_date: "2026-06-05", created_at: "2026-06-05T08:00:00+00:00", updated_at: "2026-06-05T08:00:00+00:00", payload: { note: null } } as unknown as CareEvent;
  const water: WaterHistory = {
    rain: [day("2026-06-12", 2), day("2026-06-11", 8, { late: true, moisture_after: null, rise_id: null }), day("2026-06-10", 4)],
    unclear: [{ id: "u1", at: "2026-06-08T14:20:00Z", date: "2026-06-08", reason: "after_rain", moisture_before: 30, moisture_after: 52 }],
  };
  const open = async (setup: Setup) => { const m = await mount({ sources: [SOURCE], ...setup }); await click(m.el, "Tomato"); await settle(m.el); await click(m.el, "Care"); await settle(m.el); return { ...m, rows: () => [...m.root().querySelectorAll(".care-history li")] }; };
  const choose = async (el: SmartPlantsPanel, row: Element, value: string) => { row.querySelector("ha-dropdown")!.dispatchEvent(new CustomEvent("wa-select", { detail: { item: { value } } })); await settle(el); await settle(el); };

  it("changes nothing without rain", async () => {
    const { rows, root } = await open({ events: [watering], sources: [] });
    expect(rows()).toHaveLength(1); expect(root().querySelector(".fchip")).toBeNull();
  });
  it("puts earlier rainy days on one line and opens it", async () => {
    const { el, rows, root } = await open({ events: [watering], history: water });
    expect(rows().map(row => text(row.querySelector(".li-title")))).toEqual(["Rain 2 mm", "2 rainy days, 12 mm", "Soil got wet", "Watering"]);
    expect([...root().querySelectorAll(".fchip")].map(text)).toEqual(["All", "Watering", "Rain"]);
    rows()[1]!.querySelector("button")!.click(); await settle(el);
    expect(rows().slice(2, 4).map(row => text(row.querySelector(".li-main")))).toEqual(["Rain 8 mmJun 11, 2026 · Exact time unknown", "Rain 4 mmJun 10, 2026 · Soil 22 → 40%"]);
    expect(rows()[1]!.querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
  });
  it("filters by rain with the sum of the last 30 days, and never counts rain as a watering", async () => {
    const { el, rows, root } = await open({ events: [watering], history: water });
    expect(text(root().querySelector(".care-status p"))).toContain("Watered 1×");
    await click(el, "Rain"); expect(rows()).toHaveLength(3);
    expect(text(root().querySelector(".care-status p"))).toBe("Last 30 days: 3 rainy days, 14 mm");
    await click(el, "Watering"); expect(rows()).toHaveLength(1);
  });
  it("asks what wet soil was and can take the answer back", async () => {
    const { el, h, rows } = await open({ events: [watering], history: water });
    const question = rows()[2]!; expect(text(question.querySelector(".li-sub"))).toBe("Jun 8, 2026, 2:20 PM · Soil 30 → 52% · Some hours after rain");
    expect([...question.querySelectorAll("button")].map(text)).toEqual(["Watering", "Rain", "False reading"]);
    question.querySelectorAll("button")[1]!.click(); await settle(el); await settle(el);
    expect(sent(h, "answer")).toEqual([{ type: "smart_plants/water/answer", plant_id: "p1", record_id: "u1", answer: "rain" }]);
    expect(sent(h, "history").length).toBeGreaterThan(1);
  });
  it("corrects rain to a watering, or hides it", async () => {
    const { el, h, rows } = await open({ events: [watering], history: water });
    await choose(el, rows()[0]!, "watering"); await choose(el, rows()[0]!, "hide");
    expect(sent(h, "answer")[0]).toMatchObject({ record_id: "rise-2026-06-12", answer: "watering" });
    expect(sent(h, "hide")[0]).toMatchObject({ record_ids: ["r-2026-06-12"], hidden: true });
  });
  it("offers no correction for rain that didn't reach the soil", async () => {
    const { rows } = await open({ history: { rain: [day("2026-06-12", 2, { rise_id: null })], unclear: [] } });
    expect([...rows()[0]!.querySelectorAll("ha-dropdown-item")].map(item => item.getAttribute("value"))).toEqual(["hide"]);
  });
});

it("no longer says rain counts as a watering once a rain sensor covers the plant", () => {
  const garden = placement("outdoor");
  expect(wateringDetectionText(ENGLISH, true, garden)).toMatch(/rain/i); expect(wateringDetectionText(ENGLISH, true, garden, true)).not.toMatch(/rain/i);
});
