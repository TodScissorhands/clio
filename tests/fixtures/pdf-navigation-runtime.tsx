import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import { indexClose, indexFilter } from "./index-driver";
import "../../src/index.css";

declare global {
  interface Window {
    __navApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __navRead: (path: string) => Promise<Uint8Array>;
    __snapshotDone: boolean;
  }
}
const files = new Map<string, Uint8Array>();
window.__navRead = async path => files.get(path.split("/").pop()!)!.slice();
// The opener plugin's IPC call, answered here instead of by the system browser.
const opened: string[] = [];
const ipc: string[] = [];
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async (command: string, args: { url?: string }) => {
    ipc.push(command);
    if (command === "plugin:opener|open_url") opened.push(String(args.url));
  },
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const slot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]')!;
const viewport = () => slot().querySelector<HTMLElement>(".document-viewport")!;
const page = () => Number(slot().querySelector(".status-page")?.textContent?.match(/Page (\d+) \//)?.[1] ?? 0);
const pageElement = (number: number) => slot().querySelector<HTMLElement>(`.page[data-page-number="${number}"]`)!;
const offsetOn = (number: number) => {
  const rect = pageElement(number).getBoundingClientRect();
  return (viewport().getBoundingClientRect().top - rect.top) / rect.height;
};
// Never throws: it also builds failure messages while tabs change.
const describe = () => {
  let where = "-";
  try { where = `page=${page()} offset=${page() ? offsetOn(page()).toFixed(3) : "-"}`; } catch (error) { where = `unmeasured (${String(error)})`; }
  return `title=${document.title} ${where} opened=${opened.join(",")}`;
};
async function until(predicate: () => unknown, message: () => string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, message()); await sleep(25); }
  await sleep(60);
}
async function press(init: KeyboardEventInit) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  await sleep(40);
}
const back = () => press({ key: "Backspace", code: "Backspace" });
const forward = () => press({ key: "Backspace", code: "Backspace", shiftKey: true });
async function at(number: number, offset: number, what: string) {
  await until(() => page() === number && pageElement(number)?.querySelector(".textLayer")?.textContent?.includes(`Navigation PDF page ${number}`)
    && Math.abs(offsetOn(number) - offset) < 0.01, () => `${what}: expected page ${number} at ${offset}, ${describe()}`);
}
async function stays(number: number, what: string) {
  await sleep(400);
  check(page() === number, `${what}: left page ${number}, ${describe()}`);
}
async function shown(name: string) {
  await until(() => document.title === `${name} — Clio` && slot()?.querySelector(".textLayer"), () => `${name} not shown: ${describe()}`);
}
const anchors = () => [...pageElement(1).querySelectorAll<HTMLAnchorElement>(".annotationLayer a")];
const rows = () => [...document.querySelectorAll<HTMLElement>(".command-row")];
const labels = () => rows().map(row => row.querySelector(".command-label")?.textContent);
async function setInput(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(40);
}
async function indexQuery(query: string) {
  if (!document.querySelector(".command-palette")) { viewport().focus(); await press({ key: ":" }); }
  await indexFilter();
  await setInput(document.querySelector<HTMLInputElement>(".command-filter")!, query);
}
async function indexCommand(query: string) {
  await indexQuery(query);
  await press({ key: "Enter" });
  await sleep(120);
}
async function contents() {
  if (document.querySelector(".command-palette")) await indexClose();
  await indexCommand("contents");
  await until(() => document.querySelector('[role="listbox"][aria-label="Contents"]'), () => `contents chooser missing: ${labels().join("|")}`);
}
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const bridge = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
async function nativeKeys(...keys: string[]) {
  window.__snapshotDone = false;
  bridge({ nativeClickKeys: keys, click: false });
  await until(() => window.__snapshotDone, () => `native keys ${keys.join(" ")} not delivered`);
  await sleep(150);
}

const palette = () => document.querySelector(".command-palette");
const banner = () => document.querySelector(".error-banner");
/** Gives the file chooser a file that cannot open. */
function pickBad(name: string) {
  const picked = new DataTransfer();
  picked.items.add(new File([new Uint8Array([1, 2, 3])], name));
  const chooser = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  chooser.files = picked.files; chooser.dispatchEvent(new Event("change", { bubbles: true }));
}

const evidence: Record<string, unknown> = {};
async function run() {
  // Escape dismisses an error on the idle screen: the shell's own, and a file the reader could not open.
  for (const name of ["notes.txt", "broken.pdf"]) {
    await until(() => document.querySelector(".workspace-slot"), () => "no idle reader");
    pickBad(name);
    await until(banner, () => `no error for ${name}`);
    await press({ key: "Escape" }); await sleep(50);
    check(!banner(), `Escape did not dismiss the error for ${name} on the idle screen`);
  }

  for (const name of ["navigation.pdf", "plain.pdf"]) files.set(name, new Uint8Array(await (await fetch(`/${name}`)).arrayBuffer()));
  await window.__navApp.open({ kind: "pdf", bytes: files.get("navigation.pdf")!.slice(), name: "A.pdf", path: "/n/navigation.pdf" }, undefined, "replace");
  await shown("A.pdf");

  // The palette root has Contents as its fourth of fourteen entries.
  viewport().focus(); await press({ key: ":" });
  await until(() => rows().length, () => "Index root missing");
  check(JSON.stringify(labels()) === JSON.stringify(["Open", "Search", "Page", "Contents", "Tabs", "Marks", "Add mark", "Highlights", "Theme", "Size", "View", "Close tab", "Reopen", "Light/dark"]), `root: ${labels().join("|")}`);
  await indexClose();
  await indexCommand("fit to page width");
  if (document.querySelector(".command-palette")) await indexClose();
  await at(1, 0, "fit width");

  // The link layer: internal anchors, the https link with no target, tel kept
  // inert below, the file: link dropped by PDF.js.
  await until(() => anchors().length === 5, () => `link anchors: ${anchors().map(a => a.getAttribute("href")).join(",")}`);
  const hrefs = anchors().map(a => a.getAttribute("href") ?? "");
  check(hrefs[0]!.startsWith("#") && hrefs[1]!.startsWith("#") && hrefs[2] === "" && hrefs[3] === "https://example.com/clio" && hrefs[4] === "tel:123", `hrefs: ${hrefs.join(",")}`);
  check(anchors()[3]!.target === "", "external link has a target");
  evidence.anchors = hrefs.map(href => href.startsWith("#") ? "#dest" : href || "(action)");

  // Page turns are not recorded; Back is disabled with nothing to go back to.
  viewport().focus();
  await press({ key: "PageDown", code: "PageDown", ctrlKey: true }); await press({ key: "PageDown", code: "PageDown", ctrlKey: true });
  await until(() => page() === 3, () => `page turns: ${describe()}`);
  await back(); await stays(3, "Backspace after page turns");
  await indexQuery("back");
  const backRow = rows().find(row => row.querySelector(".command-label")?.textContent === "Back to previous location");
  check(backRow?.getAttribute("aria-disabled") === "true", `Back not disabled: ${labels().join("|")}`);
  await indexClose();
  viewport().focus();
  await press({ key: "Home", code: "Home" }); await at(1, 0, "Home");
  await back(); await at(3, 0, "Home was a jump");
  await forward(); await at(1, 0, "forward after Home");

  // An explicit destination keeps the reader's zoom and lands on its line.
  const width = pageElement(1).getBoundingClientRect().width;
  anchors()[0]!.click();
  await at(4, 0.5, "explicit link");
  check(Math.abs(pageElement(4).getBoundingClientRect().width - width) < 1, "link destination zoom was applied");
  viewport().focus();
  await back(); await at(1, 0, "Backspace after link");
  await forward(); await at(4, 0.5, "Shift+Backspace after link");
  await back(); await at(1, 0, "Backspace again");

  // A named destination; a NextPage action is a page turn, not a jump.
  anchors()[1]!.click(); await at(5, 0, "named link");
  viewport().focus(); await back(); await at(1, 0, "Backspace after named link");
  anchors()[2]!.click(); await until(() => page() === 2, () => `NextPage action: ${describe()}`);
  // Back skips page 1: the turn to page 2 was not recorded, so the next place
  // back is page 3, left by the Home jump earlier.
  viewport().focus(); await back(); await at(3, 0, "NextPage was recorded");
  await press({ key: "Home", code: "Home" }); await at(1, 0, "back to page 1");

  // External links go to the opener, never navigate the window; middle
  // clicks too. tel: and internal middle clicks do nothing.
  const href = location.href;
  const click = (anchor: HTMLAnchorElement, type: "click" | "auxclick", button: number) =>
    anchor.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button }));
  check(!click(anchors()[3]!, "click", 0), "external click not prevented");
  await until(() => opened.length === 1, () => `opener not called: ${ipc.join(",")}`);
  check(!click(anchors()[3]!, "auxclick", 1), "external middle click not prevented");
  await until(() => opened.length === 2, () => "middle click not opened");
  check(!click(anchors()[4]!, "click", 0), "tel click not prevented");
  check(!click(anchors()[0]!, "auxclick", 1), "internal middle click not prevented");
  await stays(1, "external links moved the reader");
  check(location.href === href && opened.every(url => url.endsWith("/clio")), `window navigated or wrong URL: ${location.href} ${opened.join(",")}`);
  evidence.opened = [...opened];

  // Escape leaves a list the way it was opened: by its key to the page, from the root to the root.
  for (const [key, shiftKey, list] of [["t", false, "Contents"], ["M", true, "Bookmarks"]] as const) {
    viewport().focus(); await press({ key, shiftKey });
    await until(() => document.querySelector(`[role="listbox"][aria-label="${list}"]`), () => `${key} did not open ${list}`);
    await press({ key: "Escape" }); await sleep(50);
    check(!document.querySelector(".command-palette") && document.activeElement === viewport(), `${key}, Escape: not back on the page (${labels().join("|")})`);
  }
  await contents();
  await press({ key: "Escape" }); await sleep(50);
  check(document.querySelector(".command-filter") && !document.querySelector(".command-crumb"), `Contents from the root, Escape: ${labels().join("|")}`);
  await indexClose();
  // Escape and at once `g`: the page's own focus, a frame later, leaves the editor alone.
  for (const first of [{ key: "t" }, { key: "/" }]) {
    viewport().focus(); await press(first); await sleep(80);
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await Promise.resolve();
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true, cancelable: true }));
    await sleep(150);
    const editor = slot().querySelector<HTMLInputElement>('[aria-label="Page number"]');
    check(editor && document.activeElement === editor, `${first.key}, Escape, g: the page editor has no focus (${editor ? document.activeElement?.className : "not open"})`);
    await press({ key: "Escape" }); await sleep(50);
    check(document.activeElement === viewport(), "Escape from the page editor did not focus the page");
  }

  // Contents: nested rows, current section marked and focused, Enter jumps.
  await contents();
  check(JSON.stringify(labels()) === JSON.stringify(["Part One", "Chapter A", "Chapter B", "Part Two", "Web entry"]), `contents: ${labels().join("|")}`);
  check(parseFloat(getComputedStyle(rows()[1]!).paddingInlineStart) > parseFloat(getComputedStyle(rows()[0]!).paddingInlineStart), "contents nesting missing");
  // Every row keeps its page at the right; the current section has `*` right after its title.
  check(JSON.stringify(rows().map(row => row.querySelector(".command-shortcut")?.textContent)) === JSON.stringify(["1", "2", "4", "5", "Link"]), `contents pages missing: ${rows().map(row => row.textContent).join("|")}`);
  check(JSON.stringify(rows().map(row => row.querySelector(".command-current")?.textContent ?? "")) === JSON.stringify(["*", "", "", "", ""])
    && rows()[0]!.querySelector(".command-label")!.nextElementSibling?.classList.contains("command-current"), "the current section has no * after its title");
  check(rows()[0]!.dataset.applied && rows()[0]!.dataset.focused && rows()[0]!.textContent?.includes("Current section") && !rows()[0]!.textContent?.includes("Applied"), "current section not marked");
  await press({ key: "ArrowDown" }); await press({ key: "Enter" });
  await at(2, 0.5, "contents entry");
  await contents();
  check(rows()[1]!.dataset.applied && rows()[1]!.dataset.focused && !rows()[0]!.dataset.applied, "current section did not follow the page");
  for (let i = 0; i < 6; i++) await press({ key: "ArrowDown" });
  await press({ key: "Enter" });
  await until(() => opened.length === 3 && opened[2] === "https://example.com/outline", () => `outline link not opened: ${opened.join(",")}`);
  await stays(2, "web entry moved the reader");
  viewport().focus(); await back(); await at(1, 0, "Backspace after contents");

  // One history entry per search: back returns to where the search ran.
  viewport().focus(); await press({ key: "/" });
  const search = document.querySelector<HTMLInputElement>('[aria-label="Search document"]')!;
  check(search, "search input missing");
  await setInput(search, "deep marker"); await press({ key: "Enter" });
  await until(() => page() === 3, () => `first match: ${describe()}`);
  await press({ key: "Escape" }); viewport().focus();
  await press({ key: "n" }); await until(() => page() === 6, () => `next match: ${describe()}`);
  await back(); await at(1, 0, "Backspace after search");
  await forward(); await until(() => page() === 6, () => `forward after search: ${describe()}`);
  await press({ key: "Home", code: "Home" }); await at(1, 0, "Home after search");

  // Go to page is a jump.
  await press({ key: "g" });
  await setInput(slot().querySelector<HTMLInputElement>('[aria-label="Page number"]')!, "5"); await press({ key: "Enter" });
  await at(5, 0, "go to page");
  viewport().focus(); await back(); await at(1, 0, "Backspace after go to page");
  // In the page input Backspace is the input's: the reader does not go back.
  await press({ key: "g" });
  const pageInput = slot().querySelector<HTMLInputElement>('[aria-label="Page number"]')!;
  await setInput(pageInput, "45");
  await press({ key: "Backspace", code: "Backspace" });
  await press({ key: "Backspace", code: "Backspace", shiftKey: true });
  check(page() === 1 && document.activeElement === pageInput, `Backspace in the page input navigated: ${describe()}`);
  await press({ key: "Escape" });

  viewport().focus(); await press({ key: "End", code: "End" }); await at(6, 0, "End");

  // Tabs keep their own history; a PDF without an outline says so.
  await window.__navApp.open({ kind: "pdf", bytes: files.get("plain.pdf")!.slice(), name: "B.pdf", path: "/n/plain.pdf" }, undefined, "new");
  await shown("B.pdf");
  viewport().focus(); await back(); await stays(1, "new tab used another tab's history");
  await contents();
  check(rows().length === 0 && document.querySelector(".command-empty")?.textContent === "No contents", "no-outline message missing");
  await indexClose();
  // The Ctrl+Tab switcher changes the tab when Ctrl is released.
  await press({ key: "Tab", code: "Tab", ctrlKey: true });
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Control", code: "ControlLeft" }));
  await shown("A.pdf"); await at(6, 0, "tab switch kept the place");
  viewport().focus(); await back(); await at(1, 0, "history kept across a tab switch");

  // Picking an earlier tab with the palette open (b and Enter, a number, Ctrl+Tab)
  // leaves that tab live: its slot was already inert when the palette opened.
  const digit = (n: number) => press({ key: String(n), code: `Digit${n}`, ctrlKey: true });
  const ctrlTab = async () => {
    await press({ key: "Tab", code: "Tab", ctrlKey: true });
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Control", code: "ControlLeft" }));
  };
  for (const [how, key, pick] of [["b, Enter", "b", () => press({ key: "Enter" })], [":, Ctrl+1", ":", () => digit(1)], [":, Ctrl+Tab", ":", ctrlTab]] as const) {
    await digit(2); await shown("B.pdf"); await sleep(900); // past the dwell: A is the previous tab
    viewport().focus(); await press({ key });
    await until(palette, () => `${how}: the palette did not open`);
    await pick(); await shown("A.pdf"); await sleep(50);
    check(!palette() && !slot().closest("[inert]"), `${how}: the shown tab is inert`);
    check([...document.querySelectorAll<HTMLElement>('.workspace-slot[data-shown="false"]')].every(hidden => hidden.inert), `${how}: a hidden tab is live`);
    check(document.activeElement === viewport(), `${how}: the page has no focus`);
    await press({ key: ":" });
    await until(() => document.querySelector(".command-filter"), () => `${how}: ":" did not open the palette`);
    const filter = document.querySelector<HTMLInputElement>(".command-filter")!;
    check(document.activeElement === filter, `${how}: the palette has no focus`);
    await setInput(filter, "fit page");
    check(document.querySelector('.command-row[data-focused="true"] .command-label')?.textContent === "Fit page", `${how}: typing did not filter: ${labels().join("|")}`);
    await press({ key: "Escape" }); await sleep(50);
    check(!palette(), `${how}: Escape did not close the palette`);
  }

  // Escape dismisses an error over a PDF, once nothing else takes it.
  pickBad("notes.txt");
  await until(banner, () => "no error for a text file");
  viewport().focus(); await press({ key: ":" }); await until(palette, () => "the palette did not open over an error");
  await press({ key: "Escape" }); await sleep(50);
  check(!palette() && banner(), "Escape in the palette also dismissed the error");
  await press({ key: "Escape" }); await sleep(50);
  check(!banner(), "Escape did not dismiss the error over a PDF");

  // Replacing a tab's document forgets its history.
  await window.__navApp.open({ kind: "pdf", bytes: files.get("navigation.pdf")!.slice(), name: "C.pdf", path: "/n/navigation-copy.pdf" }, undefined, "replace");
  await shown("C.pdf");
  // C opens fitted to the page: check pages only.
  const on = (number: number, what: string) => until(() => page() === number, () => `${what}: ${describe()}`);
  await on(1, "C opens at the start");
  viewport().focus(); await back(); await stays(1, "replacement kept the previous document's history");
  await press({ key: "End", code: "End" }); await on(6, "End in C");
  await back(); await on(1, "C has its own history");
  check(!document.querySelector(".error-banner"), `error: ${document.querySelector(".error-banner")?.textContent}`);

  // A page fitted to the window: Down and Up turn it. Fitted to the width it is
  // taller than the window: they scroll it and stop at its end.
  viewport().focus();
  await press({ key: "ArrowDown", code: "ArrowDown" }); await on(2, "Down on a fitted page");
  await press({ key: "j", code: "KeyJ" }); await on(3, "j on a fitted page");
  await press({ key: "k", code: "KeyK" }); await on(2, "k on a fitted page");
  await press({ key: "ArrowUp", code: "ArrowUp" }); await on(1, "Up on a fitted page");
  await press({ key: "=" }); await sleep(300);
  const top = viewport().scrollTop;
  await press({ key: "ArrowDown", code: "ArrowDown" }); await sleep(100);
  check(page() === 1 && viewport().scrollTop > top, `Down on a tall page did not scroll it: ${describe()}`);
  for (let i = 0; i < 60; i++) await press({ key: "ArrowDown", code: "ArrowDown" });
  await stays(1, "Down at the end of a tall page");
  await press({ key: "Home", code: "Home" }); await on(1, "Home on a tall page");

  // Continuous scrolling: every page press goes its full distance, across page
  // changes (whose reading anchor used to end the scroll), when pressed quickly
  // and held. A held key keeps pace with the view and stops soon after release.
  viewport().focus(); await press({ key: "c" }); await sleep(300);
  await press({ key: "Home", code: "Home" }); await on(1, "Home in continuous");
  const rest = async () => {
    for (let last = NaN, still = 0; still < 12; await sleep(25)) { const top = viewport().scrollTop; still = top === last ? still + 1 : 0; last = top; }
  };
  const down = (init: KeyboardEventInit) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  const up = (init: KeyboardEventInit) => document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  await rest();
  const step = Math.round(viewport().clientHeight * 0.8), moves: string[] = [];
  const moved = async (what: string, run: () => Promise<unknown>, expected: number) => {
    const from = viewport().scrollTop;
    await run(); await rest();
    const distance = viewport().scrollTop - from;
    moves.push(`${what} ${Math.round(distance)}/${Math.round(expected)}`);
    check(Math.abs(distance - expected) < 3, `continuous ${what}: moved ${distance}, not ${expected} (${moves.join(", ")})`);
  };
  const quickly = (init: KeyboardEventInit, times: number) => async () => {
    for (let i = 0; i < times; i++) { down(init); up(init); await sleep(60); }
  };
  const PageDown = { key: "PageDown", code: "PageDown" }, PageUp = { key: "PageUp", code: "PageUp" };
  const Space = { key: " ", code: "Space" }, ShiftSpace = { ...Space, shiftKey: true };
  for (let i = 0; i < 4; i++) await moved(`PageDown ${i + 1}`, () => press(PageDown), step);
  check(page() > 1, `four screens stayed on page ${page()}`);
  for (let i = 0; i < 4; i++) await moved(`Shift+Space ${i + 1}`, () => press(ShiftSpace), -step);
  await moved("three quick Spaces", quickly(Space, 3), 3 * step);
  await moved("three quick PageUps", quickly(PageUp, 3), -3 * step);
  {
    const from = viewport().scrollTop;
    down(PageDown);
    for (let i = 0; i < 30; i++) { await sleep(33); down({ ...PageDown, repeat: true }); }
    up(PageDown);
    const released = viewport().scrollTop - from;
    await rest();
    const after = viewport().scrollTop - from, limit = viewport().scrollHeight - viewport().clientHeight - from;
    moves.push(`held 1 s ${Math.round(released)}, then ${Math.round(after - released)}`);
    check(Math.abs(after - limit) < 1 || released > 1.5 * step, `a held PageDown moved only ${released}`);
    check(after - released <= 1.6 * step && (Math.abs(after - limit) < 1 || Math.abs(after / step - Math.round(after / step)) < 0.01), `after release the view ran on by ${after - released} to ${after}`);
  }
  evidence.continuousPaging = moves;
  await press({ key: "Home", code: "Home" }); await on(1, "Home after continuous paging");
  await press({ key: "c" }); await sleep(200); await on(1, "back to pages");

  // Last: real X11 Backspace / Shift+Backspace reach the reader. (Page timers can
  // stall once the view moves into the native window, so nothing follows.)
  window.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => window.__snapshotDone, () => "native host window missing");
  await sleep(300);
  viewport().focus();
  await press({ key: "End", code: "End" }); await on(6, "End before native keys");
  await nativeKeys("BackSpace"); await on(1, "native Backspace");
  await nativeKeys("shift+BackSpace"); await on(6, "native Shift+Backspace");
  evidence.nativeKeys = "BackSpace, shift+BackSpace";
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
const until0 = async () => { for (let i = 0; i < 400 && !window.__navApp; i++) await sleep(25); };
void until0().then(run)
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
