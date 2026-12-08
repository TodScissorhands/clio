import { useEffect, useRef, useState } from "react";
import type { ReaderHighlightSession } from "./highlightSession";
import { createHighlightInvocations } from "./highlightInvocation";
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
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const epoch = ++ownerEpoch.current, initialRevision = revision.current;
    invocations.ownerChanged(owner);
    recordOwner.current = null;
    saving.current = false;
    setReady(invocations.draft?.owner === owner); setPending(false); setRecords([]); setFeedback("");
    let retry: number | undefined;
    const current = () => epoch === ownerEpoch.current && live.current === owner;
    const load = async (attempt = 0) => {
      if (!owner || !current()) return;
      try {
        const result = await owner.list();
        if (current() && revision.current === initialRevision && result) {
          recordOwner.current = owner;
          setRecords(result.records);
        }
      } catch (error) {
        if (!current()) return;
        // Native EPUB readiness precedes shell commit; no file read has occurred yet.
        if (error === "Uncommitted EPUB session" && attempt < 100) {
          retry = window.setTimeout(() => void load(attempt + 1), 100);
        } else setFeedback("Highlights unavailable");
      }
    };
    void load();
    return () => { ownerEpoch.current++; clearTimeout(retry); };
  }, [owner]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 3000);
    return () => clearTimeout(timer);
  }, [feedback, owner]);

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

  const create = async (): Promise<boolean> => {
    const captured = invocations.draft;
    if (!captured || saving.current || captured.owner !== live.current) return false;
    const epoch = ownerEpoch.current, invocation = invocations.invocation;
    const finishDraft = () => { if (invocations.draft === captured) { invocations.finish(captured); setReady(false); } };
    const current = () => epoch === ownerEpoch.current && captured.owner === live.current && captured.owner.isCurrent();
    saving.current = true; revision.current++; setPending(true);
    try {
      // Listing is only duplicate suppression. Explicit add retains native malformed-file recovery.
      const existing = await captured.owner.list().catch(() => null);
      if (!current()) return false;
      if (existing) {
        recordOwner.current = captured.owner; setRecords(existing.records);
        if (existing.records.some(r => isHighlightRecord(r) && sameHighlightAnchor(r.anchor, captured.value.anchor))) {
          if (invocation === invocations.invocation) setFeedback("Already highlighted");
          finishDraft(); return invocation === invocations.invocation;
        }
      }
      const result = await captured.owner.add(captured.value);
      if (!current() || !result) return false;
      recordOwner.current = captured.owner; setRecords(result.records);
      if (invocation === invocations.invocation) setFeedback(result.warning ?? "Highlight saved");
      finishDraft();
      // An accepted save may update this owner, but must not dismiss a newer Index/search.
      return invocation === invocations.invocation;
    } catch {
      if (current() && invocation === invocations.invocation) setFeedback("Could not save highlight");
      return false;
    } finally {
      if (current()) { saving.current = false; setPending(false); }
    }
  };
  return { records: recordOwner.current === owner ? records : emptyRecords, ready: ready && invocations.draft?.owner === owner, pending, feedback, prepare, create, discard, invalidateInvocation };
}
