/**
 * Motion v1: the drifting noise flow field behind the streaks, on the idle screen and in the lab
 * (replaces the wind data of the upstream particle code). The field drifts along a circle in
 * noise space, so its motion loops exactly (default period six minutes) and hours-long runs do
 * not drift away from the tuned look. Node values depend only on the scene position
 * ((col - 1) × CELL_CSS from the top-left corner), so a larger field repeats a smaller one
 * exactly where they overlap.
 */
import { createNoise3 } from "../core/noise";
import { createRng, deriveSeed } from "../core/rng";

export const LOOP_S = 360;
export const CELL_CSS = 16;
const KEY_S = 1; // field keyframe spacing (seconds of field time)
const LOOP_RADIUS = 1.2;
const FREQ = 1 / 520;

/** Field shape: feature size in CSS px, fine-detail weight, and angle range in half-turns. */
export interface FieldShape {
  scaleCss: number;
  detail: number;
  angleRange: number;
}
export const DEFAULT_FIELD: FieldShape = { scaleCss: 1 / FREQ, detail: 0.4, angleRange: 1.4 };

// ---- Field ----------------------------------------------------------------------------------

/**
 * Drifting flow field on a coarse grid. Keyframes one second apart are computed in row slices
 * while the previous pair is interpolated, so no update recomputes the whole field.
 */
export function createDriftField(seed: number, cssWidth: number, cssHeight: number, shape: FieldShape = DEFAULT_FIELD) {
  const freq = 1 / shape.scaleCss;
  const detail = shape.detail;
  const range = Math.PI * shape.angleRange;
  const cols = Math.ceil(cssWidth / CELL_CSS) + 2;
  const rows = Math.ceil(cssHeight / CELL_CSS) + 2;
  const n = cols * rows;
  const noiseA = createNoise3(deriveSeed(seed, 71));
  const noiseB = createNoise3(deriveSeed(seed, 72));
  const base = createRng(deriveSeed(seed, 73))() * Math.PI * 2;
  // Three keyframes: [k] and [k+1] are interpolated while [k+2] is built.
  const keys = [0, 1, 2].map(() => ({ vx: new Float32Array(n), vy: new Float32Array(n), phase: 0 }));
  const vx = new Float32Array(n);
  const vy = new Float32Array(n);
  let building = 2;
  let buildRow = 0;

  const fill = (key: (typeof keys)[number], phase: number, r0: number, r1: number) => {
    const c = Math.cos(phase) * LOOP_RADIUS, s = Math.sin(phase) * LOOP_RADIUS;
    for (let row = r0; row < r1; row++) {
      for (let col = 0; col < cols; col++) {
        const x = (col - 1) * CELL_CSS * freq, y = (row - 1) * CELL_CSS * freq;
        // Two noise lanes, each walking one axis of the loop circle: the sum repeats exactly.
        const v = 0.71 * (noiseA(x, y, c) + detail * noiseA(x * 2.3, y * 2.3, c + 9)) + 0.71 * (noiseB(x + 40, y - 17, s) + detail * noiseB(x * 2.3 + 40, y * 2.3, s + 9));
        const a = base + v * range;
        // Strength varies a little, so some currents run faster than others.
        const m = 0.55 + 0.45 * Math.abs(noiseA(x * 0.7 + 90, y * 0.7, c * 0.5 + s * 0.5));
        const i = row * cols + col;
        key.vx[i] = Math.cos(a) * m;
        key.vy[i] = Math.sin(a) * m;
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
      const gx = x / CELL_CSS + 1, gy = y / CELL_CSS + 1;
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

export type DriftField = ReturnType<typeof createDriftField>;
