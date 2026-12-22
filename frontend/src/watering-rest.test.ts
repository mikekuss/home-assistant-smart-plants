import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardHass, DEVICE } from "./card/card-test-helpers.js";
import { SmartPlantsPlantCardContent } from "./card/plant-card.js";
import { createLocalizer, ENGLISH } from "./localize.js";
import type { PlantOverview } from "./overview-model.js";
import { SmartPlantsPanel } from "./panel.js";
import { click, harness, overviewFor, overviewOf, role, sample, settle } from "./test-helpers.js";
import type { PlantRecord } from "./types.js";
import { headerReason } from "./views/plant.js";
import { wateringRest } from "./watering-rest.js";

const NOW = Date.parse("2026-09-28T21:30:00Z");
const WATERED = "2026-09-28T21:02:00+00:00";
const plant: PlantRecord = { ...structuredClone(sample), roles: { moisture: { ...role, sources: [{ entity_id: "sensor.mock_soil", registry_id: null }], primary_entity_id: "sensor.mock_soil" } } };
// Too dry for its target, but healthy because the check rests after a watering.
function rested(part: Partial<PlantOverview> = {}, state: "ok" | "low" | "stale" = "ok"): PlantOverview {
  const base = overviewFor(plant);
  return { ...base, last_watered_at: WATERED, roles: { moisture: { ...base.roles.moisture!, value: 34, state, range: { min: 60, target: 70, max: 85 } } }, ...part };
}
const text = (node: Element | null | undefined) => (node?.shadowRoot ?? node)?.textContent?.replace(/\s+/g, " ").trim() ?? "";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("soil moisture check after a watering", () => {
  it("says when the check runs again, in Home Assistant's time zone", () => {
    expect(wateringRest(ENGLISH, rested(), "UTC", NOW)).toBe("tomorrow 9:02 PM");
    expect(wateringRest(createLocalizer({ language: "de" }), rested(), "Europe/Berlin", NOW)).toBe("morgen 23:02");
    // Watered yesterday evening: the check runs again later today.
    expect(wateringRest(ENGLISH, rested(), "UTC", NOW + 12 * 3_600_000)).toBe("today 9:02 PM");
  });
  it("is over after 24 hours and never covers a reading that has a verdict of its own", () => {
    const end = Date.parse(WATERED) + 24 * 3_600_000;
    expect(wateringRest(ENGLISH, rested(), "UTC", end - 1000)).not.toBeNull();
    expect(wateringRest(ENGLISH, rested(), "UTC", end)).toBeNull();
    expect(wateringRest(ENGLISH, rested({ last_watered_at: null }), "UTC", NOW)).toBeNull();
    expect(wateringRest(ENGLISH, rested({}, "low"), "UTC", NOW)).toBeNull();
    expect(wateringRest(ENGLISH, rested({}, "stale"), "UTC", NOW)).toBeNull();
    expect(wateringRest(ENGLISH, rested({ status: "paused" }), "UTC", NOW)).toBeNull();
    expect(wateringRest(ENGLISH, rested({ roles: {} }), "UTC", NOW)).toBeNull();
    expect(wateringRest(ENGLISH, undefined, "UTC", NOW)).toBeNull();
  });
  it("replaces the all-is-well sentence, but not a real problem", () => {
    expect(headerReason(ENGLISH, rested(), NOW, "tomorrow 9:02 PM")).toBe("Recently watered. Soil moisture is checked again from tomorrow 9:02 PM.");
    const cold = rested({ status: "problem", problems: [{ role: "temperature", kind: "too_cold" }] });
    expect(headerReason(ENGLISH, cold, NOW, "tomorrow 9:02 PM")).toBe("Temperature is outside its target");
  });
  it("shows the reading neutrally on the plant page and the overview", async () => {
    const h = harness([plant], msg => msg.type === "smart_plants/plants/overview" ? { plants: [rested()] } : undefined);
    h.hass.config = { time_zone: "UTC" };
    const el = new SmartPlantsPanel(); el.hass = h.hass; document.body.append(el); await settle(el); await settle(el);
    const bar = overviewOf(el).shadowRoot!.querySelector("sp-moisture-bar")!;
    expect(bar.shadowRoot!.querySelector(".dot")!.classList.contains("resting")).toBe(true);
    expect(text(bar)).toContain("Checked again from tomorrow 9:02 PM");
    await click(el, "Aloe"); await settle(el);
    const page = el.shadowRoot!;
    expect(text(page.querySelector(".hero-status .reason"))).toBe("Recently watered. Soil moisture is checked again from tomorrow 9:02 PM.");
    const row = page.querySelector("#detail-panel ul.list li")!;
    expect(text(row)).toContain("Checked again from tomorrow 9:02 PM"); expect(text(row)).not.toContain("In range");
    expect(row.querySelector(".tone-ok")).toBeNull();
  });
  it("shows the reading neutrally on the dashboard card", async () => {
    const card = new SmartPlantsPlantCardContent();
    card.setConfig({ type: "custom:smart-plants-plant-card", device_id: DEVICE });
    card.hass = cardHass({ "binary_sensor.office_aloe_needs_water": { entity_id: "binary_sensor.office_aloe_needs_water", state: "off", attributes: { last_watered: WATERED } } });
    document.body.append(card); await settle(card);
    const bar = card.shadowRoot!.querySelector("sp-moisture-bar")!;
    expect(bar.shadowRoot!.querySelector(".dot")!.classList.contains("resting")).toBe(true);
    expect(text(bar)).toContain("Checked again from tomorrow 9:02 PM");
    // The day after, the reading has its verdict back.
    vi.setSystemTime(NOW + 25 * 3_600_000); card.hass = { ...card.hass }; await settle(card);
    expect(bar.shadowRoot!.querySelector(".dot")!.classList.contains("resting")).toBe(false);
    expect(text(bar)).not.toContain("Checked again");
  });
});
