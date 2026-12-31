// Highlights in an EPUB (docs/reader-controls.md): `H`, the list behind `a`,
// the jump to the passage, delete and undo. FoliateReader and Foliate are real.
import { createRoot } from "react-dom/client";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { prepareFoliateSession } from "../../src/epub/foliateSession";
import { HIGHLIGHT_HEX } from "../../src/reader/highlightColors";
import { colorStore } from "./highlight-colors";
import "../../src/index.css";

type Stored = { version: number; id: string; createdAt: number; excerpt: string; color?: string; anchor: { cfi: string; [key: string]: unknown } };
const w = window as unknown as { __TAURI_INTERNALS__: unknown; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 60) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

let records: Stored[] = [], undo: [number, Stored][] = [], next = 0, failing = "", saves = 0;
/** Holds back the native side's word that this selection may be saved. */
let slow: Promise<void> | null = null;
const colors = colorStore();
const callbacks = new Map<number, (value: unknown) => void>();
w.__TAURI_INTERNALS__ = {
  transformCallback: (callback: (value: unknown) => void) => { callbacks.set(++next, callback); return next; },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string, args: { action: string; draft: Stored; ids?: string[]; lifecycle?: { id: number } }) => {
    if (command === "ready_epub_session") { const id = args.lifecycle?.id; if (id) queueMicrotask(() => callbacks.get(id)?.({ message: "committed", index: 0 })); return; }
    if (command === "load_epub_session_position") return { position: null, snapshot: null };
    if (command === "epub_bookmarks") return { records: [], changed: false, warning: null };
    if (command !== "epub_highlights") return;
    if (args.action === "authorize") { await slow; return { authorized: true }; }
    if (failing === args.action) throw Error("Storage unavailable");
    let changed = false;
    const colored = colors.apply(records, args);
    if (colored) { records = colored.records; return { records: structuredClone(records), changed: true, undid: colored.undid, warning: null }; }
    if (args.action === "add") { saves++; records = [...records, { ...args.draft, color: colors.pick(args.draft), version: 1, id: `h${++next}`, createdAt: next }]; changed = true; }
    if (args.action === "delete") {
      const removed = records.flatMap((record, at): [number, Stored][] => args.ids!.includes(record.id) ? [[at, record]] : []);
      if (removed.length) { undo = removed; records = records.filter(record => !args.ids!.includes(record.id)); changed = true; }
    }
    if (args.action === "undo") { for (const [at, record] of undo) { records = records.toSpliced(at, 0, record); changed = true; } undo = []; }
    return { records: structuredClone(records), changed, warning: null };
  },
};

const palette = () => document.querySelector(".command-palette");
const bar = () => document.querySelector(".command-feedback")?.textContent ?? "";
/** Whether the text is in the chrome's one error colour (--clio-error). */
const errorColoured = (selector: string) => {
  const probe = document.body.appendChild(document.createElement("i"));
  probe.style.color = "var(--clio-error)";
  const want = getComputedStyle(probe).color;
  probe.remove();
  return want !== getComputedStyle(document.body).color && getComputedStyle(document.querySelector(selector)!).color === want;
};
const footer = () => [...document.querySelectorAll(".status-bar .status-feedback")].map(item => item.textContent).join("|");
const rows = () => [...document.querySelectorAll<HTMLElement>('.command-list [role="option"]')];
const keysOf = () => rows().map(row => row.dataset.key!);
const focused = () => document.querySelector<HTMLElement>('.command-row[data-focused="true"]')?.dataset.key;
const rights = () => rows().map(row => row.querySelector(".command-shortcut")?.textContent ?? "").join();
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) {
    check(performance.now() < end, `${message}: bar="${bar()}" footer="${footer()}" records=${records.map(r => r.excerpt)} rows=${rows().map(r => r.textContent)}`);
    await sleep(25);
  }
  await sleep();
}
const codeOf = (key: string) => /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key;
/** One press; `held` repeats of it follow before the key goes up. */
async function press(key: string, init: KeyboardEventInit = {}, held = 0) {
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...init }));
  for (let i = 0; i < held; i++) { target.dispatchEvent(new KeyboardEvent("keydown", { key, code: codeOf(key), bubbles: true, cancelable: true, repeat: true, ...init })); await sleep(); }
  target.dispatchEvent(new KeyboardEvent("keyup", { key, code, bubbles: true, ...init }));
  await sleep();
}
async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(".command-filter")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(80);
}

(async () => {
  const bytes = await (await fetch("/book.epub")).arrayBuffer();
  const prepared = await prepareFoliateSession(new File([bytes], "book.epub"));
  const view = prepared.view;
  createRoot(document.getElementById("root")!).render(<FoliateReader prepared={prepared} sessionId="1" />);
  await until(() => document.querySelector(".status-commands") && view.lastLocation, "EPUB not ready");
  const content = (index: number) => view.renderer.getContents().find(item => item.index === index);
  const painted = (index: number) => content(index)?.overlayer?.element.querySelectorAll("rect, path").length ?? 0;
  /** The colour a highlight is drawn in, by name. */
  const drawn = (id: string) => {
    const mark = view.renderer.getContents().map(item => item.overlayer?.element.querySelector(`[data-highlight-id="${id}"]`)).find(Boolean);
    return mark && Object.entries(HIGHLIGHT_HEX).find(([, hex]) => mark.outerHTML.includes(hex))?.[0];
  };
  const focusPage = () => document.querySelector<HTMLElement>(".foliate-publication")!.focus();
  const select = (index: number, paragraph: number, words: string) => {
    const doc = content(index)!.doc, node = [...doc.querySelectorAll("p")].find(p => p.textContent!.startsWith(`Paragraph ${paragraph} `))!.firstChild!;
    const at = node.textContent!.indexOf(words);
    doc.getSelection()!.setBaseAndExtent(node, at, node, at + words.length);
  };
  const deselect = () => { for (const { doc } of view.renderer.getContents()) doc.getSelection()?.removeAllRanges(); };
  /** Where a passage is in the reader, against the reader's own box. */
  const visible = (index: number, paragraph: number, words: string) => {
    const item = content(index);
    const node = item && [...item.doc.querySelectorAll("p")].find(p => p.textContent!.startsWith(`Paragraph ${paragraph} `))?.firstChild;
    if (!node) return false;
    const range = item.doc.createRange(), at = node.textContent!.indexOf(words);
    range.setStart(node, at); range.setEnd(node, at + words.length);
    const frame = (item.doc.defaultView!.frameElement as HTMLElement).getBoundingClientRect(), rect = range.getBoundingClientRect(), box = view.getBoundingClientRect();
    return frame.left + rect.left >= box.left - 1 && frame.left + rect.left < box.right && frame.top + rect.top >= box.top - 1 && frame.top + rect.top < box.bottom;
  };
  focusPage();

  // H: nothing selected, then a selection saves and paints; the footer says so each time.
  await press("H", { shiftKey: true });
  await until(() => footer() === "Select text first", "H without a selection");
  await view.goTo(2); await sleep(200);
  select(2, 5, "reliable publication");
  await press("H", { shiftKey: true });
  await until(() => records.length === 1 && footer() === "Highlight saved · yellow", "H saved nothing");
  await until(() => painted(2), "H painted nothing");
  check(records[0]!.excerpt === "reliable publication", "H saved another text");
  // The words are still selected: a number changes their colour, with the mark on the page all along.
  let gone = false;
  const watch = new MutationObserver(() => { gone ||= !painted(2); });
  watch.observe(content(2)!.overlayer!.element, { subtree: true, childList: true });
  await press("3", { code: "Digit3" });
  await until(() => footer() === "Color changed · blue" && drawn(records[0]!.id) === "blue", "3 on a highlighted passage");
  watch.disconnect();
  check(!gone && records.length === 1, "the mark blinked, or was doubled");
  // Held, it acts once: a repeat with another selection saves nothing.
  const held = document.activeElement!, down = (repeat: boolean) => held.dispatchEvent(new KeyboardEvent("keydown", { key: "H", code: "KeyH", shiftKey: true, bubbles: true, cancelable: true, repeat }));
  down(false); await sleep(150);
  select(2, 6, "acquisition"); down(true); await sleep(150);
  held.dispatchEvent(new KeyboardEvent("keyup", { key: "H", code: "KeyH", shiftKey: true, bubbles: true }));
  check(saves === 1, "a held H saved");
  // A failed save says so, and the selection is still there to try again.
  select(2, 2, "acquisition fixture");
  failing = "add";
  await press("H", { shiftKey: true });
  await until(() => footer() === "Could not save highlight", "failed save");
  check(errorColoured(".status-bar .message-text"), "a failed save is not in the error colour");
  failing = "";
  await press("H", { shiftKey: true });
  await until(() => records.length === 2, "retry");
  await view.goTo(0); await sleep(200);
  select(0, 3, "real acquisition");
  await press("H", { shiftKey: true });
  await until(() => records.length === 3, "H in chapter 1");
  const [late, middle, first] = records as [Stored, Stored, Stored];
  deselect(); focusPage();

  // The list: the book's order, the percents as they come, focus on the next one from here.
  await view.goTo(1); await sleep(200);
  focusPage();
  const place = view.lastLocation!.cfi;
  await press("a");
  await until(palette, "a did not open the list");
  check(document.querySelector(".command-crumb")?.textContent === "highlights ›", "crumb");
  check(document.querySelector(".command-keys")?.textContent === "↵ go · ←→ color · del remove · ^z undo", "footer keys");
  const order = [first.id, middle.id, late.id];
  check(keysOf().join() === order.join(), `order ${rows().map(row => row.textContent)}`);
  check(focused() === middle.id, "opening focus");
  const width = document.querySelector(".command-sheet")!.getBoundingClientRect().width;
  await until(() => rows().every(row => /\d%$/.test(row.textContent!)), "percents");
  const numbers = rights().split(",").map(parseFloat);
  check(numbers[0]! < numbers[1]! && numbers[1]! <= numbers[2]! && numbers[2]! <= 100, `percents ${numbers}`);
  check(document.querySelector(".command-sheet")!.getBoundingClientRect().width === width, "the column changed width");
  await type("rlbl");
  check(!rows().length, "letters in order matched");
  await type("");
  await press("Escape");
  await until(() => !palette(), "Escape");
  check(view.lastLocation!.cfi === place, "leaving the list moved the page");

  // Enter lands on the passage, paged and continuous; Backspace returns exactly.
  for (const continuous of [false, true]) {
    if (continuous) { await press("c"); await sleep(300); await view.goTo(1); await sleep(300); focusPage(); }
    for (const [record, index, paragraph, words] of [[late, 2, 5, "reliable publication"], [first, 0, 3, "real acquisition"]] as const) {
      const before = view.lastLocation!.cfi;
      await press("a"); await until(palette, "list");
      while (focused() !== record.id) await press(record === first ? "ArrowUp" : "ArrowDown");
      await press("Enter");
      await until(() => !palette(), "Enter did not close the list");
      await until(() => visible(index, paragraph, words), `passage not on screen (continuous ${continuous})`);
      await until(() => painted(index), "passage not marked");
      await press("Backspace");
      await until(() => view.lastLocation!.cfi === before, `Back went to ${view.lastLocation!.cfi}, not ${before}`);
    }
  }
  await press("c"); await sleep(300);

  // A place that is not in the book: the list stays and says so, and the reader has not moved.
  await view.goTo(2); await sleep(200); focusPage();
  const goTo = view.goTo;
  view.goTo = async () => undefined;
  const here = view.lastLocation!.cfi;
  await press("a"); await until(palette, "list");
  await press("Enter");
  await until(() => bar() === "Highlight not found" && palette() && !footer(), "failed jump");
  check(view.lastLocation!.cfi === here, "a failed jump moved");
  view.goTo = goTo;

  // ← and → change the focused row's colour, one a press and round the end; Ctrl+Z takes them back at once.
  while (focused() !== late.id) await press("ArrowDown");
  await press("ArrowLeft", {}, 3); await press("ArrowLeft"); await press("ArrowLeft");
  await until(() => bar() === "Color changed · purple" && drawn(late.id) === "purple", "← in the list");
  check(focused() === late.id && keysOf().join() === order.join(), "← moved the list");
  await press("ArrowRight");
  await until(() => drawn(late.id) === "yellow", "→ in the list");
  await press("z", { ctrlKey: true });
  await until(() => bar() === "Color restored" && drawn(late.id) === "blue", "undo of the colour");
  check(records.find(record => record.id === middle.id)!.color === "blue", "H did not take the last colour");

  // Delete and undo, row and mark together; a failed delete keeps both.
  while (focused() !== middle.id) await press("ArrowUp");
  const marks = painted(2);
  check(marks >= 2, "marks missing");
  failing = "delete";
  await press("Delete");
  await until(() => bar() === "Could not remove highlight", "failed delete");
  check(errorColoured(".command-feedback .message-text"), "a failed delete is not in the error colour");
  check(keysOf().join() === order.join() && painted(2) === marks, "failed delete lost something");
  failing = "";
  await press("Delete", {}, 4);
  await until(() => bar() === "Highlight removed" && painted(2) < marks, "delete");
  check(keysOf().join() === [first.id, late.id].join() && focused() === late.id, "held Delete, or focus after it");
  check(!footer(), "removed was said twice");
  await press("z", { ctrlKey: true });
  await until(() => bar() === "Highlight restored" && painted(2) === marks, "undo");
  check(keysOf().join() === order.join(), "undo order");
  await press("z", { ctrlKey: true });
  await until(() => bar() === "Nothing to undo", "second undo");
  await press("Escape");
  await until(() => !palette() && !footer(), "Escape");
  // A saved highlight shows on the tinted page too: stronger there, and multiplied so the ink stays dark.
  for (const [query, opacity, blend] of [["theme: tan", "0.45", "multiply"], ["theme: umber", "0.24", "normal"], ["theme: original", "0.24", "normal"]] as const) {
    focusPage();
    await press(":", { code: "Semicolon", shiftKey: true });
    await until(palette, "palette");
    await type(query); await press("Enter"); await press("Escape");
    if (palette()) await press("Escape");
    await until(() => !palette() && content(2)?.overlayer?.element.querySelector("[data-highlight-id]"), `${query}: no mark`);
    await until(() => { const style = getComputedStyle(content(2)?.overlayer?.element.querySelector("[data-highlight-id]")!); return style.opacity === opacity && style.mixBlendMode === blend; }, `${query}: the mark does not fit the page`);
  }
  // The palette opens on the key itself, the native side still to answer; what was selected then can be saved once it has.
  {
    let answer!: () => void;
    const yellow = () => rows().some(row => row.textContent!.includes("Highlight yellow"));
    slow = new Promise<void>(resolve => { answer = resolve; });
    await view.goTo(2); await sleep(200); focusPage(); select(2, 7, "Paragraph 7");
    await press(":", { code: "Semicolon", shiftKey: true });
    check(document.activeElement?.matches(".command-filter"), "the palette waited for the native side");
    await type("highlight yellow");
    check(!yellow(), "a color before the answer");
    slow = null; answer();
    await until(yellow, "no color after the answer");
    await press("Escape");
    if (palette()) await press("Escape");
    await until(() => !palette(), "the palette stayed");
  }
  bridge({ passed: true });
})().catch(error => bridge({ passed: false, error: String(error) }));
