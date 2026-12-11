import { useCallback, useMemo, useRef, useState } from "react";

/** The most places one reader remembers in each direction. */
export const NAVIGATION_HISTORY_LIMIT = 50;

/**
 * Back/forward over places a reader jumped from: a link, the contents, a
 * search, a bookmark, go to page, Home/End. Ordinary page turns are never
 * recorded. Pure and in memory: it belongs to one reader and one document.
 */
export type NavigationHistory<T> = {
  /** Call before a jump with the place being left; clears forward. */
  record(current: T): void;
  /** The place to go back to; `current` becomes the next forward place. */
  back(current: T): T | null;
  /** The place to go forward to; `current` becomes the next back place. */
  forward(current: T): T | null;
  clear(): void;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
};

export function createNavigationHistory<T>(
  same: (a: T, b: T) => boolean,
  limit = NAVIGATION_HISTORY_LIMIT,
): NavigationHistory<T> {
  const backStack: T[] = [];
  const forwardStack: T[] = [];
  const push = (stack: T[], entry: T) => {
    if (stack.length && same(stack[stack.length - 1]!, entry)) return;
    stack.push(entry);
    if (stack.length > limit) stack.splice(0, stack.length - limit);
  };
  // Entries equal to where the reader already is are skipped, not returned.
  const take = (stack: T[], current: T) => {
    while (stack.length) {
      const entry = stack.pop()!;
      if (!same(entry, current)) return entry;
    }
    return null;
  };
  return {
    record(current) {
      push(backStack, current);
      forwardStack.length = 0;
    },
    back(current) {
      const target = take(backStack, current);
      if (target !== null) push(forwardStack, current);
      return target;
    },
    forward(current) {
      const target = take(forwardStack, current);
      if (target !== null) push(backStack, current);
      return target;
    },
    clear() {
      backStack.length = 0;
      forwardStack.length = 0;
    },
    get canGoBack() { return backStack.length > 0; },
    get canGoForward() { return forwardStack.length > 0; },
  };
}

/** A NavigationHistory that re-renders its owner when Back/Forward availability changes. */
export function useNavigationHistory<T>(same: (a: T, b: T) => boolean) {
  const historyRef = useRef<NavigationHistory<T> | null>(null);
  historyRef.current ??= createNavigationHistory(same);
  const history = historyRef.current;
  const [available, setAvailable] = useState({ back: false, forward: false });
  const sync = useCallback(() => {
    const next = { back: history.canGoBack, forward: history.canGoForward };
    setAvailable(current => current.back === next.back && current.forward === next.forward ? current : next);
  }, [history]);
  const record = useCallback((current: T) => { history.record(current); sync(); }, [history, sync]);
  const back = useCallback((current: T) => { const target = history.back(current); sync(); return target; }, [history, sync]);
  const forward = useCallback((current: T) => { const target = history.forward(current); sync(); return target; }, [history, sync]);
  const clear = useCallback(() => { history.clear(); sync(); }, [history, sync]);
  return useMemo(() => ({ record, back, forward, clear, canGoBack: available.back, canGoForward: available.forward }),
    [record, back, forward, clear, available]);
}
