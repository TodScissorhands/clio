// Looking a word up in the real readers, the same steps in both formats
// (?pdf: App with a PDF; ?epub: FoliateReader hosted as a tab). Only Rust's side
// is answered here, with the words below and any delay or failure asked for.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import App from "../../src/App";
import { FoliateReader } from "../../src/epub/FoliateReader";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import "../../src/index.css";

const w = window as unknown as {
  __TAURI_INTERNALS__: unknown; __snapshotDone?: boolean;
  __dictionaryApp: { open: (source: ReaderFileSource) => Promise<void> };
  __nativeClickPoint: () => [number, number]; __nativeClicked: () => string;
  webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } };
};
const format = location.search.slice(1) as "pdf" | "epub", epub = format === "epub";
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(`${message}: ${describe()}`); }

// ---------------------------------------------------------------- Rust's side
type Meaning = { definition: string; example?: string; synonyms: string[] };
const word = (word: string, base: boolean, ...parts: [string, Meaning[]][]) => ({ word, base, parts: parts.map(([part, meanings]) => ({ part, meanings })) });
const plain = (definition: string): Meaning => ({ definition, synonyms: [] });
const long = Array.from({ length: 40 }, (_, at) => plain(`meaning ${at + 1} of a word that has a great many of them, each of them told at some length`));
const WORDS: Record<string, unknown[]> = {
  page: [word("leaf", true, ["noun", [{ definition: "one side of a sheet", example: "a clean page", synonyms: ["folio", "side"] }]])],
  target: [word("leaf", true, ["noun", [{ definition: "one side of a sheet", example: "a clean page", synonyms: ["folio", "side"] }]])],
  eye: [word("eye", false, ["noun", long])], navigation: [word("eye", false, ["noun", long])], deep: [word("eye", false, ["noun", long])],
  mark: [word("mark", false, ["noun", [plain("a distinguishing symbol")]])],
  spleen: [word("spleen", false, ["noun", [plain("a feeling of resentful anger"), plain("a large dark-red oval organ on the left side of the body between the stomach and the diaphragm; it makes cells for the blood"), plain("a third one")]], ["verb", [plain("a fourth one")]])],
};
// first: an inflected word; second: a long entry; unknown: none; low: near the page's bottom left.
const NAMES = epub ? { first: "page", second: "eye", unknown: "tool", low: "eye" } : { first: "Target", second: "Navigation", unknown: "line", low: "Deep" };
let delay: (text: string) => number = () => 0, fault: "refused" | "bad" | null = null;
const asked: { command: string; text: string; sessionId?: string }[] = [], others: string[] = [];
const forwarded: { kind: string; own_footer?: boolean; inside?: boolean }[] = [];
let saves = 0;
let lifecycle: ((message: string) => void) | null = null;
const callbacks = new Map<number, (value: unknown) => void>();
let nextCallback = 1;
w.__TAURI_INTERNALS__ = {
  transformCallback: (callback: (value: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string, args: Record<string, never>) => {
    if (command === "look_up_word" || command === "look_up_epub_word") {
      const text = args.text as string;
      asked.push({ command, text, sessionId: args.sessionId });
      const [wait, failing] = [delay(text), fault];
      if (wait) await sleep(wait);
      if (failing === "refused") throw new Error("refused");
      return failing === "bad" ? { words: 1 } : WORDS[text.trim().toLowerCase()] ?? [];
    }
    others.push(JSON.stringify(args ?? null));
    if (command === "ready_epub_session") {
      const id = (args.lifecycle as { id?: number } | undefined)?.id; let index = 0;
      lifecycle = message => callbacks.get(id!)?.({ message, index: index++ });
      queueMicrotask(() => lifecycle!("committed")); return;
    }
    if (command === "load_epub_session_position") return { position: null, snapshot: null, view: null, preferences: null, chrome: null, name: "words.epub" };
    if (command === "forward_epub_tab_event") { forwarded.push(args.event); return; }
    if (command === "save_epub_session_position") { saves++; return; }
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};

// ---------------------------------------------------------------- the reader
const view = () => document.querySelector("foliate-view") as unknown as View;
const viewport = () => document.querySelector<HTMLElement>(".document-viewport")!;
const reading = () => epub ? document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')! : viewport();
const documents = (): Document[] => epub ? view().renderer.getContents().map(({ doc }) => doc) : [document];
/** Where reading is. */
const place = () => epub ? view()?.lastLocation?.cfi : `${document.querySelector(".status-page")?.textContent} ${viewport()?.scrollLeft} ${viewport()?.scrollTop}`;
const panel = () => document.querySelector<HTMLElement>(".text-panel");
/** The panel's lines. */
const lines = () => [...document.querySelectorAll<HTMLElement>(".text-panel-text p")].map(line => line.textContent);
const shows = (which: keyof typeof NAMES) => ({
  first: () => lines()[0] === `leaf  noun · from “${NAMES.first}”`, second: () => lines()[0] === "eye  noun",
  unknown: () => lines().join() === `No entry for “${NAMES.unknown}”`, low: () => lines()[0] === "eye  noun",
})[which]();
const said = () => document.querySelector(".status-bar")?.textContent ?? "";
const chosen = () => documents().map(doc => String(doc.getSelection())).join("");
const input = () => document.querySelector<HTMLInputElement>(".command-filter");
const rows = () => [...document.querySelectorAll<HTMLElement>(".command-palette [role=option]")];
const meanings = () => rows().filter(row => row.querySelector(".command-meaning"));
const describe = () => `at=${place()} selected=${JSON.stringify(chosen().slice(0, 40))} panel=${JSON.stringify(lines().slice(0, 3))} palette=${JSON.stringify(input()?.value)} ${JSON.stringify(rows().map(row => row.textContent).slice(0, 4))} asked=${JSON.stringify(asked.slice(-3))} focus=${document.activeElement?.className} footer=${said()}`;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) { check(performance.now() < end, message); await sleep(10); }
}
async function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  await sleep();
}
function type(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input()!, text);
  input()!.dispatchEvent(new Event("input", { bubbles: true }));
}
const palette = async (text: string) => { await press(":"); await until(input, "the palette did not open"); type(text); await sleep(); };
const leave = async () => { await press("Escape"); await until(() => !input(), "the palette did not close"); await sleep(60); };
/** Each place `text` is whole on screen, the topmost first. */
function found(text: string) {
  const area = reading().getBoundingClientRect(), all: { range: Range; left: number; top: number; bottom: number }[] = [];
  for (const doc of documents()) {
    const frame = doc.defaultView!.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const walker = doc.createTreeWalker(epub ? doc.body : document.querySelector(".pdfViewer")!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!epub && !node.parentElement?.closest(".textLayer")) continue;
      for (const match of node.data.matchAll(new RegExp(`\\b${text}\\b`, "g"))) {
        const range = doc.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + text.length);
        const box = range.getBoundingClientRect(), left = frame.left + box.left, top = frame.top + box.top, bottom = frame.top + box.bottom;
        if (box.width && left >= area.left && frame.left + box.right <= area.right && top >= area.top && bottom <= area.bottom - 24) all.push({ range, left, top, bottom });
      }
    }
  }
  check(all.length, `“${text}” is not on screen`);
  return all.sort((a, b) => a.top - b.top || a.left - b.left);
}
function select(which: keyof typeof NAMES, at = found(NAMES[which])[0]!) {
  unselect();
  at.range.startContainer.ownerDocument!.getSelection()!.setBaseAndExtent(at.range.startContainer, at.range.startOffset, at.range.endContainer, at.range.endOffset);
  return at;
}
const unselect = () => { for (const doc of documents()) doc.getSelection()?.removeAllRanges(); };
/** A page on, and back. */
const turned = async (what: string) => { const from = place(); await press("PageDown"); await until(() => place() !== from, `${what}: no page turn`); await sleep(200); };
const returned = async (to: ReturnType<typeof place>) => { await press("PageUp"); await until(() => place() === to, "no way back"); await sleep(300); };
/** What the runner does with a real pointer and keyboard. */
async function native(payload: object) { w.__snapshotDone = false; bridge(payload); await until(() => w.__snapshotDone, `the runner did not do ${JSON.stringify(payload)}`); }
const cases: string[] = [];

/** The colours by the double-clicked first word (HighlightPanel). It ends as it began. */
async function colours(focused: Element | null, start: ReturnType<typeof place>) {
  const box = () => document.querySelector<HTMLElement>(".highlight-panel");
  const showing = () => box() && getComputedStyle(box()!).visibility === "visible";
  /** `definition`, in the footer. */
  const key = () => document.querySelector<HTMLElement>(".status-bar .status-key");
  const buttons = () => [...box()!.querySelectorAll("[data-color]")];
  const overlaps = () => {
    const panel = box()!.getBoundingClientRect();
    return documents().some(doc => {
      const frame = doc.defaultView!.frameElement?.getBoundingClientRect() ?? { left: 0, top: 0 }, selection = doc.getSelection()!;
      return selection.rangeCount && [...selection.getRangeAt(0).getClientRects()].some(rect => frame.left + rect.left < panel.right && frame.left + rect.right > panel.left && frame.top + rect.top < panel.bottom && frame.top + rect.bottom > panel.top);
    });
  };
  await until(showing, "no colours by the word");
  check(buttons().map(button => button.textContent).join() === "1,2,3,4,5" && key()?.textContent === "definition" && !overlaps(), "the colours of one word");
  check(document.activeElement === focused && place() === start, "the colours moved something");
  // A real click on one: the word stays selected, and the panel has done its job.
  const click = async (on: Element) => {
    const at = on.getBoundingClientRect();
    w.__nativeClickPoint = () => [(at.left + at.width / 2) * devicePixelRatio, (at.top + at.height / 2) * devicePixelRatio];
    w.__nativeClicked = () => box() ? "pending" : "clicked";
    await native({ nativeClickKeys: [], clicks: 1 });
  };
  const sent = others.length;
  await click(buttons()[2]!);
  // This PDF has no session to save in: pdf-highlights-runtime clicks a colour too.
  if (epub) await until(() => others.slice(sent).some(args => args.includes('"add"') && args.includes('"blue"')), "a click on blue saved nothing");
  await sleep(100);
  check(!box() && !key() && chosen().trim() === NAMES.first && document.activeElement === focused, "after a colour");
  // Another selection shows them again, over the text near the footer, and several words have no definition.
  const which = epub ? "low" : "second", low = found(NAMES[which]).at(-1)!; select(which, low); await until(showing, "no colours by another selection"); check(!overlaps(), "over the low word");
  const line = low.range.startContainer; line.ownerDocument!.getSelection()!.selectAllChildren(line.parentElement!);
  await until(() => showing() && !key(), "a definition for a whole line"); check(!overlaps(), "over the line");
  await press("Escape"); check(!box() && chosen(), "Escape");
  // The footer's word does what `d` does.
  select("first"); await until(key, "no definition in the footer");
  // A message keeps the reader's own footer too.
  await until(() => !document.querySelector(".status-message"), "the message stayed"); await sleep(100); forwarded.length = 0;
  await click(key()!); await until(() => shows("first"), "a click on definition"); check(!key(), "the key beside its definition"); await sleep(100);
  // The shell's footer would come under the pointer there, open its tab list and take the keyboard.
  check(!forwarded.some(event => event.own_footer === false || event.kind === "footer_hover" && event.inside), `the shell's footer came under the pointer: ${JSON.stringify(forwarded)}`);
  await press("Escape"); check(!panel(), "Escape with the pointer on the footer"); await press("Escape");
  unselect(); await sleep();
  select("first"); await until(showing, "no colours after Escape");
  await press("d"); await until(() => shows("first"), "d"); check(!box(), "the colours with a definition"); await press("Escape");
  await until(showing, "no colours once the definition closed");
  await press(":"); await until(input, "the palette"); check(!box(), "the colours with the palette"); await leave();
  unselect(); await until(() => !box(), "the colours without a selection");
  select("first"); await until(showing, "the colours again");
  asked.length = 0; others.length = 0;
}

async function scenario() {
  const start = place(), before = saves;
  // A real double-click only selects. A real d shows the meaning, and nothing else changes.
  const at = found(NAMES.first)[0]!, box = at.range.getBoundingClientRect(), frame = at.range.startContainer.ownerDocument!.defaultView!.frameElement?.getBoundingClientRect();
  w.__nativeClickPoint = () => [((frame?.left ?? 0) + box.left + box.width / 2) * devicePixelRatio, ((frame?.top ?? 0) + box.top + box.height / 2) * devicePixelRatio];
  w.__nativeClicked = () => chosen().trim() === NAMES.first ? "clicked" : "pending";
  await native({ nativeClickKeys: [], clicks: 2 });
  await sleep(200);
  check(!panel() && !asked.length, "a double-click alone did something");
  await colours(document.activeElement, start);
  const focused = document.activeElement;
  await native({ nativeClickKeys: ["d"], click: false });
  await until(() => shows("first"), "d on a word");
  check(lines().slice(1).join("|") === "one side of a sheet · folio, side|“a clean page”", "the entry");
  check(!panel()!.querySelector(".word-meaning > span"), "a number for one meaning");
  check(panel()!.dataset.place === "bottom" && panel()!.querySelector(".text-panel-keys")!.textContent === "esc", "the panel");
  check(document.querySelector('.visually-hidden[role="status"][aria-live="polite"]:not(:empty)')?.textContent === `leaf, noun, from “${NAMES.first}”: one side of a sheet`, "what is announced");
  check(chosen().trim() === NAMES.first && place() === start && saves === before && document.activeElement === focused, "d moved something");
  await native({ nativeClickKeys: ["Escape"], click: false });
  await until(() => !panel(), "Escape");
  check(chosen().trim() === NAMES.first && place() === start, "Escape did more than close the panel");
  // d again on the same selection closes it; a held d does nothing; another selection replaces the text.
  reading().focus();
  await press("d"); await until(() => shows("first"), "d");
  await press("D", { code: "KeyD", shiftKey: true }); await press("d", { code: "KeyD", ctrlKey: true }); check(panel(), "Shift+D or Ctrl+D did something");
  await press("d"); check(!panel(), "d twice");
  await press("D", { code: "KeyD" }); await until(() => shows("first"), "d with Caps Lock");
  select("second"); await press("d"); await until(() => shows("second"), "another selection");
  check(panel()!.offsetHeight <= reading().offsetHeight * .4 + 1 && document.querySelector(".text-panel .command-position"), "a long entry's height");
  check(lines().length === 41 && panel()!.querySelector(".word-meaning > span")!.textContent === "1  ", "the numbers");
  select("unknown"); await press("d"); await until(() => shows("unknown"), "an unknown word");
  await press("Escape");
  cases.push("keys");

  // Nothing selected, too much selected, and a dictionary that does not answer.
  unselect(); await press("d"); await until(() => said().includes("Select a word first"), "d with nothing selected");
  check(!panel(), "a panel with nothing selected");
  const calls = asked.length, all = found(NAMES.first)[0]!.range.startContainer.ownerDocument!;
  all.getSelection()!.selectAllChildren(epub ? all.body : document.querySelector(".textLayer")!);
  if (epub) { await press("d"); await until(() => said().includes("Select one word"), "a whole chapter"); }
  else {
    // The page has little text: this much of it is a selection all the same.
    const line = [...document.querySelector(".textLayer")!.querySelectorAll("span")][0]!; line.textContent = "word ".repeat(50);
    line.ownerDocument.getSelection()!.selectAllChildren(line);
    await press("d"); await until(() => said().includes("Select one word"), "a whole page");
    line.textContent = "Navigation PDF page 1";
    // Text outside the pages is not the document's.
    document.getSelection()!.selectAllChildren(document.querySelector(".status-bar")!);
    await press("d"); await until(() => said().includes("Select a word first"), "the footer's text");
  }
  check(asked.length === calls, "too much text was sent");
  for (const how of ["refused", "bad"] as const) {
    fault = how; select("first"); await press("d"); await until(() => said().includes("Dictionary unavailable") && !panel(), how); fault = null;
    await press("d"); await until(() => shows("first") && !said().includes("Dictionary unavailable"), `d after ${how}`);
    await press("d");
  }
  cases.push("messages");

  // Only the newest lookup counts, and a page turn or Escape ends one on its way.
  const states: string[] = [];
  const watch = new MutationObserver(() => { if (panel()) states.push(lines()[0]!); });
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  delay = text => text.trim() === NAMES.first ? 400 : 0;
  select("first"); await press("d"); select("second"); await press("d");
  await until(() => shows("second"), "the second lookup"); await sleep(500);
  check(shows("second") && !states.some(text => text.startsWith("leaf")), "a slow first answer came back");
  await press("Escape");
  states.length = 0;
  // The footer's `definition` goes with the word's page.
  const key = () => document.querySelector(".status-bar .status-key");
  unselect(); await sleep(); select("first"); await until(key, "no definition before a page turn");
  await turned("with a word selected"); check(!key(), "definition for a word on another page"); await returned(start); unselect(); await sleep();
  select("first"); await press("d"); await turned("during a lookup"); await sleep(500);
  check(!states.length, "a panel after a page turn");
  await returned(start);
  select("first"); await press("d"); await press("Escape"); await sleep(500);
  check(!states.length, "a panel after Escape");
  watch.disconnect(); delay = () => 0;
  cases.push("stale");

  // What moves the page or opens closes the panel.
  const shown = async () => { select("first"); await press("d"); await until(() => shows("first"), "the panel"); };
  await shown(); await turned("with a panel"); check(!panel(), "a page turn left the panel"); await returned(start);
  for (const [what, act, undo] of [
    ["a resize", () => { window.dispatchEvent(new Event("resize")); }, () => {}],
    ["a press on the page", () => { found(NAMES.second)[0]!.range.startContainer.parentElement!.dispatchEvent(new (found(NAMES.second)[0]!.range.startContainer.ownerDocument!.defaultView!.PointerEvent)("pointerdown", { bubbles: true })); }, () => {}],
    ["a larger size", () => press("+"), async () => { await press(epub ? "-" : "w"); await until(() => place() === start || epub, "the size"); }],
    ["the palette", () => press(":"), leave],
  ] as const) {
    await shown(); await act(); await until(() => !panel(), `${what} left the panel`); await sleep(300); await undo(); await sleep(300);
  }
  // Other keys do their job and leave it.
  await shown(); await press("i"); await press("i"); check(panel(), "i closed the panel"); await press("Escape");
  if (!epub) {
    // A wheel over the panel is the panel's.
    check(!viewport().contains(document.querySelector(".text-panel-layer")), "the panel is in the scrolling pages");
  }
  cases.push("closing");

  // The command, on what was selected when the palette opened.
  select("first"); await palette("define");
  check(rows()[0]?.textContent?.includes("Look up word") && rows()[0]!.querySelector(".command-shortcut")?.textContent === "d", "define");
  await press("Enter"); await until(() => !input() && shows("first"), "the command");
  await sleep(100); check(document.activeElement === reading() && panel(), "the command's focus"); await press("Escape");
  unselect(); await palette("dictionary"); await press("Enter"); await until(() => !input() && said().includes("Select a word first"), "the command with nothing selected");
  for (const name of ["meaning", "look up"]) { await palette(name); check(rows()[0]?.textContent?.includes("Look up word"), name); await leave(); }
  await press(":"); await until(input, "the root"); check(!rows().some(row => row.textContent!.includes("Look up word")), "Look up word is on the root"); await leave();
  cases.push("command");

  // Meanings among the results.
  const here = place();
  await palette("spleen"); await until(() => meanings().length === 3, "the meanings of spleen");
  check(meanings()[0]!.textContent === "spleennoun a feeling of resentful anger" && meanings()[0]!.dataset.focused === "true", "the first meaning");
  const cut = meanings()[1]!.querySelector<HTMLElement>(".command-meaning")!;
  check(cut.scrollWidth > cut.clientWidth && document.querySelector<HTMLElement>(".command-sheet")!.dataset.kind === "column", "the list's shape");
  check(document.querySelector(".command-bar")!.textContent!.includes("↵ full entry · esc"), "the bar's keys");
  await press("Enter"); await until(() => !input() && lines()[0] === "spleen  noun", "Enter on a meaning");
  check(lines().includes("spleen  verb") && panel()!.dataset.place === "bottom" && place() === here, "the full entry");
  await sleep(100); await press("Escape"); check(!panel() && document.activeElement === reading() && place() === here, "Escape after a meaning");
  await palette("mark"); await until(() => meanings().length === 1, "the meaning of mark");
  check(rows()[0]!.textContent!.startsWith("Marks") && rows()[0]!.dataset.focused === "true" && rows()[rows().length - 1] === meanings()[0], ":mark");
  check(document.querySelector(".command-bar")!.textContent!.includes("↵ run · esc"), "the keys on a command"); await leave();
  for (const text of ["sp", "'spleen", "#spleen", "?spleen", "spleen 2", "red spleen"]) { const count = asked.length; await palette(text); check(asked.length === count && !meanings().length, text); await leave(); }

  // Slow answers: never one for an older text, never a "No match" that is taken back.
  await palette(""); delay = () => 60;
  const wrong: string[] = [], seen = new MutationObserver(() => {
    const typed = input()?.value ?? "", empty = document.querySelector(".command-empty")?.textContent;
    if (meanings().length && typed !== "spleen" || empty === "No match") wrong.push(`${typed}: ${empty ?? rows().map(row => row.textContent)}`);
  });
  seen.observe(document.body, { childList: true, subtree: true, characterData: true });
  for (const text of ["s", "sp", "spl", "sple", "splee", "spleen"]) { type(text); await sleep(30); }
  await until(() => meanings().length === 3, "the meanings after fast typing");
  type("spleena"); await sleep(20); type("spleen"); await until(() => meanings().length === 3, "the meanings again");
  // With more than the palette's wait between letters: the wait of the word before says nothing of the next one.
  for (const next of ["spleena", "spleenb"]) {
    await sleep(160); type(next); await sleep(30); type("spleen"); await until(() => meanings().length === 3, "the meanings after slow typing");
  }
  check(!wrong.length, `while typing: ${wrong}`);
  seen.disconnect(); type("spleenx"); await until(() => document.querySelector(".command-empty")?.textContent === "No match", "No match");
  delay = () => 400; type("spleen"); await sleep(10); type("spleeny"); await sleep(150); check(document.querySelector(".command-empty")?.textContent === "No match", "No match while a slow answer is awaited");
  delay = () => 0; await leave();
  // A row the arrows moved to keeps the highlight as the meanings join before it.
  await palette(""); delay = () => 200; type("mark"); await sleep(20); await press("ArrowUp");
  const held = rows().find(row => row.dataset.focused)?.dataset.key;
  await until(() => meanings().length === 1, "the meaning of mark, late"); check(rows().find(row => row.dataset.focused)?.dataset.key === held, "the highlight moved");
  delay = () => 0; await leave();
  cases.push("palette");

  if (epub) {
    // One panel for notes and meanings: the newer one wins. A note leaves the shell's footer where it is.
    const mark = documents()[0]!.getElementById("m1")!, Pointer = mark.ownerDocument.defaultView!.PointerEvent, Mouse = mark.ownerDocument.defaultView!.MouseEvent;
    const click = () => { mark.dispatchEvent(new Pointer("pointerdown", { bubbles: true, cancelable: true })); mark.dispatchEvent(new Mouse("click", { bubbles: true, cancelable: true })); };
    await sleep(3200); forwarded.length = 0;
    select("first"); await press("d"); await until(() => shows("first"), "a meaning before a note");
    click(); await until(() => lines().join().includes("The first note."), "a note over a meaning"); await sleep(100);
    check(forwarded.findLast(event => event.kind === "location")?.own_footer !== true, "a note took the shell's footer");
    check(document.querySelectorAll(".text-panel").length === 1 && panel()!.querySelector(".text-panel-keys")!.textContent === "f next · F previous · ↵ go to note · esc", "the note's panel");
    select("first"); await press("d"); await until(() => shows("first"), "a meaning over a note");
    await press("Enter"); check(panel() && place() === start, "Enter on a meaning went somewhere"); await press("Escape");
    // f while a meaning is on its way: letters, or with a note open the next note, and no meaning later.
    const letters = () => document.querySelectorAll(".link-hint").length;
    delay = () => 400;
    select("first"); await press("d"); await press("f"); await until(letters, "f after d"); await sleep(600);
    check(letters() && !panel(), "a meaning came over the letters"); await press("Escape"); check(!letters(), "Escape left the letters");
    click(); await until(() => lines().join().includes("The first note."), "a note before d and f");
    select("first"); await press("d"); await press("f"); await until(() => lines().join().includes("The long note begins."), "d, f with a note open"); await sleep(600);
    check(lines().join().includes("The long note begins."), "a meaning replaced the newer note"); await press("Escape");
    delay = () => 0;
    check(asked.every(call => call.command === "look_up_epub_word" && call.sessionId === "1"), "another command was used");
    cases.push("notes");
  } else check(asked.every(call => call.command === "look_up_word"), "another command was used");
  check(!others.some(sent => /spleen|define/.test(sent)) && !JSON.stringify({ ...localStorage }).includes("spleen"), "what was looked up was kept");

  // A word where the panel would be: the panel is at the top left.
  if (!epub) { await turned("to page 2"); await turned("to page 3"); }
  const low = found(NAMES.low).filter(({ left }) => left < 420).pop()!;
  select("low", low); await press("d"); await until(() => shows("low"), "a low word");
  check(panel()!.dataset.place === "top" && panel()!.getBoundingClientRect().top === 0 && panel()!.getBoundingClientRect().bottom < low.top, `top left, the word at ${low.top}`);
  await press("Escape"); cases.push("top-left");

  // From the key to the panel, drawn.
  const times: number[] = [];
  for (let turn = 0; turn < 20; turn++) {
    select("low", low); await sleep(30);
    const began = performance.now();
    reading().dispatchEvent(new KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true }));
    while (!panel()) await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => requestAnimationFrame(resolve));
    times.push(performance.now() - began);
    reading().dispatchEvent(new KeyboardEvent("keyup", { key: "d", code: "KeyD", bubbles: true }));
    await press("Escape");
  }
  times.sort((a, b) => a - b);
  cases.push("speed");
  return { median: Math.round(times[10]!), worst: Math.round(times[19]!) };
}

(async () => {
  if (epub) {
    createRoot(document.getElementById("root")!).render(<StrictMode><FoliateReader sessionId="1" /></StrictMode>);
    await until(() => lifecycle && view()?.lastLocation && /%$/.test(document.querySelector(".status-page")?.textContent ?? ""), "the EPUB did not open");
  } else {
    createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
    const bytes = new Uint8Array(await (await fetch("/navigation.pdf")).arrayBuffer());
    await until(() => w.__dictionaryApp, "the app did not start");
    await w.__dictionaryApp.open({ kind: "pdf", bytes, name: "words.pdf", path: "/books/words.pdf" });
    await until(() => document.querySelector(".textLayer span"), "the PDF did not open");
  }
  await native({ nativeHost: true });
  await sleep(600);
  reading().focus();
  const times = await scenario();
  bridge({ passed: true, cases, times });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
