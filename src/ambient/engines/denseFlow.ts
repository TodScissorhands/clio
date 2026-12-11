import { createNoise3, type Noise3 } from "../core/noise";
import type { AmbientPalette } from "../core/palette";
import { createRng, deriveSeed } from "../core/rng";
import type { AmbientEngine, EngineSize, EngineStyle } from "./types";

/**
 * Dense flow (idle surfaces only): many long, evenly spaced streamlines through a smooth
 * curl-noise flow, with spacing and line weight driven by a low-frequency density field
 * so the image has light and shadow.
 *
 * Cost model, all bounded per update:
 *  - Tracing is resumable: at most `workPerUpdate` units (one integration step, or one
 *    field node ×3) per update, and a single long line may span several updates.
 *  - Finished lines are queued as stroke runs; at most `strokePointsPerUpdate` points are
 *    stroked per update.
 *  - Generation 0 grows visibly; then the image holds still (no drawing). The next
 *    generation is built and stroked offscreen in the same slices, then crossfaded in
 *    with one blit per frame.
 *  - Reduced motion: `prepareStill()` builds generation 0 offscreen in the same slices
 *    (driven by the scheduler), and `still()` shows it at once. `still()` never blocks.
 * The engine never schedules anything itself.
 */

export interface DenseFlowOptions {
  /** Streamline separation in CSS px in the darkest and lightest areas. */
  minSeparation?: number;
  maxSeparation?: number;
  /** Lines never approach closer than this (CSS px), whatever the density. */
  minClearance?: number;
  /** Integration step in CSS px. */
  stepCss?: number;
  /** Maximum steps per direction. */
  maxSteps?: number;
  /** Lines shorter than this (CSS px) are discarded. */
  minLengthCss?: number;
  /** Flow feature size and density feature size in CSS px. */
  featureCss?: number;
  densityFeatureCss?: number;
  /** Line width in CSS px in the lightest and darkest areas; capped by local spacing. */
  minWidth?: number;
  maxWidth?: number;
  /** Maximum line width as a fraction of the local separation (keeps dense areas from merging). */
  maxWidthToSeparation?: number;
  /** Work units per update (≈ one integration step; a field node counts 1.5). */
  workPerUpdate?: number;
  /** Points stroked per update. */
  strokePointsPerUpdate?: number;
  /** Seconds of field time to hold a finished image before evolving. */
  holdSeconds?: number;
  /** Crossfade duration in field seconds. */
  fadeSeconds?: number;
  /** Field evolution (noise z) per generation. */
  evolve?: number;
  /**
   * Attractors (0–3), seeded: vortices added to the stream function (alternating, so
   * neighbours counter-rotate, each with a calm eye), some also pulling in or pushing out
   * (a radial component, so the flow spirals).
   */
  attractors?: number;
  /** Quiet areas (0–2), seeded: line spacing widens far beyond `maxSeparation` and lines thin, fading to near-empty space. */
  quietAreas?: number;
  /** Spacing multiplier at the centre of a fully quiet area (1 = no widening). */
  quietSpread?: number;
  /**
   * "lines": streamlines. "ascii": the same field as a stable glyph grid: direction glyphs
   * (- \\ | /) where the flow is strong, the density ramp " .:-=+*#%@" elsewhere, and a sparse
   * dot texture where density is low. "ascii-contour": as "ascii", with the stream function's
   * level sets (the streamlines) traced in full ink over fainter direction glyphs.
   */
  render?: "lines" | "ascii" | "ascii-contour";
  /** ASCII cell size in CSS px and glyphs drawn per update. */
  glyphCellCss?: { width: number; height: number };
  glyphsPerUpdate?: number;
}

/** Glyph ramp, light to dark ink. */
export const GLYPH_RAMP = " .:-=+*#%@";

/** Seeded placement of attractors and quiet areas, in CSS px. Pure, for the engine and tests. */
export interface FieldFeatures {
  attractors: { x: number; y: number; sigma: number; rotation: number; radial: number }[];
  /** Vortex eyes thin the density only; quiet areas also widen the spacing. */
  quiet: { x: number; y: number; sigma: number; depth: number; spread: boolean }[];
}

export function placeFieldFeatures(seed: number, width: number, height: number, attractors: number, quietAreas: number): FieldFeatures {
  const rng = createRng(deriveSeed(seed, 900));
  const short = Math.min(width, height);
  const out: FieldFeatures = { attractors: [], quiet: [] };
  const n = Math.max(0, Math.min(3, Math.floor(attractors)));
  for (let i = 0; i < n; i++) {
    const x = width * (0.15 + 0.7 * rng());
    const y = height * (0.18 + 0.64 * rng());
    const sigma = short * (0.12 + 0.1 * rng());
    // Alternate the sense of rotation so neighbouring vortices counter-rotate.
    const rotation = (i % 2 === 0 ? 1 : -1) * (0.9 + 0.6 * rng());
    const kind = rng();
    const radial = kind < 0.35 ? 0.7 : kind < 0.6 ? -0.7 : 0; // attract, repel, or pure vortex
    out.attractors.push({ x, y, sigma, rotation, radial });
    // Every vortex has a calm eye.
    out.quiet.push({ x, y, sigma: sigma * 0.45, depth: 0.6, spread: false });
  }
  const q = Math.max(0, Math.min(2, Math.floor(quietAreas)));
  for (let i = 0; i < q; i++) {
    out.quiet.push({ x: width * (0.1 + 0.8 * rng()), y: height * (0.1 + 0.8 * rng()), sigma: short * (0.1 + 0.08 * rng()), depth: 0.85, spread: true });
  }
  return out;
}

/** Atlas glyphs: the density ramp, then the direction glyphs. */
export const GLYPH_ATLAS = GLYPH_RAMP + "|/\\";
const DIRECTION_GLYPHS = [3, 12, 10, 11]; // - \ | / for flow at 0°, 45°, 90°, 135° (screen y down)
/** Queued glyph values at or above this use the faint ink row. */
export const FAINT = 32;

export interface GlyphCell {
  /** 0–1 line density. */
  density: number;
  /** Flow strength relative to the field's mean. */
  strength: number;
  /** Flow angle in radians (screen coordinates). */
  angle: number;
  /** 0 = normal, 1 = fully quiet. */
  calm: number;
  /** Stable 0–1 hash of the cell, for the sparse texture. */
  hash: number;
  /** Contour mode: the cell lies on a stream-function level set (null = not in contour mode). */
  onContour: boolean | null;
}

/** Atlas index for a cell, plus FAINT for the faint ink row; 0 is blank. */
export function chooseGlyph(c: GlyphCell): number {
  const d = Math.min(1, Math.max(0, c.density));
  const sparse = () => (c.hash < (0.1 + 0.5 * d) * (1 - 0.8 * c.calm) ? 1 + FAINT : 0);
  const direction = () => {
    let a = c.angle % Math.PI;
    if (a < 0) a += Math.PI;
    return DIRECTION_GLYPHS[Math.round(a / (Math.PI / 4)) % 4];
  };
  if (c.onContour !== null) {
    if (d < 0.12) return sparse();
    if (c.onContour) return direction();
    return c.strength > 0.3 && c.hash < 0.35 + 0.5 * d ? direction() + FAINT : sparse();
  }
  if (d < 0.18) return sparse();
  if (c.strength > 0.3) return direction() + (d < 0.5 ? FAINT : 0);
  const ramp = 1 + Math.min(GLYPH_RAMP.length - 2, Math.floor(d * (GLYPH_RAMP.length - 1)));
  return ramp + (d < 0.5 ? FAINT : 0);
}

type Phase = "build-visible" | "hold" | "build-next" | "fade";
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = { canvas: HTMLCanvasElement | OffscreenCanvas; ctx: Ctx2D };

const FIELD_CELL_CSS = 6;
const WIDTH_BUCKETS = 12;
const RUN_POINTS = 8;
const NODE_WORK = 1.5;
/** Work per ASCII cell (several bilinear samples and the choice). */
const GLYPH_WORK = 1;
/** Stream-function level sets per unit potential in contour mode. */
const CONTOUR_LEVELS = 6;

interface Build {
  z: number;
  fieldRow: number;
  /** ASCII mode: next glyph row to compute. */
  glyphRow: number;
  done: boolean;
  head: Int32Array;
  next: Int32Array;
  px: Float32Array;
  py: Float32Array;
  pid: Int32Array;
  pidx: Int32Array;
  count: number;
  lineId: number;
  queue: number[];
  queueHead: number;
  candidates: Float32Array;
  candidateCursor: number;
  lines: number;
  points: number;
  // Active (resumable) line.
  active: boolean;
  sx: number;
  sy: number;
  dir: -1 | 1;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  steps: number;
  inserted: number;
  backX: number[];
  backY: number[];
  foreX: number[];
  foreY: number[];
}

/** FIFO of stroke runs: flat [bucket, count, x0, y0, ...], consumed from `head`. */
interface RunQueue {
  data: number[];
  head: number;
}

export function createDenseFlowEngine(options: DenseFlowOptions = {}): AmbientEngine {
  const minSep = options.minSeparation ?? 3.5;
  const maxSep = options.maxSeparation ?? 14;
  const minClearance = options.minClearance ?? 2;
  const h = options.stepCss ?? 1.25;
  const maxSteps = options.maxSteps ?? 480;
  const minPoints = Math.ceil((options.minLengthCss ?? 36) / h);
  const featureCss = options.featureCss ?? 520;
  const densityFeatureCss = options.densityFeatureCss ?? 420;
  const minWidth = options.minWidth ?? 0.45;
  const maxWidth = options.maxWidth ?? 1.5;
  const maxWidthToSep = options.maxWidthToSeparation ?? 0.4;
  const workPerUpdate = options.workPerUpdate ?? 900;
  const strokePointsPerUpdate = options.strokePointsPerUpdate ?? 900;
  const holdSeconds = options.holdSeconds ?? 14;
  const fadeSeconds = options.fadeSeconds ?? 4;
  const evolve = options.evolve ?? 0.12;
  const attractorCount = options.attractors ?? 0;
  const quietCount = options.quietAreas ?? 0;
  const quietSpread = Math.max(1, options.quietSpread ?? 8);
  const render = options.render ?? "lines";
  const glyphCell = options.glyphCellCss ?? { width: 7, height: 12 };
  const glyphsPerUpdate = options.glyphsPerUpdate ?? 700;
  let features: FieldFeatures = { attractors: [], quiet: [] };
  let quietActive = false;
  let nodeWork = NODE_WORK;
  // ASCII grid in device pixels (whole pixels, so glyphs never resample).
  let cellW = 1;
  let cellH = 1;
  let gCols = 0;
  let gRows = 0;
  let atlas: Surface | null = null;
  const hashCell = maxSep / 2;
  const widthFloor = minWidth * 0.35;

  let width = 0;
  let height = 0;
  let ppc = 1;
  let seed = 0;
  let palette: AmbientPalette | null = null;
  let flowNoise: Noise3 = () => 0;
  let densityNoise: Noise3 = () => 0;

  let fCols = 0;
  let fRows = 0;
  let vx = new Float32Array(0);
  let vy = new Float32Array(0);
  let dens = new Float32Array(0);
  /** 0 = normal, 1 = fully quiet (spacing widened by `quietSpread`). */
  let calm = new Float32Array(0);
  /** Flow strength (curl magnitude) per field node, and its running sum for the mean. */
  let speed = new Float32Array(0);
  let speedSum = 0;
  let potential = new Float32Array(0);

  let hCols = 0;
  let hRows = 0;
  let build: Build | null = null;
  let generation = 0;
  let phase: Phase = "build-visible";
  let phaseStart = 0;
  let fadeWeight = 0;
  let clock = 0;

  const visibleRuns: RunQueue = { data: [], head: 0 };
  const incomingRuns: RunQueue = { data: [], head: 0 };
  let visible: CanvasRenderingContext2D | null = null;
  let current: Surface | null = null; // last completed image
  let incoming: Surface | null = null; // generation being built offscreen
  let needsFullDraw = true;
  let pendingFadeBlit = false;
  let pendingCopyToCurrent = false;
  let preparingStill = false; // generation 0 is being completed offscreen for a reduced-motion still
  let lastWork = 0;
  let lastStroked = 0;
  // Warm-up ramp: an engine's first field and tracing updates get smaller budgets, so
  // not-yet-optimized (cold JIT) code never runs a full slice.
  const RAMP_UNIT = 120;
  let fieldUpdates = 0;
  let traceUpdates = 0;
  function budgetFor(b: Build): number {
    const n = b.fieldRow < fRows ? fieldUpdates++ : traceUpdates++;
    return Math.min(workPerUpdate, RAMP_UNIT * (n + 1));
  }
  // Generation-0 completion is staged across updates: 0 = not started, 1 = surface created, 2 = copied.
  let completionStage = 0;
  // Hold-phase preparation of the offscreen surface, one chore per update: 0 = none, 1 = created, 2 = cleared.
  let incomingStage = 0;
  // Reduced-motion preparation start, staged: 0 = not started, 1 = surface created, 2 = copied.
  let prepStage = 0;

  function makeSurface(): Surface | null {
    const w = Math.max(1, Math.round(width * ppc));
    const hgt = Math.max(1, Math.round(height * ppc));
    const doc = (visible?.canvas as HTMLCanvasElement | undefined)?.ownerDocument ?? (typeof document !== "undefined" ? document : undefined);
    if (doc) {
      const canvas = doc.createElement("canvas");
      canvas.width = w;
      canvas.height = hgt;
      const ctx = canvas.getContext("2d", { alpha: false });
      return ctx ? { canvas, ctx } : null;
    }
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, hgt);
      const ctx = canvas.getContext("2d", { alpha: false });
      return ctx ? { canvas, ctx } : null;
    }
    return null;
  }

  function clearTo(ctx: Ctx2D) {
    ctx.fillStyle = palette!.background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  // ---- Field ---------------------------------------------------------------

  function fieldRowCompute(row: number, z: number) {
    const y = row * FIELD_CELL_CSS;
    for (let col = 0; col < fCols; col++) {
      const x = col * FIELD_CELL_CSS;
      const fx = x / featureCss;
      const fy = y / featureCss;
      let psi = flowNoise(fx, fy, z) + 0.45 * flowNoise(fx * 2.1 + 17, fy * 2.1 + 5, z * 1.3);
      for (const a of features.attractors) {
        const dx = x - a.x, dy = y - a.y;
        psi += a.rotation * Math.exp(-(dx * dx + dy * dy) / (2 * a.sigma * a.sigma));
      }
      potential[row * fCols + col] = psi;
      const d = 0.5 + 0.5 * (densityNoise(x / densityFeatureCss, y / densityFeatureCss, z * 0.7) * 1.4 + 0.35 * densityNoise(x / 140 + 9, y / 140 + 3, z));
      let quiet = 1;
      let open = 1;
      for (const q of features.quiet) {
        const dx = x - q.x, dy = y - q.y;
        const g = Math.exp(-(dx * dx + dy * dy) / (2 * q.sigma * q.sigma));
        quiet *= 1 - q.depth * g;
        if (q.spread) open *= 1 - g;
      }
      calm[row * fCols + col] = 1 - open;
      const s = Math.min(1, Math.max(0, d * quiet));
      dens[row * fCols + col] = s * s * (3 - 2 * s);
    }
  }

  /** Curl of the potential for one row: divergence-free unit flow. Needs potential rows row-1..row+1. */
  function curlRow(row: number) {
    for (let col = 0; col < fCols; col++) {
      const i = row * fCols + col;
      let ax = potential[Math.min(fRows - 1, row + 1) * fCols + col] - potential[Math.max(0, row - 1) * fCols + col];
      let ay = -(potential[row * fCols + Math.min(fCols - 1, col + 1)] - potential[row * fCols + Math.max(0, col - 1)]);
      if (features.attractors.length) {
        // Attraction/repulsion: a radial component proportional to the local flow, peaking at
        // one sigma and vanishing at the centre, so lines spiral in or out.
        const flow = Math.hypot(ax, ay);
        const x = col * FIELD_CELL_CSS, y = row * FIELD_CELL_CSS;
        for (const a of features.attractors) {
          if (a.radial === 0) continue;
          const dx = a.x - x, dy = a.y - y;
          const r = Math.hypot(dx, dy);
          if (r < 1e-3) continue;
          const w = a.radial * (r / a.sigma) * Math.exp(0.5 - (r * r) / (2 * a.sigma * a.sigma)) * flow;
          ax += (w * dx) / r;
          ay += (w * dy) / r;
        }
      }
      const len = Math.hypot(ax, ay);
      speed[i] = len;
      speedSum += len;
      vx[i] = len > 1e-6 ? ax / len : 0;
      vy[i] = len > 1e-6 ? ay / len : 0;
    }
  }

  let sampleX = 0;
  let sampleY = 0;
  function flowAt(x: number, y: number): boolean {
    const fx = Math.min(fCols - 1.001, Math.max(0, x / FIELD_CELL_CSS));
    const fy = Math.min(fRows - 1.001, Math.max(0, y / FIELD_CELL_CSS));
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const u = fx - ix;
    const v = fy - iy;
    const i = iy * fCols + ix;
    const j = i + fCols;
    const ax = (vx[i] * (1 - u) + vx[i + 1] * u) * (1 - v) + (vx[j] * (1 - u) + vx[j + 1] * u) * v;
    const ay = (vy[i] * (1 - u) + vy[i + 1] * u) * (1 - v) + (vy[j] * (1 - u) + vy[j + 1] * u) * v;
    const len = Math.hypot(ax, ay);
    if (len < 0.2) return false;
    sampleX = ax / len;
    sampleY = ay / len;
    return true;
  }

  function densityAt(x: number, y: number): number {
    const fx = Math.min(fCols - 1.001, Math.max(0, x / FIELD_CELL_CSS));
    const fy = Math.min(fRows - 1.001, Math.max(0, y / FIELD_CELL_CSS));
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const u = fx - ix;
    const v = fy - iy;
    const i = iy * fCols + ix;
    const j = i + fCols;
    return (dens[i] * (1 - u) + dens[i + 1] * u) * (1 - v) + (dens[j] * (1 - u) + dens[j + 1] * u) * v;
  }

  function calmAt(x: number, y: number): number {
    const fx = Math.min(fCols - 1.001, Math.max(0, x / FIELD_CELL_CSS));
    const fy = Math.min(fRows - 1.001, Math.max(0, y / FIELD_CELL_CSS));
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const u = fx - ix;
    const v = fy - iy;
    const i = iy * fCols + ix;
    const j = i + fCols;
    return (calm[i] * (1 - u) + calm[i + 1] * u) * (1 - v) + (calm[j] * (1 - u) + calm[j + 1] * u) * v;
  }

  /** Local spacing: density sets it between min and max; quiet areas widen it well beyond max. */
  function separationAt(x: number, y: number): number {
    const base = maxSep + (minSep - maxSep) * densityAt(x, y);
    if (!quietActive) return base;
    const c = calmAt(x, y);
    return base * (1 + (quietSpread - 1) * c);
  }
  const clearanceAt = (x: number, y: number) => Math.max(minClearance, separationAt(x, y) * 0.5);

  // ---- Spatial hash -----------------------------------------------------------

  function newBuild(g: number): Build {
    const capacity = Math.ceil((width * height) / (minSep * h)) + 4096;
    const rng = createRng(deriveSeed(seed, 100 + g));
    // Jittered candidate grid, written straight into a typed array and shuffled in place
    // (no temporary arrays: this runs inside a single update).
    const gridCols = Math.max(0, Math.ceil((width - maxSep / 2) / maxSep));
    const gridRows = Math.max(0, Math.ceil((height - maxSep / 2) / maxSep));
    const list = new Float32Array(gridCols * gridRows * 2);
    let n = 0;
    for (let row = 0; row < gridRows; row++) {
      const y = maxSep / 2 + row * maxSep;
      for (let col = 0; col < gridCols; col++) {
        const x = maxSep / 2 + col * maxSep;
        list[n++] = x + (rng() - 0.5) * maxSep;
        list[n++] = y + (rng() - 0.5) * maxSep;
      }
    }
    for (let i = n / 2 - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tx = list[i * 2];
      const ty = list[i * 2 + 1];
      list[i * 2] = list[j * 2];
      list[i * 2 + 1] = list[j * 2 + 1];
      list[j * 2] = tx;
      list[j * 2 + 1] = ty;
    }
    // Reuse the previous generation's arrays (multi-MB) instead of allocating new ones.
    const prev = build && build.px.length >= capacity && build.head.length === hCols * hRows ? build : null;
    const head = prev ? prev.head : new Int32Array(hCols * hRows);
    head.fill(-1);
    return {
      z: g * evolve, fieldRow: 0, glyphRow: 0, done: false, head,
      next: prev ? prev.next : new Int32Array(capacity), px: prev ? prev.px : new Float32Array(capacity), py: prev ? prev.py : new Float32Array(capacity),
      pid: prev ? prev.pid : new Int32Array(capacity), pidx: prev ? prev.pidx : new Int32Array(capacity), count: 0, lineId: 0,
      queue: [], queueHead: 0, candidates: list, candidateCursor: 0, lines: 0, points: 0,
      active: false, sx: 0, sy: 0, dir: -1, x: 0, y: 0, prevX: 0, prevY: 0, steps: 0, inserted: 0,
      backX: [], backY: [], foreX: [], foreY: [],
    };
  }

  function grow(b: Build) {
    const capacity = b.px.length * 2;
    const resize = <T extends Float32Array | Int32Array>(a: T, make: (n: number) => T): T => { const n = make(capacity); n.set(a); return n; };
    b.next = resize(b.next, (n) => new Int32Array(n));
    b.px = resize(b.px, (n) => new Float32Array(n));
    b.py = resize(b.py, (n) => new Float32Array(n));
    b.pid = resize(b.pid, (n) => new Int32Array(n));
    b.pidx = resize(b.pidx, (n) => new Int32Array(n));
  }

  const hashOf = (x: number, y: number) =>
    Math.min(hRows - 1, Math.max(0, Math.floor(y / hashCell))) * hCols + Math.min(hCols - 1, Math.max(0, Math.floor(x / hashCell)));

  function insert(b: Build, x: number, y: number, id: number, idx: number) {
    if (b.count >= b.px.length) grow(b);
    const p = b.count++;
    const cell = hashOf(x, y);
    b.px[p] = x;
    b.py[p] = y;
    b.pid[p] = id;
    b.pidx[p] = idx;
    b.next[p] = b.head[cell];
    b.head[cell] = p;
  }

  /** Remove the most recent `n` points. Only one line is traced at a time, so they are the heads of their cells. */
  function removeLast(b: Build, n: number) {
    for (let k = 0; k < n; k++) {
      const p = --b.count;
      b.head[hashOf(b.px[p], b.py[p])] = b.next[p];
    }
  }

  function near(b: Build, x: number, y: number, r: number, id: number, idx: number, selfSkip: number): boolean {
    const r2 = r * r;
    const cx = Math.floor(x / hashCell);
    const cy = Math.floor(y / hashCell);
    const reach = Math.ceil(r / hashCell);
    for (let gy = Math.max(0, cy - reach); gy <= Math.min(hRows - 1, cy + reach); gy++) {
      for (let gx = Math.max(0, cx - reach); gx <= Math.min(hCols - 1, cx + reach); gx++) {
        for (let p = b.head[gy * hCols + gx]; p !== -1; p = b.next[p]) {
          if (b.pid[p] === id && Math.abs(b.pidx[p] - idx) < selfSkip) continue;
          const dx = b.px[p] - x;
          const dy = b.py[p] - y;
          if (dx * dx + dy * dy < r2) return true;
        }
      }
    }
    return false;
  }

  // ---- Resumable streamline tracing ---------------------------------------------

  /** Advance the active line by one step; returns false when this direction ends. */
  function traceStep(b: Build): boolean {
    if (b.steps >= maxSteps) return false;
    if (!flowAt(b.x, b.y)) return false;
    const kx = sampleX * b.dir;
    const ky = sampleY * b.dir;
    if (!flowAt(b.x + kx * h * 0.5, b.y + ky * h * 0.5)) return false;
    const dx = sampleX * b.dir;
    const dy = sampleY * b.dir;
    if (b.steps > 0 && dx * b.prevX + dy * b.prevY < 0.2) return false;
    const nx = b.x + dx * h;
    const ny = b.y + dy * h;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) return false;
    const sep = separationAt(nx, ny);
    const idx = b.dir * (b.steps + 1);
    if (near(b, nx, ny, clearanceAt(nx, ny), b.lineId, idx, Math.ceil((sep * 3) / h))) return false;
    insert(b, nx, ny, b.lineId, idx);
    b.inserted++;
    if (b.dir < 0) { b.backX.push(nx); b.backY.push(ny); } else { b.foreX.push(nx); b.foreY.push(ny); }
    b.x = nx;
    b.y = ny;
    b.prevX = dx;
    b.prevY = dy;
    b.steps++;
    return true;
  }

  const lineX: number[] = [];
  const lineY: number[] = [];

  function finishLine(b: Build, out: RunQueue) {
    b.active = false;
    const total = b.inserted;
    if (total < minPoints) {
      removeLast(b, total);
      return;
    }
    lineX.length = lineY.length = 0;
    for (let i = b.backX.length - 1; i >= 0; i--) { lineX.push(b.backX[i]); lineY.push(b.backY[i]); }
    lineX.push(b.sx); lineY.push(b.sy);
    for (let i = 0; i < b.foreX.length; i++) { lineX.push(b.foreX[i]); lineY.push(b.foreY[i]); }
    b.lines++;
    b.points += total;
    const stride = Math.max(2, Math.round(separationAt(b.sx, b.sy) / h));
    for (let i = 0; i < lineX.length; i += stride) {
      const i2 = Math.min(lineX.length - 1, i + 1);
      const i1 = i2 === i ? i - 1 : i;
      const tx = lineX[i2] - lineX[i1];
      const ty = lineY[i2] - lineY[i1];
      const tl = Math.hypot(tx, ty) || 1;
      const s = separationAt(lineX[i], lineY[i]);
      b.queue.push(lineX[i] - (ty / tl) * s, lineY[i] + (tx / tl) * s, lineX[i] + (ty / tl) * s, lineY[i] - (tx / tl) * s);
    }
    queueLine(lineX, lineY, out);
  }

  /** Begin a line at (x, y) if the spot is free; returns whether a line became active. */
  function startLine(b: Build, x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    if (near(b, x, y, Math.max(minClearance, separationAt(x, y) * 0.9), -1, 0, 0)) return false;
    b.lineId++;
    b.active = true;
    b.sx = b.x = x;
    b.sy = b.y = y;
    b.dir = -1;
    b.steps = 0;
    b.prevX = b.prevY = 0;
    b.inserted = 1;
    b.backX.length = b.backY.length = b.foreX.length = b.foreY.length = 0;
    insert(b, x, y, b.lineId, 0);
    return true;
  }

  /** Advance the build by about `budget` work units; returns work spent. */
  function advance(b: Build, budget: number, out: RunQueue): number {
    let work = 0;
    // Field rows, with the curl lagging one row behind (it needs the next potential row).
    if (b.fieldRow === 0) speedSum = 0;
    while (b.fieldRow < fRows && work < budget) {
      fieldRowCompute(b.fieldRow, b.z);
      if (b.fieldRow > 0) curlRow(b.fieldRow - 1);
      b.fieldRow++;
      if (b.fieldRow === fRows) curlRow(fRows - 1);
      work += fCols * nodeWork;
    }
    if (render !== "lines") {
      while (b.fieldRow === fRows && !b.done && work < budget) {
        queueGlyphRow(b.glyphRow++, out);
        work += gCols * GLYPH_WORK;
        if (b.glyphRow >= gRows) b.done = true;
      }
      return work;
    }
    while (b.fieldRow === fRows && !b.done && work < budget) {
      if (b.active) {
        work++;
        if (traceStep(b)) continue;
        if (b.dir < 0) {
          b.dir = 1;
          b.x = b.sx;
          b.y = b.sy;
          b.steps = 0;
          b.prevX = b.prevY = 0;
        } else {
          finishLine(b, out);
          work += 4;
        }
        continue;
      }
      work++;
      if (b.queueHead < b.queue.length) {
        const x = b.queue[b.queueHead++];
        const y = b.queue[b.queueHead++];
        startLine(b, x, y);
        if (b.queueHead > 65536) { b.queue = b.queue.slice(b.queueHead); b.queueHead = 0; }
      } else if (b.candidateCursor < b.candidates.length) {
        const x = b.candidates[b.candidateCursor++];
        const y = b.candidates[b.candidateCursor++];
        startLine(b, x, y);
      } else {
        b.done = true;
      }
    }
    return work;
  }

  // ---- ASCII glyph grid ---------------------------------------------------------

  function potentialAt(x: number, y: number): number {
    const fx = Math.min(fCols - 1.001, Math.max(0, x / FIELD_CELL_CSS));
    const fy = Math.min(fRows - 1.001, Math.max(0, y / FIELD_CELL_CSS));
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const u = fx - ix;
    const v = fy - iy;
    const i = iy * fCols + ix;
    const j = i + fCols;
    return (potential[i] * (1 - u) + potential[i + 1] * u) * (1 - v) + (potential[j] * (1 - u) + potential[j + 1] * u) * v;
  }

  function bilinear(a: Float32Array, x: number, y: number): number {
    const fx = Math.min(fCols - 1.001, Math.max(0, x / FIELD_CELL_CSS));
    const fy = Math.min(fRows - 1.001, Math.max(0, y / FIELD_CELL_CSS));
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const u = fx - ix;
    const v = fy - iy;
    const i = iy * fCols + ix;
    const j = i + fCols;
    return (a[i] * (1 - u) + a[i + 1] * u) * (1 - v) + (a[j] * (1 - u) + a[j + 1] * u) * v;
  }

  const cellHash = (col: number, row: number) => {
    let x = Math.imul(col + 1, 0x27d4eb2d) ^ Math.imul(row + 1, 0x165667b1) ^ Math.imul(seed + 1, 0x9e3779b1);
    x = Math.imul(x ^ (x >>> 15), 0x85ebca6b);
    x ^= x >>> 13;
    return (x >>> 0) / 4294967296;
  };

  /** One glyph row as a run: [row, count, value...] (value = atlas index, + FAINT for faint ink). */
  function queueGlyphRow(row: number, out: RunQueue) {
    out.data.push(row, gCols);
    const meanSpeed = speedSum / Math.max(1, fCols * fRows) || 1;
    const contour = render === "ascii-contour";
    const y = ((row + 0.5) * cellH) / ppc;
    const dy = cellH / ppc;
    for (let col = 0; col < gCols; col++) {
      const x = ((col + 0.5) * cellW) / ppc;
      let onContour: boolean | null = null;
      if (contour) {
        // A cell is on a level set when the level index changes towards its right or lower neighbour.
        const level = Math.floor(potentialAt(x, y) * CONTOUR_LEVELS);
        onContour = level !== Math.floor(potentialAt(x + cellW / ppc, y) * CONTOUR_LEVELS) || level !== Math.floor(potentialAt(x, y + dy) * CONTOUR_LEVELS);
      }
      const ax = bilinear(vx, x, y);
      const ay = bilinear(vy, x, y);
      out.data.push(chooseGlyph({
        density: densityAt(x, y), strength: bilinear(speed, x, y) / meanSpeed, angle: Math.atan2(ay, ax),
        calm: quietActive ? calmAt(x, y) : 0, hash: cellHash(col, row), onContour,
      }));
    }
  }

  /** Draw up to `budget` glyph cells from the queue (whole rows); returns cells drawn. */
  function drainGlyphs(q: RunQueue, ctx: Ctx2D | null, budget: number): number {
    let cells = 0;
    while (!queueEmpty(q) && cells < budget) {
      const row = q.data[q.head];
      const count = q.data[q.head + 1];
      if (ctx && atlas) {
        const y = row * cellH;
        for (let col = 0; col < count; col++) {
          const value = q.data[q.head + 2 + col];
          const index = value % FAINT;
          if (index > 0) ctx.drawImage(atlas.canvas as CanvasImageSource, index * cellW, value >= FAINT ? cellH : 0, cellW, cellH, col * cellW, y, cellW, cellH);
        }
      }
      q.head += 2 + count;
      cells += count;
    }
    if (q.head > 1 << 16 && queueEmpty(q)) { q.data.length = 0; q.head = 0; }
    return cells;
  }

  /** Glyph atlas on transparency, one cell per glyph: full ink on the first row, faint ink on the second. */
  function buildAtlas() {
    atlas = null;
    if (render === "lines" || !palette) return;
    const doc = typeof document !== "undefined" ? document : undefined;
    let surface: Surface | null = null;
    const w = cellW * GLYPH_ATLAS.length;
    const ah = cellH * 2;
    if (doc) {
      const canvas = doc.createElement("canvas");
      canvas.width = w;
      canvas.height = ah;
      const ctx = canvas.getContext("2d");
      surface = ctx ? { canvas, ctx } : null;
    } else if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, ah);
      const ctx = canvas.getContext("2d");
      surface = ctx ? { canvas, ctx } : null;
    }
    if (!surface) return;
    const ctx = surface.ctx;
    ctx.clearRect(0, 0, w, ah);
    ctx.fillStyle = palette.stroke;
    ctx.font = `${Math.round(cellH * 0.8)}px ui-monospace, "DejaVu Sans Mono", monospace`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 1; i < GLYPH_ATLAS.length; i++) {
      ctx.globalAlpha = 1;
      ctx.fillText(GLYPH_ATLAS[i], i * cellW + cellW / 2, cellH / 2);
      ctx.globalAlpha = 0.45;
      ctx.fillText(GLYPH_ATLAS[i], i * cellW + cellW / 2, cellH + cellH / 2);
    }
    ctx.globalAlpha = 1;
    atlas = surface;
  }

  /** Draw queued work with the active renderer. */
  const drainQueue = (q: RunQueue, ctx: Ctx2D | null, budget: number) =>
    render !== "lines" ? drainGlyphs(q, ctx, glyphsPerUpdate) : drain(q, ctx, budget);

  // ---- Stroke runs --------------------------------------------------------------

  const bucketWidth = (bucket: number) => (widthFloor + ((maxWidth - widthFloor) * bucket) / (WIDTH_BUCKETS - 1)) * ppc;

  /** Split a line into runs bucketed by width (density, capped by spacing, tapered ends). */
  function queueLine(xs: number[], ys: number[], out: RunQueue) {
    const n = xs.length;
    for (let start = 0; start < n - 1; start += RUN_POINTS) {
      const end = Math.min(n - 1, start + RUN_POINTS);
      const mid = (start + end) >> 1;
      const along = Math.min(mid, n - 1 - mid) / Math.max(1, n * 0.15);
      const taper = Math.min(1, 0.35 + 0.65 * along);
      const d = densityAt(xs[mid], ys[mid]);
      const w = Math.min(minWidth + (maxWidth - minWidth) * d, separationAt(xs[mid], ys[mid]) * maxWidthToSep) * taper;
      const bucket = Math.min(WIDTH_BUCKETS - 1, Math.max(0, Math.round(((w - widthFloor) / (maxWidth - widthFloor)) * (WIDTH_BUCKETS - 1))));
      out.data.push(bucket, end - start + 1);
      for (let i = start; i <= end; i++) out.data.push(xs[i], ys[i]);
    }
  }

  const queueEmpty = (q: RunQueue) => q.head >= q.data.length;
  const bucketScratch: number[][] = Array.from({ length: WIDTH_BUCKETS }, () => []);

  /** Stroke up to `budget` points from the queue onto ctx; returns points stroked. */
  function drain(q: RunQueue, ctx: Ctx2D | null, budget: number): number {
    let points = 0;
    while (!queueEmpty(q) && points < budget) {
      const bucket = q.data[q.head];
      const count = q.data[q.head + 1];
      const run = bucketScratch[bucket];
      run.push(count);
      for (let k = 0; k < count * 2; k++) run.push(q.data[q.head + 2 + k]);
      q.head += 2 + count * 2;
      points += count;
    }
    if (q.head > 1 << 16 && queueEmpty(q)) { q.data.length = 0; q.head = 0; }
    else if (q.head > 1 << 18) { q.data = q.data.slice(q.head); q.head = 0; }
    if (ctx && palette) {
      ctx.strokeStyle = palette.stroke;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
    }
    for (let bucket = 0; bucket < WIDTH_BUCKETS; bucket++) {
      const runs = bucketScratch[bucket];
      if (runs.length === 0) continue;
      if (ctx) {
        ctx.lineWidth = bucketWidth(bucket);
        ctx.beginPath();
        for (let i = 0; i < runs.length; ) {
          const count = runs[i++];
          ctx.moveTo(runs[i] * ppc, runs[i + 1] * ppc);
          for (let k = 1; k < count; k++) ctx.lineTo(runs[i + k * 2] * ppc, runs[i + k * 2 + 1] * ppc);
          i += count * 2;
        }
        ctx.stroke();
      }
      runs.length = 0;
    }
    return points;
  }

  // ---- Generations --------------------------------------------------------------

  function startGeneration(g: number) {
    generation = g;
    build = newBuild(g);
  }

  function step(t: number) {
    clock = t;
    if (!build) return;
    lastWork = 0;
    if (phase === "build-visible") {
      if (!build.done) lastWork = advance(build, budgetFor(build), visibleRuns);
      // Strokes happen in draw(); the phase ends once everything is built and drawn.
    } else if (phase === "hold") {
      // One-off surface chores happen in separate updates while holding, never together.
      if (incomingStage === 0) {
        incoming = incoming ?? makeSurface();
        incomingStage = 1;
        return;
      }
      if (t - phaseStart < holdSeconds) return;
      if (!incoming) { phaseStart = t; return; }
      if (incomingStage === 1) {
        clearTo(incoming.ctx);
        incomingStage = 2;
        return;
      }
      startGeneration(generation + 1);
      incomingRuns.data.length = 0;
      incomingRuns.head = 0;
      incomingStage = 0;
      phase = "build-next";
    } else if (phase === "build-next") {
      if (!build.done) lastWork = advance(build, budgetFor(build), incomingRuns);
      lastStroked = drainQueue(incomingRuns, incoming?.ctx ?? null, strokePointsPerUpdate);
      if (build.done && queueEmpty(incomingRuns)) {
        phase = "fade";
        phaseStart = t;
        fadeWeight = 0;
      }
    } else if (phase === "fade") {
      pendingFadeBlit = true;
    }
  }

  /** Finish generation 0 in two updates: create the offscreen surface, then copy into it. */
  function completeGeneration0(ctx: Ctx2D) {
    if (completionStage === 0 && !current) {
      current = makeSurface();
      completionStage = 1;
      return;
    }
    if (current && current.ctx !== ctx) current.ctx.drawImage(ctx.canvas as CanvasImageSource, 0, 0);
    pendingCopyToCurrent = false;
    completionStage = 0;
    phase = "hold";
    phaseStart = clock;
  }

  const engine: AmbientEngine = {
    name: render === "lines" ? "dense-flow" : `dense-flow-${render}`,
    init(size: EngineSize, nextSeed, nextPalette, _style: EngineStyle) {
      width = size.cssWidth;
      height = size.cssHeight;
      ppc = size.pixelsPerCss;
      seed = nextSeed;
      palette = nextPalette;
      flowNoise = createNoise3(deriveSeed(seed, 11));
      densityNoise = createNoise3(deriveSeed(seed, 12));
      fCols = Math.ceil(width / FIELD_CELL_CSS) + 1;
      fRows = Math.ceil(height / FIELD_CELL_CSS) + 1;
      vx = new Float32Array(fCols * fRows);
      vy = new Float32Array(fCols * fRows);
      dens = new Float32Array(fCols * fRows);
      calm = new Float32Array(fCols * fRows);
      speed = new Float32Array(fCols * fRows);
      potential = new Float32Array(fCols * fRows);
      hCols = Math.ceil(width / hashCell);
      hRows = Math.ceil(height / hashCell);
      features = placeFieldFeatures(seed, width, height, attractorCount, quietCount);
      quietActive = features.quiet.some((q) => q.spread);
      // Each feature adds one exp per field node; keep slices honest.
      nodeWork = NODE_WORK + 0.15 * (features.attractors.length * 2 + features.quiet.length);
      cellW = Math.max(1, Math.round(glyphCell.width * ppc));
      cellH = Math.max(1, Math.round(glyphCell.height * ppc));
      gCols = Math.ceil((width * ppc) / cellW);
      gRows = Math.ceil((height * ppc) / cellH);
      buildAtlas();
      visibleRuns.data.length = 0;
      visibleRuns.head = 0;
      incomingRuns.data.length = 0;
      incomingRuns.head = 0;
      current = null;
      incoming = null;
      visible = null;
      needsFullDraw = true;
      preparingStill = false;
      completionStage = incomingStage = prepStage = 0;
      fieldUpdates = traceUpdates = 0;
      phase = "build-visible";
      phaseStart = 0;
      clock = 0;
      startGeneration(0);
    },
    update(t) {
      step(t);
    },
    draw(ctx) {
      if (!palette) return;
      if (ctx !== visible) { visible = ctx; needsFullDraw = true; }
      if (preparingStill && current) {
        // Reduced motion ended mid-preparation: continue on the visible surface from the offscreen progress.
        preparingStill = false;
        needsFullDraw = true;
      }
      if (needsFullDraw) {
        clearTo(ctx);
        if (current) ctx.drawImage(current.canvas as CanvasImageSource, 0, 0);
        needsFullDraw = false;
      }
      if (phase === "build-visible") {
        lastStroked = drainQueue(visibleRuns, ctx, strokePointsPerUpdate);
        if (build?.done && queueEmpty(visibleRuns)) pendingCopyToCurrent = true;
        if (pendingCopyToCurrent) completeGeneration0(ctx);
      }
      if (pendingFadeBlit && incoming) {
        pendingFadeBlit = false;
        // One blit per frame: blending with 1/(remaining) keeps the incoming weight linear in time.
        const target = Math.min(1, (clock - phaseStart) / fadeSeconds);
        const alpha = target >= 1 ? 1 : (target - fadeWeight) / (1 - fadeWeight);
        if (alpha > 0) {
          ctx.globalAlpha = Math.min(1, alpha);
          ctx.drawImage(incoming.canvas as CanvasImageSource, 0, 0);
          ctx.globalAlpha = 1;
        }
        fadeWeight = target;
        if (target >= 1) {
          [current, incoming] = [incoming, current];
          phase = "hold";
          phaseStart = clock;
        }
      }
    },
    still(ctx) {
      // Never blocks: the completed image if there is one, otherwise the bare background.
      visible = ctx;
      if (!palette) return;
      clearTo(ctx);
      if (current && phase !== "build-visible") ctx.drawImage(current.canvas as CanvasImageSource, 0, 0);
      needsFullDraw = false;
    },
    prepareStill() {
      if (!palette || !build) return true;
      if (phase !== "build-visible") {
        if (phase !== "hold") { phase = "hold"; phaseStart = clock; }
        return true;
      }
      if (!preparingStill) {
        // Continue generation 0 offscreen, starting from whatever is already on the visible
        // surface. Surface creation and the first copy happen in separate slices.
        if (prepStage === 0) {
          current = current ?? makeSurface();
          if (!current) return true;
          prepStage = 1;
          return false;
        }
        clearTo(current!.ctx);
        if (visible) current!.ctx.drawImage(visible.canvas as CanvasImageSource, 0, 0);
        prepStage = 0;
        preparingStill = true;
        return false;
      }
      if (!build.done) lastWork = advance(build, budgetFor(build), visibleRuns);
      lastStroked = drainQueue(visibleRuns, current!.ctx, strokePointsPerUpdate);
      if (build.done && queueEmpty(visibleRuns)) {
        preparingStill = false;
        phase = "hold";
        phaseStart = clock;
        return true;
      }
      return false;
    },
    stillReady() {
      return phase !== "build-visible" && current !== null;
    },
    dispose() {
      build = null;
      current = null;
      incoming = null;
      visible = null;
      visibleRuns.data.length = 0;
      incomingRuns.data.length = 0;
      palette = null;
      atlas = null;
    },
    describe() {
      return {
        phase,
        generation,
        lines: build?.lines ?? 0,
        points: build?.points ?? 0,
        lastWork,
        lastStroked,
        queued: (visibleRuns.data.length - visibleRuns.head) + (incomingRuns.data.length - incomingRuns.head),
        fieldProgress: build ? build.fieldRow / fRows : 0,
        done: build?.done ?? false,
        preparingStill,
        render,
        attractors: features.attractors.length,
        quietAreas: features.quiet.length - features.attractors.length,
        glyphRows: build?.glyphRow ?? 0,
      };
    },
  };
  return engine;
}
