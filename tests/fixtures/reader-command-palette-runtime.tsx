import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ReaderCommandPalette } from "../../src/reader/ReaderCommandPalette";
import { useReaderKeyboard } from "../../src/reader/interactions";
import type { ReaderKind, ReaderOverlay } from "../../src/reader/interactions";
import { paletteRoot, parsePaletteQuery } from "../../src/reader/paletteModel";
import { rankPalette } from "../../src/reader/paletteEntries";
import type { PaletteEntry } from "../../src/reader/paletteEntries";
import { applyChromeSize, currentChromeSize, subscribeChromeSize } from "../../src/settings/globalSettings";

// The real palette component and keyboard router in WebKitGTK, not a DOM mock:
// placement, size, filtering, keys, pointer, fonts, scrollbars, animation,
// chrome size and window fitting (docs/DESIGN.md, Commands and focus).

declare global {
  interface Window {
    webkit: { messageHandlers: { test: { postMessage: (value: string) => void } } };
  }
}
let updateReader: (kind: ReaderKind) => void;
let updateContinuous: (continuous: boolean) => void;
let updateOverlay: (overlay: ReaderOverlay) => void;
let updateIdle: (idle: boolean) => void;
const routed: string[] = [];
const ran: string[] = [];
const THEMES = ["Original", "Light", "Dark", "Sepia", "Zathura Dark", "Gruvbox Dark", "Solarized Dark", "Rose Pine Dawn"];
type Screen = "root" | "theme" | "contents";

function TestReader() {
  const [kind, setKind] = useState<ReaderKind>("pdf");
  const [continuous, setContinuous] = useState(false);
  const [overlay, setOverlay] = useState<ReaderOverlay>(null);
  const [idle, setIdle] = useState(false);
  const [screen, setScreen] = useState<Screen>("root");
  const [query, setQuery] = useState("");
  const [theme, setTheme] = useState("Original");
  updateReader = setKind;
  updateContinuous = setContinuous;
  updateOverlay = setOverlay;
  updateIdle = setIdle;
  useEffect(() => { applyChromeSize(currentChromeSize()); return subscribeChromeSize(applyChromeSize); }, []);
  const closeOverlay = () => {
    setOverlay(null); setScreen("root"); setQuery("");
    requestAnimationFrame(() => document.getElementById("reading-area")?.focus());
  };
  const open = (next: Screen) => { setScreen(next); setQuery(""); };
  useReaderKeyboard({
    readerKind: kind, overlay, searchReady: false, matchCount: 0, jumpInput: "", pageCount: 120,
    epubLayoutMode: continuous ? "continuous" : "paged", continuousScrolling: continuous,
  }, {
    closeOverlay,
    moveMatch: () => {}, runSearch: () => {}, goToPage: () => {},
    runCommand: (command) => { routed.push(command); },
    getPdfZoomOverflow: () => ({ horizontal: true, vertical: true }),
    panPdf: (direction) => { routed.push(`pan:${direction}`); return true; },
    scrollPdfContinuous: (direction) => { routed.push(`scroll:${direction}`); },
    navigatePageWithBoundary: (direction) => { routed.push(direction > 0 ? "next_page" : "previous_page"); },
    setOverlay: next => { if (next === "commands") { setScreen("root"); setQuery(""); } setOverlay(next); },
  });
  const root: PaletteEntry[] = (idle ? paletteRoot("pdf").filter(e => e.id === "open" || e.id === "reopen_tab") : paletteRoot("pdf")).map(entry => ({
    row: { key: entry.id, label: entry.label, right: entry.key || undefined, disabled: entry.id === "tabs" || (idle && entry.id === "reopen_tab") },
    aliases: entry.aliases,
    run: entry.id === "theme" ? () => open("theme") : entry.id === "contents" ? () => open("contents") : () => { ran.push(entry.id); closeOverlay(); },
  }));
  // Searchable beyond the root: "zed" matches 3, "alpha" 10.
  const extra: PaletteEntry[] = [
    ...["Zed one", "Zed two", "Zed three"].map(label => ({ row: { key: label, label }, run: () => { ran.push(label); closeOverlay(); } })),
    ...Array.from({ length: 10 }, (_, i) => ({ row: { key: `alpha${i}`, label: `Alpha ${i + 1}` }, run: () => { ran.push(`alpha${i + 1}`); closeOverlay(); } })),
  ];
  const themes: PaletteEntry[] = THEMES.map(label => ({ row: { key: label, label, current: label === theme }, run: () => setTheme(label) }));
  const contents: PaletteEntry[] = Array.from({ length: 48 }, (_, i) => ({
    row: { key: `s${i}`, label: `Section ${i + 1}`, right: String(1 + i * 9) }, run: () => { ran.push(`section${i + 1}`); closeOverlay(); },
  }));
  const parsed = parsePaletteQuery(screen === "root" ? query : "");
  const entries = screen === "theme" ? rankPalette(query, themes) : screen === "contents" ? rankPalette(query, contents)
    : parsed.kind === "contents" ? rankPalette(parsed.text, contents)
    : query.trim() ? rankPalette(query, [...root, ...extra]) : root;
  const filtered = screen === "root" ? parsed.kind === "contents" ? parsed.text.trim().length > 0 : query.trim().length > 0 : query.trim().length > 0;
  return <main className="clio-app">
    <button id="background-button">Background action</button>
    <div id="reading-area" tabIndex={-1}>Reading area</div>
    <input id="ordinary-input" aria-label="Ordinary input" />
    <textarea id="ordinary-textarea" aria-label="Ordinary textarea" />
    <footer className="status-bar" aria-label="Reading status"><span className="status-page">12 / 120</span></footer>
    {overlay === "commands" && <ReaderCommandPalette
      rows={entries.map(entry => entry.row)} listKey={`${screen}|${query}`} query={query} onQueryChange={setQuery}
      crumb={screen === "root" ? undefined : screen} onBack={screen === "root" ? undefined : () => open("root")}
      onClose={closeOverlay} onRun={(_row, index) => entries[index]?.run()} filtered={filtered} idle={idle}
      ariaLabel={screen === "contents" ? "Contents" : screen === "theme" ? "Document themes" : "Reader commands"}
    />}
  </main>;
}

const bridge = (message: object) => {
  window.webkit.messageHandlers.test.postMessage(JSON.stringify(message));
};
window.addEventListener("error", (event) => bridge({ passed: false, error: event.message }));
createRoot(document.getElementById("root")!).render(<StrictMode><TestReader /></StrictMode>);
const settle = () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  return promise;
};
const check = (condition: unknown, message: string) => {
  if (!condition) throw new Error(message);
};
const filter = () => document.querySelector<HTMLInputElement>(".command-filter")!;
const sheet = () => document.querySelector<HTMLElement>(".command-sheet")!;
const footer = () => document.querySelector<HTMLElement>(".status-bar")!;
const rows = () => [...document.querySelectorAll<HTMLElement>(".command-row")];
const labels = () => rows().map(row => row.querySelector(".command-label")!.textContent);
const focused = () => document.querySelector<HTMLElement>('.command-row[data-focused="true"]')?.querySelector(".command-label")?.textContent;
const shape = () => `${sheet().dataset.cols}x${sheet().dataset.rows}`;
const box = (element: Element) => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
const near = (a: number, b: number, tolerance = 1.5) => Math.abs(a - b) <= tolerance;
async function key(key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, ...init, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  document.activeElement!.dispatchEvent(new KeyboardEvent("keyup", { key, ...init, bubbles: true }));
  await settle();
  return event;
}
async function type(value: string) {
  const input = filter();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
}
async function openPalette() {
  document.getElementById("reading-area")!.focus();
  await key(":", { shiftKey: true, code: "Semicolon" });
  check(document.querySelector(".command-palette"), "`:` did not open the palette");
  check(document.activeElement === filter(), "the filter does not have focus after `:`");
}
async function chrome(step: "up" | "down" | "reset", times = 1) {
  const init = step === "up" ? { key: "+", code: "Equal" } : step === "down" ? { key: "_", code: "Minus" } : { key: ")", code: "Digit0" };
  for (let i = 0; i < times; i++) await key(init.key, { ...init, ctrlKey: true, shiftKey: true });
}
async function resize(width: number, height: number) {
  bridge({ resize: [width, height], scale: devicePixelRatio });
  for (let attempt = 0; innerWidth !== width || innerHeight !== height; attempt++) {
    check(attempt < 120, `native viewport ${innerWidth}x${innerHeight} did not resize to ${width}x${height}`);
    await settle();
  }
  await settle();
}
/** The sheet sits flush bottom-left on the footer, inside the window, never over the footer. */
function checkPlacement(where: string) {
  const s = box(sheet()), f = box(footer());
  check(near(s.left, 0, .5), `${where}: sheet is not flush left (${s.left})`);
  check(near(s.bottom, f.top, .5), `${where}: sheet does not sit on the footer (${s.bottom} vs ${f.top})`);
  check(s.bottom <= f.top + .5, `${where}: sheet overlaps the footer`);
  check(s.top >= 0 && s.right <= innerWidth + .5, `${where}: sheet leaves the window ${JSON.stringify(s)} in ${innerWidth}x${innerHeight}`);
}
/** No visible scrollbar on any palette or footer element. */
function checkNoScrollbars(where: string) {
  for (const element of [footer(), ...footer().querySelectorAll<HTMLElement>("*"), ...document.querySelectorAll<HTMLElement>(".command-palette, .command-palette *")]) {
    const style = getComputedStyle(element);
    check(style.scrollbarWidth === "none", `${where}: scrollbar-width is ${style.scrollbarWidth} on ${element.className || element.tagName}`);
    const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
    if (style.display !== "inline") check(near(element.offsetWidth - borders, element.clientWidth, .5), `${where}: scrollbar space on ${element.className || element.tagName}: ${element.offsetWidth}/${element.clientWidth}`);
  }
}
function checkNoAnimation(where: string) {
  const running = document.getAnimations();
  check(running.length === 0, `${where}: ${running.length} animations or transitions running`);
  for (const element of document.querySelectorAll<HTMLElement>(".command-palette, .command-palette *")) {
    const style = getComputedStyle(element);
    check(style.transitionDuration.split(",").every(value => parseFloat(value) === 0) && style.animationName === "none", `${where}: ${element.className} animates`);
  }
}
function checkFont() {
  const probe = document.createElement("span");
  probe.style.fontFamily = "var(--clio-chrome-font)";
  document.body.append(probe);
  const expected = getComputedStyle(probe).fontFamily;
  probe.remove();
  check(/monospace/.test(expected), `chrome font is not the system monospace: ${expected}`);
  for (const element of document.querySelectorAll<HTMLElement>(".command-palette, .command-palette *")) {
    const style = getComputedStyle(element);
    check(style.fontFamily === expected, `${element.className || element.tagName} uses ${style.fontFamily}, not the chrome font`);
    check(style.fontSize === getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim(), `${element.className || element.tagName} is ${style.fontSize}`);
  }
}

async function checkModifierRouting() {
  const results: object[] = [];
  const failures: string[] = [];
  const reading = () => document.getElementById("reading-area")!.focus();
  const dispatch = (type: string, init: KeyboardEventInit) => {
    document.activeElement!.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));
  };
  const expectRoute = async (init: KeyboardEventInit, expected: string[]) => {
    routed.length = 0;
    dispatch("keydown", init);
    dispatch("keyup", init);
    await settle();
    if (JSON.stringify(routed) !== JSON.stringify(expected)) {
      failures.push(`modifier route ${JSON.stringify(init)}: expected ${expected}, received ${routed}`);
    }
  };
  for (const kind of ["epub", "pdf"] as const) {
    updateReader(kind);
    for (const continuous of [false, true]) {
      updateContinuous(continuous);
      await settle();
      reading();
      for (const caps of [false, true]) {
        for (const shiftKey of [false, true]) {
          const key = caps !== shiftKey ? "N" : "n";
          const command = kind === "epub"
            ? shiftKey ? "previous_chapter" : "next_chapter"
            : shiftKey ? "previous_item" : "next_item";
          await expectRoute({ key, code: "KeyN", shiftKey }, [command]);
          results.push({ kind, continuous, caps, shiftKey, key, command });
          if (kind === "pdf") {
            for (const [letter, direction, command] of [["j", "down", "next_page"], ["k", "up", "previous_page"]]) {
              await expectRoute({ key: caps !== shiftKey ? letter!.toUpperCase() : letter!, code: `Key${letter!.toUpperCase()}`, shiftKey },
                [shiftKey ? command! : `${continuous ? "scroll" : "pan"}:${direction}`]);
            }
          }
        }
      }
      if (kind === "pdf") {
        for (const [key, command] of [["PageDown", "next_page"], ["PageUp", "previous_page"], ["Home", "goto_beginning"], ["End", "goto_end"]]) {
          await expectRoute({ key, code: key, ctrlKey: true }, [command!]);
          await expectRoute({ key: "Unidentified", code: key, ctrlKey: true }, [command!]);
        }
      }
      await expectRoute({ key: "N", code: "KeyN", isComposing: true }, []);
      await expectRoute({ key: "N", code: "KeyN", keyCode: 229 }, []);
      for (const id of ["ordinary-input", "ordinary-textarea"]) {
        document.getElementById(id)!.focus();
        for (const key of ["N", "J", "K"]) await expectRoute({ key }, []);
      }
      for (const overlay of ["search", "commands"] as const) {
        updateOverlay(overlay);
        await settle();
        for (const key of ["N", "J", "K"]) await expectRoute({ key }, []);
        updateOverlay(null);
        await settle();
      }
      reading();
      // Queue repeated intentional navigation, then release before the frame.
      if (kind === "epub" && continuous) continue;
      const repeatInputs: KeyboardEventInit[] = [{ key: "j", code: "KeyJ", shiftKey: true }];
      if (kind === "pdf") repeatInputs.push({ key: "PageDown", code: "PageDown", ctrlKey: true });
      for (const init of repeatInputs) {
        routed.length = 0;
        dispatch("keydown", init);
        for (let n = 0; n < 5; n++) dispatch("keydown", { ...init, repeat: true });
        await settle();
        check(routed.length === 2 && routed.every((command) => command === "next_page"),
          `repeat must coalesce and retain navigation intent: ${routed}`);
        dispatch("keydown", { ...init, repeat: true });
        dispatch("keyup", init);
        await settle();
        check(routed.length === 2, "keyup did not cancel queued navigation");
        dispatch("keydown", { ...init, repeat: true });
        await settle();
        check(routed.length === 2, "released repeat restarted navigation");
      }
    }
  }
  check(failures.length === 0, failures.join("\n"));
  return results;
}

async function run() {
  for (let attempt = 0; !document.getElementById("reading-area"); attempt++) {
    check(attempt < 120, "React reader fixture did not mount");
    await settle();
  }
  document.getElementById("reading-area")!.focus();
  const modifierResults = await checkModifierRouting();
  updateReader("pdf"); updateContinuous(false); await settle();
  const results: Record<string, unknown> = {};

  // Root: the fourteen commands in a 2 × 7 sheet, flush bottom-left on the footer.
  await openPalette();
  check(JSON.stringify(labels()) === JSON.stringify(["Open", "Search", "Page", "Contents", "Tabs", "Marks", "Add mark", "Highlights", "Theme", "Size", "View", "Close tab", "Reopen tab", "Light/dark"]), `root: ${labels()}`);
  check(shape() === "2x7", `root shape ${shape()}`);
  checkPlacement("root"); checkNoScrollbars("root"); checkNoAnimation("open"); checkFont();
  const rootBox = box(sheet());
  check(near(rootBox.width, 374 + 1) && near(rootBox.height, 7 * 22 + 6 + 1), `root sheet is ${rootBox.width}x${rootBox.height}`);
  check(!document.querySelector(".command-hairline"), "a 14-entry list shows a hairline");
  check(rows()[0]!.dataset.focused === "true", "focus does not start on Open");
  check(document.querySelector(".command-keys")?.textContent === "↵ run · esc", "footer keys missing");
  results.root = rootBox;

  // Typing filters at once; the sheet shrinks to the results.
  await type("zed");
  check(JSON.stringify(labels()) === JSON.stringify(["Zed one", "Zed two", "Zed three"]), `zed: ${labels()}`);
  check(shape() === "1x3", `3 matches shape ${shape()}`);
  check(near(box(sheet()).height, 3 * 22 + 6 + 1) && near(box(sheet()).width, 177 + 12 + 1), `3-match sheet ${JSON.stringify(box(sheet()))}`);
  checkPlacement("3 matches");
  check(document.querySelector(".command-match")?.textContent?.toLowerCase() === "zed", "matched letters are not marked");
  await type("alpha");
  check(rows().length === 10 && shape() === "2x7", `10 matches: ${rows().length} rows, ${shape()}`);
  await type("the");
  check(labels()[0] === "Theme", `prefix ranking: ${labels()}`);
  await type("bookmarks");
  check(labels()[0] === "Marks", `alias ranking: ${labels()}`);
  await type("");

  // Arrows flow down a column into the next; right and left jump a column.
  // Tabs (disabled until the tab switcher) is stepped over.
  for (let i = 0; i < 5; i++) await key("ArrowDown");
  check(focused() === "Add mark", `down x5 focused ${focused()}`);
  await key("ArrowDown");
  check(focused() === "Highlights", `down past the column focused ${focused()}`);
  await key("ArrowLeft");
  check(focused() === "Open", `left focused ${focused()}`);
  await key("ArrowRight"); await key("ArrowRight");
  check(focused() === "Highlights", `right stops at the last column, focused ${focused()}`);
  await key("ArrowUp"); await key("ArrowUp");
  check(focused() === "Marks", `up focused ${focused()}`);
  // A moving pointer takes focus; a click runs.
  const searchRow = rows()[1]!;
  searchRow.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX: 2, movementY: 1, clientX: 20, clientY: 20 }));
  await settle();
  check(focused() === "Search", `hover focused ${focused()}`);
  searchRow.click(); await settle();
  check(!document.querySelector(".command-palette") && ran.at(-1) === "search", `click did not run Search: ${ran}`);
  checkNoAnimation("close");

  // Enter runs the focused entry.
  await openPalette();
  await type("page"); await key("Enter");
  check(!document.querySelector(".command-palette") && ran.at(-1) === "page", `Enter did not run Page: ${ran}`);

  // A sub-list opens in the same sheet, at the same size; picks stay open and mark the current value.
  await openPalette();
  await type("theme"); await key("Enter");
  check(document.querySelector(".command-crumb")?.textContent === "theme ›", "the footer does not show where you are");
  check(JSON.stringify(box(sheet())) === JSON.stringify(rootBox), `theme sheet ${JSON.stringify(box(sheet()))} differs from root ${JSON.stringify(rootBox)}`);
  checkNoAnimation("sub-list");
  check(document.querySelector('.command-row[data-applied="true"]')?.textContent?.includes("Original") && document.querySelector(".command-current")?.textContent === "•", "current theme is not marked");
  await key("ArrowDown"); await key("ArrowDown"); await key("ArrowDown"); await key("Enter");
  check(document.querySelector(".command-palette") && document.querySelector('.command-row[data-applied="true"]')?.textContent?.includes("Sepia"), "a theme pick closed the list or was not marked");
  // Esc with an empty filter goes back; at the root it closes.
  await key("Escape");
  check(document.querySelector(".command-palette") && !document.querySelector(".command-crumb") && labels()[0] === "Open", "Esc in a sub-list did not go back to the root");
  await type("theme"); await key("Enter"); await type("so");
  await key("Backspace", {}); // the filter is not empty: an ordinary edit
  check(document.querySelector(".command-crumb"), "Backspace with text left the sub-list");
  await type(""); await key("Backspace");
  check(!document.querySelector(".command-crumb") && labels()[0] === "Open", "Backspace on an empty filter did not go back");
  await key("Escape");
  check(!document.querySelector(".command-palette"), "Esc at the root did not close");

  // A 48-entry list keeps the 2 × 7 view; the view slides with a hairline.
  await openPalette();
  await type("contents"); await key("Enter");
  check(JSON.stringify(box(sheet())) === JSON.stringify(rootBox), `contents sheet ${JSON.stringify(box(sheet()))} differs from root`);
  check(rows().length === 14 && labels()[0] === "Section 1", `contents first view ${labels()}`);
  const line = document.querySelector<HTMLElement>(".command-hairline i");
  check(line && near(line.getBoundingClientRect().left, sheet().getBoundingClientRect().left, 1), "the hairline is missing or not at the start");
  await key("ArrowRight"); await key("ArrowRight");
  check(focused() === "Section 15" && labels()[0] === "Section 8", `slide right: focused ${focused()}, first ${labels()[0]}`);
  check(line!.getBoundingClientRect().left > sheet().getBoundingClientRect().left + 5, "the hairline segment did not move");
  for (let i = 0; i < 10; i++) await key("ArrowRight");
  check(focused() === "Section 43" && labels()[0] === "Section 36", `slide stops at the end: focused ${focused()}, first ${labels()[0]}`);
  checkNoScrollbars("contents");
  await key("Escape"); await key("Escape");

  // # opens contents from the root input.
  await openPalette();
  await type("#sec 4");
  check(labels()[0] === "Section 4" && rows().length > 1, `# prefix: ${labels()}`);
  await key("Escape");

  // Chrome size: Ctrl+Shift+= steps up; at 14 px the footer and sheet scale, the grid keeps 2 × 7.
  await openPalette();
  await chrome("up", 3);
  check(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim() === "14px", "Ctrl+Shift+= did not reach 14 px");
  const scale = 14 / 11;
  check(near(box(footer()).height, 24 * scale, 1), `footer at 14 px is ${box(footer()).height}`);
  check(shape() === "2x7" && near(rows()[0]!.getBoundingClientRect().height, 22 * scale, 1), `14 px grid ${shape()}, row ${rows()[0]!.getBoundingClientRect().height}`);
  check(near(box(sheet()).width, 374 * scale + 1, 2) && near(box(sheet()).height, (7 * 22 + 6) * scale + 1, 2), `14 px sheet ${JSON.stringify(box(sheet()))}`);
  checkPlacement("14 px"); checkFont();
  results.chrome14 = box(sheet());

  // A small window at 16 px: one column, at least 3 rows, inside the window, no scrollbar.
  await chrome("up", 4);
  await resize(420, 300);
  check(sheet().dataset.cols === "1" && Number(sheet().dataset.rows) >= 3, `420x300 at 16 px: ${shape()}`);
  checkPlacement("420x300"); checkNoScrollbars("420x300");
  check(box(sheet()).top >= 12 * 16 / 11 - 1 && box(sheet()).right <= innerWidth - 12 * 16 / 11 + 1, `margin kept: ${JSON.stringify(box(sheet()))}`);
  for (let i = 0; i < 13; i++) await key("ArrowDown");
  check(focused() === "Light/dark" && document.querySelector(".command-hairline"), `one column slides with a hairline: ${focused()}`);
  results.small = { shape: shape(), sheet: box(sheet()) };
  await resize(1000, 700);
  check(shape() === "2x7", `widening did not restore 2 x 7: ${shape()}`);
  check(focused() === "Light/dark", "the focused entry left the view on resize");
  await chrome("reset");
  check(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim() === "11px", "Ctrl+Shift+0 did not reset");
  await chrome("down");
  check(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim() === "11px", "chrome size went below 11");
  await key("Escape");

  // The idle palette: one column of Open and Reopen tab.
  updateIdle(true); await settle();
  await openPalette();
  check(shape() === "1x2" && JSON.stringify(labels()) === JSON.stringify(["Open", "Reopen tab"]), `idle: ${shape()} ${labels()}`);
  check(rows()[1]!.getAttribute("aria-disabled") === "true", "Reopen tab is not disabled with nothing closed");
  checkPlacement("idle");
  await key("Escape");
  updateIdle(false); await settle();

  // Clicking outside the sheet closes; the background is inert while open.
  await openPalette();
  check((document.getElementById("background-button") as HTMLButtonElement).inert || document.getElementById("background-button")!.closest("[inert]"), "the reader behind the palette is not inert");
  document.querySelector<HTMLElement>(".command-palette")!.click(); await settle();
  check(!document.querySelector(".command-palette"), "clicking outside did not close");
  bridge({ passed: true, results, modifierResults });
}
void run().catch((error: unknown) => bridge({
  passed: false, error: String(error), stack: error instanceof Error ? error.stack : undefined,
}));
