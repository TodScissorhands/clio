import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ReaderSnapshotView } from "../reader/snapshot";

/** How the PDF at `path` was last shown, unchecked (parseReaderView); null when unknown or unreadable. */
export async function loadReadingView(path: string): Promise<unknown> {
  if (!isTauri()) return null;
  return invoke<unknown>("load_reading_view", { path }).catch(() => null);
}

export async function saveReadingView(path: string, view: ReaderSnapshotView): Promise<void> {
  if (!isTauri()) return;
  await invoke("save_reading_view", { path, view });
}
