import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import type { ReadingPosition } from "../../src/platform/readingPosition";
import "../../src/index.css";

declare global {
  interface Window {
    __tabsApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __tabsRead: (path: string) => Promise<Uint8Array>;
    __tabsLoad: (path: string) => Promise<ReadingPosition | null>;
    __tabsSave: (path: string, position: ReadingPosition) => Promise<void>;
    __snapshotDone: boolean;
  }
}
const records = new Map<string, ReadingPosition>();
const reads: string[] = [];
let pdf: Uint8Array;
window.__tabsLoad = async path => records.get(path) ?? null;
window.__tabsSave = async (path, position) => { records.set(path, position); };
window.__tabsRead = async path => { reads.push(path); return pdf.slice(); };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const title = (): string => document.title;
async function until(predicate: () => unknown, message: () => string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, message()); await sleep(25); }
  await sleep(50);
}
const slots = () => [...document.querySelectorAll<HTMLElement>(".workspace-slot")];
const shownSlot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]');
const status = () => shownSlot()?.querySelector(".status-page")?.textContent ?? "";
const describe = () => `title=${title()} status=${status()} slots=${slots().map(slot => slot.dataset.shown).join(",")}`;

async function press(init: KeyboardEventInit, release = true) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  if (release) target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  await sleep(30);
}
/** Holds Ctrl and presses Tab (1) or Shift+Tab (-1) for each step, without releasing Ctrl. */
async function holdCtrlTab(steps: readonly (1 | -1)[]) {
  for (const step of steps) await press({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: step < 0 }, false);
}
async function releaseCtrl() {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Control", code: "ControlLeft" }));
  await sleep(30);
}
const ctrlTab = async (...steps: (1 | -1)[]) => { await holdCtrlTab(steps); await releaseCtrl(); };
/** Longer than RECENT_DWELL_MS: the shown tab joins the front of the recent order. */
const dwell = () => sleep(900);
const footer = () => shownSlot()?.querySelector<HTMLElement>(".tab-footer");
/** The footer's tab names (without their numbers) and the lit one. */
const footerNames = () => [...footer()?.querySelectorAll(".tab-name") ?? []].map(name => name.lastChild?.textContent ?? "");
const litName = () => footer()?.querySelector(".tab-name.is-lit")?.lastChild?.textContent ?? "";
const digit = (n: number, modifier: "ctrl" | "alt") => press({ key: String(n), code: `Digit${n}`, ctrlKey: modifier === "ctrl", altKey: modifier === "alt" });

/** Waits until `name` is the shown, painted tab, optionally on `page`. */
async function shown(name: string, page?: number) {
  await until(() => title() === `${name} — Clio` && shownSlot()?.querySelector(".textLayer") &&
    (page === undefined || status().includes(`Page ${page} /`)), () => `${name}${page ? ` page ${page}` : ""} not shown: ${describe()}`);
  await sleep(100);
}
async function openTab(path: string, mode: "replace" | "new") {
  const name = path.split("/").pop()!;
  await window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name, path }, undefined, mode);
  await shown(name);
}
async function goToPage(number: number) {
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "g" });
  const input = shownSlot()!.querySelector<HTMLInputElement>('[aria-label="Page number"]');
  check(input, "page editor missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(number));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(30); await press({ key: "Enter" });
  await until(() => status().includes(`Page ${number} /`), () => `page ${number} not reached: ${describe()}`);
  // Let the debounced position save land.
  await sleep(900);
}
/** Page canvases still holding pixels, per hidden (live background) tab. */
const hiddenCanvases = () => slots().filter(slot => slot.dataset.shown === "false")
  .map(slot => [...slot.querySelectorAll<HTMLCanvasElement>(".canvasWrapper canvas")].filter(canvas => canvas.width > 0 && canvas.height > 0).length);

// The WebKit test runner installs this native-only test message boundary.
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const bridge = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
async function nativeKeys(...keys: string[]) {
  window.__snapshotDone = false;
  bridge({ nativeClickKeys: keys, click: false });
  await until(() => window.__snapshotDone, () => `native keys ${keys.join(" ")} not delivered`);
  await sleep(150);
}

const evidence: Record<string, unknown> = {};
// Set when a waking tab's picture (TabPictureCover) enters the page.
let pictureSeen = false;
new MutationObserver(records => {
  if (records.some(record => [...record.addedNodes].some(node => node instanceof Element && (node.matches(".tab-picture") || node.querySelector(".tab-picture"))))) pictureSeen = true;
}).observe(document.body, { childList: true, subtree: true });
async function run() {
  pdf = new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer());
  check(title() === "Clio" && slots().length === 1, `idle start: ${describe()}`);

  // Ctrl+O into the idle reader; Ctrl+PageDown stays a page turn.
  await openTab("/t/A.pdf", "replace");
  await goToPage(2);
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "PageDown", code: "PageDown", ctrlKey: true });
  await until(() => status().includes("Page 3 /") && title() === "A.pdf — Clio", () => `Ctrl+PageDown did not turn the page: ${describe()}`);
  await sleep(900);

  // Ctrl+T: new tabs go last. Four stay awake: the active tab and the three
  // most recently read. Each is read (shown past the dwell); from C, A is the
  // oldest: it sleeps after saving its place.
  await openTab("/t/B.pdf", "new"); await dwell();
  await openTab("/t/C.pdf", "new"); await dwell();
  await openTab("/t/D.pdf", "new"); await dwell();
  await openTab("/t/E.pdf", "new"); await dwell();
  await digit(3, "alt");
  await shown("C.pdf"); await dwell();
  await until(() => slots().length === 4, () => `the tab outside the awake set did not sleep: ${describe()}`);
  check(records.get("/t/A.pdf")?.page === 3, `sleeping tab lost its saved page: ${JSON.stringify(records.get("/t/A.pdf"))}`);
  check(slots().filter(slot => slot.dataset.shown === "false").every(slot => slot.inert && slot.getAttribute("aria-hidden") === "true"),
    "background tabs are not inert and hidden");

  // Live background tabs keep only their visible page's canvas.
  await until(() => hiddenCanvases().length === 3 && hiddenCanvases().every(count => count === 1),
    () => `background canvases not trimmed: ${JSON.stringify(hiddenCanvases())}`);
  evidence.backgroundCanvases = hiddenCanvases();

  // Only the shown reader takes keys.
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "g" });
  check(document.querySelectorAll('[aria-label="Page number"]').length === 1, "a background reader reacted to a key");
  await press({ key: "Escape" });

  // Alt+1 wakes A at its place, showing the picture of its last view until
  // its first page renders; B, now the least recently used, sleeps.
  pictureSeen = false;
  await digit(1, "alt");
  await shown("A.pdf", 3);
  check(reads.includes("/t/A.pdf"), "A woke without reading its file again");
  check(pictureSeen, "A woke without showing its picture");
  await until(() => !document.querySelector(".tab-picture"), () => `the picture stayed over the live page: ${describe()}`);
  await until(() => slots().length === 4, () => `waking did not put a tab outside the awake set to sleep: ${describe()}`);

  // A picture taken before the document colours changed is stale: with saved
  // colours (r) now on, B wakes without its plain picture, then they go off.
  const recolored = () => shownSlot()?.querySelector<HTMLElement>(".reader-layout")?.dataset.recolor === "true";
  // A just-woken reader may still be settling its focus: press again until it takes the key.
  const toggleColours = async (on: boolean) => {
    for (let attempt = 0; attempt < 5 && recolored() !== on; attempt++) {
      shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
      await press({ key: "r", code: "KeyR" });
      await sleep(300);
    }
    await until(() => recolored() === on, () => `saved colours did not turn ${on ? "on" : "off"}: ${describe()}`);
  };
  await toggleColours(true);
  pictureSeen = false;
  await digit(2, "alt");
  await shown("B.pdf");
  check(!pictureSeen, "B showed a picture taken before the colours changed");
  await toggleColours(false);
  await digit(1, "alt");
  await shown("A.pdf", 3);

  // At rest the footer shows the short title; holding Alt lists every tab,
  // numbered, in tab order; releasing it settles back.
  await until(() => footer()?.dataset.mode === "rest" && litName() === "A", () => `footer not at rest on A: ${footer()?.outerHTML}`);
  await press({ key: "Alt", code: "AltLeft", altKey: true }, false);
  await until(() => footer()?.dataset.mode === "list", () => `holding Alt did not list the tabs: ${footer()?.outerHTML}`);
  check(footerNames().join() === "A,B,C,D,E" && litName() === "A", `Alt list: ${footerNames().join()} lit ${litName()}`);
  check([...footer()!.querySelectorAll(".tab-number")].map(n => n.textContent).join() === "1,2,3,4,5", "Alt list numbers");
  await press({ key: "Alt", code: "AltLeft" });
  await until(() => footer()?.dataset.mode === "rest", () => `releasing Alt did not settle: ${footer()?.outerHTML}`);

  // After a switch the full title whispers for about a second, then settles.
  await digit(2, "alt"); await shown("B.pdf");
  check(footer()?.dataset.mode === "whisper", `no whisper after a switch: ${footer()?.outerHTML}`);
  await until(() => footer()?.dataset.mode === "rest", () => `the whisper did not settle: ${footer()?.outerHTML}`);
  await dwell();
  await digit(3, "alt"); await shown("C.pdf"); await dwell();
  await digit(1, "alt"); await shown("A.pdf"); await dwell();

  // Ctrl+Tab walks the tabs in recent order (A C B ...): a tap flips to the
  // last book and back, and the book left behind is next in line. A tap
  // shorter than the preview delay never shows the footer list.
  let tapList = false;
  const tapWatch = new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node instanceof Element && (node.matches(".tab-list") || node.querySelector(".tab-list"))))) tapList = true;
  });
  check(!document.querySelector(".tab-list"), "a tab list showed before the tap");
  tapWatch.observe(document.body, { childList: true, subtree: true });
  await ctrlTab(1); await shown("C.pdf");
  await ctrlTab(1); await shown("A.pdf");
  tapWatch.disconnect();
  check(!tapList, "a quick Ctrl+Tab tap showed the footer list");

  // Held Ctrl: the previews appear in recent order, one per tab, and the
  // footer lists every tab in tab order once (as the Alt list); each press
  // only moves the lit name.
  await holdCtrlTab([1]);
  await until(() => footer()?.dataset.mode === "switcher", () => `the switcher did not open: ${footer()?.outerHTML}`);
  const list = footer()!.querySelector(".tab-list");
  check(footerNames().join() === "A,B,C,D,E", `switcher footer order: ${footerNames().join()}`);
  check([...footer()!.querySelectorAll(".tab-number")].map(n => n.textContent).join() === "1,2,3,4,5", "switcher footer numbers");
  check(litName() === "C", `first press lit ${litName()}`);
  const tileOrder = () => [...document.querySelectorAll<HTMLElement>(".tab-tile")].findIndex(tile => tile.classList.contains("is-selected"));
  check(tileOrder() === 1, `first press selected tile ${tileOrder()}`);
  await holdCtrlTab([1]);
  await until(() => document.querySelector('.tab-tiles[data-visible="true"]'), () => "the previews did not show");
  const tiles = [...document.querySelectorAll<HTMLElement>(".tab-tile")];
  check(tiles.length === 5 && tiles[2].classList.contains("is-selected"), `previews: ${tiles.length}, selected ${tileOrder()}`);
  const box = tiles[0].getBoundingClientRect();
  check(Math.round(box.width) === 72 && Math.round(box.height) === 100, `tile size ${box.width}×${box.height}`);
  check(Math.round(tiles[1].getBoundingClientRect().left - box.right) === 16, "tile gap");
  // Thumbnails are drawn at twice the tile size, not scaled up.
  const thumbImage = tiles.map(tile => tile.querySelector("img")).find(Boolean);
  await until(() => thumbImage?.complete && thumbImage.naturalWidth === 144 && thumbImage.naturalHeight === 200,
    () => `thumbnail drawn at ${thumbImage?.naturalWidth}×${thumbImage?.naturalHeight}`);
  check(tiles.filter(tile => tile.querySelector("img")).length >= 3, "the previews of awake tabs have no picture");
  check(footer()!.querySelector(".tab-list") === list && litName() === "B", `the footer list re-rendered or lit ${litName()}`);
  check(footerNames().join() === "A,B,C,D,E", `the footer list reordered: ${footerNames().join()}`);
  check(title() === "A.pdf — Clio", "the switcher changed tabs before Ctrl was released");
  await releaseCtrl(); await shown("B.pdf");
  check(!document.querySelector(".tab-tiles"), "the previews stayed after release");
  // Shift+Tab steps back; Escape cancels.
  await ctrlTab(1, 1, -1); await shown("A.pdf");
  await holdCtrlTab([1]);
  await press({ key: "Escape", code: "Escape", ctrlKey: true });
  await releaseCtrl(); await sleep(200);
  check(title() === "A.pdf — Clio" && !document.querySelector(".tab-tiles"), `Escape did not cancel: ${describe()}`);
  // Another tab key while Ctrl+Tab is held closes the switcher first.
  await holdCtrlTab([1]);
  await digit(1, "ctrl");
  check(!document.querySelector(".tab-tiles"), "Ctrl+1 left the switcher open");
  await releaseCtrl(); await sleep(200);
  check(title() === "A.pdf — Clio", `Ctrl+1 during the switcher: ${describe()}`);
  evidence.switcher = "tap A→C→A, held A→(C)→B, Tab Tab Shift+Tab →A, Escape stays";

  // Ctrl+Shift+PageDown and PageUp move the active tab in tab order.
  await press({ key: "PageDown", code: "PageDown", ctrlKey: true, shiftKey: true });
  await digit(2, "ctrl"); await shown("A.pdf");
  await digit(1, "ctrl"); await shown("B.pdf");
  await digit(2, "ctrl"); await shown("A.pdf");
  await press({ key: "PageUp", code: "PageUp", ctrlKey: true, shiftKey: true });
  await digit(2, "ctrl"); await shown("B.pdf");
  await digit(1, "ctrl"); await shown("A.pdf");

  // Ctrl+9 is the last tab in opening order.
  await digit(9, "ctrl");
  await shown("E.pdf");
  await goToPage(3);

  // Ctrl+W on the last tab goes to its left neighbour; Ctrl+Shift+T reopens E at its place.
  await press({ key: "w", code: "KeyW", ctrlKey: true });
  await shown("D.pdf");
  await press({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await shown("E.pdf", 3);

  // Ctrl+O replaces the active tab in place (number 5).
  await openTab("/t/R.pdf", "replace");
  await digit(1, "ctrl"); await shown("A.pdf");
  await digit(5, "ctrl"); await shown("R.pdf");
  // Opening a document that is already open shows its tab and opens nothing.
  await window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name: "A.pdf", path: "/t/A.pdf" });
  await shown("A.pdf");
  await digit(5, "ctrl"); await shown("R.pdf");

  // Ctrl+T with a pathless (browser) file: it sleeps and wakes from kept bytes.
  await press({ key: "t", code: "KeyT", ctrlKey: true });
  const transfer = new DataTransfer();
  transfer.items.add(new File([pdf.slice()], "F.pdf", { type: "application/pdf" }));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  input.files = transfer.files; input.dispatchEvent(new Event("change", { bubbles: true }));
  await shown("F.pdf");
  await digit(1, "ctrl"); await shown("A.pdf");
  await digit(2, "ctrl"); await shown("B.pdf");
  await digit(3, "ctrl"); await shown("C.pdf");
  await digit(9, "ctrl"); await shown("F.pdf");

  // Native X11 key delivery (tab order: A B C D R F).
  window.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => window.__snapshotDone, () => "native host window missing");
  await sleep(300);
  await nativeKeys("alt+2"); await shown("B.pdf"); await dwell();
  await nativeKeys("alt+1"); await shown("A.pdf"); await dwell();
  await nativeKeys("ctrl+Tab"); await shown("B.pdf");
  await nativeKeys("ctrl+Tab"); await shown("A.pdf");
  // Ctrl+W goes to the tab on the right.
  await nativeKeys("ctrl+2"); await shown("B.pdf");
  await nativeKeys("ctrl+w"); await shown("C.pdf");
  await nativeKeys("ctrl+shift+t"); await shown("B.pdf");
  evidence.nativeKeys = "alt+1, ctrl+Tab flips A↔B, ctrl+2, ctrl+w (right), ctrl+shift+t";

  // Closing every tab leaves the idle reader; the app stays.
  for (let left = 10; left > 0 && title() !== "Clio"; left--) {
    const before = title();
    await press({ key: "w", code: "KeyW", ctrlKey: true });
    await until(() => title() !== before, () => `Ctrl+W did not close ${before}: ${describe()}`);
  }
  await until(() => title() === "Clio" && slots().length === 1 && shownSlot()?.querySelector(".status-page")?.textContent?.includes("Ctrl+O"),
    () => `closing the last tab did not leave the idle reader: ${describe()}`);
  check(!document.querySelector(".error-banner"), `an error appeared: ${document.querySelector(".error-banner")?.textContent}`);

  // Ctrl+Shift+T from the idle reader reopens the last closed tab.
  await press({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await until(() => title() !== "Clio" && shownSlot()?.querySelector(".textLayer"), () => `idle Ctrl+Shift+T did not reopen: ${describe()}`);
  evidence.reopenedFromIdle = title();

  // Two tabs: tap Ctrl+Tab, release, tap again flips each time, from the
  // second tab and from the first-opened one. Real keys matter
  // here: the browser re-renders between window listeners, so a per-reader
  // listener would let the newly active reader switch straight back.
  while (title() !== "Clio") {
    const before = title();
    await press({ key: "w", code: "KeyW", ctrlKey: true });
    await until(() => title() !== before, () => `Ctrl+W did not close ${before}: ${describe()}`);
  }
  await openTab("/t/X.pdf", "replace");
  await openTab("/t/Y.pdf", "new");
  const flips: string[] = [];
  for (const expected of ["X.pdf", "Y.pdf", "X.pdf", "Y.pdf"]) {
    await nativeKeys("ctrl+Tab"); await shown(expected);
    flips.push(`${expected}:${document.activeElement?.closest(".workspace-slot") === shownSlot() ? "focused" : "unfocused"}`);
  }
  check(flips.every(flip => flip.endsWith(":focused")), `focus did not follow the shown tab: ${flips.join(" ")}`);
  evidence.nativeTapReleaseTap = flips.join(" ");

  // Three tabs (X Y Z): a native tap flips to the last book and back, even
  // straight after opening; Shift goes to the oldest.
  await openTab("/t/Z.pdf", "new");
  await nativeKeys("ctrl+Tab"); await shown("Y.pdf");
  await nativeKeys("ctrl+Tab"); await shown("Z.pdf");
  await nativeKeys("ctrl+shift+Tab"); await shown("X.pdf");
  evidence.nativeThreeTabs = "Z→Y→Z, Shift Z→X";
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
void until(() => window.__tabsApp, () => "App not mounted").then(run)
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
