// Letters on the links in view, in the real FoliateReader hosted as a tab, with
// Rust's side of its session answered here (as epub-footnotes-runtime.tsx does):
// where they stand, what each key does, what takes them away, and the mark of
// the note that is open. The page and the shell's footer stay throughout.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import { FoliateReader } from "../../src/epub/FoliateReader";
import "../../src/index.css";

const w = window as unknown as { __TAURI_INTERNALS__: unknown; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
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
const cases: string[] = [];
const hints = () => [...document.querySelectorAll<HTMLElement>(".link-hint:not([hidden])")];
const letters = () => hints().map(label => label.textContent).join(" ");
const IDS = ["m1", "m2", "m3", "m4", "m5", "plain"], ALL = "s a d f j k";
const top = () => { const found = view().renderer.getContents().flatMap(({ doc }) => doc.getElementById("m1") ?? [])[0]; return found ? lines(found)[0]!.top : NaN; };
/** Where the lines of an element of the book are, in the window. */
const lines = (element: Element) => {
  const frame = element.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
  return [...element.getClientRects()].filter(rect => rect.width).map(rect => ({ left: frame.left + rect.left, top: frame.top + rect.top, right: frame.left + rect.right, bottom: frame.top + rect.bottom }));
};
const fills = () => view().renderer.getContents().flatMap(({ doc, overlayer }) => [...(overlayer?.element.querySelectorAll<SVGGraphicsElement>(".clio-search-fill") ?? [])].map(fill => {
  const frame = doc.defaultView!.frameElement!.getBoundingClientRect(), box = fill.getBoundingClientRect(), own = fill.ownerDocument === document;
  const x = own ? 0 : frame.left, y = own ? 0 : frame.top;
  return { left: box.left + x, top: box.top + y, right: box.right + x, bottom: box.bottom + y };
}));
/** The open note's mark is filled, a little larger than it, and nothing else is. */
const marked = (id: string) => {
  const found = fills(), box = lines(mark(id))[0]!;
  return found.length === 1 && Math.abs(found[0]!.left - box.left) < 6 && Math.abs(found[0]!.right - box.right) < 6 && found[0]!.top <= box.top + 6 && found[0]!.bottom >= box.bottom - 6;
};
const send = (type: "keydown" | "keyup", key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent(type, { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  return event;
};
const show = async (what: string) => { await press("f"); await until(() => letters() === ALL, `${what}: the letters are "${letters()}"`); };

(async () => {
  createRoot(document.getElementById("root")!).render(<StrictMode><FoliateReader sessionId="1" /></StrictMode>);
  await until(() => lifecycle && view()?.lastLocation && /%$/.test(document.querySelector(".status-page")?.textContent ?? ""), "reader not ready");
  await sleep(300);
  reading().focus();
  const start = async () => { await go("c1.xhtml"); reading().focus(); return cfi(); };

  for (const flow of ["paged", "continuous"]) {
    if (flow === "continuous") { await press("c"); await until(() => view().renderer.getAttribute("flow") === "scrolled", "continuous"); await sleep(300); }
    await start(); await go(cfi()!); await go(cfi()!); reading().focus();
    const here = cfi(), foot = footer(), saves = saved.length, place = () => JSON.stringify(IDS.map(id => lines(mark(id)))), text = place();
    forwarded.length = 0;

    // One on each visible link, in the order of the text, over its start and over no other; nothing moves.
    await show(flow);
    const area = reading().getBoundingClientRect(), at = hints().map(label => label.getBoundingClientRect());
    IDS.forEach((id, index) => {
      const link = lines(mark(id))[0]!, label = at[index]!;
      // Raised over the link, or at the page's top edge when the link is there.
      check(Math.abs(label.left - link.left) < 2 && Math.abs(label.bottom - Math.max(link.top, area.top + label.height)) < 8, `${flow}: ${id}'s letter is at ${label.left},${label.bottom}, the link at ${link.left},${link.top}`);
      check(label.left >= area.left && label.top >= area.top && label.right <= area.right && label.bottom <= area.bottom, `${flow}: ${id}'s letter is outside the page`);
      check(!at.some((other, before) => before < index && other.left < label.right && other.right > label.left && other.top < label.bottom && other.bottom > label.top), `${flow}: ${id}'s letter covers another`);
    });
    check(document.querySelector(".link-hints")!.getAttribute("aria-hidden") === "true" && [...document.querySelectorAll('[role="status"]')].some(status => status.textContent === "6 links"), `${flow}: what is announced`);
    await press("Escape"); check(!letters() && cfi() === here && footer() === foot && document.activeElement === reading() && place() === text, `${flow}: the letters moved something: ${describe()}`);

    // A mark's letter: its note, with the mark filled. The words stay where they are and nothing is saved.
    await show(flow); await press("s"); await until(() => note() === "1 The first note.", `${flow}: a mark's letter`);
    check(!letters() && marked("m1"), `${flow}: the first mark is not filled: ${JSON.stringify(fills())} ${JSON.stringify(lines(mark("m1")))}`);
    check(document.querySelector(".text-panel-keys")!.textContent === "f next · F previous · ↵ go to note · esc", `${flow}: the panel's keys`);
    for (const [key, id, words] of [["f", "m2", "The long note"], ["f", "m3", "* The third note."], ["f", "m5", "5 The first note."], ["F", "m3", "* The third note."], ["F", "m2", "The long note"]] as const) {
      await press(key, { shiftKey: key === "F" }); await until(() => note()?.includes(words), `${flow}: ${key} to ${id}`);
      check(marked(id), `${flow}: ${id} is not filled: ${JSON.stringify(fills())} ${JSON.stringify(lines(mark(id)))}`);
    }
    check(place() === text && cfi() === here && saved.length === saves, `${flow}: the note's mark moved the text or was saved`);
    await press("Escape"); check(!panel() && !fills().length, `${flow}: Escape left the mark filled`);
    // The fill goes with the note: a page turn, and leaving the tab.
    click(mark("m1")); await until(() => panel() && fills().length === 1, `${flow}: a clicked mark is not filled`);
    await press("PageDown"); await until(() => cfi() !== here && !panel() && !fills().length, `${flow}: a page turn left the mark filled`);
    await go(here!); click(mark("m1")); await until(() => panel() && fills().length === 1, `${flow}: a mark before leaving`);
    lifecycle!("shown:3"); await until(() => !panel() && !fills().length, `${flow}: coming back to the tab left the mark filled`);

    // A note that cannot be shown and a plain link are followed as a click does, f and the letter with no wait between; Backspace returns.
    for (const [letter, section] of [["f", 2], ["k", 1]] as const) {
      // In Continuous a place comes back with its first line whole: begin where a return lands.
      await go(cfi()!); await go(cfi()!); reading().focus();
      const left = top();
      send("keydown", "f"); send("keyup", "f"); const typed = send("keydown", letter); send("keyup", letter);
      check(typed.defaultPrevented, `${flow}: ${letter} reached the page`);
      await until(() => view().renderer.primaryIndex === section && !letters() && !panel(), `${flow}: ${letter} was not followed`);
      await sleep(300); await press("Backspace"); await until(() => view().renderer.primaryIndex === 0 && Math.abs(top() - left) < 2, `${flow}: Backspace after ${letter}`);
    }
    check(!forwarded.some(event => event.own_footer), `${flow}: the shell's footer was taken`);
    cases.push(flow);
  }
  await press("c"); await until(() => view().renderer.getAttribute("flow") === "paginated", "paged again");

  // Search marks on the page stay, with the note's beside them.
  await start(); const field = () => document.querySelector<HTMLInputElement>(".status-input");
  await press("/"); await until(field, "the search");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field()!, "One 0"); field()!.dispatchEvent(new Event("input", { bubbles: true })); await sleep(100);
  await press("Enter"); await until(() => fills().length === 1, "the search match");
  field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await sleep(100);
  reading().focus(); await press("n"); await until(() => fills().length === 1 && !field(), "the match while reading");
  const match = JSON.stringify(fills());
  await show("over a match"); await press("a"); await until(() => note()?.includes("The long note") && fills().length === 2, "the note's mark beside a match");
  await press("Escape"); check(!panel() && JSON.stringify(fills()) === match, `Escape with a note took the match: ${JSON.stringify(fills())}, was ${match}`);
  await show("over a match again"); await press("Escape"); check(!letters() && JSON.stringify(fills()) === match, "Escape with letters took the match");
  await press("Escape"); await until(() => !fills().length, "Escape left the match");
  cases.push("search");

  // What each key does while letters show.
  await start(); const back = cfi();
  await show("Backspace"); await press("Backspace"); await sleep(200); check(!letters() && cfi() === back, "Backspace went back");
  await show("another letter"); await press("x"); await press("q"); check(letters() === ALL, "a letter that is none took them away");
  for (const key of ["Shift", "Control", "CapsLock"]) { await press(key); check(letters() === ALL, `${key} took the letters away`); }
  await press("Escape");
  // Caps Lock types as ever; a held f shows them once, and f then is a label like another.
  send("keydown", "F"); for (let i = 0; i < 3; i++) send("keydown", "F", { repeat: true }); await sleep(100);
  check(letters() === ALL, `a held f: "${letters()}"`); send("keyup", "F");
  await press("K"); await until(() => view().renderer.primaryIndex === 1, "a letter with Caps Lock"); await sleep(300);
  await press("Backspace"); await until(() => cfi() === back, "Backspace after Caps Lock");
  // Any other key takes them away and does its own job.
  await show("the palette"); await press(":"); await until(() => document.querySelector(".command-palette") && !letters(), "the palette over letters");
  document.querySelector(".command-filter")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await until(() => !document.querySelector(".command-palette"), "the palette did not close"); reading().focus();
  await show("Ctrl+F"); await press("f", { ctrlKey: true, code: "KeyF" }); await until(() => field() && !letters(), "Ctrl+F over letters");
  field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); await until(() => !field(), "the search did not close"); reading().focus();
  await press("f", { altKey: true }); check(!letters(), "Alt+F showed letters");
  await show("Shift+F"); await press("F", { shiftKey: true }); check(!letters() && !panel(), "Shift+F left the letters");
  cases.push("keys");

  // What moves the page, or leaves it, takes them away at once.
  for (const [what, act] of [
    ["a page turn", () => press("PageDown")],
    ["larger text", () => press("+")],
    ["smaller text", () => press("-")],
    ["a resize", () => window.dispatchEvent(new Event("resize"))],
    ["a press on the page", () => { click(mark("m1").closest("p")!); }],
    ["a wheel", () => mark("m1").dispatchEvent(new (mark("m1").ownerDocument.defaultView!.WheelEvent)("wheel", { bubbles: true, cancelable: true, deltaY: 40 }))],
    ["a jump", () => view().goTo("c2.xhtml")],
  ] as const) {
    await go("c1.xhtml"); reading().focus(); await show(what);
    void act(); await until(() => !letters(), `${what} left the letters`); await sleep(400);
  }
  await go("c1.xhtml"); reading().focus(); await show("before leaving"); forwarded.length = 0;
  let old = false;
  lifecycle!("shown:4");
  await until(() => { const ready = forwarded.some(event => event.kind === "ready"); old ||= ready && !!letters(); return ready; }, "not ready");
  check(!old && !letters(), "old letters showed on coming back");
  cases.push("gone");

  // More than fourteen: two letters each. The first narrows, Backspace takes it back.
  await go("c5.xhtml"); reading().focus();
  const times: Record<string, number> = {}, clocked: number[] = [];
  for (let i = 0; i < 5; i++) {
    const began = performance.now();
    send("keydown", "f"); send("keyup", "f");
    while (!hints().length) { check(performance.now() - began < 2_000, "no letters on many links"); await new Promise(resolve => setTimeout(resolve, 0)); }
    clocked.push(performance.now() - began);
    await sleep(60); await press("Escape"); await sleep(60);
  }
  times.letters = Math.round(Math.max(...clocked)); times.links = 120;
  check(Math.min(...clocked) < 50, `slow: ${clocked.map(Math.round)} ms`);
  await press("f"); await until(() => hints().length === 120, `120 links have ${hints().length} letters`);
  check(new Set(hints().map(label => label.textContent)).size === 120 && hints().every(label => label.textContent!.length === 2), "two letters each");
  await press("a"); check(hints().length === 14 && hints().every(label => label.textContent!.startsWith("a") && label.querySelector(".link-hint-typed")?.textContent === "a"), `after a: ${letters()}`);
  await press("Backspace"); check(hints().length === 120, "Backspace did not take the first letter back");
  await press("a"); await press("s"); await until(() => view().renderer.primaryIndex === 1 && !letters(), "two letters did not follow");
  cases.push("many");
  bridge({ passed: true, cases, times });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
