import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hueStops } from "../src/ambient/core/coverHue";
import { METAL_RAMPS, contrast, focusFill, hexToOklch, keyTone, mixOklch, quietTone, rampVariables, sheetGround } from "../src/ambient/core/themes";
import { parseHex } from "../src/ambient/core/palette";

const source = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");
const css = source("reader/Reader.css");
const hex = (rgb: number[]) => `#${rgb.map(c => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
/** `color` at `share` over `ground`, as CSS mixes it in sRGB. */
const over = (color: string, ground: string, share: number) => hex(parseHex(color).map((c, i) => c * share + parseHex(ground)[i]! * (1 - share)));

/** What every ramp must hold, metal or book. */
function reads(stops: readonly string[]) {
  const ground = sheetGround(stops), quiet = quietTone(stops);
  const label = over(stops[0]!, ground, 0.85), focused = focusFill(stops);
  // Keys and asleep names read at 3:1 and stay quieter than the labels.
  expect(contrast(quiet, ground)).toBeGreaterThanOrEqual(3);
  expect(contrast(label, ground) / contrast(quiet, ground)).toBeGreaterThan(1.8);
  // In the footer an awake name, the page number and `:` are stop 2.
  expect(contrast(stops[1]!, ground)).toBeGreaterThanOrEqual(4.5);
  expect(contrast(stops[1]!, ground) / contrast(quiet, ground)).toBeGreaterThan(1.7);
  // The lit tab in the footer: its name on the fill.
  expect(contrast(stops[0]!, focused)).toBeGreaterThanOrEqual(4.5);
  // The focused row's key, and the lit tab's number and flag.
  expect(contrast(keyTone(stops), focused)).toBeGreaterThanOrEqual(4.5);
}

describe("the error colour", () => {
  const error = source("index.css").match(/--clio-error: (#[0-9a-f]{6});/)![1]!;
  const ramps = [...Object.values(METAL_RAMPS).map(({ stops }) => stops), ...Array.from({ length: 360 }, (_, hue) => hueStops(hue))];
  test("reads on every metal's and every book's ground", () => {
    for (const stops of ramps) expect(contrast(error, sheetGround(stops))).toBeGreaterThanOrEqual(4.5);
  });
  test("is far stronger than any text of a metal or a book", () => {
    for (const stops of ramps) for (const text of [stops[0]!, stops[1]!, quietTone(stops), keyTone(stops)]) {
      expect(hexToOklch(error)[1] / hexToOklch(text)[1]).toBeGreaterThan(1.6);
    }
  });
  test("is one token, wherever an error shows", () => {
    expect(css).toMatch(/\.error-banner \{[^}]*background: var\(--tab-ground, #000\);\s*color: var\(--clio-error\)/);
    expect(css).toMatch(/\.status-editor \.status-feedback\.message-error \{\s*color: var\(--clio-error\)/);
    expect(source("reader/ReaderStatus.css")).toMatch(/\.message-text\.message-error \{\s*color: var\(--clio-error\)/);
    for (const path of ["App.css", "reader/Reader.css", "reader/ReaderStatus.css", "epub/FoliateReader.css"]) expect(source(path)).not.toMatch(/--danger|--error/);
  });
});

describe("palette and footer text over every metal theme and every book's hue", () => {
  for (const [id, { stops }] of Object.entries(METAL_RAMPS)) test(`${id} reads`, () => reads(stops));
  test("all 360 hues read", () => { for (let hue = 0; hue < 360; hue++) reads(hueStops(hue)); });
  test("the focused row's key is stop 2 where that reads, and raised only where it does not", () => {
    const raised = Object.entries(METAL_RAMPS).filter(([, { stops }]) => keyTone(stops) !== stops[1]).map(([id]) => id);
    expect(raised.length).toBeLessThan(Object.keys(METAL_RAMPS).length);
    for (const id of ["bronze", "copper", "platinum", "gold"]) expect(raised).toContain(id);
  });
  test("the ground is stop 4 at 60 % in black, near black", () => {
    expect(sheetGround(METAL_RAMPS.steel.stops)).toBe(over(METAL_RAMPS.steel.stops[3], "#000000", 0.6));
    expect(rampVariables("steel")["--tab-ground"]).toBe(sheetGround(METAL_RAMPS.steel.stops));
  });
  test("a ramp whose stop 3 already reads keeps it", () => {
    expect(quietTone(METAL_RAMPS.silver.stops)).toBe(METAL_RAMPS.silver.stops[2]);
    expect(quietTone(METAL_RAMPS.graphite.stops)).not.toBe(METAL_RAMPS.graphite.stops[2]);
    expect(mixOklch("#3A3E43", "#8A8E93", 0).toLowerCase()).toBe("#3a3e43");
  });
  test("the stylesheet uses what is measured here", () => {
    expect(css).toContain(`--palette-quiet: var(--tab-quiet, ${quietTone(METAL_RAMPS.steel.stops)})`);
    // The line under a footer input is the footer's own colour.
    expect(css).toMatch(/\.status-input:focus-visible \{[^}]*border-bottom: 1px solid var\(--tab-s2, /);
    // One ground, from themes.ts: nothing mixes its own.
    expect(css).toContain("--palette-ground: var(--tab-ground, #000)");
    expect(css.match(/background: var\(--palette-ground\)/g)).toHaveLength(3);
    for (const path of ["reader/Reader.css", "reader/ReaderStatus.css", "workspace/TabChrome.css"]) expect(source(path)).not.toMatch(/color-mix\([^;]*#000/);
    expect(source("reader/ReaderStatus.css")).toContain("background: var(--tab-ground, #000)");
    expect(source("workspace/TabChrome.css").match(/var\(--tab-ground, #000\)/g)).toHaveLength(2);
    // Every quiet text in the footer: sleeping names, and tab numbers, flags and ranges.
    expect(source("workspace/TabChrome.css")).toMatch(/\.tab-name\.is-asleep \{\s*color: var\(--tab-quiet, currentColor\)/);
    expect(source("workspace/TabChrome.css")).toMatch(/\.tab-index,\s*\.tab-flag,\s*\.tab-range \{\s*color: var\(--tab-quiet, currentColor\)/);
    // One fill for the palette's focused row and the footer's lit tab.
    expect(css).toContain(`--palette-fill: var(--tab-fill, ${focusFill(METAL_RAMPS.steel.stops)})`);
    expect(css).toMatch(/\.command-row\[data-focused="true"\] \{\s*background: var\(--palette-fill\)/);
    expect(source("workspace/TabChrome.css")).toMatch(/\.tab-list \.is-lit \{[^}]*background: var\(--tab-fill, /);
    expect(source("workspace/TabChrome.css")).toMatch(/\.tab-list \.is-lit > \.tab-index,\s*\.tab-list \.is-lit > \.tab-flag \{\s*color: var\(--tab-key, currentColor\)/);
    expect(css).toMatch(/\.command-row\[data-focused="true"\] \.command-shortcut \{\s*color: var\(--palette-key\)/);
    expect(css).toMatch(/\.command-shortcut \{[^}]*color: var\(--palette-quiet\)/);
  });
});
