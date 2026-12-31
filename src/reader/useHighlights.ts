import { useEffect, useRef, useState } from "react";
import type { ReaderHighlightSession } from "./highlightSession";
import { createHighlightInvocations } from "./highlightInvocation";
import { failure } from "./footerMessages";
import type { FooterMessage } from "./footerMessages";
import { isHighlightRecord, sameHighlightAnchor } from "./highlightAnchors";
import type { HighlightAnchor } from "./highlightAnchors";
import { highlightColor, nextHighlightColor } from "./highlightColors";
import type { HighlightColor } from "./highlightColors";
import { bookmarkListKey } from "./useBookmarks";
import { isKeyRepeat } from "./interactions";

const emptyRecords: unknown[] = [];
const ofAnchor = (records: readonly unknown[], anchor: HighlightAnchor) => records.filter(isHighlightRecord).find(r => sameHighlightAnchor(r.anchor, anchor));

/** Draft lifetime follows an Index invocation; accepted saves follow the document owner. */
export function useHighlights(owner: ReaderHighlightSession | null) {
  const live = useRef(owner);
  live.current = owner;
  // Invocations are UI-owned; owner changes may invalidate a draft but never cancel an Index open.
  const [invocations] = useState(() => createHighlightInvocations<ReaderHighlightSession>(() => live.current));
  const recordOwner = useRef<ReaderHighlightSession | null>(null);
  const ownerEpoch = useRef(0), revision = useRef(0);
  const saving = useRef(false);
  const [records, setRecords] = useState<unknown[]>([]);
  // As the store last answered, which can be a render ahead of `records`.
  const stored = useRef(records);
  const keep = (next: unknown[]) => { stored.current = next; setRecords(next); };
  // A colour asked for while a write runs, for right after it: the last one asked wins.
  const queued = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  // A new object each time, so the same message again starts its three seconds over.
  const [notice, setNotice] = useState<FooterMessage>({ text: "" });
  const say = (message: string | FooterMessage) => setNotice(typeof message === "string" ? { text: message } : { ...message });

  useEffect(() => {
    const epoch = ++ownerEpoch.current, initialRevision = revision.current;
    invocations.ownerChanged(owner);
    recordOwner.current = null;
    saving.current = false; queued.current = null;
    setReady(invocations.draft?.owner === owner); setPending(false); keep([]); say("");
    const current = () => epoch === ownerEpoch.current && live.current === owner;
    const load = async () => {
      if (!owner || !current()) return;
      try {
        const result = await owner.list();
        if (current() && revision.current === initialRevision && result) {
          recordOwner.current = owner;
          keep(result.records);
        }
      } catch (error) {
        if (!current()) return;
        // EPUB transactions wait for the shell's commit signal, so a listing
        // never reaches an uncommitted session.
        say(failure("Highlights unavailable"));
      }
    };
    void load();
    return () => { ownerEpoch.current++; };
  }, [owner]);

  useEffect(() => {
    if (!notice.text) return;
    const timer = setTimeout(() => say(""), 3000);
    return () => clearTimeout(timer);
  }, [notice, owner]);

  const discard = () => { invocations.discard(); setReady(false); };
  // Retire the UI invocation independently from its document/session owner.
  // Pending writes may still update records, but cannot complete the old UI.
  const invalidateInvocation = () => { invocations.invalidate(); };
  /** Resolves false only when a newer UI action superseded this invocation; otherwise open the Index. */
  const prepare = async () => {
    setReady(false);
    const outcome = await invocations.prepare();
    if (outcome.open) setReady(outcome.draft);
    return outcome.open;
  };

  /** The write ended: the store takes the next one. */
  const release = () => {
    saving.current = false; setPending(false);
    const next = queued.current;
    queued.current = null;
    next?.();
  };

  /**
   * Saves the draft made when the palette opened. `onSaved` runs just before
   * the message shows, so a palette it closes never shows the message too.
   * Without a colour it is the last one picked; with one, a passage already highlighted changes to it.
   */
  const create = async (onSaved?: () => void, color?: HighlightColor): Promise<boolean> => {
    const captured = invocations.draft;
    if (!captured || saving.current || captured.owner !== live.current) return false;
    const epoch = ownerEpoch.current, invocation = invocations.invocation;
    const finishDraft = () => { if (invocations.draft === captured) { invocations.finish(captured); setReady(false); } };
    const current = () => epoch === ownerEpoch.current && captured.owner === live.current && captured.owner.isCurrent();
    // An accepted save may update this owner, but must not dismiss a newer Index/search.
    const finish = (message: string | FooterMessage) => {
      const latest = invocation === invocations.invocation;
      finishDraft();
      if (latest) { onSaved?.(); say(message); }
      return latest;
    };
    saving.current = true; revision.current++; setPending(true);
    try {
      // Listing is only duplicate suppression. Explicit add retains native malformed-file recovery.
      let recolors = false;
      const existing = await captured.owner.list().catch(() => null);
      if (!current()) return false;
      if (existing) {
        recordOwner.current = captured.owner; keep(existing.records);
        const same = ofAnchor(existing.records, captured.value.anchor);
        if (same && (!color || highlightColor(same) === color)) return finish("Already highlighted");
        recolors = !!same;
      }
      const result = await captured.owner.add(captured.value, color);
      if (!current() || !result) return false;
      recordOwner.current = captured.owner; keep(result.records);
      const saved = ofAnchor(result.records, captured.value.anchor);
      return finish(result.warning ?? { text: recolors ? "Color changed" : "Highlight saved", detail: saved && `· ${highlightColor(saved)}` });
    } catch {
      if (current() && invocation === invocations.invocation) say(failure("Could not save highlight"));
      return false;
    } finally {
      if (current()) release();
    }
  };
  /**
   * `H` and `1` to `5`: highlights what is selected now, in one step. A write
   * under way, or a newer action, wins; a colour waits for the write, so `H`
   * and a number right after it both count.
   */
  const highlightSelection = async (color?: HighlightColor | null): Promise<void> => {
    const session = live.current;
    if (!session) return;
    if (saving.current) { if (color) queued.current = () => void highlightSelection(color); return; }
    if (!await prepare() || session !== live.current) return;
    const draft = invocations.draft;
    if (!draft) { say("Select text first"); return; }
    // The selection is still there to try again; a draft kept here would only keep the tab awake.
    if (!await create(undefined, color ?? undefined) && invocations.draft === draft) { invocations.finish(draft); setReady(false); }
  };

  /** Removes the named highlights, gives them a colour, or undoes the last of these: one write at a time, as `create`. */
  const change = async (request: "undo" | { remove: readonly string[] } | { recolor: readonly string[]; color: HighlightColor }) => {
    const undo = request === "undo", recolors = request !== "undo" && "recolor" in request;
    const session = live.current;
    if (!session || saving.current) return;
    const epoch = ownerEpoch.current;
    const current = () => epoch === ownerEpoch.current && session === live.current && session.isCurrent();
    saving.current = true; setPending(true);
    try {
      const result = request === "undo" ? await session.undo()
        : "recolor" in request ? await session.recolor(request.recolor, request.color) : await session.remove(request.remove);
      if (!current() || !result) return;
      // A first load still under way is older than this.
      revision.current++;
      recordOwner.current = session; keep(result.records);
      say(result.warning ?? (undo ? !result.changed ? "Nothing to undo" : result.undid === "color" ? "Color restored" : "Highlight restored"
        : !result.changed ? "" : recolors ? { text: "Color changed", detail: `· ${request.color}` } : "Highlight removed"));
    } catch {
      if (current()) say(failure(undo ? "Could not restore highlight" : recolors ? "Could not change color" : "Could not remove highlight"));
    } finally {
      if (epoch === ownerEpoch.current) release();
    }
  };
  /** The list's keys (bookmarkListKey). */
  const action = (name: string, ids: readonly string[] = []) => change(name === "undo" ? "undo" : { remove: ids });
  const stepColor = (id: string, step: 1 | -1) => {
    if (saving.current) { queued.current = () => stepColor(id, step); return; }
    const record = stored.current.filter(isHighlightRecord).find(r => r.id === id);
    if (record) void change({ recolor: [id], color: nextHighlightColor(highlightColor(record), step) });
  };
  /** The list's keys: the Marks list's, and ← → for the focused row's colour, one a press. True when consumed. */
  const listKey = (event: KeyboardEvent, focusedKey: string | undefined) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
    if (!step || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return bookmarkListKey(event, focusedKey, action);
    if (focusedKey && !isKeyRepeat(event)) stepColor(focusedKey, step);
    return true;
  };
  return { loaded: recordOwner.current === owner, records: recordOwner.current === owner ? records : emptyRecords, ready: ready && invocations.draft?.owner === owner, pending, feedback: notice.text, notice, say, prepare, create, highlightSelection, action, listKey, discard, invalidateInvocation };
}
