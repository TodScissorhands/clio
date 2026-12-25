import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import "../../src/index.css";

declare global {
  interface Window {
    __oneGate?: (page: number) => Promise<void> | undefined;
    __oneApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __oneRead: (path: string) => Promise<Uint8Array>;
    __oneViews: Map<string, unknown>;
    __oneSaves: number;
  }
}
const files = new Map<string, Uint8Array>();
window.__oneRead = async path => files.get(path.split("/").pop()!)!.slice();
window.__oneViews = new Map();
window.__oneSaves = 0;

const bridge = (message: object) => (window as unknown as { webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } })
  .webkit.messageHandlers.test.postMessage(JSON.stringify(message));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const slot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]')!;
const viewport = () => slot().querySelector<HTMLElement>(".document-viewport")!;
const page = () => Number(slot()?.querySelector(".status-page")?.textContent?.match(/Page (\d+) \//)?.[1] ?? 0);
/** The count, beside the search input or in the message while reading, without that message's word and key. */
const status = () => slot()?.querySelector(".search-status")?.textContent?.replace(/ for “.*$/, "") ?? "";
const input = () => slot()?.querySelector<HTMLInputElement>(".status-input");
const layout = () => {
  const viewer = slot().querySelector(".pdfViewer")!;
  return `${viewer.classList.contains("paged-presentation") ? "paged" : "continuous"} ${viewer.querySelector(".spread") ? "spread" : "single"}`;
};
const width = () => Math.round(slot().querySelector(`.page[data-page-number="${page()}"]`)!.getBoundingClientRect().width);
const describe = () => `title=${document.title} page=${page()} status="${status()}" top=${slot() ? viewport()?.scrollTop : "-"} views=${JSON.stringify([...window.__oneViews])}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, `${message}: ${describe()}`); await sleep(25); }
  await sleep(60);
}
async function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  await sleep(40);
}
async function type(value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
  input()!.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(40);
}
async function open(name: string, file = "navigation.pdf", mode: "replace" | "new" = "replace") {
  files.set(name, files.get(file)!);
  await window.__oneApp.open({ kind: "pdf", bytes: files.get(file)!.slice(), name, path: `/books/${name}` }, undefined, mode);
  await until(() => document.title === `${name} — Clio` && slot()?.querySelector(".textLayer"), `${name} not shown`);
  viewport().focus();
}
async function goTo(number: number) {
  await press("g"); await type(String(number)); await press("Enter");
  await until(() => page() === number && !input(), `page ${number} not reached`);
}
async function search(query: string) {
  await press("/"); await type(query); await press("Enter");
}
const evidence: Record<string, unknown> = {};

async function run() {
  for (const name of ["navigation.pdf", "plain.pdf", "words.pdf", "mixed.pdf"]) files.set(name, new Uint8Array(await (await fetch(`/${name}`)).arrayBuffer()));

  const filter = () => document.querySelector<HTMLInputElement>(".command-filter");
  const rows = () => [...document.querySelectorAll<HTMLElement>(".command-palette [role=option]")];
  const typed = async (text: string) => {
    if (!filter()) { await press(":"); await until(filter, "the palette did not open"); }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter()!, text);
    filter()!.dispatchEvent(new Event("input", { bubbles: true })); await sleep(100);
  };
  // With no book open a percent is ordinary text.
  await typed("40%");
  check(!rows().length, `40% with no book open: ${rows().map(row => row.textContent)}`);
  await press("Escape"); await until(() => !filter(), "the palette did not close");

  // A PDF opened for the first time starts at fit page, single and paged, and opening saves nothing.
  await open("first.pdf");
  check(layout() === "paged single" && window.__oneSaves === 0, `first open: ${layout()}, ${window.__oneSaves} saves`);
  const fitPage = width();

  // The same editor in both formats, with its range.
  await press("g");
  check(slot().querySelector(".status-range")?.textContent === "1–6" && slot().querySelector(".status-prefix")?.textContent === "Go to", `go to editor: ${slot().querySelector(".status-bar")?.textContent}`);
  await press("Escape");

  // A percent in the palette is a page (40 % of 6 is 2), and one Back step.
  await goTo(5);
  for (const text of ["40%", "40 %"]) {
    await typed(text);
    check(rows().length === 1 && rows()[0]!.querySelector(".command-shortcut")?.textContent === "40 % of 6" && rows()[0]!.textContent!.startsWith("Page 2"), `:${text}: ${rows().map(row => row.textContent)}`);
    await press("Enter"); await until(() => page() === 2 && !filter(), `:${text} did not go to page 2`);
    await press("Backspace"); await until(() => page() === 5, `Backspace after :${text}`);
  }
  await typed("101%");
  check(rows().length === 1 && rows()[0]!.getAttribute("aria-disabled") === "true", ":101% can be run");
  await typed("40");
  check(rows()[0]?.getAttribute("aria-disabled") === "true" && rows()[0]!.textContent!.startsWith("Page 40"), "a bare number is no longer a page");
  await typed("?perc"); await press("Enter");
  check(filter()?.value === "" && document.querySelector(".command-feedback")?.textContent === "Type a percent, like 40%", `? Percent: ${filter()?.value} ${document.querySelector(".command-feedback")?.textContent}`);
  await press("Escape"); await until(() => !filter(), "the palette did not close"); viewport().focus();
  evidence.percent = "40% of 6 pages";

  // From page 4 the first match is page 4's, with its true number; Backspace returns; past the last it wraps.
  await goTo(4);
  await search("Navigation PDF page");
  await until(() => status() === "4 / 6 matches", "search from page 4");
  check(page() === 4, `search left page 4 for ${page()}`);
  await press("Enter"); await until(() => status() === "5 / 6 matches" && page() === 5, "next match");
  await press("Escape"); viewport().focus();
  await goTo(4);
  await search("Deep marker");
  await until(() => status() === "2 / 2 matches" && page() === 6, "the first match at or after page 4 is on page 6");
  await press("Escape");
  await press("Backspace"); await until(() => page() === 4, "Backspace returns to where the search began");
  await goTo(5);
  await search("page 2");
  await until(() => status() === "1 / 1 matches" && page() === 2, "search wraps to the start");
  await press("Escape");
  // Part way down a page: matches above the first line on screen come last.
  await press("c"); await goTo(3);
  const target = slot().querySelector('.page[data-page-number="3"]')!.getBoundingClientRect();
  viewport().scrollTop += target.height * .3; await sleep(200);
  await search("Navigation PDF page");
  await until(() => status() === "4 / 6 matches", "a match above the first line on screen was taken");
  await press("Escape");
  evidence.search = "from page 4, wrapped, part way down page 3";

  // Matches begin a word (reader/wordStart.ts); a book with none has those inside words. Number, count and place agree.
  await open("words.pdf", "words.pdf");
  await goTo(2);
  await search("hell");
  await until(() => status() === "1 / 4 matches" && page() === 2, "hell from page 2");
  // The look the EPUB test holds the EPUB marks to.
  const marks = [...slot().querySelectorAll(".pdfjs-search-highlight")];
  const fills = marks.map(mark => getComputedStyle(mark, "::before"));
  check(marks.length === 3 && marks.filter(mark => mark.classList.contains("is-active")).length === 1, `${marks.length} marks on page 2`);
  check(fills.every((fill, at) => fill.mixBlendMode === "multiply" && fill.backgroundColor === (marks[at]!.classList.contains("is-active") ? "rgba(255, 179, 0, 0.4)" : "rgba(255, 193, 7, 0.24)")),
    `marks: ${fills.map(fill => `${fill.backgroundColor} ${fill.mixBlendMode}`)}`);
  const line = getComputedStyle(slot().querySelector(".pdfjs-search-highlight.is-active")!, "::after");
  check(line.height === "1px" && line.backgroundColor === "rgb(0, 0, 0)", `line: ${line.height} ${line.backgroundColor}`);
  // Escape closes search and takes the marks away; n and Shift+N go on and show them; closing search again takes them away.
  const count = () => slot().querySelectorAll(".pdfjs-search-highlight").length;
  await press("Escape"); await until(() => !input() && !count(), "marks stayed after search closed");
  check(status() === "1 / 4 matches", `closing search lost its results: ${describe()}`);
  await press("n"); await until(() => status() === "2 / 4 matches" && count() === 3 && slot().querySelector(".is-active"), "n shows the next match");
  await press("/");
  check(document.activeElement === input() && input()!.value === "hell" && input()!.selectionStart === 0 && input()!.selectionEnd === 4, "/ did not select the old query");
  await press("Escape"); await until(() => !count(), "marks stayed after search closed again");
  await press("N", { shiftKey: true }); await until(() => status() === "1 / 4 matches" && count() === 3 && slot().querySelector(".is-active"), "Shift+N shows the previous match");
  await press("/");
  await type("shell"); await press("Enter");
  await until(() => status() === "2 / 2 matches" && page() === 2, "shell also after a hyphen, not in Seashells");
  await type("ell"); await press("Enter");
  await until(() => status() === "3 / 8 matches" && page() === 2, "ell begins no word: the matches inside words, from here");
  await type("helle"); await press("Enter");
  await until(() => status() === "1 / 1 matches" && page() === 3, "helle is only inside Michelle");
  await press("Escape");
  // Escape while reading takes the marks and the count away in one press; the page stays, and n goes on from the match.
  const place = () => `${page()} ${viewport().scrollTop} ${viewport().scrollLeft}`;
  const cleared = async (when: string) => {
    const before = place();
    await press("Escape"); await until(() => !count() && !status(), `Escape left the marks or the count ${when}`);
    await sleep(300); check(place() === before && !count() && !status(), `Escape moved the page ${when}: ${before} then ${place()}`);
  };
  await goTo(2); await search("hell"); await until(() => status() === "1 / 4 matches", "hell again");
  await press("Escape"); viewport().focus();
  check(!count() && status() === "1 / 4 matches", "the first Escape closes the input only");
  await cleared("with only the count");
  await press("n"); await until(() => status() === "2 / 4 matches" && count() === 3, "n after Escape");
  await cleared("with both");
  await press("N", { shiftKey: true }); await until(() => status() === "1 / 4 matches" && count() === 3, "Shift+N after Escape");
  await until(() => !status(), "the count did not go by itself"); check(count() === 3, "the marks went with the count");
  // A list, the palette or an input goes first, and the marks stay.
  for (const key of ["t", ":", "g"]) {
    const open = () => slot().querySelector(".command-palette") || input();
    await press(key); await until(open, `${key} did not open`);
    await press("Escape"); await until(() => !open(), `Escape did not close what ${key} opened`);
    check(count() === 3, `Escape closed what ${key} opened and the marks too`);
    viewport().focus();
  }
  // So does an error.
  await window.__oneApp.open({ kind: "pdf", bytes: new TextEncoder().encode("no pdf"), name: "broken.pdf", path: "/books/broken.pdf" }, undefined, "replace").catch(() => {});
  await until(() => document.querySelector(".error-banner"), "no error for a broken file");
  viewport().focus(); await press("Escape"); await until(() => !document.querySelector(".error-banner"), "Escape did not dismiss the error");
  check(count() === 3, "Escape dismissed the error and took the marks too");
  await cleared("with only the marks");
  // Escape stops a running search: before it has found anything, and after it went to its first match.
  for (const [last, gone] of [[1, false], [2, true]] as const) {
    await open(`stopped-${last}.pdf`, "words.pdf"); await goTo(2);
    let release = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    window.__oneGate = number => gone ? number === 2 ? undefined : gate : gate;
    await search("hell"); await until(() => status() === "Searching…" && !!count() === gone, "the search did not wait");
    await press("Escape"); viewport().focus(); check(status() === "Searching…", `closing the input stopped the search: ${describe()}`);
    await cleared("while searching");
    window.__oneGate = undefined; release(); await sleep(400);
    check(!status() && !count() && page() === 2, `the stopped search went on: ${describe()}`);
    // Stopped at the first match, the next is the second; stopped before any, the first from here.
    await press("n"); await until(() => status() === `${last} / 4 matches` && count() === 3, `n after a stopped search, ${last} expected`);
    await cleared("after a stopped search");
    await press("N", { shiftKey: true }); await until(() => status() === `${last === 1 ? 4 : 1} / 4 matches` && count(), "Shift+N after a stopped search");
    await cleared("at the end");
  }
  evidence.words = "hell 4, shell 2, ell 8 inside words";
  await open("first.pdf");

  // Fast scrolling over pages of different widths, each fitted as it is reached: following the page never throws
  // the view elsewhere. What was at the top edge stays within a page of it (a rescale moves it by less).
  await open("mixed.pdf", "mixed.pdf");
  await press("="); await press("c"); await sleep(400);
  const pages = [...slot().querySelectorAll<HTMLElement>(".page")];
  const edge = () => viewport().getBoundingClientRect().top;
  const above = (element: HTMLElement) => { const rect = element.getBoundingClientRect(); return (edge() - rect.top) / rect.height; };
  let furthest = 0;
  for (const direction of [1, -1]) for (let i = 0; i < 25; i++) {
    viewport().scrollTop += direction * 1.7 * pages[0]!.getBoundingClientRect().height;
    const element = pages.find(candidate => candidate.getBoundingClientRect().bottom > edge())!, before = above(element);
    await new Promise(resolve => requestAnimationFrame(resolve));
    furthest = Math.max(furthest, Math.abs(above(element) - before));
  }
  check(pages.length === 60 && furthest < 1, `fast scrolling threw the view ${furthest} pages away`);
  evidence.fastScrolling = furthest;

  // Going to a page of another width changes the scale: the view still arrives, and Backspace and Shift+Backspace return.
  const top = (number: number) => pages[number - 1]!.getBoundingClientRect().top - edge();
  const arrived = async (number: number, wanted: number, what: string) => {
    await sleep(450);
    check(page() === number && Math.abs(top(number) - wanted) <= 14, `${what}: page ${page()}, page ${number} at ${top(number)}, not ${wanted}`);
  };
  const jumpTo = async (number: number) => { await press("g"); await type(String(number)); await press("Enter"); await arrived(number, 0, `go to ${number}`); };
  await press("Home"); await arrived(1, 0, "Home after scrolling");
  for (const number of [31, 5, 59, 30, 12]) {
    const from = page(), was = top(from);
    await jumpTo(number);
    await press("Backspace"); await arrived(from, was, `Backspace from ${number}`);
    await press("Backspace", { shiftKey: true }); await arrived(number, 0, `Shift+Backspace to ${number}`);
  }
  await press("End"); await sleep(450);
  check(page() >= 59, `End: page ${page()}`);
  await press("Home"); await arrived(1, 0, "Home");

  // After a fast scroll the view comes to rest: it does not flip between two pages, and a jump from there arrives.
  await jumpTo(21);
  for (let i = 0; i < 4; i++) { viewport().scrollTop += 1.6 * viewport().clientHeight; await new Promise(resolve => requestAnimationFrame(resolve)); }
  await sleep(500);
  const rest = viewport().scrollTop, restPage = page();
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => requestAnimationFrame(resolve));
    check(viewport().scrollTop === rest && page() === restPage, `the view flips: ${rest} on page ${restPage}, then ${viewport().scrollTop} on page ${page()}`);
  }
  await jumpTo(27);

  // Zooming by hand keeps the page and what is in the middle of the window; another window size keeps the page and its top.
  await jumpTo(24);
  viewport().scrollTop += .6 * pages[23]!.getBoundingClientRect().height; await sleep(300);
  const middle = () => { const rect = pages[23]!.getBoundingClientRect(); return (edge() + viewport().clientHeight / 2 - rect.top) / rect.height; };
  for (const key of ["+", "+", "-", "-", "-"]) {
    const was = middle(), size = width();
    await press(key); await sleep(300);
    check(width() !== size && page() === 24 && Math.abs(middle() - was) < .01, `${key}: page ${page()}, middle ${was} then ${middle()}, width ${size} then ${width()}`);
  }
  for (const size of [[800, 600], [1200, 750], [1000, 700]]) {
    const was = top(24), before = width();
    bridge({ resize: size, scale: 1 }); await until(() => width() !== before, `resize to ${size}`); await sleep(400);
    check(page() === 24 && Math.abs(top(24) - was) <= 6, `resize to ${size}: page ${page()}, top ${was} then ${top(24)}`);
  }
  evidence.differentWidths = "jumps, history, rest, zoom and resize";
  await press("c"); await open("first.pdf");

  // Home part way down page 1 goes to its top; Backspace returns.
  await goTo(1);
  viewport().scrollTop += 200; await sleep(200);
  const down = viewport().scrollTop;
  await press("Home");
  check(viewport().scrollTop === 0, `Home part way down page 1 left the view at ${viewport().scrollTop}`);
  await press("Backspace"); await until(() => Math.abs(viewport().scrollTop - down) < 2, "Backspace after Home");

  // Page Down, minus, Page Down at once move no further than the same keys one at a time.
  const quick = async (pause: number) => {
    await press("Home"); await sleep(400);
    for (const key of ["PageDown", "-", "PageDown"]) { await press(key); if (pause) await sleep(pause); }
    await sleep(900);
    const at = page() + viewport().scrollTop / 1e6;
    await press("+"); await sleep(300);
    return Math.floor(at);
  };
  const slow = await quick(700), fast = await quick(0);
  check(fast <= slow, `Page Down, minus, Page Down at once reached page ${fast}, slowly ${slow}`);
  evidence.zoomWhilePaging = { slow, fast };

  // The view is saved per book, and a book reopens with it.
  await press("="); await sleep(300);
  await until(() => (window.__oneViews.get("/books/first.pdf") as { zoom?: { mode: string } } | undefined)?.zoom?.mode === "fit-width", "view not saved");
  const left = { layout: layout(), width: width() };
  check(left.layout === "continuous single" && left.width > fitPage, `left as ${JSON.stringify(left)}`);
  await open("second.pdf");
  check(layout() === "paged single" && width() === fitPage, `a book never opened started as ${layout()} ${width()}, not as a first one`);
  check(!window.__oneViews.has("/books/second.pdf"), "opening a book saved a view for it");
  await open("first.pdf");
  await until(() => layout() === left.layout && width() === left.width, `reopened as ${layout()} ${width()}, left as ${JSON.stringify(left)}`);
  // A damaged or unknown view is today's default.
  for (const [index, bad] of ["nonsense", { kind: "epub", flow: "paged" }, { kind: "pdf", zoom: { mode: "manual", basis: "fit-page", factor: -4 }, viewMode: "single", continuous: true }].entries()) {
    window.__oneViews.set(`/books/bad-${index}.pdf`, bad);
    await open(`bad-${index}.pdf`);
    check(layout() === "paged single" && width() === fitPage, `bad view ${index} opened as ${layout()} ${width()}`);
  }
  evidence.view = left;

  // A sleeping tab wakes with its search, on the page it was left at: a restored search does not move it.
  await open("sleeper.pdf");
  await goTo(3); await search("Navigation PDF page");
  await until(() => status() === "3 / 6 matches", "search before sleeping");
  await press("Escape"); viewport().focus();
  await goTo(6);
  await open("beside.pdf", "plain.pdf", "new"); await open("third.pdf", "plain.pdf", "new"); await open("fourth.pdf", "plain.pdf", "new");
  await press("1", { code: "Digit1", ctrlKey: true });
  await until(() => document.title === "sleeper.pdf — Clio" && page() === 6, "the sleeping tab did not wake");
  // It says nothing until n, which goes on from the match it had.
  for (let i = 0; i < 20; i++) { check(page() === 6 && !status(), `the restored search moved the page or spoke: ${describe()}`); await sleep(50); }
  await press("n"); await until(() => status() === "4 / 6 matches" && page() === 4, "the search did not come back");
  // Nor does it when a live tab is shown again within the three seconds.
  await press("2", { code: "Digit2", ctrlKey: true }); await until(() => document.title === "beside.pdf — Clio", "beside.pdf");
  await press("1", { code: "Digit1", ctrlKey: true }); await until(() => document.title === "sleeper.pdf — Clio", "back to sleeper.pdf");
  check(!status(), `an old count was still there: ${describe()}`);
  evidence.restored = "quiet on page 6, then 4 / 6 matches";
}
// Settings another test left under the same port are not this one's.
localStorage.clear();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
const mounted = async () => { for (let i = 0; i < 400 && !window.__oneApp; i++) await sleep(25); };
void mounted().then(run)
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
