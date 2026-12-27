// Jumps into and out of very long chapters, in every shape a book gives its notes
// (create-huge-notes-book.py), in the real FoliateReader with Rust's side of its
// session answered here: only a part is laid out, the note is on the page, its list
// number holds, the footer says it is opening, and Backspace returns to the pixel.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { captureEpubSelection, resolveEpubAnchor } from "../../src/epub/selectionAnchors";
import { sameHighlightAnchor, textDigest } from "../../src/reader/highlightAnchors";
import type { EpubTextAnchor, HighlightRecord } from "../../src/reader/highlightAnchors";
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
let highlights: HighlightRecord[] = [];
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
    if (command === "epub_highlights") return { records: highlights, changed: false, warning: null };
    if (command === "epub_bookmarks") return { records: [], changed: false, warning: null };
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
  let words = "", largest = 0; const paths: number[] = [];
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
    words += part.body.textContent; paths.push(part.querySelectorAll(`svg path:not(${CHUNK})`).length); largest = Math.max(largest, part.body.textContent!.length);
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
  if (cut) {
    // A place in the words of a part's last paragraph, the chapter's too, is in that part.
    const doc = await view().book.sections[index]!.createDocument(), wrong: string[] = []; let asked = 0;
    for (let k = 0; k < count; k++) {
      if (split.isEmpty(k)) continue;
      const own = [...new DOMParser().parseFromString(split.chunk(k), "text/html").querySelectorAll(`[id^="${shape}-"]:not(${CHUNK})`)];
      if (!own.length) continue;
      const { id } = own.at(-1)!, range = doc.createRange();
      range.setStart(wordsOf(doc, id), 2); range.collapse(true); asked += 1;
      const found = split.locate(view().resolveCFI(view().getCFI(index, range)).anchor).chunk;
      if (found !== k) wrong.push(`${id} of part ${k} in ${found}`);
    }
    check(asked > 3 && !wrong.length, `${shape}: ${wrong.length} of ${asked} last paragraphs are looked for in another part: ${wrong.join(", ")}`);
  }
  const drawn = whole.querySelectorAll("svg path").length;
  check(drawn === (shape === "drawing" ? 9000 : 0), `${shape}: the chapter has ${drawn} paths`);
  check(paths.filter(Boolean).every(n => n === drawn), `${shape}: a picture of ${drawn} paths is cut into ${paths.filter(Boolean)}`);
  const all = whole.body.textContent!;
  check(words.replace(/\s+/g, " ") === all.replace(/\s+/g, " "), `${shape}: the parts hold ${words.length} letters of ${all.length}`);
  check(cut ? largest < 3 * all.length / count : largest === all.length, `${shape}: the largest of ${count} parts holds ${largest} letters of ${all.length}`);
}

const SHAPES = [["list", 700, true], ["flat", 1500, true], ["nested", 900, true], ["table", 1000, true], ["single", 1100, false], ["short", 500, false]] as const;
/** Chapters with no notes: bare words where a part begins, and a picture larger than a part. */
const OTHERS = [["lead", 3300, true], ["drawing", 300, true]] as const;

/** The text tree a highlight's digest is of, as saved files have it: changed, every highlight made before is lost. */
const treeText = (doc: Document) => {
  const visit = (node: Node): unknown => node.nodeType === 3 ? ["text", node.nodeValue] : node.nodeType === 1
    ? [(node as Element).namespaceURI, (node as Element).localName, Array.from(node.childNodes, visit)] : null;
  return JSON.stringify(visit(doc.body));
};
/** The words of a note, or of a line: the last text in it that is not blank. */
const wordsOf = (doc: Document, id: string) => {
  const texts = doc.createTreeWalker(doc.getElementById(id)!, NodeFilter.SHOW_TEXT); let last: Text | null = null;
  while (texts.nextNode()) if (texts.currentNode.nodeValue!.trim()) last = texts.currentNode as Text;
  return last!;
};
/** A highlight made over the whole chapter, from one note to another. */
async function wholeAnchor(index: number, from: string, to = from): Promise<EpubTextAnchor> {
  const doc = await view().book.sections[index]!.createDocument(), range = doc.createRange(), end = wordsOf(doc, to);
  range.setStart(wordsOf(doc, from), 4); range.setEnd(end, end.length - 4);
  return { model: "epub-cfi-range-v1", cfiModel: "foliate-html-v1", cfi: view().getCFI(index, range), exact: range.toString(), digest: await textDigest(treeText(doc)) };
}
/** The rendered document with an element of its own for this id. */
const holding = (index: number, id: string) => view().renderer.getContents().find(({ index: i, doc }) => i === index && doc.getElementById(id)?.matches(`:not(${CHUNK})`));

/** Highlights in every shape of chapter: those made over the whole chapter are found and drawn, and a new one is the same. */
async function highlighting(reopen: () => Promise<void>) {
  const places: { say: string; index: number; ids: string[]; anchor: EpubTextAnchor }[] = [];
  for (const [at, [shape, n, cut]] of [...SHAPES, ...OTHERS].entries()) {
    const index = at + 1, id = `${shape}-${n}`;
    // One element for the whole chapter: the note is an empty anchor before its words.
    if (shape === "single") continue;
    const anchor = await wholeAnchor(index, id);
    await view().goTo(anchor.cfi); await until(() => holding(index, id), `${shape}: note ${n}`);
    const { doc } = holding(index, id)!;
    const found = await resolveEpubAnchor(view(), anchor, () => true);
    check(found.status === "resolved", `${shape}: a highlight made over the whole chapter: ${JSON.stringify(found)}`);
    check(found.value.length === 1 && found.value[0]!.startContainer.ownerDocument === doc && found.value[0]!.toString() === anchor.exact, `${shape}: it is found elsewhere: ${found.value.map(String)}`);
    const selection = doc.getSelection()!, range = doc.createRange(), words = wordsOf(doc, id);
    range.setStart(words, 4); range.setEnd(words, words.length - 4); selection.removeAllRanges(); selection.addRange(range);
    const made = await captureEpubSelection(view(), doc, () => true);
    selection.removeAllRanges();
    check(made.status === "resolved", `${shape}: no new highlight: ${JSON.stringify(made)}`);
    check(sameHighlightAnchor(made.value, anchor), `${shape}: a new highlight is not as over the whole chapter: ${made.value.cfi}, not ${anchor.cfi}`);
    // A part whose words are not the chapter's is refused, as a whole chapter is.
    const kept = words.nodeValue!; words.nodeValue = kept.replace("note", "vote").replace("page", "cage");
    const changed = await resolveEpubAnchor(view(), await wholeAnchor(index, id), () => true);
    words.nodeValue = kept;
    check(changed.status === "unavailable", `${shape}: a changed part is taken for the chapter's`);
    places.push({ say: shape, index, ids: [id], anchor });
    if (!cut) continue;
    // Over the end of this part, or the start of the chapter's last: each part has its piece.
    const own = [...doc.querySelectorAll(`[id^="${shape}-"]:not(${CHUNK})`)].map(({ id }) => id), chapter = await view().book.sections[index]!.createDocument();
    const ids = [...chapter.querySelectorAll(`[id^="${shape}-"]`)].map(({ id }) => id), next = ids.indexOf(own.at(-1)!) + 1 || ids.length;
    const [first, second] = next < ids.length ? [ids[next - 1]!, ids[next]!] : [ids[ids.indexOf(own[0]!) - 1]!, own[0]!];
    const across = await wholeAnchor(index, first, second);
    const pieces = await resolveEpubAnchor(view(), across, () => true);
    check(pieces.status === "resolved", `${shape}: a highlight across a cut: ${JSON.stringify(pieces)}`);
    const here = pieces.value.find(piece => piece.startContainer.ownerDocument === doc)?.toString();
    check(here && here.length < across.exact.length && (next < ids.length ? across.exact.startsWith(here) : across.exact.endsWith(here)), `${shape}: this part has "${here?.slice(0, 60)}" of a highlight across the cut`);
    places.push({ say: `${shape}, across a cut`, index, ids: [first, second], anchor: across });
  }
  highlights = places.map(({ anchor }, at) => ({ version: 1, id: `h${at}`, createdAt: at, excerpt: anchor.exact, anchor }));
  await reopen();
  for (const [at, { say, index, ids, anchor }] of places.entries()) {
    const marks = (id: string) => (holding(index, id)?.overlayer as unknown as { element: SVGElement } | undefined)?.element.querySelectorAll(`[data-highlight-id="h${at}"] rect`).length;
    for (const id of ids) {
      const doc = await view().book.sections[index]!.createDocument(), range = doc.createRange();
      range.selectNodeContents(wordsOf(doc, id)); range.collapse(true);
      await view().goTo(view().getCFI(index, range));
      await until(() => marks(id), `${say}: ${id} is not drawn`);
    }
    const all = await resolveEpubAnchor(view(), anchor, () => true);
    check(all.status === "resolved", `${say}: ${JSON.stringify(all)}`);
  }
}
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

  if (new URLSearchParams(location.search).get("book") === "jumps") {
    // In continuous no chapter is missing between those laid out, wherever a jump goes from and to.
    await press("c"); await until(() => flow() === "scrolled", "continuous");
    const { sections } = view().book as unknown as { sections: { linear?: string }[] };
    const loaded = () => view().renderer.getContents().map(({ index }) => index);
    const onScreen = () => view().renderer.getContents().filter(({ doc }) => {
      const box = doc.defaultView!.frameElement!.getBoundingClientRect(), area = scroller().getBoundingClientRect();
      return box.bottom > area.top + 1 && box.top < area.bottom - 1;
    }).map(({ index }) => index);
    const gaps: string[] = []; let jumps = 0;
    const jump = async (to: number) => {
      const before = loaded();
      await view().goTo(to); jumps += 1;
      // What is loaded around the destination comes after it.
      for (let now = "", still = 0; still < 5; await sleep(50)) { const next = String(loaded()); still = next === now ? still + 1 : 0; now = next; }
      const after = loaded();
      check(after.includes(to), `${to} is not laid out after a jump to it: ${after}`);
      const missing = sections.flatMap(({ linear }, i) => linear !== "no" && i > Math.min(...after) && i < Math.max(...after) && !after.includes(i) ? [i] : []);
      if (missing.length) gaps.push(`${before} to ${to}: ${after} without ${missing}`);
    };
    const last = sections.length - 1, ASIDE = 4;
    check(sections[ASIDE]!.linear === "no" && last === 8, "the book is another one");
    await jump(1); await jump(0);
    // The chapters before and after the one out of the reading order are both on the page the jump leaves, and more are loaded beyond them.
    await jump(ASIDE - 1);
    check(String(onScreen()) === String([ASIDE - 1, ASIDE + 1]) && Math.min(...loaded()) < ASIDE - 1 && Math.max(...loaded()) > ASIDE + 1 && !loaded().includes(ASIDE), `the jump to ${ASIDE} does not start between its neighbours: ${onScreen()} of ${loaded()}`);
    await jump(ASIDE);
    for (let from = 0; from <= last; from++) for (let to = from + 1; to <= last; to++) { await jump(from); await jump(to); }
    check(!gaps.length, `${gaps.length} of ${jumps} jumps left a gap: ${gaps.join("; ")}`);
    bridge({ passed: true, cases: ["jumps"] });
    return;
  }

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

  if (new URLSearchParams(location.search).get("book") === "highlights") {
    await highlighting(async () => {
      lifecycle!("retire"); await until(() => kept.snapshot, "the reader retires");
      lifecycle = null; open("2");
      await until(() => lifecycle && view()?.lastLocation && /%$/.test(place()), "reader 2 not ready");
    });
    bridge({ passed: true, cases: ["highlights"] });
    return;
  }

  for (const [at, [shape, , cut]] of [...SHAPES, ...OTHERS].entries()) if (shape !== "short") await parts(shape, at + 1, cut);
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
