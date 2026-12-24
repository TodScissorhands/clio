import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { METAL_RAMPS, contrast, mixOklch, quietTone, sheetGround } from "../src/ambient/core/themes";
import { parseHex } from "../src/ambient/core/palette";

const css = readFileSync(join(import.meta.dir, "../src/reader/Reader.css"), "utf8");
const hex = (rgb: number[]) => `#${rgb.map(c => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
/** `color` at `share` over `ground`, as CSS mixes it in sRGB. */
const over = (color: string, ground: string, share: number) => hex(parseHex(color).map((c, i) => c * share + parseHex(ground)[i]! * (1 - share)));

describe("palette and footer text over every metal theme", () => {
  for (const [id, { stops }] of Object.entries(METAL_RAMPS)) {
    const ground = sheetGround(stops), quiet = quietTone(stops);
    const label = over(stops[0], ground, 0.85), focused = over(stops[2], ground, 0.45);
    test(`${id}: keys and asleep names read at 3:1 and stay quieter than the labels`, () => {
      expect(contrast(quiet, ground)).toBeGreaterThanOrEqual(3);
      expect(contrast(quiet, "#000000")).toBeGreaterThanOrEqual(3);
      expect(contrast(label, ground) / contrast(quiet, ground)).toBeGreaterThan(1.8);
      // In the footer an awake name is stop 2.
      expect(contrast(stops[1], "#000000") / contrast(quiet, "#000000")).toBeGreaterThan(1.7);
    });
    test(`${id}: the focused row's key is stop 2, at 4.5:1`, () => {
      expect(contrast(stops[1], focused)).toBeGreaterThanOrEqual(4.5);
    });
  }
  test("a ramp whose stop 3 already reads keeps it", () => {
    expect(quietTone(METAL_RAMPS.silver.stops)).toBe(METAL_RAMPS.silver.stops[2]);
    expect(quietTone(METAL_RAMPS.graphite.stops)).not.toBe(METAL_RAMPS.graphite.stops[2]);
    expect(mixOklch("#3A3E43", "#8A8E93", 0).toLowerCase()).toBe("#3a3e43");
  });
  test("the stylesheet uses what is measured here", () => {
    expect(css).toContain(`--palette-quiet: var(--tab-quiet, ${quietTone(METAL_RAMPS.steel.stops)})`);
    expect(css).toContain("background: color-mix(in srgb, var(--palette-s4) 30%, #000)");
    expect(css).toMatch(/\.command-row\[data-focused="true"\] \{\s*background: color-mix\(in srgb, var\(--palette-s3\) 45%, transparent\)/);
    expect(css).toMatch(/\.command-row\[data-focused="true"\] \.command-shortcut \{\s*color: var\(--palette-s2\)/);
    expect(css).toMatch(/\.command-shortcut \{[^}]*color: var\(--palette-quiet\)/);
  });
});
