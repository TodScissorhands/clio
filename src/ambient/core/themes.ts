/**
 * Motion v1 themes: one table that every moving style reads (living contours, streaks and the
 * flow-curve stills). Each theme is built from a metal ramp: a dark background, soft
 * low-contrast line colours (interpolated in OKLCH, so the steps keep their lightness and hue
 * evenly) and a rare light glint. Subtle and easy on the eyes, for idle screens. "mono"
 * follows the existing black-and-white light/dark palette.
 *
 * OKLab conversion after Björn Ottosson, "A perceptual color space for image processing"
 * (https://bottosson.github.io/posts/oklab/), whose matrices are public domain.
 */
import { parseHex, type AmbientPalette, type Appearance } from "./palette";

/** Metal ramps (stops at 0, 33, 67 and 100%, light to dark), from the user's palette references; the four suggested first. */
export const METAL_RAMPS = {
  graphite: { label: "Graphite", stops: ["#D3D5D8", "#8A8E93", "#3A3E43", "#040507"] },
  steel: { label: "Steel", stops: ["#D6DEE6", "#8E9CAB", "#4D5A68", "#18202A"] },
  titanium: { label: "Titanium", stops: ["#E3E1DD", "#ABA7A1", "#686863", "#282926"] },
  bronze: { label: "Bronze", stops: ["#EBCFA8", "#BD8A55", "#7A4F2A", "#2C190B"] },
  aluminum: { label: "Aluminum", stops: ["#E6EDF4", "#AFBDCB", "#6E7E8F", "#2A3441"] },
  silver: { label: "Silver", stops: ["#FAFAFA", "#CDCDCE", "#8B8B8E", "#2F2F32"] },
  platinum: { label: "Platinum", stops: ["#F5F1E9", "#D8CDBD", "#A69884", "#5C5040"] },
  gold: { label: "Gold", stops: ["#F6E7B8", "#DDB866", "#A87B2C", "#4A3210"] },
  brass: { label: "Brass", stops: ["#ECE2B6", "#C9B26A", "#8C7535", "#3B3014"] },
  copper: { label: "Copper", stops: ["#F4CDB6", "#D98B62", "#9C4F2E", "#3E1A0D"] },
} as const;
export type MetalId = keyof typeof METAL_RAMPS;

/**
 * The chrome's one ground, stop 4 at 60% over black: the palette's sheet and
 * bar, the footer, the preview panel and the selected tile's dark ring
 * (`--tab-ground`, rampVariables). Nothing else mixes it.
 */
export function sheetGround(stops: readonly string[]): string {
  return over(stops[3]!, "#000000", 0.6);
}

/** `color` at `share` over `ground`, as CSS mixes it in sRGB. */
function over(color: string, ground: string, share: number): string {
  const under = parseHex(ground);
  return `#${parseHex(color).map((c, i) => Math.round(c * share + under[i]! * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG contrast of two opaque colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = parseHex(hex).map(c => toLinear(c / 255)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
}

/**
 * The quiet text tone of a ramp (keys in the palette, asleep tabs in the
 * footer): stop 3, raised towards stop 2 only as far as it takes to read at
 * 3:1 on the sheet, so it stays well below the labels.
 */
export function quietTone(stops: readonly string[]): string {
  return raised(stops[2]!, stops[1]!, sheetGround(stops), 3.05);
}

/** The fill of the palette's focused row and the footer's lit tab: stop 3 at 45 % on the ground. */
export function focusFill(stops: readonly string[]): string {
  return over(stops[2]!, sheetGround(stops), 0.45);
}

/** The focused row's key: stop 2, raised towards stop 1 only as far as it takes to read at 4.5:1 on that row (stop 3 at 45% on the ground). */
export function keyTone(stops: readonly string[]): string {
  return raised(stops[1]!, stops[0]!, focusFill(stops), 4.55);
}

/** `from`, moved towards `to` in 50 steps until it reads at `limit` on `ground`. */
function raised(from: string, to: string, ground: string, limit: number): string {
  for (let step = 0; step < 50; step++) {
    const tone = step ? mixOklch(from, to, step / 50) : from;
    if (contrast(tone, ground) >= limit) return tone;
  }
  return to;
}
export type ThemeId = "mono" | MetalId;
export const THEME_IDS: readonly ThemeId[] = ["mono", ...(Object.keys(METAL_RAMPS) as MetalId[])];

export interface AmbientTheme {
  id: ThemeId;
  label: string;
  appearance: Appearance;
  background: string;
  /** A slightly lighter shade of the background for a soft sheen (contours); equals `background` when flat. */
  sheen: string;
  /** Ink ramp stops, low to high; one stop is a flat ink. */
  ramp: string[];
  /** Spot colours with the share of lines/particles that take them. */
  spots: { color: string; weight: number }[];
  /** Light-on-dark themes may glow; calm themes stay flat. */
  glow: boolean;
}

/**
 * A calm, low-contrast theme from a metal ramp: the darkest stop is the background, lines run
 * from the 67% shade up towards (not quite to) the 33% shade, and a very few lines catch the
 * lightest shade, like a glint on brushed metal.
 */
export function metalTheme(id: MetalId): AmbientTheme {
  const { label, stops } = METAL_RAMPS[id];
  const [s0, s33, s67, s100] = stops;
  return {
    id, label, appearance: "dark",
    background: s100,
    sheen: mixOklch(s100, s67, 0.22),
    ramp: [mixOklch(s100, s67, 0.75), mixOklch(s67, s33, 0.55)],
    spots: [{ color: mixOklch(s33, s0, 0.5), weight: 0.02 }],
    glow: false,
  };
}

/** The theme for `id`; "mono" is built from the black-and-white palette of the current appearance. */
export function themeFor(id: ThemeId, mono: AmbientPalette): AmbientTheme {
  if (id !== "mono") return metalTheme(id);
  return { id, label: mono.appearance === "dark" ? "Dark" : "Light", appearance: mono.appearance, background: mono.background, sheen: mono.background, ramp: [mono.stroke], spots: [], glow: false };
}

/** An AmbientPalette view of a theme (background, mid-ramp stroke, first spot as accent). */
export function themePalette(theme: AmbientTheme, mono: AmbientPalette): AmbientPalette {
  if (theme.id === "mono") return mono;
  return { ...mono, appearance: theme.appearance, background: theme.background, stroke: rampAt(theme, 0.5), accent: theme.spots[0]?.color ?? rampAt(theme, 1) };
}

// ---- OKLCH ----------------------------------------------------------------------------------

type Lch = [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function hexToOklch(hex: string): Lch {
  const [r, g, b] = parseHex(hex).map((c) => toLinear(c / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

export function oklchToHex([L, C, h]: Lch): string {
  const A = C * Math.cos(h), B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return "#" + rgb.map((c) => Math.round(Math.min(1, Math.max(0, fromLinear(c))) * 255).toString(16).padStart(2, "0")).join("");
}

/** Mix two colours in OKLCH (hue along the shorter arc; an achromatic end takes the other's hue). */
export function mixOklch(a: string, b: string, t: number): string {
  const x = hexToOklch(a), y = hexToOklch(b);
  let ha = x[2], hb = y[2];
  if (x[1] < 1e-4) ha = hb;
  if (y[1] < 1e-4) hb = ha;
  let dh = hb - ha;
  if (dh > Math.PI) dh -= 2 * Math.PI;
  if (dh < -Math.PI) dh += 2 * Math.PI;
  return oklchToHex([x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, ha + dh * t]);
}

/** The ink ramp at t in [0, 1]. */
export function rampAt(theme: Pick<AmbientTheme, "ramp">, t: number): string {
  const stops = theme.ramp;
  if (stops.length === 1) return stops[0];
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  return mixOklch(stops[i], stops[i + 1], x - i);
}

/** `n` evenly spaced ramp samples (one when the ramp is flat). */
export function rampSamples(theme: Pick<AmbientTheme, "ramp">, n: number): string[] {
  if (theme.ramp.length === 1 || n <= 1) return [rampAt(theme, theme.ramp.length === 1 ? 0 : 0.5)];
  return Array.from({ length: n }, (_, i) => rampAt(theme, i / (n - 1)));
}

/** Up to `max` inks with weights: ramp samples share what the spot colours leave. */
export function themeInks(theme: AmbientTheme, max: number): { colors: string[]; weights: number[] } {
  const spots = theme.spots.slice(0, Math.max(0, max - 1));
  const ramp = rampSamples(theme, max - spots.length);
  const rest = Math.max(0, 1 - spots.reduce((a, s) => a + s.weight, 0));
  return { colors: [...ramp, ...spots.map((s) => s.color)], weights: [...ramp.map(() => rest / ramp.length), ...spots.map((s) => s.weight)] };
}

/** The metal ramp (stops light to dark) as the chrome's CSS variables; "mono" uses Graphite. */
export function rampVariables(theme: string): Record<string, string> {
  return stopVariables(METAL_RAMPS[(theme in METAL_RAMPS ? theme : "graphite") as MetalId].stops);
}

/** A ramp's four stops, and the tones measured from them, as the chrome's CSS variables (footer and palette). */
export function stopVariables(stops: readonly string[]): Record<string, string> {
  return { "--tab-s1": stops[0]!, "--tab-s2": stops[1]!, "--tab-s3": stops[2]!, "--tab-s4": stops[3]!,
    "--tab-quiet": quietTone(stops), "--tab-key": keyTone(stops), "--tab-ground": sheetGround(stops), "--tab-fill": focusFill(stops) };
}
