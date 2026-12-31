/**
 * Workspace W0-2: PDF tabs in the shell window, driven by the pure rules in
 * ./tabs. App.tsx keeps document acquisition (generations, the picker, EPUB
 * sessions); this hook decides which PdfReader instances exist and what each
 * one shows.
 *
 * A slot is one mounted PdfReader:
 * - "tab": shows an awake tab. It is mounted while the tab is awake; a tab
 *   that leaves the awake set saves its position and then unmounts (sleeps).
 *   The active tab wakes at once. Other awake tabs without a reader (the
 *   recently read tabs) wake hidden, one at a time, once switching
 *   has settled, so the next Ctrl+Tab finds a live reader.
 * - "idle": the empty reader shown when no tab is open. Closing the last tab
 *   turns its slot into the idle slot, so the app never quits or remounts.
 * - "candidate": a Ctrl+T open still loading. It stays hidden and becomes a
 *   tab only when its reader commits, so a failed open leaves the tabs alone.
 *
 * Tab state changes only when a reader commits or closes, never when an open
 * is requested: an invalid replacement keeps the current document and tab.
 *
 * EPUB tabs (EPUB tabs beside PDF tabs) share the tab order and rules but
 * have no slot: their reader is a webview hosted in the main window, which
 * App.tsx opens, wakes, retires and shows. This hook only keeps their tab
 * state (commitEpub, setEpubLive, closeTabId ...) and never wakes them.
 *
 * What is on screen (screenTab) is kept apart from the active tab: the
 * current document stays until the next one is ready (main_view.rs). A PDF
 * slot that was on screen is shown until the swap; one that went (closed or
 * replaced) is kept as a picture (screenPicture). screenReady says the
 * active tab's slot has painted, or shows a picture.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isKeyRepeat, resolveTabKey } from "../reader/interactions";
import type { PdfReaderOpenRequest } from "../pdf/engine";
import type { ReaderSnapshot } from "../reader/snapshot";
import {
  activateByNumber, activateRelative, activateTab, activeTab, closeTab, createTabs, moveTab, openTab, promoteRecent, reopenClosedTab,
  replaceTab, setTabBusy, setTabLive, setTabTitle, storeSnapshot, tabForPath, tabKind,
} from "./tabs";
import type { TabId, TabsState } from "./tabs";
import type { TabKeyCommand } from "../reader/interactions";
import { tabFullTitle } from "./tabTitles";
import { beginSwitch, markPainted, markShown } from "./switchTiming";
import { drawTabPicture, drawTabThumb, drawTitleCard, encodeTabPicture, pictureFits, releaseTabPicture } from "./tabPicture";
import type { TitleCardStyle } from "./tabPicture";
import type { TabThumb } from "./tabPicture";
import { currentChromeSize, DEFAULT_CHROME_SIZE } from "../settings/globalSettings";
import type { TabPicture } from "./tabPicture";
import { endLivePreviews } from "../reader/livePreview";

/** After the cover goes, a little margin before its picture is freed. */
export const PICTURE_RELEASE_MARGIN_MS = 80;
/**
 * A cover (a waking tab's picture, or the outgoing page over a newly opened
 * PDF) goes if its slot reports no first paint this long after it appeared,
 * so it never hides a document for good (as IDLE_PAINT_CAP_MS for the idle art).
 */
export const COVER_PAINT_CAP_MS = 3000;

type PdfSource = PdfReaderOpenRequest["source"];
export type OpenMode = "replace" | "new";

export type ReaderSlot = {
  key: number;
  role: "tab" | "idle" | "candidate";
  tabId: TabId | null;
  request: PdfReaderOpenRequest | null;
  /** A document has committed in this slot. */
  committed: boolean;
  /** The acquisition generation of this slot's last wake, if it was woken. */
  wakeGeneration: number | null;
  /** Saving its position before it unmounts (the tab went to sleep). */
  sleeping: boolean;
  /** The reader has painted the first page of its current document. */
  painted: boolean;
  /** A woken tab's last view, or the page that was on screen before (`outgoing`), shown until `painted`. */
  picture: TabPicture | null;
  /** `picture` is of the page before, not of this tab: this tab has not appeared yet. */
  outgoing?: boolean;
};

export type SlotCallbacks = {
  registerFlush: (flush: () => Promise<void>) => () => void;
  documentChange: (name: string | null, source?: PdfSource) => void;
  snapshot: (snapshot: ReaderSnapshot, document: { name: string; path: string | null }, source: PdfSource) => void;
  busyChange: (busy: boolean) => void;
  consumed: (request: PdfReaderOpenRequest) => void;
  /** The reader's first page of its current document has rendered. */
  firstPaint: () => void;
  /** The reader's open of its request failed (it shows the error). */
  openFailed: (message: string) => void;
  /** The reader's empty footer title element, which the shell's tab footer covers (null while a footer input is open). */
  titleSlot: (element: HTMLElement | null) => void;
  /** The reader's document has this hue, or none (firstPageHue.ts). */
  hue: (hue: number | null) => void;
};

/**
 * The Ctrl+Tab switcher while Ctrl is held: every tab in tab order (as the
 * footer list and Ctrl+1..9), the selected place, and whether the previews
 * and the footer list show yet.
 */
export type TabSwitcher = { order: readonly TabId[]; index: number; visible: boolean };

/**
 * `screenTab`: the PDF tab the shell has on screen (null: the idle reader).
 * It follows the active tab, except while an EPUB tab is active: the shell
 * keeps drawing what it had until the EPUB's reader is swapped in over it
 * (main_view.rs), so going to an EPUB never shows an empty page.
 */
type Model = { tabs: TabsState; slots: readonly ReaderSlot[]; nextKey: number; screenTab: TabId | null };
/** "replace-epub": a PDF opened with Ctrl+O from EPUB tab `tabId` replaces that tab once it commits. */
type Intent = { mode: OpenMode | "wake"; slotKey: number } | { mode: "replace-epub"; slotKey: number; tabId: TabId };

/** A sleeping tab gives up waiting for its last position save after this long. */
const SLEEP_FLUSH_LIMIT_MS = 2000;
/** Quiet time after a switch, open or commit before a background tab wakes. */
const PREWAKE_DELAY_MS = 300;
/** The Ctrl+Tab previews show this long after the first press; a quicker release just flips. */
export const SWITCHER_DELAY_MS = 150;
/** A tab counts as read (front of the recent order, for the awake set) after being shown this long, or on interaction. */
export const RECENT_DWELL_MS = 750;

export type WorkspaceTabsOptions = {
  /** Starts a new acquisition (App's beginOpenRequest) and returns its generation. */
  acquire: () => number;
  /** The current acquisition generation, without starting a new one. */
  currentGeneration: () => number;
  isCurrentGeneration: (generation: number) => boolean;
  /** The native acquisition generation for `generation`, once Rust has issued it. */
  nativeGeneration: () => Promise<number | undefined>;
  /** Reads a canonical PDF path again (waking a sleeping tab). */
  readPdf: (path: string) => Promise<Uint8Array>;
  onError: (message: string) => void;
  /** A PDF opening hidden ended without a tab: the tab still shown may have to wake. */
  onCandidateFailed: () => void;
  /** Every commit (name) and close (null) of a PDF reader. */
  onDocumentChange: (name: string | null) => void;
  /** A reader took ownership of its request's prepared task. */
  onConsumed: (request: PdfReaderOpenRequest) => void;
  /** Ctrl+T: pick a document for a new tab. */
  onNewTab: () => void;
  /** False while something else owns the window's keys (an EPUB shown in it). */
  tabKeysEnabled: () => boolean;
  /** The shown reader painted the first page of a document. */
  onShownFirstPaint: () => void;
  /** Tab `id`'s book has this hue, or none. */
  onHue: (id: TabId, hue: number | null) => void;
  /** The slot element and its reader viewport, for the tab picture. */
  slotElements: (key: number) => { slot: HTMLElement; viewport: HTMLElement } | null;
  /** The appearance key (recolorAppearanceKey) a reader woken now would show, or null if unknown. */
  currentAppearance: () => string | null;
  /** Whether the shell has its own page on screen (not only chrome over an EPUB tab's reader). */
  shellPageShown: () => boolean;
  /** The colours and font of an EPUB tab's title card (the tab picture it has instead of a page). */
  titleCardStyle: () => TitleCardStyle | null;
};

/** The slot shown in the window: the active tab's, or the idle reader with no tabs. */
function shownSlotKey({ tabs, slots }: Model): number | null {
  const id = tabs.activeId;
  if (id === null) return slots.find(slot => slot.role === "idle")?.key ?? null;
  return slots.find(slot => slot.role === "tab" && slot.tabId === id)?.key ?? null;
}

/** The slot the shell has on screen (see `screenTab`), if it is still mounted. */
function screenSlotKey({ screenTab, slots }: Model): number | null {
  if (screenTab === null) return slots.find(slot => slot.role === "idle")?.key ?? null;
  return slots.find(slot => slot.role === "tab" && slot.tabId === screenTab)?.key ?? null;
}

/** `screenTab` for `tabs`: the active tab, unless it is an EPUB tab (then `held`, what was on screen). */
const screenTabFor = (tabs: TabsState, held: TabId | null): TabId | null =>
  tabs.activeId !== null && tabKind(tabs, tabs.activeId) === "epub" ? held : tabs.activeId;

const idleSlot = (key: number): ReaderSlot =>
  ({ key, role: "idle", tabId: null, request: null, committed: false, wakeGeneration: null, sleeping: false, painted: false, picture: null });

export function useWorkspaceTabs(options: WorkspaceTabsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const modelRef = useRef<Model>({ tabs: createTabs(), slots: [idleSlot(0)], nextKey: 1, screenTab: null });
  const [model, setModel] = useState(modelRef.current);
  const intents = useRef(new WeakMap<PdfSource, Intent>());
  // Routes snapshots, including late ones from replaced or closed documents.
  const sourceTabs = useRef(new WeakMap<PdfSource, TabId>());
  // Pathless documents (browser and tests only) cannot be read again by path.
  const pathlessBytes = useRef(new Map<TabId, Uint8Array>());
  const pendingPathless = useRef(new WeakMap<PdfSource, Uint8Array>());
  const flushes = useRef(new Map<number, () => Promise<void>>());
  const callbackCache = useRef(new Map<number, SlotCallbacks>());
  // Tabs whose background wake failed: they wake again only when activated.
  const prewakeFailed = useRef(new Set<TabId>());
  const prewakeTimer = useRef<{ timeout?: number; idle?: number }>({});
  // Each tab's last view, taken when it stops being shown; memory only.
  const pictures = useRef(new Map<TabId, TabPicture>());
  // Per slot: frees a woken tab's picture once its cover has gone.
  const releaseTimers = useRef(new Map<number, number>());
  // Per slot: removes a cover still up COVER_PAINT_CAP_MS after it appeared.
  const coverTimers = useRef(new Map<number, number>());
  // Each tab's page picture for the Ctrl+Tab tiles and the palette preview (a PNG data URL), memory only.
  const thumbs = useRef(new Map<TabId, TabThumb>());
  // Each EPUB tab's title card, with what it was drawn for.
  const titleCards = useRef(new Map<TabId, { key: string; thumb: TabThumb }>());
  // Each EPUB tab's tile: its cover, else a picture of its page (sent through setEpubThumb).
  const epubThumbs = useRef(new Map<TabId, { thumb: TabThumb; cover: boolean }>());
  // Bumped when an EPUB tile arrives, so open previews show it at once.
  const [, setThumbsVersion] = useState(0);
  /** The previously active tab (flag "-" in the palette's tab switcher). */
  const previousId = useRef<TabId | null>(null);
  /** The page on screen as a tab with no slot was picked: its wake shows it until the tab has painted (coverWaking). */
  const wakeCover = useRef<TabPicture | null>(null);
  // Promotes the shown tab in the recent order (tabs.ts promoteRecent) once
  // it was shown for RECENT_DWELL_MS; interaction promotes it at once.
  const dwellTimer = useRef<number | undefined>(undefined);
  const [switcher, setSwitcherState] = useState<TabSwitcher | null>(null);
  const switcherRef = useRef<TabSwitcher | null>(null);
  const switcherTimer = useRef<number | undefined>(undefined);
  const [titleSlots, setTitleSlots] = useState<ReadonlyMap<number, HTMLElement>>(new Map());
  // The page the shell had on screen when its slot went (closed or replaced)
  // while an EPUB tab became active: shown in its place until the EPUB's
  // reader is swapped in (screenSwapped), like the opening cover over a new PDF.
  const [screenPicture, setScreenPictureState] = useState<TabPicture | null>(null);
  const screenPictureRef = useRef<TabPicture | null>(null);
  const setScreenPicture = (picture: TabPicture | null) => {
    const previous = screenPictureRef.current;
    if (previous === picture) return;
    screenPictureRef.current = picture;
    setScreenPictureState(picture);
    if (previous) releaseTabPicture(previous);
  };

  const commit = (proposed: Model) => {
    const previous = modelRef.current;
    const next = { ...proposed, screenTab: screenTabFor(proposed.tabs, previous.screenTab) };
    // The slot on screen goes while an EPUB tab takes over: draw it now,
    // before React renders the commit, while its canvases are still in the page.
    const leaving = screenSlotKey(previous);
    const active = next.tabs.activeId;
    if (active !== null && tabKind(next.tabs, active) === "epub") {
      if (leaving !== null && screenSlotKey(next) === null && optionsRef.current.shellPageShown()) {
        const elements = optionsRef.current.slotElements(leaving);
        const picture = elements ? drawTabPicture(elements.slot, elements.viewport) : null;
        if (picture) {
          picture.status = elements?.slot.querySelector(".status-document")?.textContent ?? "";
          setScreenPicture(picture);
        }
      }
    } else setScreenPicture(null);
    modelRef.current = next;
    setModel(next);
    coversChanged(previous, next);
  };
  /**
   * A cover picture that left every slot is freed here unless it is a tab's
   * stored wake picture (`pictures`): the outgoing page shown over a newly
   * opened PDF belongs to no tab, whichever way its slot loses it (painted,
   * closed, slept, discarded, replaced by a newer cover). A cover that
   * appears starts its COVER_PAINT_CAP_MS cap.
   */
  const coversChanged = (previous: Model, next: Model) => {
    const shown = new Set(next.slots.map(slot => slot.picture));
    const stored = new Set(pictures.current.values());
    for (const slot of previous.slots) {
      if (slot.picture && !shown.has(slot.picture) && !stored.has(slot.picture)) releaseTabPicture(slot.picture);
    }
    for (const [key, timer] of coverTimers.current) {
      const slot = next.slots.find(other => other.key === key);
      if (!slot?.picture || slot.painted) { window.clearTimeout(timer); coverTimers.current.delete(key); }
    }
    for (const slot of next.slots) {
      if (!slot.picture || slot.painted) continue;
      // The page before stays for as long as the next one takes to open; the cap runs once it has.
      if (slot.outgoing && !slot.committed) continue;
      const before = previous.slots.find(other => other.key === slot.key);
      if (before?.picture === slot.picture && !before.painted && coverTimers.current.has(slot.key)) continue;
      window.clearTimeout(coverTimers.current.get(slot.key));
      const { key, picture } = slot;
      coverTimers.current.set(key, window.setTimeout(() => {
        coverTimers.current.delete(key);
        const current = modelRef.current;
        const covered = current.slots.find(other => other.key === key);
        if (covered?.picture === picture && !covered.painted) commit({ ...current, slots: withSlot(current.slots, key, { picture: null }) });
      }, COVER_PAINT_CAP_MS));
    }
  };
  const withSlot = (slots: readonly ReaderSlot[], key: number, change: Partial<ReaderSlot>) =>
    slots.map(slot => slot.key === key ? { ...slot, ...change } : slot);

  /**
   * Applies new tab state: closed tabs lose their slot (the last one becomes
   * idle), tabs that left the awake set start sleeping, and the active tab
   * gets a reader if it has none.
   */
  const apply = (tabs: TabsState, base: Model = modelRef.current) => {
    if (tabs === base.tabs && base === modelRef.current) { ensureActiveReader(); return; }
    let { nextKey } = base;
    const open = new Set(tabs.tabs.map(tab => tab.id));
    let slots: ReaderSlot[] = [];
    const startSleeping: number[] = [];
    for (const slot of base.slots) {
      if (slot.role !== "tab") { slots.push(slot); continue; }
      if (slot.tabId === null || !open.has(slot.tabId)) continue;
      const asleep = !tabs.awake.includes(slot.tabId);
      if (asleep && !slot.sleeping) startSleeping.push(slot.key);
      slots.push(asleep === slot.sleeping ? slot : { ...slot, sleeping: asleep });
    }
    if (!tabs.tabs.length && !slots.some(slot => slot.role === "idle")) {
      // Keep the most recently closed tab's reader as the idle screen when possible.
      const closing = base.slots.find(slot => slot.role === "tab" && slot.tabId === base.tabs.activeId);
      slots.push(idleSlot(closing ? closing.key : nextKey++));
    }
    // With tabs open the idle reader is not needed, unless it is opening a
    // document, or is still on screen: the first tab is an EPUB tab whose
    // reader has not been swapped in yet (the idle reader stays until then).
    const idleOnScreen = base.screenTab === null && tabs.activeId !== null && tabKind(tabs, tabs.activeId) === "epub"
      && optionsRef.current.shellPageShown();
    if (tabs.tabs.length) slots = slots.filter(slot => slot.role !== "idle" || slot.request !== null || idleOnScreen);
    for (const id of pathlessBytes.current.keys()) {
      if (!open.has(id) && !tabs.closed.some(entry => entry.id === id)) pathlessBytes.current.delete(id);
    }
    for (const id of prewakeFailed.current) if (!open.has(id)) prewakeFailed.current.delete(id);
    dropPictures(tabs);
    slots = coverWaking(tabs, base, slots);
    const leaving = base.tabs.activeId;
    if (leaving !== null && leaving !== tabs.activeId) { captureThumb(leaving); previousId.current = leaving; }
    if (tabs.activeId !== base.tabs.activeId) scheduleDwell(tabs.activeId);
    commit({ tabs, slots, nextKey, screenTab: base.screenTab });
    for (const key of startSleeping) void sleep(key);
    ensureActiveReader();
    // Not taken by a wake: the tab already had a reader.
    if (wakeCover.current) releaseTabPicture(wakeCover.current);
    wakeCover.current = null;
    schedulePrewake();
  };

  /**
   * The PDF tab now shown has nothing to show yet (asleep with no picture that
   * fits, or still waking): the page on screen stays, as a cover over its slot,
   * until it has painted. Drawn here, while that page is still in the document;
   * for a tab with no slot yet, `wake` takes it.
   */
  const coverWaking = (tabs: TabsState, base: Model, slots: ReaderSlot[]): ReaderSlot[] => {
    const id = tabs.activeId;
    if (id === null || id === base.tabs.activeId || tabKind(tabs, id) === "epub" || !optionsRef.current.shellPageShown()) return slots;
    const next = slots.find(slot => slot.role === "tab" && slot.tabId === id);
    const stored = pictures.current.get(id);
    if (next?.painted || next?.picture || (!next?.committed && stored && pictureFits(stored, optionsRef.current.currentAppearance()))) return slots;
    const shown = base.slots.find(slot => slot.key === shownSlotKey(base));
    const elements = shown?.committed && shown.painted ? optionsRef.current.slotElements(shown.key) : null;
    const picture = elements && drawTabPicture(elements.slot, elements.viewport);
    if (!picture) return slots;
    if (next) return slots.map(slot => slot === next ? { ...slot, picture, outgoing: true } : slot);
    wakeCover.current = picture;
    return slots;
  };

  /**
   * Takes the picture of the tab in slot `key` as it goes to sleep: only a
   * sleeping tab shows one, and a hidden live tab still holds its visible
   * pages, so the picture is the view it was left at, taken off the key path.
   */
  const takePicture = (key: number) => {
    const slot = modelRef.current.slots.find(other => other.key === key);
    const id = slot?.tabId;
    if (!slot?.committed || !slot.painted || id == null) return;
    const elements = optionsRef.current.slotElements(slot.key);
    const thumb = elements && drawTabThumb(elements.slot, elements.viewport, currentChromeSize() / DEFAULT_CHROME_SIZE);
    if (thumb) thumbs.current.set(id, thumb);
    const picture = elements && drawTabPicture(elements.slot, elements.viewport);
    if (!picture) return;
    const previous = pictures.current.get(id);
    pictures.current.set(id, picture);
    // Taken only after this tab painted, so no cover still shows the previous one.
    if (previous) releaseTabPicture(previous);
    schedulePrewake();
  };
  /** Draws tab `id`'s switcher thumbnail from its mounted reader, if it has painted pages. */
  const captureThumb = (id: TabId) => {
    const slot = modelRef.current.slots.find(other => other.role === "tab" && other.tabId === id);
    if (!slot?.committed || !slot.painted) return;
    const elements = optionsRef.current.slotElements(slot.key);
    const thumb = elements && drawTabThumb(elements.slot, elements.viewport, currentChromeSize() / DEFAULT_CHROME_SIZE);
    if (thumb) thumbs.current.set(id, thumb);
  };
  /** Tab `id` was read: it moves to the front of the recent order, which may change the awake set. */
  const promote = (id: TabId | null) => {
    window.clearTimeout(dwellTimer.current);
    dwellTimer.current = undefined;
    if (id !== null) apply(promoteRecent(modelRef.current.tabs, id));
  };
  const scheduleDwell = (id: TabId | null) => {
    window.clearTimeout(dwellTimer.current);
    dwellTimer.current = id === null ? undefined : window.setTimeout(() => promote(id), RECENT_DWELL_MS);
  };
  /**
   * Frees a woken tab's picture PICTURE_RELEASE_MARGIN_MS after first paint,
   * once its cover (TabPictureCover) has gone, never in the frame the cover is
   * removed, so the shown image never loses its URL. Skipped if the slot
   * slept, closed or changed tab or picture first.
   */
  const scheduleReleasePicture = (key: number, picture: TabPicture) => {
    window.clearTimeout(releaseTimers.current.get(key));
    releaseTimers.current.set(key, window.setTimeout(() => {
      releaseTimers.current.delete(key);
      const current = modelRef.current;
      const slot = current.slots.find(other => other.key === key);
      if (!slot || slot.sleeping || !slot.painted || slot.picture !== picture || slot.tabId === null) return;
      commit({ ...current, slots: withSlot(current.slots, key, { picture: null }) });
      if (pictures.current.get(slot.tabId) === picture) pictures.current.delete(slot.tabId);
      releaseTabPicture(picture);
    }, PICTURE_RELEASE_MARGIN_MS));
  };
  /** Drops the pictures of closed tabs. */
  const dropPictures = (tabs: TabsState) => {
    for (const id of thumbs.current.keys()) if (!tabs.tabs.some(tab => tab.id === id)) thumbs.current.delete(id);
    for (const id of titleCards.current.keys()) if (!tabs.tabs.some(tab => tab.id === id)) titleCards.current.delete(id);
    for (const id of epubThumbs.current.keys()) if (!tabs.tabs.some(tab => tab.id === id)) epubThumbs.current.delete(id);
    for (const [id, picture] of pictures.current) {
      if (tabs.tabs.some(tab => tab.id === id)) continue;
      pictures.current.delete(id);
      releaseTabPicture(picture);
    }
  };

  const sleep = async (key: number) => {
    const flush = flushes.current.get(key);
    await Promise.race([
      flush ? flush().catch(() => undefined) : new Promise(resolve => setTimeout(resolve, 0)),
      new Promise(resolve => setTimeout(resolve, SLEEP_FLUSH_LIMIT_MS)),
    ]);
    const current = modelRef.current;
    if (!current.slots.some(slot => slot.key === key && slot.sleeping)) return;
    takePicture(key);
    commit({ ...current, slots: current.slots.filter(slot => slot.key !== key) });
  };

  /** Wakes the active tab when it has no reader, or when its wake was superseded. */
  const ensureActiveReader = () => {
    const { tabs, slots } = modelRef.current;
    const id = tabs.activeId;
    if (id === null || tabKind(tabs, id) === "epub") return; // App wakes EPUB tabs.
    const slot = slots.find(other => other.role === "tab" && other.tabId === id);
    if (slot?.committed) return;
    if (slot && slot.wakeGeneration === null) return; // A new tab or replacement still opening.
    if (slot?.wakeGeneration != null && optionsRef.current.isCurrentGeneration(slot.wakeGeneration)) return;
    prewakeFailed.current.delete(id);
    void wake(id, false);
  };

  /**
   * Wakes one hidden awake tab once switching has settled: nothing opening or
   * waking, the active tab committed. Runs again after each commit, so the
   * awake tabs wake one at a time.
   */
  const schedulePrewake = () => {
    const timer = prewakeTimer.current;
    window.clearTimeout(timer.timeout);
    if (timer.idle !== undefined) window.cancelIdleCallback?.(timer.idle);
    timer.idle = undefined;
    timer.timeout = window.setTimeout(() => {
      timer.timeout = undefined;
      if (typeof window.requestIdleCallback === "function") {
        timer.idle = window.requestIdleCallback(() => { timer.idle = undefined; prewake(); }, { timeout: 500 });
      } else prewake();
    }, PREWAKE_DELAY_MS);
  };
  const prewake = () => {
    const { tabs, slots } = modelRef.current;
    const { isCurrentGeneration, tabKeysEnabled } = optionsRef.current;
    // An EPUB owns or covers the window: leave the PDF tabs alone.
    if (!tabKeysEnabled()) return;
    // An open or wake of the current acquisition is still running.
    const loading = (slot: ReaderSlot) => slot.role === "candidate" ||
      (slot.request !== null && isCurrentGeneration(slot.request.generation)) ||
      (!slot.committed && slot.wakeGeneration !== null && isCurrentGeneration(slot.wakeGeneration));
    if (slots.some(loading)) return;
    const active = slots.find(slot => slot.role === "tab" && slot.tabId === tabs.activeId);
    if (!active?.committed) return;
    const id = tabs.awake.find(other => {
      if (prewakeFailed.current.has(other) || tabKind(tabs, other) === "epub") return false;
      const slot = slots.find(candidate => candidate.role === "tab" && candidate.tabId === other);
      return !slot || (!slot.committed && !slot.sleeping);
    });
    if (id !== undefined) { void wake(id, true); return; }
    // Nothing to wake: encode one drawn picture, then look again.
    const drawn = [...pictures.current.values()].find(picture => picture.canvas !== null);
    if (drawn) void encodeTabPicture(drawn).then(schedulePrewake);
  };
  useEffect(() => () => {
    for (const timer of releaseTimers.current.values()) window.clearTimeout(timer);
    for (const timer of coverTimers.current.values()) window.clearTimeout(timer);
    // Unmounting drops every picture: release them, so none outlives the workspace.
    for (const picture of pictures.current.values()) releaseTabPicture(picture);
    for (const slot of modelRef.current.slots) if (slot.picture) releaseTabPicture(slot.picture);
    pictures.current.clear();
    if (screenPictureRef.current) releaseTabPicture(screenPictureRef.current);
    screenPictureRef.current = null;
    window.clearTimeout(prewakeTimer.current.timeout);
    if (prewakeTimer.current.idle !== undefined) window.cancelIdleCallback?.(prewakeTimer.current.idle);
  }, []);

  /**
   * Reopens tab `id` in its slot. A foreground wake (the tab is shown) starts
   * an acquisition. A background wake takes none: it runs under the current
   * generation, so any new acquisition supersedes it, and a failure only
   * leaves the tab to wake when it is activated.
   */
  const wake = async (id: TabId, background: boolean) => {
    const generation = background ? optionsRef.current.currentGeneration() : optionsRef.current.acquire();
    let current = modelRef.current;
    const tab = current.tabs.tabs.find(other => other.id === id);
    if (!tab) return;
    let slot = current.slots.find(other => other.role === "tab" && other.tabId === id);
    const stored = pictures.current.get(id);
    const picture = stored && pictureFits(stored, optionsRef.current.currentAppearance()) ? stored : null;
    // A picture that no longer lines up with the window or colours is never shown again: free it,
    // unless a cover still shows it.
    if (stored && !picture && !current.slots.some(other => other.picture === stored)) {
      pictures.current.delete(id);
      releaseTabPicture(stored);
    }
    const cover = background || picture ? null : wakeCover.current;
    if (cover) wakeCover.current = null;
    if (slot) {
      if (cover && slot.picture) releaseTabPicture(cover);
      commit({ ...current, slots: withSlot(current.slots, slot.key, { wakeGeneration: generation, request: null, picture: slot.picture ?? picture ?? cover,
        outgoing: slot.picture ? slot.outgoing : !!cover }) });
    } else {
      slot = { key: current.nextKey, role: "tab", tabId: id, request: null, committed: false, wakeGeneration: generation, sleeping: false, painted: false, picture: picture ?? cover, outgoing: !!cover };
      commit({ ...current, slots: [...current.slots, slot], nextKey: current.nextKey + 1 });
    }
    const key = slot.key;
    try {
      const nativeGeneration = await optionsRef.current.nativeGeneration();
      const stored = tab.path === null ? pathlessBytes.current.get(id) : null;
      const bytes = tab.path !== null ? await optionsRef.current.readPdf(tab.path) : stored?.slice();
      if (!bytes) throw new Error("the document is no longer available");
      if (!optionsRef.current.isCurrentGeneration(generation)) return;
      current = modelRef.current;
      const latest = current.tabs.tabs.find(other => other.id === id);
      if (!latest || !current.slots.some(other => other.key === key && other.tabId === id)) return;
      const source: PdfSource = { kind: "pdf", name: latest.name, path: latest.path, bytes, ...(latest.snapshot ? { snapshot: latest.snapshot } : {}) };
      intents.current.set(source, { mode: "wake", slotKey: key });
      commit({ ...current, slots: withSlot(current.slots, key, { request: { source, prepared: null, generation, nativeGeneration } }) });
    } catch (cause) {
      if (!optionsRef.current.isCurrentGeneration(generation)) return;
      if (background) {
        prewakeFailed.current.add(id);
        current = modelRef.current;
        const failed = current.slots.find(other => other.key === key);
        // Its slot goes unless the tab was shown meanwhile (then it reports below).
        if (failed && failed.tabId !== current.tabs.activeId) {
          commit({ ...current, slots: current.slots.filter(other => other.key !== key) });
          return;
        }
      }
      optionsRef.current.onError(`Could not reopen "${tabFullTitle(tab)}": ${cause instanceof Error ? cause.message : String(cause)}`);
      // The tab cannot wake: close it. Its snapshot stays reopenable.
      apply(closeTab(modelRef.current.tabs, id));
    }
  };

  /**
   * Opens a request with Ctrl+O ("replace": in the active tab, or the idle
   * reader) or Ctrl+T ("new": a hidden candidate reader). Call `showPath`
   * first: a path already open in a tab switches to that tab instead.
   */
  const open = useCallback((request: PdfReaderOpenRequest, mode: OpenMode): void => {
    const { source } = request;
    const current = modelRef.current;
    const active = current.tabs.activeId;
    // Ctrl+O in an EPUB tab: the PDF opens hidden and replaces that tab once it parses.
    const replacingEpub = mode === "replace" && active !== null && tabKind(current.tabs, active) === "epub" ? active : null;
    const target = replacingEpub !== null ? undefined : mode === "replace" && active !== null
      ? current.slots.find(slot => slot.role === "tab" && slot.tabId === active)
      : !current.tabs.tabs.length ? current.slots.find(slot => slot.role === "idle") : undefined;
    let next: Model;
    let key: number;
    if (target) {
      key = target.key;
      next = { ...current, slots: withSlot(current.slots, key, { request }) };
    } else {
      key = current.nextKey;
      const candidate: ReaderSlot = { key, role: "candidate", tabId: null, request, committed: false, wakeGeneration: null, sleeping: false, painted: false, picture: null };
      next = { ...current, slots: [...current.slots, candidate], nextKey: key + 1 };
    }
    intents.current.set(source, replacingEpub !== null ? { mode: "replace-epub", slotKey: key, tabId: replacingEpub } : { mode, slotKey: key });
    keepPathless(source);
    commit(next);
  }, []);

  /**
   * Keeps a copy of a pathless document's bytes so its tab can wake again.
   * Call it before PDF.js parses the bytes: parsing transfers (detaches) them.
   */
  const keepPathless = useCallback((source: PdfSource) => {
    if (source.path !== null || pendingPathless.current.has(source) || !source.bytes.byteLength) return;
    pendingPathless.current.set(source, source.bytes.slice());
  }, []);

  /** Switches to the tab already showing `path`; false when no tab shows it. */
  const showPath = useCallback((path: string | null): boolean => {
    const existing = tabForPath(modelRef.current.tabs, path);
    if (!existing) return false;
    apply(activateTab(modelRef.current.tabs, existing.id));
    return true;
  }, []);
  const hasTabs = useCallback(() => modelRef.current.tabs.tabs.length > 0, []);
  /** The active tab's kind, or null with no tab open. */
  const activeKind = useCallback(() => {
    const { tabs } = modelRef.current;
    return tabs.activeId === null ? null : tabKind(tabs, tabs.activeId);
  }, []);

  /** Whether a PDF is opening hidden, in no tab yet. */
  const opensHidden = useCallback(() => modelRef.current.slots.some(slot => slot.role === "candidate"), []);

  /** A newer acquisition abandons every unfinished Ctrl+T candidate. */
  const discardCandidates = useCallback(() => {
    const current = modelRef.current;
    if (!current.slots.some(slot => slot.role === "candidate")) return;
    commit({ ...current, slots: current.slots.filter(slot => slot.role !== "candidate") });
  }, []);

  const documentChange = (key: number, name: string | null, source?: PdfSource) => {
    const current = modelRef.current;
    const slot = current.slots.find(other => other.key === key);
    if (!slot) return;
    if (name === null) {
      // The reader closed its document (Ctrl+W) after its final save.
      if (slot.tabId === null) return;
      apply(closeTab(current.tabs, slot.tabId));
      return;
    }
    if (!source) return;
    const intent = intents.current.get(source);
    intents.current.delete(source);
    let tabs = current.tabs;
    let tabId = slot.tabId;
    if (intent?.mode === "wake" && tabId !== null) {
      // The tab already exists; only its reader came back.
    } else if (intent?.mode === "replace-epub" && tabs.tabs.some(tab => tab.id === intent.tabId)) {
      // The EPUB tab becomes this PDF (App retires its reader); its place in tab order stays.
      tabs = replaceTab(tabs, intent.tabId, { path: source.path, name: source.name });
      tabId = tabs === current.tabs ? null : tabs.activeId;
    } else if (slot.role === "tab" && tabId !== null) {
      tabs = replaceTab(tabs, tabId, { path: source.path, name: source.name });
      tabId = tabs.activeId;
    } else {
      tabs = openTab(tabs, { path: source.path, name: source.name });
      // Nothing opens at MAX_TABS: the new reader closes again.
      tabId = tabs === current.tabs ? null : tabs.activeId;
    }
    if (tabId === null) {
      optionsRef.current.onError("Too many tabs are open. Close one and try again.");
      commit({ ...current, slots: current.slots.filter(other => other.key !== key || other.role === "tab") });
      if (slot.role === "candidate") optionsRef.current.onCandidateFailed();
      return;
    }
    sourceTabs.current.set(source, tabId);
    const kept = pendingPathless.current.get(source);
    if (kept) pathlessBytes.current.set(tabId, kept);
    // The page shown until now stays on screen, as a cover over this slot,
    // until the new document paints: drawn now, while React has not yet
    // rendered the commit and the old canvases are still in the page. Ctrl+O
    // draws its own slot, Ctrl+T the previous tab's (every slot has the same
    // box). Nothing painted to draw (the idle screen, a cover still up): the
    // slot keeps the cover it has, if any. Never a tab's wake picture or thumbnail.
    let picture = slot.picture, covered = !!slot.outgoing;
    if (intent?.mode !== "wake") {
      const shown = current.slots.find(other => other.key === shownSlotKey(current));
      const elements = shown?.committed && shown.painted ? optionsRef.current.slotElements(shown.key) : null;
      const outgoing = elements ? drawTabPicture(elements.slot, elements.viewport) : null;
      if (outgoing) {
        // A replaced tab's wake picture still covering this slot belongs to the old document.
        if (slot.picture && slot.tabId !== null && pictures.current.get(slot.tabId) === slot.picture) pictures.current.delete(slot.tabId);
        picture = outgoing;
        covered = true;
      }
    }
    // A new document has not painted yet (Ctrl+O replaces a painted one).
    apply(tabs, { ...current, slots: withSlot(current.slots, key, { role: "tab", tabId, committed: true, request: null, painted: false, picture, outgoing: covered && picture !== null }) });
  };

  const callbacks = useCallback((key: number): SlotCallbacks => {
    const cached = callbackCache.current.get(key);
    if (cached) return cached;
    const created: SlotCallbacks = {
      registerFlush: flush => {
        flushes.current.set(key, flush);
        return () => { if (flushes.current.get(key) === flush) flushes.current.delete(key); };
      },
      documentChange: (name, source) => {
        documentChange(key, name, source);
        optionsRef.current.onDocumentChange(name);
      },
      snapshot: (snapshot, _document, source) => {
        const id = sourceTabs.current.get(source);
        if (id !== undefined) commit({ ...modelRef.current, tabs: storeSnapshot(modelRef.current.tabs, id, snapshot) });
      },
      // The request stays on its slot until it commits: it marks an open in
      // progress, and the reader does not reopen the same request object.
      consumed: request => optionsRef.current.onConsumed(request),
      firstPaint: () => {
        const current = modelRef.current;
        const slot = current.slots.find(other => other.key === key);
        if (!slot) return;
        markPainted(slot.tabId);
        if (!slot.painted) commit({ ...current, slots: withSlot(current.slots, key, { painted: true }) });
        if (slot.picture) scheduleReleasePicture(key, slot.picture);
        if (shownSlotKey(current) === key) optionsRef.current.onShownFirstPaint();
        schedulePrewake();
      },
      openFailed: message => {
        const current = modelRef.current;
        const slot = current.slots.find(other => other.key === key);
        if (!slot) return;
        // A hidden reader goes, and the window shows its error.
        if (slot.role === "candidate") {
          commit({ ...current, slots: current.slots.filter(other => other.key !== key) });
          optionsRef.current.onError(message);
          optionsRef.current.onCandidateFailed();
          return;
        }
        // A failed replacement keeps the committed document, and the idle reader stays
        // idle; neither is opening any more.
        if (slot.committed || slot.role !== "tab" || slot.tabId === null) commit({ ...current, slots: withSlot(current.slots, key, { request: null }) });
        if (slot.committed || slot.role !== "tab" || slot.tabId === null) return;
        if (slot.tabId !== current.tabs.activeId) {
          // A background wake: its slot goes; the tab wakes again when activated.
          prewakeFailed.current.add(slot.tabId);
          commit({ ...current, slots: current.slots.filter(other => other.key !== key) });
          schedulePrewake();
          return;
        }
        // The shown tab keeps its slot and error, without the picture (it
        // would look like a frozen page) and no longer counts as opening.
        commit({ ...current, slots: withSlot(current.slots, key, { picture: null, request: null, wakeGeneration: null }) });
      },
      titleSlot: element => setTitleSlots(current => {
        if ((current.get(key) ?? null) === element) return current;
        const next = new Map(current);
        if (element) next.set(key, element); else next.delete(key);
        return next;
      }),
      hue: hue => {
        const slot = modelRef.current.slots.find(other => other.key === key);
        if (slot?.tabId != null) optionsRef.current.onHue(slot.tabId, hue);
      },
      busyChange: busy => {
        const slot = modelRef.current.slots.find(other => other.key === key);
        if (slot?.tabId != null) apply(setTabBusy(modelRef.current.tabs, slot.tabId, busy));
      },
    };
    callbackCache.current.set(key, created);
    return created;
  }, []);

  /** A tab key switch: applies `tabs` and starts its dev timing. */
  const switchTo = (tabs: TabsState) => {
    endLivePreviews();
    const current = modelRef.current;
    const id = tabs.activeId;
    if (id !== null && id !== current.tabs.activeId) {
      const slot = current.slots.find(other => other.role === "tab" && other.tabId === id);
      beginSwitch(id, slot?.committed ? "awake" : "wake", pictures.current.has(id));
    }
    apply(tabs);
  };
  const activateNumber = useCallback((digit: number) => switchTo(activateByNumber(modelRef.current.tabs, digit)), []);
  /** The palette's tab switcher picked tab `id`. */
  const activateId = useCallback((id: TabId) => switchTo(activateTab(modelRef.current.tabs, id)), []);
  /**
   * The tabs as the palette's tab switcher shows them, with fresh thumbnails
   * of the live tabs (the shown one at its current page).
   */
  const switcherTabs = useCallback(() => {
    for (const slot of modelRef.current.slots) if (slot.role === "tab" && slot.tabId !== null) captureThumb(slot.tabId);
    const { tabs, activeId, awake, recent } = modelRef.current.tabs;
    const open = new Set(tabs.map(tab => tab.id));
    const previous = previousId.current !== null && open.has(previousId.current) && previousId.current !== activeId ? previousId.current : null;
    return {
      tabs: tabs.map(tab => ({ id: tab.id, name: tab.name, title: tab.title ?? null, awake: awake.includes(tab.id),
        page: tab.snapshot?.position.kind === "pdf" ? tab.snapshot.position.page : null })),
      activeId,
      previousId: previous,
      // The previous tab first (it may not count as read yet), then the read order.
      recent: [...(previous === null ? [] : [previous]), ...recent.filter(id => id !== previous)],
    };
  }, []);
  /**
   * Tab `id`'s picture: a PDF tab's last view, or an EPUB tab's title card
   * (the shell cannot read a reader webview's pixels), drawn once per title,
   * colours and chrome size.
   */
  const thumb = useCallback((id: TabId) => {
    const tab = modelRef.current.tabs.tabs.find(other => other.id === id);
    if (tab?.kind !== "epub") return thumbs.current.get(id) ?? null;
    // Its cover or page; a title card only until one of them has arrived.
    const tile = epubThumbs.current.get(id);
    if (tile) return tile.thumb;
    const style = optionsRef.current.titleCardStyle();
    if (!style) return null;
    const key = `${tabFullTitle(tab)}|${style.background}|${style.color}|${style.font}|${currentChromeSize()}|${window.devicePixelRatio}`;
    const cached = titleCards.current.get(id);
    if (cached?.key === key) return cached.thumb;
    const card = drawTitleCard(tabFullTitle(tab), style, currentChromeSize() / DEFAULT_CHROME_SIZE);
    if (card) titleCards.current.set(id, { key, thumb: card });
    return card;
  }, []);
  const activateNext = useCallback((direction: 1 | -1) => switchTo(activateRelative(modelRef.current.tabs, direction)), []);

  const setSwitcher = (next: TabSwitcher | null) => {
    switcherRef.current = next;
    setSwitcherState(next);
  };
  /**
   * Ctrl+Tab (+1) or Ctrl+Shift+Tab (-1). The first press opens the switcher
   * on the next (or previous) tab in tab order, wrapping, with the previews
   * after SWITCHER_DELAY_MS; further presses move the selection one step and
   * show them at once.
   */
  const stepSwitcher = (direction: 1 | -1) => {
    const current = switcherRef.current;
    window.clearTimeout(switcherTimer.current);
    if (current) {
      const length = current.order.length;
      setSwitcher({ ...current, index: (current.index + direction + length) % length, visible: true });
      return;
    }
    const { tabs, activeId } = modelRef.current.tabs;
    const order = tabs.map(tab => tab.id);
    if (order.length < 2) return;
    // Fresh thumbnails of every live tab, the shown one at its current page, in its saved colours.
    endLivePreviews();
    for (const slot of modelRef.current.slots) if (slot.role === "tab" && slot.tabId !== null) captureThumb(slot.tabId);
    const active = Math.max(0, order.indexOf(activeId ?? -1));
    setSwitcher({ order, index: (active + direction + order.length) % order.length, visible: false });
    switcherTimer.current = window.setTimeout(() => {
      const open = switcherRef.current;
      if (open && !open.visible) setSwitcher({ ...open, visible: true });
    }, SWITCHER_DELAY_MS);
  };
  /** Releasing Ctrl opens the selected tab; `cancel` (Escape, focus loss) keeps the current one. */
  const closeSwitcher = (cancel: boolean) => {
    const current = switcherRef.current;
    if (!current) return;
    window.clearTimeout(switcherTimer.current);
    setSwitcher(null);
    const id = current.order[current.index];
    if (cancel || id === undefined || id === modelRef.current.tabs.activeId) return;
    // Like any switch, the chosen tab counts as read after the dwell.
    switchTo(activateTab(modelRef.current.tabs, id));
  };
  /** Scrolling, clicking or typing in the shown tab: it joins the front of the recent order now. */
  const noteInteraction = useCallback(() => {
    if (dwellTimer.current !== undefined) promote(modelRef.current.tabs.activeId);
  }, []);
  const moveActive = (direction: 1 | -1) => {
    const tabs = modelRef.current.tabs;
    if (tabs.activeId !== null) apply(moveTab(tabs, tabs.activeId, direction));
  };
  useEffect(() => () => {
    window.clearTimeout(dwellTimer.current);
    window.clearTimeout(switcherTimer.current);
  }, []);
  const reopenClosed = useCallback(() => {
    const before = modelRef.current.tabs;
    const entry = before.closed[0];
    const tabs = reopenClosedTab(before);
    if (tabs === before) return;
    const bytes = entry ? pathlessBytes.current.get(entry.id) : undefined;
    if (bytes && tabs.activeId !== null) pathlessBytes.current.set(tabs.activeId, bytes);
    apply(tabs);
  }, []);

  /** A tab key, from this window's listener or forwarded by a hosted EPUB reader. */
  const runTabKey = (command: TabKeyCommand, repeat = false) => {
    // Held Tab keeps stepping the switcher; other tab keys act once per press.
    if (repeat && command.kind !== "relative") return;
    // Any other tab key ends the switcher first, keeping the current tab.
    if (command.kind !== "relative") closeSwitcher(true);
    switch (command.kind) {
      case "new_tab": optionsRef.current.onNewTab(); return;
      case "reopen_closed_tab": reopenClosed(); return;
      case "relative": stepSwitcher(command.direction); return;
      case "number": activateNumber(command.digit); return;
      case "move": moveActive(command.direction); return;
    }
  };
  const runTabKeyRef = useRef(runTabKey);
  runTabKeyRef.current = runTabKey;
  const closeSwitcherRef = useRef(closeSwitcher);
  closeSwitcherRef.current = closeSwitcher;
  /** Forwarded by a hosted EPUB reader: a tab key, or the end (`cancel`) or release of Ctrl+Tab. */
  const forwardedTabKey = useCallback((command: TabKeyCommand) => runTabKeyRef.current(command), []);
  const endSwitcher = useCallback((cancel: boolean) => closeSwitcherRef.current(cancel), []);

  /**
   * An EPUB reader committed (App's open): it becomes a new tab, or replaces
   * the active tab ("replace", Ctrl+O). Returns the tab, or null at MAX_TABS.
   * Call `showPath` first: a path already open switches to its tab instead.
   */
  const commitEpub = useCallback((document: { path: string | null; name: string; snapshot?: ReaderSnapshot | null }, mode: OpenMode): TabId | null => {
    const current = modelRef.current;
    const active = current.tabs.activeId;
    const request = { ...document, kind: "epub" as const };
    const tabs = mode === "replace" && active !== null ? replaceTab(current.tabs, active, request) : openTab(current.tabs, request);
    if (tabs === current.tabs || tabs.activeId === null) return null;
    const id = tabs.activeId;
    apply(setTabLive(tabs, id, true));
    return id;
  }, []);
  /** An EPUB tab's reader came (woke) or went (slept, closed itself, failed). */
  const setEpubLive = useCallback((id: TabId, live: boolean) => apply(setTabLive(modelRef.current.tabs, id, live)), []);
  /** An EPUB tab's reader has a busy state (a running search, a highlight draft). */
  const setBusy = useCallback((id: TabId, busy: boolean) => apply(setTabBusy(modelRef.current.tabs, id, busy)), []);
  /** Records a snapshot for tab `id`, open or closed (an EPUB reader's, collected when it retired). */
  const keepSnapshot = useCallback((id: TabId, snapshot: ReaderSnapshot) => {
    commit({ ...modelRef.current, tabs: storeSnapshot(modelRef.current.tabs, id, snapshot) });
  }, []);
  /** EPUB tab `id`'s book title (its reader's metadata). */
  const setTitle = useCallback((id: TabId, title: string | null) => apply(setTabTitle(modelRef.current.tabs, id, title)), []);
  /** EPUB tab `id`'s tile: its cover (kept), or a picture of its page (never over a cover). */
  const setEpubThumb = useCallback((id: TabId, thumb: TabThumb, cover: boolean) => {
    if (!modelRef.current.tabs.tabs.some(tab => tab.id === id) || (!cover && epubThumbs.current.get(id)?.cover)) return;
    epubThumbs.current.set(id, { thumb, cover });
    setThumbsVersion(version => version + 1);
  }, []);
  /** Whether EPUB tab `id`'s tile is its cover (a page picture is not taken then). */
  const hasCover = useCallback((id: TabId) => !!epubThumbs.current.get(id)?.cover, []);
  /** Closes tab `id` by the tab rules (Ctrl+W in an EPUB tab, or a tab that cannot wake). */
  const closeTabId = useCallback((id: TabId) => apply(closeTab(modelRef.current.tabs, id)), []);
  /** Saves PDF tab `id`'s position now, before another document replaces it. */
  const flushTab = useCallback(async (id: TabId | null) => {
    const slot = modelRef.current.slots.find(other => other.role === "tab" && other.tabId === id);
    const flush = slot ? flushes.current.get(slot.key) : undefined;
    if (flush) await flush().catch(() => undefined);
  }, []);

  const retryActive = useCallback(() => ensureActiveReader(), []);
  /** The tabs come back from under an EPUB shown over them: wake the active one if needed, then the background ones. */
  const resume = useCallback(() => { ensureActiveReader(); schedulePrewake(); }, []);

  /**
   * The tab keys have exactly one listener, here. Per-reader listeners would
   * each see the same keydown, and with native input the browser re-renders
   * between them: the reader that just became active would switch again.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (switcherRef.current) {
        if (event.key === "Escape") {
          event.preventDefault(); event.stopImmediatePropagation();
          closeSwitcher(true);
          return;
        }
        // Ctrl was released without a keyup reaching us.
        if (!event.ctrlKey && event.key !== "Control") closeSwitcher(false);
      }
      if (!optionsRef.current.tabKeysEnabled()) return;
      const command = resolveTabKey(event);
      if (!command) return;
      event.preventDefault();
      runTabKeyRef.current(command, isKeyRepeat(event));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (switcherRef.current && (event.key === "Control" || !event.ctrlKey)) closeSwitcher(false);
    };
    const onBlur = () => closeSwitcher(true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [reopenClosed, activateNumber]);

  /** Saves every reader's position now (another document is about to take the window). */
  const flushAll = useCallback(async () => {
    await Promise.all([...flushes.current.values()].map(flush => flush()));
  }, []);
  /**
   * Closes every tab and leaves one fresh idle reader, for an EPUB shown in
   * this window (the browser path, where EPUBs have no window of their own).
   * Call flushAll first; the tabs stay reopenable.
   */
  const closeAll = useCallback(() => {
    const current = modelRef.current;
    let tabs = current.tabs;
    for (const tab of current.tabs.tabs) tabs = closeTab(tabs, tab.id);
    for (const id of pathlessBytes.current.keys()) {
      if (!tabs.closed.some(entry => entry.id === id)) pathlessBytes.current.delete(id);
    }
    dropPictures(tabs);
    commit({ tabs, slots: [idleSlot(current.nextKey)], nextKey: current.nextKey + 1, screenTab: null });
  }, []);
  /** The EPUB tab's reader is on screen now: the shell's held page is no longer needed. */
  /** A reader is on screen: the picture and an idle reader kept for the shell's page go. */
  const screenSwapped = useCallback(() => {
    setScreenPicture(null);
    const current = modelRef.current;
    if (current.tabs.tabs.length && current.slots.some(slot => slot.role === "idle" && slot.request === null)) {
      // Not commit: nothing on screen changes here, so no picture is drawn.
      const next = { ...current, slots: current.slots.filter(slot => slot.role !== "idle" || slot.request !== null) };
      modelRef.current = next;
      setModel(next);
    }
  }, []);

  const shownKey = useMemo(() => shownSlotKey(model), [model]);
  const screenKey = useMemo(() => screenSlotKey(model), [model]);
  /**
   * What the shell has on screen is ready to be seen: the PDF tab's slot has
   * painted, or shows its picture (a wake picture or the outgoing page), or
   * it is the idle reader.
   */
  const screenReady = useMemo(() => {
    if (model.screenTab === null) return true;
    const slot = model.slots.find(other => other.key === screenKey);
    return !!slot && (slot.painted || slot.picture !== null);
  }, [model, screenKey]);
  useLayoutEffect(() => {
    if (shownKey !== null) markShown(model.tabs.activeId);
  }, [shownKey, model.tabs.activeId]);

  // Forget callbacks of unmounted slots.
  for (const key of callbackCache.current.keys()) {
    if (!model.slots.some(slot => slot.key === key)) callbackCache.current.delete(key);
  }

  return {
    tabs: model.tabs,
    slots: model.slots,
    shownKey,
    /** The slot the shell has on screen: the active tab's, or what it had before an EPUB tab became active. */
    screenKey,
    /** The PDF tab on screen in the shell (null: the idle reader). */
    screenTab: model.screenTab,
    screenReady,
    /** The page on screen when its slot went as an EPUB tab took over, until its reader is swapped in. */
    screenPicture,
    screenSwapped,
    /** The active tab's name for the window title: its book title, else its file name. */
    activeName: (() => { const tab = activeTab(model.tabs); return tab ? tab.title || tab.name : null; })(),
    open, keepPathless, showPath, hasTabs, activeKind, opensHidden, discardCandidates, callbacks,
    /** Retries the active tab's wake if a newer acquisition superseded it and opened nothing. */
    retryActive, flushAll, closeAll, activateNumber, activateNext, reopenClosed, activateId, switcherTabs, resume,
    commitEpub, setEpubLive, setBusy, keepSnapshot, closeTabId, flushTab, forwardedTabKey, endSwitcher, setTitle, setEpubThumb, hasCover,
    /** The ground beside a cover in its tile: the ramp's darkest stop, as a title card's. */
    tileBackground: () => optionsRef.current.titleCardStyle()?.background ?? "#000",
    /** The Ctrl+Tab switcher while it is open. */
    switcher,
    /** Tab `id`'s switcher thumbnail, if one was drawn. */
    thumb,
    /** The footer title element of each slot, by slot key. */
    titleSlots,
    noteInteraction,
  };
}
