// Native-mode App and EPUB reader against a fake Tauri backend that models
// epub_session.rs: acquisition generations, session commit/retire, reader
// windows closing themselves, and epub-session-closed events.
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import App from "../../src/App";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { currentChromeSize, initGlobalSettings, resetGlobalSettingsForTests } from "../../src/settings/globalSettings";
import type { ReaderSnapshot } from "../../src/reader/snapshot";
import { livePicturesForTests } from "../../src/workspace/tabPicture";
import { PREWAKE_DELAY_MS, WAKE_DELAY_MS } from "../../src/workspace/useEpubTabs";
import { IDLE_CROSSFADE_MS } from "../../src/workspace/IdleScreen";
import { foliateView } from "./foliate-test-reader";
import "../../src/index.css";

declare global {
  interface Window { __retirementApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> } }
}

type Held<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (reason?: unknown) => void };
type Call = { command: string; args: Record<string, unknown>; at: number };
type FakeReader = { id: string; path: string; generation: number; committed: boolean; live: boolean; save: Held<void> | null; saved: boolean };

const calls: Call[] = [];
const callbacks = new Map<number, (value: unknown) => void>();
const listeners = new Map<string, number[]>();
const readers = new Map<string, FakeReader>();
const sessionsByPath = new Map<string, string>();
let nextCallback = 1;
let nativeGeneration = 0;
let nextSession = 1;
let dialog: Held<string | null> | null = null;
/** The desktop's picker (pick_book_file): none by default, so the dialog plugin's opens; `usePortal` holds each request in `portal`. */
type PickedFile = { status: "picked"; path: string } | { status: "cancelled" } | { status: "unavailable" };
let usePortal = false;
let portal: Held<PickedFile> | null = null;
let holdTile: Held<void> | null = null;
let readerBackend: ((command: string, args: Record<string, unknown>) => Promise<unknown>) | null = null;
let heldSettings: Held<unknown> | null = null;
// The snapshot a reader leaves when it drains (Rust deposits it for the final retire).
let drainSnapshot: unknown = null;
const leftSnapshots = new Map<string, unknown>();

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => unknown, message: string | (() => string), ms = 10_000) {
  const end = performance.now() + ms;
  while (!(await predicate())) { check(performance.now() < end, `Timed out: ${typeof message === "string" ? message : message()}`); await sleep(20); }
}
function emit(event: string, payload: unknown) {
  for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
}
/** The reader is gone: Rust drops the session and tells the shell. */
/** How many times each reader's webview closed. */
const closedWebviews = new Map<string, number>();
function destroyReader(reader: FakeReader) {
  if (!reader.live) return;
  reader.live = false;
  closedWebviews.set(reader.id, (closedWebviews.get(reader.id) ?? 0) + 1);
  readers.delete(reader.id);
  emit("epub-session-closed", reader.id);
}
/**
 * The swap (main_view.rs), modelled: what is on screen, and a waiting request.
 * A reader says it is ready 20 ms after it is asked for, unless `holdReady`
 * holds it; the shell's own ready (show_main_view with `ready`) completes a
 * request that needs the shell to draw (it was hidden, or turns opaque). From
 * one reader to another the shell first draws the next one's footer
 * (main-view-arriving) and says so; `arrivals` records what it showed then.
 */
type Screen = { kind: "shell" } | { kind: "reader" | "chrome"; session: string };
let screen: Screen = { kind: "shell" };
let waiting: { request: number; next: Screen } | null = null;
let holdReady: Held<void> | null = null;
/** Each arrival the shell answered: the reader still on screen, and the footer's title drawn for the next. */
const arrivals: { onScreen: string | null; session: string; title: string | null }[] = [];
let arriving: { request: number; session: string } | null = null;
let holdShellReady: Held<void> | null = null;
/** When each shell ready arrived, with the slot on screen then (painted canvas or picture). */
const shellReadies: { request: number; painted: boolean }[] = [];
const sameScreen = (a: Screen, b: Screen) => a.kind === b.kind && (a.kind === "shell" || a.session === (b as { session: string }).session);
/**
 * Apps mounted so far. An answer that comes later is for the app that asked:
 * one asked for as an app unmounts must not tell the next app (which numbers
 * its requests from 1 again) that a reader is on screen.
 */
let mounts = 0;
function swapTo(next: Screen, request: number | null, later = false) {
  screen = next; waiting = null;
  const asked = mounts;
  if (later) setTimeout(() => { if (asked === mounts) emit("main-view-swapped", { request, screen: next }); });
  else emit("main-view-swapped", { request, screen: next });
}
function shownPainted() {
  const slot = document.querySelector('.workspace-slot[data-shown="true"]');
  return Boolean(slot && ([...slot.querySelectorAll<HTMLCanvasElement>(".page canvas")].some(canvas => canvas.width > 0) || slot.querySelector(".tab-picture")));
}
function mainView(args: Record<string, unknown>) {
  // Keys for the reader on screen (pressed while its picture showed), or the
  // height of the shell's footer over a reader: nothing on screen changes.
  if (args.keys || args.footer !== undefined) return;
  const target = (args.target ?? null) as string | null;
  const request = Number(args.request);
  const next: Screen = target === null ? { kind: "shell" } : { kind: args.chrome ? "chrome" : "reader", session: target };
  if (args.ready) {
    if (arriving?.request === request) {
      arrivals.push({ onScreen: screen.kind === "shell" ? null : screen.session, session: arriving.session, title: document.querySelector(".tab-title")?.textContent ?? null });
      arriving = null;
    } else shellReadies.push({ request, painted: shownPainted() });
    void (holdShellReady?.promise ?? Promise.resolve()).then(() => { if (waiting?.request === request) swapTo(waiting.next, request); });
    return;
  }
  if (sameScreen(next, screen)) { swapTo(next, request, true); return; }
  const shellMustDraw = next.kind === "shell" ? screen.kind !== "shell" : next.kind === "chrome" && screen.kind === "reader";
  waiting = { request, next };
  if (shellMustDraw) return;
  const asked = mounts;
  void (holdReady?.promise ?? Promise.resolve()).then(() => sleep(20)).then(() => {
    if (asked !== mounts || waiting?.request !== request) return;
    if (screen.kind === "shell" || next.kind === "shell" || screen.session === next.session) { swapTo(next, request); return; }
    arriving = { request, session: next.session };
    emit("main-view-arriving", arriving);
  });
}
/** capture_epub_tab answers with a window-sized picture of one colour (200, 30, 30). */
let capturePixels = false;
/** Holds create_epub_session (a reader opening its book: Rust answers once it is ready). */
let holdCreate: Held<void> | null = null;
/** The path of an EPUB that does not open. */
let failCreate: string | null = null;
/** The path of a PDF whose reader fails after it was parsed and handed over. */
let failPdf: string | null = null;
function picturePixels(size?: { width: number; height: number }) {
  const width = size?.width ?? window.innerWidth, height = size?.height ?? window.innerHeight;
  const data = new ArrayBuffer(8 + width * height * 4);
  const header = new DataView(data, 0, 8);
  header.setUint32(0, width, true); header.setUint32(4, height, true);
  new Uint8Array(data, 8).set(Uint8Array.from({ length: width * height * 4 }, (_, index) => [200, 30, 30, 255][index % 4]!));
  return data;
}
const named = (command: string, id: string) => calls.filter(call => call.command === command && call.args.sessionId === id);
const forcedRetirements = (id: string) => named("retire_epub_session", id).filter(call => !call.args.drain);

const runtime = window as unknown as Record<string, unknown>;
runtime.isTauri = true;
runtime.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
runtime.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  transformCallback(callback: (value: unknown) => void, once = false) {
    const id = nextCallback++;
    callbacks.set(id, value => { if (once) callbacks.delete(id); callback(value); });
    return id;
  },
  unregisterCallback(id: number) { callbacks.delete(id); },
  async invoke(command: string, args: Record<string, unknown> = {}) {
    calls.push({ command, args, at: performance.now() });
    if (readerBackend) return readerBackend(command, args);
    switch (command) {
      case "plugin:event|listen": {
        const event = String(args.event);
        listeners.set(event, [...listeners.get(event) ?? [], Number(args.handler)]);
        return Number(args.handler);
      }
      case "plugin:event|unlisten":
        for (const [event, ids] of listeners) listeners.set(event, ids.filter(id => id !== args.eventId));
        return null;
      case "plugin:window|set_title": return null;
      case "show_main_view": mainView(args); return null;
      case "capture_epub_tab":
        // A tile (with `thumb`): held while `holdTile` is, to show nothing waits for it.
        if (args.thumb) { await holdTile?.promise; return readers.get(String(args.sessionId))?.live ? picturePixels(args.thumb as { width: number; height: number }) : null; }
        return capturePixels && readers.get(String(args.sessionId))?.live ? picturePixels() : null;
      case "begin_epub_acquisition":
        // Rust cancels every uncommitted session and closes its reader.
        for (const reader of [...readers.values()]) if (!reader.committed) destroyReader(reader);
        return ++nativeGeneration;
      case "pick_book_file":
        if (!usePortal) return { status: "unavailable" };
        portal = Promise.withResolvers(); return portal.promise;
      case "plugin:dialog|open": dialog = Promise.withResolvers(); return dialog.promise;
      case "canonicalize_epub_path": return args.path;
      case "canonicalize_pdf_path": return args.path;
      case "read_pdf_file": return pdfBytes ? pdfBytes.slice().buffer : null;
      case "load_settings": return heldSettings ? heldSettings.promise : null;
      case "activate_pdf_bookmarks":
        if (args.path === failPdf) throw "Broken PDF";
        return null;
      case "create_epub_session": {
        if (holdCreate) await holdCreate.promise;
        if (args.generation !== nativeGeneration) throw "Superseded EPUB acquisition";
        if (args.canonicalPath === failCreate) throw "Broken EPUB";
        const id = String(nextSession++);
        sessionsByPath.set(String(args.canonicalPath), id);
        readers.set(id, { id, path: String(args.canonicalPath), generation: Number(args.generation), committed: false, live: true, save: null, saved: false });
        return id;
      }
      case "commit_epub_session": {
        const reader = readers.get(String(args.sessionId));
        if (!reader) throw "Closed EPUB session";
        if (!reader.committed && reader.generation !== nativeGeneration) throw "Superseded or unready EPUB session";
        reader.committed = true;
        return null;
      }
      case "retire_epub_session": {
        const reader = readers.get(String(args.sessionId));
        if (args.drain) {
          // The committed reader drains its saves, then closes itself.
          if (!reader?.committed) return { draining: false, snapshot: null };
          void (reader.save?.promise ?? Promise.resolve()).then(() => {
            reader.saved = true;
            if (drainSnapshot) leftSnapshots.set(reader.id, drainSnapshot);
            destroyReader(reader);
          });
          return { draining: true, snapshot: null };
        }
        if (reader) destroyReader(reader);
        const left = leftSnapshots.get(String(args.sessionId)) ?? null;
        leftSnapshots.delete(String(args.sessionId));
        return { draining: false, snapshot: left };
      }
      default: return null;
    }
  },
};

let root: Root | null = null;
async function mountApp() {
  root?.unmount();
  mounts++;
  screen = { kind: "shell" }; waiting = null; holdReady = null; holdShellReady = null; shellReadies.length = 0;
  delete (window as Partial<Window>).__retirementApp;
  root = createRoot(document.getElementById("root")!);
  root.render(<StrictMode><App /></StrictMode>);
  await until(() => window.__retirementApp && listeners.get("epub-session-closed")?.length, "App did not mount");
}
async function openEpub(name: string, mode: "replace" | "new" = "replace") {
  await window.__retirementApp.open({ kind: "epub", name, path: `/books/${name}`, bytes: null }, undefined, mode);
  await until(() => document.title === `${name} — Clio`, `${name} did not commit`);
}
const sessionFor = (name: string) => sessionsByPath.get(`/books/${name}`);
let pdfBytes: Uint8Array | null = null;
async function openPdf(name: string) {
  pdfBytes ??= new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer());
  await window.__retirementApp.open({ kind: "pdf", name, path: `/books/${name}`, bytes: pdfBytes.slice() });
  await until(() => document.title === `${name} — Clio` && document.querySelector('.workspace-slot[data-shown="true"] .textLayer'), `${name} did not open`);
}
/** The idle screen's art is mounted (its host element always is). */
const idleArt = () => (document.querySelector(".idle-screen-host")?.childElementCount ?? 0) > 0;
/** What the shell last asked the main window to show (show_main_view): a reader's session, or itself (null). */
const shownCalls = () => calls.filter(call => call.command === "show_main_view" && !call.args.ready && !call.args.keys && call.args.footer === undefined).map(call => call.args as { target: string | null; whisper?: boolean; chrome?: boolean });
const lastShown = () => shownCalls().at(-1)?.target ?? null;
/** The shell asked to come over reader `id` with its chrome. */
const chromeOver = (id: string) => { const last = shownCalls().at(-1); return last?.target === id && last.chrome === true; };
/** Reader `id` is on screen alone, with the keyboard. */
const readerOnScreen = (id: string) => screen.kind === "reader" && screen.session === id;
/** Over a reader, the shell is transparent behind its chrome: no slot, cover, idle art or title text paints. */
function transparentOverReader() {
  const app = document.querySelector<HTMLElement>(".clio-app");
  const clear = (element: Element | null) => !element || ["transparent", "rgba(0, 0, 0, 0)"].includes(getComputedStyle(element).backgroundColor);
  return Boolean(app && app.dataset.screen === "epub" && clear(app) && clear(document.documentElement) && clear(document.body)
    && clear(document.querySelector(".epub-stand-in")) && clear(document.querySelector(".epub-stand-in__area"))
    && !document.querySelector('.workspace-slot[data-shown="true"]') && !idleArt()
    && !document.querySelector(".epub-stand-in__area")?.textContent);
}
/** The shown reader was used (a page turn, a click): it forwards "read", so its tab counts as read now. */
async function read(id: string) {
  emit("epub-tab-event", { sessionId: id, event: { kind: "read" } });
  await sleep(60);
}
/** The window title, read fresh (not narrowed by earlier checks). */
const pageTitle = () => document.title;
/** A pointer move over the shell at screen (x, y), with the modifiers held. */
async function pointer(x: number, y: number, modifiers: { altKey?: boolean; ctrlKey?: boolean }) {
  document.body.dispatchEvent(new PointerEvent("pointermove", { screenX: x, screenY: y, clientX: x, clientY: y, bubbles: true, ...modifiers }));
  await sleep(150);
}
/** Ctrl+digit from the shell's own keys (the shell has the keyboard while it stands in). */
async function tabKey(digit: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: digit, code: `Digit${digit}`, ctrlKey: true, bubbles: true, cancelable: true }));
  window.dispatchEvent(new KeyboardEvent("keyup", { key: digit, code: `Digit${digit}`, ctrlKey: true, bubbles: true }));
  await sleep(60);
}
/** The PDF tabs' footer is there and not hidden. */
const footerShown = () => { const footer = document.querySelector<HTMLElement>(".tab-footer"); return Boolean(footer && !footer.hidden); };

let capturedEpub: ReaderSnapshot | null = null;
async function key(name: string) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key: name, bubbles: true }));
  await sleep(40);
}
async function search(query: string) {
  await key("/");
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search document"]');
  check(input, "search input missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(40); await key("Enter");
  await until(() => !document.querySelector('[aria-busy="true"]') && foliateView(), "search did not settle");
  await sleep(600); await key("Escape"); await sleep(100);
}
/** Mounts a native-mode reader whose load reply is `opening`; saves resolve at once unless `saves` holds them. */
async function mountReader(id: string, opening: { position: unknown; snapshot: unknown }, saves?: Held<void>[]) {
  root?.unmount(); root = null;
  let channel: { id: number } | undefined;
  readerBackend = async (command, args) => {
    switch (command) {
      case "load_epub_session_position": return opening;
      case "ready_epub_session": channel = args.lifecycle as { id: number } | undefined; return null;
      case "save_epub_session_position": {
        if (!saves) return null;
        const save = Promise.withResolvers<void>(); saves.push(save); return save.promise;
      }
      case "epub_bookmarks": return { records: [], changed: false };
      case "epub_highlights": return args.action === "authorize" ? { authorized: true } : { records: [], changed: false };
      default: return null;
    }
  };
  root = createRoot(document.getElementById("root")!);
  root.render(<StrictMode><FoliateReader sessionId={id} /></StrictMode>);
  await until(() => channel && document.querySelector(".epub-status") && foliateView(), `reader ${id} did not become ready`);
  // Channel messages are delivered in index order.
  let index = 0;
  const send = (message: string) => callbacks.get(channel!.id)?.({ message, index: index++ });
  send("committed");
  await sleep(300);
  return { send };
}

/**
 * Three EPUB tabs `<prefix>-a` to `-c`; A slept once, leaving snapshot `old`,
 * woke from it, and is shown and read further. B is asleep.
 */
async function sleptOnce(prefix: string) {
  check(capturedEpub, "needs the captured snapshot");
  readerBackend = null;
  root?.unmount(); root = null; listeners.clear();
  await mountApp();
  await initGlobalSettings();
  const names = ["a", "b", "c"].map(letter => `${prefix}-${letter}.epub`);
  const old: ReaderSnapshot = { ...capturedEpub, search: { query: "First sleep", active: 0 } };
  const creates = (name: string) => calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === `/books/${name}`);
  const awake = (tab: number) => !!readers.get(sessionFor(names[tab - 1]!)!)?.live;
  /** Ctrl+number, until the tab's reader is on screen and counts as read. */
  const show = async (tab: number) => {
    await tabKey(String(tab));
    await until(() => document.title === `${names[tab - 1]} — Clio` && readerOnScreen(sessionFor(names[tab - 1]!)!), `tab ${tab} was not shown`);
    await read(sessionFor(names[tab - 1]!)!);
  };
  drainSnapshot = old;
  for (const [index, name] of names.entries()) {
    await openEpub(name, index ? "new" : "replace");
    await until(() => readerOnScreen(sessionFor(name)!), `${name} was not shown`);
    await read(sessionFor(name)!);
  }
  const first = sessionFor(names[0]!)!;
  await until(() => forcedRetirements(first).length === 1, "A did not go to sleep");
  await sleep(50);
  await show(1);
  check(JSON.stringify(creates(names[0]!).at(-1)!.args.snapshot) === JSON.stringify(old), "A did not wake at the snapshot it left");
  await until(() => !awake(2), "B did not go to sleep");
  return { old, creates, awake, show };
}

/** The app with a desktop picker that answers through `portal`. */
async function portalApp() {
  readerBackend = null;
  root?.unmount(); root = null; listeners.clear();
  await mountApp();
  await initGlobalSettings();
  pdfBytes ??= new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer());
  usePortal = true; portal = null;
}
/** Ctrl+letter; waits for the desktop's picker unless `asks` is false. */
async function press(letter: "o" | "t", asks = true) {
  if (asks) portal = null;
  for (const type of ["keydown", "keyup"]) {
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent(type, { key: letter, code: `Key${letter.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true }));
  }
  if (asks) await until(() => portal, `Ctrl+${letter} did not ask for the desktop's picker`);
}
const count = (command: string, from: number) => calls.slice(from).filter(call => call.command === command).length;
const tabCount = () => document.querySelectorAll(".workspace-slot").length;

const cases: Record<string, () => Promise<unknown>> = {
  // First launch after an upgrade: the reader reads stored preferences when it
  // opens, so an EPUB opened while the shell still imports and loads settings
  // must wait for them (item 10C).
  async "R0 an EPUB opened before settings load waits for them"() {
    resetGlobalSettingsForTests();
    const held: Held<unknown> = heldSettings = Promise.withResolvers();
    await mountApp();
    const opening = window.__retirementApp.open({ kind: "epub", name: "zero.epub", path: "/books/zero.epub", bytes: null });
    await sleep(300);
    check(calls.some(call => call.command === "load_settings"), "settings load did not start");
    check(!calls.some(call => call.command === "create_epub_session"), "EPUB session created before settings loaded");
    heldSettings = null;
    held.resolve({ revision: 0, pdfRecolor: {}, epub: {} });
    await opening;
    await until(() => document.title === "zero.epub — Clio", "zero.epub did not commit");
    const order = calls.map(call => call.command);
    check(order.indexOf("migrate_local_settings") < order.indexOf("load_settings") && order.indexOf("load_settings") < order.indexOf("create_epub_session"), `order: ${order.join(", ")}`);
    return { order: order.filter(command => ["migrate_local_settings", "load_settings", "create_epub_session"].includes(command)) };
  },
  // R1: the EPUB's reader closing while the shell's picker is open must not
  // cancel the open the user asked for.
  async "R1 pending open survives the current EPUB closing"() {
    await mountApp();
    await openEpub("one.epub");
    const one = sessionFor("one.epub")!;
    emit("epub-request-open", null);
    await until(() => dialog, "picker did not open");
    destroyReader(readers.get(one)!);
    await sleep(50);
    dialog!.resolve("/books/two.epub"); dialog = null;
    await until(() => document.title === "two.epub — Clio", `pending open was cancelled by the close: "${document.title}", ${calls.filter(call => call.command === "create_epub_session").length} session(s) created`, 3000);
    return { closed: one, opened: sessionFor("two.epub") };
  },
  // R5: replacing a committed EPUB drains its pending saves before retiring.
  async "R5 replacement drains the previous reader before retiring it"() {
    await mountApp();
    await openEpub("three.epub");
    const three = readers.get(sessionFor("three.epub")!)!;
    three.save = Promise.withResolvers();
    await openEpub("four.epub");
    await sleep(300);
    check(forcedRetirements(three.id).length === 0, `previous reader retired before its saves drained (${forcedRetirements(three.id).length} forced retirement(s))`);
    check(named("retire_epub_session", three.id).some(call => call.args.drain), "previous reader was not asked to drain");
    three.save.resolve();
    await until(() => !three.live, "drained reader did not close");
    check(three.saved, "reader closed without its pending save");
    await sleep(100);
    return { drained: three.id, forcedAfterDrain: forcedRetirements(three.id).length };
  },
  async "R5 drain is bounded by the 5 s close timeout"() {
    await mountApp();
    await openEpub("five.epub");
    const five = readers.get(sessionFor("five.epub")!)!;
    five.save = Promise.withResolvers();  // never settles: the reader is stuck
    await openEpub("six.epub");
    const committed = performance.now();
    await until(() => forcedRetirements(five.id).length, "stuck reader was never retired", 9000);
    const waited = forcedRetirements(five.id)[0]!.at - committed;
    check(waited >= 4500 && waited < 8000, `stuck reader retired after ${Math.round(waited)} ms, expected the 5 s close timeout`);
    return { waited: Math.round(waited) };
  },
  // R5, reader side: the retirement request drains the queued position save
  // before the reader closes its own session.
  async "R5 reader drains queued saves before closing itself"() {
    root?.unmount(); root = null;
    const saves: Held<void>[] = [];
    let retire: { id: number } | undefined;
    let ready = false;
    readerBackend = async (command, args) => {
      switch (command) {
        case "load_epub_session_position": return null;
        case "ready_epub_session": retire = args.lifecycle as { id: number } | undefined; ready = true; return null;
        case "save_epub_session_position": { const save = Promise.withResolvers<void>(); saves.push(save); return save.promise; }
        case "epub_bookmarks": return { records: [], changed: false };
        default: return null;
      }
    };
    root = createRoot(document.getElementById("root")!);
    root.render(<StrictMode><FoliateReader sessionId="9" /></StrictMode>);
    await until(() => ready && document.querySelector(".epub-status"), "reader did not become ready");
    check(retire && typeof retire.id === "number", "reader registered no retirement channel with ready_epub_session");
    await sleep(300);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "PageDown", bubbles: true }));
    await until(() => saves.length >= 1, "page turn did not queue a position save");
    callbacks.get(retire.id)?.({ message: "retire", index: 0 });
    const queued = saves.length;
    await sleep(50);
    // A page turn after the retirement request must not start another save.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "PageDown", bubbles: true }));
    await sleep(300);
    check(named("close_epub_session", "9").length === 0, "reader closed before its queued save settled");
    for (const save of saves) save.resolve();
    await until(() => named("close_epub_session", "9").length === 1, "reader did not close after draining");
    // A save queued behind the drained ones would reach the backend only now.
    await sleep(300);
    for (const save of saves) save.resolve();
    check(saves.length === queued, `page turn after retirement started ${saves.length - queued} new save(s)`);
    return { saves: saves.length };
  },
  // 8C: on "retire" the reader snapshots its CFI, flow and search, drains, and
  // hands the snapshot to Rust with close_epub_session.
  async "8C reader hands its snapshot over with its close"() {
    const reader = await mountReader("20", { position: null, snapshot: null });
    await search("Reliable reading");
    // Leave the first section, so a restored position differs from opening at the start.
    await foliateView()!.goTo(2); await sleep(600);
    await until(() => foliateView()?.lastLocation?.cfi && !foliateView()!.lastLocation!.cfi.startsWith("epubcfi(/6/2!"), "did not leave the first section");
    const cfi = foliateView()!.lastLocation!.cfi;
    reader.send("retire");
    await until(() => named("close_epub_session", "20").length === 1, "reader did not close itself");
    const snapshot = named("close_epub_session", "20")[0]!.args.snapshot as ReaderSnapshot | null;
    check(snapshot && snapshot.format === "epub" && snapshot.position.kind === "epub" && snapshot.position.cfi === cfi,
      `close carried no snapshot of the current CFI: ${JSON.stringify(snapshot)}`);
    check(snapshot.view.kind === "epub" && snapshot.view.flow === "paged", `flow not captured: ${JSON.stringify(snapshot.view)}`);
    check(snapshot.search?.query === "Reliable reading" && snapshot.search.active === 0, `search not captured: ${JSON.stringify(snapshot.search)}`);
    check(!JSON.stringify(snapshot).includes("/books/") && !("path" in snapshot), "snapshot carries a path");
    capturedEpub = snapshot;
    return { snapshot };
  },
  // Keys the shell queued while this tab's picture showed are played to the reader once it is shown.
  async "R4 a reader plays the keys queued while its picture showed"() {
    const reader = await mountReader("24", { position: null, snapshot: null });
    const start = foliateView()!.lastLocation!.cfi;
    reader.send("keys:not json");
    reader.send(`keys:${JSON.stringify([{ key: 5 }])}`);
    await sleep(300);
    check(foliateView()!.lastLocation!.cfi === start, "malformed keys moved the reader");
    const pageDown = { key: "PageDown", code: "PageDown", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };
    reader.send(`keys:${JSON.stringify([pageDown])}`);
    await until(() => foliateView()!.lastLocation!.cfi !== start, "the queued key did not turn the page");
    // Three at once turn three pages: each waits for the turn before it.
    const pages = () => foliateView()!.renderer.page!;
    await sleep(300);
    const at = pages();
    reader.send(`keys:${JSON.stringify([pageDown, pageDown, pageDown])}`);
    await until(() => pages() === at + 3, () => `three queued keys turned ${pages() - at} pages`);
    reader.send("retire");
    await until(() => named("close_epub_session", "24").length === 1, "reader did not close");
    return { moved: true };
  },
  // A drain that times out closes without a snapshot: only a completed drain hands one over.
  async "8C timed-out drain closes without a snapshot"() {
    const saves: Held<void>[] = [];
    const reader = await mountReader("21", { position: null, snapshot: null }, saves);
    await key("PageDown");
    await until(() => saves.length >= 1, "page turn did not queue a save");
    reader.send("retire");
    await until(() => named("close_epub_session", "21").length === 1, "reader did not close after its drain timeout", 8000);
    for (const save of saves) save.resolve();
    check(named("close_epub_session", "21")[0]!.args.snapshot === null, "a timed-out drain handed over a snapshot");
    return { closed: true };
  },
  // The session's snapshot (from load_epub_session_position) replaces the saved
  // position and restores flow and search without navigating.
  async "8C reader restores flow, position and search from its session's snapshot"() {
    check(capturedEpub && capturedEpub.position.kind === "epub", "needs the captured snapshot");
    const handed: ReaderSnapshot = { ...capturedEpub, view: { kind: "epub", flow: "continuous" }, search: { query: "Reliable reading", active: 99 } };
    const reader = await mountReader("22", { position: null, snapshot: handed });
    await until(() => foliateView()?.renderer.getAttribute("flow") === "scrolled", "continuous flow not restored");
    await sleep(800);
    reader.send("retire");
    await until(() => named("close_epub_session", "22").length === 1, "restored reader did not close");
    const recaptured = named("close_epub_session", "22")[0]!.args.snapshot as ReaderSnapshot | null;
    check(recaptured?.view.kind === "epub" && recaptured.view.flow === "continuous", `flow not restored: ${JSON.stringify(recaptured)}`);
    check(recaptured.position.kind === "epub" && capturedEpub.position.kind === "epub"
      && recaptured.position.cfi.split("!")[0] === capturedEpub.position.cfi.split("!")[0], `position not restored to the captured section: ${JSON.stringify(recaptured.position)}`);
    check(recaptured.search?.query === "Reliable reading" && recaptured.search.active > 0, `search not restored with a clamped active match: ${JSON.stringify(recaptured.search)}`);
    return { recaptured };
  },
  async "8C invalid snapshot is ignored"() {
    check(capturedEpub, "needs the captured snapshot");
    const reader = await mountReader("23", { position: null, snapshot: { ...capturedEpub, view: { kind: "epub", flow: "continuous" }, path: "/etc/passwd" } });
    await sleep(800);
    check(foliateView()?.renderer.getAttribute("flow") !== "scrolled", "invalid snapshot changed the flow");
    reader.send("retire");
    await until(() => named("close_epub_session", "23").length === 1, "reader did not close");
    const after = named("close_epub_session", "23")[0]!.args.snapshot as ReaderSnapshot | null;
    check(!after?.search, "invalid snapshot restored a search");
    return { ignored: true };
  },
  // The shell passes a source's snapshot to create_epub_session unchanged.
  async "8C shell hands a source snapshot to create_epub_session"() {
    readerBackend = null;
    await mountApp();
    await window.__retirementApp.open({ kind: "epub", name: "snap.epub", path: "/books/snap.epub", bytes: null, snapshot: capturedEpub });
    await until(() => document.title === "snap.epub — Clio", "snap.epub did not commit");
    const created = calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/snap.epub");
    check(created.length === 1 && JSON.stringify(created[0]!.args.snapshot) === JSON.stringify(capturedEpub), "create_epub_session did not receive the snapshot");
    return { handed: true };
  },
  // A store of a version where EPUBs could open in their own window
  // (workspace.epubPlacement "window"): the EPUB opens as a tab.
  async "H0 a store that still says own window opens an EPUB as a tab"() {
    readerBackend = null;
    // The app of the case before still listens, and would ask for its reader again.
    root?.unmount(); root = null; listeners.clear();
    resetGlobalSettingsForTests();
    const store: Held<unknown> = heldSettings = Promise.withResolvers();
    store.resolve({ revision: 3, workspace: { epubPlacement: "window" }, chrome: { size: 13, appearance: "dark" } });
    try {
      await mountApp();
      await initGlobalSettings();
      check(currentChromeSize() === 13, "the rest of that store was not read");
      await openPdf("status.pdf");
      await openEpub("own.epub", "new");
      const id = sessionFor("own.epub")!;
      const created = calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/own.epub");
      check(created.length === 1, `opened ${created.length} times`);
      await until(() => readerOnScreen(id), "the EPUB is not on screen in the main window");
      await tabKey("1");
      await until(() => document.title === "status.pdf — Clio", "the PDF is not a tab beside it");
      return { args: Object.keys(created[0]!.args) };
    } finally {
      heldSettings = null;
      (root as Root | null)?.unmount(); root = null; listeners.clear();
      resetGlobalSettingsForTests();
    }
  },
  // An EPUB opens as a tab beside the PDF
  // tabs. What is on screen stays until the next is ready (the swap); over the
  // reader the shell is transparent but for its chrome and tab footer; the tab
  // keys come from the shell or, while the reader has the keyboard, forwarded by it.
  async "H1 an EPUB in the main window is a tab beside the PDF tabs"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openPdf("status.pdf");
    const slots = document.querySelectorAll(".workspace-slot").length;
    // PDF to EPUB: the PDF stays on screen, with its footer, until the reader is ready.
    holdReady = Promise.withResolvers();
    await openEpub("hosted.epub", "new");
    const id = sessionFor("hosted.epub")!;
    const created = calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/hosted.epub");
    check(created.length === 1, `not created once: ${JSON.stringify(created[0]?.args)}`);
    await until(() => lastShown() === id, `the shell did not ask for the new reader: ${JSON.stringify(shownCalls())}`);
    await sleep(300);
    check(screen.kind === "shell" && document.querySelector('.workspace-slot[data-shown="true"] .textLayer') && footerShown()
      && !document.querySelector(".epub-stand-in") && document.querySelector<HTMLElement>(".clio-app")?.dataset.screen === "shell",
      "the PDF did not stay on screen until the swap");
    holdReady.resolve(); holdReady = null;
    await until(() => readerOnScreen(id), "the reader was not swapped in");
    check(document.querySelectorAll(".workspace-slot").length === slots && document.querySelector(".workspace-slot .textLayer"), "the PDF tab did not stay awake beside the EPUB tab");
    await until(() => document.querySelector(".epub-stand-in") && footerShown() && transparentOverReader(), "over the reader the shell is not transparent with the tab footer");
    await until(() => !idleArt(), "the idle screen stayed under the EPUB", 5000);
    // One footer, as over a PDF: the shell's, with the location the reader sends,
    // its height told to Rust so the shell takes the pointer there.
    emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: false, input: false } });
    const chapter = () => document.querySelector(".epub-stand-in__footer .status-page")?.textContent ?? null;
    await until(() => chapter() === "12 %", () => `the shell's footer did not show the location: ${chapter()}`);
    const heights = () => calls.filter(call => call.command === "show_main_view" && call.args.footer !== undefined).map(call => call.args.footer as number);
    await until(() => (heights().at(-1) ?? 0) > 0, () => `the footer height was not told: ${heights()}`);
    // Search in the reader: its own footer shows, the shell's goes and takes no pointer.
    emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: true, input: true } });
    await until(() => !document.querySelector(".epub-stand-in__footer") && heights().at(-1) === 0 && document.querySelector<HTMLElement>(".tab-footer")?.hidden,
      "the shell's footer stayed over the reader's own");
    emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: false, input: false } });
    await until(() => chapter() === "12 %" && (heights().at(-1) ?? 0) > 0, "the shell's footer did not come back");
    // A message in the reader: its own footer again, but Alt's list covers it.
    emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: true, input: false } });
    await until(() => !chapter() && document.querySelector<HTMLElement>(".tab-footer")?.hidden, "the shell's footer stayed over a message");
    emit("epub-tab-event", { sessionId: id, event: { kind: "alt_down" } });
    await until(() => chapter() === "12 %" && footerShown() && document.querySelector('.tab-footer[data-mode="list"]'), "Alt over a message did not show the tab list");
    emit("epub-tab-event", { sessionId: id, event: { kind: "alt_up" } });
    await until(() => !chapter() && !footerShown(), "the message did not come back after the list");
    emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: false, input: false } });
    await until(() => chapter() === "12 %" && footerShown(), "the shell's footer did not come back after a message");
    // Read, so it stays awake beside the PDF tab (an unread EPUB tab sleeps when left).
    await read(id);
    // Ctrl+1 in the shell: the PDF tab, kept awake, not read again; the shell shows itself.
    const reads = calls.filter(call => call.command === "read_pdf_file").length;
    await tabKey("1");
    await until(() => document.title === "status.pdf — Clio" && lastShown() === null, `Ctrl+1 did not show the PDF tab: "${document.title}"`);
    // Ctrl+2: back to the EPUB tab's reader, still awake, whispering its title (no list showed).
    await tabKey("2");
    await until(() => document.title === "hosted.epub — Clio" && lastShown() === id, "Ctrl+2 did not show the EPUB tab's reader");
    // Its location is kept, so the footer is right at once.
    await until(() => document.querySelector(".epub-stand-in"), "the reader was not swapped in for its footer");
    check(chapter() === "12 %", `the location was lost across the switch: ${chapter()}`);
    check(shownCalls().at(-1)!.whisper === true, `the switch did not whisper: ${JSON.stringify(shownCalls().at(-1))}`);
    check(calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/hosted.epub").length === 1, "the awake EPUB tab was reopened");
    // The reader has the keyboard and forwards Ctrl+1.
    emit("epub-tab-event", { sessionId: id, event: { kind: "number", digit: 1 } });
    await until(() => document.title === "status.pdf — Clio", "a forwarded Ctrl+1 did not switch");
    // A forwarded key from a reader that is neither active nor on screen is ignored, once its last messages are in (H16).
    await until(() => screen.kind === "shell", "the PDF was not swapped in");
    check(shellReadies.at(-1)?.painted, "the shell said it was ready before its page painted");
    await sleep(1100);
    emit("epub-tab-event", { sessionId: id, event: { kind: "number", digit: 2 } });
    await sleep(200);
    check(document.title === "status.pdf — Clio", "a hidden reader switched tabs");
    check(calls.filter(call => call.command === "read_pdf_file").length === reads, "the PDF tab was read again instead of kept awake");
    await tabKey("2");
    await until(() => lastShown() === id, "Ctrl+2 did not show the reader again");
    await until(() => readerOnScreen(id), "the reader was not swapped in again");
    // b in the reader: the shell comes over it with the tab switcher; Escape gives the reader the keyboard back.
    emit("epub-tab-event", { sessionId: id, event: { kind: "switcher" } });
    await until(() => document.querySelector(".epub-stand-in .command-palette") && chromeOver(id), "the switcher did not show over the reader");
    await until(() => screen.kind === "chrome" && transparentOverReader(), "the shell did not come over the reader, transparent");
    await key("Escape");
    await until(() => !document.querySelector(".command-palette") && lastShown() === id && !chromeOver(id), "Escape did not give the reader back");
    // Alt held in the reader, three times in a row: the shell shows the tab list at once each time; releasing it gives the reader back.
    for (let hold = 0; hold < 3; hold++) {
      emit("epub-tab-event", { sessionId: id, event: { kind: "alt_down" } });
      await until(() => document.querySelector('.tab-footer[data-mode="list"]') && chromeOver(id), `Alt did not show the tab list (hold ${hold + 1})`);
      emit("epub-tab-event", { sessionId: id, event: { kind: "alt_up" } });
      await until(() => lastShown() === id && !chromeOver(id), `releasing Alt did not give the reader back (hold ${hold + 1})`);
    }
    // Pointer moves over the stand-in: WebKit's synthetic move when the shell
    // is shown (the first one) and a move to the same place keep Alt; a real
    // move with Alt held keeps it; a real move with Alt released ends it.
    const listed = () => document.querySelector('.tab-footer[data-mode="list"]') && chromeOver(id);
    emit("epub-tab-event", { sessionId: id, event: { kind: "alt_down" } });
    await until(listed, "Alt did not show the tab list again");
    await pointer(100, 100, {});
    check(listed(), "the first pointer move after the shell showed ended Alt");
    await pointer(100, 100, {});
    check(listed(), "a pointer move to the same place ended Alt");
    await pointer(140, 120, { altKey: true });
    check(listed(), "a real move with Alt held ended Alt");
    await pointer(180, 140, {});
    await until(() => lastShown() === id && !chromeOver(id) && !document.querySelector('.tab-footer[data-mode="list"]'), "a real move with Alt released did not end it");
    // The same for a held Ctrl+Tab: its previews stay until a real move with Ctrl released opens the selection.
    const previews = () => document.querySelector('.tab-tiles[data-visible="true"]') && chromeOver(id);
    emit("epub-tab-event", { sessionId: id, event: { kind: "relative", direction: 1 } });
    await until(previews, "a forwarded Ctrl+Tab held did not show the previews");
    await pointer(100, 100, {});
    check(previews() && pageTitle() === "hosted.epub — Clio", "the first pointer move after the shell showed ended the switcher");
    await pointer(100, 100, {});
    check(previews(), "a pointer move to the same place ended the switcher");
    await pointer(140, 120, { ctrlKey: true });
    check(previews(), "a real move with Ctrl held ended the switcher");
    await pointer(180, 140, {});
    await until(() => document.title === "status.pdf — Clio", "a real move with Ctrl released did not open the selection");
    await tabKey("2");
    await until(() => lastShown() === id && readerOnScreen(id), "Ctrl+2 did not show the reader again");
    // A second Ctrl+Tab during a swap is not lost: the reader still on screen has the keyboard.
    holdShellReady = Promise.withResolvers();
    emit("epub-tab-event", { sessionId: id, event: { kind: "number", digit: 1 } });
    await until(() => pageTitle() === "status.pdf — Clio" && shellReadies.length > 0, "the forwarded Ctrl+1 did not switch");
    check(readerOnScreen(id), "the swap was not under way");
    emit("epub-tab-event", { sessionId: id, event: { kind: "relative", direction: 1 } });
    emit("epub-tab-event", { sessionId: id, event: { kind: "ctrl_up" } });
    await until(() => pageTitle() === "hosted.epub — Clio", "a Ctrl+Tab during the swap was lost");
    holdShellReady.resolve(); holdShellReady = null;
    await until(() => readerOnScreen(id), "the reader did not come back");
    // Ctrl+O in the reader replaces its tab: the old reader drains and retires.
    emit("epub-request-open", id);
    await until(() => dialog, "picker did not open");
    dialog!.resolve("/books/hosted-next.epub"); dialog = null;
    await until(() => document.title === "hosted-next.epub — Clio", "Ctrl+O did not open the EPUB");
    const next = sessionFor("hosted-next.epub")!;
    await until(() => !readers.get(id)?.live, "the replaced EPUB tab's reader was not retired");
    await until(() => lastShown() === next, "the shell did not show the replacing reader");
    check(document.querySelectorAll(".tab-footer .tab-name").length > 0 && named("retire_epub_session", id).some(call => call.args.drain), "the replaced reader was not drained");
    await until(() => readerOnScreen(next), "the replacing reader was not swapped in");
    check(closedWebviews.get(id) === 1, `the replaced reader's webview closed ${closedWebviews.get(id)} times`);
    // The replaced book comes back with Ctrl+Shift+T, from its saved place.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "T", code: "KeyT", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "T", code: "KeyT", ctrlKey: true, shiftKey: true, bubbles: true }));
    await until(() => pageTitle() === "hosted.epub — Clio" && calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/hosted.epub").length === 2,
      "Ctrl+Shift+T did not bring the replaced book back");
    const back = sessionFor("hosted.epub")!;
    await until(() => readerOnScreen(back), "the reopened book was not swapped in");
    check(closedWebviews.get(id) === 1, "the replaced reader's webview closed again");
    // Ctrl+W in it: back to the replacing reader on its left.
    destroyReader(readers.get(back)!);
    await until(() => readerOnScreen(next) && pageTitle() === "hosted-next.epub — Clio", "closing the reopened book did not go back to the replacing reader");
    // The reader closes itself (Ctrl+W in the reader): its tab closes and the PDF tab shows.
    destroyReader(readers.get(next)!);
    await until(() => document.title === "status.pdf — Clio" && footerShown() && !document.querySelector(".epub-stand-in"), `the PDF tab did not come back: "${document.title}"`);
    check(forcedRetirements(next).length === 1, "the closed reader's snapshot was not collected");
    check(calls.filter(call => call.command === "read_pdf_file").length === reads, "the PDF tab was read again instead of kept awake");
    return { slots };
  },
  async "H2 Ctrl+O with a PDF in an EPUB tab replaces the tab"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openPdf("status.pdf");
    await openEpub("hosted-two.epub", "new");
    const id = sessionFor("hosted-two.epub")!;
    await until(() => readerOnScreen(id), "the EPUB tab was not swapped in"); // Else the shell never leaves, and has nothing to announce.
    emit("epub-request-open", id);
    await until(() => dialog, "picker did not open");
    dialog!.resolve("/books/second.pdf"); dialog = null;
    await until(() => document.title === "second.pdf — Clio" && footerShown() && !document.querySelector(".epub-stand-in"), `the PDF did not replace the EPUB tab: "${document.title}"`);
    await until(() => !readers.get(id)?.live, "the replaced EPUB tab's reader was not retired");
    await until(() => lastShown() === null, "the shell did not show itself for the PDF");
    await until(() => screen.kind === "shell", "the PDF was not swapped in");
    check(shellReadies.at(-1)?.painted, "Ctrl+O: the swap came before the PDF painted");
    // An already-open path shows its tab; an EPUB tab left behind stays open.
    await openEpub("hosted-three.epub", "new");
    const three = sessionFor("hosted-three.epub")!;
    await read(three);
    await window.__retirementApp.open({ kind: "pdf", name: "status.pdf", path: "/books/status.pdf", bytes: pdfBytes!.slice() });
    await until(() => document.title === "status.pdf — Clio" && footerShown(), `the open tab was not shown: "${document.title}"`);
    check(readers.get(three)?.live, "showing an open tab closed the EPUB tab");
    // An EPUB whose path is open shows its tab rather than opening again.
    const sessions = calls.filter(call => call.command === "create_epub_session").length;
    await window.__retirementApp.open({ kind: "epub", name: "hosted-three.epub", path: "/books/hosted-three.epub", bytes: null }, undefined, "new");
    await until(() => document.title === "hosted-three.epub — Clio" && lastShown() === three, "the open EPUB tab was not shown");
    check(calls.filter(call => call.command === "create_epub_session").length === sessions, "an open EPUB was opened again");
    await until(() => readerOnScreen(three), "the open EPUB tab was not swapped in");
    // Ctrl+T from the EPUB tab: a new PDF tab, swapped in only once it has painted.
    await window.__retirementApp.open({ kind: "pdf", name: "third.pdf", path: "/books/third.pdf", bytes: pdfBytes!.slice() }, undefined, "new");
    await until(() => pageTitle() === "third.pdf — Clio", "Ctrl+T did not open the PDF");
    await until(() => screen.kind === "shell", "the new PDF was not swapped in");
    check(shellReadies.at(-1)?.painted, "Ctrl+T: the swap came before the PDF painted");
    return { replaced: id, kept: three };
  },
  // With no tab open, the idle screen goes for an EPUB tab and comes back when it closes.
  async "H3 the idle screen leaves for an EPUB tab and comes back"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await until(idleArt, "the idle screen did not show at start");
    // The idle screen stays on screen until the reader is swapped in.
    holdReady = Promise.withResolvers();
    await openEpub("hosted-four.epub");
    await sleep(400);
    check(idleArt() && screen.kind === "shell", "the idle screen went before the swap");
    // The empty reader under it stays too (with the art off it is what shows): no blank shell.
    check(document.querySelector('.workspace-slot[data-shown="true"] .document-viewport'), "the empty reader went before the swap");
    holdReady.resolve(); holdReady = null;
    await until(() => readerOnScreen(sessionFor("hosted-four.epub")!), "the reader was not swapped in");
    // Then the art crossfades out over the book, as over a PDF's first page:
    // the page under it shows through (html and body transparent) as it fades.
    const host = document.querySelector<HTMLElement>(".idle-screen-host")!;
    const swappedAt = performance.now();
    await until(() => host.style.opacity === "0" && host.style.transition.includes("opacity"), "the art did not crossfade over the EPUB");
    check(idleArt() && getComputedStyle(document.documentElement).backgroundColor === "rgba(0, 0, 0, 0)"
      && getComputedStyle(document.body).backgroundColor === "rgba(0, 0, 0, 0)", "the book did not show through the fading art");
    await until(() => !idleArt(), "the idle screen stayed under the EPUB", 5000);
    const faded = performance.now() - swappedAt;
    check(faded >= IDLE_CROSSFADE_MS * 0.6, `the art went in ${Math.round(faded)} ms, not crossfading`);
    await until(() => !document.querySelector(".workspace-slot"), "the empty reader stayed mounted after the swap");
    destroyReader(readers.get(sessionFor("hosted-four.epub")!)!);
    await until(idleArt, "the idle screen did not come back after the EPUB closed", 5000);
    return { back: true };
  },
  // At most two EPUB readers stay awake; an EPUB tab wakes only when shown,
  // at the snapshot its reader left when it slept.
  async "H4 EPUB tabs sleep past two and wake at their snapshot when shown"() {
    check(capturedEpub, "needs the captured snapshot");
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    drainSnapshot = capturedEpub;
    const live = () => [...readers.values()].filter(reader => reader.live && reader.committed).length;
    const firstCall = calls.length;
    const creates = () => calls.slice(firstCall).filter(call => call.command === "create_epub_session");
    try {
      await openEpub("sleep-a.epub");
      const a = sessionFor("sleep-a.epub")!;
      await read(a);
      await openEpub("sleep-b.epub", "new");
      await read(sessionFor("sleep-b.epub")!);
      await openEpub("sleep-c.epub", "new");
      await read(sessionFor("sleep-c.epub")!);
      await until(() => !readers.get(a)?.live, "a third EPUB tab did not put the first to sleep");
      check(live() === 2, `${live()} EPUB readers awake`);
      check(forcedRetirements(a).length === 1, "the sleeping reader's snapshot was not collected");
      await sleep(300);
      check(creates().length === 3, "a sleeping EPUB tab woke in the background");
      // Shown again, it wakes in the main window at the snapshot it left.
      await tabKey("1");
      await until(() => creates().length === 4, "the sleeping EPUB tab did not wake when shown");
      const woke = creates().at(-1)!;
      check(woke.args.canonicalPath === "/books/sleep-a.epub", `woke ${JSON.stringify(woke.args)}`);
      check(JSON.stringify(woke.args.snapshot) === JSON.stringify(capturedEpub), "the woken reader did not get its snapshot");
      const again = sessionFor("sleep-a.epub")!;
      await until(() => lastShown() === again, "the woken reader was not shown");
      await until(() => live() === 2, `${live()} EPUB readers awake after the wake`);
      return { woke: again };
    } finally { drainSnapshot = null; }
  },
  // EPUB wake pictures (as a sleeping PDF tab's): a reader leaving the awake
  // set leaves a picture, which is the shell's page while its tab wakes; keys
  // pressed meanwhile reach the reader once it is on screen. A picture taken
  // with other EPUB preferences is not shown: the current document stays.
  async "H7 an EPUB tab is named by its book's title, and its tile is its cover, else its page"() {
    readerBackend = null;
    root?.unmount(); root = null; listeners.clear();
    await mountApp();
    await initGlobalSettings();
    const tiles = () => calls.filter(call => call.command === "capture_epub_tab" && call.args.thumb);
    // The tile shown for tab number `n` (1-based) while Ctrl+Tab previews show, as its centre pixel.
    const tilePixel = async (n: number) => {
      const image = document.querySelectorAll<HTMLImageElement>(".tab-tiles .tab-tile img")[n - 1];
      if (!image) return null;
      await image.decode().catch(() => undefined);
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return [...context.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data].join();
    };
    try {
      await openEpub("covered.epub");
      const covered = sessionFor("covered.epub")!;
      await read(covered);
      // Its title arrives after the tab exists: the footer, window title and lists use it.
      emit("epub-tab-event", { sessionId: covered, event: { kind: "title", title: "The Idiot.epub" } });
      await until(() => document.title === "The Idiot.epub — Clio", () => `the window title is "${document.title}"`);
      // Its cover (blue, 2 × 3): the tile shows it, and no page picture is taken for it.
      const blue = btoa(String.fromCharCode(...Array.from({ length: 2 * 3 * 4 }, (_, index) => [20, 40, 220, 255][index % 4]!)));
      emit("epub-tab-event", { sessionId: covered, event: { kind: "cover", width: 2, height: 3, pixels: blue } });
      await openEpub("pages.epub", "new");
      const pages = sessionFor("pages.epub")!;
      await read(pages);
      check(tiles().every(call => call.args.sessionId !== covered), "a page tile was taken for a book with a cover");
      // No cover: its page is taken as its tile, without anything waiting for it.
      holdTile = Promise.withResolvers();
      emit("epub-tab-event", { sessionId: pages, event: { kind: "no_cover" } });
      await until(() => tiles().some(call => call.args.sessionId === pages), "no page tile was asked for a book without a cover");
      const asked = tiles().find(call => call.args.sessionId === pages)!.args.thumb as { width: number; height: number; skipBottom: number };
      check(asked.width > asked.height && asked.skipBottom > 0 && asked.skipBottom <= 500, `tile asked ${JSON.stringify(asked)}`);
      // Ctrl+Tab while that capture is held: the previews show at once, the waiting tab as its title card.
      emit("epub-tab-event", { sessionId: pages, event: { kind: "relative", direction: 1 } });
      await until(() => document.querySelector('.tab-tiles[data-visible="true"]'), "the previews did not show while a capture was slow");
      await until(async () => (await tilePixel(1)) !== null, "the covered tab has no tile");
      const coverPixel = await tilePixel(1);
      check(coverPixel === "20,40,220,255", `the covered tab's tile shows ${coverPixel}`);
      const cardPixel = await tilePixel(2);
      check(cardPixel !== "200,30,30,255", "the page tile showed before it was taken");
      // The capture lands: the open previews show the page at once.
      holdTile.resolve(); holdTile = null;
      let pagePixel: string | null = null;
      await until(async () => (pagePixel = await tilePixel(2)) === "200,30,30,255", () => `the page tile did not show: ${pagePixel}`);
      emit("epub-tab-event", { sessionId: pages, event: { kind: "cancel" } });
      // A broken cover (wrong length) is no cover: the page is taken instead.
      const before = tiles().length;
      emit("epub-tab-event", { sessionId: pages, event: { kind: "cover", width: 4, height: 4, pixels: blue } });
      await until(() => tiles().length > before, "a broken cover did not fall back to the page");
      return { coverPixel, pagePixel };
    } finally { holdTile?.resolve(); holdTile = null; }
  },
  async "H6 a sleeping EPUB tab held in Ctrl+Tab starts to wake, and only two stay awake"() {
    readerBackend = null;
    root?.unmount(); root = null; listeners.clear();
    await mountApp();
    await initGlobalSettings();
    capturePixels = true;
    const live = () => [...readers.values()].filter(reader => reader.live).length;
    const creates = (name: string) => calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === `/books/${name}`).length;
    try {
      await openEpub("pre-a.epub");
      const a = sessionFor("pre-a.epub")!;
      await read(a);
      await openEpub("pre-b.epub", "new");
      await read(sessionFor("pre-b.epub")!);
      await openEpub("pre-c.epub", "new");
      const c = sessionFor("pre-c.epub")!;
      await read(c);
      await until(() => !readers.get(a)?.live && live() === 2, "a third EPUB tab did not put the first to sleep");
      // Its picture is kept decoded, ready to show at once.
      await until(() => [...livePicturesForTests()].some(picture => picture.decoded), "the last tab left kept no decoded picture");
      // Ctrl+Tab from the reader: the first tab (asleep) is selected; a tap does not wake it.
      const before = creates("pre-a.epub");
      emit("epub-tab-event", { sessionId: c, event: { kind: "relative", direction: 1 } });
      await sleep(PREWAKE_DELAY_MS + 200);
      check(creates("pre-a.epub") === before + 1, `held on its tile, the sleeping tab did not start to wake (${creates("pre-a.epub") - before})`);
      check(pageTitle() === "pre-c.epub — Clio", "the selection changed the active tab");
      // Escape: the reader built for it goes, and two readers stay.
      emit("epub-tab-event", { sessionId: c, event: { kind: "cancel" } });
      await until(() => live() === 2, `${live()} readers stayed after Escape`);
      check(!readers.get(sessionFor("pre-a.epub")!)?.live, "the cancelled tab stayed awake");
      // Held again and released on it: the reader built ahead is its tab's, with no second build.
      emit("epub-tab-event", { sessionId: c, event: { kind: "relative", direction: 1 } });
      await until(() => creates("pre-a.epub") === before + 2, "the second hold did not start to wake the tab");
      const early = [...readers.entries()].filter(([, reader]) => reader.live).map(([id]) => id).find(id => id !== c && id !== sessionFor("pre-b.epub"))!;
      emit("epub-tab-event", { sessionId: c, event: { kind: "ctrl_up" } });
      await until(() => readerOnScreen(early), "the reader built ahead was not shown");
      check(creates("pre-a.epub") === before + 2, "releasing on the tab built a second reader");
      await until(() => live() === 2, `${live()} readers stayed awake after the switch`);
      return { early };
    } finally { capturePixels = false; holdCreate?.resolve(); holdCreate = null; }
  },
  // The page and its footer change together, once, and neither is ever blank.
  async "H8 the footer stays with the page on screen, and Ctrl+W shows the next tab at once"() {
    readerBackend = null;
    root?.unmount(); root = null; listeners.clear();
    await mountApp();
    await initGlobalSettings();
    capturePixels = true;
    /** The title a person sees: the text, only if no other layer covers it (`footerShown` cannot tell). */
    const seenTitle = () => {
      const footer = document.querySelector<HTMLElement>(".tab-footer")!;
      if (footer.hidden) return null;
      const box = footer.getBoundingClientRect();
      footer.style.pointerEvents = "auto";
      const top = document.elementFromPoint(box.left + 4, box.top + box.height / 2);
      footer.style.pointerEvents = "";
      return top && footer.contains(top) ? footer.querySelector(".tab-title")!.textContent : `covered by ${top?.className}`;
    };
    const pictureFooter = () => document.querySelector('.epub-wake-picture[data-shown="true"] .status-document')?.textContent ?? null;
    const locate = (id: string, progress: number) => emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress, own_footer: false, input: false } });
    try {
      await openEpub("eight-a.epub");
      const a = sessionFor("eight-a.epub")!;
      await until(() => readerOnScreen(a), "the first book was not shown");
      locate(a, 7); await read(a);
      // From one reader to the next: the next one's footer is drawn before its page is swapped in, not after.
      await openEpub("eight-b.epub", "new");
      const b = sessionFor("eight-b.epub")!;
      await until(() => readerOnScreen(b), "the second book was not shown");
      const turned = arrivals.find(arrival => arrival.session === b);
      check(turned?.onScreen === a && turned.title?.startsWith("eight-b"), `the footer did not turn with the page: ${JSON.stringify(arrivals)}`);
      locate(b, 8); await read(b);
      await openEpub("eight-c.epub", "new");
      const c = sessionFor("eight-c.epub")!;
      await until(() => readerOnScreen(c), "the third book was not shown");
      locate(c, 9); await read(c);
      await until(() => !readers.get(a)?.live && livePicturesForTests().size === 1, "the first tab did not go to sleep with a picture");
      // It wakes: over its picture the footer has its title, uncovered, and its place in the book.
      capturePixels = false;
      holdCreate = Promise.withResolvers();
      await tabKey("1");
      await until(() => pictureFooter() !== null, "the picture was not shown");
      check(seenTitle()?.startsWith("eight-a"), `the title over the picture: ${seenTitle()}`);
      check(pictureFooter() === "7 %", `the place over the picture: ${pictureFooter()}`);
      // Left for a sleeping tab with no picture before it woke: the picture and its footer stay, nothing else shows.
      await until(() => !readers.get(b)?.live, "the second tab stayed awake");
      await tabKey("2");
      await until(() => document.title === "eight-b.epub — Clio", "the second tab was not made active");
      await sleep(200);
      check(pictureFooter() === "7 %" && seenTitle() === "Opening eight-b…", `the page left did not stay, the footer saying what is opening: ${pictureFooter()} ${seenTitle()}`);
      holdCreate.resolve(); holdCreate = null;
      await until(() => sessionFor("eight-b.epub") !== b && readerOnScreen(sessionFor("eight-b.epub")!), "the second tab did not wake");
      await until(() => !document.querySelector(".epub-wake-picture") && seenTitle()?.startsWith("eight-b"), "the picture stayed over the woken book");
      // Ctrl+W: the tab goes at once; its reader is retired (drained, then ended) afterwards.
      const again = sessionFor("eight-b.epub")!, closing = readers.get(again)!;
      closing.save = Promise.withResolvers();
      emit("epub-tab-event", { sessionId: again, event: { kind: "close" } });
      await until(() => document.title !== "eight-b.epub — Clio", "Ctrl+W did not close the tab");
      await until(() => named("retire_epub_session", again).some(call => call.args.drain), "the closed reader was not asked to save its place");
      await sleep(200);
      check(closing.live && !closing.saved && forcedRetirements(again).length === 0, "the closed reader ended before its place was saved");
      closing.save.resolve();
      await until(() => closing.saved && !closing.live && forcedRetirements(again).length === 1, "the closed reader did not end after saving");
      // Until the swap the closed tab's reader has the keyboard: a key pressed at once after Ctrl+W is not lost.
      await openEpub("eight-quick.epub", "new");
      for (const second of ["reopen_closed_tab", "close"]) {
        const quick = sessionFor("eight-quick.epub")!;
        await until(() => readerOnScreen(quick), "the tab to close was not shown");
        holdReady = Promise.withResolvers(); holdShellReady = Promise.withResolvers();
        emit("epub-tab-event", { sessionId: quick, event: { kind: "close" } });
        await until(() => pageTitle() !== "eight-quick.epub — Clio", "Ctrl+W did not close the tab");
        const next = pageTitle();
        check(readerOnScreen(quick), "the closed tab's reader had already left the screen");
        emit("epub-tab-event", { sessionId: quick, event: { kind: second } });
        await until(() => second === "close" ? pageTitle() !== next : pageTitle() === "eight-quick.epub — Clio", `${second} right after Ctrl+W was lost`);
        holdReady.resolve(); holdReady = null; holdShellReady.resolve(); holdShellReady = null;
      }
      // Also when its message arrives just after the swap.
      await openEpub("eight-late.epub", "new");
      const late = sessionFor("eight-late.epub")!;
      await until(() => readerOnScreen(late), "the tab to close was not shown");
      emit("epub-tab-event", { sessionId: late, event: { kind: "close" } });
      await until(() => pageTitle() !== "eight-late.epub — Clio" && !readerOnScreen(late), "the closed tab's reader stayed on screen");
      emit("epub-tab-event", { sessionId: late, event: { kind: "reopen_closed_tab" } });
      await until(() => pageTitle() === "eight-late.epub — Clio", "Ctrl+Shift+T that arrived after the swap was lost");
      return { arrivals: arrivals.length };
    } finally { capturePixels = false; holdCreate?.resolve(); holdCreate = null; holdReady?.resolve(); holdReady = null; holdShellReady?.resolve(); holdShellReady = null; }
  },
  async "H5 a sleeping EPUB tab shows its picture until its reader is ready"() {
    readerBackend = null;
    // Apps of earlier cases still listen (they ask for their own readers): only this one may.
    root?.unmount(); root = null; listeners.clear();
    await mountApp();
    await initGlobalSettings();
    capturePixels = true;
    const h5Start = calls.length;
    const diag = () => JSON.stringify({ screen, log: calls.slice(h5Start).filter(call => ["show_main_view", "create_epub_session", "retire_epub_session", "capture_epub_tab", "commit_epub_session"].includes(call.command)).map(call => `${Math.round(call.at)} ${call.command} ${JSON.stringify(call.args).slice(0, 120)}`), picture: !!document.querySelector(".epub-wake-picture"), title: pageTitle() });
    const pressPageDown = () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", code: "PageDown", bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "PageDown", code: "PageDown", bubbles: true }));
    };
    try {
      await openEpub("pic-a.epub");
      const a = sessionFor("pic-a.epub")!;
      await read(a);
      await openEpub("pic-b.epub", "new");
      await read(sessionFor("pic-b.epub")!);
      await openEpub("pic-c.epub", "new");
      await read(sessionFor("pic-c.epub")!);
      await until(() => !readers.get(a)?.live, "a third EPUB tab did not put the first to sleep");
      const captured = calls.findIndex(call => call.command === "capture_epub_tab" && call.args.sessionId === a);
      const retired = calls.findIndex(call => call.command === "retire_epub_session" && call.args.sessionId === a);
      check(captured >= 0 && captured < retired, "the picture was not taken before the reader retired");
      await until(() => livePicturesForTests().size === 1, "the sleeping tab kept no picture");
      // Shown again: its picture is the shell's page at once, until its reader is ready.
      holdCreate = Promise.withResolvers();
      await tabKey("1");
      await until(() => screen.kind === "shell" && document.querySelector(".epub-wake-picture canvas"), () => `the picture was not shown while the tab woke: ${diag()}`);
      check(lastShown() === null, "the shell did not ask to show its picture");
      check(shellReadies.at(-1)?.painted, "the picture was swapped in before it was drawn");
      const canvas = document.querySelector<HTMLCanvasElement>(".epub-wake-picture canvas")!;
      const pixel = [...canvas.getContext("2d")!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data];
      check(pixel.join() === "200,30,30,255", `the picture shows ${pixel.join()}`);
      check(pageTitle() === "pic-a.epub — Clio" && footerShown(), "the waking tab has no footer over its picture");
      // Keys pressed now wait for the book; tab keys still work (none pressed here).
      pressPageDown(); pressPageDown();
      await sleep(60);
      check(screen.kind === "shell" && document.querySelector(".epub-wake-picture"), "the picture went before the reader was ready");
      holdCreate.resolve(); holdCreate = null;
      await until(() => sessionFor("pic-a.epub") !== a, "the sleeping tab got no new reader");
      const again = sessionFor("pic-a.epub")!;
      await until(() => readerOnScreen(again), () => `the woken reader was not swapped in: ${diag()}`);
      await until(() => calls.some(call => call.command === "show_main_view" && call.args.target === again && call.args.keys), "the keys pressed meanwhile were not passed on");
      const passed = calls.find(call => call.command === "show_main_view" && call.args.target === again && call.args.keys)!.args as { target: string; keys: { key: string }[] };
      check(passed.target === again && passed.keys.length === 2 && passed.keys.every(key => key.key === "PageDown"), `passed on ${JSON.stringify(passed)}`);
      await until(() => !document.querySelector(".epub-wake-picture"), "the picture stayed after the swap");
      // The woken tab's picture is freed; the tab that went to sleep for it left one.
      await until(() => livePicturesForTests().size === 1, `${livePicturesForTests().size} pictures kept after the wake`);
      await read(again);
      // Other EPUB preferences: the picture no longer fits, so the current document stays until the reader is ready.
      emit("epub-preferences-saved", { version: 1, theme: "sepia" });
      holdCreate = Promise.withResolvers();
      const before = shownCalls().length;
      await tabKey("2");
      await sleep(300);
      check(!document.querySelector(".epub-wake-picture"), "a picture taken with other preferences was shown");
      check(shownCalls().slice(before).every(call => call.target !== null) && readerOnScreen(again), "the current document did not stay on screen");
      holdCreate.resolve(); holdCreate = null;
      await until(() => readerOnScreen(sessionFor("pic-b.epub")!), "the tab with a stale picture did not wake");
      await until(() => livePicturesForTests().size === 1, `${livePicturesForTests().size} pictures kept: the stale one was not freed`);
      // The workspace going away frees every picture.
      (root as Root | null)?.unmount(); root = null;
      check(livePicturesForTests().size === 0, `${livePicturesForTests().size} pictures outlived the workspace`);
      return { pixel };
    } finally { capturePixels = false; holdReady = null; holdCreate?.resolve(); holdCreate = null; }
  },
  // R3: the reader is ready before the shell commits its session. Highlights
  // and a bookmark made before commit wait for the commit signal on the
  // reader's channel; nothing polls or reaches the uncommitted session.
  async "R3 reader waits for the commit signal instead of polling"() {
    root?.unmount(); root = null;
    let channel: { id: number } | undefined;
    let ready = false, committed = false, listed = 0;
    const rejected: string[] = [];
    const marks: unknown[] = [];
    readerBackend = async (command, args) => {
      switch (command) {
        case "load_epub_session_position": return null;
        case "ready_epub_session":
          channel = Object.values(args).find((value): value is { id: number } => typeof (value as { id?: unknown } | null)?.id === "number");
          ready = true; return null;
        case "epub_highlights":
          if (!committed) { rejected.push(`highlights:${args.action}`); throw "Uncommitted EPUB session"; }
          if (args.action === "list") listed++;
          return args.action === "authorize" ? { authorized: true } : { records: [], changed: false };
        case "epub_bookmarks":
          if (!committed) { rejected.push(`bookmarks:${args.action}`); throw "Uncommitted EPUB session"; }
          if (args.action === "add") marks.push(args.cfi);
          return { records: marks.map((cfi, index) => ({ id: String(index), cfi, cfiModel: "foliate-html-v1", label: "Mark" })), changed: args.action === "add" };
        default: return null;
      }
    };
    root = createRoot(document.getElementById("root")!);
    root.render(<StrictMode><FoliateReader sessionId="10" /></StrictMode>);
    await until(() => ready && document.querySelector(".epub-status"), "reader did not become ready");
    check(channel, "reader registered no channel with ready_epub_session");
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true }));
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "m", bubbles: true }));
    await sleep(1500);
    committed = true;
    callbacks.get(channel.id)?.({ message: "committed", index: 0 });
    await until(() => marks.length === 1, `bookmark made before commit was not saved after commit (rejected: ${rejected.join(",") || "none"})`, 3000);
    await until(() => listed >= 1, "highlights did not load after commit", 3000);
    check(rejected.length === 0, `reader called the uncommitted session: ${rejected.join(",")}`);
    return { listed, marks: marks.length };
  },
  // Alt held: the tab list stays up through every switch until Alt is released, and never after.
  async "H9 a held Alt keeps the tab list through switches between a PDF, awake and sleeping EPUBs"() {
    readerBackend = null;
    root?.unmount(); root = null; listeners.clear();
    await mountApp();
    await initGlobalSettings();
    capturePixels = true;
    const mode = () => document.querySelector<HTMLElement>(".tab-footer")?.dataset.mode ?? "none";
    const alt = (type: "keydown" | "keyup") => window.dispatchEvent(new KeyboardEvent(type, { key: "Alt", code: "AltLeft", altKey: type === "keydown", bubbles: true, cancelable: true }));
    const altNumber = (digit: number) => window.dispatchEvent(new KeyboardEvent("keydown", { key: String(digit), code: `Digit${digit}`, altKey: true, bubbles: true, cancelable: true }));
    /** Every mode the footer showed while `run` ran. */
    const modes = async (run: () => Promise<unknown>) => {
      const seen = new Set([mode()]);
      const observer = new MutationObserver(() => seen.add(mode()));
      observer.observe(document.getElementById("root")!, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-mode"] });
      await run(); observer.disconnect();
      return [...seen].join();
    };
    const active = (name: string) => until(() => document.title === `${name} — Clio`, `${name} was not made active`);
    const names = ["alt-a.epub", "alt-b.epub", "alt-c.epub"];
    const awake = () => names.filter(name => readers.get(sessionFor(name)!)?.live);
    const shown = (name: string) => until(() => screen.kind !== "shell" && screen.session === sessionFor(name), `${name} was not shown`);
    try {
      await openPdf("alt.pdf");
      for (const name of names) { await openEpub(name, "new"); await until(() => readerOnScreen(sessionFor(name)!), `${name} was not shown`); await read(sessionFor(name)!); }
      await until(() => awake().length === 2, "no EPUB tab went to sleep");
      // Pressed in the reader, which forwards it; the shell then has the keyboard.
      emit("epub-tab-event", { sessionId: sessionFor("alt-c.epub")!, event: { kind: "alt_down" } });
      await until(() => mode() === "list" && screen.kind === "chrome", "Alt did not show the list");
      const seen = await modes(async () => {
        for (const digit of [3, 2, 4, 1, 3, 2, 1, 4]) {
          const name = digit === 1 ? "alt.pdf" : names[digit - 2]!;
          altNumber(digit); await active(name);
          if (digit === 1) await until(() => screen.kind === "shell", "the PDF was not shown"); else await shown(name);
          await sleep(250);
        }
      });
      check(seen === "list", `the footer showed ${seen} while Alt was held`);
      alt("keyup");
      await until(() => mode() !== "list" && screen.kind === "reader", "releasing Alt left the list up");
      // Pressed over a PDF: the list goes on over an EPUB, whose reader does not take the keyboard yet.
      emit("epub-tab-event", { sessionId: sessionFor("alt-c.epub")!, event: { kind: "number", digit: 1 } });
      await until(() => screen.kind === "shell", "the PDF was not shown");
      alt("keydown");
      await until(() => mode() === "list", "Alt over a PDF did not show the list");
      check(await modes(async () => { altNumber(4); await active("alt-c.epub"); await shown("alt-c.epub"); await sleep(250); }) === "list", "the list went between a PDF and an EPUB");
      check(screen.kind === "chrome", "the reader took the keyboard while Alt was held");
      alt("keyup");
      await until(() => mode() !== "list" && screen.kind === "reader", "releasing Alt over the EPUB left the list up");
      // Released in the middle of a switch to a sleeping tab: seen by the shell, or forwarded by the reader before.
      for (const release of ["shell", "reader"]) {
        const from = (screen as { session: string }).session;
        emit("epub-tab-event", { sessionId: from, event: { kind: "alt_down" } });
        await until(() => mode() === "list" && screen.kind === "chrome", "Alt did not show the list again");
        const asleep = names.find(name => !awake().includes(name))!;
        holdCreate = Promise.withResolvers();
        altNumber(names.indexOf(asleep) + 2); await active(asleep);
        if (release === "shell") alt("keyup"); else emit("epub-tab-event", { sessionId: from, event: { kind: "alt_up" } });
        await until(() => mode() !== "list", `released in the ${release} mid-switch, the list stayed`);
        holdCreate.resolve(); holdCreate = null;
        await until(() => readerOnScreen(sessionFor(asleep)!), `${asleep} did not wake`);
        check(mode() !== "list", "the list came back after the switch");
      }
      // The window loses focus: no release will come. The shell sees it only while it has the keyboard; the window's event always tells.
      for (const lose of [() => window.dispatchEvent(new Event("blur")), () => emit("tauri://blur", null)]) {
        emit("epub-tab-event", { sessionId: (screen as { session: string }).session, event: { kind: "alt_down" } });
        await until(() => mode() === "list" && screen.kind === "chrome", "Alt did not show the list a last time");
        lose();
        await until(() => mode() !== "list" && screen.kind === "reader", "the list stayed after the window lost focus");
      }
      return { seen };
    } finally { capturePixels = false; holdCreate?.resolve(); holdCreate = null; }
  },
  // A reader drains only after its picture, about a second after its tab was left. A tab shown
  // again before that must open at the saved position (no snapshot), never at its previous sleep's.
  async "H10 a tab shown again before its reader drained does not wake at an older snapshot"() {
    const { old, creates, awake, show } = await sleptOnce("late");
    try {
      // Read further, then left for B, then for C, which puts it to sleep again while C wakes.
      await show(2);
      await until(() => !awake(3), "C did not go to sleep");
      drainSnapshot = { ...old, search: { query: "Second sleep", active: 0 } };
      const left = sessionFor("late-a.epub")!;
      check(awake(1), "A was asleep before C was shown");
      const held = holdCreate = Promise.withResolvers<void>();
      const count = creates("late-a.epub").length;
      await tabKey("3");
      await until(() => document.title === "late-c.epub — Clio", "C was not made active");
      await sleep(300);
      check(readers.get(left)?.live, "A's reader had already drained");
      await tabKey("1");
      await until(() => creates("late-a.epub").length === count + 1, "A did not start to wake");
      const early = creates("late-a.epub").at(-1)!.args.snapshot;
      check(early === null, `A woke at an older snapshot: ${JSON.stringify(early)}`);
      await sleep(600);
      held.resolve(); holdCreate = null;
      // The old reader's snapshot comes only now, with the newer reader live: it is not A's place any more.
      await until(() => !readers.get(left)?.live && forcedRetirements(left).length === 1, "A's old reader did not retire");
      const newer = sessionFor("late-a.epub")!;
      await until(() => newer !== left && readerOnScreen(newer), "A was not shown again");
      await read(newer);
      await sleep(100);
      drainSnapshot = null;
      await show(2); await show(3);
      await until(() => !readers.get(newer)?.live && forcedRetirements(newer).length === 1, "A did not go to sleep a third time");
      await show(1);
      const last = creates("late-a.epub").at(-1)!.args.snapshot;
      check(last === null, `the old reader's late snapshot was kept: ${JSON.stringify(last)}`);
      return { creates: creates("late-a.epub").length };
    } finally { holdCreate?.resolve(); holdCreate = null; drainSnapshot = null; }
  },
  async "H11 a tab closed and reopened before its reader drained does not open at an older snapshot"() {
    const { creates } = await sleptOnce("shut");
    try {
      const left = sessionFor("shut-a.epub")!, closing = readers.get(left)!;
      const count = creates("shut-a.epub").length;
      closing.save = Promise.withResolvers();
      emit("epub-tab-event", { sessionId: left, event: { kind: "close" } });
      await until(() => pageTitle() !== "shut-a.epub — Clio", "Ctrl+W did not close A");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "T", code: "KeyT", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
      await until(() => creates("shut-a.epub").length === count + 1, "Ctrl+Shift+T did not reopen A");
      check(closing.live && !closing.saved, "A's reader had already drained");
      const early = creates("shut-a.epub").at(-1)!.args.snapshot;
      check(early === null, `A reopened at an older snapshot: ${JSON.stringify(early)}`);
      closing.save.resolve();
      await until(() => !closing.live, "the closed reader did not end");
      return { reopened: sessionFor("shut-a.epub")! };
    } finally { drainSnapshot = null; }
  },
  // A sleeping EPUB tab is shown before its reader is built: a tab passed on
  // the way builds none, and what is pressed meanwhile is for the tab chosen.
  async "H12 a tab passed on the way builds no reader, and Ctrl+W and keys go to the tab chosen"() {
    const { creates, awake } = await sleptOnce("pass");
    const windowKey = (key: string, ctrlKey = false, shiftKey = false) => {
      const event = new KeyboardEvent("keydown", { key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, ctrlKey, shiftKey, bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      window.dispatchEvent(new KeyboardEvent("keyup", { key, ctrlKey, shiftKey, bubbles: true }));
      return event.defaultPrevented;
    };
    const b = "pass-b.epub", passedOn = () => calls.filter(call => call.command === "show_main_view" && (call.args.keys as unknown[] | undefined)?.length);
    try {
      const a = sessionFor("pass-a.epub")!;
      const built = creates(b).length;
      await tabKey("2");
      await tabKey("1");
      await sleep(WAKE_DELAY_MS + 200);
      check(creates(b).length === built && !awake(2), "a tab passed on the way was woken");
      check(readerOnScreen(a), "the tab returned to is not on screen");
      // The reader on screen still has the keyboard: its Ctrl+W is for the tab just chosen.
      await tabKey("2");
      check(pageTitle() === `${b} — Clio` && readerOnScreen(a), "the second tab was not chosen over the first one's page");
      emit("epub-tab-event", { sessionId: a, event: { kind: "close" } });
      await until(() => pageTitle() !== `${b} — Clio`, "Ctrl+W did not close the tab chosen");
      await sleep(WAKE_DELAY_MS + 200);
      check(readers.get(a)?.live && creates(b).length === built, "Ctrl+W closed the tab left, or the closed tab was woken");
      // Over a PDF tab's page, with no picture of the waking tab: the shell has the keyboard.
      await window.__retirementApp.open({ kind: "pdf", path: "/books/pass.pdf", name: "pass.pdf", bytes: (pdfBytes ??= new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer())).slice() }, undefined, "new");
      await until(() => pageTitle() === "pass.pdf — Clio" && screen.kind === "shell", "the PDF tab was not shown");
      holdCreate = Promise.withResolvers();
      windowKey("T", true, true);
      await until(() => pageTitle() === `${b} — Clio`, "the closed tab was not reopened");
      check(windowKey("w", true), "Ctrl+W was not taken while the tab woke");
      await until(() => pageTitle() !== `${b} — Clio`, "Ctrl+W did nothing while the tab woke");
      holdCreate.resolve(); holdCreate = null;
      if (pageTitle() !== "pass.pdf — Clio") await tabKey("3"); // A, C, the PDF.
      await until(() => pageTitle() === "pass.pdf — Clio" && screen.kind === "shell", "the PDF tab was not shown again");
      const before = passedOn().length;
      windowKey("T", true, true);
      await until(() => pageTitle() === `${b} — Clio`, "the closed tab was not reopened again");
      check(windowKey("PageDown"), "a page key was not kept for the waking tab");
      await until(() => readerOnScreen(sessionFor(b)!), "the reopened tab did not wake");
      await until(() => passedOn().length === before + 1, "the page key was not passed on");
      return { built };
    } finally { holdCreate?.resolve(); holdCreate = null; }
  },
  // A wake under way outlives a quick look at another tab, and the picker, whose request ends it.
  async "H13 a waking tab keeps its picture and keys when chosen again, and wakes after the picker"() {
    const names = ["a", "b", "c"].map(letter => `again-${letter}.epub`), a = names[0]!, c = names[2]!;
    /** Three EPUB tabs, C shown and A asleep with a picture. Returns the reader A had. */
    const fresh = async () => {
      await portalApp();
      capturePixels = true;
      sessionsByPath.clear();
      for (const [index, name] of names.entries()) {
        await openEpub(name, index ? "new" : "replace");
        await until(() => readerOnScreen(sessionFor(name)!), `${name} was not shown`);
        await read(sessionFor(name)!);
      }
      await until(() => !readers.get(sessionFor(a)!)?.live && livePicturesForTests().size === 1, "A did not go to sleep with a picture");
      await sleep(400);
      return sessionFor(a)!;
    };
    const pageDown = () => {
      const event = new KeyboardEvent("keydown", { key: "PageDown", code: "PageDown", bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const passed = (from: number) => calls.slice(from).filter(call => call.command === "show_main_view" && (call.args.keys as unknown[] | undefined)?.length).map(call => `${call.args.target}:${(call.args.keys as unknown[]).length}`).join();
    const woke = (old: string) => sessionFor(a) !== old && readerOnScreen(sessionFor(a)!);
    const pdfReaders = () => document.querySelectorAll("[data-slot-key]").length;
    const seen: string[] = [];
    try {
      // Away and back while A waits to be built, and while it is.
      for (const [when, first, builds] of [["waiting", 1, 1], ["being built", WAKE_DELAY_MS + 150, 1]] as const) {
        const old = await fresh(), from = calls.length;
        holdCreate = Promise.withResolvers();
        await tabKey("1"); await sleep(first);
        await tabKey("3"); await tabKey("1");
        await until(() => screen.kind === "shell" && document.querySelector('.epub-wake-picture[data-shown="true"] canvas'), `chosen again while ${when}, A does not show its picture`);
        check(shellReadies.at(-1)?.painted, `${when}: the picture was swapped in before it was drawn`);
        check(pageDown(), `${when}: a page key was not kept`);
        await sleep(WAKE_DELAY_MS + 100);
        holdCreate.resolve(); holdCreate = null;
        await until(() => woke(old), `${when}: A did not wake`);
        await until(() => passed(from) === `${sessionFor(a)}:1`, () => `${when}: passed on ${passed(from)}`);
        check(count("create_epub_session", from) === builds, `${when}: ${count("create_epub_session", from)} readers were built`);
      }
      // Ctrl+T while A waits, and while it is built; the picker is cancelled, or its book fails.
      for (const [when, wait, answer] of [["waiting", 1, null], ["being built", WAKE_DELAY_MS + 150, null], ["a failed open", 1, "/books/none.epub"]] as const) {
        const old = await fresh(), from = calls.length;
        if (wait > 1) holdCreate = Promise.withResolvers();
        await tabKey("1"); await sleep(wait);
        await press("t");
        holdCreate?.resolve(); holdCreate = null;
        await sleep(WAKE_DELAY_MS + 150);
        const begun = count("begin_epub_acquisition", from);
        check(!woke(old) && begun === 2, `${when}: the picker's request was replaced while it was open (${begun})`);
        check(pageDown(), `${when}: a page key was not kept`);
        if (answer) failCreate = answer;
        portal!.resolve(answer ? { status: "picked", path: answer } : { status: "cancelled" });
        if (answer) {
          // The message shows over A, awake, until it is dismissed.
          await until(() => sessionFor(a) !== old && screen.kind === "chrome" && screen.session === sessionFor(a), `${when}: A did not wake under the message`);
          check(document.body.textContent?.includes('Could not open "none.epub"'), "the wake took the error away");
          await key("Escape");
        }
        await until(() => woke(old), `${when}: A stayed on its picture after the picker`);
        await until(() => passed(from).endsWith(`${sessionFor(a)}:1`), () => `${when}: passed on ${passed(from)}`);
        seen.push(when);
      }
      // A PDF picked while A wakes opens, and A is not built; one that fails after it was handed over leaves A to wake.
      for (const [when, wait, letter, fails] of [
        ["Ctrl+T, waiting", 1, "t", false], ["Ctrl+T, being built", WAKE_DELAY_MS + 150, "t", false], ["Ctrl+O from C's page", 1, "o", false],
        ["Ctrl+T, a failed PDF", 1, "t", true], ["Ctrl+O, a failed PDF", 1, "o", true],
      ] as const) {
        const old = await fresh(), from = calls.length, asker = sessionFor(c)!, before = pdfReaders();
        if (wait > 1) holdCreate = Promise.withResolvers();
        await tabKey("1"); await sleep(wait);
        if (letter === "t") await press("t");
        else { portal = null; emit("epub-request-open", asker); await until(() => portal, `${when}: no picker`); }
        holdCreate?.resolve(); holdCreate = null;
        await sleep(WAKE_DELAY_MS);
        if (fails) failPdf = "/books/picked.pdf";
        portal!.resolve({ status: "picked", path: "/books/picked.pdf" });
        if (fails) {
          // Escape is the message's, with A awake under it and while A's picture still shows.
          if (letter === "t") await until(() => sessionFor(a) !== old && screen.kind === "chrome" && screen.session === sessionFor(a), `${when}: A did not wake under the message`);
          await until(() => document.querySelector(".error-banner")?.textContent?.includes('Could not open "picked.pdf"'), `${when}: no message`);
          if (letter === "o") check(sessionFor(a) === old && screen.kind === "shell", `${when}: A was awake before its message`);
          await key("Escape");
          await until(() => !document.querySelector(".error-banner"), `${when}: Escape left the message`, 1000);
          await until(() => woke(old), `${when}: A stayed on its picture`);
          check(pdfReaders() === before, `${when}: the failed reader stayed (${before}, then ${pdfReaders()})`);
          failPdf = null;
        } else {
          await until(() => pageTitle() === "picked.pdf — Clio" && screen.kind === "shell" && !document.querySelector(".epub-wake-picture"), () => `${when}: the PDF did not open: "${pageTitle()}"`);
          await sleep(WAKE_DELAY_MS + 150);
          check(pageTitle() === "picked.pdf — Clio" && count("begin_epub_acquisition", from) === 2, `${when}: ${pageTitle()}, ${count("begin_epub_acquisition", from)} acquisitions`);
        }
        seen.push(when);
      }
      check(sessionFor(c), "C is gone");
      return { seen };
    } finally { holdCreate?.resolve(); holdCreate = null; failCreate = null; failPdf = null; capturePixels = false; usePortal = false; portal = null; }
  },
  // The pointer on the footer shows its tab list, and the book keeps the keyboard; a click there on
  // "Commands" opens the reader's palette.
  async "H14 the tab list under a still pointer leaves the keyboard with the book"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openEpub("commands.epub");
    const id = sessionFor("commands.epub")!;
    await until(() => readerOnScreen(id), "the reader was not shown");
    const passed = (from: number) => calls.slice(from).filter(call => call.command === "show_main_view" && (call.args.keys as unknown[] | undefined)?.length)
      .map(call => `${call.args.target}:${(call.args.keys as { key: string }[]).map(key => key.key).join("")}`).join();
    const mode = () => document.querySelector(".tab-footer")?.getAttribute("data-mode");
    const hover = (inside: boolean) => emit("epub-tab-event", { sessionId: id, event: { kind: "footer_hover", inside } });
    for (const message of [false, true]) {
      const when = message ? "over a message" : "at rest";
      emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: message, input: false } });
      hover(true);
      await until(() => mode() === "list" && document.querySelector(".epub-stand-in__footer"), `${when}: the footer's list did not show`);
      await sleep(150);
      check(readerOnScreen(id) && !chromeOver(id), `${when}: the list took the keyboard from the book`);
      hover(false);
      await until(() => mode() !== "list", `${when}: the list stayed when the pointer left`);
    }
    emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: false, input: false } });
    hover(true);
    await until(() => mode() === "list" && document.querySelector(".epub-stand-in__footer .status-commands"), "the footer's list did not come back");
    const from = calls.length;
    document.querySelector<HTMLElement>(".epub-stand-in__footer .status-commands")!.click();
    await until(() => passed(from) === `${id}::`, () => `the click did not reach the reader: ${passed(from)}`);
    await sleep(200);
    check(readerOnScreen(id) && !chromeOver(id) && passed(from) === `${id}::`, `the reader lost the keyboard, or the key came twice: ${passed(from)}`);
    return { id };
  },
  // The palette is the reader's, in its own footer: the pointer goes back to the page over the reader, and
  // the shell never sees it leave. WebKit then still calls the shell's footer hovered when it comes back.
  async "H15 the footer shows the title again when the pointer left it while the palette was open"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openEpub("left.epub");
    const id = sessionFor("left.epub")!;
    await until(() => readerOnScreen(id), "the reader was not shown");
    const mode = () => document.querySelector(".tab-footer")?.getAttribute("data-mode");
    const footer = () => document.querySelector<HTMLElement>(".epub-stand-in__footer");
    const locate = (input: boolean) => emit("epub-tab-event", { sessionId: id, event: { kind: "location", progress: 12, own_footer: input, input } });
    const move = (x: number) => footer()!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, screenX: x, screenY: 700 }));
    const enter = () => footer()!.dispatchEvent(new PointerEvent("pointerenter"));
    const palette = async (last: number) => {
      locate(true);
      await until(() => !footer(), "the shell's footer stayed under the palette");
      locate(false);
      await until(footer, "the shell's footer did not come back");
      enter(); move(last);
      await sleep(100);
    };
    locate(false);
    await until(() => footer() && mode() === "rest", () => `the title did not show at first: ${mode()}`);
    enter(); move(500); move(600);
    await until(() => mode() === "list", "a hover did not show the list");
    await palette(600);
    check(mode() === "rest", `after the palette the footer shows its ${mode()}`);
    // The pointer seen on the footer again, by the shell or by the reader, shows the list.
    move(610);
    await until(() => mode() === "list", "the pointer back on the footer did not show the list");
    await palette(610);
    check(mode() === "rest", `after the palette again the footer shows its ${mode()}`);
    emit("epub-tab-event", { sessionId: id, event: { kind: "footer_hover", inside: true } });
    await until(() => mode() === "list", "a pointer still on the footer did not show the list");
    return { id };
  },
  // The keyboard moves with the page, a moment after the tab key. Keys pressed meanwhile arrive from the book being
  // left, some just after the swap, or in the shell: they are for the tab chosen, in order, once.
  async "H16 keys pressed while the tab changes go to the tab chosen, also just after the swap"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openPdf("between.pdf");
    const names = ["between-a.epub", "between-b.epub"] as const;
    for (const name of names) { await openEpub(name, "new"); await until(() => readerOnScreen(sessionFor(name)!), `${name} was not shown`); await read(sessionFor(name)!); }
    const [a, b] = names.map(name => sessionFor(name)!) as [string, string];
    const from = (session: string, event: object) => emit("epub-tab-event", { sessionId: session, event });
    const keyOf = (name: string) => ({ kind: "key", key: name, code: name, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
    const told = (since: number) => calls.slice(since).filter(call => call.command === "show_main_view" && call.args.keys)
      .map(call => `${call.args.target}:${(call.args.keys as { key: string }[]).map(key => key.key).join(" ")}`).join();
    const place = () => document.querySelector('.workspace-slot[data-shown="true"] .status-page')?.textContent ?? "";
    // To another book that is awake: the keys wait until it has the keyboard, and it is told that it has.
    let since = calls.length;
    from(b, { kind: "number", digit: 2 }); from(b, keyOf("PageDown")); from(b, keyOf("End"));
    await until(() => readerOnScreen(a), "Ctrl+2 did not show the first EPUB");
    from(b, keyOf("PageUp"));
    await until(() => told(since) === `${a}:PageDown End,${a}:PageUp`, () => `to an EPUB: ${told(since)}`);
    // The tab it is on already: the book is told that the keys stay its own.
    since = calls.length;
    from(a, { kind: "number", digit: 2 }); from(a, keyOf("PageDown"));
    await until(() => told(since).endsWith(`${a}:PageDown`), () => `to the same tab: ${told(since)}`);
    // To a PDF: played there.
    since = calls.length;
    const first = place();
    from(a, { kind: "number", digit: 1 }); from(a, keyOf("PageDown"));
    await until(() => screen.kind === "shell" && place() !== first && place().startsWith("Page 2"), () => `to a PDF: "${place()}"`);
    // Pressed just before the swap, heard just after it: Ctrl+3 was lost there.
    from(a, { kind: "number", digit: 3 });
    await until(() => pageTitle() === `${names[1]} — Clio` && readerOnScreen(b), "a tab key heard just after the swap was lost");
    check(!told(since).includes("PageDown"), `the PDF's key went to a book too: ${told(since)}`);
    // In the shell, on the way from a PDF to an awake book.
    await tabKey("1");
    from(b, { kind: "number", digit: 1 });
    await until(() => screen.kind === "shell" && pageTitle() === "between.pdf — Clio", "the PDF was not shown again");
    since = calls.length;
    holdReady = Promise.withResolvers();
    await tabKey("2"); await key("PageDown"); await key("End");
    check(told(since) === "" && place().startsWith("Page 2"), `a key was used before the book was there: ${told(since)}, ${place()}`);
    holdReady.resolve(); holdReady = null;
    await until(() => told(since) === `${a}:PageDown End`, () => `from a PDF: ${told(since)}`);
    // A book that left the screen long ago says nothing.
    await sleep(1100);
    since = calls.length;
    from(b, keyOf("PageDown")); from(b, { kind: "number", digit: 1 });
    await sleep(200);
    check(readerOnScreen(a) && !told(since).includes("PageDown"), `a book out of sight was heard: ${told(since)}`);
    return { told: true };
  },
  async "N1 a PDF with no pages is refused in words, and the document on screen stays"() {
    const bytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\ntrailer\n<< /Size 3 /Root 1 0 R >>\n%%EOF");
    const title = pageTitle();
    const reason = await window.__retirementApp.open({ kind: "pdf", path: "/books/none.pdf", name: "none.pdf", bytes }, undefined, "new").then(() => null, (cause: Error) => cause.message);
    check(reason === 'Could not open "none.pdf": This PDF has no pages that can be read.', `refused with ${reason}`);
    check(pageTitle() === title, `the title became ${pageTitle()}`);
    return { reason };
  },
  // While the picker is open an empty reader waits; it goes unless a book took it (Rust: spare_reader.rs).
  async "S1 a spare reader starts with the picker and ends with its open"() {
    readerBackend = null;
    root?.unmount(); root = null; listeners.clear();
    await mountApp();
    await initGlobalSettings();
    pdfBytes ??= new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer());
    const spares = (from: number) => calls.slice(from).filter(call => call.command === "spare_epub_reader").map(call => call.args.wanted).join();
    const pick = async () => {
      const from = calls.length; dialog = null;
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "o", code: "KeyO", ctrlKey: true, bubbles: true, cancelable: true }));
      await until(() => dialog, "picker did not open");
      return from;
    };
    try {
      const picked = async (what: string, answer: string | null) => {
        const from = await pick();
        await until(() => spares(from) === "true", `${what}: no spare started with the picker: ${spares(from)}`);
        dialog!.resolve(answer);
        await until(() => spares(from) === "true,false", `${what}: the spare was not ended: ${spares(from)}`);
        if (answer) await until(() => document.title === `${answer.split("/").pop()} — Clio`, `${what} did not open`);
        await sleep(100);
        check(spares(from) === "true,false", `${what}: ${spares(from)}`);
      };
      await picked("cancel", null);
      await picked("a PDF", "/books/spare.pdf");
      // The picker itself fails.
      const from = await pick();
      dialog!.reject(new Error("no picker"));
      await until(() => spares(from) === "true,false", () => `a failure kept the spare: ${spares(from)}`);
      await picked("an EPUB", "/books/spare.epub");
      return { ended: true };
    } finally { dialog = null; }
  },
  // The desktop's own picker (file_picker.rs) answers: the dialog plugin's never opens.
  async "P1 the desktop's picker opens, cancels and refuses like the dialog"() {
    await portalApp();
    try {
      const from = calls.length;
      await press("o");
      portal!.resolve({ status: "picked", path: "/books/portal one.pdf" });
      await until(() => pageTitle() === "portal one.pdf — Clio" && document.querySelector('.workspace-slot[data-shown="true"] .textLayer'), "the picked PDF did not open");
      await sleep(100);
      const reader = document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"] .document-viewport')!;
      reader.focus();
      const focused = document.activeElement;
      check(focused && focused !== document.body, "the reader has no keyboard to give back");
      // A cancel keeps the document and gives the keyboard back; the next Ctrl+O asks again.
      for (let turn = 0; turn < 2; turn++) {
        await press("o");
        (document.activeElement as HTMLElement).blur();
        portal!.resolve({ status: "cancelled" });
        await until(() => document.activeElement === focused, "a cancel did not give the keyboard back");
        check(pageTitle() === "portal one.pdf — Clio", "a cancel changed the document");
      }
      await press("o");
      portal!.resolve({ status: "picked", path: "/books/notes.txt" });
      await until(() => document.body.textContent?.includes("Choose a PDF or EPUB file."), "a wrong choice was not refused");
      check(pageTitle() === "portal one.pdf — Clio", "a wrong choice changed the document");
      check(count("pick_book_file", from) === 4, `${count("pick_book_file", from)} pickers for 4 requests`);
      check(count("plugin:dialog|open", from) === 0, "the dialog plugin's picker opened as well");
      return { pickers: 4 };
    } finally { usePortal = false; portal = null; }
  },
  async "P2 requests while the picker is open share it, and the newest one's mode wins"() {
    await portalApp();
    try {
      await openPdf("shared.pdf");
      const evidence: Record<string, number> = {};
      for (const [first, second, added] of [["o", "t", 1], ["t", "o", 0]] as const) {
        const tabs = tabCount(), from = calls.length;
        await press(first);
        const asked = portal;
        press(second, false);
        await sleep(150);
        check(portal === asked && count("pick_book_file", from) === 1, `Ctrl+${second} asked for a second picker`);
        const name = `shared-${first}${second}.pdf`;
        portal!.resolve({ status: "picked", path: `/books/${name}` });
        await until(() => pageTitle() === `${name} — Clio`, `${name} did not open`);
        await sleep(300);
        check(tabCount() === tabs + added, `Ctrl+${first} then Ctrl+${second}: ${tabs} tabs became ${tabCount()}`);
        check(count("pick_book_file", from) === 1 && count("plugin:dialog|open", from) === 0, "more than one picker opened");
        evidence[name] = tabCount();
      }
      return evidence;
    } finally { usePortal = false; portal = null; }
  },
  async "P4 o opens in this tab and O in a new one: idle, over a PDF, and over an error in an EPUB tab"() {
    await portalApp();
    const plain = async (key: "o" | "O", held = false) => {
      const from = calls.length; portal = null;
      const target = () => document.activeElement ?? document.body;
      const init = { key, code: "KeyO", shiftKey: key === "O", bubbles: true, cancelable: true };
      target().dispatchEvent(new KeyboardEvent("keydown", init));
      if (held) for (let i = 0; i < 3; i++) target().dispatchEvent(new KeyboardEvent("keydown", { ...init, repeat: true }));
      target().dispatchEvent(new KeyboardEvent("keyup", init));
      await until(() => portal, () => `${key} did not ask for the desktop's picker over ${pageTitle()}, ${tabCount()} tabs, ${document.activeElement?.className}`);
      await sleep(100);
      check(count("pick_book_file", from) === 1, `${key} asked for ${count("pick_book_file", from)} pickers`);
    };
    const answer = async (name: string, tabs: number) => {
      portal!.resolve({ status: "picked", path: `/books/${name}` });
      await until(() => pageTitle() === `${name} — Clio`, `${name} did not open`);
      await sleep(300);
      check(tabCount() === tabs, `${name}: ${tabCount()} tabs, not ${tabs}`);
    };
    const refuse = async () => {
      portal!.resolve({ status: "picked", path: "/books/notes.txt" });
      await until(() => document.body.textContent?.includes("Choose a PDF or EPUB file."), "a wrong choice was not refused");
    };
    try {
      await plain("o", true);
      await answer("plain-a.pdf", 1);
      await plain("O");
      await answer("plain-b.pdf", 2);
      await plain("o");
      await answer("plain-c.pdf", 2);
      const from = calls.length;
      await openEpub("plain-d.epub", "new");
      await until(() => readerOnScreen(sessionFor("plain-d.epub")!), "the EPUB was not shown");
      const tabs = tabCount();
      check(count("pick_book_file", from) === 0, "an open asked for the picker");
      await press("t"); await refuse();
      // The error has the keyboard here, not the EPUB's reader.
      await plain("o", true); await refuse();
      await plain("O");
      await answer("plain-e.pdf", tabs + 1);
      return { tabs: tabCount() };
    } finally { usePortal = false; portal = null; }
  },
  // Every route ends the spare reader exactly once, and never while a newer open still needs it.
  async "P3 one spare reader per picker, whichever picker opens"() {
    await portalApp();
    const spares = (from: number) => calls.slice(from).filter(call => call.command === "spare_epub_reader").map(call => call.args.wanted).join();
    try {
      const evidence: Record<string, string> = {};
      const settle = async (what: string, from: number, wanted: string) => {
        await until(() => spares(from) === wanted, () => `${what}: ${spares(from)}`);
        await sleep(200);
        check(spares(from) === wanted, `${what}: ${spares(from)}`);
        evidence[what] = wanted;
      };
      let from = calls.length;
      await press("o");
      await settle("while the picker is open", from, "true");
      portal!.resolve({ status: "cancelled" });
      await settle("cancelled", from, "true,false");
      // The portal fails and the dialog opens instead: the same spare waits on.
      from = calls.length; dialog = null;
      await press("o");
      portal!.resolve({ status: "unavailable" });
      await until(() => dialog, "the dialog did not open as the fallback");
      await settle("the fallback is open", from, "true");
      dialog!.resolve(null);
      await settle("the fallback is cancelled", from, "true,false");
      // Two requests, one picker, an EPUB: the older request must not end the spare the newer one opens in.
      from = calls.length;
      await press("o");
      press("o", false);
      await until(() => spares(from) === "true,true", () => `two requests: ${spares(from)}`);
      holdCreate = Promise.withResolvers();
      portal!.resolve({ status: "picked", path: "/books/shared-spare.epub" });
      await until(() => count("create_epub_session", from) === 1, "the EPUB was not opened");
      await settle("while the newer request opens", from, "true,true");
      holdCreate.resolve(); holdCreate = null;
      await until(() => pageTitle() === "shared-spare.epub — Clio", "the EPUB did not open");
      await settle("both requests over", from, "true,true,false");
      check(count("create_epub_session", from) === 1, "the EPUB opened twice");
      return evidence;
    } finally { holdCreate?.resolve(); holdCreate = null; usePortal = false; portal = null; dialog = null; }
  },
};

const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
void (async () => {
  const results: Record<string, unknown> = {};
  let passed = true;
  for (const [name, run] of Object.entries(cases)) {
    try { results[name] = { passed: true, evidence: await run() }; }
    catch (error) { passed = false; results[name] = { passed: false, error: String(error) }; }
    readerBackend = null;
  }
  (root as Root | null)?.unmount();
  host.webkit.messageHandlers.test.postMessage(JSON.stringify({ passed, results }));
})();
