import { describe, expect, test } from "bun:test";
import { METAL_RAMPS, hexToOklch, rampVariables, sheetGround } from "../src/ambient/core/themes";
import { chromeVariables, hueSize, hueStops, isHue, strongestHue } from "../src/ambient/core/coverHue";

type Rgba = [number, number, number, number?];
/** A picture of `count` pixels, each colour repeated as often as asked. */
const picture = (...parts: [Rgba, number][]) => {
  const data = parts.flatMap(([[r, g, b, a = 255], times]) => Array.from({ length: times }, () => [r, g, b, a]).flat());
  return { width: data.length / 4, height: 1, data };
};
const hueOf = (hex: string) => Math.round((hexToOklch(hex)[2] * 180 / Math.PI + 360) % 360);
const RED: Rgba = [200, 30, 30], BLUE: Rgba = [40, 70, 190], WHITE: Rgba = [255, 255, 255], GREY: Rgba = [120, 120, 122];
const near = (a: number | null, b: number) => a !== null && Math.min(Math.abs(a - b), 360 - Math.abs(a - b)) <= 2;

describe("the hue of a cover", () => {
  test("one strong colour gives its hue", () => {
    expect(near(strongestHue(picture([RED, 100])), hueOf("#c81e1e"))).toBe(true);
    expect(near(strongestHue(picture([BLUE, 30], [WHITE, 70])), hueOf("#2846be"))).toBe(true);
  });
  test("of two colours the one with more chroma in all wins", () => {
    expect(near(strongestHue(picture([RED, 40], [BLUE, 60])), hueOf("#2846be"))).toBe(true);
    expect(near(strongestHue(picture([RED, 60], [BLUE, 40])), hueOf("#c81e1e"))).toBe(true);
    // A large pale area against a small strong one.
    expect(near(strongestHue(picture([[222, 205, 180], 60], [RED, 40])), hueOf("#c81e1e"))).toBe(true);
  });
  test("near hues count together, also across 0", () => {
    const pinks = strongestHue(picture([[214, 60, 130], 30], [[214, 60, 110], 30], [BLUE, 35]));
    expect(near(pinks, hueOf("#d63c78"))).toBe(true);
    for (let hue = 0; hue < 360; hue += 7) {
      const [, middle] = hueStops(hue);
      expect(near(strongestHue(picture([[1, 3, 5].map(at => parseInt(middle!.slice(at, at + 2), 16)) as Rgba, 50])), hue)).toBe(true);
    }
  });
  test("grey, white, a tiny coloured logo, transparent and no pixels give none", () => {
    expect(strongestHue(picture([GREY, 100]))).toBeNull();
    expect(strongestHue(picture([WHITE, 100]))).toBeNull();
    expect(strongestHue(picture([RED, 7], [WHITE, 93]))).toBeNull();
    expect(strongestHue(picture([RED, 8], [WHITE, 92]))).not.toBeNull();
    expect(strongestHue(picture([[200, 30, 30, 0], 100]))).toBeNull();
    expect(strongestHue(picture())).toBeNull();
  });
  test("a picture is read small and whole, never enlarged", () => {
    expect(hueSize(1600, 2400)).toEqual({ width: 32, height: 48 });
    expect(hueSize(3000, 1000)).toEqual({ width: 32, height: 11 });
    expect(hueSize(500, 5000)).toEqual({ width: 5, height: 48 });
    expect(hueSize(10, 12)).toEqual({ width: 10, height: 12 });
  });
  test("a hue is a whole degree from 0 to 359", () => {
    expect([0, 359, 12].every(isHue)).toBe(true);
    for (const bad of [-1, 360, 1.5, NaN, "12", null, undefined]) expect(isHue(bad)).toBe(false);
  });
  test("a book's colour, else the idle metal", () => {
    expect(chromeVariables(null, "bronze")).toEqual(rampVariables("bronze"));
    expect(chromeVariables(200, "bronze")["--tab-ground"]).toBe(sheetGround(hueStops(200)));
    expect(chromeVariables(null, "steel")["--tab-ground"]).toBe(sheetGround(METAL_RAMPS.steel.stops));
  });
});
