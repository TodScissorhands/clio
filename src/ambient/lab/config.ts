/**
 * Motion lab configuration (dev only): one validator for URL parameters and persisted
 * settings. Precedence: defaults < stored settings < URL parameters.
 */
import type { Appearance } from "../core/palette";
import type { ReducedMotionMode } from "../core/scheduler";
import { THEME_IDS, type ThemeId } from "../core/themes";

export type EngineId = "flow" | "topo" | "dense" | "curves" | "stream";
export type SourceId = "generator" | "image" | "video";
export type Viewport = "window" | "1000x700" | "1440x800";
export type Fit = "cover" | "contain";

export interface LabConfig {
  /** Which source the stage shows. */
  source: SourceId;
  /** Generator engine (source "generator"). */
  engine: EngineId;
  appearance: Appearance;
  seed: number;
  viewport: Viewport;
  res: number;
  hz: number;
  settle: number; // seconds; 0 = never
  rm: ReducedMotionMode;
  blur: boolean;
  dirs: 0 | 8 | 16;
  interp: boolean;
  shift: boolean;
  accent: boolean;
  pixelated: boolean;
  contrast: number;
  panel: boolean;
  /** Lab timing only: include a 1×1 readback so pending canvas work is finished inside the timed region. */
  readback: boolean;
  /** Dense (idle-surface) engine only: ink mix from background toward the text colour. */
  ink: number;
  /** Dense engine: attractor/vortex count (0–3), quiet areas (0–2), and lines or ASCII glyphs. */
  attractors: number;
  quiet: number;
  render: "lines" | "ascii" | "ascii-contour";
  /** Flow curves engine: start points and angle distortion. */
  cstart: "pack" | "grid" | "random";
  cdistort: "quantize" | "warp" | "none";
  /** Moving mode over the finished flow-curves still, and its parameters (lab only). */
  motion: "none" | "currents" | "ripple" | "tide";
  glints: number;
  glen: number;
  gspeed: number;
  damping: number;
  tlines: boolean;
  /** Moving lines ("stream" engine, panel label "flow — moving lines"): renderer and parameters. */
  srender: "canvas" | "webgl";
  particles: number;
  sspeed: number;
  trail: number;
  lwidth: number;
  drift: number;
  /** Pause the moving lines on battery power when the platform reports it. */
  bpause: boolean;
  /** Update rate for the moving lines (the lab's `hz` applies to the other engines). */
  shz: number;
  /** Look preset for the moving lines (after Tyler Hobbs' flow fields); "default" follows the theme. */
  spreset: "default" | "hair" | "ink" | "dots";
  /** Moving-lines mode: particle "lines", or living "contours" (WebGL isolines of an evolving field). */
  smode: "lines" | "contours";
  /** Contours: levels per unit of field value, and line width in CSS px. */
  isolines: number;
  isowidth: number;
  /** Motion v1 theme shared by every moving style ("mono" follows the light/dark appearance). */
  theme: ThemeId;
  /** Contour colours: the theme's four stops (default), or the full ramp sampled from the metal reference with a slow sheen. */
  ramp: "stops" | "full";
  /** Crossfade between sources, seconds (0 under reduced motion regardless). */
  fade: number;
  /** Image source: URL, or "local:<name>" for a file kept in the lab's IndexedDB. */
  image: string;
  idim: number;
  iblur: number;
  ifit: Fit;
  /** Video source: URL, or "local:<name>". */
  video: string;
  dim: number;
  speed: number;
  vblur: number;
  fit: Fit;
}

export const DEFAULTS: LabConfig = {
  source: "generator",
  engine: "dense",
  appearance: "light",
  seed: 1,
  viewport: "window",
  res: 0.5,
  hz: 10,
  settle: 60,
  rm: "system",
  blur: true,
  dirs: 8,
  interp: false,
  shift: false,
  accent: false,
  pixelated: true,
  contrast: 1.3,
  panel: true,
  readback: false,
  ink: 0.85,
  attractors: 0,
  quiet: 0,
  render: "lines",
  cstart: "pack",
  cdistort: "quantize",
  motion: "none",
  glints: 150,
  glen: 48,
  gspeed: 18,
  damping: 0.97,
  tlines: true,
  srender: "webgl",
  particles: 0,
  sspeed: 28,
  trail: 2.5,
  lwidth: 1,
  drift: 1,
  bpause: true,
  shz: 15,
  spreset: "default",
  smode: "lines",
  isolines: 50,
  isowidth: 0.9,
  theme: "steel",
  ramp: "stops",
  fade: 3,
  image: "",
  idim: 0.35,
  iblur: 0,
  ifit: "cover",
  video: "",
  dim: 0.35,
  speed: 1,
  vblur: 0,
  fit: "cover",
};

/** Settings that only make sense for one session or one harness run, never persisted. */
const NOT_PERSISTED: readonly (keyof LabConfig)[] = ["panel", "readback"];
export const STORAGE_KEY = "clio-motion-lab:v1";
const MAX_URL_LENGTH = 2048;

export function parseLabConfig(get: (key: string) => string | null): LabConfig {
  const num = (k: keyof LabConfig, d: number) => {
    const raw = get(k);
    return raw !== null && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : d;
  };
  const clamp = (k: keyof LabConfig, d: number, min: number, max: number) => Math.min(max, Math.max(min, num(k, d)));
  const bool = (k: keyof LabConfig, d: boolean) => {
    const raw = get(k);
    return raw === "1" ? true : raw === "0" ? false : d;
  };
  const pick = <T extends string>(k: keyof LabConfig, allowed: readonly T[], d: T): T => {
    const v = get(k);
    return v !== null && (allowed as readonly string[]).includes(v) ? (v as T) : d;
  };
  const url = (k: keyof LabConfig) => {
    const v = get(k);
    return v !== null && v.length <= MAX_URL_LENGTH ? v : "";
  };
  const dirs = num("dirs", DEFAULTS.dirs);
  return {
    source: pick("source", ["generator", "image", "video"] as const, DEFAULTS.source),
    engine: pick("engine", ["flow", "topo", "dense", "curves", "stream"] as const, DEFAULTS.engine),
    appearance: pick("appearance", ["light", "dark"] as const, DEFAULTS.appearance),
    seed: Math.trunc(num("seed", DEFAULTS.seed)) >>> 0,
    viewport: pick("viewport", ["window", "1000x700", "1440x800"] as const, DEFAULTS.viewport),
    res: clamp("res", DEFAULTS.res, 0.25, 1),
    hz: clamp("hz", DEFAULTS.hz, 1, 30),
    settle: clamp("settle", DEFAULTS.settle, 0, 86400),
    rm: pick("rm", ["system", "reduce", "no-preference"] as const, DEFAULTS.rm),
    blur: bool("blur", DEFAULTS.blur),
    dirs: dirs === 0 || dirs === 16 ? dirs : 8,
    interp: bool("interp", DEFAULTS.interp),
    shift: bool("shift", DEFAULTS.shift),
    accent: bool("accent", DEFAULTS.accent),
    pixelated: bool("pixelated", DEFAULTS.pixelated),
    contrast: clamp("contrast", DEFAULTS.contrast, 1.05, 1.5),
    panel: bool("panel", DEFAULTS.panel),
    readback: bool("readback", DEFAULTS.readback),
    ink: clamp("ink", DEFAULTS.ink, 0.2, 1),
    attractors: Math.trunc(clamp("attractors", DEFAULTS.attractors, 0, 3)),
    quiet: Math.trunc(clamp("quiet", DEFAULTS.quiet, 0, 2)),
    render: pick("render", ["lines", "ascii", "ascii-contour"] as const, DEFAULTS.render),
    cstart: pick("cstart", ["pack", "grid", "random"] as const, DEFAULTS.cstart),
    cdistort: pick("cdistort", ["quantize", "warp", "none"] as const, DEFAULTS.cdistort),
    motion: pick("motion", ["none", "currents", "ripple", "tide"] as const, DEFAULTS.motion),
    glints: Math.trunc(clamp("glints", DEFAULTS.glints, 0, 600)),
    glen: clamp("glen", DEFAULTS.glen, 8, 200),
    gspeed: clamp("gspeed", DEFAULTS.gspeed, 2, 120),
    damping: clamp("damping", DEFAULTS.damping, 0.8, 0.995),
    tlines: bool("tlines", DEFAULTS.tlines),
    srender: pick("srender", ["canvas", "webgl"] as const, DEFAULTS.srender),
    particles: Math.trunc(clamp("particles", DEFAULTS.particles, 0, 200000)),
    sspeed: clamp("sspeed", DEFAULTS.sspeed, 2, 200),
    trail: clamp("trail", DEFAULTS.trail, 0.2, 20),
    lwidth: clamp("lwidth", DEFAULTS.lwidth, 0.5, 4),
    drift: clamp("drift", DEFAULTS.drift, 0, 8),
    bpause: bool("bpause", DEFAULTS.bpause),
    shz: clamp("shz", DEFAULTS.shz, 1, 30),
    spreset: pick("spreset", ["default", "hair", "ink", "dots"] as const, DEFAULTS.spreset),
    smode: pick("smode", ["lines", "contours"] as const, DEFAULTS.smode),
    isolines: clamp("isolines", DEFAULTS.isolines, 4, 120),
    isowidth: clamp("isowidth", DEFAULTS.isowidth, 0.3, 4),
    theme: pick("theme", THEME_IDS, DEFAULTS.theme),
    ramp: pick("ramp", ["stops", "full"] as const, DEFAULTS.ramp),
    fade: clamp("fade", DEFAULTS.fade, 0, 10),
    image: url("image"),
    idim: clamp("idim", DEFAULTS.idim, 0, 1),
    iblur: clamp("iblur", DEFAULTS.iblur, 0, 32),
    ifit: pick("ifit", ["cover", "contain"] as const, DEFAULTS.ifit),
    video: url("video"),
    dim: clamp("dim", DEFAULTS.dim, 0, 1),
    speed: clamp("speed", DEFAULTS.speed, 0.25, 2),
    vblur: clamp("vblur", DEFAULTS.vblur, 0, 32),
    fit: pick("fit", ["cover", "contain"] as const, DEFAULTS.fit),
  };
}

const encode = (v: unknown): string | null =>
  typeof v === "boolean" ? (v ? "1" : "0") : typeof v === "number" ? (Number.isFinite(v) ? String(v) : null) : typeof v === "string" ? v : null;

/** Stored settings, read as unknown: anything malformed is ignored key by key. */
export function storedLookup(raw: unknown): (key: string) => string | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { value = null; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return () => null;
  const record = value as Record<string, unknown>;
  return (key) => (NOT_PERSISTED.includes(key as keyof LabConfig) || !Object.prototype.hasOwnProperty.call(record, key) ? null : encode(record[key]));
}

/** defaults < stored < URL. */
export function loadLabConfig(stored: unknown, search: string): LabConfig {
  const fromStore = storedLookup(stored);
  const params = new URLSearchParams(search);
  return parseLabConfig((key) => params.get(key) ?? fromStore(key));
}

export function persistableConfig(config: LabConfig): Partial<LabConfig> {
  const out: Partial<LabConfig> = {};
  for (const key of Object.keys(config) as (keyof LabConfig)[]) {
    if (!NOT_PERSISTED.includes(key)) (out as Record<string, unknown>)[key] = config[key];
  }
  return out;
}

/** URL query with only the non-default values. */
export function configQuery(config: LabConfig): string {
  const p = new URLSearchParams();
  for (const key of Object.keys(config) as (keyof LabConfig)[]) {
    const value = encode(config[key]);
    if (value !== null && value !== encode(DEFAULTS[key])) p.set(key, value);
  }
  return p.toString();
}

/** Crossfade length: none under reduced motion. */
export function crossfadeMs(config: Pick<LabConfig, "fade">, reducedMotion: boolean): number {
  return reducedMotion ? 0 : Math.round(config.fade * 1000);
}
