/**
 * Flow curves (lab experiment): a still image built with the method in Tyler Hobbs,
 * "Flow Fields" (tylerxhobbs.com/words/flow-fields):
 *
 * 1. A grid of angles at about 0.5% of the image width, with integer spacing, extending 50%
 *    past every edge so curves can leave the image and turn back in.
 * 2. Angles from smooth noise (several octaves, mapped from [0, 1] to [0, 2π]), with a
 *    distortion on top: angles rounded to multiples of π/10 ("sculpted, rocky forms"), or a
 *    smooth domain warp of the noise coordinates.
 * 3. Curves stepped through the grid: from a start point, look up the cell the point is in
 *    (truncation), take one step of about 0.1–0.5% of the width in that direction, repeat.
 *    Lengths vary per curve, short to medium more often than long.
 * 4. Start points from a regular grid, uniform random, or circle packing.
 * 5. Collision checking: at each step, if any existing curve is too close, the curve stops,
 *    so lines never overlap. Line thickness varies per curve, and the check accounts for it.
 *
 * The essay gives no rule for thickness, the collision distance or the circle-packing
 * algorithm; those choices are this engine's. Curves shorter than a few steps are discarded
 * (they would read as specks).
 *
 * The image is built in bounded slices offscreen and shown once, finished: no draw-in
 * animation. After that the engine draws nothing. Theme-aware: the palette's stroke on its
 * background, or (Motion v1 themes) one ink per curve from the theme's ramp and spot colours.
 * Seedable: the same seed and size give the same image regardless of how the work is sliced.
 */

import { createNoise3, type Noise3 } from "../core/noise";
import type { AmbientPalette } from "../core/palette";
import { createRng, deriveSeed } from "../core/rng";
import type { AmbientEngine, EngineSize, EngineStyle } from "./types";

export type StartMode = "pack" | "grid" | "random";
export type Distortion = "quantize" | "warp" | "none";

export interface FlowCurvesOptions {
  /** Grid spacing as a fraction of the image width (rounded to whole CSS px). Essay: ~0.5%. */
  gridFraction?: number;
  /** Grid extension past each edge, as a fraction of width/height. Essay example: 50%. */
  margin?: number;
  /** Noise coordinate step per grid column/row. Essay: ~0.005. */
  noiseStep?: number;
  /** Noise octaves and amplitude falloff (Processing's noiseDetail defaults: 4, 0.5). */
  octaves?: number;
  falloff?: number;
  distortion?: Distortion;
  /** Quantization step for the "quantize" distortion. Essay: π/10. */
  quantizeStep?: number;
  /** Domain-warp strength in grid cells for the "warp" distortion. */
  warpCells?: number;
  starts?: StartMode;
  /** Step length as a fraction of width. Essay: 0.1–0.5%. */
  stepFraction?: number;
  /** Curve length range as fractions of width; short to medium more often. */
  minLength?: number;
  maxLength?: number;
  /** Line width range in CSS px; thin lines more often. */
  minWidthCss?: number;
  maxWidthCss?: number;
  /** Clear gap between neighbouring curves as a fraction of width. */
  gapFraction?: number;
  /** Start-point spacing (grid, random density, circle radii) as fractions of width. */
  startSpacing?: number;
  packMinRadius?: number;
  packMaxRadius?: number;
  /** Curves with fewer steps are discarded. */
  minSteps?: number;
  /** Work units per update and points stroked per update. */
  workPerUpdate?: number;
  strokePointsPerUpdate?: number;
  /**
   * Inks with relative weights, one picked per curve (Motion v1 themes: ramp samples and spot
   * colours). Default: the palette's stroke only.
   */
  inks?: { colors: string[]; weights: number[] };
}

type Phase = "field" | "starts" | "trace" | "present" | "hold";
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = { canvas: HTMLCanvasElement | OffscreenCanvas; ctx: Ctx2D };

/** Map a noise sum in about [-1, 1] to an angle in [0, 2π] (the essay maps [0, 1] linearly). */
export function noiseToAngle(n: number): number {
  const v = Math.min(1, Math.max(0, (n + 1) / 2));
  return v * Math.PI * 2;
}

/** The essay's non-continuous distortion: round the angle to a multiple of `step`. */
export function quantizeAngle(angle: number, step: number): number {
  return Math.round(angle / step) * step;
}

/** Grid geometry for a size: whole-pixel spacing, extending `margin` past every edge. */
export function flowGrid(width: number, height: number, gridFraction: number, margin: number) {
  const resolution = Math.max(1, Math.round(width * gridFraction));
  const left = Math.floor(-width * margin);
  const top = Math.floor(-height * margin);
  const right = Math.ceil(width * (1 + margin));
  const bottom = Math.ceil(height * (1 + margin));
  return { resolution, left, top, right, bottom, cols: Math.ceil((right - left) / resolution), rows: Math.ceil((bottom - top) / resolution) };
}

const FIELD_WORK = 1; // per noise evaluation
const PACK_WORK = 2; // per packing attempt
const STEP_WORK = 1; // per curve step (plus neighbours visited / 8)
/** Warm-up ramp: a phase's first slice gets this much work, doubling each update up to the full budget. */
const RAMP_START = 12;
const ramp = (n: number, full: number) => Math.min(full, RAMP_START * 2 ** Math.min(20, n - 1));

export function createFlowCurvesEngine(options: FlowCurvesOptions = {}): AmbientEngine {
  const gridFraction = options.gridFraction ?? 0.005;
  const margin = options.margin ?? 0.5;
  const noiseStep = options.noiseStep ?? 0.005;
  const octaves = Math.max(1, Math.min(6, Math.round(options.octaves ?? 4)));
  const falloff = options.falloff ?? 0.5;
  const distortion = options.distortion ?? "quantize";
  const quantizeStep = options.quantizeStep ?? Math.PI / 10;
  const warpCells = options.warpCells ?? 40;
  const startMode = options.starts ?? "pack";
  const stepFraction = options.stepFraction ?? 0.002;
  const minLength = options.minLength ?? 0.03;
  const maxLength = options.maxLength ?? 0.6;
  const minWidthCss = options.minWidthCss ?? 0.8; // thinner lines broke into dashes at shallow angles
  const maxWidthCss = options.maxWidthCss ?? 3.5;
  const gapFraction = options.gapFraction ?? 0.0014;
  const startSpacing = options.startSpacing ?? 0.012;
  const packMin = options.packMinRadius ?? 0.003;
  const packMax = options.packMaxRadius ?? 0.02;
  const minSteps = options.minSteps ?? 6;
  const workPerUpdate = options.workPerUpdate ?? 2600;
  const strokePointsPerUpdate = options.strokePointsPerUpdate ?? 2500;
  const inks = options.inks && options.inks.colors.length > 0 ? options.inks : null;
  const inkTotal = inks ? inks.weights.reduce((a, b) => a + b, 0) || 1 : 1;
  /** The ink for the n-th stroked curve: a hash of its index, so slicing cannot change it. */
  const inkFor = (n: number): string => {
    if (!inks || !palette) return palette?.stroke ?? "#000";
    let h = Math.imul(n + 0x9e3779b9, 0x85ebca6b) ^ inkSalt;
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    let x = (((h ^ (h >>> 16)) >>> 0) / 4294967296) * inkTotal;
    for (let i = 0; i < inks.colors.length; i++) { x -= inks.weights[i] ?? 0; if (x < 0) return inks.colors[i]; }
    return inks.colors[inks.colors.length - 1];
  };
  let inkSalt = 0;
  let curvesStroked = 0;

  let width = 0;
  let height = 0;
  let ppc = 1;
  let palette: AmbientPalette | null = null;
  let noise: Noise3 = () => 0;
  let warpX: Noise3 = () => 0;
  let warpY: Noise3 = () => 0;
  let rng: () => number = Math.random;

  // ---- Grid of angles ----
  let grid = flowGrid(1, 1, gridFraction, margin);
  let angles = new Float32Array(0);
  let fieldRow = 0;

  // ---- Start points ----
  let startX: number[] = [];
  let startY: number[] = [];
  let startCursor = 0;
  let startsReady = false;
  // Circle packing state.
  let packAttempts = 0;
  let packLimit = 0;
  let circleX: number[] = [];
  let circleY: number[] = [];
  let circleR: number[] = [];
  let circleHead = new Int32Array(0);
  let circleNext: number[] = [];
  let pCols = 0;
  let pRows = 0;
  let pCell = 1;

  // ---- Collision hash over the whole grid area (curves may leave the image) ----
  let hCell = 1;
  let hCols = 0;
  let hRows = 0;
  let head = new Int32Array(0);
  let next = new Int32Array(0);
  let px = new Float32Array(0);
  let py = new Float32Array(0);
  let phw = new Float32Array(0); // half width of the point's curve
  let pid = new Int32Array(0);
  let pidx = new Int32Array(0);
  let count = 0;
  let step = 1;
  let gap = 1;
  let maxHalfWidth = 1;

  // ---- Active curve ----
  let curveId = 0;
  let active = false;
  let cx = 0;
  let cy = 0;
  let cSteps = 0;
  let cMaxSteps = 0;
  let cHalfWidth = 0;
  let cInserted = 0;
  const lineX: number[] = [];
  const lineY: number[] = [];

  // ---- Output ----
  let phase: Phase = "field";
  let surface: Surface | null = null;
  let surfaceCleared = false;
  const queue: number[] = []; // flat: widthCss, n, x0, y0, ...
  let queueHead = 0;
  let curves = 0;
  let points = 0;
  let discarded = 0;
  let visible: CanvasRenderingContext2D | null = null;
  let shown = false;
  let updates = 0;
  // Warm-up ramp per phase: each phase's first slices get small budgets, so code that has not
  // been optimized yet (cold JIT) never runs a full slice.
  let phaseUpdates = 0;
  let strokeUpdates = 0;
  let rampPhase: Phase = "field";
  let lastWork = 0;
  let lastAction = "";
  let lastStroked = 0;

  function makeSurface(): Surface | null {
    const w = Math.max(1, Math.round(width * ppc));
    const h = Math.max(1, Math.round(height * ppc));
    const doc = typeof document !== "undefined" ? document : undefined;
    if (doc) {
      const canvas = doc.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { alpha: false });
      return ctx ? { canvas, ctx } : null;
    }
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d", { alpha: false });
      return ctx ? { canvas, ctx } : null;
    }
    return null;
  }

  // ---- Field ----------------------------------------------------------------

  function fieldAngle(col: number, row: number): number {
    let nx = col * noiseStep;
    let ny = row * noiseStep;
    let evals = 0;
    if (distortion === "warp") {
      nx += warpX(col * noiseStep * 2, row * noiseStep * 2, 0.5) * warpCells * noiseStep;
      ny += warpY(col * noiseStep * 2, row * noiseStep * 2, 0.5) * warpCells * noiseStep;
      evals += 2;
    }
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += noise(nx * f, ny * f, o * 3.7) * amp;
      norm += amp;
      amp *= falloff;
      f *= 2;
    }
    fieldEvals = evals + octaves;
    const angle = noiseToAngle(sum / norm);
    return distortion === "quantize" ? quantizeAngle(angle, quantizeStep) : angle;
  }
  let fieldEvals = 0;

  function angleAt(x: number, y: number): number | null {
    const col = Math.floor((x - grid.left) / grid.resolution);
    const row = Math.floor((y - grid.top) / grid.resolution);
    if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return null;
    return angles[row * grid.cols + col];
  }

  // ---- Start points ---------------------------------------------------------------

  function prepareStarts() {
    const spacing = width * startSpacing;
    startX = [];
    startY = [];
    if (startMode === "grid") {
      for (let y = spacing / 2; y < height; y += spacing) for (let x = spacing / 2; x < width; x += spacing) { startX.push(x); startY.push(y); }
      shuffleStarts();
      startsReady = true;
    } else if (startMode === "random") {
      const n = Math.round((width * height) / (spacing * spacing));
      for (let i = 0; i < n; i++) { startX.push(rng() * width); startY.push(rng() * height); }
      startsReady = true;
    } else {
      const rMax = width * packMax;
      pCell = rMax * 2;
      pCols = Math.max(1, Math.ceil(width / pCell));
      pRows = Math.max(1, Math.ceil(height / pCell));
      circleHead = new Int32Array(pCols * pRows).fill(-1);
      circleX = []; circleY = []; circleR = []; circleNext = [];
      packAttempts = 0;
      const meanR = width * (packMin + packMax) / 2;
      packLimit = Math.round(((width * height) / (meanR * meanR)) * 6);
    }
  }

  function shuffleStarts() {
    for (let i = startX.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [startX[i], startX[j]] = [startX[j], startX[i]];
      [startY[i], startY[j]] = [startY[j], startY[i]];
    }
  }

  /** One circle-packing attempt: a random circle that overlaps no accepted circle. */
  function packAttempt(): number {
    packAttempts++;
    const u = rng();
    const r = width * (packMin + (packMax - packMin) * u * u);
    const x = rng() * width;
    const y = rng() * height;
    const gx = Math.min(pCols - 1, Math.floor(x / pCell));
    const gy = Math.min(pRows - 1, Math.floor(y / pCell));
    let visited = 0;
    for (let yy = Math.max(0, gy - 1); yy <= Math.min(pRows - 1, gy + 1); yy++) {
      for (let xx = Math.max(0, gx - 1); xx <= Math.min(pCols - 1, gx + 1); xx++) {
        for (let c = circleHead[yy * pCols + xx]; c !== -1; c = circleNext[c]) {
          visited++;
          const d = r + circleR[c];
          const dx = circleX[c] - x;
          const dy = circleY[c] - y;
          if (dx * dx + dy * dy < d * d) return PACK_WORK + visited / 8;
        }
      }
    }
    const c = circleX.length;
    circleX.push(x); circleY.push(y); circleR.push(r);
    circleNext.push(circleHead[gy * pCols + gx]);
    circleHead[gy * pCols + gx] = c;
    startX.push(x); startY.push(y);
    return PACK_WORK + visited / 8;
  }

  // ---- Collision ------------------------------------------------------------------

  const hashOf = (x: number, y: number) =>
    Math.min(hRows - 1, Math.max(0, Math.floor((y - grid.top) / hCell))) * hCols + Math.min(hCols - 1, Math.max(0, Math.floor((x - grid.left) / hCell)));

  function grow() {
    const cap = px.length * 2;
    const g = <T extends Float32Array | Int32Array>(a: T, make: (n: number) => T) => { const b = make(cap); b.set(a); return b; };
    next = g(next, (n) => new Int32Array(n));
    px = g(px, (n) => new Float32Array(n));
    py = g(py, (n) => new Float32Array(n));
    phw = g(phw, (n) => new Float32Array(n));
    pid = g(pid, (n) => new Int32Array(n));
    pidx = g(pidx, (n) => new Int32Array(n));
  }

  function insert(x: number, y: number) {
    if (count >= px.length) grow();
    const p = count++;
    const cell = hashOf(x, y);
    px[p] = x; py[p] = y; phw[p] = cHalfWidth; pid[p] = curveId; pidx[p] = cInserted++;
    next[p] = head[cell];
    head[cell] = p;
  }

  /** Remove the active curve's points (the most recent ones, heads of their cells). */
  function removeActive() {
    for (let k = 0; k < cInserted; k++) {
      const p = --count;
      head[hashOf(px[p], py[p])] = next[p];
    }
    cInserted = 0;
  }

  let visitedLast = 0;
  /** Whether a point of width `hw` at (x, y) comes too close to any existing curve. */
  function collides(x: number, y: number, hw: number, ownSkip: number): boolean {
    const reach = hw + maxHalfWidth + gap;
    const gx0 = Math.max(0, Math.floor((x - reach - grid.left) / hCell));
    const gx1 = Math.min(hCols - 1, Math.floor((x + reach - grid.left) / hCell));
    const gy0 = Math.max(0, Math.floor((y - reach - grid.top) / hCell));
    const gy1 = Math.min(hRows - 1, Math.floor((y + reach - grid.top) / hCell));
    let visited = 0;
    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        for (let p = head[gy * hCols + gx]; p !== -1; p = next[p]) {
          visited++;
          // A curve's own recent points are always within reach; older ones still count.
          if (pid[p] === curveId && cInserted - pidx[p] <= ownSkip) continue;
          const d = hw + phw[p] + gap;
          const dx = px[p] - x;
          const dy = py[p] - y;
          if (dx * dx + dy * dy < d * d) { visitedLast = visited; return true; }
        }
      }
    }
    visitedLast = visited;
    return false;
  }

  // ---- Curves -----------------------------------------------------------------------

  function beginCurve(x: number, y: number): boolean {
    const u = rng();
    const length = width * (minLength + (maxLength - minLength) * u * u);
    const w = rng();
    const widthCss = minWidthCss + (maxWidthCss - minWidthCss) * w * w;
    curveId++;
    cHalfWidth = widthCss / 2;
    cInserted = 0;
    if (collides(x, y, cHalfWidth, 0)) return false;
    active = true;
    cx = x; cy = y;
    cSteps = 0;
    cMaxSteps = Math.max(minSteps, Math.round(length / step));
    lineX.length = lineY.length = 0;
    lineX.push(x); lineY.push(y);
    insert(x, y);
    return true;
  }

  /** One step of the active curve; false when it stops. */
  function stepCurve(): boolean {
    if (cSteps >= cMaxSteps) return false;
    const a = angleAt(cx, cy);
    if (a === null) return false;
    const nx = cx + step * Math.cos(a);
    const ny = cy + step * Math.sin(a);
    const ownSkip = Math.ceil((2 * cHalfWidth + gap) / step) + 2;
    if (collides(nx, ny, cHalfWidth, ownSkip)) return false;
    cx = nx; cy = ny;
    cSteps++;
    lineX.push(nx); lineY.push(ny);
    insert(nx, ny);
    return true;
  }

  function endCurve() {
    active = false;
    if (cSteps < minSteps) { removeActive(); discarded++; return; }
    curves++;
    points += lineX.length;
    queue.push(cHalfWidth * 2, lineX.length);
    for (let i = 0; i < lineX.length; i++) queue.push(lineX[i], lineY[i]);
  }

  // ---- Slices -----------------------------------------------------------------------

  // One function per phase: small compile units, so the first slice of a phase stays short.
  function advance(budget: number): number {
    if (phase === "field") return advanceField(budget);
    if (phase === "starts") return advanceStarts(budget);
    if (phase === "trace") return advanceTrace(budget);
    return 0;
  }

  function advanceField(budget: number): number {
    let work = 0;
    while (phase === "field" && work < budget) {
      for (let col = 0; col < grid.cols; col++) {
        angles[fieldRow * grid.cols + col] = fieldAngle(col, fieldRow);
        work += fieldEvals * FIELD_WORK;
      }
      fieldRow++;
      if (fieldRow >= grid.rows) { phase = "starts"; return work; } // start points are prepared in a slice of their own
    }
    return work;
  }

  function advanceStarts(budget: number): number {
    let work = 0;
    if (startX.length === 0 && !startsReady && packLimit === 0) {
      prepareStarts(); // in a slice of its own
      return 200;
    }
    while (phase === "starts" && work < budget) {
      if (startsReady) { phase = "trace"; break; }
      work += packAttempt();
      if (packAttempts >= packLimit) startsReady = true;
    }
    return work;
  }

  function advanceTrace(budget: number): number {
    let work = 0;
    while (phase === "trace" && work < budget) {
      if (active) {
        const ok = stepCurve();
        work += STEP_WORK + visitedLast / 8;
        if (!ok) { endCurve(); work += 4; }
        continue;
      }
      if (startCursor >= startX.length) break;
      beginCurve(startX[startCursor], startY[startCursor]);
      startCursor++;
      work += STEP_WORK + visitedLast / 8;
    }
    return work;
  }

  /** Stroke queued curves onto the offscreen surface; returns points stroked. */
  function drain(budget: number): number {
    if (!surface || !palette) return 0;
    const ctx = surface.ctx;
    if (!surfaceCleared) {
      ctx.fillStyle = palette.background;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      surfaceCleared = true;
      return 0; // the clear is this update's drawing
    }
    let n = 0;
    ctx.strokeStyle = palette.stroke;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    while (queueHead < queue.length && n < budget) {
      const w = queue[queueHead];
      const k = queue[queueHead + 1];
      ctx.lineWidth = w * ppc;
      if (inks) ctx.strokeStyle = inkFor(curvesStroked);
      curvesStroked++;
      ctx.beginPath();
      ctx.moveTo(queue[queueHead + 2] * ppc, queue[queueHead + 3] * ppc);
      for (let i = 1; i < k; i++) ctx.lineTo(queue[queueHead + 2 + i * 2] * ppc, queue[queueHead + 3 + i * 2] * ppc);
      ctx.stroke();
      queueHead += 2 + k * 2;
      n += k;
    }
    if (queueHead >= queue.length) { queue.length = 0; queueHead = 0; }
    return n;
  }

  /** One bounded slice of building; true when the image is finished. */
  function slice(): boolean {
    if (phase === "present" || phase === "hold") return true;
    if (!surface) { surface = makeSurface(); return false; } // surface creation is a slice of its own
    updates++;
    if (phase !== rampPhase) { rampPhase = phase; phaseUpdates = 0; }
    const budget = ramp(++phaseUpdates, workPerUpdate);
    // Building and stroking alternate between updates, so neither adds to the other.
    if (queue.length - queueHead > strokePointsPerUpdate * 2 || (phase === "trace" && startCursor >= startX.length && !active)) {
      strokeUpdates++;
      lastStroked = drain(ramp(strokeUpdates, strokePointsPerUpdate));
      lastAction = surfaceCleared && lastStroked === 0 ? "clear" : "stroke";
      lastWork = 0;
      if (phase === "trace" && startCursor >= startX.length && !active && queueHead === 0 && queue.length === 0 && surfaceCleared) phase = "present";
      return phase === "present";
    }
    lastWork = advance(budget);
    lastAction = phase;
    return false;
  }

  function present(ctx: CanvasRenderingContext2D) {
    if (!palette) return;
    if (surface) ctx.drawImage(surface.canvas as CanvasImageSource, 0, 0);
    shown = true;
    phase = "hold";
  }

  function clear(ctx: CanvasRenderingContext2D) {
    if (!palette) return;
    ctx.fillStyle = palette.background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  const engine: AmbientEngine = {
    name: "flow-curves",
    init(size: EngineSize, seed: number, nextPalette: AmbientPalette, _style: EngineStyle) {
      width = size.cssWidth;
      height = size.cssHeight;
      ppc = size.pixelsPerCss;
      palette = nextPalette;
      noise = createNoise3(deriveSeed(seed, 31));
      warpX = createNoise3(deriveSeed(seed, 32));
      warpY = createNoise3(deriveSeed(seed, 33));
      rng = createRng(deriveSeed(seed, 34));
      inkSalt = deriveSeed(seed, 35) | 0;
      curvesStroked = 0;
      grid = flowGrid(width, height, gridFraction, margin);
      angles = new Float32Array(grid.cols * grid.rows);
      fieldRow = 0;
      step = Math.max(0.5, width * stepFraction);
      gap = width * gapFraction;
      maxHalfWidth = maxWidthCss / 2;
      hCell = Math.max(1, 2 * maxHalfWidth + gap);
      hCols = Math.ceil((grid.right - grid.left) / hCell);
      hRows = Math.ceil((grid.bottom - grid.top) / hCell);
      head = new Int32Array(hCols * hRows).fill(-1);
      // Room for the expected points up front: growing mid-build copies every array in one update.
      const cap = 1 << 17;
      next = new Int32Array(cap); px = new Float32Array(cap); py = new Float32Array(cap);
      phw = new Float32Array(cap); pid = new Int32Array(cap); pidx = new Int32Array(cap);
      count = 0;
      curveId = 0;
      active = false;
      startX = []; startY = []; startCursor = 0; startsReady = false;
      queue.length = 0; queueHead = 0;
      curves = points = discarded = 0;
      surface = null;
      surfaceCleared = false;
      visible = null;
      shown = false;
      updates = phaseUpdates = strokeUpdates = 0;
      rampPhase = "field";
      packLimit = 0;
      phase = "field";
    },
    update() {
      slice();
    },
    draw(ctx) {
      if (!palette) return;
      if (ctx !== visible) {
        visible = ctx;
        if (phase === "hold") present(ctx);
        else clear(ctx); // until finished, only the background
        return;
      }
      if (phase === "present") present(ctx);
    },
    still(ctx) {
      visible = ctx;
      if (phase === "hold" || phase === "present") present(ctx);
      else clear(ctx);
    },
    prepareStill() {
      return slice();
    },
    stillReady() {
      return phase === "present" || phase === "hold";
    },
    finished() {
      return phase === "hold" && shown;
    },
    dispose() {
      surface = null;
      visible = null;
      palette = null;
      queue.length = 0;
      angles = new Float32Array(0);
      head = new Int32Array(0);
    },
    describe() {
      return {
        phase,
        grid: { ...grid },
        starts: startX.length,
        startMode,
        distortion,
        curves,
        discarded,
        points,
        lastWork,
        lastAction,
        lastStroked,
        queued: (queue.length - queueHead) / 2,
        fieldProgress: grid.rows ? fieldRow / grid.rows : 0,
        shown,
      };
    },
  };
  return engine;
}
