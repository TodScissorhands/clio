/**
 * An EPUB tab's cover and title for the shell (EPUB tabs, docs/DESIGN.md):
 * read by its reader once it is shown, sent as bounded data
 * (`forward_epub_tab_event` `cover`, `no_cover` and `title`), checked again in
 * Rust and in the shell. Only raster images become covers; anything else, a
 * failure or a slow decode means no cover, and the tile shows the page.
 */
import { hueSize, strongestHue } from "../ambient/core/coverHue";
import { shrinkSteps } from "../workspace/tabPicture";

/** The cover image types drawn; XHTML and SVG covers are not. */
export const COVER_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"] as const;
export const MAX_COVER_BYTES = 20 * 1024 * 1024;
export const MAX_COVER_PIXELS = 50_000_000;
/** The largest cover sent, in image pixels (MAX_COVER_WIDTH/HEIGHT in epub_session.rs). */
export const MAX_COVER_WIDTH = 820;
export const MAX_COVER_HEIGHT = 512;
/** A cover not drawn within this long is no cover. */
export const COVER_LIMIT_MS = 5000;
/** The longest title kept, in characters (MAX_LOCATION_CHARS in epub_session.rs). */
export const MAX_TITLE_CHARS = 300;

/**
 * The book's title from its metadata: a string or a map of languages (the
 * first non-empty one), whitespace collapsed, control characters removed, cut
 * at MAX_TITLE_CHARS. Null when nothing is left.
 */
export function bookTitle(title: unknown): string | null {
  const candidates = typeof title === "string" ? [title]
    : title && typeof title === "object" ? Object.values(title as Record<string, unknown>).filter((value): value is string => typeof value === "string") : [];
  for (const candidate of candidates) {
    const clean = Array.from(candidate.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim()).slice(0, MAX_TITLE_CHARS).join("").trim();
    if (clean) return clean;
  }
  return null;
}

/**
 * The size a cover of `width` × `height` is drawn at: as tall as `target`
 * (the tile's height in image pixels), at most MAX_COVER_HEIGHT high and
 * MAX_COVER_WIDTH wide, keeping its shape and never larger than itself.
 */
export function coverSize(width: number, height: number, target: number): { width: number; height: number } {
  const scale = Math.min(1, Math.min(target, MAX_COVER_HEIGHT) / height, MAX_COVER_WIDTH / width);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export type CoverPixels = { width: number; height: number; pixels: string };

/** RGBA bytes as standard base64. */
function base64(bytes: Uint8ClampedArray): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

/** Draws `blob` as the cover at `target` px high (see coverSize): its RGBA pixels in base64, or null (see coverImage). */
export async function drawCover(blob: Blob | null, target: number): Promise<CoverPixels | null> {
  const image = await coverImage(blob, (width, height) => coverSize(width, height, target));
  return image && { width: image.width, height: image.height, pixels: base64(image.data) };
}

/**
 * Draws `blob` at `sizeOf` its own size on opaque white, shrinking in halving
 * steps, and returns its pixels, or null if it is not a raster image within
 * the limits. Everything it made is freed.
 */
async function coverImage(blob: Blob | null, sizeOf: (width: number, height: number) => { width: number; height: number }): Promise<ImageData | null> {
  if (!blob || blob.size === 0 || blob.size > MAX_COVER_BYTES || !(COVER_TYPES as readonly string[]).includes(blob.type.toLowerCase())) return null;
  const url = URL.createObjectURL(blob);
  const canvases: HTMLCanvasElement[] = [];
  const image = new Image();
  try {
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error("not an image")); image.src = url; });
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height || width * height > MAX_COVER_PIXELS) return null;
    const size = sizeOf(width, height);
    let source: CanvasImageSource = image;
    let from = { width, height };
    for (const [index, stepWidth] of shrinkSteps(width, size.width).entries()) {
      const canvas = document.createElement("canvas");
      canvases.push(canvas);
      canvas.width = stepWidth;
      canvas.height = Math.max(1, Math.round(height * stepWidth / width));
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      // The first step lays the image on white, so a transparent cover is opaque.
      if (index === 0) { context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height); }
      context.drawImage(source, 0, 0, from.width, from.height, 0, 0, canvas.width, canvas.height);
      source = canvas;
      from = { width: canvas.width, height: canvas.height };
    }
    const last = canvases[canvases.length - 1]!;
    return last.getContext("2d")!.getImageData(0, 0, last.width, last.height);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
    image.removeAttribute("src");
    for (const canvas of canvases) { canvas.width = 0; canvas.height = 0; }
  }
}

/** drawCover of `getCover()`, or null after COVER_LIMIT_MS or on any failure. */
export function readCover(getCover: () => Promise<Blob | null>, target: number): Promise<CoverPixels | null> {
  return withinLimit(getCover().then(blob => drawCover(blob, target), () => null));
}

/** The hue of `getCover()`'s picture (coverHue.ts), or null for none, a grey one, a failure or after COVER_LIMIT_MS. */
export function coverHue(getCover: () => Promise<Blob | null>): Promise<number | null> {
  return withinLimit(getCover().then(blob => coverImage(blob, hueSize)).then(image => image && strongestHue(image), () => null));
}

async function withinLimit<T>(reading: Promise<T | null>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), COVER_LIMIT_MS); });
  try {
    return await Promise.race([reading, limit]);
  } finally {
    clearTimeout(timer);
  }
}
