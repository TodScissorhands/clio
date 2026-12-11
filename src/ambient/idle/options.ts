/**
 * Motion v1 idle screen options. Input is read as unknown (it may come from stored settings);
 * anything missing or invalid takes the default.
 */
import { METAL_RAMPS, type MetalId } from "../core/themes";

export const IDLE_STYLES = ["contours", "streaks", "stills"] as const;
export type IdleStyle = (typeof IDLE_STYLES)[number];

/** The ten metal themes. */
export const IDLE_THEMES = Object.keys(METAL_RAMPS) as MetalId[];
export type IdleTheme = MetalId;

export interface IdleSettings {
  /** Living contours are the main style. */
  style: IdleStyle;
  theme: IdleTheme;
  /** Contours: colours from the full metal ramp with a slow sheen band (off by default). */
  sheen: boolean;
  seed: number;
  /** Running time before the art settles to a still until `wake()`; 0 never settles. */
  settleMs: number;
  /** Animated styles pause on battery power, where the platform reports it. */
  pauseOnBattery: boolean;
  /** Crossfade between styles or stills, in ms (instant under reduced motion). */
  crossfadeMs: number;
}

export const IDLE_DEFAULTS: IdleSettings = {
  style: "contours",
  theme: "steel",
  sheen: false,
  seed: 1,
  settleMs: 60_000,
  pauseOnBattery: true,
  crossfadeMs: 3000,
};

export const isIdleStyle = (value: unknown): value is IdleStyle => typeof value === "string" && (IDLE_STYLES as readonly string[]).includes(value);
export const isIdleTheme = (value: unknown): value is IdleTheme => typeof value === "string" && (IDLE_THEMES as readonly string[]).includes(value);

const finiteIn = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function parseIdleOptions(input: unknown, base: IdleSettings = IDLE_DEFAULTS): IdleSettings {
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  return {
    style: isIdleStyle(o.style) ? o.style : base.style,
    theme: isIdleTheme(o.theme) ? o.theme : base.theme,
    sheen: typeof o.sheen === "boolean" ? o.sheen : base.sheen,
    seed: Math.trunc(finiteIn(o.seed, 0, 0xffffffff, base.seed)) >>> 0,
    settleMs: finiteIn(o.settleMs, 0, 86_400_000, base.settleMs),
    pauseOnBattery: typeof o.pauseOnBattery === "boolean" ? o.pauseOnBattery : base.pauseOnBattery,
    crossfadeMs: finiteIn(o.crossfadeMs, 0, 10_000, base.crossfadeMs),
  };
}
