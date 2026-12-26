import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { isKeyRepeat } from "./interactions";

export type BookmarkResult = { records: unknown[]; changed: boolean; warning?: string | null };

/** One reader session owns the visible records and in-flight transaction results. */
export function useBookmarks({ identity, transact, onMessage }: {
  identity: unknown;
  transact: (action: string, ids: string[]) => Promise<BookmarkResult | null>;
  /** `previous`: only that text goes; `lasting`: it stays until the next action (a warning or an error); `failed`: an error. */
  onMessage: (message: string, previous?: string, lasting?: boolean, failed?: boolean) => void;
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
  /** `ids` names the records to act on; without it, the selection. */
  const action = useCallback(async (action: string, ids?: readonly string[]) => {
    if (busy.current) return;
    const owner = generation.current;
    busy.current = true;
    try {
      const result = await latest.current.transact(action, ids ? [...ids] : [...latest.current.selected]);
      if (generation.current !== owner || !result) return;
      setRecords(result.records);
      if (action !== "add") setSelected(new Set());
      const warning = typeof result.warning === "string" && result.warning.length ? result.warning : undefined;
      const text = warning ?? (action === "add" ? result.changed ? "Bookmark saved" : "Already bookmarked" : action === "delete" ? "Bookmarks removed" : action === "undo" ? result.changed ? "Bookmarks restored" : "Nothing to undo" : "");
      cancelFeedbackTimer();
      setFeedback(text); latest.current.onMessage(text, undefined, warning !== undefined); displayedMessage.current = text;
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
        setFeedback(text); latest.current.onMessage(text, undefined, true, true); displayedMessage.current = text;
      }
    } finally {
      if (generation.current === owner) busy.current = false;
    }
  }, [cancelFeedbackTimer]);
  return { records, selected, setSelected, feedback, setFeedback, action, clearSelection, retire };
}

/**
 * The keys of the palette's Marks and Highlights lists, where plain letters
 * filter: Delete removes the focused row, Ctrl+Z undoes the last removal.
 * Held, each acts once: undo brings back only one removal. True when the key
 * was consumed.
 */
export function bookmarkListKey(event: KeyboardEvent, focusedKey: string | undefined,
  action: (action: string, ids?: readonly string[]) => Promise<void>): boolean {
  if (event.altKey || event.metaKey) return false;
  if (event.key === "Delete" && !event.ctrlKey && !event.shiftKey) {
    if (focusedKey && !isKeyRepeat(event) && !focusedKey.startsWith("unavailable:")) void action("delete", [focusedKey]);
    return true;
  }
  if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === "z") { if (!isKeyRepeat(event)) void action("undo"); return true; }
  return false;
}
