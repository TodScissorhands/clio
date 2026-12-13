import { describe, expect, test } from "bun:test";
import {
  filterCount, fitSwitcher, initialSwitcherFocus, moveSwitcherFocus, CAPTION_GAP, CAPTION_LINE, PREVIEW_WIDTH, previewFits, previewPictureBox, previewSheetWidth, recentEntries, sheetWidth, switcherEntries, switcherLayout,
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
    const short = { width: 1000, height: 24 + 12 + 6 + 7 * 22, scale: 1 };
    expect(fitSwitcher(15, false, short)).toEqual({ rows: 6, cols: 2 });
  });
  test("a small window: one column when two do not fit, fewer rows but never fewer than three", () => {
    expect(fitSwitcher(15, false, { width: 380, height: 700, scale: 1 })).toEqual({ rows: 6, cols: 1 });
    expect(fitSwitcher(15, false, { width: 1000, height: 150, scale: 1 })).toEqual({ rows: 3, cols: 2 });
    expect(fitSwitcher(15, false, { width: 1000, height: 24 + 12 + 6 + 22 + 4 * 22, scale: 1 })).toEqual({ rows: 4, cols: 2 });
  });
  test("the hairline shows only past 12 tabs, its segment on the columns in view", () => {
    const shape = { rows: 6, cols: 2 };
    expect(switcherHairline(5, shape, 0)).toBeNull();
    expect(switcherHairline(12, shape, 0)).toBeNull();
    expect(switcherHairline(15, shape, 0)).toEqual({ left: 0, width: 2 / 3 });
    expect(switcherHairline(15, shape, 1)).toEqual({ left: 1 / 3, width: 2 / 3 });
    expect(switcherHairline(40, shape, 5)).toEqual({ left: 5 / 7, width: 2 / 7 });
  });
  test("the preview needs room for the columns and 198 px beside them (8 + 184 + 6)", () => {
    expect(PREVIEW_WIDTH).toBe(198);
    expect(sheetWidth(2, 1)).toBe(374);
    expect(previewSheetWidth(2, 1)).toBe(374 - 6 + 198);
    expect(previewSheetWidth(1, 1)).toBe(189 - 6 + 198);
    expect(previewFits(false, 2, { width: 1000, scale: 1 })).toBe(false);
    expect(previewFits(true, 2, { width: 1000, scale: 1 })).toBe(true);
    expect(previewFits(true, 2, { width: 566 + 12, scale: 1 })).toBe(true);
    expect(previewFits(true, 2, { width: 566 + 11, scale: 1 })).toBe(false);
    expect(previewFits(true, 2, { width: 700, scale: 16 / 11 })).toBe(false);
  });
  test("with the preview on, six tabs or fewer take one column, seven or more two", () => {
    const window = { width: 1000, height: 700, scale: 1 };
    for (const [count, cols] of [[1, 1], [6, 1], [7, 2], [12, 2]] as const) {
      expect(switcherLayout(count, false, true, window)).toEqual({ shape: { rows: 6, cols }, preview: true });
      // Off: the fixed 2 × 6 sheet, whatever the count.
      expect(switcherLayout(count, false, false, window)).toEqual({ shape: { rows: 6, cols: 2 }, preview: false });
    }
    // Filtered: the usual filtered shape, the preview beside it.
    expect(switcherLayout(2, true, true, window)).toEqual({ shape: { rows: 2, cols: 1 }, preview: true });
    expect(switcherLayout(9, true, true, window)).toEqual({ shape: { rows: 6, cols: 2 }, preview: true });
    // One column and the preview need 381 + 12 px: at 393 it shows, at 392 the usual shape returns, without it.
    expect(switcherLayout(4, false, true, { width: 393, height: 700, scale: 1 })).toEqual({ shape: { rows: 6, cols: 1 }, preview: true });
    expect(switcherLayout(4, false, true, { width: 392, height: 700, scale: 1 }).preview).toBe(false);
  });
  test("the preview picture is 184 × 115 beside six rows, shrinking at 16:10 with fewer", () => {
    // Six rows: 6 × 22 + 6 = 138; less 3 + 3 padding, the 4 px gap and the 13 px caption: 115.
    expect([CAPTION_GAP, CAPTION_LINE]).toEqual([4, 13]);
    expect(previewPictureBox(6, 1)).toEqual({ width: 184, height: 115 });
    expect(previewPictureBox(6, 14 / 11)).toEqual({ width: 184 * 14 / 11, height: 115 * 14 / 11 });
    expect(previewPictureBox(20, 1)).toEqual({ width: 184, height: 115 });
    // Four rows: 4 × 22 − 17 = 71 tall.
    expect(previewPictureBox(4, 1)!.height).toBe(71);
    expect(previewPictureBox(4, 1)!.width).toBeCloseTo(71 * 1.6, 9);
    expect(previewPictureBox(2, 1)).toBeNull();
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
