import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { capToBuffer, outgrows, sceneExtent, SCENE_STEP_CSS } from "../src/ambient/idle/frame";
import { IDLE_DEFAULTS, IDLE_LIBRARY, IDLE_STYLES, IDLE_THEMES, parseIdleOptions } from "../src/ambient/idle/options";
import { HAIR_MARGIN, hairLook } from "../src/ambient/idle/hair";
import { stillKey, STILL_VERSION, validStoredStill } from "../src/ambient/idle/stillCache";
import { createScheduler } from "../src/ambient/core/scheduler";
import { createLayerFade, SHOWN_MARGIN_MS } from "../src/ambient/idle/crossfade";
import { createRichPalette } from "../src/ambient/core/palette";
import { themeFor } from "../src/ambient/core/themes";
import { createRng } from "../src/ambient/core/rng";
import { createDriftField } from "../src/ambient/idle/field";

// Motion v1 idle-screen module (src/ambient/idle): options, the fixed-scene sizing rules and
// the module boundary. No canvas, no WebKit; mount/resize behaviour is measured in WebKitGTK.

describe("idle screen options", () => {
  test("defaults: living contours, Steel, a 3-minute settle, no sheen option", () => {
    expect(parseIdleOptions(undefined)).toEqual(IDLE_DEFAULTS);
    expect(IDLE_DEFAULTS.style).toBe("contours");
    expect(IDLE_DEFAULTS.theme).toBe("steel");
    expect(IDLE_DEFAULTS.settleMs).toBe(180_000);
    expect(IDLE_DEFAULTS.maxFps).toBe(30);
    expect(parseIdleOptions({ maxFps: 60 }).maxFps).toBe(60);
    expect(parseIdleOptions({ maxFps: 500 }).maxFps).toBe(60);
    expect(parseIdleOptions({ maxFps: "60" }).maxFps).toBe(30);
    expect("sheen" in IDLE_DEFAULTS).toBe(false);
    expect("sheen" in parseIdleOptions({ sheen: true })).toBe(false);
  });

  test("library: Moving (contours, hair) and Still (dense flow), each named and described; five metal themes", () => {
    expect([...IDLE_STYLES]).toEqual(["contours", "hair", "dense"]);
    expect(IDLE_LIBRARY.filter((e) => e.group === "Moving").map((e) => e.id)).toEqual(["contours", "hair"]);
    expect(IDLE_LIBRARY.filter((e) => e.group === "Still").map((e) => e.id)).toEqual(["dense"]);
    for (const e of IDLE_LIBRARY) {
      expect(e.name.length).toBeGreaterThan(2);
      expect(e.description.length).toBeGreaterThan(20);
    }
    expect(IDLE_THEMES).toHaveLength(5);
    expect(IDLE_THEMES).not.toContain("mono" as never);
    expect(parseIdleOptions({ theme: "mono" }).theme).toBe("steel");
    // The five removed before v0.1 become their nearest one.
    expect(["titanium", "aluminum", "platinum", "gold", "brass"].map((theme) => parseIdleOptions({ theme }).theme)).toEqual(["graphite", "silver", "silver", "bronze", "bronze"]);
    expect(parseIdleOptions({ style: "stills" }).style).toBe("contours"); // the Hobbs still left the library
    expect(parseIdleOptions({ style: "streaks" }).style).toBe("contours"); // so did Streaks, before v0.1
  });

  test("input is read as unknown; invalid values take the defaults", () => {
    for (const junk of [null, 42, "contours", [], { style: "video", theme: "mono", seed: Number.NaN, settleMs: "5", crossfadeMs: -1, reducedMotion: "sometimes" }]) {
      const s = parseIdleOptions(junk);
      expect(s.style).toBe("contours");
      expect(s.theme).toBe("steel");
      expect(s.reducedMotion).toBe("system");
    }
    expect(parseIdleOptions({ crossfadeMs: -1 }).crossfadeMs).toBe(0);
    expect(parseIdleOptions({ style: "hair", theme: "copper", seed: 7, settleMs: 0, reducedMotion: "reduce" })).toMatchObject({ style: "hair", theme: "copper", seed: 7, settleMs: 0, reducedMotion: "reduce" });
  });
});

describe("window as a frame onto a fixed scene", () => {
  const screen = { width: 1920, height: 1080 };

  test("the scene for every style covers the screen, whatever the window size", () => {
    for (const host of [{ width: 300, height: 200 }, { width: 1000, height: 700 }, { width: 1920, height: 1080 }]) {
      const e = sceneExtent(host, screen);
      expect(e.width).toBeGreaterThanOrEqual(1920);
      expect(e.height).toBeGreaterThanOrEqual(1080);
      expect(e.width % SCENE_STEP_CSS).toBe(0);
      expect(outgrows(host, e)).toBe(false);
    }
  });

  test("only a window larger than the screen needs more scene", () => {
    const e = sceneExtent({ width: 800, height: 600 }, screen);
    expect(outgrows({ width: 2600, height: 900 }, e)).toBe(true);
    const grown = sceneExtent({ width: 2600, height: 900 }, e);
    expect(grown.width).toBeGreaterThanOrEqual(2600);
    expect(grown.height).toBe(e.height); // never shrinks the other axis
  });

  test("contours use the screen-sized scene too: growing or dragging within the screen needs no larger canvas", () => {
    // Mounted half-width; then full screen, edge and corner drags, and back: one extent for all.
    const extent = sceneExtent({ width: 960, height: 1080 }, screen);
    expect(extent).toEqual({ width: 1920, height: 1088 });
    for (let i = 0; i <= 30; i++) {
      expect(outgrows({ width: 960 + 32 * i, height: 1080 }, extent)).toBe(false);
      expect(outgrows({ width: 800 + 37 * i, height: 500 + 19 * i }, extent)).toBe(false);
    }
    // At 2× device pixels the buffer is 3840×2176, inside the 8192 limit: nothing is cut.
    expect(capToBuffer(extent, 2)).toEqual(extent);
  });

  test("drawing buffers stay within the device limit", () => {
    expect(capToBuffer({ width: 6000, height: 3000 }, 2, 8192)).toEqual({ width: 4096, height: 3000 });
  });

  test("a larger drift field repeats a smaller one where they overlap", () => {
    const shape = hairLook(themeFor("steel", createRichPalette("dark")), 1).field;
    const small = createDriftField(3, 320, 160, shape, HAIR_MARGIN);
    const large = createDriftField(3, 960, 480, shape, HAIR_MARGIN);
    small.reset(12.5, 1);
    large.reset(12.5, 1);
    small.update(12.9);
    large.update(12.9);
    const a = new Float32Array(2), b = new Float32Array(2);
    for (const [x, y] of [[0, 0], [100.5, 37], [300, 150]]) {
      expect(small.sample(x, y, a)).toBe(true);
      expect(large.sample(x, y, b)).toBe(true);
      expect(b[0]).toBeCloseTo(a[0], 6);
      expect(b[1]).toBeCloseTo(a[1], 6);
    }
  });

  test("hair's current never closes into an eye, all through its drift", () => {
    const { field: shape } = hairLook(themeFor("steel", createRichPalette("dark")), 1);
    const field = createDriftField(1, 1920, 1080, shape, HAIR_MARGIN);
    const turn = (from: number, to: number) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
    let eyes = 0;
    for (let t = 0; t < 360; t += 30) {
      field.reset(t, 1);
      field.update(t);
      const angle = (row: number, col: number) => Math.atan2(field.vy[row * field.cols + col], field.vx[row * field.cols + col]);
      for (let row = 0; row < field.rows - 1; row++) {
        for (let col = 0; col < field.cols - 1; col++) {
          const a = angle(row, col), b = angle(row, col + 1), c = angle(row + 1, col + 1), d = angle(row + 1, col);
          if (Math.abs(turn(a, b) + turn(b, c) + turn(c, d) + turn(d, a)) > 3) eyes++;
        }
      }
    }
    expect(eyes).toBe(0);
  });

  test("hair's strands stay spread out: the current never herds them into a line", () => {
    const look = hairLook(themeFor("steel", createRichPalette("dark")), 1);
    const W = 1280, H = 720, dt = 0.2, n = 12000;
    const rng = createRng(5);
    for (const seed of [1, 2]) {
      const field = createDriftField(seed, W, H, look.field, HAIR_MARGIN);
      field.reset(0, look.drift);
      const v = new Float32Array(2);
      const place = () => [rng() * (W + 2 * HAIR_MARGIN) - HAIR_MARGIN, rng() * (H + 2 * HAIR_MARGIN) - HAIR_MARGIN];
      const strands = Array.from({ length: n }, () => {
        const life = look.life[0] + rng() * (look.life[1] - look.life[0]);
        return { at: place(), life, left: rng() * life };
      });
      for (let t = dt; t <= 90; t += dt) {
        field.update(t);
        for (const s of strands) {
          s.left -= dt;
          if (s.left <= 0) { s.at = place(); s.left = s.life; }
          else if (field.sample(s.at[0], s.at[1], v)) { s.at[0] += v[0] * look.speed * dt; s.at[1] += v[1] * look.speed * dt; }
        }
      }
      const cells = new Array(16 * 9).fill(0);
      for (const { at: [x, y] } of strands) if (x >= 0 && y >= 0 && x < W && y < H) cells[Math.floor(y / 80) * 16 + Math.floor(x / 80)]++;
      const mean = cells.reduce((a, b) => a + b) / cells.length;
      // The field this replaced reached 3 to 8 times the mean.
      expect(Math.max(...cells) / mean).toBeLessThan(2.3);
    }
  });

  test("hair takes the theme's colours", () => {
    const theme = themeFor("steel", createRichPalette("dark"));
    const look = hairLook(theme, 100);
    expect(look.background).toBe(theme.background);
    expect(look.weights.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 6);
  });
});

describe("settle easing", () => {
  test("eases in after a wake, holds, then eases out to a stop at the settle time", async () => {
    const { artSpeed, EASE_IN_MS, EASE_OUT_MS } = await import("../src/ambient/idle/index");
    const settle = 180;
    expect(artSpeed(0, 0, settle)).toBe(0);
    expect(artSpeed(EASE_IN_MS / 2000, 0, settle)).toBeCloseTo(0.5, 6);
    expect(artSpeed(EASE_IN_MS / 1000, 0, settle)).toBe(1);
    expect(artSpeed(100, 0, settle)).toBe(1);
    expect(artSpeed(settle + EASE_OUT_MS / 2000, 0, settle)).toBeCloseTo(0.5, 6);
    expect(artSpeed(settle + EASE_OUT_MS / 1000, 0, settle)).toBe(0);
    // A wake while moving does not dip: it eases from the current speed.
    expect(artSpeed(0, 0.8, settle)).toBeCloseTo(0.8, 6);
    // Monotonic both ways, no jumps.
    let prev = 0;
    for (let s = 0; s <= 2; s += 0.01) { const v = artSpeed(s, 0, settle); expect(v).toBeGreaterThanOrEqual(prev - 1e-9); prev = v; }
    for (let s = settle; s <= settle + 5; s += 0.01) { const v = artSpeed(s, 0, settle); expect(v).toBeLessThanOrEqual(prev + 1e-9); prev = v; }
    expect(artSpeed(1e6, 0, Infinity)).toBe(1); // settleMs 0: never settles
  });
});

describe("holding still on battery", () => {
  test("eases out from the speed it had, holds, and hands the speed back", async () => {
    const { createHold, EASE_OUT_MS } = await import("../src/ambient/idle/index");
    const end = EASE_OUT_MS / 1000;
    const hold = createHold();
    expect(hold.limit(1, 0.7)).toBe(0.7); // plugged in: the art's own speed
    expect(hold.want(true, 0.7)).toBe(false);
    expect(hold.limit(10, 1)).toBeCloseTo(0.7, 6); // no step at the start, even if the art's own speed rises
    let previous = 0.7;
    for (let t = 10; t < 10 + end; t += 0.033) {
      hold.want(true, previous); // asked again on every frame: still the same ease-out
      const speed = hold.limit(t, 1);
      expect(speed).toBeLessThanOrEqual(previous + 1e-9);
      expect(hold.held).toBe(false);
      previous = speed;
    }
    expect(hold.limit(10 + end, 1)).toBe(0);
    expect(hold.held).toBe(true);
    expect(hold.want(false, 0)).toBe(true);
    expect(hold.held).toBe(false);
    expect(hold.want(false, 0)).toBe(false);
    expect(hold.limit(20, 0.3)).toBe(0.3);
  });

  test("standing still already, it holds at once; a settle in between still ends at zero", async () => {
    const { createHold } = await import("../src/ambient/idle/index");
    const mounted = createHold();
    mounted.want(true, 0);
    expect(mounted.limit(0, 0.9)).toBe(0);
    expect(mounted.held).toBe(true);
    const settling = createHold();
    settling.want(true, 1);
    settling.limit(0, 1);
    expect(settling.limit(0.5, 0.1)).toBe(0.1);
  });
});

describe("still cache", () => {
  test("keys separate style, theme, size, resolution and seed, and carry the version", () => {
    const base = { style: "dense", theme: "steel", width: 1920, height: 1088, pixelsPerCss: 2, seed: 1 };
    const key = stillKey(base);
    expect(key.startsWith(`v${STILL_VERSION}:`)).toBe(true);
    for (const change of [{ theme: "gold" }, { width: 2560 }, { height: 1600 }, { pixelsPerCss: 1 }, { seed: 2 }, { style: "other" }]) expect(stillKey({ ...base, ...change })).not.toBe(key);
    expect(stillKey({ ...base })).toBe(key);
  });

  test("stored records are validated as unknown", () => {
    const key = "v1:dense:steel:1920x1088@1:1";
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    expect(validStoredStill({ key, blob: png, at: 1 }, key)).toBe(png);
    for (const bad of [null, 7, "x", {}, { key, blob: "not a blob" }, { key: "other", blob: png }, { key, blob: new Blob([], { type: "image/png" }) }, { key, blob: new Blob(["x"], { type: "text/html" }) }]) {
      expect(validStoredStill(bad, key)).toBeNull();
    }
  });
});

describe("frame-paced scheduler", () => {
  /** Display frames every `refreshMs`; timers fire at their due time between frames. */
  function rafEnv(refreshMs: number) {
    let clock = 0;
    const frames = new Map<number, () => void>();
    const timers = new Map<number, { at: number; cb: () => void }>();
    let id = 1;
    let rafCallbacks = 0;
    const env = {
      now: () => clock,
      requestFrame: (cb: () => void) => { frames.set(id, cb); return id++; },
      cancelFrame: (n: number) => { frames.delete(n); },
      setTimer: (cb: () => void, ms: number) => { timers.set(id, { at: clock + ms, cb }); return id++; },
      clearTimer: (n: number) => { timers.delete(n); },
      document: { visibilityState: "visible", hasFocus: () => true, addEventListener() {}, removeEventListener() {} },
      window: { addEventListener() {}, removeEventListener() {} },
      matchMedia: () => null,
    };
    let vsync = 0;
    const advance = (n: number) => {
      for (let i = 0; i < n; i++) {
        vsync += refreshMs;
        for (;;) {
          const due = [...timers.entries()].filter(([, t]) => t.at <= vsync).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          timers.delete(due[0]);
          clock = Math.max(clock, due[1].at);
          due[1].cb();
        }
        clock = vsync;
        const pending = [...frames.entries()];
        frames.clear();
        rafCallbacks += pending.length;
        for (const [, cb] of pending) cb();
      }
    };
    return { env, advance, rafCallbacks: () => rafCallbacks };
  }

  test("draws on every frame at 60 Hz, every 2nd at 120 Hz, every 3rd at 144 Hz, and skipped frames cost no wakeups", () => {
    for (const [hz, divisor] of [[60, 1], [120, 2], [144, 3]] as const) {
      const { env, advance, rafCallbacks } = rafEnv(1000 / hz);
      const times: number[] = [];
      const s = createScheduler({ updateHz: 60, framePaced: { maxFps: 60 }, settleMs: Infinity, reducedMotion: "no-preference", pauseOnBlur: false, onFrame: (t) => times.push(t), onStill() {} }, env);
      s.start();
      advance(hz * 2);
      expect(s.getState().frameDivisor).toBe(divisor);
      const late = times.slice(-20);
      const gaps = late.slice(1).map((t, i) => Math.round((t - late[i]) * 1000 * 100) / 100);
      for (const g of gaps) expect(g).toBeCloseTo((1000 / hz) * divisor, 1);
      // After the warm-up, one rAF callback per drawn frame (a timer covers the skipped ones).
      const before = rafCallbacks(), drawn = times.length;
      advance(hz);
      expect(rafCallbacks() - before).toBe(times.length - drawn);
      expect(times.length - drawn).toBeCloseTo(hz / divisor, -1);
      s.dispose();
    }
  });

  test("without frame pacing the lab's capped rate is unchanged", () => {
    const { env } = rafEnv(1000 / 60);
    const s = createScheduler({ updateHz: 15, settleMs: Infinity, reducedMotion: "no-preference", pauseOnBlur: false, onFrame() {}, onStill() {} }, env);
    s.start();
    expect(s.getState().frameDivisor).toBe(0);
    s.dispose();
  });
});

describe("idle screen pausing", () => {
  test("blur does not stop the frames; hidden stops them; visible resumes", async () => {
    const { idleSchedulerOptions } = await import("../src/ambient/idle/index");
    expect(idleSchedulerOptions().pauseOnBlur).toBe(false);
    let clock = 0, id = 1, focused = true;
    const frames = new Map<number, () => void>();
    const timers = new Map<number, { at: number; cb: () => void }>();
    const listeners = new Map<string, () => void>();
    const document = {
      visibilityState: "visible",
      hasFocus: () => focused,
      addEventListener: (type: string, cb: () => void) => { listeners.set(type, cb); },
      removeEventListener() {},
    };
    const env = {
      now: () => clock,
      requestFrame: (cb: () => void) => { frames.set(id, cb); return id++; },
      cancelFrame: (n: number) => { frames.delete(n); },
      setTimer: (cb: () => void, ms: number) => { timers.set(id, { at: clock + ms, cb }); return id++; },
      clearTimer: (n: number) => { timers.delete(n); },
      document,
      window: { addEventListener: (type: string, cb: () => void) => { listeners.set(type, cb); }, removeEventListener() {} },
      matchMedia: () => null,
    };
    /** One second of 60 Hz display frames. */
    const second = () => {
      for (let i = 0; i < 60; i++) {
        const vsync = clock + 1000 / 60;
        for (;;) {
          const due = [...timers.entries()].filter(([, t]) => t.at <= vsync).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          timers.delete(due[0]);
          clock = Math.max(clock, due[1].at);
          due[1].cb();
        }
        clock = vsync;
        const pending = [...frames.values()];
        frames.clear();
        for (const cb of pending) cb();
      }
    };
    let count = 0;
    const s = createScheduler({ updateHz: 30, framePaced: { maxFps: 30 }, settleMs: Infinity, reducedMotion: "no-preference", ...idleSchedulerOptions(), onFrame: () => count++, onStill() {} }, env);
    s.start();
    const framesIn = () => { const from = count; second(); return count - from; };
    expect(framesIn()).toBeGreaterThan(20);
    // Another window takes focus: the art keeps moving.
    focused = false; listeners.get("blur")!();
    expect(s.getState().running).toBe(true);
    expect(framesIn()).toBeGreaterThan(20);
    // Hidden (workspace switched away, minimised): zero frames.
    document.visibilityState = "hidden"; listeners.get("visibilitychange")!();
    expect(s.getState().running).toBe(false);
    expect(framesIn()).toBe(0);
    // Shown again, still unfocused: it resumes.
    document.visibilityState = "visible"; listeners.get("visibilitychange")!();
    expect(s.getState().running).toBe(true);
    expect(framesIn()).toBeGreaterThan(20);
    s.dispose();
  });
});

describe("unfocused settle", () => {
  /** A fake window: a clock, timers and 60 Hz display frames, and blur/focus/visibility events. */
  function fakeWindow() {
    let clock = 0, id = 1;
    const frames = new Map<number, () => void>();
    const timers = new Map<number, { at: number; cb: () => void }>();
    const listeners = new Map<string, () => void>();
    const document = {
      visibilityState: "visible",
      focused: true,
      hasFocus() { return this.focused; },
      addEventListener: (type: string, cb: () => void) => { listeners.set(type, cb); },
      removeEventListener() {},
    };
    const env = {
      now: () => clock,
      requestFrame: (cb: () => void) => { frames.set(id, cb); return id++; },
      cancelFrame: (n: number) => { frames.delete(n); },
      setTimer: (cb: () => void, ms: number) => { timers.set(id, { at: clock + ms, cb }); return id++; },
      clearTimer: (n: number) => { timers.delete(n); },
      document,
      window: { addEventListener: (type: string, cb: () => void) => { listeners.set(type, cb); }, removeEventListener() {} },
      matchMedia: () => null,
    };
    /** Let `ms` of display frames pass (to the nearest frame). */
    const advance = (ms: number) => {
      const end = clock + ms;
      while (clock < end - 1e-6) {
        const vsync = Math.min(end, clock + 1000 / 60);
        for (;;) {
          const due = [...timers.entries()].filter(([, t]) => t.at <= vsync).sort((a, b) => a[1].at - b[1].at)[0];
          if (!due) break;
          timers.delete(due[0]);
          clock = Math.max(clock, due[1].at);
          due[1].cb();
        }
        clock = vsync;
        const pending = [...frames.values()];
        frames.clear();
        for (const cb of pending) cb();
      }
    };
    const blur = () => { document.focused = false; listeners.get("blur")!(); };
    const focus = () => { document.focused = true; listeners.get("focus")!(); };
    const hide = () => { document.visibilityState = "hidden"; listeners.get("visibilitychange")!(); };
    const show = () => { document.visibilityState = "visible"; listeners.get("visibilitychange")!(); };
    return { env, advance, blur, focus, hide, show };
  }
  const SETTLE = 180_000, BLUR = 30_000;
  function scheduler(w: ReturnType<typeof fakeWindow>, extra: { settleMs?: number; blurSettleMs?: number } = {}) {
    let refocused = 0;
    const s = createScheduler({ updateHz: 30, settleMs: extra.settleMs ?? SETTLE, blurSettleMs: "blurSettleMs" in extra ? extra.blurSettleMs : BLUR, reducedMotion: "no-preference", pauseOnBlur: false, onFrame() {}, onStill() {}, onRefocus: () => { refocused++; } }, w.env);
    s.start();
    return { s, refocused: () => refocused, settled: () => s.getState().reasons.includes("settled") };
  }

  test("the idle screen settles 30 s after the blur, then eases out as at the normal settle", async () => {
    const { idleSchedulerOptions, UNFOCUSED_SETTLE_MS, EASE_OUT_MS, artSpeed } = await import("../src/ambient/idle/index");
    expect(UNFOCUSED_SETTLE_MS).toBe(30_000);
    expect(idleSchedulerOptions()).toEqual({ pauseOnBlur: false, blurSettleMs: UNFOCUSED_SETTLE_MS + EASE_OUT_MS });
    // The art's ease-out starts at the scheduler's settle point less the ease-out: 30 s after a blur at 10 s.
    expect(artSpeed(39.9, 1, (10_000 + UNFOCUSED_SETTLE_MS) / 1000)).toBe(1);
    expect(artSpeed(40 + EASE_OUT_MS / 1000, 1, (10_000 + UNFOCUSED_SETTLE_MS) / 1000)).toBe(0);
  });

  test("blur, then 30 s: settled", () => {
    const w = fakeWindow(), { s, settled } = scheduler(w);
    w.advance(10_000);
    w.blur();
    expect(s.getState().settleAtMs).toBeCloseTo(10_000 + BLUR, -2);
    w.advance(BLUR - 200);
    expect(settled()).toBe(false);
    expect(s.getState().running).toBe(true);
    w.advance(400);
    expect(settled()).toBe(true);
    expect(s.getState().running).toBe(false);
    s.dispose();
  });

  test("blur, then focus at 20 s: not settled, and the normal settle starts over", () => {
    const w = fakeWindow(), { s, settled, refocused } = scheduler(w);
    w.advance(60_000);
    w.blur();
    w.advance(20_000);
    w.focus();
    expect(refocused()).toBe(1);
    expect(s.getState().settleAtMs).toBe(SETTLE);
    expect(s.getState().activeSinceWakeMs).toBeLessThan(50);
    w.advance(BLUR + 10_000);
    expect(settled()).toBe(false);
    // The full normal period from the focus, not from the start.
    w.advance(SETTLE - (BLUR + 10_000) - 200);
    expect(settled()).toBe(false);
    w.advance(400);
    expect(settled()).toBe(true);
    s.dispose();
  });

  test("blur with less than 30 s of the normal settle left: it settles at the normal time", () => {
    const w = fakeWindow(), { s, settled } = scheduler(w, { settleMs: 60_000 });
    w.advance(50_000);
    w.blur();
    expect(s.getState().settleAtMs).toBe(60_000);
    w.advance(10_000 - 200);
    expect(settled()).toBe(false);
    w.advance(400);
    expect(settled()).toBe(true);
    s.dispose();
  });

  test("focus after the unfocused settle wakes it; a wake while unfocused restarts the 30 s", () => {
    const w = fakeWindow(), { s, settled, refocused } = scheduler(w);
    w.blur();
    w.advance(BLUR + 1000);
    expect(settled()).toBe(true);
    // Input while unfocused (pointer over the window) wakes it for another 30 s.
    s.wake();
    expect(settled()).toBe(false);
    w.advance(BLUR - 200);
    expect(settled()).toBe(false);
    w.advance(400);
    expect(settled()).toBe(true);
    w.focus();
    expect(refocused()).toBe(1);
    expect(settled()).toBe(false);
    expect(s.getState().running).toBe(true);
    w.advance(5000);
    expect(settled()).toBe(false);
    s.dispose();
  });

  test("unfocused at start counts from the start; hidden still stops frames at once and the countdown waits", () => {
    const w = fakeWindow();
    w.env.document.focused = false;
    const { s, settled } = scheduler(w);
    expect(s.getState().settleAtMs).toBe(BLUR);
    w.advance(10_000);
    w.hide();
    expect(s.getState().running).toBe(false);
    w.advance(60_000);
    expect(settled()).toBe(false);
    w.show();
    expect(s.getState().running).toBe(true);
    // Running time, as for the normal settle: 20 s of the countdown are left.
    w.advance(BLUR - 10_000 - 200);
    expect(settled()).toBe(false);
    w.advance(400);
    expect(settled()).toBe(true);
    s.dispose();
  });

  test("without blurSettleMs, blur and focus change nothing about settling", () => {
    const w = fakeWindow(), { s, settled, refocused } = scheduler(w, { settleMs: 60_000, blurSettleMs: undefined });
    w.blur();
    expect(s.getState().settleAtMs).toBe(60_000);
    w.advance(40_000);
    w.focus();
    expect(refocused()).toBe(0);
    w.advance(20_000 + 200);
    expect(settled()).toBe(true);
    s.dispose();
  });
});

describe("crossfade", () => {
  /** A fake clock for the layer stack's timers. */
  function fakeTimers() {
    let clock = 0, id = 1;
    const timers = new Map<number, { at: number; cb: () => void }>();
    return {
      timers: { set: (cb: () => void, ms: number) => { timers.set(id, { at: clock + ms, cb }); return id++; }, clear: (n: unknown) => { timers.delete(n as number); } },
      advance(ms: number) {
        const end = clock + ms;
        for (;;) {
          const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((x, y) => x[1].at - y[1].at)[0];
          if (!due) break;
          timers.delete(due[0]);
          clock = due[1].at;
          due[1].cb();
        }
        clock = end;
      },
    };
  }
  function layer(name: string, log: string[]) {
    let ready = false;
    return {
      name, el: { style: { transition: "", opacity: "0" }, offsetWidth: 0 },
      ready: () => ready, makeReady() { ready = true; },
      dispose: () => log.push(`dispose ${name}`), shown: () => log.push(`shown ${name}`),
    };
  }

  test("the first show fades in over crossfadeMs (3000 ms); a setTheme rebuild over settingsCrossfadeMs (400 ms)", () => {
    expect(IDLE_DEFAULTS.crossfadeMs).toBe(3000);
    expect(IDLE_DEFAULTS.settingsCrossfadeMs).toBe(400);
    const log: string[] = [];
    const clock = fakeTimers();
    const fade = createLayerFade<ReturnType<typeof layer>>(clock.timers, () => false);
    // First show: waits for ready(), then fades in over 3000 ms.
    const first = layer("steel", log);
    fade.begin(first, IDLE_DEFAULTS.crossfadeMs);
    expect(fade.promote()).toBeNull();
    first.makeReady();
    expect(fade.promote()).toBe(3000);
    expect(first.el.style).toEqual({ transition: "opacity 3000ms linear", opacity: "1" });
    clock.advance(3000 + SHOWN_MARGIN_MS);
    expect(log).toEqual(["shown steel"]);
    // A palette pick (setTheme that rebuilds): the new layer fades in over 400 ms, the old one
    // is disposed when that fade ends; the whole change is done within 400 ms.
    const next = layer("gold", log);
    fade.begin(next, IDLE_DEFAULTS.settingsCrossfadeMs);
    next.makeReady();
    expect(fade.promote()).toBe(400);
    expect(next.el.style.transition).toBe("opacity 400ms linear");
    expect(fade.current).toBe(next);
    expect(fade.outgoingCount).toBe(1);
    clock.advance(399);
    expect(log).toEqual(["shown steel"]);
    clock.advance(1);
    expect(log).toEqual(["shown steel", "dispose steel"]);
    expect(fade.outgoingCount).toBe(0);
    clock.advance(SHOWN_MARGIN_MS);
    expect(log.at(-1)).toBe("shown gold");
    fade.dispose();
  });

  test("a new still for a grown window keeps crossfadeMs; under reduced motion every change is instant", () => {
    const log: string[] = [];
    const clock = fakeTimers();
    let reduced = false;
    const fade = createLayerFade<ReturnType<typeof layer>>(clock.timers, () => reduced);
    const a = layer("a", log), b = layer("b", log), c = layer("c", log);
    fade.begin(a, 3000); a.makeReady(); fade.promote();
    fade.begin(b, IDLE_DEFAULTS.crossfadeMs); b.makeReady();
    expect(fade.promote()).toBe(3000);
    clock.advance(3000);
    expect(log).toContain("dispose a");
    reduced = true;
    fade.begin(c, IDLE_DEFAULTS.settingsCrossfadeMs); c.makeReady();
    expect(fade.promote()).toBe(0);
    expect(c.el.style.transition).toBe("");
    expect(log).toContain("dispose b");
    fade.dispose();
  });

  test("a layer still building is replaced by the next pick; settingsCrossfadeMs is validated like crossfadeMs", () => {
    const log: string[] = [];
    const fade = createLayerFade<ReturnType<typeof layer>>(fakeTimers().timers, () => false);
    const a = layer("a", log), b = layer("b", log);
    fade.begin(a, 400);
    fade.begin(b, 400);
    expect(log).toEqual(["dispose a"]);
    expect(fade.incoming).toBe(b);
    fade.dispose();
    expect(parseIdleOptions({ settingsCrossfadeMs: 250 }).settingsCrossfadeMs).toBe(250);
    expect(parseIdleOptions({ settingsCrossfadeMs: -5 }).settingsCrossfadeMs).toBe(0);
    expect(parseIdleOptions({ settingsCrossfadeMs: 1e9 }).settingsCrossfadeMs).toBe(10_000);
    expect(parseIdleOptions({ settingsCrossfadeMs: "fast" }).settingsCrossfadeMs).toBe(400);
  });
});

describe("idle screen module boundary", () => {
  const root = resolve(import.meta.dir, "..");
  const idleDir = join(root, "src/ambient/idle");

  /** Every file reachable from the module entry through relative imports. */
  function closure(entry: string): string[] {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const source = readFileSync(file, "utf8");
      for (const m of source.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gm)) {
        const spec = m[1];
        if (!spec.startsWith(".")) throw new Error(`${relative(root, file)} imports a package: ${spec}`);
        visit(resolve(dirname(file), spec.endsWith(".ts") ? spec : `${spec}.ts`).replace(/\/index\.ts\.ts$/, "/index.ts"));
      }
    };
    visit(entry);
    return [...seen].map((f) => relative(root, f));
  }

  test("imports no packages, no lab code and no reader code", () => {
    const files = closure(join(idleDir, "index.ts"));
    expect(files).toContain("src/ambient/idle/layers.ts");
    for (const f of files) expect(f).toMatch(/^src\/ambient\/(idle|core)\/|^src\/ambient\/engines\/(denseFlow|types)\.ts$/);
    // No sheen ramps, no Canvas 2D particles, no lab contours or Hobbs stills in the module.
    for (const gone of ["src/ambient/core/metalRamps.ts", "src/ambient/engines/flowCurves.ts", "src/ambient/lab/stream/earthParticles.ts", "src/ambient/lab/stream/contours.ts"]) expect(files).not.toContain(gone);
  });

  test("registers no input listeners", () => {
    for (const name of readdirSync(idleDir)) {
      const source = readFileSync(join(idleDir, name), "utf8");
      expect(source).not.toMatch(/addEventListener\("(key|pointer|mouse|wheel|touch|click|focus)/);
    }
  });
});
