// The care timeline: care entries along a line, newest first, by month and by
// day. Each entry has its place on the line, marked with the circle of its
// care kind. A photo fills its card and lends it its colour; an entry without
// one stays small. The plant page shows it for the "With photos" filter, the
// retired plant page read-only, and the care timeline page the entries of all
// plants, each with a button to its plant.
import { css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { Localizer } from "../localize.js";
import { entryText, thumbnailSize } from "../care-photos.js";
import type { CareEvent, CarePhotos, CarePhotoSize, HomeAssistantLike } from "../types.js";
import { ageLabel, ageText, dayLabel, groupTimeline, isPlainWatering, isRun, monthLabel, monthsLabel, rangeLabel, timelineSections } from "../timeline-model.js";
import type { TimelineBand, TimelineDay, TimelineRoom, TimelineRow, TimelineRun, TimelineStop } from "../timeline-model.js";
import { photoTone } from "../photo-tone.js";
import { CARE_COLORS, CARE_ICONS } from "./plant.js";
import "../components/sp-care-photo.js";

// One line runs from the first month to the last entry. --tl-lead is the room
// left of the entries: the circles on the line and, where there is space, the
// dates in a column before it.
export const timelineStyles = css`
  .tl, .tl-tail { container: timeline / inline-size; --tl-line: color-mix(in srgb, var(--sp-primary) 30%, var(--divider-color, #e0e0e0)); }
  .tl { padding: 8px 16px 24px; --sp-tl-page: var(--ha-card-background, var(--sp-card)); }
  .tl .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  .tl > *, .tl-tail > * { --tl-lead: 52px; }
  .tl .tl-month { position: relative; margin: 0; padding: 0 0 0 var(--tl-lead); border: 0; border-radius: 0; background: none; }
  .tl-month::before { content: ""; position: absolute; top: 0; bottom: 0; inset-inline-start: calc(var(--tl-date, 0px) + 19px); width: 2px; background: var(--tl-line); }
  .tl-month:first-child::before { top: 22px; }
  /* With nothing after it the line runs out. */
  .tl-month:last-child::before { -webkit-mask: linear-gradient(#000 calc(100% - 64px), transparent); mask: linear-gradient(#000 calc(100% - 64px), transparent); }
  .tl-month-h { position: sticky; top: var(--sp-timeline-sticky, 0px); z-index: 2; margin: 0 0 8px calc(var(--tl-lead) * -1); padding: 8px 0 8px var(--tl-lead); background: var(--sp-tl-page); font-size: 22px; font-weight: 400; line-height: 28px; color: var(--sp-text); }
  .tl-month + .tl-month .tl-month-h { margin-top: 0; }
  /* The line passes the heading too, which hides it while it sticks. */
  .tl-month-h::before { content: ""; position: absolute; top: 0; bottom: 0; inset-inline-start: calc(var(--tl-date, 0px) + 19px); width: 2px; background: var(--tl-line); }
  .tl-month:first-child .tl-month-h::before { top: 22px; }
  .tl-month-h::after { content: ""; position: absolute; top: 16px; inset-inline-start: calc(var(--tl-date, 0px) + 14px); box-sizing: border-box; width: 12px; height: 12px; border: 3px solid var(--sp-primary); border-radius: 50%; background: var(--sp-tl-page); }
  /* Some languages write months in lower case; as a heading they start tall. */
  .tl-month-h > span { display: inline-block; }
  .tl-month-h > span::first-letter { text-transform: uppercase; }
  .tl-month-h .tl-year { font-size: 14px; color: var(--sp-text-secondary); }
  .tl-days, .tl-entries { list-style: none; margin: 0; padding: 0; }
  .tl-days { padding-bottom: 28px; }
  .tl-month:last-child .tl-days { padding-bottom: 0; }
  .tl-day { position: relative; min-width: 0; padding-bottom: 14px; }
  .tl-day:has(.photo) { padding-bottom: 24px; }
  .tl-day:last-child { padding-bottom: 0; }
  .tl-day-h { height: 20px; font-size: 13px; font-weight: 500; line-height: 20px; color: var(--sp-text-secondary); }
  .tl-day:has(.photo) .tl-day-h { color: var(--sp-text); }
  .tl-age { font-weight: 400; color: var(--sp-text-secondary); }
  .tl-entries { display: flex; flex-direction: column; gap: 6px; }
  .tl-entry, .tl-slim { position: relative; min-width: 0; }
  .tl-entry.photo:not(:first-child) { margin-top: 8px; }
  .tl-entry.photo:not(:last-child) { margin-bottom: 10px; }

  /* The circle of the care kind, on the line. */
  .tl-ic { position: absolute; top: 0; inset-inline-start: calc(var(--tl-lead) * -1 + var(--tl-date, 0px)); display: grid; place-items: center; width: 40px; height: 40px; }
  .tl-ic::before { content: ""; grid-area: 1 / 1; width: var(--dot, 36px); height: var(--dot, 36px); border-radius: 50%; background: color-mix(in srgb, var(--kc, var(--sp-primary)) var(--fill, 18%), var(--sp-tl-page)); box-shadow: 0 0 0 4px var(--sp-tl-page); }
  .tl-ic ha-icon { grid-area: 1 / 1; --mdc-icon-size: var(--glyph, 19px); color: color-mix(in srgb, var(--kc) 62%, var(--sp-text)); }
  .tl-day > .tl-entries > li:first-child > .tl-ic { top: -12px; }

  /* An entry with photos: the photos up to the card's edge, the text below on their colour. */
  .tl-entry.photo, .tl-entry.major { --dot: 40px; --glyph: 21px; --fill: 24%; }
  /* A note has no colour of its own: with a photo it takes the photo's. */
  .tl-entry.photo[data-kind="note"] { --kc: var(--tone, var(--sp-text-secondary)); --fill: 34%; }
  .tl-card { --surface: color-mix(in srgb, var(--tone, color-mix(in srgb, var(--sp-text-secondary) 40%, var(--ha-card-background, var(--sp-card)))) 28%, var(--ha-card-background, var(--sp-card))); --soft: color-mix(in srgb, var(--sp-text) 82%, var(--surface));
    overflow: hidden; border-radius: var(--ha-card-border-radius, 12px); background: var(--surface); }
  .tl-entry.photo { padding-top: 6px; }
  .tl-entry:focus { outline: none; }
  .tl-entry:focus-visible .tl-card, .tl-entry:focus-visible .tl-main { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  .tl-row .tl-main { border-radius: 10px; }
  .tl-entry.flash .tl-card, .tl-entry.flash .tl-main { animation: sp-tl-flash 2s ease-out; }
  @keyframes sp-tl-flash { 0%, 35% { box-shadow: 0 0 0 3px var(--sp-primary); } }
  .tl-photos { display: grid; gap: 3px; min-width: 0; grid-template-columns: repeat(var(--rest, 1), minmax(0, 1fr)); }
  .tl-photos button { position: relative; display: block; width: 100%; height: auto; min-width: 0; min-height: 0; aspect-ratio: 1; padding: 0; border: 0; border-radius: 0; overflow: hidden; background: var(--surface); cursor: zoom-in; }
  .tl-photos button:first-child { grid-column: 1 / -1; aspect-ratio: max(var(--lead, 1), .9); }
  .tl-photos.n2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tl-photos.n2 button:first-child { grid-column: auto; aspect-ratio: 1; }
  .tl-photos button:focus-visible { outline: 3px solid var(--sp-primary); outline-offset: -3px; }
  .tl-photos sp-care-photo { transition: transform .3s cubic-bezier(.2, 0, 0, 1); }
  @media (hover: hover) { .tl-photos button:hover sp-care-photo { transform: scale(1.025); } }
  .tl-photos.sprouting button.fresh { animation: sp-sprout-in .5s cubic-bezier(.2, .9, .3, 1.3) backwards; animation-delay: calc(var(--i, 0) * 110ms); }
  .tl-body { display: flex; flex-direction: column; gap: 4px; min-width: 0; padding: 10px 14px 14px; }

  /* What the entry is: its plant, its kind, and what was used. */
  .tl-line { display: flex; flex-wrap: wrap; align-items: center; column-gap: 10px; min-width: 0; min-height: 32px; }
  .tl-top { display: flex; align-items: flex-start; justify-content: space-between; margin-inline-end: -10px; }
  .tl-top .tl-line { flex: 1; }
  .tl-top .icon-btn { flex: none; margin-block: -4px; }
  .tl-title { min-width: 0; font-size: 15px; font-weight: 500; line-height: 20px; overflow-wrap: anywhere; }
  .tl-sub { margin: 0; font-size: 14px; line-height: 20px; color: var(--soft, var(--sp-text-secondary)); overflow-wrap: anywhere; }
  .tl-line time { font-size: 13px; color: var(--soft, var(--sp-text-secondary)); font-variant-numeric: tabular-nums; }
  .tl-note { margin: 0; max-width: 68ch; font-size: 14px; line-height: 1.45; white-space: pre-line; overflow-wrap: anywhere; }
  .tl-card .tl-note { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }

  /* Entries without photos: one line, and the note below it. */
  .tl-row { min-height: 40px; }
  .tl-row .tl-main { padding: 4px 0; }
  .tl-row .tl-line { min-height: 32px; }
  /* A new pot or a cut changes the plant: a little more weight than the rest. */
  .tl-entry.major .tl-main { width: fit-content; max-width: 100%; box-sizing: border-box; padding: 6px 16px 8px 14px; background: color-mix(in srgb, var(--kc) 9%, var(--ha-card-background, var(--sp-card))); border-radius: var(--ha-card-border-radius, 12px); }
  .tl-entry.major:not(:first-child) { margin-top: 4px; }
  .tl-slim { --dot: 28px; --glyph: 16px; --fill: 14%; }
  .tl-slim .tl-title { font-size: 14px; font-weight: 400; }
  .tl-slim .tl-sub { font-size: 13px; }

  /* Wider than a phone: photos that follow each other stand side by side, on a
     branch of the line that carries the circle and the date of each. */
  .tl.wide .tl-month, .tl-tail > * { max-width: 1240px; margin-inline: auto; }
  .tl-bands { display: flex; flex-direction: column; gap: 24px; padding-bottom: 36px; }
  .tl-month:last-child .tl-bands { padding-bottom: 0; }
  .tl-band, .tl-lines, .tl-slip ol { list-style: none; margin: 0; padding: 0; }
  .tl-lines { display: flex; flex-direction: column; gap: 6px; }
  .tl-band { display: flex; gap: 16px; }
  .tl-band > li { position: relative; display: flex; flex-direction: column; min-width: 0; }
  .tl.wide .tl-band > .tl-entry { flex: var(--r) var(--r) 0; padding: 0; margin: 0; }
  .tl-band > .tl-slip { flex: 0 0 170px; }
  .tl-slip ol { display: flex; flex-direction: column; gap: 16px; }
  .tl-band > li:not(:last-child)::before { content: ""; position: absolute; top: 19px; inset-inline: 0 -16px; height: 2px; background: var(--tl-line); }
  .tl.wide .tl-day-h { position: relative; display: flex; align-items: center; height: 40px; padding: 0; }
  .tl.wide .tl-day-h .tl-date { padding-inline-end: 10px; background: var(--sp-tl-page); white-space: nowrap; }
  .tl.wide .photo > .tl-day-h { color: var(--sp-text); }
  .tl-band > li:not(:first-child) .tl-day-h { padding-inline-start: 40px; }
  .tl-band > li:not(:first-child) .tl-day-h .tl-date { padding-inline-start: 8px; }
  .tl-band > li:not(:first-child) .tl-ic { inset-inline-start: 0; z-index: 1; }
  .tl-band .tl-card { flex: 1; }
  .tl-band .tl-photos { width: 100%; aspect-ratio: var(--r); max-height: var(--cap); grid-template-rows: repeat(var(--rest, 1), minmax(0, 1fr)); grid-template-columns: minmax(0, 1fr); }
  .tl-band .tl-photos:not(.n1) { grid-template-columns: calc((100% - 3px) * var(--lead) / var(--r)) minmax(0, 1fr); }
  .tl-band .tl-photos button, .tl-band .tl-photos button:first-child { aspect-ratio: auto; height: 100%; grid-column: auto; }
  .tl-band .tl-photos button:first-child { grid-row: 1 / -1; }
  .tl-band .tl-body { padding: 10px 16px 16px; }
  /* Small entries within a row: their circle on the branch, the words below. */
  .tl-slip .tl-main { padding: 0; }
  .tl-slip .tl-line { min-height: 0; column-gap: 8px; }
  .tl-slip .tl-line > :first-child { flex: 1 0 100%; }
  .tl-slip .tl-note { margin-top: 4px; }
  /* Small entries between the rows: date, then words, on one line. */
  .tl-lines .tl-row { display: grid; grid-template-columns: 136px minmax(0, 1fr); align-items: start; }
  .tl-lines .tl-main { padding: 4px 0; }
  .tl-lines .tl-day-h + .tl-main { min-width: 0; }
  .tl-lines .tl-entry.major .tl-main { margin-inline-start: -14px; padding: 4px 16px 4px 14px; }
  .tl-lines .tl-entry.major:not(:first-child) { margin-top: 0; }
  @media (prefers-reduced-motion: reduce) {
    .tl-photos sp-care-photo { transition: none; }
    .tl-photos button:hover sp-care-photo { transform: none; }
    .tl-entry.flash .tl-card, .tl-entry.flash .tl-main, .tl-photos.sprouting button.fresh { animation: none; }
    .tl-entry.flash .tl-card, .tl-entry.flash .tl-main { box-shadow: 0 0 0 3px var(--sp-primary); }
  }
`;

export interface TimelineOptions {
  l: Localizer;
  hass: HomeAssistantLike | undefined;
  plantId: string;
  // The plant of an entry, when the entries are of several plants.
  plantOf?: ((event: CareEvent) => string) | undefined;
  // What stands before the entry's kind, such as a button to its plant.
  header?: ((event: CareEvent) => TemplateResult) | undefined;
  // How a photo button names its entry; by default "Repotting on 5 Dec".
  photoEntry?: ((event: CareEvent) => string) | undefined;
  // The text of a row of plain waterings; by default "Watered 3×";
  // with it the row names the kind itself.
  waterings?: ((events: CareEvent[]) => string) | undefined;
  // The entries to show, newest first.
  events: readonly CareEvent[];
  photos: CarePhotos;
  // The plant's acquisition date, for its age on each day.
  acquiredAt: string | null | undefined;
  // How an entry is named ("Repotting", a care task's name).
  title: (event: CareEvent) => string;
  onOpen: (event: CareEvent, photoId: string, trigger: HTMLElement) => void;
  // The entry's options menu; none on a read-only timeline.
  menu?: ((event: CareEvent) => TemplateResult) | undefined;
  // The room there is; from TIMELINE_WIDE on, photos stand side by side.
  room?: TimelineRoom | null | undefined;
  // The level of the month headings; days are one level below.
  level: number;
  // An entry just saved, highlighted for a moment.
  flash?: string | null | undefined;
  // The photos just added to an entry, which sprout in once.
  sprouting?: { eventId: string | null; photos: ReadonlySet<string> } | undefined;
}

// What was used and where, without field names: "Liquid fertilizer · 5 mL".
function detailsOf(l: Localizer, event: CareEvent): string[] {
  const { note: _note, text: _text, amount, unit, ...rest } = event.payload;
  const quantity = [typeof amount === "number" ? l.number(amount) : amount, unit].filter(Boolean).join(" ");
  return [...Object.values(rest).filter(value => value !== null && value !== "").map(String), ...quantity ? [quantity] : []];
}

function noteOf(event: CareEvent): string {
  const { note, text } = event.payload;
  return typeof note === "string" && note.trim() ? note : typeof text === "string" && text.trim() ? text : "";
}

// Width to height of the leading photo as the card shows it: close to the
// photo's own, without extremes that would leave no room for the text.
function leadRatio(o: TimelineOptions, ids: readonly string[]): number {
  const meta = o.photos[ids[0]!];
  const ratio = meta && meta.w > 0 && meta.h > 0 ? meta.w / meta.h : 1;
  return ids.length === 1 ? Math.min(1.5, Math.max(0.8, ratio)) : Math.min(1.3, Math.max(0.8, ratio));
}
// The room left of the entries, for the line and its circles.
const LEAD = 52;
export const TIMELINE_WIDE = 560;
// Width to height of all photos of an entry side by side: the leading one,
// and the others in a column beside it.
function photosRatio(o: TimelineOptions, ids: readonly string[]): number {
  const lead = leadRatio(o, ids);
  if (ids.length === 1) return lead;
  return lead + (ids.length === 2 ? leadRatio(o, [ids[1]!]) : 1 / (ids.length - 1));
}

// Where an entry stands on a wide timeline: its date, and how large its
// photos are drawn.
interface Spot { when: TemplateResult; photoWidth?: number; cap?: number }

// The large copy where the leading photo is drawn clearly larger than the
// 640 px one.
function leadVariant(spot?: Spot): CarePhotoSize {
  if (typeof window === "undefined") return "thumb2x";
  return (spot?.photoWidth ?? Math.min(window.innerWidth, 480)) * window.devicePixelRatio > (spot ? 560 : 960) ? "large" : "thumb2x";
}

function photoGrid(o: TimelineOptions, event: CareEvent, ids: readonly string[], spot?: Spot): TemplateResult {
  const fresh = o.sprouting?.eventId === event.id ? ids.filter(id => o.sprouting!.photos.has(id)) : [];
  const entry = o.photoEntry?.(event) ?? entryText(o.l, event, o.title(event));
  const lead = leadVariant(spot); const small = spot && ids.length === 2 ? lead : thumbnailSize();
  const plantId = o.plantOf?.(event) ?? o.plantId;
  return html`<div class=${`tl-photos n${Math.min(ids.length, 4)}${fresh.length ? " sprouting" : ""}`} style=${`--lead: ${leadRatio(o, ids).toFixed(3)}; --rest: ${Math.max(1, ids.length - 1)}`}>${repeat(ids, id => id, (id, index) => {
    const meta = o.photos[id];
    return html`<button type="button" class=${fresh.includes(id) ? "fresh" : ""} style=${`--i: ${Math.max(0, fresh.indexOf(id))}`} data-photo=${id}
      aria-label=${o.l.t("care_photos.open", { index: index + 1, count: ids.length, entry })} @click=${(e: Event) => o.onOpen(event, id, e.currentTarget as HTMLElement)}>
      <sp-care-photo .hass=${o.hass} .plantId=${plantId} .eventId=${event.id} .photoId=${id} .version=${meta?.v ?? ""} .thumbhash=${meta?.thumbhash ?? null} .variant=${index ? small : lead}></sp-care-photo></button>`;
  })}</div>`;
}

// Care that changes the plant itself.
const MAJOR: ReadonlySet<CareEvent["kind"]> = new Set(["repotting", "pruning"]);
const station = (kind: CareEvent["kind"]): TemplateResult => html`<span class="tl-ic"><ha-icon aria-hidden="true" .icon=${CARE_ICONS[kind]}></ha-icon></span>`;
const kindStyle = (kind: CareEvent["kind"]): string => `--kc: ${CARE_COLORS[kind]}`;

function entryRow(o: TimelineOptions, event: CareEvent, withTime: boolean, spot?: Spot): TemplateResult {
  const l = o.l;
  const note = noteOf(event); const ids = event.photos ?? [];
  const details = [...event.provenance === "sensor" ? [l.t("care.from_sensor")] : [], ...detailsOf(l, event)];
  const time = withTime ? html`<time datetime=${event.occurred_at}>${l.recordedTime(event.occurred_at)}</time>` : nothing;
  const menu = o.menu?.(event);
  const classes = ["tl-entry", ids.length ? "photo" : "tl-row", !ids.length && MAJOR.has(event.kind) ? "major" : "", !ids.length && isPlainWatering(event) ? "tl-slim" : "", menu ? "menu" : "", o.flash === event.id ? "flash" : ""].filter(Boolean).join(" ");
  const header = o.header?.(event);
  const text = note ? html`<p class="tl-note">${note}</p>` : nothing;
  const sub = [...header ? [o.title(event)] : [], ...details].join(" · ");
  const words = html`<div class="tl-line">${header ?? html`<span class="tl-title">${o.title(event)}</span>`}${sub ? html`<p class="tl-sub">${sub}</p>` : nothing}${time}</div>`;
  const line = menu ? html`<div class="tl-top">${words}${menu}</div>` : words;
  if (!ids.length) {
    return html`<li class=${classes} style=${kindStyle(event.kind)} data-event=${event.id} data-kind=${event.kind} tabindex="-1">${station(event.kind)}${spot?.when ?? nothing}<div class="tl-main">${line}${text}</div></li>`;
  }
  const tone = photoTone(o.photos[ids[0]!]?.thumbhash);
  return html`<li class=${classes} style=${`${event.kind === "note" ? "" : `${kindStyle(event.kind)}; `}${tone ? `--tone: ${tone}; ` : ""}${spot ? `--r: ${photosRatio(o, ids).toFixed(3)}; --cap: ${Math.round(spot.cap ?? 0)}px` : ""}`} data-event=${event.id} data-kind=${event.kind} tabindex="-1">${station(event.kind)}${spot?.when ?? nothing}
    <div class="tl-card">${photoGrid(o, event, ids, spot)}<div class="tl-body">${line}${text}</div></div></li>`;
}

function wateringsRow(o: TimelineOptions, events: CareEvent[], spot?: Spot): TemplateResult {
  const text = o.waterings?.(events) ?? o.l.tn(events.length, "timeline.watered_one", "timeline.watered_other");
  return html`<li class="tl-slim tl-row" style=${kindStyle("watering")} data-kind="watering">${station("watering")}${spot?.when ?? nothing}<div class="tl-main"><div class="tl-line"><span class="tl-title">${text}</span>${o.waterings ? html`<p class="tl-sub">${o.l.t("care_kind.watering")}</p>` : nothing}</div></div></li>`;
}

function row(o: TimelineOptions, item: TimelineRow, withTime: boolean): TemplateResult {
  return item.type === "waterings" ? wateringsRow(o, item.events) : entryRow(o, item.event, withTime);
}

function heading(level: number, cls: string, content: unknown): TemplateResult {
  return html`<div class=${cls} role="heading" aria-level=${String(level)}>${content}</div>`;
}

function dateText(o: TimelineOptions, text: string, date: string | null): TemplateResult {
  const age = date ? ageText(o.l, o.acquiredAt, date) : "";
  // "1 y 3 m" reads badly aloud; screen readers get the full words.
  return html`<span class="tl-date">${text}${age ? html`<span class="tl-age" aria-hidden="true"><span class="sep">&nbsp;· </span>${age}</span><span class="sr-only">, ${ageLabel(o.l, o.acquiredAt, date!)}</span>` : nothing}</span>`;
}

function dayHeading(o: TimelineOptions, item: TimelineDay | TimelineRun): TemplateResult {
  const run = isRun(item); const date = run ? item.run.length === 1 ? item.run[0]!.date : null : item.date;
  return heading(o.level + 1, "tl-day-h", dateText(o, run ? rangeLabel(o.l, item) : dayLabel(o.l, item.date), date));
}

function day(o: TimelineOptions, item: TimelineDay | TimelineRun): TemplateResult {
  const rows = isRun(item) ? wateringsRow(o, item.run.flatMap(d => d.rows.flatMap(r => r.type === "waterings" ? r.events : [r.event])))
    : item.rows.map(r => row(o, r, item.rows.length > 1));
  return html`<li class="tl-day">${dayHeading(o, item)}<ul class="tl-entries">${rows}</ul></li>`;
}

function stopRow(o: TimelineOptions, stop: TimelineStop, size?: { height: number; cap: number }): TemplateResult {
  const when = dayHeading(o, stop.day); const row = stop.row;
  if (row.type === "waterings") return wateringsRow(o, row.events, { when });
  const ids = row.event.photos ?? [];
  // A row that isn't full is stretched, its photos cropped at the cap.
  const spot = ids.length && size ? { when, cap: size.cap, photoWidth: size.height * Math.max(leadRatio(o, ids), 1) } : { when };
  return entryRow(o, row.event, !isRun(stop.day) && stop.day.rows.length > 1, spot);
}

// The bands of a section; small entries in a row share one list.
function bandsOf(o: TimelineOptions, bands: readonly TimelineBand[], room: TimelineRoom): TemplateResult {
  const groups: (Extract<TimelineBand, { type: "row" }> | TimelineStop[])[] = [];
  for (const band of bands) {
    const last = groups.at(-1);
    if (band.type === "row") groups.push(band);
    else if (Array.isArray(last)) last.push(band.stop);
    else groups.push([band.stop]);
  }
  return html`<div class="tl-bands">${groups.map(group => Array.isArray(group)
    ? html`<ol class="tl-lines">${group.map(stop => stopRow(o, stop))}</ol>`
    : html`<ol class="tl-band">${group.cells.map(cell => cell[0]!.ratio === null
      ? html`<li class="tl-slip"><ol>${cell.map(stop => stopRow(o, stop))}</ol></li>`
      : stopRow(o, cell[0]!, { height: group.height, cap: room.height * 1.12 }))}</ol>`)}</div>`;
}

// "December 2026" with the year apart, so it can stand back.
function monthText(label: string, year: string): unknown {
  return label.endsWith(` ${year}`) ? html`<span>${label.slice(0, -year.length - 1)}</span> <span class="tl-year">${year}</span>` : html`<span>${label}</span>`;
}

export function renderCareTimeline(o: TimelineOptions): TemplateResult {
  const months = groupTimeline(o.events);
  const section = (label: string, month: string, content: TemplateResult) => html`<section class="tl-month" aria-label=${label}>${heading(o.level, "tl-month-h", monthText(label, month.slice(0, 4)))}
      ${content}</section>`;
  if (o.room && o.room.width >= TIMELINE_WIDE) {
    const room = { width: o.room.width - LEAD, height: o.room.height };
    return html`<div class="tl wide">${timelineSections(months, room, event => photosRatio(o, event.photos!)).map(({ months: of, bands }) => section(monthsLabel(o.l, of), of[0]!, bandsOf(o, bands, room)))}</div>`;
  }
  return html`<div class="tl">${months.map(month => section(monthLabel(o.l, month.month), month.month, html`<ol class="tl-days">${month.days.map(item => day(o, item))}</ol>`))}</div>`;
}
