// Jumps into and out of very long chapters, in every shape a book gives its notes
// (create-huge-notes-book.py), in the real FoliateReader with Rust's side of its
// session answered here: only a part is laid out, the note is on the page, its list
// number holds, the footer says it is opening, and Backspace returns to the pixel.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { splitSection } from "foliate-js/section-chunks.js";
import "../../src/index.css";

const w = window as unknown as { __TAURI_INTERNALS__: unknown; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
let lifecycle: ((message: string) => void) | null = null;
const callbacks = new Map<number, (value: unknown) => void>();
let nextCallback = 1;
/** What the reader gave Rust to keep, and what the next one is opened with. */
const kept: { position?: unknown; snapshot?: unknown } = {};
let opened: { position?: unknown; snapshot?: unknown; view?: unknown } = {};
w.__TAURI_INTERNALS__ = {
  transformCallback: (callback: (value: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string, args: Record<string, never>) => {
    if (command === "ready_epub_session") {
      const id = (args.lifecycle as { id?: number } | undefined)?.id; let index = 0;
      lifecycle = message => callbacks.get(id!)?.({ message, index: index++ });
      queueMicrotask(() => lifecycle!("committed")); return;
    }
    if (command === "save_epub_session_position") kept.position = { cfi: args.cfi, cfiModel: "foliate-html-v1" };
    if (command === "close_epub_session") kept.snapshot = args.snapshot;
    if (command === "load_epub_session_position") return { position: null, snapshot: null, view: null, ...opened, preferences: null, chrome: null, hosted: false, name: "huge.epub" };
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};
const view = () => document.querySelector("foliate-view") as unknown as View & { getCFIProgress(cfi: string): Promise<{ fraction: number } | null>; getCFI(index: number, range: Range): string; lastLocation: { cfi: string; range: Range } | null };
const flow = () => view()?.renderer?.getAttribute("flow");
const place = () => document.querySelector(".epub-status .status-page")?.textContent ?? "";
const scroller = () => view().renderer.shadowRoot!.querySelector<HTMLElement>("#container")!;
const footer = () => document.querySelector(".epub-status")?.textContent ?? "";
const describe = () => !view()?.renderer ? `no view: ${document.body.textContent}` : `place=${place()} section=${view().renderer.primaryIndex} flow=${flow()} top=${scroller()?.scrollTop} of ${scroller()?.scrollHeight} cfi=${view().lastLocation?.cfi} footer=${footer()}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 20_000;
  while (!predicate()) { check(performance.now() < end, `${message}: ${describe()}`); await sleep(); }
  await sleep(300);
}
async function press(key: string) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  await sleep();
}
const CHUNK = "[data-foliate-chunk]";
const cases: string[] = [];

/** A chapter's parts, against the whole of it: every word once, the same path to every element, and the numbers a list shows. */
async function parts(shape: string, index: number, cut: boolean) {
  const section = view().book.sections[index]! as unknown as { load(): Promise<unknown>; loadContent(): Promise<string>; unload(): void };
  await section.load(); const html = await section.loadContent(); section.unload();
  const whole = new DOMParser().parseFromString(html, "text/html"), count = Math.ceil(html.length / (128 * 1024));
  const split = splitSection(html, count);
  let words = "", largest = 0;
  const number = (item: Element) => { // as the list shows it
    let at = Number(item.parentElement!.getAttribute("start") ?? 1);
    for (const other of item.parentElement!.querySelectorAll(`:scope > li:not(${CHUNK})`)) {
      at = Number(other.getAttribute("value") ?? at);
      if (other === item) return at;
      at += 1;
    }
    return NaN;
  };
  for (let k = 0; k < count; k++) {
    if (split.isEmpty(k)) continue;
    const part = new DOMParser().parseFromString(split.chunk(k), "text/html");
    words += part.body.textContent; largest = Math.max(largest, part.body.textContent!.length);
    for (const target of part.querySelectorAll(`[id]:not(${CHUNK})`)) {
      const n = Number(target.id.split("-")[1]);
      if (n % 97 && n !== 1200 && n !== 1201) continue;
      check(split.locate(doc => doc.getElementById(target.id)!).chunk === k, `${shape}: ${target.id} is not found in part ${k}`);
      let there: Element = whole.getElementById(target.id)!, here: Element = target;
      if (here.localName === "li") check(number(here) === (n < 1200 ? n : 2000 + n - 1200), `${shape}: item ${n} shows ${number(here)}`);
      for (; here.parentElement; here = here.parentElement, there = there.parentElement!)
        check(Array.prototype.indexOf.call(here.parentElement.children, here) === Array.prototype.indexOf.call(there.parentElement!.children, there), `${shape}: ${target.id} has another path in part ${k}`);
    }
  }
  const all = whole.body.textContent!;
  check(words.replace(/\s+/g, " ") === all.replace(/\s+/g, " "), `${shape}: the parts hold ${words.length} letters of ${all.length}`);
  check(cut ? largest < 3 * all.length / count : largest === all.length, `${shape}: the largest of ${count} parts holds ${largest} letters of ${all.length}`);
}

const SHAPES = [["list", 700, true], ["flat", 1500, true], ["nested", 900, true], ["table", 1000, true], ["single", 1100, false], ["short", 500, false]] as const;
const heard = new Set<string>();
/** The mark of a shape's note, on the page in front. */
const mark = (shape: string) => view().renderer.getContents().flatMap(({ doc }) => [...doc.querySelectorAll<HTMLElement>(`a[href^="${shape}.xhtml"], a[href*="/${shape}.xhtml"]`)]).find(link => {
  const box = link.getBoundingClientRect(), frame = link.ownerDocument.defaultView!.frameElement!.getBoundingClientRect(), area = scroller().getBoundingClientRect();
  return frame.left + box.left >= area.left && frame.left + box.right <= area.right && frame.top + box.top >= area.top - 20 && frame.top + box.top < area.bottom;
});

(async () => {
  const root = createRoot(document.getElementById("root")!), open = (id: string) => root.render(<StrictMode><FoliateReader key={id} sessionId={id} /></StrictMode>);
  open("1");
  await until(() => lifecycle && view()?.lastLocation && /%$/.test(place()), "reader not ready");
  new MutationObserver(() => { for (const words of ["Opening note…", "Opening…"]) if (footer().includes(words)) heard.add(words); }).observe(document.body, { subtree: true, childList: true, characterData: true });
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();

  if (new URLSearchParams(location.search).get("book") === "pictures") {
    // Part of one picture and the space around it, and no whole word: Backspace returns to the pixel.
    await press("c"); await until(() => flow() === "scrolled", "continuous");
    await view().goTo(1); await until(() => view().renderer.primaryIndex === 1, "the pictures");
    const start = scroller().scrollTop, height = scroller().clientHeight;
    const tall = view().renderer.getContents().find(({ index }) => index === 1)!.doc.defaultView!.frameElement!.getBoundingClientRect().height / height;
    // The last: the chapter ends on the page, and what comes below it is not loaded when the page lands.
    for (const down of [3.2, 5.6, tall - 0.8]) {
      scroller().scrollTop = start + down * height; await sleep(700);
      const picture = () => view().renderer.getContents().find(({ index }) => index === 1)!.doc.images[Math.min(Math.round(down), 5)]!;
      const y = () => picture().getBoundingClientRect().top + picture().ownerDocument.defaultView!.frameElement!.getBoundingClientRect().top;
      const left = y(), cfi = view().lastLocation!.cfi;
      check(/!\/4\/2\/\d+/.test(cfi), `the place is not inside the pictures: ${describe()}`);
      await press("End"); await until(() => view().renderer.primaryIndex === 2, "the end");
      await press("Backspace"); await until(() => view().lastLocation!.cfi === cfi, `back to ${cfi}`);
      check(Math.abs(y() - left) < 1.5, `Backspace is ${y() - left} px off: ${describe()}`);
      // The saved place alone (a book opened again, a tab woken) is this picture or the one before, not the first.
      await press("End"); await until(() => view().renderer.primaryIndex === 2, "the end again");
      await view().goTo(cfi); await sleep(500);
      check(Math.abs(y() - left) < height, `the saved place is ${y() - left} px off: ${describe()}`);
    }
    // A tab that sleeps and is woken comes back to the pixel; a book opened again, to the picture.
    await view().goTo(1); scroller().scrollTop = start + 3.7 * height; await sleep(900);
    const y = () => { const image = view().renderer.getContents().find(({ index }) => index === 1)!.doc.images[4]!; return image.getBoundingClientRect().top + image.ownerDocument.defaultView!.frameElement!.getBoundingClientRect().top; };
    const left = y();
    lifecycle!("retire"); await until(() => kept.snapshot && kept.position, "the reader retires");
    for (const [id, how, within] of [["2", { snapshot: kept.snapshot }, 1.5], ["3", { position: kept.position, view: { kind: "epub", flow: "continuous" } }, height]] as const) {
      opened = how; lifecycle = null; open(id);
      await until(() => lifecycle && view()?.lastLocation && view().renderer.getContents().some(({ index }) => index === 1) && flow() === "scrolled", `reader ${id}`);
      await sleep(700);
      check(Math.abs(y() - left) < within, `reader ${id} opened ${y() - left} px off: ${describe()}`);
    }
    bridge({ passed: true, cases: ["pictures"] });
    return;
  }

  for (const [at, [shape, , cut]] of SHAPES.entries()) if (shape !== "short") await parts(shape, at + 1, cut);
  cases.push("parts");

  for (const shownAs of ["paged", "continuous"]) {
    if (shownAs === "continuous") { await press("c"); await until(() => flow() === "scrolled", "continuous"); }
    for (const [at, [shape, n, cut]] of SHAPES.entries()) {
      const index = at + 1, say = `${shownAs}, ${shape}`;
      // The chapter with the marks is long and wrapped too: the way back lays it out.
      await view().goTo(`text.xhtml`); const book = view().book as unknown as { sections: { id: string }[] };
      const text = book.sections.findIndex(({ id }) => id.includes("text.xhtml"));
      const doc = await view().book.sections[text]!.createDocument();
      const link = [...doc.querySelectorAll("a")].find(a => a.getAttribute("href")!.includes(`${shape}.xhtml`))!, range = doc.createRange();
      range.setStart(link.closest("p")!.firstChild!, 3); range.collapse(true);
      await view().goTo(view().getCFI(text, range)); await until(() => mark(shape), `${say}: the mark`);
      if (shownAs === "continuous") { scroller().scrollTop += 13; await sleep(600); }
      const left = view().lastLocation!.cfi, y = () => mark(shape)!.getBoundingClientRect().top + mark(shape)!.ownerDocument.defaultView!.frameElement!.getBoundingClientRect().top, spot = y();

      const link2 = mark(shape)!, W = link2.ownerDocument.defaultView as Window & typeof globalThis;
      heard.clear();
      link2.dispatchEvent(new W.MouseEvent("click", { bubbles: true, cancelable: true }));
      // A note without an element of its own is not shown over the page: its mark is followed.
      if (shape !== "single") {
        await until(() => document.querySelector(".text-panel"), `${say}: the note shows`);
        void press("Enter"); await sleep(0);
      } else while (!footer().includes("Opening")) await sleep(5);
      // A page key pressed on the way does nothing, there or after.
      void press("PageDown"); void press("PageDown");
      await until(() => view().renderer.primaryIndex >= 0 && view().lastLocation!.cfi !== left && view().renderer.getContents().some(({ index: i, doc }) => i === index && doc.getElementById(`${shape}-${n}`)?.matches(`:not(${CHUNK})`)), `${say}: Enter`);
      const shown = view().renderer.getContents().find(({ index: i, doc }) => i === index && doc.getElementById(`${shape}-${n}`)?.matches(`:not(${CHUNK})`))!;
      const target = shown.doc.getElementById(`${shape}-${n}`)!.getClientRects()[0]!, box = shown.doc.defaultView!.frameElement!.getBoundingClientRect(), area = scroller().getBoundingClientRect();
      const x = box.left + target.left, top = box.top + target.top;
      check(x > area.left - 2 && x < area.right && top > area.top - 5 && top < area.bottom, `${say}: note ${n} is at ${x}, ${top}: ${describe()}`);
      check(heard.has("Opening note…"), `${say}: the footer did not say it was opening the note`);
      await until(() => !footer().includes("Opening"), `${say}: the footer still says it`);
      const laidOut = shown.doc.querySelectorAll(`[id^="${shape}-"]:not(${CHUNK})`).length;
      check(!cut || laidOut < 500, `${say}: ${laidOut} notes were laid out for one`);

      heard.clear();
      await press("Backspace"); await until(() => view().renderer.primaryIndex === 0 && mark(shape), `${say}: Backspace`);
      check(Math.abs(y() - spot) < 1.5, `${say}: Backspace is ${y() - spot} px off`);
    }
    cases.push(shownAs);
  }
  bridge({ passed: true, cases });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
