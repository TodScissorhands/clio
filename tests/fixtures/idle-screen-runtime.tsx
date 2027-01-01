import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { IdleScreen } from "../../src/ambient/idle";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import type { ReadingPosition } from "../../src/platform/readingPosition";
import { persistIdleSettings } from "../../src/settings/globalSettings";
import { IDLE_CROSSFADE_MS, opaqueRgb } from "../../src/workspace/IdleScreen";
import "../../src/index.css";

type Mount = (host: HTMLElement, options?: unknown) => IdleScreen;
type Call = { id: number; call: string; args: unknown[]; at: number; status: string; painted: boolean };
declare global {
  interface Window {
    __idleApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __idleMount: (mount: Mount, host: HTMLElement, options?: unknown) => IdleScreen;
    __idleLoad: (path: string) => Promise<ReadingPosition | null>;
    __idleSave: (path: string, position: ReadingPosition) => Promise<void>;
    __idleNative: (color: unknown) => Promise<void>;
    __snapshotDone: boolean;
  }
}

const records = new Map<string, ReadingPosition>();
window.__idleLoad = async path => records.get(path) ?? null;
window.__idleSave = async (path, position) => { records.set(path, position); };

/** Window/webview colours the app would have set, in order. */
const natives: string[] = [];
window.__idleNative = async color => { natives.push(Array.isArray(color) ? `rgb(${color.join(", ")})` : String(color)); };
const lastNative = () => natives.at(-1) ?? "";
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => unknown, message: () => string, limit = 10_000) {
  const end = performance.now() + limit;
  while (!predicate()) { check(performance.now() < end, message()); await sleep(20); }
}
const shownSlot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]');
const status = () => shownSlot()?.querySelector(".status-page")?.textContent ?? "";
const painted = () => [...(shownSlot()?.querySelectorAll<HTMLCanvasElement>(".canvasWrapper canvas") ?? [])].some(c => c.width > 0 && c.height > 0);
/** html, body and the idle layer: their inline backgrounds, as computed colours. */
const backdrops = () => [document.documentElement, document.body, document.querySelector<HTMLElement>(".idle-screen-host")!]
  .map(element => element.style.backgroundColor ? getComputedStyle(element).backgroundColor : "none");
const palette = () => document.querySelector('[aria-label="Reader commands"]');
const stages = () => [...document.querySelectorAll<HTMLElement>(".clio-idle-stage")];
const describe = () => `title=${document.title} status=${status()} stages=${stages().length} calls=${calls.map(c => `${c.id}:${c.call}`).join(",")}`;

// Every handle the shell creates, and every call it makes on one.
const calls: Call[] = [];
const handles: IdleScreen[] = [];
const log = (id: number, call: string, args: unknown[]) => calls.push({ id, call, args, at: performance.now(), status: status(), painted: painted() });
const count = (call: string, id?: number) => calls.filter(c => c.call === call && (id === undefined || c.id === id)).length;
window.__idleMount = (mount, host, options) => {
  const id = handles.length;
  const real = mount(host, options);
  log(id, "mount", [options]);
  const handle: IdleScreen = {
    setStyle: style => { log(id, "setStyle", [style]); real.setStyle(style); },
    setTheme: theme => { log(id, "setTheme", [theme]); real.setTheme(theme); },
    setOnBattery: value => { log(id, "setOnBattery", [value]); real.setOnBattery(value); },
    wake: () => { log(id, "wake", []); real.wake(); },
    fadeOut: (color, ms) => {
      log(id, "fadeOut", [color, ms]);
      return real.fadeOut(color, ms).then(() => { log(id, "faded", []); });
    },
    unmount: () => { log(id, "unmount", []); real.unmount(); },
    getState: () => real.getState(),
  };
  handles.push(handle);
  return handle;
};
const live = () => handles.at(-1)!;

async function press(init: KeyboardEventInit) {
  const target = document.activeElement ?? document.body;
  const down = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(down);
  target.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, ...init }));
  await sleep(30);
  return down;
}
async function idleShown(message: string) {
  await until(() => stages().length === 1 && count("mount") > count("unmount"), () => `${message}: ${describe()}`);
  const stage = stages()[0]!;
  check(stage.getAttribute("aria-hidden") === "true" && getComputedStyle(stage).pointerEvents === "none", "the stage takes input");
  check(stage.parentElement?.classList.contains("idle-screen-host"), "the stage is not in the shell's idle layer");
}
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const bridge = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
async function nativeKeys(...keys: string[]) {
  window.__snapshotDone = false;
  bridge({ nativeClickKeys: keys, click: false });
  await until(() => window.__snapshotDone, () => `native keys ${keys.join(" ")} not delivered`);
  await sleep(150);
}

const evidence: Record<string, unknown> = {};
async function run(pdf: Uint8Array) {
  // Startup: no book, so the idle screen shows; the empty-state chrome stays on top.
  await idleShown("no idle screen at startup");
  check(document.title === "Clio" && status().includes("o Open PDF or EPUB"), `not the empty reader: ${describe()}`);
  check(JSON.stringify(calls.find(c => c.call === "mount")!.args[0]) === '{"style":"contours","theme":"steel"}', "default style and theme not requested");
  const bar = shownSlot()!.querySelector<HTMLElement>(".status-bar")!.getBoundingClientRect();
  check(shownSlot()!.querySelector(".status-bar")!.contains(document.elementFromPoint(bar.right - 20, bar.top + bar.height / 2)), "the status bar is covered");
  const layer = document.querySelector<HTMLElement>(".idle-screen-host")!.getBoundingClientRect();
  check(layer.bottom <= bar.top + 0.5 && layer.height > 100, `the idle layer covers the status bar: ${layer.bottom} > ${bar.top}`);
  check(document.elementFromPoint(layer.width / 2, layer.height / 2)?.closest(".document-viewport"), "pointer input does not reach the reader");
  await sleep(300);
  // The frame before WebKit paints new area: html, body and the layer take Steel's darkest stop.
  check(backdrops().every(colour => colour === "rgb(24, 32, 42)"), `backdrop not Steel's darkest stop: ${backdrops()}`);
  check(lastNative() === "#18202A", `window colour not Steel's darkest stop: ${natives}`);
  const state = live().getState();
  evidence.startup = { effective: state.effective, fallback: state.fallback, reducedMotion: state.reducedMotion, mounts: count("mount"), unmounts: count("unmount") };

  // Input wakes it without being consumed; the reader still gets its keys.
  const wakes = count("wake");
  window.dispatchEvent(new PointerEvent("pointermove", { clientX: 10, clientY: 10 }));
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 40 }));
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: ":", code: "Semicolon", shiftKey: true });
  check(count("wake") >= wakes + 3, `input did not wake it: ${count("wake") - wakes} wakes`);
  await until(palette, () => "the reader did not receive its key");
  await press({ key: "Escape" });
  await until(() => !palette(), () => "Escape did not reach the reader");
  // A key nobody handles wakes it and stays unconsumed (passive listener).
  const unhandledWakes = count("wake");
  const unhandled = await press({ key: "q", code: "KeyQ" });
  check(count("wake") > unhandledWakes && !unhandled.defaultPrevented, "the wake listener consumed or missed a key");
  // Native X11 key delivery still reaches the reader with the stage up.
  window.__snapshotDone = false;
  bridge({ nativeHost: true });
  await until(() => window.__snapshotDone, () => "native host window missing");
  await sleep(300);
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  const nativeWakes = count("wake");
  await nativeKeys("colon");
  await until(palette, () => "native key did not reach the reader");
  check(count("wake") > nativeWakes, "native key did not wake the idle screen");
  await nativeKeys("Escape");
  await until(() => !palette(), () => "native Escape did not reach the reader");
  evidence.wake = { synthetic: "pointermove, wheel, keydown", native: "colon, Escape", wakes: count("wake") };

  // An invalid open commits nothing: the idle screen stays as it is.
  const first = handles.length - 1;
  await window.__idleApp.open({ kind: "pdf", bytes: new Uint8Array([1, 2, 3, 4]), name: "bad.pdf", path: "/t/bad.pdf" });
  await until(() => document.querySelector(".error-banner"), () => `invalid open showed no error: ${describe()}`);
  await sleep(600);
  const layerOpacity = () => getComputedStyle(document.querySelector(".idle-screen-host")!).opacity;
  check(count("unmount", first) === 0 && stages().length === 1 && layerOpacity() === "1" && document.title === "Clio", `an invalid open touched the idle screen: ${describe()}`);
  document.querySelector<HTMLButtonElement>(".error-banner .text-button")?.click();

  // A valid open: the art covers the reader until its first page has painted, then fades out
  // over it (~250 ms) while the page shows through, and unmounts. Sampled every frame.
  const samples: { t: number; opacity: number; stage: boolean; painted: boolean; committed: boolean }[] = [];
  let sampling = true;
  const sample = () => {
    if (!sampling) return;
    samples.push({ t: performance.now(), opacity: Number(layerOpacity()), stage: stages().length === 1, painted: painted(), committed: status().startsWith("Page ") });
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  await window.__idleApp.open({ kind: "pdf", bytes: pdf.slice(), name: "A.pdf", path: "/t/A.pdf" });
  await until(() => count("unmount", first) === 1 && stages().length === 0, () => `the idle screen did not leave: ${describe()}`);
  sampling = false;
  const gone = calls.find(c => c.call === "unmount" && c.id === first)!;
  const fading = samples.filter(x => x.stage && x.opacity < 1);
  check(fading.length >= 3, `no crossfade, the art popped out (${fading.length} fading frames)`);
  check(fading.some(x => x.opacity > 0.15 && x.opacity < 0.85), `no intermediate opacity: ${fading.map(x => x.opacity.toFixed(2))}`);
  check(samples.filter(x => x.stage && !x.painted).every(x => x.opacity === 1), "the art faded before the first page painted");
  check(fading.every(x => x.committed && x.painted), "a fading frame had no painted page under it (a blank moment)");
  check(samples.filter(x => !x.stage).every(x => x.painted), "the page was not painted when the art left");
  // From the last sampled frame still at full opacity: a slow frame at the
  // start of the fade would otherwise make it look too short.
  const fadeStart = samples.filter(x => x.stage && x.opacity === 1 && x.t < fading[0]!.t).at(-1)?.t ?? fading[0]!.t;
  const fadeMs = gone.at - fadeStart;
  check(fadeMs >= IDLE_CROSSFADE_MS * 0.6 && fadeMs < IDLE_CROSSFADE_MS + 400, `crossfade took ${Math.round(fadeMs)} ms`);
  check(gone.painted && count("fadeOut") === 0, "unmounted without a painted page, or faded to a colour");
  check(backdrops().every(colour => colour === "none"), `backdrop stayed under the reader: ${backdrops()}`);
  const firstPainted = samples.find(x => x.painted)!;
  evidence.open = { framesSampled: samples.length, fadingFrames: fading.length, opacities: fading.map(x => Number(x.opacity.toFixed(2))),
    crossfadeStartAfterPaintMs: Math.round(fading[0]!.t - firstPainted.t), crossfadeMs: Math.round(fadeMs) };
  check(JSON.stringify(opaqueRgb("rgb(41, 43, 48)")) === "[41,43,48]" && opaqueRgb("rgba(0, 0, 0, 0)") === null && JSON.stringify(opaqueRgb("rgba(20, 22, 27, 1)")) === "[20,22,27]",
    "reader colours are not read as opaque RGB for the window");
  // With a book open the window takes the reader's colour, and follows recolor and night mode.
  const viewportColour = () => getComputedStyle(shownSlot()!.querySelector(".document-viewport")!).backgroundColor;
  const followsReader = async (what: string) => {
    await until(() => lastNative() === viewportColour(), () => `window colour ${lastNative()} did not follow the reader (${viewportColour()}) ${what}`);
    return viewportColour();
  };
  const readerColours: string[] = [await followsReader("after the open")];
  const key = async (k: string) => { shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus(); await press({ key: k, code: `Key${k.toUpperCase()}` }); };
  // The runner's profile persists recolor between runs: start from recolor off, restore at the end.
  const recolorOn = () => shownSlot()!.querySelector(".reader-layout")!.getAttribute("data-recolor") === "true";
  const recolorAtStart = recolorOn();
  if (recolorAtStart) { await key("r"); readerColours.push(await followsReader("after recolor off")); }
  check(!recolorOn(), "recolor did not turn off");
  await key("i"); readerColours.push(await followsReader("after night mode"));
  await key("i"); readerColours.push(await followsReader("after night mode back"));
  await key("r"); readerColours.push(await followsReader("after recolor on"));
  check(recolorOn(), "recolor did not turn on");
  if (!recolorAtStart) { await key("r"); readerColours.push(await followsReader("after recolor off again")); }
  check(new Set(readerColours).size >= 3, `recolor and night mode did not change the reader's colour: ${readerColours}`);
  evidence.readerWindowColours = readerColours;
  const wakesAfter = count("wake");
  window.dispatchEvent(new PointerEvent("pointermove", { clientX: 20, clientY: 20 }));
  await press({ key: "x" });
  check(count("wake") === wakesAfter, "wake listeners outlived the idle screen");

  // Closing the last tab mounts a fresh idle screen.
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "w", code: "KeyW", ctrlKey: true });
  await until(() => document.title === "Clio", () => `Ctrl+W did not close the tab: ${describe()}`);
  await idleShown("no idle screen after the last tab closed");
  check(lastNative() === "#18202A", `window colour not back to the art's: ${natives.slice(-3)}`);
  check(handles.length - 1 > first, "the old idle screen was reused");

  // Settings: style and theme change in place; off removes it and keeps it away.
  const current = handles.length - 1;
  persistIdleSettings({ enabled: true, style: "dense", theme: "bronze" });
  await until(() => count("setStyle", current) === 1 && count("setTheme", current) === 1, () => `style/theme not applied: ${describe()}`);
  check(backdrops().every(colour => colour === "rgb(44, 25, 11)"), `backdrop did not follow the theme (Bronze #2C190B): ${backdrops()}`);
  check(lastNative() === "#2C190B", `window colour did not follow the theme: ${natives.slice(-3)}`);
  check(handles.length - 1 === current && stages().length === 1, "a preference change remounted the idle screen");
  persistIdleSettings({ enabled: false, style: "dense", theme: "bronze" });
  await until(() => stages().length === 0 && count("unmount", current) === 1, () => `turning it off did not remove it: ${describe()}`);
  check(backdrops().every(colour => colour === "none"), `backdrop stayed after unmount: ${backdrops()}`);
  await followsReader("of the empty reader with the idle screen off");
  await window.__idleApp.open({ kind: "pdf", bytes: pdf.slice(), name: "B.pdf", path: "/t/B.pdf" });
  await until(() => painted() && document.title === "B.pdf — Clio", () => `B did not open: ${describe()}`);
  shownSlot()!.querySelector<HTMLElement>(".document-viewport")!.focus();
  await press({ key: "w", code: "KeyW", ctrlKey: true });
  await until(() => document.title === "Clio", () => `Ctrl+W did not close B: ${describe()}`);
  await sleep(300);
  check(stages().length === 0 && handles.length - 1 === current, "the idle screen mounted while turned off");
  persistIdleSettings({ enabled: true, style: "contours", theme: "steel" });
  await idleShown("turning it back on did not show it");
  check(JSON.stringify(calls.filter(c => c.call === "mount").at(-1)!.args[0]) === '{"style":"contours","theme":"steel"}', "remount ignored the settings");
  check(!document.querySelector(".error-banner"), `an error appeared: ${document.querySelector(".error-banner")?.textContent}`);
  evidence.settings = "setStyle/setTheme in place; off unmounts and stays off across open/close; on mounts fresh";
  evidence.handles = handles.length;
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
void fetch("/status.pdf").then(response => response.arrayBuffer())
  .then(async buffer => { await until(() => window.__idleApp, () => "App not mounted"); await run(new Uint8Array(buffer)); })
  .then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence, state: describe() }));
