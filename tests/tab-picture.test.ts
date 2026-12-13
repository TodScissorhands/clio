import { expect, test } from "bun:test";
import { CROP_SCALE, PREVIEW_PICTURE_WIDTH, shrinkSteps, thumbCrop, thumbEncoding, thumbSize, THUMB_HEIGHT, THUMB_WIDTH } from "../src/workspace/tabPicture";

// Page pictures for the Ctrl+Tab tiles and the palette preview: drawn at the
// shown size times the pixel density, shrunk in halving steps.
test("the shrink plan halves, never more than 2× per step, and ends on the target", () => {
  expect(shrinkSteps(1600, 168)).toEqual([800, 400, 336, 168]);
  expect(shrinkSteps(2400, 336)).toEqual([1200, 672, 336]);
  expect(shrinkSteps(300, 168)).toEqual([168]);
  expect(shrinkSteps(168, 168)).toEqual([168]);
  expect(shrinkSteps(100, 168)).toEqual([168]);
  for (const [from, to] of [[1600, 168], [5000, 168], [1601, 167], [3000, 214], [337, 168]] as const) {
    const steps = shrinkSteps(from, to);
    let previous: number = from;
    for (const width of steps) {
      expect(previous / width).toBeLessThanOrEqual(2);
      previous = width;
    }
    expect(steps.at(-1)).toBe(to);
  }
});

test("the picture is the preview's width times the density, in the tile's page shape", () => {
  expect(PREVIEW_PICTURE_WIDTH).toBe(168);
  expect(THUMB_WIDTH / THUMB_HEIGHT).toBeCloseTo(96 / 132, 6);
  expect(thumbSize(1, 1)).toEqual({ width: 168, height: 231 });
  expect(thumbSize(1, 2)).toEqual({ width: 336, height: 462 });
  expect(thumbSize(14 / 11, 1).width).toBe(Math.round(168 * 14 / 11));
});

// The crop is 144 / 0.6 = 240 CSS px wide at chrome 11, 330 tall (the tile's shape).
const CROP_W = THUMB_WIDTH / CROP_SCALE, CROP_H = CROP_W * THUMB_HEIGHT / THUMB_WIDTH;
const view = { left: 0, top: 0, width: 1200, height: 800 };

test("the crop is 240 × 330 CSS px at chrome 11, scaled with the chrome size", () => {
  expect(CROP_SCALE).toBe(0.6);
  expect(CROP_W).toBe(240);
  expect(CROP_H).toBe(330);
  // A 1:1 canvas (CSS px = canvas px) makes the sizes readable.
  const page = { left: 200, top: 0, width: 800, height: 1100 };
  expect(thumbCrop(page, view, { width: 800, height: 1100 }, 14 / 11)).toMatchObject({ width: Math.round(240 * 14 / 11), height: Math.round(330 * 14 / 11) });
});

test("page top on screen: the crop starts at the page's top, centred across", () => {
  const page = { left: 200, top: 40, width: 800, height: 1100 };
  expect(thumbCrop(page, view, { width: 800, height: 1100 })).toEqual({ x: 280, y: 0, width: 240, height: 330 });
});

test("scrolled to the middle of a page: the crop starts at the top of what was visible", () => {
  // The page's top is 500 px above the viewport: the reader saw from page y = 500.
  const page = { left: 200, top: -500, width: 800, height: 1100 };
  expect(thumbCrop(page, view, { width: 800, height: 1100 })).toEqual({ x: 280, y: 500, width: 240, height: 330 });
});

test("a page narrower than the crop gives its full width at the matching height", () => {
  const page = { left: 500, top: 0, width: 200, height: 1100 };
  expect(thumbCrop(page, view, { width: 200, height: 1100 })).toEqual({ x: 0, y: 0, width: 200, height: 275 });
});

test("a page shown smaller than the crop needs gives the largest crop it allows, never scaled up", () => {
  // Fit page on a small window: 160 × 220 CSS px, the whole page in view.
  const page = { left: 20, top: 10, width: 160, height: 220 };
  expect(thumbCrop(page, { left: 0, top: 0, width: 200, height: 240 }, { width: 160, height: 220 })).toEqual({ x: 0, y: 0, width: 160, height: 220 });
  // A landscape page: its height limits the crop, which keeps the tile's shape.
  const wide = { left: 0, top: 0, width: 600, height: 200 };
  const crop = thumbCrop(wide, view, { width: 600, height: 200 })!;
  expect(crop.height).toBe(200);
  expect(crop.width).toBe(Math.round(200 * THUMB_WIDTH / THUMB_HEIGHT));
});

test("canvas px come from the canvas's own size, not devicePixelRatio", () => {
  // 800 CSS px shown from a 2400 px canvas (render scale 3), scrolled 500 px.
  const page = { left: 200, top: -500, width: 800, height: 1100 };
  expect(thumbCrop(page, view, { width: 2400, height: 3300 })).toEqual({ x: 840, y: 1500, width: 720, height: 990 });
  // Different scales across and down are each kept.
  expect(thumbCrop(page, view, { width: 1600, height: 3300 })).toEqual({ x: 560, y: 1500, width: 480, height: 990 });
});

test("the crop is clamped inside the page at its right and bottom edges", () => {
  // Only the page's right 100 px and bottom 150 px are on screen, at the viewport's top left.
  const corner = { left: -700, top: -950, width: 800, height: 1100 };
  expect(thumbCrop(corner, view, { width: 800, height: 1100 })).toEqual({ x: 560, y: 770, width: 240, height: 330 });
  // Off screen entirely: nothing to draw.
  expect(thumbCrop({ left: 1100, top: 650, width: 800, height: 1100 }, { left: 0, top: 0, width: 1000, height: 600 }, { width: 800, height: 1100 })).toBeNull();
});

test("PNG below 2× density, JPEG at 0.92 or better from 2×", () => {
  expect(thumbEncoding(1)).toEqual(["image/png"]);
  expect(thumbEncoding(1.25)).toEqual(["image/png"]);
  const [type, quality] = thumbEncoding(2);
  expect(type).toBe("image/jpeg");
  expect(quality).toBeGreaterThanOrEqual(0.92);
});
