// What an EPUB shares with a PDF (docs/reader-controls.md): a search that starts
// where reading is, the same footer inputs, and a book that reopens the way it
// was left. The real FoliateReader with Rust's side of its session answered here.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { FoliateReader } from "../../src/epub/FoliateReader";
import type { ReaderSnapshot } from "../../src/reader/snapshot";
import "../../src/index.css";

type Renderer = HTMLElement & { primaryIndex: number; getContents(): { index: number; doc: Document }[] };
type View = HTMLElement & { renderer: Renderer; lastLocation: { cfi: string } | null; goTo(target: number): Promise<unknown> };
const w = window as unknown as { __TAURI_INTERNALS__: unknown; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

let stored: { position: unknown; snapshot: unknown; view: unknown } = { position: null, snapshot: null, view: null };
const views: unknown[] = [];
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
    if (command === "load_epub_session_position") return { ...stored, preferences: null, chrome: null, hosted: false, name: "one.epub" };
    if (command === "save_epub_session_view") { views.push(args.view); return; }
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};
const view = () => document.querySelector("foliate-view") as unknown as View;
const flow = () => view()?.renderer?.getAttribute("flow");
const place = () => document.querySelector(".epub-status .status-page")?.textContent ?? "";
/** The count, beside the search input or in the message while reading, without that message's word and key. */
const status = () => document.querySelector(".search-status")?.textContent?.replace(/ for “.*$/, "") ?? "";
const input = () => document.querySelector<HTMLInputElement>(".status-input");
const section = () => view().renderer.primaryIndex;
const describe = () => `place=${place()} status="${status()}" section=${view()?.renderer?.primaryIndex} flow=${flow()} views=${JSON.stringify(views)} footer=${document.querySelector(".epub-status")?.textContent}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, `${message}: ${describe()}`); await sleep(); }
  await sleep(100);
}
async function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  await sleep();
}
async function type(value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
  input()!.dispatchEvent(new Event("input", { bubbles: true })); await sleep();
}
let root: Root | null = null, session = 1;
async function open(state: Partial<typeof stored> = {}) {
  root?.unmount(); lifecycle = null; views.length = 0;
  stored = { position: null, snapshot: null, view: null, ...state };
  root = createRoot(document.getElementById("root")!);
  root.render(<StrictMode><FoliateReader sessionId={String(session++)} /></StrictMode>);
  await until(() => lifecycle && view()?.lastLocation && /%$/.test(place()), "reader not ready");
  await sleep(300);
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!.focus();
}
async function goTo(percent: string) {
  await press("g"); await type(percent); await press("Enter");
  await until(() => !input(), `go to ${percent} did not close`);
}
async function search(query: string) { await press("/"); await type(query); await press("Enter"); }
const cases: string[] = [];

(async () => {
  // The inputs are the PDF reader's: "Go to" with its range, "/" with the count at the right, no buttons.
  await open();
  check(flow() === "paginated" && views.length === 0, `first open: ${describe()}`);
  await press("g");
  check(document.querySelector(".status-prefix")?.textContent === "Go to" && document.querySelector(".status-range")?.textContent === "0–100 %", `go to editor: ${describe()}`);
  await type("101"); await press("Enter");
  check(document.querySelector(".epub-status [role=alert]")?.textContent, `101 % was accepted: ${describe()}`);
  await press("Escape");
  await goTo("50");
  await until(() => section() === 1, "go to 50 %");
  await press("/");
  check(document.querySelector(".status-prefix")?.textContent === "/" && !document.querySelector(".epub-status button"), `search editor: ${describe()}`);
  await press("Escape");
  cases.push("inputs");

  // 24 matches, eight a chapter: from the start of chapter 2 the first is 9, from the end it wraps to 1.
  await view().goTo(1); await until(() => section() === 1, "chapter 2");
  const began = view().lastLocation!.cfi;
  await search("Paragraph");
  await until(() => status() === "9 / 24 matches", "search from chapter 2");
  check(section() === 1, `search left chapter 2: ${describe()}`);
  await press("Enter"); await until(() => status() === "10 / 24 matches", "Enter");
  await press("Enter", { shiftKey: true }); await until(() => status() === "9 / 24 matches", "Shift+Enter");
  await press("Escape"); check(!input(), "Escape did not close search");
  await search("section 1");
  await until(() => status() === "1 / 1 matches" && section() === 0, "search wraps to the start");
  await press("Escape");
  await press("Backspace"); await until(() => section() === 1 && view().lastLocation?.cfi === began, "Backspace returns to where the search began");
  // The same when the first match was on screen already, so that only a later one turned the page.
  await search("Paragraph");
  await until(() => status() === "9 / 24 matches", "search again from chapter 2");
  await press("Escape");
  check(view().lastLocation?.cfi === began, `a match on screen moved the page: ${describe()}`);
  for (let i = 0; i < 8 && view().lastLocation?.cfi === began; i++) { await press("n"); await sleep(300); }
  check(view().lastLocation?.cfi !== began, `n never left the page: ${describe()}`);
  await press("Backspace"); await until(() => view().lastLocation?.cfi === began, "Backspace returns to where a search with its first match on screen began");
  cases.push("search-from-the-middle", "back-from-a-match-on-screen");

  // One place for messages, the title's; the page number never moves (reader-feedback-runtime.tsx asks the same of a PDF).
  await sleep(3200);
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  const colour = (selector: string) => getComputedStyle(document.querySelector(selector)!).color;
  const edges = () => { const { left, right } = box(".epub-status .status-page"); return `${left} ${right}`; };
  const message = () => document.querySelector(".status-message")?.textContent ?? "";
  const name = document.querySelector(".status-title-text")?.textContent, titleLeft = box(".status-title-text").left, dim = colour(".status-title-text"), rest = edges();
  check(name && !message(), `no title at rest: ${describe()}`);
  const still = (when: string) => check(edges() === rest, `the page number moved ${when}: ${rest} then ${edges()}`);
  await press("m"); await until(() => message() === "Already bookmarked", "m");
  still("with a message");
  check(box(".status-message").left === titleLeft && !document.querySelector(".status-title-text"), `the message is not in the title's place: ${box(".status-message").left}, title ${titleLeft}`);
  check(colour(".message-text") !== dim, "a message is as dim as the title");
  check(document.querySelector(".epub-status > [role=status]")?.textContent === "Already bookmarked", "the message was not said");
  await until(() => !message(), "the message stayed");
  check(document.querySelector(".status-title-text")?.textContent === name && !document.querySelector(".epub-status > [role=status]")?.textContent, `the title did not come back alone: ${describe()}`);
  await press("n"); await until(message, "n");
  check(/^\d+ \/ 24 matches for “Paragraph” · n next$/.test(message()) && colour(".message-detail") === dim, `search message: ${message()}`);
  still("with a search count");
  // Each n starts the three seconds again.
  await sleep(2000); await press("n"); await sleep(2000);
  check(message(), "the second n did not start the time again");
  await sleep(1500); check(!message(), `the count stayed: ${message()}`);
  still("after the count");
  await press("/"); still("during search");
  check(box(".status-prefix").left === titleLeft, "the search input is not in the title's place");
  await press("Escape"); await press("g"); still("during go to");
  await type("101"); await press("Enter"); still("with a refused percent");
  await press("Escape");
  // The palette's bar has the message in the same two parts, and it goes on in the footer.
  await press(":"); const filter = document.querySelector<HTMLInputElement>(".command-filter")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "add mark");
  filter.dispatchEvent(new Event("input", { bubbles: true })); await sleep(100); await press("Enter");
  await until(() => message() === "Already bookmarked", "a mark from the palette");
  // Only the word Commands, gone once the palette was open, had moved it.
  const seen = edges(); await sleep(3200);
  check(!message() && edges() === seen, `the page number moved at the end: ${seen} then ${edges()}`);
  cases.push("messages");

  // The way it is read is saved, once, and only when it changes.
  await press("c"); await until(() => flow() === "scrolled" && views.length === 1, "continuous was not saved");
  check(JSON.stringify(views) === '[{"kind":"epub","flow":"continuous"}]', `saved ${JSON.stringify(views)}`);

  // Pages pressed and still waiting do not run after a jump made meanwhile.
  await view().goTo(0); await sleep(300);
  for (let i = 0; i < 6; i++) void press("PageDown");
  await sleep(5);
  await press("Home"); await until(() => section() === 0, "Home");
  await sleep(1200);
  const scroller = view().renderer.shadowRoot!.querySelector<HTMLElement>("#container")!;
  check(scroller.scrollTop < 5, `queued pages ran after Home: ${scroller.scrollTop}`);
  // Home part way down the first chapter.
  scroller.scrollTop = 120; await sleep(300); await press("Home"); await sleep(500);
  check(scroller.scrollTop < 5, `Home part way down left the view at ${scroller.scrollTop}`);
  cases.push("queued-pages", "home");

  await open({ view: { kind: "epub", flow: "continuous" } });
  check(flow() === "scrolled" && views.length === 0, `reopened: ${describe()}`);
  for (const bad of ["nonsense", { kind: "pdf" }, { kind: "epub", flow: "sideways" }]) {
    await open({ view: bad });
    check(flow() === "paginated", `bad view ${JSON.stringify(bad)}: ${describe()}`);
  }
  cases.push("saved-view");

  // A sleeping tab's snapshot wins over the saved view, and its search does not move the page.
  await view().goTo(2); await until(() => section() === 2, "chapter 3");
  const at = view().lastLocation!.cfi;
  const snapshot: ReaderSnapshot = { version: 1, format: "epub", position: { kind: "epub", cfi: at, cfiModel: "foliate-html-v1" },
    view: { kind: "epub", flow: "paged" }, search: { query: "Paragraph", active: 3 } };
  await open({ snapshot, view: { kind: "epub", flow: "continuous" } });
  // It says nothing until n, which goes on from the match it had.
  for (let i = 0; i < 20; i++) { check(!status(), `an old search spoke: ${describe()}`); await sleep(50); }
  check(flow() === "paginated" && section() === 2 && view().lastLocation!.cfi === at, `the restored search moved the page: ${view().lastLocation!.cfi} for ${at}, ${describe()}`);
  await press("n"); await until(() => status() === "5 / 24 matches" && section() === 0, "the search did not come back");
  cases.push("restored-search");

  // Matches begin a word (reader/wordStart.ts); a book with none has those inside words. Number, count and place agree.
  await fetch("/use-words"); await open();
  await view().goTo(1); await until(() => section() === 1, "words chapter 2");
  await search("hell");
  await until(() => status() === "1 / 4 matches" && section() === 1, "hell from chapter 2");
  // The PDF reader's marks (pdf-one-reader-runtime.tsx holds those to the same values), and none of foliate's outlines.
  const shapes = (selector: string) => [...view().renderer.shadowRoot!.querySelectorAll<SVGElement>(`svg ${selector}`)];
  const look = async (theme: string, blend: string, line: string) => {
    await until(() => shapes(".clio-search-line").length === 1, `${theme}: one current match`);
    const fills = shapes(".clio-search-fill").map(shape => ({ style: getComputedStyle(shape), active: !!shape.closest(".clio-search-active") }));
    check(shapes(".clio-search-match").length === 4 && fills.filter(fill => fill.active).length === 1, `${theme}: ${shapes(".clio-search-match").length} marks, ${fills.length} fills`);
    check(fills.every(({ style, active }) => style.fill === (active ? "rgba(255, 179, 0, 0.4)" : "rgba(255, 193, 7, 0.24)") && style.mixBlendMode === blend),
      `${theme} marks: ${fills.map(({ style }) => `${style.fill} ${style.mixBlendMode}`)}`);
    const current = shapes(".clio-search-line")[0]!;
    check(getComputedStyle(current).fill === line && current.getAttribute("height") === "1", `${theme} line: ${getComputedStyle(current).fill}`);
    const outlined = shapes("*").filter(shape => getComputedStyle(shape).stroke !== "none" || shape.getAttribute("fill") === "red");
    check(!outlined.length, `${theme} outlines: ${outlined.map(shape => shape.outerHTML.slice(0, 200))}`);
  };
  await look("original", "multiply", "rgb(0, 0, 0)");
  const theme = async (name: string) => {
    await press("Escape"); await press(":");
    const filter = document.querySelector<HTMLInputElement>(".command-filter")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, name);
    filter.dispatchEvent(new Event("input", { bubbles: true })); await sleep(100);
    await press("Enter"); await sleep(100); await press("Escape"); await press("/");
  };
  await theme("dark"); await look("dark", "soft-light", "rgb(255, 255, 255)");
  await theme("sepia"); await look("sepia", "multiply", "rgb(0, 0, 0)");
  // Escape closes search and takes the marks away; n goes on and shows them; closing search again takes them away.
  await press("Escape"); await until(() => !input() && !shapes(".clio-search-match").length, "marks stayed after search closed");
  check(status() === "1 / 4 matches", `closing search lost its results: ${describe()}`);
  await press("n"); await until(() => status() === "2 / 4 matches" && shapes(".clio-search-line").length === 1, "n shows the next match");
  await press("/");
  check(document.activeElement === input() && input()!.value === "hell" && input()!.selectionStart === 0 && input()!.selectionEnd === 4, "/ did not select the old query");
  await press("Escape"); await until(() => !shapes(".clio-search-match").length, "marks stayed after search closed again");
  await press("N", { shiftKey: true }); await until(() => status() === "1 / 4 matches" && shapes(".clio-search-line").length === 1, "Shift+N shows the previous match");
  cases.push("marks");
  await press("/"); await type("shell"); await press("Enter");
  await until(() => status() === "2 / 2 matches" && section() === 1, "shell also after a hyphen and over an element, not in Seashells");
  await type("ell"); await press("Enter");
  await until(() => status() === "3 / 8 matches" && section() === 1, "ell begins no word: the matches inside words, from here");
  await type(" helle "); await press("Enter");
  await until(() => status() === "1 / 1 matches" && section() === 2, "helle is only inside Michelle");
  await press("Escape");
  cases.push("word-start");

  // Escape while reading takes the marks and the count away in one press; the page stays, and n goes on from the match.
  const count = () => shapes(".clio-search-match").length;
  const cleared = async (when: string) => {
    const before = view().lastLocation!.cfi;
    await press("Escape"); await until(() => !count() && !status(), `Escape left the marks or the count ${when}`);
    await sleep(300); check(view().lastLocation!.cfi === before && !count() && !status(), `Escape moved the page ${when}: ${before} then ${view().lastLocation!.cfi}`);
  };
  await view().goTo(1); await until(() => section() === 1, "words chapter 2 again");
  await search("hell"); await until(() => status() === "1 / 4 matches", "hell again");
  await press("Escape");
  check(!count() && status() === "1 / 4 matches", "the first Escape closes the input only");
  await cleared("with only the count");
  await press("n"); await until(() => status() === "2 / 4 matches" && count(), "n after Escape");
  await cleared("with both");
  await press("N", { shiftKey: true }); await until(() => status() === "1 / 4 matches" && count(), "Shift+N after Escape");
  await until(() => !status(), "the count did not go by itself"); check(count(), "the marks went with the count");
  // A list, the palette or an input goes first, and the marks stay.
  for (const key of ["t", ":", "g"]) {
    const shown = () => document.querySelector(".command-palette") || input();
    await press(key); await until(shown, `${key} did not open`);
    await press("Escape"); await until(() => !shown(), `Escape did not close what ${key} opened`);
    check(count(), `Escape closed what ${key} opened and the marks too`);
  }
  await cleared("with only the marks");
  // Escape stops a running search: before it has found anything, and after it went to its first match.
  for (const [last, gone] of [[1, false], [2, true]] as const) {
    await open(); await view().goTo(1); await until(() => section() === 1, "chapter 2 for a stopped search");
    let release = () => {}, held = true;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const book = view() as unknown as { search: (options: object) => AsyncGenerator<unknown> }, real = book.search.bind(book);
    book.search = async function* (options) {
      if (held && !gone) await gate;
      for await (const result of real(options)) { yield result; if (held && (result as { subitems?: unknown[] }).subitems?.length) await gate; }
    };
    await search("hell"); await until(() => status() === "Searching…" && !!count() === gone, "the search did not wait");
    await press("Escape"); check(status() === "Searching…", `closing the input stopped the search: ${describe()}`);
    await cleared("while searching");
    held = false; release(); await sleep(400);
    check(!status() && !count() && section() === 1, `the stopped search went on: ${describe()}`);
    // Stopped at the first match, the next is the second; stopped before any, the first from here.
    await press("n"); await until(() => status() === `${last} / 4 matches` && count(), `n after a stopped search, ${last} expected`);
    await cleared("after a stopped search");
    await press("N", { shiftKey: true }); await until(() => status() === `${last === 1 ? 4 : 1} / 4 matches` && count(), "Shift+N after a stopped search");
    await cleared("at the end");
  }
  cases.push("escape-clears-search");
  bridge({ passed: true, cases, errors: [] });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
