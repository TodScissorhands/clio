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
const status = () => document.querySelector(".search-status")?.textContent ?? "";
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
  cases.push("search-from-the-middle");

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
  await until(() => status() === "4 / 24 matches", "the search did not come back");
  await sleep(500);
  check(flow() === "paginated" && section() === 2 && view().lastLocation!.cfi === at, `the restored search moved the page: ${view().lastLocation!.cfi} for ${at}, ${describe()}`);
  cases.push("restored-search");
  bridge({ passed: true, cases, errors: [] });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
