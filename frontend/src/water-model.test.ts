import { describe, expect, it } from "vitest";
import { createLocalizer, ENGLISH } from "./localize.js";
import type { CareEvent, HAState, PlantPlacement, PlantRecord } from "./types.js";
import { sample } from "./test-helpers.js";
import { amountText, historyItems, isRainSensor, plantSensorIds, previewWeek, rainSum, rainTitle, reachesPlant, recentRain, soilText, validRainCheck, validWaterHistory, validWaterSource } from "./water-model.js";
import type { RainDay, UnclearRise, WaterSource } from "./water-model.js";

const day = (date: string, amount: number | null = 5, part: Partial<RainDay> = {}): RainDay => ({ date, amount_mm: amount, estimated: false, late: false, running: false, moisture_before: null, moisture_after: null, rise_id: null, record_ids: [`r-${date}`], ...part });
const care = (id: string, at: string): CareEvent => ({ id, kind: "watering", occurred_at: at, local_date: at.slice(0, 10), created_at: at, updated_at: at, provenance: "manual", task_id: null, schema_version: 2, payload: { note: null } }) as unknown as CareEvent;
const rise = (id: string, at: string, date = at.slice(0, 10)): UnclearRise => ({ id, at, date, reason: "after_rain", moisture_before: 20, moisture_after: 40 });
const source = (part: Partial<WaterSource> = {}): WaterSource => ({ id: "s1", kind: "rain", name: null, reading: "counter", entity_id: "sensor.mock_rain", plant_mode: "except", plant_ids: [], has_data: true, no_data_since: null, missing: false, last_rain: null, ...part });
const placed = (mode: string, rain_exposure: string | null = null, id = "p1"): PlantRecord => ({ ...sample, id, placement: { mode, exposure: null, rain_exposure, container: true } as unknown as PlantPlacement });
const ids = (items: ReturnType<typeof historyItems>) => items.map(item => item.type === "days" ? `days:${item.days.map(d => d.date.slice(8)).join(",")}` : `${item.type}:${item.id}`);

describe("rain in the care history", () => {
  it("leaves a history without rain alone", () => {
    const events = [care("b", "2026-06-10T08:00:00+00:00"), care("a", "2026-06-09T08:00:00+00:00")];
    expect(ids(historyItems(events, null, "2026-06-12", "UTC"))).toEqual(["care:b", "care:a"]);
    expect(ids(historyItems(events, { rain: [], unclear: [] }, "2026-06-12", "UTC"))).toEqual(["care:b", "care:a"]);
  });
  it("puts a rainy week on one line, apart from today", () => {
    const rain = ["12", "11", "10", "08", "07"].map(d => day(`2026-06-${d}`));
    expect(ids(historyItems([], { rain, unclear: [] }, "2026-06-12", "UTC"))).toEqual(["rain:rain-2026-06-12", "days:11,10,08,07"]);
  });
  it("keeps days with care or a question apart, and rain last within its day", () => {
    const rain = ["10", "09", "08", "07", "06"].map(d => day(`2026-06-${d}`));
    const items = historyItems([care("w", "2026-06-08T06:00:00+00:00")], { rain, unclear: [rise("u", "2026-06-08T20:00:00Z")] }, "2026-06-12", "UTC");
    expect(ids(items)).toEqual(["days:10,09", "unclear:u", "care:w", "rain:rain-2026-06-08", "days:07,06"]);
  });
  it("starts a new line with each month", () => {
    const rain = ["2026-07-02", "2026-07-01", "2026-06-30", "2026-06-29"].map(d => day(d));
    expect(ids(historyItems([], { rain, unclear: [] }, "2026-07-12", "UTC"))).toEqual(["days:02,01", "days:30,29"]);
  });
  it("uses the day in Home Assistant's time zone", () => {
    // 23:30 UTC is already the 11th in Berlin.
    const items = historyItems([care("w", "2026-06-10T23:30:00+00:00")], { rain: [day("2026-06-11"), day("2026-06-10")], unclear: [] }, "2026-06-12", "Europe/Berlin");
    expect(ids(items)).toEqual(["care:w", "rain:rain-2026-06-11", "rain:rain-2026-06-10"]);
  });
  it("sums up the last 30 days and counts days without an amount", () => {
    const water = { rain: [day("2026-06-30", 10), day("2026-06-01", 4), day("2026-05-31", 7)], unclear: [] };
    expect(recentRain(water, "2026-06-30").map(d => d.date)).toEqual(["2026-06-30", "2026-06-01"]);
    expect(rainSum(ENGLISH, recentRain(water, "2026-06-30"))).toBe("2 rainy days, 14\u00a0mm");
    expect(rainSum(ENGLISH, [day("2026-06-30", null)])).toBe("1 rainy day");
    expect(rainSum(ENGLISH, [day("2026-06-30", null), day("2026-06-29", 3)])).toBe("2 rainy days, 3\u00a0mm");
  });
});

describe("rain texts", () => {
  it("uses the unit and number format of Home Assistant", () => {
    const inch = createLocalizer({ language: "en", config: { unit_system: { accumulated_precipitation: "in" } } } as never);
    const de = createLocalizer({ language: "de" });
    expect(amountText(ENGLISH, 12.4)).toBe("12\u00a0mm"); expect(amountText(de, 4.25)).toBe("4,3\u00a0mm");
    expect(amountText(inch, 12.7)).toBe("0.5\u00a0in"); expect(amountText(inch, 1.7)).toBe("0.07\u00a0in");
  });
  it("names rain without an amount, about an amount, and the soil only with a value from after it", () => {
    expect(rainTitle(ENGLISH, day("2026-06-10", null))).toBe("Rain");
    expect(rainTitle(ENGLISH, day("2026-06-10", 4))).toBe("Rain 4\u00a0mm");
    expect(rainTitle(ENGLISH, day("2026-06-10", 4, { estimated: true }))).toBe("Rain about 4\u00a0mm");
    expect(soilText(ENGLISH, 22.4, 48.2)).toBe("Soil 22 → 48%"); expect(soilText(ENGLISH, null, 48)).toBe("Soil 48%"); expect(soilText(ENGLISH, 22, null)).toBeNull();
  });
  it("lists the last seven days, oldest first", () => {
    const week = previewWeek([{ date: "2026-03-01", amount_mm: 2, estimated: false }, { date: "2026-02-20", amount_mm: 9, estimated: false }], "2026-03-02");
    expect(week.map(d => d.date)).toEqual(["2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(week.filter(d => d.rain).map(d => d.date)).toEqual(["2026-03-01"]);
  });
});

describe("which sensors and plants", () => {
  it("suggests rain sensors, but never a tray, leak or soil sensor of a plant", () => {
    const entity = (entity_id: string, device_class?: string): HAState => ({ entity_id, state: "1", attributes: device_class ? { device_class } : {} }) as HAState;
    const plant = { ...sample, roles: { water_presence: { sources: [{ entity_id: "binary_sensor.mock_tray" }] }, moisture: { sources: [{ entity_id: "sensor.mock_soil" }] } } } as unknown as PlantRecord;
    const taken = plantSensorIds([plant, { ...sample, roles: undefined } as unknown as PlantRecord]);
    expect([...taken]).toEqual(["binary_sensor.mock_tray", "sensor.mock_soil"]);
    expect(isRainSensor(entity("binary_sensor.mock_tray", "moisture"), taken)).toBe(false);
    expect(isRainSensor(entity("binary_sensor.mock_rain", "moisture"), taken)).toBe(true);
    expect(isRainSensor(entity("sensor.mock_rain", "precipitation"), taken)).toBe(true);
    expect(isRainSensor(entity("sensor.mock_rate", "precipitation_intensity"), taken)).toBe(true);
    // A soil sensor, a number that isn't rain, and another domain.
    expect(isRainSensor(entity("sensor.mock_other_soil", "moisture"), taken)).toBe(false);
    expect(isRainSensor(entity("sensor.mock_plain"), taken)).toBe(false);
    expect(isRainSensor(entity("number.mock_rain", "precipitation"), taken)).toBe(false);
  });
  it("reaches only plants in the open that the sensor counts for", () => {
    expect(reachesPlant(source(), placed("outdoor"))).toBe(true);
    expect(reachesPlant(source(), placed("outdoor", "none"))).toBe(false);
    expect(reachesPlant(source(), placed("balcony"))).toBe(false);
    expect(reachesPlant(source(), placed("indoor"))).toBe(false);
    expect(reachesPlant(source({ plant_ids: ["p1"] }), placed("outdoor"))).toBe(false);
    expect(reachesPlant(source({ plant_mode: "only", plant_ids: ["p1"] }), placed("outdoor"))).toBe(true);
    expect(reachesPlant(undefined, placed("outdoor"))).toBe(false);
  });
});

describe("replies", () => {
  it("rejects malformed ones", () => {
    expect(validWaterSource(source())).toBe(true); expect(validWaterSource({ ...source(), plant_mode: "all" })).toBe(false); expect(validWaterSource({ ...source(), last_rain: { date: "soon", amount_mm: 1 } })).toBe(false);
    expect(validRainCheck({ error: null, reading: "counter", question: null, days: [{ date: "2026-06-10", amount_mm: 1, estimated: false }] })).toBe(true);
    expect(validRainCheck({ error: null, reading: "counter", question: null, days: [{ date: "2026-06-10", amount_mm: -1 }] })).toBe(false);
    expect(validWaterHistory({ rain: [day("2026-06-10")], unclear: [rise("u", "2026-06-10T10:00:00Z")] })).toBe(true);
    expect(validWaterHistory({ rain: [], unclear: [{ ...rise("u", "2026-06-10T10:00:00Z"), at: "later" }] })).toBe(false);
    expect(validWaterHistory({ rain: null, unclear: [] })).toBe(false);
  });
});
