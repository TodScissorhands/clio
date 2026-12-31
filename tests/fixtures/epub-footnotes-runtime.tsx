// Footnotes in the real FoliateReader, hosted as a tab, with Rust's side of its
// session answered here: a mark's note shows in a panel, `f` and Shift+F step through the
// notes on the page, and the page, the footer and the shell's footer stay.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import { FoliateReader } from "../../src/epub/FoliateReader";
import "../../src/index.css";

const w = window as unknown as { __TAURI_INTERNALS__: unknown; __hacked?: number; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const forwarded: { kind: string; own_footer?: boolean }[] = [], saved: unknown[] = [];
let lifecycle: ((message: string) => void) | null = null;
const callbacks = new Map<number, (value: unknown) => void>();
let nextCallback = 1;
w.__TAURI_INTERNALS__ = {
  transformCallback: (callback: (value: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string, args: Record<string, never>) => {
    if (command === "ready_epub_session") {
      const id = (args.lifecycle as { id?: number } | undefined)?.id; let index = 0;
      lifecycle = message => callbacks.get(id!)?.({ message, index: index++ });
      queueMicrotask(() => lifecycle!("committed")); return;
    }
    if (command === "load_epub_session_position") return { position: null, snapshot: null, view: null, preferences: null, chrome: null, hosted: true, name: "footnotes.epub" };
    if (command === "forward_epub_tab_event") { forwarded.push(args.event); return; }
    if (command === "save_epub_session_position") { saved.push(args.cfi); return; }
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};
const view = () => document.querySelector("foliate-view") as unknown as View;
const cfi = () => view()?.lastLocation?.cfi;
const panel = () => document.querySelector<HTMLElement>(".text-panel");
const note = () => document.querySelector(".text-panel-text")?.textContent ?? null;
const footer = () => document.querySelector(".epub-status")!.textContent;
const describe = () => `note=${JSON.stringify(note()?.slice(0, 80))} section=${view()?.renderer?.primaryIndex} cfi=${cfi()} footer=${document.body.textContent?.slice(0, 200)}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) { check(performance.now() < end, `${message}: ${describe()}`); await sleep(20); }
}
async function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  await sleep();
}
const mark = (id: string) => {
  for (const { doc } of view().renderer.getContents()) { const found = doc.getElementById(id); if (found) return found; }
  throw new Error(`no ${id}: ${describe()}`);
};
function click(element: Element) {
  const init = { bubbles: true, cancelable: true };
  const Pointer = element.ownerDocument.defaultView!.PointerEvent, Mouse = element.ownerDocument.defaultView!.MouseEvent;
  element.dispatchEvent(new Pointer("pointerdown", init));
  element.dispatchEvent(new Mouse("click", init));
}
const go = async (href: string) => { await view().goTo(href); await sleep(400); };
const reading = () => document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!;
const letters = () => [...document.querySelectorAll(".link-hint")].map(label => label.textContent).join(" ");
/** The first note on the page by keys: `f` and its mark's letter. */
const first = async () => { await press("f"); await until(letters, "the letters"); await press("s"); };
const cases: string[] = [];

(async () => {
  createRoot(document.getElementById("root")!).render(<StrictMode><FoliateReader sessionId="1" /></StrictMode>);
  await until(() => lifecycle && view()?.lastLocation && /%$/.test(document.querySelector(".status-page")?.textContent ?? ""), "reader not ready");
  await sleep(300);
  reading().focus();

  for (const flow of ["paged", "continuous"]) {
    if (flow === "continuous") { await press("c"); await until(() => view().renderer.getAttribute("flow") === "scrolled", "continuous"); await sleep(300); }
    await go("c1.xhtml");
    reading().focus();
    const start = cfi(), foot = footer(), saves = saved.length;
    forwarded.length = 0;

    // A click: the note, with nothing else moved. Another mark replaces it with no empty moment.
    click(mark("m1")); await until(() => note() === "1 The first note.", `${flow}: the first note`);
    const emptied: string[] = [];
    const watch = new MutationObserver(() => { if (!note()) emptied.push(document.querySelector(".text-panel-layer")!.innerHTML); });
    watch.observe(document.querySelector(".text-panel-layer")!, { childList: true, subtree: true, characterData: true });
    click(mark("m2")); await until(() => note()?.includes("The long note begins.") && note()?.endsWith("The long note ends."), `${flow}: the long note`);
    watch.disconnect();
    check(!emptied.length, `${flow}: an empty moment between two notes`);
    check(document.querySelector(".command-position") && panel()!.offsetHeight <= reading().offsetHeight / 2 + 1, `${flow}: the long note's height`);
    check(cfi() === start && footer() === foot && document.activeElement === reading() && saved.length === saves, `${flow}: something moved: ${start} ${foot} ${saves}, now ${saved.length} ${footer()} ${document.activeElement?.className} ${describe()}`);
    check(!forwarded.some(event => event.own_footer), `${flow}: the shell's footer was taken: ${JSON.stringify(forwarded)}`);
    // The same place laid out again is no page move; other keys do their job and leave it.
    const tail = mark("m1").ownerDocument.createElement("div"); tail.style.height = "50px";
    mark("m1").ownerDocument.body.append(tail); await sleep(500);
    check(panel(), `${flow}: a late change of layout closed the panel`);
    tail.remove(); await sleep(500);
    await press("i"); await press("i"); check(panel(), `${flow}: i closed the panel`);
    // f goes on from the clicked mark; the note with a picture is passed over; then none is left, and the last one stays.
    await press("f"); await until(() => note() === "* The third note.", `${flow}: f after a click`);
    await press("f"); await until(() => note() === "5 The first note.", `${flow}: f over a note that cannot be shown`);
    await press("f"); await sleep(200); check(note() === "5 The first note." && footer() === foot, `${flow}: f after the last note: ${describe()}`);
    await press("Escape"); check(!panel() && cfi() === start, `${flow}: Escape after the last note`);
    // From the first by its letter, Caps Lock on, a held f stepping once, then Escape, which leaves the next f its letters again.
    const held = (type: string, repeat = false) => reading().dispatchEvent(new KeyboardEvent(type, { key: "F", code: "KeyF", repeat, bubbles: true, cancelable: true }));
    await first(); await until(() => note() === "1 The first note.", `${flow}: the first mark's letter`);
    held("keydown"); await until(() => note()?.includes("The long note"), `${flow}: f with Caps Lock`);
    held("keydown", true); await sleep(100); held("keyup");
    check(note()?.includes("The long note"), `${flow}: a held f repeated: ${describe()}`);
    await press("F", { shiftKey: true }); await until(() => note() === "1 The first note.", `${flow}: Shift+F`);
    await press("F", { shiftKey: true }); await sleep(200); check(note() === "1 The first note.", `${flow}: Shift+F before the first note: ${describe()}`);
    await press("Escape"); check(!panel() && cfi() === start, `${flow}: Escape`);
    await press("F", { shiftKey: true }); await sleep(100); check(!panel() && !letters() && cfi() === start, `${flow}: Shift+F with no note`);
    // Quick ones: each goes on from the one before, also from a note still being read.
    click(mark("m1")); void press("f"); void press("f"); await until(() => note() === "* The third note.", `${flow}: two quick f`);
    await sleep(100); check(note() === "* The third note.", `${flow}: two quick f went too far`);
    // Whatever moves the page or opens closes it.
    await press("PageDown"); await until(() => cfi() !== start && !panel(), `${flow}: a page turn`);
    if (flow === "paged") {
      await press("f"); await until(() => footer()!.includes("No links on this page"), "f with no links");
      check(!panel() && !letters(), "a panel or letters with no links");
    }
    await go("c1.xhtml"); await first(); await until(panel, `${flow}: a note again`);
    await press("t"); await until(() => document.querySelector(".command-palette") && !panel(), `${flow}: the contents over a note`);
    document.querySelector(".command-filter")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await until(() => !document.querySelector(".command-palette"), `${flow}: the contents did not close`);
    for (const [what, act] of [
      ["a resize", () => window.dispatchEvent(new Event("resize"))],
      ["a press on the page", () => { click(mark("m1").closest("p")!); }],
      ["a press on the footer", () => document.querySelector(".epub-status")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))],
      ["larger text", () => press("+")],
    ] as const) {
      await first(); await until(panel, `${flow}: a note before ${what}`);
      void act(); await until(() => !panel(), `${flow}: ${what} left the panel`);
      await sleep(300);
    }
    await press("-"); await go("c1.xhtml");
    // Leaving the tab and coming back: gone before it says it is ready.
    await first(); await until(panel, `${flow}: a note before leaving`);
    forwarded.length = 0;
    let shownWithPanel = false;
    lifecycle!("shown:3");
    await until(() => { const ready = forwarded.some(event => event.kind === "ready"); shownWithPanel ||= ready && !!panel(); return ready; }, `${flow}: not ready`);
    check(!shownWithPanel && !panel(), `${flow}: an old panel showed on coming back`);

    // Enter goes to the note, one Back step. f and Enter wait for a go under way.
    // In continuous a place comes back with its first line whole (a known gap): begin where a return lands.
    await go(cfi()!); await go(cfi()!);
    const here = cfi();
    click(mark("m2")); await until(panel, `${flow}: a note before Enter`);
    await press("Enter"); await until(() => view().renderer.primaryIndex === 2 && !panel(), `${flow}: Enter did not go to the note`);
    await sleep(300);
    await press("Backspace"); await until(() => cfi() === here, `${flow}: Backspace from the note`);
    await sleep(300);
    void press("End"); void press("Home"); void press("f");
    await until(letters, `${flow}: f during a go`); await press("s");
    await until(() => note() === "1 The first note.", `${flow}: a letter after a go`);
    await press("Escape"); await sleep(300);
    // A note that cannot be shown is followed; so is an ordinary link.
    click(mark("m4")); await until(() => view().renderer.primaryIndex === 2, `${flow}: a note with a picture was not followed`);
    check(!panel(), `${flow}: a panel for a picture`);
    await sleep(300); await press("Backspace"); await until(() => view().renderer.primaryIndex === 0, `${flow}: back from the picture`); await sleep(300);
    click(mark("plain")); await until(() => view().renderer.primaryIndex === 1 && !panel(), `${flow}: the plain link`);
    cases.push(flow);
  }

  // A mark at the bottom left: the panel is at the top left.
  await press("c"); await until(() => view().renderer.getAttribute("flow") === "paginated", "paged again");
  await go("c1.xhtml#low");
  const low = mark("low"), frame = () => low.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
  low.closest("p")!.style.cssText = "position:absolute;left:0;margin:0";
  const place = low.closest("p")!, at = () => frame().top + low.getBoundingClientRect().top;
  place.style.top = "0"; place.style.left = `${-frame().left + 60}px`; place.style.top = `${reading().offsetHeight - 40 - at()}px`; await sleep(200);
  click(low); await until(panel, "the low mark's note");
  check(panel()!.dataset.place === "top" && panel()!.getBoundingClientRect().top === 0 && panel()!.getBoundingClientRect().bottom < at(), `top-left: ${JSON.stringify(panel()!.getBoundingClientRect())}, mark at ${at()}`);
  await press("Escape");
  cases.push("top-left");

  // A hostile note is text: nothing of the book's is in the reader's own page, and nothing was asked for.
  const elements = document.querySelectorAll("*").length, asked = performance.getEntriesByType("resource").length;
  click(mark("mh")); await until(() => note()?.includes("Hostile note"), "the hostile note");
  await sleep(200);
  const added = [...panel()!.querySelectorAll("*")].map(element => element.localName).join();
  check(added === "div,div,p,span,div" && document.querySelectorAll("*").length === elements + 6 && !document.querySelector(".evil, #evil"), `the hostile note added ${added}`);
  check(note()!.includes('<img src=x onerror="window.__hacked=3">') && !note()!.includes("status-bar") && w.__hacked === undefined && performance.getEntriesByType("resource").length === asked, `the hostile note: ${note()}`);
  await press("Escape");
  cases.push("hostile");

  // Time from the click to the panel: a note in a small file, one in a file of about 1 MB, and the next one in it.
  const times: Record<string, number> = {};
  for (const [name, id, text] of [["large", "mb", "Entry 4000"], ["large again", "mb2", "Entry 4001"], ["small", "low", "The first note"]] as const) {
    const began = performance.now();
    click(mark(id));
    while (!note()?.includes(text)) { check(performance.now() - began < 5_000, `${name}: ${describe()}`); await new Promise(resolve => setTimeout(resolve, 0)); }
    times[name] = Math.round(performance.now() - began);
  }
  check(times["large again"]! < 100 && times.small! < 100, `slow: ${JSON.stringify(times)}`);
  await press("Escape");
  // A key pressed while a large file is read cancels it (the one kept is another file's now).
  click(mark("mb")); void press("m"); await sleep(600);
  check(!panel(), "a cancelled note showed");
  cases.push("speed");
  bridge({ passed: true, cases, times });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
