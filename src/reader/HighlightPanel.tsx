/**
 * The highlight colours by the selected text, in both readers (docs/DESIGN.md,
 * Commands and focus): `1` to `5`, and `d` for one word. It comes when the
 * selection is made, never lies over it, and goes with it. It takes no focus.
 */
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { sameSelection } from "./dictionary";
import type { SelectedText } from "./dictionary";
import { HIGHLIGHT_COLORS, HIGHLIGHT_HEX } from "./highlightColors";
import type { ReaderCommandId } from "./interactions";
import type { PanelRect } from "./TextPanel";

const GAP = 5, EDGE = 8;

/** Where a panel of this size goes: under the last selected line, else over the first; null when neither is free and in view. */
export function placeByLines(lines: readonly PanelRect[], size: { width: number; height: number }, area: PanelRect): { left: number; top: number } | null {
  const first = lines[0], last = lines[lines.length - 1];
  if (!first || !last) return null;
  for (const [line, top] of [[last, last.bottom + GAP], [first, first.top - GAP - size.height]] as const) {
    const middle = (line.left + line.right) / 2;
    if (middle < area.left || middle > area.right || line.bottom <= area.top || line.top >= area.bottom) continue;
    const left = Math.max(area.left + EDGE, Math.min(middle - size.width / 2, area.right - EDGE - size.width));
    if (top < area.top || top + size.height > area.bottom) continue;
    if (!lines.some(other => other.left < left + size.width && other.right > left && other.top < top + size.height && other.bottom > top)) return { left, top };
  }
  return null;
}

export type SelectionWatch = ReturnType<typeof createSelectionWatch>;

/** The selection once it is made: nothing while the pointer still draws it, or after `dismiss` until another is made. */
export function createSelectionWatch(read: () => SelectedText | null) {
  let current: SelectedText | null = null, dismissed: SelectedText | null = null, pressed = false, frame = 0;
  const listeners = new Set<() => void>();
  const set = (next: SelectedText | null) => { if (next !== current) { current = next; for (const listener of listeners) listener(); } };
  /** Reads it again, on the next frame: it changed, or the page moved under it. */
  const update = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const next = pressed ? null : read();
      if (!pressed && !sameSelection(next, dismissed)) dismissed = null;
      set(dismissed ? null : next);
    });
  };
  return {
    update,
    /** `signal` ends it with the document. */
    watch(doc: Document, signal: AbortSignal) {
      const options = { capture: true, signal };
      doc.addEventListener("selectionchange", update, options);
      doc.addEventListener("pointerdown", event => {
        if (event.button !== 0 || (event.target as Element | null)?.closest?.(".highlight-panel")) return;
        pressed = true;
        set(null);
      }, options);
      const released = () => { if (pressed) { pressed = false; update(); } };
      doc.addEventListener("pointerup", released, options);
      doc.addEventListener("pointercancel", released, options);
      // Let go where no one could tell.
      doc.addEventListener("pointermove", event => { if (!event.buttons) released(); }, options);
      signal.addEventListener("abort", () => { pressed = false; update(); }, { once: true });
    },
    /** Puts it away for this selection. False when none shows. */
    dismiss() {
      if (!current) return false;
      dismissed = current;
      set(null);
      return true;
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    current: () => current,
  };
}

/** One word, which the dictionary could have. */
const isWord = (text: string) => /^\S*\p{L}\S*$/u.test(text.trim());

export function HighlightPanel({ watch, shown, onRun }: { watch: SelectionWatch; shown: boolean; onRun: (command: ReaderCommandId) => void }) {
  const selection = useSyncExternalStore(watch.subscribe, watch.current);
  const layer = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const lines = shown ? selection?.lines : undefined;
  // Placed before it is painted.
  useLayoutEffect(() => {
    const area = layer.current?.getBoundingClientRect(), box = panel.current;
    setPlace(lines && area && box ? placeByLines(lines, { width: box.offsetWidth, height: box.offsetHeight }, area) : null);
  }, [lines]);
  useLayoutEffect(() => {
    window.addEventListener("resize", watch.update);
    return () => window.removeEventListener("resize", watch.update);
  }, [watch]);
  return <div ref={layer} className="text-panel-layer">
    {lines && <div ref={panel} className="highlight-panel" role="group" aria-label="Highlight color"
      style={place ?? { visibility: "hidden" }}
      // The page keeps its selection and the keyboard.
      onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()}>
      {HIGHLIGHT_COLORS.map((color, index) => <button key={color} type="button" tabIndex={-1} aria-label={`Highlight ${color}`}
        style={{ background: HIGHLIGHT_HEX[color] }} onClick={() => onRun(`highlight_${color}`)}>{index + 1}</button>)}
      {isWord(selection!.text) && <button type="button" tabIndex={-1} className="highlight-panel-word" aria-label="Definition"
        onClick={() => onRun("look_up_word")}><b>d</b>efinition</button>}
    </div>}
  </div>;
}
