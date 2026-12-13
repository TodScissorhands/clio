import { expect, test } from "bun:test";
import {
  MAX_CLOSED_TABS, MAX_TABS, activateByNumber, activateTab, activeTab, awakeChanges, closeTab, createTabs,
  activateRelative, isAwake, moveTab, openTab, promoteRecent, recentOrder, reopenClosedTab, replaceTab, setTabBusy, storeSnapshot, tabForPath,
  tabNumber,
} from "../src/workspace/tabs";
import type { TabsState } from "../src/workspace/tabs";
import type { ReaderSnapshot } from "../src/reader/snapshot";

const snap = (page: number): ReaderSnapshot => ({
  version: 1, format: "pdf",
  position: { kind: "pdf", page, offset: 0 },
  view: { kind: "pdf", zoom: { mode: "fit-page" }, viewMode: "single", continuous: false },
});
const doc = (n: number) => ({ path: `/books/${n}.pdf`, name: `${n}.pdf` });
/** The shell promotes the shown tab once it was read (shown long enough or used). */
const read = (state: TabsState) => state.activeId === null ? state : promoteRecent(state, state.activeId);
/** Opens and reads documents `from`..`count` in turn. */
const openAll = (count: number, state: TabsState = createTabs(), from = 1) => {
  for (let n = from; n <= count; n++) state = read(openTab(state, doc(n)));
  return state;
};
const names = (state: TabsState) => state.tabs.map(tab => tab.name);
const activeName = (state: TabsState) => activeTab(state)?.name ?? null;
const awakeNames = (state: TabsState) => state.awake.map(id => state.tabs.find(tab => tab.id === id)!.name);

test("an empty workspace has no active tab and ignores navigation", () => {
  const state = createTabs();
  expect(activeTab(state)).toBeNull();
  expect(activateRelative(state, 1)).toBe(state);
  expect(activateByNumber(state, 9)).toBe(state);
  expect(closeTab(state, 1)).toBe(state);
  expect(reopenClosedTab(state)).toBe(state);
});

test("the awake limit is clamped to 1..8 and defaults to 4", () => {
  expect(createTabs().awakeLimit).toBe(4);
  expect(createTabs({ awakeLimit: 0 }).awakeLimit).toBe(1);
  expect(createTabs({ awakeLimit: 99 }).awakeLimit).toBe(8);
  expect(createTabs({ awakeLimit: Number.NaN }).awakeLimit).toBe(4);
});

test("a new tab always goes last (opening order) and becomes active", () => {
  let state = openAll(3);
  expect(names(state)).toEqual(["1.pdf", "2.pdf", "3.pdf"]);
  state = activateByNumber(state, 1);
  state = openTab(state, doc(4));
  expect(names(state)).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"]);
  expect(activeName(state)).toBe("4.pdf");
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

test("the active tab and then the most recently used tabs stay awake", () => {
  let state = openAll(6);
  // 6 is active; 5, 4 and 3 were read most recently before it.
  expect(awakeNames(state)).toEqual(["6.pdf", "5.pdf", "4.pdf", "3.pdf"]);
  expect(isAwake(state, state.tabs[1].id)).toBe(false);
  // Switching to an awake tab wakes and retires nothing.
  let previous = state;
  state = read(activateByNumber(state, 3));
  expect(awakeNames(state)).toEqual(["3.pdf", "6.pdf", "5.pdf", "4.pdf"]);
  expect(awakeChanges(previous, state)).toEqual({ wake: [], sleep: [] });
  // Switching to a sleeping tab wakes it and retires the least recently used.
  previous = state;
  state = activateByNumber(state, 1);
  expect(awakeNames(state)).toEqual(["1.pdf", "3.pdf", "6.pdf", "5.pdf"]);
  expect(awakeChanges(previous, state)).toEqual({ wake: [1], sleep: [4] });
});

test("glancing at tabs does not push the last book read out of the awake set", () => {
  let state = openAll(5);
  const a = state.tabs[0].id;
  state = read(activateByNumber(state, 1)); // read A
  state = read(activateByNumber(state, 2)); // read B
  for (const n of [3, 4, 5]) state = activateByNumber(state, n); // glance at C, D and E
  expect(activeName(state)).toBe("5.pdf");
  expect(isAwake(state, a)).toBe(true);
  // Ctrl+Tab goes back to B, then A: the same order the awake set follows.
  expect(recentOrder(state).slice(0, 3)).toEqual([5, 2, 1]);
  expect(state.awake.slice(0, 3)).toEqual([5, 2, 1]);
});

test("the recent order is the active tab, then read tabs, then unread tabs in tab order", () => {
  let state = openTab(openTab(openTab(createTabs(), doc(1)), doc(2)), doc(3)); // none read
  expect(state.recent).toEqual([]);
  expect(recentOrder(state)).toEqual([3, 1, 2]);
  state = read(activateByNumber(state, 2));
  expect(recentOrder(activateByNumber(state, 1))).toEqual([1, 2, 3]);
  expect(promoteRecent(state, 2)).toBe(state);
  expect(promoteRecent(state, 999)).toBe(state);
  // Closing a tab drops it from the recent order.
  expect(closeTab(state, 2).recent).toEqual([]);
});

test("the footer numbers match Ctrl+1..9: 1-8, then 9 on the last tab", () => {
  const numbers = (count: number) => Array.from({ length: count }, (_, index) => tabNumber(index, count));
  expect(numbers(3)).toEqual([1, 2, 3]);
  expect(numbers(9)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(numbers(12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, null, null, null, 9]);
  expect(numbers(10)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, null, 9]);
  expect(tabNumber(-1, 3)).toBeNull();
  expect(tabNumber(3, 3)).toBeNull();
  // Each number picks the tab it is shown on.
  const state = openAll(12);
  numbers(12).forEach((n, index) => { if (n !== null) expect(activateByNumber(state, n).activeId).toBe(state.tabs[index].id); });
});

test("with an awake limit of 1 only the active tab is awake", () => {
  let state = openAll(3, createTabs({ awakeLimit: 1 }));
  expect(awakeNames(state)).toEqual(["3.pdf"]);
  state = activateRelative(state, 1);
  expect(awakeNames(state)).toEqual(["1.pdf"]);
});

for (const count of [3, 5, 6, 9]) {
  test(`${count} tabs: going back to the previous book always finds it awake`, () => {
    let state = read(activateByNumber(openAll(count), 2));
    for (let n = 1; n <= count; n++) {
      const previousId = state.activeId!;
      state = read(activateByNumber(state, n));
      const back = activateTab(state, previousId);
      expect(isAwake(state, previousId)).toBe(true);
      expect(awakeChanges(state, back).wake).toEqual([]);
      expect(state.awake.length).toBe(Math.min(count, state.awakeLimit));
    }
  });
}

test("closing a background tab wakes the next most recent tab", () => {
  let state = read(activateByNumber(openAll(6), 3)); // awake 3, 6, 5, 4
  const previous = state;
  state = closeTab(state, state.tabs[3].id); // close 4: 2 is the next most recent
  expect(awakeNames(state)).toEqual(["3.pdf", "6.pdf", "5.pdf", "2.pdf"]);
  expect(awakeChanges(previous, state).wake).toEqual([2]);
});

test("moving a tab swaps it with its neighbour and stops at either end", () => {
  let state = activateByNumber(openAll(3), 2);
  const awake = state.awake;
  state = moveTab(state, state.activeId!, 1);
  expect(names(state)).toEqual(["1.pdf", "3.pdf", "2.pdf"]);
  expect(activeName(state)).toBe("2.pdf");
  expect(state.awake).toEqual(awake);
  expect(moveTab(state, state.activeId!, 1)).toBe(state);
  state = moveTab(moveTab(state, state.activeId!, -1), state.activeId!, -1);
  expect(names(state)).toEqual(["2.pdf", "1.pdf", "3.pdf"]);
  expect(moveTab(state, state.activeId!, -1)).toBe(state);
  expect(moveTab(state, 999, 1)).toBe(state);
});

test("activating the active tab returns the same state", () => {
  const state = openAll(2);
  expect(activateTab(state, state.activeId!)).toBe(state);
  expect(activateTab(state, 999)).toBe(state);
});

test("Ctrl+Tab goes to the next tab in tab order and wraps from last to first", () => {
  let state = activateByNumber(openAll(4), 2);
  state = activateRelative(state, 1);
  expect(activeName(state)).toBe("3.pdf");
  state = activateRelative(state, 1);
  expect(activeName(state)).toBe("4.pdf");
  state = activateRelative(state, 1);
  expect(activeName(state)).toBe("1.pdf");
  expect(names(state)).toEqual(["1.pdf", "2.pdf", "3.pdf", "4.pdf"]); // switching never reorders
});

test("Ctrl+Shift+Tab goes to the previous tab and wraps from first to last", () => {
  let state = activateByNumber(openAll(3), 2);
  state = activateRelative(state, -1);
  expect(activeName(state)).toBe("1.pdf");
  state = activateRelative(state, -1);
  expect(activeName(state)).toBe("3.pdf");
});

test("with two tabs, Ctrl+Tab flips between them from either side", () => {
  let state = activateByNumber(openAll(2), 1);
  for (const expected of ["2.pdf", "1.pdf", "2.pdf", "1.pdf"]) {
    state = activateRelative(state, 1);
    expect(activeName(state)).toBe(expected);
  }
  const one = openAll(1);
  expect(activateRelative(one, 1)).toBe(one);
  expect(activateRelative(one, -1)).toBe(one);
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

test("closing the active tab goes to the tab on its right, or its left when it was last", () => {
  let state = activateByNumber(activateByNumber(openAll(4), 3), 2); // 2 was read last, 3 before
  state = closeTab(state, state.activeId!);
  expect(names(state)).toEqual(["1.pdf", "3.pdf", "4.pdf"]);
  expect(activeName(state)).toBe("3.pdf"); // right neighbour
  state = activateByNumber(state, 9);
  state = closeTab(state, state.activeId!);
  expect(activeName(state)).toBe("3.pdf"); // was last: left neighbour
  state = closeTab(state, state.activeId!);
  expect(activeName(state)).toBe("1.pdf");
  state = closeTab(state, state.activeId!);
  expect(state.tabs).toEqual([]);
  expect(state.activeId).toBeNull();
  expect(state.awake).toEqual([]);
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
  expect(activeName(state)).toBe("9.pdf");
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
  const draft = state.tabs[1].id;
  state = setTabBusy(state, draft, true);
  expect(setTabBusy(state, draft, true)).toBe(state);
  state = openAll(7, state, 4);
  expect(awakeNames(state)).toEqual(["7.pdf", "6.pdf", "5.pdf", "4.pdf", "2.pdf"]);
  const previous = state;
  state = setTabBusy(state, draft, false);
  expect(awakeNames(state)).toEqual(["7.pdf", "6.pdf", "5.pdf", "4.pdf"]);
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
