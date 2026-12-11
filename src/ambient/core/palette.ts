/**
 * Ambient palette derived from fixed copies of the production Light/Dark chrome tokens
 * (src/App.css). The lab never reads or writes production CSS; these values are copied
 * so experiments stay deterministic and independent of the running application.
 */
export type Appearance = "light" | "dark";

export interface ChromeTokens {
  appBg: string;
  muted: string;
  accent: string;
}

export interface AmbientPalette {
  appearance: Appearance;
  background: string;
  stroke: string;
  accent: string;
  /** Measured WCAG contrast ratios against `background`. */
  strokeContrast: number;
  accentContrast: number;
}

export const CHROME_TOKENS: Record<Appearance, ChromeTokens> = {
  light: { appBg: "#F7F7F7", muted: "#6f7782", accent: "#496A96" },
  dark: { appBg: "#000000", muted: "#999999", accent: "#86a9d2" },
};

/** Experimental hypothesis: ambient strokes stay at or below ~1.5:1 against --app-bg. */
export const DEFAULT_TARGET_CONTRAST = 1.3;
export const MAX_AMBIENT_CONTRAST = 1.5;

type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}

function toHex(rgb: Rgb): string {
  return "#" + rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("");
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function mix(from: Rgb, to: Rgb, t: number): Rgb {
  return [0, 1, 2].map((i) => from[i] + (to[i] - from[i]) * t) as Rgb;
}

/**
 * Mix `ink` toward `background` until the opaque result has (at most) the target contrast.
 * Opaque colours avoid alpha accumulation where strokes overlap.
 */
export function inkAtContrast(ink: string, background: string, target: number): string {
  const bg = parseHex(background);
  const fg = parseHex(ink);
  const capped = Math.min(target, MAX_AMBIENT_CONTRAST, contrastRatio(ink, background));
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(toHex(mix(bg, fg, mid)), background) > capped) hi = mid;
    else lo = mid;
  }
  // Rounding to 8-bit may overshoot the cap; step back toward the background if so.
  let t = lo;
  let hex = toHex(mix(bg, fg, t));
  while (contrastRatio(hex, background) > MAX_AMBIENT_CONTRAST && t > 0) {
    t = Math.max(0, t - 0.01);
    hex = toHex(mix(bg, fg, t));
  }
  return hex;
}

export function createPalette(appearance: Appearance, targetContrast = DEFAULT_TARGET_CONTRAST): AmbientPalette {
  const tokens = CHROME_TOKENS[appearance];
  const stroke = inkAtContrast(tokens.muted, tokens.appBg, targetContrast);
  const accent = inkAtContrast(tokens.accent, tokens.appBg, targetContrast);
  return {
    appearance,
    background: tokens.appBg,
    stroke,
    accent,
    strokeContrast: contrastRatio(stroke, tokens.appBg),
    accentContrast: contrastRatio(accent, tokens.appBg),
  };
}

/**
 * Idle-surface ("rich") palette: dense generative art on empty screens only. Lifts the
 * ≤1.5:1 ambient cap; ink is mixed from the background toward the chrome text colour by
 * `inkStrength` (0..1). UI text must stay on its own opaque surfaces (e.g. the footer).
 */
export const TEXT_TOKENS: Record<Appearance, string> = { light: "#303640", dark: "#f5f5f5" };

export function createRichPalette(appearance: Appearance, inkStrength = 0.85): AmbientPalette {
  const tokens = CHROME_TOKENS[appearance];
  const strength = Math.min(1, Math.max(0, inkStrength));
  const bg = parseHex(tokens.appBg);
  const mixTo = (target: string, t: number) => toHex(mix(bg, parseHex(target), t));
  const stroke = mixTo(TEXT_TOKENS[appearance], strength);
  const accent = mixTo(tokens.accent, strength);
  return {
    appearance,
    background: tokens.appBg,
    stroke,
    accent,
    strokeContrast: contrastRatio(stroke, tokens.appBg),
    accentContrast: contrastRatio(accent, tokens.appBg),
  };
}
