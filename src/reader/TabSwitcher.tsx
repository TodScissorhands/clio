/**
 * The palette's tab switcher (docs/DESIGN.md, Document tabs), opened by the
 * Tabs row, `b` or `@` in the palette input. It replaces the palette's list
 * while the input starts with `@`: a Recent line over a fixed 2 × 6 grid of
 * the open tabs, and, when turned on with Tab, a preview panel on the right.
 * The rules live in tabSwitcherModel.ts. No animation, no scrollbars.
 */
import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type { Direction, MatchRange } from "./paletteModel";
import {
  filterCount, initialSwitcherFocus, moveSwitcherFocus, previewPictureBox, recentEntries, switcherEntries, switcherLayout,
  switcherHairline, switcherViewStart,
} from "./tabSwitcherModel";
import type { SwitcherEntry, SwitcherInput } from "./tabSwitcherModel";
import { viewStart } from "./paletteModel";
import { fullTitle } from "../workspace/tabTitles";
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

/** Recent names are cut here, so four fit on the line (fewer when they do not: see recentFit). */
const RECENT_NAME_LIMIT = 8;

const ARROWS: Record<string, Direction> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
/** Ctrl with h j k l (read from `code` too, so Caps Lock and layouts do not matter). */
const CTRL_MOVES: Record<string, Direction> = { KeyH: "left", KeyJ: "down", KeyK: "up", KeyL: "right", h: "left", j: "down", k: "up", l: "right" };

export function recentName(name: string): string {
  const title = fullTitle(name);
  return title.length > RECENT_NAME_LIMIT ? `${title.slice(0, RECENT_NAME_LIMIT - 1)}…` : title;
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
export function useTabSwitcher(source: TabSwitcherSource | null, filter: string, room: { width: number; height: number; size: number }, listId: string) {
  const scale = room.size / 11;
  const filtered = filter.trim().length > 0;
  // Titles are matched and shown without their file extension.
  const input: SwitcherInput | null = source ? { ...source.input, tabs: source.input.tabs.map(tab => ({ ...tab, name: fullTitle(tab.name) })) } : null;
  const entries = input ? switcherEntries(input, filter) : [];
  // With the preview shown, six tabs or fewer take one column beside it.
  const layout = switcherLayout(entries.length, filtered, !!source?.preview, { width: room.width, height: room.height, scale });
  const shape = layout.shape;
  // The Recent tabs that fit on their line, measured after layout (fewer at large chrome sizes).
  const allRecent = input ? recentEntries(input, filter) : [];
  const fitKey = `${allRecent.map(entry => entry.id).join(",")}|${room.width}|${room.size}`;
  const [recentFit, setRecentFit] = useState({ key: "", count: allRecent.length });
  const recent = allRecent.slice(0, recentFit.key === fitKey ? recentFit.count : allRecent.length);
  const recentRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const line = recentRef.current;
    if (!line) return;
    const top = line.querySelector<HTMLElement>(".switcher-recent-label")?.offsetTop ?? 0;
    const items = [...line.querySelectorAll<HTMLElement>(".switcher-recent-item")];
    const fitting = items.filter(item => item.offsetTop === top).length;
    if (fitting < items.length) setRecentFit({ key: fitKey, count: fitting });
  });
  const listKey = source ? `@${filter}|${input!.tabs.map(tab => tab.id).join(",")}|${recent.length}` : "";
  const fresh = () => {
    const focus = initialSwitcherFocus(recent, entries, input?.activeId ?? null, filtered);
    // The view opens on the current tab's column.
    const current = entries.findIndex(entry => entry.id === input?.activeId);
    const anchor = focus >= recent.length ? focus - recent.length : Math.max(0, current);
    return { key: listKey, focus, start: viewStart(anchor, 0, entries.length, shape) };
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
  const showPreview = !!source && layout.preview;

  const onKey = (event: ReactKeyboardEvent): boolean => {
    if (!source) return false;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const direction = plain && !event.shiftKey ? ARROWS[event.key] : ctrlOnly ? CTRL_MOVES[event.code] ?? CTRL_MOVES[event.key.toLowerCase()] : undefined;
    if (direction) {
      const from = latest.current.key === listKey ? latest.current.focus : focus;
      setFocus(moveSwitcherFocus(from, direction, recent.length, entries.length, shape.rows));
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

  const line = switcherHairline(entries.length, shape, start);
  const first = start * shape.rows;
  const shown = entries.slice(first, first + shape.rows * shape.cols);
  const previewed = focused ? input.tabs.find(tab => tab.id === focused.id) : undefined;
  const previewState = (entry: SwitcherEntry) => entry.id === input.activeId ? "current" : entry.asleep ? "asleep" : "awake";
  const pictureBox = showPreview ? previewPictureBox(shape.rows, scale) : null;
  const thumb = pictureBox && previewed ? source.thumb(previewed.id) : null;

  const sheet = (
    <div
      id={listId}
      role="listbox"
      aria-label="Tabs"
      className="command-sheet tab-switcher"
      data-rows={shape.rows}
      data-cols={shape.cols}
      data-preview={showPreview || undefined}
      style={{ "--palette-rows": shape.rows, "--palette-cols": shape.cols } as CSSProperties}
    >
      {/* Recent spans the whole sheet, over the columns and the preview. */}
      <div ref={recentRef} className="switcher-recent" data-hairline={line ? "true" : undefined}>
        {recent.length ? <>
          <span className="switcher-recent-label">Recent</span>
          {recent.map((entry, index) => (
            <span key={entry.id} id={optionId(index)} role="option" className="switcher-recent-item" data-key={`tab:${entry.id}`}
              aria-selected={index === focus} data-focused={index === focus || undefined} aria-label={`${entry.number} ${entry.name}`}
              onMouseDown={event => event.preventDefault()} onClick={() => source.onSwitch(entry.id)}>
              <span className="switcher-number">{entry.number}</span>{recentName(entry.name)}
            </span>
          ))}
        </> : <span className="switcher-recent-label">{filtered ? filterCount(entries.length, input.tabs.length) : filterCount(input.tabs.length, input.tabs.length).replace(/^\d+ of /, "")}</span>}
        {line && <div className="command-hairline switcher-hairline" aria-hidden="true"><i style={{ left: `${line.left * 100}%`, width: `${line.width * 100}%` }} /></div>}
      </div>
      <div className="switcher-body">
        <div className="command-list switcher-list" role="presentation">
          {shown.map((entry, offset) => {
            const index = recent.length + first + offset;
            const isFocused = index === focus;
            return (
              <div key={entry.id} id={optionId(index)} role="option" className="command-row switcher-row" data-key={`tab:${entry.id}`}
                data-asleep={entry.asleep || undefined} aria-selected={isFocused} data-focused={isFocused || undefined}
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
        </div>
        {/* Beside the rows only, its top level with the first row's; the focused row already shows the title. */}
        {showPreview && <div className="switcher-preview" aria-hidden="true">
          {pictureBox && <div className="switcher-picture" style={{ width: pictureBox.width, height: pictureBox.height }}>
            {thumb ? <img src={thumb.url} alt="" draggable={false} /> : null}</div>}
          {focused && <span className="switcher-preview-meta">{[previewed?.page != null ? `p. ${previewed.page}` : null, previewState(focused)].filter(Boolean).join(" · ")}</span>}
        </div>}
      </div>
    </div>
  );
  return { onKey, sheet, activeId: focused ? optionId(focus) : undefined, active: true };
}
