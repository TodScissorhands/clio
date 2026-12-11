import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { capToBuffer, CONTOUR_STEP_CSS, contourCanvas, outgrows, sceneExtent, SCENE_STEP_CSS } from "../src/ambient/idle/frame";
import { IDLE_DEFAULTS, IDLE_LIBRARY, IDLE_STYLES, IDLE_THEMES, parseIdleOptions } from "../src/ambient/idle/options";
import { hairLook, themeLook } from "../src/ambient/idle/streaks";
import { stillKey, STILL_VERSION, validStoredStill } from "../src/ambient/idle/stillCache";
import { createScheduler } from "../src/ambient/core/scheduler";
import { createRichPalette } from "../src/ambient/core/palette";
import { themeFor } from "../src/ambient/core/themes";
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

  test("library: Moving (contours, streaks, hair) and Still (dense flow), each named and described; ten metal themes", () => {
    expect([...IDLE_STYLES]).toEqual(["contours", "streaks", "hair", "dense"]);
    expect(IDLE_LIBRARY.filter((e) => e.group === "Moving").map((e) => e.id)).toEqual(["contours", "streaks", "hair"]);
    expect(IDLE_LIBRARY.filter((e) => e.group === "Still").map((e) => e.id)).toEqual(["dense"]);
    for (const e of IDLE_LIBRARY) {
      expect(e.name.length).toBeGreaterThan(2);
      expect(e.description.length).toBeGreaterThan(20);
    }
    expect(IDLE_THEMES).toHaveLength(10);
    expect(IDLE_THEMES).not.toContain("mono" as never);
    expect(parseIdleOptions({ theme: "mono" }).theme).toBe("steel");
    expect(parseIdleOptions({ style: "stills" }).style).toBe("contours"); // the Hobbs still left the library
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

  test("the scene for stateful styles covers the screen, whatever the window size", () => {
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

  test("contour canvas grows at once in steps, shrinks only when allowed", () => {
    const a = contourCanvas({ width: 1000, height: 700 }, null, false);
    expect(a).toEqual({ width: 1024, height: 768 });
    // Small changes inside the step: no resize at all.
    expect(contourCanvas({ width: 1010, height: 760 }, a, false)).toEqual(a);
    // Growth: next step at once.
    expect(contourCanvas({ width: 1100, height: 700 }, a, false)).toEqual({ width: 1280, height: 768 });
    // Shrinking waits for the debounced call.
    expect(contourCanvas({ width: 500, height: 400 }, a, false)).toEqual(a);
    expect(contourCanvas({ width: 500, height: 400 }, a, true)).toEqual({ width: 512, height: 512 });
    expect(a.width % CONTOUR_STEP_CSS).toBe(0);
  });

  test("drawing buffers stay within the device limit", () => {
    expect(capToBuffer({ width: 6000, height: 3000 }, 2, 8192)).toEqual({ width: 4096, height: 3000 });
  });

  test("a larger drift field repeats a smaller one where they overlap", () => {
    const small = createDriftField(3, 320, 160);
    const large = createDriftField(3, 960, 480);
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

  test("streaks and hair take the theme's colours", () => {
    const theme = themeFor("steel", createRichPalette("dark"));
    for (const look of [themeLook(theme, { particles: 100, speed: 28, trail: 2.5, width: 1 }), hairLook(theme, 100)]) {
      expect(look.background).toBe(theme.background);
      expect(look.weights.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 6);
    }
    expect(hairLook(theme, 100).trail).toBeGreaterThan(themeLook(theme, { particles: 100, speed: 28, trail: 2.5, width: 1 }).trail);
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
