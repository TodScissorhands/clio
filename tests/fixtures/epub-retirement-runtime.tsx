// Native-mode App and EPUB reader against a fake Tauri backend that models
// epub_session.rs: acquisition generations, session commit/retire, reader
// windows closing themselves, and epub-session-closed events.
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import App from "../../src/App";
import { FoliateReader } from "../../src/epub/FoliateReader";
import "../../src/index.css";

declare global {
  interface Window { __retirementApp: { open: (source: ReaderFileSource) => Promise<void> } }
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
          if (!reader?.committed) return false;
          void (reader.save?.promise ?? Promise.resolve()).then(() => { reader.saved = true; destroyReader(reader); });
          return true;
        }
        if (reader) destroyReader(reader);
        return null;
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
async function openEpub(name: string) {
  await window.__retirementApp.open({ kind: "epub", name, path: `/books/${name}`, bytes: null });
  await until(() => document.title === `${name} — Clio`, `${name} did not commit`);
}
const sessionFor = (name: string) => sessionsByPath.get(`/books/${name}`);

const cases: Record<string, () => Promise<unknown>> = {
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
    const bytes = await (await fetch("/status.epub")).arrayBuffer();
    const saves: Held<void>[] = [];
    let retire: { id: number } | undefined;
    let ready = false;
    readerBackend = async (command, args) => {
      switch (command) {
        case "read_epub_session": return bytes.slice(0);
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
  // R3: the reader is ready before the shell commits its session. Highlights
  // and a bookmark made before commit wait for the commit signal on the
  // reader's channel; nothing polls or reaches the uncommitted session.
  async "R3 reader waits for the commit signal instead of polling"() {
    root?.unmount(); root = null;
    const bytes = await (await fetch("/status.epub")).arrayBuffer();
    let channel: { id: number } | undefined;
    let ready = false, committed = false, listed = 0;
    const rejected: string[] = [];
    const marks: unknown[] = [];
    readerBackend = async (command, args) => {
      switch (command) {
        case "read_epub_session": return bytes.slice(0);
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
