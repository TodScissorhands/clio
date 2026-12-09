/**
 * Motion lab (dev only). Served by the Vite dev server at /motion-lab.html and absent
 * from the production build inputs. Not part of the application.
 *
 * The controls here are lab tooling; the ambient engines and scheduler themselves
 * register no input handlers.
 */
import { createPalette, createRichPalette, parseHex, type AmbientPalette, type Appearance } from "../core/palette";
import { createScheduler, type ReducedMotionMode, type Scheduler, type SchedulerState } from "../core/scheduler";
import { createDenseFlowEngine } from "../engines/denseFlow";
import { createFlowFieldEngine } from "../engines/flowField";
import { createPageTextureField } from "../engines/pageTextureField";
import { createTopographyEngine } from "../engines/topography";
import type { AmbientEngine } from "../engines/types";
import { FrameCostRecorder, measureInk } from "./metrics";

type EngineId = "flow" | "topo" | "dense";
type Viewport = "window" | "1000x700" | "1440x800";

interface LabConfig {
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
}

const DEFAULTS: LabConfig = {
  engine: "flow",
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
};

function readConfig(): LabConfig {
  const p = new URLSearchParams(location.search);
  const num = (k: string, d: number) => (p.has(k) && Number.isFinite(Number(p.get(k))) ? Number(p.get(k)) : d);
  const bool = (k: string, d: boolean) => (p.has(k) ? p.get(k) === "1" : d);
  const pick = <T extends string>(k: string, allowed: readonly T[], d: T): T => {
    const v = p.get(k) as T | null;
    return v !== null && allowed.includes(v) ? v : d;
  };
  const dirs = num("dirs", DEFAULTS.dirs);
  return {
    engine: pick("engine", ["flow", "topo", "dense"] as const, DEFAULTS.engine),
    appearance: pick("appearance", ["light", "dark"] as const, DEFAULTS.appearance),
    seed: Math.trunc(num("seed", DEFAULTS.seed)) >>> 0,
    viewport: pick("viewport", ["window", "1000x700", "1440x800"] as const, DEFAULTS.viewport),
    res: Math.min(1, Math.max(0.25, num("res", DEFAULTS.res))),
    hz: Math.min(30, Math.max(1, num("hz", DEFAULTS.hz))),
    settle: Math.max(0, num("settle", DEFAULTS.settle)),
    rm: pick("rm", ["system", "reduce", "no-preference"] as const, DEFAULTS.rm),
    blur: bool("blur", DEFAULTS.blur),
    dirs: dirs === 0 || dirs === 16 ? dirs : 8,
    interp: bool("interp", DEFAULTS.interp),
    shift: bool("shift", DEFAULTS.shift),
    accent: bool("accent", DEFAULTS.accent),
    pixelated: bool("pixelated", DEFAULTS.pixelated),
    contrast: Math.min(1.5, Math.max(1.05, num("contrast", DEFAULTS.contrast))),
    panel: bool("panel", DEFAULTS.panel),
    readback: bool("readback", DEFAULTS.readback),
    ink: Math.min(1, Math.max(0.2, num("ink", DEFAULTS.ink))),
  };
}

function writeConfig(config: LabConfig) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(config)) {
    const value = typeof v === "boolean" ? (v ? "1" : "0") : String(v);
    if (value !== String(typeof DEFAULTS[k as keyof LabConfig] === "boolean" ? (DEFAULTS[k as keyof LabConfig] ? "1" : "0") : DEFAULTS[k as keyof LabConfig])) {
      p.set(k, value);
    }
  }
  const query = p.toString();
  history.replaceState(null, "", query ? `?${query}` : location.pathname);
}

function createEngine(config: LabConfig): AmbientEngine {
  if (config.engine === "dense") return createDenseFlowEngine();
  return config.engine === "flow"
    ? createFlowFieldEngine({ directions: config.dirs })
    : createTopographyEngine(createPageTextureField(), { interpolate: config.interp, levelShiftRate: config.shift ? 1 / 60 : 0 });
}

function paletteFor(config: LabConfig): AmbientPalette {
  return config.engine === "dense" ? createRichPalette(config.appearance, config.ink) : createPalette(config.appearance, config.contrast);
}

// ---- DOM -------------------------------------------------------------------

const stage = document.getElementById("stage") as HTMLDivElement;
const canvas = document.getElementById("ambient") as HTMLCanvasElement;
const panel = document.getElementById("panel") as HTMLFormElement;
const readout = document.getElementById("readout") as HTMLPreElement;
const ctx = canvas.getContext("2d", { alpha: false });
if (!ctx) throw new Error("2D canvas unavailable");

let config = readConfig();
let engine: AmbientEngine | null = null;
let palette: AmbientPalette = paletteFor(config);
let ink: { touched: number; weighted: number } | null = null;
const recorder = new FrameCostRecorder();
let pausedAtCallbacks: number | null = null;
let lastReadout = 0;

const scheduler: Scheduler = createScheduler({
  updateHz: config.hz,
  settleMs: config.settle > 0 ? config.settle * 1000 : Infinity,
  reducedMotion: config.rm,
  pauseOnBlur: config.blur,
  onFrame(t) {
    if (!engine) return;
    const phase = String(engine.describe?.().phase ?? "");
    const started = performance.now();
    engine.update(t);
    engine.draw(ctx);
    if (config.readback) ctx.getImageData(0, 0, 1, 1);
    const ended = performance.now();
    const after = String(engine.describe?.().phase ?? "");
    recorder.record(ended - started, ended, after === phase ? phase : `${phase}→${after}`);
    if (ended - lastReadout > 250) renderReadout();
  },
  onStill(t) {
    engine?.still(ctx, t);
  },
  prepareStill: {
    ready: () => !engine?.prepareStill || (engine.stillReady?.() ?? true),
    step: () => {
      if (!engine?.prepareStill) return true;
      const started = performance.now();
      const done = engine.prepareStill();
      const ended = performance.now();
      recorder.record(ended - started, ended, "prepare-still");
      return done;
    },
  },
  onStateChange(state) {
    pausedAtCallbacks = state.running ? null : (pausedAtCallbacks ?? state.scheduledCallbacks);
    renderReadout();
  },
});

function stageSize(): { width: number; height: number } {
  if (config.viewport === "window") return { width: window.innerWidth, height: window.innerHeight };
  const [width, height] = config.viewport.split("x").map(Number);
  return { width, height };
}

function rebuild() {
  const { width, height } = stageSize();
  document.documentElement.dataset.appearance = config.appearance;
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  panel.hidden = !config.panel;
  palette = paletteFor(config);
  const pixelsPerCss = (window.devicePixelRatio || 1) * config.res;
  canvas.width = Math.max(1, Math.round(width * pixelsPerCss));
  canvas.height = Math.max(1, Math.round(height * pixelsPerCss));
  canvas.style.imageRendering = config.pixelated ? "pixelated" : "auto";

  engine?.dispose();
  engine = createEngine(config);
  engine.init({ cssWidth: width, cssHeight: height, pixelsPerCss }, config.seed, palette, { strokeWidth: 1, useAccent: config.accent });
  recorder.reset();
  ink = null;
  scheduler.setOptions({
    updateHz: config.hz,
    settleMs: config.settle > 0 ? config.settle * 1000 : Infinity,
    reducedMotion: config.rm,
    pauseOnBlur: config.blur,
  });
  scheduler.renderNow();
  scheduler.wake();
  renderReadout();
}

function fmt(n: number, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : "–";
}

function renderReadout() {
  lastReadout = performance.now();
  const s: SchedulerState = scheduler.getState();
  const cost = recorder.summary(lastReadout);
  const sincePause = pausedAtCallbacks === null ? "–" : String(s.scheduledCallbacks - pausedAtCallbacks);
  readout.textContent = [
    `engine        ${engine?.name ?? "–"}  seed ${config.seed}`,
    `buffer        ${canvas.width}×${canvas.height}  (${fmt((window.devicePixelRatio || 1) * config.res)} px/css)`,
    `state         ${s.running ? "running" : "paused"}  [${s.reasons.join(", ") || "—"}]`,
    `reduced       ${s.reducedMotion ? "yes" : "no"}  (mode: ${config.rm}${config.rm === "system" ? "" : ", lab override"})`,
    `field t       ${fmt(s.fieldTime, 1)} s   since wake ${fmt(s.activeSinceWakeMs / 1000, 1)} s`,
    `frame cost    median ${fmt(cost.medianMs)} ms  p95 ${fmt(cost.p95Ms)} ms  (n=${cost.samples}, ${config.readback ? "incl. 1×1 readback" : "script + canvas calls, no forced raster"})`,
    `active fps    ${cost.activeFps}`,
    `callbacks     scheduled ${s.scheduledCallbacks}  fired ${s.firedCallbacks}  stale ${s.staleCallbacks}`,
    `still prep    ${s.preparing ? "preparing" : "idle"}  slices ${s.prepareCallbacks}`,
    `while paused  ${sincePause} scheduled (expect 0)`,
    `stroke        ${palette.stroke}  ${fmt(palette.strokeContrast)}:1   accent ${palette.accent} ${fmt(palette.accentContrast)}:1`,
    `engine state  ${engine?.describe ? JSON.stringify(engine.describe()) : "–"}`,
    `ink           ${ink ? `${fmt(ink.touched * 100)}% px touched, ${fmt(ink.weighted * 100)}% weighted` : "not measured"}`,
  ].join("\n");
}

function doMeasureInk() {
  ink = measureInk(ctx!, parseHex(palette.background), parseHex(palette.stroke));
  renderReadout();
  return ink;
}

// ---- Controls --------------------------------------------------------------

function syncControls() {
  for (const element of Array.from(panel.elements)) {
    const input = element as HTMLInputElement | HTMLSelectElement;
    const key = input.name as keyof LabConfig;
    if (!key || !(key in config)) continue;
    const value = config[key];
    if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = Boolean(value);
    else input.value = String(value);
  }
  panel.dataset.engine = config.engine;
}

function setConfig(patch: Partial<LabConfig>) {
  config = { ...config, ...patch };
  writeConfig(config);
  syncControls();
  rebuild();
}

panel.addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  const key = input.name as keyof LabConfig;
  if (!key || !(key in config)) return;
  const current = config[key];
  const value =
    typeof current === "boolean"
      ? (input as HTMLInputElement).checked
      : typeof current === "number"
        ? Number(input.value)
        : input.value;
  setConfig({ [key]: value } as Partial<LabConfig>);
});

panel.addEventListener("submit", (event) => event.preventDefault());
document.getElementById("wake")?.addEventListener("click", () => scheduler.wake());
document.getElementById("ink")?.addEventListener("click", () => doMeasureInk());
document.getElementById("reseed")?.addEventListener("click", () => setConfig({ seed: (config.seed + 1) >>> 0 }));
window.addEventListener("resize", () => {
  if (config.viewport === "window") rebuild();
});

// Harness hook for the WebKitGTK measurement runs (lab only).
(window as unknown as { __clioMotionLab: unknown }).__clioMotionLab = {
  getConfig: () => ({ ...config }),
  setConfig,
  getState: () => scheduler.getState(),
  getCost: () => recorder.summary(performance.now()),
  describeEngine: () => engine?.describe?.() ?? null,
  timeStill: () => { const t0 = performance.now(); engine?.still(ctx, scheduler.getState().fieldTime); return performance.now() - t0; },
  getRawCost: () => recorder.rawSamples(),
  resetCost: () => recorder.reset(),
  getPalette: () => ({ ...palette }),
  measureInk: doMeasureInk,
  wake: () => scheduler.wake(),
  start: () => scheduler.start(),
  stop: () => scheduler.stop(),
};

syncControls();
rebuild();
scheduler.start();
