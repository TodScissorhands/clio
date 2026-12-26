/**
 * The chrome's colour (docs/DESIGN.md, Document tabs): the hue of the book on
 * screen, or with no book, or a book without a colour, the idle screen's
 * metal. It changes in the same frame as the page it belongs to.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { chromeVariables, isHue } from "../ambient/core/coverHue";
import { currentIdlePreview, shownIdleSettings, subscribeShownIdleSettings } from "../settings/globalSettings";
import type { TabId } from "./tabs";

/** Each tab's hue (null: its book has none), kept in memory with the tab, asleep too. */
export type BookHues = ReadonlyMap<TabId, number | null>;

export function useBookHues(): [hues: BookHues, setHue: (id: TabId, hue: number | null) => void] {
  const [hues, setHues] = useState<BookHues>(() => new Map());
  // A tab's hue is set once: a reader that woke finds the same one again. A replaced document is another tab.
  const setHue = useCallback((id: TabId, hue: number | null) => {
    if (hue !== null && !isHue(hue)) return;
    setHues(hues => hues.has(id) ? hues : new Map(hues).set(id, hue));
  }, []);
  return [hues, setHue];
}

/**
 * What the shell has on screen: tab `id` (null: no book), and whether its page
 * is there yet. While it is not, the page before still is, or the idle art.
 */
export type OnScreen = { id: TabId | null; drawn: boolean };

/** The hue to show, given the one shown now: it waits for the page, and for a hue that is still worked out, so it changes once. */
export function hueOnScreen(screen: OnScreen, hues: BookHues, last: number | null): number | null {
  if (!screen.drawn) return last;
  if (screen.id === null) return null;
  const hue = hues.get(screen.id);
  return hue === undefined ? last : hue;
}

/** The chrome's CSS variables for what is on screen. A Colors choice being shown is seen over a book too. */
export function useChromeVariables(screen: OnScreen, hues: BookHues): Record<string, string> {
  const idle = () => ({ metal: shownIdleSettings().theme as string, over: !!currentIdlePreview()?.metal });
  const [{ metal, over }, setIdle] = useState(idle);
  useEffect(() => { setIdle(idle()); return subscribeShownIdleSettings(() => setIdle(idle())); }, []);
  const last = useRef<number | null>(null);
  const hue = hueOnScreen(screen, hues, last.current);
  useLayoutEffect(() => { last.current = hue; });
  return useMemo(() => chromeVariables(over ? null : hue, metal), [over, hue, metal]);
}
