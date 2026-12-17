/**
 * The palette's tab switcher (docs/DESIGN.md, Document tabs): its pure rules.
 * Never taller than 7 rows in all, like every palette list: up to 7 open tabs
 * are one column of 7 rows with no Recent line; past 7, a Recent line of 4
 * recently used tabs over 6 rows in 2 columns, filled column by column.
 * Filtering by title or number prefix (no Recent); focus movement that flows
 * between columns and enters Recent; the sliding view and its hairline; and
 * the preview panel's box beside the sheet. No React and no DOM.
 */
import { CHROME_GEOMETRY, fitShape, GRID_ROWS, hairline, matchText, moveFocus, roomFor, viewStart } from "./paletteModel";
import type { Direction, MatchRange, Shape } from "./paletteModel";

/** Rows in all, as in every palette list (paletteModel's GRID_ROWS). */
export const SWITCHER_ALL_ROWS = GRID_ROWS;
/** Rows under the Recent line: Recent + 6 rows is 7 rows in all. */
export const SWITCHER_ROWS = SWITCHER_ALL_ROWS - 1;
export const SWITCHER_COLS = 2;
/** Tabs on the Recent line, in equal cells, where it is shown. */
export const RECENT_LIMIT = 4;
/**
 * The preview panel's least height at 11 px chrome: when the sheet is
 * shorter than this (fewer rows fit, or a short filtered list), the panel hides.
 */
export const PREVIEW_MIN_HEIGHT = 120;
/** The preview picture's shape, width over height (16:10, the tab picture's: workspace/tabPicture.ts). */
export const PREVIEW_ASPECT = 16 / 10;
/** The 1 px rules on the sheet's and the panel's right edges (not scaled). */
const RULE = 1;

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

/**
 * The Recent line's tabs: up to four recently used, never the current one. None while
 * filtering, and none with 7 open tabs or fewer, where the whole list fits one column.
 */
export function recentEntries(input: SwitcherInput, filter: string): SwitcherEntry[] {
  if (filter.trim() || input.tabs.length <= SWITCHER_ALL_ROWS) return [];
  const all = switcherEntries(input, "");
  const byId = new Map(all.map(entry => [entry.id, entry]));
  const ids: number[] = [];
  for (const id of input.recent) {
    if (id !== input.activeId && byId.has(id) && !ids.includes(id)) ids.push(id);
    if (ids.length >= RECENT_LIMIT) break;
  }
  return ids.map(id => byId.get(id)!);
}

/**
 * The grid before fitting the window, the same with the preview on or off,
 * never more than 7 rows in all. With the Recent line (past 7 tabs,
 * unfiltered): 6 rows in 2 columns under it, sliding past 12. Unfiltered
 * without it: one column of 7 rows (blank rows below the tabs), or 2 × 7
 * when there are more tabs but no recent one. Filtered: up to 7 matches are
 * one column of that many rows; more fill 2 × 7.
 */
export function switcherShape(count: number, filtered: boolean, recentLine = false): Shape {
  if (recentLine) return { rows: SWITCHER_ROWS, cols: SWITCHER_COLS };
  if (filtered && count <= SWITCHER_ALL_ROWS) return { rows: Math.max(1, count), cols: 1 };
  return { rows: SWITCHER_ALL_ROWS, cols: count > SWITCHER_ALL_ROWS ? SWITCHER_COLS : 1 };
}

/**
 * The grid fitted to a window, the Recent line (when shown) taking one row's
 * height; never fewer than three rows.
 */
export function fitSwitcher(count: number, filtered: boolean, window: { width: number; height: number; scale: number }, recentLine = false): Shape {
  return fitShape(switcherShape(count, filtered, recentLine), roomFor({ ...window, extraRows: recentLine ? 1 : 0 }));
}

/** The sheet's width in px for a shape, at a chrome scale, without its 1 px right rule. */
export function sheetWidth(cols: number, scale: number): number {
  const g = CHROME_GEOMETRY;
  return (cols * g.column + (cols - 1) * g.gap + 2 * g.side) * scale;
}

/**
 * The sheet's height in px under its 1 px top rule: the Recent line when
 * shown (its bottom rule inside it) and `rows` rows, with no padding above or
 * below. 154 at 11 px chrome either way: 22 + 6 × 22 with Recent, 7 × 22 without.
 */
export function sheetHeight(rows: number, scale: number, recentLine = false): number {
  const g = CHROME_GEOMETRY;
  return ((recentLine ? g.row : 0) + rows * g.row) * scale;
}

/**
 * The preview panel's inner box, which the picture fills edge to edge: the
 * sheet's height (top and bottom level with it) and 16:10, so 246.4 × 154
 * at 11 px chrome (the tab picture is drawn at 247 × 154:
 * workspace/tabPicture.ts). Null when it is off, when the sheet is shorter
 * than PREVIEW_MIN_HEIGHT, or when the window has no room for the sheet and
 * the panel (each with its 1 px right rule) and the margin.
 */
export function previewPanel(on: boolean, shape: Shape, window: { width: number; scale: number }, recentLine = false): { width: number; height: number } | null {
  if (!on) return null;
  const height = sheetHeight(shape.rows, window.scale, recentLine);
  if (height < PREVIEW_MIN_HEIGHT * window.scale) return null;
  const width = height * PREVIEW_ASPECT;
  const needed = sheetWidth(shape.cols, window.scale) + RULE + width + RULE + CHROME_GEOMETRY.margin * window.scale;
  return window.width >= needed ? { width, height } : null;
}

/** The switcher's grid, the same with the preview on or off, and the preview panel's box if it shows. */
export function switcherLayout(count: number, filtered: boolean, preview: boolean, window: { width: number; height: number; scale: number }, recentLine = false): { shape: Shape; panel: { width: number; height: number } | null } {
  const shape = fitSwitcher(count, filtered, window, recentLine);
  return { shape, panel: previewPanel(preview, shape, window, recentLine) };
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
 * Where focus starts, so `b` then Enter flips back: the first Recent tab (the
 * previously used one) when Recent shows; without it the previous tab (`-`),
 * or the current tab when there is none; while filtering, the first match.
 */
export function initialSwitcherFocus(recent: readonly SwitcherEntry[], entries: readonly SwitcherEntry[], activeId: number | null, filtered: boolean, previousId: number | null = null): number {
  if (filtered) return 0;
  if (recent.length) return 0;
  const previous = previousId === null ? -1 : entries.findIndex(entry => entry.id === previousId);
  return previous >= 0 ? previous : Math.max(0, entries.findIndex(entry => entry.id === activeId));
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
