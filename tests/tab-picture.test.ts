import { expect, test } from "bun:test";
import { PICTURE_ASPECT, shrinkSteps, thumbArea, thumbEncoding, thumbSize, THUMB_HEIGHT, THUMB_WIDTH } from "../src/workspace/tabPicture";
import { PREVIEW_ASPECT, previewPanel } from "../src/reader/tabSwitcherModel";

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

test("one 282 × 176 picture (16:10) times the density serves the tiles and the preview at its own size", () => {
  expect([THUMB_WIDTH, THUMB_HEIGHT]).toEqual([282, 176]);
  expect(Math.abs(THUMB_WIDTH / THUMB_HEIGHT - 1 / PICTURE_ASPECT)).toBeLessThan(0.005);
  expect(1 / PREVIEW_ASPECT).toBe(PICTURE_ASPECT);
  // The palette preview's box (Recent + 7 rows) is the picture's size, never larger.
  const panel = previewPanel(true, { rows: 7, cols: 2 }, { width: 1000, scale: 1 })!;
  expect(panel.height).toBe(THUMB_HEIGHT);
  expect(panel.width).toBeLessThanOrEqual(THUMB_WIDTH);
  expect(THUMB_WIDTH - panel.width).toBeLessThan(1);
  expect(thumbSize(1, 1)).toEqual({ width: 282, height: 176 });
  expect(thumbSize(1, 2)).toEqual({ width: 564, height: 352 });
  expect(thumbSize(14 / 11, 1)).toEqual({ width: Math.round(282 * 14 / 11), height: Math.round(176 * 14 / 11) });
});

// A 1000 × 700 viewport at the window's top left, in CSS px.
const view = { left: 0, top: 0, width: 1000, height: 700 };
const strip = (left: number, top: number, width: number) => ({ left, top, width, height: width * 10 / 16 });

test("a page fit to width: the page's width, from the viewport's top, 16:10", () => {
  // Scrolled into the page: its top is above the viewport.
  expect(thumbArea([{ left: 0, top: -300, width: 1000, height: 1294 }], view)).toEqual(strip(0, 0, 1000));
});

test("a page wider than the window (zoomed in): the visible part", () => {
  expect(thumbArea([{ left: -400, top: -500, width: 1800, height: 2330 }], view)).toEqual(strip(0, 0, 1000));
});

test("a page narrower than the window: the dark sides stay out", () => {
  expect(thumbArea([{ left: 250, top: -100, width: 500, height: 647 }], view)).toEqual(strip(250, 0, 500));
});

test("the first page's top lower than the viewport's: no dark band above it", () => {
  expect(thumbArea([{ left: 250, top: 40, width: 500, height: 647 }], view)).toEqual(strip(250, 40, 500));
});

test("a continuous page break inside the strip: both pages, one strip", () => {
  const pages = [{ left: 250, top: -500, width: 500, height: 647 }, { left: 250, top: 157, width: 500, height: 647 }];
  expect(thumbArea(pages, view)).toEqual(strip(250, 0, 500));
});

test("a spread: across both pages; pages out of view do not count", () => {
  const pages = [
    { left: 80, top: 20, width: 410, height: 530 }, { left: 510, top: 20, width: 410, height: 530 },
    { left: -900, top: 20, width: 410, height: 530 }, { left: 80, top: 900, width: 410, height: 530 },
  ];
  expect(thumbArea(pages, view)).toEqual(strip(80, 20, 840));
  expect(thumbArea([{ left: 0, top: 800, width: 500, height: 600 }], view)).toBeNull();
});

test("PNG below 2× density, JPEG at 0.92 or better from 2×", () => {
  expect(thumbEncoding(1)).toEqual(["image/png"]);
  expect(thumbEncoding(1.25)).toEqual(["image/png"]);
  const [type, quality] = thumbEncoding(2);
  expect(type).toBe("image/jpeg");
  expect(quality).toBeGreaterThanOrEqual(0.92);
});
