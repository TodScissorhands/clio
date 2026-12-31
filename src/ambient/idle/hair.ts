/**
 * Motion v1 Hair: long, soft strands, drawn by particles advecting through the drifting flow
 * field, in theme colours. (Streaks, the other particle look, left Clio before v0.1; it is kept
 * with the whole idle motion project in the design-library repository.)
 */
import type { AmbientTheme } from "../core/themes";
import { themeInks } from "../core/themes";
import type { FieldShape } from "./field";

export interface StreamLook {
  /** Fixed colours from the theme. */
  background: string;
  colors: string[];
  /** Relative weights for `colors` (rare accents get small weights). */
  weights: number[];
  /** Per-particle width range, CSS px. */
  widthCss: [number, number];
  antialias: boolean;
  alpha: number;
  dropRate: number;
  dropRateBump: number;
  particles: number;
  /** CSS px per second at full field strength. */
  speed: number;
  /** Seconds for a trail to fade to ~2%. */
  trail: number;
  /** Field drift, in loops per six minutes. */
  drift: number;
  field: FieldShape;
}

/**
 * Long, soft strands over a smooth, large-scale field (after the lab's Hair preset, itself after
 * Tyler Hobbs' flow-field work), in the theme's inks.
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
    dropRate: 0.0012,
    dropRateBump: 0.002,
    particles,
    speed: 20,
    trail: 9,
    drift: 1,
    field: { scaleCss: 950, detail: 0.15, angleRange: 1.1 },
  };
}

/** Particles per CSS px² (the lab default on a 1440×900 stage). */
export const HAIR_DENSITY = 7000 / (1440 * 900);
