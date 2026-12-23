// Native regression: a real X11 click on publication text, then real key presses,
// must reach the shared reader router through the focused Foliate section Document.
// Synthetic events are used only for setup (layout switching); every assertion
// follows xdotool input delivered by run-palette-webkit.py.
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
type PublicationKey = { key: string; trusted: boolean; clicked: boolean; prevented: boolean };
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
  await settle();
}
window.addEventListener("error", event => errors.push(event.message));
window.addEventListener("unhandledrejection", event => errors.push(String(event.reason)));
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));

function reader() {
  const view = foliateView();
  check(view, "missing real App Foliate reader");
  return view;
}
const liveDocuments = (view: FoliateView) => view.renderer.getContents().map(({ doc }) => doc).filter(Boolean);
const position = (view: FoliateView) => {
  const renderer = view.renderer as FoliateView["renderer"] & { start?: number };
  return `${renderer.primaryIndex}:${renderer.page}:${Math.round(renderer.start ?? 0)}`;
};
const paletteOpen = () => !!document.querySelector(".command-palette");

// Test-owned observation of the clicked publication Document (not production code).
let clickTarget: Document | null = null;
let clickSeen = false;
let clicked: { focusedPublication: boolean; sameDocument: boolean; collapsed: boolean } | null = null;
let publicationKeys: PublicationKey[] = [];
let hostKeys: string[] = [];
window.addEventListener("keydown", event => hostKeys.push(event.key), true);
const observed = new WeakSet<Document>();
function observe(doc: Document) {
  if (observed.has(doc) || !doc.defaultView) return;
  observed.add(doc);
  doc.defaultView.addEventListener("keydown", event => {
    // The router's capture listener runs first: a routed key is already default-prevented here.
    publicationKeys.push({ key: event.key, trusted: event.isTrusted, clicked: doc === clickTarget, prevented: event.defaultPrevented });
  }, true);
}
w.__nativeClickPoint = () => {
  const view = reader();
  for (const doc of liveDocuments(view)) {
    const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
    if (!frame) continue;
    for (const paragraph of doc.querySelectorAll("p")) {
      const text = paragraph.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE || (text as Text).length < 16) continue;
      const range = doc.createRange();
      range.setStart(text, 2);
      range.setEnd(text, 14);
      for (const rect of range.getClientRects()) {
        const x = frame.left + rect.left + rect.width / 2;
        const y = frame.top + rect.top + rect.height / 2;
        if (x > 24 && x < innerWidth - 24 && y > 24 && y < innerHeight - 64) {
          clickTarget = doc;
          observe(doc);
          doc.defaultView!.addEventListener("click", () => { clickSeen = true; }, { capture: true, once: true });
          return [x * devicePixelRatio, y * devicePixelRatio];
        }
      }
    }
  }
  throw new Error("no visible publication paragraph to click");
};
w.__nativeClicked = () => {
  if (!clickSeen) return "pending";
  const focused = liveDocuments(reader()).find(doc => doc.hasFocus()) ?? null;
  clicked = {
    focusedPublication: !!focused,
    sameDocument: focused === clickTarget,
    collapsed: focused?.getSelection()?.isCollapsed ?? false,
  };
  for (const doc of liveDocuments(reader())) observe(doc);
  return "observed";
};
async function native(keys: string[], click = true) {
  clicked = null;
  clickSeen = false;
  publicationKeys = [];
  hostKeys = [];
  w.__snapshotDone = false;
  bridge({ nativeClickKeys: keys, click });
  await until(() => w.__snapshotDone, `native input ${keys.join(" ")} timed out`, 15_000);
}
async function assertContentFocused(label: string, key: string) {
  check(clicked?.focusedPublication && clicked.sameDocument,
    `${label}: native click did not focus the clicked publication Document ${JSON.stringify(clicked)}`);
  check(clicked.collapsed, `${label}: plain click unexpectedly created a selection`);
  // The router's capture listener was registered at section load, before this observer.
  // A key whose command synchronously retires the clicked section (e.g. `]`) detaches
  // the frame mid-dispatch, so later listeners there never run. Then require that the
  // host saw no such key; the caller's outcome check proves the router handled it.
  const seenInClicked = () => publicationKeys.some(entry => entry.key === key && entry.trusted && entry.clicked);
  const retiredByKey = () => !clickTarget?.defaultView?.frameElement?.isConnected && !hostKeys.includes(key);
  // Native delivery is asynchronous: poll until the key lands somewhere, then judge where.
  const deadline = performance.now() + 8_000;
  while (!seenInClicked() && !retiredByKey() && !hostKeys.includes(key) && performance.now() < deadline) await settle();
  check(!hostKeys.includes(key) && (seenInClicked() || retiredByKey()),
    `${label}: native ${key} was not delivered inside the clicked publication ${JSON.stringify({ publicationKeys, hostKeys,
      clickedFrameConnected: !!clickTarget?.defaultView?.frameElement?.isConnected, position: position(reader()) })}`);
}

async function openFile(bytes: Uint8Array) {
  const transfer = new DataTransfer();
  transfer.items.add(new File([Uint8Array.from(bytes).buffer], "content-keyboard.epub"));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  check(input, "real App did not mount its file input");
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}
async function ready() {
  await until(() => {
    const view = foliateView();
    return view && liveDocuments(view).length > 0 && view.lastLocation;
  }, "real App EPUB did not become ready", 15_000);
  await Promise.all(liveDocuments(reader()).map(doc => doc.fonts.ready));
  // Poll for a settled reader (same position and section set for three frame pairs).
  let last = "", stable = 0;
  await until(() => {
    const now = `${position(reader())}|${liveDocuments(reader()).length}`;
    stable = now === last ? stable + 1 : 0;
    last = now;
    return stable >= 3;
  }, "reader position did not settle");
}
async function command(id: ReaderCommandId) {
  // Setup only: open the Index from the host and run a layout command.
  document.querySelector<HTMLElement>('[aria-label="EPUB reading area"]')?.dispatchEvent(
    new KeyboardEvent("keydown", { key: ":", code: "Semicolon", shiftKey: true, bubbles: true, cancelable: true }));
  await until(paletteOpen, "Index did not open for setup");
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
  await until(() => !paletteOpen(), `${id} did not close the Index`);
}
async function closeIndexNatively(label: string) {
  await native(["Escape"], false);
  await until(() => !paletteOpen(), `${label}: native Escape did not close the Index`);
}

async function modeCases(mode: "paged" | "continuous") {
  if (mode === "continuous") {
    await command("continuous_layout");
    await until(() => reader().renderer.getAttribute("flow") === "scrolled", "continuous layout not applied");
    await ready();
  }
  // 1. Click text, then ':' opens the Index through the router.
  await native(["colon"]);
  await assertContentFocused(`${mode} colon`, ":");
  await until(paletteOpen, `${mode}: native ':' after a text click did not open the Index`);
  await closeIndexNatively(`${mode} colon`);
  cases.push(`${mode}: click text, ':' opens the Index`);

  // 2–3. Click text, then a navigation key moves the reader.
  for (const [key, label] of [["Next", "PageDown"], ["j", "j"]] as const) {
    await ready();
    const before = position(reader());
    await native([key]);
    await assertContentFocused(`${mode} ${label}`, label);
    await until(() => position(reader()) !== before, `${mode}: native ${label} after a text click did not move the reader (${before})`);
    cases.push(`${mode}: click text, ${label} moves the reader`);
  }

  // Quick page presses while the page still moves all count, each a full screen.
  if (mode === "continuous") {
    await ready();
    const view = reader() as unknown as { next: (distance?: number) => Promise<unknown> };
    const next = view.next;
    let started = 0, running = 0, overlapped = false;
    view.next = async distance => {
      started++; overlapped ||= running > 0; running++;
      try { return await next.call(view, distance); } finally { running--; }
    };
    const before = position(reader());
    for (let i = 0; i < 3; i++) {
      const target = document.activeElement ?? document.body;
      target.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", code: "PageDown", bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent("keyup", { key: "PageDown", code: "PageDown", bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    await until(() => started === 3 && running === 0, "continuous: three quick PageDowns did not move three screens");
    view.next = next;
    check(!overlapped && position(reader()) !== before, "continuous: quick PageDowns overlapped or did not move");
    cases.push("continuous: three quick PageDowns move three screens");
  }

  // 4. Click text, ']' changes chapter and '[' comes back; ':' still works afterwards without a new click.
  await ready();
  const section = reader().renderer.primaryIndex;
  await native(["bracketright"]);
  await assertContentFocused(`${mode} ]`, "]");
  await until(() => reader().renderer.primaryIndex !== section, `${mode}: native ] after a text click did not change chapter`);
  await ready();
  await native(["colon"], false);
  await until(paletteOpen, `${mode}: native ':' after a chapter change did not open the Index`);
  await closeIndexNatively(`${mode} after ]`);
  await ready();
  const later = reader().renderer.primaryIndex;
  await native(["bracketleft"]);
  await assertContentFocused(`${mode} [`, "[");
  await until(() => reader().renderer.primaryIndex !== later, `${mode}: native [ after a text click did not go back a chapter`);
  cases.push(`${mode}: click text, ] and [ change chapter and ':' still works`);

  // 5. Click text, 'n' is the next search match: routed (default-prevented), and with
  // no search active it changes nothing and throws nothing.
  await ready();
  const still = position(reader());
  const errorCount = errors.length;
  await native(["n"]);
  await assertContentFocused(`${mode} n`, "n");
  check(publicationKeys.some(entry => entry.key === "n" && entry.trusted && entry.clicked && entry.prevented),
    `${mode}: native n was not routed as a reader key ${JSON.stringify(publicationKeys)}`);
  for (let i = 0; i < 10; i++) await settle();
  check(position(reader()) === still, `${mode}: n with no search moved the reader (${still} → ${position(reader())})`);
  check(errors.length === errorCount, `${mode}: n with no search threw: ${errors.slice(errorCount).join("; ")}`);
  cases.push(`${mode}: click text, n is a search-match key and does nothing without a search`);
}

async function run() {
  w.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => w.__snapshotDone, "native host window was not mapped", 15_000);
  const root = createRoot(document.getElementById("root")!);
  root.render(<App />);
  await until(() => document.querySelector('input[type="file"]'), "real App did not mount");
  const bytes = new Uint8Array(await (await fetch("/__fixtures/lifecycle.epub")).arrayBuffer());
  await openFile(bytes);
  await ready();
  await modeCases("paged");
  await modeCases("continuous");
  if (paletteOpen()) await indexClose();
  root.unmount();
  await settle();
  check(errors.length === 0, `unexpected runtime errors: ${errors.join("; ")}`);
  return { passed: true, cases, elapsedMs: Math.round(performance.now() - started) };
}
run().then(bridge, error => bridge({ passed: false, error: `${String(error)}\n${error?.stack ?? ""}`, cases, errors }));
