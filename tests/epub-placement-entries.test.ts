import { expect, test } from "bun:test";
import { EPUB_WINDOW_ALIASES, epubPlacementEntries, epubPlacementName } from "../src/reader/epubPlacementEntries";
import { rankPalette } from "../src/reader/paletteEntries";

// The palette's EPUB window list (docs/DESIGN.md, Commands and focus).
test("the EPUB window list: Own window, then Main window, the current one marked", () => {
  expect(epubPlacementEntries("window")).toEqual([
    { key: "epub-window:window", label: "Own window", current: true, placement: "window" },
    { key: "epub-window:main", label: "Main window", current: false, placement: "main" },
  ]);
  expect(epubPlacementEntries("main").map(entry => entry.current)).toEqual([false, true]);
});

test("the EPUB window row names where EPUBs open now", () => {
  expect(epubPlacementName("window")).toBe("own");
  expect(epubPlacementName("main")).toBe("main");
});

test("typing finds the EPUB window row by its label and aliases", () => {
  const row = { row: { key: "epub_window", label: "EPUB window" }, run: () => {}, aliases: EPUB_WINDOW_ALIASES };
  const other = { row: { key: "idle_screen", label: "Idle screen" }, run: () => {}, aliases: ["idle"] };
  for (const query of ["epub window", "epub", "main window", "own window"]) {
    expect(rankPalette(query, [other, row])[0]?.row.key).toBe("epub_window");
  }
});
