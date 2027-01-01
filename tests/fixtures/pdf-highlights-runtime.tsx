// Highlights in a PDF (docs/reader-controls.md): `H`, the list behind `a`, the
// jump to the passage, delete and undo. App, PdfReader and PDF.js are real.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import { HIGHLIGHT_HEX } from "../../src/reader/highlightColors";
import { colorStore } from "./highlight-colors";
import "../../src/index.css";

type Stored = { version: 1; id: string; createdAt: number; excerpt: string; color?: string; anchor: { segments: { page: number; start: number; end: number }[] } };
const w = window as unknown as { __highlightApp: { open: (source: ReaderFileSource) => Promise<void> }; __TAURI_INTERNALS__: unknown;
  webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

// Rust's side: one session a document, records by path, one undo step a session.
const sessions = new Map<string, string>(), store = new Map<string, Stored[]>(), undo = new Map<string, [number, Stored][]>();
/** Holds back the native side's word that this selection may be saved. */
let slow: Promise<void> | null = null;
const colors = colorStore();
const actions: string[] = [];
let next = 0, failing = "";
w.__TAURI_INTERNALS__ = { invoke: async (command: string, args: { sessionId: string; path: string; action: string; draft?: Pick<Stored, "excerpt" | "anchor">; ids?: string[] }) => {
  if (command === "activate_pdf_bookmarks") { const id = `pdf:${++next}`; sessions.set(id, args.path); return id; }
  if (command === "retire_pdf_bookmarks") { sessions.delete(args.sessionId); undo.delete(args.sessionId); return; }
  if (command === "pdf_bookmarks") return { records: [], changed: false, warning: null };
  if (command !== "pdf_highlights") return null;
  const path = sessions.get(args.sessionId);
  if (!path) throw Error("Closed PDF session");
  if (args.action === "authorize") { await slow; return { authorized: true }; }
  if (args.action !== "list") actions.push(args.action);
  if (failing === args.action) throw Error("Storage unavailable");
  let records = store.get(path) ?? [], changed = false;
  const colored = colors.apply(records, args);
  if (colored) { store.set(path, colored.records); return { records: structuredClone(colored.records), changed: true, undid: colored.undid, warning: null }; }
  if (args.action === "add") { records = [...records, { version: 1, id: `h${++next}`, createdAt: next, ...args.draft!, color: colors.pick(args.draft!) }]; changed = true; }
  if (args.action === "delete") {
    const removed = records.flatMap((record, at): [number, Stored][] => args.ids!.includes(record.id) ? [[at, record]] : []);
    if (removed.length) { undo.set(args.sessionId, removed); records = records.filter(record => !args.ids!.includes(record.id)); changed = true; }
  }
  if (args.action === "undo") for (const [at, record] of undo.get(args.sessionId) ?? []) { records = records.toSpliced(at, 0, record); changed = true; }
  if (args.action === "undo") undo.delete(args.sessionId);
  store.set(path, records);
  return { records: structuredClone(records), changed, warning: null };
} };

const saved = () => store.get("/books/lines.pdf") ?? [];
const viewer = () => document.querySelector<HTMLElement>(".document-viewport")!;
const pageElement = (number: number) => document.querySelector<HTMLElement>(`.page[data-page-number="${number}"]`)!;
const page = () => Number(document.querySelector(".status-page")?.textContent?.match(/Page (\d+)/)?.[1] ?? 0);
/** Whether the text is in the chrome's one error colour (--clio-error). */
const errorColoured = (selector: string) => {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = "var(--clio-error)";
  const want = getComputedStyle(probe).color;
  probe.remove();
  return want !== getComputedStyle(document.body).color && getComputedStyle(document.querySelector(selector)!).color === want;
};
const footer = () => [...document.querySelectorAll(".status-bar .status-feedback")].map(item => item.textContent).join("|");
const describe = () => `page=${page()} footer="${footer()}" saved=${JSON.stringify(saved().map(r => [r.id, r.excerpt]))} actions=${actions} palette=${document.querySelector(".command-palette")?.textContent}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) { check(performance.now() < end, `${message}: ${describe()}`); await sleep(25); }
  await sleep(60);
}
const codeOf = (key: string) => /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key;
/** One press; `held` repeats of it follow before the key goes up. */
async function press(key: string, init: KeyboardEventInit = {}, held = 0) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...init }));
  for (let i = 0; i < held; i++) { target.dispatchEvent(new KeyboardEvent("keydown", { key, code: codeOf(key), bubbles: true, cancelable: true, repeat: true, ...init })); await sleep(); }
  target.dispatchEvent(new KeyboardEvent("keyup", { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, bubbles: true, ...init }));
  await sleep();
}
const painted = (id: string) => document.querySelector(`[data-highlight-id="${id}"] > div`);
/** The colour a highlight is drawn in, by name. */
const drawn = (id: string) => {
  const probe = document.createElement("i"), mark = painted(id);
  return mark && Object.entries(HIGHLIGHT_HEX).find(([, hex]) => { probe.style.color = hex; return probe.style.color === getComputedStyle(mark).backgroundColor; })?.[0];
};
const palette = () => document.querySelector(".command-palette");
const bar = () => document.querySelector(".command-feedback")?.textContent ?? "";
const rows = () => [...document.querySelectorAll<HTMLElement>('.command-list [role="option"]')];
/** Bottom rows of a column list come first in the document only while filtering; read them by place. */
const keysOf = () => rows().map(row => row.dataset.key!);
const focused = () => document.querySelector<HTMLElement>('.command-row[data-focused="true"]')?.dataset.key;
async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(".command-filter")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(80);
}
async function go(number: number) {
  viewer().focus();
  await press("g");
  const input = document.querySelector<HTMLInputElement>('.status-input[aria-label="Page number"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(number));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep();
  await press("Enter");
  await until(() => page() === number && lineOf(number, 1), `page ${number}`);
  await sleep(150);
}
const lineOf = (number: number, row: number) => [...pageElement(number)?.querySelectorAll<HTMLElement>(".textLayer span") ?? []].find(span => span.textContent?.startsWith(`Line ${row} of page`));
/** How far below the view's top edge a passage starts, and the height of one line there. */
function placeOf(number: number, row: number, words: string) {
  const node = lineOf(number, row)!.firstChild!, range = document.createRange();
  range.setStart(node, node.textContent!.indexOf(words)); range.setEnd(node, node.textContent!.indexOf(words) + words.length);
  const scale = pageElement(number).getBoundingClientRect().height / (number === 4 ? 612 : 792);
  return { above: range.getBoundingClientRect().top - viewer().getBoundingClientRect().top, line: 11 * 1.25 * scale };
}
/** Selects `words` in line `row` of a page, as a drag over them would. */
function select(number: number, row: number, words: string) {
  const line = [...pageElement(number).querySelectorAll<HTMLElement>(".textLayer span")].find(span => span.textContent?.startsWith(`Line ${row} of page`));
  const node = line?.firstChild, at = node?.textContent?.indexOf(words) ?? -1;
  check(node && at >= 0, `no "${words}" in line ${row} of page ${number}`);
  getSelection()!.setBaseAndExtent(node, at, node, at + words.length);
}

async function run() {
  const bytes = new Uint8Array(await (await fetch("/lines.pdf")).arrayBuffer());
  await until(() => w.__highlightApp, "app missing");
  await w.__highlightApp.open({ kind: "pdf", name: "lines.pdf", path: "/books/lines.pdf", bytes });
  await until(() => pageElement(1)?.querySelector(".textLayer")?.textContent?.includes("Line 30 of page 1") && sessions.size, "PDF not ready");
  viewer().focus();

  // H saves the selection made now, with nothing opened first.
  select(1, 20, "says something");
  await press("H", { shiftKey: true });
  await until(() => saved().length === 1 && footer() === "Highlight saved · yellow", "H saved nothing");
  check(saved()[0]!.excerpt === "says something", "H saved another text");
  await until(() => painted(saved()[0]!.id), "H painted nothing");
  // Selecting it again: the duplicate is not saved. Nothing selected: H says so.
  await press("H", { shiftKey: true });
  await until(() => footer() === "Already highlighted", "a second H");
  getSelection()!.removeAllRanges();
  await press("H", { shiftKey: true });
  await until(() => footer() === "Select text first", "H without a selection");
  check(saved().length === 1 && actions.join() === "add", "H without a selection wrote something");
  // A failed save says so and leaves no draft behind.
  select(1, 5, "Line 5");
  failing = "add";
  await press("H", { shiftKey: true });
  await until(() => footer() === "Could not save highlight", "failed save");
  check(errorColoured(".status-bar .message-text"), "a failed save is not in the error colour");
  // The same from the palette: the palette stays and says it itself, the footer behind it does not.
  await press(":", { code: "Semicolon", shiftKey: true });
  await until(palette, "palette");
  await type("highlight");
  await press("Enter");
  await until(() => bar() === "Could not save highlight" && !footer(), "failed save from the palette");
  failing = "";
  await press("Enter");
  await until(() => !palette() && footer() === "Highlight saved · yellow" && saved().length === 2, "save from the palette");

  // The words are still selected: a number changes their colour, with the mark on the page all along.
  const mark = saved()[0]!.id;
  let gone = false;
  const watch = new MutationObserver(() => { gone ||= !painted(mark); });
  watch.observe(viewer(), { subtree: true, childList: true });
  select(1, 20, "says something"); await sleep(200);
  // A click on the third colour by the words, where `3` does the same below.
  await until(() => document.querySelector(".highlight-panel"), "no colours by the selection");
  document.querySelector('.highlight-panel [data-color="blue"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await until(() => footer() === "Color changed · blue" && drawn(mark) === "blue", "3 on a highlighted passage");
  watch.disconnect();
  check(!gone && saved().length === 2, "the mark blinked, or was doubled");
  await press("3", { code: "Digit3" });
  await until(() => footer() === "Already highlighted", "the same colour again");
  // The palette opens on the key itself, the native side still to answer; what was selected then can be saved once it has.
  {
    let answer!: () => void;
    const yellow = () => rows().some(row => row.textContent!.includes("Highlight yellow"));
    slow = new Promise<void>(resolve => { answer = resolve; });
    viewer().focus(); select(1, 7, "Line 7");
    await press(":", { code: "Semicolon", shiftKey: true });
    check(document.activeElement?.matches(".command-filter"), "the palette waited for the native side");
    await type("highlight yellow");
    check(!yellow(), "a color before the answer");
    slow = null; answer();
    await until(yellow, "no color after the answer");
    await press("Escape");
    if (palette()) await press("Escape");
    await until(() => !palette(), "the palette stayed");
    select(1, 20, "says something");
  }
  // From the palette, only with something selected; and `H` is the last one picked.
  await press(":", { code: "Semicolon", shiftKey: true });
  await until(palette, "palette");
  await type("highlight purp");
  check(rows()[0]?.dataset.key === "highlight_purple" && rows()[0]!.textContent!.endsWith("5"), "no purple in the palette");
  await press("Enter");
  await until(() => !palette() && footer() === "Color changed · purple" && drawn(mark) === "purple", "purple from the palette");
  getSelection()!.removeAllRanges();
  await press("4", { code: "Digit4" });
  await until(() => footer() === "Select text first", "4 without a selection");
  await press(":", { code: "Semicolon", shiftKey: true });
  await until(palette, "palette");
  await type("highlight purp");
  check(!rows().some(row => row.dataset.key?.startsWith("highlight_")), "colours without a selection");
  await press("Escape"); await until(() => !palette(), "Escape");

  // Another page, made before an earlier place on the same page; and one on the turned page.
  for (const [number, row, words] of [[3, 24, "page 3 says"], [3, 12, "something plain"], [4, 15, "something"]] as const) {
    await go(number);
    select(number, row, words);
    await press("H", { shiftKey: true });
    const count = saved().length;
    await until(() => saved().some(record => record.excerpt === words && record.anchor.segments[0]!.page === number), `H on page ${number} (${count})`);
  }
  getSelection()!.removeAllRanges();
  const id = (number: number, text: string) => saved().find(record => record.anchor.segments[0]!.page === number && record.excerpt === text)!.id;

  // The list: document order, page numbers, focus at the place being read.
  await go(3);
  await press("a");
  await until(palette, "a did not open the list");
  check(document.querySelector(".command-crumb")?.textContent === "highlights ›", "crumb");
  check(keysOf().join() === [id(1, "Line 5"), id(1, "says something"), id(3, "something plain"), id(3, "page 3 says"), id(4, "something")].join(), `order: ${keysOf()}`);
  check(rows().map(row => row.querySelector(".command-shortcut")?.textContent).join() === "p. 1,p. 1,p. 3,p. 3,p. 4", "right side");
  check(document.querySelector(".command-keys")?.textContent === "↵ go · ←→ color · del remove · ^z undo", "footer keys");
  check(focused() === id(3, "something plain"), `opening focus ${focused()}`);
  await type("ypni");
  check(!rows().length && document.querySelector(".command-empty")?.textContent === "No match", "letters in order matched");
  await type("SOMETHING");
  check(keysOf()[0] === id(4, "something") && keysOf().length === 3, "filter");
  await type("");
  await press("Backspace");
  await until(() => !palette(), "Backspace on an empty filter");
  check(page() === 3, "leaving the list moved the page");

  // Enter lands on the passage with about two lines above it, zoomed too, in one Back step.
  await press("c");
  for (const [key, steps] of [["=", 1], ["+", 3]] as const) {
    for (let i = 0; i < steps; i++) await press(key, { shiftKey: key === "+", code: "Equal" });
    await sleep(300);
    await go(2);
    viewer().scrollTop += 130;
    await sleep(400);
    const before = viewer().scrollTop;
    for (const [number, row, words] of [[3, 24, "page 3 says"], [1, 20, "says something"], [4, 15, "something"]] as const) {
      await press("a");
      await until(palette, "list");
      while (focused() !== id(number, words)) await press(number < 3 ? "ArrowUp" : "ArrowDown");
      await press("Enter");
      await until(() => !palette(), "Enter did not close the list");
      // Its text layer is hidden while the page is drawn.
      await until(() => lineOf(number, row)?.getBoundingClientRect().height && !document.querySelector(".jump-cover"), "passage not drawn");
      const { above, line } = placeOf(number, row, words);
      check(above > line * 0.8 && above < line * 3.5, `${words} on page ${number} is ${above}px down (line ${line}px, zoom key ${key})`);
      await until(() => painted(id(number, words)), "passage not marked");
      check(document.activeElement === viewer(), "focus is not on the page");
      await press("Backspace");
      await until(() => Math.abs(viewer().scrollTop - before) < 2, `Back from ${before} went to ${viewer().scrollTop}`);
      await until(() => !document.querySelector(".jump-cover"), "jump cover left behind");
    }
  }
  await press("c");
  await go(3);
  // Opened further down the page, it starts at the next one there.
  await press("a"); await until(palette, "list"); await press("ArrowDown"); await press("Enter"); await until(() => !palette(), "jump");
  await press("a"); await until(palette, "list");
  check(focused() === id(3, "page 3 says"), `focus lower on the page: ${focused()}`);

  // ← and → change the focused row's colour, one a press and round the end; Ctrl+Z takes them all back at once.
  const row = id(3, "page 3 says"), swatch = () => document.querySelector<HTMLElement>(`[data-key="${row}"] .command-label`)!.style.getPropertyValue("--swatch");
  check(drawn(row) === "purple", "H did not take the last colour");
  const sheet = keysOf().join(), was = swatch();
  await press("ArrowRight", {}, 3);
  await until(() => bar() === "Color changed · yellow" && drawn(row) === "yellow", "→ in the list");
  check(focused() === row && keysOf().join() === sheet && swatch() !== was, "→ moved the list or left the bar");
  await press("ArrowLeft"); await press("ArrowLeft");
  await until(() => drawn(row) === "red" && document.querySelector(`[data-key="${row}"] .command-state`)?.textContent === "red", "← in the list");
  await press("z", { ctrlKey: true });
  await until(() => bar() === "Color restored" && drawn(row) === "purple" && swatch() === was, "undo of the colour");

  // Delete: a failed one keeps the row and the mark; then row and mark go, held it takes one, and undo brings both back.
  const target = id(3, "page 3 says"), all = keysOf();
  failing = "delete";
  await press("Delete");
  await until(() => bar() === "Could not remove highlight", "failed delete");
  check(errorColoured(".command-feedback .message-text"), "a failed delete is not in the error colour");
  check(keysOf().join() === all.join() && painted(target) && !footer(), "failed delete lost something");
  failing = "";
  await press("Delete", {}, 4);
  await until(() => bar() === "Highlight removed" && !painted(target), "delete");
  check(keysOf().join() === all.filter(key => key !== target).join(), "held Delete removed more than one");
  check(focused() === all[all.indexOf(target) + 1], "focus after delete");
  check(!footer(), "removed was said twice");
  await press("z", { ctrlKey: true });
  await until(() => bar() === "Highlight restored" && painted(target), "undo");
  check(keysOf().join() === all.join(), "undo order");
  await press("z", { ctrlKey: true });
  await until(() => bar() === "Nothing to undo", "second undo");
  // The last row, then an empty list: undo still works.
  while (focused() !== all.at(-1)) await press("ArrowDown");
  await press("Delete");
  await until(() => keysOf().length === all.length - 1 && focused() === all.at(-2), "focus after the last row went");
  while (keysOf().length) { const left = keysOf().length; await press("Delete"); await until(() => keysOf().length === left - 1, "delete all"); }
  check(document.querySelector(".command-empty")?.textContent === "No highlights", "empty text");
  await press("z", { ctrlKey: true });
  await until(() => keysOf().length === 1, "undo in an empty list");
  await press("Escape");
  await until(() => !palette(), "Escape");
  check(!footer(), "the palette's message moved on to the footer");
  await go(1);
  // A saved highlight shows on the tinted page too: stronger there, and multiplied so the ink stays dark.
  for (const [query, opacity, blend] of [["theme: tan", "0.45", "multiply"], ["theme: umber", "0.24", "normal"], ["theme: original", "0.24", "normal"]] as const) {
    viewer().focus();
    await press(":", { code: "Semicolon", shiftKey: true });
    await until(palette, "palette");
    await type(query); await press("Enter"); await press("Escape");
    if (palette()) await press("Escape");
    await until(() => !palette() && document.querySelector("[data-highlight-id]"), `${query}: no mark`);
    await until(() => { const style = getComputedStyle(document.querySelector("[data-highlight-id]")!); return style.opacity === opacity && style.mixBlendMode === blend; }, `${query}: the mark does not fit the page`);
  }
  bridge({ passed: true });
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
run().catch(error => bridge({ passed: false, error: String(error) }));
