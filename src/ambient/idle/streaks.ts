/**
 * Motion v1 particle looks: Streaks (short light trails) and Hair (long, soft strands). Both are
 * particles advecting through the drifting flow field; the Streaks look is shared with the
 * lab's moving-lines engine, and Hair takes the lab Hair preset's shape in theme colours.
 */
import type { AmbientTheme } from "../core/themes";
import { themeInks } from "../core/themes";
import { DEFAULT_FIELD, type FieldShape } from "./field";

export interface StreamLook {
  /** Fixed colours (from the theme, or a lab preset). */
  background: string;
  colors: string[];
  /** Relative weights for `colors` (rare accents get small weights). */
  weights: number[];
  /** Per-particle width range, CSS px. */
  widthCss: [number, number];
  antialias: boolean;
  alpha: number;
  /** 0: continuous strokes; otherwise one round dot about every this many CSS px of path. */
  dotSpacingCss: number;
  dropRate: number;
  dropRateBump: number;
  particles: number;
  /** CSS px per second at full field strength. */
  speed: number;
  /** Seconds for a trail to fade to ~2%. */
  trail: number;
  field: FieldShape;
  /** Light-trail pulse: one bright-dim cycle about every this many CSS px of path (0: steady). */
  pulseCss?: number;
  /** Lowest brightness of the pulse. */
  pulseMin?: number;
}

/** Motion v1 streak defaults (the lab's moving-lines defaults). */
export const STREAK_DEFAULTS = { speed: 28, trail: 2.5, width: 1, drift: 1, particles: 10000 };

/**
 * The Motion v1 streak look: a light trail in the theme's inks, each particle pulsing brighter
 * and dimmer along its path so the trail reads dotted, with the theme's spot colours on a few
 * particles.
 */
export function themeLook(theme: AmbientTheme, p: { particles: number; speed: number; trail: number; width: number }): StreamLook {
  const { colors, weights } = themeInks(theme, 4);
  return {
    background: theme.background,
    colors,
    weights,
    widthCss: [p.width, p.width * 2.2],
    antialias: true,
    alpha: theme.glow ? 0.95 : 0.85,
    dotSpacingCss: 0,
    dropRate: 0.008,
    dropRateBump: 0.01,
    particles: p.particles,
    speed: p.speed,
    trail: p.trail,
    field: DEFAULT_FIELD,
    pulseCss: 14,
    pulseMin: theme.glow ? 0.1 : 0.25,
  };
}

/**
 * Motion v1 Hair: long, soft strands over a smooth, large-scale field (after the lab's Hair
 * preset, itself after Tyler Hobbs' flow-field work), in the theme's inks.
 */
export function hairLook(theme: AmbientTheme, particles: number): StreamLook {
  const { colors, weights } = themeInks(theme, 4);
  return {
    background: theme.background,
    colors,
    weights,
    widthCss: [1, 3],
    antialias: true,
    alpha: 0.22,
    dotSpacingCss: 0,
    dropRate: 0.0012,
    dropRateBump: 0.002,
    particles,
    speed: 20,
    trail: 9,
    field: { scaleCss: 950, detail: 0.15, angleRange: 1.1 },
  };
}

/** Particles per CSS px² for each look (the lab defaults on a 1440×900 stage). */
export const PARTICLE_DENSITY = { streaks: STREAK_DEFAULTS.particles / (1440 * 900), hair: 7000 / (1440 * 900) };
