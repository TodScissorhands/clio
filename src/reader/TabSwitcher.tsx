/**
 * The palette's tab switcher (docs/DESIGN.md, Document tabs), opened by the
 * Tabs row, `b` or `@` in the palette input. It replaces the palette's list
 * while the input starts with `@`: one column as wide as its longest tab,
 * 7 rows in all, like every list (past 7 tabs a Recent line over 6 rows,
 * sliding by row), and, when turned on with Tab, a preview panel flush
 * against the sheet's right, the sheet's height, filled by the tab's picture.
 * The rules live in tabSwitcherModel.ts. No animation, no scrollbars.
 */
import { useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type { Direction, MatchRange } from "./paletteModel";
import {
  initialSwitcherFocus, moveSwitcherFocus, recentEntries, switcherEntries, switcherLayout,
  switcherPositionLine, switcherViewStart,
} from "./tabSwitcherModel";
import type { SwitcherEntry, SwitcherInput } from "./tabSwitcherModel";
import { entryWidth, listDirection, placeEntry, rowViewStart } from "./paletteModel";
import { PositionLine } from "./PositionLine";
import { shortened, tabFullTitle } from "../workspace/tabTitles";
import type { TabThumb } from "../workspace/tabPicture";

/** The shell's tabs as a reader sees them (App.tsx; stable for the reader's life). */
export type ShellTabs = {
  /** The tabs now, with fresh thumbnails of the live ones. */
  read: () => SwitcherInput;
  thumb: (id: number) => TabThumb | null;
  activate: (id: number) => void;
};

/** What a reader hands the palette to show its window's tabs. */
export type TabSwitcherSource = {
  input: SwitcherInput;
  /** A tab's last-seen page picture (shared with the Ctrl+Tab tiles), if one was drawn. */
  thumb: (id: number) => TabThumb | null;
  /** The preview panel is on (palette.tabPreview). */
  preview: boolean;
  onPreviewChange: (on: boolean) => void;
  /** Switches to tab `id`; the palette has already closed. */
  onSwitch: (id: number) => void;
};

/** The footer hint for the preview toggle, shown only while the switcher is open. */
export const PREVIEW_KEY_HINT = "⇥ preview";
export const SWITCHER_KEYS = "↵ switch · esc";

const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
/** Ctrl with h j k l (read from `code` too, so Caps Lock and layouts do not matter). */
const CTRL_MOVES: Record<string, Direction> = { KeyH: "left", KeyJ: "down", KeyK: "up", KeyL: "right", h: "left", j: "down", k: "up", l: "right" };

/** A Recent cell's name: the tab's short title, cut with an ellipsis only at the cell's real width (CSS). */
export function recentName(name: string): string {
  return shortened(name);
}

function marked(label: string, ranges: readonly MatchRange[]): ReactNode {
  if (!ranges.length) return label;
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

/**
 * The switcher's state and view for the palette. Called on every palette
 * render; with no source it shows nothing and handles no keys.
 */
export function useTabSwitcher(source: TabSwitcherSource | null, filter: string, room: { width: number; height: number; size: number }, listId: string, measure: ((text: string) => number) | null = null) {
  const scale = room.size / 11;
  const filtered = filter.trim().length > 0;
  // Tabs are matched and shown by their book titles, else their file names without the extension.
  const input: SwitcherInput | null = source ? { ...source.input, tabs: source.input.tabs.map(tab => ({ ...tab, name: tabFullTitle(tab) })) } : null;
  const entries = input ? switcherEntries(input, filter) : [];
  // Recent shows only past 7 open tabs, unfiltered, with a recent tab: 4 equal cells.
  const recent = input ? recentEntries(input, filter) : [];
  const recentLine = recent.length > 0;
  // As wide as the longest of all the tabs, so the sheet stays put while filtering.
  const longest = input && measure ? Math.max(0, ...switcherEntries(input, "").map(entry =>
    entryWidth({ number: String(entry.number), label: entry.name, flag: entry.flag }, measure, scale))) : 0;
  // The sheet is the same height with the preview on or off; the panel only adds width beside it.
  const layout = switcherLayout(entries.length, filtered, !!source?.preview, { width: room.width, height: room.height, scale }, recentLine, longest);
  const shape = layout.shape;
  const listKey = source ? `@${filter}|${input!.tabs.map(tab => tab.id).join(",")}|${recent.length}` : "";
  const fresh = () => {
    const focus = initialSwitcherFocus(recent, entries, input?.activeId ?? null, filtered, input?.previousId ?? null);
    // The view opens on the current tab's row.
    const current = entries.findIndex(entry => entry.id === input?.activeId);
    const anchor = focus >= recent.length ? focus - recent.length : Math.max(0, current);
    return { key: listKey, focus, start: rowViewStart(anchor, 0, entries.length, shape.rows) };
  };
  const [view, setView] = useState(fresh);
  const state = view.key === listKey ? view : fresh();
  const total = recent.length + entries.length;
  const focus = Math.max(0, Math.min(state.focus, total - 1));
  const start = switcherViewStart(focus, recent.length, state.start, entries.length, shape);
  const latest = useRef(state);
  if (latest.current.key !== listKey || latest.current.focus !== focus) latest.current = { key: listKey, focus, start };
  const setFocus = (next: number) => {
    const from = latest.current.key === listKey ? latest.current.start : start;
    latest.current = { key: listKey, focus: next, start: switcherViewStart(next, recent.length, from, entries.length, shape) };
    setView(latest.current);
  };
  const entryAt = (index: number): SwitcherEntry | undefined => index < recent.length ? recent[index] : entries[index - recent.length];
  const focused = entryAt(focus);
  const optionId = (index: number) => `${listId}-tab-${index}`;
  const panel = source ? layout.panel : null;

  const onKey = (event: ReactKeyboardEvent): boolean => {
    if (!source) return false;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const direction = plain && !event.shiftKey ? ARROWS[event.key] : ctrlOnly ? CTRL_MOVES[event.code] ?? CTRL_MOVES[event.key.toLowerCase()] : undefined;
    if (direction) {
      const from = latest.current.key === listKey ? latest.current.focus : focus;
      // While filtering the first match sits right above the input: ↑ goes to the next.
      setFocus(moveSwitcherFocus(from, listDirection(direction, filtered), recent.length, entries.length, shape.rows));
      return true;
    }
    if (event.key === "Enter" && plain) {
      if (focused) source.onSwitch(focused.id);
      return true;
    }
    if (event.key === "Tab" && plain) {
      source.onPreviewChange(!source.preview);
      return true;
    }
    return false;
  };

  if (!source || !input) return { onKey, sheet: null, activeId: undefined, active: false };

  const line = switcherPositionLine(entries.length, shape, start, filtered);
  const first = start;
  const shown = entries.slice(first, first + shape.rows);
  const thumb = panel && focused ? source.thumb(focused.id) : null;

  const list = (
    <div
      id={listId}
      role="listbox"
      aria-label="Tabs"
      className="command-sheet tab-switcher"
      data-rows={shape.rows}
      data-cols={shape.cols}
      data-kind="column"
      data-preview={panel ? true : undefined}
      style={{ "--palette-rows": shape.rows, "--palette-cols": shape.cols, "--palette-column-width": `${layout.width}px` } as CSSProperties}
    >
      {/* Recent spans the sheet's width, never the preview: equal cells, no label; hidden while filtering or with no recent tab. */}
      {recent.length > 0 && <div className="switcher-recent" role="group" aria-label="Recent tabs">
        {recent.map((entry, index) => (
          <span key={entry.id} id={optionId(index)} role="option" className="switcher-recent-item" data-key={`tab:${entry.id}`}
            aria-selected={index === focus} data-focused={index === focus || undefined} aria-label={`${entry.number} ${entry.name}`}
            onMouseDown={event => event.preventDefault()} onClick={() => source.onSwitch(entry.id)}>
            <span className="switcher-number">{entry.number}</span>{recentName(entry.name)}
          </span>
        ))}
      </div>}
      <div className="command-list switcher-list" role="presentation">
        {shown.map((entry, offset) => {
          const index = recent.length + first + offset;
          const isFocused = index === focus;
          const place = placeEntry(offset, shape.rows, filtered);
          return (
            <div key={entry.id} id={optionId(index)} role="option" className="command-row switcher-row" data-key={`tab:${entry.id}`}
              data-asleep={entry.asleep || undefined} aria-selected={isFocused} data-focused={isFocused || undefined}
              style={{ gridRow: place.row + 1, gridColumn: 1 }}
              aria-current={entry.flag === "*" || undefined} aria-label={`${entry.number} ${entry.name}${entry.flag === "*" ? ", current" : entry.flag === "-" ? ", previous" : ""}`}
              onMouseMove={event => { if ((event.movementX || event.movementY) && !isFocused) setFocus(index); }}
              onMouseDown={event => event.preventDefault()}
              onClick={() => source.onSwitch(entry.id)}>
              <span className="switcher-number">{entry.number}</span>
              <span className="command-label">{marked(entry.name, entry.ranges)}</span>
              {entry.flag && <span className="switcher-flag">{entry.flag}</span>}
            </div>
          );
        })}
        {!entries.length && <p className="command-empty" role="status">No tab matches</p>}
        {line && <PositionLine line={line} />}
      </div>
    </div>
  );
  // The panel stands flush against the sheet's right rule, the sheet's height;
  // the picture fills it edge to edge with no caption (the focused row names the tab).
  const sheet = (
    <div className="switcher-frame">
      {list}
      {panel && <div className="switcher-preview" aria-hidden="true" style={{ width: panel.width, height: panel.height }}>
        {thumb && <img className="switcher-picture" src={thumb.url} alt="" draggable={false} />}
      </div>}
    </div>
  );
  return { onKey, sheet, activeId: focused ? optionId(focus) : undefined, active: true };
}
