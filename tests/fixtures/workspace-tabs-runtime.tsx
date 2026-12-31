import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import type { ReadingPosition } from "../../src/platform/readingPosition";
import { applyChromeSize, LOCAL_SETTINGS_KEYS } from "../../src/settings/globalSettings";
import { DEFAULT_RECOLOR_SETTINGS, RecolorShaderRenderer } from "../../src/pdf/recolor";
import { drawTabThumb, livePicturesForTests, PICTURE_ASPECT, THUMB_HEIGHT, THUMB_WIDTH } from "../../src/workspace/tabPicture";
import type { TabPicture } from "../../src/workspace/tabPicture";
import { COVER_PAINT_CAP_MS, PICTURE_RELEASE_MARGIN_MS } from "../../src/workspace/useWorkspaceTabs";
import "../../src/index.css";

declare global {
  interface Window {
    __tabsApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __tabsRead: (path: string) => Promise<Uint8Array>;
    __tabsLoad: (path: string) => Promise<ReadingPosition | null>;
    __tabsSave: (path: string, position: ReadingPosition) => Promise<void>;
    __snapshotDone: boolean;
  }
}
const records = new Map<string, ReadingPosition>();
const reads: string[] = [];
let pdf: Uint8Array;
window.__tabsLoad = async path => records.get(path) ?? null;
window.__tabsSave = async (path, position) => { records.set(path, position); };
window.__tabsRead = async path => { reads.push(path); return pdf.slice(); };

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const title = (): string => document.title;
async function until(predicate: () => unknown, message: () => string) {
  const end = performance.now() + 10_000;
  while (!predicate()) { check(performance.now() < end, message()); await sleep(25); }
  await sleep(50);
}
const slots = () => [...document.querySelectorAll<HTMLElement>(".workspace-slot")];
const shownSlot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]');
const status = () => shownSlot()?.querySelector(".status-page")?.textContent ?? "";
const describe = () => `title=${title()} status=${status()} slots=${slots().map(slot => slot.dataset.shown).join(",")}`;

async function press(init: KeyboardEventInit, release = true) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  if (release) target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  await sleep(30);
}
/** Holds Ctrl and presses Tab (1) or Shift+Tab (-1) for each step, without releasing Ctrl. */
async function holdCtrlTab(steps: readonly (1 | -1)[]) {
  for (const step of steps) await press({ key: "Tab", code: "Tab", ctrlKey: true, shiftKey: step < 0 }, false);
}
async function releaseCtrl() {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Control", code: "ControlLeft" }));
  await sleep(30);
}
const ctrlTab = async (...steps: (1 | -1)[]) => { await holdCtrlTab(steps); await releaseCtrl(); };
/** Longer than RECENT_DWELL_MS: the shown tab joins the front of the recent order. */
const dwell = () => sleep(900);
const footer = () => document.querySelector<HTMLElement>(".tab-footer");
/**
 * Whether the footer and its lit name can be seen: shown, with a real box on
 * screen (no zero height from the empty title element it covers), and the
 * lit name laid out whole inside it.
 */
function footerVisibility(): string | null {
  const node = footer();
  if (!node) return "no .tab-footer";
  const style = getComputedStyle(node);
  if (node.hidden || style.display === "none" || style.visibility !== "visible") return `hidden (${node.hidden}, ${style.display}, ${style.visibility})`;
  const box = node.getBoundingClientRect();
  if (box.width < 40 || box.height < 12) return `footer box ${box.width}×${box.height}`;
  if (box.bottom > innerHeight + 0.5 || box.top < 0 || box.right > innerWidth + 0.5) return `footer off screen ${JSON.stringify(box)} in ${innerWidth}×${innerHeight}`;
  const mode = node.dataset.mode;
  const lit = node.querySelector<HTMLElement>(mode === "list" || mode === "switcher" ? ".tab-list .is-lit" : ".tab-title");
  const text = lit?.getBoundingClientRect();
  if (!text || text.width < 1 || text.height < 8) return `lit name box ${text?.width}×${text?.height}`;
  if (text.top < box.top - 0.5 || text.bottom > box.bottom + 0.5) return `lit name ${text.top}–${text.bottom} clipped by footer ${box.top}–${box.bottom}`;
  return null;
}
/**
 * The lit tab's fill in the list: the palette's, the footer's whole height,
 * a character past its number and name, and on that tab only.
 */
function litFill(): string | null {
  const node = footer()!, lit = node.querySelector<HTMLElement>(".tab-list .is-lit")!;
  const probe = document.createElement("i");
  probe.style.background = "var(--tab-fill)";
  node.append(probe);
  const want = getComputedStyle(probe).backgroundColor;
  probe.remove();
  const filled = [...node.querySelectorAll<HTMLElement>(".tab-list > *")].filter(item => getComputedStyle(item).backgroundColor !== "rgba(0, 0, 0, 0)");
  if (filled.length !== 1 || filled[0] !== lit || getComputedStyle(lit).backgroundColor !== want) return `${filled.map(item => item.textContent).join()} filled ${getComputedStyle(lit).backgroundColor}, want ${want}`;
  const box = lit.getBoundingClientRect(), bar = node.getBoundingClientRect();
  if (Math.abs(box.top - bar.top) > 0.5 || Math.abs(box.bottom - bar.bottom) > 0.5) return `${box.top} to ${box.bottom} in ${bar.top} to ${bar.bottom}`;
  const left = lit.querySelector(".tab-index")!.getBoundingClientRect().left - box.left, name = lit.querySelector(".tab-label")!.getBoundingClientRect();
  const flag = lit.querySelector<HTMLElement>(".tab-flag"), right = box.right - (flag?.textContent ? flag.getBoundingClientRect().right : name.right);
  if (left < 4 || Math.abs(left - right) > 0.5 || box.left < bar.left - 0.5) return `padding ${left} and ${right}, from ${box.left} in ${bar.left}`;
  return null;
}
/** The footer list's tab names (without their `n:` and flags), its numbers and its flags. */
const footerNames = () => [...footer()?.querySelectorAll(".tab-list .tab-name") ?? []].map(name => name.querySelector(".tab-label")?.textContent ?? "");
const footerNumbers = () => [...footer()?.querySelectorAll(".tab-list .tab-index") ?? []].map(n => n.textContent).join();
const footerFlags = () => [...footer()?.querySelectorAll(".tab-list .tab-name") ?? []].map(name => name.querySelector(".tab-flag")?.textContent ?? "").join();
/** The lit name in the list while it shows (lowercase hyphen form), otherwise the title. */
const litName = () => {
  const mode = footer()?.dataset.mode;
  return mode === "list" || mode === "switcher"
    ? footer()?.querySelector(".tab-list .is-lit .tab-label")?.textContent ?? ""
    : footer()?.querySelector(".tab-title")?.textContent ?? "";
};
const digit = (n: number, modifier: "ctrl" | "alt") => press({ key: String(n), code: `Digit${n}`, ctrlKey: modifier === "ctrl", altKey: modifier === "alt" });

/** Waits until `name` is the shown, painted tab, optionally on `page`. */
async function shown(name: string, page?: number) {
  await until(() => title() === `${name} — Clio` && shownSlot()?.querySelector(".textLayer") &&
    (page === undefined || status().includes(`Page ${page} /`)), () => `${name}${page ? ` page ${page}` : ""} not shown: ${describe()}`);
  await sleep(100);
}
async function openTab(path: string, mode: "replace" | "new") {
  const name = path.split("/").pop()!;
  await window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name, path }, undefined, mode);
  await shown(name);
}
async function goToPage(number: number) {
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "g" });
  const input = shownSlot()!.querySelector<HTMLInputElement>('[aria-label="Page number"]');
  check(input, "page editor missing");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, String(number));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(30); await press({ key: "Enter" });
  await until(() => status().includes(`Page ${number} /`), () => `page ${number} not reached: ${describe()}`);
  // Let the debounced position save land.
  await sleep(900);
}
/** Page canvases still holding pixels, per hidden (live background) tab. */
const hiddenCanvases = () => slots().filter(slot => slot.dataset.shown === "false")
  .map(slot => [...slot.querySelectorAll<HTMLCanvasElement>(".canvasWrapper canvas")].filter(canvas => canvas.width > 0 && canvas.height > 0).length);

// The WebKit test runner installs this native-only test message boundary.
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const bridge = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
async function nativeKeys(...keys: string[]) {
  window.__snapshotDone = false;
  bridge({ nativeClickKeys: keys, click: false });
  await until(() => window.__snapshotDone, () => `native keys ${keys.join(" ")} not delivered`);
  await sleep(150);
}

const evidence: Record<string, unknown> = {};
// Set when a waking tab's picture (TabPictureCover) enters the page.
let pictureSeen = false;
// A tab with no picture that fits is covered by the page left, until it has painted (coverWaking).
let pageLeftSeen = false;
/** The last cover shown: its image URL, or "canvas" for a picture not yet encoded; and the stored picture it shows. */
let coverSource: string | null = null;
let coverPicture: TabPicture | null = null;
new MutationObserver(records => {
  for (const record of records) for (const node of record.addedNodes) {
    const cover = node instanceof Element ? (node.matches(".tab-picture") ? node : node.querySelector(".tab-picture")) : null;
    if (!cover) continue;
    if (cover.closest("[data-cover='page-left']")) { pageLeftSeen = true; continue; }
    pictureSeen = true;
    coverSource = cover instanceof HTMLImageElement ? cover.src : "canvas";
    coverPicture = [...livePicturesForTests()].find(picture => picture.url === coverSource) ?? null;
  }
}).observe(document.body, { childList: true, subtree: true });
/** Waits two frames, then until `measure` gives the same value two frames running: the layout has settled. */
async function settled(measure: () => number) {
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  await frame(); await frame();
  let last = measure();
  for (let attempt = 0; attempt < 60; attempt++) {
    await frame(); await frame();
    const now = measure();
    if (now === last) return;
    last = now;
  }
  throw new Error(`the layout did not settle: ${last}`);
}
/** Waits until the slots and the live pictures have not changed for 2.5 s. */
async function settleTabs() {
  const ids = new WeakMap<TabPicture, number>();
  let next = 0;
  const signature = () => `${slots().map(slot => slot.dataset.slotKey).join(",")}|${[...livePicturesForTests()].map(picture => {
    if (!ids.has(picture)) ids.set(picture, next++);
    return ids.get(picture);
  }).join(",")}|${document.querySelectorAll(".tab-picture").length}`;
  let last = signature(), since = performance.now();
  const deadline = performance.now() + 15_000;
  while (performance.now() - since < 2_500) {
    check(performance.now() < deadline, `the tabs did not settle: ${describe()}`);
    await sleep(50);
    const now = signature();
    if (now !== last) { last = now; since = performance.now(); }
  }
}
/**
 * Opens `path` and samples every animation frame until its page shows. A frame
 * is blank when the shown slot's viewport has neither a tab picture nor a
 * visible, non-empty page canvas in view.
 */
async function openSampled(path: string, mode: "replace" | "new") {
  const name = path.split("/").pop()!;
  const frames: { t: number; blank: boolean; covered: boolean; title: string }[] = [];
  let done = false;
  const sample = () => {
    const slot = shownSlot();
    const viewport = slot?.querySelector<HTMLElement>(".document-viewport");
    const covered = !!slot?.querySelector(".tab-picture");
    const bounds = viewport?.getBoundingClientRect();
    const canvas = !!viewport && !!bounds && [...viewport.querySelectorAll<HTMLCanvasElement>(".page canvas")].some(page => {
      if (!page.width || !page.height || getComputedStyle(page).visibility === "hidden") return false;
      const rect = page.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom;
    });
    frames.push({ t: performance.now(), blank: !covered && !canvas, covered, title: title() });
    if (title() === `${name} — Clio` && canvas && !covered) { done = true; return; }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  const opening = window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name, path }, undefined, mode);
  await until(() => done, () => `${name} never showed its page (${frames.length} frames): ${describe()}`);
  await opening;
  await shown(name);
  const blank = frames.flatMap((frame, index) => frame.blank ? [{ index, ms: (frames[index + 1]?.t ?? frame.t) - frame.t }] : []);
  return {
    frames: frames.length,
    blankFrames: blank.length,
    blankMs: Math.round(blank.reduce((total, frame) => total + frame.ms, 0)),
    coveredFrames: frames.filter(frame => frame.covered).length,
    blankAt: blank.slice(0, 6).map(frame => `${frame.index}:${frames[frame.index]!.title}`),
  };
}
async function run() {
  pdf = new Uint8Array(await (await fetch("/status.pdf")).arrayBuffer());
  check(title() === "Clio" && slots().length === 1, `idle start: ${describe()}`);

  // Ctrl+O into the idle reader; Ctrl+PageDown stays a page turn.
  await openTab("/t/A.pdf", "replace");
  await goToPage(2);
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "PageDown", code: "PageDown", ctrlKey: true });
  await until(() => status().includes("Page 3 /") && title() === "A.pdf — Clio", () => `Ctrl+PageDown did not turn the page: ${describe()}`);
  await sleep(900);

  // Ctrl+T: new tabs go last. Four stay awake: the active tab, its next and
  // previous tab in tab order and the most recently read other. Each is read
  // (shown past the dwell); from C (awake C, D, B, E), A sleeps after saving its place.
  await openTab("/t/B.pdf", "new"); await dwell();
  await openTab("/t/C.pdf", "new"); await dwell();
  await openTab("/t/D.pdf", "new"); await dwell();
  await openTab("/t/E.pdf", "new"); await dwell();
  await digit(3, "alt");
  await shown("C.pdf"); await dwell();
  await until(() => slots().length === 4, () => `the tab outside the awake set did not sleep: ${describe()}`);
  check(records.get("/t/A.pdf")?.page === 3, `sleeping tab lost its saved page: ${JSON.stringify(records.get("/t/A.pdf"))}`);
  check(slots().filter(slot => slot.dataset.shown === "false").every(slot => slot.inert && slot.getAttribute("aria-hidden") === "true"),
    "background tabs are not inert and hidden");

  // Live background tabs keep only their visible page's canvas.
  await until(() => hiddenCanvases().length === 3 && hiddenCanvases().every(count => count === 1),
    () => `background canvases not trimmed: ${JSON.stringify(hiddenCanvases())}`);
  evidence.backgroundCanvases = hiddenCanvases();

  // Only the shown reader takes keys.
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "g" });
  check(document.querySelectorAll('[aria-label="Page number"]').length === 1, "a background reader reacted to a key");
  await press({ key: "Escape" });

  // Alt+1 wakes A at its place, showing the picture of its last view until
  // its first page renders (awake A, B, E, C); D sleeps.
  pictureSeen = false;
  coverSource = null;
  coverPicture = null;
  const beforeWake = new Set(livePicturesForTests());
  await digit(1, "alt");
  await shown("A.pdf", 3);
  check(reads.includes("/t/A.pdf"), "A woke without reading its file again");
  check(pictureSeen, "A woke without showing its picture");
  await until(() => !document.querySelector(".tab-picture"), () => `the picture stayed over the live page: ${describe()}`);
  await until(() => slots().length === 4, () => `waking did not put a tab outside the awake set to sleep: ${describe()}`);
  // Once the cover has gone, A's picture is released and gone from the map.
  {
    const covered = coverPicture as TabPicture | null;
    const shownPicture = coverSource === "canvas" ? null : covered && beforeWake.has(covered) ? covered : null;
    check(coverSource === "canvas" || shownPicture, `the cover's picture ${coverSource} was not a stored picture`);
    await sleep(PICTURE_RELEASE_MARGIN_MS + 200);
    const live = livePicturesForTests();
    if (shownPicture) check(!live.has(shownPicture) && shownPicture.url === null, `A's picture was not released after the cover went (${live.size} live)`);
    else check([...beforeWake].some(picture => !live.has(picture)), "no picture was released after A woke and its cover went");
    evidence.wakeRelease = `${beforeWake.size} → ${live.size} live pictures, cover ${coverSource === "canvas" ? "canvas" : "image"}`;
  }

  // A picture taken before the document colours changed is stale: with saved
  // colours (r) now on, D wakes without its plain picture, then they go off.
  const recolored = () => shownSlot()?.querySelector<HTMLElement>(".reader-layout")?.dataset.recolor === "true";
  // A just-woken reader may still be settling its focus: press again until it takes the key.
  const toggleColours = async (on: boolean) => {
    for (let attempt = 0; attempt < 5 && recolored() !== on; attempt++) {
      shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
      await press({ key: "r", code: "KeyR" });
      await sleep(300);
    }
    await until(() => recolored() === on, () => `saved colours did not turn ${on ? "on" : "off"}: ${describe()}`);
  };
  // Let A's dwell promote it and any background wake it causes finish first:
  // a tab woken in the background and put back to sleep takes a new picture, so
  // D must be asleep, holding its plain picture, before the colours change.
  // A tab put to sleep stays in the page until its position is flushed (up to
  // SLEEP_FLUSH_LIMIT_MS, 2 s), so settled means 2.5 s with no change in the
  // slots or the live pictures.
  await dwell();
  await settleTabs();
  await toggleColours(true);
  pictureSeen = false; pageLeftSeen = false;
  const plain = () => [...livePicturesForTests()].filter(picture => picture.appearance === "plain");
  const plainBefore = new Set(plain());
  check(plainBefore.size >= 1, `before D woke, no sleeping tab kept a plain picture: live ${JSON.stringify([...livePicturesForTests()].map(picture => [picture.appearance.slice(0, 20), picture.url ? "url" : picture.canvas ? "canvas" : "none"]))}, ${describe()}, ${slots().map(slot => slot.querySelector(".reader-layout")?.getAttribute("data-appearance")?.slice(0, 12)).join("|")}`);
  await digit(4, "alt");
  await shown("D.pdf");
  check(reads.includes("/t/D.pdf"), "D did not wake from sleep");
  check(!pictureSeen, "D showed a picture taken before the colours changed");
  check(pageLeftSeen, "the page left did not stay until D had painted");
  // D's stale picture is released on wake, not kept (a background tab going to sleep may add a new one).
  {
    const kept = [...plainBefore].filter(picture => livePicturesForTests().has(picture)).length;
    check(kept === plainBefore.size - 1, `D's stale picture was not released: ${kept} of ${plainBefore.size} earlier plain pictures kept`);
  }
  // Saved colours are in keep-hue (a pixel mode, preset at start): a woken
  // page's canvas stays hidden until its recolour commits, so its recoloured
  // picture must cover the slot until then, with no bare frame between them.
  // A reader keeps the colours it mounted with, so only a tab woken since the
  // colours went on sleeps with a recoloured picture: visit tabs (each wakes
  // recoloured) until the one sleeping tab holds such a picture.
  const names = ["a", "b", "c", "d", "e"];
  const sleeper = () => {
    const asleep = [...document.querySelectorAll(".tab-list .tab-name.is-asleep .tab-label")].map(label => label.textContent ?? "");
    const recoloured = [...livePicturesForTests()].some(picture => picture.appearance !== "plain" && (picture.url || picture.canvas));
    return asleep.length === 1 && recoloured ? asleep[0]! : null;
  };
  const visited: string[] = [];
  for (const position of [2, 5, 3, 1]) {
    await dwell();
    await settleTabs();
    if (sleeper()) break;
    await digit(position, "alt");
    await shown(`${names[position - 1]!.toUpperCase()}.pdf`);
    visited.push(names[position - 1]!);
  }
  if (!sleeper()) { await dwell(); await settleTabs(); }
  {
    check(sleeper(), `no sleeping tab with a recoloured picture after visiting ${visited.join(", ")}: live ${JSON.stringify([...livePicturesForTests()].map(picture => [picture.appearance.slice(0, 40), picture.url ? "url" : picture.canvas ? "canvas" : "none"]))}`);
    const name = sleeper()!.toUpperCase();
    const position = "ABCDE".indexOf(name) + 1;
    check(position > 0, `unexpected sleeping tab ${name}`);
    const pageCanvas = () => {
      const page = /Page (\d+) \//.exec(status())?.[1];
      return page ? shownSlot()?.querySelector<HTMLCanvasElement>(`.page[data-page-number="${page}"] .canvasWrapper canvas`) ?? null : null;
    };
    const visible = (canvas: HTMLCanvasElement | null) => !!canvas && canvas.width > 0 && getComputedStyle(canvas).visibility !== "hidden";
    let frames = 0, done = false, hiddenFrames = 0;
    const bare: string[] = [];
    const sample = () => {
      frames += 1;
      const canvas = pageCanvas();
      const covered = !!document.querySelector(".tab-picture");
      if (canvas && getComputedStyle(canvas).visibility === "hidden") hiddenFrames += 1;
      if (!covered && !visible(canvas)) bare.push(`frame ${frames}: ${title()}, canvas ${canvas ? (canvas.width > 0 ? "hidden" : "empty") : "missing"}`);
      if (title() === `${name}.pdf — Clio` && visible(canvas)) { done = true; return; }
      requestAnimationFrame(sample);
    };
    // Here the shader finishes inside pagerendered, so the canvas is never
    // hidden for a frame. Make it a slow shader, as on slower hardware or the
    // CPU fallback: the same recolour, committed about 50 ms later.
    const shader = RecolorShaderRenderer.getInstance();
    const render = shader.render;
    shader.render = (...args: Parameters<typeof render>) => new Promise<boolean>((resolve, reject) => {
      window.setTimeout(() => { Promise.resolve(render.apply(shader, args)).then(resolve, reject); }, 50);
    });
    pictureSeen = false;
    requestAnimationFrame(sample);
    try {
      await digit(position, "alt");
      await until(() => done, () => `${name}'s page canvas never showed after the wake (${frames} frames): ${describe()}`);
    } finally { shader.render = render; }
    evidence.recolouredWake = { visited, tab: name, framesSampled: frames, hiddenCanvasFrames: hiddenFrames, pictureSeen, bare };
    check(pictureSeen, `${name} woke without showing its recoloured picture`);
    check(bare.length === 0, `the picture went before the recoloured page showed: ${bare.slice(0, 5).join("; ")}`);
    await shown(`${name}.pdf`);
    // Back on D, as before this case, so the tab history below is unchanged.
    if (name !== "D") { await dwell(); await digit(4, "alt"); await shown("D.pdf"); }
  }
  await toggleColours(false);
  await digit(1, "alt");
  await shown("A.pdf", 3);

  // At rest the footer shows the short title; holding Alt lists every tab as
  // n:name in tab order, the active tab filled and - on the previous one, in
  // the system monospace; releasing it settles back.
  await until(() => footer()?.dataset.mode === "rest" && litName() === "A", () => `footer not at rest on A: ${footer()?.outerHTML}`);
  check(footerVisibility() === null, `the footer cannot be seen at rest: ${footerVisibility()}`);
  await press({ key: "Alt", code: "AltLeft", altKey: true }, false);
  await until(() => footer()?.dataset.mode === "list", () => `holding Alt did not list the tabs: ${footer()?.outerHTML}`);
  check(footerVisibility() === null, `the footer cannot be seen with Alt held: ${footerVisibility()}`);
  evidence.footerBox = JSON.stringify(footer()!.getBoundingClientRect());
  check(footerNames().join() === "a,b,c,d,e" && litName() === "a", `Alt list: ${footerNames().join()} lit ${litName()}`);
  check(footerNumbers() === "1:,2:,3:,4:,5:", `Alt list numbers: ${footerNumbers()}`);
  check(footerFlags() === ",,,-,", `Alt list flags (A active, D previous): ${footerFlags()}`);
  check(!footer()!.querySelector(".tab-range, sup"), "five tabs folded or used superscript numbers");
  {
    const family = getComputedStyle(footer()!.querySelector(".tab-list .tab-label")!).fontFamily;
    check(/monospace/.test(family) && getComputedStyle(footer()!.querySelector(".tab-title")!).fontFamily === family, `footer font: ${family}`);
  }
  check(litFill() === null, `the lit tab's fill: ${litFill()}`);
  const litStyle = getComputedStyle(footer()!.querySelector(".tab-list .is-lit")!);
  check(litStyle.transitionDuration.split(",").every(duration => parseFloat(duration) === 0), `the lit name has a transition: ${litStyle.transitionProperty} ${litStyle.transitionDuration}`);
  await press({ key: "Alt", code: "AltLeft" });
  await until(() => footer()?.dataset.mode === "rest", () => `releasing Alt did not settle: ${footer()?.outerHTML}`);

  // The footer stays steady through Alt+number: every frame of Alt+2, Alt+3
  // and the release shows the same .tab-footer node at full opacity, the lit
  // name never fades while Alt is held, and no whisper follows (the list
  // already showed the lit name).
  {
    const effectiveOpacity = (element: Element | null) => {
      let value = element ? 1 : 0;
      for (let node = element; node; node = node.parentElement) value *= Number(getComputedStyle(node).opacity);
      return value;
    };
    const frames: string[] = [];
    let first: Element | null = null, swapped = 0, missing = 0, minFooter = 1, minLitHeld = 1, whispers = 0, held = true, sampling = true;
    let animated = 0;
    const litHeld = new Set<string>();
    const start = performance.now();
    const sample = () => {
      if (!sampling) return;
      const node = document.querySelector<HTMLElement>(".tab-footer");
      if (!node) missing++;
      else if (first === null) first = node;
      else if (node !== first) swapped++;
      const mode = node?.dataset.mode ?? "none";
      if (mode === "whisper") whispers++;
      const lit = node?.querySelector(mode === "list" ? ".tab-list .is-lit" : ".tab-title") ?? null;
      const footerOpacity = effectiveOpacity(node), litOpacity = effectiveOpacity(lit);
      if (node) minFooter = Math.min(minFooter, footerOpacity);
      const litText = (mode === "list" ? lit?.querySelector(".tab-label")?.textContent : lit?.textContent) ?? "-";
      if (held) {
        minLitHeld = Math.min(minLitHeld, litOpacity);
        litHeld.add(litText);
        // A switch re-plans the row at once: nothing in the list animates.
        animated += node?.querySelector(".tab-list")?.getAnimations({ subtree: true }).length ?? 0;
      }
      frames.push(`${Math.round(performance.now() - start)}ms ${mode} ${litText} ${footerOpacity.toFixed(2)}/${litOpacity.toFixed(2)}${node && node !== first ? " NEW" : ""}`);
      requestAnimationFrame(sample);
    };
    await press({ key: "Alt", code: "AltLeft", altKey: true }, false);
    await until(() => footer()?.dataset.mode === "list", () => `holding Alt did not list the tabs: ${footer()?.outerHTML}`);
    // Let the list's own 150 ms fade-in (the rest-to-list mode change) finish; switches must not fade at all.
    await sleep(200);
    requestAnimationFrame(sample);
    await press({ key: "2", code: "Digit2", altKey: true }); await shown("B.pdf");
    await press({ key: "3", code: "Digit3", altKey: true }); await shown("C.pdf");
    held = false;
    await press({ key: "Alt", code: "AltLeft" });
    await sleep(1200);
    sampling = false;
    const summary = () => `swapped=${swapped} missing=${missing} minFooter=${minFooter.toFixed(2)} minLitHeld=${minLitHeld.toFixed(2)} whispers=${whispers} animated=${animated} lit=${[...litHeld].join()}\n${frames.filter((_, i) => i % 3 === 0).join("\n")}`;
    evidence.footerFrames = summary().split("\n").slice(0, 40);
    check(swapped === 0 && missing === 0, `the footer remounted during Alt+number: ${summary()}`);
    check(minFooter >= 0.99 && minLitHeld >= 0.99, `the footer faded during Alt+number: ${summary()}`);
    check(animated === 0, `the list animated during Alt+number: ${summary()}`);
    check(litHeld.has("b") && litHeld.has("c"), `the lit name did not follow Alt+2 and Alt+3: ${summary()}`);
    check(whispers === 0 && footer()?.dataset.mode === "rest", `a whisper followed a switch made in the list: ${summary()}`);
  }

  // A message in the reader's footer takes the title's place; Alt's list covers it, and it is still there after.
  {
    const message = () => shownSlot()?.querySelector<HTMLElement>(".status-message") ?? null;
    const layer = (name: string) => getComputedStyle(footer()!.querySelector(name)!).opacity;
    const covers = () => {
      const over = footer()!.getBoundingClientRect(), under = message()!.getBoundingClientRect();
      return getComputedStyle(footer()!).backgroundColor === getComputedStyle(shownSlot()!.querySelector(".status-bar")!).backgroundColor && over.left <= under.left && over.right >= under.right && over.top <= under.top && over.bottom >= under.bottom;
    };
    const dim = getComputedStyle(footer()!.querySelector(".tab-title")!).color;
    shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
    await press({ key: "]", code: "BracketRight" });
    check(message()?.textContent === "No contents" && footer()?.dataset.mode === "message" && layer(".tab-title-layer") === "0" && layer(".tab-list") === "0", `a message with the title over it: ${footer()?.outerHTML}`);
    check(getComputedStyle(footer()!).backgroundColor === "rgba(0, 0, 0, 0)", "the tab footer covers the message");
    await press({ key: "Alt", code: "AltLeft", altKey: true }, false);
    check(footer()?.dataset.mode === "list" && layer(".tab-list") === "1" && layer(".tab-title-layer") === "0" && message() && covers(), `Alt over a message: ${footer()?.outerHTML}`);
    await press({ key: "Alt", code: "AltLeft" });
    check(footer()?.dataset.mode === "message" && message(), "the message did not come back after the list");
    // The whisper is newer: it covers the message. A message newer than the whisper covers it.
    await digit(2, "alt"); await until(() => title() === "B.pdf — Clio", describe);
    check(footer()?.dataset.mode === "whisper" && getComputedStyle(footer()!.querySelector(".tab-title")!).color !== dim, `whisper: ${footer()?.outerHTML}`);
    await press({ key: "]", code: "BracketRight" });
    check(footer()?.dataset.mode === "message" && message()?.textContent === "No contents", `a message during the whisper: ${footer()?.outerHTML}`);
    await until(() => !message(), () => "the message stayed");
    check(footer()?.dataset.mode === "rest" && getComputedStyle(footer()!.querySelector(".tab-title")!).color === dim, `the title is not back, dim: ${footer()?.outerHTML}`);
    // Back in the first tab nothing is left of its message.
    await digit(3, "alt"); await shown("C.pdf");
    await until(() => footer()?.dataset.mode === "rest", () => `the whisper did not settle: ${footer()?.outerHTML}`);
    await dwell();
  }

  // After a switch the full title whispers for about a second, then settles.
  await digit(2, "alt"); await shown("B.pdf");
  check(footer()?.dataset.mode === "whisper", `no whisper after a switch: ${footer()?.outerHTML}`);
  await until(() => footer()?.dataset.mode === "rest", () => `the whisper did not settle: ${footer()?.outerHTML}`);
  await dwell();
  await digit(3, "alt"); await shown("C.pdf"); await dwell();
  await digit(1, "alt"); await shown("A.pdf"); await dwell();

  // Ctrl+Tab steps through the tabs in tab order (A B C D E), wrapping: a tap
  // goes to the next tab, Ctrl+Shift+Tab to the previous one. A tap shorter
  // than the preview delay never shows the footer list (sampled every frame),
  // and a switch made with no list showing whispers.
  {
    const modes = new Set<string>();
    let sampling = true;
    const sample = () => { if (!sampling) return; modes.add(footer()?.dataset.mode ?? "none"); requestAnimationFrame(sample); };
    requestAnimationFrame(sample);
    await ctrlTab(1); await shown("B.pdf");
    check(footer()?.dataset.mode === "whisper", `no whisper after a Ctrl+Tab tap: ${footer()?.outerHTML}`);
    await ctrlTab(-1); await shown("A.pdf");
    sampling = false;
    check(!modes.has("switcher") && !modes.has("list"), `a quick Ctrl+Tab tap showed the footer list: ${[...modes].join()}`);
  }

  // Held Ctrl: the previews and the footer list show every tab in tab order
  // (as the Alt list); each press moves the selected preview and the lit
  // name together, one step, and the list never re-renders or reorders.
  const tileIndex = () => [...document.querySelectorAll<HTMLElement>(".tab-tile")].findIndex(tile => tile.classList.contains("is-selected"));
  const together = (name: string, index: number) =>
    check(litName() === name && tileIndex() === index && footerNames().indexOf(name) === index, `selection: lit ${litName()}, tile ${tileIndex()}, want ${name} at ${index}`);
  await holdCtrlTab([1]);
  await until(() => footer()?.dataset.mode === "switcher", () => `the switcher did not open: ${footer()?.outerHTML}`);
  const listNode = footer()!.querySelector(".tab-list");
  check(footerNames().join() === "a,b,c,d,e", `switcher footer order: ${footerNames().join()}`);
  check(footerNumbers() === "1:,2:,3:,4:,5:", `switcher footer numbers: ${footerNumbers()}`);
  together("b", 1);
  check(litFill() === null, `the selected tab's fill: ${litFill()}`);
  const places = () => [...footer()!.querySelectorAll(".tab-list .tab-label")].map(label => label.getBoundingClientRect().left.toFixed(1)).join();
  const atB = places();
  // The fill moves to the selection, and moves nothing else.
  check(footerFlags() === ",-,,,", `switcher flags (A active, B previous and selected): ${footerFlags()}`);
  await holdCtrlTab([1]);
  await until(() => document.querySelector('.tab-tiles[data-visible="true"]'), () => "the previews did not show");
  const tiles = [...document.querySelectorAll<HTMLElement>(".tab-tile")];
  check(tiles.length === 5, `previews: ${tiles.length}`);
  together("c", 2);
  check(places() === atB && litFill() === null, `a step moved the names (${atB} to ${places()}) or lost the fill: ${litFill()}`);
  const box = tiles[0].getBoundingClientRect();
  check(Math.round(box.width) === THUMB_WIDTH && Math.round(box.height) === THUMB_HEIGHT, `tile size ${box.width}×${box.height}`);
  check(Math.round(tiles[1].getBoundingClientRect().left - box.right) === 18, "tile gap");
  // Scaled with the chrome size. One formula: 247 × scale, shrunk to fit three
  // tiles across the window (less 60 × scale + 8 px), never below 192 × scale.
  const tileWidth = (scale: number) => Math.min(247 * scale, Math.max(192 * scale, (innerWidth - 60 * scale - 8) / 3));
  for (const size of [13, 14]) {
    applyChromeSize(size); await settled(() => tiles[0].getBoundingClientRect().width);
    const scale = size / 11, big = tiles[0].getBoundingClientRect(), want = tileWidth(scale);
    check(Math.abs(big.width - want) < 0.6 && Math.abs(big.height - want * 10 / 16) < 0.6, `tile size at ${size} px chrome ${big.width}×${big.height}, want ${want}×${want * 10 / 16}`);
    check(Math.abs(tiles[1].getBoundingClientRect().left - big.right - 18 * scale) < 0.6, `tile gap at ${size} px chrome`);
    evidence[`tile${size}`] = `${big.width.toFixed(1)}×${big.height.toFixed(1)} in ${innerWidth} px`;
  }
  // At 13 px chrome three fit across 1000 px unshrunk: 247 × 154 × 13/11 (at 14 they shrink to fit three).
  check(Math.abs(tileWidth(13 / 11) - 247 * 13 / 11) < 0.01, `three 13 px tiles do not fit ${innerWidth} px`);
  applyChromeSize(11); await settled(() => tiles[0].getBoundingClientRect().width);
  // Pictures are drawn at the tile's size (247 × 154) at this density, so a tile never stretches them.
  const thumbImage = tiles.map(tile => tile.querySelector("img")).find(Boolean);
  await until(() => thumbImage?.complete && thumbImage.naturalWidth >= THUMB_WIDTH * devicePixelRatio && thumbImage.naturalHeight >= THUMB_HEIGHT * devicePixelRatio,
    () => `thumbnail drawn at ${thumbImage?.naturalWidth}×${thumbImage?.naturalHeight}`);
  check(getComputedStyle(thumbImage!).imageRendering !== "pixelated", "tile pictures are pixelated");
  {
    // Not cropped: the picture's box is the tile's, and the picture itself is 16:10 like the tile.
    const tile = thumbImage!.closest(".tab-tile")!.getBoundingClientRect(), image = thumbImage!.getBoundingClientRect();
    check(["left", "top", "width", "height"].every(side => Math.abs(tile[side as "left"] - image[side as "left"]) < 0.5), `the tile picture's box ${JSON.stringify(image)} is not the tile's ${JSON.stringify(tile)}`);
    check(Math.abs(thumbImage!.naturalWidth / thumbImage!.naturalHeight - 1.6) < 0.01, `the tile picture is not 16:10: ${thumbImage!.naturalWidth}×${thumbImage!.naturalHeight}`);
    check(getComputedStyle(thumbImage!).objectFit === "fill", `the tile picture is fitted with ${getComputedStyle(thumbImage!).objectFit}`);
  }
  check(tiles.filter(tile => tile.querySelector("img")).length >= 3, "the previews of awake tabs have no picture");
  await holdCtrlTab([-1]);
  together("b", 1);
  await holdCtrlTab([1]);
  together("c", 2);
  check(footer()!.querySelector(".tab-list") === listNode && footerNames().join() === "a,b,c,d,e", `the footer list re-rendered or reordered: ${footerNames().join()}`);
  check(title() === "A.pdf — Clio", "the switcher changed tabs before Ctrl was released");
  await releaseCtrl(); await shown("C.pdf");
  check(!document.querySelector(".tab-tiles"), "the previews stayed after release");
  // The switch was made in the list: no whisper, straight to the short title.
  check(footer()?.dataset.mode === "rest", `a whisper followed a switcher choice: ${footer()?.outerHTML}`);
  // Shift+Tab steps back; Escape cancels.
  await ctrlTab(1, 1, -1); await shown("D.pdf");
  await holdCtrlTab([1]);
  await press({ key: "Escape", code: "Escape", ctrlKey: true });
  await releaseCtrl(); await sleep(200);
  check(title() === "D.pdf — Clio" && !document.querySelector(".tab-tiles"), `Escape did not cancel: ${describe()}`);
  // Another tab key while Ctrl+Tab is held closes the switcher first, then acts.
  await holdCtrlTab([1]);
  await digit(1, "ctrl");
  check(!document.querySelector(".tab-tiles"), "Ctrl+1 left the switcher open");
  await releaseCtrl(); await shown("A.pdf");
  evidence.switcher = "tap A→B, Shift A, held A→(B)→(C)→(B)→C, Tab Tab Shift+Tab C→D, Escape stays, Ctrl+1 →A";

  // Ctrl+Shift+PageDown and PageUp move the active tab in tab order.
  await press({ key: "PageDown", code: "PageDown", ctrlKey: true, shiftKey: true });
  await digit(2, "ctrl"); await shown("A.pdf");
  await digit(1, "ctrl"); await shown("B.pdf");
  await digit(2, "ctrl"); await shown("A.pdf");
  await press({ key: "PageUp", code: "PageUp", ctrlKey: true, shiftKey: true });
  await digit(2, "ctrl"); await shown("B.pdf");
  await digit(1, "ctrl"); await shown("A.pdf");

  // Ctrl+9 is the last tab in opening order.
  await digit(9, "ctrl");
  await shown("E.pdf");
  await goToPage(3);

  // Ctrl+W on the last tab goes to its left neighbour; Ctrl+Shift+T reopens E at its place.
  await press({ key: "w", code: "KeyW", ctrlKey: true });
  await shown("D.pdf");
  await press({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await shown("E.pdf", 3);

  // Ctrl+O replaces the active tab in place (number 5).
  await openTab("/t/R.pdf", "replace");
  await digit(1, "ctrl"); await shown("A.pdf");
  await digit(5, "ctrl"); await shown("R.pdf");
  // Opening a document that is already open shows its tab and opens nothing.
  await window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name: "A.pdf", path: "/t/A.pdf" });
  await shown("A.pdf");
  await digit(5, "ctrl"); await shown("R.pdf");

  // Ctrl+T with a pathless (browser) file: it sleeps and wakes from kept bytes.
  await press({ key: "t", code: "KeyT", ctrlKey: true });
  const transfer = new DataTransfer();
  transfer.items.add(new File([pdf.slice()], "F.pdf", { type: "application/pdf" }));
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  input.files = transfer.files; input.dispatchEvent(new Event("change", { bubbles: true }));
  await shown("F.pdf");
  await digit(1, "ctrl"); await shown("A.pdf");
  await digit(2, "ctrl"); await shown("B.pdf");
  await digit(3, "ctrl"); await shown("C.pdf");
  await digit(9, "ctrl"); await shown("F.pdf");

  // Native X11 key delivery (tab order: A B C D R F).
  window.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => window.__snapshotDone, () => "native host window missing");
  await sleep(300);
  await nativeKeys("alt+2"); await shown("B.pdf"); await dwell();
  await nativeKeys("alt+1"); await shown("A.pdf"); await dwell();
  await nativeKeys("ctrl+Tab"); await shown("B.pdf");
  await nativeKeys("ctrl+shift+Tab"); await shown("A.pdf");
  // Ctrl+W goes to the tab on the right.
  await nativeKeys("ctrl+2"); await shown("B.pdf");
  await nativeKeys("ctrl+w"); await shown("C.pdf");
  await nativeKeys("ctrl+shift+t"); await shown("B.pdf");
  evidence.nativeKeys = "alt+1, ctrl+Tab A→B, ctrl+shift+Tab B→A, ctrl+2, ctrl+w (right), ctrl+shift+t";

  // Closing every tab leaves the idle reader; the app stays.
  for (let left = 10; left > 0 && title() !== "Clio"; left--) {
    const before = title();
    await press({ key: "w", code: "KeyW", ctrlKey: true });
    await until(() => title() !== before, () => `Ctrl+W did not close ${before}: ${describe()}`);
  }
  await until(() => title() === "Clio" && slots().length === 1 && shownSlot()?.querySelector(".status-page")?.textContent?.includes("o Open PDF or EPUB"),
    () => `closing the last tab did not leave the idle reader: ${describe()}`);
  check(!document.querySelector(".error-banner"), `an error appeared: ${document.querySelector(".error-banner")?.textContent}`);

  // Ctrl+Shift+T from the idle reader reopens the last closed tab.
  await press({ key: "T", code: "KeyT", ctrlKey: true, shiftKey: true });
  await until(() => title() !== "Clio" && shownSlot()?.querySelector(".textLayer"), () => `idle Ctrl+Shift+T did not reopen: ${describe()}`);
  evidence.reopenedFromIdle = title();

  // Two tabs: tap Ctrl+Tab, release, tap again flips each time, from the
  // second tab and from the first-opened one. Real keys matter
  // here: the browser re-renders between window listeners, so a per-reader
  // listener would let the newly active reader switch straight back.
  while (title() !== "Clio") {
    const before = title();
    await press({ key: "w", code: "KeyW", ctrlKey: true });
    await until(() => title() !== before, () => `Ctrl+W did not close ${before}: ${describe()}`);
  }
  await openTab("/t/X.pdf", "replace");
  await openTab("/t/Y.pdf", "new");
  const flips: string[] = [];
  for (const expected of ["X.pdf", "Y.pdf", "X.pdf", "Y.pdf"]) {
    await nativeKeys("ctrl+Tab"); await shown(expected);
    flips.push(`${expected}:${document.activeElement?.closest(".workspace-slot") === shownSlot() ? "focused" : "unfocused"}`);
  }
  check(flips.every(flip => flip.endsWith(":focused")), `focus did not follow the shown tab: ${flips.join(" ")}`);
  evidence.nativeTapReleaseTap = flips.join(" ");

  // Three tabs (X Y Z): a native tap goes to the next tab in tab order,
  // wrapping, even straight after opening; Shift goes to the previous one.
  await openTab("/t/Z.pdf", "new");
  await nativeKeys("ctrl+Tab"); await shown("X.pdf");
  await nativeKeys("ctrl+Tab"); await shown("Y.pdf");
  await nativeKeys("ctrl+shift+Tab"); await shown("X.pdf");
  evidence.nativeThreeTabs = "Z→X→Y, Shift Y→X";

  // Many tabs with long names: the list fits on one line without scrolling,
  // names the lit tab with its full title, and folds the tabs beyond its
  // neighbours into one range at each edge (no bare numbers).
  for (let n = 1; n <= 12; n++) await openTab(`/t/Long book title number ${String(n).padStart(2, "0")}.pdf`, "new");
  await digit(8, "alt"); await shown("Long book title number 05.pdf");
  await press({ key: "Alt", code: "AltLeft", altKey: true }, false);
  await until(() => footer()?.dataset.mode === "list", () => `holding Alt did not list the tabs: ${footer()?.outerHTML}`);
  {
    const list = footer()!.querySelector<HTMLElement>(".tab-list")!;
    const items = [...list.children].map(item => item.className.includes("tab-range") ? `[${item.textContent}]` : item.textContent ?? "");
    const ranges = [...list.querySelectorAll(".tab-range")].map(range => range.textContent ?? "");
    const state = () => `${items.join(" ")} scroll ${list.scrollWidth}/${list.clientWidth}`;
    evidence.manyTabs = state();
    check(list.scrollWidth <= list.clientWidth, `the list overflows: ${state()}`);
    check(ranges.length === 2 && /^‹1(-\d+)?$/.test(ranges[0]) && /^(\d+-)?15›$/.test(ranges[1]), `the list does not fold both edges: ${state()}`);
    check(litName() === "long-book-title-number-05", `the lit tab is not named in full: ${state()}`);
    check([...list.children].every(item => item.matches(".tab-range") || item.querySelector(".tab-label")?.textContent),
      `the list has an unnamed tab: ${state()}`);
    check(list.lastElementChild!.getBoundingClientRect().right <= list.getBoundingClientRect().right + 0.5, `the last item is clipped: ${state()}`);
    check(footerVisibility() === null, `the footer cannot be seen with many tabs: ${footerVisibility()}`);
  }
  await press({ key: "Alt", code: "AltLeft" });

  // The tab picture is a landscape strip of what was on screen: scrolled into
  // page 2, it starts at the viewport's top, spans the visible page's full
  // width (no trim), 16:10, drawn at the tile's 247 × 154.
  await goToPage(2);
  {
    const slot = shownSlot()!;
    const viewport = slot.querySelector<HTMLElement>(".document-viewport")!;
    const canvas = () => slot.querySelector<HTMLCanvasElement>('.page[data-page-number="2"] canvas');
    await until(() => canvas()?.width, () => `page 2 not painted: ${describe()}`);
    // Zoom in until page 2 is well taller than the viewport, so it can be scrolled into.
    for (let attempt = 0; canvas()!.getBoundingClientRect().height < 1.4 * viewport.clientHeight; attempt++) {
      check(attempt < 12, `zooming did not make page 2 tall enough: ${canvas()?.getBoundingClientRect().height}`);
      viewport.focus();
      await press({ key: "=", code: "Equal", ctrlKey: true });
      await sleep(250);
      await until(() => canvas()?.width, () => `page 2 not painted after zooming: ${describe()}`);
    }
    let scroller: HTMLElement | null = canvas()!.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    check(scroller, "no scrolling container for the pages");
    const page = canvas()!.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    scroller.scrollTop += page.top + page.height / 2 - view.top;
    await sleep(400);
    await until(() => canvas()?.width, () => `page 2 not painted after scrolling: ${describe()}`);
    const rect = canvas()!.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
    check(bounds.top - rect.top > 100, `page 2 was not scrolled into: its top is ${bounds.top - rect.top} above the viewport`);
    const thumb = drawTabThumb(slot, viewport, 1);
    check(thumb, "no tab picture drawn");
    const visibleLeft = Math.max(rect.left, bounds.left) - bounds.left, visibleRight = Math.min(rect.right, bounds.right) - bounds.left;
    const { area } = thumb;
    const state = JSON.stringify({ area, visible: [visibleLeft, visibleRight], size: [thumb.width, thumb.height] });
    check(Math.abs(area.top) < 0.5, `the strip does not start at the viewport's top: ${state}`);
    check(Math.abs(area.left - visibleLeft) < 0.5 && Math.abs(area.width - (visibleRight - visibleLeft)) < 0.5, `the strip is not the visible page's full width: ${state}`);
    check(Math.abs(area.height - area.width * PICTURE_ASPECT) < 0.01, `the strip is not 16:10: ${state}`);
    check(thumb.width === Math.round(THUMB_WIDTH * devicePixelRatio) && thumb.height === Math.round(THUMB_HEIGHT * devicePixelRatio), `picture size: ${state}`);
    evidence.strip = state;
  }

  // A window too narrow for three 247 px tiles: they shrink to fit three, down to 192 × 120.
  const narrowTo = async (width: number) => {
    bridge({ resize: [width, 700], scale: devicePixelRatio });
    await until(() => innerWidth === width, () => `the window did not narrow to ${width}: ${innerWidth}`);
    await settled(() => document.querySelector(".tab-tile")?.getBoundingClientRect().width ?? 0);
  };
  await narrowTo(740);
  await holdCtrlTab([1, 1]);
  await until(() => document.querySelector('.tab-tiles[data-visible="true"]'), () => "the previews did not show in a narrow window");
  await settled(() => document.querySelector(".tab-tile")!.getBoundingClientRect().height);
  {
    const narrow = [...document.querySelectorAll<HTMLElement>(".tab-tile")].map(tile => tile.getBoundingClientRect());
    const want = (740 - 60 - 8) / 3;
    check(Math.abs(narrow[0].width - want) < 0.6 && Math.abs(narrow[0].height - want * 10 / 16) < 0.6, `narrow tile ${narrow[0].width}×${narrow[0].height}, want ${want}×${want * 10 / 16}`);
    check(Math.abs(narrow[1].left - narrow[0].right - 18) < 0.6, "narrow tile gap");
    evidence.narrowTile = `${narrow[0].width.toFixed(1)}×${narrow[0].height.toFixed(1)}`;
  }
  await narrowTo(560);
  {
    const smallest = document.querySelector<HTMLElement>(".tab-tile")!.getBoundingClientRect();
    check(Math.abs(smallest.width - 192) < 0.6 && Math.abs(smallest.height - 120) < 0.6, `the smallest tile is ${smallest.width}×${smallest.height}, want 192×120`);
    evidence.smallestTile = `${smallest.width.toFixed(1)}×${smallest.height.toFixed(1)} in 560 px`;
  }
  await press({ key: "Escape", code: "Escape", ctrlKey: true });
  await releaseCtrl();

  // After the resize every stored picture is stale: waking a sleeping tab releases its picture instead of showing it.
  {
    const before = new Set<TabPicture>(livePicturesForTests());
    check(before.size >= 1, `after the resize, no sleeping tab kept a picture: ${describe()}`);
    pictureSeen = false;
    await digit(1, "alt");
    await shown("X.pdf");
    check(!pictureSeen, "a picture taken before the resize was shown");
    const kept = [...before].filter(picture => livePicturesForTests().has(picture)).length;
    check(kept === before.size - 1, `waking after a resize did not release the stale picture: ${before.size} before, ${kept} kept`);
    evidence.resizeRelease = `${before.size} → ${kept} of the earlier pictures`;
  }

  // Opening a PDF over a shown one keeps the old page on screen until the new
  // one paints: no frame shows the empty page in between. Ctrl+O, Ctrl+T, and
  // Ctrl+O with keep-hue colours and a slow shader (as in the recoloured wake).
  {
    // Pictures drawn during a step and still live after it: the outgoing page
    // belongs to no tab, so a replacing open (no tab sleeps) must leave none.
    const leakCheck = () => {
      const before = new Set(livePicturesForTests());
      return async () => {
        await sleep(PICTURE_RELEASE_MARGIN_MS + 300);
        return [...livePicturesForTests()].filter(picture => !before.has(picture)).length;
      };
    };
    const afterReplace = leakCheck();
    const replaced = await openSampled("/t/Opened over.pdf", "replace");
    const replacedLeaks = await afterReplace();
    const added = await openSampled("/t/Opened beside.pdf", "new");
    await toggleColours(true);
    const shader = RecolorShaderRenderer.getInstance();
    const render = shader.render;
    shader.render = (...args: Parameters<typeof render>) => new Promise<boolean>((resolve, reject) => {
      window.setTimeout(() => { Promise.resolve(render.apply(shader, args)).then(resolve, reject); }, 50);
    });
    let recoloured: Awaited<ReturnType<typeof openSampled>>;
    try { recoloured = await openSampled("/t/Opened recoloured.pdf", "replace"); } finally { shader.render = render; }
    evidence.openOver = { replaced, added, recoloured };
    check(replaced.blankFrames === 0 && added.blankFrames === 0 && recoloured.blankFrames === 0,
      `an open showed blank frames: ${JSON.stringify(evidence.openOver)}`);
    check(replacedLeaks === 0, `the outgoing page's picture leaked after an open: ${replacedLeaks}`);

    // A held shader: the new page cannot paint until the step lets it.
    const hold = () => {
      const shader = RecolorShaderRenderer.getInstance();
      const render = shader.render;
      const held: (() => void)[] = [];
      shader.render = (...args: Parameters<typeof render>) => new Promise<boolean>((resolve, reject) => {
        held.push(() => { Promise.resolve(render.apply(shader, args)).then(resolve, reject); });
      });
      return () => { shader.render = render; for (const run of held.splice(0)) run(); };
    };
    const cover = () => shownSlot()?.querySelector(".tab-picture") ?? null;
    const opening = (name: string) => void window.__tabsApp.open({ kind: "pdf", bytes: pdf.slice(), name, path: `/t/${name}` }, undefined, "replace");

    // Two quick opens: the second commits while the first one's cover is up,
    // with nothing new to draw, so that cover stays; neither leaks.
    {
      const leaks = leakCheck();
      const release = hold();
      try {
        opening("Quick one.pdf");
        await until(() => title() === "Quick one.pdf — Clio" && cover(), () => `the first quick open showed no cover: ${describe()}`);
        const first = cover();
        opening("Quick two.pdf");
        await until(() => title() === "Quick two.pdf — Clio", () => `the second quick open did not commit: ${describe()}`);
        check(cover() === first, "the second quick open lost the cover already shown");
      } finally { release(); }
      await shown("Quick two.pdf");
      await until(() => !cover(), () => `the cover stayed after the second open painted: ${describe()}`);
      const leaked = await leaks();
      check(leaked === 0, `two quick opens leaked ${leaked} picture(s)`);
      evidence.quickOpens = "the first cover kept, released after paint";
    }

    // Closing the tab before its first paint frees its cover.
    {
      const leaks = leakCheck();
      const release = hold();
      try {
        opening("Closed early.pdf");
        await until(() => title() === "Closed early.pdf — Clio" && cover(), () => `the early close case showed no cover: ${describe()}`);
        shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
        await press({ key: "w", code: "KeyW", ctrlKey: true });
        await until(() => title() !== "Closed early.pdf — Clio", () => `Ctrl+W did not close the unpainted tab: ${describe()}`);
      } finally { release(); }
      await settleTabs();
      const leaked = await leaks();
      check(leaked === 0, `closing before the first paint leaked ${leaked} picture(s)`);
      evidence.closedEarly = `closed to ${title()}`;
    }

    // No first paint: the cover goes after COVER_PAINT_CAP_MS, freed, leaving the (hidden) page.
    {
      const leaks = leakCheck();
      const release = hold();
      let held = 0;
      try {
        opening("Never painted.pdf");
        await until(() => title() === "Never painted.pdf — Clio" && cover(), () => `the cap case showed no cover: ${describe()}`);
        const since = performance.now();
        while (cover() && performance.now() - since < COVER_PAINT_CAP_MS + 2000) await sleep(20);
        held = Math.round(performance.now() - since);
        check(!cover(), `the cover was still up ${held} ms after the commit`);
        check(held >= COVER_PAINT_CAP_MS - 300, `the cover went after ${held} ms, before the cap`);
      } finally { release(); }
      await shown("Never painted.pdf");
      const leaked = await leaks();
      check(leaked === 0, `the capped cover leaked ${leaked} picture(s)`);
      evidence.coverCap = `${held} ms`;
    }
    await toggleColours(false);
  }
}
// The WebKit runner keeps localStorage per origin between runs, and each run gets a
// random port: start from the default colours, whatever an earlier run left behind.
for (const key of LOCAL_SETTINGS_KEYS) localStorage.removeItem(key);
// Saved colours start off, in keep-hue: `r` turns on a pixel mode (see the recoloured wake).
localStorage.setItem("clio:pdf-recolor-settings", JSON.stringify({ ...DEFAULT_RECOLOR_SETTINGS, recolorKeephue: true }));
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
void until(() => window.__tabsApp, () => "App not mounted").then(run)
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
