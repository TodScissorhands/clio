import { expect, test } from "bun:test";
import {
  MAX_CLOSED_TABS, MAX_TABS, activateByNumber, activateTab, activeTab, awakeChanges, closeTab, createTabs,
  activateRelative, isAwake, moveTab, openTab, promoteRecent, reopenClosedTab, replaceTab, setTabBusy, setTabLive, storeSnapshot, tabForPath,
  tabKind, tabNumber, MAX_AWAKE_EPUBS, setTabTitle,
} from "../src/workspace/tabs";
import type { TabsState } from "../src/workspace/tabs";
import { pointerMoved } from "../src/workspace/useEpubTabs";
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

test("the active tab, its tab-order neighbours and the most recently read tab stay awake", () => {
  let state = openAll(6);
  // 6 is active; 1 is next (wrapping) and 5 previous; 4 was read most recently before them.
  expect(awakeNames(state)).toEqual(["6.pdf", "1.pdf", "5.pdf", "4.pdf"]);
  expect(isAwake(state, state.tabs[1].id)).toBe(false);
  // Reading 3: its neighbours 4 and 2, then 6, the book read before it.
  let previous = state;
  state = read(activateByNumber(state, 3));
  expect(awakeNames(state)).toEqual(["3.pdf", "4.pdf", "2.pdf", "6.pdf"]);
  expect(awakeChanges(previous, state)).toEqual({ wake: [3, 2], sleep: [1, 5] });
  // A glance at 5 wakes it; 3, still the last book read, stays awake.
  previous = state;
  state = activateByNumber(state, 5);
  expect(awakeNames(state)).toEqual(["5.pdf", "6.pdf", "4.pdf", "3.pdf"]);
  expect(awakeChanges(previous, state)).toEqual({ wake: [5], sleep: [2] });
});

test("glancing at tabs does not push the last book read out of the awake set", () => {
  let state = openAll(8);
  state = read(activateByNumber(state, 1)); // read A
  state = read(activateByNumber(state, 2)); // read B
  for (const n of [3, 4, 5]) state = activateByNumber(state, n); // glance at C, D and E
  expect(activeName(state)).toBe("5.pdf");
  expect(awakeNames(state)).toEqual(["5.pdf", "6.pdf", "4.pdf", "2.pdf"]);
});

test("unread tabs fill the awake set in tab order; promoting is idempotent", () => {
  let state = openTab(openTab(openTab(openTab(openTab(createTabs(), doc(1)), doc(2)), doc(3)), doc(4)), doc(5)); // none read
  expect(state.recent).toEqual([]);
  expect(awakeNames(state)).toEqual(["5.pdf", "1.pdf", "4.pdf", "2.pdf"]);
  state = read(activateByNumber(state, 2));
  expect(state.recent).toEqual([2]);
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
  test(`${count} tabs: Ctrl+Tab and Ctrl+Shift+Tab always land on a live tab`, () => {
    for (const reading of [true, false]) {
      let state = openAll(count);
      for (let n = 1; n <= count; n++) {
        state = activateByNumber(state, n);
        if (reading) state = read(state);
        for (const direction of [1, -1]) {
          const next = activateRelative(state, direction);
          expect(isAwake(state, next.activeId!)).toBe(true);
          // At most one tab (the new far neighbour) has to wake, in the background.
          expect(awakeChanges(state, next).wake.length).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  test(`${count} tabs: going back to the previous book always finds it awake`, () => {
    let state = read(activateByNumber(openAll(count), 2));
    for (let n = 1; n <= count; n++) {
      const previousId = state.activeId!;
      state = read(activateByNumber(state, n));
      const back = activateTab(state, previousId);
      expect(isAwake(state, previousId)).toBe(true);
      expect(awakeChanges(state, back).wake.length).toBeLessThanOrEqual(1);
      expect(state.awake.length).toBe(Math.min(count, state.awakeLimit));
    }
  });
}

test("closing a background tab gives the active tab a new neighbour", () => {
  let state = read(activateByNumber(openAll(6), 3)); // awake 3, 4, 2, 6
  const previous = state;
  state = closeTab(state, state.tabs[3].id); // close 4: 5 is the new next tab
  expect(awakeNames(state)).toEqual(["3.pdf", "5.pdf", "2.pdf", "6.pdf"]);
  expect(awakeChanges(previous, state).wake).toEqual([5]);
});

test("moving a tab swaps it with its neighbour and stops at either end", () => {
  let state = activateByNumber(openAll(3), 2);
  const awake = [...state.awake].sort();
  state = moveTab(state, state.activeId!, 1);
  expect(names(state)).toEqual(["1.pdf", "3.pdf", "2.pdf"]);
  expect(activeName(state)).toBe("2.pdf");
  expect([...state.awake].sort()).toEqual(awake);
  expect(moveTab(state, state.activeId!, 1)).toBe(state);
  state = moveTab(moveTab(state, state.activeId!, -1), state.activeId!, -1);
  expect(names(state)).toEqual(["2.pdf", "1.pdf", "3.pdf"]);
  expect(moveTab(state, state.activeId!, -1)).toBe(state);
  expect(moveTab(state, 999, 1)).toBe(state);
});

test("moving the active tab wakes its new neighbours", () => {
  let state = read(activateByNumber(openAll(6), 3)); // awake 3, 4, 2, 6
  state = moveTab(state, state.activeId!, 1); // 1 2 4 3 5 6
  expect(awakeNames(state)).toEqual(["3.pdf", "5.pdf", "4.pdf", "6.pdf"]);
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
  expect(awakeNames(state)).toEqual(["7.pdf", "1.pdf", "6.pdf", "5.pdf", "2.pdf"]);
  const previous = state;
  state = setTabBusy(state, draft, false);
  expect(awakeNames(state)).toEqual(["7.pdf", "1.pdf", "6.pdf", "5.pdf"]);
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

// EPUB tabs: the same order and rules, at most two awake, never woken in the background.
const book = (n: number) => ({ path: `/books/${n}.epub`, name: `${n}.epub`, kind: "epub" as const });
/** Opens, shows (its reader is live while shown) and reads an EPUB. */
const openBook = (state: TabsState, n: number) => {
  state = openTab(state, book(n));
  return read(setTabLive(state, state.activeId!, true));
};
const idOf = (state: TabsState, name: string) => state.tabs.find(tab => tab.name === name)!.id;

test("a tab has a kind, PDF unless the request says EPUB, kept when closed and reopened", () => {
  let state = openTab(createTabs(), doc(1));
  expect(activeTab(state)!.kind).toBe("pdf");
  state = openBook(state, 2);
  expect(activeTab(state)!.kind).toBe("epub");
  expect(tabKind(state, idOf(state, "2.epub"))).toBe("epub");
  expect(tabKind(state, 999)).toBeNull();
  state = closeTab(state, state.activeId!);
  expect(state.closed[0]!.kind).toBe("epub");
  state = reopenClosedTab(state);
  expect(activeTab(state)).toMatchObject({ name: "2.epub", kind: "epub" });
  expect(state.live).toEqual([]);
  expect(names(state)).toEqual(["1.pdf", "2.epub"]);
});

test("one tab per path across kinds, and a replaced tab takes the new kind", () => {
  let state = openBook(openTab(createTabs(), doc(1)), 2);
  const again = openTab(state, book(2));
  expect(again.tabs.length).toBe(2);
  state = activateTab(state, idOf(state, "1.pdf"));
  state = replaceTab(state, state.activeId!, book(3));
  expect(activeTab(state)).toMatchObject({ name: "3.epub", kind: "epub" });
  expect(state.closed[0]).toMatchObject({ name: "1.pdf", kind: "pdf" });
  const replaced = state.activeId!;
  state = replaceTab(setTabLive(state, replaced, true), replaced, doc(4));
  expect(activeTab(state)!.kind).toBe("pdf");
  expect(state.live).not.toContain(replaced);
});

test("at most two EPUBs are awake: the active one and the most recently read other live one", () => {
  expect(MAX_AWAKE_EPUBS).toBe(2);
  let state = createTabs();
  for (const n of [1, 2, 3]) state = openBook(state, n);
  // 3 active; 2 read before it and still live; 1 slept even though it is a neighbour.
  expect(awakeNames(state)).toEqual(["3.epub", "2.epub"]);
  // Its reader closes once asleep: the shell reports it gone.
  state = setTabLive(state, idOf(state, "1.epub"), false);
  expect(awakeNames(state)).toEqual(["3.epub", "2.epub"]);
  // Back to 1: it wakes in the foreground; 3 was read last, so 2 sleeps.
  state = read(setTabLive(activateTab(state, idOf(state, "1.epub")), idOf(state, "1.epub"), true));
  expect(awakeNames(state)).toEqual(["1.epub", "3.epub"]);
});

test("an EPUB that is not live never takes an awake place from a PDF", () => {
  let state = openAll(4);
  state = openTab(state, book(5));
  // Shown (live) and read, then the user goes back to PDF 4: 5 stays live and awake.
  state = read(setTabLive(state, state.activeId!, true));
  state = read(activateTab(state, idOf(state, "4.pdf")));
  expect(awakeNames(state)).toEqual(["4.pdf", "5.epub", "3.pdf", "2.pdf"]);
  // Its reader goes (it slept or closed itself): its place goes to a PDF, not kept for a background wake.
  state = setTabLive(state, idOf(state, "5.epub"), false);
  expect(awakeNames(state)).toEqual(["4.pdf", "3.pdf", "2.pdf", "1.pdf"]);
  expect(isAwake(state, idOf(state, "5.epub"))).toBe(false);
});

test("an unread or not-live EPUB neighbour is skipped; the active EPUB is always awake", () => {
  let state = openAll(2);
  state = openTab(state, book(3));
  // Active even before its reader is live, so the shell wakes it in the foreground.
  expect(awakeNames(state)).toEqual(["3.epub", "1.pdf", "2.pdf"]);
  state = setTabLive(state, idOf(state, "3.epub"), true);
  // Shown but not read yet: its reader is live, so it keeps an EPUB place in the background.
  state = activateTab(state, idOf(state, "1.pdf"));
  expect(awakeNames(state)).toEqual(["1.pdf", "2.pdf", "3.epub"]);
});

test("with a PDF active both EPUB places go to background EPUBs, lap after lap", () => {
  let state = createTabs();
  for (const n of [1, 2]) state = openBook(state, n);
  state = read(openTab(state, doc(3)));
  expect(awakeNames(state)).toEqual(["3.pdf", "1.epub", "2.epub"]);
  // EPUB, EPUB, PDF and round again, twice: neither EPUB ever sleeps.
  for (let lap = 0; lap < 2; lap++) {
    for (const name of ["1.epub", "2.epub", "3.pdf"]) {
      state = read(activateTab(state, idOf(state, name)));
      expect(new Set(awakeNames(state))).toEqual(new Set(["1.epub", "2.epub", "3.pdf"]));
    }
  }
});

test("the EPUB places come right after the active tab and its neighbours, within the limit", () => {
  let state = openAll(4);
  for (const n of [5, 6]) state = openBook(state, n);
  state = read(activateTab(state, idOf(state, "2.pdf")));
  // 2 active, 3 and 1 its neighbours, then the most recently read EPUB: still four in all.
  expect(awakeNames(state)).toEqual(["2.pdf", "3.pdf", "1.pdf", "6.epub"]);
  // Three live EPUBs: at most two are awake.
  state = openBook(state, 7);
  state = read(activateTab(state, idOf(state, "1.pdf")));
  const epubs = awakeNames(state).filter(name => name.endsWith(".epub"));
  expect(epubs).toEqual(["7.epub", "6.epub"]);
});

test("a busy live EPUB stays awake past the cap until released", () => {
  let state = createTabs();
  for (const n of [1, 2]) state = openBook(state, n);
  state = setTabBusy(state, idOf(state, "1.epub"), true);
  state = openBook(state, 3);
  // 1 is 3's next tab (wrapping), so it comes before 2 in wake order.
  expect(awakeNames(state)).toEqual(["3.epub", "1.epub", "2.epub"]);
  state = setTabBusy(state, idOf(state, "1.epub"), false);
  expect(awakeNames(state)).toEqual(["3.epub", "2.epub"]);
  // 1 slept: the shell retires its reader and reports it gone.
  state = setTabLive(state, idOf(state, "1.epub"), false);
  // Busy alone is not enough: a reader that is not live cannot be kept.
  state = setTabBusy(setTabLive(state, idOf(state, "2.epub"), false), idOf(state, "2.epub"), true);
  expect(awakeNames(state)).toEqual(["3.epub"]);
});

test("setTabLive ignores PDF tabs, unknown tabs and repeats", () => {
  const state = openAll(2);
  expect(setTabLive(state, idOf(state, "1.pdf"), true)).toBe(state);
  expect(setTabLive(state, 999, true)).toBe(state);
  const live = setTabLive(openTab(state, book(3)), 3, true);
  expect(setTabLive(live, 3, true)).toBe(live);
  expect(closeTab(live, 3).live).toEqual([]);
});

test("over an EPUB tab's stand-in only a real pointer move counts, never the first one after the shell shows", () => {
  // WebKit's synthetic move under a still pointer, just after the shell is shown.
  expect(pointerMoved(null, { screenX: 5, screenY: 5 })).toBe(false);
  expect(pointerMoved({ x: 5, y: 5 }, { screenX: 5, screenY: 5 })).toBe(false);
  expect(pointerMoved({ x: 5, y: 5 }, { screenX: 6, screenY: 5 })).toBe(true);
  expect(pointerMoved({ x: 5, y: 5 }, { screenX: 5, screenY: 4 })).toBe(true);
});

test("an EPUB tab is named by its book's title, kept through sleep, close and reopen, and dropped on replace", async () => {
  const { tabFullTitle, tabShortTitle } = await import("../src/workspace/tabTitles");
  let state = openBook(createTabs(), 1);
  const id = state.activeId!;
  expect(tabFullTitle(state.tabs[0]!)).toBe("1");
  state = setTabTitle(state, id, "Notes_on the Underground.epub");
  // A real title keeps its ending and underscores; only file names are cleaned.
  expect(tabFullTitle(state.tabs[0]!)).toBe("Notes_on the Underground.epub");
  expect(tabShortTitle({ name: "x.epub", title: "The Brothers Karamazov, a Novel in Four Parts" })).toBe("The Brothers Karamazov");
  expect(tabFullTitle({ name: "foo_bar.epub", title: null })).toBe("foo bar");
  expect(setTabTitle(state, id, "Notes_on the Underground.epub")).toBe(state);
  // Asleep: it is still the tab's.
  state = setTabLive(state, id, false);
  expect(state.tabs[0]!.title).toBe("Notes_on the Underground.epub");
  // Closed and reopened: the title comes back with it.
  state = closeTab(state, id);
  expect(state.closed[0]!.title).toBe("Notes_on the Underground.epub");
  state = reopenClosedTab(state);
  expect(state.tabs[0]!.title).toBe("Notes_on the Underground.epub");
  expect(state.tabs[0]!.name).toBe("1.epub");
  // Replaced (Ctrl+O): the new document starts without one.
  state = replaceTab(state, state.activeId!, { path: "/books/2.epub", name: "2.epub", kind: "epub" });
  expect(state.tabs.find(tab => tab.name === "2.epub")!.title ?? null).toBeNull();
});
