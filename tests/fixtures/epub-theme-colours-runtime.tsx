// The colour of the text and of the page under it, together, for every change of theme: the
// real FoliateReader and palette, a book with chapters that set their own colours
// (create-search-books.py, colours.epub), and Rust's side of the session answered here.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { View } from "foliate-js/view.js";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { DOCUMENT_THEMES } from "../../src/reader/appearance";
import "../../src/index.css";

const w = window as unknown as { __TAURI_INTERNALS__: unknown; webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
let lifecycle: ((message: string) => void) | null = null;
const callbacks = new Map<number, (value: unknown) => void>();
let nextCallback = 1;
/** The saved theme a book opens with. */
let opening = "original";
w.__TAURI_INTERNALS__ = {
  transformCallback: (callback: (value: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string, args: Record<string, never>) => {
    if (command === "ready_epub_session") {
      const id = (args.lifecycle as { id?: number } | undefined)?.id; let index = 0;
      lifecycle = message => callbacks.get(id!)?.({ message, index: index++ });
      queueMicrotask(() => lifecycle!("committed")); return;
    }
    if (command === "load_epub_session_position") return { position: null, snapshot: null, view: null, preferences: { version: 1, theme: opening }, chrome: null, hosted: false, name: "colours.epub" };
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};
const view = () => document.querySelector("foliate-view") as unknown as View & { lastLocation: { cfi: string } | null };
const root = () => view().renderer.shadowRoot!;
const clear = (colour: string) => !colour || colour === "transparent" || /^rgba\(.*, 0\)$/.test(colour);
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(", ")})`;
/** The colour under a point of the window, from the reader's own layers up: what is behind the pages, and each chapter's own. */
function ground(x: number, y: number, doc?: Document): string {
  const layers: (Element | null | undefined)[] = doc ? [doc.body, doc.documentElement] : [];
  if (doc) layers.push(doc.defaultView!.frameElement!.parentElement);
  const behind = root().querySelector("#background")!;
  layers.push(...[...behind.children].filter(part => { const box = part.getBoundingClientRect(); return x >= box.left && x < box.right && y >= box.top && y < box.bottom; }), behind);
  for (let at: Element | null = document.querySelector("foliate-view"); at; at = at.parentElement) layers.push(at);
  for (const layer of layers) if (layer) { const colour = layer.ownerDocument.defaultView!.getComputedStyle(layer).backgroundColor; if (!clear(colour)) return colour; }
  return "none";
}
/** Each chapter's own text and page, as the book has them. */
const OWN = [["rgb(0, 0, 0)", "rgb(255, 255, 255)"], ["rgb(255, 255, 255)", "rgb(0, 0, 0)"], ["rgb(60, 30, 0)", "rgb(250, 240, 200)"], ["rgb(240, 230, 220)", "rgb(20, 40, 60)"], ["rgb(0, 0, 0)", "rgb(255, 255, 255)"]];
let checked = 0;
/** Text and page of every chapter on screen, and the window's corners, against the theme. */
function wrong(theme: string): string | null {
  const { foreground, background } = DOCUMENT_THEMES.find(entry => entry.id === theme)!;
  const area = document.querySelector("foliate-view")!.getBoundingClientRect();
  let shown = false;
  for (const { index, doc } of view().renderer.getContents()) {
    const text = doc.querySelector("p"), frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    // A chapter near the page can still be loading, but never on it.
    if (!text && (frame.right <= area.left || frame.left >= area.right || frame.bottom <= area.top || frame.top >= area.bottom)) continue;
    if (!text) return `chapter ${index! + 1} is on screen without its text`;
    const box = text.getBoundingClientRect();
    // Only what is on screen has a page under it.
    const at = frame.left + box.left + 1, down = frame.top + box.top + 1;
    if (at < area.left || at >= area.right || down < area.top || down >= area.bottom) continue;
    shown = true;
    const [colour, page] = foreground && background ? [rgb(foreground), rgb(background)] : OWN[index!]!;
    const seen = [doc.defaultView!.getComputedStyle(text).color, ground(at, down, doc)];
    if (seen[0] !== colour || seen[1] !== page) return `chapter ${index! + 1} is ${seen.join(" on ")}, not ${colour} on ${page}`;
    // The desktop is dark here: a book's own rules for that would turn it white on Original's light page.
    const ornament = doc.querySelector(".ornament");
    if (ornament && theme === "original" && doc.defaultView!.getComputedStyle(ornament).filter !== "none") return `the ornament of chapter ${index! + 1} is inverted`;
    checked++;
  }
  if (!shown) return "no chapter on screen";
  if (background) {
    for (const [x, y] of [[area.left + 1, area.top + 1], [area.right - 2, area.top + 1], [area.left + 1, area.bottom - 2], [area.right - 2, area.bottom - 2]] as const) {
      if (ground(x, y) !== rgb(background)) return `the edge at ${x}, ${y} is ${ground(x, y)}, not ${rgb(background)}`;
    }
  }
  return null;
}
async function press(key: string) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  await sleep(15);
}
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) { check(performance.now() < end, message); await sleep(); }
}
async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(".command-filter")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true })); await sleep(15);
}
const rows = () => [...document.querySelectorAll<HTMLElement>(".command-row")].map(row => row.querySelector(".command-label")!.textContent);
const focused = () => document.querySelector('.command-row[data-focused="true"] .command-label')?.textContent;
/** At once and once settled: a page must not show two themes for a frame either. */
async function shows(theme: string, when: string) {
  // What a book's rules for a dark desktop see changes with the frame, before it is drawn.
  if (view().renderer.getContents().some(({ doc }) => doc.querySelector(".ornament"))) await new Promise(requestAnimationFrame);
  check(!wrong(theme), `${when}, at once: ${wrong(theme)}`);
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  check(!wrong(theme), `${when}: ${wrong(theme)}`);
}
/** The page on the screen from the left edge over the text (the right page can be another chapter): what the browser puts behind a chapter is in no computed style. */
async function drawn(colour: string, when: string) {
  const area = document.querySelector("foliate-view")!.getBoundingClientRect(), target = window as unknown as { __pixels?: string[] };
  const points = [2, 20, area.width / 4, area.width * 0.45].map(x => [area.left + x, area.top + 3]);
  await sleep(100);
  delete target.__pixels; bridge({ pixels: points }); await until(() => target.__pixels, `${when}: no picture`);
  const off = target.__pixels!.findIndex(seen => seen !== colour);
  check(off < 0, `${when}: the page drawn at ${points[off]?.map(Math.round)} is ${target.__pixels![off]}, not ${colour}`);
}
const cases: string[] = [];
const ids = DOCUMENT_THEMES.map(theme => theme.id);

(async () => {
  // In a real window: what is drawn is read from the screen.
  bridge({ nativeHost: true }); await until(() => (window as unknown as { __snapshotDone?: boolean }).__snapshotDone, "no window"); await sleep(200);
  // A chapter keeps something of the theme it was loaded with, so each round is for a book opened light and one opened dark.
  for (const [at, theme] of ["original", "dark"].entries()) {
  lifecycle = null; opening = theme;
  const app = createRoot(document.getElementById("root")!);
  app.render(<StrictMode><FoliateReader sessionId={String(at + 1)} /></StrictMode>);
  await until(() => lifecycle && view()?.lastLocation, "reader not ready"); await sleep(300);
  const reader = () => document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')!;
  reader().focus();
  let kept: string = theme;
  await shows(kept, "opened");
  // The chapter as it was loaded: Original has a light page in a dark Clio too, where the page it was loaded with once stayed behind the text.
  const night = () => document.querySelector<HTMLElement>(".clio-app")!.dataset.nightMode;
  const pick = async (id: string) => { reader().focus(); await press(":"); await type(`theme: ${DOCUMENT_THEMES.find(entry => entry.id === id)!.label}`); await press("Enter"); await press("Escape"); reader().focus(); };
  const light = async (flow: string) => { for (let turn = 0; turn < 2; turn++) {
    for (const id of ["dark", "original", "zathura-dark", "original"]) {
      await pick(id);
      await drawn(id === "original" ? "rgb(255, 255, 255)" : rgb(DOCUMENT_THEMES.find(entry => entry.id === id)!.background!), `${flow}, opened with ${theme}, ${id}, night ${night()}`);
    }
    await press("i"); await drawn("rgb(255, 255, 255)", `${flow}, opened with ${theme}, Original after i, night ${night()}`);
  } };
  await light("paged");
  await pick(theme);

  // "theme" finds the list alone, and a theme's own name still finds the theme.
  await press(":");
  for (const typed of ["th", "the", "them", "theme", "themes"]) { await type(typed); check(rows()[0] === "Theme" && focused() === "Theme" && rows().every(row => row === "Theme" || row === "Toggle theme"), `${typed} lists ${rows()}, on ${focused()}`); }
  await type("zath"); check(rows().join() === "Theme: Zathura Dark", `zath lists ${rows()}`);

  for (const flow of ["paged", "continuous"]) {
    if (flow === "continuous") { reader().focus(); await press("c"); await until(() => view().renderer.getAttribute("flow") === "scrolled", "continuous"); await sleep(400); await view().goTo(0); await sleep(300); await light("continuous"); await pick(kept); }
    // Each chapter is on screen once with every theme; the full round, from every theme to every other, once.
    for (let chapter = 0; chapter < OWN.length; chapter++) {
      await view().goTo(chapter); await until(() => view().renderer.primaryIndex === chapter, `chapter ${chapter + 1}`); await sleep(150);
      await shows(kept, `${flow}, chapter ${chapter + 1} loaded with ${kept}`);
      if (!document.querySelector(".command-palette")) { reader().focus(); await press(":"); }
      const round = chapter === 1 ? ids.flatMap((from, at) => ids.slice(at + 1).flatMap(to => [from, to])) : ids.flatMap(to => ["dark", to, "original"]);
      for (const theme of round) {
        await type(`theme: ${DOCUMENT_THEMES.find(entry => entry.id === theme)!.label}`); await press("Enter");
        await shows(theme, `${flow}, chapter ${chapter + 1}, ${kept} to ${theme}`); kept = theme;
      }
      // The next chapter loads with a dark theme on.
      await type("theme: dark"); await press("Enter"); kept = "dark"; await press("Escape");
    }
    cases.push(`${flow} from ${theme}`);

    // The list shows each theme as the arrows move, and Escape puts the kept one back.
    for (const start of ["dark", "original", "sepia"]) {
      reader().focus(); await press(":"); await type(`theme: ${DOCUMENT_THEMES.find(entry => entry.id === start)!.label}`); await press("Enter"); kept = start;
      await type("theme"); await press("Enter"); await until(() => document.querySelector(".command-crumb"), "the Theme list");
      for (let up = 0; up < ids.length; up++) await press("ArrowUp");
      for (const [at, theme] of ids.entries()) { if (at) await press("ArrowDown"); await shows(theme, `${flow}, ${start} kept, ${theme} shown`); }
      for (let up = 0; up < ids.length; up++) await press("ArrowUp");
      await shows("original", `${flow}, back up to Original from ${start}`);
      await press("Escape"); await shows(start, `${flow}, Escape back to ${start}`); await press("Escape");
    }
    cases.push(`${flow} preview from ${theme}`);

    // Original in both appearances of the app.
    reader().focus(); await press(":"); await type("theme: original"); await press("Enter"); kept = "original"; await press("Escape");
    for (let turn = 0; turn < 2; turn++) { reader().focus(); await press("i"); await shows("original", `${flow}, appearance ${turn}`); }
    cases.push(`${flow} light and dark from ${theme}`);
  }
  app.unmount(); await sleep(100);
  }
  check(checked > 500, `only ${checked} pages were looked at`);
  bridge({ passed: true, cases, checked });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
