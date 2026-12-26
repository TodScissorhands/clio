/**
 * A book's colour for the chrome (docs/DESIGN.md, Document tabs): only a hue,
 * taken from a small picture of its cover. The four stops are fixed in
 * lightness and chroma, so text reads as well on every book.
 */
import { hexToOklch, oklchToHex, rampVariables, stopVariables } from "./themes";

/** The size a cover or first page is shrunk to before its hue is read: at most this. */
export const HUE_WIDTH = 32, HUE_HEIGHT = 48;
/** Less chroma than this is grey. */
const MIN_CHROMA = 0.04;
/** With a smaller share of coloured pixels the book has no colour (a small logo on white). */
const MIN_COLOURED = 0.08;
/** Hues this many degrees to each side count as the same colour. */
const SPREAD = 15;

/** Straight RGBA pixels, rows packed. */
export type HuePixels = { width: number; height: number; data: ArrayLike<number> };

/** The size to draw `width` × `height` at: whole, within HUE_WIDTH × HUE_HEIGHT, never larger than itself. */
export function hueSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, HUE_WIDTH / width, HUE_HEIGHT / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether `value` is a hue as sent between the reader and the shell: a whole degree from 0 to 359. */
export const isHue = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 359;

/** The strongest hue of `pixels` (0 to 359, OKLCH), by summed chroma; null when they are nearly all grey, white or transparent. */
export function strongestHue({ width, height, data }: HuePixels): number | null {
  const count = width * height;
  const chroma = new Float64Array(360);
  let coloured = 0;
  for (let at = 0; at < count * 4; at += 4) {
    if (data[at + 3]! < 128) continue;
    const [, c, h] = hexToOklch(`#${((1 << 24) | (data[at]! << 16) | (data[at + 1]! << 8) | data[at + 2]!).toString(16).slice(1)}`);
    if (c < MIN_CHROMA) continue;
    coloured += 1;
    chroma[(Math.round(h * 180 / Math.PI) + 360) % 360]! += c;
  }
  if (!count || coloured / count < MIN_COLOURED) return null;
  // The strongest run of near hues, then the middle of its weight.
  let best = 0, strongest = 0;
  for (let hue = 0; hue < 360; hue++) {
    let sum = 0;
    for (let off = -SPREAD; off <= SPREAD; off++) sum += chroma[(hue + off + 360) % 360]!;
    if (sum > strongest) { strongest = sum; best = hue; }
  }
  let middle = 0;
  for (let off = -SPREAD; off <= SPREAD; off++) middle += off * chroma[(best + off + 360) % 360]!;
  return (Math.round(best + middle / strongest) + 360) % 360;
}

/** The four stops (light to dark) of a book's hue. */
export function hueStops(hue: number): string[] {
  const h = hue * Math.PI / 180;
  return [oklchToHex([0.90, 0.025, h]), oklchToHex([0.70, 0.06, h]), oklchToHex([0.47, 0.07, h]), oklchToHex([0.25, 0.055, h])];
}

/** The chrome's CSS variables: the book's hue, or without one the idle screen's metal. The shell and an EPUB's reader both use this, so their footers match. */
export function chromeVariables(hue: number | null, metal: string): Record<string, string> {
  return hue === null ? rampVariables(metal) : stopVariables(hueStops(hue));
}
