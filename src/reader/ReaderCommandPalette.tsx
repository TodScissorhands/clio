/**
 * The palette (docs/DESIGN.md, Commands and focus): a small sheet anchored
 * bottom-left directly above the footer, with its input in the footer after
 * the `:`. Never taller than N rows. Commands and short choices are a grid,
 * filled top to bottom and sliding one column at a time; lists of text are
 * one column as wide as their longest entry, sliding one row at a time with a
 * position line on the right. The rules live in paletteModel.ts. No
 * animation: everything appears, moves and disappears at once.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import { columnWidth, entryWidth, firstEnabled, fitShape, hairline, listDirection, moveFocus, placeEntry, positionLine, roomFor, rowViewStart, sheetShape, viewStart } from "./paletteModel";
import type { CompactShape, Direction, EntryText, MatchRange, ShapeKind } from "./paletteModel";
import { currentChromeSize, currentIdleSettings, subscribeChromeSize, subscribeIdleSettings } from "../settings/globalSettings";
import type { IdleScreenSettings } from "../settings/globalSettings";
import { PREVIEW_KEY_HINT, SWITCHER_KEYS, useTabSwitcher } from "./TabSwitcher";
import type { TabSwitcherSource } from "./TabSwitcher";
import { PositionLine } from "./PositionLine";
import { MessageParts } from "./ReaderFooter";
import type { FooterMessage } from "./footerMessages";
import { MEANING_KEYS } from "./dictionary";

export type PaletteRow = {
  key: string;
  label: string;
  /** Dim on the right: a direct key, a page number or a value. */
  right?: string;
  /** The current value of a setting or the section being read: `*` right after the label (the right side stays). */
  current?: boolean;
  disabled?: boolean;
  /** Contents nesting. */
  depth?: number;
  /** A highlight's colour (hex), behind the label as on the page; `description` has its name. */
  swatch?: string;
  /** The letters the filter matched in `label`. */
  ranges?: readonly MatchRange[];
  /** The alias the filter found the entry by, shown dim after the name (`Contents · toc`), and its matched letters. */
  alias?: string;
  aliasRanges?: readonly MatchRange[];
  /** Read to assistive technology only. */
  description?: string;
  /** A meaning of the typed word, after the word itself (`spleen  noun  a feeling…`). */
  meaning?: { part: string; definition: string };
};

type ReaderCommandPaletteProps = {
  rows: PaletteRow[];
  /** Focus and the view reset whenever this changes (a new list or filter). */
  listKey: string;
  initialFocus?: number;
  query: string;
  onQueryChange: (query: string) => void;
  /** Where a sub-list is, shown dim before the input (`theme ›`); clicking it goes back. */
  crumb?: string;
  /** Present inside a sub-list. */
  onBack?: () => void;
  onClose: () => void;
  onRun: (row: PaletteRow, index: number) => void;
  /** An arrow key moved to this entry (never the pointer): the lists that preview show it. */
  onArrow?: (index: number) => void;
  /** The query narrows the list: the sheet shrinks to the results. */
  filtered: boolean;
  /** The idle lists' 3-row sheets: one column (the idle-screen root) or two (Idle screen, Colors). */
  compact?: CompactShape;
  /** "column" for lists of text (Contents, Marks, Highlights): one column as wide as the longest entry. */
  kind?: ShapeKind;
  /** A column list's whole list, unfiltered: its width is measured on these, so it stays put while filtering. */
  measureRows?: readonly PaletteRow[];
  ariaLabel?: string;
  /** The input's accessible name. */
  inputLabel?: string;
  emptyMessage?: string;
  feedback?: FooterMessage | string;
  /** List-specific keys (removal and its undo); true when consumed. */
  onListKey?: (event: ReactKeyboardEvent, row: PaletteRow | undefined) => boolean;
  /** The footer's key hint; a list with extra keys names them. */
  keys?: string;
  /** The empty input's placeholder (the root with a book open names `?`). */
  placeholder?: string;
  /**
   * The tab switcher, shown in place of the list while it is given (the input
   * starts with `@`); `switcherFilter` is the text after the `@`.
   */
  switcher?: TabSwitcherSource | null;
  switcherFilter?: string;
};

/** The footer key hint for the Marks list (Delete removes, Ctrl+Z undoes). */
export const MARK_LIST_KEYS = "↵ go · del remove · ^z undo";
/** The Highlights list's, where ← → change the focused highlight's colour. */
export const HIGHLIGHT_LIST_KEYS = "↵ go · ←→ color · del remove · ^z undo";

/** How far a pointer goes over a list, in px, before it takes the focus. */
const POINTER_MOVE = 4;

const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

/** The chrome size in px, current on every change. */
export function useChromeSize(): number {
  const [size, setSize] = useState<number>(currentChromeSize);
  useEffect(() => { setSize(currentChromeSize()); return subscribeChromeSize(setSize); }, []);
  return size;
}

/** The idle screen settings, current on every change (the palette's idle lists and their marks). */
export function useIdleSettings(): IdleScreenSettings {
  const [settings, setSettings] = useState<IdleScreenSettings>(currentIdleSettings);
  useEffect(() => { setSettings(currentIdleSettings()); return subscribeIdleSettings(setSettings); }, []);
  return settings;
}

/**
 * Measures text in the chrome font at the chrome size, read from the palette
 * layer's computed style (a canvas, so nothing lays out). Null until mounted.
 */
export function useTextMeasure(layerRef: RefObject<HTMLElement | null>, size: number): ((text: string) => number) | null {
  const [font, setFont] = useState("");
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const style = getComputedStyle(layer);
    const next = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    if (next !== font) setFont(next);
  });
  return useMemo(() => {
    if (!font) return null;
    const context = document.createElement("canvas").getContext("2d");
    if (!context) return null;
    context.font = font;
    const cache = new Map<string, number>();
    return (text: string) => {
      let width = cache.get(text);
      if (width === undefined) { width = context.measureText(text).width; cache.set(text, width); }
      return width;
    };
    // The size is part of the font; listed so a chrome-size change re-measures.
  }, [font, size]);
}

/** A row as measured for a column's width. */
export function rowText(row: PaletteRow): EntryText {
  return { label: row.label, right: row.right, current: row.current, depth: row.depth, alias: row.alias, meaning: row.meaning };
}

/** The window size and chrome size, current on every resize and chrome change. */
function useRoom() {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight, size: currentChromeSize() });
  const [room, setRoom] = useState(read);
  useEffect(() => {
    const update = () => setRoom(previous => {
      const next = read();
      return next.width === previous.width && next.height === previous.height && next.size === previous.size ? previous : next;
    });
    window.addEventListener("resize", update);
    const unsubscribe = subscribeChromeSize(update);
    update();
    return () => { window.removeEventListener("resize", update); unsubscribe(); };
  }, []);
  return room;
}

function marked(label: string, ranges: readonly MatchRange[] | undefined): ReactNode {
  if (!ranges?.length) return label;
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([start, end], i) => {
    if (start > at) parts.push(label.slice(at, start));
    parts.push(<span key={i} className="command-match">{label.slice(start, end)}</span>);
    at = end;
  });
  if (at < label.length) parts.push(label.slice(at));
  return parts;
}

export function ReaderCommandPalette({
  rows, listKey, initialFocus = 0, query, onQueryChange, crumb, onBack, onClose, onRun, onArrow,
  filtered, compact, kind = "grid", measureRows, ariaLabel = "Reader commands", inputLabel = "Filter commands",
  emptyMessage = "No match", feedback, onListKey, keys = "↵ run · esc", placeholder = "type to filter", switcher = null, switcherFilter = "",
}: ReaderCommandPaletteProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const room = useRoom();
  const scale = room.size / 11;
  const disabled = (i: number) => !!rows[i]?.disabled;

  const column = kind === "column" && !compact;
  const shape = fitShape(sheetShape({ count: rows.length, filtered, compact, kind: column ? "column" : "grid" }), roomFor({ width: room.width, height: room.height, scale }));
  // A column is as wide as the longest entry of its whole list, so it never jumps while filtering or sliding.
  const measure = useTextMeasure(layerRef, room.size);
  const measured = measureRows ?? rows;
  const measureKey = column ? measured.map(row => `${row.label}\u0000${row.right ?? ""}\u0000${row.current ? 1 : 0}\u0000${row.depth ?? 0}\u0000${row.meaning ? `${row.meaning.part}\u0000${row.meaning.definition}` : ""}`).join("\u0001") : "";
  const longest = useMemo(() => !column || !measure ? 0 : Math.max(0, ...measured.map(row => entryWidth(rowText(row), measure, scale))),
    // measureKey stands for `measured`, which is a new array on every render.
    [column, measure, measureKey, scale]);
  const width = column ? columnWidth({ longest, window: room, scale }) : 0;
  // The view's start: a column index in a grid, a row index in a column list.
  const slide = (focusAt: number, from: number) => column ? rowViewStart(focusAt, from, rows.length, shape.rows) : viewStart(focusAt, from, rows.length, shape);
  // Focus and view belong to one list; a new list (or filter) starts them over.
  const [view, setView] = useState<{ key: string; focus: number; start: number; row?: string }>({ key: listKey, focus: firstEnabled(initialFocus, rows.length, disabled), start: 0 });
  const current = view.key === listKey ? view : { key: listKey, focus: firstEnabled(initialFocus, rows.length, disabled), start: 0 };
  // Meanings can join before the row the person moved to: the highlight stays on that row.
  const joined = current.row !== undefined && rows[current.focus]?.key !== current.row && rows.some(row => row.meaning) ? rows.findIndex(row => row.key === current.row) : -1;
  const focus = Math.max(0, Math.min(joined < 0 ? current.focus : joined, rows.length - 1));
  const start = slide(focus, current.start);
  const pointer = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null);
  // Repeated keys can arrive before a render: moves read the latest focus, not this render's.
  const latest = useRef<typeof view>({ key: listKey, focus, start });
  if (latest.current.key !== listKey || latest.current.focus !== focus) latest.current = { key: listKey, focus, start };
  const setFocus = (next: number) => {
    const from = latest.current.key === listKey ? latest.current.start : start;
    latest.current = { key: listKey, focus: next, start: slide(next, from), row: rows[next]?.key };
    setView(latest.current);
  };
  // While filtering the best match sits right above the input and later ones stack upwards.
  const reversed = filtered;
  const line = column ? null : hairline(rows.length, shape, start);
  const position = column ? positionLine(rows.length, shape.rows, start, reversed) : null;
  const first = column ? start : start * shape.rows;
  const shown = rows.slice(first, first + shape.rows * shape.cols);
  const focusedRow = rows[focus];
  const tabs = useTabSwitcher(switcher, switcherFilter, room, listId, measure);
  const activeId = tabs.active ? tabs.activeId : focusedRow && !focusedRow.disabled ? `${listId}-option-${focus}` : undefined;

  // The palette is modal: the reader behind it is inert and focus stays in the input.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    // Inert sibling branches, not ancestors: the palette can live inside either reader.
    // One that is inert already (a tab's hidden slot) is not this palette's: picking
    // that tab makes it live before the palette goes, and it must stay live.
    const background: HTMLElement[] = [];
    for (let branch: HTMLElement = layer; branch.parentElement; branch = branch.parentElement) {
      for (const sibling of branch.parentElement.children) {
        if (sibling instanceof HTMLElement && sibling !== branch && !sibling.inert) {
          background.push(sibling);
          sibling.inert = true;
        }
      }
      if (branch.parentElement === document.body) break;
    }
    const keepFocus = (event: FocusEvent) => {
      if (!layer.contains(event.target as Node) || event.target !== inputRef.current) inputRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("focusin", keepFocus, true);
    return () => {
      document.removeEventListener("focusin", keepFocus, true);
      for (const element of background) element.inert = false;
    };
  }, []);

  useLayoutEffect(() => { inputRef.current?.focus({ preventScroll: true }); }, [crumb]);

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (tabs.onKey(event)) { event.preventDefault(); return; }
    if (tabs.active && event.key === "Enter") { event.preventDefault(); return; }
    if (!tabs.active && onListKey?.(event, focusedRow)) { event.preventDefault(); return; }
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const direction = plain && !event.shiftKey ? ARROWS[event.key] : undefined;
    if (direction) {
      event.preventDefault();
      const from = latest.current.key === listKey ? latest.current.focus : focus;
      // A column list has no columns to jump: ← → stay.
      if (!(column && (direction === "left" || direction === "right"))) {
        const next = moveFocus(from, listDirection(direction, reversed), rows.length, shape.rows, disabled);
        setFocus(next);
        if (rows[next]) onArrow?.(next);
      }
    } else if (event.key === "Enter" && plain) {
      event.preventDefault();
      if (focusedRow && !focusedRow.disabled) onRun(focusedRow, focus);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (onBack && !query) onBack();
      else onClose();
    } else if (event.key === "Backspace" && !query && onBack && plain) {
      event.preventDefault();
      onBack();
    } else if (event.key === "Tab") {
      // Focus stays in the input.
      event.preventDefault();
    }
  };

  return (
    <div
      ref={layerRef}
      className="command-palette"
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      onPointerDown={event => { if (event.target === event.currentTarget) event.preventDefault(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
    >
      {tabs.sheet ?? <div
        className="command-sheet"
        data-rows={shape.rows}
        data-cols={shape.cols}
        data-kind={column ? "column" : "grid"}
        style={{ "--palette-rows": shape.rows, "--palette-cols": shape.cols, ...(column ? { "--palette-column-width": `${width}px` } : {}) } as CSSProperties}
      >
        {line && <div className="command-hairline" aria-hidden="true"><i style={{ left: `${line.left * 100}%`, width: `${line.width * 100}%` }} /></div>}
        <div id={listId} className="command-list" role="listbox" aria-label={ariaLabel} aria-activedescendant={activeId}>
          {shown.map((row, offset) => {
            const index = first + offset;
            const rowId = `${listId}-option-${index}`;
            const focused = index === focus && !row.disabled;
            const place = placeEntry(offset, shape.rows, reversed);
            return <div
              key={row.key}
              id={rowId}
              role="option"
              className="command-row"
              data-key={row.key}
              aria-selected={focused}
              aria-disabled={row.disabled || undefined}
              aria-current={row.current || undefined}
              aria-labelledby={`${rowId}-label`}
              aria-describedby={[row.description && `${rowId}-state`, row.alias && `${rowId}-alias`, row.meaning && `${rowId}-meaning`].filter(Boolean).join(" ") || undefined}
              data-focused={focused || undefined}
              data-applied={row.current || undefined}
              style={{ gridColumn: place.col + 1, gridRow: place.row + 1,
                ...(row.depth ? { paddingInlineStart: `calc(var(--palette-side) + var(--palette-inset) * ${1 + Math.min(row.depth, 4)})` } : {}) }}
              onMouseMove={event => {
                // Only a moving pointer takes focus from the keyboard: one that has gone a few pixels over this list.
                // A list that opens under a resting pointer sends a move too, and a touch of the desk is a pixel or two.
                if (pointer.current?.key !== listKey) pointer.current = { key: listKey, x: event.screenX, y: event.screenY, moved: false };
                const seen = pointer.current;
                seen.moved ||= Math.hypot(event.screenX - seen.x, event.screenY - seen.y) >= POINTER_MOVE;
                if (seen.moved && index !== focus && !row.disabled) setFocus(index);
              }}
              onMouseDown={event => event.preventDefault()}
              onClick={() => { if (!row.disabled) { setFocus(index); onRun(row, index); } }}
            >
              <span id={`${rowId}-label`} className={row.meaning ? "command-word" : "command-label"}
                data-swatch={row.swatch && ""} style={row.swatch ? { "--swatch": row.swatch } as CSSProperties : undefined}>{marked(row.label, row.ranges)}</span>
              {row.meaning && <span id={`${rowId}-meaning`} className="command-meaning">
                <span className="command-part">{row.meaning.part}</span> {row.meaning.definition}</span>}
              {row.current && <span className="command-current" aria-hidden="true">*</span>}
              {row.alias && <span className="command-alias" aria-hidden="true">· {marked(row.alias, row.aliasRanges)}</span>}
              {row.description && <span id={`${rowId}-state`} className="command-state visually-hidden">{row.description}</span>}
              {row.alias && <span id={`${rowId}-alias`} className="command-alias-state visually-hidden">matched {row.alias}</span>}
              {row.right && <span className="command-shortcut">{row.right}</span>}
            </div>;
          })}
          {!rows.length && <p className="command-empty" role="status">{emptyMessage}</p>}
          {position && <PositionLine line={position} />}
        </div>
      </div>}
      <div className="command-bar">
        <span className="command-prefix" aria-hidden="true">:</span>
        {crumb && <button type="button" className="command-crumb" tabIndex={-1} aria-label="Return to parent chooser"
          onMouseDown={event => event.preventDefault()} onClick={onBack}>{crumb} ›</button>}
        <input
          ref={inputRef}
          className="command-filter"
          role="combobox"
          aria-label={inputLabel}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeId}
          placeholder={placeholder}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={event => onQueryChange(event.currentTarget.value)}
        />
        {feedback && <span className="command-feedback" role="status"><MessageParts message={typeof feedback === "string" ? { text: feedback } : feedback} /></span>}
        {tabs.active && <span className="command-keys command-keys-extra" aria-hidden="true">{PREVIEW_KEY_HINT}</span>}
        <span className="command-keys" aria-hidden="true">{tabs.active ? SWITCHER_KEYS : focusedRow?.meaning ? MEANING_KEYS : keys}</span>
      </div>
    </div>
  );
}
