/**
 * Moving modes over the finished flow-curves still (lab only). They run inside the stage's
 * existing update loop (the scheduler's onFrame): no loop, timer or rAF of their own, so every
 * pause rule (hidden, unfocused, settled, reduced motion) stops them too.
 *
 * - currents: short glints travel along the still's streamlines. Only the dirty rectangles
 *   around each glint are redrawn, from a cached copy of the still.
 * - ripple: a Hugo Elias two-buffer height field at quarter size, drawn as a soft light/shade
 *   overlay scaled up over the still (no refraction). Idle when calm.
 * - tide: image-based flow visualization (IBFV) at quarter size, advected backwards along the
 *   still's field with a little fresh noise each update, drawn faint under the lines.
 *
 * The still engine stays as it is and exposes neither its curves nor its angle grid, so this
 * module recomputes the same grid from the engine's exported helpers and the same seed (a copy
 * of its private field step; it must follow the engine's defaults). Glints start on ink pixels
 * read back from the finished still, so they ride the curves that were actually drawn.
 *
 * Timing comes from looped noise: a walk around a circle in noise space with a fixed period,
 * so modulation stays bounded and repeats exactly instead of drifting over hours.
 */

import { createNoise3 } from "../core/noise";
import { parseHex, type AmbientPalette } from "../core/palette";
import { createRng, deriveSeed } from "../core/rng";
import { flowGrid, noiseToAngle, quantizeAngle, type Distortion } from "../engines/flowCurves";

export type MotionMode = "none" | "currents" | "ripple" | "tide";

export interface MotionParams {
  mode: MotionMode;
  /** currents */
  glints: number;
  glintLengthCss: number;
  glintSpeedCss: number;
  /** ripple: damping per update */
  damping: number;
  /** tide: draw the lines over the tide (false = the tide alone) */
  tideLines: boolean;
}

export const DEFAULT_MOTION: MotionParams = { mode: "none", glints: 150, glintLengthCss: 48, glintSpeedCss: 18, damping: 0.97, tideLines: true };

// ---- Looped noise -------------------------------------------------------------

/**
 * Bounded, periodic modulation in about [-1, 1]: noise sampled on a circle of `radius`
 * walked once every `periodS` seconds. `lane` separates independent signals.
 */
export function createLoopedNoise(seed: number, periodS: number, radius = 1.5) {
  const noise = createNoise3(deriveSeed(seed, 77));
  return (t: number, lane = 0) => {
    const a = ((t % periodS) / periodS) * Math.PI * 2;
    return noise(radius * Math.cos(a) + lane * 7.31, radius * Math.sin(a) - lane * 3.17, lane * 1.93);
  };
}

// ---- The still's angle grid ---------------------------------------------------------

/** Same parameters as the flow-curves engine's defaults. */
const FIELD = { gridFraction: 0.005, margin: 0.5, noiseStep: 0.005, octaves: 4, falloff: 0.5, quantizeStep: Math.PI / 10, warpCells: 40, stepFraction: 0.002 };

export interface FieldCopy {
  grid: ReturnType<typeof flowGrid>;
  angles: Float32Array;
  rowsDone: number;
  step: number;
  /** Compute up to `rows` grid rows; true when complete. */
  advance(rows: number): boolean;
  angleAt(x: number, y: number): number | null;
}

export function createFieldCopy(seed: number, cssWidth: number, cssHeight: number, distortion: Distortion): FieldCopy {
  const noise = createNoise3(deriveSeed(seed, 31));
  const warpX = createNoise3(deriveSeed(seed, 32));
  const warpY = createNoise3(deriveSeed(seed, 33));
  const grid = flowGrid(cssWidth, cssHeight, FIELD.gridFraction, FIELD.margin);
  const angles = new Float32Array(grid.cols * grid.rows);
  const s = FIELD.noiseStep;
  const angleOf = (col: number, row: number) => {
    let nx = col * s;
    let ny = row * s;
    if (distortion === "warp") {
      nx += warpX(col * s * 2, row * s * 2, 0.5) * FIELD.warpCells * s;
      ny += warpY(col * s * 2, row * s * 2, 0.5) * FIELD.warpCells * s;
    }
    let sum = 0, amp = 1, norm = 0, f = 1;
    for (let o = 0; o < FIELD.octaves; o++) {
      sum += noise(nx * f, ny * f, o * 3.7) * amp;
      norm += amp;
      amp *= FIELD.falloff;
      f *= 2;
    }
    const angle = noiseToAngle(sum / norm);
    return distortion === "quantize" ? quantizeAngle(angle, FIELD.quantizeStep) : angle;
  };
  const copy: FieldCopy = {
    grid,
    angles,
    rowsDone: 0,
    step: Math.max(0.5, cssWidth * FIELD.stepFraction),
    advance(rows) {
      const end = Math.min(grid.rows, copy.rowsDone + rows);
      for (let row = copy.rowsDone; row < end; row++) for (let col = 0; col < grid.cols; col++) angles[row * grid.cols + col] = angleOf(col, row);
      copy.rowsDone = end;
      return end >= grid.rows;
    },
    angleAt(x, y) {
      const col = Math.floor((x - grid.left) / grid.resolution);
      const row = Math.floor((y - grid.top) / grid.resolution);
      if (col < 0 || row < 0 || col >= grid.cols || row >= grid.rows) return null;
      return angles[row * grid.cols + col];
    },
  };
  return copy;
}

// ---- Ripple (Hugo Elias) ------------------------------------------------------------------

/** One Elias step: next = (sum of 4 neighbours) / 2 - next, times damping, in place. Returns max |height|. */
export function rippleStep(current: Float32Array, previous: Float32Array, w: number, h: number, damping: number): number {
  let max = 0;
  for (let y = 1; y < h - 1; y++) {
    let i = y * w + 1;
    for (let x = 1; x < w - 1; x++, i++) {
      const v = ((current[i - 1] + current[i + 1] + current[i - w] + current[i + w]) * 0.5 - previous[i]) * damping;
      previous[i] = v;
      const a = v < 0 ? -v : v;
      if (a > max) max = a;
    }
  }
  return max;
}

/** A smooth drop: a cosine bump of `radius` cells added to the height field. */
export function rippleDrop(field: Float32Array, w: number, h: number, cx: number, cy: number, radius: number, amplitude: number) {
  for (let y = Math.max(1, Math.floor(cy - radius)); y <= Math.min(h - 2, Math.ceil(cy + radius)); y++) {
    for (let x = Math.max(1, Math.floor(cx - radius)); x <= Math.min(w - 2, Math.ceil(cx + radius)); x++) {
      const d = Math.hypot(x - cx, y - cy) / radius;
      if (d < 1) field[y * w + x] += amplitude * 0.5 * (1 + Math.cos(Math.PI * d));
    }
  }
}

// ---- Tide (IBFV) ---------------------------------------------------------------------

/**
 * Backward advection table for a static field: for each cell, the bilinear source (index of
 * the top-left neighbour and the two weights) one `speed` step upstream.
 */
export function ibfvTable(w: number, h: number, angleAtCell: (x: number, y: number) => number | null, speed: number) {
  const table = { src: new Int32Array(w * h), fx: new Float32Array(w * h), fy: new Float32Array(w * h) };
  ibfvTableRows(table, w, h, angleAtCell, speed, 0, h);
  return table;
}

/** Fill rows [y0, y1) of an advection table (so a large table can be built in slices). */
export function ibfvTableRows(table: { src: Int32Array; fx: Float32Array; fy: Float32Array }, w: number, h: number, angleAtCell: (x: number, y: number) => number | null, speed: number, y0: number, y1: number) {
  const { src, fx, fy } = table;
  for (let y = y0; y < y1; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = angleAtCell(x, y);
      let sx = x, sy = y;
      if (a !== null) { sx = x - Math.cos(a) * speed; sy = y - Math.sin(a) * speed; }
      sx = Math.min(w - 1.001, Math.max(0, sx));
      sy = Math.min(h - 1.001, Math.max(0, sy));
      const ix = Math.floor(sx), iy = Math.floor(sy);
      src[i] = iy * w + ix;
      fx[i] = sx - ix;
      fy[i] = sy - iy;
    }
  }
}

/** Tide pixels: intensity (0–1) through a 256-entry RGBA table. */
export function renderTide(values: Float32Array, px: Uint32Array, lut: Uint32Array) {
  for (let i = 0; i < values.length; i++) {
    let k = (values[i] * 255) | 0;
    k = k < 0 ? 0 : k > 255 ? 255 : k;
    px[i] = lut[k];
  }
}

/** Ripple pixels: slope (light from the upper left) through a 256-entry RGBA table. */
export function renderRipple(height: Float32Array, px: Uint32Array, w: number, h: number, lut: Uint32Array) {
  for (let y = 1; y < h - 1; y++) {
    let i = y * w + 1;
    for (let x = 1; x < w - 1; x++, i++) {
      let k = ((height[i - 1] - height[i + 1] + height[i - w] - height[i + w]) * 20 + 128) | 0;
      k = k < 0 ? 0 : k > 255 ? 255 : k;
      px[i] = lut[k];
    }
  }
}

/**
 * One IBFV step: out = advected(previous) * (1 - alpha) + noise * alpha. The noise is looping:
 * each cell's phase walks a 256-entry wave table (`wave[(phase + shift) & 255]`), so no closure
 * sits in the hot loop and the pattern repeats exactly every 256 shifts.
 */
export function ibfvStep(prev: Float32Array, out: Float32Array, w: number, table: ReturnType<typeof ibfvTable>, phases: Uint8Array, wave: Float32Array, shift: number, alpha: number) {
  const { src, fx, fy } = table;
  const keep = 1 - alpha;
  for (let i = 0; i < out.length; i++) {
    const j = src[i], u = fx[i], v = fy[i];
    const top = prev[j] + (prev[j + 1] - prev[j]) * u;
    const bottom = prev[j + w] + (prev[j + w + 1] - prev[j + w]) * u;
    out[i] = (top + (bottom - top) * v) * keep + wave[(phases[i] + shift) & 255] * alpha;
  }
}

// ---- Stage motion controller ---------------------------------------------------------------

export interface MotionSurfaces {
  /** The stage canvas showing the finished still (currents draw here). */
  stage: CanvasRenderingContext2D;
  /** Quarter-size overlay above the still (ripple). */
  over: HTMLCanvasElement;
  /** Quarter-size layer between the still and the ink layer (tide). */
  under: HTMLCanvasElement;
  /** Full-size layer holding only the still's ink, over the tide. */
  ink: HTMLCanvasElement;
}

export interface MotionStats {
  mode: MotionMode;
  phase: "idle" | "prepare" | "run" | "calm";
  updates: number;
  calmUpdates: number;
  drops: number;
  maxHeight: number;
  glintsAlive: number;
  respawns: number;
  dirtyPx: number;
  /** Which preparation chore ran last (lab diagnostics). */
  step: string;
  /** Currents: summed milliseconds in restore / move / draw since creation (lab diagnostics). */
  split: [number, number, number];
}

const QUARTER = 4;

export function createStageMotion(params: MotionParams, surfaces: MotionSurfaces, seed: number, cssWidth: number, cssHeight: number, ppc: number, palette: AmbientPalette, distortion: Distortion) {
  const W = surfaces.stage.canvas.width;
  const H = surfaces.stage.canvas.height;
  const rng = createRng(deriveSeed(seed, 501));
  const looped = createLoopedNoise(seed, 240);
  const bg = parseHex(palette.background);
  const inkRgb = parseHex(palette.stroke);
  const stats: MotionStats = { mode: params.mode, phase: params.mode === "none" ? "idle" : "prepare", updates: 0, calmUpdates: 0, drops: 0, maxHeight: 0, glintsAlive: 0, respawns: 0, dirtyPx: 0, step: "", split: [0, 0, 0] };

  // Preparation, one bounded chore per update: field rows, ink read-back strips, then the mode's own setup.
  const needsField = params.mode === "currents" || params.mode === "tide";
  const needsInk = params.mode === "currents" || params.mode === "tide";
  const field = needsField ? createFieldCopy(seed, cssWidth, cssHeight, distortion) : null;
  let fieldRamp = 1;
  const inkAlpha = needsInk ? new Uint8Array(W * H) : null;
  let inkRow = 0;
  const STRIP = 12;
  let stripRows = 2; // ramps up, so the first (cold) read-back is small
  let cache: HTMLCanvasElement | null = null;
  let inkCtx: CanvasRenderingContext2D | null = null;
  let setupDone = false;
  // Tide's advection table is built in row bands; then the hot loops are warmed on a small grid
  // (so their first real update is not cold), and the first upload gets a slice of its own.
  let tableRow = 0;
  let tableRamp = 2;
  let warmups = 0;
  const WARMUPS = 6;
  let firstPut = false;
  let priming = 0;
  let surfacesMade = false;
  const tideAngle = (x: number, y: number) => field!.angleAt(((x + 0.5) * QUARTER) / ppc, ((y + 0.5) * QUARTER) / ppc);
  const warmW = 48, warmH = 32;
  const warmA = new Float32Array(warmW * warmH), warmB = new Float32Array(warmW * warmH);
  const warmPx = new Uint32Array(warmW * warmH);
  const warmPhases = new Uint8Array(warmW * warmH);
  let warmTable: ReturnType<typeof ibfvTable> | null = null;
  function warm() {
    if (params.mode === "ripple") {
      rippleDrop(warmA, warmW, warmH, 24, 16, 4, 6);
      for (let k = 0; k < 40; k++) { rippleStep(warmA, warmB, warmW, warmH, 0.97); renderRipple(warmA, warmPx, warmW, warmH, rippleLut); }
    } else if (params.mode === "tide") {
      warmTable ??= ibfvTable(warmW, warmH, () => 0.3, 0.7);
      for (let k = 0; k < 40; k++) { ibfvStep(warmA, warmB, warmW, warmTable, warmPhases, WAVE, k * 3, 0.05); renderTide(warmB, warmPx, tideLut!); }
    }
  }

  // ---- currents state ----
  type Glint = { xs: number[]; ys: number[]; len: number; age: number; life: number; speed: number; lane: number; offInk: number; rects: number[] };
  const glints: Glint[] = [];
  // Wider than the lines (0.8–3.5 px): ink over ink does not show, so the glint is a soft halo
  // around the line in the ink colour (a glow in dark, a soft shade in light).
  const glintWidthCss = 5;

  // ---- quarter grids ----
  const qw = Math.ceil(W / QUARTER);
  const qh = Math.ceil(H / QUARTER);
  let qa = new Float32Array(0);
  let qb = new Float32Array(0);
  let image: ImageData | null = null;
  let pixels: Uint32Array | null = null;
  let overCtx: CanvasRenderingContext2D | null = null;
  let underCtx: CanvasRenderingContext2D | null = null;
  let nextDropAt = 0;
  let calm = true;
  let table: ReturnType<typeof ibfvTable> | null = null;
  let phases: Uint8Array | null = null;
  const WAVE = new Float32Array(256).map((_, k) => 0.5 + 0.5 * Math.sin((k / 256) * Math.PI * 2));
  let tick = 0;
  // Pixel lookup tables: tide intensity (0–255) and ripple slope (±127 in 1/40 steps) to RGBA.
  let tideLut: Uint32Array | null = null;
  const rippleLut = new Uint32Array(256);
  for (let k = 0; k < 256; k++) {
    const s = (k - 128) / 40;
    const a = Math.abs(s) < 0.02 ? 0 : Math.min(46, Math.round(Math.abs(s) * 40));
    rippleLut[k] = ((a << 24) | (s > 0 ? 0xffffff : 0)) >>> 0;
  }

  const show = (el: HTMLCanvasElement, on: boolean) => { el.style.display = on ? "block" : "none"; };
  show(surfaces.over, false);
  show(surfaces.under, false);
  show(surfaces.ink, false);

  function prepareSlice(): void {
    if (field && field.rowsDone < field.grid.rows) {
      stats.step = "field";
      field.advance(fieldRamp);
      fieldRamp = Math.min(6, fieldRamp * 2);
      return;
    }
    if (inkAlpha && !surfacesMade) {
      // Layer canvases are allocated in a slice of their own, before any read-back.
      stats.step = "surfaces";
      if (params.mode === "tide") {
        surfaces.ink.width = W;
        surfaces.ink.height = H;
        inkCtx = surfaces.ink.getContext("2d");
      } else {
        cache = document.createElement("canvas");
        cache.width = W;
        cache.height = H;
        cache.getContext("2d");
      }
      surfacesMade = true;
      return;
    }
    if (inkAlpha && inkRow < H) {
      stats.step = "ink";
      // Read the still back in strips: ink coverage from the colour's position between background and ink.
      const h = Math.min(stripRows, H - inkRow);
      stripRows = Math.min(STRIP, stripRows * 2);
      const data = surfaces.stage.getImageData(0, inkRow, W, h);
      const px = data.data;
      const dr = inkRgb[0] - bg[0], dg = inkRgb[1] - bg[1], db = inkRgb[2] - bg[2];
      const norm = dr * dr + dg * dg + db * db || 1;
      for (let k = 0, p = 0; k < W * h; k++, p += 4) {
        const t = ((px[p] - bg[0]) * dr + (px[p + 1] - bg[1]) * dg + (px[p + 2] - bg[2]) * db) / norm;
        const a = t <= 0 ? 0 : t >= 1 ? 255 : Math.round(t * 255);
        inkAlpha[inkRow * W + k] = a;
        px[p] = inkRgb[0]; px[p + 1] = inkRgb[1]; px[p + 2] = inkRgb[2]; px[p + 3] = a;
      }
      if (params.mode === "tide") inkCtx?.putImageData(data, 0, inkRow);
      if (params.mode === "currents") cache!.getContext("2d")!.drawImage(surfaces.stage.canvas, 0, inkRow, W, h, 0, inkRow, W, h);
      inkRow += h;
      return;
    }
    if (!setupDone) {
      stats.step = "setup";
      setup();
      setupDone = true;
      return;
    }
    if (table && tableRow < qh) {
      stats.step = "table";
      const rows = Math.min(qh - tableRow, tableRamp);
      ibfvTableRows(table, qw, qh, tideAngle, 0.7, tableRow, tableRow + rows);
      for (let i = tableRow * qw; i < (tableRow + rows) * qw; i++) { qa[i] = rng(); phases![i] = (rng() * 256) | 0; }
      tableRow += rows;
      tableRamp = Math.min(40, tableRamp * 2);
      return;
    }
    if (warmups < WARMUPS) {
      stats.step = "warm";
      warm();
      warmups++;
      return;
    }
    if (!firstPut && params.mode !== "currents") {
      // The first putImageData allocates the layer's backing store: a slice of its own.
      stats.step = "first-put";
      (overCtx ?? underCtx)?.putImageData(image!, 0, 0);
      firstPut = true;
      return;
    }
    if (priming < 2 && params.mode !== "currents") {
      // Prime on the real grid, split in two: one simulation step, then one render and upload.
      stats.step = "prime";
      if (priming === 0) {
        if (params.mode === "ripple") { rippleStep(qa, qb, qw, qh, params.damping); [qa, qb] = [qb, qa]; }
        else ibfvStep(qa, qb, qw, table!, phases!, WAVE, 0, 0.05);
      } else {
        if (params.mode === "ripple") renderRipple(qa, pixels!, qw, qh, rippleLut);
        else renderTide(qb, pixels!, tideLut!);
        (overCtx ?? underCtx)?.putImageData(image!, 0, 0);
        if (params.mode === "ripple") overCtx?.clearRect(0, 0, qw, qh);
      }
      priming++;
      return;
    }
    stats.step = "";
    stats.phase = "run";
  }

  function setup() {
    if (params.mode === "currents") {
      for (let i = 0; i < params.glints; i++) glints.push(spawn(i, true));
    } else {
      qa = new Float32Array(qw * qh);
      qb = new Float32Array(qw * qh);
      const target = params.mode === "ripple" ? surfaces.over : surfaces.under;
      target.width = qw;
      target.height = qh;
      const ctx = target.getContext("2d");
      image = ctx ? ctx.createImageData(qw, qh) : null;
      pixels = image ? new Uint32Array(image.data.buffer) : null;
      if (params.mode === "ripple") { overCtx = ctx; show(surfaces.over, true); }
      else {
        underCtx = ctx;
        // Tide starts from noise (filled with the table, in row bands) so it shows structure at once.
        phases = new Uint8Array(qw * qh);
        const rgb = (inkRgb[2] << 16) | (inkRgb[1] << 8) | inkRgb[0];
        const maxAlpha = params.tideLines ? 40 : 70;
        tideLut = new Uint32Array(256);
        for (let k = 0; k < 256; k++) {
          const d = k / 255 - 0.5;
          const a = d <= 0 ? 0 : Math.min(maxAlpha, Math.round(d * 2 * maxAlpha * 1.6));
          tideLut[k] = ((a << 24) | rgb) >>> 0;
        }
        table = { src: new Int32Array(qw * qh), fx: new Float32Array(qw * qh), fy: new Float32Array(qw * qh) };
        show(surfaces.under, true);
        show(surfaces.ink, params.tideLines);
        surfaces.stage.canvas.style.visibility = params.tideLines ? "visible" : "hidden";
      }
    }
  }

  // ---- currents ----

  function inkAt(x: number, y: number): number {
    const px = Math.floor(x * ppc), py = Math.floor(y * ppc);
    return px < 0 || py < 0 || px >= W || py >= H ? 0 : inkAlpha![py * W + px];
  }

  function spawn(lane: number, initial: boolean): Glint {
    let x = 0, y = 0;
    for (let tries = 0; tries < 80; tries++) {
      x = rng() * cssWidth;
      y = rng() * cssHeight;
      if (inkAt(x, y) > 200) break;
    }
    const life = 6 + rng() * 10; // seconds
    return { xs: [x], ys: [y], len: params.glintLengthCss * (0.6 + 0.8 * rng()), age: initial ? rng() * life : 0, life, speed: params.glintSpeedCss * (0.5 + rng()), lane, offInk: 0, rects: [] };
  }

  function moveGlint(g: Glint, dt: number, t: number) {
    const mod = 0.75 + 0.35 * looped(t, g.lane % 16);
    let dist = g.speed * mod * dt;
    const step = field!.step;
    while (dist > 1e-6) {
      const s = Math.min(step, dist);
      dist -= s;
      const x = g.xs[g.xs.length - 1], y = g.ys[g.ys.length - 1];
      const a = field!.angleAt(x, y);
      if (a === null) { g.age = g.life; return; }
      const nx = x + Math.cos(a) * s, ny = y + Math.sin(a) * s;
      g.xs.push(nx);
      g.ys.push(ny);
      g.offInk = inkAt(nx, ny) > 60 ? 0 : g.offInk + s;
      if (g.offInk > 6 || nx < 0 || ny < 0 || nx > cssWidth || ny > cssHeight) g.age = Math.max(g.age, g.life - 0.6); // fade out off the line
    }
    // Keep the trail at its length.
    let total = 0;
    let k = g.xs.length - 1;
    while (k > 0 && total < g.len) { total += Math.hypot(g.xs[k] - g.xs[k - 1], g.ys[k] - g.ys[k - 1]); k--; }
    if (k > 0) { g.xs.splice(0, k); g.ys.splice(0, k); }
  }

  const BUCKETS = 4;
  const bucketPaths: Glint[][] = Array.from({ length: BUCKETS }, () => []);

  function updateCurrents(t: number, dt: number) {
    const ctx = surfaces.stage;
    const t0 = performance.now();
    // 1. Restore every previous glint rectangle from the cached still.
    // One copy clipped to the union of the pixel-aligned rectangles: only dirty pixels are
    // written, without a drawImage call per rectangle.
    let dirty = 0;
    ctx.save();
    ctx.beginPath();
    for (const g of glints) {
      const r = g.rects;
      for (let k = 0; k < r.length; k += 4) {
        ctx.rect(r[k], r[k + 1], r[k + 2], r[k + 3]);
        dirty += r[k + 2] * r[k + 3];
      }
      r.length = 0;
    }
    if (dirty > 0) {
      ctx.clip();
      ctx.drawImage(cache!, 0, 0);
    }
    ctx.restore();
    const t1 = performance.now();
    // 2. Move, age and respawn.
    for (let i = 0; i < glints.length; i++) {
      const g = glints[i];
      g.age += dt;
      if (g.age >= g.life) { glints[i] = spawn(g.lane, false); stats.respawns++; continue; }
      moveGlint(g, dt, t);
    }
    const t2 = performance.now();
    // 3. Draw, bucketed by alpha (few stroke calls), and record each rectangle.
    for (const b of bucketPaths) b.length = 0;
    let alive = 0;
    for (const g of glints) {
      if (g.xs.length < 2) continue;
      const env = Math.sin(Math.PI * Math.min(1, g.age / g.life));
      if (env < 0.05) continue;
      alive++;
      bucketPaths[Math.min(BUCKETS - 1, Math.floor(env * BUCKETS))].push(g);
      // Dirty rectangles: the trail in up to two pieces, so a diagonal trail does not
      // restore its whole bounding box.
      const n = g.xs.length;
      const pieces = Math.min(2, n - 1);
      const pad = glintWidthCss / 2 + 2;
      for (let p = 0; p < pieces; p++) {
        const a = Math.floor((p * (n - 1)) / pieces), b = Math.floor(((p + 1) * (n - 1)) / pieces);
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (let k = a; k <= b; k++) {
          if (g.xs[k] < minX) minX = g.xs[k];
          if (g.xs[k] > maxX) maxX = g.xs[k];
          if (g.ys[k] < minY) minY = g.ys[k];
          if (g.ys[k] > maxY) maxY = g.ys[k];
        }
        const x0 = Math.max(0, Math.floor((minX - pad) * ppc)), y0 = Math.max(0, Math.floor((minY - pad) * ppc));
        const x1 = Math.min(W, Math.ceil((maxX + pad) * ppc)), y1 = Math.min(H, Math.ceil((maxY + pad) * ppc));
        if (x1 > x0 && y1 > y0) g.rects.push(x0, y0, x1 - x0, y1 - y0);
      }
    }
    ctx.save();
    ctx.strokeStyle = palette.stroke;
    // One soft pass per alpha bucket: every second vertex (the trail is smooth at this scale) and
    // bevel joins keep the rasteriser's work small; round caps soften both ends.
    ctx.lineCap = "round";
    ctx.lineJoin = "bevel";
    ctx.lineWidth = glintWidthCss * ppc;
    for (let b = 0; b < BUCKETS; b++) {
      const list = bucketPaths[b];
      if (!list.length) continue;
      ctx.globalAlpha = 0.14 * ((b + 1) / BUCKETS);
      ctx.beginPath();
      for (const g of list) {
        const n = g.xs.length;
        ctx.moveTo(g.xs[0] * ppc, g.ys[0] * ppc);
        for (let k = 2; k < n - 1; k += 2) ctx.lineTo(g.xs[k] * ppc, g.ys[k] * ppc);
        ctx.lineTo(g.xs[n - 1] * ppc, g.ys[n - 1] * ppc);
      }
      ctx.stroke();
    }
    ctx.restore();
    const t3 = performance.now();
    stats.split[0] += t1 - t0; stats.split[1] += t2 - t1; stats.split[2] += t3 - t2;
    stats.glintsAlive = alive;
    stats.dirtyPx = dirty;
  }

  // ---- ripple ----

  function updateRipple(t: number) {
    if (t >= nextDropAt) {
      const interval = 6 + 2 * looped(t, 40); // 4–8 s, looped
      nextDropAt = t + Math.min(8, Math.max(4, interval));
      rippleDrop(qa, qw, qh, 2 + rng() * (qw - 4), 2 + rng() * (qh - 4), 5, 6);
      stats.drops++;
      calm = false;
    }
    if (calm) { stats.calmUpdates++; stats.phase = "calm"; return; }
    stats.phase = "run";
    const max = rippleStep(qa, qb, qw, qh, params.damping);
    [qa, qb] = [qb, qa];
    stats.maxHeight = max;
    if (max < 0.02) {
      calm = true;
      qa.fill(0);
      qb.fill(0);
      overCtx?.clearRect(0, 0, qw, qh);
      return;
    }
    // Light from the upper left: slope to a soft light or shade.
    renderRipple(qa, pixels!, qw, qh, rippleLut);
    overCtx?.putImageData(image!, 0, 0);
  }

  // ---- tide ----

  function updateTide() {
    tick = (tick + 1) & 0xffff;
    ibfvStep(qa, qb, qw, table!, phases!, WAVE, tick * 3, 0.05);
    [qa, qb] = [qb, qa];
    renderTide(qa, pixels!, tideLut!);
    underCtx?.putImageData(image!, 0, 0);
  }

  return {
    stats,
    /** One update inside the stage loop: a preparation slice, or one animation step. */
    frame(t: number, dt: number) {
      if (params.mode === "none") return;
      stats.updates++;
      if (stats.phase === "prepare") { prepareSlice(); return; }
      if (params.mode === "currents") updateCurrents(t, dt);
      else if (params.mode === "ripple") updateRipple(t);
      else updateTide();
    },
    /** The still was redrawn whole (reduced motion, resize): nothing of ours is left on it. */
    onStillRedrawn() {
      for (const g of glints) g.rects.length = 0;
    },
    /** Whether the motion is idle (nothing to compute until the next event). */
    idle: () => params.mode === "none" || (params.mode === "ripple" && calm && stats.phase !== "prepare"),
    setVisible(on: boolean) {
      if (params.mode === "ripple") show(surfaces.over, on && setupDone);
      if (params.mode === "tide") { show(surfaces.under, on && setupDone); show(surfaces.ink, on && setupDone && params.tideLines); surfaces.stage.canvas.style.visibility = on && setupDone && !params.tideLines ? "hidden" : "visible"; }
    },
    dispose() {
      show(surfaces.over, false);
      show(surfaces.under, false);
      show(surfaces.ink, false);
      surfaces.stage.canvas.style.visibility = "visible";
      // Currents drew on the stage canvas: put the clean still back where glints were.
      if (cache) for (const g of glints) for (let k = 0; k < g.rects.length; k += 4) surfaces.stage.drawImage(cache, g.rects[k], g.rects[k + 1], g.rects[k + 2], g.rects[k + 3], g.rects[k], g.rects[k + 1], g.rects[k + 2], g.rects[k + 3]);
      glints.length = 0;
      cache = null;
    },
  };
}

export type StageMotion = ReturnType<typeof createStageMotion>;
