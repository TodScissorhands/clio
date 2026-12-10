import { describe, expect, test } from "bun:test";
import { createRichPalette } from "../src/ambient/core/palette";
import { createFlowCurvesEngine, flowGrid, noiseToAngle, quantizeAngle, type FlowCurvesOptions } from "../src/ambient/engines/flowCurves";

const size = { cssWidth: 600, cssHeight: 400, pixelsPerCss: 1 };
const style = { strokeWidth: 1, useAccent: false };

/** A recording 2D context: strokes as { width, colour, points }, plus fills and blits. */
function recorder(w = 600, h = 400) {
  const strokes: { width: number; colour: string; pts: number[] }[] = [];
  const fills: string[] = [];
  let blits = 0;
  let path: number[] = [];
  const state = { lineWidth: 1, strokeStyle: "", fillStyle: "" };
  const ctx: any = {
    canvas: { width: w, height: h },
    set lineWidth(v: number) { state.lineWidth = v; }, set strokeStyle(v: string) { state.strokeStyle = v; }, set fillStyle(v: string) { state.fillStyle = v; },
    set lineCap(_: string) {}, set lineJoin(_: string) {},
    fillRect() { fills.push(state.fillStyle); }, beginPath() { path = []; },
    moveTo(x: number, y: number) { path.push(x, y); }, lineTo(x: number, y: number) { path.push(x, y); },
    stroke() { strokes.push({ width: state.lineWidth, colour: state.strokeStyle, pts: path }); },
    drawImage() { blits++; },
  };
  return { ctx, strokes, fills, blits: () => blits };
}

function withOffscreen<T>(fn: (surfaces: ReturnType<typeof recorder>[]) => T): T {
  const surfaces: ReturnType<typeof recorder>[] = [];
  (globalThis as any).OffscreenCanvas = class {
    width: number; height: number;
    constructor(w: number, h: number) { this.width = w; this.height = h; }
    getContext() { const r = recorder(this.width, this.height); r.ctx.canvas = this; surfaces.push(r); return r.ctx; }
  };
  try { return fn(surfaces); } finally { delete (globalThis as any).OffscreenCanvas; }
}

function build(opts: FlowCurvesOptions, seed = 1, appearance: "light" | "dark" = "light") {
  return withOffscreen((surfaces) => {
    const e = createFlowCurvesEngine(opts);
    const palette = createRichPalette(appearance);
    e.init(size, seed, palette, style);
    const visible = recorder();
    let updates = 0;
    const visibleBeforeDone: number[] = [];
    while (e.describe!().phase !== "hold" && updates < 200000) {
      e.update(updates * 0.1);
      e.draw(visible.ctx);
      if (e.describe!().phase !== "hold") visibleBeforeDone.push(visible.blits(), visible.strokes.length);
      updates++;
    }
    return { e, palette, visible, offscreen: surfaces[0], updates, visibleBeforeDone };
  });
}

describe("flow curves: grid and angles (Hobbs, 'Flow Fields')", () => {
  test("grid: whole-pixel spacing near 0.5% of the width, extending 50% past every edge", () => {
    const g = flowGrid(1440, 800, 0.005, 0.5);
    expect(g.resolution).toBe(7);
    expect([g.left, g.top, g.right, g.bottom]).toEqual([-720, -400, 2160, 1200]);
    expect(g.cols * g.resolution).toBeGreaterThanOrEqual(2 * 1440);
    expect(g.rows * g.resolution).toBeGreaterThanOrEqual(2 * 800);
  });
  test("noise maps linearly onto [0, 2π]; quantize rounds to multiples of the step", () => {
    expect(noiseToAngle(-1)).toBe(0);
    expect(noiseToAngle(0)).toBeCloseTo(Math.PI);
    expect(noiseToAngle(1)).toBeCloseTo(2 * Math.PI);
    expect(noiseToAngle(5)).toBeCloseTo(2 * Math.PI);
    const step = Math.PI / 10;
    for (const a of [0.1, 1.234, 3.3, 6.1]) {
      const q = quantizeAngle(a, step);
      expect(Math.abs(q / step - Math.round(q / step))).toBeLessThan(1e-9);
      expect(Math.abs(q - a)).toBeLessThanOrEqual(step / 2 + 1e-9);
    }
  });
});

describe("flow curves: building", () => {
  test("the same image regardless of slice size, and per seed", () => {
    const key = (r: ReturnType<typeof build>) => r.offscreen.strokes.map((s) => `${s.width}:${s.pts.join(",")}`).join("|");
    const small = build({ workPerUpdate: 300, strokePointsPerUpdate: 200 });
    const large = build({ workPerUpdate: 1e7, strokePointsPerUpdate: 1e7 });
    expect(small.updates).toBeGreaterThan(large.updates);
    expect(key(small)).toBe(key(large));
    expect(key(build({}, 2))).not.toBe(key(large));
  });
  test("shown once, finished: no draw-in on the visible canvas", () => {
    const r = build({});
    expect(r.visible.strokes.length).toBe(0); // nothing is ever stroked on the visible canvas
    expect(r.visibleBeforeDone.every((n) => n === 0)).toBe(true); // no blit before the image is finished
    expect(r.visible.blits()).toBe(1);
    const before = r.visible.blits();
    for (let k = 0; k < 20; k++) { r.e.update(1000 + k); r.e.draw(r.visible.ctx); }
    expect(r.visible.blits()).toBe(before); // holding draws nothing
    expect(r.e.finished!()).toBe(true);
  });
  test("thinnest line is ~0.8 px (thinner lines broke into dashes); not finished while building", () => {
    const r = build({});
    expect(Math.min(...r.offscreen.strokes.map((s) => s.width))).toBeGreaterThanOrEqual(0.8);
    withOffscreen(() => {
      const e = createFlowCurvesEngine();
      e.init(size, 1, createRichPalette("light"), style);
      const v = recorder();
      for (let k = 0; k < 50; k++) { e.update(k); e.draw(v.ctx); }
      expect(e.finished!()).toBe(false);
    });
  });
  test("curves never overlap: every vertex keeps clear of other curves by their half widths plus the gap", () => {
    const r = build({});
    const gap = 600 * 0.0014;
    const cell = 6;
    const hash = new Map<string, number[]>();
    r.offscreen.strokes.forEach((s, id) => {
      for (let i = 0; i < s.pts.length; i += 2) {
        const k = `${Math.floor(s.pts[i] / cell)},${Math.floor(s.pts[i + 1] / cell)}`;
        (hash.get(k) ?? hash.set(k, []).get(k)!).push(id, s.pts[i], s.pts[i + 1]);
      }
    });
    let checked = 0;
    r.offscreen.strokes.forEach((s, id) => {
      for (let i = 0; i < s.pts.length; i += 2) {
        const gx = Math.floor(s.pts[i] / cell), gy = Math.floor(s.pts[i + 1] / cell);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const list = hash.get(`${gx + dx},${gy + dy}`) ?? [];
          for (let j = 0; j < list.length; j += 3) {
            if (list[j] === id) continue;
            const o = r.offscreen.strokes[list[j]];
            const d = Math.hypot(list[j + 1] - s.pts[i], list[j + 2] - s.pts[i + 1]);
            expect(d).toBeGreaterThanOrEqual(s.width / 2 + o.width / 2 + gap - 1e-3);
            checked++;
          }
        }
      }
    });
    expect(checked).toBeGreaterThan(1000);
  });
  test("varied lengths and thicknesses; every start mode and distortion produces curves", () => {
    const r = build({});
    const widths = new Set(r.offscreen.strokes.map((s) => s.width.toFixed(2)));
    const lengths = r.offscreen.strokes.map((s) => s.pts.length / 2).sort((a, b) => a - b);
    expect(widths.size).toBeGreaterThan(50);
    expect(lengths[lengths.length - 1]).toBeGreaterThan(lengths[Math.floor(lengths.length / 2)] * 2);
    for (const starts of ["pack", "grid", "random"] as const) {
      for (const distortion of ["quantize", "warp", "none"] as const) {
        const d = build({ starts, distortion }).e.describe!() as any;
        expect(d.curves).toBeGreaterThan(50);
        expect(d.starts).toBeGreaterThan(d.curves / 2);
      }
    }
  });
  test("theme-aware monochrome: the palette's stroke on its background", () => {
    for (const appearance of ["light", "dark"] as const) {
      const r = build({}, 3, appearance);
      expect(new Set(r.offscreen.strokes.map((s) => s.colour))).toEqual(new Set([r.palette.stroke]));
      expect(r.offscreen.fills).toEqual([r.palette.background]);
    }
  });
  test("reduced motion: still() never blocks; prepareStill finishes in bounded slices", () => {
    withOffscreen(() => {
      const e = createFlowCurvesEngine();
      e.init(size, 5, createRichPalette("dark"), style);
      const v = recorder();
      e.still(v.ctx, 0);
      expect(v.blits()).toBe(0);
      expect(e.stillReady!()).toBe(false);
      let slices = 0;
      while (!e.prepareStill!() && slices < 100000) slices++;
      expect(slices).toBeGreaterThan(10);
      expect(e.stillReady!()).toBe(true);
      e.still(v.ctx, 0);
      expect(v.blits()).toBe(1);
    });
  });
});
