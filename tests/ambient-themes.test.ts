import { describe, expect, test } from "bun:test";
import { createRichPalette } from "../src/ambient/core/palette";
import { hexToOklch, mixOklch, oklchToHex, rampAt, rampSamples, themeFor, themeInks, themePalette, THEME_IDS } from "../src/ambient/core/themes";

describe("motion themes", () => {
  test("OKLCH round-trips sRGB colours", () => {
    for (const hex of ["#24152a", "#bc713d", "#93c9cf", "#f6f4e2", "#000000", "#ffffff"]) expect(oklchToHex(hexToOklch(hex))).toBe(hex);
  });

  test("ramps hit their stops and interpolate in OKLCH", () => {
    const embers = themeFor("embers", createRichPalette("dark"));
    expect(rampAt(embers, 0)).toBe("#bc713d");
    expect(rampAt(embers, 0.5)).toBe("#d19a50");
    expect(rampAt(embers, 1)).toBe("#e3c074");
    // Lightness rises monotonically along a light-going ramp.
    const ls = rampSamples(embers, 9).map((c) => hexToOklch(c)[0]);
    for (let i = 1; i < ls.length; i++) expect(ls[i]).toBeGreaterThanOrEqual(ls[i - 1] - 1e-6);
    expect(mixOklch("#515702", "#c9b26a", 0)).toBe("#515702");
  });

  test("inks: spots keep their share, ramp samples split the rest", () => {
    const paper = themeFor("paper", createRichPalette("light"));
    const inks = themeInks(paper, 4);
    expect(inks.colors).toEqual(["#1F1E1A", "#6D9C6D", "#D9CF73"]);
    expect(inks.weights.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 6);
    const embers = themeInks(themeFor("embers", createRichPalette("dark")), 4);
    expect(embers.colors.length).toBe(4);
    expect(embers.weights[3]).toBeCloseTo(0.03, 6);
  });

  test("mono follows the light/dark palette; fixed themes set their own background", () => {
    for (const appearance of ["light", "dark"] as const) {
      const mono = createRichPalette(appearance);
      expect(themePalette(themeFor("mono", mono), mono)).toBe(mono);
    }
    for (const id of THEME_IDS.filter((t) => t !== "mono")) {
      const p = themePalette(themeFor(id, createRichPalette("dark")), createRichPalette("dark"));
      expect(p.background).toBe(themeFor(id, createRichPalette("dark")).background);
    }
  });
});
