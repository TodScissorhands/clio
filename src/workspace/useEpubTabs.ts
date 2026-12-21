/**
 * EPUB tabs beside PDF tabs in the main window (workspace.epubPlacement
 * "main"). Each awake EPUB tab has a native reader webview hosted in the main
 * window; the tab rules (tabs.ts) decide which are awake, and this hook keeps
 * the readers in step with them and decides what the main window shows.
 *
 * - An EPUB tab wakes only when it is shown (a foreground acquisition), and
 *   at most MAX_AWAKE_EPUBS readers stay awake. A reader leaving the awake set
 *   drains its saves and retires; its snapshot is kept on the tab.
 * - The main window's webviews are stacked, never overlapping, so the shell's
 *   tab chrome (the footer list, the Ctrl+Tab previews, the tab switcher, an
 *   error) shows only with the shell in the reader's place, as its stand-in
 *   (EpubTabStandIn). Otherwise the active EPUB tab's reader is shown, with
 *   keyboard focus, and forwards the tab keys here (epub-tab-event).
 * - Rust shows the shell whenever a hosted reader is built or goes away; the
 *   shell then shows its choice again (`resync`).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { ForwardedTabEvent } from "../reader/interactions";
import type { ReaderSession } from "../reader/session";
import { createReaderSession } from "../reader/session";
import { parseReaderSnapshot } from "../reader/snapshot";
import { isTauriRuntime } from "../platform/tauriReaderFiles";
import type { TabId, TabsState } from "./tabs";
import { tabKind } from "./tabs";
import type { OpenMode, TabSwitcher } from "./useWorkspaceTabs";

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
};

type Options = {
  workspace: Workspace;
  /** Starts a foreground acquisition (App's beginOpenRequest), as a PDF tab's wake does. */
  acquire: () => number;
  isCurrentGeneration: (generation: number) => boolean;
  nativeGeneration: () => Promise<number | undefined>;
  /** Drains and retires a reader; resolves with the snapshot it left, if any. */
  retire: (reader: HostedReader) => Promise<unknown>;
  onError: (message: string) => void;
  /** An error shows: the shell's banner needs the window. */
  error: boolean;
  onFirstPaint: () => void;
};

/**
 * Whether a pointer move over the shell is a real move: not the first one
 * since the shell was shown (`last` null: WebKit's synthetic move under a still
 * pointer), and not to the place it already was.
 */
export function pointerMoved(last: { x: number; y: number } | null, event: { screenX: number; screenY: number }): boolean {
  return last !== null && (last.x !== event.screenX || last.y !== event.screenY);
}

const TOO_MANY_TABS = "Too many tabs are open. Close one and try again.";

export function useEpubTabs(options: Options) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { workspace } = options;
  // Each live EPUB tab's reader, by tab.
  const readers = useRef(new Map<TabId, HostedReader>());
  // Tabs whose reader is being built, with the acquisition it runs under.
  const waking = useRef(new Map<TabId, number>());
  // Bumped when `readers` changes, so the main view follows.
  const [readersVersion, setReadersVersion] = useState(0);
  const changed = () => setReadersVersion(version => version + 1);

  // The shell's tab chrome asked for from a reader: Alt held, the pointer over its footer.
  const [altAsked, setAltAsked] = useState(false);
  const [hoverAsked, setHoverAsked] = useState(false);
  // The tab switcher palette over the stand-in (b, @, the Tabs row), with its query.
  const [switcherQuery, setSwitcherQuery] = useState<string | null>(null);

  const active = workspace.tabs.activeId;
  const activeIsEpub = active !== null && tabKind(workspace.tabs, active) === "epub";
  /** The shell must be shown in the active EPUB's place: some tab chrome or an error is up. */
  const chromeUp = !!workspace.switcher?.visible || altAsked || hoverAsked || switcherQuery !== null || options.error;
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

  // What show_main_view last showed: a reader's session, or the shell (null, as at launch).
  const shown = useRef<string | null>(null);
  // Where the pointer was at its last move over the shell; reset when the shell is shown in a reader's place.
  const pointerAt = useRef<{ x: number; y: number } | null>(null);
  /** Shows the active EPUB tab's reader, or the shell; `force` after Rust changed the view itself. */
  const sync = (force = false) => {
    if (!isTauriRuntime()) return;
    const { tabs } = optionsRef.current.workspace;
    const id = tabs.activeId;
    const reader = id !== null && tabKind(tabs, id) === "epub" ? readers.current.get(id) : undefined;
    const target = reader && !chromeUpRef.current ? reader.nativeId : null;
    if (!force && shown.current === target) return;
    if (target === null && shown.current !== null) pointerAt.current = null;
    shown.current = target;
    const whisper = target !== null && whisperFor.current === id;
    if (target !== null) whisperFor.current = null;
    void invoke("show_main_view", { target, whisper })
      .catch((cause: unknown) => console.warn("The main window view was not changed", cause));
  };
  const syncRef = useRef(sync);
  syncRef.current = sync;
  useEffect(() => sync(), [active, chromeUp, readersVersion]);
  /** Rust showed the shell (a hosted reader was built or went away): show the shell's choice again. */
  const resync = useCallback(() => syncRef.current(true), []);

  /** Retires tab `id`'s reader; its snapshot goes on the tab, or its closed entry. */
  const retireTab = (id: TabId) => {
    const reader = readers.current.get(id);
    if (!reader) return;
    readers.current.delete(id);
    changed();
    void optionsRef.current.retire(reader).then(value => {
      const snapshot = parseReaderSnapshot(value);
      if (snapshot) optionsRef.current.workspace.keepSnapshot(id, snapshot);
    });
  };

  // Readers follow the tab rules: a tab closed, replaced or out of the awake set retires its reader.
  useEffect(() => {
    const { tabs } = workspace;
    for (const id of [...readers.current.keys()]) {
      const open = tabs.tabs.some(tab => tab.id === id);
      if (open && tabs.awake.includes(id)) continue;
      retireTab(id);
      if (open) workspace.setEpubLive(id, false);
    }
  }, [workspace.tabs]);

  /** Wakes EPUB tab `id`, shown and asleep: a new reader at its snapshot. */
  const wake = async (id: TabId) => {
    const { acquire, isCurrentGeneration, nativeGeneration } = optionsRef.current;
    const tab = optionsRef.current.workspace.tabs.tabs.find(other => other.id === id);
    if (!tab) return;
    const generation = acquire();
    waking.current.set(id, generation);
    const lifecycle = createReaderSession();
    lifecycle.transition("open");
    let nativeId: string | null = null;
    try {
      if (tab.path === null) throw new Error("the document is no longer available");
      const native = await nativeGeneration();
      nativeId = await invoke<string>("create_epub_session", { canonicalPath: tab.path, generation: native, snapshot: tab.snapshot ?? null, placement: "main" });
      const open = () => isCurrentGeneration(generation) && optionsRef.current.workspace.tabs.tabs.some(other => other.id === id);
      if (!open()) { void optionsRef.current.retire({ session: null, nativeId, lifecycle }); resync(); return; }
      await invoke("commit_epub_session", { sessionId: nativeId });
      if (!open()) { void optionsRef.current.retire({ session: null, nativeId, lifecycle }); resync(); return; }
      lifecycle.transition("commit");
      readers.current.set(id, { session: null, nativeId, lifecycle });
      changed();
      optionsRef.current.workspace.setEpubLive(id, true);
      optionsRef.current.onFirstPaint();
      resync();
    } catch (cause) {
      if (nativeId) void optionsRef.current.retire({ session: null, nativeId, lifecycle });
      resync();
      if (!isCurrentGeneration(generation)) return;
      optionsRef.current.onError(`Could not reopen "${tab.name}": ${cause instanceof Error ? cause.message : String(cause)}`);
      // The tab cannot wake: close it. Its snapshot stays reopenable.
      optionsRef.current.workspace.closeTabId(id);
    } finally {
      if (waking.current.get(id) === generation) waking.current.delete(id);
    }
  };
  // The shown EPUB tab wakes if it has no reader (and none is being built under the current acquisition).
  useEffect(() => {
    if (!isTauriRuntime() || !activeIsEpub || active === null || readers.current.has(active)) return;
    const building = waking.current.get(active);
    if (building !== undefined && optionsRef.current.isCurrentGeneration(building)) return;
    void wake(active);
  }, [active, activeIsEpub, readersVersion]);

  /**
   * An EPUB opened from the picker, created hosted and committed by App: it
   * becomes a new tab, or replaces the active one ("replace"). False when it
   * could not (MAX_TABS): App then retires it.
   */
  const adopt = useCallback((reader: HostedReader, document: { path: string | null; name: string }, mode: OpenMode): boolean => {
    const id = optionsRef.current.workspace.commitEpub(document, mode);
    if (id === null) { optionsRef.current.onError(TOO_MANY_TABS); return false; }
    readers.current.set(id, reader);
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
  /** Whether `nativeId` is the reader of an EPUB tab (its Ctrl+O replaces that tab). */
  const isTabReader = useCallback((nativeId: string) => tabFor(nativeId) !== null, []);

  /** What a hosted reader forwarded (epub-tab-event); only the shown tab's reader is heard. */
  const tabEvent = useCallback((nativeId: string, event: ForwardedTabEvent) => {
    const id = tabFor(nativeId);
    const { workspace } = optionsRef.current;
    if (id === null) return;
    if (event.kind === "busy") { workspace.setBusy(id, event.busy); return; }
    if (id !== workspace.tabs.activeId) return;
    switch (event.kind) {
      case "relative": case "number": case "move": case "new_tab": case "reopen_closed_tab":
        workspace.forwardedTabKey(event); return;
      case "cancel": workspace.endSwitcher(true); return;
      case "ctrl_up": workspace.endSwitcher(false); return;
      case "switcher": workspace.endSwitcher(true); setSwitcherQuery("@"); return;
      case "alt_down": setAltAsked(true); return;
      case "alt_up": setAltAsked(false); return;
      // Showing the shell hides the reader, which then sees the pointer leave:
      // only the stand-in's own footer ends the hover.
      case "footer_hover": if (event.inside) setHoverAsked(true); return;
      case "read": workspace.noteInteraction(); return;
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
    if (!altAsked && !hoverAsked && !workspace.switcher) return;
    const key = (event: KeyboardEvent) => {
      if (!event.altKey || (event.type === "keyup" && event.key === "Alt")) setAltAsked(false);
    };
    const move = (event: PointerEvent) => {
      const moved = pointerMoved(pointerAt.current, event);
      pointerAt.current = { x: event.screenX, y: event.screenY };
      if (!moved) return;
      if (!event.altKey) setAltAsked(false);
      if (!event.ctrlKey && optionsRef.current.workspace.switcher) optionsRef.current.workspace.endSwitcher(false);
    };
    const leave = () => setHoverAsked(false);
    const blur = () => { setAltAsked(false); setHoverAsked(false); };
    window.addEventListener("keydown", key, true);
    window.addEventListener("keyup", key, true);
    window.addEventListener("pointermove", move, true);
    document.documentElement.addEventListener("pointerleave", leave);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("keyup", key, true);
      window.removeEventListener("pointermove", move, true);
      document.documentElement.removeEventListener("pointerleave", leave);
      window.removeEventListener("blur", blur);
    };
  }, [altAsked, hoverAsked, !!workspace.switcher]);
  // Leaving an EPUB tab ends what its reader asked for.
  useEffect(() => {
    if (activeIsEpub) return;
    setAltAsked(false); setHoverAsked(false); setSwitcherQuery(null);
  }, [activeIsEpub]);

  const endHover = useCallback(() => setHoverAsked(false), []);

  // The shell is going away: every hosted reader retires (nothing can wait for a drain).
  useEffect(() => () => {
    for (const reader of readers.current.values()) {
      reader.lifecycle.transition("dispose");
      void invoke("retire_epub_session", { sessionId: reader.nativeId });
    }
    readers.current.clear();
  }, []);

  return {
    /** The active tab is an EPUB tab: the shell renders its stand-in. */
    activeIsEpub,
    /** The footer's tab list is asked for by the shown reader (Alt, footer hover). */
    listAsked: altAsked || hoverAsked,
    endHover,
    switcherQuery,
    setSwitcherQuery,
    adopt, sessionClosed, isTabReader, tabEvent, resync,
  };
}
