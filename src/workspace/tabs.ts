/**
 * Workspace tab rules (Workspace W0, approach C: PDF tabs in the shell window).
 *
 * Pure state only: no React, no renderer, no Tauri. App.tsx owns the live
 * readers and asks this module what to show, which readers to keep mounted
 * and which to retire.
 *
 * Awake and asleep: up to `awakeLimit` tabs are awake (their reader stays
 * mounted): the active tab, its next and previous tab in tab order (where
 * Ctrl+Tab and Ctrl+Shift+Tab go), then the most recently read others, so
 * stepping through tabs and going back to the last book land on a live reader.
 * Every other tab sleeps: it keeps only its identity and the
 * ReaderSnapshot its reader handed over when it was retired, and wakes by
 * reopening from that snapshot. A sleeping tab without a snapshot reopens at
 * its durable saved position.
 *
 * EPUB tabs (`kind: "epub"`) live in the same order and follow the same
 * rules, with two more: at most MAX_AWAKE_EPUBS of them are awake (the active
 * tab if it is one, then the most recently read live EPUBs), and an EPUB tab
 * other than the active one is awake only while its reader is live (`live`). A reader is a
 * webview that can only be prepared while it is shown, so an EPUB never wakes
 * in the background; an awake place it cannot use goes to a PDF tab instead.
 *
 * A tab never carries authority: `path` is the canonical path App.tsx already
 * acquired through Rust, and snapshots are parsed again by the reader that
 * restores them.
 */
import type { ReaderSnapshot } from "../reader/snapshot";

export type TabId = number;
export type TabKind = "pdf" | "epub";

export type WorkspaceTab = {
  id: TabId;
  kind: TabKind;
  /** Canonical path; null for a pathless (browser/test) document. */
  path: string | null;
  /** The file name; the tab is shown by its `title` when it has one (tabTitles.ts). */
  name: string;
  /** The book's own title (an EPUB's metadata, from its reader), kept through sleep, close and reopen. */
  title?: string | null;
  /** The snapshot handed over when this tab's reader was last retired. */
  snapshot: ReaderSnapshot | null;
};

export type ClosedTab = { id: TabId; kind: TabKind; path: string | null; name: string; title?: string | null; snapshot: ReaderSnapshot | null };

export type TabsState = {
  /**
   * Tab order: the order the books were opened, since a new tab always goes
   * last (moveTab changes it). Ctrl+Tab, Ctrl+1..9, Alt+1..9, the footer list
   * and the switcher previews all follow it.
   */
  tabs: readonly WorkspaceTab[];
  activeId: TabId | null;
  /** Awake tabs in wake order (see awakeSet), plus busy tabs past the limit. */
  awake: readonly TabId[];
  /**
   * Read tabs, most recently read first, for the awake set. A tab joins the
   * front only through `promoteRecent` (the shell calls it once a tab was
   * shown long enough or used), so glancing at a tab does not count. Tabs not
   * read yet are not in it.
   */
  recent: readonly TabId[];
  /**
   * Tabs that must not be put to sleep (an unfinished highlight draft, a
   * running search). They stay awake past `awakeLimit` until released.
   */
  busy: readonly TabId[];
  /**
   * EPUB tabs whose reader is live (a hosted webview, shown or hidden). Only
   * these can stay awake in the background (see awakeSet).
   */
  live: readonly TabId[];
  /** Closed tabs, most recently closed first. In memory only. */
  closed: readonly ClosedTab[];
  awakeLimit: number;
  nextId: TabId;
};

/** `kind` defaults to "pdf". */
export type OpenTabRequest = { path: string | null; name: string; title?: string | null; snapshot?: ReaderSnapshot | null; kind?: TabKind };

export const DEFAULT_AWAKE_LIMIT = 4;
export const MAX_AWAKE_LIMIT = 8;
export const MAX_TABS = 64;
export const MAX_CLOSED_TABS = 10;
/** EPUB readers are whole webviews (a web process each): at most this many stay awake. */
export const MAX_AWAKE_EPUBS = 2;

export function createTabs(options: { awakeLimit?: number } = {}): TabsState {
  const requested = options.awakeLimit ?? DEFAULT_AWAKE_LIMIT;
  const awakeLimit = Number.isFinite(requested) ? Math.min(MAX_AWAKE_LIMIT, Math.max(1, Math.trunc(requested))) : DEFAULT_AWAKE_LIMIT;
  return { tabs: [], activeId: null, awake: [], recent: [], busy: [], live: [], closed: [], awakeLimit, nextId: 1 };
}

export const activeTab = (state: TabsState): WorkspaceTab | null =>
  state.tabs.find(tab => tab.id === state.activeId) ?? null;

export const isAwake = (state: TabsState, id: TabId): boolean => state.awake.includes(id);

/** The open tab showing this canonical path, if any (one tab per path). */
export const tabForPath = (state: TabsState, path: string | null): WorkspaceTab | null =>
  path === null ? null : state.tabs.find(tab => tab.path === path) ?? null;

/**
 * The awake set: the active tab, its next and previous tab in tab order
 * (wrapping, as Ctrl+Tab does), then the EPUB places, then read tabs, most
 * recently read first, then unread tabs in tab order, up to `awakeLimit`; a
 * busy tab stays awake past it. The MAX_AWAKE_EPUBS EPUB places go to the
 * active tab if it is an EPUB, then the most recently read live EPUBs, then
 * any other live EPUB in tab order, so with a PDF active both go to background
 * EPUBs. They are taken right after the active tab and its neighbours. Any
 * other EPUB takes a place only while it is busy and live. Returns
 * `state.awake` itself when nothing changed.
 */
function awakeSet(state: TabsState): readonly TabId[] {
  const epubs = new Set(state.tabs.filter(tab => tab.kind === "epub").map(tab => tab.id));
  const places: TabId[] = [];
  const place = (id: TabId) => { if (places.length < MAX_AWAKE_EPUBS && epubs.has(id) && !places.includes(id)) places.push(id); };
  if (state.activeId !== null) place(state.activeId);
  for (const id of state.recent) if (state.live.includes(id)) place(id);
  for (const tab of state.tabs) if (state.live.includes(tab.id)) place(tab.id);
  const eligible = (id: TabId) => !epubs.has(id) || places.includes(id) ||
    (state.busy.includes(id) && state.live.includes(id));
  const open = new Set(state.tabs.filter(tab => eligible(tab.id)).map(tab => tab.id));
  const order: TabId[] = [];
  const add = (id: TabId | undefined) => { if (id !== undefined && open.has(id) && !order.includes(id)) order.push(id); };
  const index = state.tabs.findIndex(tab => tab.id === state.activeId);
  if (index >= 0) {
    const length = state.tabs.length;
    add(state.tabs[index].id);
    add(state.tabs[(index + 1) % length].id);
    add(state.tabs[(index - 1 + length) % length].id);
  }
  for (const id of places) add(id);
  for (const id of state.recent) add(id);
  for (const tab of state.tabs) add(tab.id);
  const awake = order.filter((id, position) => position < state.awakeLimit || state.busy.includes(id));
  return awake.length === state.awake.length && awake.every((id, position) => id === state.awake[position]) ? state.awake : awake;
}

/** Recomputes the awake set after a change to tabs, the active tab, recency or busy marks. */
function settle(state: TabsState): TabsState {
  const awake = awakeSet(state);
  return awake === state.awake ? state : { ...state, awake };
}

/** Makes `id` the active tab. It joins the recent order only through promoteRecent. */
function touch(state: TabsState, id: TabId): TabsState {
  return settle(state.activeId === id ? state : { ...state, activeId: id });
}

/**
 * Puts tab `id` at the front of the recent order: it was read (shown long
 * enough or used). This may change the awake set.
 */
export function promoteRecent(state: TabsState, id: TabId): TabsState {
  if (state.recent[0] === id || !state.tabs.some(tab => tab.id === id)) return state;
  return settle({ ...state, recent: [id, ...state.recent.filter(other => other !== id)] });
}

/**
 * Marks a tab busy (it must not sleep) or releases it. Releasing a tab past
 * the awake limit puts it to sleep now.
 */
export function setTabBusy(state: TabsState, id: TabId, busy: boolean): TabsState {
  if (!state.tabs.some(tab => tab.id === id) || state.busy.includes(id) === busy) return state;
  return settle({ ...state, busy: busy ? [...state.busy, id] : state.busy.filter(other => other !== id) });
}

/**
 * Marks an EPUB tab's reader live (its webview exists) or gone. A tab whose
 * reader went away (it slept, closed itself or failed) cannot stay awake in
 * the background. Once live, the snapshot it woke from is spent: until the reader
 * leaves a new one, the place to reopen at is the saved position (in Rust).
 */
export function setTabLive(state: TabsState, id: TabId, live: boolean): TabsState {
  if (!state.tabs.some(tab => tab.id === id && tab.kind === "epub") || state.live.includes(id) === live) return state;
  if (!live) return settle({ ...state, live: state.live.filter(other => other !== id) });
  const tabs = state.tabs.map(tab => tab.id === id && tab.snapshot ? { ...tab, snapshot: null } : tab);
  return settle({ ...state, tabs, live: [...state.live, id] });
}

/** The kind of tab `id`, if it is open. */
export const tabKind = (state: TabsState, id: TabId | null): TabKind | null =>
  state.tabs.find(tab => tab.id === id)?.kind ?? null;

const newTab = (id: TabId, request: OpenTabRequest): WorkspaceTab =>
  ({ id, kind: request.kind ?? "pdf", path: request.path, name: request.name, title: request.title ?? null, snapshot: request.snapshot ?? null });

/**
 * Opens a document in a new tab and makes it active. A path that is already
 * open activates its tab instead (the request's snapshot is ignored: the open
 * tab already knows its place). Returns the state unchanged at MAX_TABS.
 */
export function openTab(state: TabsState, request: OpenTabRequest): TabsState {
  const existing = tabForPath(state, request.path);
  if (existing) return touch(state, existing.id);
  if (state.tabs.length >= MAX_TABS) return state;
  const tab = newTab(state.nextId, request);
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
  const tab = newTab(state.nextId, request);
  const tabs = state.tabs.map(other => other.id === id ? tab : other);
  const recent = state.recent.filter(other => other !== id);
  const busy = state.busy.filter(other => other !== id);
  const live = state.live.filter(other => other !== id);
  return touch({ ...state, tabs, recent, busy, live, nextId: state.nextId + 1, closed: rememberClosed(state.closed, replaced, tab.path) }, tab.id);
}

export function activateTab(state: TabsState, id: TabId): TabsState {
  return state.tabs.some(tab => tab.id === id) ? touch(state, id) : state;
}

/** The next (+1) or previous (-1) tab in tab order, wrapping around. */
export function activateRelative(state: TabsState, delta: number): TabsState {
  if (state.tabs.length < 2 || !Number.isInteger(delta) || delta === 0) return state;
  const index = state.tabs.findIndex(tab => tab.id === state.activeId);
  const length = state.tabs.length;
  const next = (((index < 0 ? 0 : index) + delta) % length + length) % length;
  return touch(state, state.tabs[next].id);
}

/** Ctrl+1..Ctrl+8 pick that tab; Ctrl+9 picks the last tab. */
export function activateByNumber(state: TabsState, digit: number): TabsState {
  if (!Number.isInteger(digit) || digit < 1 || digit > 9 || !state.tabs.length) return state;
  const tab = digit === 9 ? state.tabs[state.tabs.length - 1] : state.tabs[digit - 1];
  return tab ? touch(state, tab.id) : state;
}

/**
 * The number shown on the tab at `index` (0-based) of `count` in the footer
 * list, matching activateByNumber: 1–8 on the first eight tabs and 9 on the
 * last one; with more than nine tabs the ones between them have none (null).
 */
export function tabNumber(index: number, count: number): number | null {
  if (index < 0 || index >= count) return null;
  if (index === count - 1) return Math.min(count, 9);
  return index < 8 ? index + 1 : null;
}

/**
 * Ctrl+Shift+PageDown (+1) and Ctrl+Shift+PageUp (-1): moves tab `id` one
 * place later or earlier in tab order (and so in Alt+1–9), without wrapping.
 * The active tab stays; its new neighbours join the awake set.
 */
export function moveTab(state: TabsState, id: TabId, delta: 1 | -1): TabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= state.tabs.length) return state;
  const tabs = [...state.tabs];
  [tabs[index], tabs[target]] = [tabs[target], tabs[index]];
  return settle({ ...state, tabs });
}

/** Adds `tab` to the closed list, one entry per path; `openPath` is now open, so it leaves the list. */
function rememberClosed(closed: readonly ClosedTab[], tab: WorkspaceTab, openPath: string | null = null): readonly ClosedTab[] {
  const entry: ClosedTab = { id: tab.id, kind: tab.kind, path: tab.path, name: tab.name, title: tab.title ?? null, snapshot: tab.snapshot };
  const rest = closed.filter(other => other.path === null || (other.path !== tab.path && other.path !== openPath));
  return [entry, ...rest].slice(0, MAX_CLOSED_TABS);
}

/**
 * Closes tab `id`. Closing the active tab activates its right neighbour, or
 * its left one when it was last (as browsers do); closing the last tab leaves
 * no active tab.
 */
export function closeTab(state: TabsState, id: TabId): TabsState {
  const index = state.tabs.findIndex(tab => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter(tab => tab.id !== id);
  const recent = state.recent.filter(other => other !== id);
  const busy = state.busy.filter(other => other !== id);
  const live = state.live.filter(other => other !== id);
  const closed = rememberClosed(state.closed, state.tabs[index]);
  const next = { ...state, tabs, recent, busy, live, closed };
  // Closing a background tab can give the active tab a new neighbour.
  if (state.activeId !== id) return settle(next);
  const neighbour = tabs[Math.min(index, tabs.length - 1)];
  return neighbour ? touch(next, neighbour.id) : { ...next, activeId: null, awake: [] };
}

/** Ctrl+Shift+T: reopens the most recently closed tab with its snapshot. */
export function reopenClosedTab(state: TabsState): TabsState {
  const [entry, ...closed] = state.closed;
  if (!entry) return state;
  const base = { ...state, closed };
  const reopened = openTab(base, { path: entry.path, name: entry.name, title: entry.title ?? null, snapshot: entry.snapshot, kind: entry.kind });
  // At MAX_TABS nothing opens and the entry stays reopenable.
  return reopened === base ? state : reopened;
}

/** Tab `id`'s book title (an EPUB reader's metadata); null or empty: none. Unchanged when it is the same. */
export function setTabTitle(state: TabsState, id: TabId, title: string | null): TabsState {
  const tab = state.tabs.find(other => other.id === id);
  const next = title || null;
  if (!tab || (tab.title ?? null) === next) return state;
  return { ...state, tabs: state.tabs.map(other => other.id === id ? { ...other, title: next } : other) };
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
