/**
 * The palette's pure rules (docs/DESIGN.md, Commands and focus): how typing
 * ranks entries, what the input's prefixes mean, the two shapes (a grid for
 * commands and short choices, one wide column for lists of text), focus
 * movement and the sliding view, and how the sheet fits the window.
 * No React and no DOM, so every rule is tested on its own.
 */
import type { FooterMessage } from "./footerMessages";
import type { ReaderKind } from "./interactions";

/**
 * N: the one height of every book-open list. No sheet is taller than N rows; a
 * list of N entries or fewer is exactly as tall as its entries. A grid of more
 * than N entries is 2 × N, sliding one column at a time.
 */
export const GRID_ROWS = 7;
export const GRID_COLS = 2;
/** The fewest rows a list keeps when the window is short. */
export const MIN_ROWS = 3;
/** A column list is at most this wide at 11 px chrome (scaled), and at most COLUMN_WINDOW_SHARE of the window. */
export const MAX_COLUMN_WIDTH = 560;
export const COLUMN_WINDOW_SHARE = 0.6;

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

/**
 * How near a match is, for the root list: 0 the name or the start of one of
 * its words, 1 inside a word, 2 only letters in order.
 */
function distance(query: string, text: string, tier: MatchTier): 0 | 1 | 2 {
  if (tier === 3) return 2;
  if (tier < 2) return 0;
  const q = fold(query).trim(), t = fold(text);
  for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + 1)) if (!/[\p{L}\p{N}]/u.test(t[at - 1] ?? "")) return 0;
  return 1;
}

export type Ranked<T> = {
  item: T;
  tier: MatchTier;
  /** The matched letters of the label. */
  ranges: MatchRange[];
  /** The alias the entry was found by, shown dim after the name (`Contents · toc`), and its matched letters. */
  alias?: string;
  aliasRanges?: MatchRange[];
};

/** Aliases count from the second typed letter. */
const ALIAS_MIN_QUERY = 2;
/** A name's letters and digits only: `add_mark`, `Add mark` and `add-mark` are the same name. */
const bare = (text: string) => fold(text).replace(/[^\p{L}\p{N}]+/gu, "");
/** A name's words, split on spaces and punctuation (`_ - / :`), case-folded. */
const words = (text: string) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** True when `alias` only rewords `label`: its words include every word of the label (`Document theme: Sepia` for `Theme: Sepia`). */
const rewords = (alias: string, label: string) => {
  const have = new Set(words(alias));
  const need = words(label);
  return need.length > 0 && need.every(word => have.has(word));
};

/**
 * The alias to show after an entry's name, or null: only when the label
 * itself did not match, the query is at least two letters, and an alias
 * matched exactly, by prefix or by containing it (not letters in order).
 * Of several, the best tier, then the shortest. Never an alias ending in "…",
 * one that only repeats the label (the same letters and digits, like `add_mark`)
 * or one that only rewords it (its words include all the label's words, like
 * `Document theme: Sepia` for `Theme: Sepia`). Match-only names (command ids)
 * are never passed here, so they never show.
 */
export function shownAlias(query: string, label: string, aliases: readonly string[]): { alias: string; ranges: MatchRange[] } | null {
  if (fold(query).trim().length < ALIAS_MIN_QUERY || matchText(query, label)) return null;
  const name = bare(label);
  let best: { alias: string; ranges: MatchRange[]; tier: MatchTier } | null = null;
  for (const alias of aliases) {
    if (alias.trimEnd().endsWith("…") || bare(alias) === name || rewords(alias, label)) continue;
    const match = matchText(query, alias);
    if (!match || match.tier > 2) continue;
    if (!best || match.tier < best.tier || (match.tier === best.tier && alias.length < best.alias.length)) best = { alias, ranges: match.ranges, tier: match.tier };
  }
  return best && { alias: best.alias, ranges: best.ranges };
}

/**
 * Filters and ranks `items`: exact name first, then prefix, then contains,
 * then letters in order; the original order within a tier. Aliases (command
 * names, old labels) and match-only names (command ids) match and rank too;
 * a match on the shown label is marked, and an alias match is shown after the
 * name (shownAlias). A match-only name is never shown.
 *
 * `nearest` (the root list): only the nearest kind of match (distance), so a
 * word finds what it names and nothing that merely has its letters: `theme` is
 * not in `goto_page_with_page_number`, nor `th` in `Fit width`, while Theme is there.
 */
export function rankEntries<T>(query: string, items: readonly T[], names: (item: T) => { label: string; aliases?: readonly string[]; matchOnly?: readonly string[] }, nearest = false): Ranked<T>[] {
  const ranked: (Ranked<T> & { order: number; far: number })[] = [];
  items.forEach((item, order) => {
    const { label, aliases = [], matchOnly = [] } = names(item);
    let best = matchText(query, label);
    let far: number = best ? distance(query, label, best.tier) : 2;
    for (const alias of [...aliases, ...matchOnly]) {
      const match = matchText(query, alias);
      if (match) far = Math.min(far, distance(query, alias, match.tier));
      if (match && (!best || match.tier < best.tier)) best = { tier: match.tier, ranges: [] };
    }
    if (!best) return;
    const shown = shownAlias(query, label, aliases);
    ranked.push({ item, tier: best.tier, ranges: best.ranges, order, far, ...(shown ? { alias: shown.alias, aliasRanges: shown.ranges } : {}) });
  });
  ranked.sort((a, b) => a.tier - b.tier || a.order - b.order);
  const near = nearest ? Math.min(...ranked.map(entry => entry.far)) : 2;
  return ranked.filter(entry => entry.far <= near).map(({ order: _order, far: _far, ...entry }) => entry);
}

// ---------------------------------------------------------------- prefixes

/**
 * What the input asks for at the root: `?` the prefixes, `#` contents, `'`
 * bookmarks, `@` tabs (the tab switcher), a bare number a page (PDF) or
 * percent (EPUB), a whole number with `%` a percent in both, anything else a
 * command filter.
 */
export type PaletteQuery =
  | { kind: "text"; text: string }
  | { kind: "help"; text: string }
  | { kind: "contents"; text: string }
  | { kind: "marks"; text: string }
  | { kind: "tabs"; text: string }
  | { kind: "number"; value: number; text: string }
  | { kind: "percent"; value: number; text: string };

export function parsePaletteQuery(raw: string): PaletteQuery {
  const head = raw.trimStart();
  if (head.startsWith("?")) return { kind: "help", text: head.slice(1) };
  if (head.startsWith("#")) return { kind: "contents", text: head.slice(1) };
  if (head.startsWith("'")) return { kind: "marks", text: head.slice(1) };
  if (head.startsWith("@")) return { kind: "tabs", text: head.slice(1) };
  if (/^\d+$/.test(raw.trim())) return { kind: "number", value: Number(raw.trim()), text: raw.trim() };
  const percent = /^(\d+)\s*%$/.exec(raw.trim());
  if (percent) return { kind: "percent", value: Number(percent[1]), text: raw.trim() };
  return { kind: "text", text: raw };
}

/** The page a percent of a PDF stands for: the total times the percent, rounded, and at least 1. */
export function percentPage(percent: number, totalPages: number): number {
  return Math.max(1, Math.round(totalPages * percent / 100));
}

/** A row of the `?` list: what to type (dim at the right), and what Enter puts in the input (null: it clears it and says what to type). */
export type HelpEntry = { id: "contents" | "marks" | "tabs" | "page" | "percent" | "commands"; label: string; right: string; prefix: string | null };

/**
 * The `?` list: the prefixes and what they open, in a grid. Enter on a
 * prefix row types it; Page and Percent clear the input and say what to
 * type; Commands clears the input to the root. An EPUB in the browser path has no tabs.
 */
export function helpEntries(kind: ReaderKind, tabs = kind === "pdf"): HelpEntry[] {
  return [
    { id: "contents", label: "Contents", right: "#", prefix: "#" },
    { id: "marks", label: "Marks", right: "'", prefix: "'" },
    ...(tabs ? [{ id: "tabs", label: "Tabs", right: "@", prefix: "@" } as const] : []),
    ...(kind === "pdf"
      ? [{ id: "page", label: "Page", right: "12", prefix: null }, { id: "percent", label: "Percent", right: "40%", prefix: null }] as const
      : [{ id: "page", label: "Percent", right: "45", prefix: null }] as const),
    { id: "commands", label: "Commands", right: "a–z", prefix: "" },
  ];
}

/** The footer's message after Enter on the `?` list's Page or Percent row; an EPUB's Percent row is its `page`. */
export function numberHint(kind: ReaderKind, row: HelpEntry["id"] = "page"): string {
  if (row === "percent") return "Type a percent, like 40%";
  return kind === "pdf" ? "Type a page number" : "Type a percent";
}

/** The input's placeholder at the root with a book open; sub-lists and the idle palette say "type to filter". */
export function rootPlaceholder(kind: ReaderKind, tabs = kind === "pdf"): string {
  return `type to filter · ? for # '${tabs ? " @" : ""} and ${kind === "pdf" ? "pages" : "percent"}`;
}

/** The footer's keys while the input is empty at the root with a book open. */
export const ROOT_KEYS = "? prefixes · ↵ run · esc";

/** True when the query narrows its list (a prefix alone does not). */
export function isFiltering(query: PaletteQuery): boolean {
  return query.kind === "number" || query.kind === "percent" || query.text.trim().length > 0;
}

// ---------------------------------------------------------------- the grid

export type Shape = { rows: number; cols: number };

/**
 * The two shapes, chosen by the kind of list, not its length: "grid" for
 * commands and short choices (the root, Size, Theme, View, typography,
 * advanced colours, the ? list, a bare number), "column" for lists of text
 * (Contents, Marks, Highlights, the tab switcher): one column as wide as its
 * longest entry, never split, sliding one row at a time.
 */
export type ShapeKind = "grid" | "column";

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
 * The sheet's shape before fitting the window, filtered or not: never more
 * than N (GRID_ROWS) rows, and a list of N entries or fewer exactly as tall
 * as its entries. A grid of more than N entries is 2 columns × N, filled
 * column by column and sliding one column at a time; the sheet is never wider
 * than the columns it fills. A column is one column of min(N, entries) rows,
 * sliding one row at a time. A compact list (the idle lists) has
 * min(3, entries) rows: one column for "one", two columns for "two" (one
 * column while filtering down to 3 matches or fewer).
 */
export function sheetShape({ count, filtered, compact, kind = "grid" }: { count: number; filtered: boolean; compact?: CompactShape; kind?: ShapeKind }): Shape {
  if (compact) {
    const rows = Math.max(1, Math.min(COMPACT_ROWS, count));
    return { rows, cols: compact === "one" || (filtered && count <= COMPACT_ROWS) ? 1 : GRID_COLS };
  }
  if (count <= GRID_ROWS || kind === "column") return { rows: Math.max(1, Math.min(GRID_ROWS, count)), cols: 1 };
  return { rows: GRID_ROWS, cols: GRID_COLS };
}

/** A one-column sheet's width in px at a chrome scale (189 at 11 px chrome), without its 1 px right rule. */
export function oneColumnWidth(scale: number): number {
  const g = CHROME_GEOMETRY;
  return (g.column + 2 * g.side) * scale;
}

/**
 * A column list's width in px (without the sheet's 1 px right rule): its
 * longest entry, at least one grid column (189 × scale), and at most the
 * smallest of 560 × scale, 60 % of the window and the room left after the
 * margin and the sheet's rule (and after the preview panel, `panel` px with
 * its rule, when it shows). In a window too narrow even for the floor, the
 * floor wins and the sheet's max-width cuts it.
 */
export function columnWidth({ longest, window, scale, panel = 0 }: { longest: number; window: { width: number }; scale: number; panel?: number }): number {
  const floor = oneColumnWidth(scale);
  const room = window.width - CHROME_GEOMETRY.margin * scale - 1 - panel;
  const cap = Math.min(MAX_COLUMN_WIDTH * scale, COLUMN_WINDOW_SHARE * window.width, room);
  return Math.max(floor, Math.min(Math.ceil(longest), cap));
}

/** What a row shows, for measuring its width. */
export type EntryText = { label: string; number?: string; right?: string; current?: boolean; flag?: string; depth?: number; alias?: string; meaning?: { part: string; definition: string } };

/**
 * A row's natural width in px: its padding (side + inset each end), the
 * contents indent, the number and the label, the `*` or flag, the matched
 * alias, and the right-side value with its gap, at a chrome scale. `measure`
 * gives a string's width in the chrome font at the chrome size.
 */
export function entryWidth(entry: EntryText, measure: (text: string) => number, scale: number): number {
  const g = CHROME_GEOMETRY;
  const inset = 6 * scale, side = g.side * scale;
  let width = 2 * (side + inset) + inset * Math.min(entry.depth ?? 0, 4);
  if (entry.number) width += measure(entry.number) + inset;
  width += measure(entry.label);
  if (entry.alias) width += inset + measure(`· ${entry.alias}`);
  if (entry.meaning) width += 2 * inset + measure(`${entry.meaning.part} ${entry.meaning.definition}`);
  const mark = entry.current ? "*" : entry.flag;
  if (mark) width += inset - 3 * scale + measure(mark);
  if (entry.right) width += 2 * inset + measure(entry.right);
  return width;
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
 * A column list's first row in view: it slides by as little as keeps `focus`
 * in view, one row at a time, and stops at the ends.
 */
export function rowViewStart(focus: number, start: number, count: number, rows: number): number {
  return viewStart(focus, start, count, { rows: 1, cols: rows });
}

/**
 * The vertical position line along a column list's right rule when it has
 * more entries than it shows: the brighter segment's top and height as
 * fractions of the rows' height. Null when everything shows. While filtering
 * (`reversed`) the list reads from the bottom, and so does the line.
 */
export function positionLine(count: number, rows: number, start: number, reversed = false): { top: number; height: number } | null {
  if (count <= rows) return null;
  return { top: (reversed ? count - start - rows : start) / count, height: rows / count };
}

/**
 * Where an entry sits in the sheet, `index` counted from the first entry in
 * view: its column and row from the top. Unfiltered, a list reads top-down;
 * while filtering (`reversed`) the best match sits in the bottom row, right
 * above the input, and later matches stack upwards: a column fills from the
 * bottom, and a grid fills each column bottom-up, the first column first.
 */
export function placeEntry(index: number, rows: number, reversed: boolean): { col: number; row: number } {
  const at = index % rows;
  return { col: Math.floor(index / rows), row: reversed ? rows - 1 - at : at };
}

/**
 * The arrow as the list's order reads it. While filtering the order runs
 * upwards from the input, so ↑ goes to the next match and ↓ back towards the
 * input; ← and → are unchanged. The list itself is never reversed.
 */
export function listDirection(direction: Direction, reversed: boolean): Direction {
  if (!reversed) return direction;
  return direction === "up" ? "down" : direction === "down" ? "up" : direction;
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
    { id: "highlights", label: "Highlights", key: "a", aliases: ["annotations", "highlights…"] },
    { id: "theme", label: "Theme", key: "r", aliases: ["themes", "document theme", "document theme…"] },
    { id: "size", label: "Size", key: "+ -", aliases: pdf ? ["zoom"] : ["text size"] },
    { id: "view", label: "View", key: "c", aliases: pdf ? ["page layout", "layout"] : ["layout", "paged", "continuous"] },
    { id: "close_tab", label: "Close tab", key: `${ctrl}+W`, aliases: ["close", "close document"] },
    { id: "reopen_tab", label: "Reopen", key: `${ctrl}+Shift+T`, aliases: ["reopen tab", "reopen closed tab"] },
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
export function nextTimeHint(command: string, key: string): FooterMessage | null {
  const first = key.split(" · ")[0]!.trim();
  if (!first || hinted.has(command)) return null;
  hinted.add(command);
  return { text: first, detail: "Next time:", detailFirst: true };
}

/** Tests only. */
export function resetNextTimeHintsForTests(): void { hinted.clear(); }
