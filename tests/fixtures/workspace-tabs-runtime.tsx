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
const releaseCtrl = () => press({ key: "Control", code: "ControlLeft" }, false).then(() =>
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keyup", { key: "Control", code: "ControlLeft", bubbles: true })));
const ctrlTab = async (shift = false) => { await press({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: shift }); };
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

  // Ctrl+T: new tabs go last. Three stay awake; A sleeps after saving its place.
  await openTab("/t/B.pdf", "new");
  await openTab("/t/C.pdf", "new");
  await openTab("/t/D.pdf", "new");
  await until(() => slots().length === 3, () => `the oldest tab did not sleep: ${describe()}`);
  check(records.get("/t/A.pdf")?.page === 3, `sleeping tab lost its saved page: ${JSON.stringify(records.get("/t/A.pdf"))}`);
  check(slots().filter(slot => slot.dataset.shown === "false").every(slot => slot.inert && slot.getAttribute("aria-hidden") === "true"),
    "background tabs are not inert and hidden");

  // Live background tabs keep only their visible page's canvas.
  await until(() => hiddenCanvases().length === 2 && hiddenCanvases().every(count => count === 1),
    () => `background canvases not trimmed: ${JSON.stringify(hiddenCanvases())}`);
  evidence.backgroundCanvases = hiddenCanvases();

  // Only the shown reader takes keys.
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "g" });
  check(document.querySelectorAll('[aria-label="Page number"]').length === 1, "a background reader reacted to a key");
  await press({ key: "Escape" });

  // Alt+1 wakes A at its place; B, the least recent, sleeps.
  await digit(1, "alt");
  await shown("A.pdf", 3);
  check(reads.includes("/t/A.pdf"), "A woke without reading its file again");
  await until(() => slots().length === 3, () => `waking did not put the oldest tab to sleep: ${describe()}`);

  // Ctrl+Tab: the most recently read tab (recent: A D C B).
  await ctrlTab(); await releaseCtrl();
  await shown("D.pdf");
  // Held Ctrl walks further back (recent: D A C B), and the release picks C.
  await ctrlTab(); await ctrlTab(); await releaseCtrl();
  await shown("C.pdf");
  // Ctrl+Shift+Tab on its own: the least recently read tab (recent: C D A B).
  await ctrlTab(true); await releaseCtrl();
  await shown("B.pdf");
  evidence.recentOrder = "D, then C after a held walk, then B backward";

  // Ctrl+9 is the last tab in opening order.
  await digit(9, "ctrl");
  await shown("D.pdf");
  await goToPage(3);

  // Ctrl+W goes to the most recently read tab; Ctrl+Shift+T reopens D at its place.
  await press({ key: "w", code: "KeyW", ctrlKey: true });
  await shown("B.pdf");
  await press({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await shown("D.pdf", 3);

  // Ctrl+O replaces the active tab in place (number 4).
  await openTab("/t/E.pdf", "replace");
  await digit(1, "ctrl"); await shown("A.pdf");
  await digit(4, "ctrl"); await shown("E.pdf");
  // Opening a document that is already open shows its tab and opens nothing.
  await window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name: "A.pdf", path: "/t/A.pdf" });
  await shown("A.pdf");
  await digit(4, "ctrl"); await shown("E.pdf");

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

  // Native X11 key delivery (recent: F C B A E).
  window.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => window.__snapshotDone, () => "native host window missing");
  await sleep(300);
  await nativeKeys("alt+1"); await shown("A.pdf");
  await nativeKeys("ctrl+Tab"); await shown("F.pdf");
  await nativeKeys("ctrl+2"); await shown("B.pdf");
  await nativeKeys("ctrl+w"); await shown("F.pdf");
  await nativeKeys("ctrl+shift+t"); await shown("B.pdf");
  evidence.nativeKeys = "alt+1, ctrl+Tab, ctrl+2, ctrl+w, ctrl+shift+t";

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

  // Two tabs: tap Ctrl+Tab, release, tap again flips back each time, starting
  // from the second tab and then from the first-opened one. Real keys matter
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

  // A missed Ctrl keyup cannot leave a walk open: a fresh Ctrl press starts a
  // new one (recent: Z Y X, so Ctrl+Tab goes to Y, then back to Z, not to X).
  await openTab("/t/Z.pdf", "new");
  await ctrlTab(); await shown("Y.pdf");
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Control", code: "ControlLeft", ctrlKey: true, bubbles: true, cancelable: true }));
  await ctrlTab(); await releaseCtrl(); await shown("Z.pdf");
  // Any key pressed without Ctrl also ends it.
  await ctrlTab(); await shown("Y.pdf");
  await press({ key: "j", code: "KeyJ" });
  await ctrlTab(); await releaseCtrl(); await shown("Z.pdf");
  evidence.walkEndsWithoutKeyup = "fresh Ctrl press; key without Ctrl";
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
void until(() => window.__tabsApp, () => "App not mounted").then(run)
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
