import { describe, expect, test } from "bun:test";
import { createScheduler } from "../src/ambient/core/scheduler";
import { createPalette, createRichPalette } from "../src/ambient/core/palette";
import { createFlowFieldEngine } from "../src/ambient/engines/flowField";
import { createTopographyEngine } from "../src/ambient/engines/topography";
import { createPageTextureField } from "../src/ambient/engines/pageTextureField";
import { chooseGlyph, createDenseFlowEngine, FAINT, GLYPH_ATLAS, GLYPH_RAMP, placeFieldFeatures } from "../src/ambient/engines/denseFlow";

// Pure-logic tests for the dev-only motion lab (src/ambient). No canvas, no WebKit:
// the scheduler runs on a fake clock and engines draw into recording contexts.

function fakeEnv() {
  let clock = 0, nextId = 1;
  const frames = new Map<number, () => void>();
  const timers = new Map<number, { cb: () => void; at: number }>();
  const listeners: Record<string, Set<() => void>> = {};
  const on = (t: string, l: () => void) => (listeners[t] ??= new Set()).add(l);
  const off = (t: string, l: () => void) => listeners[t]?.delete(l);
  const doc = { visibilityState: "visible", focused: true, hasFocus() { return this.focused; }, addEventListener: on, removeEventListener: off };
  const mql = { matches: false, addEventListener: (_: string, l: () => void) => on("mq", l), removeEventListener: (_: string, l: () => void) => off("mq", l) };
  const env = {
    now: () => clock,
    requestFrame: (cb: () => void) => { const id = nextId++; frames.set(id, cb); return id; },
    cancelFrame: (id: number) => frames.delete(id),
    setTimer: (cb: () => void, ms: number) => { const id = nextId++; timers.set(id, { cb, at: clock + ms }); return id; },
    clearTimer: (id: number) => timers.delete(id),
    document: doc,
    window: { addEventListener: on, removeEventListener: off },
    matchMedia: () => mql,
  };
  // Advance time in 16ms vsync steps, firing due timers then pending frames.
  const advance = (ms: number) => {
    const end = clock + ms;
    while (clock < end) {
      clock = Math.min(end, clock + 16);
      for (const [id, t] of [...timers]) if (t.at <= clock) { timers.delete(id); t.cb(); }
      const due = [...frames]; frames.clear();
      for (const [, cb] of due) cb();
    }
  };
  const emit = (t: string) => listeners[t]?.forEach((l) => l());
  const pending = () => frames.size + timers.size;
  return { env, advance, emit, doc, mql, pending, listenerCount: () => Object.values(listeners).reduce((n, s) => n + s.size, 0) };
}

function make(opts: Record<string, unknown> = {}) {
  const f = fakeEnv();
  const log = { frames: 0, stills: 0 };
  const s = createScheduler({ updateHz: 10, settleMs: 5000, reducedMotion: "system", pauseOnBlur: true,
    onFrame: () => log.frames++, onStill: () => log.stills++, ...opts }, f.env);
  return { f, s, log };
}

describe("scheduler", () => {
  test("nothing scheduled before start", () => {
    const { f, s } = make();
    f.advance(1000);
    expect(s.getState().scheduledCallbacks).toBe(0);
  });
  test("runs at capped rate (~10/s)", () => {
    const { f, s, log } = make();
    s.start(); f.advance(2000);
    expect(log.frames).toBeGreaterThanOrEqual(18);
    expect(log.frames).toBeLessThanOrEqual(22);
  });
  test("updateHz is clamped to 30", () => {
    const { f, s, log } = make({ updateHz: 120 });
    s.start(); f.advance(1000);
    expect(log.frames).toBeLessThanOrEqual(31);
  });
  for (const [name, pause, resume] of [
    ["hidden", (f: any) => { f.doc.visibilityState = "hidden"; f.emit("visibilitychange"); }, (f: any) => { f.doc.visibilityState = "visible"; f.emit("visibilitychange"); }],
    ["blurred", (f: any) => { f.doc.focused = false; f.emit("blur"); }, (f: any) => { f.doc.focused = true; f.emit("focus"); }],
  ] as const) {
    test(`zero scheduled callbacks while ${name}, resumes after`, () => {
      const { f, s, log } = make();
      s.start(); f.advance(500);
      pause(f);
      expect(f.pending()).toBe(0);
      const before = s.getState().scheduledCallbacks, frames = log.frames;
      f.advance(5000);
      expect(s.getState().scheduledCallbacks).toBe(before);
      expect(log.frames).toBe(frames);
      resume(f); f.advance(500);
      expect(log.frames).toBeGreaterThan(frames);
      expect(s.getState().staleCallbacks).toBe(0);
    });
  }
  test("settles after running time, zero callbacks after, wake resumes", () => {
    const { f, s, log } = make({ settleMs: 1000 });
    s.start(); f.advance(1500);
    const st = s.getState();
    expect(st.reasons).toContain("settled");
    expect(f.pending()).toBe(0);
    const frames = log.frames;
    f.advance(10000);
    expect(log.frames).toBe(frames);
    expect(s.getState().scheduledCallbacks).toBe(st.scheduledCallbacks);
    s.wake(); f.advance(300);
    expect(log.frames).toBeGreaterThan(frames);
  });
  test("settle counts running time only (hidden time excluded)", () => {
    const { f, s } = make({ settleMs: 1000 });
    s.start(); f.advance(600);
    f.doc.visibilityState = "hidden"; f.emit("visibilitychange");
    f.advance(10000);
    f.doc.visibilityState = "visible"; f.emit("visibilitychange");
    f.advance(200);
    expect(s.getState().reasons).not.toContain("settled");
  });
  test("reduced motion: one still frame, no scheduling, follows change", () => {
    const { f, s, log } = make();
    f.mql.matches = true;
    s.start(); f.advance(3000);
    expect(log.frames).toBe(0);
    expect(log.stills).toBe(1);
    expect(s.getState().scheduledCallbacks).toBe(0);
    f.mql.matches = false; f.emit("mq"); f.advance(500);
    expect(log.frames).toBeGreaterThan(0);
    f.mql.matches = true; f.emit("mq");
    expect(f.pending()).toBe(0);
    expect(log.stills).toBe(2);
  });
  test("lab override reduce wins over system no-preference", () => {
    const { f, s, log } = make({ reducedMotion: "reduce" });
    s.start(); f.advance(1000);
    expect(log.frames).toBe(0); expect(log.stills).toBe(1);
  });
  test("start while hidden draws one still and schedules nothing", () => {
    const { f, s, log } = make();
    f.doc.visibilityState = "hidden";
    s.start(); f.advance(1000);
    expect(log.stills).toBe(1); expect(log.frames).toBe(0);
    expect(s.getState().scheduledCallbacks).toBe(0);
  });
  test("stop and dispose cancel pending work and remove listeners", () => {
    const { f, s, log } = make();
    const baseListeners = f.listenerCount();
    s.start(); f.advance(300);
    s.stop(); expect(f.pending()).toBe(0);
    const frames = log.frames; f.advance(2000); expect(log.frames).toBe(frames);
    s.start(); f.advance(300); expect(log.frames).toBeGreaterThan(frames);
    s.dispose();
    expect(f.pending()).toBe(0);
    expect(f.listenerCount()).toBe(baseListeners - 4);
    const after = log.frames; f.advance(2000); s.wake(); s.start(); s.renderNow(); f.advance(1000);
    expect(log.frames).toBe(after);
    expect(s.getState().staleCallbacks).toBe(0);
  });
  test("stale callback fired after cancel is rejected", () => {
    const f = fakeEnv();
    let captured: (() => void) | null = null;
    const env = { ...f.env, cancelFrame: () => {}, requestFrame: (cb: () => void) => { captured = cb; return 1; } };
    let frames = 0;
    const s = createScheduler({ updateHz: 30, settleMs: Infinity, reducedMotion: "no-preference", pauseOnBlur: false, onFrame: () => frames++, onStill: () => {} }, env);
    s.start();
    s.stop();
    captured!();
    expect(frames).toBe(0);
    expect(s.getState().staleCallbacks).toBe(1);
  });
});

describe("scheduler: finished stills", () => {
  test("a finished frame stops ticking at no cost; wake() resumes until finished again", () => {
    let done = false;
    const { f, s, log } = make({ isFinished: () => done });
    s.start(); f.advance(1000);
    const before = log.frames;
    expect(before).toBeGreaterThan(5);
    done = true; f.advance(200);
    const atFinish = log.frames;
    expect(s.getState().reasons).toEqual(["finished"]);
    expect(s.getState().running).toBe(false);
    const scheduled = s.getState().scheduledCallbacks;
    f.advance(10000);
    expect([log.frames, s.getState().scheduledCallbacks]).toEqual([atFinish, scheduled]); // nothing scheduled while finished
    s.wake(); f.advance(1000);
    expect(log.frames).toBe(atFinish + 1); // one frame, still finished
    done = false; s.wake(); f.advance(1000);
    expect(log.frames).toBeGreaterThan(atFinish + 5); // a new build ticks again
    expect(s.getState().running).toBe(true);
  });
  test("finished does not block reduced-motion still preparation", () => {
    let ready = false;
    const { f, s, log } = make({ isFinished: () => true, reducedMotion: "reduce", prepareStill: { ready: () => ready, step: () => (ready = true) } });
    s.start(); f.advance(1000);
    expect(ready).toBe(true);
    expect(log.stills).toBeGreaterThanOrEqual(1);
  });
});

describe("palette", () => {
  test("ambient strokes stay at or below 1.5:1 in both appearances", () => {
    for (const a of ["light", "dark"] as const) for (const target of [1.1, 1.3, 1.5, 3]) {
      const p = createPalette(a, target);
      expect(p.strokeContrast).toBeLessThanOrEqual(1.5);
      expect(p.accentContrast).toBeLessThanOrEqual(1.5);
      expect(p.strokeContrast).toBeGreaterThan(1.0);
    }
  });
});

function recordingCtx(width: number, height: number) {
  const ops: number[] = [];
  return {
    ops,
    canvas: { width, height },
    fillRect() {}, beginPath() {}, stroke() {}, save() {}, restore() {}, rect() {}, clip() {},
    moveTo(x: number, y: number) { ops.push(0, x, y); },
    lineTo(x: number, y: number) { ops.push(1, x, y); },
    set fillStyle(_: string) {}, set strokeStyle(_: string) {}, set lineWidth(_: number) {}, set lineCap(_: string) {}, set lineJoin(_: string) {},
  };
}

describe("engines", () => {
  const size = { cssWidth: 1440, cssHeight: 800, pixelsPerCss: 0.5 };
  const engines = {
    flow: () => createFlowFieldEngine({ directions: 8 }),
    topo: () => createTopographyEngine(createPageTextureField()),
  };
  for (const [name, mk] of Object.entries(engines)) {
    test(`${name}: deterministic for a seed, differs by seed and over time`, () => {
      const run = (seed: number, t: number) => {
        const e = mk(); e.init(size, seed, createPalette("light"), { strokeWidth: 1, useAccent: false });
        const c = recordingCtx(720, 400); e.update(t); e.draw(c as any); e.dispose(); return c.ops;
      };
      const a = run(7, 3), b = run(7, 3);
      expect(a.length).toBeGreaterThan(100);
      expect(a).toEqual(b);
      expect(run(8, 3)).not.toEqual(a);
      expect(run(7, 30)).not.toEqual(a);
    });
    test(`${name}: still(t) equals update(t)+draw`, () => {
      const e = mk(); e.init(size, 3, createPalette("dark"), { strokeWidth: 1, useAccent: true });
      const c1 = recordingCtx(720, 400); e.update(12); e.draw(c1 as any);
      const c2 = recordingCtx(720, 400); e.still(c2 as any, 12);
      expect(c2.ops).toEqual(c1.ops);
    });
    test(`${name}: points stay within the buffer`, () => {
      const e = mk(); e.init(size, 11, createPalette("light"), { strokeWidth: 1, useAccent: false });
      const c = recordingCtx(720, 400); e.still(c as any, 5);
      for (let i = 0; i < c.ops.length; i += 3) {
        expect(c.ops[i + 1]).toBeGreaterThanOrEqual(0); expect(c.ops[i + 1]).toBeLessThanOrEqual(721);
        expect(c.ops[i + 2]).toBeGreaterThanOrEqual(0); expect(c.ops[i + 2]).toBeLessThanOrEqual(401);
      }
    });
  }
});

describe("topography incremental state", () => {
  for (const [w, h] of [[1000, 700], [1440, 800]] as const) {
    test(`cached rows equal a fresh full compute after incremental updates (${w}x${h}, 24 seeds)`, () => {
      let incrementalRowsSeen = 0;
      for (let seed = 1; seed <= 24; seed++) {
        const style = { strokeWidth: 1, useAccent: seed % 3 === 0 };
        const a = createTopographyEngine(createPageTextureField());
        a.init({ cssWidth: w, cssHeight: h, pixelsPerCss: 0.5 }, seed, createPalette(seed % 2 ? "light" : "dark"), style);
        const ctxA = recordingCtx(w / 2, h / 2) as any;
        let t = seed;
        a.update(t); a.draw(ctxA);
        // Mix normal steps with large jumps that dirty many rows.
        for (let i = 0; i < 40; i++) {
          t += i % 10 === 9 ? 3 : 0.1;
          a.update(t);
          const before = ctxA.ops.length; a.draw(ctxA);
          incrementalRowsSeen += ctxA.ops.length - before > 0 ? 1 : 0;
        }
        const viaFresh = recordingCtx(w / 2, h / 2);
        a.draw(viaFresh as any); // new context forces a full draw of the cached rows
        const b = createTopographyEngine(createPageTextureField());
        b.init({ cssWidth: w, cssHeight: h, pixelsPerCss: 0.5 }, seed, createPalette(seed % 2 ? "light" : "dark"), style);
        const full = recordingCtx(w / 2, h / 2);
        b.still(full as any, t);
        expect(viaFresh.ops).toEqual(full.ops);
      }
      expect(incrementalRowsSeen).toBeGreaterThan(0);
    });
  }
});


describe("scheduler still preparation", () => {
  test("prepares in slices, then draws the still once and schedules nothing", () => {
    let steps = 0;
    const { f, s, log } = make({ reducedMotion: "reduce", prepareStill: { ready: () => steps >= 5, step: () => ++steps >= 5 } });
    s.start();
    expect(log.stills).toBe(1); // provisional background frame at start
    f.advance(2000);
    expect(steps).toBe(5);
    expect(log.stills).toBe(2);
    expect(log.frames).toBe(0);
    expect(s.getState().prepareCallbacks).toBe(5);
    const scheduled = s.getState().scheduledCallbacks;
    f.advance(3000);
    expect(s.getState().scheduledCallbacks).toBe(scheduled);
    expect(f.pending()).toBe(0);
  });
  test("preparation stops while hidden and resumes when visible", () => {
    let steps = 0;
    const { f, s } = make({ reducedMotion: "reduce", prepareStill: { ready: () => steps >= 20, step: () => ++steps >= 20 } });
    s.start(); f.advance(80);
    const before = steps;
    expect(before).toBeGreaterThan(0);
    f.doc.visibilityState = "hidden"; f.emit("visibilitychange");
    expect(f.pending()).toBe(0);
    f.advance(2000);
    expect(steps).toBe(before);
    f.doc.visibilityState = "visible"; f.emit("visibilitychange");
    f.advance(2000);
    expect(steps).toBe(20);
    expect(s.getState().staleCallbacks).toBe(0);
  });
  test("no preparation when the still is already ready", () => {
    const { f, s, log } = make({ reducedMotion: "reduce", prepareStill: { ready: () => true, step: () => true } });
    s.start(); f.advance(1000);
    expect(s.getState().prepareCallbacks).toBe(0);
    expect(log.stills).toBe(1);
  });
});

describe("dense flow", () => {
  const size = { cssWidth: 600, cssHeight: 400, pixelsPerCss: 1 };
  const fake = () => {
    const ops: number[] = [];
    const widths: number[] = [];
    let start = 0, len = 0, px = 0, py = 0;
    const lengths: number[] = [];
    const ctx: any = { canvas: { width: 600, height: 400 }, fillRect() {}, drawImage() {}, beginPath() {},
      stroke() {}, set strokeStyle(_: string) {}, set lineCap(_: string) {}, set lineJoin(_: string) {}, set fillStyle(_: string) {},
      set lineWidth(w: number) { widths.push(w); }, set globalAlpha(_: number) {},
      moveTo(x: number, y: number) { ops.push(0, x, y); px = x; py = y; },
      lineTo(x: number, y: number) { ops.push(1, x, y); px = x; py = y; } };
    return { ctx, ops, widths, lengths };
  };
  const grow = (opts: Record<string, number>, seed: number) => {
    const e = createDenseFlowEngine(opts);
    e.init(size, seed, createRichPalette("light"), { strokeWidth: 1, useAccent: false });
    const r = fake();
    let t = 0, updates = 0;
    while (e.describe!().phase === "build-visible" && updates < 100000) { e.update(t); e.draw(r.ctx); t += 0.1; updates++; }
    return { e, r, updates };
  };
  test("output is identical regardless of slice size", () => {
    for (const seed of [1, 2, 3]) {
      const small = grow({ workPerUpdate: 150, strokePointsPerUpdate: 120 }, seed);
      const large = grow({ workPerUpdate: 50000, strokePointsPerUpdate: 50000 }, seed);
      expect(small.updates).toBeGreaterThan(large.updates); // different slicing (the warm-up ramp applies to both)
      // Same lines, same points; stroke grouping per update may differ, so compare sorted segments.
      const segs = (ops: number[]) => { const out: string[] = []; for (let i = 3; i < ops.length; i += 3) if (ops[i] === 1) out.push(`${ops[i - 2]},${ops[i - 1]},${ops[i + 1]},${ops[i + 2]}`); return out.sort(); };
      expect(segs(small.r.ops)).toEqual(segs(large.r.ops));
      expect(small.e.describe!().lines).toBe(large.e.describe!().lines);
    }
  });
  test("drops lines shorter than the minimum length", () => {
    const { e } = grow({ workPerUpdate: 50000, strokePointsPerUpdate: 50000, minLengthCss: 36, stepCss: 1.25 }, 4);
    const d = e.describe!() as any;
    expect(d.points / d.lines).toBeGreaterThanOrEqual(Math.ceil(36 / 1.25));
  });
  test("still() never blocks; prepareStill reaches ready in bounded slices", () => {
    (globalThis as any).OffscreenCanvas = class { width: number; height: number; constructor(w: number, h: number) { this.width = w; this.height = h; }
      getContext() { const c = fake().ctx; c.canvas = this; return c; } };
    const e = createDenseFlowEngine();
    e.init(size, 5, createRichPalette("dark"), { strokeWidth: 1, useAccent: false });
    const r = fake();
    const t0 = performance.now(); e.still(r.ctx, 0); expect(performance.now() - t0).toBeLessThan(20);
    expect(e.stillReady!()).toBe(false);
    let slices = 0; let worst = 0;
    while (!e.prepareStill!() && slices < 10000) { const a = performance.now(); slices++; worst = Math.max(worst, performance.now() - a); }
    expect(slices).toBeGreaterThan(5);
    expect(e.describe!().phase).toBe("hold");
    expect(e.stillReady!()).toBe(true);
    delete (globalThis as any).OffscreenCanvas;
  });
});

describe("dense field features", () => {
  test("placement is seeded, clamped and counter-rotating, and every vortex has a calm eye", () => {
    const a = placeFieldFeatures(7, 1440, 800, 3, 2);
    expect(placeFieldFeatures(7, 1440, 800, 3, 2)).toEqual(a);
    expect(placeFieldFeatures(8, 1440, 800, 3, 2)).not.toEqual(a);
    expect(a.attractors.length).toBe(3);
    expect(a.quiet.length).toBe(5); // 3 eyes + 2 quiet areas
    expect(a.attractors.map((v) => Math.sign(v.rotation))).toEqual([1, -1, 1]);
    for (const v of a.attractors) {
      expect(v.x).toBeGreaterThan(0); expect(v.x).toBeLessThan(1440);
      expect(v.y).toBeGreaterThan(0); expect(v.y).toBeLessThan(800);
      expect(a.quiet.some((q) => q.x === v.x && q.y === v.y)).toBe(true);
    }
    expect(placeFieldFeatures(1, 100, 100, 9, 9).attractors.length).toBe(3);
    expect(placeFieldFeatures(1, 100, 100, -1, -1)).toEqual({ attractors: [], quiet: [] });
  });
  test("glyph choice: direction where the flow is strong, density elsewhere, sparse dots where thin", () => {
    expect(GLYPH_RAMP).toBe(" .:-=+*#%@");
    const g = (o: Partial<Parameters<typeof chooseGlyph>[0]>) => chooseGlyph({ density: 0.8, strength: 1.5, angle: 0, calm: 0, hash: 0.5, onContour: null, ...o });
    const glyph = (v: number) => GLYPH_ATLAS[v % FAINT];
    // Direction glyphs follow the line through the cell (screen y down), in either flow sense.
    expect([0, Math.PI / 4, Math.PI / 2, (3 * Math.PI) / 4, Math.PI, -Math.PI / 4].map((angle) => glyph(g({ angle })))).toEqual(["-", "\\", "|", "/", "-", "/"]);
    expect(g({}) < FAINT).toBe(true); // dense: full ink
    expect(g({ density: 0.3 }) >= FAINT).toBe(true); // lighter: faint ink
    // Weak flow (vortex eyes, saddles): the density ramp, darker with density.
    const ramp = [0.2, 0.4, 0.6, 0.9].map((density) => GLYPH_RAMP.indexOf(glyph(g({ density, strength: 0.2 }))));
    expect(ramp.every((v, i) => v > 0 && (i === 0 || v >= ramp[i - 1]))).toBe(true);
    // Thin areas: sparse dots, never all blank; quiet areas sparser still.
    const dots = (calm: number) => Array.from({ length: 1000 }, (_, i) => g({ density: 0.05, hash: i / 1000, calm })).filter((v) => glyph(v) === ".").length;
    expect(dots(0)).toBeGreaterThan(80);
    expect(dots(1)).toBeLessThan(dots(0) * 0.4);
    expect(dots(1)).toBeGreaterThan(0);
    // Contour mode: level-set cells in full ink, others faint or sparse.
    expect(g({ onContour: true }) < FAINT).toBe(true);
    expect(g({ onContour: false, hash: 0.1 }) >= FAINT).toBe(true);
  });
});

describe("dense flow features and ASCII render", () => {
  const size = { cssWidth: 600, cssHeight: 400, pixelsPerCss: 1 };
  const style = { strokeWidth: 1, useAccent: false };
  function fakeCtx(w = 600, h = 400) {
    const blits: number[][] = [];
    const ctx: any = { canvas: { width: w, height: h }, fillRect() {}, clearRect() {}, fillText() {}, beginPath() {}, stroke() {}, moveTo() {}, lineTo() {},
      drawImage(...a: any[]) { if (a.length === 9) blits.push(a.slice(1)); },
      set strokeStyle(_: string) {}, set lineCap(_: string) {}, set lineJoin(_: string) {}, set fillStyle(_: string) {}, set lineWidth(_: number) {},
      set globalAlpha(_: number) {}, set font(_: string) {}, set textAlign(_: string) {}, set textBaseline(_: string) {} };
    return { ctx, blits };
  }
  const withOffscreen = (fn: () => void) => {
    (globalThis as any).OffscreenCanvas = class { width: number; height: number; constructor(w: number, h: number) { this.width = w; this.height = h; }
      getContext() { const c = fakeCtx(this.width, this.height).ctx; c.canvas = this; return c; } };
    try { fn(); } finally { delete (globalThis as any).OffscreenCanvas; }
  };
  const growAscii = (opts: Record<string, unknown>, seed: number) => {
    const e = createDenseFlowEngine({ render: "ascii", ...opts } as any);
    e.init(size, seed, createRichPalette("dark"), style);
    const r = fakeCtx();
    let t = 0, n = 0;
    while (e.describe!().phase === "build-visible" && n < 100000) { e.update(t); e.draw(r.ctx); t += 0.1; n++; }
    return { e, r, n, t };
  };
  test("ASCII: a stable, whole-pixel glyph grid, identical regardless of slice size", () => {
    withOffscreen(() => {
      for (const seed of [1, 2]) {
        const small = growAscii({ workPerUpdate: 150, glyphsPerUpdate: 90, attractors: 2, quietAreas: 1 }, seed);
        const large = growAscii({ workPerUpdate: 50000, glyphsPerUpdate: 50000, attractors: 2, quietAreas: 1 }, seed);
        expect(small.n).toBeGreaterThan(large.n);
        const key = (b: number[][]) => b.map((x) => x.join(",")).sort();
        expect(key(small.r.blits)).toEqual(key(large.r.blits));
        expect(small.r.blits.length).toBeGreaterThan(100);
        const cells = new Set<string>();
        for (const [sx, sy, sw, sh, dx, dy, dw, dh] of small.r.blits) {
          expect([sw, sh, dw, dh]).toEqual([7, 12, 7, 12]);
          expect([0, 12]).toContain(sy); expect(sx % 7).toBe(0); expect(sx / 7).toBeGreaterThan(0); // never the blank glyph
          expect(dx % 7).toBe(0); expect(dy % 12).toBe(0);
          cells.add(`${dx},${dy}`);
        }
        expect(cells.size).toBe(small.r.blits.length); // each cell drawn once: no overdraw, no flicker
      }
    });
  });
  test("ASCII: nothing is redrawn while the image holds", () => {
    withOffscreen(() => {
      const { e, r, t } = growAscii({}, 3);
      const before = r.blits.length;
      for (let k = 1; k < 50; k++) { e.update(t + k * 0.1); e.draw(r.ctx); }
      expect(e.describe!().phase).toBe("hold");
      expect(r.blits.length).toBe(before);
    });
  });
  test("quiet areas thin the lines; attractors change the field", () => {
    const run = (opts: Record<string, number>) => {
      const e = createDenseFlowEngine({ workPerUpdate: 50000, strokePointsPerUpdate: 50000, ...opts });
      e.init(size, 4, createRichPalette("light"), style);
      const r = fakeCtx();
      let t = 0;
      while (e.describe!().phase === "build-visible") { e.update(t); e.draw(r.ctx); t += 0.1; }
      return e.describe!() as any;
    };
    const plain = run({});
    const quiet = run({ quietAreas: 2 });
    const vortex = run({ attractors: 3 });
    expect(quiet.points).toBeLessThan(plain.points);
    expect(vortex.points).not.toBe(plain.points);
    expect([vortex.attractors, quiet.quietAreas]).toEqual([3, 2]);
  });
  test("quiet areas fade to near-empty: spacing widens well beyond the maximum", () => {
    const pts = (opts: Record<string, number>) => {
      const e = createDenseFlowEngine({ workPerUpdate: 50000, strokePointsPerUpdate: 50000, ...opts });
      e.init(size, 6, createRichPalette("light"), style);
      const xs: number[] = [];
      const r = fakeCtx();
      r.ctx.moveTo = r.ctx.lineTo = (x: number, y: number) => { xs.push(x, y); };
      let t = 0;
      while (e.describe!().phase === "build-visible") { e.update(t); e.draw(r.ctx); t += 0.1; }
      return xs;
    };
    const { quiet } = placeFieldFeatures(6, 600, 400, 0, 2);
    const inside = (xs: number[]) => { let n = 0; for (let i = 0; i < xs.length; i += 2) if (quiet.some((q) => Math.hypot(xs[i] - q.x, xs[i + 1] - q.y) < q.sigma * 0.5)) n++; return n; };
    const plain = inside(pts({}));
    const quietPts = inside(pts({ quietAreas: 2 }));
    expect(plain).toBeGreaterThan(200);
    expect(quietPts).toBeLessThan(plain * 0.25);
  });
});
