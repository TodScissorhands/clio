import { useEffect, useRef } from "react";

let shownErrors = 0;

/** Whether an error banner is up: Escape is its, before the search marks'. */
export const escapeDismisses = (): boolean => shownErrors > 0;

/**
 * Escape dismisses an error banner while it is up, over a PDF, an EPUB tab
 * and the idle screen. Whatever takes Escape first keeps it (the palette, an
 * editor, the Ctrl+Tab previews): they prevent the event's default.
 */
export function useEscapeDismiss(shown: boolean, dismiss: () => void): void {
  const latest = useRef(dismiss);
  latest.current = dismiss;
  useEffect(() => {
    if (!shown) return;
    shownErrors++;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => { shownErrors--; window.removeEventListener("keydown", onKeyDown); };
  }, [shown]);
}
