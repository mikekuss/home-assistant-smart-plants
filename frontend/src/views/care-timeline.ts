// The care timeline: care entries by month and by day. A photo fills its card
// and lends it its colour; entries without photos are rows of a list. The plant page shows it for
// the "With photos" filter, the retired plant page read-only, and the care
// timeline page the entries of all plants, each with a button to its plant.
import { css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { Localizer } from "../localize.js";
import { entryText, thumbnailSize } from "../care-photos.js";
import type { CareEvent, CarePhotos, CarePhotoSize, HomeAssistantLike } from "../types.js";
import { ageLabel, ageText, dayLabel, groupTimeline, isRun, monthLabel, rangeLabel } from "../timeline-model.js";
import type { TimelineDay, TimelineRow, TimelineRun } from "../timeline-model.js";
import { photoTone } from "../photo-tone.js";
import { CARE_COLORS, CARE_ICONS } from "./plant.js";
import "../components/sp-care-photo.js";

// Photo cards flow in rows of one height, each as wide as its photos ask for.
// A card takes a wash of its photo's colour (--tone). Entries without photos
// are list rows; days of them in a row share one card. With room, the month
// stands in a column of its own beside its days.
export const timelineStyles = css`
  .tl { container: timeline / inline-size; padding: 8px 16px 16px; --ph: 280px; --sp-tl-page: var(--ha-card-background, var(--sp-card)); }
  .tl .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
  /* Months are sections for their names, not cards. */
  .tl section.tl-month { margin: 0; padding: 0; border: 0; border-radius: 0; background: none; }
  .tl-month + .tl-month { padding-top: 24px !important; }
  .tl-month-h { position: sticky; top: var(--sp-timeline-sticky, 0px); z-index: 2; margin: 0 0 8px; padding: 8px 0; background: var(--sp-tl-page); font-size: 22px; font-weight: 400; line-height: 1.2; color: var(--sp-text); }
  /* Some languages write months in lower case; as a heading they start tall. */
  .tl-month-h::first-letter { text-transform: uppercase; }
  .tl-year { font-size: 14px; color: var(--sp-text-secondary); }
  .tl-days, .tl-entries { list-style: none; margin: 0; padding: 0; }
  .tl-days { display: flex; flex-direction: column; gap: 20px; }
  .tl-day { min-width: 0; }
  .tl-day-h { margin: 0 0 8px; font-size: 14px; font-weight: 500; line-height: 20px; }
  .tl-age { font-weight: 400; color: var(--sp-text-secondary); }
  .tl-entries { display: flex; flex-direction: column; gap: 12px; }
  .tl-entry, .tl-slim { min-width: 0; }
  .tl-entry:focus { outline: none; }
  .tl-entry:focus-visible { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  .tl-entry.flash { animation: sp-tl-flash 2s ease-out; }
  @keyframes sp-tl-flash { 0%, 35% { box-shadow: 0 0 0 3px var(--sp-primary); } }

  /* An entry with photos: the photos up to the card's edge, the text on their colour. */
  .tl-entry.photo { --surface: color-mix(in srgb, var(--tone, var(--sp-primary)) 26%, var(--ha-card-background, var(--sp-card))); --soft: color-mix(in srgb, var(--sp-text) 82%, var(--surface));
    display: flex; flex-direction: column; overflow: hidden; border-radius: var(--ha-card-border-radius, 12px); background: var(--surface); }
  .tl-photos { display: grid; gap: 3px; flex: none; min-width: 0; grid-template-columns: repeat(var(--rest, 1), minmax(0, 1fr)); }
  .tl-photos button { position: relative; display: block; width: 100%; height: auto; min-width: 0; min-height: 0; aspect-ratio: 1; padding: 0; border: 0; border-radius: 0; overflow: hidden; background: var(--surface); cursor: zoom-in; }
  .tl-photos button:first-child { grid-column: 1 / -1; aspect-ratio: var(--lead, 1); }
  .tl-photos.n2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .tl-photos.n2 button:first-child { grid-column: auto; aspect-ratio: 1; }
  .tl-photos button:focus-visible { outline: 3px solid var(--sp-primary); outline-offset: -3px; }
  .tl-photos sp-care-photo { transition: transform .3s cubic-bezier(.2, 0, 0, 1); }
  @media (hover: hover) { .tl-photos button:hover sp-care-photo { transform: scale(1.025); } }
  .tl-photos.sprouting button.fresh { animation: sp-sprout-in .5s cubic-bezier(.2, .9, .3, 1.3) backwards; animation-delay: calc(var(--i, 0) * 110ms); }
  .tl-body { display: flex; flex-direction: column; gap: 8px; flex: 1; min-width: 0; padding: 12px 14px 14px; }
  .tl-eh { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 8px; min-width: 0; min-height: 36px; }
  .tl-kind { display: inline-flex; align-items: center; gap: 6px; min-width: 0; min-height: 28px; padding: 3px 11px 3px 8px; border-radius: 14px; background: var(--ha-card-background, var(--sp-card)); font-size: 13px; font-weight: 500; line-height: 1.3; }
  .tl-kind ha-icon { --mdc-icon-size: 17px; flex: none; color: color-mix(in srgb, var(--kc) 80%, var(--sp-text)); }
  .tl-title { min-width: 0; overflow-wrap: anywhere; }
  .tl-sub { margin: 0; font-size: 13px; line-height: 1.4; color: var(--soft, var(--sp-text-secondary)); overflow-wrap: anywhere; }
  .tl-note { margin: 0; font-size: 14px; line-height: 1.45; white-space: pre-line; overflow-wrap: anywhere; }
  .tl-entry.photo .tl-note { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 4; overflow: hidden; }
  .tl-entry.menu .tl-eh { margin: -2px -10px -2px 0; }

  /* Entries without photos: rows like the care history's. */
  .tl-row { display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; align-items: start; gap: 12px; padding: 10px 14px; min-height: 60px; }
  .tl-row + .tl-row { border-top: 1px solid var(--divider-color, #e0e0e0); }
  .tl-ic { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: color-mix(in srgb, var(--kc) 16%, transparent); color: color-mix(in srgb, var(--kc) 62%, var(--sp-text)); }
  .tl-ic ha-icon { --mdc-icon-size: 20px; }
  .tl-main { display: flex; flex-direction: column; justify-content: center; gap: 2px; min-width: 0; min-height: 40px; font-size: 14px; }
  .tl-row .tl-title { font-weight: 500; line-height: 20px; }
  .tl-row .tl-sub { line-height: 18px; }
  .tl-row .tl-note { margin-top: 2px; }
  .tl-row time { line-height: 40px; font-size: 13px; color: var(--sp-text-secondary); font-variant-numeric: tabular-nums; }
  .tl-day.quiet { margin-top: -20px; border: solid var(--ha-card-border-color, var(--divider-color, #e0e0e0)); border-width: 1px 1px 0; background: var(--ha-card-background, var(--sp-card)); }
  .tl-day.quiet.first { margin-top: 0; border-start-start-radius: var(--ha-card-border-radius, 12px); border-start-end-radius: var(--ha-card-border-radius, 12px); }
  .tl-day.quiet.last { border-bottom-width: 1px; border-end-start-radius: var(--ha-card-border-radius, 12px); border-end-end-radius: var(--ha-card-border-radius, 12px); }
  .tl-day.quiet .tl-day-h { margin: 0; padding: 10px 14px 0; font-size: 13px; color: var(--sp-text-secondary); }
  .tl-day.quiet .tl-entries { gap: 0; }
  .tl-day.photos .tl-row { border: 1px solid var(--ha-card-border-color, var(--divider-color, #e0e0e0)); border-radius: var(--ha-card-border-radius, 12px); background: var(--ha-card-background, var(--sp-card)); }

  @container timeline (min-width: 560px) {
    .tl-days { flex-flow: row wrap; gap: 24px 16px; }
    .tl-day.photos { flex: calc(var(--r) * 10) 1 calc(var(--ph) * var(--r)); max-width: min(100%, calc(var(--ph) * var(--r) * var(--grow))); display: flex; flex-direction: column; }
    .tl-day.photos .tl-entries { flex: 1; flex-flow: row wrap; gap: 16px; }
    .tl-day.photos .tl-row { flex: 1 0 100%; width: 0; }
    .tl-entry.photo { flex: calc(var(--r) * 10) 1 calc(var(--ph) * var(--r) - 16px); }
    .tl-photos, .tl-photos.n2 { height: var(--ph); grid-template-rows: repeat(var(--rest, 1), minmax(0, 1fr)); grid-template-columns: minmax(0, 1fr); }
    .tl-photos:not(.n1) { grid-template-columns: minmax(0, 1fr) calc((var(--ph) - (var(--rest) - 1) * 3px) / var(--rest)); }
    .tl-photos button, .tl-photos button:first-child, .tl-photos.n2 button:first-child { aspect-ratio: auto; height: 100%; grid-column: auto; }
    .tl-photos button:first-child { grid-row: 1 / -1; }
    .tl-day.quiet { flex: 1 0 100%; display: grid; grid-template-columns: 156px minmax(0, 1fr); margin-top: -25px; }
    .tl-day.quiet.first { margin-top: 0; }
    .tl-day.quiet .tl-day-h { padding: 20px 0 0 14px; white-space: nowrap; }
    /* A photo with no other photos beside it has its text there instead. */
    .tl-day.solo { --ph: 320px; flex: 1 0 100%; max-width: 100%; }
    .tl-day.solo .tl-entry.photo { flex: 0 1 calc(var(--ph) * var(--r) + 300px); flex-direction: row; }
    .tl-day.solo .tl-photos { width: calc(var(--ph) * var(--r)); flex: 0 1 auto; min-width: 0; }
    .tl-day.solo .tl-body { flex: 0 0 300px; padding: 16px 20px 20px; }
    .tl-day.solo .tl-entry.photo .tl-note { font-size: 16px; line-height: 1.5; -webkit-line-clamp: 8; }
  }
  @container timeline (min-width: 860px) {
    .tl section.tl-month { display: grid; grid-template-columns: 148px minmax(0, 1fr); gap: 0 24px; align-items: start; }
    .tl-month + .tl-month { padding-top: 40px !important; }
    .tl-month-h { top: calc(var(--sp-timeline-sticky, 0px) + 16px); padding: 0; font-size: 26px; background: none; overflow-wrap: anywhere; hyphens: auto; }
    /* Some languages write months in lower case; as a heading they start tall. */
  .tl-month-h::first-letter { text-transform: uppercase; }
  .tl-year { display: block; }
  }
  @media (prefers-reduced-motion: reduce) {
    .tl-photos sp-care-photo { transition: none; }
    .tl-photos button:hover sp-care-photo { transform: none; }
    .tl-entry.flash, .tl-photos.sprouting button.fresh { animation: none; }
    .tl-entry.flash { box-shadow: 0 0 0 3px var(--sp-primary); }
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
  return ids.length === 1 ? Math.min(1.5, Math.max(0.9, ratio)) : Math.min(1.3, Math.max(0.8, ratio));
}
// Width of the whole card in photo heights: the leading photo, and the others
// as squares in a column beside it.
const cardRatio = (o: TimelineOptions, ids: readonly string[]): number => leadRatio(o, ids) + (ids.length > 1 ? 1 / (ids.length - 1) : 0);

// The large copy where the leading photo is drawn clearly larger than the
// 640 px one.
function leadVariant(): CarePhotoSize {
  if (typeof window === "undefined") return "thumb2x";
  return Math.min(window.innerWidth, 480) * window.devicePixelRatio > 960 ? "large" : "thumb2x";
}

function photoGrid(o: TimelineOptions, event: CareEvent, ids: readonly string[]): TemplateResult {
  const fresh = o.sprouting?.eventId === event.id ? ids.filter(id => o.sprouting!.photos.has(id)) : [];
  const entry = o.photoEntry?.(event) ?? entryText(o.l, event, o.title(event));
  const small = thumbnailSize(); const lead = leadVariant();
  const plantId = o.plantOf?.(event) ?? o.plantId;
  return html`<div class=${`tl-photos n${Math.min(ids.length, 4)}${fresh.length ? " sprouting" : ""}`} style=${`--lead: ${leadRatio(o, ids).toFixed(3)}; --rest: ${Math.max(1, ids.length - 1)}`}>${repeat(ids, id => id, (id, index) => {
    const meta = o.photos[id];
    return html`<button type="button" class=${fresh.includes(id) ? "fresh" : ""} style=${`--i: ${Math.max(0, fresh.indexOf(id))}`} data-photo=${id}
      aria-label=${o.l.t("care_photos.open", { index: index + 1, count: ids.length, entry })} @click=${(e: Event) => o.onOpen(event, id, e.currentTarget as HTMLElement)}>
      <sp-care-photo .hass=${o.hass} .plantId=${plantId} .eventId=${event.id} .photoId=${id} .version=${meta?.v ?? ""} .thumbhash=${meta?.thumbhash ?? null} .variant=${index ? small : lead}></sp-care-photo></button>`;
  })}</div>`;
}

const kindStyle = (kind: CareEvent["kind"]): string => `--kc: ${CARE_COLORS[kind]}`;

function entryRow(o: TimelineOptions, event: CareEvent, withTime: boolean): TemplateResult {
  const l = o.l;
  const note = noteOf(event); const ids = event.photos ?? [];
  const details = [...event.provenance === "sensor" ? [l.t("care.from_sensor")] : [], ...detailsOf(l, event)];
  const time = withTime ? html`<time datetime=${event.occurred_at}>${l.recordedTime(event.occurred_at)}</time>` : nothing;
  const menu = o.menu?.(event);
  const classes = ["tl-entry", ids.length ? "photo" : "tl-row", menu ? "menu" : "", o.flash === event.id ? "flash" : ""].filter(Boolean).join(" ");
  const header = o.header?.(event);
  const text = note ? html`<p class="tl-note">${note}</p>` : nothing;
  const icon = html`<ha-icon aria-hidden="true" .icon=${CARE_ICONS[event.kind]}></ha-icon>`;
  if (!ids.length) {
    return html`<li class=${classes} style=${kindStyle(event.kind)} data-event=${event.id} data-kind=${event.kind} tabindex="-1"><span class="tl-ic">${icon}</span>
      <div class="tl-main">${header ? html`${header}<p class="tl-sub">${[o.title(event), ...details].join(" · ")}</p>` : html`<span class="tl-title">${o.title(event)}</span>${details.length ? html`<p class="tl-sub">${details.join(" · ")}</p>` : nothing}`}${text}</div><span>${time}${menu ?? nothing}</span></li>`;
  }
  const tone = photoTone(o.photos[ids[0]!]?.thumbhash);
  return html`<li class=${classes} style=${`${kindStyle(event.kind)}; --r: ${cardRatio(o, ids).toFixed(3)}${tone ? `; --tone: ${tone}` : ""}`} data-event=${event.id} data-kind=${event.kind} tabindex="-1">
    ${photoGrid(o, event, ids)}
    <div class="tl-body"><div class="tl-eh">${header ?? nothing}<span class="tl-kind">${icon}<span class="tl-title">${o.title(event)}</span></span>${menu ?? nothing}</div>${text}${details.length ? html`<p class="tl-sub">${details.join(" · ")}</p>` : nothing}</div></li>`;
}

function wateringsRow(o: TimelineOptions, events: CareEvent[]): TemplateResult {
  const text = o.waterings?.(events) ?? o.l.tn(events.length, "timeline.watered_one", "timeline.watered_other");
  return html`<li class="tl-slim tl-row" style=${kindStyle("watering")} data-kind="watering"><span class="tl-ic"><ha-icon aria-hidden="true" .icon=${CARE_ICONS.watering}></ha-icon></span><div class="tl-main"><span class="tl-title">${text}</span>${o.waterings ? html`<p class="tl-sub">${o.l.t("care_kind.watering")}</p>` : nothing}</div></li>`;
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
  return html`<span class="tl-date">${text}${age ? html`<span class="tl-age" aria-hidden="true">&nbsp;· ${age}</span><span class="sr-only">, ${ageLabel(o.l, o.acquiredAt, date!)}</span>` : nothing}</span>`;
}

// The entries of a day that have photos; none for a run of waterings.
const photoEntries = (item: TimelineDay | TimelineRun | undefined): CareEvent[] =>
  !item || isRun(item) ? [] : item.rows.flatMap(r => r.type === "entry" && r.event.photos?.length ? [r.event] : []);

function day(o: TimelineOptions, days: readonly (TimelineDay | TimelineRun)[], index: number): TemplateResult {
  const item = days[index]!; const photos = photoEntries(item);
  const before = index > 0 ? photoEntries(days[index - 1]).length : null;
  const after = index < days.length - 1 ? photoEntries(days[index + 1]).length : null;
  const cls = photos.length ? `tl-day photos${photos.length === 1 && !before && !after ? " solo" : ""}` : `tl-day quiet${before === 0 ? "" : " first"}${after === 0 ? "" : " last"}`;
  const style = photos.length ? `--r: ${photos.reduce((sum, event) => sum + cardRatio(o, event.photos!), 0).toFixed(3)}; --grow: ${photos.some(event => event.photos!.length > 1) ? 1.7 : 1.5}` : "";
  const run = isRun(item); const date = run ? item.run.length === 1 ? item.run[0]!.date : null : item.date;
  const text = run ? rangeLabel(o.l, item) : dayLabel(o.l, item.date);
  const rows = run ? wateringsRow(o, item.run.flatMap(d => d.rows.flatMap(r => r.type === "waterings" ? r.events : [r.event])))
    : item.rows.map(r => row(o, r, item.rows.length > 1));
  return html`<li class=${cls} style=${style}>${heading(o.level + 1, "tl-day-h", dateText(o, text, date))}<ul class="tl-entries">${rows}</ul></li>`;
}

// "December 2026" with the year apart, so it can stand back.
function monthText(label: string, year: string): unknown {
  return label.endsWith(` ${year}`) ? html`${label.slice(0, -year.length)}<span class="tl-year">${year}</span>` : label;
}

export function renderCareTimeline(o: TimelineOptions): TemplateResult {
  const months = groupTimeline(o.events);
  return html`<div class="tl">${months.map(month => {
    const label = monthLabel(o.l, month.month);
    return html`<section class="tl-month" aria-label=${label}>${heading(o.level, "tl-month-h", monthText(label, month.month.slice(0, 4)))}
      <ol class="tl-days">${month.days.map((_, index) => day(o, month.days, index))}</ol></section>`;
  })}</div>`;
}
