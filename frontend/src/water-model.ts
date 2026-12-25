// Rain as the panel shows it: the sensor behind it, what it did to one plant,
// and how rainy days fit into the plant's care history. Amounts arrive in
// millimetres and are shown in the unit Home Assistant uses for rain.
import { localDate } from "./care-plan.js";
import type { Localizer } from "./localize.js";
import { rainReach } from "./model.js";
import type { CareEvent, HAState, PlantRecord } from "./types.js";

export interface WaterSource {
  id: string;
  kind: "rain" | "irrigation";
  name: string | null;
  reading: string;
  entity_id: string;
  plant_mode: "except" | "only";
  plant_ids: string[];
  has_data: boolean;
  no_data_since: string | null;
  missing: boolean;
  last_rain: { date: string; amount_mm: number | null } | null;
}
export interface RainPreviewDay { date: string; amount_mm: number | null; estimated: boolean }
export interface RainCheck { error: string | null; reading: string | null; question: string[] | null; days: RainPreviewDay[] | null }
export interface RainDay {
  date: string;
  amount_mm: number | null;
  estimated: boolean;
  late: boolean;
  running: boolean;
  moisture_before: number | null;
  moisture_after: number | null;
  // The record that raised the soil moisture, to correct what it was.
  rise_id: string | null;
  record_ids: string[];
}
// The soil got wet and nobody knows why.
export interface UnclearRise { id: string; at: string; date: string; reason: string; moisture_before: number | null; moisture_after: number | null }
export interface WaterHistory { rain: RainDay[]; unclear: UnclearRise[] }
export type WaterAnswer = "watering" | "rain" | "other";

const DAY_MS = 86_400_000;
const INCH_MM = 25.4;

export function amountValue(l: Localizer, mm: number): string {
  if (l.precipitationUnit === "in") return l.number(mm / INCH_MM, { maximumFractionDigits: 2 });
  return l.number(mm, { maximumFractionDigits: mm < 10 ? 1 : 0 });
}
export function amountText(l: Localizer, mm: number): string {
  return `${amountValue(l, mm)}\u00a0${l.precipitationUnit}`;
}

export function reachesPlant(source: WaterSource | undefined, plant: PlantRecord): boolean {
  return !!source && source.plant_ids.includes(plant.id) === (source.plant_mode === "only") && rainReach(plant.placement) === "open";
}

// Entities that can tell when it rains. `taken` are the plants' own sensors: a
// leak sensor under a pot has the same device class as a wet/dry rain sensor.
export function isRainSensor(state: HAState, taken: ReadonlySet<string>): boolean {
  const kind = state.attributes.device_class;
  if (taken.has(state.entity_id)) return false;
  if (state.entity_id.startsWith("sensor.")) return kind === "precipitation" || kind === "precipitation_intensity";
  return state.entity_id.startsWith("binary_sensor.") && kind === "moisture";
}

export function plantSensorIds(plants: readonly PlantRecord[]): Set<string> {
  return new Set(plants.flatMap(plant => Object.values(plant.roles ?? {}).flatMap(role => {
    const sources = (role as { sources?: { entity_id?: unknown }[] } | undefined)?.sources;
    return Array.isArray(sources) ? sources.map(source => source.entity_id).filter((id): id is string => typeof id === "string") : [];
  })));
}

// ---- Rain in the care history ----

export type HistoryItem =
  | { type: "care"; id: string; event: CareEvent }
  | { type: "rain"; id: string; day: RainDay }
  | { type: "unclear"; id: string; rise: UnclearRise }
  // Rainy days in a row without anything else become one line.
  | { type: "days"; id: string; days: RainDay[] };

// Care entries and rain, newest first. Within a day the entries with a time
// come first, the day's rain last. Only today's rain always stands alone.
export function historyItems(events: readonly CareEvent[], water: WaterHistory | null, today: string, timeZone: string | undefined): HistoryItem[] {
  if (!water || (!water.rain.length && !water.unclear.length)) return events.map(event => ({ type: "care", id: event.id, event }));
  interface Timed { date: string; at: number; item: HistoryItem }
  const timed: Timed[] = [
    ...events.map((event): Timed => ({ date: localDate(event.occurred_at, timeZone) ?? event.local_date, at: Date.parse(event.occurred_at), item: { type: "care", id: event.id, event } })),
    ...water.unclear.map((rise): Timed => ({ date: rise.date, at: Date.parse(rise.at), item: { type: "unclear", id: rise.id, rise } })),
    ...water.rain.map((day): Timed => ({ date: day.date, at: -Infinity, item: { type: "rain", id: `rain-${day.date}`, day } })),
  ];
  const busy = new Set(timed.filter(entry => entry.item.type !== "rain").map(entry => entry.date));
  timed.sort((a, b) => a.date === b.date ? (a.at === b.at ? 0 : b.at - a.at) : a.date < b.date ? 1 : -1);
  const items: HistoryItem[] = [];
  let run: RainDay[] = [];
  const flush = () => {
    if (run.length > 1) items.push({ type: "days", id: `rain-${run.at(-1)!.date}-${run[0]!.date}`, days: run });
    else for (const day of run) items.push({ type: "rain", id: `rain-${day.date}`, day });
    run = [];
  };
  for (const { date, item } of timed) {
    if (item.type === "rain" && date !== today && !busy.has(date)) {
      // A line per month at most, so a summer without care stays readable.
      if (run.length && run[0]!.date.slice(0, 7) !== date.slice(0, 7)) flush();
      run.push(item.day);
      continue;
    }
    flush();
    items.push(item);
  }
  flush();
  return items;
}

// "Rain on 5 days, 32 mm"; without an amount only the days.
export function rainSum(l: Localizer, days: readonly RainDay[]): string {
  const known = days.filter(day => day.amount_mm !== null);
  const count = l.tn(days.length, "rainfall.days_one", "rainfall.days_other");
  return known.length ? l.t("rainfall.days_amount", { days: count, amount: amountText(l, known.reduce((sum, day) => sum + day.amount_mm!, 0)) }) : count;
}

export const RAIN_SUM_DAYS = 30;
export function recentRain(water: WaterHistory, today: string): RainDay[] {
  const first = new Date(Date.parse(today) - (RAIN_SUM_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
  return water.rain.filter(day => day.date >= first);
}

export function rainTitle(l: Localizer, day: RainDay): string {
  if (day.amount_mm === null) return l.t("rainfall.rain");
  return l.t(day.estimated ? "rainfall.rain_about" : "rainfall.rain_amount", { amount: amountText(l, day.amount_mm) });
}

// "Soil 22 → 48%". Without a value from after the rain there is nothing to say.
export function soilText(l: Localizer, before: number | null, after: number | null): string | null {
  if (after === null) return null;
  const to = l.percent(Math.round(after));
  return before === null ? l.t("rainfall.soil", { value: to }) : l.t("rainfall.soil_change", { before: l.number(Math.round(before)), after: to });
}

// The last seven days for the preview, oldest first, with null for a dry one.
export function previewWeek(days: readonly RainPreviewDay[], today: string): { date: string; rain: RainPreviewDay | null }[] {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(Date.parse(today) - (6 - index) * DAY_MS).toISOString().slice(0, 10);
    return { date, rain: days.find(day => day.date === date) ?? null };
  });
}

// ---- Checks of the replies ----

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const numberOrNull = (v: unknown): boolean => v === null || (typeof v === "number" && Number.isFinite(v) && v >= 0);
const day = (v: unknown): boolean => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v));
const strings = (v: unknown): boolean => Array.isArray(v) && v.every(item => typeof item === "string");

export function validWaterSource(v: unknown): v is WaterSource {
  return record(v) && typeof v.id === "string" && typeof v.kind === "string" && typeof v.reading === "string" && typeof v.entity_id === "string" &&
    (v.plant_mode === "except" || v.plant_mode === "only") && strings(v.plant_ids) && typeof v.has_data === "boolean" && typeof v.missing === "boolean" &&
    (v.last_rain === null || (record(v.last_rain) && day(v.last_rain.date) && numberOrNull(v.last_rain.amount_mm)));
}
export function validRainCheck(v: unknown): v is RainCheck {
  return record(v) && (v.error === null || typeof v.error === "string") && (v.question === null || strings(v.question)) &&
    (v.days === null || (Array.isArray(v.days) && v.days.every(item => record(item) && day(item.date) && numberOrNull(item.amount_mm))));
}
export function validWaterHistory(v: unknown): v is WaterHistory {
  return record(v) && Array.isArray(v.rain) && v.rain.every(item => record(item) && day(item.date) && numberOrNull(item.amount_mm) && numberOrNull(item.moisture_before) &&
      numberOrNull(item.moisture_after) && strings(item.record_ids)) &&
    Array.isArray(v.unclear) && v.unclear.every(item => record(item) && typeof item.id === "string" && typeof item.at === "string" && Number.isFinite(Date.parse(item.at)) && day(item.date) &&
      numberOrNull(item.moisture_before) && numberOrNull(item.moisture_after));
}
