import { indexClose, indexFilter } from "./index-driver";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import type { ReadingPosition } from "../../src/platform/readingPosition";
import type { ReaderSnapshot } from "../../src/reader/snapshot";
import "../../src/index.css";

declare global {
  interface Window {
    __positionApp: { open: (source: ReaderFileSource) => Promise<void> };
    __positionCommits: number;
    __positionLoad: (path: string) => Promise<ReadingPosition | null>;
    __positionSave: (path: string, position: ReadingPosition) => Promise<void>;
    __positionSnapshots: { snapshot: ReaderSnapshot; document: { name: string; path: string | null } }[];
  }
}
const records = new Map<string, ReadingPosition>();
const calls: { path: string; position: ReadingPosition; release: () => void; reject: (cause: Error) => void }[] = [];
let hold = false;
window.__positionCommits = 0;
window.__positionSnapshots = [];
window.__positionLoad = async path => records.get(path) ?? null;
window.__positionSave = async (path, position) => {
  const gate = Promise.withResolvers<void>();
  calls.push({ path, position, release: gate.resolve, reject: gate.reject });
  if (hold) await gate.promise;
  records.set(path, position);
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
// The app retitles the document across awaits; read it fresh so an earlier
// asserted title does not narrow later comparisons.
const title = (): string => document.title;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, message); await sleep(25); }
  await sleep(50);
}
const status = () => document.querySelector(".status-page")?.textContent ?? "";
async function key(key: string) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  await sleep(30);
}
async function command(query: string) {
  document.querySelector<HTMLElement>(".document-viewport")!.focus();
  await key(":");
  await indexFilter();
  const input = document.querySelector<HTMLInputElement>(".command-filter");
  check(input, "palette missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(30);
  const rows = [...document.querySelectorAll<HTMLElement>('.command-list [role="option"]')];
  // Palette v2 ranks fuzzily: the row named or keyed exactly, else the best match.
  const target = rows.find((row) => row.dataset.key === query || row.querySelector(".command-label")?.textContent === query) ?? rows[0];
  check(target, `no command for query: ${query}`);
  target!.click(); await sleep(30);
  if (document.querySelector<HTMLInputElement>(".command-filter")?.value === query) await indexClose();
}
async function page(number: number) {
  document.querySelector<HTMLElement>(".document-viewport")!.focus();
  await key("g");
  const input = document.querySelector<HTMLInputElement>('[aria-label="Page number"]');
  check(input, "page editor missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(number));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(30); await key("Enter");
  await until(() => status().includes(`Page ${number} /`) && document.querySelector(`.page[data-page-number="${number}"] .textLayer`), `page ${number} not painted: ${status()}`);
}
let pdf: Uint8Array;
// The page move's own debounced save (200 ms) lands before a case holds saves,
// so the save a case observes is the one its close or replacement flushes.
async function saved(path: string, page: number) {
  await until(() => records.get(path)?.page === page, `debounced save of page ${page} missing for ${path}`);
}
async function open(path: string) {
  const commits = window.__positionCommits;
  await window.__positionApp.open({ kind: "pdf", bytes: pdf.slice(), name: path.split("/").pop()!, path });
  await until(() => window.__positionCommits > commits && document.title === `${path.split("/").pop()} — Clio` && document.querySelector(".textLayer"), "PDF did not open");
  await sleep(100);
}
const evidence: Record<string, unknown> = {};
async function run() {
  pdf = new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer());
  await open("/canonical/A.pdf");
  // The first PDF arrives as PdfReader's initialSource; once it commits, the
  // reader focuses its viewer (one animation frame; open() already waits 100 ms).
  await new Promise(resolve => requestAnimationFrame(resolve));
  evidence.focusAfterFirstOpen = document.activeElement?.className ?? null;
  check(document.activeElement === document.querySelector(".document-viewport"), `viewer not focused after the first PDF committed: ${document.activeElement?.tagName}.${document.activeElement?.className}`);
  await page(2);
  await command("Close document");
  await until(() => document.title === "Clio", "close did not complete");
  const immediate = records.get("/canonical/A.pdf");
  evidence.immediateClose = immediate ?? null;
  await open("/canonical/A.pdf");
  evidence.reopened = status();
  await page(2); await sleep(850);
  calls.length = 0; hold = true;
  await page(1); await until(() => calls.length >= 1, "first save missing");
  await page(3); await sleep(850);
  evidence.concurrentInvocations = calls.map(call => call.position);
  const overlapping = calls.length;
  // Baseline invokes concurrently. Correct implementation queues the newer call.
  if (calls[1]) calls[1].release();
  calls[0]!.release();
  await until(() => calls.length >= 2, "queued second save missing");
  calls[1]!.release(); await sleep(100); hold = false;
  evidence.finalOrderedRecord = records.get("/canonical/A.pdf");
  check(immediate?.page === 2, "immediate close discarded debounced page 2");
  check(String(evidence.reopened).includes("Page 2 /"), "reopen restored stale location");
  check(overlapping === 1, "same-path writes overlap");
  check(records.get("/canonical/A.pdf")?.page === 3, "older completion overwrote newer page");

  // Preparation succeeds before retirement starts; A stays mounted until saved.
  await page(2); await saved("/canonical/A.pdf", 2);
  calls.length = 0; hold = true;
  const replacing = open("/canonical/B.pdf");
  await until(() => calls.length === 1, "replacement did not flush A");
  check(title() === "A.pdf — Clio", "replacement retired A before persistence");
  check(calls[0]!.path === "/canonical/A.pdf" && calls[0]!.position.page === 2, "A snapshot attributed to B");
  calls[0]!.release(); hold = false; await replacing;
  await page(3); await command("Close document");
  await until(() => document.title === "Clio", "B close missing");
  check(records.get("/canonical/A.pdf")?.page === 2 && records.get("/canonical/B.pdf")?.page === 3, "replacement paths lost independent positions");
  evidence.replacement = Object.fromEntries(records);

  await open("/canonical/A.pdf"); await page(3);
  // One tab per path: opening the open document again shows its tab as it is.
  const commitsBefore = window.__positionCommits;
  await window.__positionApp.open({ kind: "pdf", bytes: pdf.slice(), name: "A.pdf", path: "/canonical/A.pdf" });
  await sleep(200);
  check(window.__positionCommits === commitsBefore && status().includes("Page 3 /"), "same-path open reloaded the open tab");
  evidence.samePathReopen = status();

  records.set("/canonical/restored.pdf", { page: 2, offset: 0.35 });
  await open("/canonical/restored.pdf");
  calls.length = 0;
  await command("Fit to page width");
  await command("Toggle continuous scrolling");
  // A native resize exercises the real viewer's geometry callbacks.
  host.webkit.messageHandlers.test.postMessage(JSON.stringify({ resize: [900, 650], scale: 1 }));
  await sleep(1000);
  evidence.restorationWrites = calls.map(call => ({ path: call.path, position: call.position }));
  check(calls.length === 0 && records.get("/canonical/restored.pdf")?.offset === 0.35,
    "restoration/reflow generated an automatic position overwrite");
  evidence.restoration = { status: status(), position: records.get("/canonical/restored.pdf") };

  // Genuine scrolling keeps debounce, then final close snapshots a finite offset.
  const viewer = document.querySelector<HTMLElement>(".document-viewport")!;
  const painted = document.querySelector<HTMLElement>('.page[data-page-number="2"]')!;
  viewer.scrollTop += painted.getBoundingClientRect().top - viewer.getBoundingClientRect().top + 0.2 * painted.getBoundingClientRect().height;
  await sleep(100);
  check(calls.length === 0, "ordinary scroll bypassed debounce");
  const offset = Math.max(0, (viewer.getBoundingClientRect().top - painted.getBoundingClientRect().top) / painted.getBoundingClientRect().height);
  // Ctrl+W at once, inside the 200 ms delay (the palette can take longer), so
  // the saved offset can only come from the close's own flush.
  viewer.focus();
  const savesAtClose = calls.length;
  viewer.dispatchEvent(new KeyboardEvent("keydown", { key: "w", ctrlKey: true, bubbles: true, cancelable: true }));
  viewer.dispatchEvent(new KeyboardEvent("keyup", { key: "w", ctrlKey: true, bubbles: true }));
  check(savesAtClose === 0, `a save was made before the Ctrl+W close: ${savesAtClose}`);
  await until(() => document.title === "Clio", "scrolled close missing");
  const scrolled = records.get("/canonical/restored.pdf")!;
  check(scrolled.page === 2 && Math.abs(scrolled.offset - offset) < 0.01 && scrolled.offset > 0.1, "close discarded valid scroll offset");
  evidence.scrolledClose = scrolled;
  await open("/canonical/restored.pdf");
  check(status().includes("Page 2 /"), "scrolled reopen lost page");

  // Cross-format acquisition awaits the same final snapshot.
  await page(3); await saved("/canonical/restored.pdf", 3); calls.length = 0; hold = true;
  const epubBytes = new Uint8Array(await (await fetch("/status.epub")).arrayBuffer());
  const epubOpening = window.__positionApp.open({ kind: "epub", bytes: epubBytes, name: "status.epub", path: null });
  await until(() => calls.length === 1, "EPUB replacement did not flush");
  check(title() === "restored.pdf — Clio", "EPUB unmounted PDF before flush");
  hold = false; calls[0]!.release(); await epubOpening;
  await until(() => document.title === "status.epub — Clio" && document.querySelector(".epub-status"), "EPUB did not commit");
  check(records.get("/canonical/restored.pdf")?.page === 3, "EPUB retirement lost PDF location");
  evidence.crossFormat = records.get("/canonical/restored.pdf");

  // A failed final save must keep the document; a later save must still work.
  await open("/canonical/failure.pdf"); await page(2); await saved("/canonical/failure.pdf", 2);
  calls.length = 0; hold = true; await command("Close document");
  await until(() => calls.length === 1, "failed close did not save");
  calls[0]!.reject(new Error("injected write failure")); await sleep(100);
  check(title() === "failure.pdf — Clio" && document.querySelector('[role="alert"]')?.textContent?.includes("injected write failure"), "failed flush retired document or hid error");
  hold = false; await command("Close document"); await until(() => document.title === "Clio", "retry after rejected save failed");
  check(records.get("/canonical/failure.pdf")?.page === 2, "rejected tail blocked later save");

  await open("/canonical/timeout.pdf"); await page(2); await saved("/canonical/timeout.pdf", 2);
  calls.length = 0; hold = true; await command("Close document");
  await until(() => document.querySelector('[role="alert"]')?.textContent?.includes("timed out"), "close timeout not reported");
  check(title() === "timeout.pdf — Clio", "timeout retired reader");
  await key("Escape"); await page(3); await sleep(850);
  check(calls.length === 1, "timeout allowed later write to overtake pending IPC");
  calls[0]!.release(); await until(() => calls.length === 2, "timeout queue did not recover");
  hold = false; calls[1]!.release(); await sleep(100);
  await command("Close document"); await until(() => document.title === "Clio", "close after timeout did not finish");
  check(records.get("/canonical/timeout.pdf")?.page === 3, "timeout recovery lost latest position");
  evidence.failureAndTimeout = "retained old reader, ordered retry succeeded";

  // Unexpected unmount does not read detached geometry or update another UI.
  // Hold saves before the move: its 200 ms save can land inside page(2).
  await open("/canonical/unmount.pdf"); await sleep(400);
  calls.length = 0; hold = true;
  await page(2); await until(() => calls.length === 1, "unmount save not pending");
  root.unmount();
  root = createRoot(document.getElementById("root")!);
  root.render(<StrictMode><App /></StrictMode>);
  calls[0]!.reject(new Error("retired reader failure")); hold = false; await sleep(150);
  check(!document.querySelector('[role="alert"]'), "retired reader error reached new UI");
  await open("/canonical/B.pdf");
  check(status().includes("Page 3 /"), "StrictMode remount lost durable restoration");
  evidence.unmount = "stale error suppressed; StrictMode remount restored B";

  // R2: Ctrl+W while a replacement is loading cancels only that load; the
  // current document stays open where it was.
  const load = window.__positionLoad;
  const loadGate = Promise.withResolvers<ReadingPosition | null>();
  let loadHeld = false;
  window.__positionLoad = async path => {
    if (path !== "/canonical/cancelled.pdf") return load(path);
    loadHeld = true;
    return loadGate.promise;
  };
  const commits = window.__positionCommits;
  try {
    const replacing = window.__positionApp.open({ kind: "pdf", bytes: pdf.slice(), name: "cancelled.pdf", path: "/canonical/cancelled.pdf" });
    await until(() => loadHeld, "replacement load not pending");
    check(document.querySelector(".loading-indicator"), "replacement is not loading");
    document.querySelector<HTMLElement>(".document-viewport")!.focus();
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "w", ctrlKey: true, bubbles: true, cancelable: true }));
    target.dispatchEvent(new KeyboardEvent("keyup", { key: "w", ctrlKey: true, bubbles: true }));
    await sleep(50);
    loadGate.resolve(null);
    await replacing; await sleep(300);
  } finally { window.__positionLoad = load; loadGate.resolve(null); }
  check(title() === "B.pdf — Clio" && window.__positionCommits === commits,
    `Ctrl+W while loading did not cancel the load: "${title()}", ${window.__positionCommits - commits} document change(s)`);
  check(status().includes("Page 3 /") && !document.querySelector(".loading-indicator"), `Ctrl+W while loading lost the current document: ${status()}`);
  // The cancelled load leaves the reader able to open another PDF.
  await open("/canonical/after-cancel.pdf");
  check(title() === "after-cancel.pdf — Clio" && !document.querySelector(".loading-indicator"), `open after the cancelled load did not commit: "${title()}"`);
  evidence.closeWhileLoading = "load cancelled; B kept at page 3; next PDF committed";

  // Continuous movement (steps under 200 ms apart for over 1.5 s) still saves
  // at least once a second while it lasts, and the last position once it stops.
  await command("Close document"); await until(() => title() === "Clio", "close before continuous movement did not finish");
  await open("/canonical/continuous.pdf");
  await command("Toggle continuous scrolling"); await sleep(900);
  calls.length = 0;
  const moving = document.querySelector<HTMLElement>(".document-viewport")!;
  const movementStart = performance.now();
  let steps = 0;
  while (performance.now() - movementStart < 1600) { moving.scrollTop += 3; steps += 1; await sleep(100); }
  const duringMovement = calls.length;
  const stoppedAt = moving.getBoundingClientRect().top;
  const stoppedPage = Number(/Page (\d+) \//.exec(status())?.[1]);
  const stoppedRect = document.querySelector<HTMLElement>(`.page[data-page-number="${stoppedPage}"]`)!.getBoundingClientRect();
  const stoppedOffset = Math.max(0, (stoppedAt - stoppedRect.top) / stoppedRect.height);
  check(duringMovement >= 1, `no save during ${steps} movements over ${Math.round(performance.now() - movementStart)} ms`);
  await sleep(500);
  const last = calls.at(-1)!;
  evidence.continuousMovement = { steps, duringMovement, after: calls.length, last: last.position, stoppedPage, stoppedOffset };
  check(calls.length > duringMovement && last.path === "/canonical/continuous.pdf" && last.position.page === stoppedPage
    && Math.abs(last.position.offset - stoppedOffset) < 0.01 && stoppedOffset > 0, `last position not saved after the movement stopped: ${JSON.stringify(evidence.continuousMovement)}`);

  // Item 8B: closing captures a snapshot after the final save; reopening with
  // it restores position, zoom, spread, continuous scrolling and search.
  await command("Close document"); await until(() => title() === "Clio", "close before snapshot case did not finish");
  await open("/canonical/snapshot.pdf");
  await command("Zoom in"); await sleep(200);
  await command("Two page spread"); await sleep(200);
  await command("Toggle continuous scrolling"); await sleep(300);
  document.querySelector<HTMLElement>(".document-viewport")!.focus();
  await key("/");
  const searchInput = document.querySelector<HTMLInputElement>('[aria-label="Search document"]');
  check(searchInput, "search input missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(searchInput, "Status PDF");
  searchInput.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(30); await key("Enter");
  await until(() => document.querySelector(".status-bar")?.textContent?.includes("1 / 3 matches"), "search did not find 3 matches");
  await key("Enter");
  await until(() => document.querySelector(".status-bar")?.textContent?.includes("2 / 3 matches"), "search did not move to match 2");
  await key("Escape"); await sleep(900);
  const before = window.__positionSnapshots.length;
  await command("Close document"); await until(() => title() === "Clio", "snapshot close did not finish");
  check(window.__positionSnapshots.length === before + 1, `close emitted ${window.__positionSnapshots.length - before} snapshot(s)`);
  const captured = window.__positionSnapshots.at(-1)!;
  evidence.capturedSnapshot = captured;
  check(captured.document.path === "/canonical/snapshot.pdf" && !("path" in captured.snapshot), "snapshot identity wrong or carries a path");
  check(captured.snapshot.format === "pdf" && captured.snapshot.view.kind === "pdf", "snapshot is not a PDF snapshot");
  check(captured.snapshot.view.viewMode === "spread" && captured.snapshot.view.continuous && captured.snapshot.view.zoom.mode === "manual",
    `view not captured: ${JSON.stringify(captured.snapshot.view)}`);
  check(captured.snapshot.search?.active === 1 && /status pdf/i.test(captured.snapshot.search.query), `search not captured: ${JSON.stringify(captured.snapshot.search)}`);
  check(captured.snapshot.position.kind === "pdf" && records.get("/canonical/snapshot.pdf")?.page === captured.snapshot.position.page,
    "snapshot position differs from the final save");

  // The saved position names another page; the snapshot must win.
  check(captured.snapshot.position.kind === "pdf" && captured.snapshot.position.page !== 3, "snapshot case needs a page other than 3");
  records.set("/canonical/snapshot.pdf", { page: 3, offset: 0 });
  const reopen = async (snapshot: unknown) => {
    const commits = window.__positionCommits;
    await window.__positionApp.open({ kind: "pdf", bytes: pdf.slice(), name: "snapshot.pdf", path: "/canonical/snapshot.pdf", snapshot });
    await until(() => window.__positionCommits > commits && title() === "snapshot.pdf — Clio" && document.querySelector(".textLayer"), "snapshot reopen did not commit");
    await sleep(300);
  };
  await reopen(captured.snapshot);
  const restoredPage = captured.snapshot.position.kind === "pdf" ? captured.snapshot.position.page : 0;
  await until(() => status().includes(`Page ${restoredPage} /`), `snapshot position not restored: ${status()}`);
  await until(() => document.querySelector(".continuous-presentation"), "continuous scrolling not restored");
  await sleep(900);
  await command("Close document"); await until(() => title() === "Clio", "restored close did not finish");
  const recaptured = window.__positionSnapshots.at(-1)!.snapshot;
  evidence.recapturedSnapshot = recaptured;
  check(JSON.stringify(recaptured.view) === JSON.stringify(captured.snapshot.view), `view not restored: ${JSON.stringify(recaptured.view)}`);
  check(JSON.stringify(recaptured.search) === JSON.stringify(captured.snapshot.search), `search not restored: ${JSON.stringify(recaptured.search)}`);
  check(recaptured.position.kind === "pdf" && captured.snapshot.position.kind === "pdf" && recaptured.position.page === captured.snapshot.position.page
    && Math.abs(recaptured.position.offset - captured.snapshot.position.offset) < 0.05, `position not restored: ${JSON.stringify(recaptured.position)}`);

  // Restore-side clamps: page beyond the document, active match beyond the results.
  await reopen({ ...captured.snapshot, position: { kind: "pdf", page: 999, offset: 0.5 }, search: { query: "Status PDF", active: 40 } });
  await until(() => status().includes("Page 3 / 3"), `stale page not clamped: ${status()}`);
  await sleep(900);
  // Until the reader moves, its position is where restoration left it and is
  // not measured; a close then hands over no snapshot rather than a guess.
  const unmeasured = window.__positionSnapshots.length;
  await command("Close document"); await until(() => title() === "Clio", "unmeasured close did not finish");
  check(window.__positionSnapshots.length === unmeasured, "a close with an unmeasured position handed over a snapshot");
  await reopen({ ...captured.snapshot, position: { kind: "pdf", page: 999, offset: 0.5 }, search: { query: "Status PDF", active: 40 } });
  await until(() => status().includes("Page 3 / 3"), `stale page not clamped: ${status()}`);
  await sleep(900);
  const viewport = document.querySelector<HTMLElement>(".document-viewport")!;
  viewport.scrollTop = Math.max(0, viewport.scrollTop - 8); viewport.dispatchEvent(new Event("scroll"));
  await sleep(900);
  const measured = window.__positionSnapshots.length;
  await command("Close document"); await until(() => title() === "Clio", "clamped close did not finish");
  check(window.__positionSnapshots.length === measured + 1, "a measured close handed over no snapshot");
  check(window.__positionSnapshots.at(-1)!.snapshot.search?.active === 2, `active match not clamped: ${JSON.stringify(window.__positionSnapshots.at(-1)!.snapshot.search)}`);

  // An invalid snapshot is ignored: the saved position and default view apply.
  records.set("/canonical/snapshot.pdf", { page: 2, offset: 0 });
  await reopen({ version: 1, format: "pdf", path: "/etc/passwd", position: { kind: "pdf", page: 3, offset: 0 }, view: captured.snapshot.view });
  await until(() => status().includes("Page 2 /"), `invalid snapshot was not ignored: ${status()}`);
  check(document.querySelector(".paged-presentation") && !document.querySelector(".continuous-presentation"), "invalid snapshot changed the view");
  evidence.snapshot = "captured after final save; restored view, position and search; clamped page and match; invalid ignored";
}
let root = createRoot(document.getElementById("root")!);
root.render(<StrictMode><App /></StrictMode>);
// The WebKit test runner installs this native-only test message boundary.
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const report = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
void until(() => window.__positionApp, "App not mounted").then(run).then(() => report({ passed: true, evidence }), error => report({ passed: false, error: String(error), evidence, status: status() }));
