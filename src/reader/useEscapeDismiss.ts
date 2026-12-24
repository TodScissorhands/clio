import { useEffect, useRef } from "react";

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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [shown]);
}
