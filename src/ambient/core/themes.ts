/**
 * Motion v1 themes: one table that every moving style reads (living contours, streaks and the
 * flow-curve stills). A theme is a background, an ink ramp (interpolated in OKLCH, so the
 * steps between stops keep their lightness and hue evenly) and optional spot colours used on a
 * small share of lines or particles. "mono" follows the existing black-and-white light/dark
 * palette.
 *
 * OKLab conversion after Björn Ottosson, "A perceptual color space for image processing"
 * (https://bottosson.github.io/posts/oklab/), whose matrices are public domain.
 */
import { parseHex, type AmbientPalette, type Appearance } from "./palette";

export type ThemeId = "mono" | "embers" | "aubergine" | "perch" | "paper";
export const THEME_IDS: readonly ThemeId[] = ["mono", "embers", "aubergine", "perch", "paper"];

export interface AmbientTheme {
  id: ThemeId;
  label: string;
  appearance: Appearance;
  background: string;
  /** Ink ramp stops, low to high; one stop is a flat ink. */
  ramp: string[];
  /** Spot colours with the share of lines/particles that take them. */
  spots: { color: string; weight: number }[];
  /** Light-on-dark themes may glow; print themes stay flat. */
  glow: boolean;
}

const FIXED: Record<Exclude<ThemeId, "mono">, AmbientTheme> = {
  embers: { id: "embers", label: "Embers", appearance: "dark", background: "#24152A", ramp: ["#BC713D", "#D19A50", "#E3C074"], spots: [{ color: "#BFE9EC", weight: 0.03 }], glow: true },
  aubergine: { id: "aubergine", label: "Aubergine", appearance: "dark", background: "#331423", ramp: ["#93C9CF"], spots: [], glow: true },
  perch: { id: "perch", label: "Perch", appearance: "dark", background: "#23271D", ramp: ["#515702", "#C9B26A"], spots: [], glow: true },
  paper: { id: "paper", label: "1956 paper", appearance: "light", background: "#F6F4E2", ramp: ["#1F1E1A"], spots: [{ color: "#6D9C6D", weight: 0.16 }, { color: "#D9CF73", weight: 0.1 }], glow: false },
};

/** The theme for `id`; "mono" is built from the black-and-white palette of the current appearance. */
export function themeFor(id: ThemeId, mono: AmbientPalette): AmbientTheme {
  if (id !== "mono") return FIXED[id];
  return { id, label: mono.appearance === "dark" ? "Dark" : "Light", appearance: mono.appearance, background: mono.background, ramp: [mono.stroke], spots: [], glow: false };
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
