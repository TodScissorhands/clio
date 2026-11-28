import { invoke } from "@tauri-apps/api/core";

// Native leases can outlive a reader unmount. Keep their barrier in the main
// WebView so a later reader cannot overtake a failed outgoing retirement.
const retiring = new Set<string>();
let tail: Promise<void> = Promise.resolve();

export function flushBookmarkRetirements(): Promise<void> {
  const work = tail.catch(() => undefined).then(async () => {
    for (const sessionId of retiring) {
      await invoke("retire_pdf_bookmarks", { sessionId });
      retiring.delete(sessionId);
    }
  });
  tail = work;
  return work;
}

export function retireBookmarkSession(sessionId: string): Promise<void> {
  retiring.add(sessionId);
  return flushBookmarkRetirements();
}
