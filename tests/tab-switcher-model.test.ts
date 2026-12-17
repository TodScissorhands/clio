import { describe, expect, test } from "bun:test";
import {
  filterCount, fitSwitcher, initialSwitcherFocus, moveSwitcherFocus, PREVIEW_MIN_HEIGHT, previewPanel, recentEntries, RECENT_LIMIT, sheetHeight, sheetWidth, SWITCHER_ALL_ROWS, SWITCHER_ROWS, switcherEntries, switcherLayout,
  switcherPositionLine, switcherShape, switcherViewStart,
} from "../src/reader/tabSwitcherModel";
import type { SwitcherInput } from "../src/reader/tabSwitcherModel";
import { THUMB_HEIGHT, THUMB_WIDTH } from "../src/workspace/tabPicture";

// The palette's tab switcher (docs/DESIGN.md, Document tabs): one wide column,
// 7 rows in all; past 7 tabs, Recent over 6 rows, sliding by row.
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
  test("Recent: four recently used tabs past 7 open tabs, never the current one, hidden while filtering", () => {
    expect(RECENT_LIMIT).toBe(4);
    expect(ids(recentEntries(tabs(15), ""))).toEqual([6, 2, 0, 1]);
    expect(ids(recentEntries(tabs(8), ""))).toEqual([6, 2, 0, 1]);
    expect(recentEntries(tabs(15), "ul")).toEqual([]);
    // 7 open tabs or fewer: no Recent line.
    for (const count of [1, 3, 7]) expect(recentEntries(tabs(count), "")).toEqual([]);
    expect(filterCount(2, 15)).toBe("2 of 15 tabs");
    expect(filterCount(1, 1)).toBe("1 of 1 tab");
  });
});

describe("the sheet", () => {
  /** The switcher's shape as the view picks it: Recent shows past 7 tabs, unfiltered. */
  const shapeFor = (count: number, filter = "") => {
    const input = tabs(count), recentLine = recentEntries(input, filter).length > 0;
    return { shape: fitSwitcher(switcherEntries(input, filter).length, filter.trim().length > 0, window, recentLine), recentLine };
  };
  test("one column, never more than 7 rows in all: 7 rows up to 7 tabs, Recent over 6 rows past 7", () => {
    expect(SWITCHER_ALL_ROWS).toBe(7);
    expect(SWITCHER_ROWS).toBe(6);
    for (const count of [1, 3, 7]) expect(shapeFor(count)).toEqual({ shape: { rows: 7, cols: 1 }, recentLine: false });
    for (const count of [8, 13, 20]) expect(shapeFor(count)).toEqual({ shape: { rows: 6, cols: 1 }, recentLine: true });
    // More than 7 tabs but no recent one: one column of 7.
    expect(switcherShape(8, false, false)).toEqual({ rows: 7, cols: 1 });
    // The preview never changes the sheet's shape.
    for (const count of [3, 8]) expect(switcherLayout(count, false, true, window, count > 7).shape).toEqual(switcherLayout(count, false, false, window, count > 7).shape);
  });
  test("filtering: no Recent; min(7, matches) rows in one column", () => {
    expect(shapeFor(20, "1")).toEqual({ shape: { rows: 7, cols: 1 }, recentLine: false }); // 1, 10–19, 20
    expect(shapeFor(13, "1")).toEqual({ shape: { rows: 5, cols: 1 }, recentLine: false }); // 1, 10–13
    expect(shapeFor(8, "ulysses")).toEqual({ shape: { rows: 1, cols: 1 }, recentLine: false });
    expect(shapeFor(3, "zzz")).toEqual({ shape: { rows: 1, cols: 1 }, recentLine: false });
    expect(switcherShape(7, true)).toEqual({ rows: 7, cols: 1 });
    expect(switcherShape(8, true)).toEqual({ rows: 7, cols: 1 });
  });
  test("every unfiltered sheet is the root's height: 154 px at 11 px chrome", () => {
    expect(sheetHeight(6, 1, true)).toBe(154);
    expect(sheetHeight(7, 1, false)).toBe(154);
    expect(sheetHeight(7, 1)).toBe(7 * 22);
  });
  test("the Recent line takes one row of the room; fewer rows in a short window, never fewer than three", () => {
    const short = { width: 1000, height: 24 + 12 + 5 * 22, scale: 1 };
    expect(fitSwitcher(20, false, short, true)).toEqual({ rows: 4, cols: 1 });
    expect(fitSwitcher(5, false, short, false)).toEqual({ rows: 5, cols: 1 });
    expect(fitSwitcher(20, false, { width: 1000, height: 100, scale: 1 }, true)).toEqual({ rows: 3, cols: 1 });
    expect(fitSwitcher(20, false, { width: 300, height: 700, scale: 1 }, true)).toEqual({ rows: 6, cols: 1 });
  });
  test("the position line shows only past 6 tabs under Recent, its segment on the rows in view", () => {
    const shape = { rows: 6, cols: 1 };
    expect(switcherPositionLine(6, shape, 0)).toBeNull();
    expect(switcherPositionLine(12, shape, 0)).toEqual({ top: 0, height: 0.5 });
    expect(switcherPositionLine(12, shape, 6)).toEqual({ top: 0.5, height: 0.5 });
    expect(switcherPositionLine(7, { rows: 7, cols: 1 }, 0)).toBeNull();
    // While filtering the line is measured from the bottom, where the best match sits.
    expect(switcherPositionLine(12, { rows: 7, cols: 1 }, 0, true)).toEqual({ top: 5 / 12, height: 7 / 12 });
  });
  test("the width: the longest tab row, 189 to 560 px and at most 60 % of the window, in the room the panel leaves", () => {
    expect(sheetWidth(120, { width: 1000, scale: 1 })).toBe(189);
    expect(sheetWidth(300.2, { width: 1000, scale: 1 })).toBe(301);
    expect(sheetWidth(900, { width: 2000, scale: 1 })).toBe(560);
    expect(sheetWidth(900, { width: 800, scale: 1 })).toBe(480);
    expect(sheetWidth(900, { width: 2000, scale: 2 })).toBe(900);
    // With the panel: what is left after it, its rule, the sheet's rule and the margin.
    const panel = { width: 246.4 };
    expect(sheetWidth(500, { width: 600, scale: 1 }, panel)).toBeCloseTo(600 - 12 - 1 - 246.4 - 1, 9);
    expect(sheetWidth(100, { width: 600, scale: 1 }, panel)).toBe(189);
    expect(switcherLayout(20, false, true, { width: 600, height: 700, scale: 1 }, true, 500).width).toBeCloseTo(339.6, 9);
    expect(switcherLayout(20, false, false, { width: 600, height: 700, scale: 1 }, true, 500).width).toBe(360);
  });
  test("the panel is the sheet's height at 16:10: 246.4 × 154 at 11 px chrome, and the picture is that size rounded up", () => {
    for (const [count, recentLine] of [[3, false], [8, true], [20, true]] as const) {
      expect(switcherLayout(count, false, true, window, recentLine).panel).toEqual({ width: 154 * 1.6, height: 154 });
    }
    expect(THUMB_HEIGHT).toBe(sheetHeight(SWITCHER_ROWS, 1, true));
    expect(THUMB_HEIGHT).toBe(sheetHeight(SWITCHER_ALL_ROWS, 1));
    expect(THUMB_WIDTH).toBe(Math.ceil(sheetHeight(SWITCHER_ROWS, 1, true) * 1.6));
    expect([THUMB_WIDTH, THUMB_HEIGHT]).toEqual([247, 154]);
    const at14 = previewPanel(true, { rows: 6, cols: 1 }, { width: 2000, scale: 14 / 11 }, true)!;
    expect(at14.height).toBeCloseTo(154 * 14 / 11, 9);
    expect(at14.width).toBeCloseTo(154 * 1.6 * 14 / 11, 9);
    // Room: the sheet at its narrowest, the panel, their two 1 px rules and the margin.
    expect(previewPanel(true, { rows: 7, cols: 1 }, { width: 189 + 1 + 246.4 + 1 + 12, scale: 1 })).not.toBeNull();
    expect(previewPanel(true, { rows: 6, cols: 1 }, { width: 189 + 1 + 246.4 + 1 + 11, scale: 1 }, true)).toBeNull();
    // A shorter sheet: the panel follows at 16:10 and hides below 120 px.
    expect(previewPanel(true, { rows: 6, cols: 1 }, window)).toEqual({ width: 132 * 1.6, height: 132 });
    expect(PREVIEW_MIN_HEIGHT).toBe(120);
    expect(previewPanel(true, { rows: 5, cols: 1 }, window)).toBeNull();
    expect(previewPanel(true, { rows: 4, cols: 1 }, window, true)).toBeNull();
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
  test("↓ and ↑ move one row and stop at the ends; ← → stay in the column", () => {
    expect(move(R + 5, "down")).toBe(R + 6);
    expect(move(R + 6, "up")).toBe(R + 5);
    expect(move(R + 14, "down")).toBe(R + 14);
    expect(move(R + 1, "right")).toBe(R + 1);
    expect(move(R + 7, "left")).toBe(R + 7);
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
  test("the view slides by one row to keep focus in view and stops at the ends", () => {
    const shape = { rows: 6, cols: 1 };
    expect(switcherViewStart(R + 6, R, 0, N, shape)).toBe(1);
    expect(switcherViewStart(R + 14, R, 0, N, shape)).toBe(9);
    expect(switcherViewStart(R + 7, R, 5, N, shape)).toBe(5);
    expect(switcherViewStart(R + 1, R, 5, N, shape)).toBe(1);
    // On Recent the view stays put.
    expect(switcherViewStart(0, R, 3, N, shape)).toBe(3);
  });
});

describe("initial focus and few tabs", () => {
  test("3 tabs: one column, focus on the previous tab (-), so b then Enter flips back", () => {
    const input = tabs(3);
    const entries = switcherEntries(input, "");
    expect(entries.find(entry => entry.flag === "-")!.id).toBe(input.previousId!);
    expect(initialSwitcherFocus(recentEntries(input, ""), entries, input.activeId, false, input.previousId)).toBe(1);
  });
  test("1 tab: no previous tab, focus on the current one", () => {
    const input = { ...tabs(1), previousId: null };
    expect(initialSwitcherFocus(recentEntries(input, ""), switcherEntries(input, ""), input.activeId, false, input.previousId)).toBe(0);
  });
  test("8 tabs: focus on Recent's first cell", () => {
    const input = tabs(8);
    const recent = recentEntries(input, "");
    expect(recent.length).toBe(4);
    expect(initialSwitcherFocus(recent, switcherEntries(input, ""), input.activeId, false, input.previousId)).toBe(0);
  });
  test("5 tabs: no position line, no sliding", () => {
    const shape = fitSwitcher(5, false, window);
    expect(shape).toEqual({ rows: 7, cols: 1 });
    expect(switcherPositionLine(5, shape, 0)).toBeNull();
    expect(moveSwitcherFocus(4, "down", 0, 5, 7)).toBe(4);
    expect(moveSwitcherFocus(2, "right", 0, 5, 7)).toBe(2);
    expect(switcherViewStart(4, 0, 0, 5, shape)).toBe(0);
  });
  test("40 tabs: the view slides one row at a time to the end and stops", () => {
    const shape = fitSwitcher(40, false, window, true);
    expect(shape).toEqual({ rows: 6, cols: 1 });
    let focus = 4, start = 0;
    const starts: number[] = [];
    for (let i = 0; i < 8; i++) {
      focus = moveSwitcherFocus(focus, "down", 4, 40, 6);
      start = switcherViewStart(focus, 4, start, 40, shape);
      starts.push(start);
    }
    expect(starts).toEqual([0, 0, 0, 0, 0, 1, 2, 3]);
    for (let i = 0; i < 50; i++) { focus = moveSwitcherFocus(focus, "down", 4, 40, 6); start = switcherViewStart(focus, 4, start, 40, shape); }
    expect(focus).toBe(4 + 39);
    expect(start).toBe(34);
    expect(switcherPositionLine(40, shape, start)).toEqual({ top: 34 / 40, height: 6 / 40 });
  });
});
