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
  /**
   * Its pixels, kept decoded beside the JPEG so it shows without decoding
   * (the likeliest sleeping EPUB tabs to come back; see decodeTabPicture).
   */
  decoded?: HTMLCanvasElement | null;
  /** What the footer said beside the title (the page number), for a picture that stands in for the page on screen. */
  status?: string;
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
 * into the pixels instead). Null without a reader, and while it only previews a
 * theme: no picture of a tab may keep a preview's colours.
 */
export function readAppearance(slot: Element): { key: string; filterMatrix: string | null } | null {
  const layout = slot.querySelector<HTMLElement>(".reader-layout");
  const key = layout?.dataset.appearance;
  // Colours that are only shown (live preview), or a page still in them: no picture is taken.
  if (!layout || !key || layout.dataset.preview || layout.querySelector("canvas[data-held]")) return null;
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
 * An EPUB tab's picture from `capture_epub_tab`'s pixels (an 8-byte header of
 * width and height, then packed RGBA rows), covering the whole window as the
 * reader webview does. `appearance` is what it was taken with (see
 * pictureFits). Null for malformed data.
 */
export function pictureFromPixels(data: ArrayBuffer, appearance: string): TabPicture | null {
  if (data.byteLength < 8) return null;
  const header = new DataView(data, 0, 8);
  const width = header.getUint32(0, true), height = header.getUint32(4, true);
  if (!width || !height || data.byteLength !== 8 + width * height * 4) return null;
  const work = document.createElement("canvas");
  work.width = width; work.height = height;
  const context = work.getContext("2d");
  if (!context) return null;
  context.putImageData(new ImageData(new Uint8ClampedArray(data, 8), width, height), 0, 0);
  const picture: TabPicture = {
    canvas: work, url: null, left: 0, top: 0, width: window.innerWidth, height: window.innerHeight,
    windowWidth: window.innerWidth, windowHeight: window.innerHeight, appearance,
  };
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
export function encodeTabPicture(picture: TabPicture, { keepDecoded = false }: { keepDecoded?: boolean } = {}): Promise<boolean> {
  const canvas = picture.canvas;
  if (!canvas || picture.url) return Promise.resolve(false);
  return new Promise(resolve => {
    canvas.toBlob(blob => {
      if (!blob || picture.canvas !== canvas) { resolve(false); return; }
      picture.url = URL.createObjectURL(blob);
      picture.canvas = null;
      // Kept as its decoded pixels, or freed.
      if (keepDecoded) picture.decoded = canvas;
      else { canvas.width = 0; canvas.height = 0; }
      resolve(true);
    }, "image/jpeg", JPEG_QUALITY);
  });
}

/** Decodes `picture`'s JPEG into `decoded`, ahead of showing it (EPUB wake pictures). */
export async function decodeTabPicture(picture: TabPicture): Promise<void> {
  const url = picture.url;
  if (!url || picture.decoded) return;
  const image = new Image();
  image.src = url;
  try { await image.decode(); } catch { return; }
  if (picture.url !== url || picture.decoded) return;
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  canvas.getContext("2d")?.drawImage(image, 0, 0);
  picture.decoded = canvas;
}

/** Frees `picture`'s decoded pixels; its JPEG stays. */
export function dropDecodedPicture(picture: TabPicture): void {
  if (picture.decoded) { picture.decoded.width = 0; picture.decoded.height = 0; }
  picture.decoded = null;
}

const pictureKeys = new WeakMap<TabPicture, number>();
let nextPictureKey = 0;
/** A stable key per picture object: a cover keyed by it remounts (and copies its source again) for a new picture. */
export function pictureKey(picture: TabPicture): number {
  let key = pictureKeys.get(picture);
  if (key === undefined) { key = nextPictureKey++; pictureKeys.set(picture, key); }
  return key;
}

export function releaseTabPicture(picture: TabPicture): void {
  livePictures.delete(picture);
  if (picture.url) URL.revokeObjectURL(picture.url);
  if (picture.canvas) { picture.canvas.width = 0; picture.canvas.height = 0; }
  dropDecodedPicture(picture);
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

/**
 * The picture's size in CSS pixels at the 11 px chrome size, about 16:10: the
 * palette preview panel's (as tall as the tab switcher's sheet, 7 rows in all
 * = 154 px, so 246.4 wide, rounded up so it is never shown larger than
 * drawn) and the Ctrl+Tab tile's largest, drawn once for both
 * (docs/DESIGN.md, Document tabs and Ctrl+Tab previews).
 * tests/tab-switcher-model.test.ts checks it against sheetHeight().
 */
export const THUMB_WIDTH = 247, THUMB_HEIGHT = 154;
/** The picture's shape, height over width. */
export const PICTURE_ASPECT = 10 / 16;

/**
 * A tab's picture, shared by the Ctrl+Tab tiles and the palette's preview
 * panel: a landscape strip of what was on screen, the full page width across,
 * drawn at THUMB_WIDTH × THUMB_HEIGHT times the chrome scale and the screen's
 * pixel density.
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
};

export type CanvasRect = { x: number; y: number; width: number; height: number };
export type Box = { left: number; top: number; width: number; height: number };

/** The picture's size in image pixels at chrome `scale` and `density`. */
export function thumbSize(scale: number, density: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(THUMB_WIDTH * scale * density)),
    height: Math.max(1, Math.round(THUMB_HEIGHT * scale * density)),
  };
}

const overlaps = (box: Box, view: Box) =>
  box.width > 0 && box.height > 0 && box.left < view.left + view.width && box.left + box.width > view.left &&
  box.top < view.top + view.height && box.top + box.height > view.top;

/**
 * The strip of the screen a tab's picture shows, in the same CSS px as its
 * inputs: across, the visible pages' left and right edges inside the viewport,
 * untrimmed (so the dark sides beside narrow pages stay out; a spread covers
 * both pages); down, from the viewport's top, or the first visible page's top
 * if that is lower, for a 16:10 height, cut only at the bottom. What lies
 * below the viewport was not on screen and is drawn as background. Null when
 * no page is in view.
 */
export function thumbArea(pages: readonly Box[], view: Box): Box | null {
  const visible = pages.filter(page => overlaps(page, view));
  if (!visible.length) return null;
  const left = Math.max(view.left, Math.min(...visible.map(page => page.left)));
  const right = Math.min(view.left + view.width, Math.max(...visible.map(page => page.left + page.width)));
  const top = Math.max(view.top, Math.min(...visible.map(page => page.top)));
  const width = right - left;
  return { left, top, width, height: width * PICTURE_ASPECT };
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
 * dense text page: 247 × 154 at 1×, PNG 36 KB and JPEG 16 KB; 494 × 308 at 2×,
 * PNG 143 KB and JPEG 63 KB), so 64 tabs stay near 2.5–4 MB.
 */
export function thumbEncoding(density: number): ["image/png"] | ["image/jpeg", number] {
  return density >= 2 ? ["image/jpeg", 0.92] : ["image/png"];
}

/** Widest composite canvas the strip is assembled on before shrinking (canvas px). */
const COMPOSITE_LIMIT = 2048;

/**
 * Tab `slot`'s picture for the Ctrl+Tab tiles and the palette preview: the
 * strip thumbArea picks of what `viewport` shows (the full width of the
 * visible pages, no trim), drawn the way the wake picture is (every visible
 * page canvas at its place, onto the reader's background) at thumbSize for
 * chrome `scale` and the pixel density, via halving steps, with the SVG
 * recolor matrix baked in after the last shrink. A strip with fewer pixels
 * than that is drawn at its own size (the boxes then stretch it a little).
 * Null when nothing is drawn.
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

  // Shrink the strip to the picture's size in halving steps; a strip with
  // fewer pixels than that is drawn at its own size, never scaled up.
  const wanted = thumbSize(scale, density());
  const size = composite.width >= wanted.width ? wanted
    : { width: composite.width, height: Math.max(1, Math.round(composite.width * wanted.height / wanted.width)) };
  let work: HTMLCanvasElement | null;
  try {
    work = shrinkInSteps(composite, { x: 0, y: 0, width: composite.width, height: composite.height }, size.width, size.height);
  } catch { work = null; }
  release(composite);
  const workContext = work?.getContext("2d");
  if (!work || !workContext) { release(work); return null; }
  // SVG recolor mode filters only the page canvases in CSS: bake the same matrix into their pixels, then the background goes behind.
  if (appearance.filterMatrix) applyColorMatrix(workContext, work.width, work.height, appearance.filterMatrix);
  underlay(workContext, work.width, work.height);
  const [type, quality] = thumbEncoding(density());
  const url = work.toDataURL(type, quality);
  const relative = (box: Box): Box => ({ ...box, left: box.left - view.left, top: box.top - view.top });
  const thumb: TabThumb = { url, width: work.width, height: work.height, density: density(), area: relative(full) };
  release(work);
  return thumb;
}

const density = () => window.devicePixelRatio || 1;

/** An EPUB tab's title card: its ground and text colours (metal ramp stops) and the chrome font. */
export type TitleCardStyle = { background: string; color: string; font: string };

/**
 * An EPUB tab's picture in the previews: a title card, since the shell cannot
 * read a reader webview's pixels. Only for preview tiles: it is never shown in
 * place of a document (the reader stays on screen, under the shell). The tab picture's size (THUMB_WIDTH × THUMB_HEIGHT at 11 px
 * chrome, scaled, times the density), filled with the ramp's darkest stop, the
 * full title in the chrome font at the chrome size, left-aligned from the
 * footer's padding and cut to two lines with an ellipsis. No rendering of the
 * book itself.
 */
export function drawTitleCard(title: string, style: TitleCardStyle, scale = 1): TabThumb | null {
  const ratio = density();
  const { width, height } = thumbSize(scale, ratio);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = style.background;
  context.fillRect(0, 0, width, height);
  const px = ratio * scale;
  context.font = `${Math.round(11 * px)}px ${style.font}`;
  context.fillStyle = style.color;
  context.textBaseline = "top";
  const inset = Math.round(12 * px), line = Math.round(16 * px), room = width - inset * 2;
  const lines: string[] = [];
  let current = "";
  for (const word of title.split(/\s+/).filter(Boolean)) {
    const next = current ? `${current} ${word}` : word;
    if (context.measureText(next).width <= room || !current) { current = next; continue; }
    lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  const shown = lines.slice(0, 2);
  const last = shown.length - 1;
  // Past two lines, or one word wider than the card: the last line ends with an ellipsis.
  if (last >= 0 && (lines.length > 2 || context.measureText(shown[last]!).width > room)) {
    let text = shown[last]!;
    while (text && context.measureText(`${text}…`).width > room) text = text.slice(0, -1);
    shown[last] = `${text.trimEnd()}…`;
  }
  shown.forEach((text, index) => context.fillText(text, inset, inset + index * line));
  const [type, quality] = thumbEncoding(ratio);
  const url = canvas.toDataURL(type, quality);
  canvas.width = 0; canvas.height = 0;
  return { url, width, height, density: ratio, area: { left: 0, top: 0, width: width / ratio, height: height / ratio } };
}

/**
 * Where a cover of `width` × `height` sits in a tile of `tileWidth` ×
 * `tileHeight`: whole (never cropped), as large as fits but never larger than
 * itself, centred. The sides around it take the ramp's darkest stop.
 */
export function coverPlacement(width: number, height: number, tileWidth: number, tileHeight: number): CanvasRect {
  const scale = Math.min(1, tileWidth / width, tileHeight / height);
  const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
  return { x: Math.round((tileWidth - w) / 2), y: Math.round((tileHeight - h) / 2), width: w, height: h };
}

/** A tile's `area`: the strip it shows of the window, here its top at the window's width. */
const windowArea = (): Box => ({ left: 0, top: 0, width: window.innerWidth, height: window.innerWidth * PICTURE_ASPECT });

/** Encodes a drawn tile canvas as a TabThumb and frees the canvas. */
function encodeTile(canvas: HTMLCanvasElement): TabThumb {
  const [type, quality] = thumbEncoding(density());
  const url = canvas.toDataURL(type, quality);
  const thumb: TabThumb = { url, width: canvas.width, height: canvas.height, density: density(), area: windowArea() };
  canvas.width = 0; canvas.height = 0;
  return thumb;
}

/**
 * An EPUB tab's tile from its cover (sent by its reader as base64 RGBA,
 * checked in Rust): checked again, made opaque, and drawn whole and centred
 * on a tile of thumbSize for chrome `scale` filled with `background` (the
 * ramp's darkest stop). Null if the pixels do not match their size.
 */
export function coverThumb(cover: { width: number; height: number; pixels: string }, background: string, scale = 1): TabThumb | null {
  const { width, height } = cover;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 820 || height > 512) return null;
  let bytes: Uint8ClampedArray<ArrayBuffer>;
  try {
    const binary = atob(cover.pixels);
    if (binary.length !== width * height * 4) return null;
    bytes = new Uint8ClampedArray(new ArrayBuffer(binary.length));
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  } catch { return null; }
  for (let index = 3; index < bytes.length; index += 4) bytes[index] = 255;
  const source = document.createElement("canvas");
  source.width = width; source.height = height;
  const tile = document.createElement("canvas");
  const size = thumbSize(scale, density());
  tile.width = size.width; tile.height = size.height;
  const sourceContext = source.getContext("2d"), context = tile.getContext("2d");
  if (!sourceContext || !context) { source.width = 0; tile.width = 0; return null; }
  sourceContext.putImageData(new ImageData(bytes, width, height), 0, 0);
  context.fillStyle = background;
  context.fillRect(0, 0, tile.width, tile.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const at = coverPlacement(width, height, tile.width, tile.height);
  context.drawImage(source, at.x, at.y, at.width, at.height);
  source.width = 0; source.height = 0;
  return encodeTile(tile);
}

/** An EPUB tab's tile from its page (capture_epub_tab with a tile size): packed RGBA after the 8-byte header. */
export function pageThumb(data: ArrayBuffer): TabThumb | null {
  if (data.byteLength < 8) return null;
  const header = new DataView(data, 0, 8);
  const width = header.getUint32(0, true), height = header.getUint32(4, true);
  if (!width || !height || width > 1024 || height > 1024 || data.byteLength !== 8 + width * height * 4) return null;
  const tile = document.createElement("canvas");
  tile.width = width; tile.height = height;
  const context = tile.getContext("2d");
  if (!context) return null;
  context.putImageData(new ImageData(new Uint8ClampedArray(data, 8), width, height), 0, 0);
  return encodeTile(tile);
}
