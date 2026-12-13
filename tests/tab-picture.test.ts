import { expect, test } from "bun:test";
import { PREVIEW_PICTURE_WIDTH, shrinkSteps, thumbEncoding, thumbSize, THUMB_HEIGHT, THUMB_WIDTH } from "../src/workspace/tabPicture";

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

test("the picture is the preview's width times the density, and covers a tile", () => {
  const page = 2200 / 1600;
  expect(PREVIEW_PICTURE_WIDTH).toBe(168);
  expect(thumbSize(page, 1, 1)).toEqual({ width: 168, height: 231 });
  expect(thumbSize(page, 1, 2)).toEqual({ width: 336, height: 462 });
  expect(thumbSize(page, 14 / 11, 1).width).toBe(Math.round(168 * 14 / 11));
  // A landscape page still covers the 96 × 132 tile without stretching.
  const landscape = thumbSize(0.5, 1, 1);
  expect(landscape.height).toBeGreaterThanOrEqual(THUMB_HEIGHT);
  expect(landscape.width).toBeGreaterThanOrEqual(THUMB_WIDTH);
  // Junk aspect falls back to the tile's shape.
  expect(thumbSize(Number.NaN, 1, 1).width).toBe(168);
});

test("PNG below 2× density, JPEG at 0.92 or better from 2×", () => {
  expect(thumbEncoding(1)).toEqual(["image/png"]);
  expect(thumbEncoding(1.25)).toEqual(["image/png"]);
  const [type, quality] = thumbEncoding(2);
  expect(type).toBe("image/jpeg");
  expect(quality).toBeGreaterThanOrEqual(0.92);
});
