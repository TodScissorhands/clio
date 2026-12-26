// Chapters sized in vh and its kin (create-search-books.py, tall.epub) in the real
// FoliateReader, with Rust's side of its session answered here. Continuous: the unit
// is a share of the reading area, so a chapter has one height. Paged: as authored.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import { FoliateReader } from "../../src/epub/FoliateReader";
import "../../src/index.css";

const w = window as unknown as { __TAURI_INTERNALS__: unknown; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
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
    if (command === "load_epub_session_position") return { position: null, snapshot: null, view: null, preferences: null, chrome: null, hosted: false, name: "tall.epub" };
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};
const view = () => document.querySelector("foliate-view") as unknown as View & { getCFIProgress(cfi: string): Promise<{ fraction: number } | null>; getCFI(index: number, range: Range): string; lastLocation: { cfi: string; range: Range } | null };
const flow = () => view()?.renderer?.getAttribute("flow");
const place = () => document.querySelector(".epub-status .status-page")?.textContent ?? "";
const scroller = () => view().renderer.shadowRoot!.querySelector<HTMLElement>("#container")!;
const contents = (index: number) => view().renderer.getContents().find(content => content.index === index)?.doc;
const frame = (index: number) => contents(index)!.defaultView!.frameElement!.getBoundingClientRect();
const top = () => view().lastLocation!.range.startContainer.textContent!.trim();
const describe = () => !view()?.renderer ? `no view: ${document.body.textContent}` : `place=${place()} section=${view().renderer.primaryIndex} flow=${flow()} top=${scroller()?.scrollTop} of ${scroller()?.scrollHeight} frames=${JSON.stringify(view().renderer.getContents().map(({ index }) => [index, frame(index).height]))}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) { check(performance.now() < end, `${message}: ${describe()}`); await sleep(); }
  await sleep(300);
}
async function press(key: string) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  await sleep();
}
async function goTo(percent: string) {
  await press("g");
  const input = document.querySelector<HTMLInputElement>(".status-input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, percent);
  input.dispatchEvent(new Event("input", { bubbles: true })); await sleep();
  await press("Enter"); await sleep(700);
}
const near = (a: number, b: number, by = 1.5) => Math.abs(a - b) <= by;
/** Each block of chapter 2, against the size of what its unit is a share of. */
function sizes(width: number, height: number, when: string) {
  const doc = contents(1)!, style = (element: Element) => Number.parseFloat(doc.defaultView!.getComputedStyle(element).height);
  const tall = [...doc.querySelectorAll("div")].filter(element => element.textContent!.startsWith("A block of 98vh"));
  check(tall.length === 8 && tall.every(element => near(style(element), .98 * height)), `${when}: the blocks of 98vh are ${tall.map(style)}, not ${.98 * height}`);
  const expected = { svh: height / 2, lvh: height / 2, dvh: height / 2, vmin: Math.min(width, height) / 2, vmax: Math.max(width, height) / 2, vb: height / 2, vw: width / 2 };
  for (const [name, size] of Object.entries(expected)) check(near(style(doc.querySelector(`.${name}`)!), size), `${when}: 50${name} is ${style(doc.querySelector(`.${name}`)!)}, not ${size}`);
  const most = doc.querySelector(".most")!;
  check(near(style(most), Math.min(.98 * height, height - 2 * Number.parseFloat(doc.defaultView!.getComputedStyle(most).fontSize))), `${when}: calc and !important give ${style(most)}`);
  check(doc.body.textContent!.includes("A block of 98vh, from the file.") && doc.querySelectorAll(".w98vh").length === 3, `${when}: the words changed`);
}
const cases: string[] = [];

(async () => {
  createRoot(document.getElementById("root")!).render(<StrictMode><FoliateReader sessionId="1" /></StrictMode>);
  await until(() => lifecycle && view()?.lastLocation && /%$/.test(place()), "reader not ready");
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();

  // Paged: shares of the frame, as authored.
  await view().goTo(1); await until(() => view().renderer.primaryIndex === 1, "chapter 2 in pages");
  const inner = contents(1)!.defaultView!;
  sizes(inner.innerWidth, inner.innerHeight, "paged");
  const seventh = contents(1)!.querySelectorAll("div")[6]!, range = contents(1)!.createRange();
  range.selectNodeContents(seventh); const saved = view().getCFI(1, range);
  await view().goTo(3); await until(() => view().renderer.primaryIndex === 3, "chapter 4 in pages");
  const pages = frame(3).width;
  cases.push("paged");

  // Continuous: shares of the reading area, and one height.
  await press("c"); await until(() => flow() === "scrolled", "continuous");
  const area = () => [scroller().clientWidth, scroller().clientHeight] as const;
  await view().goTo(1); await until(() => view().renderer.primaryIndex === 1, "chapter 2 in continuous");
  sizes(...area(), "continuous");
  const height = frame(1).height; await sleep(1000);
  check(frame(1).height === height && height < 20 * area()[1], `the chapter grew from ${height}: ${describe()}`);
  cases.push("continuous");

  // A place saved in pages is the same block here.
  await view().goTo(saved); await sleep(500);
  const block = contents(1)!.querySelectorAll("div")[6]!.getBoundingClientRect().top + frame(1).top;
  check(block > -2 && block < area()[1], `a saved place is ${block} px down: ${describe()}`);
  cases.push("saved-place");

  // A jump past it lands, and Backspace returns.
  await view().goTo(0); await until(() => view().renderer.primaryIndex === 0, "chapter 1");
  // A place comes back with its first line whole (a known gap): begin where a return lands.
  await view().goTo(view().lastLocation!.cfi); await sleep(400);
  const start = view().lastLocation!.cfi;
  for (const percent of [60, 90]) {
    await goTo(String(percent));
    const end = view().lastLocation!.range.cloneRange(); end.collapse(false);
    const shownIn = view().renderer.getContents().find(({ doc }) => doc === end.startContainer.ownerDocument)!.index;
    const last = (await view().getCFIProgress(view().getCFI(shownIn, end)))!.fraction * 100, shown = Number.parseInt(place());
    check(Math.abs(shown - percent) <= 1 || shown <= percent && percent <= last, `asked for ${percent}, the page shows ${shown} to ${last}: ${describe()}`);
    await press("Backspace"); await until(() => view().lastLocation!.cfi === start, `Backspace from ${percent}`);
  }
  cases.push("percent");

  // One block and a little text: no empty stretch around it.
  await view().goTo(3); await until(() => contents(3), "chapter 4");
  check(frame(3).height < 1.4 * area()[1], `a gap: chapter 4 is ${frame(3).height} px: ${describe()}`);
  cases.push("no-gap");

  // The reading area gets another size, and its own back; then pages and back. The place holds.
  await goTo("60");
  const reading = top();
  const main = document.querySelector<HTMLElement>("foliate-view")!, was = area()[1];
  main.style.height = "420px"; await until(() => area()[1] === 420, "a lower reading area"); await sleep(400);
  check(top() === reading, `a resize moved the page from ${reading} to ${top()}`);
  await view().goTo(1); await until(() => contents(1), "chapter 2 after a resize"); sizes(...area(), "after a resize");
  main.style.height = ""; await until(() => area()[1] === was, "the first size again"); await sleep(400);
  sizes(...area(), "after a resize back"); check(near(frame(1).height, height), `the chapter is ${frame(1).height}, not ${height}`);
  await goTo("60"); const before = top();
  await press("c"); await until(() => flow() === "paginated", "pages again");
  check(top() === before || contents(2)!.body.textContent!.includes(before) && view().renderer.primaryIndex === 2, `pages moved the place from ${before} to ${top()}`);
  await view().goTo(1); await until(() => view().renderer.primaryIndex === 1, "chapter 2 in pages again");
  sizes(contents(1)!.defaultView!.innerWidth, contents(1)!.defaultView!.innerHeight, "paged again");
  // Not chapter 2's width: in pages vw and vmax are shares of all its pages together, and depend on how it was reached.
  await view().goTo(3); await until(() => view().renderer.primaryIndex === 3, "chapter 4 in pages again");
  check(frame(3).width === pages, `chapter 4's pages went from ${pages} to ${frame(3).width} px`);
  await press("c"); await until(() => flow() === "scrolled", "continuous again");
  await view().goTo(1); await until(() => contents(1), "chapter 2 in continuous again");
  sizes(...area(), "continuous again");
  cases.push("resize-and-layout");
  bridge({ passed: true, cases });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
