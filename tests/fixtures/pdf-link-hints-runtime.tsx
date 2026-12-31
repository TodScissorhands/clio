// Letters on the links in view, in the real App, PdfReader and PDF.js: where
// they stand, which links have one, what each key does and what takes them
// away. The opener's call is answered here instead of by the browser.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import "../../src/index.css";

declare global {
  interface Window {
    __navApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __navRead: (path: string) => Promise<Uint8Array>;
  }
}
const files = new Map<string, Uint8Array>();
window.__navRead = async path => files.get(path.split("/").pop()!)!.slice();
// The opener plugin's IPC call, answered here instead of by the system browser.
const opened: string[] = [];
const ipc: string[] = [];
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: async (command: string, args: { url?: string }) => {
    ipc.push(command);
    if (command === "plugin:opener|open_url") opened.push(String(args.url));
  },
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const slot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]')!;
const viewport = () => slot().querySelector<HTMLElement>(".document-viewport")!;
const page = () => Number(slot().querySelector(".status-page")?.textContent?.match(/Page (\d+) \//)?.[1] ?? 0);
const pageElement = (number: number) => slot().querySelector<HTMLElement>(`.page[data-page-number="${number}"]`)!;
const offsetOn = (number: number) => {
  const rect = pageElement(number).getBoundingClientRect();
  return (viewport().getBoundingClientRect().top - rect.top) / rect.height;
};
// Never throws: it also builds failure messages while tabs change.
const describe = () => {
  let where = "-";
  try { where = `page=${page()} offset=${page() ? offsetOn(page()).toFixed(3) : "-"}`; } catch (error) { where = `unmeasured (${String(error)})`; }
  return `title=${document.title} ${where} opened=${opened.join(",")}`;
};
async function until(predicate: () => unknown, message: () => string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, message()); await sleep(25); }
  await sleep(60);
}
async function press(init: KeyboardEventInit) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  await sleep(40);
}
const back = () => press({ key: "Backspace", code: "Backspace" });
async function shown(name: string) {
  await until(() => document.title === `${name} — Clio` && slot()?.querySelector(".textLayer"), () => `${name} not shown: ${describe()}`);
}
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const bridge = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const hints = () => [...document.querySelectorAll<HTMLElement>(".link-hint:not([hidden])")];
const letters = () => hints().map(label => label.textContent).join(" ");
const said = () => slot().querySelector(".status-bar")!.textContent ?? "";
const f = () => press({ key: "f", code: "KeyF" });
const type = async (text: string) => { for (const key of text) await press({ key, code: `Key${key.toUpperCase()}` }); };
/** The links of page 1 in reading order, by the first line of each: its box in PDF points, and where it leads. */
const LINKS = [[240, 568, 5], [200, 508, 3], [36, 430, 4], [36, 270, "web"], [36, 218, 6], [36, 203, 6]] as const;
const ALL = "s a d f j k";
const show = async (what: string, expected = ALL) => { await f(); await until(() => letters() === expected, () => `${what}: the letters are "${letters()}", ${describe()}`); };
/** Each letter of page 1 stands at the start of its link: raised over it, or before it in the two rows of a list. */
function placed(what: string) {
  const area = viewport().getBoundingClientRect(), rect = pageElement(1).getBoundingClientRect(), scale = rect.width / 420;
  const at = hints().map(label => label.getBoundingClientRect());
  LINKS.forEach(([x, y], index) => {
    const label = at[index]!, left = rect.left + x * scale, top = rect.top + (700 - y) * scale, row = index > 3;
    const right = row ? Math.abs(label.right - Math.max(left, area.left + label.width)) < 5 && Math.abs((label.top + label.bottom) / 2 - top - 7 * scale) < 3
      : Math.abs(label.left - Math.max(left, area.left)) < 3 && Math.abs(label.bottom - top) < 6;
    check(right, `${what}: letter ${index} is at ${label.left},${label.top} to ${label.right},${label.bottom}, its link at ${left},${top}`);
    check(label.left >= area.left && label.right <= area.right && label.top >= area.top && label.bottom <= area.bottom, `${what}: letter ${index} is outside the page`);
    check(!at.some((other, before) => before < index && other.left < label.right && other.right > label.left && other.top < label.bottom && other.bottom > label.top), `${what}: letter ${index} covers another`);
  });
}

const evidence: Record<string, unknown> = {};
async function run() {
  for (const name of ["links.pdf", "plain.pdf"]) files.set(name, new Uint8Array(await (await fetch(`/${name}`)).arrayBuffer()));
  const open = (name: string, file: string, mode: "replace" | "new") => window.__navApp.open({ kind: "pdf", bytes: files.get(file)!.slice(), name, path: `/${name}/${file}` }, undefined, mode);
  await open("A.pdf", "links.pdf", "replace"); await shown("A.pdf");
  viewport().focus();
  const on = (number: number, what: string) => until(() => page() === number, () => `${what}: ${describe()}`);

  // Fitted to the page: one letter for each link that does something, in reading order; nothing moves.
  const place = () => `${page()} ${viewport().scrollTop} ${viewport().scrollLeft}`, start = place(), foot = said();
  await show("fit page"); placed("fit page");
  check(place() === start && said() === foot && document.activeElement === viewport(), `the letters moved something: ${start}, ${describe()}`);
  check([...document.querySelectorAll('[role="status"]')].some(status => status.textContent === "6 links"), "what is announced");
  await press({ key: "Escape" }); check(!letters() && place() === start, "Escape");

  // Each letter does what a click does, and Backspace returns; the web link reaches the opener once.
  for (const [index, [, , to]] of LINKS.entries()) {
    await show(`letter ${index}`); await type(ALL.split(" ")[index]!);
    if (to === "web") { await until(() => opened.length === 1, () => "the web link was not opened"); await sleep(200); check(opened.join() === "https://example.com/clio" && page() === 1, `opened ${opened}`); continue; }
    await on(to, `letter ${index}`); check(!letters(), "letters after a jump"); await back(); await on(1, `Backspace after letter ${index}`);
  }
  // With no wait between f and the letter, and none for a held one.
  const send = (kind: "keydown" | "keyup", key: string, repeat = false) => {
    const event = new KeyboardEvent(kind, { key, code: `Key${key.toUpperCase()}`, repeat, bubbles: true, cancelable: true });
    document.activeElement!.dispatchEvent(event); return event;
  };
  send("keydown", "f"); send("keyup", "f"); check(send("keydown", "a").defaultPrevented, "the letter reached the page"); for (let i = 0; i < 3; i++) send("keydown", "a", true); send("keyup", "a");
  await on(3, "f and a at once"); await sleep(300); check(page() === 3, "a held letter did something"); await back(); await on(1, "Backspace after f and a");
  send("keydown", "F"); for (let i = 0; i < 3; i++) send("keydown", "F", true); await sleep(100); check(letters() === ALL, `a held f with Caps Lock: ${letters()}`); send("keyup", "F");
  await press({ key: "Backspace" }); await sleep(200); check(!letters() && page() === 1, "Backspace with letters went back");

  // Wider, zoomed in and scrolled, and turned to Continuous: the letters stand on the links that are in view.
  await press({ key: "=" }); await sleep(400); viewport().scrollTop = 0; await sleep(100);
  const inView = () => LINKS.filter(([, y]) => { const rect = pageElement(1).getBoundingClientRect(); return rect.top + (700 - y + 10) * rect.width / 420 < viewport().getBoundingClientRect().bottom; }).length;
  const fitted = inView(); check(fitted > 1 && fitted < 6, `${fitted} links in view at fit width`);
  await f(); await until(() => hints().length === fitted, () => `fit width: ${letters()}, ${fitted} expected`);
  const first = hints()[0]!.getBoundingClientRect(), rect = pageElement(1).getBoundingClientRect();
  check(Math.abs(first.left - rect.left - 240 * rect.width / 420) < 3 && Math.abs(first.bottom - rect.top - 132 * rect.width / 420) < 6, "fit width: the first letter's place");
  viewport().scrollTop += 30; await until(() => !letters(), () => "scrolling left the letters");
  await press({ key: "w" }); await sleep(300); await press({ key: "+" }); await sleep(400);
  viewport().scrollTop = 60; await sleep(200);
  await f(); await until(letters, () => "zoomed in: no letters");
  const zoomed = pageElement(1).getBoundingClientRect(), one = hints()[0]!.getBoundingClientRect();
  check(Math.abs(one.left - zoomed.left - 240 * zoomed.width / 420) < 3 && Math.abs(one.bottom - zoomed.top - 132 * zoomed.width / 420) < 6, `zoomed in: ${one.left},${one.bottom} on a page at ${zoomed.left},${zoomed.top}`);
  await press({ key: "Escape" }); await press({ key: "w" }); await sleep(400); await press({ key: "c" }); await sleep(400);
  await show("Continuous"); placed("Continuous"); await type("a"); await on(3, "a letter in Continuous"); await back(); await on(1, "Backspace in Continuous");
  await press({ key: "c" }); await sleep(400);

  // A spread: the left page first, then the right one's hundred, with two letters each. The first narrows, Backspace takes it back.
  await press({ key: "F", code: "KeyF", shiftKey: true }); await until(() => pageElement(2)?.querySelectorAll(".annotationLayer a").length === 100, () => "the spread's second page");
  check(!letters(), "Shift+F showed letters"); await sleep(400);
  await f(); await until(() => hints().length === 106, () => `a spread: ${hints().length} letters`);
  const labels = hints(), right = pageElement(2).getBoundingClientRect().left;
  check(labels.every((label, index) => label.textContent!.length === 2 && (label.getBoundingClientRect().left > right - 4) === index > 5), "a spread's order");
  await type("s"); check(hints().length === 14 && hints().every(label => label.textContent!.startsWith("s")), `after s: ${letters()}`);
  await press({ key: "Backspace" }); check(hints().length === 106, "Backspace did not take the first letter back");
  await type("sl"); await until(() => page() !== 1 && !letters(), () => `two letters: ${describe()}`); await back(); await on(1, "Backspace after two letters");
  await press({ key: "w" }); await sleep(400);

  // The time to a hundred letters.
  await press({ key: "PageDown", code: "PageDown" }); await on(2, "the page with a hundred"); await sleep(400);
  const times: number[] = [];
  for (let i = 0; i < 5; i++) {
    const began = performance.now(); send("keydown", "f"); send("keyup", "f");
    while (!hints().length) { check(performance.now() - began < 2_000, "no letters"); await new Promise(resolve => setTimeout(resolve, 0)); }
    times.push(performance.now() - began); evidence.links = hints().length;
    await sleep(60); await press({ key: "Escape" }); await sleep(60);
  }
  evidence.ms = times.map(Math.round);
  check(Number(evidence.links) === 100 && Math.min(...times) < 50, `slow or few: ${JSON.stringify(evidence)}`);

  // What takes them away; another key does its own job too.
  await open("C.pdf", "links.pdf", "replace"); await shown("C.pdf"); viewport().focus(); await on(1, "C opens at the start"); await sleep(400);
  if (letters()) check(false, "letters in a new document");
  const some = async (what: string) => { await f(); await until(letters, () => `${what}: no letters`); };
  await some("a resize"); window.dispatchEvent(new Event("resize")); await until(() => !letters(), () => "a resize left the letters"); await sleep(300);
  await some("a wheel"); viewport().dispatchEvent(new WheelEvent("wheel", { deltaY: 1, bubbles: true, cancelable: true })); await until(() => !letters(), () => "a wheel left the letters"); await sleep(300);
  await some("a press"); viewport().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); await until(() => !letters(), () => "a press left the letters");
  await some("zoom"); await press({ key: "+" }); await until(() => !letters(), () => "a zoom left the letters"); await sleep(300); await press({ key: "-" }); await sleep(300);
  await some("the palette"); await press({ key: ":" }); await until(() => document.querySelector(".command-palette") && !letters(), () => "the palette over letters");
  await press({ key: "Escape" }); await until(() => !document.querySelector(".command-palette"), () => "the palette stays"); viewport().focus();
  await some("a page turn"); await press({ key: "End" }); await until(() => page() > 4 && !letters(), () => "a page turn left the letters"); await sleep(300);
  await f(); await until(() => said().includes("No links on this page"), () => `no links: ${said()}`); check(!letters(), "letters with no links");
  await press({ key: "Home" }); await on(1, "Home again"); await sleep(300);
  // Another tab, and back: never an old letter.
  await some("another tab"); await open("B.pdf", "plain.pdf", "new"); await shown("B.pdf"); check(!letters(), "letters in the other tab");
  viewport().focus(); await f(); await until(() => said().includes("No links on this page"), () => "the other tab's links");
  let old = false; const watch = new MutationObserver(() => { old ||= !!letters(); }); watch.observe(document.body, { childList: true, subtree: true, attributes: true });
  await press({ key: "1", code: "Digit1", ctrlKey: true }); await shown("C.pdf"); await sleep(200); watch.disconnect();
  check(!old && !letters(), "old letters on coming back");
  viewport().focus(); await some("after coming back"); await press({ key: "Escape" });
  check(opened.length === 1, `the opener was called ${opened.length} times`);
}
localStorage.clear();
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
const mounted = async () => { for (let i = 0; i < 400 && !window.__navApp; i++) await sleep(25); };
void mounted().then(run)
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
