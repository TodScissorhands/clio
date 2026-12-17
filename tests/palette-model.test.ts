import { afterEach, describe, expect, test } from "bun:test";
import {
  fitShape, firstEnabled, hairline, idleRoot, isFiltering, matchText, moveFocus, nextTimeHint, paletteRoot, parsePaletteQuery,
  rankEntries, resetNextTimeHintsForTests, roomFor, sheetShape, viewStart,
} from "../src/reader/paletteModel";

const label = (text: string) => ({ label: text });

describe("ranking", () => {
  test("exact name, then prefix, then contains, then letters in order", () => {
    const items = ["Fit page", "Page", "Go to page", "Pane", "Spread", "Sparse guide"];
    expect(rankEntries("page", items, label).map(r => r.item)).toEqual(["Page", "Fit page", "Go to page", "Sparse guide"]);
    expect(rankEntries("page", items, label).map(r => r.tier)).toEqual([0, 2, 2, 3]);
    expect(rankEntries("pa", items, label).map(r => r.item)).toEqual(["Page", "Pane", "Fit page", "Go to page", "Sparse guide", "Spread"]);
  });
  test("an alias ranks the entry but marks nothing; the label's match is marked", () => {
    const ranked = rankEntries("bookmarks", [{ label: "Marks", aliases: ["bookmarks"] }, { label: "Add mark" }], item => item);
    expect(ranked).toEqual([{ item: { label: "Marks", aliases: ["bookmarks"] }, tier: 0, ranges: [] }]);
    expect(matchText("the", "Theme")).toEqual({ tier: 1, ranges: [[0, 3]] });
    expect(matchText("lgdk", "Light/dark")).toEqual({ tier: 3, ranges: [[0, 1], [2, 3], [6, 7], [9, 10]] });
    expect(matchText("fit wd", "Fit width")?.tier).toBe(3);
    expect(matchText("zz", "Theme")).toBeNull();
  });
  test("an empty query keeps everything in order", () => {
    expect(rankEntries(" ", ["b", "a"], label).map(r => r.item)).toEqual(["b", "a"]);
  });
});

describe("prefixes", () => {
  test("#, ' and @ open their lists; a bare number is a page", () => {
    expect(parsePaletteQuery("#intro")).toEqual({ kind: "contents", text: "intro" });
    expect(parsePaletteQuery("'warn")).toEqual({ kind: "marks", text: "warn" });
    expect(parsePaletteQuery("@2")).toEqual({ kind: "tabs", text: "2" });
    expect(parsePaletteQuery(" 42 ")).toEqual({ kind: "number", value: 42, text: "42" });
    expect(parsePaletteQuery("4x")).toEqual({ kind: "text", text: "4x" });
    expect(isFiltering(parsePaletteQuery("#"))).toBe(false);
    expect(isFiltering(parsePaletteQuery("#a"))).toBe(true);
    expect(isFiltering(parsePaletteQuery("7"))).toBe(true);
  });
});

describe("the grid", () => {
  test("one rule, filtered or not: up to 7 entries one column of that many rows, more 2 × 7", () => {
    for (const filtered of [false, true]) {
      expect(sheetShape({ count: 3, filtered })).toEqual({ rows: 3, cols: 1 });
      expect(sheetShape({ count: 7, filtered })).toEqual({ rows: 7, cols: 1 });
      expect(sheetShape({ count: 8, filtered })).toEqual({ rows: 7, cols: 2 });
      expect(sheetShape({ count: 14, filtered })).toEqual({ rows: 7, cols: 2 });
      expect(sheetShape({ count: 15, filtered })).toEqual({ rows: 7, cols: 2 });
      expect(sheetShape({ count: 0, filtered })).toEqual({ rows: 1, cols: 1 });
    }
    // Past 14 the two columns slide with the hairline.
    expect(hairline(15, { rows: 7, cols: 2 }, 0)).not.toBeNull();
    expect(hairline(14, { rows: 7, cols: 2 }, 0)).toBeNull();
  });
  test("compact idle lists: at most 3 rows; the root one column, Idle screen and Colors two, Colors sliding", () => {
    expect(sheetShape({ count: 3, filtered: false, compact: "one" })).toEqual({ rows: 3, cols: 1 });
    expect(sheetShape({ count: 6, filtered: false, compact: "two" })).toEqual({ rows: 3, cols: 2 });
    const colors = sheetShape({ count: 10, filtered: false, compact: "two" });
    expect(colors).toEqual({ rows: 3, cols: 2 });
    // Ten themes flow into four columns: the hairline shows, and the view slides one column at a time.
    expect(hairline(10, colors, 0)).toEqual({ left: 0, width: 2 / 4 });
    expect(viewStart(6, 0, 10, colors)).toBe(1);
    expect(viewStart(9, 1, 10, colors)).toBe(2);
    expect(hairline(10, colors, 2)).toEqual({ left: 2 / 4, width: 2 / 4 });
    // Filtered: rows = min(3, matches); one column up to 3 matches, two beyond.
    expect(sheetShape({ count: 1, filtered: true, compact: "two" })).toEqual({ rows: 1, cols: 1 });
    expect(sheetShape({ count: 3, filtered: true, compact: "two" })).toEqual({ rows: 3, cols: 1 });
    expect(sheetShape({ count: 4, filtered: true, compact: "two" })).toEqual({ rows: 3, cols: 2 });
    expect(sheetShape({ count: 2, filtered: true, compact: "one" })).toEqual({ rows: 2, cols: 1 });
    expect(sheetShape({ count: 0, filtered: true, compact: "two" })).toEqual({ rows: 1, cols: 1 });
    // One column when the window has room for only one.
    expect(fitShape(sheetShape({ count: 6, filtered: false, compact: "two" }), roomFor({ width: 300, height: 600, scale: 1 }))).toEqual({ rows: 3, cols: 1 });
    // Every other list keeps its shape.
    expect(sheetShape({ count: 14, filtered: false })).toEqual({ rows: 7, cols: 2 });
  });
  test("down and up flow between columns; left and right jump a column; no wrap", () => {
    expect(moveFocus(6, "down", 20, 7)).toBe(7);
    expect(moveFocus(7, "up", 20, 7)).toBe(6);
    expect(moveFocus(19, "down", 20, 7)).toBe(19);
    expect(moveFocus(0, "up", 20, 7)).toBe(0);
    expect(moveFocus(2, "right", 20, 7)).toBe(9);
    expect(moveFocus(9, "left", 20, 7)).toBe(2);
    expect(moveFocus(2, "left", 20, 7)).toBe(2);
    expect(moveFocus(10, "right", 20, 7)).toBe(17);
    expect(moveFocus(13, "right", 16, 7)).toBe(15); // short last column: its last entry
    expect(moveFocus(15, "right", 16, 7)).toBe(15);
    expect(moveFocus(0, "down", 4, 7, i => i === 1)).toBe(2); // disabled entries are stepped over
    expect(moveFocus(3, "down", 4, 7, i => i === 3)).toBe(3);
    expect(firstEnabled(0, 3, i => i === 0)).toBe(1);
  });
  test("the view slides one column at a time and stops at the ends", () => {
    const shape = { rows: 7, cols: 2 };
    expect(viewStart(13, 0, 48, shape)).toBe(0);
    expect(viewStart(14, 0, 48, shape)).toBe(1);
    expect(viewStart(47, 1, 48, shape)).toBe(5);
    expect(viewStart(34, 5, 48, shape)).toBe(4);
    expect(viewStart(0, 5, 48, shape)).toBe(0);
    expect(viewStart(5, 3, 10, shape)).toBe(0);
  });
  test("the hairline shows only past 14 entries, its segment over the columns in view", () => {
    const shape = { rows: 7, cols: 2 };
    expect(hairline(14, shape, 0)).toBeNull();
    expect(hairline(15, shape, 0)).toEqual({ left: 0, width: 2 / 3 });
    expect(hairline(48, shape, 2)).toEqual({ left: 2 / 7, width: 2 / 7 });
  });
});

describe("fitting the window", () => {
  test("420 × 300 at 16 px chrome: one column, at least three rows", () => {
    const room = roomFor({ width: 420, height: 300, scale: 16 / 11 });
    expect(room.cols).toBe(1);
    const shape = fitShape(sheetShape({ count: 14, filtered: false }), room);
    expect(shape.cols).toBe(1);
    expect(shape.rows).toBeGreaterThanOrEqual(3);
    // Shorter still: fewer rows, never fewer than three.
    expect(fitShape(sheetShape({ count: 14, filtered: false }), roomFor({ width: 420, height: 200, scale: 16 / 11 })).rows).toBe(4);
    expect(fitShape(sheetShape({ count: 14, filtered: false }), roomFor({ width: 420, height: 90, scale: 16 / 11 })).rows).toBe(3);
  });
  test("a wide window keeps 2 × 7 at every chrome size", () => {
    for (const size of [11, 12, 13, 14, 16]) {
      expect(fitShape(sheetShape({ count: 30, filtered: false }), roomFor({ width: 1440, height: 800, scale: size / 11 }))).toEqual({ rows: 7, cols: 2 });
    }
  });
  test("never fewer than three rows; a shorter list keeps its own", () => {
    expect(fitShape({ rows: 7, cols: 2 }, { rows: 1, cols: 2 })).toEqual({ rows: 3, cols: 2 });
    expect(fitShape({ rows: 2, cols: 1 }, { rows: 0, cols: 1 })).toEqual({ rows: 2, cols: 1 });
  });
});

describe("the root", () => {
  const order = ["Open", "Search", "Page", "Contents", "Tabs", "Marks", "Add mark", "Highlights", "Theme", "Size", "View", "Close tab", "Reopen tab", "Light/dark"];
  test("exactly the fourteen commands, in order, for PDF and EPUB", () => {
    expect(paletteRoot("pdf", false).map(entry => entry.label)).toEqual(order);
    expect(paletteRoot("epub", false).map(entry => entry.label)).toEqual(order);
  });
  test("every row shows its direct reading key, the same in both formats", () => {
    const keys = ["Ctrl+O", "/", "g", "t", "b", "M", "m", "", "r", "+ -", "c", "Ctrl+W", "Ctrl+Shift+T", "i"];
    expect(paletteRoot("pdf", false).map(entry => entry.key)).toEqual(keys);
    expect(paletteRoot("epub", false).map(entry => entry.key)).toEqual(keys);
    expect(paletteRoot("pdf", true)[0]!.key).toBe("Cmd+O");
  });
  test("the idle palette is Open, Reopen tab and Idle screen; the reader root never has Idle screen", () => {
    expect(idleRoot(false).map(entry => entry.label)).toEqual(["Open", "Reopen tab", "Idle screen"]);
    expect(idleRoot(false)[2]).toMatchObject({ id: "idle_screen", key: "" });
    for (const kind of ["pdf", "epub"] as const) {
      expect(paletteRoot(kind, false)).toHaveLength(14);
      expect(paletteRoot(kind, false).some(entry => entry.id === "idle_screen")).toBe(false);
    }
  });
});

describe("next-time hint", () => {
  afterEach(resetNextTimeHintsForTests);
  test("once per command per session, only with a key", () => {
    expect(nextTimeHint("page", "g")).toBe("Next time: g");
    expect(nextTimeHint("page", "g")).toBeNull();
    expect(nextTimeHint("search", "/ · Ctrl+F")).toBe("Next time: /");
    expect(nextTimeHint("contents", "")).toBeNull();
  });
});
