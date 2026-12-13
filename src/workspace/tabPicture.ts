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
 * Wake pictures drawn and not yet released: tests check that none leaks. Every
 * path that drops a picture must call releaseTabPicture, or it stays here.
 */
const livePictures = new Set<TabPicture>();
/** Tests only: the wake pictures drawn and not yet released. */
export function livePicturesForTests(): ReadonlySet<TabPicture> {
  return livePictures;
}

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
  const picture = { canvas: work, url: null, ...placement };
  livePictures.add(picture);
  return picture;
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
  livePictures.delete(picture);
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

/** Ctrl+Tab tile size in CSS pixels at the 11 px chrome size, 16:10 (docs/DESIGN.md, Ctrl+Tab previews). */
export const THUMB_WIDTH = 192, THUMB_HEIGHT = 120;
/**
 * The picture's drawn size in CSS pixels at 11 px chrome, 16:10: the
 * Ctrl+Tab tile's, the larger of its two uses (the palette preview shows it
 * at 184 × 115, tabSwitcherModel.PREVIEW_PICTURE), so neither stretches it up.
 */
export const PREVIEW_PICTURE_WIDTH = THUMB_WIDTH, PREVIEW_PICTURE_HEIGHT = THUMB_HEIGHT;
/** The picture's shape, height over width. */
export const PICTURE_ASPECT = 10 / 16;
/** Margin trim (trimColumns): scan width, colour distance, share of content pixels ignored at each edge. */
export const TRIM_SCAN_WIDTH = 128, TRIM_DISTANCE = 24, TRIM_IGNORE = 0.005;
/** CSS px kept beside the trimmed content, and the narrowest trimmed share of the page width. */
export const TRIM_PAD = 8, TRIM_MIN_SHARE = 0.5;

/**
 * A tab's picture, shared by the Ctrl+Tab tiles and the palette's preview
 * panel: a landscape strip of what was on screen, the page width across,
 * drawn at the preview's size times the screen's pixel density.
 */
export type TabThumb = {
  /** A PNG data URL, or JPEG 0.92 at 2× density and above (thumbEncoding). */
  url: string;
  /** Size in image pixels. */
  width: number; height: number;
  /** devicePixelRatio when drawn. */
  density: number;
  /** The strip drawn, in CSS px relative to the viewport (thumbArea). */
  area: Box;
  /** The margin trim: the content's columns in CSS px relative to the viewport (null: none found), and its cost. */
  trim: { left: number; right: number } | null;
  trimMs: number;
};

export type CanvasRect = { x: number; y: number; width: number; height: number };
export type Box = { left: number; top: number; width: number; height: number };

/** The picture's size in image pixels at chrome `scale` and `density`. */
export function thumbSize(scale: number, density: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(PREVIEW_PICTURE_WIDTH * scale * density)),
    height: Math.max(1, Math.round(PREVIEW_PICTURE_HEIGHT * scale * density)),
  };
}

const overlaps = (box: Box, view: Box) =>
  box.width > 0 && box.height > 0 && box.left < view.left + view.width && box.left + box.width > view.left &&
  box.top < view.top + view.height && box.top + box.height > view.top;

/**
 * The strip of the screen a tab's picture shows, in the same CSS px as its
 * inputs: across, the visible pages' left and right edges inside the viewport
 * (so the dark sides beside narrow pages stay out; a spread covers both
 * pages); down, from the viewport's top, or the first visible page's top if
 * that is lower, for a 16:10 height. What lies below the viewport was not on
 * screen and is drawn as background. With `content` (trimColumns, in the same
 * px), the sides narrow to it plus TRIM_PAD each side, never below
 * TRIM_MIN_SHARE of the pages' width. Null when no page is in view.
 */
export function thumbArea(pages: readonly Box[], view: Box, content: { left: number; right: number } | null = null): Box | null {
  const visible = pages.filter(page => overlaps(page, view));
  if (!visible.length) return null;
  const left = Math.max(view.left, Math.min(...visible.map(page => page.left)));
  const right = Math.min(view.left + view.width, Math.max(...visible.map(page => page.left + page.width)));
  const top = Math.max(view.top, Math.min(...visible.map(page => page.top)));
  let from = left, to = right;
  if (content && content.right > content.left) {
    from = Math.max(left, content.left - TRIM_PAD);
    to = Math.min(right, content.right + TRIM_PAD);
    const least = (right - left) * TRIM_MIN_SHARE;
    if (to - from < least) {
      from = Math.min(Math.max((from + to) / 2 - least / 2, left), right - least);
      to = from + least;
    }
  }
  const width = to - from;
  return { left: from, top, width, height: width * PICTURE_ASPECT };
}

/**
 * The content's columns in a small RGBA scan of the strip: the background is
 * the most common colour on its border, content is any pixel with a channel
 * more than TRIM_DISTANCE from it, and TRIM_IGNORE of the content pixels at
 * each side are ignored (specks, page edges). Columns are [left, right)
 * in scan px; null when there is no content.
 */
export function trimColumns(image: { data: ArrayLike<number>; width: number; height: number }): { left: number; right: number } | null {
  const { data, width, height } = image;
  if (width < 1 || height < 1) return null;
  const counts = new Map<number, number>();
  const count = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    counts.set(key, (counts.get(key) ?? 0) + 1);
  };
  for (let x = 0; x < width; x++) { count(x, 0); count(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { count(0, y); count(width - 1, y); }
  let background = 0, best = -1;
  for (const [key, n] of counts) if (n > best) { best = n; background = key; }
  const br = background >> 16, bg = (background >> 8) & 255, bb = background & 255;
  const columns = new Array<number>(width).fill(0);
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (Math.abs(data[i] - br) > TRIM_DISTANCE || Math.abs(data[i + 1] - bg) > TRIM_DISTANCE || Math.abs(data[i + 2] - bb) > TRIM_DISTANCE) {
        columns[x]++;
        total++;
      }
    }
  }
  if (!total) return null;
  const skip = total * TRIM_IGNORE;
  let left = 0, seen = 0;
  while (left < width - 1 && seen + columns[left] <= skip) seen += columns[left++];
  let right = width - 1;
  seen = 0;
  while (right > left && seen + columns[right] <= skip) seen += columns[right--];
  return { left, right: right + 1 };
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
 * Draws `crop` of `source` into a new canvas of `width` × `height` in halving
 * steps (each at most 2×), with high-quality smoothing on every step: a
 * one-step shrink by 8× or more skips most source pixels and breaks text into
 * noise, and WebKitGTK may ignore the quality flag. A crop smaller than the
 * picture is drawn once, at its own size or the picture's, whichever is
 * smaller (see drawTabThumb: never scaled up).
 */
function shrinkInSteps(source: CanvasImageSource, crop: CanvasRect, width: number, height: number): HTMLCanvasElement | null {
  let current: CanvasImageSource = source;
  let from: CanvasRect = crop;
  let scratch: HTMLCanvasElement | null = null;
  const steps = shrinkSteps(crop.width, width);
  for (const [index, stepWidth] of steps.entries()) {
    const last = index === steps.length - 1;
    const canvas = document.createElement("canvas");
    canvas.width = stepWidth;
    canvas.height = last ? height : Math.max(1, Math.round(crop.height * stepWidth / crop.width));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(current, from.x, from.y, from.width, from.height, 0, 0, canvas.width, canvas.height);
    if (scratch) { scratch.width = 0; scratch.height = 0; }
    scratch = last ? null : canvas;
    current = canvas;
    from = { x: 0, y: 0, width: canvas.width, height: canvas.height };
  }
  return current as HTMLCanvasElement;
}

/**
 * How a picture is kept: PNG below 2× density, where every image pixel is a
 * screen pixel and JPEG's soft letter edges would show; JPEG at 0.92 from 2×
 * up, where PNG of a text strip more than doubles (measured in WebKitGTK on a
 * dense text page: 192 × 120 at 1×, PNG 32 KB and JPEG 13 KB; 384 × 240 at 2×,
 * PNG 125 KB and JPEG 50 KB), so 64 tabs stay near 2–3 MB.
 */
export function thumbEncoding(density: number): ["image/png"] | ["image/jpeg", number] {
  return density >= 2 ? ["image/jpeg", 0.92] : ["image/png"];
}

/** Widest composite canvas the strip is assembled on before shrinking (canvas px). */
const COMPOSITE_LIMIT = 2048;

/**
 * Tab `slot`'s picture for the Ctrl+Tab tiles and the palette preview: the
 * strip thumbArea picks of what `viewport` shows, its side margins trimmed
 * (trimColumns), drawn the way the wake picture is (every visible page canvas
 * at its place, onto the reader's background) at thumbSize for chrome
 * `scale` and the pixel density, via halving steps, with the SVG recolor
 * matrix baked in after the last shrink. A strip with fewer pixels than that
 * is drawn at its own size (the boxes then stretch it a little). Null when
 * nothing is drawn.
 */
export function drawTabThumb(slot: HTMLElement, viewport: HTMLElement, scale = 1): TabThumb | null {
  const appearance = readAppearance(slot);
  if (!appearance) return null;
  const bounds = viewport.getBoundingClientRect();
  const view: Box = { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
  const pages = [...viewport.querySelectorAll<HTMLCanvasElement>(".page canvas")]
    .filter(canvas => canvas.width > 0 && canvas.height > 0 && canvas.style.visibility !== "hidden" && !canvas.closest("[hidden]"))
    .map(canvas => { const r = canvas.getBoundingClientRect(); return { canvas, box: { left: r.left, top: r.top, width: r.width, height: r.height } }; })
    .filter(page => overlaps(page.box, view));
  const full = thumbArea(pages.map(page => page.box), view);
  if (!full) return null;
  // Canvas px per CSS px: the sharpest page sets the composite's resolution, within a limit.
  const k = Math.min(Math.max(...pages.map(page => page.canvas.width / page.box.width)), COMPOSITE_LIMIT / full.width);
  const composite = document.createElement("canvas");
  composite.width = Math.max(1, Math.round(full.width * k));
  composite.height = Math.max(1, Math.round(full.height * k));
  const context = composite.getContext("2d");
  if (!context) return null;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  let drawn = false;
  for (const { canvas, box } of pages) {
    // The part of this page inside both the strip and the viewport, in CSS px.
    const left = Math.max(box.left, full.left, view.left), right = Math.min(box.left + box.width, full.left + full.width, view.left + view.width);
    const top = Math.max(box.top, full.top, view.top), bottom = Math.min(box.top + box.height, full.top + full.height, view.top + view.height);
    if (right <= left || bottom <= top) continue;
    // CSS px to this canvas's own px on each axis.
    const sx = canvas.width / box.width, sy = canvas.height / box.height;
    try {
      context.drawImage(canvas, (left - box.left) * sx, (top - box.top) * sy, (right - left) * sx, (bottom - top) * sy,
        (left - full.left) * k, (top - full.top) * k, (right - left) * k, (bottom - top) * k);
      drawn = true;
    } catch { /* A canvas PDF.js is resetting: skip it. */ }
  }
  const release = (...canvases: (HTMLCanvasElement | null)[]) => { for (const c of canvases) if (c) { c.width = 0; c.height = 0; } };
  if (!drawn) { release(composite); return null; }
  const backgroundColour = getComputedStyle(viewport).backgroundColor || "#000";
  const underlay = (target: CanvasRenderingContext2D, width: number, height: number) => {
    target.globalCompositeOperation = "destination-over";
    target.fillStyle = backgroundColour;
    target.fillRect(0, 0, width, height);
    target.globalCompositeOperation = "source-over";
  };

  // Shrink the whole strip once, in halving steps, to twice the picture's width
  // (or less if it is smaller): the trimmed part, at least half of it, then
  // still has the picture's pixels, and the trim scans this small copy.
  const wanted = thumbSize(scale, density());
  const midWidth = Math.min(composite.width, 2 * wanted.width);
  let mid: HTMLCanvasElement | null;
  try {
    mid = shrinkInSteps(composite, { x: 0, y: 0, width: composite.width, height: composite.height },
      midWidth, Math.max(1, Math.round(composite.height * midWidth / composite.width)));
  } catch { mid = null; }
  release(composite);
  if (!mid) return null;

  // Trim the side margins on a small scan of the strip. Canvas drawing may be
  // deferred: one pixel read makes the copy draw now, so trimMs is the trim's own cost.
  try { mid.getContext("2d")?.getImageData(0, 0, 1, 1); } catch { /* measured either way */ }
  const trimStart = performance.now();
  let area = full, trim: { left: number; right: number } | null = null;
  try {
    const scan = document.createElement("canvas");
    scan.width = TRIM_SCAN_WIDTH; scan.height = Math.max(1, Math.round(TRIM_SCAN_WIDTH * PICTURE_ASPECT));
    const scanContext = scan.getContext("2d", { willReadFrequently: true });
    if (scanContext) {
      scanContext.imageSmoothingEnabled = true;
      scanContext.imageSmoothingQuality = "high";
      scanContext.drawImage(mid, 0, 0, scan.width, scan.height);
      underlay(scanContext, scan.width, scan.height);
      const columns = trimColumns(scanContext.getImageData(0, 0, scan.width, scan.height));
      if (columns) {
        const unit = full.width / TRIM_SCAN_WIDTH;
        trim = { left: full.left + columns.left * unit, right: full.left + columns.right * unit };
        area = thumbArea(pages.map(page => page.box), view, trim) ?? full;
      }
    }
    release(scan);
  } catch { area = full; }
  const trimMs = performance.now() - trimStart;

  const m = mid.width / full.width;
  const source: CanvasRect = {
    x: Math.round((area.left - full.left) * m), y: 0,
    width: Math.max(1, Math.min(mid.width, Math.round(area.width * m))), height: Math.max(1, Math.min(mid.height, Math.round(area.height * m))),
  };
  const size = source.width >= wanted.width ? wanted
    : { width: source.width, height: Math.max(1, Math.round(source.width * wanted.height / wanted.width)) };
  let work: HTMLCanvasElement | null;
  try {
    work = shrinkInSteps(mid, source, size.width, size.height);
  } catch { work = null; }
  release(mid);
  const workContext = work?.getContext("2d");
  if (!work || !workContext) { release(work); return null; }
  // SVG recolor mode filters only the page canvases in CSS: bake the same matrix into their pixels, then the background goes behind.
  if (appearance.filterMatrix) applyColorMatrix(workContext, work.width, work.height, appearance.filterMatrix);
  underlay(workContext, work.width, work.height);
  const [type, quality] = thumbEncoding(density());
  const url = work.toDataURL(type, quality);
  const relative = (box: Box): Box => ({ ...box, left: box.left - view.left, top: box.top - view.top });
  const thumb: TabThumb = {
    url, width: work.width, height: work.height, density: density(), area: relative(area),
    trim: trim && { left: trim.left - view.left, right: trim.right - view.left }, trimMs,
  };
  release(work);
  return thumb;
}

const density = () => window.devicePixelRatio || 1;
