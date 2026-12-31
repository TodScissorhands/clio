import { invoke } from "@tauri-apps/api/core";
import type { HighlightAnchor } from "../reader/highlightAnchors";
import type { HighlightColor } from "../reader/highlightColors";
/** `undid`: what an `undo` was about. */
export type HighlightResult = { records: unknown[]; changed: boolean; undid?: "delete" | "color" | null; warning?: string | null };
/**
 * `add` without a colour takes the last one picked; on a passage that has its
 * highlight, a colour becomes that highlight's. `undo` takes back this
 * session's last colour change, then its last `delete`.
 */
export type HighlightRequest = { action: "list" | "undo" } | { action: "add"; draft: { excerpt: string; anchor: HighlightAnchor; color?: HighlightColor } } | { action: "color"; ids: readonly string[]; color: HighlightColor } | { action: "delete"; ids: readonly string[] };
/** Identity is derived natively from the lease, never from a caller-supplied path. */
export async function highlightTransaction(format: "pdf" | "epub", sessionId: string, current: () => boolean, request: HighlightRequest = { action: "list" }): Promise<HighlightResult | null> {
  if (!current()) return null;
  const result = await invoke<HighlightResult>(`${format}_highlights`, { sessionId, action: request.action, draft: request.action === "add" ? request.draft : request.action === "color" ? { color: request.color } : null,
    ...(request.action === "delete" || request.action === "color" ? { ids: request.ids } : {}) });
  return current() ? result : null;
}

/** Check the existing native lease without making capture depend on disk readability. */
export async function authorizeHighlightSession(format: "pdf" | "epub", sessionId: string, current: () => boolean): Promise<boolean> {
  if (!current()) return false;
  await invoke(`${format}_highlights`, { sessionId, action: "authorize", draft: null });
  return current();
}
