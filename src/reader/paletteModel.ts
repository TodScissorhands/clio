/**
 * The palette's pure rules (docs/DESIGN.md, Commands and focus): how typing
 * ranks entries, what the input's prefixes mean, the fixed two-column grid,
 * focus movement and the sliding view, and how the sheet fits the window.
 * No React and no DOM, so every rule is tested on its own.
 */
import type { ReaderKind } from "./interactions";

/** Lists of more than 7 entries are this grid; the view slides one column at a time. */
export const GRID_ROWS = 7;
export const GRID_COLS = 2;
/** The fewest rows a list keeps when the window is short. */
export const MIN_ROWS = 3;

/** Chrome geometry at the 11 px chrome size; every value scales by size / 11. */
export const CHROME_GEOMETRY = {
  footer: 24,
  row: 22,
  column: 177,
  gap: 8,
  /** The sheet's sides, inside the first and last columns' rows (no padding outside the rows). */
  side: 6,
  /** Kept free between the sheet and the window's top and right edges. */
  margin: 12,
} as const;

// ---------------------------------------------------------------- ranking

/** 0 exact name, 1 prefix, 2 contains, 3 letters in order. */
export type MatchTier = 0 | 1 | 2 | 3;
export type MatchRange = readonly [number, number];
export type TextMatch = { tier: MatchTier; ranges: MatchRange[] };

const fold = (text: string) => text.toLocaleLowerCase().replace(/\s+/g, " ");

/** How `query` matches `text`, or null. An empty query matches everything (tier 0, nothing marked). */
export function matchText(query: string, text: string): TextMatch | null {
  const q = fold(query).trim();
  if (!q) return { tier: 0, ranges: [] };
  const t = fold(text);
  if (t === q) return { tier: 0, ranges: [[0, text.length]] };
  if (t.startsWith(q)) return { tier: 1, ranges: [[0, q.length]] };
  const at = t.indexOf(q);
  if (at >= 0) return { tier: 2, ranges: [[at, at + q.length]] };
  // Letters in order; spaces in the query only separate words.
  const letters = q.replace(/ /g, "");
  const ranges: [number, number][] = [];
  let next = 0;
  for (let i = 0; i < t.length && next < letters.length; i++) {
    if (t[i] !== letters[next]) continue;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === i) last[1] = i + 1;
    else ranges.push([i, i + 1]);
    next++;
  }
  return next === letters.length ? { tier: 3, ranges } : null;
}

export type Ranked<T> = { item: T; tier: MatchTier; ranges: MatchRange[] };

/**
 * Filters and ranks `items`: exact name first, then prefix, then contains,
 * then letters in order; the original order within a tier. Aliases (command
 * names, old labels) match too, but only a match on the shown label is marked.
 */
export function rankEntries<T>(query: string, items: readonly T[], names: (item: T) => { label: string; aliases?: readonly string[] }): Ranked<T>[] {
  const ranked: (Ranked<T> & { order: number })[] = [];
  items.forEach((item, order) => {
    const { label, aliases = [] } = names(item);
    let best = matchText(query, label);
    for (const alias of aliases) {
      const match = matchText(query, alias);
      if (match && (!best || match.tier < best.tier)) best = { tier: match.tier, ranges: [] };
    }
    if (best) ranked.push({ item, tier: best.tier, ranges: best.ranges, order });
  });
  ranked.sort((a, b) => a.tier - b.tier || a.order - b.order);
  return ranked.map(({ item, tier, ranges }) => ({ item, tier, ranges }));
}

// ---------------------------------------------------------------- prefixes

/**
 * What the input asks for at the root: `#` contents, `'` bookmarks, `@` tabs
 * (the tab switcher), a bare number a page (PDF) or percent
 * (EPUB), anything else a command filter.
 */
export type PaletteQuery =
  | { kind: "text"; text: string }
  | { kind: "contents"; text: string }
  | { kind: "marks"; text: string }
  | { kind: "tabs"; text: string }
  | { kind: "number"; value: number; text: string };

export function parsePaletteQuery(raw: string): PaletteQuery {
  const head = raw.trimStart();
  if (head.startsWith("#")) return { kind: "contents", text: head.slice(1) };
  if (head.startsWith("'")) return { kind: "marks", text: head.slice(1) };
  if (head.startsWith("@")) return { kind: "tabs", text: head.slice(1) };
  if (/^\d+$/.test(raw.trim())) return { kind: "number", value: Number(raw.trim()), text: raw.trim() };
  return { kind: "text", text: raw };
}

/** True when the query narrows its list (a prefix alone does not). */
export function isFiltering(query: PaletteQuery): boolean {
  return query.kind === "number" || query.text.trim().length > 0;
}

// ---------------------------------------------------------------- the grid

export type Shape = { rows: number; cols: number };

/** The idle lists' sheets have at most this many rows (the one exception to the fixed grid). */
export const COMPACT_ROWS = 3;

/**
 * The empty contents list's text (a PDF with no outline). Every empty message fits one
 * column: about 24 characters after the row inset at 11 px chrome (189 px); `.command-empty`
 * ends anything longer with an ellipsis.
 */
export const NO_CONTENTS_MESSAGE = "No contents";
/**
 * The idle lists' shapes: "one" is one column (the idle-screen root), "two" a
 * fixed two-column sheet (the Idle screen and Colors lists), both at most
 * COMPACT_ROWS rows and sliding one column at a time past them.
 */
export type CompactShape = "one" | "two";

/**
 * The sheet's grid before fitting the window, one rule for every book-open
 * list, filtered or not: up to 7 entries are one column of that many rows;
 * more are 2 columns × 7 rows, filled column by column and sliding one column
 * at a time past 14. The sheet is never wider than the columns it fills. A
 * compact list (the idle lists) has min(3, entries) rows: one column for
 * "one", two columns for "two" (one column while filtering down to 3 matches
 * or fewer).
 */
export function sheetShape({ count, filtered, compact }: { count: number; filtered: boolean; compact?: CompactShape }): Shape {
  if (compact) {
    const rows = Math.max(1, Math.min(COMPACT_ROWS, count));
    return { rows, cols: compact === "one" || (filtered && count <= COMPACT_ROWS) ? 1 : GRID_COLS };
  }
  if (count <= GRID_ROWS) return { rows: Math.max(1, count), cols: 1 };
  return { rows: GRID_ROWS, cols: GRID_COLS };
}

/** The columns and rows that fit a window, at a chrome scale (size / 11). */
export function roomFor({ width, height, scale, extraRows = 0 }: { width: number; height: number; scale: number; extraRows?: number }): Shape {
  const g = CHROME_GEOMETRY;
  const s = scale;
  const twoColumns = 2 * g.column * s + g.gap * s + 2 * g.side * s;
  const cols = width - g.margin * s >= twoColumns ? 2 : 1;
  const free = height - g.footer * s - g.margin * s - extraRows * g.row * s;
  return { cols, rows: Math.max(0, Math.floor(free / (g.row * s))) };
}

/**
 * The grid shrunk to the room: one column when two do not fit; fewer rows when
 * seven do not, never fewer than three (a shorter list keeps its own rows).
 */
export function fitShape(shape: Shape, room: Shape): Shape {
  const rows = Math.min(shape.rows, Math.max(Math.min(MIN_ROWS, shape.rows), room.rows));
  return { rows, cols: Math.max(1, Math.min(shape.cols, room.cols)) };
}

export type Direction = "up" | "down" | "left" | "right";

/**
 * Focus after an arrow key in a column-major grid of `rows` rows: up and down
 * flow from the bottom of a column to the top of the next; left and right jump
 * a column (right from a short last column lands on its last entry). Stops at
 * the ends, never wraps. Disabled entries are stepped over in the direction of
 * travel; with none enabled that way, focus stays.
 */
export function moveFocus(index: number, direction: Direction, count: number, rows: number, disabled: (i: number) => boolean = () => false): number {
  if (count <= 0) return 0;
  const from = Math.max(0, Math.min(index, count - 1));
  const lastColumn = Math.floor((count - 1) / rows);
  let target = from;
  if (direction === "down") target = from + 1;
  else if (direction === "up") target = from - 1;
  else if (direction === "right") target = from + rows < count ? from + rows : Math.floor(from / rows) < lastColumn ? count - 1 : from;
  else target = from - rows >= 0 ? from - rows : from;
  if (target < 0 || target >= count) return from;
  const step = direction === "down" || direction === "right" ? 1 : -1;
  for (let i = target; i >= 0 && i < count; i += step) if (!disabled(i)) return i;
  return from;
}

/** The first enabled entry at or after `index` (or before it), for a fresh list. */
export function firstEnabled(index: number, count: number, disabled: (i: number) => boolean = () => false): number {
  const from = Math.max(0, Math.min(index, count - 1));
  for (let i = from; i < count; i++) if (!disabled(i)) return i;
  for (let i = from - 1; i >= 0; i--) if (!disabled(i)) return i;
  return from;
}

/**
 * The first column in view: it slides by as little as keeps `focus` in view,
 * and stops at the ends.
 */
export function viewStart(focus: number, start: number, count: number, { rows, cols }: Shape): number {
  const lastColumn = Math.max(0, Math.ceil(count / rows) - 1);
  const column = Math.floor(Math.max(0, focus) / rows);
  let first = start;
  if (column < first) first = column;
  if (column > first + cols - 1) first = column - cols + 1;
  return Math.max(0, Math.min(first, lastColumn - cols + 1));
}

/**
 * The hairline over the sheet when the list has more entries than the grid
 * shows: its brighter segment's position and width, as fractions of the track.
 */
export function hairline(count: number, { rows, cols }: Shape, start: number): { left: number; width: number } | null {
  if (count <= rows * cols) return null;
  const columns = Math.ceil(count / rows);
  return { left: start / columns, width: Math.min(cols, columns) / columns };
}

// ---------------------------------------------------------------- the root

export type RootId =
  | "open" | "search" | "page" | "contents" | "tabs" | "marks" | "add_mark" | "highlights"
  | "theme" | "size" | "view" | "close_tab" | "reopen_tab" | "light_dark"
  /** Idle-screen palette only (and found by typing with a book open): never in paletteRoot. */
  | "idle_screen";
export type RootEntry = { id: RootId; label: string; key: string; aliases: string[] };

/**
 * The root: exactly these fourteen commands, in this order, in both formats,
 * each with its direct reading key (docs/reader-controls.md).
 */
export function paletteRoot(kind: ReaderKind, mac = isMac()): RootEntry[] {
  const ctrl = mac ? "Cmd" : "Ctrl";
  const pdf = kind === "pdf";
  return [
    { id: "open", label: "Open", key: `${ctrl}+O`, aliases: ["open document"] },
    { id: "search", label: "Search", key: "/", aliases: ["search document", "find"] },
    { id: "page", label: "Page", key: "g", aliases: pdf ? ["go to page number"] : ["go to percent"] },
    { id: "contents", label: "Contents", key: "t", aliases: pdf ? ["toc", "contents…"] : ["toc", "chapter", "go to chapter", "go to chapter…"] },
    { id: "tabs", label: "Tabs", key: "b", aliases: ["tab switcher", "switch tab"] },
    { id: "marks", label: "Marks", key: "M", aliases: ["bookmarks", "bookmarks…"] },
    { id: "add_mark", label: "Add mark", key: "m", aliases: ["bookmark here", "mark location"] },
    { id: "highlights", label: "Highlights", key: "", aliases: [] },
    { id: "theme", label: "Theme", key: "r", aliases: ["document theme", "document theme…"] },
    { id: "size", label: "Size", key: "+ -", aliases: pdf ? ["zoom"] : ["text size"] },
    { id: "view", label: "View", key: "c", aliases: pdf ? ["page layout", "layout"] : ["layout", "paged", "continuous"] },
    { id: "close_tab", label: "Close tab", key: `${ctrl}+W`, aliases: ["close", "close document"] },
    { id: "reopen_tab", label: "Reopen tab", key: `${ctrl}+Shift+T`, aliases: ["reopen closed tab"] },
    { id: "light_dark", label: "Light/dark", key: "i", aliases: ["toggle application appearance", "night mode"] },
  ];
}

/** What typing finds the Idle screen list by, besides its label. */
export const IDLE_SCREEN_ALIASES = ["idle", "idle screen", "screen saver", "art", "motion", "background"];

/** The idle-screen palette: open, reopen the last closed tab, and the Idle screen list. */
export function idleRoot(mac = isMac()): RootEntry[] {
  return [
    ...paletteRoot("pdf", mac).filter(entry => entry.id === "open" || entry.id === "reopen_tab"),
    { id: "idle_screen", label: "Idle screen", key: "", aliases: IDLE_SCREEN_ALIASES },
  ];
}

function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

// ---------------------------------------------------------------- next-time hint

const hinted = new Set<string>();

/**
 * "Next time: g" after a command with a direct key ran from the palette, once
 * per command per session. Null when the command has no key or was hinted.
 */
export function nextTimeHint(command: string, key: string): string | null {
  const first = key.split(" · ")[0]!.trim();
  if (!first || hinted.has(command)) return null;
  hinted.add(command);
  return `Next time: ${first}`;
}

/** Tests only. */
export function resetNextTimeHintsForTests(): void { hinted.clear(); }
