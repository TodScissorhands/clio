import { useHighlights } from "../reader/useHighlights";
import { mountEpubHighlights, useHighlightPaint } from "../reader/highlightRendering";
import { createHighlightSession } from "../reader/highlightSession";
import type { ReaderHighlightSession } from "../reader/highlightSession";
import { captureEpubSelection, resolveEpubAnchor } from "./selectionAnchors";
import { unavailable } from "../reader/highlightAnchors";
import { HIGHLIGHT_COLORS, HIGHLIGHT_HEX, highlightColor, highlightCommandColor } from "../reader/highlightColors";
import { epubHighlightList, filterHighlights, highlightLabel, openingFocus, safely } from "../reader/highlightList";
import { useBookmarks, bookmarkListKey } from "../reader/useBookmarks";
import { bookmarkRows } from "./bookmarks";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadEpubReadingPosition, saveEpubReadingPosition } from "../platform/readingPosition";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { View, Book, SearchIterator, TOCItem } from "foliate-js/view.js";
import { applyFoliatePreferences, foliatePreferenceRetention, prepareFoliateSession, restoreFoliateTypography } from "./foliateSession";
import type { FoliateSession } from "./foliateSession";
import { createFoliateStatusLabeler } from "./foliateStatus";
import { clampSearchActive, parseReaderSnapshot, parseReaderView } from "../reader/snapshot";
import type { ReaderSnapshot } from "../reader/snapshot";
import { SearchFrom, searchMessage, searchStatus, stepMatch } from "../reader/searchFrom";
import { MESSAGE_MS, failure, messageText, useFooterMessages, useSearchMessage } from "../reader/footerMessages";
import { percentPlace, ReaderFooter } from "../reader/ReaderFooter";
import { chromeVariables } from "../ambient/core/coverHue";
import { collapse, compare } from "foliate-js/epubcfi.js";
import { backgroundOf, syncNoteMark, syncSearchMarks } from "./searchMarks";
import type { EpubMatch, SearchMarks } from "./searchMarks";
import { textBefore } from "./textBefore";
import { announcement, epubSelection, paletteWord, sameSelection } from "../reader/dictionary";
import type { SelectedText, WordEntry } from "../reader/dictionary";
import { DictionaryEntry } from "../reader/DictionaryEntry";
import { lookUpEntry, usePaletteMeanings } from "../reader/wordLookup";
import { lookUpWord } from "../platform/dictionary";
import { isNoteMark, linkBoxes, markBox, noteMarksWithin, readNote } from "./footnotes";
import type { Note } from "./footnotes";
import { TextPanel } from "../reader/TextPanel";
import { createSelectionWatch, DefinitionKey, HighlightPanel, useSelectedWord } from "../reader/HighlightPanel";
import { useLinkHints } from "../reader/HintLetters";
import { visiblePart } from "../reader/linkHints";
import type { HintLink } from "../reader/linkHints";
import type { PanelRect } from "../reader/TextPanel";
import { startsWord } from "../reader/wordStart";
import { DEFAULT_EPUB_PREFERENCES, loadEpubPreferences, normalizeEpubPreferences, saveEpubPreferences } from "./preferences";
import type { EpubPreferences } from "./preferences";
import { persistSessionPreferences } from "./sessionPreferences";
import { DOCUMENT_THEMES } from "../reader/appearance";
import { applyEpubPreferenceCommand, commandTheme, epubPreferenceCommands, epubPreferenceMenuCommands, themeCommands } from "../reader/appearanceCommands";
import type { EpubPreferenceField } from "../reader/appearanceCommands";
import { getEpubCommandStates } from "../reader/commandState";
import { EPUB_READER_COMMANDS, useReaderKeyboard } from "../reader/interactions";
import { createKeyHandover, parseQueuedKeys } from "../reader/keyHandover";
import type { ForwardedTabEvent, ReaderCommand, ReaderCommandId, ReaderOverlay } from "../reader/interactions";
import { tabFullTitle, tabShortTitle, WHISPER_MS } from "../workspace/tabTitles";
import { thumbSize } from "../workspace/tabPicture";
import { bookTitle, coverHue, readCover } from "./bookCover";
import { HIGHLIGHT_LIST_KEYS, MARK_LIST_KEYS, ReaderCommandPalette, useChromeSize } from "../reader/ReaderCommandPalette";
import { endLivePreviews, PREVIEW_LIST_KEYS, previewList, useLivePreview } from "../reader/livePreview";
import { helpEntries, isFiltering, nextTimeHint, numberHint, paletteRoot, parsePaletteQuery, ROOT_KEYS, rootPlaceholder } from "../reader/paletteModel";
import type { RootEntry, RootId } from "../reader/paletteModel";
import { commandNames, firstKey, rankPalette, rankRoot, themeChoice } from "../reader/paletteEntries";
import type { PaletteEntry } from "../reader/paletteEntries";
import { adoptChromeSettings, applyChromeSize, CHROME_SIZES, currentChromeSize, currentHints, currentIdleSettings, DEFAULT_CHROME_SIZE, normalizeHints, normalizeIdleSettings, persistChromeSize, setChromeSessionSaver, subscribeChromeSize, type Appearance, type ChromeSize } from "../settings/globalSettings";
import { useNightMode } from "../settings/useNightMode";
import { useNavigationHistory } from "../reader/navigationHistory";
import { closeWithin, createReaderSession, guard, onAbort } from "../reader/session";
import type { ReaderSession } from "../reader/session";
import "../reader/Reader.css";
import "../App.css";
import "./FoliateReader.css";

/** After it was first shown, the reader waits this long (its page settled) before it reads its cover. */
const COVER_IDLE_MS = 400;
/** A jump that takes longer says so in the footer. */
const SLOW_JUMP_MS = 300;
/** Laying out a chapter over this many bytes takes that long, and nothing is drawn meanwhile: a jump into one says so first. */
const LONG_CHAPTER = 150_000;
/** A place a jump left: its first visible passage, and how far past it the page was, which holds in that layout only. */
type Place = { cfi: string; offset: number; layout: readonly unknown[] };
type EpubPaletteScreen = "root" | "contents" | "marks" | "highlights" | "theme" | "size" | "view" | "preferences" | "preference-field";
type Props = { sessionId?: string; canonicalPath?: string | null; prepared?: FoliateSession; onClose?: () => void; onOpenDocument?: () => void; nightMode?: boolean; onToggleNightMode?: () => void };
function sectionAtFraction(view: View, fraction: number): number {
  const starts = view.getSectionFractions();
  return view.book.sections.findIndex((section, i) => section.linear !== "no" && starts[i + 1]! > starts[i]! && fraction < starts[i + 1]!);
}
/**
 * The place in an EPUB at a fraction of the book, counted as the footer counts
 * it: sections by size, then text within the section. Foliate's own
 * goToFraction takes a share of the section's height, which pictures stretch.
 * Null when the section has no text before that point.
 */
async function textAtFraction(view: View, fraction: number): Promise<string | null> {
  const starts = view.getSectionFractions(), index = sectionAtFraction(view, fraction);
  if (index < 0) return null;
  const doc = await view.book.sections[index]!.createDocument();
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const total = nodes.reduce((sum, node) => sum + node.length, 0);
  let left = Math.floor(Math.max(0, (fraction - starts[index]!) / (starts[index + 1]! - starts[index]!)) * total);
  // Blank text has no place on the page: the end of the text before it stands for it.
  let place: { node: Text; offset: number } | null = null;
  for (const node of nodes) {
    if (node.data.trim()) place = { node, offset: Math.min(left, node.length) };
    if (left < node.length) break;
    left -= node.length;
  }
  if (!place) return null;
  const range = doc.createRange();
  range.setStart(place.node, place.offset);
  range.collapse(true);
  return view.getCFI(index, range);
}
/** What the reader's one text panel shows, and what it must not cover: a note and the link that asked for it, or a dictionary answer. */
type OpenPanel = { id: number; avoid: PanelRect | null } & (
  | { kind: "note"; link: Element; href: string; note: Note; /** Other marks on the page, for `f` and Shift+F. */ others: boolean }
  | { kind: "word"; entry: WordEntry; selection: SelectedText | null });
/** Where a link of a section goes, as Foliate works it out for a click. */
function linkTarget(view: View, index: number, link: Element): string {
  const raw = link.getAttribute("href") ?? "", section = view.book.sections[index];
  const href = section?.resolveHref?.(raw) ?? raw;
  // A web address is no place in the book, also when it ends in a #.
  if (view.book.isExternal?.(href)) return href;
  let found: unknown = null;
  try { found = view.book.resolveHref?.(href); } catch { /* A stray % in the address. */ }
  return found ? href : section?.resolveHref?.(raw.slice(raw.indexOf("#"))) ?? href;
}
/** Whether a click on a link would go anywhere: a target outside the reading order, or none, leads nowhere. */
function leadsOn(view: View, href: string): boolean {
  try { return (view.book.resolveHref?.(href)?.index ?? -1) >= 0; } catch { return false; }
}
/** The reading area in the window's pixels. */
const readingArea = (view: View) => (view.renderer.shadowRoot?.querySelector("#container") ?? view).getBoundingClientRect();
/** The loaded documents with a part in `area`, in reading order; the parts of a huge section have one index, and stand one after the other on screen. */
const contentsWithin = (view: View, area: DOMRect) => view.renderer.getContents()
  .map(({ doc, index }) => ({ doc, index, box: doc.defaultView?.frameElement?.getBoundingClientRect() }))
  .filter(({ box }) => box && box.left < area.right && box.right > area.left && box.top < area.bottom && box.bottom > area.top)
  .sort((a, b) => a.index - b.index || a.box!.top - b.box!.top || a.box!.left - b.box!.left);
/** The links in view, in reading order. */
function visibleLinks(view: View): { area: DOMRect; links: (HintLink & { link: Element })[] } {
  const area = readingArea(view);
  const links = contentsWithin(view, area).flatMap(({ doc, index }) => [...doc.querySelectorAll<HTMLElement>("a[href]")].flatMap(link => {
    const box = visiblePart(linkBoxes(link), area);
    if (!box || doc.defaultView!.getComputedStyle(link).visibility !== "visible" || !leadsOn(view, linkTarget(view, index, link))) return [];
    // The click it would get from a pointer: Foliate's own handler, then the `link` listener.
    return [{ box, link, follow: () => { if (link.isConnected && link.ownerDocument.defaultView?.frameElement?.isConnected) link.click(); } }];
  }));
  return { area, links };
}
type Going = { view: View; next: number | null; done: Promise<void> };
/** The longest a reader about to be shown waits for its percent, which the shell's footer shows with it. */
const PROGRESS_WAIT_MS = 200;
const OPENING = { source: "opening" as const, message: { text: "Opening publication…" } };

/** The query as searched for: no spaces around it, single ones inside, as in a PDF. */
const typedQuery = (value: string) => value.replace(/\s+/g, " ").trim();

export function FoliateReader({ sessionId, canonicalPath, prepared, onClose, onOpenDocument, nightMode, onToggleNightMode }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const jumpInputRef = useRef<HTMLInputElement>(null);
  const viewRef = useRef<View | null>(null);
  const highlightSessionRef = useRef<ReaderHighlightSession | null>(null);
  const [highlightOwner,setHighlightOwner]=useState<ReaderHighlightSession|null>(null);
  const highlights=useHighlights(highlightOwner);
  const [overlay, setOverlay] = useState<ReaderOverlay>(null);
  // Everything the footer says, one at a time in the title's place.
  const messages = useFooterMessages(overlay === "commands", OPENING);
  useLayoutEffect(() => messages.post("highlights", highlights.notice.text ? highlights.notice : null), [highlights.notice, messages.post]);
  useHighlightPaint(mountEpubHighlights, viewRef, highlights.records, highlightOwner);

  const highlightItems = useMemo(() => epubHighlightList(highlights.records, compare), [highlights.records]);
  const highlightPercents = useRef<{ view: View | null; known: Map<string, string>; running: boolean }>({ view: null, known: new Map(), running: false });
  const [, setPercentsKnown] = useState(0);

  const keyboardMovement = useRef<View | null>(null);
  /** Page presses made while a keyboard movement runs, forward less back; a jump drops them. */
  const queuedPages = useRef(0);
  const [book, setBook] = useState<Book | null>(null);
  const [mounted, setMounted] = useState<FoliateSession | null>(null);
  const [location, setLocation] = useState("");
  // Shown in the shell (browser path), Light/dark comes as a prop; in its own webview it is the stored choice (or the desktop's).
  const { nightMode: nativeNightMode, toggleNightMode: toggleNativeNightMode } = useNightMode();
  const effectiveNightMode = nightMode ?? nativeNightMode;
  const [progress, setProgress] = useState<number | null>(null);
  // A session reader (its own webview, roadmap item 10C) never touches
  // localStorage: its preferences come from the Rust store with its opening and
  // are saved through its session. Other readers keep this window's storage.
  const [preferences, setPreferences] = useState<EpubPreferences>(() => sessionId ? DEFAULT_EPUB_PREFERENCES : loadEpubPreferences());
  // The value last loaded, never written back: opening must not save.
  const loadedPreferences = useRef<EpubPreferences>(preferences);
  const [mode, setMode] = useState<"paged" | "continuous">("paged");
  // `r`: Original shown in place of the saved theme, for this window only (the saved theme is kept).
  const [originalShown, setOriginalShown] = useState(false);
  // The Go to editor (`g`): a percent.
  const [jumpInput, setJumpInput] = useState("");
  const [jumpError, setJumpError] = useState("");
  // The footer as the shell draws it: the title's colour, and whether the palette was ever opened.
  const [idleTheme, setIdleTheme] = useState(() => currentIdleSettings().theme);
  // The book's hue from its cover (null: none, undefined: not known yet), for this chrome and the shell's.
  const [hue, setHue] = useState<number | null | undefined>(undefined);
  const [commandsSeen, setCommandsSeen] = useState(() => currentHints().commandsSeen);
  // Hosted in the main window among the shell's tabs (from the opening): tab
  // keys, b and @ go to the shell, and the footer names the book like a tab.
  const [tab, setTab] = useState<{ name: string } | null>(null);
  const readSent = useRef(false);
  // The location last sent to the shell's footer, as JSON (null: send again).
  const locationSent = useRef<string | null>(null);
  const [shownCount, setShownCount] = useState(0);
  // Resolves once this book's percent was first worked out (or could not be).
  const progressKnown = useRef<Promise<void>>(Promise.resolve());
  const forwardTab = useCallback((event: ForwardedTabEvent) => {
    if (!sessionId) return;
    void invoke("forward_epub_tab_event", { sessionId, event }).catch((error: unknown) => console.warn("A tab event was not forwarded", error));
    // These may show another tab, or the tab switcher: the next keys are for it, unless the shell says they stay here.
    if (event.kind === "switcher" || event.kind === "number" || event.kind === "ctrl_up" || event.kind === "reopen_closed_tab" || event.kind === "close") handover.leaving();
  }, [sessionId]);
  const [handover] = useState(() => createKeyHandover(key => forwardTab({ kind: "key", ...key })));
  useEffect(() => {
    window.addEventListener("blur", handover.left);
    return () => window.removeEventListener("blur", handover.left);
  }, [handover]);
  /** Scrolling, clicking or a command: this tab was read (the shell's awake rules), once per showing. */
  const noteRead = useCallback(() => {
    if (!tab || readSent.current) return;
    readSent.current = true;
    forwardTab({ kind: "read" });
  }, [tab, forwardTab]);
  // The shell's lifecycle messages beyond commit and retire: about to be shown
  // ("shown:<token>"), and whisper the title (once on screen).
  const lifecycleMessageRef = useRef<(message: string) => void>(() => {});
  lifecycleMessageRef.current = message => {
    const shown = /^shown:(\d+)$/.exec(message);
    if (shown) {
      readSent.current = false;
      handover.arriving();
      // Ready for the swap (main_view.rs): committed, then two frames drawn
      // after being told, so its page is current when it comes to the front.
      const token = Number(shown[1]);
      // Its percent is known by then too, so the footer changes once with it.
      void (untilCommittedRef.current?.() ?? Promise.resolve())
        .then(() => Promise.race([progressKnown.current, new Promise<void>(resolve => setTimeout(resolve, PROGRESS_WAIT_MS))]))
        .then(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
        .then(() => forwardTab({ kind: "ready", shown: token }), () => undefined);
    }
    if (shown) {
      // No panel from before may show, not for one frame.
      dropPanel(); hints.drop();
      locationSent.current = null; setShownCount(count => count + 1); // Sent again: the shell may not have known this reader.
      messages.endShort(); quietSearch();
      // Without a colour of its own the chrome has the idle metal, which may have changed while this tab was away.
      if (hue === null && shownCount > 0) {
        void invoke<{ idle?: unknown } | null>("load_epub_session_position", { sessionId })
          .then(stored => { if (stored?.idle != null) setIdleTheme(normalizeIdleSettings(stored.idle).theme); }, () => undefined);
      }
    }
    if (message === "whisper" && shownTitle) messages.post("whisper", tabFullTitle(shownTitle), WHISPER_MS);
    // This reader has the keyboard; with the keys pressed for it before that.
    if (message.startsWith("keys:")) handover.settled(parseQueuedKeys(message.slice(5)));
  };
  // The palette's list: the root, or a sub-list opened from it (parents kept for Back).
  const [menu, setMenu] = useState<EpubPaletteScreen>("root");
  const menuParents = useRef<{ screen: EpubPaletteScreen; field: EpubPreferenceField; query: string }[]>([]);
  const [preferenceField, setPreferenceField] = useState<EpubPreferenceField>("fontScale");
  const [query, setQuery] = useState("");
  // A place that could not be opened is the open list's to say.
  useLayoutEffect(() => messages.clear("mark"), [overlay, menu, messages.clear]);
  const chromeSize = useChromeSize();
  // A reader webview has no shell to set the chrome tokens: it sets its own.
  // Its changes (size, Light/dark) are saved through its own session, and it
  // re-reads the stored section when shown again, so a change made elsewhere
  // appears here too.
  useEffect(() => {
    if (!sessionId) return;
    applyChromeSize(currentChromeSize());
    const unsubscribe = subscribeChromeSize(applyChromeSize);
    setChromeSessionSaver((patch: { size?: ChromeSize; appearance?: Appearance }) => invoke("save_epub_session_chrome", { sessionId, ...patch }));
    const reread = () => {
      if (document.visibilityState !== "visible") return;
      void invoke<{ size?: unknown; appearance?: unknown }>("load_epub_session_chrome", { sessionId })
        .then(chrome => { if (chrome != null) adoptChromeSettings(chrome); })
        .catch((error: unknown) => console.warn("The chrome settings were not re-read", error));
    };
    window.addEventListener("focus", reread);
    document.addEventListener("visibilitychange", reread);
    return () => {
      unsubscribe(); setChromeSessionSaver(null);
      window.removeEventListener("focus", reread);
      document.removeEventListener("visibilitychange", reread);
    };
  }, [sessionId]);
  const statusLabelRef = useRef<(cfi: string) => string>(() => "EPUB");
  const bookmarks = useBookmarks({
    identity: sessionId ?? prepared ?? canonicalPath,
    onMessage: (text, _previous, lasting, failed) => messages.post("bookmarks", failed ? failure(text) : text, lasting ? null : MESSAGE_MS),
    transact: async (action, ids) => {
      if (!sessionId) return null;
      // A bookmark made before the shell commits the session waits for it.
      await untilCommittedRef.current();
      const view = viewRef.current;
      const cfi = action === "add" ? view?.lastLocation?.cfi : undefined;
      if (action === "add" && !cfi) return null;
      const result = await invoke<{records: unknown[]; changed: boolean; warning?: string | null}>("epub_bookmarks", { sessionId, action, cfi: cfi ?? null, label: cfi ? statusLabelRef.current(cfi) : null, ids });
      return view === viewRef.current ? result : null;
    },
  });
  const { records: bookmarkRecords, setSelected: setSelectedMarks, action: bookmarkAction } = bookmarks;
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  // What the search found so far, the match shown (-1: none) and whether its number is its true one (searchFrom.ts).
  const [found, setFound] = useState<{ matches: EpubMatch[]; active: number; numbered: boolean }>({ matches: [], active: -1, numbered: false });
  const foundRef = useRef(found);
  const showFound = (matches: EpubMatch[], active: number, numbered: boolean) => {
    foundRef.current = { matches, active, numbered };
    setFound(foundRef.current);
  };
  const { matches, active: activeMatch, numbered } = found;
  // The query of the last search run (results belong to it).
  const [searchedQuery, setSearchedQuery] = useState("");
  const searchedRef = useRef("");
  const setSearched = (query: string) => { searchedRef.current = query; setSearchedQuery(query); };
  const searchState = { searched: !!searchedQuery, searching, numbered, active: activeMatch, total: matches.length };
  const { ask: askSearch, quiet: quietSearch, forget: forgetSearch, pending: searchAsked } = useSearchMessage(messages, searchMessage(searchState, searchQuery), activeMatch, overlay === null);
  const searchRunning = useRef(false);
  // A step past the matches found so far, taken once the next one is known.
  const pendingStep = useRef(0);
  // A search Escape stopped, and the match it was at: a step searches again from there.
  const stoppedSearch = useRef<{ match: EpubMatch | null } | null>(null);
  const sessionRef = useRef<ReaderSession | null>(null);
  // Resolves once the shell commits this reader's native session (R3); rejects
  // when the reader session ends first.
  const untilCommittedRef = useRef<() => Promise<void>>(() => Promise.resolve());
  // Marks show while search is open, and after a step to another match (n) until Escape or search is opened and closed again.
  const [stepped, setStepped] = useState(false);
  const searchIterator = useRef<SearchIterator | null>(null);
  const permitSave = useRef(false);
  const writeQueue = useRef(Promise.resolve());
  const registerRef = useRef<(doc: Document) => () => void>(() => () => {});
  /** Draws what is in `marks` below over the chapters now loaded. */
  const syncMarksRef = useRef(() => {});
  // The flow this book opened with or last saved: only a change is saved.
  const savedFlow = useRef<"paged" | "continuous" | null>(null);
  const restoreHostFocus = useRef(false);
  const scrollStart = useRef<string | null>(null);
  const queuePosition = (view: View) => {
    const cfi = view.lastLocation?.cfi;
    if ((!sessionId && !canonicalPath) || !cfi || !permitSave.current || viewRef.current !== view) return;
    // Navigation re-enables saving; a closing session (retirement drain) still starts no new save.
    const state = sessionRef.current?.state;
    if (state === "closing" || state === "closed") return;
    writeQueue.current = writeQueue.current.catch(() => {}).then(() => {
      if (viewRef.current !== view) return;
      return sessionId ? invoke<void>("save_epub_session_position", { sessionId, cfi })
        : saveEpubReadingPosition(canonicalPath!, { cfi, cfiModel: "foliate-html-v1" });
    }).then(() => {
      // Saved: whatever was wrong with the position before is solved.
      if (viewRef.current === view) messages.clear("position");
    }, error => {
      if (viewRef.current === view) messages.post("position", failure(`Position not saved: ${error}`), null);
    });
  };
  /** The go to a percent under way: the one to run next, and when it has landed. */
  const going = useRef<Going | null>(null);
  /** The jump under way, a go to a percent included: when it has landed. */
  const jumping = useRef<Promise<unknown> | null>(null);
  /** Runs a jump. A slow one shows `words` in the footer until it has landed; `index`: the section it goes to. */
  const jump = async <T,>(view: View, index: number | undefined, words: string | null, run: () => Promise<T>): Promise<T> => {
    const long = index !== undefined && (view.book.sections[index]?.size ?? 0) > LONG_CHAPTER && !document.hidden
      && !view.renderer.getContents().some(({ doc, index: shown }) => shown === index && !doc.querySelector("[data-foliate-chunk]"));
    const say = () => { if (words) messages.post("jump", words, null); };
    const timer = long ? undefined : setTimeout(say, SLOW_JUMP_MS);
    if (long) say();
    const running = long && words ? new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve))).then(run) : run();
    const done = jumping.current = running.catch(() => {});
    try { return await running; } finally {
      clearTimeout(timer);
      queuedPages.current = 0;
      if (jumping.current === done) {
        jumping.current = null;
        // The page it lands on is drawn two frames later.
        setTimeout(() => { if (!jumping.current) messages.clear("jump"); }, 50);
      }
    }
  };
  /** Waits for the jumps under way, and for what each does once it has landed (its Back step). */
  const jumpsLanded = async () => {
    while (jumping.current) {
      await jumping.current;
      await new Promise(resolve => setTimeout(resolve));
    }
  };
  const turnPage = async (direction: number, distance?: number) => {
    const view = viewRef.current;
    // Pressed during a jump: it would turn from where that lands, or make Foliate drop it.
    if (!view || jumping.current) return;
    const before = view.lastLocation?.cfi;
    if (direction > 0) await view.next(distance);
    else await view.prev(distance);
    if (viewRef.current === view && view.lastLocation?.cfi !== before) {
      permitSave.current = true;
      queuePosition(view);
    }
  };
  /** Turns a page in Paged; Foliate drops a turn asked for during another, so presses made meanwhile follow it. A held key's repeats do not pile up. */
  const turnPages = async (direction: number, repeat: boolean) => {
    const view = viewRef.current;
    if (!view) return;
    if (keyboardMovement.current === view) {
      if (!repeat) queuedPages.current += direction;
      return;
    }
    keyboardMovement.current = view;
    queuedPages.current = 0;
    try { await turnPage(direction); await turnQueued(view); }
    finally { if (keyboardMovement.current === view) keyboardMovement.current = null; }
  };
  /** The page presses made during a movement, each its full distance. */
  const turnQueued = async (view: View) => {
    const flow = view.renderer.getAttribute("flow");
    while (queuedPages.current && viewRef.current === view && view.renderer.getAttribute("flow") === flow) {
      const next = Math.sign(queuedPages.current);
      queuedPages.current -= next;
      await turnPage(next);
    }
  };
  const scrollContinuous = async (direction: number, amount: "line" | "page", repeat: boolean) => {
    const view = viewRef.current;
    if (!view || mode !== "continuous") return;
    if (keyboardMovement.current === view) {
      if (amount === "page" && !repeat) queuedPages.current += direction;
      return;
    }
    keyboardMovement.current = view;
    queuedPages.current = 0;
    const renderer = view.renderer;
    const animated = renderer.getAttribute("animated");
    renderer.toggleAttribute("animated", !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    try {
      // Foliate owns distances, animation completion and adjacent-section turns.
      // Drop a held key's repeats while moving; only fresh page presses follow on.
      // Keep taps fine; accepted native repeats cover four lines per animation.
      await turnPage(direction, amount === "line" ? (repeat ? 160 : 40) : undefined);
      await turnQueued(view);
    } finally {
      if (animated === null) renderer.removeAttribute("animated");
      else renderer.setAttribute("animated", animated);
      if (keyboardMovement.current === view) keyboardMovement.current = null;
    }
  };

  // Back/forward (Backspace, Shift+Backspace) over the places this reader jumped from,
  // for this Book only. Foliate's own view.history is unused.
  const navigationHistory = useNavigationHistory<Place>((a, b) => a.cfi === b.cfi && Math.abs(a.offset - b.offset) < 1.5);
  // A link in the book asks from the render that opened it.
  const latestPreferences = useRef(preferences);
  latestPreferences.current = preferences;
  const layoutOf = ({ renderer }: View) => [renderer.getAttribute("flow"), renderer.clientWidth, renderer.clientHeight, latestPreferences.current];
  const placeOf = (view: View): Place | null => {
    if (!view.lastLocation) return null;
    const { cfi, range } = view.lastLocation;
    return { cfi, offset: range && view.renderer.offsetFrom?.(range) || 0, layout: layoutOf(view) };
  };
  /** True when a target Foliate resolved is on screen: `goTo` can end without having moved. */
  const arrived = (view: View, resolved: Awaited<ReturnType<View["goTo"]>>) => {
    const doc = resolved && view.renderer.getContents().find(c => c.index === resolved.index)?.doc;
    const anchor = doc && resolved.anchor?.(doc);
    return !!doc && !!anchor && (doc.body ?? doc.documentElement).contains("startContainer" in anchor ? anchor.startContainer : anchor);
  };
  /**
   * Goes to a target. A jump (`record`) remembers the place just left.
   * Resolves to whether this reader is still the one that asked, and Foliate's answer.
   */
  const navigate = async (target: string | number | Place, record = false, words: string | null = "Opening…") => {
    const view = viewRef.current;
    // Two loads of one chapter at once would leave the go waiting for good.
    if (going.current) await going.current.done;
    if (!view || viewRef.current !== view) return null;
    queuedPages.current = 0;
    const before = placeOf(view);
    const place = typeof target === "object" ? target : null, to = typeof target === "object" ? target.cfi : target;
    const at = view.resolveNavigation(to);
    // Laid out as it was, the page goes back to the pixel; otherwise to its first passage.
    const offset = place && before?.layout.every((value, i) => value === place.layout[i]) ? place.offset : 0;
    const resolved = await jump(view, at?.index, words, async () => {
      if (!offset || !at) return view.goTo(to);
      await view.renderer.goTo({ ...at, offset });
      return { index: at.index };
    });
    if (resolved && viewRef.current === view && view.lastLocation?.cfi !== before?.cfi) {
      if (record && before) navigationHistory.record(before);
      permitSave.current = true;
      queuePosition(view);
    }
    return viewRef.current === view ? { view, resolved } : null;
  };

  // The one text panel. `noteAt`: the mark last asked for, shown or on its way; `notePlace`: the page it was asked on.
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  const panelRef = useRef<OpenPanel | null>(null);
  const noteAt = useRef<Element | null>(null);
  const notePlace = useRef<string | null>(null);
  /** The selection last looked up, shown or on its way: `d` on it again closes the panel. */
  const wordAt = useRef<SelectedText | null>(null);
  const showPanel = (next: OpenPanel | null) => { panelRef.current = next; setPanel(next); };
  /** Closes the panel, and forgets a note or a meaning on its way. */
  const dropPanel = () => {
    sessionRef.current?.cancelOperation("note");
    sessionRef.current?.cancelOperation("word");
    noteAt.current = null;
    wordAt.current = null;
    if (panelRef.current) showPanel(null);
  };
  /** Another key was pressed: a note or a meaning on its way is not wanted any more; one that shows stays. */
  const cancelWaiting = () => {
    const open = panelRef.current;
    sessionRef.current?.cancelOperation("note");
    sessionRef.current?.cancelOperation("word");
    noteAt.current = open?.kind === "note" ? open.link : null;
    wordAt.current = open?.kind === "word" ? open.selection : null;
  };
  // The last notes file parsed: a large one takes longer than a click may. Never more than one, and gone with the book.
  const notesFile = useRef<{ view: View; index: number; doc: Document } | null>(null);
  const noteFor = async (view: View, link: Element, href: string): Promise<Note | null> => {
    try {
      const at = view.resolveNavigation(href);
      if (!at?.anchor) return null;
      // A huge section is on screen in parts, with the rest of it left out: a note is read from the whole file.
      let doc = view.renderer.getContents().find(({ doc, index }) => index === at.index && !doc.querySelector("[data-foliate-chunk]"))?.doc;
      if (!doc && notesFile.current?.view === view && notesFile.current.index === at.index) doc = notesFile.current.doc;
      if (!doc) {
        doc = await view.book.sections[at.index]!.createDocument();
        if (viewRef.current === view) notesFile.current = { view, index: at.index, doc };
      }
      const target = at.anchor(doc);
      return target && typeof target === "object" && "nodeType" in target ? readNote(target, link.textContent ?? "") : null;
    } catch { return null; }
  };
  // A new one for every text, so that each starts at its top.
  const panelId = useRef(0);
  const presentNote = (link: Element, href: string, note: Note) => {
    wordAt.current = null;
    noteAt.current = link;
    const view = viewRef.current, area = view && readingArea(view);
    const others = !!view && !!area && contentsWithin(view, area).some(({ doc }) => noteMarksWithin(doc, area).some(mark => mark !== link));
    showPanel({ id: ++panelId.current, kind: "note", link, href, avoid: markBox(link), note, others });
    // Enter goes there next, perhaps: while the note is read, its chapter is made ready.
    const index = view?.resolveNavigation(href)?.index;
    if (index !== undefined) setTimeout(() => { if (viewRef.current === view) void view?.renderer.prepare?.(index).catch(() => {}); }, 100);
  };
  const presentWord = (entry: WordEntry, selection: SelectedText | null) => {
    noteAt.current = null;
    showPanel({ id: ++panelId.current, kind: "word", entry, selection, avoid: selection?.box ?? null });
  };
  /** This reader's own dictionary command, and no other. */
  const askDictionary = (text: string) => sessionId ? lookUpWord(sessionId, text) : Promise.reject(new Error("No EPUB session"));
  const selectedText = () => epubSelection(viewRef.current?.renderer.getContents().map(({ doc }) => doc) ?? []);
  // The colours by what is selected.
  const [selection] = useState(() => createSelectionWatch(() => epubSelection(viewRef.current?.renderer.getContents().map(({ doc }) => doc) ?? [])));
  useLayoutEffect(selection.update, [selection, overlay, book, mode, preferences]);
  /** `d`, or its command: the meaning of what is selected, or none on the same selection again. */
  const lookUpSelection = async (selection: SelectedText | null) => {
    const view = viewRef.current, session = sessionRef.current;
    if (!view || !session) return;
    if (!selection) { messages.post("hint", "Select a word first"); return; }
    if (sameSelection(wordAt.current, selection)) { dropPanel(); return; }
    messages.clear("hint");
    session.cancelOperation("note");
    session.cancelOperation("word");
    noteAt.current = null;
    wordAt.current = selection;
    notePlace.current = view.lastLocation?.cfi ?? null;
    const entry = await lookUpEntry(session, askDictionary, selection.text, message => { dropPanel(); messages.post("hint", message); });
    if (entry && viewRef.current === view) presentWord(entry, selection);
  };
  /** A click on a mark: its note, or the jump when the note cannot be shown. */
  const openNote = async (link: Element, href: string) => {
    const view = viewRef.current, session = sessionRef.current;
    if (!view || !session) return;
    const signal = session.operation("note"), steps: Steps = noteSteps.current = { signal, left: [] };
    session.cancelOperation("word");
    noteAt.current = link;
    notePlace.current = view.lastLocation?.cfi ?? null;
    const note = await noteFor(view, link, href);
    if (signal.aborted || viewRef.current !== view) return;
    if (note) { presentNote(link, href, note); void takeSteps(view, steps); return; }
    dropPanel();
    void navigate(href, true, "Opening note…");
  };
  /** The next or the previous note on the page, from the one that shows. One that cannot be shown is passed over; at the ends nothing happens. */
  const stepNote = async (view: View, direction: number, signal: AbortSignal) => {
    const open = panelRef.current;
    if (open?.kind !== "note") return;
    const from = open.link, area = readingArea(view), contents = contentsWithin(view, area);
    const marks = contents.flatMap(({ doc, index }, part) => noteMarksWithin(doc, area).map(link => ({ link, part, href: linkTarget(view, index, link) })));
    const fromPart = contents.findIndex(({ doc }) => doc === from.ownerDocument);
    const side = direction > 0 ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
    const left = marks.filter(({ link, part }) => part === fromPart ? !!(from.compareDocumentPosition(link) & side) : (part - fromPart) * direction > 0);
    if (direction < 0) left.reverse();
    for (const { link, href } of left) {
      const note = await noteFor(view, link, href);
      if (signal.aborted || viewRef.current !== view) return;
      if (note) { presentNote(link, href, note); return; }
    }
  };
  /** The note being read, and the steps asked for meanwhile: they follow it, one after the other. */
  type Steps = { signal: AbortSignal; left: number[] };
  const noteSteps = useRef<Steps | null>(null);
  const takeSteps = async (view: View, steps: Steps) => {
    while (steps.left.length && !steps.signal.aborted) await stepNote(view, steps.left.shift()!, steps.signal);
    if (noteSteps.current === steps) noteSteps.current = null;
  };
  /** `f` and Shift+F while a note is open, or on its way. */
  const stepPanel = (direction: 1 | -1) => {
    const view = viewRef.current, session = sessionRef.current;
    const open = panelRef.current;
    if (!view || !session || !noteAt.current && open?.kind !== "note") return false;
    // A meaning on its way would replace the newer note.
    session.cancelOperation("word");
    wordAt.current = null;
    if (!noteAt.current && open?.kind === "note") noteAt.current = open.link;
    if (noteSteps.current && !noteSteps.current.signal.aborted) { noteSteps.current.left.push(direction); return true; }
    const steps: Steps = noteSteps.current = { signal: session.operation("note"), left: [direction] };
    void takeSteps(view, steps);
    return true;
  };
  const hints = useLinkHints(() => messages.post("hint", "No links on this page"));
  /** `f` with no note open: letters on the links in view, once a jump or a scroll under way has landed. */
  const showLinks = () => {
    // Links under a panel could not be read.
    dropPanel();
    const read = () => {
      const view = viewRef.current;
      notePlace.current = view?.lastLocation?.cfi ?? null;
      return view?.lastLocation ? visibleLinks(view) : null;
    };
    const moving = () => !!jumping.current || keyboardMovement.current !== null;
    hints.show(read, !moving() ? null : (async () => {
      while (moving()) {
        await jumpsLanded();
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
    })());
  };
  /** The page moved or was laid out again: letters no longer on their links go. */
  const checkHints = () => {
    const showing = hints.shown(), view = viewRef.current;
    if (!showing) return;
    const now = view && view.lastLocation?.cfi === notePlace.current ? visibleLinks(view).links : [];
    if (now.length !== showing.links.length || now.some(({ box }, at) => Math.abs(box.left - showing.links[at]!.box.left) > 1 || Math.abs(box.top - showing.links[at]!.box.top) > 1)) hints.drop(true);
  };
  /** Enter on a meaning in the palette: the whole entry, at the bottom left. */
  const openMeaning = (entry: WordEntry) => {
    dropPanel();
    notePlace.current = viewRef.current?.lastLocation?.cfi ?? null;
    presentWord(entry, null);
  };
  /** Escape. */
  const closePanel = () => {
    const had = !!panelRef.current || !!noteAt.current || !!wordAt.current;
    dropPanel();
    return had || selection.dismiss();
  };
  /** Enter: to the note in the book, as a jump. A meaning has nowhere to go: the key keeps its normal job. */
  const enterPanel = () => {
    const open = panelRef.current;
    if (open?.kind !== "note") return false;
    dropPanel();
    void navigate(open.href, true, "Opening note…");
    return true;
  };
  useLayoutEffect(() => { if (overlay !== null) { dropPanel(); hints.drop(); } }, [overlay]);
  useLayoutEffect(() => { dropPanel(); hints.drop(); }, [book, mode, preferences.fontScale, preferences.fontFamily, preferences.lineHeight, preferences.alignment, preferences.margins, preferences.columnWidth]);
  useEffect(() => {
    const hidden = () => { if (document.hidden) dropPanel(); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);
  // Jumps belong to one Book: opening another forgets them.
  useEffect(() => { navigationHistory.clear(); }, [book, navigationHistory.clear]);
  const moveThroughHistory = async (direction: "back" | "forward") => {
    await jumpsLanded();
    const here = viewRef.current && placeOf(viewRef.current);
    if (!here) return;
    const target = direction === "back" ? navigationHistory.back(here) : navigationHistory.forward(here);
    if (target) void navigate(target);
  };
  const moveMatch = (direction: number) => {
    const stopped = stoppedSearch.current;
    if (stopped) { setStepped(true); void runSearch(undefined, { after: stopped.match, direction }); return; }
    const { matches, active, numbered } = foundRef.current;
    if (!matches.length) return;
    // Its number is not known yet, or the next match is not: the step waits for it.
    const next = numbered ? stepMatch(active, direction, matches.length, !searchRunning.current) : null;
    pendingStep.current = next === null ? direction : 0;
    if (next === null) return;
    showFound(matches, next, true);
    setStepped(true);
    void navigate(matches[next]!.cfi, false, null);
  };
  /**
   * Runs the search box's query from where reading is: goes to the first match
   * at or after it (wrapping) as soon as that is known, then counts on. A
   * restored search (`restore`) reruns a snapshot's query and selects its
   * clamped active match without navigating: the restored position wins. After
   * a stopped search (`resume`) it starts at the match that was at, if any, and
   * goes one step from there.
   */
  const runSearchRef = useRef<(restore?: { query: string; active: number }) => Promise<void>>(async () => {});
  // Snapshot inputs read outside render (the retire message).
  const snapshotStateRef = useRef({ mode: "paged" as "paged" | "continuous", activeMatch: -1, matchCount: 0 });
  /** This reader's ReaderSnapshot; null when its position cannot be read (no guess). */
  const captureSnapshot = (view: View): ReaderSnapshot | null => {
    const place = placeOf(view);
    if (!place) return null;
    const state = snapshotStateRef.current;
    return parseReaderSnapshot({
      version: 1, format: "epub",
      position: { kind: "epub", cfi: place.cfi, cfiModel: "foliate-html-v1", ...(place.offset ? { past: { offset: place.offset, layout: JSON.stringify(place.layout) } } : {}) },
      view: { kind: "epub", flow: state.mode },
      ...(searchedRef.current && state.matchCount ? { search: { query: searchedRef.current, active: Math.max(0, state.activeMatch) } } : {}),
    });
  };
  const runSearch = async (restore?: { query: string; active: number }, resume?: { after: EpubMatch | null; direction: number }) => {
    const view = viewRef.current;
    const session = sessionRef.current;
    if (!view || !session) return;
    const query = typedQuery(restore?.query ?? searchQuery);
    if (searchRunning.current && !restore && query === searchedRef.current) return;
    // One history entry per search: where reading was when it ran.
    const origin = restore ? null : placeOf(view);
    // The latest search (or query edit) wins; a superseded search unwinds at
    // its next await instead of resetting or restarting the newer one (R4).
    const signal = session.operation("search");
    stoppedSearch.current = null;
    try {
      await guard<unknown>(signal, searchIterator.current?.return("done") ?? Promise.resolve());
      if (view !== viewRef.current) return;
      showFound([], -1, false);
      messages.clear("search-error");
      pendingStep.current = 0;
      setSearched(query);
      searchRunning.current = !!query;
      setSearching(searchRunning.current);
      if (!searchRunning.current) return;
      if (resume) askSearch();
      const sections = view.book.sections.map((_, index) => index);
      const after = resume?.after, from = after?.cfi ?? origin?.cfi;
      const here = from === undefined ? null : { index: after?.index ?? view.resolveCFI(from).index, start: collapse(from) };
      const plan = new SearchFrom<EpubMatch>(sections, here?.index ?? 0, match => !!here && compare(collapse(match.cfi), here.start) < 0);
      const iterator = view.search({ query, order: plan.order(),
        describe: range => ({ inWord: !startsWord(textBefore(range), query) }) });
      searchIterator.current = iterator;
      onAbort(signal, () => iterator.return("done"));
      let went = false, counting = false;
      for await (const result of iterator) {
        if (signal.aborted || view !== viewRef.current) return;
        if (typeof result !== "object" || !("subitems" in result)) continue;
        const all = result.subitems.map(match => ({ ...match, index: result.index }));
        plan.add(result.index, all.filter(match => !match.inWord), all.filter(match => match.inWord));
        if (restore) { showFound(plan.matches(), -1, false); continue; }
        if (!plan.target) continue;
        const known = plan.view();
        if (!went) {
          went = true;
          showFound(known.matches, known.active, known.numbered);
          // Also when the match is on screen already: a later match may leave the page.
          // From a match it is a step, not a new search: no history entry.
          if (origin && !after) navigationHistory.record(origin);
          // The step from the target is taken below, once the match there is known.
          if (resume && (after || resume.direction < 0)) pendingStep.current = resume.direction;
          else await navigate(plan.target.cfi, false, null);
          if (signal.aborted || view !== viewRef.current) return;
        } else if (known.numbered) {
          // Counting on: a step may have left the target since it was numbered.
          showFound(known.matches, counting ? foundRef.current.active : known.active, true);
        }
        counting = known.numbered;
        if (counting && pendingStep.current) moveMatch(pendingStep.current);
      }
      if (signal.aborted) return;
      searchRunning.current = false;
      if (restore) { const all = plan.matches(); showFound(all, all.length ? clampSearchActive(restore.active, all.length) : -1, true); }
      else if (pendingStep.current) moveMatch(pendingStep.current);
    } catch (error) { if (!signal.aborted) messages.post("search-error", failure(String(error)), null); }
    finally { if (!signal.aborted) { searchRunning.current = false; setSearching(false); } }
  };
  runSearchRef.current = runSearch;
  /** Ends a running search and forgets what it found. */
  const dropSearch = () => {
    sessionRef.current?.operation("search");
    showFound([], -1, false); setSearched(""); searchRunning.current = false; setSearching(false);
    void searchIterator.current?.return("done");
  };
  const clearSearch = () => {
    const running = searchRunning.current;
    if (!running && !(stepped && matches.length) && messages.shown?.source !== "search" && !searchAsked) return false;
    if (running) {
      // What it found goes, as its count would be wrong; the query stays for the next step.
      const match = foundRef.current.matches[foundRef.current.active] ?? null;
      dropSearch();
      pendingStep.current = 0;
      stoppedSearch.current = { match };
    }
    setStepped(false);
    forgetSearch();
    return true;
  };
  snapshotStateRef.current = { mode, activeMatch, matchCount: matches.length };
  /** The jump asked for in the Highlights list, until it ends or the list is left. */
  const listJump = useRef<object | null>(null);
  const closeOverlay = () => {
    highlights.discard();
    listJump.current = null;
    // A message the palette showed goes with it, not on to the footer.
    if (overlay === "commands") highlights.say("");
    if (overlay === "search") { setStepped(false); askSearch(); }
    setSelectedMarks(new Set()); menuParents.current = []; setOverlay(null); setQuery(""); setMenu("root");
    paletteSelection.current = null;
    restoreHostFocus.current = true;
  };
  /** What was selected when the palette opened, for its Look up word; forgotten when it closes. */
  const paletteSelection = useRef<SelectedText | null>(null);
  /** Opens the palette at its root, or a sub-list (inside the open palette, its parent is kept for Back). */
  const openMenu = (next: EpubPaletteScreen, typed = "") => {
    if (overlay !== "commands") paletteSelection.current = selectedText();
    if (next === "root") {
      // The selection is copied at once and checked behind the open palette: a key typed right after `:` is the palette's.
      if (overlay !== "commands") void highlights.prepare();
      menuParents.current = []; setMenu("root"); setQuery(typed); setOverlay("commands");
      return;
    }
    setSelectedMarks(new Set());
    if (overlay === "commands") menuParents.current.push({ screen: menu, field: preferenceField, query });
    setMenu(next); setQuery(""); setOverlay("commands");
    if (next === "marks") void bookmarkAction("list");
  };
  const menuBack = () => {
    setSelectedMarks(new Set());
    const parent = menuParents.current.pop();
    if (!parent) { closeOverlay(); return; }
    listJump.current = null;
    setPreferenceField(parent.field); setMenu(parent.screen); setQuery(parent.query);
  };
  /**
   * Goes to a whole-book percentage (0–100), as a jump. Foliate's own jumps
   * overlap and either can win, so one asked for during another waits for it,
   * and only the last one asked for runs: one Back step, to where the first began.
   */
  const goToPercent = async (percent: number) => {
    const view = viewRef.current;
    if (!view) return;
    queuedPages.current = 0;
    if (going.current?.view === view) { going.current.next = percent; return; }
    const go: Going = going.current = { view, next: percent, done: Promise.resolve() };
    const before = placeOf(view);
    const earlier = jumping.current;
    const land = async () => {
      await earlier;
      // Foliate's own end is the last section even when it is outside the reading order (linear="no").
      const last = view.book.sections.map(section => section.linear !== "no").lastIndexOf(true);
      while (go.next !== null && viewRef.current === view) {
        const target = go.next;
        go.next = null;
        if (target >= 100 && last >= 0) await view.renderer.goTo({ index: last, anchor: 1 });
        else {
          const fraction = Math.max(0, Math.min(100, target)) / 100;
          const place = fraction ? await textAtFraction(view, fraction) : null;
          if (viewRef.current !== view) return;
          if (place) await view.goTo(place);
          else await view.goToFraction(fraction);
        }
      }
    };
    const landed = jump(view, sectionAtFraction(view, Math.min(percent, 99.99) / 100), "Opening…", land).finally(() => {
      if (going.current === go) going.current = null;
      if (viewRef.current !== view || view.lastLocation?.cfi === before?.cfi) return;
      if (before) navigationHistory.record(before);
      permitSave.current = true;
      queuePosition(view);
    });
    go.done = landed.catch(() => {});
    await landed;
  };
  const runCommand = (id: ReaderCommandId, repeat = false) => {
    const color = highlightCommandColor(id);
    if (color !== undefined) { noteRead(); cancelWaiting(); selection.dismiss(); void highlights.highlightSelection(color); return; }
    highlights.invalidateInvocation();
    if (id !== "show_tabs") noteRead();
    hints.drop();
    if (id !== "look_up_word") cancelWaiting();
    const view = viewRef.current;
    switch (id) {
      case "next_page": void turnPages(1, repeat); break;
      case "previous_page": void turnPages(-1, repeat); break;
      case "open_document":
        if (sessionId) void invoke("request_epub_open", { sessionId });
        else onOpenDocument?.();
        break;
      // The shell's tab key; in the browser path there are no tabs, so it opens in place.
      case "open_in_new_tab": if (tab) forwardTab({ kind: "new_tab" }); else runCommand("open_document"); break;
      case "next_chapter": case "previous_chapter": {
        if (!view?.lastLocation || jumping.current) break;
        // Spread ownership can differ from the first-visible reading location.
        const current = view.resolveCFI(view.lastLocation.cfi).index;
        const direction = id === "next_chapter" ? 1 : -1;
        let next = current + direction;
        while (book && next >= 0 && next < book.sections.length && book.sections[next].linear === "no") next += direction;
        if (book && next >= 0 && next < book.sections.length) void navigate(next);
        break;
      }
      case "mark_location": void bookmarkAction("add"); break;
      case "show_bookmarks": openMenu("marks"); break;
      case "show_highlights": openMenu("highlights"); break;
      case "go_to_chapter": case "go_to_contents": openMenu("contents"); break;
      // As a tab, the shell's switcher; the browser path has no tabs: the switcher says so.
      case "show_tabs": if (tab) forwardTab({ kind: "switcher" }); else openMenu("root", "@"); break;
      case "goto_percent": setJumpInput(""); setJumpError(""); setOverlay("jump"); break;
      case "goto_beginning": void goToPercent(0); break;
      case "goto_end": void goToPercent(100); break;
      case "toggle_continuous_scrolling": setMode(current => current === "paged" ? "continuous" : "paged"); break;
      case "toggle_recolor":
        if (preferences.theme === "original") messages.post("hint", "The saved theme is Original");
        else setOriginalShown(current => !current);
        break;
      case "epub_text_larger": case "epub_text_smaller": {
        const updated = applyEpubPreferenceCommand(preferences, { id, scope: "epub", shortcut: "" });
        if (updated) setPreferences(updated);
        break;
      }
      case "show_links": messages.clear("hint"); showLinks(); break;
      case "look_up_word": void lookUpSelection(selectedText()); break;
      case "history_back": void moveThroughHistory("back"); break;
      case "history_forward": void moveThroughHistory("forward"); break;
      case "document_appearance": openMenu("theme"); break;
      case "epub_reading_preferences": openMenu("preferences"); break;
      case "paged_layout": setMode("paged"); break;
      case "continuous_layout": setMode("continuous"); break;
      case "search": highlights.invalidateInvocation(); setOverlay("search"); break;
      case "next_item": moveMatch(1); askSearch(); break;
      case "previous_item": moveMatch(-1); askSearch(); break;
      case "close_document":
        // As a tab, the shell shows the next tab at once, then retires this
        // reader out of sight ("retire": it saves its place, then closes).
        if (tab) { forwardTab({ kind: "close" }); break; }
        highlightSessionRef.current?.retire();
        if (sessionId) void writeQueue.current.finally(() => invoke("close_epub_session", { sessionId }));
        else onClose?.();
        break;
      case "toggle_night_mode":
        if (onToggleNightMode) onToggleNightMode();
        else toggleNativeNightMode();
        break;
    }
  };
  const tocCommands: ReaderCommand[] = [];
  const tocItems: TOCItem[] = [];
  const flatten = (items: TOCItem[], depth = 0) => {
    for (const item of items) {
      tocItems.push(item);
      tocCommands.push({ id: "select_chapter", key: `chapter:${tocCommands.length}`, scope: "epub", shortcut: "", label: item.label, targetHref: item.href, disabled: !item.href, depth });
      flatten(item.subitems ?? [], depth + 1);
    }
  };
  flatten(book?.toc ?? []);
  // The chapter being read, from Foliate's first-visible TOC item; the status
  // label (location) re-renders on every relocation.
  const readingTocItem = location ? viewRef.current?.lastLocation?.tocItem : undefined;
  let currentToc = readingTocItem ? tocItems.indexOf(readingTocItem) : -1;
  if (currentToc < 0 && readingTocItem?.href) currentToc = tocItems.findIndex(item => item.href === readingTocItem.href);
  if (currentToc >= 0) tocCommands[currentToc] = { ...tocCommands[currentToc]!, current: true, state: { active: true, text: "Current section" } };
  const retained = viewRef.current ? foliatePreferenceRetention(viewRef.current) : "";
  // The Theme list shows a choice while the arrows move (livePreview.ts), over `r`'s Original too; only what is drawn follows it.
  const previewing = previewList(overlay === "commands", menu, query);
  const [themeShown, showTheme] = useLivePreview<EpubPreferences["theme"]>(previewing);
  const shownPreferences = originalShown ? { ...preferences, theme: "original" as const } : preferences;
  const applied = retained ? DEFAULT_EPUB_PREFERENCES : shownPreferences;
  const themes = themeCommands("epub", applied.theme, preferences.theme, retained ? `Saved — ${retained.toLowerCase()} retained` : undefined);
  const preferenceChoices = epubPreferenceCommands(preferences, applied, retained);
  const root: ReaderCommand[] = EPUB_READER_COMMANDS.map(command => mode === "continuous" && (command.id === "next_page" || command.id === "previous_page")
    ? { ...command, label: command.id === "next_page" ? "Next screen" : "Previous screen" }
    : command.id === "history_back" ? { ...command, disabled: !navigationHistory.canGoBack }
    : command.id === "history_forward" ? { ...command, disabled: !navigationHistory.canGoForward } : command);
  root.splice(2, 0, { id: "search", scope: "epub", label: "Search document", shortcut: "/ · Ctrl+F" });
  const highlightsList = menu === "highlights";
  /** Goes to a highlight's passage from the list, which closes once it shows. */
  const jumpToHighlight = async (cfi: string) => {
    const jump = listJump.current = {};
    const result = await navigate(cfi, true);
    if (listJump.current !== jump || !result) return;
    if (arrived(result.view, result.resolved)) closeOverlay();
    else { listJump.current = null; highlights.say(failure("Highlight not found")); }
  };
  const meanings = usePaletteMeanings(overlay === "commands" && menu === "root" ? paletteWord(query) : null, () => sessionRef.current, askDictionary);
  const palette = meanings.hold(overlay === "commands" ? buildPalette() : null);
  // The Marks list, opened from the root, `M` or `'`, and Highlights (the root or `a`): they have their own keys.
  const markList = menu === "marks" || menu === "root" && parsePaletteQuery(query).kind === "marks";
  function buildPalette() {
    const rootStates = getEpubCommandStates(mode);
    const showHint = (hint?: { id: string; key: string }) => {
      const next = hint && nextTimeHint(hint.id, hint.key);
      if (next) messages.post("hint", next);
    };
    const hintOf = (key: string, id: string) => firstKey(key) ? { id, key: firstKey(key) } : undefined;
    /** Runs an ordinary command: the palette closes first. */
    const runAndClose = (id: ReaderCommandId, hint?: { id: string; key: string }) => {
      highlights.invalidateInvocation();
      if (id === "close_document") { setOverlay(null); runCommand(id); return; }
      closeOverlay(); runCommand(id); showHint(hint);
    };
    const stateOf = (command: ReaderCommand) => command.state ?? (menu === "root" || menu === "view" ? rootStates[command.id] : undefined);
    const commandEntry = (command: ReaderCommand, run: (hint?: { id: string; key: string }) => void, label = command.label ?? command.id): PaletteEntry => {
      const state = stateOf(command);
      const hint = hintOf(command.shortcut, command.key ?? command.id);
      return {
        row: { key: command.key ?? command.id, label, right: firstKey(command.shortcut) || undefined, disabled: command.disabled,
          current: !!(command.current || state?.active), description: state?.text },
        run: () => run(hint), ...commandNames(command), hint,
      };
    };
    /** Applies a choice and keeps the list open. */
    const apply = (command: ReaderCommand) => {
      highlights.invalidateInvocation();
      const theme = commandTheme(command.id);
      if (theme) { setOriginalShown(false); setPreferences({ ...preferences, theme }); showTheme(null); return; }
      const updated = applyEpubPreferenceCommand(preferences, command);
      if (updated) setPreferences(updated);
    };
    const leaf = (command: ReaderCommand, label?: string) => commandEntry(command, () => apply(command), label);
    const contentsEntries: PaletteEntry[] = tocCommands.map(command => ({
      row: { key: command.key!, label: command.label ?? "", depth: command.depth, disabled: command.disabled, current: command.current,
        description: command.current ? "Current section" : undefined },
      run: () => { closeOverlay(); if (command.targetHref) void navigate(command.targetHref, true); },
      aliases: command.targetHref ? [command.targetHref] : [],
    }));
    const markEntries: PaletteEntry[] = bookmarkRows(bookmarkRecords).map(row => ({
      row: { key: row.key, label: row.label, right: row.cfi ? undefined : "Unavailable" },
      run: async () => {
        const view = viewRef.current;
        if (!view || !row.cfi) { messages.post("mark", failure("Bookmark location unavailable; record retained"), null); return; }
        // As in `navigate`.
        if (going.current) await going.current.done;
        if (view !== viewRef.current) return;
        const before = placeOf(view), { cfi } = row;
        void jump(view, view.resolveNavigation(cfi)?.index, "Opening…", () => view.goTo(cfi)).then(resolved => {
          if (view !== viewRef.current) return;
          if (!resolved) throw Error("Bookmark location could not be resolved");
          if (!arrived(view, resolved)) throw Error("Bookmark passage unavailable");
          if (before && view.lastLocation?.cfi !== before.cfi) navigationHistory.record(before);
          permitSave.current = true; queuePosition(view); closeOverlay();
        }).catch(error => { if (view === viewRef.current) messages.post("mark", failure(String(error)), null); });
      },
    }));
    const highlightEntries = (filter: string): PaletteEntry[] => filterHighlights(filter, highlightItems).map(({ item: { record }, label, ranges }) => ({
      row: { key: record.id, label, ranges, right: highlightPercents.current.known.get(record.id) || undefined, swatch: HIGHLIGHT_HEX[highlightColor(record)], description: highlightColor(record) }, run: () => void jumpToHighlight(record.anchor.cfi),
    }));
    const percentEntry = (percent: number): PaletteEntry => ({
      row: { key: `percent:${percent}`, label: `Go to ${percent}%`, disabled: percent > 100 },
      run: () => { closeOverlay(); void goToPercent(percent); },
    });
    const chromeEntries: PaletteEntry[] = CHROME_SIZES.map(size => ({
      row: { key: `chrome:${size}`, label: `Chrome ${size} px`, current: size === chromeSize, description: size === chromeSize ? "Current" : undefined },
      run: () => { persistChromeSize(size); }, aliases: ["chrome size", `chrome size ${size}`],
    }));
    const textSize = epubPreferenceCommands(preferences, applied, retained, "fontScale").filter(command => command.id !== "back_to_preferences");
    const sizeLabels: Partial<Record<ReaderCommandId, string>> = { epub_text_larger: "Text larger", epub_text_smaller: "Text smaller", epub_size_publisher: "Publisher size" };
    const sizeEntries = [
      ...["epub_text_larger", "epub_text_smaller", "epub_size_publisher"].map(id => textSize.find(command => command.id === id)!)
        .map(command => ({ ...leaf(command, sizeLabels[command.id]), row: { ...leaf(command, sizeLabels[command.id]).row, current: command.id === "epub_size_publisher" && !!command.state?.active } })),
      ...chromeEntries,
    ];
    const layout = (id: "paged_layout" | "continuous_layout") => commandEntry(EPUB_READER_COMMANDS.find(command => command.id === id)!, () => { highlights.invalidateInvocation(); runCommand(id); });
    const viewEntries = [layout("paged_layout"), layout("continuous_layout")];
    const themeEntries = themes.filter(command => command.id !== "back_to_commands").map((command): PaletteEntry => ({ ...leaf(command), show: () => showTheme(commandTheme(command.id)) }));
    const preferenceEntries = epubPreferenceMenuCommands(preferences, applied, retained).filter(command => command.id !== "back_to_commands").map(command =>
      command.id === "epub_preference_field"
        ? commandEntry(command, () => { setPreferenceField(command.value as EpubPreferenceField); openMenu("preference-field"); })
        : leaf(command));
    const fieldEntries = epubPreferenceCommands(preferences, applied, retained, preferenceField).filter(command => command.id !== "back_to_preferences").map(command => leaf(command));

    const rootRun = (entry: RootEntry): (() => void) => {
      const hint = hintOf(entry.key, entry.id);
      const runs: Record<RootId, () => void> = {
        open: () => runAndClose("open_document", hint),
        search: () => runAndClose("search", hint),
        page: () => runAndClose("goto_percent", hint),
        contents: () => openMenu("contents"),
        tabs: () => runAndClose("show_tabs"),
        marks: () => openMenu("marks"),
        add_mark: () => { closeOverlay(); void bookmarkAction("add"); showHint(hint); },
        highlights: () => openMenu("highlights"),
        theme: () => openMenu("theme"),
        size: () => openMenu("size"),
        view: () => openMenu("view"),
        close_tab: () => runAndClose("close_document", hint),
        reopen_tab: () => {},
        light_dark: () => runAndClose("toggle_night_mode", hint),
        // The PDF shell's idle-screen palette only: never in the EPUB root (paletteRoot).
        idle_screen: () => {},
      };
      return runs[entry.id];
    };
    const covered: Partial<Record<RootId, ReaderCommandId>> = {
      open: "open_document", search: "search", page: "goto_percent", contents: "go_to_chapter", tabs: "show_tabs", marks: "show_bookmarks", highlights: "show_highlights",
      theme: "document_appearance", close_tab: "close_document", light_dark: "toggle_night_mode",
    };
    const rootEntries = paletteRoot("epub").map((entry): PaletteEntry => {
      const command = covered[entry.id] && root.find(c => c.id === covered[entry.id]);
      const found = command ? commandNames(command) : undefined;
      return {
        // The browser path has no tabs: Tabs stays disabled there, Reopen in both.
        row: { key: `root:${entry.id}`, label: entry.label, right: entry.id === "reopen_tab" ? undefined : entry.key || undefined,
          disabled: entry.id === "tabs" ? !tab : entry.id === "reopen_tab",
          description: command ? stateOf(command)?.text : undefined },
        run: rootRun(entry), aliases: [...entry.aliases, ...(found?.aliases ?? [])], matchOnly: found?.matchOnly,
      };
    });
    const coveredIds = new Set(Object.values(covered));
    const catalogEntries: PaletteEntry[] = [
      ...root.filter(command => !coveredIds.has(command.id)).map(command =>
        command.id === "paged_layout" || command.id === "continuous_layout" ? layout(command.id)
          : command.id === "look_up_word" ? commandEntry(command, hint => {
            const selection = paletteSelection.current;
            closeOverlay(); void lookUpSelection(selection); showHint(hint);
          })
          // The hint first: "No links on this page" is the news then.
          : command.id === "show_links" ? commandEntry(command, hint => { highlights.invalidateInvocation(); closeOverlay(); showHint(hint); showLinks(); })
          : command.id === "epub_reading_preferences" ? commandEntry(command, () => openMenu("preferences"), "Typography")
            : commandEntry(command, hint => runAndClose(command.id, hint))),
      commandEntry({ id: "highlight_selection", scope: "epub", label: "Highlight selection", shortcut: "", disabled: !highlights.ready || highlights.pending },
        () => { void highlights.create(closeOverlay); }),
      // Only with something selected, so typing "highlight" is not five rows longer without.
      ...(highlights.ready ? HIGHLIGHT_COLORS.map((color, index) => commandEntry({ id: `highlight_${color}`, scope: "epub", shortcut: String(index + 1), label: `Highlight ${color}`, disabled: highlights.pending },
        () => { void highlights.create(closeOverlay, color); })) : []),
      ...themes.filter(command => command.id !== "back_to_commands").map(command => themeChoice(leaf(command, `Theme: ${command.label}`), command.label!)),
      ...preferenceChoices.map(command => leaf(command)),
      ...chromeEntries,
    ];

    const parsed = parsePaletteQuery(menu === "root" ? query : "");
    let entries: PaletteEntry[];
    let filtered = query.trim().length > 0;
    let emptyMessage = "No match";
    let initialFocus = 0;
    let listKey = `${menu === "preference-field" ? `field:${preferenceField}` : menu}|${query}`;
    if (menu === "root") {
      filtered = isFiltering(parsed);
      if (parsed.kind === "contents") { entries = rankPalette(parsed.text, contentsEntries); if (!parsed.text.trim()) initialFocus = Math.max(0, currentToc); }
      else if (parsed.kind === "marks") { entries = rankPalette(parsed.text, markEntries); emptyMessage = markEntries.length ? "No match" : "No bookmarks"; }
      else if (parsed.kind === "tabs") { entries = []; emptyMessage = "No tabs in this window"; }
      else if (parsed.kind === "help") entries = rankPalette(parsed.text, helpEntries("epub", !!tab).map((entry): PaletteEntry => ({
        row: { key: `help:${entry.id}`, label: entry.label, right: entry.right },
        // A prefix row types its prefix; Percent clears the input and says what to type.
        run: () => { setQuery(entry.prefix ?? ""); if (entry.prefix === null) messages.post("hint", numberHint("epub")); },
      })));
      else if (parsed.kind === "number" || parsed.kind === "percent") entries = [percentEntry(parsed.value)];
      else entries = parsed.text.trim() ? meanings.join(rankRoot(parsed.text, [...rootEntries, ...catalogEntries]), entry => { closeOverlay(); openMeaning(entry); }) : rootEntries;
    } else {
      const lists: Record<Exclude<EpubPaletteScreen, "root" | "highlights">, PaletteEntry[]> = {
        contents: contentsEntries, marks: markEntries, theme: themeEntries, size: sizeEntries,
        view: viewEntries, preferences: preferenceEntries, "preference-field": fieldEntries,
      };
      entries = menu === "highlights" ? highlightEntries(query) : rankPalette(query, lists[menu]);
      if (menu === "contents" && !query.trim()) initialFocus = Math.max(0, currentToc);
      if (menu === "theme" && !query.trim()) initialFocus = Math.max(0, entries.findIndex(entry => entry.row.current));
      if (menu === "marks" && !markEntries.length) emptyMessage = "No bookmarks";
      if (menu === "highlights") {
        if (!highlightItems.length) emptyMessage = "No highlights";
        listKey += `|${highlights.loaded ? "loaded" : "loading"}`;
        const here = query.trim() ? undefined : viewRef.current?.lastLocation?.cfi;
        if (here) initialFocus = openingFocus(highlightItems, ({ record }) => safely((a, b) => compare(collapse(a), collapse(b)), record.anchor.cfi, here) >= 0);
      }
    }
    const names: Record<EpubPaletteScreen, string> = {
      root: "Reader commands", contents: "Choose a chapter", marks: "Bookmarks", highlights: "Highlights", theme: "Document themes",
      size: "Size", view: "View", preferences: "Reading preferences", "preference-field": "Reading preferences",
    };
    const crumbs: Record<EpubPaletteScreen, string> = {
      root: "", contents: "contents", marks: "marks", highlights: "highlights", theme: "theme", size: "size", view: "view",
      preferences: "typography", "preference-field": "typography",
    };
    const listName = menu === "root" && parsed.kind === "contents" ? "Choose a chapter" : menu === "root" && parsed.kind === "marks" ? "Bookmarks"
      : menu === "root" && parsed.kind === "help" ? "Prefixes" : names[menu];
    // Lists of text are one column as wide as the whole list's longest entry.
    const textList = menu === "root" ? (parsed.kind === "contents" ? "contents" : parsed.kind === "marks" ? "marks" : null)
      : menu === "contents" || menu === "marks" || menu === "highlights" ? menu : null;
    const measureRows = textList ? textList === "highlights"
      // Every row is measured with the widest percent, so the column keeps its width as they arrive.
      ? highlightItems.map(({ record, text }) => ({ key: record.id, label: highlightLabel(text).label, right: "100%" }))
      : { contents: contentsEntries, marks: markEntries }[textList].map(entry => entry.row) : undefined;
    return { entries, filtered, emptyMessage, initialFocus, listKey, listName, crumb: crumbs[menu] || undefined,
      kind: textList || entries.some(entry => entry.row.meaning) ? "column" as const : "grid" as const, measureRows };
  }
  // The whole-book percent of each highlight, worked out one at a time from when the list first opens, and kept for this book.
  const latestHighlights = useRef(highlightItems);
  latestHighlights.current = highlightItems;
  useEffect(() => {
    const view = viewRef.current;
    if (!book || !view || overlay !== "commands" || menu !== "highlights") return;
    if (highlightPercents.current.view !== view) highlightPercents.current = { view, known: new Map(), running: false };
    const percents = highlightPercents.current;
    if (percents.running) return;
    percents.running = true;
    void (async () => {
      for (;;) {
        const next = latestHighlights.current.find(({ record }) => !percents.known.has(record.id));
        if (!next || viewRef.current !== view) break;
        const fraction = (await view.getCFIProgress(next.record.anchor.cfi).catch(() => null))?.fraction;
        if (viewRef.current !== view) break;
        percents.known.set(next.record.id, typeof fraction === "number" && fraction >= 0 && fraction <= 1 ? `${Math.round(fraction * 100)}%` : "");
        setPercentsKnown(percents.known.size);
      }
      percents.running = false;
    })();
  }, [book, overlay, menu, highlightItems]);
  // Marks are listed for the ' prefix too, once per opening.
  const marksListed = useRef(false);
  useEffect(() => {
    if (overlay !== "commands") { marksListed.current = false; return; }
    if (menu === "root" && query.trimStart().startsWith("'") && !marksListed.current) { marksListed.current = true; void bookmarkAction("list"); }
  }, [overlay, menu, query]);
  const register = useReaderKeyboard({ readerKind: "epub", documentIdentity: book, overlay, searchReady: searchedQuery === typedQuery(searchQuery), matchCount: matches.length, jumpInput, pageCount: 100, epubLayoutMode: mode }, {
    closePanel, enterPanel, stepPanel, hintKey: hints.key, handoverKey: tab ? handover.take : undefined, closeOverlay, moveMatch, clearSearch, runSearch: () => void runSearch(), goToPage: percent => void goToPercent(percent), reportInvalidPage: setJumpError,
    runCommand, scrollContinuous: (direction, amount, repeat) => { cancelWaiting(); void scrollContinuous(direction, amount, repeat); },
    setOverlay: next => { if (next === "commands") { openMenu("root");return; } highlights.invalidateInvocation(); setOverlay(next); },
    // A tab key takes pictures of this page: what is saved is back on it first.
    forwardTab: tab ? event => { if (!event.kind.startsWith("alt")) endLivePreviews(); forwardTab(event); } : undefined,
  });
  // As a tab, `@` typed in the palette is the shell's tab switcher.
  useEffect(() => {
    if (!tab || overlay !== "commands" || menu !== "root" || parsePaletteQuery(query).kind !== "tabs") return;
    closeOverlay();
    forwardTab({ kind: "switcher" });
  }, [tab, overlay, menu, query]);
  // A tab with a running search or an unfinished highlight must not sleep.
  const busy = searching || highlights.ready || highlights.pending;
  useEffect(() => { if (tab) forwardTab({ kind: "busy", busy }); }, [tab, busy, forwardTab]);
  useEffect(() => {
    if (!tab) return;
    document.addEventListener("pointerdown", noteRead, true);
    document.addEventListener("wheel", noteRead, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", noteRead, true);
      document.removeEventListener("wheel", noteRead, true);
    };
  }, [tab, noteRead]);
  registerRef.current = register;
  useLayoutEffect(() => {
    if (overlay === "search") { searchInput.current?.focus({ preventScroll: true }); searchInput.current?.select(); }
    else if (overlay === "jump") jumpInputRef.current?.focus({ preventScroll: true });
    else if (overlay === null && restoreHostFocus.current) {
      restoreHostFocus.current = false;
      host.current?.focus({ preventScroll: true });
    }
  }, [overlay]);

  useEffect(() => {
    // One reader session per publication open: opening until the saved
    // position is restored, then ready until cleanup closes it. `alive` is the
    // open's operation; it ends as soon as the session starts closing, so the
    // listeners, the checks after uninterruptible awaits and the highlight
    // owner's currency all end with it.
    const session = createReaderSession();
    session.transition("open");
    sessionRef.current = session;
    const alive = session.operation("open");
    let markCommitted = () => {};
    const committed = sessionId ? new Promise<void>(resolve => { markCommitted = resolve; }) : Promise.resolve();
    const untilCommitted = () => guard(alive, committed);
    untilCommittedRef.current = untilCommitted;
    let restoring = true;
    setProgress(null);
    let markProgressKnown = () => {};
    progressKnown.current = new Promise<void>(resolve => { markProgressKnown = resolve; });
    permitSave.current = false;
    scrollStart.current = null;
    let owned: FoliateSession | undefined;
    let view: View | undefined;
    let highlightOwner: ReaderHighlightSession | undefined;
    const registrations = new Map<Document, () => void>();
    const registerDocument = (doc: Document) => {
      for (const [previous, unregister] of registrations) {
        if (!previous.defaultView?.frameElement?.isConnected || previous.defaultView.document !== previous) {
          unregister(); registrations.delete(previous);
        }
      }
      if (doc.URL === "about:blank" || registrations.has(doc)) return;
      const unregister = registerRef.current(doc);
      const inputListeners = new AbortController();
      const noteScroll = (event: Event) => {
        if (event.isTrusted) scrollStart.current = viewRef.current?.lastLocation?.cfi ?? null;
      };
      const unwatchHints = hints.watch(doc);
      selection.watch(doc, inputListeners.signal);
      doc.addEventListener("wheel", noteScroll, { passive: true, signal: inputListeners.signal });
      doc.addEventListener("touchstart", noteScroll, { passive: true, signal: inputListeners.signal });
      // A press on the page closes the panel; on another mark the click that follows replaces it.
      doc.addEventListener("pointerdown", event => {
        const link = (event.target as Element | null)?.closest?.("a[href]");
        if (!link || !isNoteMark(link)) dropPanel();
      }, { capture: true, signal: inputListeners.signal });
      // Fail-safe after Foliate's link routing: a link click nobody handled must
      // never navigate the section frame. Selection, highlights and focus are untouched.
      doc.defaultView?.addEventListener("click", event => {
        if (event.defaultPrevented) return;
        const link = (event.target as Element | null)?.closest?.("a, area");
        if (link && (link.hasAttribute("href") || link.hasAttributeNS("http://www.w3.org/1999/xlink", "href"))) event.preventDefault();
      }, { signal: inputListeners.signal });
      registrations.set(doc, () => { unregister(); unwatchHints(); inputListeners.abort(); restoreFoliateTypography(doc); });
    };
    // The saved position, any snapshot the shell handed over (untrusted) and the
    // global EPUB preferences, requested first so preparation lays out with them.
    const opening = sessionId
      ? invoke<{ position?: unknown; view?: unknown; snapshot?: unknown; idle?: unknown; hints?: unknown; preferences?: unknown; chrome?: unknown } | null>("load_epub_session_position", { sessionId })
      : null;
    opening?.catch(() => {});
    const open = async () => {
      let stored: EpubPreferences | null = null;
      // A saved place or snapshot to go to: the book's start is not laid out first.
      let restorePlace = false;
      if (opening) {
        const result = await guard(alive, opening.then(value => value, () => null));
        if (result?.preferences != null) stored = normalizeEpubPreferences(result.preferences);
        if (result?.chrome != null) adoptChromeSettings(result.chrome);
        restorePlace = result?.position != null || result?.snapshot != null || result?.view != null;
        if (result?.idle != null) setIdleTheme(normalizeIdleSettings(result.idle).theme);
        if (result?.hints != null) setCommandsSeen(normalizeHints(result.hints).commandsSeen);
        const opened = result as { name?: unknown } | null;
        if (typeof opened?.name === "string") setTab({ name: opened.name });
      }
      if (stored) { loadedPreferences.current = stored; setPreferences(stored); }
      if (prepared) owned = prepared;
      else if (sessionId) {
        // The publication comes from this book's own origin, served only to this reader (item 9B).
        const bytes = await guard(alive, fetch("/publication", { cache: "no-store", signal: alive }).then(response => {
          if (!response.ok) throw new Error(`Publication unavailable (${response.status})`);
          return response.arrayBuffer();
        }));
        owned = await prepareFoliateSession(new File([bytes], "publication.epub", { type: "application/epub+zip" }), alive, stored ?? DEFAULT_EPUB_PREFERENCES, { start: !restorePlace });
      }
      if (!owned || alive.aborted) return;
      view = owned.view;
      // A chapter's overlay is attached right after this event.
      view.addEventListener("create-overlay", () => queueMicrotask(() => syncMarksRef.current()), { signal: alive });
      viewRef.current = view;
      host.current = owned.surface;
      owned.root.inert = false;
      owned.root.style.opacity = "";
      owned.root.style.pointerEvents = "";
      setMounted(owned);
      const { book: opened } = owned;
      void coverHue(() => opened.getCover?.() ?? Promise.resolve(null)).then(found => { if (!alive.aborted) setHue(found); });
      view.renderer.addEventListener("scroll", () => { if (selection.current()) selection.update(); }, { signal: alive });
      view.addEventListener("external-link", event => event.preventDefault(), { signal: alive });
      view.addEventListener("load", event => {
        if (!alive.aborted) registerDocument((event as CustomEvent<{ doc: Document }>).detail.doc);
      }, { signal: alive });
      for (const { doc } of view.renderer.getContents()) registerDocument(doc);
      view.addEventListener("link", event => {
        event.preventDefault();
        const { a, href } = (event as CustomEvent<{ a: Element; href: string }>).detail;
        if (isNoteMark(a)) void openNote(a, href);
        else void navigate(href, true);
      }, { signal: alive });
      const statusLabel = createFoliateStatusLabeler(view);
      statusLabelRef.current = statusLabel;
      const updateLocation = (event?: Event) => {
        if (alive.aborted || !view?.lastLocation) return;
        const current = view.lastLocation;
        const live = view.renderer.getContents();
        for (const { doc } of live) registerDocument(doc);
        selection.update();
        setLocation(statusLabel(current.cfi));
        const progressOperation = session.operation("progress");
        const currentView = view;
        void currentView.getCFIProgress(current.cfi).catch(() => null).then(result => {
          if (progressOperation.aborted || viewRef.current !== currentView) return;
          const fraction = result?.fraction;
          setProgress(typeof fraction === "number" && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1 ? fraction : null);
          markProgressKnown();
        });
        const reason = (event as CustomEvent<{ reason: string | null }> | undefined)?.detail.reason;
        // The panel goes when the page moves, not when a late picture or font lays the same page out again.
        if (event && reason !== "anchor" && current.cfi !== notePlace.current) { dropPanel(); hints.drop(true); }
        else { checkHints(); notePlace.current = current.cfi; }
        const navigated = event && !restoring && (reason === "navigation" || reason === "page" || reason === "snap"
          || reason === "scroll" || reason === null || (scrollStart.current && current.cfi !== scrollStart.current));
        if (navigated) {
          permitSave.current = true;
          scrollStart.current = null;
        }
        // Once navigation permits saving, reflow/resize relocations must keep
        // the durable position aligned with the same first-visible CFI.
        if (event && !restoring) queuePosition(view);
      };
      view.renderer.addEventListener("relocate", updateLocation, { signal: alive });
      view.renderer.addEventListener("scroll", checkHints, { signal: alive });
      let saved: unknown = null;
      let snapshot: ReaderSnapshot | null = null;
      let storedView: unknown = null;
      let positionWarning = "";
      try {
        if (opening) {
          const result = await opening;
          saved = result?.position ?? null;
          storedView = result?.view;
          const parsed = result?.snapshot == null ? null : parseReaderSnapshot(result.snapshot);
          snapshot = parsed?.format === "epub" ? parsed : null;
        } else saved = canonicalPath ? await loadEpubReadingPosition(canonicalPath) : null;
      } catch (error) {
        positionWarning = `Position storage unavailable: ${error}. Opening at start; existing position retained.`;
      }
      if (alive.aborted) return;
      // A snapshot replaces the saved position; its flow applies before restore
      // so the position resolves in the layout it was captured in.
      if (snapshot?.position.kind === "epub") saved = { cfi: snapshot.position.cfi, cfiModel: snapshot.position.cfiModel };
      // The tab's snapshot wins, then how the book was last shown, then the default.
      const shownAs = snapshot?.view ?? parseReaderView("epub", storedView);
      const restoredFlow = shownAs?.kind === "epub" ? shownAs.flow : null;
      if (restoredFlow) {
        const flow = restoredFlow === "continuous" ? "scrolled" : "paginated";
        if (view.renderer.getAttribute("flow") !== flow) view.renderer.setAttribute("flow", flow);
      }
      permitSave.current = false;
      if (saved !== null) {
        try {
          if (!saved || typeof saved !== "object" || !("cfi" in saved) || typeof saved.cfi !== "string"
            || !/^epubcfi\(.+\)$/.test(saved.cfi)) throw Error("Invalid saved location");
          if ("cfiModel" in saved && saved.cfiModel !== "foliate-html-v1") throw Error("Unsupported CFI model");
          if (!("cfiModel" in saved) && !await owned.isLegacyCfiCompatible(saved.cfi)) throw Error("Legacy document structure changed");
          if (alive.aborted) return;
          const past = snapshot?.position.kind === "epub" ? snapshot.position.past : undefined;
          const at = past?.layout === JSON.stringify(layoutOf(view)) ? view.resolveCFI(saved.cfi) : null;
          // A woken tab comes back to the pixel, a book opened again to its passage.
          if (at) await view.renderer.goTo({ ...at, offset: past!.offset });
          const restored = at ?? await view.goTo(saved.cfi);
          if (alive.aborted) return;
          if (!restored) throw Error("Unresolved location");
          const targetDocument = view.renderer.getContents().find(({ index }) => index === restored.index)?.doc;
          if (!targetDocument || !restored.anchor) throw Error("Missing saved passage");
          const target = restored.anchor(targetDocument);
          const node = target && "startContainer" in target ? target.startContainer : target;
          if (!node || !(targetDocument.body ?? targetDocument.documentElement).contains(node)) throw Error("Unresolved saved passage");
          messages.clear("opening");
        } catch {
          if (alive.aborted) return;
          await view.init({ showTextStart: true });
          if (alive.aborted) return;
          messages.clear("opening");
          messages.post("position", failure("Saved EPUB position could not be restored. Original retained until you navigate."), null);
        }
      } else {
        // Opened without its start laid out (a place was expected, then none was usable).
        if (!view.lastLocation) { await view.init({ showTextStart: true }); if (alive.aborted) return; }
        messages.clear("opening");
        messages.post("position", positionWarning ? failure(positionWarning) : null, null);
      }
      if (!alive.aborted) {
        restoring = false;
        session.transition("commit");
        // Same render as setBook, so the layout effect applies the restored flow.
        if (restoredFlow) setMode(restoredFlow);
        savedFlow.current = restoredFlow ?? "paged";
        setBook(owned.book);
        updateLocation();
        // Rerun a restored search without navigating: the restored position wins.
        if (snapshot?.search) { setSearchQuery(snapshot.search.query); void runSearchRef.current(snapshot.search); }
        if (sessionId) {
          // The shell's lifecycle messages for this reader only:
          // "committed" (R3) releases waiting highlight and bookmark transactions;
          // "shown:<token>", "whisper" and "keys:<json>" go to lifecycleMessageRef;
          // "retire" (R5) drains queued position saves (bounded by closeWithin's
          // timeout), then closes the session ourselves.
          const lifecycle = new Channel<string>(message => {
            if (message === "committed") { markCommitted(); return; }
            if (message.startsWith("shown:") || message === "whisper" || message.startsWith("keys:")) { lifecycleMessageRef.current(message); return; }
            if (message !== "retire") return;
            // Snapshot first, then drain only saves already queued; start no new
            // ones. The snapshot goes to the shell only if the drain completed.
            const retiring = view ? captureSnapshot(view) : null;
            permitSave.current = false;
            void closeWithin(session, () => writeQueue.current)
              .then(({ outcome }) => invoke("close_epub_session", { sessionId, snapshot: outcome === "drained" ? retiring : null }))
              .catch(() => { /* The shell already retired this session after its timeout. */ });
          });
          await guard(alive, invoke("ready_epub_session", { sessionId, error: null, lifecycle }));
        }
        const publication = owned;
        const ownedView = view;
        highlightOwner = createHighlightSession({
          format: "epub", sessionId, beforeTransaction: untilCommitted,
          current: () => !alive.aborted && viewRef.current === ownedView && publication.view === ownedView
            && publication.root.isConnected && publication.book === ownedView.book,
          capture: async guard => {
            const selected = ownedView.renderer.getContents().filter(({ doc }) => {
              const selection = doc.getSelection();
              return selection && !selection.isCollapsed && selection.rangeCount > 0;
            });
            if (selected.length !== 1 || !registrations.has(selected[0].doc)) return unavailable("No single live publication selection");
            const doc = selected[0].doc;
            const excerpt = doc.getSelection()!.toString();
            const result = await captureEpubSelection(ownedView, doc, () => guard() && registrations.has(doc));
            return result.status === "resolved" ? { status: "resolved", value: { excerpt, anchor: result.value } } : result;
          },
          resolve: async (anchor, guard) => {
            if (anchor.model !== "epub-cfi-range-v1") return unavailable("Wrong document format");
            return resolveEpubAnchor(ownedView, anchor, guard);
          },
        });
        highlightSessionRef.current = highlightOwner;setHighlightOwner(highlightOwner);
      }
    };
    void open().catch(error => {
      if (!alive.aborted) {
        session.transition("fail");
        messages.post("opening", failure(`Cannot open publication: ${error}`), null);
        if (sessionId) void invoke("ready_epub_session", { sessionId, error: String(error) });
      }
    });
    return () => {
      // Closing aborts `alive`, search (returning its iterator) and progress at
      // once. Nothing is drained here: saving before retirement (R5) is App-owned.
      void closeWithin(session, () => {});
      if (sessionRef.current === session) sessionRef.current = null;
      highlightOwner?.retire();
      if (highlightSessionRef.current === highlightOwner) highlightSessionRef.current = null;
      bookmarks.retire();
      dropPanel();
      notesFile.current = null;
      for (const unregister of registrations.values()) unregister();
      viewRef.current = null;
      if (!prepared) owned?.dispose();
      host.current = null;
    };
  }, [sessionId, canonicalPath, prepared]);


  useEffect(() => {
    const view = viewRef.current;
    if (!book || !view) return;
    if (!sessionId) saveEpubPreferences(preferences);
    else if (preferences !== loadedPreferences.current) {
      loadedPreferences.current = preferences;
      persistSessionPreferences(sessionId, preferences);
    }
  }, [preferences, mode, book, sessionId, originalShown]);
  // Drawn apart from the save above, so a theme that is only shown never reaches it.
  const drawnTheme = themeShown ?? (originalShown ? "original" : preferences.theme);
  useEffect(() => {
    const view = viewRef.current;
    if (book && view) applyFoliatePreferences(view, { ...preferences, theme: drawnTheme }, mode);
  }, [preferences, mode, book, drawnTheme]);
  // After the preferences: the marks fit the colour now under the text.
  const marks: SearchMarks | null = (overlay === "search" || stepped) && matches.length ? { matches, active: activeMatch } : null;
  syncMarksRef.current = () => { if (viewRef.current) syncSearchMarks(viewRef.current, marks, backdrop); };
  useLayoutEffect(() => syncMarksRef.current(), [found, overlay, stepped, book]);
  useEffect(() => syncMarksRef.current(), [preferences, mode, drawnTheme]);
  // Paged or Continuous is kept for this book, once changed: queued with the
  // position saves, so retirement waits for it too.
  useEffect(() => {
    if (!sessionId || !book || savedFlow.current === null || savedFlow.current === mode) return;
    savedFlow.current = mode;
    writeQueue.current = writeQueue.current.catch(() => {})
      .then(() => invoke<void>("save_epub_session_view", { sessionId, view: { kind: "epub", flow: mode } }))
      .catch((error: unknown) => console.warn("How this book is shown was not saved", error));
  }, [mode, book, sessionId]);
  useEffect(() => {
    if (overlay !== "commands" || commandsSeen) return;
    setCommandsSeen(true);
    if (tab) forwardTab({ kind: "commands_seen" });
  }, [overlay, commandsSeen, tab, forwardTab]);

  const excerpt = matches[activeMatch]?.excerpt;
  const snippet = excerpt ? `${excerpt.pre}${excerpt.match}${excerpt.post}` : "";
  const backdrop = DOCUMENT_THEMES.find(theme => theme.id === (retained ? applied.theme : drawnTheme))?.background ?? "#fff";
  // With the panel, in the same frame: the mark it belongs to.
  const notedLink = panel?.kind === "note" ? panel.link : null;
  useLayoutEffect(() => { if (viewRef.current) syncNoteMark(viewRef.current, notedLink, backdrop); }, [notedLink, backdrop]);
  // As a tab, the shell draws the footer over this reader, as over a PDF, from
  // the location sent here; this footer shows only while it has something of
  // its own (search, a message, the palette).
  // The book's own title, for its tab's name (the shell's and this footer).
  const title = useMemo(() => bookTitle(book?.metadata?.title), [book]);
  const shownTitle = tab ? { name: tab.name, title } : title ? { name: title, title } : null;
  // Sent each time it is shown: the shell may not have known this reader before.
  useEffect(() => {
    if (tab && title && shownCount > 0) forwardTab({ kind: "title", title });
  }, [tab, title, shownCount, forwardTab]);
  // Its colour, before it says it is ready, so the shell's footer changes with the page.
  useEffect(() => {
    if (tab && hue !== undefined && shownCount > 0) forwardTab({ kind: "tint", hue });
  }, [tab, hue, shownCount, forwardTab]);
  // Its cover for the Ctrl+Tab tile, read once after it was first shown, when idle.
  const coverSent = useRef(false);
  useEffect(() => {
    if (!tab || !book || shownCount === 0 || coverSent.current) return;
    const target = thumbSize(currentChromeSize() / DEFAULT_CHROME_SIZE, window.devicePixelRatio || 1).height;
    const timer = window.setTimeout(() => {
      coverSent.current = true;
      void readCover(() => book.getCover?.() ?? Promise.resolve(null), target)
        .then(cover => forwardTab(cover ? { kind: "cover", ...cover } : { kind: "no_cover" }));
    }, COVER_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [tab, book, shownCount, forwardTab]);
  // With a word selected this footer shows, for its `definition`: the shell's has none.
  const colorsShown = overlay === null && !panel && !hints.showing;
  const wordSelected = useSelectedWord(selection) && colorsShown;
  // And while its entry shows: the shell's would come under the pointer that clicked `definition`, and take the keyboard, Escape with it.
  const wordFooter = wordSelected || panel?.kind === "word";
  const ownFooter = overlay !== null || messages.any || searchAsked || wordFooter;
  const percent = progress === null ? null : Math.round(progress * 100);
  useEffect(() => {
    if (!tab) return;
    const event = { kind: "location" as const, progress: percent, own_footer: ownFooter, input: overlay !== null };
    const json = JSON.stringify(event);
    if (json === locationSent.current) return;
    locationSent.current = json;
    forwardTab(event);
  }, [tab, percent, ownFooter, overlay, shownCount, forwardTab]);
  useLayoutEffect(() => {
    if (!mounted) return;
    mounted.root.dataset.nightMode = effectiveNightMode ? "true" : "false";
    mounted.surface.style.background = backdrop;
    mounted.surface.setAttribute("aria-busy", String(!book));
  }, [mounted, effectiveNightMode, backdrop, book]);
  // The footer and the palette: the book's colour, or the idle metal, as the shell has it (chromeVariables).
  useLayoutEffect(() => {
    if (!mounted) return;
    for (const [name, value] of Object.entries(chromeVariables(hue ?? null, idleTheme))) mounted.chrome.style.setProperty(name, value);
  }, [mounted, hue, idleTheme]);
  if (!mounted) return <main className="clio-app foliate-reader" aria-label="EPUB reader"><p role="status">{messages.shown && messageText(messages.shown.message)}</p></main>;
  return createPortal(<>
    {/* As a tab with nothing of its own here, the shell's same footer lies over this one, which is
        always drawn: whichever of the two webviews draws first, the footer is never empty. */}
    <ReaderFooter className="epub-status" label="EPUB reading status" live="off"
      overlay={overlay} commandsHint={!commandsSeen} onCommands={() => openMenu("root")}
      // With an input open (the palette, search) no tab list: it would take the keyboard from the input. Nor over `definition`, which it would hide.
      onPointerEnter={tab && overlay === null && !wordFooter ? () => forwardTab({ kind: "footer_hover", inside: true }) : undefined}
      onPointerLeave={tab ? () => forwardTab({ kind: "footer_hover", inside: false }) : undefined}
      title={{ className: "epub-status__title", text: shownTitle && tabShortTitle(shownTitle), full: shownTitle ? tabFullTitle(shownTitle) : undefined }}
      place={<span className="status-page">{percentPlace(percent)}</span>}
      search={{ inputRef: searchInput, value: searchQuery, onChange: value => {
        setSearchQuery(value);
        stoppedSearch.current = null;
        dropSearch();
      } }}
      searchStatus={searchStatus(searchState)}
      jump={{ inputRef: jumpInputRef, value: jumpInput, onChange: value => { setJumpInput(value); setJumpError(""); },
        label: "Percent of the book", range: "0–100 %", error: jumpError }}
      message={messages.shown} said={messages.said} note={messages.besideInput}
      keyHint={<DefinitionKey watch={selection} shown={colorsShown} onRun={() => runCommand("look_up_word")} />} />
    {overlay === "search" && snippet && <div className="visually-hidden" role="status">{snippet}</div>}
    <TextPanel contentKey={panel?.id} lastLine={panel?.kind === "word" ? "esc" : `${panel?.others ? "f next · F previous · " : ""}↵ go to note · esc`} maxShare={panel?.kind === "word" ? 0.4 : 0.5} avoid={panel?.avoid}
      announce={panel?.kind === "word" ? announcement(panel.entry) : undefined} onClose={() => dropPanel()}>
      {panel?.kind === "word" ? <DictionaryEntry entry={panel.entry} /> : panel && panel.note.paragraphs.map((text, index) => <p key={index} dir="auto">
        {index === 0 && panel.note.mark !== null && <span className="text-panel-dim">{panel.note.mark} </span>}{text}</p>)}
    </TextPanel>
    <HighlightPanel watch={selection} shown={colorsShown} onRun={runCommand}
      page={() => {
        const selected = viewRef.current?.renderer.getContents().find(({ doc }) => doc.getSelection()?.isCollapsed === false);
        return { ground: selected ? backgroundOf(selected.doc, backdrop) : backdrop };
      }} />
    {hints.element}
    {palette && <ReaderCommandPalette
      rows={palette.entries.map(entry => entry.row)} listKey={palette.listKey} initialFocus={palette.initialFocus}
      query={query} onQueryChange={value => { setSelectedMarks(new Set()); setQuery(value); }}
      crumb={palette.crumb} onBack={menu === "root" ? undefined : menuBack} onClose={closeOverlay}
      onRun={(_row, index) => palette.entries[index]?.run()}
      onArrow={previewing === null ? undefined : index => { const show = palette.entries[index]?.show; if (show) show(); else showTheme(null); }} filtered={palette.filtered}
      kind={palette.kind} measureRows={palette.measureRows}
      ariaLabel={palette.listName} inputLabel={`Filter ${palette.listName.toLowerCase()}`} emptyMessage={palette.emptyMessage}
      feedback={messages.inPalette}
      onListKey={(event, row) => {
        return highlightsList ? highlights.listKey(event.nativeEvent, row?.key) : markList && bookmarkListKey(event.nativeEvent, row?.key, bookmarkAction);
      }}
      keys={highlightsList ? HIGHLIGHT_LIST_KEYS : markList ? MARK_LIST_KEYS : previewing !== null ? PREVIEW_LIST_KEYS : menu === "root" && !query ? ROOT_KEYS : undefined}
      placeholder={menu === "root" ? rootPlaceholder("epub", !!tab) : undefined} />}
  </>, mounted.chrome);
}
