/**
 * The highlight colours by the selected text, in both readers (docs/DESIGN.md,
 * Colour panel): `1` to `5`, on the leaves of an olive branch, and `d` for one
 * word in the footer. They come when the selection is made and go with it. The
 * branch never lies over the selection and takes no focus.
 */
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, SyntheticEvent } from "react";
import { sameSelection } from "./dictionary";
import type { SelectedText } from "./dictionary";
import { BRANCH_BOX, COLOR_LEAVES, FADE_WIDTHS, LEAF, LEAF_SHADE, SILVER_LEAVES, STEM } from "./highlightBranch";
import { HIGHLIGHT_COLORS, HIGHLIGHT_HEX } from "./highlightColors";
import type { ReaderCommandId } from "./interactions";
import { getSearchAppearance } from "./searchAppearance";
import type { PanelRect } from "./TextPanel";

const GAP = 5, EDGE = 8;

/** Where a panel of this size goes: under the last selected line, else over the first, within the sides of its `page`; null when neither is free and in view. */
export function placeByLines(lines: readonly PanelRect[], size: { width: number; height: number }, area: PanelRect, page: PanelRect = area): { left: number; top: number } | null {
  const first = lines[0], last = lines[lines.length - 1];
  if (!first || !last) return null;
  // On the page itself, where it is wide enough.
  const from = Math.max(area.left, page.left) + EDGE, to = Math.min(area.right, page.right) - EDGE;
  const [start, end] = to - from >= size.width ? [from, to] : [area.left + EDGE, area.right - EDGE];
  for (const [line, top] of [[last, last.bottom + GAP], [first, first.top - GAP - size.height]] as const) {
    const middle = (line.left + line.right) / 2;
    if (middle < area.left || middle > area.right || line.bottom <= area.top || line.top >= area.bottom) continue;
    const left = Math.max(start, Math.min(middle - size.width / 2, end - size.width));
    if (top < area.top || top + size.height > area.bottom) continue;
    if (!lines.some(other => other.left < left + size.width && other.right > left && other.top < top + size.height && other.bottom > top)) return { left, top };
  }
  return null;
}

export type SelectionWatch = ReturnType<typeof createSelectionWatch>;

/** The selection once it is made: nothing while the pointer still draws it, or after `dismiss` until another is made. */
export function createSelectionWatch(read: () => SelectedText | null) {
  let current: SelectedText | null = null, dismissed: SelectedText | null = null, pressed = false, panelShown = false, frame = 0;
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
        if (event.button !== 0 || (event.target as Element | null)?.closest?.(".highlight-panel, .status-key")) return;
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
    /** The panel found a place, or not (HighlightPanel). */
    placed(shown: boolean) { panelShown = shown; },
    /** Puts it away for this selection. False when nothing of it was to be seen (scrolled away), so Escape does its next job. */
    dismiss() {
      if (!current) return false;
      const seen = panelShown || wordInView(current);
      dismissed = current;
      set(null);
      return seen;
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    current: () => current,
  };
}

/** One word, which the dictionary could have. */
const isWord = (text: string) => /^\S*\p{L}\S*$/u.test(text.trim());

const pageKept = { onPointerDown: (event: SyntheticEvent) => event.preventDefault(), onMouseDown: (event: SyntheticEvent) => event.preventDefault() };

/** The page under the selection: its colour, which the words by the branch fade into, and its sides where the window shows more than the page. */
export type SelectedPage = { ground: string; box?: PanelRect };

export function HighlightPanel({ watch, shown, page, onRun }: { watch: SelectionWatch; shown: boolean; page: () => SelectedPage; onRun: (command: ReaderCommandId) => void }) {
  const selection = useSyncExternalStore(watch.subscribe, watch.current);
  const layer = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const lines = shown ? selection?.lines : undefined;
  const under = lines && page();
  // Placed before it is painted.
  useLayoutEffect(() => {
    const area = layer.current?.getBoundingClientRect(), box = panel.current;
    const next = lines && area && box ? placeByLines(lines, { width: box.offsetWidth, height: box.offsetHeight }, area, under?.box) : null;
    setPlace(next);
    watch.placed(next !== null);
  }, [lines, watch]);
  useLayoutEffect(() => {
    window.addEventListener("resize", watch.update);
    return () => window.removeEventListener("resize", watch.update);
  }, [watch]);
  const silver = SILVER_LEAVES.map(({ transform }) => <path key={transform} d={LEAF} transform={transform} />);
  return <div ref={layer} className="text-panel-layer">
    {lines && <div ref={panel} className="highlight-panel" role="group" aria-label="Highlight color"
      style={{ ...(place ?? { visibility: "hidden" }), ["--page-ground" as string]: under!.ground,
        // Darker on a light page, where the icon's own silver would be lost.
        ["--silver" as string]: getSearchAppearance(under!.ground).blend === "multiply" ? "#7d8a86" : "#929d9a" }}
      // The page keeps its selection and the keyboard.
      {...pageKept}>
      <svg viewBox={BRANCH_BOX}>
        {/* Wide to narrow, each thinly over the last. Not a blur: its first use in a book holds WebKitGTK for most of a second. */}
        {FADE_WIDTHS.map((width, at) => <g key={width} className="highlight-branch-fade" aria-hidden="true" strokeWidth={width} opacity={at < FADE_WIDTHS.length - 1 ? 0.3 : 1}>
          <path className="highlight-stem" d={STEM} />{silver}{COLOR_LEAVES.map(({ transform }) => <path key={transform} d={LEAF} transform={transform} />)}
        </g>)}
        <path className="highlight-stem" d={STEM} aria-hidden="true" /><g className="highlight-silver" aria-hidden="true">{silver}</g>
        {HIGHLIGHT_COLORS.map((color, index) => {
          const { transform, number } = COLOR_LEAVES[index]!;
          return <g key={color} className="highlight-leaf" role="button" aria-label={`Highlight ${color}`} data-color={color}
            style={{ "--leaf": HIGHLIGHT_HEX[color] } as CSSProperties} onClick={() => onRun(`highlight_${color}`)}>
            <path d={LEAF} transform={transform} /><path className="highlight-leaf-shade" d={LEAF_SHADE} transform={transform} />
            <text x={number.x} y={number.y}>{index + 1}</text>
          </g>;
        })}
      </svg>
    </div>}
  </div>;
}

/** Not turned or scrolled away. */
const inView = (line: PanelRect) => line.right > 0 && line.left < window.innerWidth && line.bottom > 0 && line.top < window.innerHeight;
/** One word in view: the footer shows `definition` for it. */
const wordInView = (selection: SelectedText) => isWord(selection.text) && selection.lines.some(inView);

/** Whether one word is selected, in view, that `d` would look up, for the footer. */
export function useSelectedWord(watch: SelectionWatch): boolean {
  const read = () => { const selection = watch.current(); return !!selection && wordInView(selection); };
  return useSyncExternalStore(watch.subscribe, read);
}

/** The footer's `definition`, while one word is selected: the key `d`, or a click. */
export function DefinitionKey({ watch, shown, onRun }: { watch: SelectionWatch; shown: boolean; onRun: () => void }) {
  return useSelectedWord(watch) && shown
    ? <button type="button" className="status-key" tabIndex={-1} aria-live="off" aria-label="Definition (d)" {...pageKept} onClick={onRun}><b>d</b>efinition</button> : null;
}
