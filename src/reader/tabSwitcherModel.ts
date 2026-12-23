/**
 * The palette's tab switcher (docs/DESIGN.md, Document tabs): its pure rules.
 * A column list, like Contents: one column as wide as its longest tab, never
 * taller than N (7) rows in all. Up to 7 open tabs fill 7 rows with no
 * Recent line; past 7, a Recent line of 4 recently used tabs over 6 rows,
 * sliding one row at a time with the position line on the right. Filtering by
 * title or number prefix (no Recent); focus movement that enters Recent; and
 * the preview panel's box beside the sheet. No React and no DOM.
 */
import { CHROME_GEOMETRY, columnWidth, fitShape, GRID_ROWS, matchText, moveFocus, oneColumnWidth, positionLine, roomFor, rowViewStart } from "./paletteModel";
import type { Direction, MatchRange, Shape } from "./paletteModel";

/** Rows in all, as in every palette list (paletteModel's GRID_ROWS). */
export const SWITCHER_ALL_ROWS = GRID_ROWS;
/** Rows under the Recent line: Recent + 6 rows is 7 rows in all. */
export const SWITCHER_ROWS = SWITCHER_ALL_ROWS - 1;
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
  /** The file name (TabSwitcher shows tabFullTitle). */
  name: string;
  /** The book's own title, if known. */
  title?: string | null;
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
 * The sheet's one column before fitting the window, the same with the preview
 * on or off, never more than 7 rows in all. With the Recent line (past 7
 * tabs, unfiltered): 6 rows under it, sliding past 6. Unfiltered without it:
 * 7 rows (blank rows below the tabs). Filtered: min(7, matches) rows.
 */
export function switcherShape(count: number, filtered: boolean, recentLine = false): Shape {
  if (recentLine) return { rows: SWITCHER_ROWS, cols: 1 };
  if (filtered) return { rows: Math.max(1, Math.min(SWITCHER_ALL_ROWS, count)), cols: 1 };
  return { rows: SWITCHER_ALL_ROWS, cols: 1 };
}

/**
 * The grid fitted to a window, the Recent line (when shown) taking one row's
 * height; never fewer than three rows.
 */
export function fitSwitcher(count: number, filtered: boolean, window: { width: number; height: number; scale: number }, recentLine = false): Shape {
  return fitShape(switcherShape(count, filtered, recentLine), roomFor({ ...window, extraRows: recentLine ? 1 : 0 }));
}

/**
 * The sheet's width in px, without its 1 px right rule: the longest tab row
 * (paletteModel.columnWidth), in the room left beside the preview panel when it shows.
 */
export function sheetWidth(longest: number, window: { width: number; scale: number }, panel: { width: number } | null = null): number {
  return columnWidth({ longest, window, scale: window.scale, panel: panel ? panel.width + RULE : 0 });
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
 * than PREVIEW_MIN_HEIGHT, or when the window has no room for the panel and
 * the sheet at its narrowest (189 × scale; each with its 1 px right rule) and
 * the margin. The sheet then narrows to the room the panel leaves (sheetWidth).
 */
export function previewPanel(on: boolean, shape: Shape, window: { width: number; scale: number }, recentLine = false): { width: number; height: number } | null {
  if (!on) return null;
  const height = sheetHeight(shape.rows, window.scale, recentLine);
  if (height < PREVIEW_MIN_HEIGHT * window.scale) return null;
  const width = height * PREVIEW_ASPECT;
  const needed = oneColumnWidth(window.scale) + RULE + width + RULE + CHROME_GEOMETRY.margin * window.scale;
  return window.width >= needed ? { width, height } : null;
}

/**
 * The switcher's column, the same height with the preview on or off; the
 * preview panel's box if it shows; and the sheet's width for the longest tab
 * row (`longest`, in px), in the room the panel leaves.
 */
export function switcherLayout(count: number, filtered: boolean, preview: boolean, window: { width: number; height: number; scale: number }, recentLine = false, longest = 0): { shape: Shape; panel: { width: number; height: number } | null; width: number } {
  const shape = fitSwitcher(count, filtered, window, recentLine);
  const panel = previewPanel(preview, shape, window, recentLine);
  return { shape, panel, width: sheetWidth(longest, window, panel) };
}

/**
 * Focus across Recent and the column as one index: 0 … recent-1 are Recent,
 * then the column's entries. In the column ↑ ↓ move one row and ← → stay;
 * ↑ from the first entry enters Recent, where ← → move and ↓ goes back to
 * the column. Never wraps.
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
  if (direction === "left" || direction === "right") return from;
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
 * The first row in view: it slides one row at a time to keep the focused tab
 * in view and stops at the ends. While focus is on Recent, the view stays where it is.
 */
export function switcherViewStart(focus: number, recent: number, start: number, count: number, shape: Shape): number {
  if (focus < recent) return Math.max(0, Math.min(start, Math.max(0, count - shape.rows)));
  return rowViewStart(focus - recent, start, count, shape.rows);
}

/**
 * The position line along the sheet's right rule: only when the column holds
 * more tabs than it shows; measured from the bottom while filtering.
 */
export function switcherPositionLine(count: number, shape: Shape, start: number, reversed = false): { top: number; height: number } | null {
  return positionLine(count, shape.rows, start, reversed);
}

/** What the Recent line says while filtering: "n of N tabs". */
export function filterCount(shown: number, total: number): string {
  return `${shown} of ${total} tab${total === 1 ? "" : "s"}`;
}
