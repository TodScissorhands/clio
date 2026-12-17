import { describe, expect, test } from "bun:test";
import {
  filterCount, fitSwitcher, initialSwitcherFocus, moveSwitcherFocus, PREVIEW_MIN_HEIGHT, previewPanel, recentEntries, sheetHeight, sheetWidth, switcherEntries, switcherLayout,
  switcherHairline, switcherShape, switcherViewStart,
} from "../src/reader/tabSwitcherModel";
import type { SwitcherInput } from "../src/reader/tabSwitcherModel";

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
    expect(filterCount(2, 15)).toBe("2 of 15 tabs");
    expect(filterCount(1, 1)).toBe("1 of 1 tab");
  });
});

describe("the sheet", () => {
  test("unfiltered it is always 2 × 6, whatever the tab count", () => {
    for (const count of [1, 5, 12, 15, 40]) expect(fitSwitcher(count, false, window)).toEqual({ rows: 6, cols: 2 });
  });
  test("filtering shrinks it: up to six matches are one column, more fill 2 × 6", () => {
    expect(switcherShape(1, true)).toEqual({ rows: 1, cols: 1 });
    expect(switcherShape(6, true)).toEqual({ rows: 6, cols: 1 });
    expect(switcherShape(7, true)).toEqual({ rows: 6, cols: 2 });
    expect(switcherShape(0, true)).toEqual({ rows: 1, cols: 1 });
  });
  test("Recent + 6 rows is the height of the other lists' 7 rows", () => {
    // The Recent line takes one row of the room: the window that holds 7 rows holds Recent + 6.
    const short = { width: 1000, height: 24 + 12 + 7 * 22, scale: 1 };
    expect(fitSwitcher(15, false, short)).toEqual({ rows: 6, cols: 2 });
  });
  test("a small window: one column when two do not fit, fewer rows but never fewer than three", () => {
    expect(fitSwitcher(15, false, { width: 380, height: 700, scale: 1 })).toEqual({ rows: 6, cols: 1 });
    expect(fitSwitcher(15, false, { width: 1000, height: 140, scale: 1 })).toEqual({ rows: 3, cols: 2 });
    expect(fitSwitcher(15, false, { width: 1000, height: 24 + 12 + 22 + 4 * 22, scale: 1 })).toEqual({ rows: 4, cols: 2 });
  });
  test("the hairline shows only past 12 tabs, its segment on the columns in view", () => {
    const shape = { rows: 6, cols: 2 };
    expect(switcherHairline(5, shape, 0)).toBeNull();
    expect(switcherHairline(12, shape, 0)).toBeNull();
    expect(switcherHairline(15, shape, 0)).toEqual({ left: 0, width: 2 / 3 });
    expect(switcherHairline(15, shape, 1)).toEqual({ left: 1 / 3, width: 2 / 3 });
    expect(switcherHairline(40, shape, 5)).toEqual({ left: 5 / 7, width: 2 / 7 });
  });
  test("the preview needs room for the sheet, the 246.4 px panel, their two 1 px rules and the margin", () => {
    expect(sheetWidth(2, 1)).toBe(374);
    expect(sheetWidth(1, 1)).toBe(189);
    const six = { rows: 6, cols: 2 };
    expect(previewPanel(false, six, { width: 1000, scale: 1 })).toBeNull();
    expect(previewPanel(true, six, { width: 1000, scale: 1 })).toEqual({ width: 154 * 1.6, height: 154 });
    expect(previewPanel(true, six, { width: 374 + 1 + 246.4 + 1 + 12, scale: 1 })).not.toBeNull();
    expect(previewPanel(true, six, { width: 374 + 1 + 246.4 + 1 + 11, scale: 1 })).toBeNull();
    expect(previewPanel(true, six, { width: 800, scale: 16 / 11 })).toBeNull();
  });
  test("with the preview on or off, the sheet is 2 × 6 for 1, 6, 7 and 12 tabs", () => {
    for (const count of [1, 6, 7, 12]) {
      expect(switcherLayout(count, false, true, window)).toEqual({ shape: { rows: 6, cols: 2 }, panel: { width: 154 * 1.6, height: 154 } });
      expect(switcherLayout(count, false, false, window)).toEqual({ shape: { rows: 6, cols: 2 }, panel: null });
    }
    // Filtering shrinks the sheet as before; the panel follows its height and hides below 120 px.
    expect(switcherLayout(9, true, true, window)).toEqual({ shape: { rows: 6, cols: 2 }, panel: { width: 154 * 1.6, height: 154 } });
    expect(switcherLayout(5, true, true, window)).toEqual({ shape: { rows: 5, cols: 1 }, panel: { width: 132 * 1.6, height: 132 } });
    expect(switcherLayout(4, true, true, window)).toEqual({ shape: { rows: 4, cols: 1 }, panel: null });
  });
  test("the panel is the sheet's height, flush with it: the picture box is 246.4 × 154 at six rows, no padding", () => {
    // Recent line 22 (its rule inside) and six rows of 22, with no padding above or below: 154.
    expect(sheetHeight(6, 1)).toBe(154);
    expect(previewPanel(true, { rows: 6, cols: 2 }, window)).toEqual({ width: 154 * 1.6, height: sheetHeight(6, 1) });
    const at14 = previewPanel(true, { rows: 6, cols: 2 }, { width: 2000, scale: 14 / 11 })!;
    expect(at14.height).toBeCloseTo(154 * 14 / 11, 9);
    expect(at14.width).toBeCloseTo(154 * 1.6 * 14 / 11, 9);
    // A short window: fewer rows fit, the panel follows the shorter sheet at 16:10 and hides below 120 px.
    const five = fitSwitcher(15, false, { width: 1000, height: 24 + 12 + 22 + 5 * 22, scale: 1 });
    expect(five).toEqual({ rows: 5, cols: 2 });
    expect(previewPanel(true, five, window)).toEqual({ width: 132 * 1.6, height: 132 });
    expect(PREVIEW_MIN_HEIGHT).toBe(120);
    expect(sheetHeight(4, 1)).toBeLessThan(120);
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
  test("5 tabs: one column filled in the fixed sheet, no hairline, no sliding", () => {
    const shape = fitSwitcher(5, false, window);
    expect(shape).toEqual({ rows: 6, cols: 2 });
    expect(switcherHairline(5, shape, 0)).toBeNull();
    expect(moveSwitcherFocus(4 + 4, "down", 4, 5, 6)).toBe(4 + 4);
    expect(moveSwitcherFocus(4 + 2, "right", 4, 5, 6)).toBe(4 + 2);
    expect(switcherViewStart(4 + 4, 4, 0, 5, shape)).toBe(0);
  });
  test("40 tabs: the view slides one column at a time to the seventh column and stops", () => {
    const shape = fitSwitcher(40, false, window);
    let focus = 4, start = 0;
    const starts: number[] = [];
    for (let i = 0; i < 8; i++) {
      focus = moveSwitcherFocus(focus, "right", 4, 40, 6);
      start = switcherViewStart(focus, 4, start, 40, shape);
      starts.push(start);
    }
    expect(starts).toEqual([0, 1, 2, 3, 4, 5, 5, 5]);
    expect(focus).toBe(4 + 36); // the top of the last column (tabs 37–40)
    expect(switcherHairline(40, shape, start)).toEqual({ left: 5 / 7, width: 2 / 7 });
    // Flowing down through all 40 reaches the last tab and stops there.
    let down = 4;
    for (let i = 0; i < 50; i++) down = moveSwitcherFocus(down, "down", 4, 40, 6);
    expect(down).toBe(4 + 39);
    expect(switcherViewStart(down, 4, 0, 40, shape)).toBe(5);
  });
});
