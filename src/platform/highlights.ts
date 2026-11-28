import { invoke } from "@tauri-apps/api/core";
import type { HighlightAnchor } from "../reader/highlightAnchors";
/** Identity is derived natively from the lease, never from a caller-supplied path. */
export async function highlightTransaction(format: "pdf" | "epub", sessionId: string, current: () => boolean, draft?: { excerpt: string; anchor: HighlightAnchor }): Promise<{ records: unknown[]; changed: boolean; warning?: string | null } | null> {
  if (!current()) return null;
  const result = await invoke<{ records: unknown[]; changed: boolean; warning?: string | null }>(`${format}_highlights`, { sessionId, action: draft ? "add" : "list", draft: draft ?? null });
  return current() ? result : null;
}

/** Check the existing native lease without making capture depend on disk readability. */
export async function authorizeHighlightSession(format: "pdf" | "epub", sessionId: string, current: () => boolean): Promise<boolean> {
  if (!current()) return false;
  await invoke(`${format}_highlights`, { sessionId, action: "authorize", draft: null });
  return current();
}
