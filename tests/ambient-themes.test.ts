import { describe, expect, test } from "bun:test";
import { createRichPalette, contrastRatio } from "../src/ambient/core/palette";
import { hexToOklch, METAL_RAMPS, mixOklch, oklchToHex, rampAt, rampSamples, themeFor, themeInks, themePalette, THEME_IDS, type MetalId } from "../src/ambient/core/themes";

const metals = Object.keys(METAL_RAMPS) as MetalId[];

describe("motion themes", () => {
  test("OKLCH round-trips sRGB colours", () => {
    for (const hex of ["#040507", "#8a8e93", "#bd8a55", "#f5f1e9", "#000000", "#ffffff"]) expect(oklchToHex(hexToOklch(hex))).toBe(hex);
  });

  test("OKLCH mixing hits its ends and keeps lightness monotonic", () => {
    expect(mixOklch("#2C190B", "#BD8A55", 0)).toBe("#2c190b");
    expect(mixOklch("#2C190B", "#BD8A55", 1)).toBe("#bd8a55");
    const steel = themeFor("steel", createRichPalette("dark"));
    const ls = rampSamples(steel, 9).map((c) => hexToOklch(c)[0]);
    for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeGreaterThanOrEqual(ls[i - 1] - 1e-6);
    expect(rampAt(steel, 0)).toBe(steel.ramp[0]);
  });

  test("metal themes: darkest stop as background, soft lines, a rare glint", () => {
    for (const id of metals) {
      const theme = themeFor(id, createRichPalette("dark"));
      expect(theme.background).toBe(METAL_RAMPS[id].stops[3]);
      // Calm: the brightest line colour stays well below full contrast with the background.
      const top = rampAt(theme, 1);
      expect(contrastRatio(top, theme.background)).toBeLessThan(contrastRatio(METAL_RAMPS[id].stops[0], theme.background));
      const inks = themeInks(theme, 4);
      expect(inks.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
      expect(inks.weights[inks.weights.length - 1]).toBeCloseTo(0.02, 6);
    }
  });

  test("mono follows the light/dark palette; metal themes set their own background", () => {
    for (const appearance of ["light", "dark"] as const) {
      const mono = createRichPalette(appearance);
      expect(themePalette(themeFor("mono", mono), mono)).toBe(mono);
    }
    expect(THEME_IDS).toContain("graphite");
    expect(themePalette(themeFor("bronze", createRichPalette("light")), createRichPalette("light")).background).toBe("#2C190B");
  });
});
