import { useEffect, useRef, useState } from "react";
import type { CapturedHighlight, ReaderHighlightSession } from "./highlightSession";
import { isHighlightRecord, sameHighlightAnchor } from "./highlightAnchors";

const emptyRecords: unknown[] = [];

/** Draft lifetime follows an Index invocation; accepted saves follow the document owner. */
export function useHighlights(owner: ReaderHighlightSession | null) {
  const live = useRef(owner);
  live.current = owner;
  const draft = useRef<{ owner: ReaderHighlightSession; value: CapturedHighlight } | null>(null);
  const recordOwner = useRef<ReaderHighlightSession | null>(null);
  const draftEpoch = useRef(0), ownerEpoch = useRef(0), revision = useRef(0);
  const saving = useRef(false);
  const [records, setRecords] = useState<unknown[]>([]);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState("");

  useEffect(() => {
    const epoch = ++ownerEpoch.current, initialRevision = revision.current;
    draftEpoch.current++;
    draft.current = null;
    recordOwner.current = null;
    saving.current = false;
    setReady(false); setPending(false); setRecords([]); setFeedback("");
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
    return () => { ownerEpoch.current++; draftEpoch.current++; draft.current = null; clearTimeout(retry); };
  }, [owner]);

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(""), 3000);
    return () => clearTimeout(timer);
  }, [feedback, owner]);

  const discard = () => { draftEpoch.current++; draft.current = null; setReady(false); };
  // Retire the UI invocation independently from its document/session owner.
  // Pending writes may still update records, but cannot complete the old UI.
  const invalidateInvocation = () => { draftEpoch.current++; };
  const prepare = async () => {
    const epoch = ++draftEpoch.current, session = live.current;
    draft.current = null; setReady(false);
    if (!session) return live.current === null;
    // capture() snapshots before its first asynchronous authorization boundary.
    const captured = await session.capture();
    if (epoch !== draftEpoch.current || session !== live.current || !session.isCurrent()) return false;
    if (captured.status === "resolved") {
      draft.current = { owner: session, value: captured.value };
      setReady(true);
    }
    return true;
  };

  const create = async (): Promise<boolean> => {
    const captured = draft.current;
    if (!captured || saving.current || captured.owner !== live.current) return false;
    const epoch = ownerEpoch.current, invocation = draftEpoch.current;
    const finishDraft = () => { if (draft.current === captured) { draft.current = null; setReady(false); } };
    const current = () => epoch === ownerEpoch.current && captured.owner === live.current && captured.owner.isCurrent();
    saving.current = true; revision.current++; setPending(true);
    try {
      // Listing is only duplicate suppression. Explicit add retains native malformed-file recovery.
      const existing = await captured.owner.list().catch(() => null);
      if (!current()) return false;
      if (existing) {
        recordOwner.current = captured.owner; setRecords(existing.records);
        if (existing.records.some(r => isHighlightRecord(r) && sameHighlightAnchor(r.anchor, captured.value.anchor))) {
          if (invocation === draftEpoch.current) setFeedback("Already highlighted");
          finishDraft(); return invocation === draftEpoch.current;
        }
      }
      const result = await captured.owner.add(captured.value);
      if (!current() || !result) return false;
      recordOwner.current = captured.owner; setRecords(result.records);
      if (invocation === draftEpoch.current) setFeedback(result.warning ?? "Highlight saved");
      finishDraft();
      // An accepted save may update this owner, but must not dismiss a newer Index/search.
      return invocation === draftEpoch.current;
    } catch {
      if (current() && invocation === draftEpoch.current) setFeedback("Could not save highlight");
      return false;
    } finally {
      if (current()) { saving.current = false; setPending(false); }
    }
  };
  return { records: recordOwner.current === owner ? records : emptyRecords, ready: ready && draft.current?.owner === owner, pending, feedback, prepare, create, discard, invalidateInvocation };
}
