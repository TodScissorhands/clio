import { StrictMode, useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { ReaderCommandPalette, useIdleSettings } from "../../src/reader/ReaderCommandPalette";
import { idleColorEntries, idleScreenEntries } from "../../src/reader/idlePaletteEntries";
import type { IdlePaletteEntry } from "../../src/reader/idlePaletteEntries";
import { useChromeVariables } from "../../src/workspace/bookTint";
import { useReaderKeyboard } from "../../src/reader/interactions";
import type { ReaderKind, ReaderOverlay } from "../../src/reader/interactions";
import { helpEntries, idleRoot, NO_CONTENTS_MESSAGE, numberHint, paletteRoot, parsePaletteQuery, ROOT_KEYS, rootPlaceholder } from "../../src/reader/paletteModel";
import { rankPalette, rankRoot } from "../../src/reader/paletteEntries";
import type { PaletteEntry } from "../../src/reader/paletteEntries";
import { applyChromeSize, currentChromeSize, currentIdleSettings, currentPaletteSettings, persistIdleSettings, setTabPreview, subscribeChromeSize } from "../../src/settings/globalSettings";
import type { TabSwitcherSource } from "../../src/reader/TabSwitcher";
import { sheetHeight } from "../../src/reader/tabSwitcherModel";
import { drawTabThumb, THUMB_WIDTH } from "../../src/workspace/tabPicture";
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
let updateNoContents: (none: boolean) => void;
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
type Screen = "root" | "theme" | "contents" | "idle" | "idle_colors";
/** Section 20's title: 50 characters, wider than a grid column. */
const LONG_TITLE = "Section 20: noun clusters of three words or fewer.";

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
  const [noContents, setNoContents] = useState(false);
  updateNoContents = setNoContents;
  const [hint, setHint] = useState("");
  useEffect(() => { applyChromeSize(currentChromeSize()); return subscribeChromeSize(applyChromeSize); }, []);
  const closeOverlay = () => {
    setOverlay(null); setScreen("root"); setQuery(""); setHint("");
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
    scrollContinuous: (direction, amount) => { routed.push(`${amount}:${direction}`); },
    scrollPdfPage: (direction) => { routed.push(`page:${direction}`); },
    scrollPdfContinuous: (direction) => { routed.push(`scroll:${direction}`); },
    navigatePageWithBoundary: (direction) => { routed.push(direction > 0 ? "next_page" : "previous_page"); },
    setOverlay: next => { if (next === "commands") { setScreen("root"); setQuery(""); setPreview(currentPaletteSettings().tabPreview); } setOverlay(next); },
  });
  // The idle lists, as PdfReader builds them: rows run in place with persistIdleSettings.
  const idleSettings = useIdleSettings();
  const ramp = useChromeVariables({ id: null, drawn: true }, new Map());
  const idleEntry = (entry: IdlePaletteEntry): PaletteEntry => ({
    row: { key: entry.key, label: entry.label, right: entry.right, current: entry.current },
    run: () => { if (entry.opens) open(entry.opens); else if (entry.settings) persistIdleSettings(entry.settings); },
  });
  const root: PaletteEntry[] = (idle ? idleRoot() : paletteRoot("pdf")).map(entry => ({
    row: { key: entry.id, label: entry.label, right: entry.key || undefined, disabled: idle && entry.id === "reopen_tab" },
    aliases: entry.aliases,
    run: entry.id === "theme" ? () => open("theme") : entry.id === "contents" ? () => open("contents") : entry.id === "tabs" ? () => setQuery("@")
      : entry.id === "idle_screen" ? () => open("idle")
      : () => { ran.push(entry.id); closeOverlay(); },
  }));
  // Searchable beyond the root: "zed" matches 3, "alpha" 10.
  const extra: PaletteEntry[] = [
    ...["Zed one", "Zed two", "Zed three"].map(label => ({ row: { key: label, label }, run: () => { ran.push(label); closeOverlay(); } })),
    ...Array.from({ length: 10 }, (_, i) => ({ row: { key: `alpha${i}`, label: `Alpha ${i + 1}` }, run: () => { ran.push(`alpha${i + 1}`); closeOverlay(); } })),
  ];
  const themes: PaletteEntry[] = THEMES.map(label => ({ row: { key: label, label, current: label === theme }, run: () => setTheme(label) }));
  const contents: PaletteEntry[] = Array.from({ length: noContents ? 0 : 48 }, (_, i) => ({
    row: { key: `s${i}`, label: i === 19 ? LONG_TITLE : `Section ${i + 1}`, right: String(1 + i * 9) }, run: () => { ran.push(`section${i + 1}`); closeOverlay(); },
  }));
  const parsed = parsePaletteQuery(screen === "root" ? query : "");
  // The ? list, as PdfReader builds it.
  const help: PaletteEntry[] = helpEntries("pdf").map(entry => ({
    row: { key: `help:${entry.id}`, label: entry.label, right: entry.right },
    run: () => { setQuery(entry.prefix ?? ""); if (entry.prefix === null) setHint(numberHint("pdf")); },
  }));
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
    : screen === "idle" ? rankPalette(query, idleScreenEntries(idleSettings).map(idleEntry))
    : screen === "idle_colors" ? rankPalette(query, idleColorEntries(idleSettings).map(idleEntry))
    : parsed.kind === "contents" ? rankPalette(parsed.text, contents)
    : parsed.kind === "tabs" ? []
    : parsed.kind === "help" && !idle ? rankPalette(parsed.text, help)
    : query.trim() ? rankRoot(query, [...root, ...extra]) : root;
  const filtered = screen === "root" ? parsed.kind === "contents" || parsed.kind === "help" ? parsed.text.trim().length > 0 : query.trim().length > 0 : query.trim().length > 0;
  const bookRoot = screen === "root" && !idle;
  return <main className="clio-app" style={ramp as CSSProperties}>
    <button id="background-button">Background action</button>
    <div id="reading-area" tabIndex={-1}>Reading area</div>
    <input id="ordinary-input" aria-label="Ordinary input" />
    <textarea id="ordinary-textarea" aria-label="Ordinary textarea" />
    <footer className="status-bar" aria-label="Reading status"><span className="status-page">12 / 120</span></footer>
    {overlay === "commands" && <ReaderCommandPalette
      rows={entries.map(entry => entry.row)} listKey={`${screen}|${query}`} query={query} onQueryChange={setQuery}
      crumb={screen === "root" ? undefined : screen === "idle" ? "idle screen" : screen === "idle_colors" ? "colors" : screen}
      onBack={screen === "root" ? undefined : () => open(screen === "idle_colors" ? "idle" : "root")}
      onClose={closeOverlay} onRun={(_row, index) => entries[index]?.run()} filtered={filtered} compact={screen === "idle" || screen === "idle_colors" ? "two" : idle && screen === "root" ? "one" : undefined}
      kind={screen === "contents" || (screen === "root" && parsed.kind === "contents") ? "column" : "grid"}
      measureRows={contents.map(entry => entry.row)}
      ariaLabel={screen === "contents" ? "Contents" : screen === "theme" ? "Document themes" : "Reader commands"}
      switcher={switcher} switcherFilter={parsed.kind === "tabs" ? parsed.text : ""}
      keys={bookRoot && !query ? ROOT_KEYS : undefined} placeholder={bookRoot ? rootPlaceholder("pdf") : undefined}
      feedback={hint || undefined}
      emptyMessage={noContents && (screen === "contents" || parsed.kind === "contents") && !filtered ? NO_CONTENTS_MESSAGE : undefined}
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
          const panLeft = kind === "pdf" ? [continuous ? "scroll:left" : "pan:left"] : continuous ? [] : ["previous_page"];
          await expectRoute(letter("h"), shiftKey ? ["highlight_selection"] : panLeft);
          await expectRoute(letter("m"), [shiftKey ? "show_bookmarks" : "mark_location"]);
          await expectRoute(letter("g"), [shiftKey ? "goto_end" : kind === "pdf" ? "goto_page_with_page_number" : "goto_percent"]);
          await expectRoute(letter("t"), shiftKey ? [] : ["go_to_contents"]);
          await expectRoute(letter("c"), shiftKey ? [] : ["toggle_continuous_scrolling"]);
          await expectRoute(letter("r"), shiftKey ? [] : ["toggle_recolor"]);
          await expectRoute(letter("o"), [shiftKey ? "open_in_new_tab" : "open_document"]);
          // In a text field it is a letter.
          for (const id of ["ordinary-input", "ordinary-textarea"]) {
            document.getElementById(id)!.focus();
            await expectRoute(letter("o"), []);
          }
          reading();
          await expectRoute(letter("a"), shiftKey ? [] : ["show_highlights"]);
          await expectRoute(letter("b"), shiftKey ? [] : ["show_tabs"]);
          if (document.querySelector(".command-palette")) { updateOverlay(null); await settle(); reading(); }
          results.push({ kind, continuous, caps, shiftKey, direct: true });
        }
      }
      await expectRoute({ key: "o", code: "KeyO", ctrlKey: true }, ["open_document"]);
      // Space is Page Down and Shift+Space Page Up everywhere, but not with a button or a text field focused.
      const pages = continuous ? ["page:1", "page:-1"] : ["next_page", "previous_page"];
      for (const [i, shiftKey] of [false, true].entries()) {
        await expectRoute({ key: " ", code: "Space", shiftKey }, [pages[i]!]);
        await expectRoute({ key: shiftKey ? "PageUp" : "PageDown", code: shiftKey ? "PageUp" : "PageDown" }, [pages[i]!]);
        for (const id of ["background-button", "ordinary-input", "ordinary-textarea"]) {
          document.getElementById(id)!.focus();
          await expectRoute({ key: " ", code: "Space", shiftKey }, []);
        }
        reading();
      }
      // A paged EPUB has nothing to pan: every direction turns the page.
      if (kind === "epub" && !continuous) {
        for (const key of ["ArrowDown", "ArrowRight", "j", "l"]) await expectRoute({ key, code: key }, ["next_page"]);
        for (const key of ["ArrowUp", "ArrowLeft", "k", "h"]) await expectRoute({ key, code: key }, ["previous_page"]);
      }
      // Ctrl+O and Ctrl+W close the palette first, then run.
      for (const [letter, command] of [["o", "open_document"], ["w", "close_document"]]) {
        updateOverlay("commands"); await settle();
        await expectRoute({ key: letter!, code: `Key${letter!.toUpperCase()}`, ctrlKey: true }, [command!]);
        check(!document.querySelector(".command-palette"), `Ctrl+${letter} left the palette open`);
        await settle(); reading();
      }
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
        // WebKit says repeat, but this page saw the key released: it is a new
        // press (the key went down and up in another webview), so it moves once.
        dispatch("keydown", { ...init, repeat: true });
        await settle();
        check(routed.length === 3, `a press after the release was taken as a repeat: ${routed}`);
        dispatch("keyup", init);
        await settle();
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
  check(JSON.stringify(labels()) === JSON.stringify(["Open", "Search", "Page", "Contents", "Tabs", "Marks", "Add mark", "Highlights", "Theme", "Size", "View", "Close tab", "Reopen", "Light/dark"]), `root: ${labels()}`);
  check(shape() === "2x7", `root shape ${shape()}`);
  // No name is cut at any chrome size (two columns fit this window at every one).
  const uncut = async (where: string, cols: string) => {
    for (const size of [11, 12, 13, 14, 16]) {
      check(currentChromeSize() === size && sheet().dataset.cols === cols, `${where}: chrome ${currentChromeSize()}, ${shape()}`);
      const cut = rows().map(row => row.querySelector<HTMLElement>(".command-label")!).filter(label => label.scrollWidth > label.clientWidth);
      check(!cut.length, `${where} at ${size} px: ${cut.map(label => label.textContent)} cut`);
      if (size < 16) await chrome("up");
    }
    await chrome("reset");
  };
  await uncut("root", "2");
  checkPlacement("root"); checkNoScrollbars("root"); checkNoAnimation("open"); checkFont();
  const rootBox = box(sheet());
  check(near(rootBox.width, 374 + 1) && near(rootBox.height, 7 * 22 + 1), `root sheet is ${rootBox.width}x${rootBox.height}`);
  {
    // Edge to edge: the first row meets the sheet's left edge and top rule, the 7th the footer; columns are 187 px, no gap.
    const first = box(rows()[0]!), seventh = box(rows()[6]!), eighth = box(rows()[7]!);
    check(near(first.left, rootBox.left, .5) && near(first.top, rootBox.top + 1, .5) && near(first.width, 187, .5) && near(seventh.bottom, rootBox.bottom, .5)
      && near(eighth.left, first.right, .5) && near(eighth.right, rootBox.right - 1, .5), `rows are framed: ${JSON.stringify({ rootBox, first, seventh, eighth })}`);
    const label = box(rows()[0]!.querySelector(".command-label")!);
    check(near(label.left - first.left, 12, .5), `the label is ${label.left - first.left} px in, not 12`);
  }
  check(!document.querySelector(".command-hairline"), "a 14-entry list shows a hairline");
  check(rows()[0]!.dataset.focused === "true", "focus does not start on Open");
  // The empty root names ? in its placeholder and keys; typing hides the ? hint.
  check(filter().placeholder === "type to filter · ? for # ' @ and pages" && document.querySelector(".command-keys")?.textContent === "? prefixes · ↵ run · esc",
    `root hints: ${filter().placeholder} | ${document.querySelector(".command-keys")?.textContent}`);
  results.root = rootBox;

  // Typing filters at once; the sheet shrinks to the results.
  await type("zed");
  check(JSON.stringify(labels()) === JSON.stringify(["Zed one", "Zed two", "Zed three"]), `zed: ${labels()}`);
  check(shape() === "1x3", `3 matches shape ${shape()}`);
  check(near(box(sheet()).height, 3 * 22 + 1) && near(box(sheet()).width, 177 + 12 + 1), `3-match sheet ${JSON.stringify(box(sheet()))}`);
  checkPlacement("3 matches");
  check(document.querySelector(".command-match")?.textContent?.toLowerCase() === "zed", "matched letters are not marked");
  // The best match sits right above the input, later matches stack upwards; ↑ goes to the next match, ↓ back.
  {
    const [one, two, three] = rows().map(box);
    check(near(one!.bottom, box(sheet()).bottom, .5) && near(two!.bottom, one!.top, .5) && near(three!.bottom, two!.top, .5),
      `the first match is not next to the input: ${JSON.stringify({ one, two, three, sheet: box(sheet()) })}`);
    check(focused() === "Zed one", `filtering does not start on the first match: ${focused()}`);
    await key("ArrowUp");
    check(focused() === "Zed two", `↑ did not go to the second match: ${focused()}`);
    await key("ArrowDown"); await key("ArrowDown");
    check(focused() === "Zed one", `↓ did not come back and stop at the input: ${focused()}`);
  }
  check(document.querySelector(".command-keys")?.textContent === "↵ run · esc", `the ? hint stays while typing: ${document.querySelector(".command-keys")?.textContent}`);
  await type("alpha");
  check(rows().length === 10 && shape() === "2x7", `10 matches: ${rows().length} rows, ${shape()}`);
  {
    // A grid fills each column bottom-up, the first column first.
    const byLabel = (label: string) => box(rows().find(row => row.querySelector(".command-label")!.textContent === label)!);
    check(near(byLabel("Alpha 1").bottom, box(sheet()).bottom, .5) && near(byLabel("Alpha 7").top, box(sheet()).top + 1, .5)
      && near(byLabel("Alpha 8").bottom, box(sheet()).bottom, .5) && byLabel("Alpha 8").left > byLabel("Alpha 1").left,
      `the grid does not fill bottom-up: ${JSON.stringify({ a1: byLabel("Alpha 1"), a7: byLabel("Alpha 7"), a8: byLabel("Alpha 8") })}`);
  }
  await type("the");
  check(labels()[0] === "Theme", `prefix ranking: ${labels()}`);
  await type("bookmarks");
  check(labels()[0] === "Marks", `alias ranking: ${labels()}`);
  // A matched alias shows dim after the name, its letters marked; the key keeps its place; it is read as "matched toc".
  await type("toc");
  {
    const row = rows()[0]!, alias = row.querySelector<HTMLElement>(".command-alias");
    check(labels()[0] === "Contents" && alias?.textContent === "· toc" && alias.offsetWidth > 0 && alias.scrollWidth <= alias.clientWidth,
      `toc: ${labels()[0]}, alias ${alias?.textContent} ${alias?.offsetWidth}`);
    check(alias!.querySelector(".command-match")?.textContent === "toc" && box(alias!).left >= box(row.querySelector(".command-label")!).right,
      "the alias's letters are not marked, or it is not after the name");
    const shortcut = box(row.querySelector(".command-shortcut")!);
    check(near(shortcut.right, box(row).right - 12, .5), `the key moved: ${JSON.stringify(shortcut)} in ${JSON.stringify(box(row))}`);
    const described = (row.getAttribute("aria-describedby") ?? "").split(" ").map(id => document.getElementById(id)?.textContent);
    check(described.includes("matched toc"), `the alias is not described: ${described}`);
    const colours = { alias: getComputedStyle(alias!).color, letters: getComputedStyle(alias!.querySelector(".command-match")!).color, label: getComputedStyle(row.querySelector(".command-label")!).color };
    check(colours.alias !== colours.letters && colours.alias !== colours.label, `the alias is not dim with lit letters: ${JSON.stringify(colours)}`);
  }
  await type("t");
  check(!document.querySelector(".command-alias"), "an alias shows for one letter");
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
  const pointer = async (x: number) => { searchRow.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, movementX: 40, movementY: 9, clientX: x, clientY: 20, screenX: x, screenY: 20 })); await settle(); };
  // The list came under a resting pointer, which then shakes: the best match keeps the focus.
  const best = focused();
  await pointer(20); await pointer(22);
  check(best !== "Search" && focused() === best, `a resting pointer focused ${focused()}`);
  await pointer(24);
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
  check(document.querySelector('.command-row[data-applied="true"]')?.textContent?.includes("Original") && document.querySelector(".command-current")?.textContent === "*"
    && document.querySelector('.command-row[data-applied="true"] .command-label')?.nextElementSibling?.classList.contains("command-current"), "current theme is not marked with * after its name");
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

  // Contents is a column list: one column of 7 rows, as wide as its longest entry, sliding by row with the position line.
  await openPalette();
  await type("contents"); await key("Enter");
  const contentsBox = box(sheet());
  const position = () => document.querySelector<HTMLElement>(".command-position i");
  check(sheet().dataset.kind === "column" && shape() === "1x7" && near(contentsBox.height, rootBox.height, .5), `contents sheet ${shape()} ${JSON.stringify(contentsBox)}, root ${JSON.stringify(rootBox)}`);
  check(contentsBox.width > 189 + 1 && contentsBox.width <= 560 + 1, `contents is ${contentsBox.width} wide`);
  check(rows().length === 7 && labels()[0] === "Section 1" && !document.querySelector(".command-hairline"), `contents first view ${labels()}, hairline ${!!document.querySelector(".command-hairline")}`);
  check(rows().every(row => near(box(row).width, contentsBox.width - 1, .5)), "the rows do not fill the column");
  {
    const track = box(document.querySelector(".command-position")!), segment = box(position()!);
    check(near(track.right, contentsBox.right - 1, .5) && near(track.width, 1, .1) && near(track.top, contentsBox.top + 1, .5) && near(track.bottom, contentsBox.bottom, .5)
      && near(segment.top, track.top, .5) && near(segment.height, track.height * 7 / 48, .5), `the position line is not along the right rule: ${JSON.stringify({ track, segment, contentsBox })}`);
  }
  for (let i = 0; i < 8; i++) await key("ArrowDown");
  check(focused() === "Section 9" && labels()[0] === "Section 3", `slide down by row: focused ${focused()}, first ${labels()[0]}`);
  check(box(position()!).top > contentsBox.top + 5, "the position line's segment did not move");
  await key("ArrowRight");
  check(focused() === "Section 9", `→ moved focus in a column list: ${focused()}`);
  for (let i = 0; i < 45; i++) await key("ArrowDown");
  check(focused() === "Section 48" && labels()[0] === "Section 42" && near(box(position()!).bottom, contentsBox.bottom, .5), `slide stops at the end: focused ${focused()}, first ${labels()[0]}`);
  check(near(box(sheet()).width, contentsBox.width, .5), "the column's width changed while sliding");
  checkNoScrollbars("contents"); checkPlacement("contents"); checkFont();
  // A 50-character title in a 1300 px window: the column is wider than a grid column and the title shows whole.
  check(LONG_TITLE.length === 50, `the long title is ${LONG_TITLE.length} characters`);
  await resize(1300, 700);
  const wide = box(sheet());
  check(wide.width > 189 + 1, `contents in a 1300 px window is ${wide.width} wide`);
  await type("sec");
  {
    // A filtered column: the first match at the bottom, the position line measured from the bottom.
    const first = rows().find(row => row.querySelector(".command-label")!.textContent === "Section 1")!;
    check(near(box(first).bottom, box(sheet()).bottom, .5) && near(box(position()!).bottom, box(sheet()).bottom, .5), `filtered contents: ${JSON.stringify({ first: box(first), line: box(position()!), sheet: box(sheet()) })}`);
    await key("ArrowUp");
    check(focused() === "Section 2", `↑ in filtered contents: ${focused()}`);
  }
  await type("noun");
  {
    const label = rows()[0]?.querySelector<HTMLElement>(".command-label");
    check(label?.textContent === LONG_TITLE && near(box(sheet()).width, wide.width, .5), `filtering changed the width or lost the title: ${box(sheet()).width} vs ${wide.width}, ${label?.textContent}`);
    check(label!.scrollWidth <= label!.clientWidth, `the long title is cut: ${label!.scrollWidth} > ${label!.clientWidth}`);
  }
  results.contents = { sheet: contentsBox, wide };
  await resize(1000, 700);
  await type(""); await key("Escape"); await key("Escape");

  // # opens contents from the root input.
  await openPalette();
  await type("#sec 4");
  check(labels()[0] === "Section 4" && rows().length > 1, `# prefix: ${labels()}`);
  await key("Escape");

  // ? lists the prefixes in a grid, the prefix dim at the right; Enter on one types it.
  await openPalette();
  await type("?");
  {
    const rights = rows().map(row => row.querySelector(".command-shortcut")?.textContent);
    check(JSON.stringify(labels()) === JSON.stringify(["Contents", "Marks", "Tabs", "Page", "Percent", "Commands"]) && JSON.stringify(rights) === JSON.stringify(["#", "'", "@", "12", "40%", "a–z"])
      && shape() === "1x6" && sheet().dataset.kind === "grid", `? list: ${labels()} | ${rights} | ${shape()}`);
    check(focused() === "Contents" && near(box(rows()[0]!).top, box(sheet()).top + 1, .5), "the ? list does not read top-down from Contents");
  }
  await key("Enter");
  check(filter().value === "#" && sheet().dataset.kind === "column" && labels()[0] === "Section 1", `Enter on Contents: input ${filter().value}, ${labels()[0]}`);
  // Text after ? filters; Enter on Page clears the input and says what to type.
  await type("?pa");
  check(labels()[0] === "Page", `?pa: ${labels()}`);
  await key("Enter");
  check(filter().value === "" && document.querySelector(".command-feedback")?.textContent === "Type a page number" && labels()[0] === "Open", `Enter on Page: input ${filter().value}, ${document.querySelector(".command-feedback")?.textContent}`);
  await type("?com"); await key("Enter");
  check(filter().value === "" && labels()[0] === "Open" && document.querySelector(".command-palette"), `Enter on Commands: ${filter().value}`);
  await key("Escape");

  // Chrome size: Ctrl+Alt+= steps up; at 14 px the footer and sheet scale, the grid keeps 2 × 7.
  await openPalette();
  await chrome("up", 3);
  check(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-size").trim() === "14px", "Ctrl+Alt+= did not reach 14 px");
  const scale = 14 / 11;
  check(near(box(footer()).height, 24 * scale, 1), `footer at 14 px is ${box(footer()).height}`);
  check(shape() === "2x7" && near(rows()[0]!.getBoundingClientRect().height, 22 * scale, 1), `14 px grid ${shape()}, row ${rows()[0]!.getBoundingClientRect().height}`);
  check(near(box(sheet()).width, 374 * scale + 1, 2) && near(box(sheet()).height, 7 * 22 * scale + 1, 2), `14 px sheet ${JSON.stringify(box(sheet()))}`);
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

  // A PDF with no outline: `#` shows the empty message whole in the one-column sheet, at 11 and 16 px.
  updateNoContents(true); await settle();
  for (const size of [11, 16]) {
    if (size === 16) await chrome("up", 4);
    await openPalette(); await type("#");
    const empty = document.querySelector<HTMLElement>(".command-empty");
    check(empty?.textContent === NO_CONTENTS_MESSAGE && sheet().dataset.cols === "1", `no contents at ${size} px: ${empty?.textContent}, ${shape()}`);
    check(empty!.scrollWidth <= empty!.clientWidth, `the empty message overflows at ${size} px: ${empty!.scrollWidth} > ${empty!.clientWidth}`);
    await key("Escape");
  }
  await chrome("reset");
  updateNoContents(false); await settle();

  // The idle palette: one column of Open, Reopen and Idle screen.
  updateIdle(true); await settle();
  await openPalette();
  check(shape() === "1x3" && JSON.stringify(labels()) === JSON.stringify(["Open", "Reopen", "Idle screen"]), `idle: ${shape()} ${labels()}`);
  check(rows()[1]!.getAttribute("aria-disabled") === "true", "Reopen is not disabled with nothing closed");
  checkPlacement("idle");
  await uncut("idle", "1");
  // Idle screen: 2 × 3, the current style marked; Hair runs in place and is saved.
  const themeBefore = currentIdleSettings().theme;
  await key("ArrowDown"); await key("ArrowDown"); await key("Enter");
  check(shape() === "2x3" && JSON.stringify(labels()) === JSON.stringify(["Living contours", "Hair", "Dense flow", "Off", "Colors"]), `idle screen list: ${shape()} ${labels()}`);
  check(document.querySelector(".command-crumb")?.textContent === "idle screen ›", `idle crumb: ${document.querySelector(".command-crumb")?.textContent}`);
  check(rows()[0]!.dataset.applied === "true" && !rows()[1]!.dataset.applied, "the current style is not marked");
  await key("ArrowDown"); await key("Enter");
  check(JSON.stringify(currentIdleSettings()) === JSON.stringify({ enabled: true, style: "hair", theme: themeBefore }), `Hair saved ${JSON.stringify(currentIdleSettings())}`);
  check(document.querySelector(".command-palette") && rows()[1]!.dataset.applied === "true" && !rows()[0]!.dataset.applied, "the palette closed or the mark did not move to Hair");
  // Colors: the five themes in 2 × 3, so nothing slides and there is no hairline; a pick recolours the sheet at once.
  rows()[4]!.click(); await settle();
  check(shape() === "2x3" && rows().length === 5 && !document.querySelector(".command-hairline"), `colors: ${shape()}, ${rows().length} rows, hairline ${!!document.querySelector(".command-hairline")}`);
  check(document.querySelector(".command-crumb")?.textContent === "colors ›", "colors crumb");
  const sheetColour = () => getComputedStyle(sheet()).borderTopColor;
  const before = sheetColour();
  for (let i = 0; i < 4; i++) await key("ArrowDown");
  check(labels().at(-1) === "Copper" && document.querySelector('.command-row[data-focused="true"] .command-label')?.textContent === "Copper", `the arrows did not reach Copper: ${labels()}`);
  await key("Enter");
  check(currentIdleSettings().theme === "copper" && currentIdleSettings().enabled, `Copper saved ${JSON.stringify(currentIdleSettings())}`);
  check(sheetColour() !== before, `the sheet was not recoloured: ${before} → ${sheetColour()}`);
  // Back one level per Escape: Colors → Idle screen (its Colors row shows Copper) → root.
  await key("Escape");
  check(shape() === "2x3" && rows()[4]!.querySelector(".command-shortcut")?.textContent === "Copper", `back to the Idle screen list: ${shape()} ${rows()[4]?.textContent}`);
  await key("Escape");
  check(shape() === "1x3", `back to the idle root: ${shape()}`);
  persistIdleSettings({ enabled: true, style: "contours", theme: themeBefore });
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
  // A column list: Recent + 6 rows, 7 rows in all, the root's height, as wide as the longest tab.
  check(near(at15.height, rootBox.height, .5) && at15.width > 189 + 1 && at15.width <= 560 + 1, `15-tab switcher ${JSON.stringify(at15)}, root ${JSON.stringify(rootBox)}`);
  check(shape() === "1x6" && switcherSheet()!.dataset.kind === "column" && tabRows().length === 6, `15 tabs: ${shape()}, ${tabRows().length} rows`);
  check(tabRows().every(row => { const label = row.querySelector<HTMLElement>(".command-label")!; return label.scrollWidth <= label.clientWidth; }), "a tab title is cut in the wide column");
  {
    // No label: four equal cells fill the line edge to edge, the first text inset like the rows.
    const line = document.querySelector<HTMLElement>(".switcher-recent")!;
    const cells = [...line.querySelectorAll<HTMLElement>(".switcher-recent-item")].map(box);
    check(!document.querySelector(".switcher-recent-label") && !line.textContent?.includes("Recent") && line.getAttribute("aria-label") === "Recent tabs", `the Recent line has a label or no accessible name: ${line.textContent}`);
    check(cells.length === 4 && near(cells[0]!.left, at15.left, .5) && near(cells[3]!.right, at15.right - 1, .5)
      && cells.every((cell, i) => near(cell.width, cells[0]!.width, .5) && (i === 0 || near(cell.left, cells[i - 1]!.right, .5))) && near(cells[0]!.height, 21, .5),
      `the Recent cells do not share the line: ${JSON.stringify(cells)} in ${JSON.stringify(at15)}`);
    const number = box(line.querySelector(".switcher-recent-item .switcher-number")!);
    check(near(number.left - cells[0]!.left, 12, .5), `the first Recent cell's text is ${number.left - cells[0]!.left} px in, not 12`);
  }
  check(JSON.stringify([...document.querySelectorAll<HTMLElement>(".switcher-recent-item")].map(item => item.dataset.key)) === JSON.stringify(["tab:106", "tab:108", "tab:102", "tab:100"]), `Recent is not the four recent tabs: ${[...document.querySelectorAll<HTMLElement>(".switcher-recent > *")].map(item => `${item.dataset.key ?? item.className}@${item.offsetLeft},${item.offsetTop}+${item.offsetWidth}`).join(" ")} in ${document.querySelector<HTMLElement>(".switcher-recent")!.clientWidth}`);
  check(near(box(document.querySelector(".switcher-recent")!).height, 22, .5), "the Recent line is not one row high");
  check(tabFocused() === "tab:106", `focus does not start on the previous tab: ${tabFocused()}`);
  // The view opens on the current tab's row: tabs 3–8.
  check(tabRows()[0]!.dataset.key === "tab:102" && tabRows()[5]!.dataset.key === "tab:107", `the view does not show the current tab: ${tabRows().map(row => row.dataset.key)}`);
  const rowOf = (id: number) => document.querySelector<HTMLElement>(`.switcher-row[data-key="tab:${id}"]`)!;
  check(rowOf(107).querySelector(".switcher-flag")?.textContent === "*" && rowOf(106).querySelector(".switcher-flag")?.textContent === "-", "the * and - flags are missing");
  check(rowOf(104).dataset.asleep === "true" && !rowOf(103).dataset.asleep, "asleep tabs are not marked");
  check(rowOf(102).querySelector(".switcher-number")?.textContent === "3" && rowOf(102).textContent?.includes("Envisioning Information") && !rowOf(102).textContent?.includes(".pdf"), "an entry is not its number and full title");
  check(document.querySelector(".tab-switcher .command-position") && !document.querySelector(".tab-switcher .command-hairline"), "15 tabs show no position line, or a hairline");
  check(document.querySelector(".command-keys-extra")?.textContent === "⇥ preview" && [...document.querySelectorAll(".command-keys")].at(-1)?.textContent === "↵ switch · esc", "the switcher's footer keys are wrong");
  check(!document.querySelector(".switcher-preview"), "the preview is on by default");
  checkPlacement("switcher"); checkNoScrollbars("switcher"); checkNoAnimation("switcher open"); checkFont();
  // Recent: ← → move along it; ↓ goes to the column, ↑ from the first entry back.
  await key("ArrowRight");
  check(tabFocused() === "tab:108", `right in Recent: ${tabFocused()}`);
  await key("ArrowLeft"); await key("ArrowDown");
  check(tabFocused() === "tab:100" && tabRows()[0]!.dataset.key === "tab:100", `down from Recent: ${tabFocused()}`);
  await key("ArrowUp");
  check(tabFocused() === "tab:106", `up from the first entry: ${tabFocused()}`);
  await key("ArrowDown");
  for (let i = 0; i < 7; i++) await key("ArrowDown");
  check(tabFocused() === "tab:107" && tabRows()[0]!.dataset.key === "tab:102", `down slides the view by one row: ${tabFocused()}, first ${tabRows()[0]!.dataset.key}`);
  checkNoAnimation("switcher slide");
  await key("ArrowRight");
  check(tabFocused() === "tab:107", `→ moved focus in the column: ${tabFocused()}`);
  await key("k", { code: "KeyK", ctrlKey: true });
  check(tabFocused() === "tab:106" && filter().value === "@", `Ctrl+k: ${tabFocused()}`);
  await key("j", { code: "KeyJ", ctrlKey: true }); await key("l", { code: "KeyL", ctrlKey: true });
  check(tabFocused() === "tab:107", `Ctrl+j, Ctrl+l: ${tabFocused()}`);
  for (let i = 0; i < 20; i++) await key("ArrowDown");
  check(tabFocused() === "tab:114" && tabRows()[0]!.dataset.key === "tab:109", `the view stops at the end: ${tabFocused()}, first ${tabRows()[0]!.dataset.key}`);
  check(near(box(document.querySelector(".tab-switcher .command-position i")!).bottom, box(switcherSheet()!).bottom, .5), "the position line's segment is not at the bottom");
  check(near(box(switcherSheet()!).width, at15.width, .5), "the switcher's width changed while sliding");
  await key("Enter");
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:114", `Enter did not switch: ${ran.at(-1)}`);

  // `:@` opens it; typing filters by title or number prefix, and the sheet shrinks.
  await openPalette(); await type("@");
  check(switcherSheet() && tabRows().length === 6, "`:@` did not open the tab switcher");
  await type("@middlemarch");
  check(shape() === "1x2" && tabRows()[0]!.dataset.key === "tab:104" && tabRows()[1]!.dataset.key === "tab:114" && !document.querySelector(".switcher-recent"), `title filter: ${shape()}, Recent ${document.querySelector(".switcher-recent")?.textContent}`);
  check(near(box(switcherSheet()!).height, 2 * 22 + 1, .5) && near(box(switcherSheet()!).width, at15.width, .5), `the filtered sheet is not its two rows at the same width: ${JSON.stringify(box(switcherSheet()!))}`);
  check(document.querySelector(".switcher-row .command-match")?.textContent?.toLowerCase() === "middlemarch", "matched letters are not marked");
  check(tabFocused() === "tab:104" && near(box(tabRows()[0]!).bottom, box(switcherSheet()!).bottom, .5), "the first match is not focused next to the input");
  await key("ArrowUp");
  check(tabFocused() === "tab:114", `↑ did not go to the second match: ${tabFocused()}`);
  await type("@1");
  check(JSON.stringify(tabRows().map(row => row.querySelector(".switcher-number")!.textContent)) === JSON.stringify(["1", "10", "11", "12", "13", "14", "15"]) && shape() === "1x7", `number filter: ${tabRows().map(row => row.textContent)}`);
  await type("@ulyss"); await key("Enter");
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:107", `filtered Enter: ${ran.at(-1)}`);
  await openPalette(); await type("@"); await type("");
  check(!switcherSheet() && labels()[0] === "Open", "deleting @ did not return to the commands");
  // The Tabs row opens it; a click switches.
  await type("tabs"); await key("Enter");
  check(switcherSheet() && filter().value === "@", "the Tabs row did not open the switcher");
  tabRows()[2]!.click(); await settle();
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:104", `click did not switch: ${ran.at(-1)}`);

  // Up to 7 tabs: no Recent, one column of 7 rows as wide as its longest tab, the root's height; focus on the previous tab.
  for (const count of [5, 3]) {
    updateTabs(count); await settle();
    await openTabs();
    const atN = box(switcherSheet()!);
    check(shape() === "1x7" && atN.width > 189 + 1 && near(atN.height, rootBox.height, .5), `${count}-tab sheet ${shape()} ${JSON.stringify(atN)}, root ${JSON.stringify(rootBox)}`);
    check(!document.querySelector(".switcher-recent") && tabRows().length === count && !document.querySelector(".command-position") && !document.querySelector(".command-hairline"), `${count} tabs: Recent, wrong rows or a position line`);
    check(tabRows().every(row => { const label = row.querySelector<HTMLElement>(".command-label")!; return label.scrollWidth <= label.clientWidth; }), `${count} tabs: a title is cut`);
    const previous = tabRows().find(row => row.querySelector(".switcher-flag")?.textContent === "-");
    check(previous && tabFocused() === previous.dataset.key, `${count} tabs: focus ${tabFocused()} is not on the previous tab ${previous?.dataset.key}`);
    if (count === 5) await key("Escape");
  }
  // b then Enter flips back to the previous tab.
  await key("Enter");
  check(!document.querySelector(".command-palette") && ran.at(-1) === "tab:101", `Enter with 3 tabs did not go back: ${ran.at(-1)}`);
  // Ten tabs: Recent over one column of 6, the root's height.
  updateTabs(10); await settle();
  await openTabs();
  check(shape() === "1x6" && near(box(switcherSheet()!).height, rootBox.height, .5) && document.querySelectorAll(".switcher-recent-item").length === 4 && tabFocused() === "tab:106",
    `10 tabs: ${shape()}, ${JSON.stringify(box(switcherSheet()!))}, Recent ${document.querySelectorAll(".switcher-recent-item").length}, focus ${tabFocused()}`);
  await key("Escape");
  check(!document.querySelector(".command-palette"), "Esc did not close the switcher");
  updateTabs(15); await settle();

  // Preview: Tab turns it on and saves the choice. The sheet does not change with it
  // with Recent across its two columns only; the panel stands flush against its
  // right rule, its top and bottom level with the sheet's, and the picture fills
  // the panel's inner box: no gap, padding, frame or caption.
  const previewGeometry = (label: string) => {
    const sheetEl = switcherSheet()!, panelEl = document.querySelector<HTMLElement>(".switcher-preview");
    check(panelEl, `${label}: no preview`);
    check(sheetEl.dataset.cols === "1" && sheetEl.dataset.kind === "column", `${label}: ${sheetEl.dataset.cols} columns, want one`);
    const scale = currentChromeSize() / 11;
    const sheetBox = box(sheetEl), panelBox = box(panelEl!), recentEl = sheetEl.querySelector<HTMLElement>(".switcher-recent"), recentBox = recentEl ? box(recentEl) : null;
    const pictureEl = panelEl!.querySelector<HTMLElement>(".switcher-picture");
    check(pictureEl, `${label}: no picture in the panel`);
    const pictureBox = box(pictureEl!);
    const panelStyle = getComputedStyle(panelEl!), pictureStyle = getComputedStyle(pictureEl!);
    const px = (value: string) => parseFloat(value) || 0;
    const inner = {
      left: panelBox.left + px(panelStyle.borderLeftWidth) + px(panelStyle.paddingLeft),
      top: panelBox.top + px(panelStyle.borderTopWidth) + px(panelStyle.paddingTop),
      right: panelBox.right - px(panelStyle.borderRightWidth) - px(panelStyle.paddingRight),
      bottom: panelBox.bottom - px(panelStyle.borderBottomWidth) - px(panelStyle.paddingBottom),
    };
    const state = JSON.stringify({ sheetBox, panelBox, recentBox, pictureBox, inner });
    // Recent spans the sheet, never the panel; the sheet is at least one grid column wide.
    check(sheetBox.width >= 189 * scale + 1 - .5, `${label}: the sheet is ${sheetBox.width} wide: ${state}`);
    if (recentBox) check(near(recentBox.width, sheetBox.width - 1, .5) && recentBox.right <= panelBox.left + .5, `${label}: Recent is ${recentBox.width} wide, not the sheet's: ${state}`);
    check(near(panelBox.left, sheetBox.right, .5), `${label}: the panel's left ${panelBox.left} is not the sheet's right ${sheetBox.right}: ${state}`);
    check(near(panelBox.top, sheetBox.top, .5) && near(panelBox.bottom, sheetBox.bottom, .5), `${label}: the panel is not the sheet's height: ${state}`);
    check(px(panelStyle.borderLeftWidth) === 0 && px(panelStyle.borderBottomWidth) === 0 && px(panelStyle.borderTopWidth) === 1 && px(panelStyle.borderRightWidth) === 1,
      `${label}: the panel's rules are not the sheet's top and right only`);
    check(near(pictureBox.left, inner.left, .5) && near(pictureBox.top, inner.top, .5) && near(pictureBox.right, inner.right, .5) && near(pictureBox.bottom, inner.bottom, .5),
      `${label}: the picture does not fill the panel's inner box: ${state}`);
    check(["Top", "Right", "Bottom", "Left"].every(side => px(pictureStyle.getPropertyValue(`border-${side.toLowerCase()}-width`)) === 0) && pictureStyle.outlineStyle === "none" && pictureStyle.objectFit === "fill",
      `${label}: the picture has a border, outline or crop (${pictureStyle.objectFit})`);
    check(panelEl!.children.length === 1 && !panelEl!.textContent?.trim() && !document.querySelector(".switcher-preview-meta"), `${label}: the panel has a caption: ${panelEl!.textContent}`);
    const want = sheetHeight(Number(sheetEl.dataset.rows), scale, !!sheetEl.querySelector(".switcher-recent"));
    check(near(pictureBox.width, want * 1.6, .5) && near(pictureBox.height, want, .5), `${label}: the picture is ${pictureBox.width}×${pictureBox.height}, want the sheet's height ${want} at 16:10`);
    return sheetBox;
  };
  await openTabs();
  await key("Tab", { code: "Tab" });
  const panel = document.querySelector<HTMLElement>(".switcher-preview");
  check(panel && currentPaletteSettings().tabPreview === true, "Tab did not turn the preview on and save it");
  const with15 = previewGeometry("15 tabs");
  check(JSON.stringify(with15) === JSON.stringify(at15), `the sheet changed with the preview: ${JSON.stringify(with15)}, without ${JSON.stringify(at15)}`);
  checkPlacement("preview");
  await key("Escape");
  // Four tabs: 7 rows; ten: Recent over 6. The panel is the sheet's height either way.
  for (const count of [4, 10]) {
    updateTabs(count); await settle();
    await openTabs();
    const sheetAt = previewGeometry(`${count} tabs`);
    check(near(sheetAt.height, at15.height, .5), `${count} tabs with the preview: sheet ${JSON.stringify(sheetAt)}`);
    await key("Escape");
  }
  updateTabs(15); await settle();
  await openTabs();
  check(document.querySelector(".switcher-preview"), "the preview is not on after reopening");
  const sharp = async (where: string) => {
    const image = document.querySelector<HTMLImageElement>("img.switcher-picture")!;
    for (let attempt = 0; !image.complete || !image.naturalWidth; attempt++) { check(attempt < 120, `${where}: picture did not load`); await settle(); }
    const css = image.getBoundingClientRect();
    const scale = currentChromeSize() / 11, want = sheetHeight(Number(sheet().dataset.rows), scale, !!sheet().querySelector(".switcher-recent"));
    check(image.naturalWidth >= css.width * devicePixelRatio - .01 && image.naturalHeight >= css.height * devicePixelRatio - .01,
      `${where}: the picture is stretched: ${image.naturalWidth}×${image.naturalHeight} shown at ${css.width}×${css.height} (density ${devicePixelRatio})`);
    check(near(css.width, want * 1.6, .5) && near(css.height, want, .5), `${where}: the picture is ${css.width}×${css.height}, want ${want * 1.6} × ${want} (scale ${scale})`);
    check(image.naturalWidth >= THUMB_WIDTH * scale * devicePixelRatio - 1, `${where}: the picture is not drawn at its full size: ${image.naturalWidth}`);
    check(near(image.naturalWidth / image.naturalHeight, 1.6, .01), `${where}: the picture is not 16:10: ${image.naturalWidth}×${image.naturalHeight}`);
    check(getComputedStyle(image).imageRendering !== "pixelated", `${where}: pixelated`);
    return { natural: [image.naturalWidth, image.naturalHeight], css: [css.width, css.height], bytes: image.src.length };
  };
  const sharp11 = await sharp("chrome 11");
  await key("ArrowDown");
  check(document.querySelector("img.switcher-picture"), "the preview lost its picture when focus moved");
  checkNoAnimation("preview"); checkFont(); checkNoScrollbars("preview");
  // At 14 px chrome the sheet and the panel scale; the picture is redrawn for it, still never stretched.
  await chrome("up", 3);
  const sharp14 = await sharp("chrome 14");
  previewGeometry("chrome 14");
  await chrome("reset");
  // Picture bytes (memory only) at 1× and 2× pixel density, chrome 11, for this text-dense page.
  const bytesAt = (density: number) => {
    const real = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: density });
    try {
      const drawn = drawTabThumb(thumbPage!.slot, thumbPage!.viewport, 1)!;
      return { size: [drawn.width, drawn.height], bytes: Math.round((drawn.url.length - drawn.url.indexOf(",") - 1) * 3 / 4), url: drawn.url, area: drawn.area };
    } finally {
      if (real) Object.defineProperty(window, "devicePixelRatio", real); else delete (window as { devicePixelRatio?: number }).devicePixelRatio;
    }
  };
  const measured = { x1: bytesAt(1), x2: bytesAt(2) };
  // The full page width (400 px), from the viewport's top, untrimmed.
  const area = measured.x1.area;
  check(near(area.left, 0, .01) && near(area.top, 0, .01) && near(area.width, 400, .01) && near(area.height, 250, .01), `the picture is not the full page width: ${JSON.stringify(area)}`);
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
  check(bytes.x1.size[0] === 247 && bytes.x1.size[1] === 154 && bytes.x2.size[0] === 494 && bytes.x2.size[1] === 308, `picture sizes ${JSON.stringify(bytes)}`);
  check(bytes.x1.kept === "image/png;" && bytes.x2.kept === "image/jpeg", `picture encodings ${JSON.stringify(bytes)}`);
  results.picture = { sharp11, sharp14, density: devicePixelRatio, bytes, area };
  await key("Tab", { code: "Tab" });
  check(!document.querySelector(".switcher-preview") && currentPaletteSettings().tabPreview === false, "Tab did not turn the preview off");
  await key("Escape");
  // On through the setting: it opens with the preview. In a narrower window the
  // sheet narrows to the room the panel leaves; too narrow for the panel and the
  // sheet at 189 px, the panel hides.
  setTabPreview(true);
  await openTabs();
  check(document.querySelector(".switcher-preview"), "the saved setting did not turn the preview on");
  await resize(480, 700);
  {
    const sheetAt = box(switcherSheet()!), panelAt = box(document.querySelector(".switcher-preview")!);
    check(shape() === "1x6" && near(sheetAt.width, 480 - 12 - 1 - 246.4 - 1 + 1, .5) && near(panelAt.right, 480 - 12, .5), `480 px window: ${shape()}, sheet ${JSON.stringify(sheetAt)}, panel ${JSON.stringify(panelAt)}`);
  }
  await resize(440, 700);
  check(!document.querySelector(".switcher-preview") && shape() === "1x6", `440 px window: ${shape()}, preview ${!!document.querySelector(".switcher-preview")}`);
  await resize(380, 300);
  check(!document.querySelector(".switcher-preview") && sheet().dataset.cols === "1" && Number(sheet().dataset.rows) >= 3, `narrow window: ${shape()}, preview ${!!document.querySelector(".switcher-preview")}`);
  checkPlacement("narrow switcher"); checkNoScrollbars("narrow switcher");
  // A short window: five rows fit, the panel follows the shorter sheet at 16:10; four, it hides (below 120 px).
  await resize(1000, 180);
  check(shape() === "1x5", `180 px tall window: ${shape()}`);
  const short = previewGeometry("five rows");
  const shortPicture = box(document.querySelector(".switcher-picture")!);
  check(near(shortPicture.height, sheetHeight(5, 1, true), .5) && near(shortPicture.width, sheetHeight(5, 1, true) * 1.6, .5), `five rows: the picture is ${shortPicture.width}×${shortPicture.height}, want ${sheetHeight(5, 1, true) * 1.6} × ${sheetHeight(5, 1, true)} (sheet ${JSON.stringify(short)})`);
  await resize(1000, 160);
  check(shape() === "1x4" && !document.querySelector(".switcher-preview"), `160 px tall window: ${shape()}, preview ${!!document.querySelector(".switcher-preview")}`);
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
