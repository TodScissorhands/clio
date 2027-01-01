/**
 * EPUB tabs beside PDF tabs in the main window, where every EPUB opens in
 * the app. Each awake EPUB tab has a native reader webview hosted in the main
 * window; the tab rules (tabs.ts) decide which are awake, and this hook keeps
 * the readers in step with them and decides what the main window shows.
 *
 * - An EPUB tab wakes only when it is shown (a foreground acquisition), and
 *   at most MAX_AWAKE_EPUBS readers stay awake. A reader leaving the awake set
 *   drains its saves and retires; its snapshot is kept on the tab.
 * - The one rule: the current document stays on screen until the next one is
 *   ready, then it swaps at once (main_view.rs). The shell asks for each
 *   change (`show_main_view`); Rust says when it is done (main-view-swapped).
 *   Until then the shell keeps drawing what it had (`onScreen`).
 * - The main window's webviews are layers: readers underneath, the shell on
 *   top. The shell's tab chrome (the footer list, the Ctrl+Tab previews, the
 *   tab switcher, an error) comes over the reader on screen, with the shell
 *   transparent apart from the chrome (EpubTabStandIn). Otherwise the reader
 *   has the keyboard and forwards the tab keys here (epub-tab-event).
 * - One footer, as over a PDF: over a reader alone the shell stays shown,
 *   taking the pointer only in its footer (main_view.rs), and draws the
 *   footer from the location the reader sends (`location`); the reader's own
 *   footer shows only while it has something of its own there (search, a
 *   message, the palette).
 * - Wake pictures, as a sleeping PDF tab's: a reader leaving the awake set
 *   leaves a picture of its page (capture_epub_tab). When its tab is shown
 *   again, the picture is the shell's page at once, if it still fits the
 *   window and the look (EPUB preferences, light/dark, chrome size); the live
 *   page swaps in when ready.
 * - Keys pressed while the window changes tabs are for the tab chosen, in order
 *   and once (keyHandover.ts), wherever the keyboard was: an EPUB tab's wait
 *   here until its reader has the keyboard, and it is always told when it has
 *   (`keys`, also empty); another tab's are played in the shell.
 *   A picture that does not fit is not shown: the current document stays.
 *   The likeliest to come back (the last two left, and the Ctrl+Tab
 *   selection) are kept decoded, so they show without decoding.
 * - A sleeping EPUB tab whose Ctrl+Tab tile stays selected PREWAKE_DELAY_MS
 *   starts to wake under everything, outside the awake set (a third reader,
 *   briefly). Released on it, the reader is its tab's and the awake rule puts
 *   another to sleep; otherwise it retires.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isKeyRepeat } from "../reader/interactions";
import type { ForwardedTabEvent } from "../reader/interactions";
import { claimModifiers, MAX_QUEUED_KEYS, playKey, queuedKeyFor } from "../reader/keyHandover";
import type { QueuedKey } from "../reader/keyHandover";
import type { ReaderSession } from "../reader/session";
import { createReaderSession } from "../reader/session";
import { parseReaderSnapshot } from "../reader/snapshot";
import { escapeDismisses } from "../reader/useEscapeDismiss";
import { isTauriRuntime } from "../platform/tauriReaderFiles";
import type { TabId, TabsState } from "./tabs";
import { tabKind } from "./tabs";
import type { OpenMode, TabSwitcher } from "./useWorkspaceTabs";
import { PICTURE_RELEASE_MARGIN_MS } from "./useWorkspaceTabs";
import { tabFullTitle } from "./tabTitles";
import type { TabPicture, TabThumb } from "./tabPicture";
import { coverThumb, decodeTabPicture, dropDecodedPicture, encodeTabPicture, pageThumb, pictureFits, pictureFromPixels, releaseTabPicture, thumbSize } from "./tabPicture";
import { currentChromeSize, DEFAULT_CHROME_SIZE, markCommandsSeen } from "../settings/globalSettings";

/** A hosted reader: its native session and its lifecycle in the shell. */
export type HostedReader = { session: null; nativeId: string; lifecycle: ReaderSession };

type Workspace = {
  tabs: TabsState;
  switcher: TabSwitcher | null;
  commitEpub: (document: { path: string | null; name: string }, mode: OpenMode) => TabId | null;
  setEpubLive: (id: TabId, live: boolean) => void;
  setBusy: (id: TabId, busy: boolean) => void;
  keepSnapshot: (id: TabId, snapshot: NonNullable<ReturnType<typeof parseReaderSnapshot>>) => void;
  closeTabId: (id: TabId) => void;
  forwardedTabKey: (command: Extract<ForwardedTabEvent, { kind: "relative" | "number" | "move" | "new_tab" | "reopen_closed_tab" }>) => void;
  endSwitcher: (cancel: boolean) => void;
  noteInteraction: () => void;
  setTitle: (id: TabId, title: string | null) => void;
  setEpubThumb: (id: TabId, thumb: TabThumb, cover: boolean) => void;
  hasCover: (id: TabId) => boolean;
  tileBackground: () => string;
};

/** Where an EPUB tab's book is, for the shell's footer over it (`TabEvent::Location`). */
export type EpubLocation = {
  /** The percent read; null until it is known. */
  progress: number | null;
  /** The reader shows its own footer (search, a message, the palette). */
  ownFooter: boolean;
  /** That footer has an open input, or the palette. */
  input: boolean;
};

/** What the main window shows (`Screen` in main_view.rs). */
export type MainScreen = { kind: "shell" } | { kind: "reader"; session: string } | { kind: "chrome"; session: string };
type MainRequest = { request: number; target: string | null; chrome: boolean };

/**
 * What the shell draws: its own page ("shell": a PDF tab or the idle screen)
 * or nothing but its chrome over a reader ("epub", transparent). It changes
 * only with the swap: the shell keeps drawing its page until a reader is on
 * screen, and over a reader (it stays shown there, with its footer) it turns
 * to its page only once that page is ready.
 */
export function shellOnScreen(swapped: MainScreen, requested: MainRequest | null, pageReady: boolean): "shell" | "epub" {
  if (swapped.kind === "shell") return "shell";
  if (requested?.target !== null || requested === null) return "epub";
  return pageReady ? "shell" : "epub";
}

type Options = {
  workspace: Workspace;
  /** Starts a foreground acquisition (App's beginOpenRequest), as a PDF tab's wake does; the error shown goes unless `keepError`. */
  acquire: (keepError?: boolean) => number;
  /** A file is being picked or opened: an acquisition now would cancel it. */
  picking: () => boolean;
  /** A picked PDF is opening hidden. */
  opensHidden: () => boolean;
  isCurrentGeneration: (generation: number) => boolean;
  nativeGeneration: () => Promise<number | undefined>;
  /** Drains and retires a reader; resolves with the snapshot it left, if any. */
  retire: (reader: HostedReader) => Promise<unknown>;
  onError: (message: string) => void;
  /** An error shows: the shell's banner needs the window. */
  error: boolean;
  onFirstPaint: () => void;
  /** Tab `id`'s reader found its book's hue, or none (checked by the receiver). */
  onHue: (id: TabId, hue: number | null) => void;
  /** The shell's own page (the PDF tab or idle screen on screen) is ready to be seen. */
  pageReady: boolean;
  /** An EPUB tab's reader is on screen: the shell's held page can go. */
  onSwapped: () => void;
  /** What, beside the EPUB preferences, a reader's page looks like (light/dark, chrome size). */
  lookKey: () => string;
};

/** How long a reader's picture may take before it retires without one. */
const CAPTURE_LIMIT_MS = 1500;
/** How long a sleeping EPUB tab's Ctrl+Tab tile stays selected before its reader starts to wake. */
export const PREWAKE_DELAY_MS = 150;
/**
 * How long a sleeping EPUB tab is shown before its reader is built. Building
 * holds the main thread, so without the wait its picture was drawn only with
 * the live page, 1 to 1.6 s late, and the keys went to the book before it. A
 * tab passed on the way to another builds nothing.
 */
export const WAKE_DELAY_MS = 250;
/** How many sleeping EPUB tabs' pictures are kept decoded (each about 4 MB at 1280 × 800). */
export const DECODED_PICTURES = 2;
/** `waking` for a tab whose reader a Ctrl+Tab pre-wake is building. */
const PREWOKEN = -1;
/** A page tile not taken within this long is given up (the tile keeps what it had). */
const TILE_LIMIT_MS = 500;

/**
 * Whether a pointer move over the shell is a real move: not the first one
 * since the shell was shown (`last` null: WebKit's synthetic move under a still
 * pointer), and not to the place it already was.
 */
export function pointerMoved(last: { x: number; y: number } | null, event: { screenX: number; screenY: number }): boolean {
  return last !== null && (last.x !== event.screenX || last.y !== event.screenY);
}

const TOO_MANY_TABS = "Too many tabs are open. Close one and try again.";

/** How long after a swap the reader that left the screen is still heard: what it sent before the keyboard moved. */
const LAST_WORDS_MS = 1000;
const closesTab = (key: QueuedKey) => key.ctrlKey && !key.shiftKey && !key.altKey && !key.metaKey && key.key.toLowerCase() === "w";

export function useEpubTabs(options: Options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { workspace } = options;
  // Each live EPUB tab's reader, by tab.
  const readers = useRef(new Map<TabId, HostedReader>());
  // The tab of every reader there was, by session: a closed one may still be on screen.
  const sessionTabs = useRef(new Map<string, TabId>());
  // Tabs whose reader is being built, with the acquisition it runs under.
  const waking = useRef(new Map<TabId, number>());
  // The reader a Ctrl+Tab selection started to wake, outside the awake set until its tab is shown.
  const prewoken = useRef<{ id: TabId; promise: Promise<HostedReader | null>; cancelled: boolean } | null>(null);
  // Tabs whose pictures are kept decoded, most recent first (DECODED_PICTURES).
  const decodedOrder = useRef<TabId[]>([]);
  // Bumped when `readers` changes, so the main view follows.
  const [readersVersion, setReadersVersion] = useState(0);
  const changed = () => setReadersVersion(version => version + 1);

  // The footer's tab list: Alt is held (in the shell or a reader), or (below) the pointer is over a reader's footer.
  const [altHeld, setAltHeld] = useState(false);
  // Each EPUB tab's last location, kept while it sleeps, so its footer is right at once.
  const [locations, setLocations] = useState<ReadonlyMap<TabId, EpubLocation>>(() => new Map());
  const [hoverAsked, setHoverAsked] = useState(false);
  // The tab switcher palette over the stand-in (b, @, the Tabs row), with its query.
  const [switcherQuery, setSwitcherQuery] = useState<string | null>(null);

  const active = workspace.tabs.activeId;
  const activeIsEpub = active !== null && tabKind(workspace.tabs, active) === "epub";
  /**
   * The shell must lie over the active EPUB with the keyboard: some tab chrome
   * or an error is up. Not for the list a hover shows: that is in the shell's
   * footer, which is there without it, and the keys stay the book's.
   */
  const chromeUp = !!workspace.switcher?.visible || altHeld || switcherQuery !== null || options.error;
  const chromeUpRef = useRef(chromeUp);
  chromeUpRef.current = chromeUp;

  // The tab chrome was up at the last commit: a switch made from it (the
  // switcher released, Alt+number) gets no whisper, as in TabFooter.
  const chromeAtCommit = useRef(false);
  const chromeBefore = chromeAtCommit.current;
  useLayoutEffect(() => { chromeAtCommit.current = chromeUp; });
  // The tab whose reader whispers its full title when it is next shown.
  const whisperFor = useRef<TabId | null>(null);
  const previousActive = useRef(active);
  useEffect(() => {
    if (previousActive.current === active) return;
    previousActive.current = active;
    whisperFor.current = chromeBefore || chromeUp ? null : active;
  }, [active]);

  // What is on screen, as Rust last swapped it (main-view-swapped); the shell at launch.
  const [swapped, setSwapped] = useState<MainScreen>({ kind: "shell" });
  const swappedRef = useRef(swapped);
  swappedRef.current = swapped;
  // The reader about to replace the one on screen: the footer turns to it first, then the page (main-view-arriving).
  const [arriving, setArriving] = useState<string | null>(null);
  // The shell's last request (show_main_view), numbered so a late answer is told apart.
  const [requested, setRequested] = useState<MainRequest | null>(null);
  const requestedRef = useRef(requested);
  requestedRef.current = requested;
  const requestCount = useRef(0);
  // Wake pictures, by tab: taken as a reader retires (as a PDF tab's as it sleeps).
  const pictures = useRef(new Map<TabId, TabPicture>());
  // The EPUB preferences readers last saved ("stored": as at launch).
  const savedLook = useRef("stored");
  const lookNow = () => `epub|${savedLook.current}|${optionsRef.current.lookKey()}|${window.devicePixelRatio}`;
  // The picture shown as the shell's page while its tab wakes, and whether it is drawn.
  const [wakePicture, setWakePicture] = useState<{ id: TabId; picture: TabPicture } | null>(null);
  const wakePictureRef = useRef(wakePicture);
  wakePictureRef.current = wakePicture;
  const [drawnPicture, setDrawnPicture] = useState<TabPicture | null>(null);
  const drawnPictureRef = useRef(drawnPicture);
  drawnPictureRef.current = drawnPicture;
  // The picture on screen when its tab was left (or closed) while it still woke: it stays until the next page is on screen.
  const [heldPicture, setHeldPicture] = useState<{ id: TabId; picture: TabPicture } | null>(null);
  const heldPictureRef = useRef(heldPicture);
  heldPictureRef.current = heldPicture;
  const holdPicture = (next: { id: TabId; picture: TabPicture } | null) => {
    const last = heldPictureRef.current;
    if (last === next) return;
    heldPictureRef.current = next;
    setHeldPicture(next);
    // Its tab may still show it on its next wake; otherwise it is freed.
    if (last && last.picture !== next?.picture && pictures.current.get(last.id) !== last.picture && wakePictureRef.current?.picture !== last.picture) {
      window.setTimeout(() => releaseTabPicture(last.picture), PICTURE_RELEASE_MARGIN_MS);
    }
  };
  /** The page before is drawn over now: nothing holds the picture before it. */
  const pictureDrawn = (picture: TabPicture) => {
    drawnPictureRef.current = picture;
    setDrawnPicture(picture);
    if (wakePictureRef.current?.picture === picture) holdPicture(null);
  };
  // Keys pressed since EPUB tab `id` was chosen, for its reader once it has the keyboard.
  const queuedKeys = useRef<{ id: TabId; keys: QueuedKey[] } | null>(null);
  // Keys the reader being left passed on: whose they are is known once the tab key before them is done.
  const passedKeys = useRef<QueuedKey[]>([]);
  // Bumped when such a key, or a tab key that may change tabs, arrived from a reader.
  const [handovers, setHandovers] = useState(0);
  // The waking tab whose picture and keys are set up (`cover`).
  const covered = useRef<TabId | null>(null);
  // The reader that was on screen before the one (or the shell) that is, and when it went: its last messages arrive after the swap.
  const left = useRef<{ session: string; at: number } | null>(null);
  /** Frees `picture` unless it is the one shown. */
  const releaseUnlessShown = (picture: TabPicture) => {
    if (wakePictureRef.current?.picture !== picture && heldPictureRef.current?.picture !== picture) releaseTabPicture(picture);
  };
  // While a waking tab's picture is the shell's page, that page is ready once the picture is drawn.
  const pageReady = wakePicture ? drawnPicture === wakePicture.picture : options.pageReady;
  const onScreen = shellOnScreen(swapped, requested, pageReady);
  /** The reader session on screen, if any (it has the keyboard, or chrome over it). */
  const screenSession = swapped.kind === "shell" ? null : swapped.session;
  const screenSessionRef = useRef(screenSession);
  screenSessionRef.current = screenSession;
  // Where the pointer was at its last move over the shell; reset when the shell comes over a reader.
  const pointerAt = useRef<{ x: number; y: number } | null>(null);

  /**
   * Asks for what the main window should show: the active EPUB tab's reader
   * (with the shell over it while chrome is up), or the shell. While the
   * active EPUB tab's reader is still being built, what is on screen stays.
   * `force` asks again even if nothing changed (the keyboard back after the picker).
   */
  const sync = (force = false) => {
    if (!isTauriRuntime()) return;
    const { tabs } = optionsRef.current.workspace;
    const id = tabs.activeId;
    const epub = id !== null && tabKind(tabs, id) === "epub";
    const reader = epub ? readers.current.get(id) : undefined;
    let target: string | null = null;
    if (reader) target = reader.nativeId;
    else if (epub && wakePictureRef.current?.id === id) target = null; // Its picture, on the shell's page.
    else if (epub) {
      // Being built: what is on screen stays (a waiting request for anything
      // else is dropped), with chrome over a reader as asked.
      const current = swappedRef.current;
      target = current.kind === "shell" ? null : current.session;
    }
    const chrome = target !== null && chromeUpRef.current;
    const last = requestedRef.current;
    if (!force && (last ? last.target === target && last.chrome === chrome : target === null)) return;
    // The shell comes to the front again: WebKit's first pointer move there is synthetic.
    if ((chrome && !last?.chrome) || (target === null && last?.target != null)) pointerAt.current = null;
    const whisper = !!reader && !chrome && whisperFor.current === id;
    if (whisper) whisperFor.current = null;
    const next = { request: ++requestCount.current, target, chrome };
    requestedRef.current = next;
    setRequested(next);
    setArriving(null);
    void invoke("show_main_view", { target, whisper, chrome, request: next.request })
      .catch((cause: unknown) => console.warn("The main window view was not changed", cause));
  };
  const holdPictureRef = useRef(holdPicture);
  holdPictureRef.current = holdPicture;
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => sync(), [active, chromeUp, readersVersion, swapped, wakePicture]);
  /** Asks again for what the main window should show, and gives it the keyboard (after the picker). */
  const resync = useCallback(() => syncRef.current(true), []);

  // The shell says when it has drawn what a request needs from it (its page,
  // or its chrome over a reader): two frames after it is on screen in the shell.
  const readySent = useRef(0);
  useEffect(() => {
    if (!requested || (requested.target !== null && !requested.chrome) || readySent.current === requested.request) return;
    const drawn = requested.target === null ? onScreen === "shell" && pageReady : onScreen === "epub";
    if (!drawn) return;
    readySent.current = requested.request;
    const { target, chrome, request } = requested;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void invoke("show_main_view", { target, chrome, request, ready: true })
        .catch((cause: unknown) => console.warn("The main window view was not changed", cause));
    }));
  }, [requested, onScreen, pageReady]);

  // Rust swapped what is on screen.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = listen<{ request: number | null; screen: MainScreen }>("main-view-swapped", ({ payload }) => {
      // At once, not at the next render: a reader key that arrives now goes by what is on screen.
      const before = screenSessionRef.current;
      swappedRef.current = payload.screen;
      screenSessionRef.current = payload.screen.kind === "shell" ? null : payload.screen.session;
      if (before !== null && before !== screenSessionRef.current) left.current = { session: before, at: performance.now() };
      setSwapped(payload.screen);
      setArriving(null);
      if (payload.screen.kind !== "shell") { optionsRef.current.onSwapped(); holdPictureRef.current(null); }
      if (payload.screen.kind === "reader") readerShown(payload.screen.session);
    });
    // A reader is ready to replace the one on screen: its footer is drawn now, and the page follows it.
    const unlistenArriving = listen<{ request: number; session: string }>("main-view-arriving", ({ payload: { request, session } }) => {
      if (requestedRef.current?.request !== request) return;
      setArriving(session);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const current = requestedRef.current;
        if (current?.request !== request) return;
        void invoke("show_main_view", { target: current.target, chrome: current.chrome, request, ready: true })
          .catch((cause: unknown) => console.warn("The main window view was not changed", cause));
      }));
    });
    // The EPUB preferences changed: pictures taken before fit only if they change back.
    const unlistenLook = listen<unknown>("epub-preferences-saved", ({ payload }) => { savedLook.current = JSON.stringify(payload); });
    return () => { void unlisten.then(stop => stop()); void unlistenArriving.then(stop => stop()); void unlistenLook.then(stop => stop()); };
  }, []);

  /** Tells reader `nativeId`, on screen alone, that it has the keyboard, with the keys pressed for its tab `id` before that. */
  const passKeys = (id: TabId, nativeId: string) => {
    const queued = queuedKeys.current;
    queuedKeys.current = null;
    void invoke("show_main_view", { target: nativeId, request: requestedRef.current?.request ?? 0, keys: queued?.id === id ? queued.keys : [] })
      .catch((cause: unknown) => console.warn("Keys pressed before the book had the keyboard were not passed on", cause));
  };
  /** Keeps `key` for EPUB tab `id`, the active one, until its reader has the keyboard. */
  const keepKey = (id: TabId, key: QueuedKey) => {
    if (queuedKeys.current?.id !== id) queuedKeys.current = { id, keys: [] };
    if (queuedKeys.current.keys.length < MAX_QUEUED_KEYS) queuedKeys.current.keys.push(key);
  };
  /** The active EPUB tab's reader, if it is on screen alone, with the keyboard, and nothing else is asked for. */
  const settledReader = () => {
    const id = optionsRef.current.workspace.tabs.activeId, screen = swappedRef.current, asked = requestedRef.current;
    if (id === null || screen.kind !== "reader" || readers.current.get(id)?.nativeId !== screen.session) return null;
    return !asked || asked.target === screen.session && !asked.chrome ? { id, nativeId: screen.session } : null;
  };
  /**
   * Reader `nativeId` is on screen alone: a picture shown while its tab woke
   * goes (freed a little later, as a PDF tab's), and the keys pressed
   * meanwhile go to it, in order.
   */
  const readerShown = (nativeId: string) => {
    const id = tabFor(nativeId);
    // Passed on the way to another tab: that one's keys wait on.
    if (id === null || id !== optionsRef.current.workspace.tabs.activeId) return;
    covered.current = null;
    passKeys(id, nativeId);
    const shown = wakePictureRef.current;
    if (shown?.id !== id) return;
    wakePictureRef.current = null;
    setWakePicture(null);
    if (pictures.current.get(id) === shown.picture) pictures.current.delete(id);
    window.setTimeout(() => releaseTabPicture(shown.picture), PICTURE_RELEASE_MARGIN_MS);
  };

  const footerHeight = useRef(-1);
  const setFooterHeight = useCallback((height: number) => {
    const footer = Math.max(0, Math.min(256, Math.round(height)));
    if (!isTauriRuntime() || footer === footerHeight.current) return;
    footerHeight.current = footer;
    void invoke("show_main_view", { request: 0, footer })
      .catch((cause: unknown) => console.warn("The footer height was not set", cause));
  }, []);
  const openReaderCommands = useCallback(() => {
    const screen = swappedRef.current;
    if (!isTauriRuntime() || screen.kind === "shell") return;
    // The pointer that clicked is on the footer: its tab list goes, for the palette.
    setHoverAsked(false);
    const key: QueuedKey = { key: ":", code: "Semicolon", shiftKey: true, ctrlKey: false, altKey: false, metaKey: false };
    if (screen.kind === "chrome") {
      // The shell is over the reader (the Alt list, or an error, just dismissed): the key waits until the reader has the keyboard.
      const id = tabFor(screen.session);
      if (id !== null) queuedKeys.current = { id, keys: [key] };
      return;
    }
    void invoke("show_main_view", { target: screen.session, request: 0, keys: [key] })
      .catch((cause: unknown) => console.warn("The reader's commands did not open", cause));
  }, []);

  /** Tab `id`'s picture stays decoded, with the DECODED_PICTURES - 1 others most recently kept. */
  const keepDecoded = (id: TabId) => {
    decodedOrder.current = [id, ...decodedOrder.current.filter(other => other !== id)];
    for (const other of decodedOrder.current.splice(DECODED_PICTURES)) {
      const picture = pictures.current.get(other);
      if (picture && wakePictureRef.current?.picture !== picture) dropDecodedPicture(picture);
    }
  };

  // How many readers were started for each tab. A snapshot that arrives from a
  // retired reader is kept only if none was started since: a newer one began at
  // the saved position, and the old reader's place is behind it.
  const builds = useRef(new Map<TabId, number>());

  /** Builds a committed reader for tab `id` at its snapshot, or throws; `open()` false at a step retires it. */
  const buildReader = async (id: TabId, open: () => boolean): Promise<HostedReader | null> => {
    const tab = optionsRef.current.workspace.tabs.tabs.find(other => other.id === id);
    if (!tab) return null;
    builds.current.set(id, (builds.current.get(id) ?? 0) + 1);
    const lifecycle = createReaderSession();
    lifecycle.transition("open");
    let nativeId: string | null = null;
    try {
      if (tab.path === null) throw new Error("the document is no longer available");
      const native = await optionsRef.current.nativeGeneration();
      nativeId = await invoke<string>("create_epub_session", { canonicalPath: tab.path, generation: native, snapshot: tab.snapshot ?? null });
      if (!open()) { void optionsRef.current.retire({ session: null, nativeId, lifecycle }); return null; }
      await invoke("commit_epub_session", { sessionId: nativeId });
      if (!open()) { void optionsRef.current.retire({ session: null, nativeId, lifecycle }); return null; }
      lifecycle.transition("commit");
      return { session: null, nativeId, lifecycle };
    } catch (cause) {
      if (nativeId) void optionsRef.current.retire({ session: null, nativeId, lifecycle });
      throw cause;
    }
  };

  /** A sleeping EPUB tab selected in Ctrl+Tab starts to wake, outside the awake set. */
  const prewake = (id: TabId) => {
    const entry = { id, cancelled: false, promise: Promise.resolve<HostedReader | null>(null) };
    const open = () => !entry.cancelled && optionsRef.current.workspace.tabs.tabs.some(tab => tab.id === id);
    entry.promise = buildReader(id, open).catch(() => null);
    prewoken.current = entry;
  };
  /** The pre-wake goes unless its tab is the active one (its wake takes the reader). */
  const endPrewake = (force = false) => {
    const entry = prewoken.current;
    if (!entry || (!force && entry.id === optionsRef.current.workspace.tabs.activeId)) return;
    prewoken.current = null;
    entry.cancelled = true;
    const build = builds.current.get(entry.id);
    void entry.promise.then(reader => {
      if (!reader) return;
      void optionsRef.current.retire(reader).then(value => {
        const snapshot = parseReaderSnapshot(value);
        if (snapshot && builds.current.get(entry.id) === build && optionsRef.current.workspace.tabs.tabs.some(tab => tab.id === entry.id)) optionsRef.current.workspace.keepSnapshot(entry.id, snapshot);
      });
    });
  };
  // The Ctrl+Tab selection: its picture is decoded at once and, a sleeping
  // EPUB tab's, its reader starts to wake after PREWAKE_DELAY_MS.
  const switcher = workspace.switcher;
  const selected = switcher ? switcher.order[switcher.index] ?? null : null;
  useEffect(() => {
    if (selected === null) { endPrewake(); return; }
    const picture = pictures.current.get(selected);
    if (picture) void decodeTabPicture(picture).then(() => { if (pictures.current.get(selected) === picture) keepDecoded(selected); });
    const { tabs } = optionsRef.current.workspace;
    if (!isTauriRuntime() || tabKind(tabs, selected) !== "epub" || readers.current.has(selected) || waking.current.has(selected)) {
      endPrewake();
      return;
    }
    if (prewoken.current?.id === selected) return;
    const timer = window.setTimeout(() => { endPrewake(); prewake(selected); }, PREWAKE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [selected]);

  // EPUB tabs whose page tile is being taken.
  const tiles = useRef(new Set<TabId>());
  /**
   * Takes EPUB tab `id`'s tile from its page (it has no cover): never waited
   * for, given up after TILE_LIMIT_MS, and skipped while one is under way.
   */
  const captureTile = (id: TabId) => {
    const reader = readers.current.get(id);
    if (!isTauriRuntime() || !reader || tiles.current.has(id) || optionsRef.current.workspace.hasCover(id)) return;
    tiles.current.add(id);
    const { width, height } = thumbSize(currentChromeSize() / DEFAULT_CHROME_SIZE, window.devicePixelRatio || 1);
    const footer = footerHeight.current > 0 ? footerHeight.current : 24 * currentChromeSize() / DEFAULT_CHROME_SIZE;
    const skipBottom = Math.min(500, Math.max(0, Math.round(1000 * footer / Math.max(1, window.innerHeight))));
    let limit: number | undefined;
    void Promise.race([
      invoke<ArrayBuffer>("capture_epub_tab", { sessionId: reader.nativeId, thumb: { width, height, skipBottom } }),
      new Promise<never>((_, reject) => { limit = window.setTimeout(() => reject(new Error("timed out")), TILE_LIMIT_MS); }),
    ]).then(data => {
      const thumb = data instanceof ArrayBuffer ? pageThumb(data) : null;
      if (thumb) optionsRef.current.workspace.setEpubThumb(id, thumb, false);
    }, (cause: unknown) => console.warn("No tile of the EPUB tab was taken", cause))
      .finally(() => { window.clearTimeout(limit); tiles.current.delete(id); });
  };

  // A tab with no cover gets its page as its tile when Ctrl+Tab starts or `b`
  // opens over it, and when it is left.
  const switcherOpen = workspace.switcher !== null || switcherQuery !== null;
  useEffect(() => {
    if (switcherOpen && active !== null && tabKind(optionsRef.current.workspace.tabs, active) === "epub") captureTile(active);
  }, [switcherOpen]);
  const lastActive = useRef(active);
  useEffect(() => {
    const left = lastActive.current;
    lastActive.current = active;
    if (left !== null && left !== active && tabKind(optionsRef.current.workspace.tabs, left) === "epub") captureTile(left);
  }, [active]);

  /** Resolves once no tab is waking, or after CAPTURE_LIMIT_MS. */
  const afterWakes = async () => {
    const end = Date.now() + CAPTURE_LIMIT_MS;
    // The wake that retired it starts in the same commit: let it begin first.
    await new Promise(resolve => window.setTimeout(resolve, 0));
    while (waking.current.size && Date.now() < end) await new Promise(resolve => window.setTimeout(resolve, 50));
  };
  /** Takes the picture of tab `id`'s reader as it retires; resolves when done (or given up). */
  const takePicture = async (id: TabId, nativeId: string) => {
    const look = lookNow();
    let limit: number | undefined;
    try {
      const data = await Promise.race([
        invoke<ArrayBuffer>("capture_epub_tab", { sessionId: nativeId }),
        new Promise<never>((_, reject) => { limit = window.setTimeout(() => reject(new Error("timed out")), CAPTURE_LIMIT_MS); }),
      ]);
      const picture = data instanceof ArrayBuffer ? pictureFromPixels(data, look) : null;
      if (!picture) return;
      // Closed meanwhile, or the look changed while it was taken: no use.
      if (!optionsRef.current.workspace.tabs.tabs.some(tab => tab.id === id) || look !== lookNow()) { releaseTabPicture(picture); return; }
      const previous = pictures.current.get(id);
      pictures.current.set(id, picture);
      if (previous) releaseUnlessShown(previous);
      // Its pixels stay decoded while it is among the last left.
      void encodeTabPicture(picture, { keepDecoded: true }).then(() => keepDecoded(id));
    } catch (cause) {
      console.warn("No picture of the EPUB tab was taken", cause);
    } finally {
      window.clearTimeout(limit);
    }
  };

  /** Retires tab `id`'s reader; its snapshot goes on the tab, or its closed entry. */
  const retireTab = (id: TabId) => {
    const reader = readers.current.get(id);
    if (!reader) return;
    readers.current.delete(id);
    changed();
    // The picture first, while the page is still there, once the wake that
    // retired it is done: taking it then would hold up the woken tab's own picture.
    const picture = optionsRef.current.workspace.tabs.tabs.some(tab => tab.id === id)
      ? afterWakes().then(() => takePicture(id, reader.nativeId)) : Promise.resolve();
    const build = builds.current.get(id);
    void picture.then(() => optionsRef.current.retire(reader)).then(value => {
      const snapshot = parseReaderSnapshot(value);
      if (snapshot && builds.current.get(id) === build) optionsRef.current.workspace.keepSnapshot(id, snapshot);
    });
  };

  // Readers follow the tab rules: a tab closed, replaced or out of the awake set retires its reader.
  useEffect(() => {
    const { tabs } = workspace;
    // A closed tab's picture goes with it, and its pre-wake.
    for (const [id, picture] of pictures.current) {
      if (tabs.tabs.some(tab => tab.id === id)) continue;
      pictures.current.delete(id);
      releaseUnlessShown(picture);
    }
    decodedOrder.current = decodedOrder.current.filter(id => tabs.tabs.some(tab => tab.id === id));
    if (prewoken.current && !tabs.tabs.some(tab => tab.id === prewoken.current!.id)) endPrewake(true);
    for (const id of [...readers.current.keys()]) {
      const open = tabs.tabs.some(tab => tab.id === id);
      if (open && tabs.awake.includes(id)) continue;
      retireTab(id);
      if (open) workspace.setEpubLive(id, false);
    }
  }, [workspace.tabs]);

  /** The reader tab `id`'s pre-wake built, taken from it (null: none, or it failed). */
  const prewokenReader = async (id: TabId): Promise<HostedReader | null> => {
    const entry = prewoken.current;
    if (entry?.id !== id) return null;
    prewoken.current = null;
    return entry.promise;
  };

  // When the waking tab was last chosen.
  const chosenAt = useRef(0);
  /** Until tab `id`'s reader is ready its picture is the shell's page, if it still fits, and its keys are kept. */
  const cover = (id: TabId) => {
    chosenAt.current = performance.now();
    covered.current = id;
    if (queuedKeys.current?.id !== id) queuedKeys.current = { id, keys: [] };
    const stored = pictures.current.get(id);
    if (stored && pictureFits(stored, lookNow())) {
      // Drawn anew, unless it is on the page already (left and chosen again while it woke).
      if (heldPictureRef.current?.picture !== stored && drawnPictureRef.current === stored && wakePictureRef.current?.picture !== stored) {
        drawnPictureRef.current = null;
        setDrawnPicture(null);
      }
      const shown = { id, picture: stored };
      wakePictureRef.current = shown;
      setWakePicture(shown);
    } else if (stored) {
      // It never fits again: freed, as a PDF tab's.
      pictures.current.delete(id);
      releaseUnlessShown(stored);
    }
  };

  /** Wakes EPUB tab `id`, shown and asleep: a new reader at its snapshot (or the one its pre-wake built). */
  const wake = async (id: TabId, keepError = false) => {
    const { acquire, isCurrentGeneration } = optionsRef.current;
    const tab = optionsRef.current.workspace.tabs.tabs.find(other => other.id === id);
    if (!tab) return;
    // A pre-wake still building: its acquisition starts once it is committed
    // (a new one cancels uncommitted sessions).
    const prewaking = prewoken.current?.id === id;
    let generation = prewaking ? PREWOKEN : acquire(keepError);
    waking.current.set(id, generation);
    // A retry keeps the keys pressed since the tab was chosen.
    if (covered.current !== id) cover(id);
    const open = () => isCurrentGeneration(generation) && optionsRef.current.workspace.tabs.tabs.some(other => other.id === id);
    try {
      if (!prewaking) {
        // Counted from its last choice: it may be left and chosen again meanwhile.
        for (let left = WAKE_DELAY_MS; left > 0; left = chosenAt.current + WAKE_DELAY_MS - performance.now()) {
          await new Promise(resolve => window.setTimeout(resolve, left));
          // Left: it stays asleep, and wakes when it is shown again.
          if (optionsRef.current.workspace.tabs.activeId !== id || !open()) return;
        }
      }
      // A reader its Ctrl+Tab tile started to wake, if it was built; otherwise a new one.
      const early = prewaking ? await prewokenReader(id) : null;
      if (prewaking) {
        if (waking.current.get(id) !== PREWOKEN) { if (early) void optionsRef.current.retire(early); return; }
        generation = acquire();
        waking.current.set(id, generation);
      }
      const reader = early && open() ? early : await buildReader(id, open);
      if (early && reader !== early) void optionsRef.current.retire(early);
      if (!reader) { resync(); return; }
      readers.current.set(id, reader);
      sessionTabs.current.set(reader.nativeId, id);
      changed();
      optionsRef.current.workspace.setEpubLive(id, true);
      optionsRef.current.onFirstPaint();
      resync();
    } catch (cause) {
      resync();
      if (!isCurrentGeneration(generation)) return;
      optionsRef.current.onError(`Could not reopen "${tabFullTitle(tab)}": ${cause instanceof Error ? cause.message : String(cause)}`);
      // The tab cannot wake: close it. Its snapshot stays reopenable.
      optionsRef.current.workspace.closeTabId(id);
    } finally {
      if (waking.current.get(id) === generation) waking.current.delete(id);
    }
  };
  // Leaving a waking tab drops the keys meant for it. Its picture (kept for its
  // next wake) stays on screen until another EPUB tab's page is; a PDF tab's page is the shell's at once.
  useLayoutEffect(() => {
    const shown = wakePictureRef.current;
    if (shown && shown.id !== active) {
      wakePictureRef.current = null;
      setWakePicture(null);
      if (activeIsEpub && drawnPictureRef.current === shown.picture && swappedRef.current.kind === "shell") holdPicture(shown);
      else if (pictures.current.get(shown.id) !== shown.picture) releaseUnlessShown(shown.picture);
    }
    if (!activeIsEpub) holdPicture(null);
    if (covered.current !== active) covered.current = null;
    if (queuedKeys.current && queuedKeys.current.id !== active) queuedKeys.current = null;
  }, [active]);
  // A failed wake (the tab closes) or one superseded leaves no picture up.
  useEffect(() => {
    const shown = wakePictureRef.current;
    if (!shown) return;
    if (!workspace.tabs.tabs.some(tab => tab.id === shown.id)) { wakePictureRef.current = null; setWakePicture(null); releaseTabPicture(shown.picture); }
  }, [workspace.tabs]);
  // Until the active EPUB tab's reader has the keyboard (its picture, the page
  // before, or chrome just ended is on screen), keys the shell does not use wait for the book.
  useEffect(() => {
    if (!isTauriRuntime() || !activeIsEpub || active === null) return;
    const key = (event: KeyboardEvent) => {
      // Tab chrome over the reader: its keys are its own.
      if (swappedRef.current.kind === "chrome" && chromeUpRef.current) return;
      const next = queuedKeyFor(event);
      if (!next) return;
      // Escape is the error banner's while one is up.
      if (next.key === "Escape" && escapeDismisses()) return;
      // Ctrl+W closes the tab now, as its reader would once awake.
      if (closesTab(next)) {
        event.preventDefault();
        if (!isKeyRepeat(event)) optionsRef.current.workspace.closeTabId(active);
        return;
      }
      event.preventDefault();
      if (isKeyRepeat(event)) return;
      keepKey(active, next);
      // The keyboard moved while this one was on its way here.
      const reader = settledReader();
      if (reader) passKeys(reader.id, reader.nativeId);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active, activeIsEpub]);

  // The shown EPUB tab wakes if it has no reader (and none is being built under the current acquisition).
  const [retries, setRetries] = useState(0);
  const wokeFor = useRef<{ active: TabId | null; retries: number }>({ active: null, retries: 0 });
  useEffect(() => {
    const last = wokeFor.current;
    wokeFor.current = { active, retries };
    if (!isTauriRuntime() || !activeIsEpub || active === null || readers.current.has(active)) return;
    const building = waking.current.get(active);
    if (building !== undefined && (building === PREWOKEN || optionsRef.current.isCurrentGeneration(building))) {
      // Left and chosen again while it wakes: leaving it dropped its picture and its keys.
      if (covered.current !== active) cover(active);
      return;
    }
    const retry = last.active === active && last.retries !== retries;
    // Nothing was chosen while a file is picked and opened: it wakes once that is over (retryActive).
    if (last.active === active && (retry ? optionsRef.current.opensHidden() : optionsRef.current.picking())) return;
    void wake(active, retry);
  }, [active, activeIsEpub, readersVersion, retries]);
  // After the switch and the wake above: a reader passed keys on, or a tab key that may have changed nothing.
  useEffect(() => {
    if (!handovers) return;
    const keys = passedKeys.current.splice(0);
    // Into the tab switcher the key before them opened, if it did.
    if (activeIsEpub && active !== null && switcherQuery === null) {
      for (const key of keys) keepKey(active, key);
      const reader = settledReader();
      if (reader) passKeys(reader.id, reader.nativeId);
    } else {
      // That, a PDF tab or no tab: the shell's own page.
      void (async () => { for (const key of keys) await playKey(key); })();
    }
  }, [handovers]);
  /** Wakes the shown EPUB tab if its wake was ended (by the picker). By state: a tab opened just now counts. */
  const retryActive = useCallback(() => setRetries(count => count + 1), []);

  /**
   * An EPUB opened from the picker, created hosted and committed by App: it
   * becomes a new tab, or replaces the active one ("replace"). False when it
   * could not (MAX_TABS): App then retires it.
   */
  const adopt = useCallback((reader: HostedReader, document: { path: string | null; name: string }, mode: OpenMode): boolean => {
    const id = optionsRef.current.workspace.commitEpub(document, mode);
    if (id === null) { optionsRef.current.onError(TOO_MANY_TABS); return false; }
    readers.current.set(id, reader);
    sessionTabs.current.set(reader.nativeId, id);
    changed();
    optionsRef.current.onFirstPaint();
    resync();
    return true;
  }, []);

  const tabFor = (nativeId: string) => {
    for (const [id, reader] of readers.current) if (reader.nativeId === nativeId) return id;
    return null;
  };
  /**
   * A reader's session closed. A tab's own reader closing itself (Ctrl+W, after
   * its final save) closes the tab; its snapshot goes on the closed entry.
   * True when it was an EPUB tab's.
   */
  const sessionClosed = useCallback((nativeId: string): boolean => {
    const id = tabFor(nativeId);
    if (id === null) return false;
    const reader = readers.current.get(id)!;
    readers.current.delete(id);
    changed();
    reader.lifecycle.transition("dispose");
    optionsRef.current.workspace.closeTabId(id);
    void invoke<{ snapshot?: unknown }>("retire_epub_session", { sessionId: nativeId })
      .then(({ snapshot }) => {
        const parsed = parseReaderSnapshot(snapshot);
        if (parsed) optionsRef.current.workspace.keepSnapshot(id, parsed);
      }, () => undefined);
    resync();
    return true;
  }, []);
  /** Whether `nativeId` is the reader of an EPUB tab (its Ctrl+O replaces that tab), and not of one just closed. */
  const isTabReader = useCallback((nativeId: string) => tabFor(nativeId) !== null, []);

  /**
   * What a hosted reader forwarded (epub-tab-event). Only the active tab's
   * reader is heard, or the reader on screen (during a swap it still has the
   * keyboard: a second Ctrl+Tab is not lost), and for LAST_WORDS_MS the one
   * before it: its last keys arrive after the swap. A closed tab's reader is
   * heard for keys alone.
   */
  const tabEvent = useCallback((nativeId: string, event: ForwardedTabEvent) => {
    // A release is a release, whichever reader had the keyboard (it may have left the awake set since).
    if (event.kind === "alt_up") { setAltHeld(false); return; }
    const id = tabFor(nativeId);
    const { workspace } = optionsRef.current;
    const justLeft = left.current?.session === nativeId && performance.now() - left.current.at < LAST_WORDS_MS;
    const tabKey = event.kind === "relative" || event.kind === "number" || event.kind === "move" || event.kind === "new_tab" || event.kind === "reopen_closed_tab"
      || event.kind === "cancel" || event.kind === "ctrl_up";
    // The keys after a tab key are for the tab it chose, and the reader waits to hear if that is its own.
    if (event.kind === "key") {
      if (nativeId !== screenSessionRef.current && !justLeft) return;
      const { kind: _, ...key } = event;
      if (closesTab(key)) { if (workspace.tabs.activeId !== null) workspace.closeTabId(workspace.tabs.activeId); return; }
      if (passedKeys.current.length < MAX_QUEUED_KEYS) passedKeys.current.push(key);
      setHandovers(count => count + 1);
      return;
    }
    if (event.kind === "number" || event.kind === "ctrl_up" || event.kind === "reopen_closed_tab" || event.kind === "close") setHandovers(count => count + 1);
    if (id === null) {
      // Its tab was just closed (Ctrl+W), but until the swap it had the
      // keyboard: a tab key pressed then is for the tab that took its place,
      // also when its message arrives just after the swap.
      if (event.kind === "close") { if (workspace.tabs.activeId !== null) workspace.closeTabId(workspace.tabs.activeId); }
      else if (event.kind === "relative" || event.kind === "number" || event.kind === "move" || event.kind === "new_tab" || event.kind === "reopen_closed_tab") workspace.forwardedTabKey(event);
      else if (event.kind === "ctrl_up" || event.kind === "cancel") workspace.endSwitcher(event.kind === "cancel");
      return;
    }
    // Ctrl+W: the next tab shows now; the reader leaves the tabs, so it retires (saving its place) out of sight.
    // Until the swap the reader before has the keyboard, but the tab just chosen is the one to close.
    if (event.kind === "close") { workspace.closeTabId(workspace.tabs.activeId ?? id); return; }
    if (event.kind === "busy") { workspace.setBusy(id, event.busy); return; }
    // The book's title and tile: kept for its tab whether or not it is shown.
    if (event.kind === "title") {
      const title = Array.from(event.title.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim()).slice(0, 300).join("");
      workspace.setTitle(id, title || null);
      return;
    }
    if (event.kind === "cover") {
      const thumb = coverThumb(event, workspace.tileBackground(), currentChromeSize() / DEFAULT_CHROME_SIZE);
      if (thumb) workspace.setEpubThumb(id, thumb, true);
      else captureTile(id);
      return;
    }
    if (event.kind === "no_cover") { captureTile(id); return; }
    if (event.kind === "tint") { optionsRef.current.onHue(id, event.hue); return; }
    if (event.kind === "commands_seen") { markCommandsSeen(); return; }
    if (event.kind === "location") {
      const { own_footer: ownFooter, input } = event;
      setLocations(locations => {
        const last = locations.get(id);
        // A woken reader has not worked out the percent yet: the last one stands until then.
        const progress = event.progress ?? last?.progress ?? null;
        if (last && last.progress === progress && last.ownFooter === ownFooter && last.input === input) return locations;
        return new Map(locations).set(id, { progress, ownFooter, input });
      });
      return;
    }
    if (id !== workspace.tabs.activeId && nativeId !== screenSessionRef.current && !(justLeft && tabKey)) return;
    switch (event.kind) {
      case "relative": case "number": case "move": case "new_tab": case "reopen_closed_tab":
        workspace.forwardedTabKey(event); return;
      case "cancel": workspace.endSwitcher(true); return;
      case "ctrl_up": workspace.endSwitcher(false); return;
      case "switcher": workspace.endSwitcher(true); setSwitcherQuery("@"); return;
      case "alt_down": setAltHeld(true); return;
      // On the shell's footer, when that lies over the reader's, the list is the shell's own hover (TabFooter).
      case "footer_hover": setHoverAsked(event.inside); return;
      case "read": if (id === workspace.tabs.activeId) workspace.noteInteraction(); return;
      case "ready": return; // Rust's, for the swap.
    }
  }, []);

  // While the shell stands in, its own keys end what a reader asked for (the
  // switcher's Ctrl release and Escape are the workspace listener's), and so
  // does a real pointer move with the key released: Ctrl was released before
  // the shell had the keyboard. WebKit sends a synthetic mouse move, without
  // the held modifiers, when the shell is shown under a still pointer, so the
  // first move after the shell is shown, and any move to the same place, only
  // records where the pointer is (`pointerMoved`).
  useEffect(() => {
    if (!altHeld && !hoverAsked && !workspace.switcher) return;
    const move = (event: PointerEvent) => {
      const moved = pointerMoved(pointerAt.current, event);
      pointerAt.current = { x: event.screenX, y: event.screenY };
      if (!moved) return;
      if (!event.altKey) setAltHeld(false);
      if (!event.ctrlKey && optionsRef.current.workspace.switcher) optionsRef.current.workspace.endSwitcher(false);
    };
    const leave = () => setHoverAsked(false);
    const blur = () => { setAltHeld(false); setHoverAsked(false); };
    window.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointermove", move, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", blur);
    };
  }, [altHeld, hoverAsked, !!workspace.switcher]);
  // Also with no reader in the shell's page (the idle screen, a waking book's picture).
  useEffect(() => claimModifiers(window), []);
  // Alt alone, pressed or released in the shell itself (a reader forwards its
  // own). One state for both, kept across switches between PDFs, readers and
  // wake pictures: while it is held the shell keeps the keyboard (chromeUp),
  // so the release comes here whatever is on screen by then.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Alt") { if (!event.altKey) setAltHeld(false); }
      else if (event.type === "keyup") setAltHeld(false);
      else if (!event.ctrlKey && !event.metaKey) setAltHeld(true);
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
    };
  }, []);
  // The window lost focus: no release will come. The shell's own blur says so
  // only while it has the keyboard, not a reader; the window's event always does.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unlisten = listen("tauri://blur", () => { setAltHeld(false); setHoverAsked(false); });
    return () => { void unlisten.then(stop => stop()); };
  }, []);
  // Leaving an EPUB tab ends what its reader asked for; a held Alt goes on.
  useEffect(() => {
    if (activeIsEpub) return;
    setHoverAsked(false); setSwitcherQuery(null);
  }, [activeIsEpub]);

  const endHover = useCallback(() => setHoverAsked(false), []);

  // The shell is going away: every hosted reader retires (nothing can wait for a drain).
  useEffect(() => () => {
    for (const reader of readers.current.values()) {
      reader.lifecycle.transition("dispose");
      void invoke("retire_epub_session", { sessionId: reader.nativeId });
    }
    readers.current.clear();
    const early = prewoken.current;
    prewoken.current = null;
    if (early) {
      early.cancelled = true;
      void early.promise.then(reader => {
        if (!reader) return;
        reader.lifecycle.transition("dispose");
        void invoke("retire_epub_session", { sessionId: reader.nativeId });
      });
    }
    for (const picture of pictures.current.values()) releaseTabPicture(picture);
    pictures.current.clear();
    if (wakePictureRef.current) releaseTabPicture(wakePictureRef.current.picture);
    if (heldPictureRef.current) releaseTabPicture(heldPictureRef.current.picture);
  }, []);

  return {
    /** The active tab is an EPUB tab. */
    activeIsEpub,
    /** What the shell draws: its page ("shell") or only its chrome over the reader on screen ("epub"). */
    onScreen,
    /** The EPUB tab whose reader is on screen, or arriving there with its footer (also one closed since, until the next is). */
    screenTab: screenSession === null ? null : sessionTabs.current.get(arriving ?? screenSession) ?? null,
    /** Alt alone is held, whatever is on screen: the footer shows the tab list. */
    altHeld,
    /** The pointer is over the shown reader's footer: the same list. */
    hoverAsked,
    endHover,
    switcherQuery,
    setSwitcherQuery,
    adopt, sessionClosed, isTabReader, tabEvent, resync, retryActive,
    /** Where EPUB tab `id`'s book was last, if its reader said. */
    locationOf: (id: TabId) => locations.get(id) ?? null,
    /** The shell's footer over a reader is `height` CSS pixels tall (0: the reader's own shows). */
    setFooterHeight,
    /** "Commands :" in the shell's footer over a reader: its palette opens, as with `:`. */
    openReaderCommands,
    /** The picture shown as the shell's page while its EPUB tab wakes. */
    wakePicture,
    /** The picture that is the shell's page now: that one once it is drawn, until then the one before, if any. */
    screenPicture: wakePicture && drawnPicture === wakePicture.picture ? wakePicture : heldPicture,
    heldPicture,
    /** The wake picture is drawn on the shell's page. */
    pictureDrawn,
  };
}
