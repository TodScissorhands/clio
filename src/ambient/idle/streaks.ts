/**
 * Motion v1 streaks: particles advect through the drifting flow field and leave fading trails.
 * The theme look is shared with the lab's moving-lines engine.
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
