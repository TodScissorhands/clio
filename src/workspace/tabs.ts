/**
 * Workspace tab rules (Workspace W0, approach C: PDF tabs in the shell window).
 *
 * Pure state only: no React, no renderer, no Tauri. App.tsx owns the live
 * readers and asks this module what to show, which readers to keep mounted
 * and which to retire.
 *
 * Awake and asleep: the active tab and the most recently used tabs, up to
 * `awakeLimit` in all, are awake (their reader stays mounted). Every other tab
 * sleeps: it keeps only its identity and the ReaderSnapshot its reader handed
 * over when it was retired, and wakes by reopening from that snapshot. A
 * sleeping tab without a snapshot reopens at its durable saved position.
 *
 * A tab never carries authority: `path` is the canonical path App.tsx already
 * acquired through Rust, and snapshots are parsed again by the reader that
 * restores them.
 */
import type { ReaderSnapshot } from "../reader/snapshot";

export type TabId = number;

export type WorkspaceTab = {
  id: TabId;
  /** Canonical path; null for a pathless (browser/test) document. */
  path: string | null;
  name: string;
  /** The snapshot handed over when this tab's reader was last retired. */
  snapshot: ReaderSnapshot | null;
};

export type ClosedTab = { id: TabId; path: string | null; name: string; snapshot: ReaderSnapshot | null };

export type TabsState = {
  /** Number order: the order the books were opened (Ctrl+1..9, Alt+1..9). */
  tabs: readonly WorkspaceTab[];
  activeId: TabId | null;
  /** Every open tab, most recently read first (Ctrl+Tab order). */
  recent: readonly TabId[];
  /**
   * A Ctrl+Tab walk in progress (Ctrl still held): the recent order frozen at
   * its first step and the position reached. `recent` is reordered only when
   * the walk ends, so stepping through tabs does not shuffle the order.
   */
  walk: { order: readonly TabId[]; index: number } | null;
  /** Awake tabs, most recently used first; the active tab is first. */
  awake: readonly TabId[];
  /**
   * Tabs that must not be put to sleep (an unfinished highlight draft, a
   * running search). They stay awake past `awakeLimit` until released.
   */
  busy: readonly TabId[];
  /** Closed tabs, most recently closed first. In memory only. */
  closed: readonly ClosedTab[];
  awakeLimit: number;
  nextId: TabId;
};

export type OpenTabRequest = { path: string | null; name: string; snapshot?: ReaderSnapshot | null };

export const DEFAULT_AWAKE_LIMIT = 3;
export const MAX_AWAKE_LIMIT = 8;
export const MAX_TABS = 64;
export const MAX_CLOSED_TABS = 10;

export function createTabs(options: { awakeLimit?: number } = {}): TabsState {
  const requested = options.awakeLimit ?? DEFAULT_AWAKE_LIMIT;
  const awakeLimit = Number.isFinite(requested) ? Math.min(MAX_AWAKE_LIMIT, Math.max(1, Math.trunc(requested))) : DEFAULT_AWAKE_LIMIT;
  return { tabs: [], activeId: null, recent: [], walk: null, awake: [], busy: [], closed: [], awakeLimit, nextId: 1 };
}

export const activeTab = (state: TabsState): WorkspaceTab | null =>
  state.tabs.find(tab => tab.id === state.activeId) ?? null;

export const isAwake = (state: TabsState, id: TabId): boolean => state.awake.includes(id);

/** The open tab showing this canonical path, if any (one tab per path). */
export const tabForPath = (state: TabsState, path: string | null): WorkspaceTab | null =>
  path === null ? null : state.tabs.find(tab => tab.path === path) ?? null;

/** Keeps the first `awakeLimit` tabs awake, plus any busy tab past the limit. */
function trimAwake(state: TabsState, order: readonly TabId[]): readonly TabId[] {
  const awake = order.filter((id, index) => index < state.awakeLimit || state.busy.includes(id));
  return awake.length === state.awake.length && awake.every((id, index) => id === state.awake[index]) ? state.awake : awake;
}

const toFront = (order: readonly TabId[], id: TabId): readonly TabId[] =>
  order[0] === id ? order : [id, ...order.filter(other => other !== id)];

/**
 * Activates `id`: it moves to the front of the awake list (the oldest idle
 * tab goes to sleep) and, unless a Ctrl+Tab walk is stepping, to the front
 * of the recent order. Any activation other than a walk step ends the walk.
 */
function touch(state: TabsState, id: TabId, walkStep = false): TabsState {
  const walk = walkStep ? state.walk : null;
  const recent = walkStep ? state.recent : toFront(state.recent, id);
  if (state.activeId === id && state.awake[0] === id && state.recent === recent && state.walk === walk) return state;
  const awake = trimAwake(state, toFront(state.awake, id));
  return { ...state, activeId: id, awake, recent, walk };
}

/**
 * Marks a tab busy (it must not sleep) or releases it. Releasing a tab past
 * the awake limit puts it to sleep now.
 */
export function setTabBusy(state: TabsState, id: TabId, busy: boolean): TabsState {
  if (!state.tabs.some(tab => tab.id === id) || state.busy.includes(id) === busy) return state;
  const next = { ...state, busy: busy ? [...state.busy, id] : state.busy.filter(other => other !== id) };
  return { ...next, awake: trimAwake(next, next.awake) };
}

/**
 * Opens a document in a new tab and makes it active. A path that is already
 * open activates its tab instead (the request's snapshot is ignored: the open
 * tab already knows its place). Returns the state unchanged at MAX_TABS.
 */
export function openTab(state: TabsState, request: OpenTabRequest): TabsState {
  const existing = tabForPath(state, request.path);
  if (existing) return touch(state, existing.id);
  if (state.tabs.length >= MAX_TABS) return state;
  const tab: WorkspaceTab = { id: state.nextId, path: request.path, name: request.name, snapshot: request.snapshot ?? null };
  // Number order is opening order: a new tab always goes last.
  const tabs = [...state.tabs, tab];
  return touch({ ...state, tabs, nextId: state.nextId + 1, closed: state.closed.filter(entry => entry.path === null || entry.path !== tab.path) }, tab.id);
}

/**
 * Replaces the document of tab `id` in place (Open document while a tab is
 * active). The tab gets a new id, so a late snapshot from the replaced reader
 * cannot land on the new document; the replaced document joins the closed
 * list. A path open in another tab activates that tab instead.
 */
export function replaceTab(state: TabsState, id: TabId, request: OpenTabRequest): TabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return openTab(state, request);
  const existing = tabForPath(state, request.path);
  if (existing) return touch(state, existing.id);
  const replaced = state.tabs[index];
  const tab: WorkspaceTab = { id: state.nextId, path: request.path, name: request.name, snapshot: request.snapshot ?? null };
  const tabs = state.tabs.map(other => other.id === id ? tab : other);
  const awake = state.awake.filter(other => other !== id);
  const busy = state.busy.filter(other => other !== id);
  const recent = state.recent.filter(other => other !== id);
  return touch({ ...state, tabs, awake, busy, recent, nextId: state.nextId + 1, closed: rememberClosed(state.closed, replaced, tab.path) }, tab.id);
}

export function activateTab(state: TabsState, id: TabId): TabsState {
  return state.tabs.some(tab => tab.id === id) ? touch(state, id) : state;
}

/**
 * One Ctrl+Tab (+1) or Ctrl+Shift+Tab (-1) step through the recent order,
 * wrapping. The first step starts a walk from the active tab, so a single
 * Ctrl+Tab goes to the most recently read other tab; further steps while Ctrl
 * is held go further back (or forward with Shift). `endWalk` on Ctrl release
 * makes the chosen tab the most recent.
 */
export function walkRecent(state: TabsState, direction: 1 | -1): TabsState {
  if (state.recent.length < 2 || (direction !== 1 && direction !== -1)) return state;
  const order = state.walk?.order ?? state.recent;
  const length = order.length;
  const index = ((state.walk?.index ?? 0) + direction + length) % length;
  return touch({ ...state, walk: { order, index } }, order[index], true);
}

/** Ctrl released: the walk ends and its tab becomes the most recently read. */
export function endWalk(state: TabsState): TabsState {
  if (!state.walk) return state;
  const ended = { ...state, walk: null };
  return state.activeId === null ? ended : { ...ended, recent: toFront(state.recent, state.activeId) };
}

/** Ctrl+1..Ctrl+8 pick that tab; Ctrl+9 picks the last tab. */
export function activateByNumber(state: TabsState, digit: number): TabsState {
  if (!Number.isInteger(digit) || digit < 1 || digit > 9 || !state.tabs.length) return state;
  const tab = digit === 9 ? state.tabs[state.tabs.length - 1] : state.tabs[digit - 1];
  return tab ? touch(state, tab.id) : state;
}

/** Adds `tab` to the closed list, one entry per path; `openPath` is now open, so it leaves the list. */
function rememberClosed(closed: readonly ClosedTab[], tab: WorkspaceTab, openPath: string | null = null): readonly ClosedTab[] {
  const entry: ClosedTab = { id: tab.id, path: tab.path, name: tab.name, snapshot: tab.snapshot };
  const rest = closed.filter(other => other.path === null || (other.path !== tab.path && other.path !== openPath));
  return [entry, ...rest].slice(0, MAX_CLOSED_TABS);
}

/**
 * Closes tab `id`. Closing the active tab activates the most recently read
 * remaining tab; closing the last tab leaves no active tab.
 */
export function closeTab(state: TabsState, id: TabId): TabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.id !== id);
  const awake = state.awake.filter(other => other !== id);
  const busy = state.busy.filter(other => other !== id);
  const recent = state.recent.filter(other => other !== id);
  const closed = rememberClosed(state.closed, state.tabs[index]);
  const next = { ...state, tabs, awake, busy, recent, closed, walk: null };
  if (state.activeId !== id) return next;
  return recent.length ? touch(next, recent[0]) : { ...next, activeId: null };
}

/** Ctrl+Shift+T: reopens the most recently closed tab with its snapshot. */
export function reopenClosedTab(state: TabsState): TabsState {
  const [entry, ...closed] = state.closed;
  if (!entry) return state;
  const base = { ...state, closed };
  const reopened = openTab(base, { path: entry.path, name: entry.name, snapshot: entry.snapshot });
  // At MAX_TABS nothing opens and the entry stays reopenable.
  return reopened === base ? state : reopened;
}

/**
 * Records a tab's snapshot. App.tsx stores one each time the user switches
 * away (so an awake tab that later sleeps or crashes still has a recent
 * place) and when a reader is retired. It may arrive after the tab went to
 * sleep or closed; a tab or closed entry that no longer exists ignores it.
 */
export function storeSnapshot(state: TabsState, id: TabId, snapshot: ReaderSnapshot): TabsState {
  if (state.tabs.some(tab => tab.id === id)) {
    return { ...state, tabs: state.tabs.map(tab => tab.id === id ? { ...tab, snapshot } : tab) };
  }
  if (state.closed.some(entry => entry.id === id)) {
    return { ...state, closed: state.closed.map(entry => entry.id === id ? { ...entry, snapshot } : entry) };
  }
  return state;
}

/**
 * The readers App.tsx must mount (`wake`) and retire (`sleep`) to move from
 * `previous` to `next`. Closed and replaced tabs are in `sleep`.
 */
export function awakeChanges(previous: TabsState, next: TabsState): { wake: TabId[]; sleep: TabId[] } {
  return {
    wake: next.awake.filter(id => !previous.awake.includes(id)),
    sleep: previous.awake.filter(id => !next.awake.includes(id)),
  };
}
