// Native-mode App and EPUB reader against a fake Tauri backend that models
// epub_session.rs: acquisition generations, session commit/retire, reader
// windows closing themselves, and epub-session-closed events.
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import App from "../../src/App";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { initGlobalSettings, resetGlobalSettingsForTests, setEpubPlacement } from "../../src/settings/globalSettings";
import type { ReaderSnapshot } from "../../src/reader/snapshot";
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
let readerBackend: ((command: string, args: Record<string, unknown>) => Promise<unknown>) | null = null;
let heldSettings: Held<unknown> | null = null;
// The snapshot a reader leaves when it drains (Rust deposits it for the final retire).
let drainSnapshot: unknown = null;
const leftSnapshots = new Map<string, unknown>();

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => unknown, message: string, ms = 10_000) {
  const end = performance.now() + ms;
  while (!predicate()) { check(performance.now() < end, `Timed out: ${message}`); await sleep(20); }
}
function emit(event: string, payload: unknown) {
  for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, id, payload });
}
/** The reader window is destroyed: Rust drops the session and tells the shell. */
function destroyReader(reader: FakeReader) {
  if (!reader.live) return;
  reader.live = false;
  readers.delete(reader.id);
  emit("epub-session-closed", reader.id);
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
      case "begin_epub_acquisition":
        // Rust cancels every uncommitted session and closes its window.
        for (const reader of [...readers.values()]) if (!reader.committed) destroyReader(reader);
        return ++nativeGeneration;
      case "plugin:dialog|open": dialog = Promise.withResolvers(); return dialog.promise;
      case "canonicalize_epub_path": return args.path;
      case "canonicalize_pdf_path": return args.path;
      case "read_pdf_file": return pdfBytes ? pdfBytes.slice().buffer : null;
      case "load_settings": return heldSettings ? heldSettings.promise : null;
      case "create_epub_session": {
        if (args.generation !== nativeGeneration) throw "Superseded EPUB acquisition";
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
          // The committed reader drains its saves, then closes its own window.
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
const shownCalls = () => calls.filter(call => call.command === "show_main_view").map(call => call.args as { target: string | null; whisper?: boolean });
const lastShown = () => shownCalls().at(-1)?.target ?? null;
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
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search query"]');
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
  // R1: the EPUB window closing while the shell's picker is open must not
  // cancel the open the user asked for.
  async "R1 pending open survives the current EPUB closing"() {
    await mountApp();
    await openEpub("one.epub");
    const one = sessionFor("one.epub")!;
    emit("epub-request-open", null);
    await until(() => dialog, "picker did not open");
    destroyReader(readers.get(one)!);
    await sleep(50);
    dialog!.resolve("/books/two.epub");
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
  // workspace.epubPlacement "window" (no longer the default): the EPUB opens
  // in its own window, with no placement argument, and the PDF tabs' footer stays.
  async "H0 with the setting on its own window a native EPUB opens as before"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    setEpubPlacement("window");
    await openPdf("status.pdf");
    await openEpub("own.epub");
    const created = calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/own.epub");
    check(created.length === 1 && !("placement" in created[0]!.args), `setting off sent ${JSON.stringify(created[0]?.args)}`);
    check(footerShown(), "an EPUB in its own window hid the PDF tabs' footer");
    return { args: Object.keys(created[0]!.args) };
  },
  // workspace.epubPlacement "main": an EPUB opens as a tab beside the PDF
  // tabs. The shell stands in for it (title card, tab footer) and shows its
  // reader whenever no tab chrome is up; the tab keys come from the shell or,
  // while the reader has the keyboard, forwarded by it.
  async "H1 an EPUB in the main window is a tab beside the PDF tabs"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openPdf("status.pdf");
    const slots = document.querySelectorAll(".workspace-slot").length;
    setEpubPlacement("main");
    try {
      await openEpub("hosted.epub", "new");
      const id = sessionFor("hosted.epub")!;
      const created = calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/hosted.epub");
      check(created.length === 1 && created[0]!.args.placement === "main", `placement not passed: ${JSON.stringify(created[0]?.args)}`);
      check(document.querySelectorAll(".workspace-slot").length === slots && document.querySelector(".workspace-slot .textLayer"), "the PDF tab did not stay awake beside the EPUB tab");
      check(document.querySelector(".epub-stand-in") && footerShown(), "the EPUB tab has no stand-in with the tab footer");
      await until(() => lastShown() === id, `the shell did not show the new reader: ${JSON.stringify(shownCalls())}`);
      await until(() => !idleArt(), "the idle screen stayed under the EPUB", 5000);
      // Read, so it stays awake beside the PDF tab (an unread EPUB tab sleeps when left).
      await read(id);
      // Ctrl+1 in the shell: the PDF tab, kept awake, not read again; the shell shows itself.
      const reads = calls.filter(call => call.command === "read_pdf_file").length;
      await tabKey("1");
      await until(() => document.title === "status.pdf — Clio" && lastShown() === null, `Ctrl+1 did not show the PDF tab: "${document.title}"`);
      // Ctrl+2: back to the EPUB tab's reader, still awake, whispering its title (no list showed).
      await tabKey("2");
      await until(() => document.title === "hosted.epub — Clio" && lastShown() === id, "Ctrl+2 did not show the EPUB tab's reader");
      check(shownCalls().at(-1)!.whisper === true, `the switch did not whisper: ${JSON.stringify(shownCalls().at(-1))}`);
      check(calls.filter(call => call.command === "create_epub_session" && call.args.canonicalPath === "/books/hosted.epub").length === 1, "the awake EPUB tab was reopened");
      // The reader has the keyboard and forwards Ctrl+1.
      emit("epub-tab-event", { sessionId: id, event: { kind: "number", digit: 1 } });
      await until(() => document.title === "status.pdf — Clio", "a forwarded Ctrl+1 did not switch");
      // A forwarded key from a reader that is not shown is ignored.
      emit("epub-tab-event", { sessionId: id, event: { kind: "number", digit: 2 } });
      await sleep(200);
      check(document.title === "status.pdf — Clio", "a hidden reader switched tabs");
      check(calls.filter(call => call.command === "read_pdf_file").length === reads, "the PDF tab was read again instead of kept awake");
      await tabKey("2");
      await until(() => lastShown() === id, "Ctrl+2 did not show the reader again");
      // b in the reader: the shell stands in with the tab switcher; Escape gives the reader back.
      emit("epub-tab-event", { sessionId: id, event: { kind: "switcher" } });
      await until(() => document.querySelector(".epub-stand-in .command-palette") && lastShown() === null, "the switcher did not show over the stand-in");
      await key("Escape");
      await until(() => !document.querySelector(".command-palette") && lastShown() === id, "Escape did not give the reader back");
      // Alt held in the reader: the shell shows the tab list at once; releasing it gives the reader back.
      emit("epub-tab-event", { sessionId: id, event: { kind: "alt_down" } });
      await until(() => document.querySelector('.tab-footer[data-mode="list"]') && lastShown() === null, "Alt did not show the tab list");
      emit("epub-tab-event", { sessionId: id, event: { kind: "alt_up" } });
      await until(() => lastShown() === id, "releasing Alt did not give the reader back");
      // Pointer moves over the stand-in: WebKit's synthetic move when the shell
      // is shown (the first one) and a move to the same place keep Alt; a real
      // move with Alt held keeps it; a real move with Alt released ends it.
      const listed = () => document.querySelector('.tab-footer[data-mode="list"]') && lastShown() === null;
      emit("epub-tab-event", { sessionId: id, event: { kind: "alt_down" } });
      await until(listed, "Alt did not show the tab list again");
      await pointer(100, 100, {});
      check(listed(), "the first pointer move after the shell showed ended Alt");
      await pointer(100, 100, {});
      check(listed(), "a pointer move to the same place ended Alt");
      await pointer(140, 120, { altKey: true });
      check(listed(), "a real move with Alt held ended Alt");
      await pointer(180, 140, {});
      await until(() => lastShown() === id && !document.querySelector('.tab-footer[data-mode="list"]'), "a real move with Alt released did not end it");
      // The same for a held Ctrl+Tab: its previews stay until a real move with Ctrl released opens the selection.
      const previews = () => document.querySelector('.tab-tiles[data-visible="true"]') && lastShown() === null;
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
      await until(() => lastShown() === id, "Ctrl+2 did not show the reader again");
      // Ctrl+O in the reader replaces its tab: the old reader drains and retires.
      emit("epub-request-open", id);
      await until(() => dialog, "picker did not open");
      dialog!.resolve("/books/hosted-next.epub"); dialog = null;
      await until(() => document.title === "hosted-next.epub — Clio", "Ctrl+O did not open the EPUB");
      const next = sessionFor("hosted-next.epub")!;
      await until(() => !readers.get(id)?.live, "the replaced EPUB tab's reader was not retired");
      await until(() => lastShown() === next, "the shell did not show the replacing reader");
      check(document.querySelectorAll(".tab-footer .tab-name").length > 0 && named("retire_epub_session", id).some(call => call.args.drain), "the replaced reader was not drained");
      // The reader closes itself (Ctrl+W in the reader): its tab closes and the PDF tab shows.
      destroyReader(readers.get(next)!);
      await until(() => document.title === "status.pdf — Clio" && footerShown() && !document.querySelector(".epub-stand-in"), `the PDF tab did not come back: "${document.title}"`);
      check(forcedRetirements(next).length === 1, "the closed reader's snapshot was not collected");
      check(calls.filter(call => call.command === "read_pdf_file").length === reads, "the PDF tab was read again instead of kept awake");
      return { slots };
    } finally { setEpubPlacement("window"); }
  },
  async "H2 Ctrl+O with a PDF in an EPUB tab replaces the tab"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await openPdf("status.pdf");
    setEpubPlacement("main");
    try {
      await openEpub("hosted-two.epub", "new");
      const id = sessionFor("hosted-two.epub")!;
      emit("epub-request-open", id);
      await until(() => dialog, "picker did not open");
      dialog!.resolve("/books/second.pdf"); dialog = null;
      await until(() => document.title === "second.pdf — Clio" && footerShown() && !document.querySelector(".epub-stand-in"), `the PDF did not replace the EPUB tab: "${document.title}"`);
      await until(() => !readers.get(id)?.live, "the replaced EPUB tab's reader was not retired");
      await until(() => lastShown() === null, "the shell did not show itself for the PDF");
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
      return { replaced: id, kept: three };
    } finally { setEpubPlacement("window"); }
  },
  // With no tab open, the idle screen goes for an EPUB tab and comes back when it closes.
  async "H3 the idle screen leaves for an EPUB tab and comes back"() {
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    await until(idleArt, "the idle screen did not show at start");
    setEpubPlacement("main");
    try {
      await openEpub("hosted-four.epub");
      await until(() => !idleArt(), "the idle screen stayed under the EPUB", 5000);
      destroyReader(readers.get(sessionFor("hosted-four.epub")!)!);
      await until(idleArt, "the idle screen did not come back after the EPUB closed", 5000);
      return { back: true };
    } finally { setEpubPlacement("window"); }
  },
  // At most two EPUB readers stay awake; an EPUB tab wakes only when shown,
  // at the snapshot its reader left when it slept.
  async "H4 EPUB tabs sleep past two and wake at their snapshot when shown"() {
    check(capturedEpub, "needs the captured snapshot");
    readerBackend = null;
    await mountApp();
    await initGlobalSettings();
    setEpubPlacement("main");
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
      check(woke.args.canonicalPath === "/books/sleep-a.epub" && woke.args.placement === "main", `woke ${JSON.stringify(woke.args)}`);
      check(JSON.stringify(woke.args.snapshot) === JSON.stringify(capturedEpub), "the woken reader did not get its snapshot");
      const again = sessionFor("sleep-a.epub")!;
      await until(() => lastShown() === again, "the woken reader was not shown");
      await until(() => live() === 2, `${live()} EPUB readers awake after the wake`);
      return { woke: again };
    } finally { setEpubPlacement("window"); drainSnapshot = null; }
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
