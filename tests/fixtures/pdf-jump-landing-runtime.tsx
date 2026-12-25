// Jumps in a continuous PDF whose pages differ in size: landing on one changes the
// fit-width scale, and the layout that follows must not take the view back.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import "../../src/index.css";

const w = window as unknown as { __jumpApp: { open: (source: ReaderFileSource) => Promise<void> }; __TAURI_INTERNALS__: unknown;
  webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }

const marks = [[1, 0.5], [4, 0.4]].map(([page, offset]) => ({ id: `p${page}`, locationModel: "pdf-page-offset-v1", page, offset, label: `Page ${page}` }));
w.__TAURI_INTERNALS__ = { invoke: async (command: string) => command === "activate_pdf_bookmarks" ? "pdf:1"
  : command === "pdf_bookmarks" ? { records: structuredClone(marks), changed: false, warning: null }
  : command === "pdf_highlights" ? { records: [], changed: false, warning: null } : null };

const viewer = () => document.querySelector<HTMLElement>(".document-viewport")!;
const pageElement = (number: number) => document.querySelector<HTMLElement>(`.page[data-page-number="${number}"]`)!;
const page = () => Number(document.querySelector(".status-page")?.textContent?.match(/Page (\d+)/)?.[1] ?? 0);
const palette = () => document.querySelector(".command-palette");
const focused = () => document.querySelector<HTMLElement>('.command-row[data-focused="true"]')?.dataset.key;
async function until(predicate: () => unknown, message: string) {
  const end = performance.now() + 8_000;
  while (!predicate()) { check(performance.now() < end, `${message}: page=${page()}`); await sleep(25); }
}
async function press(key: string, init: KeyboardEventInit = {}) {
  const target = document.activeElement ?? document.body;
  for (const type of ["keydown", "keyup"]) target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...init }));
  await sleep();
}
/** The fraction of page `number` that is at the view's top edge. */
const at = (number: number) => { const box = pageElement(number).getBoundingClientRect(); return (viewer().getBoundingClientRect().top - box.top) / box.height; };

async function run() {
  const bytes = new Uint8Array(await (await fetch("/sizes.pdf")).arrayBuffer());
  await until(() => w.__jumpApp, "app missing");
  await w.__jumpApp.open({ kind: "pdf", name: "sizes.pdf", path: "/books/sizes.pdf", bytes });
  await until(() => pageElement(1)?.querySelector(".textLayer")?.textContent?.includes("Line 30 of page 1"), "PDF not ready");
  viewer().focus();
  await press("c", { code: "KeyC" });
  await press("=", { code: "Equal" });
  await sleep(400);
  const away: string[] = [];
  // It went back in most tries, not in all.
  for (let round = 1; round <= 5; round++) for (const [number, offset] of [[4, 0.4], [1, 0.5]] as const) {
    await press("M", { code: "KeyM", shiftKey: true });
    await until(() => palette() && focused(), "marks list");
    for (let i = 0; i < 4 && focused() !== `p${number}`; i++) await press("ArrowDown");
    check(focused() === `p${number}`, `no mark on page ${number}: ${focused()}`);
    await press("Enter");
    await until(() => !palette(), "the jump did not land");
    await sleep(700);
    if (page() !== number || Math.abs(at(number) - offset) > 0.03) away.push(`round ${round}: page ${number} at ${offset} ended on page ${page()} at ${at(page()).toFixed(3)}`);
  }
  check(!away.length, away.join("; "));
  // Settled, the reader follows ordinary scrolling again.
  viewer().scrollTop += viewer().clientHeight * 2.5;
  await until(() => page() > 1, "scrolling after a jump is not followed");
  bridge({ passed: true });
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
run().catch(error => bridge({ passed: false, error: String(error) }));
