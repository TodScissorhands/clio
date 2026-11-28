import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { moveIndex } from "./clioIndex";
import type { IndexMode } from "./clioIndex";
import type { ReaderCommand } from "./interactions";

export type BookmarkResult = { records: unknown[]; changed: boolean; warning?: string | null };

/** One reader session owns the visible records and in-flight transaction results. */
export function useBookmarks({ identity, transact, onMessage }: {
  identity: unknown;
  transact: (action: string, ids: string[]) => Promise<BookmarkResult | null>;
  onMessage: (message: string, previous?: string) => void;
}) {
  const [records, setRecords] = useState<unknown[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [feedback, setFeedback] = useState("");
  const generation = useRef(0);
  const busy = useRef(false);
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const feedbackSequence = useRef(0);
  const displayedMessage = useRef<string | null>(null);
  const cancelFeedbackTimer = useCallback(() => {
    feedbackSequence.current++;
    if (feedbackTimer.current !== null) clearTimeout(feedbackTimer.current);
    feedbackTimer.current = null;
  }, []);
  const latest = useRef({ transact, onMessage, selected });
  latest.current = { transact, onMessage, selected };
  const retire = useCallback(() => { generation.current++; busy.current = false; cancelFeedbackTimer(); }, [cancelFeedbackTimer]);
  useLayoutEffect(() => {
    retire();
    setRecords([]); setSelected(new Set()); setFeedback("");
    if (displayedMessage.current !== null) latest.current.onMessage("", displayedMessage.current);
    displayedMessage.current = null;
    return retire;
  }, [identity, retire]);
  const clearSelection = useCallback(() => setSelected(new Set()), []);
  const action = useCallback(async (action: string) => {
    if (busy.current) return;
    const owner = generation.current;
    busy.current = true;
    try {
      const result = await latest.current.transact(action, [...latest.current.selected]);
      if (generation.current !== owner || !result) return;
      setRecords(result.records);
      if (action !== "add") setSelected(new Set());
      const warning = typeof result.warning === "string" && result.warning.length ? result.warning : undefined;
      const text = warning ?? (action === "add" ? result.changed ? "Bookmark saved" : "Already bookmarked" : action === "delete" ? "Bookmarks removed" : action === "undo" ? result.changed ? "Bookmarks restored" : "Nothing to undo" : "");
      cancelFeedbackTimer();
      setFeedback(text); latest.current.onMessage(text); displayedMessage.current = text;
      if (text && warning === undefined) {
        const sequence = feedbackSequence.current;
        feedbackTimer.current = setTimeout(() => {
          if (generation.current !== owner || feedbackSequence.current !== sequence) return;
          feedbackTimer.current = null;
          setFeedback(current => current === text ? "" : current);
          latest.current.onMessage("", text);
          displayedMessage.current = null;
        }, 3000);
      }
    } catch (error) {
      if (generation.current === owner) {
        cancelFeedbackTimer();
        const text = String(error);
        setFeedback(text); latest.current.onMessage(text); displayedMessage.current = text;
      }
    } finally {
      if (generation.current === owner) busy.current = false;
    }
  }, [cancelFeedbackTimer]);
  return { records, selected, setSelected, feedback, setFeedback, action, clearSelection, retire };
}

/** Return true only when a bookmark-specific key has been consumed. */
export function bookmarkChooserKey(event: KeyboardEvent, { mode, query, commands, index, selected, setSelected, setIndex, action, execute }: {
  mode: IndexMode; query: string; commands: ReaderCommand[]; index: number;
  selected: ReadonlySet<string>; setSelected: Dispatch<SetStateAction<Set<string>>>;
  setIndex: Dispatch<SetStateAction<number>>; action: (action: string) => Promise<void>;
  execute: (command: ReaderCommand) => void;
}): boolean {
  if (event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey ||
    !(mode === "normal" || event.target instanceof HTMLElement && event.target.closest(".command-list"))) return false;
  const focused = commands[index];
  if (event.key === "Escape" && selected.size) setSelected(new Set());
  else if (event.key === " " && !event.ctrlKey && focused?.key) {
    setSelected(current => { const next = new Set(current); if (next.has(focused.key!)) next.delete(focused.key!); else next.add(focused.key!); return next; });
    setIndex(moveIndex(commands, index, 1));
  } else if (event.ctrlKey && event.key.toLowerCase() === "a") {
    if (mode === "normal" && !query) setSelected(new Set(commands.map(command => command.key!)));
  } else if (!event.ctrlKey && event.key === "a") void action("add");
  else if (!event.ctrlKey && event.key === "d") { if (selected.size) void action("delete"); }
  else if (!event.ctrlKey && event.key === "u") void action("undo");
  else if (!event.ctrlKey && (event.key === "l" || event.key === "ArrowRight") && focused) execute(focused);
  else {
    if (!event.ctrlKey && (event.key === "/" || event.key === ":")) setSelected(new Set());
    return false;
  }
  event.preventDefault();
  return true;
}
