import { invoke } from "@tauri-apps/api/core";
import type { HighlightAnchor } from "../reader/highlightAnchors";
export type HighlightResult = { records: unknown[]; changed: boolean; warning?: string | null };
/** `undo` puts back what this session's last `delete` removed. */
export type HighlightRequest = { action: "list" | "undo" } | { action: "add"; draft: { excerpt: string; anchor: HighlightAnchor } } | { action: "delete"; ids: readonly string[] };
/** Identity is derived natively from the lease, never from a caller-supplied path. */
export async function highlightTransaction(format: "pdf" | "epub", sessionId: string, current: () => boolean, request: HighlightRequest = { action: "list" }): Promise<HighlightResult | null> {
  if (!current()) return null;
  const result = await invoke<HighlightResult>(`${format}_highlights`, { sessionId, action: request.action, draft: request.action === "add" ? request.draft : null,
    ...(request.action === "delete" ? { ids: request.ids } : {}) });
  return current() ? result : null;
}

/** Check the existing native lease without making capture depend on disk readability. */
export async function authorizeHighlightSession(format: "pdf" | "epub", sessionId: string, current: () => boolean): Promise<boolean> {
  if (!current()) return false;
  await invoke(`${format}_highlights`, { sessionId, action: "authorize", draft: null });
  return current();
}
