import { expect, test } from "bun:test";
import {
  PICTURE_ASPECT, PREVIEW_PICTURE_HEIGHT, PREVIEW_PICTURE_WIDTH, shrinkSteps, thumbArea, thumbEncoding, thumbSize, THUMB_HEIGHT, THUMB_WIDTH,
  TRIM_PAD, TRIM_SCAN_WIDTH, trimColumns,
} from "../src/workspace/tabPicture";
import { PREVIEW_PICTURE } from "../src/reader/tabSwitcherModel";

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

test("one 192 × 120 picture (16:10) times the density serves the tiles and the 184 × 115 preview", () => {
  expect([PREVIEW_PICTURE_WIDTH, PREVIEW_PICTURE_HEIGHT]).toEqual([192, 120]);
  expect([THUMB_WIDTH, THUMB_HEIGHT]).toEqual([192, 120]);
  expect(THUMB_HEIGHT / THUMB_WIDTH).toBe(PICTURE_ASPECT);
  // The palette shows it a little smaller, never larger.
  expect(PREVIEW_PICTURE).toEqual({ width: 184, height: 115 });
  expect(PREVIEW_PICTURE.width).toBeLessThanOrEqual(PREVIEW_PICTURE_WIDTH);
  expect(PREVIEW_PICTURE.height / PREVIEW_PICTURE.width).toBe(PICTURE_ASPECT);
  expect(thumbSize(1, 1)).toEqual({ width: 192, height: 120 });
  expect(thumbSize(1, 2)).toEqual({ width: 384, height: 240 });
  expect(thumbSize(14 / 11, 1)).toEqual({ width: Math.round(192 * 14 / 11), height: Math.round(120 * 14 / 11) });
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

test("trimmed content narrows the strip, padded, never below half the page width", () => {
  const page = [{ left: 0, top: -300, width: 1000, height: 1294 }];
  expect(TRIM_PAD).toBe(8);
  expect(thumbArea(page, view, { left: 150, right: 850 })).toEqual(strip(142, 0, 716));
  // Content in a narrow column: widened to half the page, centred on it.
  expect(thumbArea(page, view, { left: 450, right: 550 })).toEqual(strip(250, 0, 500));
  // Near an edge: the half-width box stays inside the pages.
  expect(thumbArea(page, view, { left: 10, right: 60 })).toEqual(strip(0, 0, 500));
  // Content wider than the pages: the pages' edges.
  expect(thumbArea(page, view, { left: -20, right: 1020 })).toEqual(strip(0, 0, 1000));
});

/** A synthetic scan: `background` everywhere, `ink` in the given columns of the middle rows. */
function scan(width: number, height: number, background: number[], ink: number[], columns: [number, number][], specks: [number, number][] = []) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...background, 255], i * 4);
  const paint = (x: number, y: number) => data.set([...ink, 255], (y * width + x) * 4);
  for (const [from, to] of columns) for (let y = 10; y < height - 10; y += 2) for (let x = from; x < to; x++) paint(x, y);
  for (const [x, y] of specks) paint(x, y);
  return { data, width, height };
}

test("the margin trim finds the text columns on a light page", () => {
  expect(TRIM_SCAN_WIDTH).toBe(128);
  expect(trimColumns(scan(128, 80, [255, 255, 255], [20, 20, 20], [[20, 108]]))).toEqual({ left: 20, right: 108 });
  // Light grey text 24 or less from the paper is not content; 25 is.
  expect(trimColumns(scan(128, 80, [255, 255, 255], [231, 231, 231], [[20, 108]]))).toBeNull();
  expect(trimColumns(scan(128, 80, [255, 255, 255], [230, 255, 255], [[20, 108]]))).toEqual({ left: 20, right: 108 });
});

test("the margin trim on a dark theme, and specks ignored", () => {
  // Light text on a dark page, a page-number speck far left and right: under 0.5 % of content.
  const dark = scan(128, 80, [24, 26, 30], [210, 210, 200], [[30, 100]], [[2, 70], [125, 70]]);
  expect(trimColumns(dark)).toEqual({ left: 30, right: 100 });
});

test("the margin trim of an empty page finds nothing", () => {
  expect(trimColumns(scan(128, 80, [255, 255, 255], [0, 0, 0], []))).toBeNull();
  expect(trimColumns(scan(128, 80, [18, 18, 18], [0, 0, 0], []))).toBeNull();
});

test("PNG below 2× density, JPEG at 0.92 or better from 2×", () => {
  expect(thumbEncoding(1)).toEqual(["image/png"]);
  expect(thumbEncoding(1.25)).toEqual(["image/png"]);
  const [type, quality] = thumbEncoding(2);
  expect(type).toBe("image/jpeg");
  expect(quality).toBeGreaterThanOrEqual(0.92);
});
