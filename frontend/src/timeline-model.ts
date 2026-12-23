// The care timeline as data: entries grouped by month and day, plain
// waterings folded into one slim row, the plant's age on each day, and the
// photos of the timeline in the order the photo viewer pages through them.
// Rendering lives in views/care-timeline.ts.
import type { Localizer } from "./localize.js";
import type { CareEvent } from "./types.js";

// One row of a day: an entry card, or the day's plain waterings as one line.
export type TimelineRow =
  | { type: "entry"; event: CareEvent }
  | { type: "waterings"; events: CareEvent[] };

export interface TimelineDay {
  // YYYY-MM-DD, the date the entries were recorded on.
  date: string;
  rows: TimelineRow[];
}

// Consecutive days that hold nothing but plain waterings, shown as one row
// with a date range. Newest day first.
export interface TimelineRun {
  run: TimelineDay[];
}

export interface TimelineMonth {
  // YYYY-MM.
  month: string;
  days: (TimelineDay | TimelineRun)[];
}

export const isRun = (day: TimelineDay | TimelineRun): day is TimelineRun => "run" in day;

// A watering with nothing to tell: no note and no photos.
export function isPlainWatering(event: CareEvent): boolean {
  const note = event.payload.note;
  return event.kind === "watering" && !(event.photos?.length) && !(typeof note === "string" && note.trim());
}

// Groups entries (newest first, as the care history holds them) by month
// and by the day they were recorded on. Folding only helps while more than
// one kind is shown: a day's plain waterings then become one row, and days
// with nothing else in a row merge into one range.
export function groupTimeline(events: readonly CareEvent[]): TimelineMonth[] {
  const fold = new Set(events.map(event => event.kind)).size > 1;
  const months = new Map<string, Map<string, CareEvent[]>>();
  for (const event of byDay(events)) {
    const date = event.local_date;
    const month = date.slice(0, 7);
    let days = months.get(month);
    if (!days) { days = new Map(); months.set(month, days); }
    const list = days.get(date);
    if (list) list.push(event); else days.set(date, [event]);
  }
  return [...months].map(([month, days]) => {
    const out: (TimelineDay | TimelineRun)[] = [];
    for (const [date, items] of days) {
      const plain = fold ? items.filter(isPlainWatering) : [];
      const rows: TimelineRow[] = [];
      if (plain.length) rows.push({ type: "waterings", events: plain });
      for (const event of items) if (!plain.includes(event)) rows.push({ type: "entry", event });
      const day: TimelineDay = { date, rows };
      const only = plain.length === items.length;
      const previous = out.at(-1);
      if (fold && only && previous && isRun(previous)) previous.run.push(day);
      else out.push(fold && only ? { run: [day] } : day);
    }
    return { month, days: out };
  });
}

// Newest day first. Entries are held by instant; one recorded with another
// UTC offset can have a later instant but an earlier day. Within a day the
// order stays.
export function byDay(events: readonly CareEvent[]): CareEvent[] {
  return [...events].sort((a, b) => b.local_date.localeCompare(a.local_date));
}

// Entries of a further page added to the ones already loaded, each once.
export function mergeEntries<T extends CareEvent>(loaded: readonly T[], page: readonly T[]): T[] {
  const seen = new Set(loaded.map(event => event.id));
  return [...loaded, ...page.filter(event => !seen.has(event.id) && seen.add(event.id))];
}

// The plant's age on a day, in whole months, counted from its acquisition
// date. Null without an acquisition date, and on or before it.
export function ageInMonths(acquiredAt: string | null | undefined, date: string): number | null {
  const start = /^(\d{4})-(\d\d)-(\d\d)/.exec(acquiredAt ?? "");
  const day = /^(\d{4})-(\d\d)-(\d\d)$/.exec(date);
  if (!start || !day || date <= acquiredAt!.slice(0, 10)) return null;
  const months = (Number(day[1]) - Number(start[1])) * 12 + Number(day[2]) - Number(start[2]) - (Number(day[3]) < Number(start[3]) ? 1 : 0);
  return Math.max(0, months);
}

// "1 y 3 m", "3 m", "2 y", "< 1 m"; "" when the age isn't known.
export function ageText(l: Localizer, acquiredAt: string | null | undefined, date: string): string {
  const months = ageInMonths(acquiredAt, date);
  if (months === null) return "";
  const years = Math.floor(months / 12); const rest = months % 12;
  if (!years && !rest) return l.t("timeline.age_new");
  if (!years) return l.t("timeline.age_months", { months: rest });
  if (!rest) return l.t("timeline.age_years", { years });
  return l.t("timeline.age", { years, months: rest });
}

// A photo as the viewer pages through a timeline.
export interface TimelinePhoto {
  event: CareEvent;
  photoId: string;
}

// Every photo of the entries in timeline order: entries by day, newest
// first, the photos of one entry in upload order.
export function timelinePhotos(events: readonly CareEvent[]): TimelinePhoto[] {
  return byDay(events).flatMap(event => (event.photos ?? []).map(photoId => ({ event, photoId })));
}

// "December 2026" for YYYY-MM.
export const monthLabel = (l: Localizer, month: string): string => l.calendar(month, { month: "long", year: "numeric" });

// "Fri, 5 Dec" for YYYY-MM-DD.
export const dayLabel = (l: Localizer, date: string): string => l.calendar(date, { weekday: "short", day: "numeric", month: "short" });

// "2 Dec – 5 Dec" for a run of days (newest first); one day as dayLabel.
export function rangeLabel(l: Localizer, run: TimelineRun): string {
  const newest = run.run[0]!.date; const oldest = run.run.at(-1)!.date;
  if (newest === oldest) return dayLabel(l, newest);
  const short = { day: "numeric", month: "short" } as const;
  return l.t("timeline.range", { from: l.calendar(oldest, short), to: l.calendar(newest, short) });
}

// The age in full words for screen readers: "1 year, 3 months", "less than
// a month"; "" when the age isn't known.
export function ageLabel(l: Localizer, acquiredAt: string | null | undefined, date: string): string {
  const months = ageInMonths(acquiredAt, date);
  if (months === null) return "";
  const years = Math.floor(months / 12); const rest = months % 12;
  if (!years && !rest) return l.t("timeline.age_new_long");
  const y = years ? l.tn(years, "archive.years_one", "archive.years_other") : "";
  const m = rest ? l.tn(rest, "archive.months_one", "archive.months_other") : "";
  return y && m ? l.t("archive.duration_both", { years: y, months: m }) : y || m;
}

// The kinds the filter leaves out until someone asks for them: waterings are
// by far the most entries and would bury everything else.
export const HIDDEN_AT_FIRST: readonly CareEvent["kind"][] = ["watering"];

// How far the filter is from how it starts, for the count on its button: the
// kinds switched on or off, of those that occur, plus one for "Only entries
// with photos" while it applies.
export function activeFilters(hidden: ReadonlySet<string>, available: readonly string[], photos: boolean): number {
  return available.filter(kind => hidden.has(kind) !== (HIDDEN_AT_FIRST as readonly string[]).includes(kind)).length + (photos ? 1 : 0);
}

// "Aloe 2×, Fern" for the plain waterings of several plants, in the order
// the plants first occur.
export function wateringsByPlant(events: readonly CareEvent[], nameOf: (event: CareEvent) => string): string {
  const counts = new Map<string, number>();
  for (const event of events) { const name = nameOf(event); counts.set(name, (counts.get(name) ?? 0) + 1); }
  return [...counts].map(([name, count]) => count > 1 ? `${name} ${count}×` : name).join(", ");
}

// The room the timeline has, and how high a row of photos should be, in px.
export interface TimelineRoom { width: number; height: number }

// One place on the timeline: an entry with photos, or something small.
export interface TimelineStop {
  day: TimelineDay | TimelineRun;
  row: TimelineRow;
  // Width to height of its photos; null without any.
  ratio: number | null;
}
// What stands on one level of a wide timeline: a small entry as a line of
// its own, or a row of photos. Small entries between two photos of a row
// share a narrow column there.
export type TimelineBand =
  | { type: "line"; stop: TimelineStop }
  | { type: "row"; cells: TimelineStop[][]; height: number };

export const ROW_GAP = 16;
export const SLIP_WIDTH = 170;
// Entries a narrow column holds.
const SLIP_MAX = 3;
// How far below the wanted height a row may get to take one more photo; a
// photo that would stand alone, and be cropped to the row, gets one sooner.
const LOWEST = .72;
const LOWEST_PAIR = .6;

export function timelineStops(days: readonly (TimelineDay | TimelineRun)[], ratioOf: (event: CareEvent) => number): TimelineStop[] {
  return days.flatMap((day): TimelineStop[] => {
    if (isRun(day)) return [{ day, ratio: null, row: { type: "waterings", events: day.run.flatMap(d => d.rows.flatMap(r => r.type === "waterings" ? r.events : [r.event])) } }];
    return day.rows.map(row => ({ day, row, ratio: row.type === "entry" && row.event.photos?.length ? ratioOf(row.event) : null }));
  });
}

// Lays the stops of a month out in bands, in their order: read left to right
// and down it is always newest first. A row takes photos until it is no
// higher than wanted. Rows are filled from the newest entry on, so entries
// added at the end change the last row at most.
export function packTimeline(stops: readonly TimelineStop[], room: TimelineRoom): TimelineBand[] {
  const bands: TimelineBand[] = [];
  const slips = room.width >= 900 ? 2 : 1;
  let cells: TimelineStop[][] | null = null;
  const heightOf = (row: TimelineStop[][]) => {
    const ratios = row.flatMap(cell => cell[0]!.ratio === null ? [] : [cell[0]!.ratio]);
    return (room.width - ROW_GAP * (row.length - 1) - SLIP_WIDTH * (row.length - ratios.length)) / ratios.reduce((sum, ratio) => sum + ratio, 0);
  };
  const fits = (row: TimelineStop[][]) => heightOf(row) >= room.height * (row.filter(cell => cell[0]!.ratio !== null).length === 2 ? LOWEST_PAIR : LOWEST);
  const close = () => { if (cells) bands.push({ type: "row", cells, height: heightOf(cells) }); cells = null; };
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]!;
    if (stop.ratio === null) {
      let end = i; while (stops[end]?.ratio === null) end++;
      const next = stops[end]; const row: TimelineStop[][] | null = cells; const slip = stops.slice(i, end);
      if (row && next && slip.length <= SLIP_MAX && row.filter(cell => cell[0]!.ratio === null).length < slips && fits([...row, slip, [next]])) { row.push(slip); i = end - 1; continue; }
      close(); bands.push({ type: "line", stop }); continue;
    }
    if (cells && !fits([...cells, [stop]])) close();
    (cells ??= []).push([stop]);
    if (heightOf(cells) <= room.height) close();
  }
  close();
  return bands;
}

// A part of the timeline under one heading: a month, or neighbouring months
// with few photos, which then share a row. Newest month first.
export interface TimelineSection { months: string[]; bands: TimelineBand[] }

// Months further apart than this keep headings of their own.
const JOIN_MONTHS = 6;
const monthNumber = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5));

// The months laid out in bands. While a month has just one row of photos and
// that has room left, the next month joins it if its first photo fits.
export function timelineSections(months: readonly TimelineMonth[], room: TimelineRoom, ratioOf: (event: CareEvent) => number): TimelineSection[] {
  const sections: TimelineSection[] = [];
  let stops: TimelineStop[] = [];
  const photosOf = (bands: readonly TimelineBand[]) => bands.filter(band => band.type === "row").map(band => band.cells.filter(cell => cell[0]!.ratio !== null).length);
  for (const { month, days } of months) {
    const own = timelineStops(days, ratioOf); const last = sections.at(-1);
    if (last && monthNumber(last.months[0]!) - monthNumber(month) <= JOIN_MONTHS) {
      const before = photosOf(last.bands);
      if (before.length === 1) {
        const joined = [...stops, ...own]; const bands = packTimeline(joined, room);
        if (photosOf(bands)[0]! > before[0]!) { last.months.push(month); last.bands = bands; stops = joined; continue; }
      }
    }
    stops = own; sections.push({ months: [month], bands: packTimeline(own, room) });
  }
  return sections;
}

// "September – December 2026" for the months of a section.
export function monthsLabel(l: Localizer, months: readonly string[]): string {
  const newest = months[0]!; const oldest = months.at(-1)!;
  if (newest === oldest) return monthLabel(l, newest);
  const from = newest.slice(0, 4) === oldest.slice(0, 4) ? l.calendar(oldest, { month: "long" }) : monthLabel(l, oldest);
  return l.t("timeline.range", { from, to: monthLabel(l, newest) });
}
