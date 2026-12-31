/**
 * Motion v1: the drifting noise flow field behind Hair on the idle screen
 * (replaces the wind data of the upstream particle code). The field drifts along a circle in
 * noise space, so its motion loops exactly (default period six minutes) and hours-long runs do
 * not drift away from the tuned look. Node values depend only on the scene position
 * ((col - 1) × CELL_CSS from the top-left corner, less the margin), so a larger field repeats
 * a smaller one exactly where they overlap.
 */
import { createNoise3 } from "../core/noise";
import { deriveSeed } from "../core/rng";

export const LOOP_S = 360;
export const CELL_CSS = 16;
const KEY_S = 1; // field keyframe spacing (seconds of field time)
// How far the drift goes: enough for the curves to sway, and too little for them to close into eyes.
const LOOP_RADIUS = 0.6;
const DIFF = 0.02; // finite-difference step, in noise units

/** Field shape. The current is a steady stream plus the swirls of a drifting noise. */
export interface FieldShape {
  /** Size of the large curves, CSS px. */
  scaleCss: number;
  /** The steady stream, relative to the swirls (x right, y down). */
  stream: [number, number];
  /** Where in the noise the scene lies: chosen for its composition. */
  origin: [number, number];
}

// ---- Field ----------------------------------------------------------------------------------

/**
 * Drifting flow field on a coarse grid, reaching `marginCss` past the scene on every side (a
 * multiple of CELL_CSS). It is the curl of a potential, so it has no lines that currents run
 * into from both sides: strands curve around each other and never bunch up. Keyframes one
 * second apart are computed in row slices while the previous pair is interpolated, so no update
 * recomputes the whole field.
 */
export function createDriftField(seed: number, cssWidth: number, cssHeight: number, shape: FieldShape, marginCss = 0) {
  const freq = 1 / shape.scaleCss;
  const [ox, oy] = shape.origin;
  const [streamX, streamY] = shape.stream;
  const margin = marginCss / CELL_CSS;
  const cols = Math.ceil(cssWidth / CELL_CSS + 2 * margin) + 2;
  const rows = Math.ceil(cssHeight / CELL_CSS + 2 * margin) + 2;
  const n = cols * rows;
  const noiseA = createNoise3(deriveSeed(seed, 71));
  const noiseB = createNoise3(deriveSeed(seed, 72));
  // Three keyframes: [k] and [k+1] are interpolated while [k+2] is built.
  const keys = [0, 1, 2].map(() => ({ vx: new Float32Array(n), vy: new Float32Array(n), phase: 0 }));
  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  let building = 2;
  let buildRow = 0;

  const fill = (key: (typeof keys)[number], phase: number, r0: number, r1: number) => {
    const c = Math.cos(phase) * LOOP_RADIUS, s = Math.sin(phase) * LOOP_RADIUS;
    // Two noise lanes, each walking one axis of the loop circle: the sum repeats exactly.
    const potential = (x: number, y: number) =>
      0.71 * (noiseA(x + ox, y + oy, c) + noiseB(x + oy + 40, y - ox - 17, s));
    for (let row = r0; row < r1; row++) {
      for (let col = 0; col < cols; col++) {
        const x = (col - 1 - margin) * CELL_CSS * freq, y = (row - 1 - margin) * CELL_CSS * freq;
        const p = potential(x, y);
        const u = streamX + (potential(x, y + DIFF) - p) / DIFF;
        const v = streamY - (potential(x + DIFF, y) - p) / DIFF;
        const speed = Math.hypot(u, v) || 1;
        // Fast and slow currents, but never still: a strand that does not move is a dot.
        const m = (0.5 + 0.4 * Math.min(1, speed)) / speed;
        const i = row * cols + col;
        key.vx[i] = u * m;
        key.vy[i] = v * m;
      }
    }
  };
  let keyIndex = 0; // keyframe number of keys[0]
  let phaseOf = (k: number) => k * KEY_S;
  let driftRate = 0; // radians per second of field time

  return {
    cols,
    rows,
    vx,
    vy,
    /** (Re)start at field time t with the given drift (loops per six minutes). */
    reset(t: number, drift: number) {
      driftRate = (drift * Math.PI * 2) / LOOP_S;
      phaseOf = (k: number) => k * KEY_S * driftRate;
      keyIndex = Math.floor(t / KEY_S);
      for (let j = 0; j < 3; j++) { keys[j].phase = phaseOf(keyIndex + j); fill(keys[j], keys[j].phase, 0, rows); }
      building = 2;
      buildRow = rows;
    },
    /** Bilinear sample at CSS px (x, y) into out[0..1]; false outside the grid. */
    sample(x: number, y: number, out: Float32Array): boolean {
      const gx = x / CELL_CSS + 1 + margin, gy = y / CELL_CSS + 1 + margin;
      const cx = Math.floor(gx), cy = Math.floor(gy);
      if (cx < 0 || cy < 0 || cx >= cols - 1 || cy >= rows - 1) return false;
      const u = gx - cx, v = gy - cy, j = cy * cols + cx;
      const ax = vx[j] + (vx[j + 1] - vx[j]) * u, bx = vx[j + cols] + (vx[j + cols + 1] - vx[j + cols]) * u;
      const ay = vy[j] + (vy[j + 1] - vy[j]) * u, by = vy[j + cols] + (vy[j + cols + 1] - vy[j + cols]) * u;
      out[0] = ax + (bx - ax) * v;
      out[1] = ay + (by - ay) * v;
      return true;
    },
    /** Interpolate the current field for time t; build the next keyframe a slice at a time. */
    update(t: number) {
      let k = Math.floor(t / KEY_S);
      // Advance (normally one keyframe per second; after a long jump, rebuild whole).
      while (k > keyIndex) {
        if (buildRow < rows) fill(keys[building], keys[building].phase, buildRow, rows);
        keys.push(keys.shift()!);
        keyIndex++;
        building = 2;
        keys[2].phase = phaseOf(keyIndex + 2);
        buildRow = 0;
        if (k - keyIndex > 3) { this.reset(t, (driftRate * LOOP_S) / (Math.PI * 2)); k = keyIndex; }
      }
      const f = Math.min(1, Math.max(0, t / KEY_S - keyIndex));
      if (buildRow < rows) {
        // Spread the next keyframe over ~80% of the interval.
        const target = Math.min(rows, Math.ceil((f / 0.8) * rows) + 1);
        fill(keys[building], keys[building].phase, buildRow, target);
        buildRow = target;
      }
      const a = keys[0], b = keys[1];
      const g = 1 - f;
      for (let i = 0; i < n; i++) { vx[i] = a.vx[i] * g + b.vx[i] * f; vy[i] = a.vy[i] * g + b.vy[i] * f; }
    },
  };
}
