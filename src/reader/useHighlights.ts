import { useEffect, useRef, useState } from "react";
import type { ReaderHighlightSession } from "./highlightSession";
import { createHighlightInvocations } from "./highlightInvocation";
import { failure } from "./footerMessages";
import type { FooterMessage } from "./footerMessages";
import { isHighlightRecord, sameHighlightAnchor } from "./highlightAnchors";

const emptyRecords: unknown[] = [];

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
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  // A new object each time, so the same message again starts its three seconds over.
  const [notice, setNotice] = useState<FooterMessage>({ text: "" });
  const say = (message: string | FooterMessage) => setNotice(typeof message === "string" ? { text: message } : { ...message });

  useEffect(() => {
    const epoch = ++ownerEpoch.current, initialRevision = revision.current;
    invocations.ownerChanged(owner);
    recordOwner.current = null;
    saving.current = false;
    setReady(invocations.draft?.owner === owner); setPending(false); setRecords([]); say("");
    const current = () => epoch === ownerEpoch.current && live.current === owner;
    const load = async () => {
      if (!owner || !current()) return;
      try {
        const result = await owner.list();
        if (current() && revision.current === initialRevision && result) {
          recordOwner.current = owner;
          setRecords(result.records);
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

  /**
   * Saves the draft made when the palette opened. `onSaved` runs just before
   * the message shows, so a palette it closes never shows the message too.
   */
  const create = async (onSaved?: () => void): Promise<boolean> => {
    const captured = invocations.draft;
    if (!captured || saving.current || captured.owner !== live.current) return false;
    const epoch = ownerEpoch.current, invocation = invocations.invocation;
    const finishDraft = () => { if (invocations.draft === captured) { invocations.finish(captured); setReady(false); } };
    const current = () => epoch === ownerEpoch.current && captured.owner === live.current && captured.owner.isCurrent();
    // An accepted save may update this owner, but must not dismiss a newer Index/search.
    const finish = (text: string) => {
      const latest = invocation === invocations.invocation;
      finishDraft();
      if (latest) { onSaved?.(); say(text); }
      return latest;
    };
    saving.current = true; revision.current++; setPending(true);
    try {
      // Listing is only duplicate suppression. Explicit add retains native malformed-file recovery.
      const existing = await captured.owner.list().catch(() => null);
      if (!current()) return false;
      if (existing) {
        recordOwner.current = captured.owner; setRecords(existing.records);
        if (existing.records.some(r => isHighlightRecord(r) && sameHighlightAnchor(r.anchor, captured.value.anchor))) {
          return finish("Already highlighted");
        }
      }
      const result = await captured.owner.add(captured.value);
      if (!current() || !result) return false;
      recordOwner.current = captured.owner; setRecords(result.records);
      return finish(result.warning ?? "Highlight saved");
    } catch {
      if (current() && invocation === invocations.invocation) say(failure("Could not save highlight"));
      return false;
    } finally {
      if (current()) { saving.current = false; setPending(false); }
    }
  };
  /** `H`: highlights what is selected now, in one step. A write under way, or a newer action, wins. */
  const highlightSelection = async () => {
    const session = live.current;
    if (!session || saving.current) return;
    if (!await prepare() || session !== live.current) return;
    const draft = invocations.draft;
    if (!draft) { say("Select text first"); return; }
    // The selection is still there to try again; a draft kept here would only keep the tab awake.
    if (!await create() && invocations.draft === draft) { invocations.finish(draft); setReady(false); }
  };

  /** Removes the named highlights, or undoes the last removal: one write at a time, as `create`. */
  const change = async (request: "undo" | readonly string[]) => {
    const session = live.current;
    if (!session || saving.current) return;
    const epoch = ownerEpoch.current;
    const current = () => epoch === ownerEpoch.current && session === live.current && session.isCurrent();
    saving.current = true; setPending(true);
    try {
      const result = request === "undo" ? await session.undo() : await session.remove(request);
      if (!current() || !result) return;
      // A first load still under way is older than this.
      revision.current++;
      recordOwner.current = session; setRecords(result.records);
      say(result.warning ?? (request === "undo" ? result.changed ? "Highlight restored" : "Nothing to undo" : result.changed ? "Highlight removed" : ""));
    } catch {
      if (current()) say(failure(request === "undo" ? "Could not restore highlight" : "Could not remove highlight"));
    } finally {
      if (epoch === ownerEpoch.current) { saving.current = false; setPending(false); }
    }
  };
  /** The list's keys (bookmarkListKey). */
  const action = (name: string, ids: readonly string[] = []) => change(name === "undo" ? "undo" : ids);
  return { loaded: recordOwner.current === owner, records: recordOwner.current === owner ? records : emptyRecords, ready: ready && invocations.draft?.owner === owner, pending, feedback: notice.text, notice, say, prepare, create, highlightSelection, action, discard, invalidateInvocation };
}
