import { expect, test } from "bun:test";
import {
  MAX_CLOSED_TABS, MAX_TABS, activateByNumber, activateTab, activeTab, awakeChanges, closeTab, createTabs,
  endWalk, isAwake, openTab, reopenClosedTab, replaceTab, setTabBusy, storeSnapshot, tabForPath, walkRecent,
} from "../src/workspace/tabs";
import type { TabsState } from "../src/workspace/tabs";
import type { ReaderSnapshot } from "../src/reader/snapshot";

const snap = (page: number): ReaderSnapshot => ({
  version: 1, format: "pdf",
  position: { kind: "pdf", page, offset: 0 },
  view: { kind: "pdf", zoom: { mode: "fit-page" }, viewMode: "single", continuous: false },
});
const doc = (n: number) => ({ path: `/books/${n}.pdf`, name: `${n}.pdf` });
const openAll = (count: number, state: TabsState = createTabs()) => {
  for (let n = 1; n <= count; n++) state = openTab(state, doc(n));
  return state;
};
const names = (state: TabsState) => state.tabs.map(tab => tab.name);
const activeName = (state: TabsState) => activeTab(state)?.name ?? null;
const recentNames = (state: TabsState) => state.recent.map(id => state.tabs.find(tab => tab.id === id)!.name);
const awakeNames = (state: TabsState) => state.awake.map(id => state.tabs.find(tab => tab.id === id)!.name);

test("an empty workspace has no active tab and ignores navigation", () => {
  const state = createTabs();
  expect(activeTab(state)).toBeNull();
  expect(walkRecent(state, 1)).toBe(state);
  expect(endWalk(state)).toBe(state);
  expect(activateByNumber(state, 9)).toBe(state);
  expect(closeTab(state, 1)).toBe(state);
  expect(reopenClosedTab(state)).toBe(state);
});

test("the awake limit is clamped to 1..8 and defaults to 3", () => {
  expect(createTabs().awakeLimit).toBe(3);
  expect(createTabs({ awakeLimit: 0 }).awakeLimit).toBe(1);
  expect(createTabs({ awakeLimit: 99 }).awakeLimit).toBe(8);
  expect(createTabs({ awakeLimit: Number.NaN }).awakeLimit).toBe(3);
});

test("a new tab always goes last (opening order) and becomes active", () => {
  let state = openAll(3);
  expect(names(state)).toEqual(["1.pdf", "2.pdf", "3.pdf"]);
  state = activateByNumber(state, 1);
  state = openTab(state, doc(4));
  expect(names(state)).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"]);
  expect(activeName(state)).toBe("4.pdf");
  expect(recentNames(state)).toEqual(["4.pdf", "1.pdf", "3.pdf", "2.pdf"]);
});

test("opening a path that is already open activates its tab", () => {
  let state = openAll(3);
  const before = state.tabs.length;
  state = openTab(state, { ...doc(1), snapshot: snap(40) });
  expect(state.tabs.length).toBe(before);
  expect(activeName(state)).toBe("1.pdf");
  expect(tabForPath(state, "/books/1.pdf")?.snapshot).toBeNull();
});

test("pathless documents always get their own tab", () => {
  let state = openTab(createTabs(), { path: null, name: "a.pdf" });
  state = openTab(state, { path: null, name: "a.pdf" });
  expect(state.tabs.length).toBe(2);
  expect(tabForPath(state, null)).toBeNull();
});

test("only the most recently used tabs stay awake", () => {
  let state = openAll(4);
  expect(awakeNames(state)).toEqual(["4.pdf", "3.pdf", "2.pdf"]);
  expect(isAwake(state, state.tabs[0].id)).toBe(false);
  const previous = state;
  state = activateByNumber(state, 1);
  expect(awakeNames(state)).toEqual(["1.pdf", "4.pdf", "3.pdf"]);
  expect(awakeChanges(previous, state)).toEqual({ wake: [previous.tabs[0].id], sleep: [previous.tabs[1].id] });
  // Switching among awake tabs wakes and retires nothing.
  const again = activateByNumber(state, 4);
  expect(awakeChanges(state, again)).toEqual({ wake: [], sleep: [] });
  expect(awakeNames(again)).toEqual(["4.pdf", "1.pdf", "3.pdf"]);
});

test("activating the active tab returns the same state", () => {
  const state = openAll(2);
  expect(activateTab(state, state.activeId!)).toBe(state);
  expect(activateTab(state, 999)).toBe(state);
});

test("a single Ctrl+Tab goes to the most recently read tab and back", () => {
  let state = activateByNumber(activateByNumber(openAll(4), 2), 4);
  state = endWalk(walkRecent(state, 1));
  expect(activeName(state)).toBe("2.pdf");
  state = endWalk(walkRecent(state, 1));
  expect(activeName(state)).toBe("4.pdf");
  expect(recentNames(state)).toEqual(["4.pdf", "2.pdf", "3.pdf", "1.pdf"]);
  expect(walkRecent(openAll(1), 1)).toEqual(openAll(1));
});

test("holding Ctrl walks further back in recent order and reorders only on release", () => {
  let state = openAll(4); // recent: 4 3 2 1
  state = walkRecent(state, 1);
  state = walkRecent(state, 1);
  expect(activeName(state)).toBe("2.pdf");
  expect(recentNames(state)).toEqual(["4.pdf", "3.pdf", "2.pdf", "1.pdf"]);
  state = walkRecent(state, -1);
  expect(activeName(state)).toBe("3.pdf");
  state = walkRecent(state, 1);
  state = walkRecent(state, 1);
  state = walkRecent(state, 1);
  expect(activeName(state)).toBe("4.pdf"); // wrapped
  state = walkRecent(state, 1);
  state = endWalk(state);
  expect(state.walk).toBeNull();
  expect(recentNames(state)).toEqual(["3.pdf", "4.pdf", "2.pdf", "1.pdf"]);
});

test("Ctrl+Shift+Tab on its own goes to the least recently read tab", () => {
  const state = endWalk(walkRecent(openAll(3), -1));
  expect(activeName(state)).toBe("1.pdf");
});

test("another switch during a walk ends it and records the switch", () => {
  let state = walkRecent(openAll(3), 1);
  state = activateByNumber(state, 1);
  expect(state.walk).toBeNull();
  expect(recentNames(state)).toEqual(["1.pdf", "3.pdf", "2.pdf"]);
});

test("Ctrl+1..8 pick a tab, Ctrl+9 picks the last, missing numbers do nothing", () => {
  const state = openAll(10);
  expect(activeName(activateByNumber(state, 1))).toBe("1.pdf");
  expect(activeName(activateByNumber(state, 8))).toBe("8.pdf");
  expect(activeName(activateByNumber(activateByNumber(state, 1), 9))).toBe("10.pdf");
  const two = activateByNumber(openAll(2), 1);
  expect(activateByNumber(two, 5)).toBe(two);
  expect(activeName(activateByNumber(two, 9))).toBe("2.pdf");
  expect(activateByNumber(two, 0)).toBe(two);
});

test("closing the active tab activates the most recently read remaining tab", () => {
  let state = activateByNumber(activateByNumber(openAll(3), 1), 2); // recent: 2 1 3
  state = closeTab(state, state.activeId!);
  expect(names(state)).toEqual(["1.pdf", "3.pdf"]);
  expect(activeName(state)).toBe("1.pdf");
  state = closeTab(state, state.activeId!);
  expect(activeName(state)).toBe("3.pdf");
  state = closeTab(state, state.activeId!);
  expect(state.tabs).toEqual([]);
  expect(state.activeId).toBeNull();
  expect(state.awake).toEqual([]);
  expect(state.recent).toEqual([]);
});

test("closing a background tab keeps the active tab", () => {
  let state = openAll(3);
  const active = state.activeId;
  const previous = state;
  state = closeTab(state, state.tabs[1].id);
  expect(state.activeId).toBe(active);
  expect(awakeChanges(previous, state).sleep).toEqual([previous.tabs[1].id]);
});

test("Ctrl+Shift+T reopens the most recently closed tab with its snapshot", () => {
  let state = openAll(3);
  const closedId = state.tabs[2].id;
  state = closeTab(state, closedId);
  // The retired reader hands its snapshot over after the tab has closed.
  state = storeSnapshot(state, closedId, snap(12));
  state = reopenClosedTab(state);
  expect(activeName(state)).toBe("3.pdf");
  expect(activeTab(state)?.snapshot).toEqual(snap(12));
  expect(activeTab(state)?.id).not.toBe(closedId);
  expect(state.closed).toEqual([]);
});

test("opening a closed path again removes it from the closed list", () => {
  let state = openAll(2);
  state = closeTab(state, state.tabs[0].id);
  expect(state.closed.length).toBe(1);
  state = openTab(state, doc(1));
  expect(state.closed).toEqual([]);
  expect(reopenClosedTab(state)).toBe(state);
});

test("the closed list keeps one entry per path, newest first, at most MAX_CLOSED_TABS", () => {
  let state = openAll(MAX_CLOSED_TABS + 3);
  while (state.tabs.length) state = closeTab(state, state.tabs[0].id);
  expect(state.closed.length).toBe(MAX_CLOSED_TABS);
  expect(state.closed[0].name).toBe(`${MAX_CLOSED_TABS + 3}.pdf`);
  state = openTab(state, doc(MAX_CLOSED_TABS + 3));
  state = closeTab(state, state.activeId!);
  expect(state.closed.filter(entry => entry.path === `/books/${MAX_CLOSED_TABS + 3}.pdf`).length).toBe(1);
});

test("snapshots update open tabs and closed entries and ignore unknown ids", () => {
  let state = openAll(2);
  const id = state.tabs[0].id;
  state = storeSnapshot(state, id, snap(5));
  expect(state.tabs[0].snapshot).toEqual(snap(5));
  expect(storeSnapshot(state, 999, snap(1))).toBe(state);
});

test("replacing a tab keeps its place, gives it a new id and remembers the old document", () => {
  let state = activateByNumber(openAll(3), 2);
  const oldId = state.activeId!;
  const previous = state;
  state = replaceTab(state, oldId, doc(9));
  expect(names(state)).toEqual(["1.pdf", "9.pdf", "3.pdf"]);
  expect(state.activeId).not.toBe(oldId);
  expect(recentNames(state)[0]).toBe("9.pdf");
  expect(state.recent).not.toContain(oldId);
  expect(state.closed[0].name).toBe("2.pdf");
  expect(awakeChanges(previous, state).sleep).toContain(oldId);
  // A late snapshot from the replaced reader lands on the closed entry, not the new document.
  state = storeSnapshot(state, oldId, snap(3));
  expect(activeTab(state)?.snapshot).toBeNull();
  expect(state.closed[0].snapshot).toEqual(snap(3));
});

test("replacing with a path open in another tab activates that tab", () => {
  const state = activateByNumber(openAll(3), 1);
  const next = replaceTab(state, state.activeId!, doc(3));
  expect(names(next)).toEqual(names(state));
  expect(activeName(next)).toBe("3.pdf");
});

test("replacing with no tabs opens one", () => {
  const state = replaceTab(createTabs(), 1, doc(1));
  expect(names(state)).toEqual(["1.pdf"]);
});

test("no tab opens beyond MAX_TABS, and a reopen at the limit keeps its entry", () => {
  let state = openAll(MAX_TABS);
  expect(openTab(state, doc(MAX_TABS + 1))).toBe(state);
  state = closeTab(state, state.activeId!);
  state = openTab(state, doc(MAX_TABS + 1));
  expect(state.tabs.length).toBe(MAX_TABS);
  expect(reopenClosedTab(state)).toBe(state);
});

test("a busy tab never goes to sleep and sleeps once released", () => {
  let state = openAll(3);
  const draft = state.tabs[0].id;
  state = setTabBusy(state, draft, true);
  expect(setTabBusy(state, draft, true)).toBe(state);
  state = openTab(state, doc(4));
  state = openTab(state, doc(5));
  expect(awakeNames(state)).toEqual(["5.pdf", "4.pdf", "3.pdf", "1.pdf"]);
  const previous = state;
  state = setTabBusy(state, draft, false);
  expect(awakeNames(state)).toEqual(["5.pdf", "4.pdf", "3.pdf"]);
  expect(awakeChanges(previous, state)).toEqual({ wake: [], sleep: [draft] });
});

test("releasing a busy tab within the limit keeps it awake", () => {
  let state = setTabBusy(openAll(2), 1, true);
  state = setTabBusy(state, 1, false);
  expect(awakeNames(state)).toEqual(["2.pdf", "1.pdf"]);
  expect(setTabBusy(state, 999, true)).toBe(state);
});

test("closing or replacing a busy tab clears its busy mark", () => {
  let state = setTabBusy(openAll(2), 2, true);
  expect(closeTab(state, 2).busy).toEqual([]);
  expect(replaceTab(state, 2, doc(7)).busy).toEqual([]);
});
