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

/** Switcher thumbnail size in CSS pixels (docs/DESIGN.md, Ctrl+Tab previews); drawn at twice that. */
export const THUMB_WIDTH = 96, THUMB_HEIGHT = 132;

/**
 * A small picture of the page most visible in `viewport` for the Ctrl+Tab
 * switcher, as a JPEG data URL (a few kilobytes), drawn from the same page
 * canvases as the wake picture, with the SVG recolor matrix baked in. The
 * page covers the thumbnail, anchored at its top. Null when nothing is drawn.
 */
export function drawTabThumb(slot: HTMLElement, viewport: HTMLElement): string | null {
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
  const work = document.createElement("canvas");
  work.width = THUMB_WIDTH * 2; work.height = THUMB_HEIGHT * 2;
  const context = work.getContext("2d");
  if (!context) return null;
  const source = best.canvas;
  const scale = Math.max(work.width / source.width, work.height / source.height);
  try {
    context.drawImage(source, (work.width - source.width * scale) / 2, 0, source.width * scale, source.height * scale);
  } catch { return null; }
  if (appearance.filterMatrix) applyColorMatrix(context, work.width, work.height, appearance.filterMatrix);
  const url = work.toDataURL("image/jpeg", 0.8);
  work.width = 0; work.height = 0;
  return url;
}
