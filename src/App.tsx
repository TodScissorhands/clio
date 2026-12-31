import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import PdfReader from "./reader/PdfReader";
import { FoliateReader } from "./epub/FoliateReader";
import { prepareFoliateSession } from "./epub/foliateSession";
import type { FoliateSession } from "./epub/foliateSession";
import type { ReaderFileSource } from "./platform/tauriReaderFiles";
import { isTauriRuntime, pickNativeReaderFile } from "./platform/tauriReaderFiles";
import { openErrorMessage, pdfErrorMessage, preparePdfDocument } from "./pdf/engine";
import type { PdfLoadingTask, PdfReaderOpenRequest } from "./pdf/engine";
import { useDocumentTitle } from "./reader/useDocumentTitle";
import "./App.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEscapeDismiss } from "./reader/useEscapeDismiss";
import { closeWithin, createReaderSession } from "./reader/session";
import type { ReaderSession } from "./reader/session";
import { adoptChromeSettings, applyChromeSize, currentChromeSize, currentIdleSettings, currentRecolorSettings, currentWorkspaceSettings, initGlobalSettings, subscribeChromeSize } from "./settings/globalSettings";
import type { EpubPlacement } from "./settings/globalSettings";
import { useNightMode } from "./settings/useNightMode";
import { useWorkspaceTabs } from "./workspace/useWorkspaceTabs";
import { TabPictureCover } from "./workspace/TabPictureCover";
import { pictureKey, recolorAppearanceKey } from "./workspace/tabPicture";
import type { OpenMode } from "./workspace/useWorkspaceTabs";
import { IdleScreen } from "./workspace/IdleScreen";
import { useBookHues, useChromeVariables } from "./workspace/bookTint";
import { rampVariables } from "./ambient/core/themes";
import { TabFooter, TabSwitcherTiles } from "./workspace/TabChrome";
import { EpubTabStandIn } from "./workspace/EpubTabStandIn";
import { percentPlace, ReaderFooter } from "./reader/ReaderFooter";
import { openingSlot, tabWaits, useSlowOpening } from "./workspace/slowOpening";
import { fullTitle, tabFullTitle } from "./workspace/tabTitles";
import { useEpubTabs } from "./workspace/useEpubTabs";
import type { HostedReader } from "./workspace/useEpubTabs";
import { isKeyRepeat, resolveDirectReaderKey, resolveDocumentKey } from "./reader/interactions";
import type { ForwardedTabEvent } from "./reader/interactions";
import type { TabSwitcherSource } from "./reader/TabSwitcher";
import { currentPaletteSettings, setTabPreview } from "./settings/globalSettings";

type EpubSource = Extract<ReaderFileSource, { kind: "epub" }>;
/**
 * An EPUB candidate or committed EPUB outside the tabs: one shown in this
 * window by the browser path (`session`), or a native reader in its own
 * window (`nativeId`). `lifecycle` is its reader session in the shell:
 * opening until committed, ready while displayed, closed on retirement.
 * EPUB tabs (placement "main") keep their readers in useEpubTabs.
 */
type ActiveEpub = { session: FoliateSession | null; nativeId: string | null; path: string | null; generation: number; lifecycle: ReaderSession };
/** A reader to retire: an ActiveEpub, or an EPUB tab's. */
type RetiringEpub = Pick<ActiveEpub, "session" | "nativeId" | "lifecycle">;
type PendingPdfOwnership = {
  generation: number;
  task: PdfLoadingTask;
  request: PdfReaderOpenRequest | null;
};

function App() {
  // Light/dark: the desktop's until the store loads, then the stored choice (or the desktop's, live, while it is "system").
  const { nightMode, toggleNightMode } = useNightMode();
  const nightModeRef = useRef(nightMode);
  nightModeRef.current = nightMode;
  const [activeEpub, setActiveEpub] = useState<ActiveEpub | null>(null);
  // In the app, readers mount only after the Rust settings store has loaded,
  // so the PDF reader never paints default recoloring first.
  const [settingsReady, setSettingsReady] = useState(() => !isTauriRuntime());
  useEffect(() => {
    if (settingsReady) return;
    let live = true;
    void initGlobalSettings().then(() => { if (live) setSettingsReady(true); });
    return () => { live = false; };
  }, [settingsReady]);
  // The chrome size tokens on the document root, from the store once it has loaded.
  useEffect(() => {
    if (!settingsReady) return;
    applyChromeSize(currentChromeSize());
    return subscribeChromeSize(applyChromeSize);
  }, [settingsReady]);
  const [documentName, setDocumentName] = useState<string | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  // Bumped when the shown document first paints: the idle screen then crossfades to it.
  const [firstPaint, setFirstPaint] = useState(0);
  const markFirstPaint = useCallback(() => setFirstPaint(count => count + 1), []);
  // The reader's colour behind its pages, for the window background while a book is open.
  const readerColor = useCallback(() => {
    const main = mainRef.current;
    const surface = main?.querySelector<HTMLElement>('.workspace-slot[data-shown="true"] .document-viewport') ?? main;
    return surface ? getComputedStyle(surface).backgroundColor : "transparent";
  }, []);
  const [openError, setOpenError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<(() => void) | null>(null);
  const openGenerationRef = useRef(0);
  const [openGeneration, setOpenGeneration] = useState(0);
  const pendingPdfOwnershipRef = useRef<PendingPdfOwnership | null>(null);
  const pendingEpubRef = useRef<ReaderSession | null>(null);
  const closedEpubWaitersRef = useRef(new Map<string, () => void>());
  const nativeAcquisitionRef = useRef<Promise<number> | null>(null);
  const activeEpubRef = useRef(activeEpub);
  // Where the next picked document goes: Ctrl+O replaces the active tab, Ctrl+T opens a new one.
  const openModeRef = useRef<OpenMode>("replace");
  /** Counts opens from the picker: the newest owns the reader started ahead. */
  const spareOpenRef = useRef(0);
  // File pickers whose answer is still awaited, or being opened.
  const pickersRef = useRef(0);
  // The file chosen last, until its open is under way in a tab or over: with
  // the acquisition it belongs to (a newer one ends it).
  const [chosen, setChosen] = useState<{ name: string; generation: number } | null>(null);
  const endChosen = useCallback((generation: number) => setChosen(current => current?.generation === generation ? null : current), []);
  const discardCandidatesRef = useRef<() => void>(() => {});
  const openDocumentRef = useRef<(restoreReaderFocus?: () => void, mode?: OpenMode) => void>(() => {});
  const workspaceRef = useRef<ReturnType<typeof useWorkspaceTabs> | null>(null);
  useDocumentTitle(documentName);
  const cancelPendingPdf = useCallback(() => {
    const pending = pendingPdfOwnershipRef.current;
    pendingPdfOwnershipRef.current = null;
    if (pending) void pending.task.destroy().catch(() => undefined);
  }, []);
  const cancelPendingEpub = useCallback(() => {
    const pending = pendingEpubRef.current;
    pendingEpubRef.current = null;
    pending?.transition("supersede");
  }, []);
  /**
   * R5: a committed native reader drains its pending position saves and closes
   * itself; closeWithin bounds the wait, then the session is retired anyway.
   * Candidates have nothing to drain and retire at once. Resolves with the
   * snapshot the reader left when it drained (an EPUB tab keeps it).
   */
  const retireEpub = useCallback((epub: RetiringEpub | null): Promise<unknown> => {
    if (!epub) return Promise.resolve(null);
    epub.session?.dispose();
    const id = epub.nativeId;
    const drain = id ? () => new Promise<void>(resolve => {
      closedEpubWaitersRef.current.set(id, resolve);
      invoke<{ draining: boolean }>("retire_epub_session", { sessionId: id, drain: true })
        .then(({ draining }) => { if (!draining) resolve(); }, () => resolve());
    }) : () => {};
    return closeWithin(epub.lifecycle, drain).then(() => {
      if (!id) return null;
      closedEpubWaitersRef.current.delete(id);
      return invoke<{ snapshot?: unknown }>("retire_epub_session", { sessionId: id })
        .then(({ snapshot }) => snapshot ?? null, () => null);
    });
  }, []);
  /**
   * R1: closing the committed document is its own event. It leaves any pending
   * open (and the native acquisition generation) alone.
   */
  const activeTabNameRef = useRef<string | null>(null);
  const closeCommittedDocument = useCallback(() => {
    setOpenError("");
    setDocumentName(activeTabNameRef.current);
  }, []);
  const beginOpenRequest = useCallback((keepError = false) => {
    const generation = ++openGenerationRef.current;
    setOpenGeneration(generation);
    cancelPendingPdf();
    cancelPendingEpub();
    discardCandidatesRef.current();
    if (!keepError) setOpenError("");
    if (isTauriRuntime()) {
      const acquisition = invoke<number>("begin_epub_acquisition");
      nativeAcquisitionRef.current = acquisition;
      void acquisition.catch(cause => {
        if (generation === openGenerationRef.current) setOpenError(String(cause));
      });
    }
    return generation;
  }, [cancelPendingPdf, cancelPendingEpub]);
  useEffect(() => () => {
    openGenerationRef.current += 1;
    cancelPendingPdf();
    cancelPendingEpub();
    // The shell is going away: nothing can wait for a drain.
    activeEpubRef.current?.lifecycle.transition("dispose");
    activeEpubRef.current?.session?.dispose();
    const nativeId = activeEpubRef.current?.nativeId;
    if (nativeId) void invoke("retire_epub_session", { sessionId: nativeId });
  }, [cancelPendingPdf, cancelPendingEpub]);
  // Whether the shell has its own page on screen (not only chrome over a reader), set below.
  const shellPageShownRef = useRef(true);
  // EPUB tabs (set once the workspace exists below).
  const epubTabsRef = useRef<{ adopt: (reader: HostedReader, document: { path: string | null; name: string }, mode: OpenMode) => boolean; retryActive: () => void } | null>(null);
  const openEpub = useCallback(async (source: EpubSource, generation: number, mode: OpenMode) => {
    const retire = retireEpub;
    const lifecycle = createReaderSession();
    lifecycle.transition("open");
    pendingEpubRef.current = lifecycle;
    let candidate: ActiveEpub | null = null;
    let hosted = false;
    try {
      let epub: ActiveEpub;
      if (isTauriRuntime()) {
        if (!source.path) throw new Error("Open EPUB files with Clio's native file picker; pathless content cannot enter the privileged shell.");
        const nativeGeneration = await nativeAcquisitionRef.current;
        // A reader reads the stored preferences when it opens: on the first
        // launch after an upgrade they exist only once the shell's import has run.
        await initGlobalSettings();
        if (generation !== openGenerationRef.current) return;
        // Read once per open: a change applies to the next EPUB, never to one already open.
        hosted = currentWorkspaceSettings().epubPlacement === "main";
        const placement = hosted ? { placement: "main" satisfies EpubPlacement } : {};
        const id = await invoke<string>("create_epub_session", { canonicalPath: source.path, generation: nativeGeneration, snapshot: source.snapshot ?? null, ...placement });
        epub = { session: null, nativeId: id, path: source.path, generation, lifecycle };
      } else {
        if (!source.bytes) throw new Error("Missing EPUB bytes");
        const session = await prepareFoliateSession(new File([source.bytes.slice().buffer], source.name), lifecycle.signal);
        epub = { session, nativeId: null, path: source.path, generation, lifecycle };
      }
      candidate = epub;
      if (generation !== openGenerationRef.current) { retire(epub); return; }
      // A native EPUB in its own window leaves the PDF tabs alone; an EPUB tab
      // replacing a PDF tab saves it first. One shown in this window (browser
      // path) replaces all the tabs, after their saves.
      if (epub.session) await workspaceRef.current?.flushAll();
      else if (hosted && mode === "replace") await workspaceRef.current?.flushTab(workspaceRef.current.tabs.activeId);
      if (generation !== openGenerationRef.current) { retire(epub); return; }
      if (epub.nativeId) await invoke("commit_epub_session", { sessionId: epub.nativeId });
      if (generation !== openGenerationRef.current) { retire(epub); return; }
      lifecycle.transition("commit");
      if (hosted && epub.nativeId) {
        // An EPUB tab: the tabs keep its reader, never activeEpub.
        const reader: HostedReader = { session: null, nativeId: epub.nativeId, lifecycle };
        if (!epubTabsRef.current?.adopt(reader, { path: source.path, name: source.name }, mode)) retire(epub);
        candidate = null;
        return;
      }
      if (epub.session) workspaceRef.current?.closeAll();
      const previous = activeEpubRef.current;
      activeEpubRef.current = epub;
      setActiveEpub(epub);
      setDocumentName(source.name);
      // Foliate gives no first-paint signal: the idle screen crossfades at once.
      if (epub.session) markFirstPaint();
      retire(previous);
    } catch (error) {
      if (candidate && activeEpubRef.current !== candidate) retire(candidate);
      throw error;
    } finally {
      if (pendingEpubRef.current === lifecycle) pendingEpubRef.current = null;
    }
  }, [retireEpub, markFirstPaint]);
  const clearPendingPdfSource = useCallback((request: PdfReaderOpenRequest) => {
    const pending = pendingPdfOwnershipRef.current;
    if (pending?.request === request && pending.task === request.prepared?.task) {
      // PdfReader has synchronously claimed the task; App no longer owns it.
      pendingPdfOwnershipRef.current = null;
    }
  }, []);
  const handlePdfDocumentChange = useCallback((name: string | null) => {
    if (name === null) setOpenError("");
  }, []);
  const [bookHues, setBookHue] = useBookHues();
  const workspace = useWorkspaceTabs({
    acquire: () => beginOpenRequest(),
    currentGeneration: () => openGenerationRef.current,
    isCurrentGeneration: generation => generation === openGenerationRef.current,
    nativeGeneration: async () => isTauriRuntime() ? (await nativeAcquisitionRef.current) ?? undefined : undefined,
    readPdf: async path => new Uint8Array(await invoke<ArrayBuffer>("read_pdf_file", { path })),
    onError: setOpenError,
    onDocumentChange: handlePdfDocumentChange,
    onCandidateFailed: () => epubTabsRef.current?.retryActive(),
    onConsumed: clearPendingPdfSource,
    onNewTab: () => openDocumentRef.current(undefined, "new"),
    // No tab keys or background wakes while an EPUB owns this window (browser path).
    tabKeysEnabled: () => !activeEpubRef.current?.session,
    onShownFirstPaint: markFirstPaint,
    onHue: setBookHue,
    slotElements: key => {
      const slot = mainRef.current?.querySelector<HTMLElement>(`.workspace-slot[data-slot-key="${key}"]`);
      const viewport = slot?.querySelector<HTMLElement>(".document-viewport");
      return slot && viewport ? { slot, viewport } : null;
    },
    // A woken reader starts from the saved settings.
    currentAppearance: () => recolorAppearanceKey(currentRecolorSettings()),
    shellPageShown: () => shellPageShownRef.current,
    // An EPUB tab's title card: the metal ramp's darkest stop, its light text, the chrome font.
    titleCardStyle: () => {
      const main = mainRef.current;
      if (!main) return null;
      const style = getComputedStyle(main);
      // The idle metal, not the colour of the book that is on screen.
      const metal = rampVariables(currentIdleSettings().theme);
      return { background: metal["--tab-s4"]!, color: metal["--tab-s2"]!, font: style.getPropertyValue("--clio-chrome-font").trim() || "sans-serif" };
    },
  });
  discardCandidatesRef.current = workspace.discardCandidates;
  workspaceRef.current = workspace;
  activeTabNameRef.current = workspace.activeName;
  const epubTabs = useEpubTabs({
    workspace,
    acquire: keepError => beginOpenRequest(keepError),
    picking: () => pickersRef.current > 0 || workspace.opensHidden(),
    opensHidden: workspace.opensHidden,
    isCurrentGeneration: generation => generation === openGenerationRef.current,
    nativeGeneration: async () => (await nativeAcquisitionRef.current) ?? undefined,
    retire: retireEpub,
    onError: setOpenError,
    error: openError !== "",
    onFirstPaint: markFirstPaint,
    onHue: setBookHue,
    pageReady: workspace.screenReady,
    onSwapped: workspace.screenSwapped,
    lookKey: () => `${nightModeRef.current}|${currentChromeSize()}`,
  });
  epubTabsRef.current = epubTabs;
  shellPageShownRef.current = epubTabs.onScreen === "shell";
  useEffect(() => {
    // The title follows the active tab (PDF or EPUB); an EPUB in its own window
    // or shown here keeps it until a tab is shown.
    if (workspace.activeName !== null || !activeEpubRef.current) setDocumentName(workspace.activeName);
  }, [workspace.activeName]);
  const openReaderSource = useCallback(async (
    source: ReaderFileSource,
    generation = beginOpenRequest(),
    mode: OpenMode = "replace",
  ) => {
    if (generation !== openGenerationRef.current) return;
    if (!source.name.trim()) {
      source = { ...source, name: source.kind === "pdf" ? "Untitled PDF" : "Untitled EPUB" };
    }
    // One tab per path: a document already open, PDF or EPUB, is shown, not opened again.
    if (!activeEpubRef.current?.session && source.path !== null && workspace.showPath(source.path)) return;
    if (source.kind === "epub") {
      try { await openEpub(source, generation, mode); }
      catch (cause) { throw new Error(openErrorMessage(source.name, cause instanceof Error ? cause.message : String(cause))); }
      return;
    }
    const nativeGeneration = isTauriRuntime() ? (await nativeAcquisitionRef.current) ?? undefined : undefined;
    if (generation !== openGenerationRef.current) return;
    const epubInWindow = Boolean(activeEpubRef.current?.session);
    // Ctrl+O in an EPUB tab: the PDF parses first, then takes that tab's place.
    const replacingEpubTab = mode === "replace" && workspace.activeKind() === "epub";
    if (!epubInWindow && !replacingEpubTab && (mode === "replace" || !workspace.hasTabs())) {
      // The reader replaces in place and keeps its document if the new one fails.
      workspace.open({ source, prepared: null, generation, nativeGeneration }, "replace");
      return;
    }
    // A new tab opens only once its document has parsed, so a broken file
    // never creates a tab; likewise an EPUB shown in this window, or an EPUB
    // tab, stays until the PDF that replaces it has parsed.
    workspace.keepPathless(source);
    let ownership: PendingPdfOwnership | null = null;
    try {
      const prepared = await preparePdfDocument(
        source.bytes,
        () => generation === openGenerationRef.current,
        (task) => {
          ownership = { generation, task, request: null };
          pendingPdfOwnershipRef.current = ownership;
        },
      );
      if (generation !== openGenerationRef.current) return;
      if (!prepared) {
        cancelPendingPdf();
        return;
      }
      const request = { source, prepared, generation, nativeGeneration };
      const pending = pendingPdfOwnershipRef.current;
      if (pending?.generation !== generation || pending.task !== prepared.task) return;
      pending.request = request;
      if (epubInWindow) {
        workspace.open(request, "replace");
        retireEpub(activeEpubRef.current);
        activeEpubRef.current = null;
        setActiveEpub(null);
      } else workspace.open(request, replacingEpubTab ? "replace" : "new");
    } catch (cause) {
      if (generation !== openGenerationRef.current) return;
      if (pendingPdfOwnershipRef.current === ownership) cancelPendingPdf();
      throw new Error(openErrorMessage(source.name, pdfErrorMessage(cause)));
    }
  }, [beginOpenRequest, cancelPendingPdf, openEpub, retireEpub, workspace.showPath, workspace.hasTabs, workspace.open, workspace.keepPathless, workspace.activeKind]);
  const restoreFocus = useCallback((generation: number) => {
    requestAnimationFrame(() => {
      if (generation === openGenerationRef.current) previousFocusRef.current?.();
    });
  }, []);
  const openDocument = useCallback((restoreReaderFocus?: () => void, mode: OpenMode = "replace") => {
    openModeRef.current = mode;
    const active = document.activeElement;
    const previous = active instanceof HTMLElement ? active : null;
    previousFocusRef.current = restoreReaderFocus ?? (previous ? () => previous.focus() : null);
    const generation = beginOpenRequest();
    if (!isTauriRuntime()) {
      fileInputRef.current?.click();
      return;
    }
    // While the picker is open an empty reader starts, for an EPUB picked to open in.
    // Over (cancelled, a PDF, a failure, or a book that took it), it goes if it was not used.
    const spare = initGlobalSettings()
      .then(() => currentWorkspaceSettings().epubPlacement === "main" ? invoke("spare_epub_reader", { wanted: true }) : undefined)
      .catch((cause: unknown) => console.warn("No reader was started ahead", cause));
    // Opens that share one picker share that reader: only the newest ends it.
    const opening = ++spareOpenRef.current;
    let spareEnded = false;
    const endSpare = () => {
      if (spareEnded || opening !== spareOpenRef.current) return;
      spareEnded = true;
      void spare.then(() => invoke("spare_epub_reader", { wanted: false }))
        .catch((cause: unknown) => console.warn("The reader started ahead was not closed", cause));
    };
    pickersRef.current++;
    void (async () => {
      try {
        const source = await pickNativeReaderFile(name => setChosen({ name, generation }));
        if (source?.kind !== "epub") endSpare();
        if (source && generation === openGenerationRef.current) await openReaderSource(source, generation, mode);
      } catch (cause) {
        if (generation === openGenerationRef.current) {
          setOpenError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        pickersRef.current--;
        endSpare();
        endChosen(generation);
        const id = activeEpubRef.current?.nativeId;
        // An EPUB tab's reader takes the keyboard back (the picker had it).
        if (workspaceRef.current?.activeKind() === "epub") epubTabs.resync();
        else if (id && generation === openGenerationRef.current) {
          try { await invoke("commit_epub_session", { sessionId: id }); }
          catch (cause) {
            if (activeEpubRef.current?.nativeId === id && generation === openGenerationRef.current) setOpenError(String(cause));
          }
        } else restoreFocus(generation);
        // The picker's request ended a wake under way: the tab still shown wakes now,
        // unless a PDF opens hidden (then only if that fails, onCandidateFailed).
        if (generation === openGenerationRef.current) { workspace.retryActive(); epubTabs.retryActive(); }
      }
    })();
  }, [beginOpenRequest, openReaderSource, restoreFocus, workspace.retryActive, epubTabs.resync, epubTabs.retryActive, endChosen]);
  openDocumentRef.current = openDocument;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const subscriptions = [
      listen<string>("epub-session-closed", ({ payload }) => {
        closedEpubWaitersRef.current.get(payload)?.();
        // An EPUB tab's reader closed itself (Ctrl+W): its tab closes.
        if (epubTabs.sessionClosed(payload)) return;
        // A hosted reader went (retired, failed or cancelled): ask again for
        // what the main window should show (Rust keeps one that was on screen
        // until that swap).
        epubTabs.resync();
        const closed = activeEpubRef.current;
        if (closed?.nativeId !== payload) return;
        // The reader closed its own session (it already drained its saves).
        closed.lifecycle.transition("dispose");
        activeEpubRef.current = null;
        setActiveEpub(null);
        closeCommittedDocument();
      }),
      // Ctrl+O in an EPUB tab replaces that tab; from an EPUB window a PDF
      // opens in a new tab, never over the active one.
      listen<string>("epub-request-open", ({ payload }) => openDocument(undefined, epubTabs.isTabReader(payload) ? "replace" : "new")),
      // The shown EPUB tab's reader has the keyboard: it forwards the tab keys.
      listen<{ sessionId: string; event: ForwardedTabEvent }>("epub-tab-event", ({ payload }) => epubTabs.tabEvent(payload.sessionId, payload.event)),
      // An EPUB window saved a chrome change (size or Light/dark): take it without saving again.
      listen<unknown>("chrome-changed", event => adoptChromeSettings(event.payload)),
    ];
    return () => { void Promise.all(subscriptions).then(unlisten => unlisten.forEach(stop => stop())); };
  }, [openDocument, closeCommittedDocument, epubTabs.sessionClosed, epubTabs.resync, epubTabs.isTabReader, epubTabs.tabEvent]);

  // Escape dismisses an error, over a PDF, an EPUB tab (back to its reader) and the idle screen.
  useEscapeDismiss(!!openError, () => setOpenError(""));

  // The tab switcher or an error over an EPUB tab has the keyboard, not the
  // reader: Ctrl+O and Ctrl+W close it and run here, as with the palette open
  // in a reader; from an error `:` opens the reader's commands, as over a PDF.
  const overEpubSwitcher = epubTabs.switcherQuery !== null;
  const errorOverEpub = openError !== "" && epubTabs.onScreen === "epub";
  useEffect(() => {
    if (!overEpubSwitcher && !errorOverEpub) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!overEpubSwitcher && !event.ctrlKey && !event.altKey && !event.metaKey && (event.key === ":" || (event.code === "Semicolon" && event.shiftKey))) {
        event.preventDefault();
        epubTabs.openReaderCommands();
        setOpenError("");
        return;
      }
      // From an error the plain keys open too; in the switcher they are typed.
      const plain = overEpubSwitcher ? null : resolveDirectReaderKey(event, "epub");
      const command = resolveDocumentKey(event) ?? (plain === "open_document" || plain === "open_in_new_tab" ? plain : null);
      if (!command) return;
      event.preventDefault();
      if (isKeyRepeat(event)) return;
      const active = workspaceRef.current?.tabs.activeId ?? null;
      epubTabs.setSwitcherQuery(null);
      setOpenError("");
      if (command === "open_document") openDocument(undefined, "replace");
      else if (command === "open_in_new_tab") openDocument(undefined, "new");
      else if (active !== null) workspace.closeTabId(active);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [overEpubSwitcher, errorOverEpub, epubTabs.setSwitcherQuery, epubTabs.openReaderCommands, openDocument, workspace.closeTabId]);

  const epubInWindow = Boolean(activeEpub?.session);
  // The palette's tab switcher reads the tabs when it opens; stable, so readers do not re-render.
  const tabSwitcherSource = useMemo(() => ({ read: workspace.switcherTabs, thumb: workspace.thumb, activate: workspace.activateId }),
    [workspace.switcherTabs, workspace.thumb, workspace.activateId]);
  // What the shell has on screen: its page (the slot of `workspace.screenKey`, or
  // the picture of one that went) or, over a reader, only its chrome.
  const shellPage = !epubInWindow && epubTabs.onScreen === "shell";
  const titleSlot = workspace.screenKey === null ? undefined : workspace.titleSlots.get(workspace.screenKey);
  // The held page's footer title box, when the page on screen is a picture.
  const [pictureTitle, setPictureTitle] = useState<HTMLElement | null>(null);
  const [epubPictureTitle, setEpubPictureTitle] = useState<HTMLElement | null>(null);
  // A waking EPUB tab's picture is the shell's page, over anything it held. It
  // is drawn before it shows (the shell lies over the reader on screen).
  // Until it is drawn the page before stays, with its footer: that may be the
  // picture of an EPUB tab left while it was waking.
  const epubPictures = epubInWindow ? [] : [epubTabs.heldPicture, epubTabs.wakePicture]
    .filter((shown, index, all) => shown !== null && all.findIndex(other => other?.picture === shown.picture) === index) as NonNullable<typeof epubTabs.wakePicture>[];
  const epubPictureShown = shellPage ? epubTabs.screenPicture : null;
  const screenPicture = shellPage && workspace.screenKey === null && !epubPictureShown ? workspace.screenPicture : null;
  // The EPUB tab stand-in's footer title box, which the tab footer covers.
  const [standInTitle, setStandInTitle] = useState<HTMLElement | null>(null);
  // The stand-in's tab switcher: the tabs read when it opens, like a PDF reader's.
  const [tabPreview, setTabPreviewState] = useState(() => currentPaletteSettings().tabPreview);
  const standInSwitcher = useMemo((): TabSwitcherSource | null => epubTabs.switcherQuery === null ? null : {
    input: workspace.switcherTabs(),
    thumb: workspace.thumb,
    preview: tabPreview,
    onPreviewChange: on => { setTabPreviewState(on); setTabPreview(on); },
    onSwitch: id => { epubTabs.setSwitcherQuery(null); workspace.activateId(id); },
  }, [epubTabs.switcherQuery === null, tabPreview]);
  // Over a reader the shell stands in for its tab: transparent but for its chrome.
  // The footer names the page on screen, not the tab asked for: from the switch
  // until the next page is on screen it stays as it was, tabs included (the tab
  // on screen may have closed), then both change together.
  const screenTabId = epubTabs.onScreen === "epub" ? epubTabs.screenTab : epubPictureShown ? epubPictureShown.id : workspace.screenTab;
  // The chrome's colour is that page's too: until it is drawn, the colour before it stays.
  const screenSlot = workspace.slots.find(slot => slot.key === workspace.screenKey);
  const chrome = useChromeVariables(epubInWindow ? { id: null, drawn: true } : {
    id: screenTabId,
    drawn: !shellPage || !!epubPictureShown || (screenSlot ? screenSlot.role === "idle" || screenSlot.painted || !!screenSlot.picture && !screenSlot.outgoing : !screenPicture),
  }, bookHues);
  const current = { tabs: workspace.tabs.tabs, activeId: workspace.tabs.activeId, awake: workspace.tabs.awake };
  const lastFooter = useRef(current);
  const footerSettled = epubInWindow || screenTabId === workspace.tabs.activeId;
  const footer = footerSettled ? current : lastFooter.current;
  useLayoutEffect(() => { if (footerSettled) lastFooter.current = current; });
  // A document that takes long to appear is named in the footer (slowOpening.ts).
  const waitingTab = workspace.tabs.tabs.find(tab => tab.id === workspace.tabs.activeId);
  const opened = openingSlot(workspace.slots, workspace.tabs.activeId, openGeneration);
  const waiting = epubInWindow ? null
    : chosen?.generation === openGeneration ? fullTitle(chosen.name)
      : opened !== null ? fullTitle(opened)
        : (waitingTab && tabWaits(waitingTab.id, screenTabId, workspace.slots) ? tabFullTitle(waitingTab) : null);
  const slow = useSlowOpening(waiting, openGeneration);
  const opening = slow === null ? null : `Opening ${slow}…`;
  const standInTab = !epubInWindow && epubTabs.onScreen === "epub" ? footer.tabs.find(tab => tab.id === screenTabId) : undefined;

  return (
    <main ref={mainRef} className="clio-app" data-night-mode={nightMode ? "true" : "false"} data-screen={epubTabs.onScreen} style={chrome}>
      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        accept="application/pdf,.pdf,application/epub+zip,.epub"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          const mode = openModeRef.current;
          openModeRef.current = "replace";
          const generation = beginOpenRequest();
          if (!file) {
            restoreFocus(generation);
            workspace.retryActive();
            return;
          }
          const extension = file.name.split(".").pop()?.toLowerCase();
          if (extension !== "pdf" && extension !== "epub") {
            setOpenError("Choose a PDF or EPUB file.");
            restoreFocus(generation);
            return;
          }
          setChosen({ name: file.name, generation });
          void file.arrayBuffer()
            .then((buffer) => openReaderSource({
              kind: extension,
              name: file.name,
              path: null,
              bytes: new Uint8Array(buffer),
            }, generation, mode))
            .catch((cause: unknown) => {
              if (generation === openGenerationRef.current) {
                setOpenError(cause instanceof Error ? cause.message : String(cause));
              }
            })
            .finally(() => { endChosen(generation); restoreFocus(generation); });
        }}
      />
      {openError && <div className="error-banner" role="alert">
        <span>{openError}</span>
        <button className="text-button" onClick={() => setOpenError("")}>Dismiss</button>
      </div>}
      {activeEpub?.session && <FoliateReader key={activeEpub.generation} prepared={activeEpub.session} canonicalPath={activeEpub.path} onClose={() => {
            activeEpubRef.current?.lifecycle.transition("dispose");
            activeEpubRef.current?.session?.dispose();
            activeEpubRef.current = null;
            setActiveEpub(null);
            closeCommittedDocument();
          }} onOpenDocument={openDocument} nightMode={nightMode} onToggleNightMode={toggleNightMode} />}
      {standInTab && <EpubTabStandIn name={standInTab.name} title={standInTab.title} onTitleSlot={setStandInTitle} onFooterLeave={epubTabs.endHover}
        location={epubTabs.locationOf(standInTab.id)} onFooterHeight={epubTabs.setFooterHeight} onCommands={epubTabs.openReaderCommands} opening={opening !== null}
        listed={epubTabs.altHeld || epubTabs.hoverAsked || !!workspace.switcher?.visible}
        switcher={standInSwitcher} query={epubTabs.switcherQuery ?? ""} onQueryChange={epubTabs.setSwitcherQuery}
        onCloseSwitcher={() => epubTabs.setSwitcherQuery(null)} />}
      {/* One reader per awake PDF tab; only the shown one is visible and takes input. */}
      {settingsReady && !epubInWindow && workspace.slots.map((slot) => {
        // `shown`: the active tab's reader, which takes input. `onScreen`: the
        // slot the shell draws (the active one, or what it had until an EPUB
        // tab's reader is swapped in).
        const shown = slot.key === workspace.shownKey;
        const onScreen = shellPage && slot.key === workspace.screenKey;
        // The most recently used background tab keeps its cached page data.
        const recentBackground = workspace.tabs.recent.find(id => id !== workspace.tabs.activeId);
        const slotCallbacks = workspace.callbacks(slot.key);
        const registerPdfPositionFlush = slotCallbacks.registerFlush;
        return (
          <div key={slot.key} className="workspace-slot" data-slot-key={slot.key} data-shown={onScreen ? "true" : "false"}
            data-picture={slot.picture && !slot.painted ? "true" : undefined} data-cover={slot.outgoing ? "page-left" : undefined} inert={!shown} aria-hidden={shown ? undefined : true}
            onWheelCapture={shown ? workspace.noteInteraction : undefined}
            onPointerDownCapture={shown ? workspace.noteInteraction : undefined}
            onKeyDownCapture={shown ? (event) => { if (!event.ctrlKey && !event.altKey && !event.metaKey) workspace.noteInteraction(); } : undefined}>
          <PdfReader
            active={shown}
            nightMode={nightMode}
            onToggleNightMode={toggleNightMode}
            onOpenDocument={openDocument}
            initialSource={slot.request}
            onInitialSourceConsumed={slotCallbacks.consumed}
            onDocumentChange={slotCallbacks.documentChange}
            openGeneration={openGeneration}
            onSnapshot={slotCallbacks.snapshot}
            onBusyChange={slotCallbacks.busyChange}
            onRegisterPositionFlush={registerPdfPositionFlush}
            onFirstPagePainted={slotCallbacks.firstPaint}
            onOpenFailed={slotCallbacks.openFailed}
            onTitleSlot={slotCallbacks.titleSlot}
            onHue={slot.tabId !== null && bookHues.has(slot.tabId) ? undefined : slotCallbacks.hue}
            tabbed={slot.role !== "idle"}
            opening={slot.role === "idle" ? opening : null}
            keepDocumentCache={slot.tabId !== null && slot.tabId === recentBackground}
            canReopenTab={workspace.tabs.closed.length > 0}
            onReopenTab={workspace.reopenClosed}
            tabs={tabSwitcherSource}
          />
          {slot.picture && <TabPictureCover key={pictureKey(slot.picture)} picture={slot.picture} painted={slot.painted} />}
          </div>
        );
      })}
      {screenPicture && <div className="workspace-slot" data-shown="true" aria-hidden="true">
        <TabPictureCover key={pictureKey(screenPicture)} picture={screenPicture} painted={false} />
        <ReaderFooter title={{ boxRef: setPictureTitle }} place={screenPicture.status} />
      </div>}
      {epubPictures.map(({ id, picture }) => {
        const shown = epubPictureShown?.picture === picture;
        return <div key={pictureKey(picture)} className="workspace-slot epub-wake-picture" data-shown={shown ? "true" : "false"} aria-hidden="true">
          <TabPictureCover picture={picture} painted={false} onDrawn={() => epubTabs.pictureDrawn(picture)} />
          <ReaderFooter title={{ boxRef: shown ? setEpubPictureTitle : undefined }}
            place={<span className="status-page">{percentPlace(epubTabs.locationOf(id)?.progress)}</span>} />
        </div>;
      })}
      {!epubInWindow && footer.activeId !== null && <TabFooter
        target={(standInTab ? standInTitle : epubPictureShown ? epubPictureTitle : screenPicture ? pictureTitle : titleSlot) ?? null}
        tabs={footer.tabs} activeId={footer.activeId} awake={footer.awake} switcher={workspace.switcher}
        opening={opening} listed={epubTabs.altHeld || (!!standInTab && epubTabs.hoverAsked)} />}
      {!epubInWindow && <TabSwitcherTiles switcher={workspace.switcher} awake={workspace.tabs.awake} thumb={workspace.thumb} />}
      <IdleScreen bookOpen={epubInWindow || !!epubPictures.length || !(shellPage && workspace.screenTab === null)} ready={settingsReady} paintSignal={firstPaint}
        transparent={!epubInWindow && epubTabs.onScreen === "epub"}
        readerColor={readerColor} readerKey={`${nightMode}|${workspace.screenKey}|${workspace.tabs.activeId}|${activeEpub?.generation ?? ""}`} />
    </main>
  );
}

export default App;

