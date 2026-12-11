/**
 * Workspace W0-2: PDF tabs in the shell window, driven by the pure rules in
 * ./tabs. App.tsx keeps document acquisition (generations, the picker, EPUB
 * sessions); this hook decides which PdfReader instances exist and what each
 * one shows.
 *
 * A slot is one mounted PdfReader:
 * - "tab": shows an awake tab. It is mounted while the tab is awake; a tab
 *   that leaves the awake set saves its position and then unmounts (sleeps).
 * - "idle": the empty reader shown when no tab is open. Closing the last tab
 *   turns its slot into the idle slot, so the app never quits or remounts.
 * - "candidate": a Ctrl+T open still loading. It stays hidden and becomes a
 *   tab only when its reader commits, so a failed open leaves the tabs alone.
 *
 * Tab state changes only when a reader commits or closes, never when an open
 * is requested: an invalid replacement keeps the current document and tab.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveTabKey } from "../reader/interactions";
import type { PdfReaderOpenRequest } from "../pdf/engine";
import type { ReaderSnapshot } from "../reader/snapshot";
import {
  activateByNumber, activateTab, activeTab, closeTab, createTabs, endWalk, openTab, reopenClosedTab, replaceTab, setTabBusy,
  storeSnapshot, tabForPath, walkRecent,
} from "./tabs";
import type { TabId, TabsState } from "./tabs";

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
};

export type SlotCallbacks = {
  registerFlush: (flush: () => Promise<void>) => () => void;
  documentChange: (name: string | null, source?: PdfSource) => void;
  snapshot: (snapshot: ReaderSnapshot, document: { name: string; path: string | null }, source: PdfSource) => void;
  busyChange: (busy: boolean) => void;
  consumed: (request: PdfReaderOpenRequest) => void;
};

type Model = { tabs: TabsState; slots: readonly ReaderSlot[]; nextKey: number };
type Intent = { mode: OpenMode | "wake"; slotKey: number };

/** A sleeping tab gives up waiting for its last position save after this long. */
const SLEEP_FLUSH_LIMIT_MS = 2000;

export type WorkspaceTabsOptions = {
  /** Starts a new acquisition (App's beginOpenRequest) and returns its generation. */
  acquire: () => number;
  isCurrentGeneration: (generation: number) => boolean;
  /** The native acquisition generation for `generation`, once Rust has issued it. */
  nativeGeneration: () => Promise<number | undefined>;
  /** Reads a canonical PDF path again (waking a sleeping tab). */
  readPdf: (path: string) => Promise<Uint8Array>;
  onError: (message: string) => void;
  /** Every commit (name) and close (null) of a PDF reader. */
  onDocumentChange: (name: string | null) => void;
  /** A reader took ownership of its request's prepared task. */
  onConsumed: (request: PdfReaderOpenRequest) => void;
  /** Ctrl+T: pick a document for a new tab. */
  onNewTab: () => void;
  /** False while something else owns the window's keys (an EPUB shown in it). */
  tabKeysEnabled: () => boolean;
};

const idleSlot = (key: number): ReaderSlot =>
  ({ key, role: "idle", tabId: null, request: null, committed: false, wakeGeneration: null, sleeping: false });

export function useWorkspaceTabs(options: WorkspaceTabsOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const modelRef = useRef<Model>({ tabs: createTabs(), slots: [idleSlot(0)], nextKey: 1 });
  const [model, setModel] = useState(modelRef.current);
  const intents = useRef(new WeakMap<PdfSource, Intent>());
  // Routes snapshots, including late ones from replaced or closed documents.
  const sourceTabs = useRef(new WeakMap<PdfSource, TabId>());
  // Pathless documents (browser and tests only) cannot be read again by path.
  const pathlessBytes = useRef(new Map<TabId, Uint8Array>());
  const pendingPathless = useRef(new WeakMap<PdfSource, Uint8Array>());
  const flushes = useRef(new Map<number, () => Promise<void>>());
  const callbackCache = useRef(new Map<number, SlotCallbacks>());

  const commit = (next: Model) => {
    modelRef.current = next;
    setModel(next);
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
    // With tabs open the idle reader is not needed, unless it is opening a document.
    if (tabs.tabs.length) slots = slots.filter(slot => slot.role !== "idle" || slot.request !== null);
    for (const id of pathlessBytes.current.keys()) {
      if (!open.has(id) && !tabs.closed.some(entry => entry.id === id)) pathlessBytes.current.delete(id);
    }
    commit({ tabs, slots, nextKey });
    for (const key of startSleeping) void sleep(key);
    ensureActiveReader();
  };

  const sleep = async (key: number) => {
    const flush = flushes.current.get(key);
    if (flush) {
      await Promise.race([
        flush().catch(() => undefined),
        new Promise(resolve => setTimeout(resolve, SLEEP_FLUSH_LIMIT_MS)),
      ]);
    }
    const current = modelRef.current;
    if (!current.slots.some(slot => slot.key === key && slot.sleeping)) return;
    commit({ ...current, slots: current.slots.filter(slot => slot.key !== key) });
  };

  /** Wakes the active tab when it has no reader, or when its wake was superseded. */
  const ensureActiveReader = () => {
    const { tabs, slots } = modelRef.current;
    const id = tabs.activeId;
    if (id === null) return;
    const slot = slots.find(other => other.role === "tab" && other.tabId === id);
    if (slot?.committed) return;
    if (slot && slot.wakeGeneration === null) return; // A new tab or replacement still opening.
    if (slot?.wakeGeneration != null && optionsRef.current.isCurrentGeneration(slot.wakeGeneration)) return;
    void wake(id);
  };

  const wake = async (id: TabId) => {
    const generation = optionsRef.current.acquire();
    let current = modelRef.current;
    const tab = current.tabs.tabs.find(other => other.id === id);
    if (!tab) return;
    let slot = current.slots.find(other => other.role === "tab" && other.tabId === id);
    if (slot) {
      commit({ ...current, slots: withSlot(current.slots, slot.key, { wakeGeneration: generation, request: null }) });
    } else {
      slot = { key: current.nextKey, role: "tab", tabId: id, request: null, committed: false, wakeGeneration: generation, sleeping: false };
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
      optionsRef.current.onError(`Could not reopen "${tab.name}": ${cause instanceof Error ? cause.message : String(cause)}`);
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
    const target = mode === "replace" && active !== null
      ? current.slots.find(slot => slot.role === "tab" && slot.tabId === active)
      : !current.tabs.tabs.length ? current.slots.find(slot => slot.role === "idle") : undefined;
    let next: Model;
    let key: number;
    if (target) {
      key = target.key;
      next = { ...current, slots: withSlot(current.slots, key, { request }) };
    } else {
      key = current.nextKey;
      const candidate: ReaderSlot = { key, role: "candidate", tabId: null, request, committed: false, wakeGeneration: null, sleeping: false };
      next = { ...current, slots: [...current.slots, candidate], nextKey: key + 1 };
    }
    intents.current.set(source, { mode, slotKey: key });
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
      return;
    }
    sourceTabs.current.set(source, tabId);
    const kept = pendingPathless.current.get(source);
    if (kept) pathlessBytes.current.set(tabId, kept);
    apply(tabs, { ...current, slots: withSlot(current.slots, key, { role: "tab", tabId, committed: true, request: null }) });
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
      busyChange: busy => {
        const slot = modelRef.current.slots.find(other => other.key === key);
        if (slot?.tabId != null) apply(setTabBusy(modelRef.current.tabs, slot.tabId, busy));
      },
    };
    callbackCache.current.set(key, created);
    return created;
  }, []);

  const activateNumber = useCallback((digit: number) => apply(activateByNumber(modelRef.current.tabs, digit)), []);
  const walk = useCallback((direction: 1 | -1) => apply(walkRecent(modelRef.current.tabs, direction)), []);
  const finishWalk = useCallback(() => {
    const tabs = endWalk(modelRef.current.tabs);
    if (tabs !== modelRef.current.tabs) commit({ ...modelRef.current, tabs });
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

  const retryActive = useCallback(() => ensureActiveReader(), []);

  /**
   * The tab keys have exactly one listener, here. Per-reader listeners would
   * each see the same keydown, and with native input the browser re-renders
   * between them: the reader that just became active would switch again.
   *
   * A Ctrl+Tab walk ends on Ctrl's keyup, on any key pressed without Ctrl, on
   * a fresh Ctrl press (so a missed keyup cannot leave a walk open), and when
   * the window loses focus. WebKitGTK reports Ctrl's own keyup with ctrlKey
   * still set, so the key name is checked too.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!event.ctrlKey || (event.key === "Control" && !event.repeat)) finishWalk();
      if (!optionsRef.current.tabKeysEnabled()) return;
      const command = resolveTabKey(event);
      if (!command) return;
      event.preventDefault();
      if (event.repeat) return;
      switch (command.kind) {
        case "new_tab": optionsRef.current.onNewTab(); return;
        case "reopen_closed_tab": reopenClosed(); return;
        case "walk": walk(command.direction); return;
        case "number": activateNumber(command.digit); return;
      }
    };
    const onKeyUp = (event: KeyboardEvent) => { if (event.key === "Control" || !event.ctrlKey) finishWalk(); };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", finishWalk);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", finishWalk);
    };
  }, [finishWalk, reopenClosed, walk, activateNumber]);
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
    let tabs = endWalk(current.tabs);
    for (const tab of current.tabs.tabs) tabs = closeTab(tabs, tab.id);
    for (const id of pathlessBytes.current.keys()) {
      if (!tabs.closed.some(entry => entry.id === id)) pathlessBytes.current.delete(id);
    }
    commit({ tabs, slots: [idleSlot(current.nextKey)], nextKey: current.nextKey + 1 });
  }, []);

  const shownKey = useMemo(() => {
    const id = model.tabs.activeId;
    if (id === null) return model.slots.find(slot => slot.role === "idle")?.key ?? null;
    return model.slots.find(slot => slot.role === "tab" && slot.tabId === id)?.key ?? null;
  }, [model]);

  // Forget callbacks of unmounted slots.
  for (const key of callbackCache.current.keys()) {
    if (!model.slots.some(slot => slot.key === key)) callbackCache.current.delete(key);
  }

  return {
    tabs: model.tabs,
    slots: model.slots,
    shownKey,
    activeName: activeTab(model.tabs)?.name ?? null,
    open, keepPathless, showPath, hasTabs, discardCandidates, callbacks,
    /** Retries the active tab's wake if a newer acquisition superseded it and opened nothing. */
    retryActive, flushAll, closeAll, activateNumber, walk, finishWalk, reopenClosed,
  };
}
