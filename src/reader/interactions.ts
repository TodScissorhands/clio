import { flushSync } from "react-dom";
import { claimModifiers, isPlayingKey } from "./keyHandover";
import type { QueuedKey } from "./keyHandover";
import { escapeDismisses } from "./useEscapeDismiss";
import { HIGHLIGHT_COLORS } from "./highlightColors";
import type { HighlightColor } from "./highlightColors";
import { changeChromeSize } from "../settings/globalSettings";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

export type ReaderOverlay = "search" | "jump" | "commands" | "recolor-color" | null;
export type ReaderKind = "pdf" | "epub";
export type ReaderCommandId =
  | "highlight_selection"
  /** In that colour: `1` to `5`. */
  | `highlight_${HighlightColor}`
  | "open_document"
  | "open_in_new_tab"
  | "close_document"
  | "search"
  | "next_item"
  | "previous_item"
  | "goto_page_with_page_number"
  | "next_page"
  | "previous_page"
  | "goto_beginning"
  | "goto_end"
  | "zoom_in"
  | "zoom_out"
  | "fit_to_page_width"
  | "single_page_view"
  | "two_page_spread"
  | "fit_to_page"
  | "fit_to_spread"
  | "toggle_night_mode"
  | "toggle_continuous_scrolling"
  | "previous_chapter"
  | "next_chapter"
  | "go_to_chapter"
  | "paged_layout"
  | "continuous_layout"
  | "mark_location"
  | "show_bookmarks"
  | "show_highlights"
  | "show_tabs"
  | "goto_percent"
  | "select_bookmark"
  | "select_chapter"
  | "go_to_contents"
  | "select_contents_entry"
  | "history_back"
  | "history_forward"
  | "show_links"
  | "look_up_word"
  | "document_appearance"
  | "epub_reading_preferences"
  | "back_to_commands"
  | "back_to_preferences"
  | "epub_preference_field"
  | "theme_original"
  | "theme_light"
  | "theme_dark"
  | "theme_sepia"
  | "theme_umber"
  | "theme_zathura_dark"
  | "epub_set_font_family"
  | "epub_size_publisher"
  | "epub_set_line_height"
  | "epub_set_alignment"
  | "epub_set_margins"
  | "epub_set_column_width"
  | "epub_text_larger"
  | "epub_text_smaller"
  | "epub_reset_typography"
  | "toggle_recolor"
  | "pdf_advanced_appearance"
  | "recolor_toggle_keephue"
  | "recolor_toggle_reverse_video"
  | "recolor_toggle_adjust_lightness"
  | "recolor_set_lightcolor"
  | "recolor_set_darkcolor";
export type ReaderCommand = {
  id: ReaderCommandId;
  shortcut: string;
  scope?: ReaderKind;
  label?: string;
  key?: string;
  depth?: number;
  targetHref?: string;
  value?: string;
  state?: { active: boolean; text: string };
  disabled?: boolean;
  /** A contents row for the section being read: marked like an applied setting, announced as the current section. */
  current?: boolean;
};

export const READER_COMMANDS: ReaderCommand[] = [
  { id: "highlight_selection", shortcut: "H", label: "Highlight selection" },
  { id: "show_bookmarks", shortcut: "M", scope: "pdf", label: "Bookmarks…" },
  { id: "show_highlights", shortcut: "a", scope: "pdf", label: "Highlights…" },
  { id: "show_tabs", shortcut: "b", scope: "pdf", label: "Tabs…" },
  { id: "open_document", shortcut: "o · Ctrl+O", label: "Open document" },
  { id: "open_in_new_tab", shortcut: "O · Ctrl+T", label: "Open in new tab" },
  { id: "close_document", shortcut: "Ctrl+W", label: "Close document" },
  { id: "search", shortcut: "/ · Ctrl+F", label: "Search document" },
  { id: "next_item", shortcut: "n · Enter", label: "Next search match" },
  { id: "previous_item", shortcut: "N · Shift+Enter", label: "Previous search match" },
  { id: "goto_page_with_page_number", shortcut: "g", label: "Go to page number" },
  { id: "next_page", shortcut: "Ctrl+PageDown · Shift+J", label: "Next page" },
  { id: "previous_page", shortcut: "Ctrl+PageUp · Shift+K", label: "Previous page" },
  { id: "goto_beginning", shortcut: "Home", label: "Go to beginning" },
  { id: "goto_end", shortcut: "End · G", label: "Go to end" },
  { id: "go_to_contents", shortcut: "t", label: "Contents…" },
  { id: "next_chapter", shortcut: "]", label: "Next chapter" },
  { id: "previous_chapter", shortcut: "[", label: "Previous chapter" },
  { id: "history_back", shortcut: "Backspace", label: "Back to previous location" },
  { id: "history_forward", shortcut: "Shift+Backspace", label: "Forward to next location" },
  { id: "show_links", shortcut: "f", label: "Follow link" },
  { id: "look_up_word", shortcut: "d", label: "Look up word" },
  { id: "zoom_in", shortcut: "+", label: "Zoom in" },
  { id: "zoom_out", shortcut: "-", label: "Zoom out" },
  { id: "fit_to_page_width", shortcut: "=", label: "Fit width" },
  { id: "single_page_view", shortcut: "", label: "Single page view" },
  { id: "two_page_spread", shortcut: "", label: "Two page spread" },
  { id: "fit_to_page", shortcut: "w", label: "Fit page" },
  { id: "fit_to_spread", shortcut: "F", label: "Fit spread" },
  { id: "toggle_continuous_scrolling", shortcut: "c", label: "Toggle continuous scrolling" },
  { id: "toggle_night_mode", shortcut: "i", label: "Toggle application appearance" },
  { id: "document_appearance", shortcut: "", label: "Document theme…" },
  { id: "pdf_advanced_appearance", shortcut: "", label: "Advanced PDF appearance…" },
];

export const EPUB_READER_COMMANDS: ReaderCommand[] = [
  { id: "show_bookmarks", shortcut: "M", scope: "epub", label: "Bookmarks…" },
  { id: "show_highlights", shortcut: "a", scope: "epub", label: "Highlights…" },
  { id: "show_tabs", shortcut: "b", scope: "epub", label: "Tabs…" },
  { id: "open_document", shortcut: "o · Ctrl+O", scope: "epub", label: "Open document" },
  { id: "open_in_new_tab", shortcut: "O · Ctrl+T", scope: "epub", label: "Open in new tab" },
  { id: "close_document", shortcut: "Ctrl+W", scope: "epub", label: "Close document" },
  { id: "go_to_chapter", shortcut: "t", scope: "epub", label: "Go to chapter…" },
  { id: "previous_chapter", shortcut: "[", scope: "epub", label: "Previous chapter" },
  { id: "next_chapter", shortcut: "]", scope: "epub", label: "Next chapter" },
  { id: "next_item", shortcut: "n", scope: "epub", label: "Next search match" },
  { id: "previous_item", shortcut: "N", scope: "epub", label: "Previous search match" },
  { id: "goto_percent", shortcut: "g", scope: "epub", label: "Go to percent" },
  { id: "goto_beginning", shortcut: "Home", scope: "epub", label: "Go to beginning" },
  { id: "goto_end", shortcut: "End · G", scope: "epub", label: "Go to end" },
  { id: "history_back", shortcut: "Backspace", scope: "epub", label: "Back to previous location" },
  { id: "history_forward", shortcut: "Shift+Backspace", scope: "epub", label: "Forward to next location" },
  { id: "show_links", shortcut: "f", scope: "epub", label: "Follow link" },
  { id: "look_up_word", shortcut: "d", scope: "epub", label: "Look up word" },
  { id: "next_page", shortcut: "PageDown", scope: "epub", label: "Next page" },
  { id: "previous_page", shortcut: "PageUp", scope: "epub", label: "Previous page" },
  { id: "paged_layout", shortcut: "", scope: "epub", label: "Paged" },
  { id: "continuous_layout", shortcut: "", scope: "epub", label: "Continuous" },
  { id: "toggle_continuous_scrolling", shortcut: "c", scope: "epub", label: "Toggle paged and continuous" },
  { id: "toggle_recolor", shortcut: "r", scope: "epub", label: "Toggle theme" },
  { id: "toggle_night_mode", shortcut: "i", scope: "epub", label: "Toggle application appearance" },
  { id: "document_appearance", shortcut: "", scope: "epub", label: "Document theme…" },
  { id: "epub_reading_preferences", shortcut: "", scope: "epub", label: "Reading preferences…" },
];

export function filterReaderCommands(
  query: string,
  hasDocument: boolean,
  readerKind: ReaderKind = "pdf",
  commandSet?: ReaderCommand[],
): ReaderCommand[] {
  const normalize = (text: string) => text.trim().toLocaleLowerCase().replace(/\s+/g, " ");
  const normalizedQuery = normalize(query);
  const commands = commandSet ?? (readerKind === "epub" ? EPUB_READER_COMMANDS : READER_COMMANDS);
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  const localizedCommands = mac ? commands.map((command) => /Ctrl\+[OWF]/.test(command.shortcut)
    ? { ...command, shortcut: command.shortcut.replace(/Ctrl\+([OWF])/g, "Cmd+$1") } : command) : commands;
  return localizedCommands.filter((command) => {
    if ((command.scope ?? "pdf") !== readerKind) return false;
    if (!hasDocument && command.id !== "open_document" && command.id !== "toggle_night_mode" &&
      !command.id.startsWith("recolor_") && !command.id.startsWith("theme_") && command.id !== "toggle_recolor" &&
      command.id !== "document_appearance" && command.id !== "pdf_advanced_appearance" && command.id !== "back_to_commands") return false;
    const terms = command.id === "select_chapter"
      ? `${command.label ?? ""} ${command.targetHref ?? ""}`
      : command.id === "select_contents_entry" ? command.label ?? ""
      : `${command.label ?? ""} ${command.id} ${command.id.replace(/_/g, " ")} ${command.shortcut}`;
    return normalize(terms).includes(normalizedQuery);
  });
}

type ReaderKeyboardState = {
  readerKind: ReaderKind;
  /**
   * False for a live background tab's reader: it ignores every key, so only
   * the active tab's reader routes input. Defaults to true.
   */
  active?: boolean;
  /**
   * The shell owns the tab keys (Ctrl+T, Ctrl+Tab, Ctrl/Alt+digits ...) with
   * one listener of its own; this reader leaves them alone.
   */
  shellTabKeys?: boolean;
  documentIdentity?: unknown;
  overlay: ReaderOverlay;
  searchReady: boolean;
  matchCount: number;
  jumpInput: string;
  pageCount: number;
  epubLayoutMode?: "paged" | "continuous";
  continuousScrolling?: boolean;
};

type ReaderKeyboardActions = {
  /** Sees each key while the palette is open (it handles its own keys). */
  paletteKey?: (event: KeyboardEvent) => void;
  /** Escape with a text panel open (TextPanel): closes it. False when there is none, open or on its way. */
  closePanel?: () => boolean;
  /** Enter with a text panel open: its own action. False when none is open. */
  enterPanel?: () => boolean;
  /** `f` (1) or Shift+F (-1) with a note open, or on its way: the next or the previous one. False when there is none. */
  stepPanel?: (direction: 1 | -1) => boolean;
  /** Sees each key first, for the letters over links (LinkHints). True: it was theirs. */
  hintKey?: (event: KeyboardEvent) => boolean;
  /** Takes a key pressed while the main window changes tabs (keyHandover.ts). True: it is not this reader's now. Tab keys are never asked. */
  handoverKey?: (event: KeyboardEvent) => boolean;
  closeOverlay: () => void;
  moveMatch: (direction: number) => void;
  /** Escape while reading: takes the search marks and count away and stops a running search. False: there was nothing. */
  clearSearch?: () => boolean;
  runSearch: () => void;
  /** The Go to editor's number: a PDF page, or a percent of an EPUB. */
  goToPage: (page: number) => void;
  reportInvalidPage?: (message: string) => void;
  /** `repeat`: a held key's repeat. */
  runCommand: (command: ReaderCommandId, repeat?: boolean) => void;
  scrollContinuous?: (direction: -1 | 1, amount: "page" | "line", repeat: boolean) => void;
  scrollPdfContinuous?: (direction: PdfPanDirection) => void;
  /** Continuous PDF: a screen on or back; `repeat` for a held key's repeats. */
  scrollPdfPage?: (direction: -1 | 1, repeat: boolean) => void;
  isPdfZoomedIn?: () => boolean;
  getPdfZoomOverflow?: () => PdfZoomOverflow;
  panPdf?: (direction: PdfPanDirection) => boolean;
  panPdfPage?: (direction: -1 | 1) => boolean;
  navigatePageWithBoundary?: (direction: -1 | 1) => void;
  scrollPdfToPageEdge?: (edge: "top" | "bottom") => void;
  setOverlay: (overlay: ReaderOverlay) => void;
  /**
   * An EPUB reader hosted in the main window, among the shell's tabs: it has
   * keyboard focus, so the shell never sees the tab keys. The router forwards
   * them here instead of leaving them alone, with Alt and the Ctrl+Tab release.
   */
  forwardTab?: (event: ForwardedTabEvent) => void;
};

export type PdfZoomOverflow = {
  horizontal: boolean;
  vertical: boolean;
};

export type PdfPanDirection = "left" | "right" | "up" | "down";
export type PdfNavigationAction =
  | { kind: "pan"; direction: PdfPanDirection }
  | { kind: "page-pan"; direction: -1 | 1 }
  | { kind: "navigate"; direction: -1 | 1 }
  | { kind: "page-edge"; edge: "top" | "bottom" }
  | { kind: "document-edge"; edge: "top" | "bottom" };

/** Space is Page Down and Shift+Space is Page Up, in both readers and every layout; other keys are themselves. */
export function readingKey(event: Pick<KeyboardEvent, "key" | "shiftKey">): string {
  return event.key === " " ? (event.shiftKey ? "PageUp" : "PageDown") : event.key;
}

/** What a key does in a paged EPUB: the pages have nothing to pan, so every direction turns. */
export function resolvePagedEpubKey(event: Pick<KeyboardEvent, "key" | "shiftKey">): "next_page" | "previous_page" | null {
  const key = readingKey(event), letter = key.toLowerCase();
  if (key === "PageDown" || key === "ArrowRight" || key === "ArrowDown" || letter === "j" || (letter === "l" && !event.shiftKey)) return "next_page";
  if (key === "PageUp" || key === "ArrowLeft" || key === "ArrowUp" || letter === "k" || (letter === "h" && !event.shiftKey)) return "previous_page";
  return null;
}

export function resolvePdfNavigationAction(
  key: string,
  shiftKey: boolean,
  zoomState: boolean | PdfZoomOverflow,
): PdfNavigationAction | null {
  if (shiftKey && key.toLowerCase() === "j") return { kind: "navigate", direction: 1 };
  if (shiftKey && key.toLowerCase() === "k") return { kind: "navigate", direction: -1 };

  if (key === "PageDown") return { kind: "page-pan", direction: 1 };
  if (key === "PageUp") return { kind: "page-pan", direction: -1 };
  if (key === "Home") return { kind: "document-edge", edge: "top" };
  if (key === "End") return { kind: "document-edge", edge: "bottom" };

  const overflow: PdfZoomOverflow =
    typeof zoomState === "boolean"
      ? { horizontal: zoomState, vertical: zoomState }
      : zoomState;

  const isLeft = key === "ArrowLeft" || key.toLowerCase() === "h";
  const isRight = key === "ArrowRight" || key.toLowerCase() === "l";
  const isUp = key === "ArrowUp" || key.toLowerCase() === "k";
  const isDown = key === "ArrowDown" || key.toLowerCase() === "j";

  // A page that fits the window's height has nothing to pan: Up and Down turn it, as in a paged EPUB.
  if (isUp) return overflow.vertical ? { kind: "pan", direction: "up" } : { kind: "navigate", direction: -1 };
  if (isDown) return overflow.vertical ? { kind: "pan", direction: "down" } : { kind: "navigate", direction: 1 };

  if (isLeft) {
    return overflow.horizontal ? { kind: "pan", direction: "left" } : { kind: "navigate", direction: -1 };
  }
  if (isRight) {
    return overflow.horizontal ? { kind: "pan", direction: "right" } : { kind: "navigate", direction: 1 };
  }

  return null;
}
export type ContinuousPdfNavigationAction =
  | { kind: "scroll"; direction: PdfPanDirection }
  | { kind: "page"; direction: -1 | 1 }
  | { kind: "navigate"; direction: -1 | 1 }
  | { kind: "native" };

export function resolveContinuousPdfNavigationAction(
  key: string,
  shiftKey: boolean,
): ContinuousPdfNavigationAction | null {
  if (shiftKey && key.toLowerCase() === "j") return { kind: "navigate", direction: 1 };
  if (shiftKey && key.toLowerCase() === "k") return { kind: "navigate", direction: -1 };
  // The browser's own paging does not add a press made while it still moves: Clio scrolls these.
  if (key === "PageDown" || key === "PageUp") return { kind: "page", direction: key === "PageDown" ? 1 : -1 };
  if (key.startsWith("Arrow")) return { kind: "native" };
  const direction: PdfPanDirection | null =
    key.toLowerCase() === "h" ? "left" :
    key.toLowerCase() === "l" ? "right" :
    key.toLowerCase() === "k" ? "up" :
    key.toLowerCase() === "j" ? "down" :
    null;
  return direction ? { kind: "scroll", direction } : null;
}

/** Ctrl/Cmd+O and Ctrl/Cmd+W, in every reader and with the palette open. */
export function resolveDocumentKey(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): "open_document" | "close_document" | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return null;
  const key = event.key.toLowerCase();
  return key === "o" ? "open_document" : key === "w" ? "close_document" : null;
}

/**
 * Chrome size keys: Ctrl+Alt+= one step up, Ctrl+Alt+- one step down,
 * Ctrl+Alt+0 back to 11 px (numpad +, - and 0 too). Read from `code`, Shift
 * ignored. Ctrl++ (Shift+= on US layouts), Ctrl+= and Ctrl+- stay book zoom.
 */
export function resolveChromeSizeKey(
  event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey">,
): 1 | -1 | 0 | null {
  // Ctrl+Alt with =, - or 0 (Shift ignored): Ctrl++ and Ctrl+- stay book zoom.
  if (!event.ctrlKey || !event.altKey || event.metaKey) return null;
  if (event.code === "Equal" || event.code === "NumpadAdd") return 1;
  if (event.code === "Minus" || event.code === "NumpadSubtract") return -1;
  if (event.code === "Digit0" || event.code === "Numpad0") return 0;
  return null;
}

export function resolvePdfControlCommand(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): ReaderCommandId | null {
  if (!event.ctrlKey || event.metaKey || event.altKey) return null;
  const key = !event.key || event.key === "Unidentified" ? event.code : event.key;
  // Prefer the character; numpad codes also cover legacy Add/Subtract key names.
  if (key === "+" || key === "=" || key === "Add" || key === "Equal" || event.code === "NumpadAdd") {
    return "zoom_in";
  }
  if (event.shiftKey) return null;
  if (key === "-" || key === "Subtract" || key === "Minus" || event.code === "NumpadSubtract") {
    return "zoom_out";
  }
  switch (key) {
    case "PageDown": return "next_page";
    case "PageUp": return "previous_page";
    case "Home": return "goto_beginning";
    case "End": return "goto_end";
    default: return null;
  }
}

/**
 * Backspace / Shift+Backspace: back and forward through the places a reader
 * jumped from. Ctrl, Alt or Meta leave the key alone. The router never asks
 * while a text field or a footer input has focus or the palette is open, so
 * Backspace still deletes there (and goes back a list in the palette). Alt
 * stays free for the tab list.
 */
export function resolveHistoryKey(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): "history_back" | "history_forward" | null {
  if (event.altKey || event.ctrlKey || event.metaKey || event.key !== "Backspace") return null;
  return event.shiftKey ? "history_forward" : "history_back";
}

/**
 * The direct reader keys (docs/reader-controls.md): plain letters and
 * brackets, Shift letters, and in EPUB the text-size and edge keys. Letter
 * case comes from `shiftKey`, not from the character: Caps Lock alone keeps
 * the unshifted meaning, and Shift works with Caps Lock on.
 */
export function resolveDirectReaderKey(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  kind: ReaderKind,
): ReaderCommandId | null {
  if (event.altKey || event.metaKey) return null;
  if (event.ctrlKey) {
    // EPUB Ctrl+= / Ctrl+- (and Ctrl++) step the text size; PDF keeps them as zoom.
    if (kind !== "epub") return null;
    const zoom = resolvePdfControlCommand(event);
    return zoom === "zoom_in" ? "epub_text_larger" : zoom === "zoom_out" ? "epub_text_smaller" : null;
  }
  // The digit itself, so layouts that need Shift for it work too.
  if (/^[1-5]$/.test(event.key)) return `highlight_${HIGHLIGHT_COLORS[Number(event.key) - 1]!}`;
  const key = event.key.toLowerCase();
  if (kind === "epub" && (event.key === "+" || event.code === "NumpadAdd")) return "epub_text_larger";
  if (kind === "epub" && (event.key === "-" || event.code === "NumpadSubtract")) return "epub_text_smaller";
  if (event.shiftKey) {
    if (key === "h") return "highlight_selection";
    if (key === "m") return "show_bookmarks";
    if (key === "g") return "goto_end";
    if (key === "o") return "open_in_new_tab";
    if (kind === "epub" && key === "n") return "previous_item";
    return null;
  }
  if (key === "o") return "open_document";
  if (key === "a") return "show_highlights";
  if (key === "b") return "show_tabs";
  if (key === "t") return "go_to_contents";
  if (key === "c") return "toggle_continuous_scrolling";
  if (key === "d") return "look_up_word";
  if (key === "f") return "show_links";
  if (event.key === "]") return "next_chapter";
  if (event.key === "[") return "previous_chapter";
  if (kind === "epub") {
    if (key === "r") return "toggle_recolor";
    if (key === "g") return "goto_percent";
    if (key === "n") return "next_item";
    if (event.key === "Home") return "goto_beginning";
    if (event.key === "End") return "goto_end";
  }
  return null;
}

export type TabKeyCommand =
  | { kind: "new_tab" }
  | { kind: "reopen_closed_tab" }
  /** Ctrl+Tab (+1) and Ctrl+Shift+Tab (-1): a step in the recent-order switcher. */
  | { kind: "relative"; direction: 1 | -1 }
  | { kind: "number"; digit: number }
  /** Ctrl+Shift+PageDown (+1) and Ctrl+Shift+PageUp (-1): move the active tab in tab order. */
  | { kind: "move"; direction: 1 | -1 };

/**
 * What a reader hosted in the main window forwards to the shell, which runs
 * it as its own (docs/DESIGN.md, Document tabs). Mirrors `TabEvent` in
 * `src-tauri/src/epub_session.rs`: the tab keys, `switcher` (b, @, Tabs),
 * `cancel` (Escape during Ctrl+Tab), the Ctrl release, Alt held and released,
 * the pointer over the footer, the busy and read state for the awake rules,
 * `ready` for the swap that shows it, and `location` for the shell's footer.
 */
export type ForwardedTabEvent =
  | TabKeyCommand
  | { kind: "switcher" }
  | { kind: "cancel" }
  | { kind: "ctrl_up" }
  | { kind: "alt_down" }
  | { kind: "alt_up" }
  | { kind: "footer_hover"; inside: boolean }
  | { kind: "busy"; busy: boolean }
  | { kind: "read" }
  // Ctrl+W: the shell closes the tab at once and retires this reader out of sight.
  | { kind: "close" }
  // Ready to be swapped in, for the showing told with this token (Rust takes it).
  | { kind: "ready"; shown: number }
  // Pressed here after a tab key, before the keyboard moved: for the tab chosen (keyHandover.ts).
  | ({ kind: "key" } & QueuedKey)
  // Where the book is, for the shell's footer over it (Rust checks the percent); `own_footer`: the
  // reader shows its own instead, `input`: with an open input or the palette.
  | { kind: "location"; progress: number | null; own_footer: boolean; input: boolean }
  // The palette opened: the footers stop showing the word Commands.
  | { kind: "commands_seen" }
  // The book's title, and its cover (base64 RGBA) or none, for the shell's tab name and tile.
  | { kind: "title"; title: string }
  | { kind: "cover"; width: number; height: number; pixels: string }
  | { kind: "no_cover" }
  // The book's hue from its cover (0 to 359) or none, for the shell's footer and palette.
  | { kind: "tint"; hue: number | null };

/**
 * Workspace tab keys: Ctrl+T, Ctrl+Shift+T, Ctrl+Tab, Ctrl+Shift+Tab,
 * Ctrl+Shift+PageUp/PageDown and Ctrl or Alt with 1..9. Ctrl+PageUp/PageDown
 * without Shift are page turns, not tab keys.
 * Digits are read from `code` too, so Shift layouts and Caps Lock do not matter.
 */
export function resolveTabKey(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
): TabKeyCommand | null {
  if (event.metaKey) return null;
  if (event.ctrlKey && !event.altKey) {
    if (event.key === "Tab" || event.code === "Tab") return { kind: "relative", direction: event.shiftKey ? -1 : 1 };
    if (event.shiftKey && (event.key === "PageDown" || event.code === "PageDown")) return { kind: "move", direction: 1 };
    if (event.shiftKey && (event.key === "PageUp" || event.code === "PageUp")) return { kind: "move", direction: -1 };
    if (event.key.toLowerCase() === "t" || event.code === "KeyT") {
      return event.shiftKey ? { kind: "reopen_closed_tab" } : { kind: "new_tab" };
    }
  }
  if (event.shiftKey || event.ctrlKey === event.altKey) return null;
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? (/^[1-9]$/.test(event.key) ? event.key : null);
  return digit ? { kind: "number", digit: Number(digit) } : null;
}

/** Key events already routed by one reader; see onKeyDown. */
const routedKeyEvents = new WeakSet<Event>();

/**
 * Which keys a page saw go down since it last got the keyboard. WebKit's
 * `event.repeat` cannot be trusted once the keyboard has moved between
 * webviews: a key pressed in one and released in another stays down in the
 * first, so its next press there arrives as a repeat (a lost Alt hold over an
 * EPUB tab, every second time). A press is a repeat only if this record saw the
 * key go down and WebKit says so too. Keyup forgets the key; blur and focus
 * forget them all.
 */
export function createKeyRepeatTracker() {
  const down = new Set<string>();
  return {
    /** Records a keydown of `code` and returns whether it is a repeat. */
    press(code: string, repeat: boolean): boolean {
      const repeated = repeat && down.has(code);
      down.add(code);
      return repeated;
    },
    release(code: string) { down.delete(code); },
    reset() { down.clear(); },
  };
}

const keyCode = (event: KeyboardEvent) => event.code || event.key;
// Each keydown's answer, computed once by the first listener of its window (trackKeyRepeats).
const keyRepeats = new WeakMap<Event, boolean>();
const trackedViews = new WeakSet<Window>();

/**
 * Installs the record for `view` once, ahead of any router listener there
 * (capture listeners run in the order they were added), so every check of one
 * keydown gets the same answer.
 */
export function trackKeyRepeats(view: Window | null | undefined): void {
  if (!view || trackedViews.has(view)) return;
  trackedViews.add(view);
  const tracker = createKeyRepeatTracker();
  view.addEventListener("keydown", event => { keyRepeats.set(event, tracker.press(keyCode(event), event.repeat)); }, true);
  view.addEventListener("keyup", event => tracker.release(keyCode(event)), true);
  view.addEventListener("blur", () => tracker.reset(), true);
  view.addEventListener("focus", () => tracker.reset(), true);
}
if (typeof window !== "undefined") trackKeyRepeats(window);

/** Whether this keydown is a held key repeating; use it for every repeat check, never `event.repeat`. */
export function isKeyRepeat(event: KeyboardEvent): boolean {
  return keyRepeats.get(event) ?? event.repeat;
}

type RepeatNavigationAction =
  | { kind: "command"; command: ReaderCommandId }
  | { kind: "pdf-key"; key: string; shiftKey: boolean }
  | { kind: "pdf-action"; action: PdfNavigationAction };

export function performPdfNavigation(action: PdfNavigationAction, actions: ReaderKeyboardActions): void {
  switch (action.kind) {
    case "pan":
      actions.panPdf?.(action.direction);
      break;
    case "page-pan":
      if (!actions.panPdfPage?.(action.direction)) {
        if (actions.navigatePageWithBoundary) {
          actions.navigatePageWithBoundary(action.direction);
        } else {
          actions.runCommand(action.direction > 0 ? "next_page" : "previous_page");
        }
      }
      break;
    case "navigate":
      if (actions.navigatePageWithBoundary) {
        actions.navigatePageWithBoundary(action.direction);
      } else {
        actions.runCommand(action.direction > 0 ? "next_page" : "previous_page");
      }
      break;
    case "page-edge":
      actions.scrollPdfToPageEdge?.(action.edge);
      break;
    case "document-edge":
      actions.runCommand(action.edge === "top" ? "goto_beginning" : "goto_end");
      break;
  }
}

function performPdfKey(key: string, shiftKey: boolean, actions: ReaderKeyboardActions): boolean {
  const zoomState = actions.getPdfZoomOverflow?.() ?? (actions.isPdfZoomedIn?.() ?? false);
  const action = resolvePdfNavigationAction(key, shiftKey, zoomState);
  if (!action) return false;
  performPdfNavigation(action, actions);
  return true;
}


function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as Element & { isContentEditable?: boolean };
  return Boolean(element.isContentEditable || element.closest?.(
    "input, textarea, select, button, [role='button'], [role='textbox'], [role='combobox'], [contenteditable='true']",
  ));
}

export function useReaderKeyboard(state: ReaderKeyboardState, actions: ReaderKeyboardActions): (target: Document) => () => void {
  const latestRef = useRef({ state, actions });
  const keyDownHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const keyUpHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});
  latestRef.current = { state, actions };

  const registerKeyboardTarget = useCallback((target: Document) => {
    const eventTarget = target.defaultView;
    if (!eventTarget) return () => {};
    trackKeyRepeats(eventTarget);
    const releaseModifiers = claimModifiers(eventTarget);
    const onKeyDown = (event: KeyboardEvent) => keyDownHandlerRef.current(event);
    const onKeyUp = (event: KeyboardEvent) => keyUpHandlerRef.current(event);
    eventTarget.addEventListener("keydown", onKeyDown, true);
    eventTarget.addEventListener("keyup", onKeyUp, true);
    return () => {
      releaseModifiers();
      eventTarget.removeEventListener("keydown", onKeyDown, true);
      eventTarget.removeEventListener("keyup", onKeyUp, true);
    };
  }, []);

  const heldNavigationKeysRef = useRef(new Map<string, RepeatNavigationAction>());
  // A forwarded Ctrl+Tab is held: its Ctrl release (or Escape) is forwarded too.
  const forwardedSwitchRef = useRef(false);
  // Ctrl went down in this page. Released here without that, it was held through a tab change, maybe for a Ctrl+Tab that the page before forwarded.
  const ctrlHereRef = useRef(false);
  // A held Enter that a text panel took: its repeats must not open a link with focus.
  const panelEnterRef = useRef(false);
  const pendingNavigationRef = useRef<{ code: string; action: RepeatNavigationAction } | null>(null);
  const repeatFrameRef = useRef<number | null>(null);
  const cancelNavigationRef = useRef<() => void>(() => {});

  useEffect(() => {
    const cancelPendingFrame = () => {
      if (repeatFrameRef.current !== null) {
        cancelAnimationFrame(repeatFrameRef.current);
        repeatFrameRef.current = null;
      }
      pendingNavigationRef.current = null;
    };
    const cancelNavigation = () => {
      cancelPendingFrame();
      heldNavigationKeysRef.current.clear();
    };
    cancelNavigationRef.current = cancelNavigation;
    const queueNavigationRepeat = (code: string, action: RepeatNavigationAction) => {
      pendingNavigationRef.current = { code, action };
      if (repeatFrameRef.current !== null) return;
      repeatFrameRef.current = requestAnimationFrame(() => {
        repeatFrameRef.current = null;
        const pending = pendingNavigationRef.current;
        pendingNavigationRef.current = null;
        if (!pending || heldNavigationKeysRef.current.get(pending.code) !== pending.action) return;

        const current = latestRef.current;
        if (current.state.overlay || isInteractiveTarget(document.activeElement)) {
          cancelNavigation();
          return;
        }
        if (pending.action.kind === "command") {
          if (pending.action.command === "zoom_in" || pending.action.command === "zoom_out") {
            // Native keyup can overtake React's deferred external-event commit.
            // Finish this one keyboard step before processing another input event.
            const command = pending.action.command;
            flushSync(() => current.actions.runCommand(command));
          } else current.actions.runCommand(pending.action.command, true);
        }
        else if (pending.action.kind === "pdf-action") performPdfNavigation(pending.action.action, current.actions);
        else performPdfKey(pending.action.key, pending.action.shiftKey, current.actions);
      });
    };

    /** What key `code`, still down, does; a played key is a press of its own, whatever is held. */
    const heldPress = (code: string) => isPlayingKey() ? undefined : heldNavigationKeysRef.current.get(code);

    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return;
      const current = latestRef.current;
      if (event.key === "Control") ctrlHereRef.current = true;
      if (current.state.active === false) return;
      if (!routedKeyEvents.has(event) && current.actions.handoverKey && !resolveTabKey(event)
        && !(forwardedSwitchRef.current && event.key === "Escape") && current.actions.handoverKey(event)) {
        routedKeyEvents.add(event);
        event.preventDefault();
        cancelNavigation();
        return;
      }
      // Before the tab keys too: those take the letters away.
      if (!routedKeyEvents.has(event) && current.actions.hintKey?.(event)) {
        routedKeyEvents.add(event);
        event.preventDefault();
        cancelNavigation();
        return;
      }
      if (current.state.shellTabKeys && resolveTabKey(event)) return;
      // Each reader listens on the window. With native input the browser runs
      // React between listeners, so a key that changes the active reader (a
      // close, an open) would reach the newly active one too: route it once.
      if (routedKeyEvents.has(event)) return;
      routedKeyEvents.add(event);
      const forwardTab = current.actions.forwardTab;
      if (forwardTab) {
        const tabKey = resolveTabKey(event);
        if (tabKey) {
          event.preventDefault();
          cancelNavigation();
          if (tabKey.kind === "relative") forwardedSwitchRef.current = true;
          // Held Tab keeps stepping the switcher; other tab keys act once per press.
          if (!isKeyRepeat(event) || tabKey.kind === "relative") forwardTab(tabKey);
          return;
        }
        if (forwardedSwitchRef.current && event.key === "Escape") {
          event.preventDefault();
          forwardedSwitchRef.current = false;
          forwardTab({ kind: "cancel" });
          return;
        }
        // Alt alone shows the tab list at once, as over a PDF.
        if (event.key === "Alt" && !event.ctrlKey && !event.metaKey && !isKeyRepeat(event)) forwardTab({ kind: "alt_down" });
      }
      const { readerKind, overlay, searchReady, matchCount, jumpInput, pageCount } = current.state;
      const { closeOverlay, moveMatch, runSearch, goToPage, runCommand, scrollContinuous, setOverlay } = current.actions;
      const typing = isInteractiveTarget(event.target);
      if (typing || overlay) cancelNavigation();

      const modifier = event.ctrlKey || event.metaKey;
      const unmodified = !modifier && !event.altKey;

      // Chrome size works everywhere, the palette and footer inputs included.
      const chromeStep = resolveChromeSizeKey(event);
      if (chromeStep !== null) {
        event.preventDefault();
        if (!isKeyRepeat(event)) changeChromeSize(chromeStep);
        return;
      }
      // The palette owns every other key while it is open (ReaderCommandPalette),
      // but Ctrl+O and Ctrl+W still open and close: the palette goes first.
      if (overlay === "commands") {
        const command = resolveDocumentKey(event);
        if (command) {
          event.preventDefault();
          if (isKeyRepeat(event)) return;
          closeOverlay();
          runCommand(command);
          return;
        }
        current.actions.paletteKey?.(event);
        return;
      }
      if (event.key === "Escape" && overlay) {
        event.preventDefault();
        closeOverlay();
        return;
      }
      if (overlay === "search") {
        if (event.key === "Enter") {
          event.preventDefault();
          if (searchReady && matchCount) moveMatch(event.shiftKey ? -1 : 1);
          else runSearch();
        }
        return;
      }
      if (overlay === "jump") {
        // g in the empty editor (g g) goes to the beginning.
        if (unmodified && !event.shiftKey && event.key.toLowerCase() === "g" && jumpInput === "") {
          event.preventDefault();
          closeOverlay();
          runCommand("goto_beginning");
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          const page = Number.parseInt(jumpInput, 10);
          const percent = readerKind === "epub";
          if ((percent ? /^\s*\d+\s*%?\s*$/ : /^\d+$/).test(jumpInput) && page >= (percent ? 0 : 1) && page <= (percent ? 100 : pageCount)) {
            goToPage(page);
            closeOverlay();
          } else {
            current.actions.reportInvalidPage?.(percent ? "Enter a percent, 0–100."
              : pageCount ? `Enter a page, 1–${pageCount}.` : "No PDF is open.");
          }
        }
        return;
      }
      if (overlay === "recolor-color") {
        return;
      }
      // Only that: an error behind the panel stays, and a link with focus is not opened too.
      if (!overlay && unmodified && !event.shiftKey && event.key === "Escape" && current.actions.closePanel?.()) {
        event.preventDefault();
        return;
      }
      if (typing || overlay) return;
      // With Ctrl or Alt held it belongs to the tab lists; an error goes before the marks.
      if (event.key === "Escape" && unmodified && !event.defaultPrevented && !escapeDismisses()) {
        if (!isKeyRepeat(event) && current.actions.clearSearch?.()) event.preventDefault();
        return;
      }
      if (event.key === "Enter" && unmodified && !event.shiftKey) {
        if (!isKeyRepeat(event)) panelEnterRef.current = current.actions.enterPanel?.() ?? false;
        if (panelEnterRef.current) { event.preventDefault(); return; }
      }
      if (unmodified && !isKeyRepeat(event) && event.key.toLowerCase() === "f" && current.actions.stepPanel?.(event.shiftKey ? -1 : 1)) {
        event.preventDefault();
        return;
      }
      const historyCommand = resolveHistoryKey(event);
      if (historyCommand) {
        event.preventDefault();
        if (!isKeyRepeat(event)) runCommand(historyCommand);
        return;
      }
      const sharedKey = event.key.toLowerCase();
      const documentCommand = resolveDocumentKey(event);
      if (documentCommand) {
        event.preventDefault();
        runCommand(documentCommand);
        return;
      }
      if (unmodified && !event.shiftKey && sharedKey === "i") {
        event.preventDefault();
        runCommand("toggle_night_mode");
        return;
      }
      const direct = resolveDirectReaderKey(event, readerKind);
      if (direct) {
        event.preventDefault();
        if (!isKeyRepeat(event)) runCommand(direct);
        return;
      }
      if (readerKind === "epub") {
        if ((modifier && !event.altKey && sharedKey === "f") || (unmodified && event.key === "/")) {
          event.preventDefault();
          runCommand("search");
          return;
        }
        if (!typing && unmodified && (event.key === ":" || (event.code === "Semicolon" && event.shiftKey))) {
          event.preventDefault();
          setOverlay("commands");
          return;
        }
        if (typing || !unmodified) return;

        const pressed = readingKey(event), key = pressed.toLowerCase();
        if (key === "m" && !event.shiftKey) { event.preventDefault(); runCommand("mark_location"); return; }
        const layoutMode = current.state.epubLayoutMode ?? "paged";
        if (layoutMode === "continuous") {
          const direction =
            pressed === "PageDown" || pressed === "ArrowDown" || key === "j"
              ? 1
              : pressed === "PageUp" || pressed === "ArrowUp" || key === "k"
                ? -1
                : 0;
          if (!direction) return;
          event.preventDefault();
          const amount = pressed === "PageDown" || pressed === "PageUp" ? "page" : "line";
          scrollContinuous?.(direction, amount, isKeyRepeat(event));
          return;
        }
        const navigationCommand = resolvePagedEpubKey(event);
        if (!navigationCommand) return;
        event.preventDefault();
        const code = event.code || event.key;
        const repeatAction: RepeatNavigationAction = { kind: "command", command: navigationCommand };
        const heldAction = heldPress(code);
        if (isKeyRepeat(event) && !heldAction) return;
        if (heldAction) {
          queueNavigationRepeat(code, heldAction);
        } else {
          heldNavigationKeysRef.current.set(code, repeatAction);
          runCommand(navigationCommand);
        }
        return;
      }
      if (typing || overlay) return;
      const key = event.key.toLowerCase();
      if (unmodified && key === "m" && !event.shiftKey) { event.preventDefault(); runCommand("mark_location"); return; }
      if (modifier && !event.altKey && !event.shiftKey) {
        if (key === "f") {
          event.preventDefault();
          runCommand("search");
          return;
        }
      }
      const controlCommand = resolvePdfControlCommand(event);
      const controlNavigation = controlCommand === "next_page" || controlCommand === "previous_page" ||
        controlCommand === "goto_beginning" || controlCommand === "goto_end";
      const controlAction: PdfNavigationAction | null =
        controlCommand === "next_page" ? { kind: "navigate", direction: 1 } :
        controlCommand === "previous_page" ? { kind: "navigate", direction: -1 } :
        controlCommand === "goto_beginning" ? { kind: "document-edge", edge: "top" } :
        controlCommand === "goto_end" ? { kind: "document-edge", edge: "bottom" } : null;
      if (current.state.continuousScrolling && (unmodified || controlNavigation)) {
        const action = controlAction ?? resolveContinuousPdfNavigationAction(readingKey(event), event.shiftKey);
        if (action?.kind === "native") return;
        if (action?.kind === "page") {
          event.preventDefault();
          current.actions.scrollPdfPage?.(action.direction, isKeyRepeat(event));
          return;
        }
        if (action?.kind === "scroll") {
          event.preventDefault();
          current.actions.scrollPdfContinuous?.(action.direction);
          return;
        }
        if (action?.kind === "navigate") {
          event.preventDefault();
          const command: ReaderCommandId = action.direction > 0 ? "next_page" : "previous_page";
          const code = event.code || event.key;
          const repeatAction: RepeatNavigationAction = { kind: "command", command };
          const heldAction = heldPress(code);
          if (isKeyRepeat(event) && !heldAction) return;
          if (heldAction) {
            queueNavigationRepeat(code, heldAction);
          } else {
            heldNavigationKeysRef.current.set(code, repeatAction);
            runCommand(command);
          }
          return;
        }
      }

      const zoomState = current.actions.getPdfZoomOverflow?.() ?? (current.actions.isPdfZoomedIn?.() ?? false);
      const pdfNavigationAction = controlAction ?? resolvePdfNavigationAction(readingKey(event), event.shiftKey, zoomState);
      if ((unmodified || controlNavigation) && pdfNavigationAction) {
        event.preventDefault();
        const code = event.code || event.key;
        const repeatAction: RepeatNavigationAction = controlAction
          ? { kind: "pdf-action", action: controlAction }
          : { kind: "pdf-key", key: readingKey(event), shiftKey: event.shiftKey };
        const heldAction = heldPress(code);
        if (isKeyRepeat(event) && !heldAction) return;
        if (heldAction) {
          queueNavigationRepeat(code, heldAction);
        } else {
          heldNavigationKeysRef.current.set(code, repeatAction);
          performPdfNavigation(pdfNavigationAction, current.actions);
        }
        return;
      }

      const zoomInKey = controlCommand === "zoom_in" || (!modifier && !event.altKey && event.key === "+");
      const zoomOutKey = controlCommand === "zoom_out" ||
        (unmodified && (event.key === "-" || (!event.shiftKey && event.code === "Minus")));
      if (zoomInKey || zoomOutKey) {
        event.preventDefault();
        const command: ReaderCommandId = zoomInKey ? "zoom_in" : "zoom_out";
        const code = event.code || event.key;
        const repeatAction: RepeatNavigationAction = { kind: "command", command };
        const heldAction = heldPress(code);
        if (isKeyRepeat(event) && !heldAction) return;
        if (heldAction) {
          queueNavigationRepeat(code, heldAction);
        } else {
          heldNavigationKeysRef.current.set(code, repeatAction);
          flushSync(() => runCommand(command));
        }
      } else if (unmodified && !event.shiftKey && key === "w") {
        event.preventDefault();
        runCommand("fit_to_page");
      } else if (unmodified && !event.shiftKey && key === "r") {
        event.preventDefault();
        runCommand("toggle_recolor");
      } else if (unmodified && !event.shiftKey && event.key === "=") {
        event.preventDefault();
        runCommand("fit_to_page_width");
      } else if (unmodified && key === "g" && !event.shiftKey) {
        event.preventDefault();
        runCommand("goto_page_with_page_number");
      } else if (unmodified && event.key === "/") {
        event.preventDefault();
        runCommand("search");
      } else if (unmodified && event.shiftKey && key === "f") {
        event.preventDefault();
        runCommand("fit_to_spread");
      } else if (unmodified && key === "n") {
        event.preventDefault();
        runCommand(event.shiftKey ? "previous_item" : "next_item");
      } else if (unmodified && (event.key === ":" || (event.code === "Semicolon" && event.shiftKey))) {
        event.preventDefault();
        setOverlay("commands");
      }
    }

    function onKeyUp(event: KeyboardEvent) {
      const forwardTab = latestRef.current.actions.forwardTab;
      if (forwardTab) {
        if (event.key === "Alt") forwardTab({ kind: "alt_up" });
        const heldHere = ctrlHereRef.current;
        if (event.key === "Control") ctrlHereRef.current = false;
        if (forwardedSwitchRef.current && (event.key === "Control" || !event.ctrlKey) || event.key === "Control" && !heldHere) {
          forwardedSwitchRef.current = false;
          forwardTab({ kind: "ctrl_up" });
        }
      }
      const code = event.code || event.key;
      heldNavigationKeysRef.current.delete(code);
      if (pendingNavigationRef.current?.code === code) cancelPendingFrame();
    }

    keyDownHandlerRef.current = onKeyDown;
    keyUpHandlerRef.current = onKeyUp;
    const unregisterDocument = registerKeyboardTarget(document);
    const onFocusIn = (event: FocusEvent) => {
      if (latestRef.current.state.readerKind === "pdf" || isInteractiveTarget(event.target)) cancelNavigation();
    };
    const onFocusOut = () => {
      if (latestRef.current.state.readerKind === "pdf") cancelNavigation();
    };
    const onVisibilityChange = () => {
      if (document.hidden) cancelNavigation();
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("visibilitychange", onVisibilityChange);
    // Focus left (the shell came to the front for the Ctrl+Tab previews): the
    // shell sees the Ctrl release now, so this reader forwards none.
    const onBlur = () => { forwardedSwitchRef.current = false; ctrlHereRef.current = false; cancelNavigation(); };
    window.addEventListener("blur", onBlur);
    return () => {
      unregisterDocument();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      document.removeEventListener("focusout", onFocusOut);
      window.removeEventListener("blur", onBlur);
      cancelNavigation();
    };
  }, [registerKeyboardTarget]);
  useLayoutEffect(() => {
    if (state.readerKind === "pdf" && state.overlay !== null) cancelNavigationRef.current();
  }, [state.readerKind, state.overlay]);
  useLayoutEffect(() => { cancelNavigationRef.current(); }, [state.documentIdentity, state.active]);
  return registerKeyboardTarget;
}
