import { describe, expect, it } from "vitest";
import {
  cornerByKey, cropFor, cropRegion, fitView, frameOf, isWhole, keyStep, minSide, moved, outputSize, placement, resized, sameCrop, stateFor,
  toPhoto, toScreen, turned, turnedSize, wholeState, withAspect, zoomed,
} from "./crop-geometry.js";
import type { CropState, Matrix, Point, Rect } from "./crop-geometry.js";

const PHOTO = { width: 1600, height: 1200 };
const apply = (m: Matrix, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] });
const close = (actual: Rect, expected: Rect) => {
  for (const key of ["x", "y", "width", "height"] as const) expect(actual[key], key).toBeCloseTo(expected[key], 6);
};
const inside = (rect: Rect, size: { width: number; height: number }) => {
  expect(rect.x).toBeGreaterThanOrEqual(-1e-9); expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
  expect(rect.x + rect.width).toBeLessThanOrEqual(size.width + 1e-9); expect(rect.y + rect.height).toBeLessThanOrEqual(size.height + 1e-9);
};

describe("an aspect chip", () => {
  it("picks the largest frame of that shape, centred on the old frame and kept on the photo", () => {
    const state: CropState = { rotation: 0, aspect: "free", rect: { x: 100, y: 100, width: 400, height: 300 } };
    const square = withAspect(state, "1:1", PHOTO);
    close(square.rect, { x: 0, y: 0, width: 1200, height: 1200 });
    expect(square.aspect).toBe("1:1");
    // Centred on the old centre (300, 250) where it fits.
    const centred = withAspect({ ...state, rect: { x: 900, y: 0, width: 400, height: 1200 } }, "3:4", PHOTO);
    close(centred.rect, { x: 1100 - 450, y: 0, width: 900, height: 1200 });
    const landscape = withAspect(state, "4:3", PHOTO);
    close(landscape.rect, { x: 0, y: 0, width: 1600, height: 1200 });
    // Free keeps the frame.
    expect(withAspect(square, "free", PHOTO).rect).toEqual(square.rect);
  });

  it("measures the shape on the turned photo", () => {
    const state = turned(wholeState(PHOTO), PHOTO);
    const landscape = withAspect(state, "4:3", PHOTO);
    // Turned, the photo is 1200 × 1600: the widest 4:3 frame is 1200 × 900.
    close(landscape.rect, { x: 0, y: 350, width: 1200, height: 900 });
  });
});

describe("turning the photo", () => {
  it("turns the frame with the photo and swaps 4:3 and 3:4", () => {
    const state: CropState = { rotation: 0, aspect: "4:3", rect: { x: 100, y: 200, width: 400, height: 300 } };
    const once = turned(state, PHOTO);
    expect(once.rotation).toBe(1); expect(once.aspect).toBe("3:4");
    // The top left of the frame moves to the top right after a clockwise turn.
    close(once.rect, { x: 1200 - (200 + 300), y: 100, width: 300, height: 400 });
    inside(once.rect, turnedSize(PHOTO, 1));
    const full = turned(turned(turned(once, PHOTO), PHOTO), PHOTO);
    expect(full.rotation).toBe(0); expect(full.aspect).toBe("4:3");
    close(full.rect, state.rect);
    expect(turned({ ...state, aspect: "1:1" }, PHOTO).aspect).toBe("1:1");
  });

  it("maps every corner of the photo where a canvas turn puts it", () => {
    for (const rotation of [0, 1, 2, 3] as const) {
      const m = placement(PHOTO, rotation, 1);
      const size = turnedSize(PHOTO, rotation);
      const corners = [{ x: 0, y: 0 }, { x: PHOTO.width, y: 0 }, { x: 0, y: PHOTO.height }, { x: PHOTO.width, y: PHOTO.height }].map(p => apply(m, p));
      expect(Math.min(...corners.map(p => p.x))).toBeCloseTo(0); expect(Math.max(...corners.map(p => p.x))).toBeCloseTo(size.width);
      expect(Math.min(...corners.map(p => p.y))).toBeCloseTo(0); expect(Math.max(...corners.map(p => p.y))).toBeCloseTo(size.height);
    }
    // A quarter turn clockwise: the top left corner goes to the top right.
    expect(apply(placement(PHOTO, 1, 1), { x: 0, y: 0 })).toEqual({ x: 1200, y: 0 });
    expect(apply(placement(PHOTO, 2, 1), { x: 0, y: 0 })).toEqual({ x: 1600, y: 1200 });
    expect(apply(placement(PHOTO, 3, 1), { x: 0, y: 0 })).toEqual({ x: 0, y: 1600 });
    // Scale and offset follow the turn.
    expect(apply(placement(PHOTO, 1, 0.5, -10, -20), { x: 0, y: 0 })).toEqual({ x: 590, y: -20 });
  });
});

describe("moving and resizing the frame", () => {
  it("keeps the frame on the photo when it moves", () => {
    const rect = { x: 100, y: 100, width: 400, height: 300 };
    expect(moved(rect, -500, 50, PHOTO)).toEqual({ ...rect, x: 0, y: 150 });
    expect(moved(rect, 5000, 5000, PHOTO)).toEqual({ ...rect, x: 1200, y: 900 });
  });

  it("drags a corner while the opposite one stays, never past the photo or below the smallest size", () => {
    const rect = { x: 400, y: 300, width: 800, height: 600 };
    close(resized(rect, "se", { x: 1400, y: 1000 }, PHOTO, 0), { x: 400, y: 300, width: 1000, height: 700 });
    close(resized(rect, "nw", { x: -100, y: -100 }, PHOTO, 0), { x: 0, y: 0, width: 1200, height: 900 });
    close(resized(rect, "se", { x: 99999, y: 99999 }, PHOTO, 0), { x: 400, y: 300, width: 1200, height: 900 });
    const min = minSide(PHOTO);
    expect(min).toBe(60);
    close(resized(rect, "ne", { x: 0, y: 99999 }, PHOTO, 0), { x: 400, y: 900 - min, width: min, height: min });
  });

  it("keeps the aspect when a corner is dragged, the larger movement winning", () => {
    const rect = { x: 0, y: 0, width: 400, height: 400 };
    const next = resized(rect, "se", { x: 600, y: 500 }, PHOTO, 1);
    close(next, { x: 0, y: 0, width: 600, height: 600 });
    // Never taller than the photo: 4:3 limited by the height.
    const tall = resized({ x: 0, y: 0, width: 400, height: 300 }, "se", { x: 5000, y: 5000 }, PHOTO, 4 / 3);
    close(tall, { x: 0, y: 0, width: 1600, height: 1200 });
    const small = resized(rect, "se", { x: 1, y: 1 }, PHOTO, 3 / 4);
    expect(small.width).toBeCloseTo(60); expect(small.height).toBeCloseTo(80);
  });

  it("moves the frame and corners in steps of 1 % of the longer side, 10 % with Shift", () => {
    expect(keyStep(PHOTO, false)).toBe(16); expect(keyStep(PHOTO, true)).toBe(160);
    const rect = { x: 400, y: 300, width: 800, height: 600 };
    close(cornerByKey(rect, "se", 16, 0, PHOTO, 0), { ...rect, width: 816 });
    close(cornerByKey(rect, "nw", 0, -160, PHOTO, 0), { x: 400, y: 140, width: 800, height: 760 });
    // With a fixed aspect the key's axis decides.
    close(cornerByKey(rect, "se", 0, 30, PHOTO, 4 / 3), { x: 400, y: 300, width: 840, height: 630 });
  });
});

describe("the view and zoom", () => {
  it("fits the frame into the stage, centred, and maps points both ways", () => {
    const rect = { x: 400, y: 300, width: 800, height: 600 };
    const view = fitView(rect, { width: 448, height: 848 }, 24);
    expect(view.scale).toBeCloseTo(0.5);
    close(frameOf(view, rect), { x: 24, y: (848 - 300) / 2, width: 400, height: 300 });
    const point = { x: 123, y: 456 };
    const back = toPhoto(view, toScreen(view, point));
    expect(back.x).toBeCloseTo(123); expect(back.y).toBeCloseTo(456);
  });

  it("zooms the photo under a frame that stays in place, within the photo and the smallest size", () => {
    const frame = { x: 24, y: 274, width: 400, height: 300 };
    const anchor = { x: 800, y: 600 }; const at = { x: 224, y: 424 };
    // Twice the scale: half the cut-out, around the same photo point.
    close(zoomed(frame, 1, anchor, at, PHOTO), { x: 600, y: 450, width: 400, height: 300 });
    // Zooming out never shows more than the photo.
    const out = zoomed(frame, 0.01, anchor, at, PHOTO);
    close(out, { x: 0, y: 0, width: 1600, height: 1200 });
    // Zooming in stops at the smallest size.
    const deep = zoomed(frame, 1000, anchor, at, PHOTO);
    expect(Math.min(deep.width, deep.height)).toBeCloseTo(minSide(PHOTO));
    inside(deep, PHOTO);
  });
});

describe("the crop handed on", () => {
  it("is null for the whole, upright photo and fractions of the turned photo otherwise", () => {
    expect(cropFor(wholeState(PHOTO), PHOTO)).toBeNull();
    expect(isWhole({ rotation: 0, aspect: "1:1", rect: { x: 0.2, y: 0.3, width: 1599.5, height: 1199.6 } }, PHOTO)).toBe(true);
    const state: CropState = { rotation: 1, aspect: "free", rect: { x: 0, y: 0, width: 1200, height: 1600 } };
    expect(cropFor(state, PHOTO)).toEqual({ rotation: 1, aspect: "free", x: 0, y: 0, width: 1, height: 1 });
    const crop = cropFor({ rotation: 0, aspect: "1:1", rect: { x: 400, y: 0, width: 1200, height: 1200 } }, PHOTO)!;
    expect(crop).toEqual({ rotation: 0, aspect: "1:1", x: 0.25, y: 0, width: 0.75, height: 1 });
    // The same crop opens the editor where it was.
    expect(stateFor(PHOTO, crop).rect).toEqual({ x: 400, y: 0, width: 1200, height: 1200 });
    expect(sameCrop(crop, { ...crop })).toBe(true);
    expect(sameCrop(crop, { ...crop, x: 0.26 })).toBe(false);
    expect(sameCrop(null, null)).toBe(true); expect(sameCrop(crop, null)).toBe(false);
  });

  it("applies to the original at its own size, capped on the longer side", () => {
    const crop = { rotation: 1 as const, aspect: "free" as const, x: 0.25, y: 0.5, width: 0.5, height: 0.25 };
    // Turned, a 4000 × 3000 original is 3000 × 4000.
    expect(cropRegion(crop, { width: 4000, height: 3000 })).toEqual({ x: 750, y: 2000, width: 1500, height: 1000 });
    expect(outputSize(crop, { width: 4000, height: 3000 }, 2048)).toEqual({ width: 1500, height: 1000 });
    expect(outputSize({ ...crop, width: 1, height: 1, x: 0, y: 0 }, { width: 4000, height: 3000 }, 2048)).toEqual({ width: 1536, height: 2048 });
    expect(outputSize(null, { width: 800, height: 600 }, 2048)).toEqual({ width: 800, height: 600 });
  });
});
