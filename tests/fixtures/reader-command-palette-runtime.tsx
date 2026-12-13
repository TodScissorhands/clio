import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ReaderCommandPalette } from "../../src/reader/ReaderCommandPalette";
import { useReaderKeyboard } from "../../src/reader/interactions";
import type { ReaderKind, ReaderOverlay } from "../../src/reader/interactions";
import { paletteRoot, parsePaletteQuery } from "../../src/reader/paletteModel";
import { rankPalette } from "../../src/reader/paletteEntries";
import type { PaletteEntry } from "../../src/reader/paletteEntries";
import { applyChromeSize, currentChromeSize, currentPaletteSettings, setTabPreview, subscribeChromeSize } from "../../src/settings/globalSettings";
import type { TabSwitcherSource } from "../../src/reader/TabSwitcher";
import { previewPictureBox } from "../../src/reader/tabSwitcherModel";
import { drawTabThumb, TRIM_SCAN_WIDTH, trimColumns } from "../../src/workspace/tabPicture";
import type { TabThumb } from "../../src/workspace/tabPicture";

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
let updateTabs: (count: number) => void;
let updateJump: (value: string) => void;
/**
 * The preview's page picture, drawn by the real drawTabThumb from a 1600 px
 * page canvas (as PDF.js renders one), once per chrome size as the shell
 * redraws it on its next capture.
 */
let thumbPage: { slot: HTMLElement; viewport: HTMLElement } | null = null;
const thumbs = new Map<number, TabThumb | null>();
function pageThumb(): TabThumb | null {
  if (!thumbPage) return null;
  const size = currentChromeSize();
  if (!thumbs.has(size)) thumbs.set(size, drawTabThumb(thumbPage.slot, thumbPage.viewport, size / 11));
  return thumbs.get(size) ?? null;
}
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
  const [tabCount, setTabCount] = useState(15);
  const [jump, setJump] = useState("");
  const [preview, setPreview] = useState(false);
  updateTabs = setTabCount;
  updateJump = setJump;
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
    readerKind: kind, overlay, searchReady: false, matchCount: 0, jumpInput: jump, pageCount: 120,
    epubLayoutMode: continuous ? "continuous" : "paged", continuousScrolling: continuous,
  }, {
    closeOverlay,
    moveMatch: () => {}, runSearch: () => {}, goToPage: () => {},
    runCommand: (command) => {
      routed.push(command);
      if (command === "show_tabs") { setScreen("root"); setQuery("@"); setPreview(currentPaletteSettings().tabPreview); setOverlay("commands"); }
    },
    getPdfZoomOverflow: () => ({ horizontal: true, vertical: true }),
    panPdf: (direction) => { routed.push(`pan:${direction}`); return true; },
    scrollPdfContinuous: (direction) => { routed.push(`scroll:${direction}`); },
    navigatePageWithBoundary: (direction) => { routed.push(direction > 0 ? "next_page" : "previous_page"); },
    setOverlay: next => { if (next === "commands") { setScreen("root"); setQuery(""); setPreview(currentPaletteSettings().tabPreview); } setOverlay(next); },
  });
  const root: PaletteEntry[] = (idle ? paletteRoot("pdf").filter(e => e.id === "open" || e.id === "reopen_tab") : paletteRoot("pdf")).map(entry => ({
    row: { key: entry.id, label: entry.label, right: entry.key || undefined, disabled: idle && entry.id === "reopen_tab" },
    aliases: entry.aliases,
    run: entry.id === "theme" ? () => open("theme") : entry.id === "contents" ? () => open("contents") : entry.id === "tabs" ? () => setQuery("@")
      : () => { ran.push(entry.id); closeOverlay(); },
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
  // Tab 8 is shown, 7 was used before it; tabs 1–4 and 7–9 are awake.
  const titles = ["Bringhurst", "Simplified Technical English", "Envisioning Information", "Structure and Interpretation", "Middlemarch", "Typographie", "Gödel, Escher, Bach", "Ulysses", "Bauhaus", "Mrs Dalloway"];
  const switcher: TabSwitcherSource | null = screen === "root" && parsed.kind === "tabs" ? {
    input: {
      tabs: Array.from({ length: tabCount }, (_, i) => ({ id: 100 + i, name: `${titles[i % titles.length]}${i >= titles.length ? ` ${Math.floor(i / titles.length) + 1}` : ""}.pdf`,
        awake: i < 4 || (i >= 6 && i <= 8), page: 10 + i })),
      activeId: 100 + Math.min(7, tabCount - 1), previousId: 100 + Math.min(6, tabCount - 2),
      recent: [100 + Math.min(6, tabCount - 2), 100 + Math.min(8, tabCount - 1), 102, 100],
    },
    thumb: () => pageThumb(),
    preview,
    onPreviewChange: on => { setPreview(on); setTabPreview(on); },
    onSwitch: id => { ran.push(`tab:${id}`); closeOverlay(); },
  } : null;
  const entries = screen === "theme" ? rankPalette(query, themes) : screen === "contents" ? rankPalette(query, contents)
    : parsed.kind === "contents" ? rankPalette(parsed.text, contents)
    : parsed.kind === "tabs" ? []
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
      switcher={switcher} switcherFilter={parsed.kind === "tabs" ? parsed.text : ""}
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
  const init = step === "up" ? { key: "=", code: "Equal" } : step === "down" ? { key: "-", code: "Minus" } : { key: "0", code: "Digit0" };
  for (let i = 0; i < times; i++) await key(init.key, { ...init, ctrlKey: true, altKey: true });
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
          // n and Shift+N are search matches in both readers (Caps Lock alone keeps n).
          const command = shiftKey ? "previous_item" : "next_item";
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
      // The direct reader keys: letter case comes from Shift, never Caps Lock alone.
      for (const caps of [false, true]) {
        for (const shiftKey of [false, true]) {
          const letter = (l: string): KeyboardEventInit => ({ key: caps !== shiftKey ? l.toUpperCase() : l, code: `Key${l.toUpperCase()}`, shiftKey });
          const panLeft = kind === "pdf" ? [continuous ? "scroll:left" : "pan:left"] : [];
          await expectRoute(letter("h"), shiftKey ? ["highlight_selection"] : panLeft);
          await expectRoute(letter("m"), [shiftKey ? "show_bookmarks" : "mark_location"]);
          await expectRoute(letter("g"), [shiftKey ? "goto_end" : kind === "pdf" ? "goto_page_with_page_number" : "goto_percent"]);
          await expectRoute(letter("t"), shiftKey ? [] : ["go_to_contents"]);
          await expectRoute(letter("c"), shiftKey ? [] : ["toggle_continuous_scrolling"]);
          await expectRoute(letter("r"), shiftKey ? [] : ["toggle_recolor"]);
          // An accidental o opens nothing; Ctrl+O still opens.
          await expectRoute(letter("o"), []);
          await expectRoute(letter("b"), shiftKey ? [] : ["show_tabs"]);
          if (document.querySelector(".command-palette")) { updateOverlay(null); await settle(); reading(); }
          results.push({ kind, continuous, caps, shiftKey, direct: true });
        }
      }
      await expectRoute({ key: "o", code: "KeyO", ctrlKey: true }, ["open_document"]);
      await expectRoute({ key: "]", code: "BracketRight" }, ["next_chapter"]);
      await expectRoute({ key: "[", code: "BracketLeft" }, ["previous_chapter"]);
      await expectRoute({ key: "Home", code: "Home" }, ["goto_beginning"]);
      await expectRoute({ key: "End", code: "End" }, ["goto_end"]);
      const [larger, smaller] = kind === "epub" ? ["epub_text_larger", "epub_text_smaller"] : ["zoom_in", "zoom_out"];
      await expectRoute({ key: "+", code: "Equal", shiftKey: true }, [larger]);
      await expectRoute({ key: "-", code: "Minus" }, [smaller]);
      await expectRoute({ key: "=", code: "Equal", ctrlKey: true }, [larger]);
      await expectRoute({ key: "-", code: "Minus", ctrlKey: true }, [smaller]);
      // Ctrl+Alt with = and - stay chrome size, in both readers.
      await expectRoute({ key: "=", code: "Equal", ctrlKey: true, altKey: true }, []);
      await expectRoute({ key: "-", code: "Minus", ctrlKey: true, altKey: true }, []);
      if (kind === "pdf") {
        // g in the empty page editor (g g) goes to the beginning; with digits typed it does not.
        updateJump(""); updateOverlay("jump"); await settle(); reading();
        await expectRoute({ key: "g", code: "KeyG" }, ["goto_beginning"]);
        check(!document.querySelector(".command-palette"), "g g left an overlay open");
        updateJump("4"); updateOverlay("jump"); await settle(); reading();
        await expectRoute({ key: "g", code: "KeyG" }, []);
        updateOverlay(null); updateJump(""); await settle(); reading();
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
  for (let i = 0; i < 6; i++) await key("ArrowDown");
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

  // Chrome size: Ctrl+Alt+= steps up; at 14 px the footer and sheet scale, the grid keeps 2 × 7.
  await openPalette();
  await chrome("up", 3);
  check(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim() === "14px", "Ctrl+Alt+= did not reach 14 px");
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
  check(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim() === "11px", "Ctrl+Alt+0 did not reset");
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

  // The tab switcher (docs/DESIGN.md, Document tabs): `b`, the Tabs row and `:@` open it.
  {
    // A reader slot as the shell has it: an appearance key and a rendered page canvas, out of view.
    const slot = document.createElement("div");
    slot.style.cssText = "position:fixed;left:-5000px;top:0;width:400px;height:560px";
    const layout = document.createElement("section");
    layout.className = "reader-layout"; layout.dataset.appearance = "plain";
    const viewport = document.createElement("div");
    viewport.style.cssText = "width:400px;height:560px;overflow:hidden";
    const page = document.createElement("div");
    page.className = "page";
    const canvas = document.createElement("canvas");
    canvas.width = 1600; canvas.height = 2200; canvas.style.cssText = "display:block;width:400px;height:550px";
    const g = canvas.getContext("2d")!;
    g.fillStyle = "#fff"; g.fillRect(0, 0, 1600, 2200); g.fillStyle = "#111"; g.font = "28px serif";
    for (let y = 120; y < 2150; y += 40) g.fillText("The quick brown fox jumps over the lazy dog, again and again and again.", 100, y);
    page.append(canvas); viewport.append(page); layout.append(viewport); slot.append(layout); document.body.append(slot);
    thumbPage = { slot, viewport };
  }
  const switcherSheet = () => document.querySelector<HTMLElement>(".tab-switcher");
  const tabRows = () => [...document.querySelectorAll<HTMLElement>(".switcher-row")];
  const tabFocused = () => document.querySelector<HTMLElement>('.tab-switcher [data-focused="true"]')?.dataset.key;
  const openTabs = async () => {
    document.getElementById("reading-area")!.focus();
    await key("b", { code: "KeyB" });
    check(switcherSheet() && filter().value === "@" && document.activeElement === filter(), "b did not open the tab switcher");
  };
  updateTabs(15); await settle();
  await openTabs();
  const at15 = box(switcherSheet()!);
  check(near(at15.height, rootBox.height, .5) && near(at15.width, rootBox.width, .5), `15-tab switcher ${JSON.stringify(at15)} differs from the root ${JSON.stringify(rootBox)}`);
  check(shape() === "2x6" && tabRows().length === 12, `15 tabs: ${shape()}, ${tabRows().length} rows`);
  check(document.querySelector(".switcher-recent-label")?.textContent === "Recent", "the Recent line is missing");
  check(JSON.stringify([...document.querySelectorAll<HTMLElement>(".switcher-recent-item")].map(item => item.dataset.key)) === JSON.stringify(["tab:106", "tab:108", "tab:102", "tab:100"]), `Recent is not the four recent tabs: ${[...document.querySelectorAll<HTMLElement>(".switcher-recent > *")].map(item => `${item.dataset.key ?? item.className}@${item.offsetLeft},${item.offsetTop}+${item.offsetWidth}`).join(" ")} in ${document.querySelector<HTMLElement>(".switcher-recent")!.clientWidth}`);
  check(near(box(document.querySelector(".switcher-recent")!).height, 22, .5), "the Recent line is not one row high");
  check(tabFocused() === "tab:106", `focus does not start on the previous tab: ${tabFocused()}`);
  const rowOf = (id: number) => document.querySelector<HTMLElement>(`.switcher-row[data-key="tab:${id}"]`)!;
  check(rowOf(107).querySelector(".switcher-flag")?.textContent === "*" && rowOf(106).querySelector(".switcher-flag")?.textContent === "-", "the * and - flags are missing");
  check(rowOf(104).dataset.asleep === "true" && !rowOf(101).dataset.asleep, "asleep tabs are not marked");
  check(rowOf(100).querySelector(".switcher-number")?.textContent === "1" && rowOf(100).textContent?.includes("Bringhurst") && !rowOf(100).textContent?.includes(".pdf"), "an entry is not its number and full title");
  check(document.querySelector(".switcher-hairline"), "15 tabs show no hairline");
  check(document.querySelector(".command-keys-extra")?.textContent === "⇥ preview" && [...document.querySelectorAll(".command-keys")].at(-1)?.textContent === "↵ switch · esc", "the switcher's footer keys are wrong");
  check(!document.querySelector(".switcher-preview"), "the preview is on by default");
  checkPlacement("switcher"); checkNoScrollbars("switcher"); checkNoAnimation("switcher open"); checkFont();
  // Recent: ← → move along it; ↓ goes to the grid, ↑ from the first entry back.
  await key("ArrowRight");
  check(tabFocused() === "tab:108", `right in Recent: ${tabFocused()}`);
  await key("ArrowLeft"); await key("ArrowDown");
  check(tabFocused() === "tab:100", `down from Recent: ${tabFocused()}`);
  await key("ArrowUp");
  check(tabFocused() === "tab:106", `up from the first entry: ${tabFocused()}`);
  await key("ArrowDown");
  for (let i = 0; i < 6; i++) await key("ArrowDown");
  check(tabFocused() === "tab:106", `down flows into the next column: ${tabFocused()}`);
  await key("ArrowRight");
  check(tabFocused() === "tab:112" && tabRows()[0]!.dataset.key === "tab:106", `right slides the view by one column: ${tabFocused()}, first ${tabRows()[0]!.dataset.key}`);
  checkNoAnimation("switcher slide");
  await key("ArrowRight");
  check(tabFocused() === "tab:112", "right past the last column wrapped");
  await key("h", { code: "KeyH", ctrlKey: true });
  check(tabFocused() === "tab:106", `Ctrl+h: ${tabFocused()}`);
  await key("k", { code: "KeyK", ctrlKey: true });
  check(tabFocused() === "tab:105" && filter().value === "@", `Ctrl+k: ${tabFocused()}`);
  await key("j", { code: "KeyJ", ctrlKey: true }); await key("l", { code: "KeyL", ctrlKey: true });
  check(tabFocused() === "tab:112", `Ctrl+j, Ctrl+l: ${tabFocused()}`);
  await key("Enter");
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:112", `Enter did not switch: ${ran.at(-1)}`);

  // `:@` opens it; typing filters by title or number prefix, and the sheet shrinks.
  await openPalette(); await type("@");
  check(switcherSheet() && tabRows().length === 12, "`:@` did not open the tab switcher");
  await type("@middlemarch");
  check(shape() === "1x2" && tabRows()[0]!.dataset.key === "tab:104" && tabRows()[1]!.dataset.key === "tab:114" && document.querySelector(".switcher-recent-label")?.textContent === "2 of 15 tabs", `title filter: ${shape()} ${document.querySelector(".switcher-recent")?.textContent}`);
  check(document.querySelector(".switcher-row .command-match")?.textContent?.toLowerCase() === "middlemarch", "matched letters are not marked");
  check(tabFocused() === "tab:104", "the first match is not focused");
  await type("@1");
  check(JSON.stringify(tabRows().map(row => row.querySelector(".switcher-number")!.textContent)) === JSON.stringify(["1", "10", "11", "12", "13", "14", "15"]) && shape() === "2x6", `number filter: ${tabRows().map(row => row.textContent)}`);
  await type("@ulyss"); await key("Enter");
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:107", `filtered Enter: ${ran.at(-1)}`);
  await openPalette(); await type("@"); await type("");
  check(!switcherSheet() && labels()[0] === "Open", "deleting @ did not return to the commands");
  // The Tabs row opens it; a click switches.
  await type("tabs"); await key("Enter");
  check(switcherSheet() && filter().value === "@", "the Tabs row did not open the switcher");
  tabRows()[2]!.click(); await settle();
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:102", `click did not switch: ${ran.at(-1)}`);

  // Five tabs: the same sheet, one column filled, no hairline.
  updateTabs(5); await settle();
  await openTabs();
  check(JSON.stringify(box(switcherSheet()!)) === JSON.stringify(at15), `5-tab sheet ${JSON.stringify(box(switcherSheet()!))} differs from 15 tabs`);
  check(tabRows().length === 5 && !document.querySelector(".switcher-hairline"), "5 tabs: wrong rows or a hairline");
  await key("Escape");
  check(!document.querySelector(".command-palette"), "Esc did not close the switcher");
  updateTabs(15); await settle();

  // Preview: Tab turns it on and saves the choice. Recent spans the whole sheet; the
  // preview stands beside the rows only, 8 px from the last column in use, its top
  // level with the first row's, with one dim caption line under the picture.
  const previewGeometry = (label: string, cols: number) => {
    const sheetEl = switcherSheet()!, panelEl = document.querySelector<HTMLElement>(".switcher-preview");
    check(panelEl, `${label}: no preview`);
    check(sheetEl.dataset.cols === String(cols), `${label}: ${sheetEl.dataset.cols} columns, want ${cols}`);
    const scale = currentChromeSize() / 11;
    const sheetBox = box(sheetEl), panelBox = box(panelEl!), list = box(sheetEl.querySelector(".switcher-list")!);
    const recentBox = box(sheetEl.querySelector(".switcher-recent")!);
    const firstRow = box(sheetEl.querySelector(".switcher-row")!);
    const pictureEl = panelEl!.querySelector<HTMLElement>(".switcher-picture")!, captionEl = panelEl!.querySelector<HTMLElement>(".switcher-preview-meta")!;
    const pictureBox = box(pictureEl), captionBox = box(captionEl);
    const state = JSON.stringify({ sheetBox, panelBox, list, recentBox, firstRow, pictureBox, captionBox });
    check(near(recentBox.width, sheetEl.clientWidth - 12 * scale, .5), `${label}: Recent is ${recentBox.width} wide, not the sheet's inner width: ${state}`);
    check(recentBox.bottom <= panelBox.top + .5, `${label}: the preview runs up beside Recent: ${state}`);
    check(near(panelBox.left - list.right, 8 * scale, .5), `${label}: the preview is ${panelBox.left - list.right} from the last column: ${state}`);
    check(near(sheetBox.right - 1 - panelBox.right, 6 * scale, .5), `${label}: the preview is ${sheetBox.right - 1 - panelBox.right} from the sheet's right edge: ${state}`);
    check(near(pictureBox.top, firstRow.top, .5), `${label}: the picture's top is not the first row's: ${state}`);
    check(near(captionBox.left, pictureBox.left, .5) && near(captionBox.top - pictureBox.bottom, 4 * scale, .5), `${label}: the caption is not under the picture, left-aligned: ${state}`);
    check(panelBox.top >= list.top - .5 && panelBox.bottom <= list.bottom + .5 && captionBox.bottom <= list.bottom + .5, `${label}: the panel leaves the rows area: ${state}`);
    const want = previewPictureBox(Number(sheetEl.dataset.rows), scale)!;
    check(near(pictureBox.width, want.width, .5) && near(pictureBox.height, want.height, .5), `${label}: the picture is ${pictureBox.width}×${pictureBox.height}, want ${want.width}×${want.height}`);
    check(!panelEl!.querySelector(".switcher-preview-title"), `${label}: the title is repeated under the picture`);
    return sheetBox;
  };
  await openTabs();
  await key("Tab", { code: "Tab" });
  const panel = document.querySelector<HTMLElement>(".switcher-preview");
  check(panel && currentPaletteSettings().tabPreview === true, "Tab did not turn the preview on and save it");
  const with15 = previewGeometry("15 tabs", 2);
  check(near(with15.width, at15.width + 192, 1) && near(with15.height, at15.height, .5), `preview sheet ${JSON.stringify(with15)}: want ${at15.width} + 192 wide, ${at15.height} high`);
  check(near(previewPictureBox(6, 1)!.width, 184, .01), "the six-row picture is not 184 wide");
  await key("Escape");
  // Four tabs: one column, the preview beside it, no empty column; ten: two columns.
  updateTabs(4); await settle();
  await openTabs();
  const with4 = previewGeometry("4 tabs", 1);
  check(near(with4.height, at15.height, .5), `4 tabs with the preview: ${with4.height} high, not the usual ${at15.height}`);
  await key("Escape");
  updateTabs(10); await settle();
  await openTabs();
  previewGeometry("10 tabs", 2);
  await key("Escape");
  updateTabs(15); await settle();
  await openTabs();
  check(document.querySelector(".switcher-preview"), "the preview is not on after reopening");
  const sharp = async (where: string) => {
    const image = document.querySelector<HTMLImageElement>(".switcher-picture img")!;
    for (let attempt = 0; !image.complete || !image.naturalWidth; attempt++) { check(attempt < 120, `${where}: picture did not load`); await settle(); }
    const css = image.getBoundingClientRect();
    const want = previewPictureBox(Number(sheet().dataset.rows), currentChromeSize() / 11)!;
    check(image.naturalWidth >= Math.floor(css.width * devicePixelRatio) && image.naturalHeight >= Math.floor(css.height * devicePixelRatio),
      `${where}: the picture is stretched: ${image.naturalWidth}×${image.naturalHeight} shown at ${css.width}×${css.height} (density ${devicePixelRatio})`);
    check(near(css.width, want.width, 1) && near(css.height, want.height, 1), `${where}: the picture is ${css.width}×${css.height}, want ${want.width}×${want.height}`);
    check(getComputedStyle(image).imageRendering !== "pixelated", `${where}: pixelated`);
    return { natural: [image.naturalWidth, image.naturalHeight], css: [css.width, css.height], bytes: image.src.length };
  };
  const sharp11 = await sharp("chrome 11");
  const caption = () => document.querySelector(".switcher-preview-meta")?.textContent;
  check(caption() === "p. 16 · awake", `preview caption: ${caption()}`);
  await key("ArrowDown");
  check(caption() === "p. 10 · awake", `the preview does not follow focus: ${caption()}`);
  checkNoAnimation("preview"); checkFont(); checkNoScrollbars("preview");
  // At 14 px chrome the panel is wider; the picture is redrawn for it, still never stretched.
  await chrome("up", 3);
  const sharp14 = await sharp("chrome 14");
  previewGeometry("chrome 14", 2);
  await chrome("reset");
  // Picture bytes (memory only) at 1× and 2× pixel density, chrome 11, for this text-dense page.
  const bytesAt = (density: number) => {
    const real = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: density });
    try {
      const drawn = drawTabThumb(thumbPage!.slot, thumbPage!.viewport, 1)!;
      return { size: [drawn.width, drawn.height], bytes: Math.round((drawn.url.length - drawn.url.indexOf(",") - 1) * 3 / 4), url: drawn.url, trimMs: drawn.trimMs, area: drawn.area, trim: drawn.trim };
    } finally {
      if (real) Object.defineProperty(window, "devicePixelRatio", real); else delete (window as { devicePixelRatio?: number }).devicePixelRatio;
    }
  };
  const measured = { x1: bytesAt(1), x2: bytesAt(2) };
  // The same pixels as JPEG 0.92, for comparison only.
  const encoded = async (url: string, type: string, quality?: number) => {
    const image = new Image(); image.src = url; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    const out = canvas.toDataURL(type, quality);
    return Math.round((out.length - out.indexOf(",") - 1) * 3 / 4);
  };
  const bytes = {
    x1: { size: measured.x1.size, kept: measured.x1.url.slice(5, 15), keptBytes: measured.x1.bytes, png: await encoded(measured.x1.url, "image/png"), jpeg92: await encoded(measured.x1.url, "image/jpeg", .92) },
    x2: { size: measured.x2.size, kept: measured.x2.url.slice(5, 15), keptBytes: measured.x2.bytes, png: await encoded(measured.x2.url, "image/png"), jpeg92: await encoded(measured.x2.url, "image/jpeg", .92) },
  };
  check(bytes.x1.size[0] === 192 && bytes.x1.size[1] === 120 && bytes.x2.size[0] === 384 && bytes.x2.size[1] === 240, `picture sizes ${JSON.stringify(bytes)}`);
  // The margin trim's cost on a full page, over a few draws (the first warms up).
  const trimMs = [1, 1, 1, 1, 1, 2, 2, 2, 2, 2].map(density => { const run = bytesAt(density); return { density, ms: run.trimMs }; });
  // The trim's own steps on a full page (a 384 × 240 strip copy at 1×, 768 × 480 at 2×), averaged:
  // performance.now() is coarse here, so one draw's trimMs only bounds it.
  const trimCost = (width: number) => {
    const strip = document.createElement("canvas");
    strip.width = width; strip.height = Math.round(width * 10 / 16);
    const g = strip.getContext("2d")!;
    const k = width / 456;
    g.fillStyle = "#fff"; g.fillRect(0, 0, strip.width, strip.height); g.fillStyle = "#111"; g.font = `${8 * k}px serif`;
    for (let y = 12 * k; y < strip.height - 5 * k; y += 10 * k) g.fillText("The quick brown fox jumps over the lazy dog, again and again and again.", 28 * k, y);
    g.getImageData(0, 0, 1, 1);
    const scan = document.createElement("canvas");
    scan.width = TRIM_SCAN_WIDTH; scan.height = 80;
    const s2 = scan.getContext("2d", { willReadFrequently: true })!;
    s2.imageSmoothingEnabled = true; s2.imageSmoothingQuality = "high";
    const runs = 200;
    let found = null as ReturnType<typeof trimColumns>;
    const start = performance.now();
    for (let i = 0; i < runs; i++) {
      s2.globalCompositeOperation = "source-over";
      s2.clearRect(0, 0, scan.width, scan.height);
      s2.drawImage(strip, 0, 0, scan.width, scan.height);
      s2.globalCompositeOperation = "destination-over"; s2.fillStyle = "#fff"; s2.fillRect(0, 0, scan.width, scan.height);
      found = trimColumns(s2.getImageData(0, 0, scan.width, scan.height));
    }
    return { ms: Math.round((performance.now() - start) / runs * 1000) / 1000, found };
  };
  const trimAverageMs = { x1: trimCost(384), x2: trimCost(768) };
  for (const cost of Object.values(trimAverageMs)) check(cost.found && cost.found.left > 0 && cost.found.right < TRIM_SCAN_WIDTH, `the trim found no margins: ${JSON.stringify(trimAverageMs)}`);
  results.picture = { trimAverageMs, sharp11, sharp14, density: devicePixelRatio, bytes, trimMs, area: measured.x1.area, trim: measured.x1.trim };
  await key("Tab", { code: "Tab" });
  check(!document.querySelector(".switcher-preview") && currentPaletteSettings().tabPreview === false, "Tab did not turn the preview off");
  await key("Escape");
  // On through the setting: it opens with the preview; a narrow window hides it and drops to one column.
  setTabPreview(true);
  await openTabs();
  check(document.querySelector(".switcher-preview"), "the saved setting did not turn the preview on");
  await resize(380, 300);
  check(!document.querySelector(".switcher-preview") && sheet().dataset.cols === "1" && Number(sheet().dataset.rows) >= 3, `narrow window: ${shape()}, preview ${!!document.querySelector(".switcher-preview")}`);
  checkPlacement("narrow switcher"); checkNoScrollbars("narrow switcher");
  await resize(1000, 700);
  check(document.querySelector(".switcher-preview"), "the preview did not come back with room");
  setTabPreview(false);
  await key("Escape");
  results.switcher = { at15, preview: true };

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
