// Live preview and the book's colour in the real App: the Theme list over a
// PDF in a pixel recolour mode, the idle lists over the art, tabs switched
// during a preview, and the footer's ground changing with the page.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../../src/App";
import type { IdleScreen } from "../../src/ambient/idle";
import { chromeVariables } from "../../src/ambient/core/coverHue";
import type { ReaderFileSource } from "../../src/platform/tauriReaderFiles";
import { RecolorShaderRenderer } from "../../src/pdf/recolor";
import { currentIdleSettings, persistIdleSettings } from "../../src/settings/globalSettings";
import "../../src/index.css";

type Mount = (host: HTMLElement, options?: unknown) => IdleScreen;
declare global {
  interface Window {
    __previewApp: { open: (source: ReaderFileSource, generation?: number, mode?: "replace" | "new") => Promise<void> };
    __previewMount: (mount: Mount, host: HTMLElement, options?: unknown) => IdleScreen;
  }
}
const host = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } };
const bridge = (value: object) => host.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function until(predicate: () => unknown, message: string | (() => string), limit = 6_000) {
  const end = performance.now() + limit;
  while (!predicate()) { check(performance.now() < end, `Timed out: ${typeof message === "string" ? message : message()}`); await sleep(15); }
}
const RECOLOR = "clio:pdf-recolor-settings";
// Keep hue draws the page's pixels again for each theme: the slow way, where a page could go blank.
localStorage.setItem(RECOLOR, JSON.stringify({ recolor: true, recolorLightcolor: "#FBF0D9", recolorDarkcolor: "#5F4B32",
  recolorKeephue: true, recolorReverseVideo: false, recolorAdjustLightness: false, activePreset: "sepia-warm" }));
const writes: string[] = [];
const originalSet = Storage.prototype.setItem;
Storage.prototype.setItem = function (name, value) { writes.push(name); originalSet.call(this, name, value); };

let art: IdleScreen | null = null;
window.__previewMount = (mount, element, options) => art = mount(element, options);

const app = () => document.querySelector<HTMLElement>(".clio-app")!;
const ground = () => getComputedStyle(app()).getPropertyValue("--tab-ground").trim();
const slot = () => document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"]')!;
const layout = () => slot().querySelector<HTMLElement>(".reader-layout")!;
const canvas = () => [...slot().querySelectorAll<HTMLCanvasElement>(".canvasWrapper canvas")].filter(c => c.width && c.height && getComputedStyle(c).visibility !== "hidden");
/** The top-left pixels of the page on screen. */
const pixels = () => { const c = canvas()[0]; return c ? [...c.getContext("2d")!.getImageData(4, 4, 2, 2).data].join() : "blank"; };
const palette = () => document.querySelector<HTMLElement>(".command-palette");
const row = (selector: string) => document.querySelector(`.command-row${selector} .command-label`)?.textContent ?? "";
const focused = () => row('[data-focused="true"]'), marked = () => row(":has(.command-current)");
async function key(key: string, init: KeyboardEventInit = {}, wait = 40) {
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  await sleep(wait);
}
async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>(".command-filter")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(40);
}
async function list(name: string) {
  slot().querySelector<HTMLElement>(".document-viewport")!.focus();
  await key(":", { code: "Semicolon", shiftKey: true });
  await until(palette, "the palette");
  await type(name === "colors" ? "idle screen" : name); await key("Enter");
  if (name === "colors") { await type("colors"); await key("Enter"); }
  await until(() => document.querySelector(".command-keys")?.textContent === "↵ keep · esc put back", () => `the ${name} list, ${row('[data-focused="true"]')}: ${palette()?.textContent}`);
}
async function close() { for (let i = 0; i < 4 && palette(); i++) await key("Escape"); check(!palette(), "the palette stayed open"); }

/** A PDF of blank pages of one colour (PDF.js rebuilds the missing table). */
function pdf(pages: [number, number, number][]): Uint8Array {
  const objects = [`<</Type/Catalog/Pages 2 0 R>>`, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}]>>`];
  for (const rgb of pages) {
    const draw = `${rgb.join(" ")} rg 0 0 300 400 re f`;
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]/Contents ${objects.length + 2} 0 R>>`, `<</Length ${draw.length}>>stream\n${draw}\nendstream`);
  }
  return new TextEncoder().encode(`%PDF-1.4\n${objects.map((body, i) => `${i + 1} 0 obj\n${body}\nendobj\n`).join("")}trailer<</Root 1 0 R>>\n%%EOF`);
}
const evidence: Record<string, unknown> = {};
async function run() {
  await until(() => art && window.__previewApp, "the idle screen");
  // --- Idle lists ---
  persistIdleSettings({ enabled: true, style: "contours", theme: "steel" });
  await sleep(500);
  const saved = JSON.stringify(currentIdleSettings()), steel = ground();
  const drawn = () => { const { style, theme } = art!.getState() as unknown as { style: string; theme: unknown }; return `${style} ${JSON.stringify(theme)}`; };
  const before = drawn();
  await list("idle screen");
  check(focused() === marked() && marked() !== "", `opened on "${focused()}", current "${marked()}"`);
  const mark = marked();
  // Held arrows, over every style, Off and Colors and back: one layer, for the style they stop on.
  const built = art!.getState().stats.layersBuilt;
  for (let i = 0; i < 8; i++) await key("ArrowDown", { repeat: i > 0 }, 30);
  for (let i = 0; i < 8; i++) await key("ArrowUp", { repeat: i > 0 }, 30);
  if (focused() === mark) await key("ArrowDown", {}, 30);
  check(![mark, "Off", "Colors"].includes(focused()), `stopped on ${focused()}`);
  await sleep(150 + 400 + 250);
  const layers = art!.getState().stats.layersBuilt - built;
  check(layers === 1, `a held arrow built ${layers} layers (now on ${focused()})`);
  check(marked() === mark && JSON.stringify(currentIdleSettings()) === saved, "a style that is only shown was marked or saved");
  await key("Escape"); await until(() => drawn() === before, () => `Escape left ${drawn()}`);
  await close();
  evidence.idle = { layers, saved };
  // Colors: at once in the art's surroundings, the footer and the palette.
  await list("colors");
  await key("ArrowDown", {}, 0);
  await until(() => ground() !== steel, "a colour did not show in the chrome");
  check(getComputedStyle(palette()!.querySelector(".command-sheet")!).backgroundColor === getComputedStyle(slot().querySelector(".status-bar")!).backgroundColor, "the palette and the footer have different grounds");
  check(JSON.stringify(currentIdleSettings()) === saved, "a colour that is only shown was saved");
  await type("g"); check(ground() === steel, "typing did not put the old colour back");
  await type(""); await key("ArrowDown"); check(ground() !== steel, "the next arrow did not show again");
  await key("Escape"); check(ground() === steel, "Escape did not put the old colour back");
  await close();
  // Turned off, shown only: the empty screen after a rest, the art back on Escape.
  await list("idle screen");
  for (let i = 0; i < 12 && focused() !== "Off"; i++) await key("ArrowDown", {}, 20);
  if (focused() === "Off") {
    await until(() => !document.querySelector(".clio-idle-stage"), "Off did not show the empty screen");
    await key("Escape"); await until(() => document.querySelector(".clio-idle-stage"), "the art did not come back");
    evidence.off = true;
  }
  await close();

  // --- Theme over a PDF, pixel mode, two tabs ---
  const open = async (name: string, pages: [number, number, number][]) => {
    await window.__previewApp.open({ kind: "pdf", bytes: pdf(pages), name, path: `/t/${name}` }, undefined, "new");
    await until(() => document.title.startsWith(name) && canvas().length, () => `${name}: ${document.title}`);
  };
  const grounds: { title: string; ground: string }[] = [];
  let watching = true;
  const watch = () => { if (!watching) return; grounds.push({ title: slot().querySelector('.page canvas') && canvas().length ? pixels() : "blank", ground: ground() }); requestAnimationFrame(watch); };
  await open("red.pdf", [[.8, .1, .1], [1, 1, 1]]);
  await until(() => ground() !== steel, "the red book's colour");
  const red = ground(), redHue = [...Array(360).keys()].filter(hue => chromeVariables(hue, "steel")["--tab-ground"] === red);
  check(redHue.length > 0 && redHue.some(hue => hue > 15 && hue < 40), `red.pdf's ground ${red} is hue ${redHue}`);
  await open("blue.pdf", [[.1, .2, .8], [1, 1, 1]]);
  await until(() => ground() !== red, "the blue book's colour");
  const blue = ground();
  await open("white.pdf", [[1, 1, 1], [1, 1, 1]]);
  await until(() => ground() === steel, () => `a white first page has the metal, not ${ground()}`);
  await key("2", { code: "Digit2", altKey: true }); await until(() => ground() === blue && canvas().length, "back on blue");
  await list("theme"); await type("sepia"); await key("Enter"); await close();
  await sleep(400);
  writes.length = 0;
  const look = () => JSON.stringify([layout().dataset.appearance, layout().dataset.recolor, pixels()]);
  const page = look(), themeMark = async () => { await list("theme"); return marked(); };
  const theme = await themeMark();
  check(focused() === theme && theme !== "", `the Theme list opened on "${focused()}", current "${theme}"`);
  // Every frame while arrows are held has a page in it.
  let blanks = 0, frames = 0, sampling = true;
  const sample = () => { if (!sampling) return; frames++; if (!canvas().length) blanks++; requestAnimationFrame(sample); };
  requestAnimationFrame(sample);
  const looks = new Set<string>();
  for (let i = 0; i < 4; i++) { await key("ArrowDown", { repeat: i > 0 }, 35); looks.add(layout().dataset.appearance!); }
  await until(() => canvas().every(c => !c.dataset.held) && look() !== page, () => `the last theme shown did not finish: on ${focused()}, themes ${[...looks]}, held ${canvas().map(c => c.dataset.held)}, ${look()} from ${page}`);
  await key("ArrowUp"); await until(() => canvas().every(c => !c.dataset.held), "the theme did not finish");
  sampling = false;
  check(looks.size >= 3 && blanks === 0, `held arrows: ${looks.size} themes, ${blanks} of ${frames} frames without a page`);
  check(writes.length === 0 && marked() === theme, `shown themes were saved: ${writes}, * on ${marked()}`);
  await key("Escape"); await until(() => look() === page, () => `Escape left ${look()}, not ${page}`);
  await close();
  check(writes.filter(name => name === RECOLOR).length === 0, `Escape saved: ${writes}`);
  // Another tab during a preview: the saved colours are back in both.
  await list("theme"); await key("ArrowDown"); check(layout().dataset.preview === "true", "no preview");
  const left = layout(), savedKey = JSON.parse(page)[0];
  requestAnimationFrame(watch);
  await key("1", { code: "Digit1", altKey: true });
  await until(() => ground() === red && document.title.startsWith("red"), "to red");
  check(left.dataset.appearance === savedKey && !left.dataset.preview && layout().dataset.appearance === savedKey && !palette(), "a preview outlived a tab switch");
  await sleep(300);
  await key("2", { code: "Digit2", altKey: true }); await until(() => ground() === blue && look() === page, () => `back on blue: ${look()}`);
  await sleep(200); watching = false;
  // The ground changed with the page: each frame's page has its own book's ground.
  const pairs = new Set(grounds.map(frame => `${frame.title}|${frame.ground}`));
  const redPixels = grounds.find(frame => frame.ground === red)!.title;
  check([...pairs].every(pair => !pair.startsWith(redPixels) || pair.endsWith(red)) && [...pairs].every(pair => !pair.endsWith(red) || pair.startsWith(redPixels)), `ground and page changed apart: ${[...pairs]}`);
  check(writes.filter(name => name === RECOLOR).length === 0, `a tab switch saved: ${writes}`);
  // Back at once, or later: no frame of the book shows the colour it was only shown in.
  // Without WebGL, where a page takes many frames to change colour.
  const renderer = RecolorShaderRenderer.getInstance() as unknown as { gl: unknown }, { gl } = renderer;
  renderer.gl = null;
  const blueSlot = slot(), savedPixels = pixels(), wrong: string[] = [];
  for (const wait of [0, 30, 100, 300]) {
    await list("theme"); await key("ArrowDown");
    await until(() => canvas().length && canvas().every(c => !c.dataset.held) && pixels() !== savedPixels, "the shown theme did not finish");
    await key("1", { code: "Digit1", altKey: true }, 0);
    await until(() => slot() !== blueSlot, "to red again");
    await sleep(wait);
    let returning = true, frame = 0;
    const look = () => { if (!returning) return; if (slot() === blueSlot) { frame++; const now = pixels(); if (now !== savedPixels && now !== "blank") wrong.push(`after ${wait} ms, frame ${frame}: ${now}, not ${savedPixels}`); } requestAnimationFrame(look); };
    requestAnimationFrame(look);
    await key("2", { code: "Digit2", altKey: true }, 0);
    await until(() => slot() === blueSlot && canvas().length && pixels() === savedPixels, "back on blue again");
    await sleep(150); returning = false;
  }
  renderer.gl = gl;
  check(!wrong.length, `a colour only shown came back with the tab: ${wrong.join("; ")}`);
  // Enter keeps: one save, the list stays, the mark moves.
  await list("theme"); await key("ArrowDown"); await key("ArrowDown");
  const kept = layout().dataset.appearance;
  await key("Enter"); await sleep(200);
  check(writes.filter(name => name === RECOLOR).length === 1 && palette() && marked() === focused() && marked() !== theme, `Enter: ${writes.length} saves, * on ${marked()}`);
  await key("ArrowDown"); await key("Escape"); await close();
  check(layout().dataset.appearance === kept && writes.filter(name => name === RECOLOR).length === 1, "Escape after a keep did not go back to it, or saved");
  // A click outside puts back too; the Colors list shows the metal over a tinted book.
  await list("colors"); await key("ArrowDown"); check(ground() !== blue, "a colour did not show over a book");
  palette()!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); palette()!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); palette()!.click();
  await until(() => !palette() && ground() === blue, () => `a click outside left ${ground()}`);
  evidence.theme = { frames, blanks, themes: looks.size, switchFrames: grounds.length, pairs: [...pairs], red: redHue, writes };
}
createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
void run().then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence }));
