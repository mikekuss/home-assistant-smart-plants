// Geometry for cropping a care photo: the cut-out, its aspect ratio and
// quarter turns, and how the photo sits on the editor's stage. Everything here
// is pure arithmetic, so the editor and the final encoding share it.
//
// A crop is kept as fractions of the turned photo, so it applies alike to the
// small working copy on screen and to the original the upload is made from.

export type CropAspect = "free" | "1:1" | "4:3" | "3:4";
// Quarter turns clockwise.
export type Rotation = 0 | 1 | 2 | 3;
export type Corner = "nw" | "ne" | "sw" | "se";
export const CROP_ASPECTS: readonly CropAspect[] = ["free", "1:1", "4:3", "3:4"];
export const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }

// What the user chose: a turn, the aspect chip, and the cut-out as fractions
// (0 to 1) of the turned photo.
export interface PhotoCrop extends Rect { rotation: Rotation; aspect: CropAspect }

// The editor's working state: the cut-out in pixels of the turned working copy.
export interface CropState { rotation: Rotation; aspect: CropAspect; rect: Rect }

// Where the turned photo sits on the stage: a photo pixel p appears at
// offset + p * scale.
export interface View { scale: number; x: number; y: number }

// A 2D transform as canvas setTransform takes it: x' = a·x + c·y + e, y' = b·x + d·y + f.
export type Matrix = [number, number, number, number, number, number];

export const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

const RATIOS: Record<Exclude<CropAspect, "free">, number> = { "1:1": 1, "4:3": 4 / 3, "3:4": 3 / 4 };
// Width divided by height, or 0 for a free cut-out.
export const aspectRatio = (aspect: CropAspect): number => aspect === "free" ? 0 : RATIOS[aspect];

export const turnedSize = (size: Size, rotation: Rotation): Size =>
  rotation % 2 ? { width: size.height, height: size.width } : { width: size.width, height: size.height };

// The smallest side a cut-out may have: 5 % of the photo's shorter side, at
// least 40 pixels, and never more than the photo itself.
export function minSide(turned: Size): number {
  const shorter = Math.min(turned.width, turned.height);
  return Math.min(turned.width, turned.height, Math.max(0.05 * shorter, 40));
}

// Maps a pixel of the photo as decoded to `offset + turned pixel × scale`.
export function placement(size: Size, rotation: Rotation, scale: number, x = 0, y = 0): Matrix {
  const { width: w, height: h } = size; const s = scale;
  switch (rotation) {
    case 1: return [0, s, -s, 0, x + h * s, y];
    case 2: return [-s, 0, 0, -s, x + w * s, y + h * s];
    case 3: return [0, -s, s, 0, x, y + w * s];
    default: return [s, 0, 0, s, x, y];
  }
}

// The whole photo, upright.
export const wholeState = (size: Size): CropState => ({ rotation: 0, aspect: "free", rect: { x: 0, y: 0, width: size.width, height: size.height } });

// The editor's state for a photo of this size (as decoded) and its crop.
export function stateFor(size: Size, crop: PhotoCrop | null): CropState {
  if (!crop) return wholeState(size);
  const turned = turnedSize(size, crop.rotation);
  return { rotation: crop.rotation, aspect: crop.aspect, rect: { x: crop.x * turned.width, y: crop.y * turned.height, width: crop.width * turned.width, height: crop.height * turned.height } };
}

// Whether the state leaves the photo as it is: upright and uncut, give or
// take half a pixel.
export function isWhole(state: CropState, size: Size): boolean {
  const { rect } = state;
  return state.rotation === 0 && rect.x < 0.5 && rect.y < 0.5 && rect.width > size.width - 1 && rect.height > size.height - 1;
}

// The crop to store, or null when the photo stays as it is.
export function cropFor(state: CropState, size: Size): PhotoCrop | null {
  if (isWhole(state, size)) return null;
  const turned = turnedSize(size, state.rotation); const { rect } = state;
  return { rotation: state.rotation, aspect: state.aspect, x: rect.x / turned.width, y: rect.y / turned.height, width: rect.width / turned.width, height: rect.height / turned.height };
}

export const sameCrop = (a: PhotoCrop | null, b: PhotoCrop | null): boolean =>
  a === b || (!!a && !!b && a.rotation === b.rotation && a.aspect === b.aspect &&
    [[a.x, b.x], [a.y, b.y], [a.width, b.width], [a.height, b.height]].every(([p, q]) => Math.abs(p! - q!) < 1e-6));

// The cut-out in pixels of the turned photo at this size.
export function cropRegion(crop: PhotoCrop, size: Size): Rect {
  const turned = turnedSize(size, crop.rotation);
  return { x: crop.x * turned.width, y: crop.y * turned.height, width: crop.width * turned.width, height: crop.height * turned.height };
}

// The size of the photo made from the original: the cut-out (or the whole
// photo), scaled down to at most `longest` pixels on its longer side.
export function outputSize(crop: PhotoCrop | null, original: Size, longest: number): Size {
  const region = crop ? cropRegion(crop, original) : { width: original.width, height: original.height };
  const scale = Math.min(1, longest / Math.max(region.width, region.height));
  return { width: Math.max(1, Math.round(region.width * scale)), height: Math.max(1, Math.round(region.height * scale)) };
}

// A new aspect: the largest cut-out of that shape on the photo, centred where
// the old one was. Free keeps the cut-out as it is.
export function withAspect(state: CropState, aspect: CropAspect, size: Size): CropState {
  const ratio = aspectRatio(aspect);
  if (!ratio) return { ...state, aspect };
  const turned = turnedSize(size, state.rotation); const { rect } = state;
  const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
  let width = turned.width, height = width / ratio;
  if (height > turned.height) { height = turned.height; width = height * ratio; }
  return { ...state, aspect, rect: { x: clamp(cx - width / 2, 0, turned.width - width), y: clamp(cy - height / 2, 0, turned.height - height), width, height } };
}

// A quarter turn clockwise. The cut-out turns with the photo, and a 4:3 or
// 3:4 chip swaps with it.
export function turned(state: CropState, size: Size): CropState {
  const before = turnedSize(size, state.rotation); const { rect } = state;
  const aspect: CropAspect = state.aspect === "4:3" ? "3:4" : state.aspect === "3:4" ? "4:3" : state.aspect;
  return { rotation: ((state.rotation + 1) % 4) as Rotation, aspect, rect: { x: before.height - (rect.y + rect.height), y: rect.x, width: rect.height, height: rect.width } };
}

// The cut-out moved by (dx, dy) photo pixels, kept on the photo.
export function moved(rect: Rect, dx: number, dy: number, turned: Size): Rect {
  return { ...rect, x: clamp(rect.x + dx, 0, turned.width - rect.width), y: clamp(rect.y + dy, 0, turned.height - rect.height) };
}

// The cut-out with one corner moved to `point` (photo pixels) while the
// opposite corner stays. With a fixed aspect the larger movement wins, or the
// one along `axis` when a key moved the corner.
export function resized(rect: Rect, corner: Corner, point: Point, turned: Size, ratio: number, axis?: "x" | "y"): Rect {
  const east = corner[1] === "e", south = corner[0] === "s";
  const ax = east ? rect.x : rect.x + rect.width, ay = south ? rect.y : rect.y + rect.height;
  const dx = east ? point.x - ax : ax - point.x, dy = south ? point.y - ay : ay - point.y;
  const maxWidth = east ? turned.width - ax : ax, maxHeight = south ? turned.height - ay : ay;
  const min = minSide(turned);
  let width: number, height: number;
  if (!ratio) { width = clamp(dx, min, maxWidth); height = clamp(dy, min, maxHeight); }
  else {
    width = axis === "x" ? dx : axis === "y" ? dy * ratio : Math.max(dx, dy * ratio);
    width = clamp(width, Math.max(min, min * ratio), maxWidth); height = width / ratio;
    if (height > maxHeight) { height = maxHeight; width = height * ratio; }
  }
  return { x: east ? ax : ax - width, y: south ? ay : ay - height, width, height };
}

// The view that shows the cut-out as large as fits, centred, `pad` pixels
// from the stage's sides and `padY` from its top and bottom.
export function fitView(rect: Rect, stage: Size, pad: number, padY = pad): View {
  const scale = Math.max(1e-4, Math.min((stage.width - 2 * pad) / rect.width, (stage.height - 2 * padY) / rect.height));
  return { scale, x: (stage.width - rect.width * scale) / 2 - rect.x * scale, y: (stage.height - rect.height * scale) / 2 - rect.y * scale };
}

export const toScreen = (view: View, point: Point): Point => ({ x: view.x + point.x * view.scale, y: view.y + point.y * view.scale });
export const toPhoto = (view: View, point: Point): Point => ({ x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale });
export const frameOf = (view: View, rect: Rect): Rect => ({ x: view.x + rect.x * view.scale, y: view.y + rect.y * view.scale, width: rect.width * view.scale, height: rect.height * view.scale });

// Zooming keeps the frame where it is on screen: the photo grows or shrinks
// under it, so the cut-out shrinks or grows. `anchor` is a photo pixel that
// stays at the screen point `at`. The cut-out never leaves the photo and never
// gets smaller than minSide.
export function zoomed(frame: Rect, scale: number, anchor: Point, at: Point, turned: Size): Rect {
  const min = minSide(turned);
  const k = clamp(scale, Math.max(frame.width / turned.width, frame.height / turned.height), Math.min(frame.width / min, frame.height / min));
  const width = Math.min(turned.width, frame.width / k), height = Math.min(turned.height, frame.height / k);
  const ox = at.x - anchor.x * k, oy = at.y - anchor.y * k;
  return { x: clamp((frame.x - ox) / k, 0, turned.width - width), y: clamp((frame.y - oy) / k, 0, turned.height - height), width, height };
}

// How far an arrow key moves the cut-out or a corner: 1 % of the photo's
// longer side, 10 % with Shift.
export const keyStep = (turned: Size, large: boolean): number => (large ? 0.1 : 0.01) * Math.max(turned.width, turned.height);

// A corner moved by an arrow key.
export function cornerByKey(rect: Rect, corner: Corner, dx: number, dy: number, turned: Size, ratio: number): Rect {
  const x = corner[1] === "e" ? rect.x + rect.width : rect.x, y = corner[0] === "s" ? rect.y + rect.height : rect.y;
  return resized(rect, corner, { x: x + dx, y: y + dy }, turned, ratio, dx ? "x" : "y");
}
