// Photos on care entries as the plant page and the retired plant page show
// them: square thumbnails under a history row, one thumbnail at the end of a
// Recent care row, and in the care form the Add photo control with the
// photos picked or stored for the entry.
import { css, html, nothing } from "lit";
import type { TemplateResult } from "lit";
import { repeat } from "lit/directives/repeat.js";
import type { Localizer } from "../localize.js";
import { entryText, thumbnailSize } from "../care-photos.js";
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
  .photo-add { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
  .photo-add .small { margin: 0; }
  .photo-previews { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 84px)); gap: 8px; }
  .photo-previews li { position: relative; }
  .photo-previews .preview { cursor: default; background: color-mix(in srgb, var(--sp-primary) 12%, transparent); }
  .photo-previews img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .photo-previews .removed .preview { opacity: .35; }
  .photo-previews .failed .preview { outline: 2px solid var(--sp-error); outline-offset: -2px; }
  .photo-previews .state { position: absolute; inset: auto 0 0 0; padding: 2px 4px; background: rgba(0, 0, 0, .6); color: #fff; font-size: 12px; text-align: center; }
  .photo-previews button.remove { position: absolute; top: -6px; right: -6px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; background: transparent; cursor: pointer; }
  .photo-previews button.remove span { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: rgba(0, 0, 0, .65); color: #fff; }
  .photo-previews button.remove ha-icon { --mdc-icon-size: 18px; }
  .photo-previews button.remove:focus-visible span { outline: 2px solid var(--sp-primary); outline-offset: 2px; }
  .photo-status:empty { display: none; }
  .photo-alert { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
  .photo-alert p { margin: 0; flex: 1 1 240px; }
  #care-form.dropping { outline: 2px dashed var(--sp-primary); outline-offset: -6px; }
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
  return html`<span class="photo-grid">${repeat(ids, id => id, (id, index) => html`<button type="button" class="thumb" aria-label=${openLabel(o, index, ids.length)}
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
  // Why no more photos can be added, or "" while they can.
  full: string;
  multiple: boolean;
  accept: string;
  disabled: boolean;
  dropping: boolean;
  onPick: (files: File[]) => void;
  onRemovePicked: (key: number) => void;
  onToggleStored: (photoId: string) => void;
}

const percent = (l: Localizer, fraction: number) => l.percent(fraction);

function pickedLabel(l: Localizer, photo: PickedPhoto, index: number): string {
  switch (photo.status) {
    case "waiting": return l.t("care_photos.item_waiting", { index });
    case "uploading": return l.t("care_photos.item_uploading", { index, percent: percent(l, photo.announced) });
    case "done": return l.t("care_photos.item_done", { index });
    case "failed": return l.t("care_photos.item_failed", { index });
    default: return l.t("care_photos.item_picked", { index });
  }
}

// The Add photo control, then the photos of the entry: stored ones (when
// editing) and picked ones, each with its remove button.
export function renderPhotoPicker(o: PickerOptions): TemplateResult {
  const l = o.l; const stored = o.event?.photos ?? [];
  const items = stored.length + o.picked.length;
  return html`<div class="photo-add">
      ${o.full ? html`<p class="small muted">${o.full}</p>` : html`<label class="btn text sm"><ha-icon aria-hidden="true" icon="mdi:camera-plus-outline"></ha-icon>${l.t("care_photos.add")}<input class="file-input" type="file" accept=${o.accept} ?multiple=${o.multiple} ?disabled=${o.disabled}
        @change=${(e: Event) => { const input = e.target as HTMLInputElement; const files = [...input.files ?? []]; input.value = ""; if (files.length) o.onPick(files); }}></label>`}
      ${o.dropping ? html`<p class="small drop-hint">${l.t("care_photos.drop")}</p>` : nothing}
    </div>
    ${items ? html`<ul class="photo-previews" aria-label=${l.t("care_photos.list_label")}>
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
        return html`<li class=${photo.status}><span class="preview" role="img" aria-label=${pickedLabel(l, photo, index)}><img alt="" src=${photo.url}>
            ${photo.status === "uploading" ? html`<span class="state" aria-hidden="true">${percent(l, photo.progress)}</span>`
              : photo.status === "failed" ? html`<span class="state" aria-hidden="true"><ha-icon icon="mdi:alert-circle-outline"></ha-icon></span>` : nothing}</span>
          ${photo.status === "uploading" || photo.status === "done" ? nothing : html`<button type="button" class="remove" ?disabled=${o.disabled && photo.status !== "failed"} aria-label=${l.t("care_photos.remove_item", { index })}
            @click=${() => o.onRemovePicked(photo.key)}><span><ha-icon aria-hidden="true" icon="mdi:close"></ha-icon></span></button>`}</li>`;
      })}
    </ul>` : nothing}`;
}
