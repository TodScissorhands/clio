/**
 * Motion v1 idle screen options and library. Input is read as unknown (it may come from stored
 * settings); anything missing or invalid takes the default.
 */
import { METAL_RAMPS, type MetalId } from "../core/themes";

export const IDLE_STYLES = ["contours", "hair", "dense"] as const;
export type IdleStyle = (typeof IDLE_STYLES)[number];

/** The library, grouped, with a name and a one-line description per style. */
export const IDLE_LIBRARY: readonly { id: IdleStyle; group: "Moving" | "Still"; name: string; description: string }[] = [
  { id: "contours", group: "Moving", name: "Living contours", description: "Contour lines of a slowly drifting terrain; rings are born at the peaks and widen outwards." },
  { id: "hair", group: "Moving", name: "Hair", description: "Long, soft strands combed by a broad, smooth current." },
  { id: "dense", group: "Still", name: "Dense flow", description: "One still of many fine streamlines, with light and shadow from their spacing." },
];

/** The five metal themes, for every style. */
export const IDLE_THEMES = Object.keys(METAL_RAMPS) as MetalId[];
export type IdleTheme = MetalId;

export type ReducedMotionSetting = "system" | "reduce" | "no-preference";

export interface IdleSettings {
  /** Living contours are the main style. */
  style: IdleStyle;
  theme: IdleTheme;
  seed: number;
  /** Time without input before the motion eases to a stop and holds as a still; 0 never settles. */
  settleMs: number;
  /** Animated styles hold still on battery power, where the host or the platform reports it. */
  pauseOnBattery: boolean;
  /**
   * Crossfade in ms for the first show and for a new still when the window outgrows it
   * (instant under reduced motion).
   */
  crossfadeMs: number;
  /** Crossfade in ms for a palette pick: a new style or theme (setStyle, setTheme). */
  settingsCrossfadeMs: number;
  /** Follows the system preference; "reduce" / "no-preference" are test overrides. */
  reducedMotion: ReducedMotionSetting;
  /**
   * Display frame cap: frames run at the largest integer divisor of the refresh rate not above it.
   * 30 by default until 60 fps is measured on a GPU (on software GL it costs about 3× the CPU).
   */
  maxFps: number;
}

export const IDLE_DEFAULTS: IdleSettings = {
  style: "contours",
  theme: "steel",
  seed: 1,
  settleMs: 180_000,
  pauseOnBattery: true,
  crossfadeMs: 3000,
  settingsCrossfadeMs: 400,
  reducedMotion: "system",
  maxFps: 30,
};

export const isIdleStyle = (value: unknown): value is IdleStyle => typeof value === "string" && (IDLE_STYLES as readonly string[]).includes(value);
export const isIdleTheme = (value: unknown): value is IdleTheme => typeof value === "string" && (IDLE_THEMES as readonly string[]).includes(value);
/** The themes removed before v0.1, each with its nearest one that stayed (mirrored in `settings.rs`). */
const REMOVED_THEMES = new Map<unknown, IdleTheme>([["titanium", "graphite"], ["aluminum", "silver"], ["platinum", "silver"], ["gold", "bronze"], ["brass", "bronze"]]);
/** A stored theme: itself, the nearest one for a removed theme, or `fallback`. */
export const readIdleTheme = (value: unknown, fallback: IdleTheme): IdleTheme => isIdleTheme(value) ? value : REMOVED_THEMES.get(value) ?? fallback;
const isReducedSetting = (value: unknown): value is ReducedMotionSetting => value === "system" || value === "reduce" || value === "no-preference";

const finiteIn = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

export function parseIdleOptions(input: unknown, base: IdleSettings = IDLE_DEFAULTS): IdleSettings {
  const o = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
  return {
    style: isIdleStyle(o.style) ? o.style : base.style,
    theme: readIdleTheme(o.theme, base.theme),
    seed: Math.trunc(finiteIn(o.seed, 0, 0xffffffff, base.seed)) >>> 0,
    settleMs: finiteIn(o.settleMs, 0, 86_400_000, base.settleMs),
    pauseOnBattery: typeof o.pauseOnBattery === "boolean" ? o.pauseOnBattery : base.pauseOnBattery,
    crossfadeMs: finiteIn(o.crossfadeMs, 0, 10_000, base.crossfadeMs),
    settingsCrossfadeMs: finiteIn(o.settingsCrossfadeMs, 0, 10_000, base.settingsCrossfadeMs),
    reducedMotion: isReducedSetting(o.reducedMotion) ? o.reducedMotion : base.reducedMotion,
    maxFps: finiteIn(o.maxFps, 10, 60, base.maxFps),
  };
}
