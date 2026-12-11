import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { capToBuffer, CONTOUR_STEP_CSS, contourCanvas, outgrows, sceneExtent, SCENE_STEP_CSS } from "../src/ambient/idle/frame";
import { IDLE_DEFAULTS, IDLE_STYLES, IDLE_THEMES, parseIdleOptions } from "../src/ambient/idle/options";
import { themeLook } from "../src/ambient/idle/streaks";
import { createRichPalette } from "../src/ambient/core/palette";
import { themeFor } from "../src/ambient/core/themes";
import { createDriftField } from "../src/ambient/idle/field";

// Motion v1 idle-screen module (src/ambient/idle): options, the fixed-scene sizing rules and
// the module boundary. No canvas, no WebKit; mount/resize behaviour is measured in WebKitGTK.

describe("idle screen options", () => {
  test("defaults: living contours, Steel, sheen off", () => {
    expect(parseIdleOptions(undefined)).toEqual(IDLE_DEFAULTS);
    expect(IDLE_DEFAULTS.style).toBe("contours");
    expect(IDLE_DEFAULTS.theme).toBe("steel");
    expect(IDLE_DEFAULTS.sheen).toBe(false);
  });

  test("three styles and the ten metal themes", () => {
    expect([...IDLE_STYLES]).toEqual(["contours", "streaks", "stills"]);
    expect(IDLE_THEMES).toHaveLength(10);
    expect(IDLE_THEMES).not.toContain("mono" as never);
  });

  test("input is read as unknown; invalid values take the defaults", () => {
    for (const junk of [null, 42, "contours", [], { style: "video", theme: "mono", sheen: "yes", seed: Number.NaN, settleMs: "5", crossfadeMs: -1 }]) {
      const s = parseIdleOptions(junk);
      expect(s.style).toBe("contours");
      expect(s.theme).toBe("steel");
      expect(s.sheen).toBe(false);
    }
    expect(parseIdleOptions({ crossfadeMs: -1 }).crossfadeMs).toBe(0);
    expect(parseIdleOptions({ style: "stills", theme: "copper", sheen: true, seed: 7, settleMs: 0 })).toMatchObject({ style: "stills", theme: "copper", sheen: true, seed: 7, settleMs: 0 });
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

  test("streaks take the theme's colours", () => {
    const theme = themeFor("steel", createRichPalette("dark"));
    const look = themeLook(theme, { particles: 100, speed: 28, trail: 2.5, width: 1 });
    expect(look.background).toBe(theme.background);
    expect(look.weights.reduce((x, y) => x + y, 0)).toBeCloseTo(1, 6);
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
    for (const f of files) expect(f).toMatch(/^src\/ambient\/(idle|core)\/|^src\/ambient\/engines\/(flowCurves|types)\.ts$/);
  });

  test("registers no input listeners", () => {
    for (const name of readdirSync(idleDir)) {
      const source = readFileSync(join(idleDir, name), "utf8");
      expect(source).not.toMatch(/addEventListener\("(key|pointer|mouse|wheel|touch|click|focus)/);
    }
  });
});
