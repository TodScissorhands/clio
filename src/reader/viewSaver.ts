import type { ReaderSnapshotView } from "./snapshot";

/**
 * Saves how a book is shown when the reader changes it. The view a document
 * opened with is never written back, so opening saves nothing. One save runs
 * at a time and only the newest view waits; a failed save is logged and the
 * view on screen stays.
 */
export function createViewSaver(save: (key: string, view: ReaderSnapshotView) => Promise<unknown>) {
  let shown: { key: string; json: string } | null = null;
  let pending: { key: string; view: ReaderSnapshotView } | null = null;
  let saving: Promise<void> | null = null;
  const drain = async () => {
    while (pending) {
      const next = pending;
      pending = null;
      await save(next.key, next.view).catch((error: unknown) => console.warn("How this book is shown was not saved", error));
    }
    saving = null;
  };
  return {
    /** Book `key` opened showing `view`. */
    opened(key: string, view: ReaderSnapshotView) { shown = { key, json: JSON.stringify(view) }; },
    /** Book `key` shows `view` now: saved if that is a change. */
    changed(key: string, view: ReaderSnapshotView) {
      const json = JSON.stringify(view);
      if (shown?.key !== key || shown.json === json) return;
      shown = { key, json };
      pending = { key, view };
      saving ??= drain();
    },
    /** Settles once every change has been sent. */
    async flush() { while (saving) await saving; },
  };
}
