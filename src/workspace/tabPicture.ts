/**
 * A still picture of a tab's visible pages, kept in memory only, shown while
 * the tab wakes so the reader never flashes empty (docs/DESIGN.md, Document
 * tabs). It is drawn when the tab goes to sleep, at CSS pixel size (one image
 * pixel per CSS pixel, so about the window size), and kept as that canvas
 * until it is encoded as a JPEG when the reader is idle: drawing is about
 * free, encoding takes a frame's worth of main thread.
 */
export type TabPicture = {
  /** The drawn picture until it is encoded; then null. */
  canvas: HTMLCanvasElement | null;
  /** The JPEG object URL once encoded. */
  url: string | null;
  /** The viewport's place inside its slot, in CSS pixels. */
  left: number; top: number; width: number; height: number;
  /** Window size when taken: after a resize the pages no longer line up. */
  windowWidth: number; windowHeight: number;
  /** The PDF appearance when taken (see readAppearance): a different one makes the picture stale. */
  appearance: string;
};

/**
 * What a reader with `settings` paints: plain pages, or recolored ones. A
 * background reader takes new settings only when it is shown again, so each
 * reader publishes its own key (data-appearance on .reader-layout).
 */
export function recolorAppearanceKey(settings: PdfRecolorSettings): string {
  if (!settings.recolor) return "plain";
  return JSON.stringify([settings.recolorLightcolor.toLowerCase(), settings.recolorDarkcolor.toLowerCase(),
    settings.recolorKeephue, settings.recolorReverseVideo, settings.recolorAdjustLightness]);
}

/**
 * The appearance the reader in `slot` shows, and its SVG recolor matrix when
 * that is a CSS filter over the canvases (pixel recolor modes bake colours
 * into the pixels instead). Null without a reader.
 */
export function readAppearance(slot: Element): { key: string; filterMatrix: string | null } | null {
  const layout = slot.querySelector<HTMLElement>(".reader-layout");
  const key = layout?.dataset.appearance;
  if (!layout || !key) return null;
  const filtered = layout.dataset.recolor === "true" && layout.dataset.recolorMode === "svg";
  const matrix = filtered ? slot.querySelector("feColorMatrix")?.getAttribute("values") ?? null : null;
  return { key, filterMatrix: matrix };
}

import type { PdfRecolorSettings } from "../pdf/recolor";

const JPEG_QUALITY = 0.82;

/**
 * Draws the rendered page canvases inside `viewport` onto its background
 * colour, synchronously (call it before the reader unmounts); null when
 * nothing is rendered.
 */
export function drawTabPicture(slot: HTMLElement, viewport: HTMLElement): TabPicture | null {
  const appearance = readAppearance(slot);
  if (!appearance) return null;
  const bounds = viewport.getBoundingClientRect();
  const width = Math.round(bounds.width), height = Math.round(bounds.height);
  if (width <= 0 || height <= 0) return null;
  const canvases = [...viewport.querySelectorAll<HTMLCanvasElement>(".page canvas")].filter(canvas =>
    canvas.width > 0 && canvas.height > 0 && canvas.style.visibility !== "hidden" && !canvas.closest("[hidden]"));
  const work = document.createElement("canvas");
  work.width = width; work.height = height;
  const context = work.getContext("2d");
  if (!context) return null;
  let drawn = false;
  for (const canvas of canvases) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom ||
      rect.right <= bounds.left || rect.left >= bounds.right) continue;
    try {
      context.drawImage(canvas, rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height);
      drawn = true;
    } catch { /* A canvas PDF.js is resetting: skip it. */ }
  }
  // SVG recolor mode filters only the page canvases in CSS: bake the same
  // colour matrix into their pixels, before the background goes behind them.
  if (drawn && appearance.filterMatrix) applyColorMatrix(context, width, height, appearance.filterMatrix);
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = getComputedStyle(viewport).backgroundColor || "transparent";
  context.fillRect(0, 0, width, height);
  context.globalCompositeOperation = "source-over";
  const slotBounds = slot.getBoundingClientRect();
  const placement = {
    left: bounds.left - slotBounds.left, top: bounds.top - slotBounds.top, width, height,
    windowWidth: window.innerWidth, windowHeight: window.innerHeight,
    appearance: appearance.key,
  };
  if (!drawn) { work.width = 0; work.height = 0; return null; }
  return { canvas: work, url: null, ...placement };
}

/**
 * Applies an SVG feColorMatrix `values` list (4×5, sRGB, offsets in 0..1) to
 * the drawn pixels, as the reader's CSS filter does on screen. Transparent
 * pixels (between pages) are left for the background.
 */
function applyColorMatrix(context: CanvasRenderingContext2D, width: number, height: number, values: string): void {
  const m = values.trim().split(/[\s,]+/).map(Number);
  if (m.length !== 20 || m.some(value => !Number.isFinite(value))) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  for (let index = 0; index < data.length; index += 4) {
    const a = data[index + 3] / 255;
    if (a === 0) continue;
    const r = data[index] / 255, g = data[index + 1] / 255, b = data[index + 2] / 255;
    data[index] = 255 * (m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4]);
    data[index + 1] = 255 * (m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9]);
    data[index + 2] = 255 * (m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14]);
    data[index + 3] = 255 * (m[15] * r + m[16] * g + m[17] * b + m[18] * a + m[19]);
  }
  context.putImageData(image, 0, 0);
}

/** Encodes a drawn picture as a JPEG and frees its canvas; false if it was released or failed. */
export function encodeTabPicture(picture: TabPicture): Promise<boolean> {
  const canvas = picture.canvas;
  if (!canvas || picture.url) return Promise.resolve(false);
  return new Promise(resolve => {
    canvas.toBlob(blob => {
      if (!blob || picture.canvas !== canvas) { resolve(false); return; }
      picture.url = URL.createObjectURL(blob);
      picture.canvas = null;
      canvas.width = 0; canvas.height = 0;
      resolve(true);
    }, "image/jpeg", JPEG_QUALITY);
  });
}

export function releaseTabPicture(picture: TabPicture): void {
  if (picture.url) URL.revokeObjectURL(picture.url);
  if (picture.canvas) { picture.canvas.width = 0; picture.canvas.height = 0; }
  picture.url = null;
  picture.canvas = null;
}

/**
 * Whether `picture` still lines up with the window as it is now and was taken
 * in the `appearance` key now shown (null: unknown, so it does not fit).
 */
export function pictureFits(picture: TabPicture, appearance: string | null): boolean {
  return appearance === picture.appearance && Math.abs(picture.windowWidth - window.innerWidth) <= 1 && Math.abs(picture.windowHeight - window.innerHeight) <= 1;
}

/** Ctrl+Tab tile size in CSS pixels at the 11 px chrome size (docs/DESIGN.md, Ctrl+Tab previews). */
export const THUMB_WIDTH = 96, THUMB_HEIGHT = 132;
/** The palette tab switcher's preview picture width at 11 px chrome: the 180 px panel less its 6 px padding each side. */
export const PREVIEW_PICTURE_WIDTH = 180 - 12;

/**
 * A tab's page picture, shared by the Ctrl+Tab tiles and the palette's
 * preview panel: drawn at the larger shown size (the preview's width) times
 * the screen's pixel density, so neither ever stretches it up.
 */
export type TabThumb = {
  /** A PNG data URL, or JPEG 0.92 at 2× density and above (see encodeThumb). */
  url: string;
  /** Size in image pixels. */
  width: number; height: number;
  /** devicePixelRatio when drawn: the CSS size is width / density. */
  density: number;
};

/**
 * The picture size in image pixels for a page of `aspect` (height / width):
 * the preview panel's width, and at least the tile's height (so a landscape
 * page still covers a tile), at chrome `scale` and pixel `density`.
 */
export function thumbSize(aspect: number, scale: number, density: number): { width: number; height: number } {
  const safe = Number.isFinite(aspect) && aspect > 0 ? aspect : THUMB_HEIGHT / THUMB_WIDTH;
  const css = Math.max(PREVIEW_PICTURE_WIDTH * scale, THUMB_HEIGHT * scale / safe, THUMB_WIDTH * scale);
  const width = Math.max(1, Math.round(css * density));
  return { width, height: Math.max(1, Math.round(width * safe)) };
}

/**
 * The widths to draw through when shrinking `from` px to `to` px: halving,
 * never more than 2× per step, with the step before the last at twice the
 * target (1600 → 800 → 400 → 336 → 168). A single step when `to` is at least
 * half of `from` (or larger).
 */
export function shrinkSteps(from: number, to: number): number[] {
  const steps: number[] = [];
  let width = from;
  while (width > 2 * to) {
    width = Math.max(Math.round(width / 2), 2 * to);
    steps.push(width);
  }
  steps.push(to);
  return steps;
}

/**
 * Draws `source` into a new canvas of `width` × `height` in halving steps
 * (each at most 2×), with high-quality smoothing on every step: a one-step
 * shrink by 8× or more skips most source pixels and breaks text into noise,
 * and WebKitGTK may ignore the quality flag.
 */
function shrinkInSteps(source: CanvasImageSource & { width: number; height: number }, width: number, height: number): HTMLCanvasElement | null {
  let current: CanvasImageSource & { width: number; height: number } = source;
  let scratch: HTMLCanvasElement | null = null;
  const steps = shrinkSteps(source.width, width);
  for (const [index, stepWidth] of steps.entries()) {
    const last = index === steps.length - 1;
    const canvas = document.createElement("canvas");
    canvas.width = stepWidth;
    canvas.height = last ? height : Math.max(1, Math.round(source.height * stepWidth / source.width));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(current, 0, 0, canvas.width, canvas.height);
    if (scratch) { scratch.width = 0; scratch.height = 0; }
    scratch = last ? null : canvas;
    current = canvas;
  }
  return current as HTMLCanvasElement;
}

/**
 * How a picture is kept: PNG (lossless letter edges) below 2× density; JPEG at
 * 0.92 from 2× up, where PNG of a text page grows past 130 KB (measured in
 * WebKitGTK on a dense text page: 168 × 231 at 1×, PNG 6.6 KB and JPEG 13.5 KB;
 * 336 × 462 at 2×, PNG 134–174 KB and JPEG 62 KB), so 64 tabs stay near 4 MB.
 */
export function thumbEncoding(density: number): ["image/png"] | ["image/jpeg", number] {
  return density >= 2 ? ["image/jpeg", 0.92] : ["image/png"];
}

/**
 * The page most visible in `viewport`, drawn whole at thumbSize for the
 * current chrome `scale` and pixel density, as a data URL (thumbEncoding), from the same
 * page canvases as the wake picture, with the SVG recolor matrix baked in
 * after the last shrink. The shown boxes crop it at the bottom. Null when
 * nothing is drawn.
 */
export function drawTabThumb(slot: HTMLElement, viewport: HTMLElement, scale = 1): TabThumb | null {
  const appearance = readAppearance(slot);
  if (!appearance) return null;
  const bounds = viewport.getBoundingClientRect();
  let best: { canvas: HTMLCanvasElement; area: number } | null = null;
  for (const canvas of viewport.querySelectorAll<HTMLCanvasElement>(".page canvas")) {
    if (!canvas.width || !canvas.height || canvas.style.visibility === "hidden" || canvas.closest("[hidden]")) continue;
    const rect = canvas.getBoundingClientRect();
    const width = Math.min(rect.right, bounds.right) - Math.max(rect.left, bounds.left);
    const height = Math.min(rect.bottom, bounds.bottom) - Math.max(rect.top, bounds.top);
    const area = width > 0 && height > 0 ? width * height : 0;
    if (area > (best?.area ?? 0)) best = { canvas, area };
  }
  if (!best) return null;
  const density = window.devicePixelRatio || 1;
  const source = best.canvas;
  const size = thumbSize(source.height / source.width, scale, density);
  let work: HTMLCanvasElement | null;
  try {
    work = shrinkInSteps(source, size.width, size.height);
  } catch { return null; }
  if (!work) return null;
  const context = work.getContext("2d");
  if (!context) return null;
  if (appearance.filterMatrix) applyColorMatrix(context, work.width, work.height, appearance.filterMatrix);
  const [type, quality] = thumbEncoding(density);
  const url = work.toDataURL(type, quality);
  const thumb = { url, width: work.width, height: work.height, density };
  work.width = 0; work.height = 0;
  return thumb;
}
