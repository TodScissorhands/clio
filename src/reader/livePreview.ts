/**
 * Live preview (docs/DESIGN.md, Commands and focus): in the Theme, Idle screen
 * and Colors lists the arrow keys show each choice; Enter or a click keeps it.
 *
 * What is shown is kept apart from what is saved, and belongs to one list with
 * one filter. Leaving that list in any way (Back, closing, another tab, typing)
 * is what ends it, so no way out can forget to put the old choice back. Nothing
 * here saves.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { previewIdleSettings } from "../settings/globalSettings";
import type { IdlePreview } from "../settings/globalSettings";

/** The bar's right side in a list that previews. */
export const PREVIEW_LIST_KEYS = "↵ keep · esc put back";

const PREVIEW_SCREENS: ReadonlySet<string> = new Set(["theme", "idle", "idle_colors"]);

/** The list that previews now, with its filter; null when none is open. */
export function previewList(open: boolean, screen: string, query: string): string | null {
  return open && PREVIEW_SCREENS.has(screen) ? `${screen}|${query}` : null;
}

export type Previewed<T> = { list: string; value: T };

/** What is shown in place of the saved choice: only what was shown in the list open now. */
export function shownIn<T>(previewed: Previewed<T> | null, list: string | null): T | null {
  return previewed && previewed.list === list ? previewed.value : null;
}

const running = new Set<() => void>();

/**
 * Puts back what is saved, on screen at once: before a tab key acts, so the
 * pictures it takes of the page never have a colour that was only shown.
 */
export function endLivePreviews(): void {
  if (running.size) flushSync(() => { for (const end of [...running]) end(); });
}

/** The choice shown in `list` (previewList), and how to show another (null: what is saved). */
export function useLivePreview<T>(list: string | null): [shown: T | null, show: (value: T | null) => void] {
  const [previewed, setPreviewed] = useState<Previewed<T> | null>(null);
  const shown = shownIn(previewed, list);
  // Its list was left: it must not come back with it.
  useLayoutEffect(() => { if (previewed && previewed.list !== list) setPreviewed(null); }, [previewed, list]);
  useLayoutEffect(() => {
    if (!previewed) return;
    const end = () => setPreviewed(null);
    running.add(end);
    return () => { running.delete(end); };
  }, [previewed]);
  const show = useCallback((value: T | null) => setPreviewed(value === null || list === null ? null : { list, value }), [list]);
  return [shown, show];
}

/** useLivePreview for the idle lists: the shell's art and chrome follow it (previewIdleSettings). */
export function useIdlePreview(list: string | null): (value: IdlePreview | null) => void {
  const [shown, show] = useLivePreview<IdlePreview>(list);
  // Only the reader that shows something ends it: other tabs' readers are mounted too.
  const showing = useRef(false);
  useLayoutEffect(() => {
    if (!shown && !showing.current) return;
    showing.current = !!shown;
    previewIdleSettings(shown);
  }, [shown]);
  useEffect(() => () => { if (showing.current) { showing.current = false; previewIdleSettings(null); } }, []);
  return show;
}
