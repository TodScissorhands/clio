// Native regression for Issue #5: a real X11 click on an in-book link must move the
// reader to its target without blanking it, and no link may navigate a section frame.
// Setup (positioning, layout switch) uses the real reader API; every assertion follows
// xdotool input delivered by run-palette-webkit.py.
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderCommandId } from "../../src/reader/interactions";
import type { View as FoliateView } from "foliate-js/view.js";
import { foliateView } from "./foliate-test-reader";
import { indexClose, indexFilter, paletteRow } from "./index-driver";
import "../../src/index.css";

type NativeBridge = {
  __snapshotDone: boolean;
  __nativeClickPoint: () => [number, number];
  __nativeClicked: () => string;
  webkit: { messageHandlers: { test: { postMessage: (value: string) => void } } };
};
// internal: routed to its target. inert: href stripped by the sanitizer.
// guarded: href kept but not routed by Foliate, so only Clio's fallback guard stops it.
// note: a footnote mark; its note shows in a panel and the page stays, until Enter.
// `hit` names the element to position and click when the link has no box (an <area>).
type Case = { id: string; kind: "internal" | "inert" | "guarded" | "note"; section: number; target?: string; hit?: string; note?: string };
const w = window as unknown as NativeBridge;
const cases: string[] = [];
const errors: string[] = [];
const started = performance.now();
const check: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw new Error(message);
};
const settle = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
async function until(predicate: () => unknown, message: string, timeout = 8_000) {
  const deadline = performance.now() + timeout;
  while (!predicate()) {
    check(performance.now() < deadline && performance.now() - started < 100_000, message);
    await settle();
  }
}
window.addEventListener("error", event => errors.push(event.message));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));

function reader() {
  const view = foliateView();
  check(view, "missing real App Foliate reader");
  return view;
}
// Every section iframe, including Foliate's shadow-DOM views.
function frames() {
  const found: HTMLIFrameElement[] = [];
  const walk = (root: Document | ShadowRoot) => {
    for (const element of root.querySelectorAll("*")) {
      if (element instanceof HTMLIFrameElement) found.push(element);
      if (element.shadowRoot) walk(element.shadowRoot);
    }
  };
  walk(document);
  return found;
}
const liveDocuments = (view: FoliateView) => view.renderer.getContents().map(({ doc }) => doc).filter(Boolean);
const position = (view: FoliateView) => {
  const renderer = view.renderer as FoliateView["renderer"] & { start?: number };
  return `${renderer.primaryIndex}:${renderer.page}:${Math.round(renderer.start ?? 0)}`;
};
// A section frame that left its srcdoc document was navigated by the publication.
const hijackedFrames = () => frames().map(frame => {
  try { return frame.contentDocument?.URL ?? "inaccessible"; } catch { return "inaccessible"; }
}).filter(url => url !== "about:srcdoc" && url !== "about:blank");
function visibleInReader(element: Element) {
  const frame = element.ownerDocument.defaultView?.frameElement?.getBoundingClientRect();
  if (!frame) return false;
  return [...element.getClientRects()].some(rect => {
    const x = frame.left + rect.left + Math.min(rect.width / 2, 8), y = frame.top + rect.top + rect.height / 2;
    return rect.width > 0 && x > 0 && x < innerWidth && y > 0 && y < innerHeight - 48;
  });
}
const visibleText = () => liveDocuments(reader())
  .flatMap(doc => [...doc.querySelectorAll("p, h1")]).filter(visibleInReader).length;
function findElement(id: string) {
  for (const doc of liveDocuments(reader())) {
    const element = doc.getElementById(id);
    if (element) return element;
  }
  return null;
}

let clickSeen = false;
let nextClick: Element | null = null;
w.__nativeClickPoint = () => {
  check(nextClick, "no link selected for the native click");
  const frame = nextClick.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
  for (const rect of nextClick.getClientRects()) {
    const x = frame.left + rect.left + Math.min(rect.width / 2, 12), y = frame.top + rect.top + rect.height / 2;
    if (rect.width > 0 && x > 8 && x < innerWidth - 8 && y > 8 && y < innerHeight - 64) {
      nextClick.ownerDocument.defaultView!.addEventListener("click", () => { clickSeen = true; }, { capture: true, once: true });
      return [x * devicePixelRatio, y * devicePixelRatio];
    }
  }
  throw new Error(`link ${nextClick.id} is not visible`);
};
w.__nativeClicked = () => clickSeen ? "clicked" : "pending";
async function nativeClick(element: Element) {
  nextClick = element;
  clickSeen = false;
  w.__snapshotDone = false;
  bridge({ nativeClickKeys: [], click: true });
  await until(() => w.__snapshotDone, `native click on ${element.id} timed out`, 15_000);
}

async function nativeKeys(...keys: string[]) {
  w.__snapshotDone = false;
  bridge({ nativeClickKeys: keys, click: false });
  await until(() => w.__snapshotDone, `native keys ${keys.join(" ")} timed out`, 15_000);
}

async function ready() {
  await until(() => {
    const view = foliateView();
    return view && liveDocuments(view).length > 0 && view.lastLocation;
  }, "real App EPUB did not become ready", 15_000);
  await Promise.all(liveDocuments(reader()).map(doc => doc.fonts.ready));
  // Poll for a settled reader (same position and section set for several frame pairs).
  let last = "", stable = 0;
  await until(() => {
    const now = `${position(reader())}|${liveDocuments(reader()).length}`;
    stable = now === last ? stable + 1 : 0;
    last = now;
    return stable >= 5;
  }, "reader position did not settle");
}
async function command(id: ReaderCommandId) {
  // Setup only: open the Index from the host and run a layout command.
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')?.dispatchEvent(
    new KeyboardEvent("keydown", { key: ":", code: "Semicolon", shiftKey: true, bubbles: true, cancelable: true }));
  await until(() => document.querySelector(".command-palette"), "Index did not open for setup");
  await indexFilter();
  const filter = document.querySelector<HTMLInputElement>(".command-filter");
  check(filter, "Index filter missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, id);
  filter.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  const row = paletteRow(id);
  check(row, `missing or ambiguous command ${id}`);
  row!.click();
  await settle();
  // View choices apply in place and keep the palette open.
  if (document.querySelector<HTMLInputElement>(".command-filter")?.value === id) await indexClose();
  await until(() => !document.querySelector(".command-palette"), `${id} did not close the Index`);
}

const CASES: Case[] = [
  { id: "link-cross", kind: "internal", section: 1, target: "target2" },
  { id: "link-footnote", kind: "note", section: 0, target: "fn1", note: "1 FOOTNOTE-1 The footnote text." },
  { id: "link-endnote", kind: "note", section: 2, target: "en1", note: "2. ENDNOTE-1 The endnote text." },
  { id: "link-svg", kind: "internal", section: 2, target: "target3" },
  { id: "link-external", kind: "inert", section: 0 },
  { id: "link-badfragment", kind: "internal", section: 1, target: "h2" },
  { id: "link-area", kind: "guarded", section: 0, hit: "map-image" },
];
const routed: string[] = [];
const noteText = () => document.querySelector(".text-panel-text")?.textContent ?? null;
/** The note shows, the page stays; then real f, Escape and Enter, the focus inside the book, and Backspace. */
async function noteCase(mode: string, test: Case, before: string, arrived: () => unknown) {
  const view = reader(), name = `${mode} ${test.id}`;
  const detail = () => JSON.stringify({ before, after: position(view), note: noteText(), routed, focus: document.activeElement?.localName });
  await until(() => noteText() === test.note, `${name}: its note did not show ${detail()}`);
  await ready();
  check(noteText() === test.note && position(view) === before, `${name}: the page moved under the note ${detail()}`);
  // The clicked page has the keyboard: these keys go through its frame.
  check(frames().some(frame => frame.contentDocument?.hasFocus()), `${name}: the focus is not in the book ${detail()}`);
  await nativeKeys("Escape");
  await until(() => noteText() === null, `${name}: Escape left the note ${detail()}`);
  // Letters, the first mark's by its place, then f from note to note.
  await nativeKeys("f");
  await until(() => document.querySelector(".link-hint"), `${name}: f showed no letters ${detail()}`);
  const first = CASES.find(({ kind }) => kind === "note")!, firstMark = findElement(first.id)!;
  const frame = firstMark.ownerDocument.defaultView!.frameElement!.getBoundingClientRect(), box = firstMark.getBoundingClientRect();
  const away = (label: Element) => { const at = label.getBoundingClientRect(); return Math.abs(at.left - frame.left - box.left) + Math.abs(at.bottom - frame.top - box.top); };
  const letter = [...document.querySelectorAll(".link-hint")].sort((a, b) => away(a) - away(b))[0]!.textContent!;
  for (const other of CASES.filter(({ kind }) => kind === "note")) {
    await nativeKeys(other === first ? letter : "f");
    await until(() => noteText() === other.note, `${name}: f did not show the note of ${other.id} ${detail()}`);
    if (other.id === test.id) break;
  }
  check(position(view) === before, `${name}: f moved the page ${detail()}`);
  await nativeKeys("Return");
  await until(() => arrived() && noteText() === null, `${name}: Enter did not go to #${test.target} ${detail()}`);
  await ready();
  await nativeKeys("BackSpace");
  await until(() => view.renderer.primaryIndex === 0 && visibleInReader(findElement(test.id) ?? document.body), `${name}: Backspace did not return to the mark ${detail()}`);
  await ready();
  check(noteText() === null && hijackedFrames().length === 0, `${name}: after Backspace ${detail()}`);
}
const observedViews = new WeakSet<FoliateView>();
async function linkCase(mode: string, test: Case) {
  const view = reader();
  if (!observedViews.has(view)) {
    observedViews.add(view);
    view.addEventListener("link", event => routed.push((event as CustomEvent<{ href: string }>).detail.href));
  }
  await view.goTo(`EPUB/c1.xhtml#${test.hit ?? test.id}`);
  await ready();
  const link = findElement(test.id), hit = findElement(test.hit ?? test.id);
  check(link && hit && visibleInReader(hit), `${mode} ${test.id}: link not visible after setup`);
  if (test.kind === "guarded") check(link.getAttribute("href")?.startsWith("#"), `${mode} ${test.id}: sanitizer did not keep the guarded href`);
  if (test.kind === "inert") check(!link.hasAttribute("href") && !link.hasAttributeNS("http://www.w3.org/1999/xlink", "href"),
    `${mode} ${test.id}: external href reached the publication`);
  const before = position(view);
  routed.length = 0;
  await nativeClick(hit);
  // Wait for the outcome, or for the reader to settle where it is.
  const target = () => test.target ? findElement(test.target) : null;
  const arrived = () => {
    const element = target();
    return view.renderer.primaryIndex === test.section && element && visibleInReader(element) && position(view) !== before;
  };
  if (test.kind === "internal") {
    const deadline = performance.now() + 8_000;
    while (!arrived() && hijackedFrames().length === 0 && performance.now() < deadline) await settle();
  }
  await ready();
  const detail = () => JSON.stringify({ before, after: position(view), routed, hijacked: hijackedFrames(), visibleText: visibleText() });
  check(hijackedFrames().length === 0, `${mode} ${test.id}: the link navigated a section frame ${detail()}`);
  check(visibleText() > 0, `${mode} ${test.id}: reader is blank after the click ${detail()}`);
  if (test.kind === "note") await noteCase(mode, test, before, arrived);
  else if (test.kind === "internal") {
    check(arrived(), `${mode} ${test.id}: the reader did not move to #${test.target} ${detail()}`);
    if (test.id === "link-cross") {
      // A followed link is a jump: real Backspace returns to the link, Shift+Backspace to its target.
      const backAtLink = () => view.renderer.primaryIndex === 0 && visibleInReader(findElement(test.id) ?? document.body);
      await nativeKeys("BackSpace");
      await until(backAtLink, `${mode} ${test.id}: Backspace did not return to the link ${detail()}`);
      await ready();
      await nativeKeys("shift+BackSpace");
      await until(arrived, `${mode} ${test.id}: Shift+Backspace did not return to #${test.target} ${detail()}`);
      await ready();
      cases.push(`${mode}: ${test.id} back/forward`);
    }
  } else {
    check(position(view) === before && routed.length === 0, `${mode} ${test.id}: an unrouted link moved the reader ${detail()}`);
  }
  cases.push(`${mode}: ${test.id}`);
}

async function run() {
  w.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => w.__snapshotDone, "native host window was not mapped", 15_000);
  const root = createRoot(document.getElementById("root")!);
  root.render(<App />);
  await until(() => document.querySelector('input[type="file"]'), "real App did not mount");
  const bytes = new Uint8Array(await (await fetch("/__fixtures/links.epub")).arrayBuffer());
  const transfer = new DataTransfer();
  transfer.items.add(new File([Uint8Array.from(bytes).buffer], "links.epub"));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await ready();
  for (const mode of ["paged", "continuous"] as const) {
    if (mode === "continuous") {
      await command("continuous_layout");
      await until(() => reader().renderer.getAttribute("flow") === "scrolled", "continuous layout not applied");
      await ready();
    }
    for (const test of CASES) await linkCase(mode, test);
  }
  root.unmount();
  await settle();
  check(errors.length === 0, `unexpected runtime errors: ${errors.join("; ")}`);
  return { passed: true, cases, elapsedMs: Math.round(performance.now() - started) };
}
run().then(bridge, error => bridge({ passed: false, error: `${String(error)}\n${error?.stack ?? ""}`, cases, errors }));
