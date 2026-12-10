/**
 * Lab only: "flow" as moving lines. Particles advect through the drifting noise flow field and
 * leave fading trails. One switch, two engines:
 * - canvas: Canvas 2D on the CPU, after cambecc/earth (see earthParticles.ts, MIT);
 * - webgl: particle state, update and trails on the GPU, after mapbox/webgl-wind (see
 *   windGl.ts, ISC). Falls back to canvas if WebGL is unavailable (requested vs effective is
 *   reported in describe()).
 * Driven by the lab stage scheduler: update(t) and draw() once per stage update, nothing else.
 */
import { parseHex, type AmbientPalette } from "../../core/palette";
import { createRng, deriveSeed } from "../../core/rng";
import type { AmbientEngine, EngineSize, EngineStyle } from "../../engines/types";
import { createEarthAnimation, inkIntensityColorScale, INTENSITY_SCALE_STEP, type ParticleField } from "./earthParticles";
import { createContours } from "./contours";
import { CELL_CSS, createDriftField, DEFAULT_FIELD, type DriftField, type FieldShape } from "./field";
import { rampSamples, themeInks, type AmbientTheme } from "../../core/themes";
import { lutBytes } from "../../core/metalRamps";
import { WindGL } from "./windGl";

export type StreamRenderer = "canvas" | "webgl";

export interface StreamParams {
  renderer: StreamRenderer;
  /** Particle count; 0 picks the renderer's default. */
  particles: number;
  /** Speed in CSS px per second at full field strength. */
  speed: number;
  /** Trail length in seconds (time for a trail to fade to ~2%). */
  trail: number;
  /** Line width in CSS px. */
  width: number;
  /** Field drift: loops per six minutes (0 holds the field still). */
  drift: number;
  /** Shared Motion v1 theme: background, ink ramp and spot colours for every mode. */
  theme: AmbientTheme;
  /** Contours: colours from the theme's full sampled ramp, with a slow sheen band, instead of its stops (off by default). */
  fullRamp?: boolean;
  /** Lab only: a fixed look that replaces the theme's streaks (experimental presets). */
  look?: StreamLook;
  /** "lines": particles with trails; "contours": living contour lines (WebGL only). */
  mode: "lines" | "contours";
  /** Contours: levels per unit of field value, and line width in CSS px. */
  contourDensity: number;
  contourWidth: number;
}

export const DEFAULT_PARTICLES: Record<StreamRenderer, number> = { canvas: 2500, webgl: 10000 };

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

/**
 * The effective look. Motion v1 streaks: a warm light trail in the theme's inks, each particle
 * pulsing brighter and dimmer along its path so the trail reads dotted, with the theme's spot
 * colours (e.g. Embers' pale cyan) on a few particles. A lab preset replaces it when given.
 */
export function lookFor(params: StreamParams): StreamLook {
  if (params.look) return { ...params.look, particles: params.particles > 0 ? params.particles : params.look.particles };
  const theme = params.theme;
  const { colors, weights } = themeInks(theme, 4);
  return {
    background: theme.background,
    colors,
    weights,
    widthCss: [params.width, params.width * 2.2],
    antialias: true,
    alpha: theme.glow ? 0.95 : 0.85,
    dotSpacingCss: 0,
    dropRate: 0.008,
    dropRateBump: 0.01,
    particles: params.particles > 0 ? params.particles : DEFAULT_PARTICLES.webgl,
    speed: params.speed,
    trail: params.trail,
    field: DEFAULT_FIELD,
    pulseCss: 14,
    pulseMin: theme.glow ? 0.1 : 0.25,
  };
}

const rgb01 = (hex: string): [number, number, number] => {
  const [r, g, b] = parseHex(hex);
  return [r / 255, g / 255, b / 255];
};

interface Renderer {
  readonly kind: StreamRenderer;
  frame(dt: number, t: number): void;
  dispose(): void;
  info(): Record<string, unknown>;
}

function earthRenderer(ctx: CanvasRenderingContext2D, field: DriftField, look: StreamLook, count: number, ppc: number, rng: () => number): Renderer {
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const sample = new Float32Array(2);
  let step = 0; // device px per unit field vector this frame
  const pf = ((x: number, y: number, out: Float32Array) => {
    if (!field.sample(x / ppc, y / ppc, sample)) return false;
    out[0] = sample[0] * step;
    out[1] = sample[1] * step;
    out[2] = Math.hypot(sample[0], sample[1]);
    return true;
  }) as ParticleField;
  pf.isDefined = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  pf.randomize = (o) => {
    o.x = rng() * W;
    o.y = rng() * H;
    return o;
  };
  const anim = createEarthAnimation(pf, count, inkIntensityColorScale(parseHex(look.colors[0]), INTENSITY_SCALE_STEP, 1), rng);
  const width = (look.widthCss[0] + look.widthCss[1]) / 2;
  ctx.clearRect(0, 0, W, H);
  ctx.canvas.style.background = look.background;
  return {
    kind: "canvas",
    frame(dt) {
      step = look.speed * dt * ppc;
      anim.evolve();
      anim.draw(ctx, { x: 0, y: 0, width: W, height: H }, Math.pow(0.02, dt / Math.max(0.1, look.trail)), width * ppc);
    },
    dispose() { ctx.clearRect(0, 0, W, H); },
    info: () => ({ renderer: "canvas" }),
  };
}

function glRenderer(host: HTMLElement, W: number, H: number, size: EngineSize, field: DriftField, look: StreamLook, rng: () => number, onLost: () => void): Renderer | null {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  canvas.className = "stream-gl";
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
  if (!gl) return null;
  const wind = new WindGL(gl, rng);
  wind.numParticles = look.particles;
  wind.clear();
  const ppc = size.pixelsPerCss;
  wind.background = rgb01(look.background);
  wind.colors = look.colors.map(rgb01);
  wind.weights = look.weights;
  wind.pointSize = [Math.max(1, look.widthCss[0] * ppc), Math.max(1, look.widthCss[1] * ppc)];
  wind.antialias = look.antialias;
  wind.particleAlpha = look.alpha;
  wind.dropRate = look.dropRate;
  wind.dropRateBump = look.dropRateBump;
  let dtAvg = 0; // smoothed frame time, so the dot spacing does not jitter
  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; onLost(); });
  host.appendChild(canvas);
  const windField = {
    cols: field.cols, rows: field.rows, vx: field.vx, vy: field.vy,
    scale: [size.cssWidth / CELL_CSS / field.cols, size.cssHeight / CELL_CSS / field.rows] as [number, number],
    offset: [1 / field.cols, 1 / field.rows] as [number, number],
  };
  return {
    kind: "webgl",
    frame(dt) {
      if (lost) return;
      // Substeps keep successive points ≤ 0.75 device px apart at full field strength.
      const move = look.speed * dt * ppc;
      wind.substeps = Math.max(1, Math.min(8, Math.ceil(move / 0.75)));
      const per = (look.speed * dt) / wind.substeps;
      wind.speed = [per / size.cssWidth, per / size.cssHeight];
      wind.fadeOpacity = Math.pow(0.02, dt / Math.max(0.1, look.trail));
      if (look.dotSpacingCss > 0) {
        // One stamp every N steps ≈ one dot per spacing along the path (typical field strength ~0.8).
        dtAvg = dtAvg === 0 ? dt : dtAvg * 0.9 + dt * 0.1;
        const perStep = (look.speed * 0.8 * dtAvg) / wind.substeps;
        wind.dotEvery = Math.max(1, Math.round(look.dotSpacingCss / Math.max(0.01, perStep)));
      }
      if (look.pulseCss) {
        dtAvg = dtAvg === 0 ? dt : dtAvg * 0.9 + dt * 0.1;
        const perStep = (look.speed * 0.8 * dtAvg) / wind.substeps;
        wind.pulse = Math.max(2, look.pulseCss / Math.max(0.01, perStep));
        wind.pulseMin = look.pulseMin ?? 1;
      }
      wind.setWind(windField);
      wind.draw();
    },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    },
    info: () => ({ renderer: "webgl", lost, particles: wind.numParticles, substeps: wind.substeps, dotEvery: wind.dotEvery }),
  };
}

/** Living contours: a full-screen shader on its own canvas at full device resolution (thin lines need it). */
function contourRenderer(host: HTMLElement, size: EngineSize, params: StreamParams, rng: () => number, onLost: () => void): Renderer | null {
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(size.cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(size.cssHeight * dpr));
  canvas.className = "stream-gl";
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
  if (!gl) return null;
  const contours = createContours(gl, rng, { density: params.contourDensity, width: params.contourWidth, drift: params.drift }, dpr, {
    background: rgb01(params.theme.background),
    sheen: rgb01(params.theme.sheen),
    ramp: [0, 1, 2, 3, 4].map((i) => { const r = rampSamples(params.theme, 5); return rgb01(r[Math.min(i, r.length - 1)]); }),
    spots: params.theme.spots.map((s) => ({ rgb: rgb01(s.color), weight: s.weight })),
    glow: params.theme.glow,
    lut: params.fullRamp && params.theme.lut ? lutBytes(params.theme.lut) : null,
  }, size.cssWidth, size.cssHeight);
  let lost = false;
  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); lost = true; onLost(); });
  host.appendChild(canvas);
  return {
    kind: "webgl",
    frame(_dt, t) { if (!lost) contours.draw(t); },
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    },
    info: () => ({ renderer: "webgl", lost, mode: "contours", buffer: `${canvas.width}x${canvas.height}` }),
  };
}

/** Moving-lines engine for the lab. `glHost` receives the WebGL canvas when that engine is used. */
export function createStreamEngine(params: StreamParams, glHost: HTMLElement): AmbientEngine {
  let field: DriftField | null = null;
  let renderer: Renderer | null = null;
  let size: EngineSize | null = null;
  let palette: AmbientPalette | null = null;
  let seed = 0;
  let lastT: number | null = null;
  let pendingDt = 0;
  let fallback = "";
  let glFailed = false; // once WebGL fails or is lost, this engine stays on Canvas 2D
  let frames = 0;
  let fieldMs = 0;
  let drawMs = 0;
  let look: StreamLook | null = null;
  let effectiveCount = 0;

  const ensureRenderer = (ctx: CanvasRenderingContext2D) => {
    if (renderer || !size || !palette || !field || !look) return;
    const rng = createRng(deriveSeed(seed, 75));
    if (params.renderer === "webgl" && !glFailed) {
      try {
        const make = params.mode === "contours"
          ? (lostCb: () => void) => contourRenderer(glHost, size!, params, rng, lostCb)
          : (lostCb: () => void) => glRenderer(glHost, ctx.canvas.width, ctx.canvas.height, size!, field!, look!, rng, lostCb);
        renderer = make(() => {
          // Context lost while running: drop to Canvas 2D at the next update.
          fallback = "webgl context lost";
          glFailed = true;
          renderer?.dispose();
          renderer = null;
        });
        if (!renderer) { fallback = "webgl unavailable"; glFailed = true; }
      } catch (error) {
        fallback = `webgl failed: ${String(error)}`;
        glFailed = true;
        renderer = null;
      }
    }
    // Canvas 2D draws on the stage canvas, transparent over the theme background (set by the lab).
    // Canvas 2D keeps its own (smaller) particle default when it stands in for WebGL.
    const canvasCount = params.particles > 0 ? params.particles : DEFAULT_PARTICLES.canvas;
    renderer ??= earthRenderer(ctx, field, look, canvasCount, size.pixelsPerCss, rng);
    effectiveCount = renderer.kind === "webgl" ? look.particles : canvasCount;
    ctx.canvas.style.visibility = renderer.kind === "webgl" ? "hidden" : "visible";
  };

  return {
    name: "stream",
    init(s: EngineSize, sd: number, p: AmbientPalette, _style: EngineStyle) {
      size = s; palette = p; seed = sd;
      look = lookFor(params);
      field = createDriftField(seed, s.cssWidth, s.cssHeight, look.field);
      field.reset(0, params.drift);
      lastT = null;
    },
    update(t: number) {
      if (!field) return;
      const started = performance.now();
      pendingDt = lastT === null ? 0 : Math.min(0.1, Math.max(0, t - lastT));
      lastT = t;
      if (params.mode !== "contours" || renderer?.kind !== "webgl") field.update(t);
      fieldMs += performance.now() - started;
    },
    draw(ctx: CanvasRenderingContext2D) {
      ensureRenderer(ctx);
      if (!renderer || pendingDt <= 0) return;
      const started = performance.now();
      renderer.frame(pendingDt, lastT ?? 0);
      drawMs += performance.now() - started;
      frames++;
    },
    still(ctx: CanvasRenderingContext2D, _t: number) {
      // Paused (reduced motion, blur, hidden): the trails hold as they are; nothing new is drawn.
      ensureRenderer(ctx);
      // Contours have no trails to hold: draw the field once at this moment.
      if (params.mode === "contours" && renderer?.kind === "webgl") renderer.frame(0, _t);
      lastT = null;
    },
    dispose() {
      renderer?.dispose();
      renderer = null;
      field = null;
      for (const el of Array.from(glHost.querySelectorAll("canvas.stream-gl"))) el.remove();
    },
    describe: () => ({
      phase: "run",
      requested: params.renderer,
      effective: renderer?.kind ?? "none",
      fallback,
      mode: params.mode,
      theme: params.theme.id,
      look: params.look ? "preset" : "theme",
      particles: effectiveCount,
      frames,
      fieldMsPerFrame: frames ? Math.round((fieldMs / frames) * 1000) / 1000 : 0,
      drawMsPerFrame: frames ? Math.round((drawMs / frames) * 1000) / 1000 : 0,
      ...(renderer?.info() ?? {}),
    }),
  };
}
