// Item 9B in WebKitGTK: a reader page served from clio-epub://<host>/ (a secure
// custom scheme, registered as wry registers it) has the tuple origin
// clio-epub://<host>, fetches its publication from that origin under the
// reader CSP, renders it in blob: section frames of the same origin, and keeps
// its storage apart from other books and from the shell. The step comes from
// the query; run-epub-origin-webkit.py moves the view between hosts.
import { createRoot } from "react-dom/client";
import { FoliateReader } from "../../src/epub/FoliateReader";
import { epubDocument, epubText } from "./foliate-test-reader";
import "../../src/index.css";

const w = window as unknown as Record<string, any>;
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => unknown, message: string, ms = 20_000) {
  const end = performance.now() + ms;
  while (!predicate()) { check(performance.now() < end, `Timed out: ${message}`); await sleep(); }
}

const params = new URLSearchParams(location.search);
const step = params.get("step");
const sessionId = params.get("epubSession")!;
const probeKey = "clio-origin-probe";
const violations: string[] = [];
document.addEventListener("securitypolicyviolation", event => violations.push(`${event.effectiveDirective} ${event.blockedURI}`));

// The reader's IPC, modelled: Tauri IPC is not available outside the real app.
const callbacks = new Map<number, (value: unknown) => void>();
let nextCallback = 1;
w.__TAURI_INTERNALS__ = {
  transformCallback: (callback: (value: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
  unregisterCallback: (id: number) => callbacks.delete(id),
  invoke: async (command: string, args: Record<string, any>) => {
    if (command === "ready_epub_session") {
      const id = args.lifecycle?.id;
      if (typeof id === "number") queueMicrotask(() => callbacks.get(id)?.({ message: "committed", index: 0 }));
      return null;
    }
    if (command === "epub_bookmarks" || command === "epub_highlights") return { records: [], changed: false, warning: null };
    return null;
  },
};

/** localStorage, or why WebKit refused it on this scheme. */
function storage(): Storage | string {
  try { return window.localStorage; } catch (error) { return `denied: ${error}`; }
}

async function run() {
  const host = location.host;
  const result: Record<string, unknown> = { step, host, origin: location.origin, selfOrigin: self.origin };
  check(/^b[0-9a-f]{32}$/.test(host), `unexpected host ${host}`);
  check(location.origin === `clio-epub://${host}`, `location.origin is ${location.origin}`);
  check(self.origin === `clio-epub://${host}`, `self.origin is ${self.origin}`);
  const store = storage();
  if (typeof store === "string") result.storage = store;

  if (step === "a") {
    // The real reader: fetch("/publication") under the reader CSP, Foliate, a section frame.
    createRoot(document.getElementById("root")!).render(<FoliateReader sessionId={sessionId} />);
    await until(() => epubText().includes("CFI sentence for book A section 1"), "the publication rendered");
    const section = epubDocument()!;
    result.sectionUrl = section.URL;
    // Sanitized sections render as srcdoc (or blob:) frames that inherit the reader's origin.
    check(section.URL === "about:srcdoc" || section.URL.startsWith(`blob:clio-epub://${host}/`), `section frame is ${section.URL}`);
    check(section.defaultView?.origin === self.origin, `section origin ${section.defaultView?.origin}`);
    result.sectionOrigin = section.defaultView?.origin;
    // Outside the three allowed kinds of path, the handler answers 404.
    for (const path of ["/index.html", "/", "/assets/missing.js", "/nothing"]) {
      const status = (await fetch(path)).status;
      check(status === 404, `${path} answered ${status}`);
    }
    // connect-src 'self': another book's origin is blocked by the CSP itself.
    let crossBlocked = false;
    try { await fetch(`clio-epub://${params.get("other")}/publication`); } catch { crossBlocked = true; }
    check(crossBlocked, "a fetch to another book's origin was not blocked");
    check(violations.some(v => v.startsWith("connect-src")), `no connect-src violation for the other origin: ${violations}`);
    check(!violations.some(v => v.startsWith("connect-src") && !v.includes(params.get("other")!)), `unexpected violations: ${violations}`);
    if (typeof store !== "string") { store.setItem(probeKey, host); check(store.getItem(probeKey) === host, "storage did not keep a value"); }
  } else if (step === "b") {
    const response = await fetch("/publication", { cache: "no-store" });
    check(response.ok && (await response.arrayBuffer()).byteLength > 0, "book B's publication");
    if (typeof store !== "string") {
      result.seen = store.getItem(probeKey);
      check(store.getItem(probeKey) === null, `book B sees book A's storage: ${store.getItem(probeKey)}`);
      store.setItem(probeKey, host);
    }
  } else if (step === "c") {
    // Back on book A: its own value survived, untouched by book B.
    if (typeof store !== "string") {
      result.seen = store.getItem(probeKey);
      check(store.getItem(probeKey) === host, `book A's storage holds ${store.getItem(probeKey)}`);
    }
  } else throw new Error(`unknown step ${step}`);
  bridge({ ...result, done: step, passed: true });
}

run().catch(error => bridge({ step, passed: false, error: String(error), violations }));
