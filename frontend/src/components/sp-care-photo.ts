import { LitElement, css, html, unsafeCSS } from "lit";
import { property, state } from "lit/decorators.js";
import { whenVisible } from "@lazy-ease/core";
import type { AttachOptions, Attachment } from "@lazy-ease/core/prepared";
import { cssText } from "@lazy-ease/vanilla/css";
import { api } from "../api.js";
import { photoQueue } from "../photo-queue.js";
import { photoRetryAt } from "../photo-retry.js";
import type { CarePhotoSize, HomeAssistantLike } from "../types.js";
import { decoder, lazyEase } from "./sp-plant-photo.js";
import { themeFallbacks } from "./shared-styles.js";

// The photo is asked for a little before it scrolls into view.
const NEAR = { rootMargin: "400px" };
const FADE_MS = 150;
const PLACEHOLDER = ["backgroundColor", "backgroundImage", "backgroundSize"] as const;
// Photos already faded in once are shown at once when drawn again.
const shown = new Set<string>();

// One photo of a care entry. It downloads the photo itself, through the
// panel's queue of four, once it comes within 400 px of the viewport (at once
// with `eager`), and shows the ThumbHash preview until the photo is there.
// The same photo (plant, entry, photo, copy and content hash) is never asked
// for again while the element stays on the page, however often the view
// renders; leaving the page aborts the download and frees the object URL.
// `size` "thumb" picks the 320 or 640 px copy and crops it square; "large"
// shows the 1600 px copy whole.
export class SpCarePhoto extends LitElement {
  static styles = [themeFallbacks, unsafeCSS(cssText), css`
    :host { display: block; width: 100%; height: 100%; }
    .box { width: 100%; height: 100%; overflow: hidden; display: grid; place-items: center; border-radius: inherit;
      background-color: color-mix(in srgb, var(--sp-primary) 12%, transparent); color: var(--sp-text-secondary); }
    img { width: 100%; height: 100%; object-fit: cover; display: block; }
    :host([size="large"]) .box { background-color: transparent; }
    :host([size="large"]) img { object-fit: contain; }
    ha-icon { --mdc-icon-size: 22px; }
  `];

  @property({ attribute: false }) public hass?: HomeAssistantLike;
  @property({ attribute: false }) public plantId = "";
  @property({ attribute: false }) public eventId = "";
  @property({ attribute: false }) public photoId = "";
  // The content hash from the entry's `care_photos`.
  @property({ attribute: false }) public version = "";
  @property({ attribute: false }) public thumbhash: string | null = null;
  @property({ reflect: true }) public size: "thumb" | "large" = "thumb";
  @property({ attribute: false }) public variant: CarePhotoSize = "thumb";
  @property({ type: Boolean }) public eager = false;
  // The image's own text; empty where the button around it names the photo.
  @property() public alt = "";
  @state() private _failed = false;

  private _key: string | null = null;
  private _abort: AbortController | undefined;
  private _unwatch: (() => void) | undefined;
  private _attachment: Attachment | undefined;
  private _url: string | null = null;
  // Failed downloads of the photo on screen, and the next try after one.
  private _attempts = 0;
  private _retry: ReturnType<typeof setTimeout> | undefined;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated) this._sync();
  }

  // An element that only moves, in a list drawn again, is connected again in
  // the same task and keeps its photo; one that left lets go of it.
  disconnectedCallback(): void {
    super.disconnectedCallback();
    queueMicrotask(() => { if (!this.isConnected) this._release(); });
  }

  protected render() {
    // Without its metadata (no content hash) the photo can't be asked for.
    return html`<div class="box" data-le>${this._failed || !this.version ? html`<ha-icon aria-hidden="true" icon="mdi:image-off-outline"></ha-icon>` : html`<img alt=${this.alt}>`}</div>`;
  }

  protected updated(): void { this._sync(); }

  private _sync(): void {
    if (!this.isConnected || !this.hass || !this.photoId || !this.version) return;
    const key = `${this.plantId}/${this.eventId}/${this.photoId}/${this.variant}/${this.version}`;
    if (key === this._key) return;
    this._release();
    this._key = key; this._failed = false; this._attempts = 0;
    this._paint();
    const box = this.renderRoot.querySelector<HTMLElement>(".box");
    if (this.eager || !box) this._load(key);
    else this._unwatch = whenVisible(box, NEAR, () => { this._unwatch = undefined; this._load(key); });
  }

  private _load(key: string): void {
    const hass = this.hass; if (!hass || key !== this._key) return;
    const { plantId, eventId, photoId, version, variant } = this;
    const abort = new AbortController(); this._abort = abort;
    void photoQueue.run(() => api.fetchCarePhoto(hass, plantId, eventId, photoId, version, variant, abort.signal), abort.signal, this.eager).then(blob => {
      if (abort.signal.aborted || key !== this._key) return;
      this._show(key, blob);
    }).catch(() => {
      if (abort.signal.aborted || key !== this._key) return;
      this._fail();
    });
  }

  // A photo that could not be downloaded or shown: a quiet icon in its place.
  // It is tried again after a wait that grows with each failure.
  private _fail(): void {
    if (this._attachment) { this._attachment.destroy(); this._attachment = undefined; }
    if (this._url) URL.revokeObjectURL(this._url);
    this._url = null; this._clearPaint(); this._failed = true;
    const key = this._key; const at = photoRetryAt(++this._attempts);
    clearTimeout(this._retry);
    if (key && at !== null) this._retry = setTimeout(() => {
      this._retry = undefined;
      if (!this.isConnected || key !== this._key) return;
      this._failed = false; this._paint();
      void this.updateComplete.then(() => this._load(key));
    }, Math.max(0, at - Date.now()));
  }

  private _show(key: string, blob: Blob): void {
    const img = this.renderRoot.querySelector("img");
    if (!img) return;
    const url = URL.createObjectURL(blob);
    const options: AttachOptions = {
      url, loading: "eager", fadeDuration: shown.has(key) ? 0 : FADE_MS,
      onDisplay: () => { if (this._url === url) shown.add(key); },
      onStateChange: stateName => { if (stateName === "error" && this._url === url) this._fail(); },
    };
    if (this.thumbhash && decoder(this.thumbhash)) options.placeholder = `thumbhash:${this.thumbhash}`;
    this._clearPaint();
    const replaced = this._url;
    this._url = url;
    if (this._attachment) this._attachment.update(options);
    else this._attachment = lazyEase.attach(img, options);
    if (replaced) URL.revokeObjectURL(replaced);
  }

  // Ends the photo on screen or loading: its download, the visibility watch,
  // the controller and the object URL.
  private _release(): void {
    clearTimeout(this._retry); this._retry = undefined;
    this._abort?.abort(); this._abort = undefined;
    this._unwatch?.(); this._unwatch = undefined;
    if (this._attachment) { this._attachment.destroy(); this._attachment = undefined; }
    this._clearPaint();
    if (this._url) URL.revokeObjectURL(this._url);
    this._url = null; this._key = null;
  }

  // The ThumbHash preview while the photo isn't there yet.
  private _paint(): void {
    const preview = this.thumbhash ? decoder(this.thumbhash) : undefined;
    const box = this.renderRoot.querySelector<HTMLElement>(".box");
    if (!preview || !box) return;
    Object.assign(box.style, preview.style, preview.lazy?.());
  }

  private _clearPaint(): void {
    const box = this.renderRoot.querySelector<HTMLElement>(".box");
    if (box) for (const property of PLACEHOLDER) box.style[property] = "";
  }
}

if (!customElements.get("sp-care-photo")) customElements.define("sp-care-photo", SpCarePhoto);
declare global { interface HTMLElementTagNameMap { "sp-care-photo": SpCarePhoto } }
