import { useHighlights } from "../reader/useHighlights";
import { mountEpubHighlights } from "../reader/highlightRendering";
import { createHighlightSession } from "../reader/highlightSession";
import type { ReaderHighlightSession } from "../reader/highlightSession";
import { captureEpubSelection, resolveEpubAnchor } from "./selectionAnchors";
import { unavailable } from "../reader/highlightAnchors";
import { useBookmarks, bookmarkChooserKey } from "../reader/useBookmarks";
import { bookmarkRows } from "./bookmarks";
import { commandLineMatches, useClioIndex } from "../reader/clioIndex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { loadEpubReadingPosition, saveEpubReadingPosition } from "../platform/readingPosition";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { View, Book, SearchMatch, SearchIterator, TOCItem } from "foliate-js/view.js";
import { applyFoliatePreferences, foliatePreferenceRetention, prepareFoliateSession, restoreFoliateTypography } from "./foliateSession";
import type { FoliateSession } from "./foliateSession";
import { createFoliateStatusLabeler } from "./foliateStatus";
import { clampSearchActive, parseReaderSnapshot } from "../reader/snapshot";
import type { ReaderSnapshot } from "../reader/snapshot";
import { Overlayer } from "foliate-js/overlayer.js";
import { DEFAULT_EPUB_PREFERENCES, loadEpubPreferences, normalizeEpubPreferences, saveEpubPreferences } from "./preferences";
import type { EpubPreferences } from "./preferences";
import { persistSessionPreferences } from "./sessionPreferences";
import { DOCUMENT_THEMES } from "../reader/appearance";
import { applyEpubPreferenceCommand, commandTheme, epubPreferenceCommands, epubPreferenceMenuCommands, searchableReaderCommands, themeCommands } from "../reader/appearanceCommands";
import type { EpubPreferenceField } from "../reader/appearanceCommands";
import { getEpubCommandStates } from "../reader/commandState";
import { EPUB_READER_COMMANDS, filterReaderCommands, useReaderKeyboard } from "../reader/interactions";
import type { ReaderCommand, ReaderCommandId, ReaderOverlay } from "../reader/interactions";
import { ReaderCommandPalette } from "../reader/ReaderCommandPalette";
import { useNavigationHistory } from "../reader/navigationHistory";
import { closeWithin, createReaderSession, guard, onAbort } from "../reader/session";
import type { ReaderSession } from "../reader/session";
import "../reader/Reader.css";
import "../reader/ReaderStatus.css";
import "../App.css";
import "./FoliateReader.css";

type Props = { sessionId?: string; canonicalPath?: string | null; prepared?: FoliateSession; onClose?: () => void; onOpenDocument?: () => void; nightMode?: boolean; onToggleNightMode?: () => void };
export function FoliateReader({ sessionId, canonicalPath, prepared, onClose, onOpenDocument, nightMode, onToggleNightMode }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const viewRef = useRef<View | null>(null);
  const highlightSessionRef = useRef<ReaderHighlightSession | null>(null);
  const [highlightOwner,setHighlightOwner]=useState<ReaderHighlightSession|null>(null);
  const highlights=useHighlights(highlightOwner);
  useEffect(()=>{
    if(!highlightOwner)return;
    return viewRef.current ? mountEpubHighlights(viewRef.current,highlights.records,highlightOwner) : undefined;
  },[highlightOwner,highlights.records]);

  const keyboardMovement = useRef<View | null>(null);
  const [book, setBook] = useState<Book | null>(null);
  const [mounted, setMounted] = useState<FoliateSession | null>(null);
  const [message, setMessage] = useState("Opening publication…");
  const [location, setLocation] = useState("");
  const [nativeNightMode, setNativeNightMode] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const effectiveNightMode = nightMode ?? nativeNightMode;
  const [progress, setProgress] = useState<number | null>(null);
  // A session reader (its own window, roadmap item 10C) never touches
  // localStorage: its preferences come from the Rust store with its opening and
  // are saved through its session. Other readers keep this window's storage.
  const [preferences, setPreferences] = useState<EpubPreferences>(() => sessionId ? DEFAULT_EPUB_PREFERENCES : loadEpubPreferences());
  // The value last loaded, never written back: opening must not save.
  const loadedPreferences = useRef<EpubPreferences>(preferences);
  const [mode, setMode] = useState<"paged" | "continuous">("paged");
  const [overlay, setOverlay] = useState<ReaderOverlay>(null);
  const index = useClioIndex();
  const [menu, setMenu] = useState<"root" | "marks" | "toc" | "appearance" | "preferences" | "preference-field">("root");
  const [preferenceField, setPreferenceField] = useState<EpubPreferenceField>("fontScale");
  const [query, setQuery] = useState("");
  const [commandIndex, setCommandIndex] = useState(0);
  const statusLabelRef = useRef<(cfi: string) => string>(() => "EPUB");
  const bookmarks = useBookmarks({
    identity: sessionId ?? prepared ?? canonicalPath,
    onMessage: (text, previous) => setMessage(current => previous === undefined || current === previous ? text : current),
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
  const { records: bookmarkRecords, selected: selectedMarks, setSelected: setSelectedMarks,
    feedback: bookmarkFeedback, setFeedback: setBookmarkFeedback, action: bookmarkAction } = bookmarks;
  const [searchQuery, setSearchQuery] = useState("");
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [activeMatch, setActiveMatch] = useState(-1);
  const [searching, setSearching] = useState(false);
  const sessionRef = useRef<ReaderSession | null>(null);
  // Resolves once the shell commits this reader's native session (R3); rejects
  // when the reader session ends first.
  const untilCommittedRef = useRef<() => Promise<void>>(() => Promise.resolve());
  const searchIterator = useRef<SearchIterator | null>(null);
  const permitSave = useRef(false);
  const writeQueue = useRef(Promise.resolve());
  const registerRef = useRef<(doc: Document) => () => void>(() => () => {});
  const activeCfi = useRef<string | null>(null);
  // The query of the last search run (results belong to it), for snapshots.
  const searchedRef = useRef("");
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
    }).catch(error => {
      if (viewRef.current === view) setMessage(`Position not saved: ${error}`);
    });
  };
  const turnPage = async (direction: number, distance?: number) => {
    const view = viewRef.current;
    if (!view) return;
    const before = view.lastLocation?.cfi;
    if (direction > 0) await view.next(distance);
    else await view.prev(distance);
    if (viewRef.current === view && view.lastLocation?.cfi !== before) {
      permitSave.current = true;
      queuePosition(view);
    }
  };
  const scrollContinuous = async (direction: number, amount: "line" | "page", repeat: boolean) => {
    const view = viewRef.current;
    if (!view || mode !== "continuous" || keyboardMovement.current === view) return;
    keyboardMovement.current = view;
    const renderer = view.renderer;
    const animated = renderer.getAttribute("animated");
    renderer.toggleAttribute("animated", !window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    try {
      // Foliate owns distances, animation completion and adjacent-section turns.
      // Drop repeat input while moving; never queue another destination.
      // Keep taps fine; accepted native repeats cover four lines per animation.
      await turnPage(direction, amount === "line" ? (repeat ? 160 : 40) : undefined);
    } finally {
      if (animated === null) renderer.removeAttribute("animated");
      else renderer.setAttribute("animated", animated);
      if (keyboardMovement.current === view) keyboardMovement.current = null;
    }
  };

  // Back/forward (Alt+Left/Right) over the places this reader jumped from:
  // first-visible CFIs, for this Book only. Foliate's own view.history is unused.
  const navigationHistory = useNavigationHistory<string>((a, b) => a === b);
  /**
   * Goes to a target. A jump (`record`) remembers where reading was: true
   * records the place just left, a CFI records that place instead.
   */
  const navigate = async (target: string | number, record: boolean | string = false) => {
    const view = viewRef.current;
    if (!view) return;
    const before = view.lastLocation?.cfi;
    const resolved = await view.goTo(target);
    if (resolved && viewRef.current === view && view.lastLocation?.cfi !== before) {
      const origin = typeof record === "string" ? record : record ? before : undefined;
      if (origin) navigationHistory.record(origin);
      permitSave.current = true;
      queuePosition(view);
    }
  };
  // Jumps belong to one Book: opening another forgets them.
  useEffect(() => { navigationHistory.clear(); }, [book, navigationHistory.clear]);
  const moveThroughHistory = (direction: "back" | "forward") => {
    const here = viewRef.current?.lastLocation?.cfi;
    if (!here) return;
    const target = direction === "back" ? navigationHistory.back(here) : navigationHistory.forward(here);
    if (target) void navigate(target);
  };
  const moveMatch = (direction: number) => {
    if (!matches.length) return;
    const index = (activeMatch + direction + matches.length) % matches.length;
    setActiveMatch(index);
    void navigate(matches[index].cfi);
  };
  /**
   * Runs the search box's query; a restored search (`restore`) reruns a
   * snapshot's query and selects its clamped active match without navigating.
   */
  const runSearchRef = useRef<(restore?: { query: string; active: number }) => Promise<void>>(async () => {});
  // Snapshot inputs read outside render (the retire message).
  const snapshotStateRef = useRef({ mode: "paged" as "paged" | "continuous", activeMatch: -1, matchCount: 0 });
  /** This reader's ReaderSnapshot; null when its position cannot be read (no guess). */
  const captureSnapshot = (view: View): ReaderSnapshot | null => {
    const cfi = view.lastLocation?.cfi;
    if (!cfi) return null;
    const state = snapshotStateRef.current;
    return parseReaderSnapshot({
      version: 1, format: "epub",
      position: { kind: "epub", cfi, cfiModel: "foliate-html-v1" },
      view: { kind: "epub", flow: state.mode },
      ...(searchedRef.current && state.matchCount ? { search: { query: searchedRef.current, active: Math.max(0, state.activeMatch) } } : {}),
    });
  };
  const runSearch = async (restore?: { query: string; active: number }) => {
    const view = viewRef.current;
    const session = sessionRef.current;
    if (!view || !session) return;
    const query = restore?.query ?? searchQuery;
    // One history entry per search: where reading was when it ran.
    const origin = restore ? undefined : view.lastLocation?.cfi;
    // The latest search (or query edit) wins; a superseded search unwinds at
    // its next await instead of resetting or restarting the newer one (R4).
    const signal = session.operation("search");
    try {
      await guard<unknown>(signal, searchIterator.current?.return("done") ?? Promise.resolve());
      if (view !== viewRef.current) return;
      view.clearSearch();
      if (activeCfi.current) await guard(signal, view.deleteAnnotation({ value: activeCfi.current }));
      activeCfi.current = null;
      setMatches([]); setActiveMatch(-1);
      searchedRef.current = query.trim() ? query : "";
      if (!query.trim()) { setSearching(false); return; }
      setSearching(true);
      const iterator = view.search({ query });
      searchIterator.current = iterator;
      onAbort(signal, () => iterator.return("done"));
      const found: SearchMatch[] = [];
      for await (const result of iterator) {
        if (signal.aborted || view !== viewRef.current) return;
        if (typeof result === "object") {
          if ("subitems" in result) found.push(...result.subitems);
          else if ("cfi" in result) found.push(result);
          setMatches([...found]);
        }
      }
      if (restore) { if (found.length) setActiveMatch(clampSearchActive(restore.active, found.length)); }
      else if (found.length) { setActiveMatch(0); await navigate(found[0].cfi, origin ?? false); }
    } catch (error) { if (!signal.aborted) setMessage(String(error)); }
    finally { if (!signal.aborted) setSearching(false); }
  };
  runSearchRef.current = runSearch;
  snapshotStateRef.current = { mode, activeMatch, matchCount: matches.length };
  const closeOverlay = () => {
    highlights.discard();
    setBookmarkFeedback(""); setSelectedMarks(new Set()); index.reset(); setOverlay(null); setQuery(""); setMenu("root");
    restoreHostFocus.current = true;
  };
  const openMenu = async (next: typeof menu, selectedIndex = commandIndex, focusIndex = 0) => {
    if(next === "root" && overlay !== "commands" && !await highlights.prepare()) return;
    setSelectedMarks(new Set());
    if (next !== "root") setBookmarkFeedback("");
    index.clearSequence();
    if (overlay === "commands" && next !== "root") index.history.current.push({ screen: menu === "preference-field" ? `field:${preferenceField}` : menu, query, index: selectedIndex, mode: index.mode });
    else if (next === "root") index.reset();
    setMenu(next); setQuery(""); setCommandIndex(focusIndex); setOverlay("commands");
  };
  const runCommand = (id: ReaderCommandId) => {
    if (id !== "highlight_selection") highlights.invalidateInvocation();
    const view = viewRef.current;
    switch (id) {
      case "highlight_selection": void highlights.create(); break;
      case "next_page": void turnPage(1); break;
      case "previous_page": void turnPage(-1); break;
      case "open_document":
        if (sessionId) void invoke("request_epub_open", { sessionId });
        else onOpenDocument?.();
        break;
      case "next_chapter": case "previous_chapter": {
        if (!view?.lastLocation) break;
        // Spread ownership can differ from the first-visible reading location.
        const current = view.resolveCFI(view.lastLocation.cfi).index;
        const direction = id === "next_chapter" ? 1 : -1;
        let next = current + direction;
        while (book && next >= 0 && next < book.sections.length && book.sections[next].linear === "no") next += direction;
        if (book && next >= 0 && next < book.sections.length) void navigate(next);
        break;
      }
      case "mark_location": void bookmarkAction("add"); break;
      case "show_bookmarks": openMenu("marks"); void bookmarkAction("list"); break;
      case "go_to_chapter": openMenu("toc", commandIndex, Math.max(0, currentToc)); break;
      case "history_back": moveThroughHistory("back"); break;
      case "history_forward": moveThroughHistory("forward"); break;
      case "document_appearance": openMenu("appearance"); break;
      case "epub_reading_preferences": openMenu("preferences"); break;
      case "paged_layout": setMode("paged"); break;
      case "continuous_layout": setMode("continuous"); break;
      case "search": highlights.invalidateInvocation(); setOverlay("search"); break;
      case "next_item": moveMatch(1); break;
      case "previous_item": moveMatch(-1); break;
      case "close_document":
        highlightSessionRef.current?.retire();
        if (sessionId) void writeQueue.current.finally(() => invoke("close_epub_session", { sessionId }));
        else onClose?.();
        break;
      case "toggle_night_mode":
        if (onToggleNightMode) onToggleNightMode();
        else setNativeNightMode(current => !current);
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
  const applied = retained ? DEFAULT_EPUB_PREFERENCES : preferences;
  const themes = themeCommands("epub", applied.theme, preferences.theme, retained ? `Saved — ${retained.toLowerCase()} retained` : undefined);
  const preferenceChoices = epubPreferenceCommands(preferences, applied, retained);
  const root: ReaderCommand[] = EPUB_READER_COMMANDS.map(command => mode === "continuous" && (command.id === "next_page" || command.id === "previous_page")
    ? { ...command, label: command.id === "next_page" ? "Next screen" : "Previous screen" }
    : command.id === "history_back" ? { ...command, disabled: !navigationHistory.canGoBack }
    : command.id === "history_forward" ? { ...command, disabled: !navigationHistory.canGoForward } : command);
  root.splice(2, 0, { id: "search", scope: "epub", label: "Search document", shortcut: "/ · Ctrl+F" });
  if (matches.length) root.splice(3, 0,
    { id: "next_item", scope: "epub", label: "Next search match", shortcut: "Enter in search" },
    { id: "previous_item", scope: "epub", label: "Previous search match", shortcut: "Shift+Enter in search" });
  const defaults: ReaderCommand[] = [
    { ...root.find(c => c.id === "open_document")!, label: "open" },
    { ...root.find(c => c.id === "search")!, label: "search" },
    { ...root.find(c => c.id === "go_to_chapter")!, label: "chapter" },
    { id: mode === "paged" ? "continuous_layout" : "paged_layout", key: "index-layout", scope: "epub", shortcut: "", label: "layout", state: { active: false, text: mode === "paged" ? "Paged" : "Continuous" } },
    { ...root.find(c => c.id === "document_appearance")!, label: "theme", state: { active: false, text: DOCUMENT_THEMES.find(t => t.id === applied.theme)?.label ?? "Original" } },
    { ...root.find(c => c.id === "epub_reading_preferences")!, label: "typography" },
  ];
  const catalog = index.mode === "command" ? searchableReaderCommands([...root, defaults[3]!, {id:"highlight_selection",scope:"epub",label:"Highlight selection",shortcut:"",disabled:!highlights.ready||highlights.pending}], [themes, preferenceChoices], "*") : menu === "marks" ? bookmarkRows(bookmarkRecords).map(row => ({ id: "select_bookmark" as const, scope: "epub" as const, key: row.key, label: row.label, value: row.cfi, shortcut: row.cfi ? "" : "Unavailable" })) : menu === "toc" ? tocCommands
    : menu === "appearance" ? themes : menu === "preferences" ? epubPreferenceMenuCommands(preferences, applied, retained)
    : menu === "preference-field" ? epubPreferenceCommands(preferences, applied, retained, preferenceField)
    : index.mode === "normal" ? defaults
    : searchableReaderCommands([...root, defaults[3]!, {id:"highlight_selection",scope:"epub",label:"Highlight selection",shortcut:"",disabled:!highlights.ready||highlights.pending}], [themes, preferenceChoices], "*");
  const availableCommands = filterReaderCommands("", !!book, "epub", catalog).filter(c => !["back_to_commands", "back_to_preferences"].includes(c.id) && (index.mode !== "filter" || c.key !== "index-layout"));
  const commands = index.mode === "command" ? commandLineMatches(query, availableCommands) : filterReaderCommands(query, !!book, "epub", availableCommands);
  const execute = (command: ReaderCommand) => {
    if (command.disabled) return;
    if(command.id === "highlight_selection"){void highlights.create().then(saved=>{if(saved)closeOverlay()});return;}
    highlights.invalidateInvocation();
    if (command.id === "mark_location") { void bookmarkAction("add"); return; }
    if (command.id === "show_bookmarks") { openMenu("marks", Math.max(0, commands.indexOf(command))); index.setMode("normal"); void bookmarkAction("list"); return; }
    if (command.id === "select_bookmark") {
      const view = viewRef.current;
      if (!view || !command.value) { setBookmarkFeedback("Bookmark location unavailable; record retained"); return; }
      const before = view.lastLocation?.cfi;
      void view.goTo(command.value).then(resolved => {
        if (view !== viewRef.current) return;
        if (!resolved) throw Error("Bookmark location could not be resolved");
        const doc = view.renderer.getContents().find(c => c.index === resolved.index)?.doc;
        const anchor = doc && resolved.anchor?.(doc);
        if (!doc || !anchor || !(doc.body ?? doc.documentElement).contains("startContainer" in anchor ? anchor.startContainer : anchor)) throw Error("Bookmark passage unavailable");
        if (before && view.lastLocation?.cfi !== before) navigationHistory.record(before);
        permitSave.current = true; queuePosition(view); closeOverlay();
      }).catch(error => { if (view === viewRef.current) setBookmarkFeedback(String(error)); });
      return;
    }
    if (command.id === "back_to_commands") { openMenu("root"); return; }
    if (command.id === "back_to_preferences") { openMenu("preferences"); return; }
    if (command.id === "epub_preference_field") {
      setPreferenceField(command.value as EpubPreferenceField);
      openMenu("preference-field", Math.max(0, commands.indexOf(command))); return;
    }
    if (command.key === "index-layout") { runCommand(command.id); return; }
    const theme = commandTheme(command.id);
    const updated = applyEpubPreferenceCommand(preferences, command);
    if (theme) { setPreferences({ ...preferences, theme }); return; }
    if (updated) { setPreferences(updated); return; }
    if (["go_to_chapter", "document_appearance", "epub_reading_preferences"].includes(command.id)) {
      openMenu(command.id === "go_to_chapter" ? "toc" : command.id === "document_appearance" ? "appearance" : "preferences", Math.max(0, commands.indexOf(command)),
        command.id === "go_to_chapter" ? Math.max(0, currentToc) : 0); return;
    }
    if (command.id === "close_document") { setOverlay(null); runCommand(command.id); return; }
    closeOverlay();
    if (command.id === "select_chapter" && command.targetHref) void navigate(command.targetHref, true);
    else runCommand(command.id);
  };
  const backIndex = (closeRoot = true) => {
    setSelectedMarks(new Set());
    const parent = index.history.current.pop();
    if (!parent) { if (closeRoot) closeOverlay(); return; }
    if (parent.screen.startsWith("field:")) { setPreferenceField(parent.screen.slice(6) as EpubPreferenceField); setMenu("preference-field"); }
    else setMenu(parent.screen as typeof menu);
    setQuery(parent.query); setCommandIndex(parent.index); index.setMode(parent.mode);
  };
  const register = useReaderKeyboard({ readerKind: "epub", documentIdentity: book, overlay, commands, searchReady: !searching, matchCount: matches.length, jumpInput: "", pageCount: 0, commandIndex, epubLayoutMode: mode }, {
    paletteKey: event => {
      if (menu === "marks" && bookmarkChooserKey(event, { mode: index.mode, query, commands,
        index: commandIndex, selected: selectedMarks, setSelected: setSelectedMarks,
        setIndex: setCommandIndex, action: bookmarkAction, execute })) return;
      index.key(event, commands, commandIndex, query, setQuery, setCommandIndex, execute, backIndex);
    },
    closeOverlay, moveMatch, runSearch: () => void runSearch(), goToPage: () => {}, executePaletteCommand: execute,
    runCommand, scrollContinuous: (direction, amount, repeat) => { void scrollContinuous(direction, amount, repeat); },
    setCommandQuery: setQuery, setCommandIndex, setOverlay: next => { if (next === "commands") { void openMenu("root");return; } highlights.invalidateInvocation(); setOverlay(next); },
  });
  registerRef.current = register;
  useLayoutEffect(() => {
    if (overlay === "search") searchInput.current?.focus({ preventScroll: true });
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
      doc.addEventListener("wheel", noteScroll, { passive: true, signal: inputListeners.signal });
      doc.addEventListener("touchstart", noteScroll, { passive: true, signal: inputListeners.signal });
      // Fail-safe after Foliate's link routing: a link click nobody handled must
      // never navigate the section frame. Selection, highlights and focus are untouched.
      doc.defaultView?.addEventListener("click", event => {
        if (event.defaultPrevented) return;
        const link = (event.target as Element | null)?.closest?.("a, area");
        if (link && (link.hasAttribute("href") || link.hasAttributeNS("http://www.w3.org/1999/xlink", "href"))) event.preventDefault();
      }, { signal: inputListeners.signal });
      registrations.set(doc, () => { unregister(); inputListeners.abort(); restoreFoliateTypography(doc); });
    };
    // The saved position, any snapshot the shell handed over (untrusted) and the
    // global EPUB preferences, requested first so preparation lays out with them.
    const opening = sessionId
      ? invoke<{ position?: unknown; snapshot?: unknown; preferences?: unknown } | null>("load_epub_session_position", { sessionId })
      : null;
    opening?.catch(() => {});
    const open = async () => {
      let stored: EpubPreferences | null = null;
      if (opening) {
        const result = await guard(alive, opening.then(value => value, () => null));
        if (result?.preferences != null) stored = normalizeEpubPreferences(result.preferences);
      }
      if (stored) { loadedPreferences.current = stored; setPreferences(stored); }
      if (prepared) owned = prepared;
      else if (sessionId) {
        const bytes = await guard(alive, invoke<ArrayBuffer>("read_epub_session", { sessionId }));
        owned = await prepareFoliateSession(new File([bytes], "publication.epub", { type: "application/epub+zip" }), alive, stored ?? DEFAULT_EPUB_PREFERENCES);
      }
      if (!owned || alive.aborted) return;
      view = owned.view;
      view.addEventListener("draw-annotation", event => {
        const { annotation, draw, doc } = (event as CustomEvent<{
          annotation: { value: string };
          draw: (method: typeof Overlayer.highlight, options: { color: string }) => void;
          doc: Document;
        }>).detail;
        if (annotation.value === activeCfi.current) draw((rects, options) => {
          const element = Overlayer.highlight(rects, options);
          element.classList.add("clio-search-active");
          element.style.opacity = "1";
          element.setAttribute("stroke", doc.defaultView?.getComputedStyle(doc.body).color ?? "black");
          element.setAttribute("stroke-width", "2");
          return element;
        }, { color: "rgba(255,180,0,.4)" });
      }, { signal: alive });
      view.addEventListener("create-overlay", () => {
        if (activeCfi.current) void view?.addAnnotation({ value: activeCfi.current });
      }, { signal: alive });
      viewRef.current = view;
      host.current = owned.surface;
      owned.root.inert = false;
      owned.root.style.opacity = "";
      owned.root.style.pointerEvents = "";
      setMounted(owned);
      view.addEventListener("external-link", event => event.preventDefault(), { signal: alive });
      view.addEventListener("load", event => {
        if (!alive.aborted) registerDocument((event as CustomEvent<{ doc: Document }>).detail.doc);
      }, { signal: alive });
      for (const { doc } of view.renderer.getContents()) registerDocument(doc);
      view.addEventListener("link", event => {
        event.preventDefault();
        void navigate((event as CustomEvent<{ href: string }>).detail.href, true);
      }, { signal: alive });
      const statusLabel = createFoliateStatusLabeler(view);
      statusLabelRef.current = statusLabel;
      const updateLocation = (event?: Event) => {
        if (alive.aborted || !view?.lastLocation) return;
        const current = view.lastLocation;
        const live = view.renderer.getContents();
        for (const { doc } of live) registerDocument(doc);
        setLocation(statusLabel(current.cfi));
        const progressOperation = session.operation("progress");
        const currentView = view;
        void currentView.getCFIProgress(current.cfi).catch(() => null).then(result => {
          if (progressOperation.aborted || viewRef.current !== currentView) return;
          const fraction = result?.fraction;
          setProgress(typeof fraction === "number" && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1 ? fraction : null);
        });
        const reason = (event as CustomEvent<{ reason: string | null }> | undefined)?.detail.reason;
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
      let saved: unknown = null;
      let snapshot: ReaderSnapshot | null = null;
      let positionWarning = "";
      try {
        if (opening) {
          const result = await opening;
          saved = result?.position ?? null;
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
      const restoredFlow = snapshot?.view.kind === "epub" ? snapshot.view.flow : null;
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
          const restored = await view.goTo(saved.cfi);
          if (alive.aborted) return;
          if (!restored) throw Error("Unresolved location");
          const targetDocument = view.renderer.getContents().find(({ index }) => index === restored.index)?.doc;
          if (!targetDocument || !restored.anchor) throw Error("Missing saved passage");
          const target = restored.anchor(targetDocument);
          const node = target && "startContainer" in target ? target.startContainer : target;
          if (!node || !(targetDocument.body ?? targetDocument.documentElement).contains(node)) throw Error("Unresolved saved passage");
          setMessage("");
        } catch {
          if (alive.aborted) return;
          await view.init({ showTextStart: true });
          if (alive.aborted) return;
          setMessage("Saved EPUB position could not be restored. Original retained until you navigate.");
        }
      } else { setMessage(positionWarning); }
      if (!alive.aborted) {
        restoring = false;
        session.transition("commit");
        // Same render as setBook, so the layout effect applies the restored flow.
        if (restoredFlow) setMode(restoredFlow);
        setBook(owned.book);
        updateLocation();
        // Rerun a restored search without navigating: the restored position wins.
        if (snapshot?.search) { setSearchQuery(snapshot.search.query); void runSearchRef.current(snapshot.search); }
        if (sessionId) {
          // The shell's lifecycle messages for this reader only:
          // "committed" (R3) releases waiting highlight and bookmark transactions;
          // "retire" (R5) drains queued position saves (bounded by closeWithin's
          // timeout), then closes the session ourselves.
          const lifecycle = new Channel<string>(message => {
            if (message === "committed") { markCommitted(); return; }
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
            const result = await resolveEpubAnchor(ownedView, anchor, guard);
            return result.status === "resolved" ? { status: "resolved", value: [result.value] } : result;
          },
        });
        highlightSessionRef.current = highlightOwner;setHighlightOwner(highlightOwner);
      }
    };
    void open().catch(error => {
      if (!alive.aborted) {
        session.transition("fail");
        setMessage(`Cannot open publication: ${error}`);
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
      for (const unregister of registrations.values()) unregister();
      viewRef.current = null;
      if (!prepared) owned?.dispose();
      host.current = null;
    };
  }, [sessionId, canonicalPath, prepared]);

  useEffect(() => {
    const view = viewRef.current;
    const cfi = matches[activeMatch]?.cfi ?? null;
    if (!view) return;
    const previous = activeCfi.current;
    activeCfi.current = cfi;
    if (previous) void view.deleteAnnotation({ value: previous });
    if (cfi) void view.addAnnotation({ value: cfi });
    return () => { if (cfi) void view.deleteAnnotation({ value: cfi }); };
  }, [activeMatch, matches]);

  useEffect(() => {
    const view = viewRef.current;
    if (!book || !view) return;
    if (!sessionId) saveEpubPreferences(preferences);
    else if (preferences !== loadedPreferences.current) {
      loadedPreferences.current = preferences;
      persistSessionPreferences(sessionId, preferences);
    }
    applyFoliatePreferences(view, preferences, mode);
  }, [preferences, mode, book, sessionId]);

  const excerpt = matches[activeMatch]?.excerpt;
  const snippet = excerpt ? `${excerpt.pre}${excerpt.match}${excerpt.post}` : "";
  const backdrop = DOCUMENT_THEMES.find(theme => theme.id === applied.theme)?.background ?? "#fff";
  useLayoutEffect(() => {
    if (!mounted) return;
    mounted.root.dataset.nightMode = effectiveNightMode ? "true" : "false";
    mounted.surface.style.background = backdrop;
    mounted.surface.setAttribute("aria-busy", String(!book));
  }, [mounted, effectiveNightMode, backdrop, book]);
  if (!mounted) return <main className="clio-app foliate-reader" aria-label="EPUB reader"><p role="status">{message}</p></main>;
  return createPortal(<>
    <footer className="status-bar epub-status" aria-label="EPUB reading status" aria-live="off">
      {highlights.feedback && <span className="status-feedback" role="status">{highlights.feedback}</span>}
      {overlay === "search" ? <form className="foliate-search" role="search" onSubmit={event => { event.preventDefault(); void runSearch(); }}>
        <label htmlFor="epub-search" className="visually-hidden">Search document</label>
        <input ref={searchInput} id="epub-search" className="status-input" aria-label="Search query" value={searchQuery} placeholder="Search document" onChange={event => {
          setSearchQuery(event.target.value);
          const edit = sessionRef.current?.operation("search");
          setMatches([]); setActiveMatch(-1); setSearching(false);
          void searchIterator.current?.return("done").then(() => { if (edit && !edit.aborted) viewRef.current?.clearSearch(); });
        }} />
        <button className="status-commands" type="submit">Find</button>
        <button className="status-commands" type="button" aria-label="Previous search match" onClick={() => moveMatch(-1)}>Previous</button>
        <button className="status-commands" type="button" aria-label="Next search match" onClick={() => moveMatch(1)}>Next</button>
        <button className="status-commands" type="button" onClick={closeOverlay}>Close search</button>
      </form> : <span className="status-document">
        <span className="visually-hidden">{progress !== null ? `${Math.round(progress * 100)}% of book. ` : ""}{location || "EPUB"}</span>
        {progress !== null && <span className="epub-status__progress" aria-hidden="true">{Math.round(progress * 100)}% · </span>}
        <span className="epub-status__chapter" aria-hidden="true" title={location}>{location || "EPUB"}</span></span>}
      {(overlay === "search" || matches.length > 0) && <span className="search-status" role="status" aria-live="polite" title={snippet}>{activeMatch + 1}/{matches.length}{searching ? " — searching" : ""}</span>}
      {message && <span className="status-feedback" role="status">{message}</span>}
      {overlay === null && <button className="status-commands" aria-label="Open reader commands (:)" onPointerDown={event=>{event.preventDefault();void openMenu("root")}} onClick={event=>{if(!event.detail)void openMenu("root")}}>Commands :</button>}
    </footer>
    {overlay === "search" && snippet && <div className="visually-hidden" role="status">{snippet}</div>}
    {overlay === "commands" && <ReaderCommandPalette onInputMode={mode => { index.clearSequence(); index.selectedExplicitly.current = false; index.setMode(mode); }} selectedKeys={menu === "marks" ? selectedMarks : undefined} feedback={bookmarkFeedback} mode={index.mode} screen={menu === "preference-field" ? `field:${preferenceField}` : menu} onBack={menu === "root" ? undefined : backIndex} onDismiss={closeOverlay} onVisibleRows={rows => { index.visibleRows.current = rows; }} commands={commands} commandStates={menu === "root" ? { ...getEpubCommandStates(mode), toggle_night_mode: { active: effectiveNightMode, text: effectiveNightMode ? "On" : "Off" } } : undefined}
      commandIndex={commandIndex} query={query} onQueryChange={query => { setSelectedMarks(new Set()); index.selectedExplicitly.current = false; setQuery(query); }} onCommandIndexChange={setCommandIndex} onExecute={execute}
      placeholder={menu === "marks" ? "Filter bookmarks" : menu === "toc" ? "Filter chapters" : menu === "preferences" || menu === "preference-field" ? "Filter reading preferences" : menu === "appearance" ? "Filter document themes" : "Filter commands"}
      ariaLabel={menu === "marks" ? "Bookmarks" : menu === "toc" ? "Choose a chapter" : menu === "preferences" || menu === "preference-field" ? "Reading preferences" : menu === "appearance" ? "Document themes" : "Reader commands"} />}
  </>, mounted.chrome);
}
