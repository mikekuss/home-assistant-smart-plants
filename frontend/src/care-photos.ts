// Photos on care entries: the limits the server reports, how a photo is
// named to the user and to screen readers, and what an upload error means.
// Rendering lives in views/care-photos.ts; the network calls in api.ts.
import { ApiError } from "./api.js";
import type { PhotoCrop } from "./crop-geometry.js";
import type { WorkingCopy } from "./image.js";
import type { Localizer } from "./localize.js";
import type { CareEvent, CarePhotoLimits, CarePhotoSize } from "./types.js";

// The limits from `panel/info`, or null when the backend reports none (an
// older version without care photos): the panel then offers no photos.
export function parseCarePhotoLimits(value: unknown): CarePhotoLimits | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { per_entry: perEntry, per_plant: perPlant, total } = value as Record<string, unknown>;
  const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  return count(perEntry) && count(perPlant) && count(total) ? { per_entry: perEntry, per_plant: perPlant, total } : null;
}

// The Android Companion app before 2026.11.1 returns no files when several are
// picked at once, so its file input asks for one photo at a time. Its user
// agent ends in "Home Assistant/<version> (Android …)".
const COMPANION_VERSION = /Home Assistant\/(\d+)\.(\d+)\.(\d+)/;
export function allowsMultiplePick(userAgent: string): boolean {
  if (!/Android/.test(userAgent)) return true;
  const match = COMPANION_VERSION.exec(userAgent);
  if (!match) return true;
  const [year, month, patch] = match.slice(1).map(Number) as [number, number, number];
  return year * 10_000 + month * 100 + patch >= 2026_11_01;
}
let multiplePick: boolean | undefined;
// Whether this browser's file input may ask for several photos, read once.
export function multiplePickAllowed(): boolean {
  multiplePick ??= allowsMultiplePick(typeof navigator === "undefined" ? "" : navigator.userAgent);
  return multiplePick;
}

// Home Assistant stores a care photo at most this many pixels on its longer
// side (CARE_PHOTO_LARGE_SIZE in const.py); the crop editor shows the size a
// photo is stored at.
export const CARE_PHOTO_STORED_SIZE = 1600;

// Whether the screen has no hover, as on phones and tablets: picked photos
// then open in a review first, where each can be cropped. With a mouse they
// go straight into the form, with a crop button that shows on hover.
export function touchScreen(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches;
}

// A picked photo as it came from the device, kept until the entry is saved
// so that a crop is always cut from the original. The working copy, from the
// same decode as the first upload file, is what the crop editor shows.
// `generation` grows with each crop; only the newest preparation may finish.
export class PhotoSource {
  original: File | null;
  work: WorkingCopy | null = null;
  crop: PhotoCrop | null = null;
  // The crop the current upload file was made with.
  applied: PhotoCrop | null = null;
  generation = 0;
  // Settles once the working copy is there, or can't be made.
  readonly ready: Promise<void>;
  private _settle: () => void = () => undefined;
  constructor(original: File) {
    this.original = original;
    this.ready = new Promise(resolve => { this._settle = resolve; });
  }
  get released(): boolean { return this.original === null; }
  setWork(copy: WorkingCopy): void {
    if (this.released) { copy.release(); return; }
    this.work?.release(); this.work = copy; this._settle();
  }
  // The preparation ended without a working copy.
  settle(): void { this._settle(); }
  // Lets go of the original and the working copy.
  release(): void {
    this.work?.release(); this.work = null; this.original = null; this._settle();
  }
}

// The thumbnail copy for this screen: 320 px suffices for a 64 px tile at
// 1×, sharper screens get the 640 px copy.
export function thumbnailSize(devicePixelRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio): CarePhotoSize {
  return devicePixelRatio > 1 ? "thumb2x" : "thumb";
}

// A random photo key: 32 lowercase hex digits, from the browser's
// cryptographic random numbers.
export function newPhotoKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export const photoCount = (event: Pick<CareEvent, "photos"> | undefined): number => event?.photos?.length ?? 0;

// "Repotting on 12 Nov 2026", the entry a photo belongs to.
export function entryText(l: Localizer, event: CareEvent, kind: string): string {
  return l.t("care_photos.entry", { kind, date: l.date(event.local_date) });
}

// The progress a screen reader hears: in steps of 25 %, so a fast upload is
// not read out number by number.
export function announcedProgress(fraction: number): number {
  return Math.min(1, Math.max(0, Math.floor(fraction * 4) / 4));
}

// Free disk space in whole megabytes (MiB, as the backend's floor is set).
export function freeMegabytes(l: Localizer, bytes: unknown): string {
  return l.number(typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes / (1024 * 1024)) : 0);
}

// Whether the photos after this error would fail the same way, so uploading
// the rest is pointless.
export function stopsUploads(error: unknown): boolean {
  return error instanceof ApiError && ["photo_limit", "disk_low", "upload_cancelled", "disk_full", "storage_full", "unauthorized", "integration_not_loaded", "not_found"].includes(error.code);
}

// What went wrong with a care photo, in words. Limits name the number the
// server reported, never one the panel assumes.
export function carePhotoError(l: Localizer, error: unknown, fallback: (error: unknown) => string): string {
  if (!(error instanceof ApiError)) return error instanceof Error && error.message ? error.message : fallback(error);
  const max = error.details.max;
  switch (error.code) {
    case "photo_limit": {
      const scope = error.details.scope;
      const key = scope === "plant" ? "care_photos.error_limit_plant" : scope === "total" ? "care_photos.error_limit_total" : "care_photos.error_limit_entry";
      return l.t(key, { max: typeof max === "number" ? max : "?" });
    }
    case "disk_low": return l.t("care_photos.error_disk_low");
    case "upload_too_large": return l.t("care_photos.error_proxy");
    case "photo_too_large": return l.t("care_photos.error_too_large");
    case "upload_timeout": return l.t("care_photos.error_timeout");
    case "upload_cancelled": return l.t("care_photos.error_cancelled");
    case "invalid_date": return l.t("care.error_date");
    case "photo_key_conflict": return l.t("care_photos.error_key_conflict");
    case "upload_in_progress": return l.t("care_photos.error_in_progress");
    case "note_needs_text": return l.t("care_photos.error_note_needs_text");
    default: return fallback(error);
  }
}

// A low disk the user may still choose to fill: the free space to name in
// the question, or null for any other error.
export function lowDiskOverride(error: unknown): number | null {
  if (!(error instanceof ApiError) || error.code !== "disk_low" || error.details.override_allowed !== true) return null;
  const free = error.details.free_bytes;
  return typeof free === "number" && Number.isFinite(free) ? free : 0;
}
