/**
 * The palette's tab switcher (docs/DESIGN.md, Document tabs): its pure rules.
 * A Recent line above a fixed 2 × 6 grid of the open tabs in tab order, filled
 * column by column; filtering by title or number prefix; focus movement that
 * flows between columns and enters Recent; the sliding view and its hairline;
 * and whether the preview panel fits. No React and no DOM.
 */
import { CHROME_GEOMETRY, fitShape, hairline, matchText, moveFocus, roomFor, viewStart } from "./paletteModel";
import type { Direction, MatchRange, Shape } from "./paletteModel";

/** Rows under the Recent line: Recent + 6 rows is the 7 rows of every other list. */
export const SWITCHER_ROWS = 6;
export const SWITCHER_COLS = 2;
/** Most tabs on the Recent line. */
export const RECENT_LIMIT = 4;
/** The preview panel's width at the 11 px chrome size. */
export const PREVIEW_WIDTH = 240;
/** The preview picture's largest size at 11 px chrome, 16:10 (workspace/tabPicture.ts draws it). */
export const PREVIEW_PICTURE = { width: 228, height: 143 } as const;
/** Below this height (11 px chrome) the panel shows only its caption. */
export const PREVIEW_PICTURE_MIN_HEIGHT = 40;
/** The panel's padding, the gap between its picture and caption lines, and a caption line's height, at 11 px chrome. */
const PREVIEW_PAD = 6, PREVIEW_GAP = 4, CAPTION_LINE = 11;

export type SwitcherTab = {
  id: number;
  /** The full title. */
  name: string;
  awake: boolean;
  /** The last-seen page, if known. */
  page: number | null;
};

export type SwitcherInput = {
  /** In tab order. */
  tabs: readonly SwitcherTab[];
  activeId: number | null;
  /** The previously used tab (flag `-`). */
  previousId: number | null;
  /** Recently used tabs, most recent first; the current tab is skipped. */
  recent: readonly number[];
};

export type SwitcherEntry = {
  id: number;
  /** The tab's number: its place in tab order, from 1. */
  number: number;
  name: string;
  /** `*` on the current tab, `-` on the previous one. */
  flag: "*" | "-" | "";
  asleep: boolean;
  /** The letters the filter matched in `name`. */
  ranges: readonly MatchRange[];
};

/** The tabs the filter keeps, in tab order: digits match number prefixes, anything else the title. */
export function switcherEntries(input: SwitcherInput, filter: string): SwitcherEntry[] {
  const query = filter.trim();
  const out: SwitcherEntry[] = [];
  input.tabs.forEach((tab, index) => {
    const number = index + 1;
    let ranges: readonly MatchRange[] = [];
    if (/^\d+$/.test(query)) {
      if (!String(number).startsWith(query)) return;
    } else if (query) {
      const match = matchText(query, tab.name);
      if (!match) return;
      ranges = match.ranges;
    }
    out.push({
      id: tab.id, number, name: tab.name, asleep: !tab.awake && tab.id !== input.activeId, ranges,
      flag: tab.id === input.activeId ? "*" : tab.id === input.previousId ? "-" : "",
    });
  });
  return out;
}

/** The Recent line's tabs: up to four recently used, never the current one; none while filtering. */
export function recentEntries(input: SwitcherInput, filter: string): SwitcherEntry[] {
  if (filter.trim()) return [];
  const all = switcherEntries(input, "");
  const byId = new Map(all.map(entry => [entry.id, entry]));
  const ids: number[] = [];
  for (const id of input.recent) {
    if (id !== input.activeId && byId.has(id) && !ids.includes(id)) ids.push(id);
    if (ids.length === RECENT_LIMIT) break;
  }
  return ids.map(id => byId.get(id)!);
}

/**
 * The grid before fitting the window: 2 × 6 unfiltered; filtered, up to six
 * matches are one column of that many rows and more fill 2 × 6.
 */
export function switcherShape(count: number, filtered: boolean): Shape {
  if (filtered && count <= SWITCHER_ROWS) return { rows: Math.max(1, count), cols: 1 };
  return { rows: SWITCHER_ROWS, cols: SWITCHER_COLS };
}

/** The grid fitted to a window, with the Recent line taking one row's height (never fewer than three rows). */
export function fitSwitcher(count: number, filtered: boolean, window: { width: number; height: number; scale: number }): Shape {
  const shape = switcherShape(count, filtered);
  return fitShape(shape, roomFor({ ...window, extraRows: 1 }));
}

/** The sheet's width in px for a shape, at a chrome scale. */
export function sheetWidth(cols: number, scale: number): number {
  const g = CHROME_GEOMETRY;
  return (cols * g.column + (cols - 1) * g.gap + 2 * g.side) * scale;
}

/** The preview panel shows when it is on and the window has room for the columns and the panel. */
export function previewFits(on: boolean, cols: number, window: { width: number; scale: number }): boolean {
  if (!on) return false;
  return window.width - CHROME_GEOMETRY.margin * window.scale >= sheetWidth(cols, window.scale) + PREVIEW_WIDTH * window.scale;
}

/**
 * The preview picture's box in CSS px for a sheet of `rows` grid rows: the
 * panel is as tall as the sheet (the Recent line, the rows and the list's
 * padding), and under the picture come the title and the state line. The
 * picture is PREVIEW_PICTURE at most, shrunk to fit that height at 16:10.
 * Null when that leaves less than PREVIEW_PICTURE_MIN_HEIGHT.
 */
export function previewPictureBox(rows: number, scale: number): { width: number; height: number } | null {
  const g = CHROME_GEOMETRY;
  const panel = (rows + 1) * g.row + 2 * g.pad;
  const room = panel - 2 * PREVIEW_PAD - 2 * PREVIEW_GAP - 2 * CAPTION_LINE;
  const height = Math.min(PREVIEW_PICTURE.height, room, PREVIEW_PICTURE.width * 10 / 16);
  if (height < PREVIEW_PICTURE_MIN_HEIGHT) return null;
  return { width: height * 16 / 10 * scale, height: height * scale };
}

/**
 * Focus across Recent and the grid as one index: 0 … recent-1 are Recent,
 * then the grid entries. In the grid ↑ ↓ flow between columns and ← → jump a
 * column (paletteModel.moveFocus); ↑ from the first entry enters Recent, where
 * ← → move and ↓ goes back to the grid. Never wraps.
 */
export function moveSwitcherFocus(focus: number, direction: Direction, recent: number, count: number, rows: number): number {
  const total = recent + count;
  if (total <= 0) return 0;
  const from = Math.max(0, Math.min(focus, total - 1));
  if (from < recent) {
    if (direction === "left") return Math.max(0, from - 1);
    if (direction === "right") return Math.min(recent - 1, from + 1);
    if (direction === "down") return count ? recent : from;
    return from;
  }
  const index = from - recent;
  if (direction === "up" && index === 0) return recent ? 0 : from;
  return recent + moveFocus(index, direction, count, rows);
}

/**
 * Where focus starts: the first Recent tab (the previously used one), so Enter
 * goes back; while filtering, the first match; with no Recent, the current tab.
 */
export function initialSwitcherFocus(recent: readonly SwitcherEntry[], entries: readonly SwitcherEntry[], activeId: number | null, filtered: boolean): number {
  if (filtered) return 0;
  if (recent.length) return 0;
  return Math.max(0, entries.findIndex(entry => entry.id === activeId));
}

/**
 * The first grid column in view: it keeps the focused grid entry in view and
 * stops at the ends. While focus is on Recent, the view stays where it is.
 */
export function switcherViewStart(focus: number, recent: number, start: number, count: number, shape: Shape): number {
  if (focus < recent) return Math.max(0, Math.min(start, Math.max(0, Math.ceil(count / shape.rows) - shape.cols)));
  return viewStart(focus - recent, start, count, shape);
}

/** The hairline under the Recent line: only when the grid holds more tabs than it shows. */
export function switcherHairline(count: number, shape: Shape, start: number): { left: number; width: number } | null {
  return hairline(count, shape, start);
}

/** What the Recent line says while filtering: "n of N tabs". */
export function filterCount(shown: number, total: number): string {
  return `${shown} of ${total} tab${total === 1 ? "" : "s"}`;
}
