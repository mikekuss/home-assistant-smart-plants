// Photos on care entries as the plant page and the retired plant page show
// them: square thumbnails under a history row, one thumbnail at the end of a
// Recent care row, and in the care form the photos picked or stored for the
// entry with the Add photo tile.
import { css, html, nothing, svg } from "lit";
import type { TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { Localizer } from "../localize.js";
import { entryText, thumbnailSize } from "../care-photos.js";
import type { PhotoSource } from "../care-photos.js";
import type { CareEvent, CarePhotos, HomeAssistantLike } from "../types.js";
import "../components/sp-care-photo.js";

export const carePhotoStyles = css`
  .photo-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 64px)); gap: 6px; margin-top: 8px; }
  .photo-grid button.thumb, .li button.recent-thumb, .photo-previews .preview { position: relative; display: block; width: 100%; aspect-ratio: 1; padding: 0; border: 0; border-radius: 8px; overflow: hidden; background: transparent; cursor: pointer; min-width: 0; }
  .li button.recent-thumb { width: 40px; height: 40px; flex: none; }
  @media (max-width: 600px) { .li button.recent-thumb { width: 44px; height: 44px; } }
  .photo-grid button.thumb { min-height: 44px; }
  button.thumb:focus-visible, button.recent-thumb:focus-visible { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  .thumb sp-care-photo, .recent-thumb sp-care-photo { border-radius: inherit; }
  .recent-thumb .more { position: absolute; inset: 0; display: grid; place-items: center; background: rgba(0, 0, 0, .5); color: #fff; font-size: 13px; font-weight: 500; }
  .photo-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .photo-field > .small { margin: 0; }
  /* Four tiles to a row, three on a phone. The 12 px gap keeps the 44 px
     targets that overhang a photo apart from its neighbour's, and focus
     rings clear of the next tile. */
  ul.photo-previews { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px;
    /* Plant colours from the theme: darker on a light card, lighter on a dark one. */
    --sp-leaf: color-mix(in srgb, var(--sp-success) 75%, var(--sp-text));
    --sp-leaf-light: color-mix(in srgb, var(--sp-success) 55%, var(--sp-card));
    --sp-leaf-wash: color-mix(in srgb, var(--sp-success) 12%, transparent);
    --sp-soil: color-mix(in srgb, #9c6a3a 75%, var(--sp-text));
    --sp-warn-line: color-mix(in srgb, var(--sp-warning) 70%, var(--sp-text)); }
  .photo-previews li { position: relative; margin: 0; }
  /* Three larger photos to a row on a phone: the 44 px remove target then
     ends short of the middle of a photo, which opens it. */
  @media (max-width: 600px) { ul.photo-previews { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
  /* Add photo: a dashed tile the size of a photo. */
  .photo-previews li.photo-add { display: block; }
  .photo-previews .add-tile { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; width: 100%; aspect-ratio: 1; margin: 0; padding: 4px;
    border: 1px dashed var(--sp-text-secondary); border-radius: 8px; color: color-mix(in srgb, var(--sp-primary) 70%, var(--sp-text)); font-size: 13px; font-weight: 500; line-height: 1.25; text-align: center; cursor: pointer; transition: background-color .15s ease; }
  .photo-previews .add-tile ha-icon { --mdc-icon-size: 24px; }
  .photo-previews .add-tile:hover { background: color-mix(in srgb, var(--sp-primary) 8%, transparent); }
  .photo-previews .add-tile:focus-within { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  .photo-previews .add-tile.disabled { opacity: .5; cursor: default; background: transparent; }
  .photo-previews .preview { cursor: default; background: color-mix(in srgb, var(--sp-primary) 12%, transparent); }
  /* A prepared photo comes into focus once, when its preview first shows. */
  .photo-previews img { width: 100%; height: 100%; object-fit: cover; display: block; transition: filter .3s ease;
    animation: sp-photo-in .5s ease backwards, sp-photo-focus .9s ease backwards; }
  .photo-previews .removed .preview { opacity: .35; }
  .photo-previews .uploading img { filter: saturate(.75) brightness(.92); }
  .photo-previews .failed .preview { outline: 2px solid var(--sp-warn-line); outline-offset: -2px; }
  .photo-previews .failed .flag { position: absolute; left: 5px; top: 5px; display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--sp-warn-line); color: var(--sp-card); }
  .photo-previews .failed .flag ha-icon { --mdc-icon-size: 16px; }
  /* A photo being prepared: a seedling on a leaf-green wash that sways gently. */
  .photo-previews li.preparing { animation: sp-tile-in .35s cubic-bezier(.2, .9, .3, 1.2) backwards; }
  .photo-previews .preparing .preview { background: var(--sp-leaf-wash); display: grid; place-items: center; }
  .photo-previews .sprout { width: 46px; height: 46px; overflow: visible; }
  .photo-previews .sprout .stem { stroke: var(--sp-leaf); stroke-width: 3; fill: none; stroke-linecap: round; }
  .photo-previews .sprout .soil { fill: var(--sp-soil); opacity: .55; }
  .photo-previews .sprout .lf { fill: var(--sp-leaf); }
  .photo-previews .sprout .lf2 { fill: var(--sp-leaf-light); }
  .photo-previews .sprout .plant { transform-origin: 23px 40px; animation: sp-sway 1.8s ease-in-out infinite; }
  .photo-previews .sprout .l1 { transform-origin: 23px 24px; animation: sp-unfold-l 1.8s ease-in-out infinite; }
  .photo-previews .sprout .l2 { transform-origin: 23px 20px; animation: sp-unfold-r 1.8s ease-in-out infinite; }
  /* Upload progress as a vine growing along the bottom of the photo. It sits
     on a dark fade over the photo, so its light colours suit either theme. */
  .photo-previews .vine { position: absolute; left: 0; right: 0; bottom: 0; height: 22px; background: linear-gradient(to top, rgba(0, 0, 0, .42), rgba(0, 0, 0, 0)); }
  .photo-previews .vine svg { position: absolute; left: 4px; bottom: 3px; width: calc(100% - 8px); height: 16px; overflow: visible; }
  .photo-previews .vine .track { stroke: rgba(255, 255, 255, .35); stroke-width: 2.5; fill: none; stroke-linecap: round; }
  .photo-previews .vine .grow { stroke: color-mix(in srgb, var(--sp-success) 45%, #fff); stroke-width: 3; fill: none; stroke-linecap: round; transition: stroke-dashoffset .12s linear; }
  .photo-previews .vine .vl { fill: color-mix(in srgb, var(--sp-success) 30%, #fff); transform: scale(0); transition: transform .35s cubic-bezier(.2, .9, .3, 1.5); }
  .photo-previews .vine .vl.on { transform: scale(1); }
  .photo-previews .failed .vine .grow { stroke: color-mix(in srgb, var(--sp-warning) 55%, #fff); }
  .photo-previews .failed .vine .vl { fill: color-mix(in srgb, var(--sp-warning) 70%, #fff); }
  .photo-previews .failed .vine .vl.on { transform: scale(1) rotate(35deg); }
  .photo-previews .pct { position: absolute; left: 0; right: 0; top: 6px; text-align: center; font-size: 11px; font-weight: 700; color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, .6); }
  /* An uploaded photo: a leaf badge pops in and a green ring fades. */
  .photo-previews .badge { position: absolute; right: 5px; top: 5px; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 50%; background: color-mix(in srgb, var(--sp-success) 85%, #000); color: #fff;
    animation: sp-pop .5s cubic-bezier(.2, .9, .3, 1.6) backwards; }
  .photo-previews .badge ha-icon { --mdc-icon-size: 17px; }
  .photo-previews .done .preview::after { content: ""; position: absolute; inset: 0; border-radius: 8px; box-shadow: inset 0 0 0 2px var(--sp-success); animation: sp-ring 1.1s ease-out forwards; }
  @keyframes sp-photo-in { from { opacity: 0; } }
  @keyframes sp-photo-focus { from { filter: blur(10px) saturate(.5); transform: scale(1.08); } }
  @keyframes sp-tile-in { from { opacity: 0; transform: scale(.6); } }
  @keyframes sp-sway { 0%, 100% { transform: rotate(-7deg); } 50% { transform: rotate(7deg); } }
  @keyframes sp-unfold-l { 0%, 100% { transform: rotate(8deg) scale(.92); } 50% { transform: rotate(-6deg) scale(1.05); } }
  @keyframes sp-unfold-r { 0%, 100% { transform: rotate(-8deg) scale(1.04); } 50% { transform: rotate(6deg) scale(.94); } }
  @keyframes sp-pop { 0% { transform: scale(0) rotate(-40deg); } 70% { transform: scale(1.2) rotate(8deg); } 100% { transform: scale(1) rotate(0); } }
  @keyframes sp-ring { to { opacity: 0; } }
  /* The thumbnails of an entry just saved sprout in once, one after another. */
  .photo-grid.sprouting button.thumb.fresh { animation: sp-sprout-in .5s cubic-bezier(.2, .9, .3, 1.3) backwards; animation-delay: calc(var(--i, 0) * 110ms); }
  @keyframes sp-sprout-in { from { opacity: 0; transform: scale(.4) translateY(10px); } }
  /* With reduced motion every state still shows, without movement. */
  @media (prefers-reduced-motion: reduce) {
    .photo-previews li.preparing, .photo-previews img, .photo-previews .sprout .plant, .photo-previews .sprout .l1, .photo-previews .sprout .l2, .photo-previews .badge, .photo-grid.sprouting button.thumb.fresh { animation: none; }
    .photo-previews img, .photo-previews .vine .grow, .photo-previews .vine .vl { transition: none; }
    .photo-previews .done .preview::after { animation: none; opacity: 0; }
  }
  .photo-previews button.remove { position: absolute; top: -6px; right: -6px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .photo-previews button.remove span { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: rgba(0, 0, 0, .65); color: #fff; }
  .photo-previews button.remove ha-icon { --mdc-icon-size: 18px; }
  .photo-previews button.remove:focus-visible span { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  /* Crop sits bottom left, remove top right: diagonal corners, so their 44 px
     targets never meet, and the middle of the photo stays free. */
  .photo-previews button.crop { position: absolute; bottom: -6px; left: -6px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .photo-previews button.crop span { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: rgba(0, 0, 0, .65); color: #fff; }
  .photo-previews button.crop.on span { background: color-mix(in srgb, var(--sp-success) 85%, #000); box-shadow: 0 0 0 2px #fff; }
  .photo-previews button.crop ha-icon { --mdc-icon-size: 18px; }
  .photo-previews button.crop:focus-visible { outline: none; }
  .photo-previews button.crop:focus-visible span { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  /* With a mouse the crop button shows while the pointer is over the photo or
     focus is inside it; screen readers always find it. */
  @media (hover: hover) {
    .photo-previews button.crop { opacity: 0; transition: opacity .15s ease; }
    .photo-previews li:hover button.crop, .photo-previews li:focus-within button.crop { opacity: 1; }
  }
  /* On a touch screen the whole photo opens it again, for cropping. */
  .photo-previews button.open { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; margin: 0; border: 0; border-radius: 8px; background: transparent; cursor: pointer; }
  .photo-previews button.open:focus-visible { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  /* A photo prepared again after a crop: the picture blurs under a seedling. */
  .photo-previews .reprep img { filter: blur(6px) saturate(.5) brightness(1.05); transform: scale(1.04); transition: filter .3s ease, transform .3s ease; }
  .photo-previews .reprep .sprout { position: absolute; inset: 0; margin: auto; }
  .photo-previews .reprep .preview::before { content: ""; position: absolute; inset: 0; background: color-mix(in srgb, var(--sp-success) 12%, transparent); }
  @media (prefers-reduced-motion: reduce) { .photo-previews button.crop, .photo-previews .reprep img { transition: none; } }
  .photo-status:empty { display: none; }
  .photo-status.saved { display: flex; align-items: center; gap: 6px; }
  .photo-status.saved ha-icon { --mdc-icon-size: 18px; flex: none; color: color-mix(in srgb, var(--sp-success) 75%, var(--sp-text)); }
  .photo-alert { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .photo-alert p { margin: 0; flex: 1 1 240px; }
  #care-form .drop-hint { margin: 0; }
`;

export interface ThumbOptions {
  l: Localizer;
  hass: HomeAssistantLike | undefined;
  plantId: string;
  event: CareEvent;
  photos: CarePhotos;
  // How the entry is named ("Repotting", a care task's name).
  kind: string;
  onOpen: (event: CareEvent, index: number, trigger: HTMLElement) => void;
  // The entry was just saved with photos: its thumbnails sprout in once.
  // The photos just added to this entry, which sprout in once.
  sprouting?: ReadonlySet<string> | undefined;
}

function thumb(o: ThumbOptions, photoId: string): TemplateResult {
  const meta = o.photos[photoId];
  return html`<sp-care-photo .hass=${o.hass} .plantId=${o.plantId} .eventId=${o.event.id} .photoId=${photoId} .version=${meta?.v ?? ""}
    .thumbhash=${meta?.thumbhash ?? null} .variant=${thumbnailSize()}></sp-care-photo>`;
}

const openLabel = (o: ThumbOptions, index: number, count: number) =>
  o.l.t("care_photos.open", { index: index + 1, count, entry: entryText(o.l, o.event, o.kind) });

// Square thumbnails under a history row's details, four to a line.
export function renderThumbGrid(o: ThumbOptions): TemplateResult | typeof nothing {
  const ids = o.event.photos ?? [];
  if (!ids.length) return nothing;
  const fresh = ids.filter(id => o.sprouting?.has(id));
  return html`<span class=${fresh.length ? "photo-grid sprouting" : "photo-grid"}>${repeat(ids, id => id, (id, index) => html`<button type="button" class=${fresh.includes(id) ? "thumb fresh" : "thumb"} style=${`--i: ${Math.max(0, fresh.indexOf(id))}`} aria-label=${openLabel(o, index, ids.length)}
    @click=${(e: Event) => o.onOpen(o.event, index, e.currentTarget as HTMLElement)}>${thumb(o, id)}</button>`)}</span>`;
}

// The first photo at the end of a Recent care row, with "+N" for the rest.
export function renderRecentThumb(o: ThumbOptions): TemplateResult {
  const ids = o.event.photos ?? [];
  if (!ids.length) return html`<span></span>`;
  return html`<button type="button" class="recent-thumb" aria-label=${openLabel(o, 0, ids.length)}
    @click=${(e: Event) => o.onOpen(o.event, 0, e.currentTarget as HTMLElement)}>${thumb(o, ids[0]!)}${ids.length > 1 ? html`<span class="more" aria-hidden="true">${o.l.t("care_photos.more", { count: ids.length - 1 })}</span>` : nothing}</button>`;
}

// A photo picked in the care form, before and while it uploads.
export interface PickedPhoto {
  key: number;
  // Sent with every upload of the photo, so that a retry after a lost answer
  // finds the photo already stored instead of storing it again.
  photoKey: string;
  file: File;
  url: string;
  status: "picked" | "waiting" | "uploading" | "done" | "failed";
  // Upload progress from 0 to 1, and the part of it read out so far.
  progress: number;
  announced: number;
  // Its place among the photos of the upload, from 1; 0 before it starts.
  position: number;
  error: string;
  // The photo as picked, while it can still be cropped: until its upload
  // starts. Uploads, retries and stored photos have none.
  source?: PhotoSource | undefined;
  // Being prepared again after a crop: the form shows the photo under a
  // seedling.
  preparing?: boolean | undefined;
  // Picked on a touch screen and not prepared yet: the form shows a seedling
  // in its place, and `file` is still the original.
  pending?: boolean | undefined;
  // A quick picture of a new crop for the review, until the photo is ready.
  preview?: string | undefined;
}

export interface PickerOptions {
  l: Localizer;
  hass: HomeAssistantLike | undefined;
  plantId: string;
  // The stored photos of the entry being edited, and those marked for removal.
  event: CareEvent | undefined;
  photos: CarePhotos;
  removed: ReadonlySet<string>;
  picked: readonly PickedPhoto[];
  // Photos still being prepared, shown as placeholders after the picked ones.
  preparing: number;
  // Why no more photos can be added, or "" while they can.
  full: string;
  multiple: boolean;
  accept: string;
  disabled: boolean;
  dropping: boolean;
  onPick: (files: File[]) => void;
  onRemovePicked: (key: number) => void;
  onToggleStored: (photoId: string) => void;
  // A touch screen: a photo not uploaded yet opens again on a tap, instead
  // of offering a crop button.
  touch?: boolean;
  onCrop?: (key: number, trigger: HTMLElement) => void;
  onOpen?: (key: number, trigger: HTMLElement) => void;
}

// A picked photo can be cropped until its upload starts.
export const croppable = (photo: PickedPhoto): boolean => photo.status === "picked" && !photo.pending && !!photo.source?.work && !photo.source.released;

// Progress is a fraction; the localizer formats whole percent.
const percent = (l: Localizer, fraction: number) => l.percent(Math.round(fraction * 100));

function pickedLabel(l: Localizer, photo: PickedPhoto, index: number): string {
  switch (photo.status) {
    case "waiting": return l.t("care_photos.item_waiting", { index });
    case "uploading": return l.t("care_photos.item_uploading", { index, percent: percent(l, photo.announced) });
    case "done": return l.t("care_photos.item_done", { index });
    case "failed": return l.t("care_photos.item_failed", { index });
    default: return photo.preparing ? l.t("care_photos.item_preparing", { index })
      : photo.source?.crop ? l.t("care_photos.item_picked_cropped", { index }) : l.t("care_photos.item_picked", { index });
  }
}

// A seedling for a photo being prepared: soil, a stem and two leaves.
const SEEDLING = html`<svg class="sprout" viewBox="0 0 46 46" aria-hidden="true"><ellipse class="soil" cx="23" cy="41" rx="13" ry="3.5"></ellipse><g class="plant">
  <path class="stem" d="M23 40 C 23 32, 22 26, 23 19"></path><g class="l1"><path class="lf" d="M23 25 C 15 25, 9 20, 8 13 C 15 13, 21 17, 23 25 Z"></path></g>
  <g class="l2"><path class="lf2" d="M23 21 C 30 21, 37 16, 38 9 C 31 9, 25 13, 23 21 Z"></path></g></g></svg>`;

// The leaves along the vine, each with the progress it appears at.
const VINE_LEAVES = [{ at: 0.25, x: 20, y: 6, oy: 8 }, { at: 0.5, x: 38, y: 13, oy: 11 }, { at: 0.75, x: 56, y: 4, oy: 6 }];
const VINE_PATH = "M2 10 C 14 4, 22 14, 38 9 S 62 4, 74 9";

// Upload progress as a vine that grows along the photo's bottom edge.
function vine(progress: number): TemplateResult {
  const fraction = Math.min(1, Math.max(0, progress));
  return html`<span class="vine" aria-hidden="true"><svg viewBox="0 0 76 16" preserveAspectRatio="none"><path class="track" d=${VINE_PATH}></path>
    <path class="grow" d=${VINE_PATH} pathLength="100" stroke-dasharray="100" stroke-dashoffset=${String(Math.round((1 - fraction) * 1000) / 10)}></path>
    ${VINE_LEAVES.map(leaf => svg`<ellipse class=${fraction >= leaf.at ? "vl on" : "vl"} cx=${leaf.x} cy=${leaf.y} rx="4.5" ry="2.4" style=${`transform-origin: ${leaf.x}px ${leaf.oy}px`}></ellipse>`)}</svg></span>`;
}

function pickedState(l: Localizer, photo: PickedPhoto): TemplateResult | typeof nothing {
  switch (photo.status) {
    case "uploading": return html`${vine(photo.progress)}<span class="pct" aria-hidden="true">${percent(l, photo.progress)}</span>`;
    case "done": return html`<span class="badge" aria-hidden="true"><ha-icon icon="mdi:leaf"></ha-icon></span>`;
    case "failed": return html`${vine(photo.progress)}<span class="flag" aria-hidden="true"><ha-icon icon="mdi:alert-circle-outline"></ha-icon></span>`;
    default: return nothing;
  }
}

// The photos of the entry under a small "Photos" heading: stored ones (when
// editing), picked ones, each with its remove button, a placeholder for
// each photo still being prepared, and the Add photo tile in the next free
// place, until the entry or the plant is full.
export function renderPhotoPicker(o: PickerOptions): TemplateResult {
  const l = o.l; const stored = o.event?.photos ?? [];
  const preparing = Math.max(0, o.preparing);
  return html`<div class="photo-field" role="group" aria-labelledby="care-photos-label"><span class="field-label" id="care-photos-label">${l.t("care_form.photos")}</span>
    <ul class="photo-previews" aria-label=${l.t("care_photos.list_label")}>
      ${repeat(stored, id => id, (id, index) => {
        const removed = o.removed.has(id); const meta = o.photos[id];
        const label = removed ? l.t("care_photos.item_removed", { index: index + 1 }) : l.t("care_photos.item_stored", { index: index + 1 });
        return html`<li class=${removed ? "removed" : ""}><span class="preview" role="img" aria-label=${label}><sp-care-photo .hass=${o.hass} .plantId=${o.plantId} .eventId=${o.event!.id} .photoId=${id}
            .version=${meta?.v ?? ""} .thumbhash=${meta?.thumbhash ?? null} .variant=${thumbnailSize()}></sp-care-photo></span>
          <button type="button" class="remove" ?disabled=${o.disabled} aria-label=${removed ? l.t("care_photos.keep_item", { index: index + 1 }) : l.t("care_photos.remove_item", { index: index + 1 })}
            @click=${() => o.onToggleStored(id)}><span><ha-icon aria-hidden="true" icon=${removed ? "mdi:undo" : "mdi:close"}></ha-icon></span></button></li>`;
      })}
      ${repeat(o.picked, photo => photo.key, (photo, i) => {
        const index = stored.length + i + 1;
        if (photo.pending) return html`<li class="preparing"><span class="preview" role="img" aria-label=${l.t("care_photos.item_preparing", { index })}>${SEEDLING}</span></li>`;
        const crop = !o.disabled && croppable(photo); const cropped = !!photo.source?.crop;
        return html`<li class=${photo.preparing ? `${photo.status} reprep` : photo.status}><span class="preview" role="img" aria-label=${pickedLabel(l, photo, index)}><img alt="" src=${photo.url}>${photo.preparing ? SEEDLING : nothing}${pickedState(l, photo)}</span>
          ${crop && o.touch && o.onOpen ? html`<button type="button" class="open" aria-label=${l.t("care_photos.open_item", { index })} @click=${(e: Event) => o.onOpen?.(photo.key, e.currentTarget as HTMLElement)}></button>` : nothing}
          ${photo.status === "uploading" || photo.status === "done" ? nothing : html`<button type="button" class="remove" ?disabled=${o.disabled && photo.status !== "failed"} aria-label=${l.t("care_photos.remove_item", { index })}
            @click=${() => o.onRemovePicked(photo.key)}><span><ha-icon aria-hidden="true" icon="mdi:close"></ha-icon></span></button>`}
          ${crop && !o.touch && o.onCrop ? html`<button type="button" class=${cropped ? "crop on" : "crop"} aria-label=${cropped ? l.t("care_photos.crop_again", { index }) : l.t("care_photos.crop_item", { index })}
            @click=${(e: Event) => o.onCrop?.(photo.key, e.currentTarget as HTMLElement)}><span><ha-icon aria-hidden="true" icon="mdi:crop"></ha-icon></span></button>` : nothing}</li>`;
      })}
      ${repeat(Array.from({ length: preparing }, (_, i) => i), i => i, i => html`<li class="preparing"><span class="preview" role="img"
        aria-label=${l.t("care_photos.item_preparing", { index: stored.length + o.picked.length + i + 1 })}>${SEEDLING}</span></li>`)}
      ${o.full ? nothing : html`<li class="photo-add"><label class=${o.disabled ? "add-tile disabled" : "add-tile"}><ha-icon aria-hidden="true" icon="mdi:camera-plus-outline"></ha-icon><span>${l.t("care_photos.add")}</span><input class="file-input" type="file" accept=${o.accept} ?multiple=${o.multiple} ?disabled=${o.disabled}
        @change=${(e: Event) => { const input = e.target as HTMLInputElement; const files = [...input.files ?? []]; input.value = ""; if (files.length) o.onPick(files); }}></label></li>`}
    </ul>
    ${o.full ? html`<p class="small muted photo-full">${o.full}</p>` : nothing}
    ${o.dropping ? html`<p class="small drop-hint">${l.t("care_photos.drop")}</p>` : nothing}</div>`;
}
