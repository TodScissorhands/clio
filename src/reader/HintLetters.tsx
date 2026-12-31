/**
 * The letters over the links in view, the same in both readers
 * (docs/DESIGN.md, Contents, links and back/forward). They take no pointer
 * input and no focus, and are no overlay: the footer stays whose it is.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hintLabels, hintStep, isBareModifier, MAX_HINTS, placeHints } from "./linkHints";
import type { HintPage } from "./linkHints";
import { isKeyRepeat } from "./interactions";

type Showing = HintPage & { labels: string[]; typed: string };

function Letters({ showing }: { showing: Showing }) {
  const layer = useRef<HTMLDivElement>(null);
  const { labels, links, area, typed } = showing;
  // Every size is read, then every place written, before the first paint.
  useLayoutEffect(() => {
    const boxes = [...layer.current!.children] as HTMLElement[];
    const sizes = boxes.map(box => ({ width: box.offsetWidth, height: box.offsetHeight }));
    placeHints(links.slice(0, labels.length), sizes, area).forEach((at, index) => { boxes[index]!.style.transform = `translate(${Math.round(at.left)}px, ${Math.round(at.top)}px)`; });
  }, [links, labels, area]);
  return <div ref={layer} className="link-hints" aria-hidden="true">
    {labels.map(label => <span key={label} className="link-hint" hidden={!label.startsWith(typed)}>
      {typed && <span className="link-hint-typed">{typed}</span>}{label.slice(typed.length)}</span>)}
  </div>;
}

/**
 * `none`: said when there is nothing to follow. What `show` draws is kept in a
 * ref too: a letter typed right after `f` comes before the next render.
 */
export function useLinkHints(none: () => void) {
  const current = useRef<Showing | null>(null);
  const waiting = useRef<object | null>(null);
  // Keys the letters took and that are still down: their repeats do nothing.
  const taken = useRef(new Set<string>());
  const [showing, setShowing] = useState<Showing | null>(null);
  const sayNone = useRef(none);
  sayNone.current = none;

  const set = useCallback((next: Showing | null) => { if (current.current !== next) { current.current = next; setShowing(next); } }, []);
  /** Takes the letters away, and forgets those on their way unless the page they wait for is what moved (`keepWaiting`). */
  const drop = useCallback((keepWaiting = false) => {
    if (!keepWaiting) waiting.current = null;
    set(null);
  }, [set]);
  /** Puts letters on what `read` finds: at once, or after `settled` when the page is not at rest yet. */
  const show = useCallback((read: () => HintPage | null, settled: Promise<unknown> | null = null) => {
    drop();
    const present = () => {
      const page = read();
      if (!page) return;
      if (!page.links.length) { sayNone.current(); return; }
      set({ ...page, labels: hintLabels(Math.min(page.links.length, MAX_HINTS)), typed: "" });
    };
    if (!settled) { present(); return; }
    const token = waiting.current = {};
    void settled.then(() => { if (waiting.current === token) { waiting.current = null; present(); } });
  }, [drop, set]);

  /** A key, before anything else sees it: true when it was the letters' own, and is done with. */
  const key = useCallback((event: KeyboardEvent): boolean => {
    const code = event.code || event.key;
    if (isKeyRepeat(event)) { if (taken.current.has(code)) return true; }
    else taken.current.delete(code);
    const now = current.current;
    if (!now) {
      // The key held since it asked for the letters is not another key.
      if (waiting.current && !isBareModifier(event) && !isKeyRepeat(event)) waiting.current = null;
      return false;
    }
    const step = hintStep(now.labels, now.typed, event);
    if (step.kind === "leave") { drop(); return false; }
    // Shift, Ctrl and Caps Lock alone are the tab lists' to see.
    if (isBareModifier(event)) return false;
    taken.current.add(code);
    if (isKeyRepeat(event)) return true;
    if (step.kind === "typed") set({ ...now, typed: step.typed });
    else if (step.kind === "close") drop();
    else if (step.kind === "pick") { drop(); now.links[step.index]!.follow(); }
    return true;
  }, [drop, set]);

  /** Takes the letters away on a press, a wheel or a lost focus in `target`'s window: the reader's own, or a frame of its book. */
  const watch = useCallback((target: Document) => {
    const view = target.defaultView;
    const gone = () => drop();
    // Focus moving into a frame of the book blurs the window too, and is no loss.
    const blurred = () => { if (!document.hasFocus()) drop(); };
    for (const name of ["pointerdown", "wheel", "touchstart"]) target.addEventListener(name, gone, { capture: true, passive: true });
    view?.addEventListener("blur", blurred);
    return () => {
      for (const name of ["pointerdown", "wheel", "touchstart"]) target.removeEventListener(name, gone, true);
      view?.removeEventListener("blur", blurred);
    };
  }, [drop]);
  useEffect(() => {
    const unwatch = watch(document), gone = () => drop(), hidden = () => { if (document.hidden) drop(); };
    window.addEventListener("resize", gone);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      unwatch(); drop();
      window.removeEventListener("resize", gone);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, [watch, drop]);

  const count = showing?.links.length ?? 0;
  const element = <>
    <div className="visually-hidden" role="status">{count ? `${count} link${count === 1 ? "" : "s"}` : ""}</div>
    {showing && <Letters showing={showing} />}
  </>;
  return { ...useMemo(() => ({ show, drop, key, watch, shown: () => current.current }), [show, drop, key, watch]), element, showing: !!showing };
}
