/**
 * Motion v1 idle screen layers: one per style. Each layer owns its canvas and renderer, draws
 * only when the stage asks (on display frames, at art time `t`), and handles host resizes
 * without restarting:
 * - every style draws over a fixed scene the size of the whole screen (or the window, if larger),
 *   anchored top-left and clipped by the stage, so growing the window only reveals art that is
 *   already drawn: no canvas growth and no redraw. Only a host larger than the scene needs more
 *   (see `outgrows`): contours grow at once (redrawn in the same task), the others shortly after.
 * Moving layers are WebGL only; the stage shows the dense still when WebGL is unavailable.
 */
import { createRichPalette, parseHex } from "../core/palette";
import { createRng, deriveSeed } from "../core/rng";
import { rampSamples, themePalette, type AmbientTheme } from "../core/themes";
import { createDenseFlowEngine } from "../engines/denseFlow";
import { createContourField, type ContourColours, type ContourField } from "./contourField";
import { CELL_CSS, createDriftField } from "./field";
import { capToBuffer, outgrows, sameSize, sceneExtent, type Size } from "./frame";
import { HAIR_DENSITY, HAIR_MARGIN, hairLook } from "./hair";
import type { IdleStyle } from "./options";
import { decodeStill, loadStill, saveStill, stillKey } from "./stillCache";
import { WindGL } from "./windGl";

export interface LayerContext {
  host: Size;
  screen: Size;
  devicePixelRatio: number;
  seed: number;
  theme: AmbientTheme;
  /** The WebGL context was lost: the stage replaces the layer with its fallback. */
  onLost(): void;
  /** The layer needs rebuilding (a still for a host larger than its scene): crossfade in a new one. */
  requestReplace(): void;
  /** The layer became ready outside a frame (a cached still decoded): the stage may fade it in. */
  onReady(): void;
  /** Lab and test counters. */
  stats: LayerStats;
}

export interface LayerStats {
  /** Contours: canvas grown past the scene (`shrinks` stays at zero: canvases never shrink); particles: scene extended. Restarts stay at zero. */
  grows: number;
  shrinks: number;
  extends: number;
  /** Longest synchronous resize handling, ms. */
  resizeMaxMs: number;
  /** Dense still: where the last picture came from, and the ms from layer creation to ready. */
  stillSource: "" | "memory" | "disk" | "built";
  stillReadyMs: number;
  /** Longest single build slice and PNG encode, ms. */
  stillSliceMaxMs: number;
  stillEncodeMs: number;
}

export interface Layer {
  readonly style: IdleStyle;
  /** Positioned at the stage's top-left; its opacity carries the crossfade. */
  readonly el: HTMLElement;
  /** A display frame at art time `t` (seconds). */
  frame(t: number): void;
  /** Paused: hold what is shown; may finish a still. */
  still(t: number): void;
  /** Something worth showing has been drawn. */
  ready(): boolean;
  /** Nothing more to compute (a finished still): ticking can stop. */
  finished(): boolean;
  /** The picture is complete enough to hold still (on battery). Hair starts empty and grows. */
  grown(): boolean;
  prepareStill?(): boolean;
  stillReady?(): boolean;
  /** Called synchronously on host resize. */
  resize(host: Size): void;
  /** Applies a theme in place; false when the layer must be rebuilt. */
  setTheme(theme: AmbientTheme): boolean;
  /** Called once the layer is fully shown (after its fade): deferred work such as caching. */
  shown?(): void;
  dispose(): void;
  info(): Record<string, unknown>;
}

const smoothstep = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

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

function contourColours(theme: AmbientTheme): ContourColours {
  const ramp = rampSamples(theme, 5);
  return {
    background: rgb01(theme.background),
    shade: rgb01(theme.sheen),
    ramp: [0, 1, 2, 3, 4].map((i) => rgb01(ramp[Math.min(i, ramp.length - 1)])),
    spots: theme.spots.map((s) => ({ rgb: rgb01(s.color), weight: s.weight })),
    glow: theme.glow,
  };
}

/** Living contours (WebGL only); null when WebGL or the shaders are unavailable. */
export function createContoursLayer(ctx: LayerContext): Layer | null {
  const ppc = ctx.devicePixelRatio;
  // The whole screen-sized scene up front, whatever the window size at mount.
  const scene = sceneExtent(ctx.host, ctx.screen);
  let css = capToBuffer(scene, ppc);
  const canvas = sizedCanvas(css, ppc);
  const gl = canvas.getContext("webgl", GL_ATTRIBUTES);
  if (!gl) return null;
  let contours: ContourField;
  try {
    contours = createContourField(gl, createRng(deriveSeed(ctx.seed, 75)), CONTOUR_DEFAULTS, ppc, contourColours(ctx.theme), scene.width, scene.height);
  } catch {
    loseContext(gl);
    return null;
  }
  const el = layerElement();
  el.appendChild(canvas);
  let lost = false;
  let disposed = false;
  let drawnAt: number | null = null; // art time of the frame on screen
  // Releasing the context on dispose fires this too: only a loss while in use is a failure.
  // Never prevented: that asks WebKit to restore the context, which then keeps its memory for good.
  canvas.addEventListener("webglcontextlost", () => { lost = true; if (!disposed) ctx.onLost(); });

  const draw = (t: number) => {
    if (lost) return;
    contours.draw(t);
    drawnAt = t;
  };
  /** Only for a host larger than the scene (a window beyond the screen): grow at once. */
  const grow = (next: Size) => {
    const started = performance.now();
    css = next;
    setCanvasSize(canvas, css, ppc); // clears the buffer: redraw before returning
    contours.resized();
    if (drawnAt !== null) draw(drawnAt);
    ctx.stats.grows++;
    ctx.stats.resizeMaxMs = Math.max(ctx.stats.resizeMaxMs, performance.now() - started);
  };

  return {
    style: "contours",
    el,
    // A frame at the same art time (settled, easing has stopped) would redraw the same picture.
    frame: (t) => { if (t !== drawnAt) draw(t); },
    still: (t) => { if (drawnAt === null) draw(t); },
    ready: () => drawnAt !== null,
    finished: () => false,
    grown: () => drawnAt !== null,
    resize(host) {
      // Within the scene a resize only shows more or less of what is drawn; it never shrinks.
      if (!outgrows(host, css)) return;
      const grown = capToBuffer(sceneExtent(host, css), ppc);
      if (!sameSize(grown, css)) grow(grown);
    },
    setTheme(theme) {
      if (lost) return false;
      contours.setColours(contourColours(theme));
      if (drawnAt !== null) draw(drawnAt);
      return true;
    },
    dispose() {
      disposed = true;
      contours.dispose();
      loseContext(gl);
      el.remove();
    },
    info: () => ({ style: "contours", renderer: "webgl", lost, canvasCss: `${css.width}x${css.height}`, buffer: `${canvas.width}x${canvas.height}`, ...contours.info() }),
  };
}

// ---- Particles: Hair ------------------------------------------------------------------------

/** Particle buffers at half the device resolution (the lab default), scaled by CSS. */
const PARTICLE_RES = 0.5;
/** Particles advance at this rate (art time); display frames draw between steps. */
export const SIM_HZ = 15;
/** One stamp per this much art time: a constant trail density whatever the frame rate or speed. */
const STAMP_SECONDS = 1 / 60;
/** A host larger than the scene extent extends it once resizing has paused this long. */
const EXTEND_DEBOUNCE_MS = 300;

const particleCount = (area: Size, perPx: number) => Math.round(Math.min(40000, Math.max(1500, area.width * area.height * perPx)));
/** Where strands live: the scene and the margin around it. */
const domainOf = (extent: Size): Size => ({ width: extent.width + 2 * HAIR_MARGIN, height: extent.height + 2 * HAIR_MARGIN });
/** Seconds over which the strands appear on the empty canvas of the first show. */
const APPEAR_S = 3;

/** Hair (WebGL only); null when WebGL is unavailable. */
export function createHairLayer(ctx: LayerContext): Layer | null {
  const ppc = ctx.devicePixelRatio * PARTICLE_RES;
  let extent = capToBuffer(sceneExtent(ctx.host, ctx.screen), ppc);
  const count = particleCount(domainOf(extent), HAIR_DENSITY);
  let look = hairLook(ctx.theme, count);
  let field = createDriftField(ctx.seed, extent.width, extent.height, look.field, HAIR_MARGIN);
  field.reset(0, look.drift);
  const canvas = sizedCanvas(extent, ppc);
  const gl = canvas.getContext("webgl", GL_ATTRIBUTES);
  if (!gl) return null;
  let wind: WindGL;
  try {
    wind = new WindGL(gl, createRng(deriveSeed(ctx.seed, 75)), { trails: "half" });
  } catch {
    loseContext(gl);
    return null;
  }
  const applyLook = (l: typeof look) => {
    wind.background = rgb01(l.background);
    wind.colors = l.colors.map(rgb01);
    wind.weights = l.weights;
    wind.pointSize = [Math.max(1, l.widthCss[0] * ppc), Math.max(1, l.widthCss[1] * ppc)];
    wind.antialias = l.antialias;
    wind.particleAlpha = l.alpha;
    wind.life = l.life;
    wind.lifeFade = [l.fadeIn, l.fadeOut];
  };
  wind.numParticles = look.particles;
  wind.clear();
  applyLook(look);
  const el = layerElement();
  el.appendChild(canvas);
  let lost = false;
  let disposed = false;
  canvas.addEventListener("webglcontextlost", () => { lost = true; if (!disposed) ctx.onLost(); });

  const upload = () => {
    const domain = domainOf(extent);
    wind.margin = [HAIR_MARGIN / domain.width, HAIR_MARGIN / domain.height];
    wind.setWind({
      cols: field.cols, rows: field.rows, vx: field.vx, vy: field.vy,
      scale: [domain.width / CELL_CSS / field.cols, domain.height / CELL_CSS / field.rows],
      offset: [1 / field.cols, 1 / field.rows],
    });
  };
  const simDt = 1 / SIM_HZ;
  let lastT: number | null = null;
  let simT = 0; // art time of the current particle state
  let simAcc = 0; // art time since the current state (interpolation factor × simDt)
  let stampAcc = 0;
  let fadeAcc = 0; // 8-bit trails fade at the simulation rate
  let drawn = false;
  let host = ctx.host;
  let extendTimer: ReturnType<typeof setTimeout> | null = null;
  field.update(0);
  upload();

  const extend = () => {
    extendTimer = null;
    if (lost || !outgrows(host, extent)) return;
    const started = performance.now();
    const old = { width: canvas.width, height: canvas.height };
    const next = capToBuffer(sceneExtent(host, extent), ppc);
    if (sameSize(next, extent)) return;
    const oldDomain = domainOf(extent);
    // Node values depend only on scene position: the larger field repeats the old one where they overlap.
    const nextField = createDriftField(ctx.seed, next.width, next.height, look.field, HAIR_MARGIN);
    nextField.reset(simT, look.drift);
    nextField.update(simT);
    setCanvasSize(canvas, next, ppc);
    extent = next;
    field = nextField;
    upload();
    wind.grow(old.width, old.height, [oldDomain.width / domainOf(next).width, oldDomain.height / domainOf(next).height]);
    ctx.stats.extends++;
    ctx.stats.resizeMaxMs = Math.max(ctx.stats.resizeMaxMs, performance.now() - started);
  };

  return {
    style: "hair",
    el,
    frame(t) {
      if (lost) return;
      const dt = lastT === null ? 0 : Math.min(0.25, Math.max(0, t - lastT));
      lastT = t;
      if (dt <= 0 && drawn) return; // art time stood still (settled): nothing changes
      // Heavy work at the simulation rate: field and particle steps.
      simAcc += dt;
      let stepped = false;
      for (let i = 0; i < 4 && simAcc >= simDt; i++) {
        simAcc -= simDt;
        simT += simDt;
        field.update(simT);
        upload();
        const domain = domainOf(extent);
        wind.speed = [(look.speed * simDt) / domain.width, (look.speed * simDt) / domain.height];
        wind.simulate(simT);
        stepped = true;
      }
      if (simAcc >= simDt) simAcc = 0; // fell far behind: drop the backlog instead of catching up
      // Every frame: fade by this frame's time and stamp at interpolated positions.
      let fade = 1;
      if (wind.byteTrails) {
        fadeAcc += dt;
        if (stepped) { fade = Math.pow(0.02, fadeAcc / Math.max(0.1, look.trail)); fadeAcc = 0; }
      } else {
        fade = Math.pow(0.02, dt / Math.max(0.1, look.trail));
      }
      stampAcc += dt;
      const stamps = Math.min(8, Math.floor(stampAcc / STAMP_SECONDS));
      stampAcc -= stamps * STAMP_SECONDS;
      if (stamps === 0 && fade === 1 && drawn) return;
      if (!drawn && stamps === 0) { wind.presentLatest(); drawn = true; return; } // first frame: the background
      const alphaTo = simAcc / simDt;
      const alphaFrom = stepped ? 0 : Math.max(0, alphaTo - dt / simDt);
      wind.appear = smoothstep(simT / APPEAR_S);
      // The time drawn: between the previous and the current state, like the positions.
      wind.frame(fade, stamps, alphaFrom, alphaTo, simT - simDt * (1 - alphaFrom), simT - simDt * (1 - alphaTo));
      drawn = true;
    },
    still() {
      // Paused: the trails hold as they are; no catch-up step on resume.
      lastT = null;
    },
    ready: () => drawn,
    finished: () => false,
    grown: () => simT >= look.trail, // one trail's length: strands everywhere, at full strength
    resize(next) {
      host = next;
      if (extendTimer !== null) clearTimeout(extendTimer);
      extendTimer = outgrows(host, extent) ? setTimeout(extend, EXTEND_DEBOUNCE_MS) : null;
    },
    setTheme(theme) {
      if (lost) return false;
      look = hairLook(theme, count);
      // The trails on screen take the new colours too, so the art never empties for a new theme.
      wind.recolor(look.colors.map(rgb01));
      applyLook(look);
      wind.presentLatest();
      return true;
    },
    dispose() {
      disposed = true;
      if (extendTimer !== null) clearTimeout(extendTimer);
      wind.dispose();
      loseContext(gl);
      el.remove();
    },
    info: () => ({ style: "hair", renderer: "webgl", lost, extent: `${extent.width}x${extent.height}`, buffer: `${canvas.width}x${canvas.height}`, particles: wind.numParticles, trails: wind.byteTrails ? "8-bit" : "half-float" }),
  };
}

// ---- Dense-flow still ------------------------------------------------------------------------

/** A host larger than the still's scene asks for a larger still once resizing has paused this long. */
const STILL_REPLACE_DEBOUNCE_MS = 500;
/** Build time per frame while nothing else needs the frame (the still is not on screen yet). */
const BUILD_SLICE_MS = 8;
/** The M0 dense-flow (idle) picture: the lab's defaults. */
const DENSE_OPTIONS = { attractors: 0, quietAreas: 0, render: "lines" as const };
const DENSE_INK = 0.85;

/**
 * The dense-flow still at full device resolution: from the cache when there, otherwise built
 * off-screen in slices. Never drawn in: the stage fades the finished picture in once.
 */
export function createDenseLayer(ctx: LayerContext): Layer | null {
  const created = performance.now();
  const ppc = ctx.devicePixelRatio;
  const extent = capToBuffer(sceneExtent(ctx.host, ctx.screen), ppc);
  const el = layerElement();
  const canvas = sizedCanvas(extent, ppc);
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) return null;
  el.appendChild(canvas);
  const theme = ctx.theme;
  g.fillStyle = theme.background;
  g.fillRect(0, 0, canvas.width, canvas.height);
  const key = stillKey({ style: "dense", theme: theme.id, width: extent.width, height: extent.height, pixelsPerCss: ppc, seed: ctx.seed });
  let state: "lookup" | "build" | "ready" = "lookup";
  let disposed = false;
  let saved = false;
  let engine: ReturnType<typeof createDenseFlowEngine> | null = null;
  let replaceTimer: ReturnType<typeof setTimeout> | null = null;

  const finish = (source: LayerStats["stillSource"]) => {
    state = "ready";
    ctx.stats.stillSource = source;
    ctx.stats.stillReadyMs = Math.round(performance.now() - created);
    saved = source !== "built";
  };

  void loadStill(key).then(async (hit) => {
    if (disposed || state !== "lookup") return;
    const image = hit ? await decodeStill(hit.blob) : null;
    if (disposed || state !== "lookup") return;
    if (!hit || !image) { state = "build"; return; }
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    (image as { close?: () => void }).close?.();
    finish(hit.from);
    ctx.onReady();
  });

  /** One bounded slice of building; true once the picture is on the (hidden) canvas. */
  const slice = (budgetMs: number): boolean => {
    if (state === "ready") return true;
    if (state === "lookup") return false;
    if (!engine) {
      engine = createDenseFlowEngine(DENSE_OPTIONS);
      engine.init({ cssWidth: extent.width, cssHeight: extent.height, pixelsPerCss: ppc }, ctx.seed, themePalette(theme, createRichPalette("dark", DENSE_INK)), { strokeWidth: 1, useAccent: false });
    }
    const started = performance.now();
    let done = false;
    // Small steps until the budget is spent: each prepareStill() call is one bounded engine slice.
    while (!done && performance.now() - started < budgetMs) done = engine.prepareStill!();
    ctx.stats.stillSliceMaxMs = Math.max(ctx.stats.stillSliceMaxMs, performance.now() - started);
    if (!done) return false;
    engine.still(g, 0); // the finished picture, in one blit
    engine.dispose();
    engine = null;
    finish("built");
    return true;
  };

  return {
    style: "dense",
    el,
    frame: () => { slice(BUILD_SLICE_MS); },
    still: () => { /* the picture is on the canvas once ready; nothing to redraw */ },
    ready: () => state === "ready",
    finished: () => state === "ready",
    grown: () => state === "ready",
    prepareStill: () => slice(BUILD_SLICE_MS),
    stillReady: () => state === "ready",
    resize(host) {
      if (replaceTimer !== null) clearTimeout(replaceTimer);
      replaceTimer = outgrows(host, extent) ? setTimeout(() => { replaceTimer = null; ctx.requestReplace(); }, STILL_REPLACE_DEBOUNCE_MS) : null;
    },
    setTheme: () => false, // the inks are baked into the picture: a new still, crossfaded in
    shown() {
      // Cache a built picture after it is fully shown, so encoding never delays its fade.
      if (saved || state !== "ready" || disposed) return;
      saved = true;
      const started = performance.now();
      canvas.toBlob((blob) => {
        ctx.stats.stillEncodeMs = Math.round(performance.now() - started);
        if (blob && !disposed) void saveStill(key, blob);
      }, "image/png");
    },
    dispose() {
      disposed = true;
      if (replaceTimer !== null) clearTimeout(replaceTimer);
      engine?.dispose();
      el.remove();
    },
    info: () => ({ style: "dense", renderer: "canvas", extent: `${extent.width}x${extent.height}`, buffer: `${canvas.width}x${canvas.height}`, state, key }),
  };
}
