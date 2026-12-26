/**
 * A small sheet of text over the page (docs/DESIGN.md, Commands and focus):
 * flush bottom-left above the footer, or top-left when it would cover what it
 * is about. It takes no focus and moves nothing: the page, its selection and
 * the footer stay. It knows nothing of its content; the reader holds at most
 * one, and routes Escape and Enter to it (useReaderKeyboard).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { PositionLine } from "./PositionLine";

/** In the window's own pixels. */
export type PanelRect = { left: number; top: number; right: number; bottom: number };

type Props = {
  /** The text; null while there is no panel. Give each text its own `contentKey`: it starts at its top. */
  children: ReactNode;
  contentKey?: string | number;
  /** The dim last line, always in view. */
  lastLine: string;
  /** The largest height, as a share of the reading area. */
  maxShare: number;
  /** What the panel must not cover. */
  avoid?: PanelRect | null;
  /** What assistive technology hears in place of the whole text. */
  announce?: string;
  /** A press outside it in this window, or a resize. Presses inside a frame are the reader's to report. */
  onClose: () => void;
};

export function TextPanel({ children, contentKey, lastLine, maxShare, avoid, announce, onClose }: Props) {
  const layer = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null), text = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(false);
  const [line, setLine] = useState<{ top: number; height: number } | null>(null);
  const open = children != null && children !== false;
  const close = useRef(onClose);
  close.current = onClose;

  const measure = () => {
    const box = text.current;
    const next = box && box.scrollHeight > box.clientHeight + 1
      ? { top: box.scrollTop / box.scrollHeight, height: box.clientHeight / box.scrollHeight } : null;
    setLine(current => current?.top === next?.top && current?.height === next?.height ? current : next);
  };
  // Placed before it is painted: its size is the same in both places.
  useLayoutEffect(() => {
    const area = layer.current?.getBoundingClientRect(), box = panel.current;
    if (!open || !area || !box) return;
    const under = avoid && avoid.left < area.left + box.offsetWidth && avoid.bottom > area.bottom - box.offsetHeight;
    setTop(!!under);
    measure();
  }, [open, contentKey, avoid]);

  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => { if (!panel.current?.contains(event.target as Node)) close.current(); };
    const resize = () => close.current();
    document.addEventListener("pointerdown", press, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  // The live regions stay while the panel comes and goes, so what appears in them is announced: the text, or `announce` in its place.
  return <><div ref={layer} className="text-panel-layer" role="status" aria-live={announce === undefined ? "polite" : "off"} aria-atomic="true">
    {open && <div ref={panel} className="text-panel" data-place={top ? "top" : "bottom"} style={{ "--panel-share": maxShare } as CSSProperties}>
      <div className="text-panel-body">
        <div key={contentKey} ref={text} className="text-panel-text" onScroll={measure}>{children}</div>
        {line && <PositionLine line={line} />}
      </div>
      <div className="text-panel-keys" aria-hidden="true">{lastLine}</div>
    </div>}
  </div><div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{open && announce}</div></>;
}
