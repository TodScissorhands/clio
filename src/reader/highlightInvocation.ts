import type { CapturedHighlight, ReaderHighlightSession } from "./highlightSession";

type Owner = Pick<ReaderHighlightSession, "capture" | "isCurrent">;
export type HighlightDraft<O extends Owner = Owner> = { owner: O; value: CapturedHighlight };
export type PrepareOutcome =
  | { open: true; draft: boolean; reason?: string }
  | { open: false; reason: "superseded" };

/**
 * Index invocations and their highlight drafts, kept apart from the document owner.
 *
 * Only a newer UI action (another prepare, invalidate or discard) supersedes an
 * invocation. An owner change never does: it can only invalidate a draft. So a
 * request to open the Index is either honoured or replaced by a newer request,
 * never silently dropped.
 */
export function createHighlightInvocations<O extends Owner>(live: () => O | null) {
  let invocation = 0;
  let draft: HighlightDraft<O> | null = null;
  const usable = (owner: O) => owner === live() && owner.isCurrent();
  return {
    /** Identifies the current UI invocation; compare later to detect a newer one. */
    get invocation() { return invocation; },
    get draft() { return draft && usable(draft.owner) ? draft : null; },
    /** A newer UI action wins over any capture still in flight. */
    invalidate() { invocation++; },
    discard() { invocation++; draft = null; },
    /** Drops only a draft that belongs to another owner; in-flight invocations continue. */
    ownerChanged(owner: O | null) { if (draft && draft.owner !== owner) draft = null; },
    finish(value: HighlightDraft<O>) { if (draft === value) draft = null; },
    async prepare(): Promise<PrepareOutcome> {
      const mine = ++invocation, session = live();
      draft = null;
      if (!session) return { open: true, draft: false, reason: "No reader owner" };
      // capture() snapshots before its first asynchronous authorization boundary.
      const captured = await session.capture().catch(() => null);
      if (mine !== invocation) return { open: false, reason: "superseded" };
      if (!usable(session)) return { open: true, draft: false, reason: "Reader owner changed during capture" };
      if (!captured || captured.status !== "resolved") return { open: true, draft: false, reason: captured?.reason ?? "Capture failed" };
      draft = { owner: session, value: captured.value };
      return { open: true, draft: true };
    },
  };
}
