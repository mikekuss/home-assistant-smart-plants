import { LitElement, css, html, nothing } from "lit";
import { property, state } from "lit/decorators.js";
import { api } from "../api.js";
import { ENGLISH } from "../localize.js";
import type { Localizer } from "../localize.js";
import { entryText } from "../care-photos.js";
import type { CareEvent, CarePhotos, HomeAssistantLike } from "../types.js";
import { closeModal, modalClosed, noteModalFocus, openModal } from "../modal.js";
import { themeFallbacks } from "./shared-styles.js";
import "./sp-care-photo.js";

export interface PhotoRemoveDetail { eventId: string; photoId: string }

// A swipe shorter than this is a tap.
const SWIPE_PX = 50;
// The note under the photo is cut here in the image's own description.
const ALT_NOTE_MAX = 120;

// The photos of one care entry, one at a time, on a dark full-window modal
// dialog. The title names the entry's kind and date, a live line says which
// photo of how many is shown, and the entry's note is the caption. Previous
// and next work by button, by the arrow keys and by swiping; Escape closes,
// and Tab stays inside. Its menu downloads the photo and, unless `readOnly`,
// removes it after asking (`photo-remove`; the page does the removal and
// hands the entry back). The view removes the element on `viewer-close`.
export class SpPhotoViewer extends LitElement {
  static styles = [themeFallbacks, css`
    :host { display: contents; }
    dialog { position: fixed; inset: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0;
      background: #000; color: #fff; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; overflow: hidden; }
    dialog:not([open]) { display: none; }
    dialog::backdrop { background: #000; }
    .bar { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 8px 8px 8px 4px; }
    .titles { min-width: 0; }
    h2 { margin: 0; font-size: 1rem; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .position { margin: 0; font-size: 13px; color: #d0d0d0; }
    button.round { display: inline-grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%;
      background: rgba(0, 0, 0, .55); color: #fff; cursor: pointer; flex: none; }
    button.round:hover:not(:disabled) { background: rgba(255, 255, 255, .18); }
    button.round:disabled { opacity: .35; cursor: default; }
    button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .stage { position: relative; display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 8px; padding: 0 8px; min-height: 0; touch-action: pan-y; }
    .frame { height: 100%; min-height: 0; display: grid; place-items: center; container-type: size; }
    .frame:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
    .caption { margin: 0; padding: 12px 16px 16px; font-size: 14px; line-height: 1.4; color: #f0f0f0; overflow-wrap: anywhere; max-height: 30dvh; overflow: auto; }
    ha-icon { --mdc-icon-size: 24px; }
    ha-dropdown-item ha-icon { --mdc-icon-size: 20px; }
    @media (max-width: 600px) { .stage { grid-template-columns: minmax(0, 1fr); padding: 0; } .stage .nav { position: absolute; top: 50%; transform: translateY(-50%); z-index: 1; } .stage .prev { left: 4px; } .stage .next { right: 4px; } }
  `];

  @property({ attribute: false }) public hass?: HomeAssistantLike;
  @property({ attribute: false }) public l: Localizer = ENGLISH;
  @property({ attribute: false }) public plantId = "";
  // Used for the download's file name.
  @property({ attribute: false }) public plantName = "";
  @property({ attribute: false }) public event: CareEvent | null = null;
  // The entry's kind as the page names it ("Repotting", a care task's name).
  @property({ attribute: false }) public kind = "";
  @property({ attribute: false }) public photos: CarePhotos = {};
  @property({ type: Number }) public index = 0;
  @property({ type: Boolean }) public readOnly = false;
  @property({ type: Boolean }) public busy = false;
  @state() private _error = "";
  private _pointer: { id: number; x: number } | null = null;

  protected firstUpdated(): void {
    const dialog = this.renderRoot.querySelector("dialog");
    openModal(dialog);
    this.renderRoot.querySelector<HTMLElement>(".frame")?.focus();
  }

  protected willUpdate(): void {
    const count = this.event?.photos?.length ?? 0;
    if (count && this.index > count - 1) this.index = count - 1;
  }

  close(): void {
    closeModal(this.renderRoot.querySelector("dialog"));
    this.dispatchEvent(new CustomEvent("viewer-close", { bubbles: true, composed: true }));
  }

  private _go(step: number): void {
    this._show(this.index + step);
  }

  private _show(next: number): void {
    const count = this.event?.photos?.length ?? 0;
    if (next < 0 || next >= count) return;
    this.index = next; this._error = "";
    // A button that ends up disabled (first or last photo) would drop focus
    // out of the dialog; the photo takes it instead.
    void this.updateComplete.then(() => {
      const active = (this.renderRoot as ShadowRoot).activeElement as HTMLButtonElement | null;
      if (active?.disabled) this.renderRoot.querySelector<HTMLElement>(".frame")?.focus();
    });
  }

  private _keydown(e: KeyboardEvent): void {
    if (e.key === "Tab") { this._trapFocus(e); return; }
    // Arrow keys inside the open menu move through its items.
    if ((e.composedPath()[0] as HTMLElement | undefined)?.closest?.("ha-dropdown-item")) return;
    if (e.key === "ArrowLeft") { e.preventDefault(); this._go(-1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); this._go(1); }
    else if (e.key === "Home") { e.preventDefault(); this._show(0); }
    else if (e.key === "End") { e.preventDefault(); this._show((this.event?.photos?.length ?? 1) - 1); }
  }

  private _trapFocus(e: KeyboardEvent): void {
    const nodes = [...this.renderRoot.querySelectorAll<HTMLElement>("button:not([disabled]), .frame")];
    const first = nodes[0]; const last = nodes.at(-1); const active = (this.renderRoot as ShadowRoot).activeElement;
    if (e.shiftKey && active === first) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first?.focus(); }
  }

  private _pointerDown(e: PointerEvent): void {
    if (e.pointerType === "mouse") return;
    this._pointer = { id: e.pointerId, x: e.clientX };
  }

  private _pointerUp(e: PointerEvent): void {
    const start = this._pointer; this._pointer = null;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x;
    if (Math.abs(dx) >= SWIPE_PX) this._go(dx < 0 ? 1 : -1);
  }

  private async _download(photoId: string, version: string, position: number): Promise<void> {
    const hass = this.hass; const event = this.event; if (!hass || !event) return;
    try {
      const blob = await api.fetchCarePhoto(hass, this.plantId, event.id, photoId, version, "large");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const base = `${this.plantName || "plant"} ${event.local_date} ${position}`.replace(/[^\p{L}\p{N}._-]+/gu, "-");
      link.href = url; link.download = `${base}.webp`; link.rel = "noopener";
      link.style.display = "none";
      this.renderRoot.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch { this._error = this.l.t("care_photos.load_failed"); }
  }

  private _remove(photoId: string): void {
    const event = this.event; if (!event || this.readOnly || this.busy) return;
    if (!window.confirm(this.l.t("care_photos.remove_confirm", { kind: this.kind, date: this.l.date(event.local_date) }))) return;
    this.dispatchEvent(new CustomEvent<PhotoRemoveDetail>("photo-remove", { detail: { eventId: event.id, photoId }, bubbles: true, composed: true }));
  }

  protected render() {
    const l = this.l; const event = this.event;
    const ids = event?.photos ?? [];
    if (!event || !ids.length) return nothing;
    const index = Math.min(this.index, ids.length - 1);
    const photoId = ids[index]!; const meta = this.photos[photoId];
    const count = ids.length; const position = index + 1;
    const entry = entryText(l, event, this.kind);
    const note = typeof event.payload.note === "string" ? event.payload.note : typeof event.payload.text === "string" ? event.payload.text : "";
    const shortNote = note.length > ALT_NOTE_MAX ? `${note.slice(0, ALT_NOTE_MAX - 1)}…` : note;
    const alt = shortNote ? l.t("care_photos.alt_note", { index: position, count, entry, note: shortNote }) : l.t("care_photos.alt", { index: position, count, entry });
    return html`<dialog aria-labelledby="viewer-title" aria-describedby="viewer-position"
        @cancel=${(e: Event) => { e.preventDefault(); this.close(); }} @focusin=${noteModalFocus} @close=${(e: Event) => modalClosed(e, () => this.close())} @keydown=${(e: KeyboardEvent) => this._keydown(e)}>
      <div class="bar">
        <button type="button" class="round" aria-label=${l.t("care_photos.close")} @click=${() => this.close()}><ha-icon aria-hidden="true" icon="mdi:close"></ha-icon></button>
        <div class="titles"><h2 id="viewer-title">${l.t("care_photos.viewer_title", { kind: this.kind, date: l.date(event.local_date) })}</h2>
          <p class="position" id="viewer-position" aria-live="polite">${l.t("care_photos.position", { index: position, count })}</p></div>
        <ha-dropdown @wa-select=${(e: CustomEvent<{ item: { value: string } }>) => {
          if (e.detail.item.value === "download" && meta) void this._download(photoId, meta.v, position);
          else if (e.detail.item.value === "remove") this._remove(photoId);
        }}>
          <button slot="trigger" type="button" class="round" aria-label=${l.t("care_photos.options")}><ha-icon aria-hidden="true" icon="mdi:dots-vertical"></ha-icon></button>
          <ha-dropdown-item value="download" ?disabled=${!meta}>${l.t("care_photos.download")}<ha-icon slot="icon" icon="mdi:download"></ha-icon></ha-dropdown-item>
          ${this.readOnly ? nothing : html`<ha-dropdown-item value="remove" ?disabled=${this.busy}>${l.t("care_photos.remove")}<ha-icon slot="icon" icon="mdi:delete-outline"></ha-icon></ha-dropdown-item>`}
        </ha-dropdown>
      </div>
      <div class="stage" @pointerdown=${(e: PointerEvent) => this._pointerDown(e)} @pointerup=${(e: PointerEvent) => this._pointerUp(e)} @pointercancel=${() => { this._pointer = null; }}>
        <button type="button" class="round nav prev" aria-label=${l.t("care_photos.previous")} ?disabled=${index === 0} @click=${() => this._go(-1)}><ha-icon aria-hidden="true" icon="mdi:chevron-left"></ha-icon></button>
        <div class="frame" tabindex="0" role="img" aria-label=${alt}>${meta ? html`<sp-care-photo size="large" .variant=${"large"} eager .hass=${this.hass} .plantId=${this.plantId} .eventId=${event.id} .photoId=${photoId}
          .version=${meta.v} .thumbhash=${meta.thumbhash} style=${`aspect-ratio: ${meta.w} / ${meta.h}; width: min(100cqw, 100cqh * ${meta.w / meta.h}); height: auto;`}></sp-care-photo>` : nothing}</div>
        <button type="button" class="round nav next" aria-label=${l.t("care_photos.next")} ?disabled=${index === count - 1} @click=${() => this._go(1)}><ha-icon aria-hidden="true" icon="mdi:chevron-right"></ha-icon></button>
      </div>
      ${note || this._error ? html`<p class="caption">${this._error ? html`<span role="alert">${this._error}</span>` : note}</p>` : nothing}
    </dialog>`;
  }
}

if (!customElements.get("sp-photo-viewer")) customElements.define("sp-photo-viewer", SpPhotoViewer);
declare global {
  interface HTMLElementTagNameMap { "sp-photo-viewer": SpPhotoViewer }
  interface HTMLElementEventMap { "photo-remove": CustomEvent<PhotoRemoveDetail> }
}
