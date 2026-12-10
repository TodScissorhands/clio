// Saves a session reader's EPUB preferences through its own session (roadmap
// item 10C). Rust serves each command on its own thread, so overlapping saves
// could land out of order: one save is in flight at a time and only the newest
// value waits. A failed save is logged; the reader keeps the value it shows.
import { invoke } from "@tauri-apps/api/core";
import type { EpubPreferences } from "./preferences";

type Save = (sessionId: string, preferences: EpubPreferences) => Promise<unknown>;
const tauriSave: Save = (sessionId, preferences) => invoke("save_epub_session_preferences", { sessionId, preferences });

let pending: { sessionId: string; preferences: EpubPreferences } | null = null;
let saving: Promise<void> | null = null;

export function persistSessionPreferences(sessionId: string, preferences: EpubPreferences, save: Save = tauriSave): void {
  pending = { sessionId, preferences };
  if (saving) return;
  saving = (async () => {
    for (;;) {
      const next = pending;
      // Cleared in the same turn as the last check, so a value queued after it
      // always starts a new drain.
      if (!next) { saving = null; return; }
      pending = null;
      await save(next.sessionId, next.preferences)
        .catch((error: unknown) => console.warn("EPUB preferences were not saved; kept for this reader", error));
    }
  })();
}

/** Tests only: settles once every queued save has been sent. */
export async function settledSessionPreferenceSaves(): Promise<void> {
  while (saving) await saving;
}
