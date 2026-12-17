import { describe, expect, test } from "bun:test";
import {
  filterCount, fitSwitcher, initialSwitcherFocus, moveSwitcherFocus, PREVIEW_MIN_HEIGHT, previewPanel, recentEntries, recentLimit, sheetHeight, sheetWidth, SWITCHER_ROWS, switcherEntries, switcherLayout,
  switcherHairline, switcherShape, switcherViewStart,
} from "../src/reader/tabSwitcherModel";
import type { SwitcherInput } from "../src/reader/tabSwitcherModel";
import { THUMB_HEIGHT, THUMB_WIDTH } from "../src/workspace/tabPicture";

// The palette's tab switcher (docs/DESIGN.md, Document tabs): Recent over a
// fixed 2 × 6 grid of the tabs in tab order, filled column by column.
const NAMES = ["Bringhurst", "Technical English", "Envisioning Information", "Structure and Interpretation", "Middlemarch",
  "Typographie", "Gödel, Escher, Bach", "Ulysses", "Bauhaus", "Mrs Dalloway"];
function tabs(count: number, active = Math.min(7, count - 1)): SwitcherInput {
  return {
    tabs: Array.from({ length: count }, (_, i) => ({ id: 100 + i, name: `${NAMES[i % 10]}${i >= 10 ? ` ${Math.floor(i / 10) + 1}` : ""}`, awake: i < 4, page: i + 1 })),
    activeId: 100 + active,
    previousId: 100 + Math.max(0, active - 1),
    recent: [100 + Math.max(0, active - 1), 100 + active, 102, 100, 101, 103],
  };
}
const window = { width: 1000, height: 700, scale: 1 };
const ids = (entries: { id: number }[]) => entries.map(entry => entry.id - 100);

describe("entries", () => {
  test("every tab in tab order, numbered from 1, with * on the current and - on the previous", () => {
    const entries = switcherEntries(tabs(15), "");
    expect(entries.map(entry => entry.number)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(entries[7]!.flag).toBe("*");
    expect(entries[6]!.flag).toBe("-");
    expect(entries.filter(entry => entry.flag).length).toBe(2);
    // Asleep tabs are marked; the current tab is never asleep.
    expect(entries[5]!.asleep).toBe(true);
    expect(entries[7]!.asleep).toBe(false);
    expect(entries[1]!.asleep).toBe(false);
  });
  test("digits filter by number prefix, anything else by title, and tab order is kept", () => {
    expect(switcherEntries(tabs(15), "1").map(entry => entry.number)).toEqual([1, 10, 11, 12, 13, 14, 15]);
    expect(switcherEntries(tabs(15), "12").map(entry => entry.number)).toEqual([12]);
    expect(switcherEntries(tabs(40), "3").map(entry => entry.number)).toEqual([3, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39]);
    const middle = switcherEntries(tabs(15), "middlemarch");
    expect(middle.map(entry => entry.number)).toEqual([5, 15]);
    expect(middle[0]!.ranges).toEqual([[0, 11]]);
    expect(switcherEntries(tabs(15), "zzz")).toEqual([]);
  });
  test("Recent: up to four recently used tabs, never the current one, hidden while filtering", () => {
    expect(ids(recentEntries(tabs(15), ""))).toEqual([6, 2, 0, 1]);
    expect(recentEntries(tabs(15), "ul")).toEqual([]);
    expect(ids(recentEntries(tabs(5, 4), ""))).toEqual([3, 2, 0, 1]);
    // Three over one column, four over two.
    expect(recentLimit(1)).toBe(3);
    expect(recentLimit(2)).toBe(4);
    expect(ids(recentEntries(tabs(15), "", recentLimit(1)))).toEqual([6, 2, 0]);
    expect(filterCount(2, 15)).toBe("2 of 15 tabs");
    expect(filterCount(1, 1)).toBe("1 of 1 tab");
  });
});

describe("the sheet", () => {
  test("7 rows under Recent: one column up to 7 open tabs, two past 7, whatever the preview", () => {
    expect(SWITCHER_ROWS).toBe(7);
    for (const count of [1, 5, 7]) expect(fitSwitcher(count, false, window)).toEqual({ rows: 7, cols: 1 });
    for (const count of [8, 14, 15, 40]) expect(fitSwitcher(count, false, window)).toEqual({ rows: 7, cols: 2 });
    for (const count of [7, 8]) expect(switcherLayout(count, false, true, window).shape).toEqual(switcherLayout(count, false, false, window).shape);
  });
  test("filtering: up to seven matches are one column of that many rows, more fill 2 × 7", () => {
    expect(switcherShape(1, true)).toEqual({ rows: 1, cols: 1 });
    expect(switcherShape(7, true)).toEqual({ rows: 7, cols: 1 });
    expect(switcherShape(8, true)).toEqual({ rows: 7, cols: 2 });
    expect(switcherShape(0, true)).toEqual({ rows: 1, cols: 1 });
  });
  test("the Recent line takes one row of the room; without it the rows get it", () => {
    const short = { width: 1000, height: 24 + 12 + 7 * 22, scale: 1 };
    expect(fitSwitcher(15, false, short)).toEqual({ rows: 6, cols: 2 });
    expect(fitSwitcher(15, false, short, false)).toEqual({ rows: 7, cols: 2 });
    expect(fitSwitcher(15, false, { width: 1000, height: 24 + 12 + 8 * 22, scale: 1 })).toEqual({ rows: 7, cols: 2 });
  });
  test("a small window: one column when two do not fit, fewer rows but never fewer than three", () => {
    expect(fitSwitcher(15, false, { width: 380, height: 700, scale: 1 })).toEqual({ rows: 7, cols: 1 });
    expect(fitSwitcher(15, false, { width: 1000, height: 140, scale: 1 })).toEqual({ rows: 3, cols: 2 });
    expect(fitSwitcher(15, false, { width: 1000, height: 24 + 12 + 22 + 4 * 22, scale: 1 })).toEqual({ rows: 4, cols: 2 });
  });
  test("the hairline shows only past 14 tabs, its segment on the columns in view", () => {
    const shape = { rows: 7, cols: 2 };
    expect(switcherHairline(5, shape, 0)).toBeNull();
    expect(switcherHairline(14, shape, 0)).toBeNull();
    expect(switcherHairline(15, shape, 0)).toEqual({ left: 0, width: 2 / 3 });
    expect(switcherHairline(15, shape, 1)).toEqual({ left: 1 / 3, width: 2 / 3 });
    expect(switcherHairline(40, shape, 4)).toEqual({ left: 4 / 6, width: 2 / 6 });
  });
  test("the preview needs room for the sheet, the 281.6 px panel, their two 1 px rules and the margin", () => {
    expect(sheetWidth(2, 1)).toBe(374);
    expect(sheetWidth(1, 1)).toBe(189);
    const seven = { rows: 7, cols: 2 };
    expect(previewPanel(false, seven, { width: 1000, scale: 1 })).toBeNull();
    expect(previewPanel(true, seven, { width: 1000, scale: 1 })).toEqual({ width: 176 * 1.6, height: 176 });
    expect(previewPanel(true, seven, { width: 374 + 1 + 281.6 + 1 + 12, scale: 1 })).not.toBeNull();
    expect(previewPanel(true, seven, { width: 374 + 1 + 281.6 + 1 + 11, scale: 1 })).toBeNull();
    expect(previewPanel(true, { rows: 7, cols: 1 }, { width: 189 + 1 + 281.6 + 1 + 12, scale: 1 })).not.toBeNull();
    expect(previewPanel(true, seven, { width: 800, scale: 16 / 11 })).toBeNull();
  });
  test("the panel is the sheet's height, flush with it: Recent + 7 rows = 176, the picture box 281.6 × 176, the tab picture's size", () => {
    // Recent line 22 (its rule inside) and seven rows of 22, no padding: 176.
    expect(sheetHeight(7, 1)).toBe(176);
    expect(sheetHeight(7, 1, false)).toBe(154);
    // The tab picture is drawn at this panel's size (rounded up), so it is never shown larger than drawn.
    expect(THUMB_HEIGHT).toBe(sheetHeight(SWITCHER_ROWS, 1));
    expect(THUMB_WIDTH).toBe(Math.ceil(sheetHeight(SWITCHER_ROWS, 1) * 1.6));
    for (const count of [1, 7, 8, 15]) expect(switcherLayout(count, false, true, window).panel).toEqual({ width: 176 * 1.6, height: 176 });
    const at14 = previewPanel(true, { rows: 7, cols: 2 }, { width: 2000, scale: 14 / 11 })!;
    expect(at14.height).toBeCloseTo(176 * 14 / 11, 9);
    expect(at14.width).toBeCloseTo(176 * 1.6 * 14 / 11, 9);
    // Filtering (no Recent line) and short windows: the panel follows the sheet at 16:10, hiding below 120 px.
    expect(switcherLayout(9, true, true, window, false)).toEqual({ shape: { rows: 7, cols: 2 }, panel: { width: 154 * 1.6, height: 154 } });
    expect(switcherLayout(5, true, true, window, false)).toEqual({ shape: { rows: 5, cols: 1 }, panel: null });
    const five = fitSwitcher(15, false, { width: 1000, height: 24 + 12 + 22 + 5 * 22, scale: 1 });
    expect(five).toEqual({ rows: 5, cols: 2 });
    expect(previewPanel(true, five, window)).toEqual({ width: 132 * 1.6, height: 132 });
    expect(PREVIEW_MIN_HEIGHT).toBe(120);
    expect(previewPanel(true, { rows: 4, cols: 2 }, window)).toBeNull();
  });
});

describe("movement with 15 tabs (Recent holds 4)", () => {
  const R = 4, N = 15, rows = 6;
  const move = (from: number, ...directions: ("up" | "down" | "left" | "right")[]) =>
    directions.reduce((focus, direction) => moveSwitcherFocus(focus, direction, R, N, rows), from);
  test("focus starts on the first Recent tab (the previous one); filtering starts on the first match", () => {
    const input = tabs(15);
    expect(initialSwitcherFocus(recentEntries(input, ""), switcherEntries(input, ""), input.activeId, false)).toBe(0);
    expect(initialSwitcherFocus([], switcherEntries(input, ""), input.activeId, false)).toBe(7);
    expect(initialSwitcherFocus([], switcherEntries(input, "u"), input.activeId, true)).toBe(0);
  });
  test("↓ and ↑ flow from the bottom of a column to the top of the next, and back", () => {
    expect(move(R + 5, "down")).toBe(R + 6);
    expect(move(R + 6, "up")).toBe(R + 5);
    expect(move(R + 14, "down")).toBe(R + 14);
  });
  test("← and → jump a column; past the last column focus stops (no wrap)", () => {
    expect(move(R + 1, "right")).toBe(R + 7);
    expect(move(R + 7, "right")).toBe(R + 13);
    expect(move(R + 13, "right")).toBe(R + 13);
    expect(move(R + 10, "right")).toBe(R + 14);
    expect(move(R + 7, "left")).toBe(R + 1);
    expect(move(R + 1, "left")).toBe(R + 1);
  });
  test("↑ from the first entry enters Recent, where ← → move and ↓ leaves", () => {
    expect(move(R, "up")).toBe(0);
    expect(move(0, "right", "right", "right", "right")).toBe(3);
    expect(move(3, "left")).toBe(2);
    expect(move(0, "left", "up")).toBe(0);
    expect(move(2, "down")).toBe(R);
    // Only the very first entry leads up into Recent.
    expect(move(R + 6, "up")).toBe(R + 5);
  });
  test("without Recent (filtering) ↑ from the first entry stays", () => {
    expect(moveSwitcherFocus(0, "up", 0, 7, 6)).toBe(0);
  });
  test("the view slides by one column to keep focus in view and stops at the ends", () => {
    const shape = { rows: 6, cols: 2 };
    expect(switcherViewStart(R + 13, R, 0, N, shape)).toBe(1);
    expect(switcherViewStart(R + 7, R, 1, N, shape)).toBe(1);
    expect(switcherViewStart(R + 1, R, 1, N, shape)).toBe(0);
    // On Recent the view stays put.
    expect(switcherViewStart(0, R, 1, N, shape)).toBe(1);
  });
});

describe("5 and 40 tabs", () => {
  test("5 tabs: one column of 7 rows, three Recent tabs, no hairline, no sliding", () => {
    const shape = fitSwitcher(5, false, window);
    expect(shape).toEqual({ rows: 7, cols: 1 });
    expect(recentLimit(shape.cols)).toBe(3);
    expect(switcherHairline(5, shape, 0)).toBeNull();
    expect(moveSwitcherFocus(3 + 4, "down", 3, 5, 7)).toBe(3 + 4);
    expect(moveSwitcherFocus(3 + 2, "right", 3, 5, 7)).toBe(3 + 2);
    expect(switcherViewStart(3 + 4, 3, 0, 5, shape)).toBe(0);
  });
  test("40 tabs: the view slides one column at a time to the sixth column and stops", () => {
    const shape = fitSwitcher(40, false, window);
    expect(shape).toEqual({ rows: 7, cols: 2 });
    let focus = 4, start = 0;
    const starts: number[] = [];
    for (let i = 0; i < 8; i++) {
      focus = moveSwitcherFocus(focus, "right", 4, 40, 7);
      start = switcherViewStart(focus, 4, start, 40, shape);
      starts.push(start);
    }
    expect(starts).toEqual([0, 1, 2, 3, 4, 4, 4, 4]);
    expect(focus).toBe(4 + 35); // the top of the last column (tabs 36–40)
    expect(switcherHairline(40, shape, start)).toEqual({ left: 4 / 6, width: 2 / 6 });
    // Flowing down through all 40 reaches the last tab and stops there.
    let down = 4;
    for (let i = 0; i < 50; i++) down = moveSwitcherFocus(down, "down", 4, 40, 7);
    expect(down).toBe(4 + 39);
    expect(switcherViewStart(down, 4, 0, 40, shape)).toBe(4);
  });
});
