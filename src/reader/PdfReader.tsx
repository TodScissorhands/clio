import { useHighlights } from "./useHighlights";
import { mountPdfHighlights, useHighlightPaint } from "./highlightRendering";
import { createHighlightSession } from "./highlightSession";
import type { ReaderHighlightSession } from "./highlightSession";
import { capturePdfSelection, locatePdfAnchor, resolvePdfAnchor } from "../pdf/selectionAnchors";
import { unavailable } from "./highlightAnchors";
import type { PdfTextAnchor } from "./highlightAnchors";
import { HIGHLIGHT_COLORS, HIGHLIGHT_HEX, highlightColor, highlightCommandColor } from "./highlightColors";
import { filterHighlights, highlightLabel, openingFocus, pdfHighlightList } from "./highlightList";
import { flushBookmarkRetirements, retireBookmarkSession } from "./pdfBookmarkSessions";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useBookmarks, bookmarkListKey } from "./useBookmarks";
import { capturePdfBookmark, restorePdfBookmark } from "./pdfBookmarks";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { recolorAppearanceKey } from "../workspace/tabPicture";
import { openErrorMessage, preparePdfDocument, pdfErrorMessage } from "../pdf/engine";
import type { PdfDocument, PdfLoadingTask, PdfPageGeometry, PdfReaderOpenRequest } from "../pdf/engine";
import { PdfViewerSurface } from "../pdf/PdfViewerSurface";
import type { PdfLinkHandlers, PdfViewerHandle } from "../pdf/PdfViewerSurface";
import { chapterPages, currentContentsIndex, loadPdfContents, resolvePdfDestination } from "../pdf/outline";
import type { PdfContents, PdfDestinationTarget } from "../pdf/outline";
import { openExternalLink } from "../platform/externalLinks";
import { useNavigationHistory } from "./navigationHistory";
import { normalizeSearchQuery, usePdfSearch } from "../pdf/search";
import type { SearchMatch } from "../pdf/search";
import { getSearchRevealScroll } from "../pdf/searchReveal";
import { drawTabPicture, releaseTabPicture } from "../workspace/tabPicture";
import type { TabPicture } from "../workspace/tabPicture";
import { ReaderFooter } from "./ReaderFooter";
import { loadReadingPosition } from "../platform/readingPosition";
import type { ReadingPosition } from "../platform/readingPosition";
import { loadReadingView, saveReadingView } from "../platform/readingView";
import { createViewSaver } from "./viewSaver";
import { searchMessage, searchStatus } from "./searchFrom";
import { MESSAGE_MS, failure, useFooterMessages, useSearchMessage } from "./footerMessages";
import {
  computeSvgColorMatrix,
  isValidHexColor,
  normalizeHexColor,
} from "../pdf/recolor";
import { CHROME_SIZES, currentHints, currentPaletteSettings, currentRecolorSettings, markCommandsSeen, persistChromeSize, persistIdleSettings, persistRecolorSettings, setTabPreview } from "../settings/globalSettings";
import type { PdfRecolorSettings } from "../pdf/recolor";
import { applyPdfTheme, getPdfHighlightAppearance, getPdfSearchAppearance, getPdfThemeState } from "../pdf/appearance";
import { DOCUMENT_THEMES } from "./appearance";
import { commandTheme, pdfAdvancedAppearanceCommands, themeCommands } from "./appearanceCommands";
import {
  calculateFitScale,
  getCenterPreservingScrollDelta,
  getPageGroupIndices,
  getAdjacentPageNumber,
  createPagedWheelState,
  getPagedWheelAction,
  createWheelZoomState,
  getWheelZoomDirection,
  getNextZoomFactor,
  getPagePanDelta,
  pageScrollTarget,
  hasViewportSizeChanged,
  MIN_SPREAD_PAGE_WIDTH,
  measureAvailableViewport,
  SPREAD_GAP,
} from "./layout";
import type { FitMode, PageGeometry, RectBounds, ViewMode, ViewportSize, ZoomState } from "./layout";
import {
  READER_COMMANDS,
  useReaderKeyboard,
} from "./interactions";
import type { PdfPanDirection, PdfZoomOverflow, ReaderCommandId, ReaderOverlay } from "./interactions";
import type { ReaderCommand } from "./interactions";
import { useEscapeDismiss } from "./useEscapeDismiss";
import { HIGHLIGHT_LIST_KEYS, MARK_LIST_KEYS, ReaderCommandPalette, useChromeSize, useIdleSettings } from "./ReaderCommandPalette";
import { idleColorEntries, idleScreenEntries } from "./idlePaletteEntries";
import type { IdlePaletteEntry } from "./idlePaletteEntries";
import { PREVIEW_LIST_KEYS, previewList, useIdlePreview, useLivePreview } from "./livePreview";
import type { ShellTabs, TabSwitcherSource } from "./TabSwitcher";
import type { SwitcherInput } from "./tabSwitcherModel";
import { helpEntries, IDLE_SCREEN_ALIASES, idleRoot, isFiltering, nextTimeHint, NO_CONTENTS_MESSAGE, numberHint, paletteRoot, parsePaletteQuery, percentPage, ROOT_KEYS, rootPlaceholder } from "./paletteModel";
import type { CompactShape } from "./paletteModel";
import type { RootEntry, RootId } from "./paletteModel";
import { commandNames, firstKey, rankPalette, rankRoot, themeChoice } from "./paletteEntries";
import type { PaletteEntry } from "./paletteEntries";
import { getPdfCommandStates } from "./commandState";
import { deferPdfOpen } from "./deferPdfOpen";
import { useReadingPosition } from "./useReadingPosition";
import { CLOSE_TIMEOUT_MS, closeWithin, createReaderSession } from "./session";
import type { ReaderSession, SessionEvent } from "./session";
import { clampPdfPosition, parseReaderSnapshot, parseReaderView } from "./snapshot";
import type { ReaderSnapshot } from "./snapshot";
import { announcement, paletteWord, pdfSelection, sameSelection } from "./dictionary";
import type { SelectedText, WordEntry } from "./dictionary";
import { DictionaryEntry } from "./DictionaryEntry";
import { lookUpEntry, usePaletteMeanings } from "./wordLookup";
import { TextPanel } from "./TextPanel";
import { createSelectionWatch, DefinitionKey, HighlightPanel } from "./HighlightPanel";
import { useLinkHints } from "./HintLetters";
import { isNamedAction, PDF_NAMED_ACTIONS, visiblePdfLinks } from "../pdf/links";
import { lookUpWord } from "../platform/dictionary";
import "./Reader.css";


type ZoomPoint = { x: number; y: number };
type ZoomAnchor = {
  pageIndices: number[];
  bounds: RectBounds;
  point: ZoomPoint;
  pointer: boolean;
};
type SearchTarget = { pdf: PdfDocument; match: SearchMatch };
type PdfPaletteScreen = "root" | "theme" | "size" | "view" | "advanced" | "contents" | "marks" | "highlights" | "idle" | "idle_colors";
/** The crumb before the input where it differs from the screen's id (`idle screen ›`, `colors ›`). */
const PALETTE_CRUMBS: Partial<Record<PdfPaletteScreen, string>> = { idle: "idle screen", idle_colors: "colors" };

/** The shell's own dictionary command. */
const askDictionary = (text: string) => lookUpWord(null, text);
/** The page before a jump is never held over the view longer than this. */
const JUMP_COVER_CAP_MS = 1000;
/** How long the jump's page, once drawn, waits for the view to move to its place on it. */
const JUMP_SETTLE_MS = 300;
/** The longest `f` waits for a jump to land and for the links of the pages in view. */
const LINKS_WAIT_MS = 300;

function getPageElementBounds(elements: (HTMLElement | null)[]): RectBounds | null {
  if (!elements.length || elements.some((element) => element === null)) return null;
  const rects = elements.map((element) => element!.getBoundingClientRect());
  return {
    left: Math.min(...rects.map((rect) => rect.left)),
    top: Math.min(...rects.map((rect) => rect.top)),
    right: Math.max(...rects.map((rect) => rect.right)),
    bottom: Math.max(...rects.map((rect) => rect.bottom)),
  };
}


function PdfReaderView({
  nightMode,
  onToggleNightMode,
  onOpenDocument,
  initialSource,
  onInitialSourceConsumed,
  onDocumentChange,
  openGeneration,
  onRegisterPositionFlush,
  onSnapshot,
  active = true,
  onBusyChange,
  onFirstPagePainted,
  onOpenFailed,
  onTitleSlot,
  onHue,
  tabbed = false,
  opening = null,
  keepDocumentCache = false,
  canReopenTab = false,
  onReopenTab,
  tabs,
}: {
  nightMode: boolean;
  onToggleNightMode: () => void;
  onOpenDocument: (restoreFocus?: () => void, mode?: "replace" | "new") => void;
  initialSource: PdfReaderOpenRequest | null;
  onInitialSourceConsumed: (request: PdfReaderOpenRequest) => void;
  /** A document committed (its name and the source it opened from) or closed (null). */
  onDocumentChange: (name: string | null, source?: PdfReaderOpenRequest["source"]) => void;
  openGeneration: number;
  onRegisterPositionFlush: (flush: () => Promise<void>) => () => void;
  /**
   * Receives the displayed document's snapshot when it closes or is replaced,
   * after its final position save. The shell supplies the document identity.
   */
  onSnapshot?: (snapshot: ReaderSnapshot, document: { name: string; path: string | null }, source: PdfReaderOpenRequest["source"]) => void;
  /**
   * False while this reader is a live background tab: it ignores keys, keeps
   * no Index open, holds only its visible page's canvas and hands over a
   * snapshot when it stops being active.
   */
  active?: boolean;
  /** True while a highlight is being drafted or saved, or a search runs: the tab must not sleep. */
  onBusyChange?: (busy: boolean) => void;
  /** Once per committed document, when PDF.js has first rendered one of its pages. */
  onFirstPagePainted?: () => void;
  /** An open of this reader's initial source failed; the reader shows the error. */
  onOpenFailed?: (message: string) => void;
  /**
   * Receives the footer element whose box the shell's tab footer covers (and
   * null when it goes, while a footer input is open). The reader leaves it
   * empty: it only reserves the space.
   */
  onTitleSlot?: (element: HTMLElement | null) => void;
  /** The document's colour for the chrome, from its first page (null: none); absent once the shell knows it. */
  onHue?: (hue: number | null) => void;
  /** This reader is a tab's, even while it has no document yet (a waking tab): never the idle reader. */
  tabbed?: boolean;
  /** "Opening …", for the idle reader's footer: a slow first open (a tab's footer has it in its title). */
  opening?: string | null;
  /**
   * The most recently used background tab: it keeps PDF.js's cached page data
   * (no pdfDocument.cleanup()), since it is the likeliest tab to be shown next.
   */
  keepDocumentCache?: boolean;
  /** A closed tab can be reopened (the palette's Reopen). */
  canReopenTab?: boolean;
  /** Reopens the most recently closed tab (Ctrl+Shift+T). */
  onReopenTab?: () => void;
  /** The window's tabs, for the palette's tab switcher (`b`, `@`). */
  tabs?: ShellTabs;
}) {

  const [documentPath, setDocumentPath] = useState<string | null>(null);
  const [document, setDocument] = useState<PdfDocument | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [zoomState, setZoomState] = useState<ZoomState>({ mode: "fit-page" });
  const [viewMode, setViewMode] = useState<ViewMode>("single");
  const [continuousScrolling, setContinuousScrolling] = useState(false);
  const [viewerSize, setViewerSize] = useState<ViewportSize>({ width: 0, height: 0 });
  const [pageSizes, setPageSizes] = useState<PageGeometry[]>([]);
  const [pageElementsVersion, setPageElementsVersion] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [overlay, setOverlay] = useState<ReaderOverlay>(null);
  /** The overlay now, for focus calls that land a frame later. */
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  const [jumpInput, setJumpInput] = useState("");
  const [jumpError, setJumpError] = useState("");
  // Several readers can be mounted (live tabs): each needs its own filter.
  const recolorFilterId = `clio-recolor-matrix-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [commandQuery, setCommandQuery] = useState("");
  // The palette's list: the root, or a sub-list opened from it (parents kept for Back).
  const [paletteScreen, setPaletteScreen] = useState<PdfPaletteScreen>("root");
  const paletteParentsRef = useRef<{ screen: PdfPaletteScreen; query: string }[]>([]);
  // Everything the footer says, one at a time in the title's place.
  const messages = useFooterMessages(overlay === "commands");
  // A place that could not be opened is the open list's to say.
  useLayoutEffect(() => messages.clear("mark"), [overlay, paletteScreen, messages.clear]);
  const chromeSize = useChromeSize();
  // The idle screen settings, for the palette's idle lists (changes re-render it).
  const idleSettings = useIdleSettings();
  const [recolorSettings, setRecolorSettings] = useState<PdfRecolorSettings>(() => currentRecolorSettings());
  const committedRecolorSettingsRef = useRef(recolorSettings);
  useEffect(() => {
    // Mount and StrictMode replay must not persist defaults or loaded settings.
    if (committedRecolorSettingsRef.current === recolorSettings) return;
    persistRecolorSettings(recolorSettings);
    committedRecolorSettingsRef.current = recolorSettings;
  }, [recolorSettings]);
  // The Theme and idle lists show a choice while the arrows move (livePreview.ts):
  // the page is drawn in `shownRecolor`; everything saved or handed over keeps `recolorSettings`.
  const previewing = previewList(active && overlay === "commands", paletteScreen, commandQuery);
  const [themeShown, showTheme] = useLivePreview<PdfRecolorSettings>(previewing);
  const showIdle = useIdlePreview(previewing);
  const shownRecolor = themeShown ?? recolorSettings;
  // The same object for the same colours: keeping what is shown draws nothing again.
  const drawnRecolor = useMemo(() => shownRecolor, [recolorAppearanceKey(shownRecolor)]);
  const [customColorTarget, setCustomColorTarget] = useState<"light" | "dark" | null>(null);
  const [colorInput, setColorInput] = useState("");
  const colorInputRef = useRef<HTMLInputElement>(null);

  const activeMatchElementRef = useRef<(SearchTarget & { element: HTMLDivElement }) | null>(null);
  const pendingSearchRevealRef = useRef<(SearchTarget & { context: boolean; ready: boolean }) | null>(null);
  const searchRevealFrameRef = useRef<number | null>(null);
  const scheduleSearchRevealRef = useRef<() => void>(() => {});
  const documentRef = useRef(document);
  const firstPaintedDocumentRef = useRef<PdfDocument | null>(null);
  const onFirstPagePaintedRef = useRef(onFirstPagePainted);
  onFirstPagePaintedRef.current = onFirstPagePainted;
  documentRef.current = document;
  const jumpInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const recolorMatrix = useMemo(() => {
    return computeSvgColorMatrix(shownRecolor.recolorLightcolor, shownRecolor.recolorDarkcolor);
  }, [shownRecolor.recolorLightcolor, shownRecolor.recolorDarkcolor]);
  const viewerRef = useRef<HTMLDivElement>(null);
  const pdfViewerElementRef = useRef<HTMLDivElement>(null);
  const pdfViewerRef = useRef<PdfViewerHandle["current"]>(null);
  const pageElementsRef = useRef<(HTMLDivElement | null)[]>([]);
  /**
   * Where a page's top was in the viewport before a layout change, to put it back after.
   * `scrollTop` is set for a page change while scrolling: then only a shift of the layout
   * is made good, not the scrolling since.
   */
  const scrollAnchorRef = useRef<{ page: number; top: number; scrollTop?: number } | null>(null);
  const viewerSizeRef = useRef(viewerSize);
  viewerSizeRef.current = viewerSize;
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null);
  const zoomAnchorFrameRef = useRef<number | null>(null);
  const pagedWheelStateRef = useRef(createPagedWheelState());
  const wheelZoomStateRef = useRef(createWheelZoomState());
  const wheelZoomFrameRef = useRef<number | null>(null);
  const pendingWheelZoomRef = useRef<{ direction: -1 | 1; point: ZoomPoint } | null>(null);
  const pageNumberRef = useRef(1);
  const loadingTaskRef = useRef<PdfLoadingTask | null>(null);
  const committedTaskRef = useRef<PdfLoadingTask | null>(null);
  const geometryRef = useRef<PdfPageGeometry | null>(null);
  const ownedTasksRef = useRef(new Set<PdfLoadingTask>());
  const backgroundGeometryRef = useRef<PdfPageGeometry | null>(null);
  // The shell's acquisition request; a newer one makes this reader's open stale.
  const openGenerationRef = useRef(openGeneration);
  openGenerationRef.current = openGeneration;
  const onOpenFailedRef = useRef(onOpenFailed);
  onOpenFailedRef.current = onOpenFailed;
  const activeRef = useRef(active);
  activeRef.current = active;
  const pendingSearchRestoreRef = useRef<{ pdf: PdfDocument; query: string; active: number } | null>(null);
  // Reader sessions. candidateRef holds the latest open: it is in flight until
  // its own `finally` settles it, and is replaced by a newer open or cleared by
  // cancellation, close or unmount. committedRef holds the displayed document
  // and its "ready" session until it is replaced, closed or unmounted. Work
  // tied to this reader's lifecycle is current while both keep their identity.
  const candidateRef = useRef<{ session: ReaderSession; acquisition: number; settled: boolean } | null>(null);
  const committedRef = useRef<{ session: ReaderSession; pdf: PdfDocument; source: PdfReaderOpenRequest["source"] } | null>(null);
  const inFlight = () => candidateRef.current !== null && !candidateRef.current.settled;
  const lifecycleIsCurrent = useCallback(() => {
    const candidate = candidateRef.current, committed = committedRef.current;
    // A lifecycle survives its own candidate's commit, matching the old counter (bumped on open, cancel, close and unmount, never on commit).
    return () => candidateRef.current === candidate &&
      (committedRef.current === committed ||
       (candidate !== null && committedRef.current?.session === candidate.session));
  }, []);
  // Latest navigation wins, and it ends with the document it navigates.
  // A jump to a page not drawn yet: a picture of the page on screen lies over
  // the view until that page shows, so it changes once and is never blank.
  const jumpCoverRef = useRef<{ picture: TabPicture; pages: readonly number[]; cap: number; frame: number } | null>(null);
  const uncoverJump = useCallback(() => {
    const cover = jumpCoverRef.current;
    if (!cover) return;
    jumpCoverRef.current = null;
    window.clearTimeout(cover.cap);
    cancelAnimationFrame(cover.frame);
    cover.picture.canvas?.remove();
    releaseTabPicture(cover.picture);
  }, []);
  useEffect(() => uncoverJump, [document, active, uncoverJump]);
  /** Jump page `page` shows now: the cover goes once the view has also moved to its place on that page. */
  const jumpArrived = useCallback((page: number) => {
    const cover = jumpCoverRef.current;
    if (!cover?.pages.includes(page) || cover.frame) return;
    const end = performance.now() + JUMP_SETTLE_MS;
    const settle = () => {
      if (jumpCoverRef.current !== cover) return;
      if ((pendingSearchRevealRef.current || pendingBookmarkRef.current) && performance.now() < end) cover.frame = requestAnimationFrame(settle);
      else uncoverJump();
    };
    cover.frame = requestAnimationFrame(settle);
  }, [uncoverJump]);
  const coverJump = useCallback((page: number) => {
    const container = viewerRef.current, layout = container?.closest<HTMLElement>(".reader-layout"), viewer = pdfViewerRef.current;
    if (!container || !layout?.parentElement || !viewer || !active) return;
    const pages = (getPageGroupIndices(viewer.pagesCount, viewer.spreadMode ? "spread" : "single").find(group => group.includes(page - 1)) ?? [page - 1])
      .map(index => index + 1);
    const view = viewer.getPageView(page - 1) as { renderingState?: number; canvas?: HTMLCanvasElement | null } | undefined;
    if (view?.renderingState === 3 && view.canvas?.width && view.canvas.style.visibility !== "hidden") { uncoverJump(); return; }
    // A second jump before the first arrived: the page still in view stays.
    const shown = jumpCoverRef.current;
    if (shown) { cancelAnimationFrame(shown.frame); shown.frame = 0; shown.pages = pages; return; }
    const picture = drawTabPicture(layout.parentElement, container);
    if (!picture?.canvas) return;
    const bounds = container.getBoundingClientRect();
    picture.canvas.className = "tab-picture jump-cover";
    picture.canvas.setAttribute("aria-hidden", "true");
    Object.assign(picture.canvas.style, { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${picture.width}px`, height: `${picture.height}px` });
    layout.append(picture.canvas);
    jumpCoverRef.current = { picture, pages, frame: 0, cap: window.setTimeout(uncoverJump, JUMP_COVER_CAP_MS) };
  }, [active, uncoverJump]);
  const beginNavigation = useCallback(() => committedRef.current?.session.operation("navigation") ?? AbortSignal.abort(), []);
  const ensurePageGeometryRef = useRef<(page: number, mode?: ViewMode, fit?: FitMode, width?: number) => Promise<boolean>>(async () => false);
  const closingRef = useRef(false);
  const totalPages = document?.numPages ?? 0;
  pageNumberRef.current = pageNumber;

  // Back/forward (Backspace, Shift+Backspace) over the places this reader jumped from.
  // It lives as long as the reader and its document: a sleeping tab drops it.
  const navigationHistory = useNavigationHistory<PdfDestinationTarget>((a, b) => a.page === b.page && Math.abs(a.offset - b.offset) < 0.002);
  const captureLocation = useCallback((): PdfDestinationTarget | null => {
    if (!documentRef.current) return null;
    return (viewerRef.current && capturePdfBookmark(viewerRef.current, pageElementsRef.current))
      ?? { page: pageNumberRef.current, offset: 0 };
  }, []);
  const recordJump = useCallback(() => {
    const here = captureLocation();
    if (here) navigationHistory.record(here);
  }, [captureLocation, navigationHistory.record]);
  // One history entry per search: where reading was when the search ran.
  const searchOriginRef = useRef<{ pdf: PdfDocument; location: PdfDestinationTarget } | null>(null);
  const selectSearchMatch = useCallback((match: SearchMatch) => {
    const origin = searchOriginRef.current;
    searchOriginRef.current = null;
    if (origin && origin.pdf === documentRef.current) navigationHistory.record(origin.location);
    const navigation = beginNavigation();
    const requestedPdf = documentRef.current;
    void (async () => {
      if (!await ensurePageGeometryRef.current(match.page) ||
        navigation.aborted || requestedPdf !== documentRef.current) return;
      const pdf = documentRef.current;
      if (!pdf) return;
      pendingSearchRevealRef.current = { pdf, match, context: true, ready: true };
      coverJump(match.page);
      if (pageNumberRef.current !== match.page) {
        pageNumberRef.current = match.page;
        setPageNumber(match.page);
      }
      const pdfViewer = pdfViewerRef.current;
      if (pdfViewer && pdfViewer.currentPageNumber !== match.page) {
        pdfViewer.currentPageNumber = match.page;
      }
      scheduleSearchRevealRef.current();
    })();
  }, [navigationHistory.record, coverJump]);
  const reportSearchError = useCallback((message: string) => setError(message), []);
  const currentSession = useCallback(() => committedRef.current, []);
  const search = usePdfSearch(document, selectSearchMatch, reportSearchError, currentSession);
  const {
    query: searchQuery,
    matches,
    activeMatch,
    activeMatchRef,
    searching,
    searchedQuery,
    numbered,
  } = search;
  // Marks show while search is open, and after a step to another match (n) until Escape or search is opened and closed again.
  const [stepped, setStepped] = useState(false);
  useEffect(() => setStepped(false), [document]);
  const marksShown = overlay === "search" || stepped;
  const searchState = { searched: !!searchedQuery, searching, numbered, active: activeMatch, total: matches.length };
  const { ask: askSearch, quiet: quietSearch, forget: forgetSearch, pending: searchAsked } = useSearchMessage(messages, searchMessage(searchState, searchQuery), activeMatch, overlay === null);
  const stepMatch = useCallback((direction: number) => {
    setStepped(true);
    const stopped = search.stoppedRef.current;
    if (stopped) {
      const pdf = documentRef.current, location = captureLocation();
      // From a match it is a step, not a new search: no history entry.
      searchOriginRef.current = !stopped.match && pdf && location ? { pdf, location } : null;
      void search.resume(direction, location);
    } else search.moveMatch(direction);
    // Beside an open search input the count shows already.
    if (overlayRef.current === null) askSearch();
  }, [search.moveMatch, search.resume, captureLocation, askSearch]);
  const clearSearch = () => {
    if (!searching && !(stepped && matches.length) && messages.shown?.source !== "search" && !searchAsked) return false;
    // The page stays: a match still being scrolled to is let go.
    cancelSearchReveal();
    search.stop();
    setStepped(false);
    forgetSearch();
    return true;
  };
  const matchesByPageRef = useRef(new Map<number, { index: number; match: SearchMatch }[]>());
  const matchesByPage = useMemo(() => {
    const grouped = new Map<number, { index: number; match: SearchMatch }[]>();
    if (marksShown) matches.forEach((match, index) => {
      const pageMatches = grouped.get(match.page);
      if (pageMatches) pageMatches.push({ index, match });
      else grouped.set(match.page, [{ index, match }]);
    });
    const stablePages = new Map<number, { index: number; match: SearchMatch }[]>();
    for (const [page, pageMatches] of grouped) {
      const previous = matchesByPageRef.current.get(page);
      const unchanged = previous?.length === pageMatches.length &&
        pageMatches.every((entry, index) => entry.index === previous[index]?.index && entry.match === previous[index]?.match);
      stablePages.set(page, unchanged ? previous : pageMatches);
    }
    matchesByPageRef.current = stablePages;
    return stablePages;
  }, [matches, marksShown]);
  const appearance = getPdfThemeState(recolorSettings);
  const searchAppearance = useMemo(() => getPdfSearchAppearance(shownRecolor), [shownRecolor]);
  const highlightAppearance = useMemo(() => getPdfHighlightAppearance(shownRecolor), [shownRecolor]);
  const themeLabel = DOCUMENT_THEMES.find((theme) => theme.id === appearance.effective)?.label ?? "Custom";
  const themes = themeCommands("pdf", appearance.effective, appearance.saved, "Saved — recoloring off");
  const advancedAppearance = pdfAdvancedAppearanceCommands();
  const effectiveViewMode: ViewMode = viewMode === "spread" &&
    viewerSize.width >= MIN_SPREAD_PAGE_WIDTH * 2 + SPREAD_GAP ? "spread" : "single";
  const historyCommand = (command: ReaderCommand): ReaderCommand => command.id === "history_back" ? { ...command, disabled: !navigationHistory.canGoBack }
    : command.id === "history_forward" ? { ...command, disabled: !navigationHistory.canGoForward } : command;
  // The contents, read once per document; the current section follows the page.
  const [contents, setContents] = useState<{ pdf: PdfDocument; value: PdfContents } | null>(null);
  const loadedContents = contents && contents.pdf === document ? contents.value : null;
  const currentContents = loadedContents ? currentContentsIndex(loadedContents.targets, pageNumber) : -1;
  const contentsCommands: ReaderCommand[] = (loadedContents?.entries ?? []).map((entry, i) => {
    const target = loadedContents!.targets[i];
    return { id: "select_contents_entry", key: `contents:${i}`, label: entry.title, depth: entry.depth, value: String(i),
      shortcut: target ? String(target.page) : entry.url ? "Link" : "", disabled: !target && !entry.url,
      ...(i === currentContents ? { current: true, state: { active: true, text: "Current section" } } : {}) };
  });
  useEffect(() => {
    if (!document) return;
    const pdf = document;
    let cancelled = false;
    void loadPdfContents(pdf).then(value => {
      if (cancelled || pdf !== documentRef.current) return;
      setContents({ pdf, value });
    });
    return () => { cancelled = true; };
  }, [document]);
  // Jumps belong to one document: opening, replacing or closing forgets them.
  useEffect(() => {
    navigationHistory.clear();
    searchOriginRef.current = null;
  }, [document, navigationHistory.clear]);
  const pendingBookmarkRef = useRef<{pdf: PdfDocument; navigation: AbortSignal; position: ReadingPosition; fromMarks: boolean} | null>(null);
  const [bookmarkSession, setBookmarkSession] = useState<string | null>(null);
  const bookmarkSessionRef = useRef<string | null>(null);
  const highlightSessionRef = useRef<ReaderHighlightSession | null>(null);
  const [highlightOwner,setHighlightOwner]=useState<ReaderHighlightSession|null>(null);
  const highlights=useHighlights(highlightOwner);
  useLayoutEffect(() => messages.post("highlights", highlights.notice.text ? highlights.notice : null), [highlights.notice, messages.post]);
  useHighlightPaint(mountPdfHighlights, viewerRef, highlights.records, highlightOwner);

  const highlightItems = useMemo(() => pdfHighlightList(highlights.records), [highlights.records]);
  // Where on the page being read each of its highlights starts: the list opens at the next one.
  const highlightTops = useRef(new Map<string, number>());
  useEffect(() => {
    highlightTops.current = new Map();
    const tops = highlightTops.current;
    for (const { record } of highlightItems) if (record.anchor.segments[0]!.page === pageNumber)
      void highlightOwner?.locate(record.anchor).then(place => { if (place) tops.set(record.id, place.top); });
  }, [highlightItems, highlightOwner, pageNumber]);

  const committedAcquisitionRef = useRef<number | null>(null);
  useEffect(() => {
    const pdf = document;
    const task = committedTaskRef.current;
    const lease = bookmarkSession;
    const acquisition = committedAcquisitionRef.current;
    if (!pdf || !task || acquisition === null || isTauri() && !lease) { setHighlightOwner(null);return; }
    const current = () => documentRef.current === pdf && committedTaskRef.current === task
      && bookmarkSessionRef.current === lease && committedAcquisitionRef.current === acquisition
      && !closingRef.current;
    const layers = () => new Map(pageElementsRef.current.flatMap((page, index) => {
      const layer = page?.querySelector<HTMLElement>(".textLayer");
      return layer ? [[index + 1, layer] as const] : [];
    }));
    const session = createHighlightSession({
      format: "pdf", sessionId: lease, current, beforeTransaction: flushBookmarkRetirements,
      capture: async guard => {
        const selection = viewerRef.current?.ownerDocument.getSelection();
        if (!selection) return unavailable("No reader selection");
        const excerpt = selection.toString();
        const result = await capturePdfSelection(pdf, selection, layers(), guard);
        return result.status === "resolved" ? { status: "resolved", value: { excerpt, anchor: result.value } } : result;
      },
      resolveVisible: (anchor,guard) => anchor.model === "pdf-text-offset-v1" ? resolvePdfAnchor(pdf,anchor,layers(),guard,true) : Promise.resolve(unavailable("Wrong format")),
      resolve: (anchor, guard) => anchor.model === "pdf-text-offset-v1"
        ? resolvePdfAnchor(pdf, anchor, layers(), guard) : Promise.resolve(unavailable("Wrong document format")),
      locate: async anchor => anchor.model === "pdf-text-offset-v1" ? locatePdfAnchor(pdf, anchor) : null,
    });
    highlightSessionRef.current = session;setHighlightOwner(session);
    return () => { session.retire(); if (highlightSessionRef.current === session) highlightSessionRef.current = null; };
  }, [document, bookmarkSession]);
  const bookmarks = useBookmarks({ identity: bookmarkSession,
    transact: async (action, ids) => {
      const sessionId = bookmarkSessionRef.current;
      if (!sessionId || loading) return null;
      const owner = documentRef.current;
      await flushBookmarkRetirements();
      if (sessionId !== bookmarkSessionRef.current || owner !== documentRef.current) return null;
      const position = action === "add" && viewerRef.current ? capturePdfBookmark(viewerRef.current, pageElementsRef.current) : null;
      if (action === "add" && !position) throw Error("Bookmark location unavailable");
      return invoke("pdf_bookmarks", { sessionId, action, ids, page: position?.page ?? null,
        offset: position?.offset ?? null, label: position ? `Page ${position.page}` : null });
    }, onMessage: (text, _previous, lasting, failed) => messages.post("bookmarks", failed ? failure(text) : text, lasting ? null : MESSAGE_MS),
  });
  useEffect(() => () => {
    const sessionId = bookmarkSessionRef.current;
    bookmarkSessionRef.current = null;
    if (sessionId) void retireBookmarkSession(sessionId).catch(() => {});
    else void flushBookmarkRetirements().catch(() => {});
  }, []);
  // The page whose layout is on screen. Another page can bring another scale, and a jump made before
  // PDF.js has applied it, or while it does, is scrolled away again.
  const laidOutPageRef = useRef(pageNumber);
  const applyBookmark = useCallback(() => {
    const pending = pendingBookmarkRef.current;
    if (!pending) return;
    if (pending.pdf !== documentRef.current || pending.navigation.aborted) { pendingBookmarkRef.current = null; return; }
    if (laidOutPageRef.current !== pending.position.page) return;
    const page = pageElementsRef.current[pending.position.page - 1];
    if (viewerRef.current && page && restorePdfBookmark(viewerRef.current, page, pending.position.offset)) {
      pendingBookmarkRef.current = null;
      // The Marks or Highlights list closes once its place shows; an editor or palette opened since a jump stays, with the focus.
      if (pending.fromMarks && overlayRef.current === "commands") flushSync(() => { highlights.discard(); highlights.say(""); setOverlay(null); });
      if (overlayRef.current === null) viewerRef.current.focus();
    }
  }, []);
  useLayoutEffect(() => {
    // The surface below has applied this page's scale: its layout effect ran first.
    laidOutPageRef.current = pageNumber;
    const frame = requestAnimationFrame(applyBookmark);
    return () => cancelAnimationFrame(frame);
  }, [applyBookmark, pageElementsVersion, pageNumber, document]);
  const bookmarkCommands: ReaderCommand[] = bookmarks.records.map((raw, i) => {
    const r = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const usable = r.locationModel === "pdf-page-offset-v1" && Number.isInteger(r.page) && Number(r.page) >= 1 && Number(r.page) <= totalPages && typeof r.offset === "number" && Number.isFinite(r.offset) && r.offset >= 0 && r.offset <= 1;
    return { id: "select_bookmark", key: typeof r.id === "string" ? r.id : `unavailable:${i}`,
      label: typeof r.label === "string" ? r.label : `Bookmark ${i + 1}`, shortcut: usable ? "" : "Unavailable",
      value: usable ? JSON.stringify({ page: r.page, offset: r.offset }) : undefined };
  });
  const searchableCommands = READER_COMMANDS.map(c => c.id === "highlight_selection" ? { ...c, disabled: !highlights.ready || highlights.pending } : historyCommand(c));
  const commandStates = useMemo(() => getPdfCommandStates({
    viewMode, effectiveViewMode, zoomMode: zoomState.mode, continuousScrolling, nightMode, recolorSettings,
  }), [viewMode, effectiveViewMode, zoomState.mode, continuousScrolling, nightMode, recolorSettings]);
  const fitBasis = zoomState.mode === "manual" ? zoomState.basis : zoomState.mode;
  const zoomFactor = zoomState.mode === "manual" ? zoomState.factor : 1;
  const pageScale = calculateFitScale(fitBasis, pageSizes, effectiveViewMode, viewerSize, pageNumber) * zoomFactor;
  const ensurePageGeometry = useCallback(async (
    page: number,
    requestedMode = viewMode,
    requestedFit: FitMode = zoomState.mode === "manual" ? zoomState.basis : zoomState.mode,
    availableWidth = viewerSize.width,
  ): Promise<boolean> => {
    const geometry = geometryRef.current;
    const pdf = documentRef.current;
    const task = committedTaskRef.current;
    if (!geometry || !pdf || !task || !Number.isInteger(page) || page < 1 || page > pdf.numPages) return false;
    const lifecycle = lifecycleIsCurrent();
    const appGeneration = openGenerationRef.current;
    const isCurrent = () => geometryRef.current === geometry && documentRef.current === pdf &&
      committedTaskRef.current === task && lifecycle() && openGenerationRef.current === appGeneration;
    const mode = requestedMode === "spread" &&
      availableWidth >= MIN_SPREAD_PAGE_WIDTH * 2 + SPREAD_GAP ? "spread" : "single";
    const pageIndex = page - 1;
    const group = requestedFit === "fit-page"
      ? [pageIndex]
      : getPageGroupIndices(pdf.numPages, mode).find((indices) => indices.includes(pageIndex)) ?? [pageIndex];
    try {
      if (!await geometry.ensure(group.map((index) => index + 1), isCurrent)) return false;
      if (!isCurrent()) return false;
      setPageSizes([...geometry.sizes]);
      return true;
    } catch (cause) {
      if (isCurrent()) setError(`Could not read PDF page geometry: ${pdfErrorMessage(cause)}`);
      return false;
    }
  }, [zoomState, viewMode, viewerSize.width]);
  ensurePageGeometryRef.current = ensurePageGeometry;
  const reportPositionError = useCallback((message: string) => setError(message), []);
  const positionLayout = useMemo(() => ({}),
    [pageElementsVersion, zoomState, viewerSize, effectiveViewMode, continuousScrolling, pageScale]);
  const { handleViewportScroll, queueRestoration, retryRestoration, flushPositionSave, capturePosition } = useReadingPosition({
    path: documentPath,
    pageNumber,
    pageNumberRef,
    viewerRef,
    pageElementsRef,
    layoutVersion: positionLayout,
    onError: reportPositionError,
  });
  // How this book is shown, saved by its path when the reader changes it
  // (reading-views.json), apart from the position and never holding one up.
  const [viewSaver] = useState(() => createViewSaver(saveReadingView));
  useEffect(() => {
    const committed = committedRef.current;
    if (!document || committed?.pdf !== document || !committed.source.path) return;
    viewSaver.changed(committed.source.path, { kind: "pdf", zoom: zoomState, viewMode, continuous: continuousScrolling });
  }, [document, zoomState, viewMode, continuousScrolling, viewSaver]);
  useEffect(() => onRegisterPositionFlush(async () => {
    await Promise.all([flushPositionSave(),
      Promise.race([viewSaver.flush(), new Promise<void>(resolve => window.setTimeout(resolve, CLOSE_TIMEOUT_MS))])]);
  }), [onRegisterPositionFlush, flushPositionSave, viewSaver]);
  // Snapshot inputs read outside render (close, replacement).
  const snapshotStateRef = useRef({ zoomState, viewMode, continuousScrolling, searchedQuery, activeMatch });
  snapshotStateRef.current = { zoomState, viewMode, continuousScrolling, searchedQuery, activeMatch };
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  /**
   * The displayed document's state as a ReaderSnapshot; null when nothing is
   * committed or its position cannot be measured (no guessed offset).
   */
  const captureSnapshot = useCallback((): ReaderSnapshot | null => {
    if (!committedRef.current) return null;
    const state = snapshotStateRef.current;
    const position = capturePosition()?.position;
    if (!position) return null;
    return parseReaderSnapshot({
      version: 1, format: "pdf",
      position: { kind: "pdf", page: position.page, offset: position.offset },
      view: { kind: "pdf", zoom: state.zoomState, viewMode: state.viewMode, continuous: state.continuousScrolling },
      ...(state.searchedQuery ? { search: { query: state.searchedQuery, active: state.activeMatch } }
        // A restored search still waiting for the first paint is kept too.
        : pendingSearchRestoreRef.current?.pdf === committedRef.current.pdf
          ? { search: { query: pendingSearchRestoreRef.current.query, active: pendingSearchRestoreRef.current.active } } : {}),
    });
  }, [capturePosition]);
  const emitSnapshot = useCallback((snapshot: ReaderSnapshot | null, source: PdfReaderOpenRequest["source"] | undefined) => {
    if (snapshot && source) onSnapshotRef.current?.(snapshot, { name: source.name, path: source.path }, source);
  }, []);
  /** Focuses the page in the next frame, unless an editor or the palette has opened by then (Escape, then `g`). */
  const focusReader = useCallback(() => {
    requestAnimationFrame(() => { if (overlayRef.current === null) viewerRef.current?.focus(); });
  }, []);

  // Where the page keys are taking a continuous view, while it moves.
  const pageScrollTargetRef = useRef<number | null>(null);
  const pageScrollRestRef = useRef<number | undefined>(undefined);
  const scrollToPageTarget = (viewer: HTMLElement, target: number) => {
    pageScrollTargetRef.current = target;
    viewer.scrollTo({ top: target, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    notePageScroll();
  };
  /** Forgets the target once the view has come to rest. */
  const notePageScroll = () => {
    if (pageScrollTargetRef.current === null) return;
    window.clearTimeout(pageScrollRestRef.current);
    pageScrollRestRef.current = window.setTimeout(() => { pageScrollTargetRef.current = null; }, 200);
  };
  useEffect(() => () => window.clearTimeout(pageScrollRestRef.current), []);

  /** Another movement (a jump, the wheel, the pointer) takes over from a pending search reveal and page keys. */
  const cancelSearchReveal = useCallback(() => {
    pageScrollTargetRef.current = null;
    pendingSearchRevealRef.current = null;
    if (searchRevealFrameRef.current !== null) cancelAnimationFrame(searchRevealFrameRef.current);
    searchRevealFrameRef.current = null;
  }, []);
  useLayoutEffect(() => () => {
    cancelSearchReveal();
    activeMatchElementRef.current = null;
  }, [document, cancelSearchReveal]);

  const retainVisibleSearchMatch = useCallback(() => {
    if (pendingSearchRevealRef.current?.context) return;
    const active = activeMatchElementRef.current;
    const viewer = viewerRef.current;
    if (!active?.element.isConnected || active.pdf !== documentRef.current || !viewer) return;
    const rect = active.element.getBoundingClientRect();
    const viewport = viewer.getBoundingClientRect();
    // Do not return to a result the reader has deliberately scrolled away from.
    if (rect.bottom > viewport.top && rect.top < viewport.bottom &&
      rect.right > viewport.left && rect.left < viewport.right) {
      pendingSearchRevealRef.current = { pdf: active.pdf, match: active.match, context: false, ready: false };
    }
  }, []);

  const captureScrollAnchor = useCallback(() => {
    // A new layout or window size: the page keys' target is a place in the old one.
    pageScrollTargetRef.current = null;
    uncoverJump();
    retainVisibleSearchMatch();
    if (zoomAnchorFrameRef.current !== null) cancelAnimationFrame(zoomAnchorFrameRef.current);
    zoomAnchorFrameRef.current = null;
    zoomAnchorRef.current = null;
    const viewer = viewerRef.current;
    const page = pageElementsRef.current[pageNumberRef.current - 1];
    if (viewer && page) {
      scrollAnchorRef.current = {
        page: pageNumberRef.current,
        top: page.getBoundingClientRect().top - viewer.getBoundingClientRect().top,
      };
    }
  }, [retainVisibleSearchMatch]);



  const handlePageRenderError = useCallback((message: string) => setError(message), []);
  const handlePageChange = useCallback((nextPage: number) => {
    if (pendingSearchRevealRef.current && nextPage !== pendingSearchRevealRef.current.match.page) return;
    if (!Number.isInteger(nextPage) || pageNumberRef.current === nextPage) return;
    const navigation = beginNavigation();
    const pdf = documentRef.current;
    void (async () => {
      if (!await ensurePageGeometryRef.current(nextPage) || navigation.aborted || pdf !== documentRef.current) return;
      const viewer = viewerRef.current;
      const page = pageElementsRef.current[nextPage - 1];
      if (viewer && page) {
        scrollAnchorRef.current = {
          page: nextPage,
          top: page.getBoundingClientRect().top - viewer.getBoundingClientRect().top,
          ...(snapshotStateRef.current.continuousScrolling ? { scrollTop: viewer.scrollTop } : {}),
        };
      }
      pageNumberRef.current = nextPage;
      setPageNumber(nextPage);
    })();
  }, []);
  /** PDF.js moved the view while applying a layout: that is not the reader's scrolling since the anchor was taken. */
  const handleLayoutScroll = useCallback((distance: number) => {
    const anchor = scrollAnchorRef.current;
    if (anchor?.scrollTop !== undefined) scrollAnchorRef.current = { ...anchor, scrollTop: anchor.scrollTop + distance };
  }, []);
  const handlePageElements = useCallback((pages: (HTMLDivElement | null)[]) => {
    if (pages.length === pageElementsRef.current.length &&
      pages.every((page, index) => page === pageElementsRef.current[index])) return;
    pageElementsRef.current = pages;
    setPageElementsVersion((version) => version + 1);
  }, []);
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    let rafId: number | null = null;
    let resizeGeneration = 0;
    const updateSize = () => {
      const generation = ++resizeGeneration;
      retainVisibleSearchMatch();
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const nextSize = measureAvailableViewport(viewer);
        if (!hasViewportSizeChanged(viewerSizeRef.current, nextSize, 1)) return;
        captureScrollAnchor();
        void (async () => {
          const needsSpreadGeometry = fitBasis !== "fit-page" && viewMode === "spread" &&
            nextSize.width >= MIN_SPREAD_PAGE_WIDTH * 2 + SPREAD_GAP;
          if (needsSpreadGeometry) {
            let page = pageNumberRef.current;
            while (true) {
              if (!await ensurePageGeometryRef.current(page, "spread", fitBasis, nextSize.width)) return;
              if (generation !== resizeGeneration) return;
              const currentPage = pageNumberRef.current;
              if (currentPage === page) break;
              page = currentPage;
            }
          }
          if (generation !== resizeGeneration) return;
          setViewerSize(nextSize);
        })();
      });
    };
    const observer = new ResizeObserver(updateSize);
    observer.observe(viewer);
    const initialSize = measureAvailableViewport(viewer);
    setViewerSize((prev) => (hasViewportSizeChanged(prev, initialSize, 1) ? initialSize : prev));
    return () => {
      resizeGeneration += 1;
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [captureScrollAnchor, retainVisibleSearchMatch, pageSizes, fitBasis, viewMode]);


  const applyZoomAnchor = useCallback((anchor: ZoomAnchor) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const pdfViewer = pdfViewerRef.current;
    const pages = anchor.pageIndices.map((index) =>
      pageElementsRef.current[index] ?? pdfViewer?.getPageView(index)?.div ?? null,
    );
    const after = getPageElementBounds(pages);
    if (!after) return;
    const delta = getCenterPreservingScrollDelta(anchor.bounds, after, anchor.point);
    viewer.scrollLeft += delta.left;
    viewer.scrollTop += delta.top;
  }, []);

  useLayoutEffect(() => {
    const viewer = viewerRef.current;
    const zoomAnchor = zoomAnchorRef.current;
    if (viewer && zoomAnchor) {
      scrollAnchorRef.current = null;
      if (!zoomAnchor.pointer) zoomAnchorRef.current = null;
      applyZoomAnchor(zoomAnchor);
      if (zoomAnchor.pointer) {
        // PDF.js can recenter again as its page/scale events commit. Retain the
        // same document point through those commits and finish after layout.
        if (zoomAnchorFrameRef.current !== null) cancelAnimationFrame(zoomAnchorFrameRef.current);
        zoomAnchorFrameRef.current = requestAnimationFrame(() => {
          zoomAnchorFrameRef.current = null;
          if (zoomAnchorRef.current !== zoomAnchor) return;
          applyZoomAnchor(zoomAnchor);
          zoomAnchorRef.current = null;
        });
      }
      return;
    }

    if (pendingSearchRevealRef.current) {
      // Retaining the visible match takes priority over the old page-top offset.
      scrollAnchorRef.current = null;
      return;
    }

    const anchor = scrollAnchorRef.current;
    const page = anchor && pageElementsRef.current[anchor.page - 1];
    if (!anchor || !viewer || !page) return;
    const top = page.getBoundingClientRect().top - viewer.getBoundingClientRect().top;
    const scrolled = anchor.scrollTop === undefined ? 0 : viewer.scrollTop - anchor.scrollTop;
    const shift = top - anchor.top + scrolled;
    // Any write, even of the same value, ends the browser's own scroll animation (PageDown, Space, arrows).
    if (anchor.scrollTop === undefined || Math.abs(shift) > 0.5) viewer.scrollTop += shift;
    // The layout moved under a page key: its scroll goes on to the same place in the book.
    if (anchor.scrollTop !== undefined && Math.abs(shift) > 0.5 && pageScrollTargetRef.current !== null) {
      scrollToPageTarget(viewer, pageScrollTargetRef.current + shift);
    }
    scrollAnchorRef.current = null;
  }, [zoomState, viewerSize, pageSizes, viewMode, continuousScrolling, pageElementsVersion, pageScale, pageNumber, applyZoomAnchor]);
  useLayoutEffect(() => {
    const pending = pendingSearchRevealRef.current;
    if (!pending) return;
    // A resize overlay sync may precede React's fit/layout commit. Only consume
    // its reveal after that commit and the existing reading anchors have run.
    pending.ready = true;
    scheduleSearchRevealRef.current();
  }, [zoomState, viewerSize, effectiveViewMode, continuousScrolling, pageScale]);


  useEffect(() => {
    if (overlay === "search") {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    } else if (overlay === "jump") {
      jumpInputRef.current?.focus();
    }
  }, [overlay]);

  useEffect(() => {
    setJumpError("");
  }, [overlay, document]);

  useEffect(() => {
    if (!active) return;
    const restoreReaderFocus = () => {
      const activeElement = window.document.activeElement;
      if (overlay === null && activeElement === window.document.body) {
        focusReader();
      }
    };
    window.addEventListener("focus", restoreReaderFocus);
    return () => window.removeEventListener("focus", restoreReaderFocus);
  }, [active, overlay, focusReader]);

  const releaseTask = useCallback(async (task: PdfLoadingTask | null) => {
    if (!task || !ownedTasksRef.current.delete(task)) return;
    try { await task.destroy(); } catch { /* Already destroyed. */ }
  }, []);

  useEffect(() => () => {
    if (inFlight()) candidateRef.current?.session.transition("dispose");
    candidateRef.current = null;
    // Unmount drains nothing here: position flushing stays with useReadingPosition.
    if (committedRef.current) void closeWithin(committedRef.current.session, () => {});
    committedRef.current = null;
    geometryRef.current?.cancel();
    geometryRef.current = null;
    loadingTaskRef.current = null;
    committedTaskRef.current = null;
    for (const task of ownedTasksRef.current) void releaseTask(task);
  }, [releaseTask]);
  /** Ends the pending open without touching the committed document. */
  const cancelPendingOpen = useCallback((event: Extract<SessionEvent, "supersede" | "close">) => {
    const pending = candidateRef.current;
    if (!pending || pending.settled) return;
    if (pending.session.state === "opening") pending.session.transition(event);
    candidateRef.current = null;
    if (loadingTaskRef.current !== committedTaskRef.current) void releaseTask(loadingTaskRef.current);
    loadingTaskRef.current = committedTaskRef.current;
    setLoading(false);
  }, [releaseTask]);
  useEffect(() => {
    const pending = candidateRef.current;
    if (!pending || pending.settled || pending.acquisition === openGeneration) return;
    cancelPendingOpen("supersede");
  }, [openGeneration, cancelPendingOpen]);
  const openPdfSource = useCallback(async (request: PdfReaderOpenRequest) => {
    if (request.generation !== openGenerationRef.current) return;
    const { source } = request;
    const session = createReaderSession();
    session.transition("open");
    const superseded = candidateRef.current?.session;
    if (superseded?.state === "opening") superseded.transition("supersede");
    const candidate = { session, acquisition: request.generation, settled: false };
    const isCurrent = () => candidateRef.current === candidate
      && request.generation === openGenerationRef.current && !session.signal.aborted;
    candidateRef.current = candidate;
    search.cancelSearch();
    const previousTask = committedTaskRef.current;
    if (loadingTaskRef.current !== previousTask) void releaseTask(loadingTaskRef.current);
    loadingTaskRef.current = previousTask;
    setLoading(true);
    setError("");
    let replacementTask: PdfLoadingTask | null = null;
    let previousBookmarkSession: string | null = null;
    let committedPdf: PdfDocument | null = null;
    let failed = false;
    const takeTask = (task: PdfLoadingTask) => {
      replacementTask = task;
      ownedTasksRef.current.add(task);
      loadingTaskRef.current = task;
    };
    // Claim a prepared task synchronously, before awaiting restoration or parsing.
    if (request.prepared) takeTask(request.prepared.task);
    try {
      const prepared = request.prepared ?? await preparePdfDocument(
        source.bytes,
        isCurrent,
        takeTask,
      );
      if (!prepared) {
        if (isCurrent()) loadingTaskRef.current = previousTask;
        await releaseTask(replacementTask);
        return;
      }
      const { task, pdf, geometry } = prepared;
      if (!isCurrent()) { geometry.cancel(); await releaseTask(task); return; }
      // The replaced document's snapshot, taken before its final save.
      const retiringSnapshot = captureSnapshot(), retiringSource = committedRef.current?.source;
      await flushPositionSave();
      if (!isCurrent()) { geometry.cancel(); await releaseTask(task); return; }
      // A snapshot handed over with the source replaces the saved position.
      const snapshot = source.snapshot === undefined ? null : parseReaderSnapshot(source.snapshot);
      const restoring = snapshot?.format === "pdf" && snapshot.position.kind === "pdf" && snapshot.view.kind === "pdf"
        ? { position: snapshot.position, view: snapshot.view, search: snapshot.search } : null;
      let restoredPosition: ReadingPosition | null = restoring
        ? clampPdfPosition(restoring.position, pdf.numPages) : null;
      let savedView = null;
      if (source.path && !restoring) {
        const loadingView = loadReadingView(source.path);
        try {
          restoredPosition = await loadReadingPosition(source.path);
        } catch (cause) {
          if (isCurrent()) {
            setError(`Could not restore reading position: ${pdfErrorMessage(cause)}`);
          }
        }
        savedView = parseReaderView("pdf", await loadingView);
      }
      // A tab's snapshot, then the book's saved view, then the default.
      const view = restoring?.view ?? savedView ?? { kind: "pdf" as const, zoom: { mode: "fit-page" as const }, viewMode: "single" as const, continuous: false };
      if (!isCurrent()) {
        geometry.cancel();
        await releaseTask(task);
        return;
      }
      const restoredPage = restoredPosition
        ? Math.max(1, Math.min(pdf.numPages, Math.trunc(restoredPosition.page)))
        : 1;
      const restoredOffset = restoredPosition && Number.isFinite(restoredPosition.offset)
        ? Math.max(0, Math.min(1, restoredPosition.offset))
        : 0;
      const hasInitialGeometry = await geometry.ensure(getPageGroupIndices(pdf.numPages, view.viewMode)
        .find(group => group.includes(restoredPage - 1))?.map(index => index + 1) ?? [restoredPage], isCurrent);
      if (!hasInitialGeometry || !isCurrent()) {
        geometry.cancel();
        await releaseTask(task);
        return;
      }
      previousBookmarkSession = bookmarkSessionRef.current;
      if (isTauri() && source.path && request.nativeGeneration !== undefined) {
        const sessionId = await invoke<string>("activate_pdf_bookmarks", { path: source.path, generation: request.nativeGeneration });
        if (!isCurrent()) { try { await retireBookmarkSession(sessionId); } finally { geometry.cancel(); await releaseTask(task); } return; }
        bookmarkSessionRef.current = sessionId;
        setBookmarkSession(sessionId);
      } else {
        bookmarkSessionRef.current = null; setBookmarkSession(null);
      }
      const previousGeometry = geometryRef.current;
      previousGeometry?.cancel();
      geometryRef.current = geometry;
      loadingTaskRef.current = task;
      committedTaskRef.current = task;
      // Hand-off: the replacement commits, then the previous document's session
      // closes (its position was flushed above).
      session.transition("commit");
      const retiring = committedRef.current;
      committedRef.current = { session, pdf, source };
      if (retiring) void closeWithin(retiring.session, () => {});
      committedAcquisitionRef.current = request.generation;
      committedPdf = pdf;
      queueRestoration(source.path || restoring ? { page: restoredPage, offset: restoredOffset } : null);
      setPageNumber(restoredPage);
      setDocumentPath(source.path);
      pageElementsRef.current = [];
      scrollAnchorRef.current = null;
      zoomAnchorRef.current = null;
      setDocument(pdf);
      onDocumentChange(source.name, source);
      setPageSizes([...geometry.sizes]);
      setZoomState(view.zoom);
      setContinuousScrolling(view.continuous);
      setViewMode(view.viewMode);
      if (source.path) viewSaver.opened(source.path, view);
      search.clear();
      // Rerun without navigating (the restored position wins), after the
      // first page has rendered so the search does not delay it.
      pendingSearchRestoreRef.current = restoring?.search ? { pdf, ...restoring.search } : null;
      if (previousBookmarkSession) await retireBookmarkSession(previousBookmarkSession);
      // The replaced document is fully retired: hand over its snapshot.
      if (retiring) emitSnapshot(retiringSnapshot, retiringSource);
    } catch (cause) {
      if (committedPdf) {
        // Ownership has transferred. A cleanup rejection cannot roll back or
        // destroy the PDF now displayed, including after a failed newer open.
        if (documentRef.current === committedPdf || committedTaskRef.current === replacementTask) {
          setError(`Could not retire previous bookmark session: ${pdfErrorMessage(cause)}`);
        }
      } else {
        await releaseTask(replacementTask);
        if (isCurrent()) {
          failed = true;
          loadingTaskRef.current = previousTask;
          const message = openErrorMessage(source.name, pdfErrorMessage(cause));
          setError(message);
          onOpenFailedRef.current?.(message);
        }
      }
    } finally {
      if (committedPdf && previousTask && previousTask !== replacementTask) await releaseTask(previousTask);
      if (isCurrent()) {
        candidate.settled = true;
        setLoading(false);
      }
      // An open that ends without committing failed, or was abandoned as stale.
      if (session.state === "opening") session.transition(failed ? "fail" : "supersede");
    }
  }, [onDocumentChange, queueRestoration, releaseTask, search.cancelSearch, search.clear, search.restore, flushPositionSave, retireBookmarkSession, captureSnapshot, emitSnapshot]);


  useEffect(() => {
    if (!initialSource) return;
    return deferPdfOpen(() => {
      if (initialSource.generation !== openGenerationRef.current) return;
      const opening = openPdfSource(initialSource);
      const lifecycle = lifecycleIsCurrent();
      void opening.finally(() => {
        // A tab woken hidden in the background must not take focus.
        if (lifecycle() && initialSource.generation === openGenerationRef.current && activeRef.current) {
          focusReader();
        }
      });
      onInitialSourceConsumed(initialSource);
    });
  }, [focusReader, initialSource, onInitialSourceConsumed, openPdfSource]);

  // What is left to end of a closed document once its page is off the screen (or this reader is gone).
  const emptyClosedRef = useRef<(() => void) | null>(null);
  const emptyClosed = useCallback(() => {
    const empty = emptyClosedRef.current;
    emptyClosedRef.current = null;
    empty?.();
  }, []);
  useLayoutEffect(emptyClosed, [document, emptyClosed]);
  useLayoutEffect(() => emptyClosed, [emptyClosed]);
  const closeDocument = useCallback(async () => {
    // R2: closing while a replacement loads cancels only that load; the
    // committed document stays open.
    if (inFlight() && candidateRef.current?.session.state === "opening") {
      const replacing = committedRef.current !== null;
      cancelPendingOpen("close");
      // With nothing committed behind the load (a waking tab), the close is the
      // document's: report it so its tab closes instead of staying empty.
      if (!replacing) onDocumentChange(null);
      return;
    }
    if (loading || closingRef.current) return;
    closingRef.current = true;
    const lifecycle = lifecycleIsCurrent();
    const acquisition = openGenerationRef.current;
    const isCurrent = () => lifecycle() && acquisition === openGenerationRef.current;
    setLoading(true);
    const closingSnapshot = captureSnapshot(), closingSource = committedRef.current?.source;
    try {
      await flushPositionSave();
      if (!isCurrent()) return;
      const retiredBookmarkSession = bookmarkSessionRef.current;
      bookmarkSessionRef.current = null; setBookmarkSession(null);
      // The final save succeeded, so the session can close now; a failed or
      // timed-out save returns above and keeps the document and its session.
      // Closing ends this reader's lifecycle: work captured before it is stale.
      const closing = committedRef.current;
      committedRef.current = null;
      candidateRef.current = null;
      if (closing) void closeWithin(closing.session, () => {});
      geometryRef.current?.cancel();
      geometryRef.current = null;
      backgroundGeometryRef.current = null;
      search.cancelSearch();
      search.clear();
      const activeTask = loadingTaskRef.current;
      loadingTaskRef.current = null;
      committedTaskRef.current = null;
      // The next page takes this one's place in one step: the viewer is emptied
      // in the commit that puts the next tab on screen, never a frame before.
      emptyClosedRef.current = () => {
        pdfViewerRef.current?.setDocument(null);
        void releaseTask(activeTask);
      };
      if (!documentRef.current) emptyClosed();
      setDocument(null);
      onDocumentChange(null);
      setDocumentPath(null);
      setPageNumber(1);
      pageNumberRef.current = 1;
      setPageSizes([]);
      setZoomState({ mode: "fit-page" });
      setContinuousScrolling(false);
      setViewMode("single");
      setLoading(false);
      setError("");
      setOverlay(null);
      setJumpInput("");
      setCommandQuery("");
      setPaletteScreen("root");
      paletteParentsRef.current = [];
      activeMatchElementRef.current = null;
      pageElementsRef.current = [];
      scrollAnchorRef.current = null;
      zoomAnchorRef.current = null;
      queueRestoration(null);
      if (retiredBookmarkSession) await retireBookmarkSession(retiredBookmarkSession);
      // The close fully succeeded (final save, session close, bookmark retire).
      emitSnapshot(closingSnapshot, closingSource);
    } catch (cause) {
      if (isCurrent()) setError(`Could not close document: ${pdfErrorMessage(cause)}`);
    } finally {
      closingRef.current = false;
      if (isCurrent()) setLoading(false);
    }
  }, [loading, cancelPendingOpen, onDocumentChange, queueRestoration, releaseTask, search.cancelSearch, search.clear, flushPositionSave, retireBookmarkSession, captureSnapshot, emitSnapshot]);

  const goToPage = useCallback((page: number, jump = false) => {
    cancelSearchReveal();
    if (!totalPages || !Number.isInteger(page)) return;
    const nextPage = Math.max(1, Math.min(totalPages, page));
    if (pageNumberRef.current === nextPage && pdfViewerRef.current?.currentPageNumber === nextPage) return;
    const navigation = beginNavigation();
    const pdf = documentRef.current;
    void (async () => {
      if (!await ensurePageGeometry(nextPage) || navigation.aborted || pdf !== documentRef.current) return;
      if (jump) coverJump(nextPage);
      if (pageNumberRef.current !== nextPage) {
        pageNumberRef.current = nextPage;
        setPageNumber(nextPage);
      }
      const viewer = pdfViewerRef.current;
      if (viewer && viewer.currentPageNumber !== nextPage) viewer.currentPageNumber = nextPage;
    })();
  }, [totalPages, cancelSearchReveal, ensurePageGeometry, coverJump]);

  /** Goes to a page and vertical offset, keeping zoom and layout, as bookmarks do. */
  const goToLocation = useCallback((position: PdfDestinationTarget, fromMarks = false) => {
    const pdf = documentRef.current;
    if (!pdf || !Number.isInteger(position.page) || position.page < 1 || position.page > pdf.numPages) return;
    const navigation = beginNavigation();
    cancelSearchReveal(); scrollAnchorRef.current = null; zoomAnchorRef.current = null;
    void (async () => {
      if (!await ensurePageGeometry(position.page) || navigation.aborted || pdf !== documentRef.current) return;
      coverJump(position.page);
      pageNumberRef.current = position.page; setPageNumber(position.page);
      if (pdfViewerRef.current) pdfViewerRef.current.currentPageNumber = position.page;
      pendingBookmarkRef.current = { pdf, navigation, position, fromMarks };
      requestAnimationFrame(applyBookmark);
    })();
  }, [cancelSearchReveal, ensurePageGeometry, applyBookmark, coverJump]);
  /** A jump: remembers where reading was, then goes. */
  const jumpToLocation = useCallback((position: PdfDestinationTarget, fromMarks = false) => {
    recordJump();
    goToLocation(position, fromMarks);
  }, [recordJump, goToLocation]);
  /** Go to page and Home/End jump only when they change the page. */
  const jumpToPage = useCallback((page: number) => {
    if (page !== pageNumberRef.current) recordJump();
    goToPage(page, true);
  }, [recordJump, goToPage]);
  /** Home and g g: the top of page 1, also from further down that page. */
  const jumpToBeginning = useCallback(() => {
    const viewer = viewerRef.current;
    if (pageNumberRef.current !== 1 || !viewer) { jumpToPage(1); return; }
    if (viewer.scrollTop < 0.5) return;
    recordJump();
    beginNavigation();
    cancelSearchReveal();
    viewer.scrollTo({ top: 0, behavior: "instant" });
  }, [jumpToPage, recordJump, beginNavigation, cancelSearchReveal]);
  const moveThroughHistory = useCallback((direction: "back" | "forward") => {
    const here = captureLocation();
    if (!here) return;
    const target = direction === "back" ? navigationHistory.back(here) : navigationHistory.forward(here);
    if (target) goToLocation(target);
  }, [captureLocation, navigationHistory.back, navigationHistory.forward, goToLocation]);

  const getPdfReadingViewport = useCallback(() => {
    const container = viewerRef.current;
    if (!container) return null;
    const pageViewer = container.querySelector<HTMLElement>(".pdfViewer");
    const style = pageViewer ? getComputedStyle(pageViewer) : null;
    const paddingLeft = Number.parseFloat(style?.paddingLeft ?? "0") || 0;
    const paddingTop = Number.parseFloat(style?.paddingTop ?? "0") || 0;
    const size = measureAvailableViewport(container);
    const rect = container.getBoundingClientRect();
    const left = rect.left + container.clientLeft + paddingLeft;
    const top = rect.top + container.clientTop + paddingTop;
    return { left, top, right: left + size.width, bottom: top + size.height, ...size };
  }, []);
  const scheduleSearchReveal = useCallback(() => {
    if (searchRevealFrameRef.current !== null) cancelAnimationFrame(searchRevealFrameRef.current);
    searchRevealFrameRef.current = requestAnimationFrame(() => {
      searchRevealFrameRef.current = null;
      const pending = pendingSearchRevealRef.current;
      const active = activeMatchElementRef.current;
      const viewer = viewerRef.current;
      const viewport = getPdfReadingViewport();
      if (!pending?.ready || !active || !viewer || !viewport || pending.pdf !== documentRef.current ||
        active.pdf !== pending.pdf || active.match !== pending.match || !active.element.isConnected ||
        pdfViewerRef.current?.pdfDocument !== pending.pdf) return;
      pendingSearchRevealRef.current = null;
      const bounds = active.element.getBoundingClientRect();
      if (pending.context || bounds.top < viewport.top + 4 || bounds.bottom > viewport.bottom - 4 ||
        bounds.left < viewport.left + 4 || bounds.right > viewport.right - 4) {
        viewer.scrollTo({ ...getSearchRevealScroll(bounds, viewport, viewer), behavior: "auto" });
      }
    });
  }, [getPdfReadingViewport]);
  scheduleSearchRevealRef.current = scheduleSearchReveal;
  const captureZoomAnchor = useCallback((pointer?: ZoomPoint) => {
    // The page keys' target belongs to the old size of the pages.
    pageScrollTargetRef.current = null;
    uncoverJump();
    retainVisibleSearchMatch();
    if (zoomAnchorFrameRef.current !== null) cancelAnimationFrame(zoomAnchorFrameRef.current);
    zoomAnchorFrameRef.current = null;
    zoomAnchorRef.current = null;
    const pdfViewer = pdfViewerRef.current;
    const viewport = getPdfReadingViewport();
    if (!pdfViewer || !viewport || !pdfViewer.pagesCount) return;
    const point = pointer ? {
      x: Math.max(viewport.left, Math.min(viewport.right, pointer.x)),
      y: Math.max(viewport.top, Math.min(viewport.bottom, pointer.y)),
    } : { x: viewport.left + viewport.width / 2, y: viewport.top + viewport.height / 2 };
    const hit = pointer ? viewerRef.current?.ownerDocument.elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>(".page[data-page-number]") : null;
    const pointerIndex = hit && viewerRef.current?.contains(hit) ? Number(hit.dataset.pageNumber) - 1 : -1;
    const pageIndex = Math.max(0, pdfViewer.currentPageNumber - 1);
    // In continuous mode the page under the pointer need not be the current page.
    // In gaps/margins, retain the current group's geometry as the fallback.
    const pageIndices = pointerIndex >= 0 && pointerIndex < pdfViewer.pagesCount ? [pointerIndex] :
      getPageGroupIndices(pdfViewer.pagesCount, effectiveViewMode).find((group) => group.includes(pageIndex));
    if (!pageIndices) return;
    const pages = pageIndices.map((index) =>
      pageElementsRef.current[index] ?? pdfViewer.getPageView(index)?.div ?? null,
    );
    const bounds = getPageElementBounds(pages);
    if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return;
    zoomAnchorRef.current = { pageIndices, bounds, point, pointer: pointer !== undefined };
    scrollAnchorRef.current = null;
  }, [effectiveViewMode, getPdfReadingViewport, retainVisibleSearchMatch]);


  const getCurrentPageGroupBounds = useCallback((): RectBounds | null => {
    const viewer = pdfViewerRef.current;
    if (!viewer || !viewer.pagesCount) return null;
    const pageIndex = Math.max(0, viewer.currentPageNumber - 1);
    const pageGroup = getPageGroupIndices(viewer.pagesCount, effectiveViewMode)
      .find((group) => group.includes(pageIndex)) ?? [pageIndex];
    const pages = pageGroup.map((index) =>
      pageElementsRef.current[index] ?? viewer.getPageView(index)?.div ?? null,
    );
    return getPageElementBounds(pages);
  }, [effectiveViewMode]);

  const getPdfZoomOverflow = useCallback((): PdfZoomOverflow => {
    const viewport = getPdfReadingViewport();
    const bounds = getCurrentPageGroupBounds();
    if (!viewport || !bounds) return { horizontal: false, vertical: false };
    return {
      horizontal: bounds.right - bounds.left > viewport.width + 0.5,
      vertical: bounds.bottom - bounds.top > viewport.height + 0.5,
    };
  }, [getCurrentPageGroupBounds, getPdfReadingViewport]);

  const isPdfZoomedIn = useCallback(() => {
    const overflow = getPdfZoomOverflow();
    return overflow.horizontal || overflow.vertical;
  }, [getPdfZoomOverflow]);

  const panPdf = useCallback((direction: PdfPanDirection): boolean => {
    cancelSearchReveal();
    const container = viewerRef.current;
    const viewport = getPdfReadingViewport();
    const bounds = getCurrentPageGroupBounds();
    if (!container || !viewport || !bounds) return false;
    const distance = 40;
    const isVertical = direction === "up" || direction === "down";
    const dir: -1 | 1 = direction === "up" || direction === "left" ? -1 : 1;
    const delta = isVertical
      ? getPagePanDelta(bounds.top, bounds.bottom, viewport.top, viewport.bottom, dir, distance)
      : getPagePanDelta(bounds.left, bounds.right, viewport.left, viewport.right, dir, distance);
    if (Math.abs(delta) <= 0.5) return false;
    const previousScroll = isVertical ? container.scrollTop : container.scrollLeft;
    container.scrollBy({
      left: isVertical ? 0 : delta,
      top: isVertical ? delta : 0,
      behavior: "auto",
    });
    const moved = Math.abs((isVertical ? container.scrollTop : container.scrollLeft) - previousScroll);
    return moved > 0.5;
  }, [getCurrentPageGroupBounds, getPdfReadingViewport, cancelSearchReveal]);
  const scrollPdfContinuous = useCallback((direction: PdfPanDirection) => {
    cancelSearchReveal();
    const distance = 48;
    viewerRef.current?.scrollBy({
      left: direction === "left" ? -distance : direction === "right" ? distance : 0,
      top: direction === "up" ? -distance : direction === "down" ? distance : 0,
      behavior: "auto",
    });
  }, [cancelSearchReveal]);

  const scrollPdfPage = useCallback((direction: -1 | 1, repeat: boolean) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const target = pageScrollTarget({ scrollTop: viewer.scrollTop, target: pageScrollTargetRef.current, height: viewer.clientHeight,
      max: viewer.scrollHeight - viewer.clientHeight, direction, repeat });
    if (target === null) return;
    cancelSearchReveal();
    scrollToPageTarget(viewer, target);
  }, [cancelSearchReveal]);

  const panPdfPage = useCallback((direction: -1 | 1): boolean => {
    cancelSearchReveal();
    const container = viewerRef.current;
    const viewport = getPdfReadingViewport();
    const bounds = getCurrentPageGroupBounds();
    if (!container || !viewport || !bounds) return false;
    const delta = getPagePanDelta(
      bounds.top,
      bounds.bottom,
      viewport.top,
      viewport.bottom,
      direction,
      viewport.height * 0.85,
    );
    if (Math.abs(delta) <= 0.5) return false;
    const previousTop = container.scrollTop;
    container.scrollBy({ top: delta, behavior: "auto" });
    return Math.abs(container.scrollTop - previousTop) > 0.5;
  }, [getCurrentPageGroupBounds, getPdfReadingViewport, cancelSearchReveal]);

  const scrollPdfToPageEdge = useCallback((edge: "top" | "bottom") => {
    cancelSearchReveal();
    const container = viewerRef.current;
    const viewport = getPdfReadingViewport();
    const bounds = getCurrentPageGroupBounds();
    if (!container || !viewport || !bounds) return;
    const delta = edge === "top" ? bounds.top - viewport.top : bounds.bottom - viewport.bottom;
    container.scrollBy({ top: delta, behavior: "auto" });
  }, [getCurrentPageGroupBounds, getPdfReadingViewport, cancelSearchReveal]);
  const pendingPageEdgeRef = useRef<"top" | "bottom" | null>(null);

  const confirmAndAlignPageEdge = useCallback((): boolean => {
    const edge = pendingPageEdgeRef.current;
    if (!edge) return true;
    const container = viewerRef.current;
    const viewport = getPdfReadingViewport();
    const bounds = getCurrentPageGroupBounds();
    if (!container || !viewport || !bounds || bounds.bottom <= bounds.top) return false;

    const pageHeight = bounds.bottom - bounds.top;
    const delta = edge === "top" ? bounds.top - viewport.top : bounds.bottom - viewport.bottom;

    if (Math.abs(delta) <= 1.0) {
      pendingPageEdgeRef.current = null;
      return true;
    }

    const pageFitsInViewport = pageHeight <= viewport.height + 0.5 &&
      bounds.top >= viewport.top - 1.0 &&
      bounds.bottom <= viewport.bottom + 1.0;

    const prevTop = container.scrollTop;
    container.scrollBy({ top: delta, behavior: "auto" });

    const updatedViewport = getPdfReadingViewport();
    const updatedBounds = getCurrentPageGroupBounds();
    if (!updatedViewport || !updatedBounds) return false;

    const remaining = edge === "top"
      ? updatedBounds.top - updatedViewport.top
      : updatedBounds.bottom - updatedViewport.bottom;

    if (Math.abs(remaining) <= 1.0) {
      pendingPageEdgeRef.current = null;
      return true;
    }

    if (pageFitsInViewport && Math.abs(container.scrollTop - prevTop) <= 0.5) {
      pendingPageEdgeRef.current = null;
      return true;
    }

    return false;
  }, [getCurrentPageGroupBounds, getPdfReadingViewport]);

  const navigatePageWithBoundary = useCallback((direction: -1 | 1) => {
    const targetPage = getAdjacentPageNumber(pageNumberRef.current, direction, totalPages, effectiveViewMode);
    if (targetPage === pageNumberRef.current) return;
    pendingPageEdgeRef.current = direction < 0 ? "bottom" : "top";
    goToPage(targetPage);
  }, [effectiveViewMode, goToPage, totalPages]);

  const handleZoomChange = useCallback((direction: number, pointer?: ZoomPoint) => {
    const basis = zoomState.mode === "manual" ? zoomState.basis : zoomState.mode;
    const factor = zoomState.mode === "manual" ? zoomState.factor : 1;
    const nextFactor = getNextZoomFactor(factor, direction);
    if (nextFactor === factor) return;
    captureZoomAnchor(pointer);
    setZoomState({ mode: "manual", basis, factor: nextFactor });
  }, [captureZoomAnchor, zoomState]);
  const zoomChangeRef = useRef(handleZoomChange);
  zoomChangeRef.current = handleZoomChange;

  const cancelWheelZoom = useCallback(() => {
    if (wheelZoomFrameRef.current !== null) cancelAnimationFrame(wheelZoomFrameRef.current);
    if (zoomAnchorFrameRef.current !== null) cancelAnimationFrame(zoomAnchorFrameRef.current);
    zoomAnchorFrameRef.current = null;
    if (zoomAnchorRef.current?.pointer) zoomAnchorRef.current = null;
    wheelZoomFrameRef.current = null;
    pendingWheelZoomRef.current = null;
    wheelZoomStateRef.current.distance = 0;
    wheelZoomStateRef.current.lastEventAt = Number.NEGATIVE_INFINITY;
  }, []);

  const handlePdfWheel = useCallback((event: WheelEvent) => {
    const target = event.target;
    const modified = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
    const blocked = overlay !== null || event.defaultPrevented || !event.cancelable ||
      !pdfViewerRef.current || (target instanceof Element && target.closest(
        ".status-bar, .command-palette, input, textarea, select, button, [contenteditable], [role='textbox']",
      ) !== null);
    if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey &&
      !blocked && pdfViewerRef.current!.pagesCount > 0) {
      const startingZoom = wheelZoomStateRef.current.lastEventAt === Number.NEGATIVE_INFINITY;
      const direction = getWheelZoomDirection(wheelZoomStateRef.current, {
        deltaY: event.deltaY, deltaMode: event.deltaMode, now: performance.now(),
      }, event.deltaMode === 2 ? getPdfReadingViewport()?.height ?? 0 : 0);
      if (direction === null) {
        cancelWheelZoom();
        return;
      }
      // Own valid Ctrl+Wheel even below the threshold and at zoom limits:
      // never fall through to scrolling, page turns, or WebKit page zoom.
      event.preventDefault();
      if (startingZoom) pagedWheelStateRef.current = createPagedWheelState();
      const point = { x: event.clientX, y: event.clientY };
      if (pendingWheelZoomRef.current) pendingWheelZoomRef.current.point = point;
      if (direction !== 0) {
        pendingWheelZoomRef.current = { direction, point };
        if (wheelZoomFrameRef.current === null) {
          wheelZoomFrameRef.current = requestAnimationFrame(() => {
            wheelZoomFrameRef.current = null;
            const pending = pendingWheelZoomRef.current;
            pendingWheelZoomRef.current = null;
            // Merge a frame's events into one 5% step, with no deferred backlog.
            if (pending) zoomChangeRef.current(pending.direction, pending.point);
          });
        }
      }
      return;
    }
    cancelWheelZoom();
    const nativeOnly = continuousScrolling || modified || blocked;
    const viewport = nativeOnly ? null : getPdfReadingViewport();
    const bounds = nativeOnly ? null : getCurrentPageGroupBounds();
    const pageBounds = {
      width: bounds ? bounds.right - bounds.left : 0,
      height: bounds ? bounds.bottom - bounds.top : 0,
    };
    const action = getPagedWheelAction(pagedWheelStateRef.current, {
      deltaX: event.deltaX,
      deltaY: event.deltaY,
      deltaMode: event.deltaMode,
      now: performance.now(),
      continuousScrolling,
      modified,
      blocked,
    }, pageBounds, viewport ?? pageBounds);
    // PDF.js PAGE mode mounts only the active group. Native overflow therefore
    // scrolls and clamps within that group, without a competing custom scroll.
    if (action === null) return;
    event.preventDefault();
    if (action !== 0) navigatePageWithBoundary(action);
  }, [continuousScrolling, overlay, getPdfReadingViewport, getCurrentPageGroupBounds, navigatePageWithBoundary, cancelWheelZoom]);

  useEffect(() => {
    const viewport = viewerRef.current;
    if (!viewport) return;
    viewport.addEventListener("wheel", handlePdfWheel, { passive: false });
    return () => {
      viewport.removeEventListener("wheel", handlePdfWheel);
      cancelWheelZoom();
    };
  }, [handlePdfWheel, cancelWheelZoom]);
  useEffect(() => {
    pagedWheelStateRef.current = createPagedWheelState();
    // A wheel-driven page change must not rearm its own continuing burst.
  }, [continuousScrolling, overlay, document, zoomState, viewerSize, effectiveViewMode]);
  useLayoutEffect(() => {
    // Cancel before a queued zoom frame can act on a changed reader context.
    cancelWheelZoom();
  }, [continuousScrolling, overlay, document, viewerSize, effectiveViewMode, cancelWheelZoom]);

  useLayoutEffect(() => {
    confirmAndAlignPageEdge();
  }, [pageNumber, confirmAndAlignPageEdge]);

  // First paint is a page visible with current pixels (onPageShown), not its
  // render: with saved colours in a pixel mode the canvas stays hidden until
  // its recolour commits, and a waking tab's picture must cover it until then.
  const handlePageShown = useCallback((page: number) => {
    jumpArrived(page);
    const painted = documentRef.current;
    if (!painted || firstPaintedDocumentRef.current === painted) return;
    firstPaintedDocumentRef.current = painted;
    onFirstPagePaintedRef.current?.();
    const restore = pendingSearchRestoreRef.current;
    pendingSearchRestoreRef.current = null;
    if (restore?.pdf === painted) search.restore(painted, restore.query, restore.active);
  }, [search.restore, jumpArrived]);

  const handlePageRendered = useCallback((renderedPage: number) => {
    if (renderedPage === pageNumberRef.current && pendingPageEdgeRef.current) {
      confirmAndAlignPageEdge();
    }
    retryRestoration(renderedPage);
    applyBookmark();
    const geometry = geometryRef.current;
    const page = pageElementsRef.current[renderedPage - 1];
    const canvas = page?.querySelector("canvas");
    if (renderedPage !== pageNumberRef.current || !geometry || backgroundGeometryRef.current === geometry ||
      !canvas || canvas.width <= 0 || canvas.height <= 0 || !page?.querySelector(".textLayer")?.textContent?.trim()) return;
    const task = committedTaskRef.current;
    const pdf = documentRef.current;
    if (!task || !pdf) return;
    backgroundGeometryRef.current = geometry;
    void geometry.discoverRemaining(
      () => geometryRef.current === geometry && committedTaskRef.current === task && documentRef.current === pdf,
      () => {},
    );
  }, [confirmAndAlignPageEdge, retryRestoration, applyBookmark]);

  const registerActiveMatchElement = useCallback((index: number, element: HTMLDivElement | null) => {
    const match = matches[index];
    if (index !== activeMatchRef.current || !element?.isConnected || !document || !match ||
      pdfViewerRef.current?.pdfDocument !== document) return;
    activeMatchElementRef.current = { element, match, pdf: document };
    if (pendingSearchRevealRef.current) scheduleSearchReveal();
  }, [matches, activeMatchRef, document, scheduleSearchReveal]);



  const restoreFitWidth = useCallback(() => {
    const navigation = beginNavigation();
    const currentPage = pageNumberRef.current;
    void (async () => {
      if (!await ensurePageGeometry(currentPage, viewMode, "fit-width") || navigation.aborted) return;
      captureScrollAnchor();
      setZoomState({ mode: "fit-width" });
    })();
  }, [captureScrollAnchor, ensurePageGeometry, viewMode]);
  // The page read when a continuous view changed to two pages. Its row has the
  // first page's number, so going back to one page returns to the page itself.
  const spreadPageRef = useRef<{ pdf: PdfDocument | null; page: number } | null>(null);
  const captureViewModeAnchor = useCallback((nextMode: ViewMode) => {
    captureScrollAnchor();
    const { continuousScrolling: continuous } = snapshotStateRef.current;
    const from = spreadPageRef.current, pdf = documentRef.current, viewer = viewerRef.current;
    if (nextMode === "spread") {
      if (effectiveViewMode !== "spread") spreadPageRef.current = continuous ? { pdf, page: pageNumberRef.current } : null;
      return;
    }
    spreadPageRef.current = null;
    if (!continuous || effectiveViewMode !== "spread" || !viewer || !pdf || from?.pdf !== pdf) return;
    const row = getPageGroupIndices(pdf.numPages, "spread").find(group => group.includes(from.page - 1));
    const page = row?.includes(pageNumberRef.current - 1) ? pageElementsRef.current[from.page - 1] : null;
    if (page) scrollAnchorRef.current = { page: from.page, top: page.getBoundingClientRect().top - viewer.getBoundingClientRect().top };
  }, [captureScrollAnchor, effectiveViewMode]);
  const changeViewMode = useCallback((nextMode: ViewMode) => {
    const current = zoomState;
    const nextFit: FitMode = current.mode === "manual"
      ? current.basis === "fit-width" ? current.basis : nextMode === "spread" ? "fit-spread" : "fit-page"
      : nextMode === "spread" && current.mode === "fit-page" ? "fit-spread"
        : nextMode === "single" && current.mode === "fit-spread" ? "fit-page"
        : current.mode;
    const navigation = beginNavigation();
    const currentPage = pageNumberRef.current;
    void (async () => {
      if (!await ensurePageGeometry(currentPage, nextMode, nextFit) || navigation.aborted) return;
      captureViewModeAnchor(nextMode);
      setViewMode(nextMode);
      setZoomState((value) => value.mode === "manual"
        ? { ...value, basis: value.basis === "fit-width" ? value.basis : nextFit }
        : nextFit === value.mode ? value : { mode: nextFit });
    })();
  }, [captureViewModeAnchor, ensurePageGeometry, zoomState]);

  const runReaderCommand = useCallback((command: ReaderCommandId) => {
    const color = highlightCommandColor(command);
    if (color !== undefined) { selection.dismiss(); void highlights.highlightSelection(color); return; }
    highlights.invalidateInvocation();
    const theme = commandTheme(command);
    if (theme) {
      setRecolorSettings((current) => applyPdfTheme(current, theme));
      showTheme(null);
      return;
    }
    switch (command) {
      case "open_document":
        onOpenDocument(focusReader);
        break;
      case "open_in_new_tab":
        onOpenDocument(focusReader, "new");
        break;
      case "close_document":
        closeDocument();
        break;
      case "toggle_night_mode":
        onToggleNightMode();
        break;
      case "search":
        if (!document) return;
        highlights.invalidateInvocation();
        setOverlay("search");
        break;
      case "single_page_view":
        changeViewMode("single");
        break;
      case "two_page_spread":
        changeViewMode("spread");
        break;
      case "toggle_continuous_scrolling":
        captureScrollAnchor();
        setContinuousScrolling((current) => !current);
        break;
      case "next_item":
        stepMatch(1);
        break;
      case "previous_item":
        stepMatch(-1);
        break;
      case "goto_page_with_page_number":
        if (!totalPages) return;
        setJumpInput("");
        setJumpError("");
        setOverlay("jump");
        break;
      case "next_page":
        goToPage(getAdjacentPageNumber(pageNumberRef.current, 1, totalPages, effectiveViewMode));
        break;
      case "previous_page":
        goToPage(getAdjacentPageNumber(pageNumberRef.current, -1, totalPages, effectiveViewMode));
        break;
      case "goto_beginning":
        jumpToBeginning();
        break;
      case "goto_end":
        jumpToPage(totalPages);
        break;
      case "history_back":
        moveThroughHistory("back");
        break;
      case "history_forward":
        moveThroughHistory("forward");
        break;
      case "zoom_in":
        handleZoomChange(1);
        break;
      case "zoom_out":
        handleZoomChange(-1);
        break;
      case "fit_to_page_width":
        restoreFitWidth();
        break;
      case "fit_to_page":
        void (async () => {
          if (!await ensurePageGeometry(pageNumberRef.current, "single", "fit-page")) return;
          captureViewModeAnchor("single");
          setViewMode("single");
          setZoomState({ mode: "fit-page" });
        })();
        break;
      case "fit_to_spread":
        void (async () => {
          if (!await ensurePageGeometry(pageNumberRef.current, "spread", "fit-spread")) return;
          captureViewModeAnchor("spread");
          setViewMode("spread");
          setZoomState({ mode: "fit-spread" });
        })();
        break;
      case "toggle_recolor":
        setRecolorSettings((current) => ({ ...current, recolor: !current.recolor }));
        break;
      case "recolor_toggle_keephue":
        setRecolorSettings((current) => ({ ...current, recolorKeephue: !current.recolorKeephue }));
        break;
      case "recolor_toggle_reverse_video":
        setRecolorSettings((current) => ({ ...current, recolorReverseVideo: !current.recolorReverseVideo }));
        break;
      case "recolor_toggle_adjust_lightness":
        setRecolorSettings((current) => ({ ...current, recolorAdjustLightness: !current.recolorAdjustLightness }));
        break;
      case "recolor_set_lightcolor":
        setCustomColorTarget("light");
        setColorInput(recolorSettings.recolorLightcolor);
        setOverlay("recolor-color");
        requestAnimationFrame(() => colorInputRef.current?.focus());
        break;
      case "recolor_set_darkcolor":
        setCustomColorTarget("dark");
        setColorInput(recolorSettings.recolorDarkcolor);
        setOverlay("recolor-color");
        requestAnimationFrame(() => colorInputRef.current?.focus());
        break;
    }
  }, [stepMatch, totalPages, goToPage, jumpToPage, jumpToBeginning, moveThroughHistory, effectiveViewMode, handleZoomChange, ensurePageGeometry, restoreFitWidth, changeViewMode, captureScrollAnchor, captureViewModeAnchor, onToggleNightMode, onOpenDocument, closeDocument, document, recolorSettings, showTheme]);

  // The text panel, for a word's meaning. `wordAt`: the selection last looked up, shown or on its way; `wordPlace`: where the page was.
  const [wordPanel, setWordPanel] = useState<{ id: number; entry: WordEntry; selection: SelectedText | null } | null>(null);
  const wordPanelRef = useRef(wordPanel);
  const wordAt = useRef<SelectedText | null>(null);
  const wordPlace = useRef<{ left: number; top: number } | null>(null);
  const wordId = useRef(0);
  /** What was selected when the palette opened, for its Look up word: its input takes the selection. Forgotten when it closes. */
  const paletteSelection = useRef<SelectedText | null>(null);
  const showWord = (entry: WordEntry, selection: SelectedText | null) => {
    wordPanelRef.current = { id: ++wordId.current, entry, selection };
    setWordPanel(wordPanelRef.current);
  };
  /** Closes the panel, and forgets a meaning on its way. */
  const dropWord = () => {
    committedRef.current?.session.cancelOperation("word");
    wordAt.current = null;
    wordPlace.current = null;
    if (wordPanelRef.current) { wordPanelRef.current = null; setWordPanel(null); }
  };
  const keepWordPlace = () => { wordPlace.current = viewerRef.current && { left: viewerRef.current.scrollLeft, top: viewerRef.current.scrollTop }; };
  // The colours by what is selected. A tab that is not shown has none.
  const [selection] = useState(() => createSelectionWatch(() => pdfSelection(pdfViewerElementRef.current)));
  useEffect(() => {
    if (!active) return;
    const watching = new AbortController();
    selection.watch(window.document, watching.signal);
    return () => watching.abort();
  }, [active, selection]);
  useLayoutEffect(selection.update, [selection, document, active, overlay, pageNumber, pageScale, effectiveViewMode, continuousScrolling]);
  /** `d`, or its command: the meaning of what is selected, or none on the same selection again. */
  const lookUpSelection = async (selection: SelectedText | null) => {
    const owner = committedRef.current;
    if (!owner) return;
    if (!selection) { messages.post("hint", "Select a word first"); return; }
    if (sameSelection(wordAt.current, selection)) { dropWord(); return; }
    messages.clear("hint");
    owner.session.cancelOperation("word");
    wordAt.current = selection;
    keepWordPlace();
    const entry = await lookUpEntry(owner.session, askDictionary, selection.text, message => { dropWord(); messages.post("hint", message); });
    if (entry && committedRef.current === owner) showWord(entry, selection);
  };
  // The panel goes when the page moves or changes size, when something else opens, and with the tab or the book.
  useLayoutEffect(() => { if (overlay !== null) dropWord(); else paletteSelection.current = null; }, [overlay]);
  useLayoutEffect(() => dropWord(), [document, active, pageNumber, pageScale, effectiveViewMode, continuousScrolling]);

  const hints = useLinkHints(() => messages.post("hint", "No links on this page"));
  const hintPlace = useRef({ left: 0, top: 0 });
  /** `f`: letters on the links in view, once a jump has landed and the links are drawn, or after `LINKS_WAIT_MS`. */
  const showLinks = () => {
    // Links under it could not be read.
    dropWord();
    const read = () => {
      const viewer = pdfViewerRef.current, container = viewerRef.current;
      if (!viewer || !container || !documentRef.current) return null;
      hintPlace.current = { left: container.scrollLeft, top: container.scrollTop };
      return visiblePdfLinks(viewer, container);
    };
    const atRest = () => {
      const target = pageScrollTargetRef.current, container = viewerRef.current;
      return !jumpCoverRef.current && !pendingBookmarkRef.current && !pendingSearchRevealRef.current?.context
        && (pdfViewerRef.current?.currentPageNumber ?? pageNumberRef.current) === pageNumberRef.current
        && (target === null || !container || Math.abs(container.scrollTop - target) < 1);
    };
    const page = atRest() ? read() : null;
    if (!documentRef.current) return;
    if (page?.ready) { hints.show(() => page); return; }
    const end = performance.now() + LINKS_WAIT_MS;
    hints.show(read, (async () => {
      do await new Promise(resolve => setTimeout(resolve, 16));
      while (performance.now() < end && !(atRest() && read()?.ready));
    })());
  };
  useLayoutEffect(() => { if (overlay !== null) hints.drop(); }, [overlay]);
  useLayoutEffect(() => hints.drop(), [document, active]);
  // The page a jump lands on is the one its letters wait for.
  useLayoutEffect(() => hints.drop(true), [pageNumber, pageScale, effectiveViewMode, continuousScrolling]);

  const closeOverlay = useCallback(() => {
    highlights.discard();
    // A message the palette showed goes with it, not on to the footer.
    if (overlayRef.current === "commands") highlights.say("");
    if (overlayRef.current === "search") { setStepped(false); askSearch(); }
    bookmarks.clearSelection();
    paletteParentsRef.current = [];
    setPaletteScreen("root");
    setCommandQuery("");
    setOverlay(null);
    focusReader();
  }, []);

  // Tab switches: leaving closes the Index and hands over a snapshot (the
  // tab may sleep later); returning picks up appearance changed in another
  // tab and moves focus to this reader.
  const wasActiveRef = useRef(active);
  useEffect(() => {
    if (wasActiveRef.current === active) return;
    wasActiveRef.current = active;
    messages.endShort();
    quietSearch();
    if (!active) {
      if (overlay) {
        highlights.discard(); bookmarks.clearSelection(); paletteParentsRef.current = [];
        setCommandQuery(""); setOverlay(null); setPaletteScreen("root");
      }
      emitSnapshot(captureSnapshot(), committedRef.current?.source);
      return;
    }
    const latest = currentRecolorSettings();
    if (JSON.stringify(latest) !== JSON.stringify(committedRecolorSettingsRef.current)) {
      committedRecolorSettingsRef.current = latest;
      setRecolorSettings(latest);
    }
    focusReader();
  }, [active]);
  const busy = searching || highlights.ready || highlights.pending;
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  useEffect(() => { onBusyChangeRef.current?.(busy); }, [busy]);

  const searchReady = normalizeSearchQuery(searchQuery) === searchedQuery;
  useReaderKeyboard(
    {
      readerKind: "pdf",
      active,
      shellTabKeys: true,
      documentIdentity: document,
      overlay,
      searchReady,
      matchCount: matches.length,
      jumpInput,
      continuousScrolling,
      pageCount: totalPages,
    },
    {
      closePanel: () => {
        const had = !!wordAt.current || !!wordPanelRef.current;
        dropWord();
        return had || selection.dismiss();
      },
      hintKey: hints.key,
      closeOverlay,
      moveMatch: stepMatch,
      clearSearch,
      runSearch: () => {
        const pdf = documentRef.current, location = captureLocation();
        searchOriginRef.current = pdf && location ? { pdf, location } : null;
        void search.runSearch(location);
      },
      goToPage: jumpToPage,
      reportInvalidPage: setJumpError,
      runCommand: id => {
        hints.drop();
        if (id === "show_links") { messages.clear("hint"); showLinks(); }
        else if (id === "mark_location") void bookmarks.action("add");
        else if (id === "show_tabs") { if (document) openCommandIndex("root", "@"); }
        else if (id === "show_bookmarks") { if (document) openCommandIndex("marks"); }
        else if (id === "show_highlights") { if (document) openCommandIndex("highlights"); }
        else if (id === "go_to_contents") { if (document) openCommandIndex("contents"); }
        else if (id === "look_up_word") void lookUpSelection(pdfSelection(pdfViewerElementRef.current));
        else if (id === "next_chapter" || id === "previous_chapter") moveChapter(id === "next_chapter" ? 1 : -1);
        else runReaderCommand(id);
      },
      isPdfZoomedIn,
      getPdfZoomOverflow,
      panPdf,
      panPdfPage,
      navigatePageWithBoundary,
      scrollPdfToPageEdge,
      scrollPdfContinuous,
      scrollPdfPage,
      setOverlay: (next) => {
        if (next === "commands") { openCommandIndex(); return; }

        highlights.invalidateInvocation();
        setOverlay(next);
      },
    },
  );

  const dismissError = () => setError("");
  useEscapeDismiss(active && !!error, dismissError);
  // Links in the page: internal ones are jumps, external ones go to the system browser.
  const pdfLinks: PdfLinkHandlers = {
    destination: dest => {
      const pdf = documentRef.current;
      if (!pdf) return;
      void resolvePdfDestination(pdf, dest).then(target => {
        if (target && pdf === documentRef.current) jumpToLocation(target);
      });
    },
    page: page => jumpToLocation({ page, offset: 0 }),
    namedAction: action => {
      if (isNamedAction(action)) runReaderCommand(PDF_NAMED_ACTIONS[action]);
    },
    external: href => {
      void openExternalLink(href).catch(cause => setError(`Could not open link: ${String(cause)}`));
    },
  };
  // The footer shows "Commands" until the palette has been opened once (the
  // `hints` settings section). Read on each render: a background reader picks
  // it up when it is shown again.
  const commandsHint = !currentHints().commandsSeen;
  useEffect(() => {
    if (overlay === "commands") markCommandsSeen();
  }, [overlay]);
  /** Opens the palette at its root or, by a direct key, at a list (Back then returns to the page), with `query` typed. */
  function openCommandIndex(screen: PdfPaletteScreen = "root", query = "") {
    if (overlayRef.current !== "commands") paletteSelection.current = pdfSelection(pdfViewerElementRef.current);
    // The selection is copied at once and checked behind the open palette: a key typed right after `:` is the palette's.
    void highlights.prepare();
    paletteParentsRef.current = [];
    setPaletteScreen(screen); setCommandQuery(query); setOverlay("commands");
    // Marks are listed for the ' prefix too.
    if (documentRef.current) void bookmarks.action("list");
  }
  // The tab switcher's preview panel (palette.tabPreview), off by default.
  const [tabPreview, setTabPreviewState] = useState(() => currentPaletteSettings().tabPreview);
  // The tabs, read once each time the switcher opens.
  const switcherReadRef = useRef<SwitcherInput | null>(null);
  /** `]` and `[`: the next or previous top-level contents entry (a chapter), by page. */
  function moveChapter(direction: 1 | -1) {
    if (!document) return;
    const pages = loadedContents ? chapterPages(loadedContents) : [];
    // A short footer hint instead of silence: no outline, or no chapter that way.
    if (!pages.length) { messages.post("hint", NO_CONTENTS_MESSAGE); return; }
    const current = pageNumberRef.current;
    const page = direction > 0 ? pages.filter(p => p > current).sort((a, b) => a - b)[0] : pages.filter(p => p < current).sort((a, b) => b - a)[0];
    if (page === undefined) messages.post("hint", direction > 0 ? "Last chapter" : "First chapter");
    else goToPage(page);
  }
  const highlightsList = paletteScreen === "highlights";
  /** Goes to a highlight's passage from the list; a newer navigation or another document wins. */
  function jumpToHighlight(anchor: PdfTextAnchor) {
    const pdf = documentRef.current, navigation = beginNavigation();
    if (!pdf || !highlightOwner) return;
    void highlightOwner.locate(anchor).then(place => {
      if (navigation.aborted || pdf !== documentRef.current) return;
      if (!place || place.page > pdf.numPages) { highlights.say(failure("Highlight not found")); return; }
      jumpToLocation({ page: place.page, offset: place.offset }, true);
    });
  }
  const meanings = usePaletteMeanings(overlay === "commands" && paletteScreen === "root" && document && !loading ? paletteWord(commandQuery) : null,
    () => committedRef.current?.session, askDictionary);
  const palette = meanings.hold(overlay === "commands" ? buildPalette() : null);
  // The Marks list, opened from the root, `M` or `'`, and Highlights (the root or `a`): they have their own keys.
  const markList = paletteScreen === "marks" || paletteScreen === "root" && parsePaletteQuery(commandQuery).kind === "marks";
  function buildPalette() {
    const hasDocument = document !== null && !loading;
    const showHint = (hint?: { id: string; key: string }) => {
      const next = hint && nextTimeHint(hint.id, hint.key);
      if (next) messages.post("hint", next);
    };
    /** Runs an ordinary command: the palette closes first. */
    const runAndClose = (id: ReaderCommandId, hint?: { id: string; key: string }) => {
      paletteParentsRef.current = []; setPaletteScreen("root"); setCommandQuery(""); setOverlay(null);
      runReaderCommand(id);
      if (!["open_document", "open_in_new_tab", "search", "goto_page_with_page_number", "recolor_set_lightcolor", "recolor_set_darkcolor"].includes(id)) {
        focusReader();
      }
      showHint(hint);
    };
    /** Applies a choice and keeps the list open (theme, size, view, colours). */
    const runInPlace = (id: ReaderCommandId, hint?: { id: string; key: string }) => { runReaderCommand(id); showHint(hint); };
    const openList = (next: PdfPaletteScreen) => {
      paletteParentsRef.current.push({ screen: paletteScreen, query: commandQuery });
      setPaletteScreen(next); setCommandQuery("");
      if (next === "marks") void bookmarks.action("list");
    };
    const closeAndFocus = () => { paletteParentsRef.current = []; setPaletteScreen("root"); setCommandQuery(""); setOverlay(null); focusReader(); };
    const hintOf = (key: string, id: string) => firstKey(key) ? { id, key: firstKey(key) } : undefined;
    const commandEntry = (command: ReaderCommand, run: (hint?: { id: string; key: string }) => void, label = command.label ?? command.id): PaletteEntry => {
      const state = command.state ?? commandStates[command.id];
      const hint = hintOf(command.shortcut, command.key ?? command.id);
      return {
        row: { key: command.key ?? command.id, label, right: firstKey(command.shortcut) || undefined, disabled: command.disabled,
          current: !!(command.current || state?.active),
          description: state?.text },
        run: () => run(hint), ...commandNames(command), hint,
      };
    };
    const catalogCommand = (id: ReaderCommandId) => READER_COMMANDS.find(command => command.id === id)!;
    const leaf = (command: ReaderCommand, label?: string) => commandEntry(command, hint => runInPlace(command.id, hint), label);
    const closing = (command: ReaderCommand, label?: string) => commandEntry(command, hint => runAndClose(command.id, hint), label);

    const contentsEntries: PaletteEntry[] = contentsCommands.map(command => ({
      row: { key: command.key!, label: command.label ?? "", right: command.shortcut || undefined, depth: command.depth, disabled: command.disabled,
        current: command.current, description: command.current ? "Current section" : undefined },
      run: () => {
        const entry = loadedContents?.entries[Number(command.value)];
        const target = loadedContents?.targets[Number(command.value)];
        closeOverlay();
        if (target) jumpToLocation(target);
        else if (entry?.url) void openExternalLink(entry.url).catch(cause => setError(`Could not open link: ${String(cause)}`));
      },
    }));
    const markEntries: PaletteEntry[] = bookmarkCommands.map(command => ({
      row: { key: command.key!, label: command.label ?? "", right: command.shortcut || undefined },
      run: () => {
        if (!command.value) { messages.post("mark", failure("Bookmark location unavailable; record retained"), null); return; }
        jumpToLocation(JSON.parse(command.value) as ReadingPosition, true);
      },
    }));
    const highlightRight = (item: typeof highlightItems[number]) => `p. ${item.record.anchor.segments[0]!.page}`;
    const highlightEntries = (filter: string): PaletteEntry[] => filterHighlights(filter, highlightItems).map(({ item, label, ranges }) => ({
      row: { key: item.record.id, label, ranges, right: highlightRight(item), swatch: HIGHLIGHT_HEX[highlightColor(item.record)], description: highlightColor(item.record) }, run: () => jumpToHighlight(item.record.anchor),
    }));
    const themeEntries = themes.filter(command => command.id !== "back_to_commands").map((command): PaletteEntry => ({
      ...leaf(command), show: () => showTheme(applyPdfTheme(recolorSettings, commandTheme(command.id)!)),
    }));
    const advancedEntries = advancedAppearance.filter(command => command.id !== "back_to_commands")
      .map(command => command.id === "recolor_set_lightcolor" || command.id === "recolor_set_darkcolor" ? closing(command)
        // Names that fit a column; the full ones still find them.
        : leaf(command, command.id === "recolor_toggle_adjust_lightness" ? "Adjust lightness" : command.id === "toggle_recolor" ? "Toggle theme" : undefined));
    const chromeEntries: PaletteEntry[] = CHROME_SIZES.map(size => ({
      row: { key: `chrome:${size}`, label: `Chrome ${size} px`, current: size === chromeSize, description: size === chromeSize ? "Current" : undefined },
      run: () => { persistChromeSize(size); }, aliases: ["chrome size", `chrome size ${size}`],
    }));
    const sizeEntries = [
      leaf(catalogCommand("zoom_in")), leaf(catalogCommand("zoom_out")),
      leaf(catalogCommand("fit_to_page_width")), leaf(catalogCommand("fit_to_page")), leaf(catalogCommand("fit_to_spread")),
      ...chromeEntries,
    ];
    const viewEntries = [
      leaf(catalogCommand("single_page_view"), "Single page"), leaf(catalogCommand("two_page_spread"), "Two pages"),
      leaf(catalogCommand("toggle_continuous_scrolling"), "Continuous"),
    ];
    // The idle screen lists: rows run in place, so the art and the mark change behind the sheet.
    const idleEntry = (entry: IdlePaletteEntry): PaletteEntry => {
      const settings = entry.settings;
      const show = settings && (() => showIdle({ settings, metal: paletteScreen === "idle_colors" }));
      return {
      row: { key: entry.key, label: entry.label, right: entry.right, current: entry.current, description: entry.current ? "Current" : undefined },
      // A kept colour stays shown until the list is left: over a book the chrome else has the book's.
      run: () => { if (entry.opens) openList(entry.opens); else if (settings) { persistIdleSettings(settings); show!(); } }, show,
      };
    };
    const idleScreenList = idleScreenEntries(idleSettings).map(idleEntry);
    const idleColorList = idleColorEntries(idleSettings).map(idleEntry);
    themeEntries.push({ row: { key: "advanced", label: "Advanced colors" }, run: () => openList("advanced"), aliases: ["advanced pdf appearance"], matchOnly: ["pdf_advanced_appearance", "pdf advanced appearance"] });

    const rootRun = (entry: RootEntry): (() => void) => {
      const hint = hintOf(entry.key, entry.id);
      const runs: Record<RootId, () => void> = {
        open: () => runAndClose("open_document", hint),
        search: () => runAndClose("search", hint),
        page: () => runAndClose("goto_page_with_page_number", hint),
        contents: () => openList("contents"),
        tabs: () => setCommandQuery("@"),
        marks: () => openList("marks"),
        add_mark: () => { closeAndFocus(); void bookmarks.action("add"); showHint(hint); },
        highlights: () => openList("highlights"),
        theme: () => openList("theme"),
        size: () => openList("size"),
        view: () => openList("view"),
        close_tab: () => runAndClose("close_document", hint),
        reopen_tab: () => { closeAndFocus(); onReopenTab?.(); showHint(hint); },
        light_dark: () => runAndClose("toggle_night_mode", hint),
        idle_screen: () => openList("idle"),
      };
      return runs[entry.id];
    };
    // Catalog commands that a root entry stands for are found through it.
    const covered: Partial<Record<RootId, ReaderCommandId>> = {
      open: "open_document", search: "search", page: "goto_page_with_page_number", contents: "go_to_contents", marks: "show_bookmarks", highlights: "show_highlights",
      tabs: "show_tabs", theme: "document_appearance", close_tab: "close_document", light_dark: "toggle_night_mode",
    };
    const rootEntries = (hasDocument ? paletteRoot("pdf") : idleRoot()).map((entry): PaletteEntry => {
      const command = covered[entry.id] && catalogCommand(covered[entry.id]!);
      const found = command ? commandNames(command) : undefined;
      return {
        row: { key: `root:${entry.id}`, label: entry.label, right: entry.key || undefined,
          disabled: (entry.id === "tabs" && !tabs) || (entry.id === "reopen_tab" && !canReopenTab),
          description: command ? (command.state ?? commandStates[command.id])?.text : undefined },
        run: rootRun(entry), aliases: [...entry.aliases, ...(found?.aliases ?? [])], matchOnly: found?.matchOnly,
      };
    });
    const coveredIds = new Set(Object.values(covered));
    // Only with something selected, so typing "highlight" is not five rows longer without.
    const highlightColorEntries = highlights.ready ? HIGHLIGHT_COLORS.map((color, index) => commandEntry(
      { id: `highlight_${color}`, shortcut: String(index + 1), label: `Highlight ${color}`, disabled: highlights.pending }, () => { void highlights.create(closeOverlay, color); })) : [];
    const catalogEntries: PaletteEntry[] = !hasDocument ? [] : [
      ...searchableCommands.filter(command => !coveredIds.has(command.id) && command.id !== "document_appearance" && command.id !== "pdf_advanced_appearance").map(command =>
        command.id === "highlight_selection"
          ? commandEntry(command, () => { void highlights.create(closeOverlay); })
          : command.id === "look_up_word" ? commandEntry(command, hint => {
            const selection = paletteSelection.current;
            closeAndFocus(); void lookUpSelection(selection); showHint(hint);
          })
          // The hint first: "No links on this page" is the news then.
          : command.id === "show_links" ? commandEntry(command, hint => { closeAndFocus(); showHint(hint); showLinks(); })
          : ["single_page_view", "two_page_spread", "toggle_continuous_scrolling", "zoom_in", "zoom_out", "fit_to_page_width", "fit_to_page", "fit_to_spread"].includes(command.id)
            ? leaf(command) : closing(command)),
      ...highlightColorEntries,
      { row: { key: "pdf_advanced_appearance", label: "Advanced colors" }, run: () => openList("advanced"), ...commandNames(catalogCommand("pdf_advanced_appearance")) },
      ...themes.filter(command => command.id !== "back_to_commands").map(command => themeChoice(leaf(command, `Theme: ${command.label}`), command.label!)),
      ...advancedEntries.filter(entry => entry.row.key !== "back_to_commands"),
      ...chromeEntries,
      // Found by typing only, like the chrome sizes; changes show the next time the idle screen does.
      { row: { key: "idle_screen", label: "Idle screen" }, run: () => openList("idle"), aliases: IDLE_SCREEN_ALIASES },
    ];

    const query = parsePaletteQuery(paletteScreen === "root" ? commandQuery : "");
    const contentsEmpty = !loadedContents ? "Reading contents…" : loadedContents.entries.length ? "No match" : NO_CONTENTS_MESSAGE;
    let entries: PaletteEntry[];
    let filtered = commandQuery.trim().length > 0;
    let emptyMessage = "No match";
    let initialFocus = 0;
    let listKey = `${paletteScreen}|${commandQuery}`;
    // A list that previews opens on the current choice, so the first arrow starts from it.
    const onCurrent = (list: readonly PaletteEntry[]) => previewing !== null && !commandQuery.trim() ? Math.max(0, list.findIndex(entry => entry.row.current)) : 0;
    if (paletteScreen === "root") {
      filtered = isFiltering(query);
      if (!hasDocument) entries = rankRoot(commandQuery, rootEntries);
      else if (query.kind === "contents") {
        entries = rankPalette(query.text, contentsEntries); emptyMessage = contentsEmpty;
        if (!query.text.trim()) initialFocus = Math.max(0, currentContents);
        listKey += `|${loadedContents ? "loaded" : "loading"}`;
      } else if (query.kind === "marks") { entries = rankPalette(query.text, markEntries); emptyMessage = markEntries.length ? "No match" : "No bookmarks"; }
      else if (query.kind === "tabs") { entries = []; emptyMessage = "No tabs in this window"; }
      else if (query.kind === "help") entries = rankPalette(query.text, helpEntries("pdf").map((entry): PaletteEntry => ({
        row: { key: `help:${entry.id}`, label: entry.label, right: entry.right, disabled: entry.id === "tabs" && !tabs },
        // A prefix row types its prefix; Page and Percent clear the input and say what to type.
        run: () => { setCommandQuery(entry.prefix ?? ""); if (entry.prefix === null) messages.post("hint", numberHint("pdf", entry.id)); },
      })));
      else if (query.kind === "number") {
        const page = query.value;
        entries = [{ row: { key: `page:${page}`, label: `Page ${page}`, right: `of ${totalPages}`, disabled: page < 1 || page > totalPages },
          run: () => { closeAndFocus(); jumpToPage(page); } }];
      } else if (query.kind === "percent") {
        const page = percentPage(query.value, totalPages);
        entries = [{ row: { key: `percent:${query.value}`, label: `Page ${page}`, right: `${query.value} % of ${totalPages}`, disabled: query.value > 100 },
          run: () => { closeAndFocus(); jumpToPage(page); } }];
      } else entries = query.text.trim() ? meanings.join(rankRoot(query.text, [...rootEntries, ...catalogEntries]),
        entry => { closeAndFocus(); keepWordPlace(); showWord(entry, null); }) : rootEntries;
    } else {
      const lists: Record<Exclude<PdfPaletteScreen, "root" | "highlights">, PaletteEntry[]> = {
        theme: themeEntries, size: sizeEntries, view: viewEntries, advanced: advancedEntries,
        contents: contentsEntries, marks: markEntries,
        idle: idleScreenList, idle_colors: idleColorList,
      };
      entries = paletteScreen === "highlights" ? highlightEntries(commandQuery) : rankPalette(commandQuery, lists[paletteScreen]);
      initialFocus = onCurrent(entries);
      if (paletteScreen === "contents") {
        emptyMessage = contentsEmpty; listKey += `|${loadedContents ? "loaded" : "loading"}`;
        if (!commandQuery.trim()) initialFocus = Math.max(0, currentContents);
      } else if (paletteScreen === "marks" && !markEntries.length) emptyMessage = "No bookmarks";
      else if (paletteScreen === "highlights") {
        if (!highlightItems.length) emptyMessage = "No highlights";
        listKey += `|${highlights.loaded ? "loaded" : "loading"}`;
        const here = commandQuery.trim() ? null : captureLocation();
        if (here) initialFocus = openingFocus(highlightItems, ({ record }) => {
          const page = record.anchor.segments[0]!.page;
          return page > here.page || page === here.page && (highlightTops.current.get(record.id) ?? 1) >= here.offset;
        });
      }
    }
    const names: Record<PdfPaletteScreen, string> = {
      root: "Reader commands", theme: "Document themes", size: "Size", view: "View", advanced: "Advanced PDF appearance",
      contents: "Contents", marks: "Bookmarks", highlights: "Highlights",
      idle: "Idle screen", idle_colors: "Idle screen colors",
    };
    const listName = paletteScreen === "root" && query.kind === "contents" ? "Contents" : paletteScreen === "root" && query.kind === "marks" ? "Bookmarks"
      : paletteScreen === "root" && query.kind === "help" && hasDocument ? "Prefixes" : names[paletteScreen];
    // The tab switcher, while the root's input starts with `@`.
    let switcher: TabSwitcherSource | null = null;
    if (paletteScreen === "root" && hasDocument && query.kind === "tabs" && tabs) {
      switcherReadRef.current ??= tabs.read();
      const input = switcherReadRef.current;
      switcher = {
        // The shown tab's page is the one on screen now.
        input: { ...input, tabs: input.tabs.map(tab => tab.id === input.activeId ? { ...tab, page: pageNumber } : tab) },
        thumb: tabs.thumb,
        preview: tabPreview,
        onPreviewChange: on => { setTabPreviewState(on); setTabPreview(on); },
        onSwitch: id => { closeOverlay(); if (id !== input.activeId) tabs.activate(id); },
      };
    } else switcherReadRef.current = null;
    // The idle lists' 3-row sheets, with or without a book open.
    const compact: CompactShape | undefined = paletteScreen === "idle" || paletteScreen === "idle_colors" ? "two"
      : paletteScreen === "root" && !hasDocument ? "one" : undefined;
    // Lists of text are one column as wide as the whole list's longest entry.
    const textList = paletteScreen === "root" ? (hasDocument && query.kind === "contents" ? "contents" : hasDocument && query.kind === "marks" ? "marks" : null)
      : paletteScreen === "contents" || paletteScreen === "marks" || paletteScreen === "highlights" ? paletteScreen : null;
    const measureRows = textList ? textList === "highlights" ? highlightItems.map(item => ({ key: item.record.id, label: highlightLabel(item.text).label, right: highlightRight(item) }))
      : { contents: contentsEntries, marks: markEntries }[textList].map(entry => entry.row) : undefined;
    // The root with a book open names `?` in its placeholder and keys; the idle palette keeps its own.
    const bookRoot = paletteScreen === "root" && hasDocument;
    return { entries, filtered, emptyMessage, initialFocus, listKey, listName, compact, kind: textList || entries.some(entry => entry.row.meaning) ? "column" as const : "grid" as const, measureRows, bookRoot,
      switcher, switcherFilter: query.kind === "tabs" ? query.text : "" };
  }
  const colorsShown = active && overlay === null && !wordPanel && !hints.showing;
  return (
    <>
      {error && <div className="error-banner" role="alert"><span>{error}</span><button className="text-button" onClick={dismissError}>Dismiss</button></div>}
      <svg className="visually-hidden" aria-hidden="true" style={{ position: "absolute", width: 0, height: 0 }}>
        <defs>
          <filter id={recolorFilterId} colorInterpolationFilters="sRGB">
            <feColorMatrix type="matrix" values={recolorMatrix} />
          </filter>
        </defs>
      </svg>
      <section
        className="reader-layout"
        data-recolor={shownRecolor.recolor ? "true" : "false"}
        data-recolor-mode={shownRecolor.recolorKeephue || shownRecolor.recolorReverseVideo ? "pixel" : "svg"}
        data-appearance={recolorAppearanceKey(shownRecolor)}
        data-preview={themeShown ? "true" : undefined}
        style={{
          "--recolor-light-color": shownRecolor.recolor ? shownRecolor.recolorLightcolor : undefined,
          "--recolor-filter": `url(#${recolorFilterId})`,
          "--search-boundary": searchAppearance.boundary,
          "--search-blend": searchAppearance.blend,
          "--highlight-opacity": highlightAppearance.opacity,
          "--highlight-blend": highlightAppearance.blend,
        } as React.CSSProperties}
      >
        <div
          className="document-viewport"
          ref={viewerRef}
          onScroll={event => {
            notePageScroll(); handleViewportScroll(); if (selection.current()) selection.update();
            const place = wordPlace.current, { scrollLeft, scrollTop } = event.currentTarget;
            if (place && event.target === event.currentTarget && (place.left !== scrollLeft || place.top !== scrollTop)) dropWord();
            if (event.target === event.currentTarget && (hintPlace.current.left !== scrollLeft || hintPlace.current.top !== scrollTop)) hints.drop(true);
          }}
          onWheelCapture={() => { cancelSearchReveal(); uncoverJump(); }}
          onPointerDownCapture={() => { cancelSearchReveal(); uncoverJump(); }}
          onTouchStartCapture={() => { cancelSearchReveal(); uncoverJump(); }}
          tabIndex={-1}
          aria-label="PDF reading area"
          style={shownRecolor.recolor ? { background: shownRecolor.recolorLightcolor } : undefined}
        >
          <div className={`pdfViewer ${continuousScrolling ? "continuous-presentation" : "paged-presentation"}`} ref={pdfViewerElementRef} />
          <PdfViewerSurface
            containerRef={viewerRef}
            viewerRef={pdfViewerElementRef}
            viewerHandle={pdfViewerRef}
            pdf={document}
            continuousScrolling={continuousScrolling}
            pageNumber={pageNumber}
            scale={pageScale}
            spread={effectiveViewMode === "spread"}
            matchesByPage={matchesByPage}
            activeMatch={activeMatch}
            onPageChange={handlePageChange}
            onLayoutScroll={handleLayoutScroll}
            onActiveMatchElement={registerActiveMatchElement}
            onPageElements={handlePageElements}
            onRenderError={handlePageRenderError}
            onPageRendered={handlePageRendered}
            onPageShown={handlePageShown}
            recolorSettings={drawnRecolor}
            previewing={themeShown !== null}
            onHue={onHue}
            links={pdfLinks}
            background={!active}
            releaseDocument={!active && !busy && !loading && !keepDocumentCache}
          />
          <ReaderFooter overlay={overlay} commandsHint={commandsHint} live="polite" onCommands={() => openCommandIndex()}
            title={document || tabbed ? { boxRef: onTitleSlot } : null}
            place={<>
              <span className="status-page">{document ? `Page ${pageNumber} / ${totalPages}` : tabbed ? "" : opening ?? "o Open PDF or EPUB"}</span>
              {recolorSettings.recolor && <span className="status-preset" title={themeLabel}>
                · {themeLabel}
              </span>}
            </>}
            search={{ inputRef: searchInputRef, value: searchQuery, disabled: !document, onChange: value => {
              activeMatchElementRef.current = null;
              cancelSearchReveal();
              search.setQuery(value);
            } }}
            searchStatus={searchStatus(searchState)}
            jump={{ inputRef: jumpInputRef, value: jumpInput, disabled: !document, label: "Page number", range: totalPages ? `1–${totalPages}` : "—", error: jumpError,
              onChange: value => { setJumpInput(value); setJumpError(""); } }}
            // The idle reader's "Opening …" is in the message's place.
            message={!document && !tabbed && opening ? null : messages.shown} said={messages.said} note={messages.besideInput}
            keyHint={<DefinitionKey watch={selection} shown={colorsShown} onRun={() => void lookUpSelection(pdfSelection(pdfViewerElementRef.current))} />}>
            {overlay === "recolor-color" && <>
              <span className="status-prefix">{customColorTarget === "light" ? "Background (hex)" : "Foreground (hex)"}</span>
              <input
                ref={colorInputRef}
                className="status-input"
                aria-label={customColorTarget === "light" ? "Background hex color" : "Foreground hex color"}
                placeholder="#14161B"
                value={colorInput}
                onChange={(event) => setColorInput(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (isValidHexColor(colorInput)) {
                      const normalized = normalizeHexColor(colorInput);
                      setRecolorSettings((current) => ({
                        ...current,
                        recolor: true,
                        activePreset: "custom" as const,
                        [customColorTarget === "light" ? "recolorLightcolor" : "recolorDarkcolor"]: normalized,
                      }));
                      closeOverlay();
                    } else {
                      setError("Invalid hex color. Enter 3 or 6 hex characters (e.g. #14161B).");
                    }
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    closeOverlay();
                  }
                }}
              />
            </>}
          </ReaderFooter>
          {palette && <ReaderCommandPalette
            rows={palette.entries.map(entry => entry.row)}
            listKey={palette.listKey}
            initialFocus={palette.initialFocus}
            query={commandQuery}
            onQueryChange={query => { bookmarks.clearSelection(); setCommandQuery(query); }}
            crumb={paletteScreen === "root" ? undefined : PALETTE_CRUMBS[paletteScreen] ?? paletteScreen}
            onBack={paletteScreen === "root" ? undefined : () => {
              const parent = paletteParentsRef.current.pop();
              if (!parent) { closeOverlay(); return; }
              setPaletteScreen(parent.screen); setCommandQuery(parent.query);
            }}
            onClose={closeOverlay}
            onRun={(_row, index) => palette.entries[index]?.run()}
            onArrow={previewing === null ? undefined : index => { const show = palette.entries[index]?.show; if (show) show(); else { showTheme(null); showIdle(null); } }}
            filtered={palette.filtered}
            compact={palette.compact}
            kind={palette.kind}
            measureRows={palette.measureRows}
            ariaLabel={palette.listName}
            inputLabel={`Filter ${palette.listName.toLowerCase()}`}
            emptyMessage={palette.emptyMessage}
            feedback={messages.inPalette}
            onListKey={(event, row) => highlightsList ? highlights.listKey(event.nativeEvent, row?.key) : markList && bookmarkListKey(event.nativeEvent, row?.key, bookmarks.action)}
            keys={highlightsList ? HIGHLIGHT_LIST_KEYS : markList ? MARK_LIST_KEYS : previewing !== null ? PREVIEW_LIST_KEYS : palette.bookRoot && !commandQuery ? ROOT_KEYS : undefined}
            placeholder={palette.bookRoot ? rootPlaceholder("pdf") : undefined}
            switcher={palette.switcher}
            switcherFilter={palette.switcherFilter}
          />}
        </div>
        {/* Beside the pages, not in them: the wheel over it never scrolls them. */}
        <TextPanel contentKey={wordPanel?.id} lastLine="esc" maxShare={0.4} avoid={wordPanel?.selection?.box}
          announce={wordPanel ? announcement(wordPanel.entry) : undefined} onClose={dropWord}>
          {wordPanel && <DictionaryEntry entry={wordPanel.entry} />}
        </TextPanel>
        <HighlightPanel watch={selection} shown={colorsShown} onRun={runReaderCommand}
          page={() => ({ ground: shownRecolor.recolor ? shownRecolor.recolorLightcolor : "#fff", box: window.document.getSelection()?.anchorNode?.parentElement?.closest(".page")?.getBoundingClientRect() })} />
        {hints.element}
      </section>
    </>
  );
}

/**
 * Memoized: slot callbacks are cached per slot, so one tab's snapshot or busy
 * commit does not re-render every mounted reader.
 */
export const PdfReader = memo(PdfReaderView);

export default PdfReader;
