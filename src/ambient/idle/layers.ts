/**
 * Motion v1 idle screen layers: one per style. Each layer owns its canvas and renderer, draws
 * only when the stage scheduler asks, and handles host resizes without restarting:
 * - contours: a stateless shader in scene coordinates; the canvas grows in steps at once (and
 *   is redrawn in the same task, so no empty frame), and shrinks after a quiet second;
 * - streaks and stills: state over a fixed scene extent (screen-sized), clipped by the stage;
 *   only a host larger than the extent needs more scene (debounced, see `outgrows`).
 */
import { createRichPalette, parseHex } from "../core/palette";
import { lutBytes } from "../core/metalRamps";
import { createRng, deriveSeed } from "../core/rng";
import { rampSamples, themeInks, themePalette, type AmbientTheme } from "../core/themes";
import { createFlowCurvesEngine } from "../engines/flowCurves";
import { createContours, type ContourColours, type ContourRenderer } from "./contours";
import { createEarthAnimation, inkIntensityColorScale, INTENSITY_SCALE_STEP, type ParticleField } from "./earthParticles";
import { CELL_CSS, createDriftField, type DriftField } from "./field";
import { capToBuffer, contourCanvas, outgrows, sameSize, sceneExtent, type Size } from "./frame";
import type { IdleStyle } from "./options";
import { STREAK_DEFAULTS, themeLook, type StreamLook } from "./streaks";
import { WindGL } from "./windGl";

export type Renderer = "webgl" | "canvas";

export interface LayerContext {
  host: Size;
  screen: Size;
  devicePixelRatio: number;
  seed: number;
  theme: AmbientTheme;
  sheen: boolean;
  /** The WebGL context was lost: the stage replaces the layer with its fallback. */
  onLost(): void;
  /** The layer needs rebuilding (a still for a host larger than its scene): crossfade in a new one. */
  requestReplace(): void;
  /** Lab and test counters. */
  stats: LayerStats;
}

export interface LayerStats {
  /** Contours: canvas grown / shrunk; streaks: scene extended. Restarts stay at zero. */
  grows: number;
  shrinks: number;
  extends: number;
  /** Longest synchronous resize handling, ms. */
  resizeMaxMs: number;
}

export interface Layer {
  readonly style: IdleStyle;
  readonly renderer: Renderer;
  /** Positioned at the stage's top-left; its opacity carries the crossfade. */
  readonly el: HTMLElement;
  frame(t: number): void;
  still(t: number): void;
  /** Something worth showing has been drawn. */
  ready(): boolean;
  /** Nothing more to compute (a finished still): ticking can stop. */
  finished(): boolean;
  prepareStill?(): boolean;
  stillReady?(): boolean;
  /** Called synchronously on host resize. */
  resize(host: Size): void;
  /** Applies a theme in place; false when the layer must be rebuilt. */
  setTheme(theme: AmbientTheme, sheen: boolean): boolean;
  dispose(): void;
  info(): Record<string, unknown>;
}

const rgb01 = (hex: string): [number, number, number] => {
  const [r, g, b] = parseHex(hex);
  return [r / 255, g / 255, b / 255];
};

function layerElement(): HTMLDivElement {
  const el = document.createElement("div");
  el.style.cssText = "position:absolute;left:0;top:0;opacity:0;pointer-events:none";
  return el;
}

function sizedCanvas(css: Size, ppc: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  setCanvasSize(canvas, css, ppc);
  canvas.style.display = "block";
  return canvas;
}

function setCanvasSize(canvas: HTMLCanvasElement, css: Size, ppc: number) {
  canvas.width = Math.max(1, Math.round(css.width * ppc));
  canvas.height = Math.max(1, Math.round(css.height * ppc));
  canvas.style.width = `${css.width}px`;
  canvas.style.height = `${css.height}px`;
}

const GL_ATTRIBUTES: WebGLContextAttributes = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false };

function loseContext(gl: WebGLRenderingContext) {
  gl.getExtension("WEBGL_lose_context")?.loseContext();
}

// ---- Contours -------------------------------------------------------------------------------

export const CONTOUR_DEFAULTS = { density: 50, width: 0.9, drift: 1 };
/** Shrinking the contour canvas waits until resizing has been quiet this long. */
const CONTOUR_SHRINK_MS = 1000;

function contourColours(theme: AmbientTheme, sheen: boolean): ContourColours {
  const ramp = rampSamples(theme, 5);
  return {
    background: rgb01(theme.background),
    sheen: rgb01(theme.sheen),
    ramp: [0, 1, 2, 3, 4].map((i) => rgb01(ramp[Math.min(i, ramp.length - 1)])),
    spots: theme.spots.map((s) => ({ rgb: rgb01(s.color), weight: s.weight })),
    glow: theme.glow,
    lut: sheen && theme.lut ? lutBytes(theme.lut) : null,
  };
}

/** Living contours (WebGL only); null when WebGL or the shader is unavailable. */
export function createContoursLayer(ctx: LayerContext): Layer | null {
  const ppc = ctx.devicePixelRatio;
  let css = capToBuffer(contourCanvas(ctx.host, null, false), ppc);
  const canvas = sizedCanvas(css, ppc);
  const gl = canvas.getContext("webgl", GL_ATTRIBUTES);
  if (!gl) return null;
  let contours: ContourRenderer;
  try {
    // Vortex centres spread over a screen-sized scene, whatever the window size at mount.
    const scene = sceneExtent(ctx.host, ctx.screen);
    contours = createContours(gl, createRng(deriveSeed(ctx.seed, 75)), CONTOUR_DEFAULTS, ppc, contourColours(ctx.theme, ctx.sheen), scene.width, scene.height);
  } catch {
    loseContext(gl);
    return null;
  }
  const el = layerElement();
  el.appendChild(canvas);
  let lost = false;
  let disposed = false;
  let drawn = false;
  let lastT = 0;
  let host = ctx.host;
  let shrinkTimer: ReturnType<typeof setTimeout> | null = null;
  // Releasing the context on dispose fires this too: only a loss while in use is a failure.
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; if (!disposed) ctx.onLost(); });

  const draw = (t: number) => {
    if (lost) return;
    lastT = t;
    contours.draw(t);
    drawn = true;
  };
  const apply = (next: Size) => {
    const started = performance.now();
    const grew = next.width > css.width || next.height > css.height;
    css = next;
    setCanvasSize(canvas, css, ppc); // clears the buffer: redraw before returning
    if (drawn) draw(lastT);
    if (grew) ctx.stats.grows++;
    else ctx.stats.shrinks++;
    ctx.stats.resizeMaxMs = Math.max(ctx.stats.resizeMaxMs, performance.now() - started);
  };

  return {
    style: "contours",
    renderer: "webgl",
    el,
    frame: draw,
    still: draw,
    ready: () => drawn,
    finished: () => false,
    resize(next) {
      host = next;
      const grown = capToBuffer(contourCanvas(host, css, false), ppc);
      if (!sameSize(grown, css)) apply(grown);
      if (shrinkTimer !== null) clearTimeout(shrinkTimer);
      shrinkTimer = setTimeout(() => {
        shrinkTimer = null;
        const fitted = capToBuffer(contourCanvas(host, css, true), ppc);
        if (!sameSize(fitted, css)) apply(fitted);
      }, CONTOUR_SHRINK_MS);
    },
    setTheme(theme, sheen) {
      if (lost) return false;
      contours.setColours(contourColours(theme, sheen));
      if (drawn) draw(lastT);
      return true;
    },
    dispose() {
      disposed = true;
      if (shrinkTimer !== null) clearTimeout(shrinkTimer);
      loseContext(gl);
      el.remove();
    },
    info: () => ({ style: "contours", renderer: "webgl", lost, canvasCss: `${css.width}x${css.height}`, buffer: `${canvas.width}x${canvas.height}` }),
  };
}

// ---- Streaks --------------------------------------------------------------------------------

/** Streak buffers at half the device resolution (the lab default), scaled by CSS. */
const STREAK_RES = 0.5;
/** Particle density of the lab default: 10,000 particles on a 1440×900 stage. */
const PARTICLES_PER_CSS_PX = STREAK_DEFAULTS.particles / (1440 * 900);
const CANVAS_PARTICLES_PER_CSS_PX = 2500 / (1440 * 900);
/** A host larger than the scene extent extends it once resizing has paused this long. */
const EXTEND_DEBOUNCE_MS = 300;

const particleCount = (extent: Size, perPx: number, min: number, max: number) => Math.round(Math.min(max, Math.max(min, extent.width * extent.height * perPx)));

interface StreakRenderer {
  readonly kind: Renderer;
  frame(dt: number): void;
  /** The scene extent grew (canvas already resized): keep the trails and the particles in place. */
  grow(oldBuffer: Size): void;
  setLook(look: StreamLook): boolean;
  dispose(): void;
  info(): Record<string, unknown>;
}

function glStreaks(canvas: HTMLCanvasElement, getField: () => DriftField, getExtent: () => Size, look: StreamLook, ppc: number, seed: number, onLost: () => void): StreakRenderer | null {
  const gl = canvas.getContext("webgl", GL_ATTRIBUTES);
  if (!gl) return null;
  let wind: WindGL;
  try {
    wind = new WindGL(gl, createRng(deriveSeed(seed, 75)));
  } catch {
    loseContext(gl);
    return null;
  }
  let lost = false;
  let disposed = false;
  // Releasing the context on dispose fires this too: only a loss while in use is a failure.
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; if (!disposed) onLost(); });
  const applyLook = (l: StreamLook) => {
    wind.background = rgb01(l.background);
    wind.colors = l.colors.map(rgb01);
    wind.weights = l.weights;
    wind.pointSize = [Math.max(1, l.widthCss[0] * ppc), Math.max(1, l.widthCss[1] * ppc)];
    wind.antialias = l.antialias;
    wind.particleAlpha = l.alpha;
    wind.dropRate = l.dropRate;
    wind.dropRateBump = l.dropRateBump;
  };
  wind.numParticles = look.particles;
  wind.clear();
  applyLook(look);
  let dtAvg = 0;
  return {
    kind: "webgl",
    frame(dt) {
      if (lost) return;
      const field = getField();
      const extent = getExtent();
      // Substeps keep successive points ≤ 0.75 device px apart at full field strength.
      wind.substeps = Math.max(1, Math.min(8, Math.ceil((look.speed * dt * ppc) / 0.75)));
      const per = (look.speed * dt) / wind.substeps;
      wind.speed = [per / extent.width, per / extent.height];
      wind.fadeOpacity = Math.pow(0.02, dt / Math.max(0.1, look.trail));
      if (look.pulseCss) {
        dtAvg = dtAvg === 0 ? dt : dtAvg * 0.9 + dt * 0.1;
        const perStep = (look.speed * 0.8 * dtAvg) / wind.substeps;
        wind.pulse = Math.max(2, look.pulseCss / Math.max(0.01, perStep));
        wind.pulseMin = look.pulseMin ?? 1;
      }
      wind.setWind({
        cols: field.cols, rows: field.rows, vx: field.vx, vy: field.vy,
        scale: [extent.width / CELL_CSS / field.cols, extent.height / CELL_CSS / field.rows],
        offset: [1 / field.cols, 1 / field.rows],
      });
      wind.draw();
    },
    grow(oldBuffer) {
      if (!lost) wind.grow(oldBuffer.width, oldBuffer.height);
    },
    setLook(next) {
      if (lost) return false;
      look = next;
      applyLook(next);
      wind.presentLatest(); // the background changes at once; existing trails fade out as they are
      return true;
    },
    dispose() {
      disposed = true;
      wind.dispose();
      loseContext(gl);
    },
    info: () => ({ lost, particles: wind.numParticles, substeps: wind.substeps }),
  };
}

function canvasStreaks(canvas: HTMLCanvasElement, getField: () => DriftField, look: StreamLook, ppc: number, count: number, seed: number): StreakRenderer | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const rng = createRng(deriveSeed(seed, 75));
  const sample = new Float32Array(2);
  let step = 0; // device px per unit field vector this frame
  const pf = ((x: number, y: number, out: Float32Array) => {
    if (!getField().sample(x / ppc, y / ppc, sample)) return false;
    out[0] = sample[0] * step;
    out[1] = sample[1] * step;
    out[2] = Math.hypot(sample[0], sample[1]);
    return true;
  }) as ParticleField;
  pf.isDefined = (x, y) => x >= 0 && y >= 0 && x < canvas.width && y < canvas.height;
  pf.randomize = (o) => {
    o.x = rng() * canvas.width;
    o.y = rng() * canvas.height;
    return o;
  };
  const anim = createEarthAnimation(pf, count, inkIntensityColorScale(parseHex(look.colors[0]), INTENSITY_SCALE_STEP, 1), rng);
  const width = (look.widthCss[0] + look.widthCss[1]) / 2;
  canvas.style.background = look.background;
  return {
    kind: "canvas",
    frame(dt) {
      step = look.speed * dt * ppc;
      anim.evolve();
      anim.draw(ctx, { x: 0, y: 0, width: canvas.width, height: canvas.height }, Math.pow(0.02, dt / Math.max(0.1, look.trail)), width * ppc);
    },
    grow(oldBuffer) {
      // The canvas was resized (and cleared): its old pixels were copied first by the caller.
      void oldBuffer;
    },
    setLook: () => false, // the ink scale is fixed per animation: rebuild
    dispose() { ctx.clearRect(0, 0, canvas.width, canvas.height); },
    info: () => ({ particles: count }),
  };
}

/** Streaks: WebGL particles, or Canvas 2D when WebGL is unavailable or was lost. */
export function createStreaksLayer(ctx: LayerContext, allowWebgl: boolean): Layer | null {
  const ppc = ctx.devicePixelRatio * STREAK_RES;
  let extent = capToBuffer(sceneExtent(ctx.host, ctx.screen), ppc);
  const drift = STREAK_DEFAULTS.drift;
  let field = createDriftField(ctx.seed, extent.width, extent.height);
  field.reset(0, drift);
  const el = layerElement();
  let canvas = sizedCanvas(extent, ppc);
  el.appendChild(canvas);
  const lookOf = (theme: AmbientTheme, particles: number) => themeLook(theme, { ...STREAK_DEFAULTS, particles });
  let renderer: StreakRenderer | null = null;
  if (allowWebgl) {
    const count = particleCount(extent, PARTICLES_PER_CSS_PX, 2000, 40000);
    renderer = glStreaks(canvas, () => field, () => extent, lookOf(ctx.theme, count), ppc, ctx.seed, ctx.onLost);
    if (!renderer) {
      // A canvas that refused WebGL may still take 2D; use a fresh one to be safe.
      canvas.remove();
      canvas = sizedCanvas(extent, ppc);
      el.appendChild(canvas);
    }
  }
  if (!renderer) {
    const count = particleCount(extent, CANVAS_PARTICLES_PER_CSS_PX, 800, 6000);
    renderer = canvasStreaks(canvas, () => field, lookOf(ctx.theme, count), ppc, count, ctx.seed);
  }
  if (!renderer) {
    el.remove();
    return null;
  }
  const r = renderer;
  let lastT: number | null = null;
  let fieldT = 0;
  let drawn = false;
  let host = ctx.host;
  let extendTimer: ReturnType<typeof setTimeout> | null = null;

  const extend = () => {
    extendTimer = null;
    if (!outgrows(host, extent)) return;
    const started = performance.now();
    const old = { width: canvas.width, height: canvas.height };
    const next = capToBuffer(sceneExtent(host, extent), ppc);
    if (sameSize(next, extent)) return;
    // Node values depend only on scene position: the larger field repeats the old one where they overlap.
    const nextField = createDriftField(ctx.seed, next.width, next.height);
    nextField.reset(fieldT, drift);
    if (r.kind === "canvas") {
      const copy = document.createElement("canvas");
      copy.width = old.width;
      copy.height = old.height;
      copy.getContext("2d")?.drawImage(canvas, 0, 0);
      setCanvasSize(canvas, next, ppc);
      canvas.getContext("2d")?.drawImage(copy, 0, 0);
    } else {
      setCanvasSize(canvas, next, ppc);
    }
    extent = next;
    field = nextField;
    r.grow(old);
    ctx.stats.extends++;
    ctx.stats.resizeMaxMs = Math.max(ctx.stats.resizeMaxMs, performance.now() - started);
  };

  return {
    style: "streaks",
    renderer: r.kind,
    el,
    frame(t) {
      const dt = lastT === null ? 0 : Math.min(0.1, Math.max(0, t - lastT));
      lastT = t;
      fieldT = t;
      field.update(t);
      if (dt <= 0) return;
      r.frame(dt);
      drawn = true;
    },
    still() {
      // Paused: the trails hold as they are; no catch-up step on resume.
      lastT = null;
    },
    ready: () => drawn,
    finished: () => false,
    resize(next) {
      host = next;
      if (extendTimer !== null) clearTimeout(extendTimer);
      extendTimer = outgrows(host, extent) ? setTimeout(extend, EXTEND_DEBOUNCE_MS) : null;
    },
    setTheme(theme) {
      const count = r.kind === "webgl" ? particleCount(extent, PARTICLES_PER_CSS_PX, 2000, 40000) : 0;
      return r.setLook(lookOf(theme, count));
    },
    dispose() {
      if (extendTimer !== null) clearTimeout(extendTimer);
      r.dispose();
      el.remove();
    },
    info: () => ({ style: "streaks", renderer: r.kind, extent: `${extent.width}x${extent.height}`, buffer: `${canvas.width}x${canvas.height}`, ...r.info() }),
  };
}

// ---- Stills ---------------------------------------------------------------------------------

/** A host larger than the still's scene asks for a larger still once resizing has paused this long. */
const STILL_REPLACE_DEBOUNCE_MS = 500;

/** Flow-curve stills (after Tyler Hobbs), Canvas 2D, built in slices and shown once finished. */
export function createStillsLayer(ctx: LayerContext): Layer | null {
  const ppc = ctx.devicePixelRatio;
  const extent = capToBuffer(sceneExtent(ctx.host, ctx.screen), ppc);
  const el = layerElement();
  const canvas = sizedCanvas(extent, ppc);
  const g = canvas.getContext("2d");
  if (!g) return null;
  el.appendChild(canvas);
  const theme = ctx.theme;
  const engine = createFlowCurvesEngine({ starts: "pack", distortion: "quantize", inks: themeInks(theme, 4) });
  engine.init({ cssWidth: extent.width, cssHeight: extent.height, pixelsPerCss: ppc }, ctx.seed, themePalette(theme, createRichPalette("dark")), { strokeWidth: 1, useAccent: false });
  let replaceTimer: ReturnType<typeof setTimeout> | null = null;
  return {
    style: "stills",
    renderer: "canvas",
    el,
    frame(t) {
      engine.update(t);
      engine.draw(g);
    },
    still(t) {
      engine.still(g, t);
    },
    ready: () => engine.finished?.() ?? false,
    finished: () => engine.finished?.() ?? false,
    prepareStill: () => engine.prepareStill?.() ?? true,
    stillReady: () => engine.stillReady?.() ?? true,
    resize(host) {
      if (replaceTimer !== null) clearTimeout(replaceTimer);
      replaceTimer = outgrows(host, extent) ? setTimeout(() => { replaceTimer = null; ctx.requestReplace(); }, STILL_REPLACE_DEBOUNCE_MS) : null;
    },
    setTheme: () => false, // the inks are baked into the image: build a new still and crossfade
    dispose() {
      if (replaceTimer !== null) clearTimeout(replaceTimer);
      engine.dispose();
      el.remove();
    },
    info: () => ({ style: "stills", renderer: "canvas", extent: `${extent.width}x${extent.height}`, ...(engine.describe?.() ? { phase: engine.describe().phase } : {}) }),
  };
}
