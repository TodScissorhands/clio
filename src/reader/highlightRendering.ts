import type { View } from "foliate-js/view.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { isHighlightRecord } from "./highlightAnchors";
import { HIGHLIGHT_HEX, highlightColor } from "./highlightColors";
import type { ReaderHighlightSession } from "./highlightSession";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/** `update` shows other records: what was painted stays until they are, so a new colour never blinks. */
export type HighlightPainter = { update(records: readonly unknown[]): void; dispose(): void };

/** Paints a reader's highlights while `owner` has the book. */
export function useHighlightPaint<T>(mount: (target: T, records: readonly unknown[], owner: ReaderHighlightSession) => HighlightPainter,
  target: RefObject<T | null>, records: readonly unknown[], owner: ReaderHighlightSession | null) {
  const painter = useRef<HighlightPainter | null>(null);
  useEffect(() => {
    if (!owner || !target.current) return;
    const mine = painter.current = mount(target.current, [], owner);
    return () => { painter.current = null; mine.dispose(); };
  }, [mount, target, owner]);
  useEffect(() => { painter.current?.update(records); }, [mount, target, owner, records]);
}
const layerClass = "clio-persistent-highlights";
/** What comes and goes in a page without moving its text: these marks, and what PDF.js draws a selection with. */
const notText = `.${layerClass}, .endOfContent, .selection`;

/** Paint only current text layers; cached geometry never survives a layout transition. */
export function mountPdfHighlights(root: HTMLElement, records: readonly unknown[], owner: ReaderHighlightSession): HighlightPainter {
  let disposed = false, frame = 0, generation = 0, stale = false;
  const layers = new Set<HTMLElement>();
  const clear = () => { for (const layer of layers) layer.remove(); layers.clear(); };
  /** `moved`: what is painted no longer fits the page. */
  const schedule = (moved = true) => {
    generation++;
    stale ||= moved;
    cancelAnimationFrame(frame);
    // Observer delivery must remain read-only: removing geometry can change
    // scrollbar layout and trigger another resize within the same delivery.
    frame = requestAnimationFrame(() => { if (stale) clear(); stale = false; void draw(generation); });
  };
  const draw = async (epoch: number) => {
    const next: { page: HTMLElement; layer: HTMLElement }[] = [];
    for (const record of records.filter(isHighlightRecord)) {
      const result = await owner.resolveVisible(record.anchor);
      if (disposed || epoch !== generation || !owner.isCurrent()) return;
      if (result.status !== "resolved") continue;
      for (const range of result.value) {
        const page = range.startContainer.parentElement?.closest<HTMLElement>(".page");
        if (!page || !root.contains(page)) continue;
        const layer = document.createElement("div");
        layer.className = layerClass;
        layer.dataset.highlightId = record.id;
        layer.setAttribute("aria-hidden", "true");
        Object.assign(layer.style, { position: "absolute", inset: "0", pointerEvents: "none", opacity: "var(--highlight-opacity, .24)", mixBlendMode: "var(--highlight-blend, normal)" });
        const bounds = page.getBoundingClientRect();
        for (const rect of range.getClientRects()) {
          if (!rect.width || !rect.height) continue;
          const mark = document.createElement("div");
          Object.assign(mark.style, {
            position: "absolute", left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`,
            width: `${rect.width}px`, height: `${rect.height}px`, background: HIGHLIGHT_HEX[highlightColor(record)], pointerEvents: "none",
          });
          layer.append(mark);
        }
        next.push({ page, layer });
      }
    }
    if (disposed || epoch !== generation || !owner.isCurrent()) return;
    clear();
    for (const { page, layer } of next) if (page.isConnected) { page.append(layer); layers.add(layer); }
  };
  const observer = new MutationObserver(changes => {
    const external = changes.some(change => {
      const target = change.target as Element;
      if (target.closest?.(notText)) return false;
      // PDF.js marks its text layer while something is selected, up to the key that ends it: no text moves.
      if (change.type === "attributes") return !(change.attributeName === "class" && target.classList.contains("textLayer"));
      return ![...change.addedNodes, ...change.removedNodes].every(node => node instanceof Element && node.matches(notText));
    });
    if (external) schedule();
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class"] });
  const resize = new ResizeObserver(() => schedule());
  resize.observe(root);
  schedule();
  return {
    update(next) { records = next; schedule(false); },
    dispose() { disposed = true; generation++; cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect(); clear(); },
  };
}

/** Foliate owns geometry/reflow. This manager owns only namespaced, non-interactive marks. */
export function mountEpubHighlights(view: View, records: readonly unknown[], owner: ReaderHighlightSession): HighlightPainter {
  let disposed = false, frame = 0, epoch = 0;
  const keyOf = (id: string) => `clio-highlight:${id}`;
  const installed = new Map<Overlayer, Set<string>>();
  const schedule = () => { epoch++; cancelAnimationFrame(frame); frame = requestAnimationFrame(() => void draw(epoch)); };
  const draw = async (ticket: number) => {
    if (disposed || !owner.isCurrent()) return;
    const active = new Set(view.renderer.getContents().flatMap(content => content.overlayer ? [content.overlayer] : []));
    for (const [layer, keys] of installed) if (!active.has(layer)) {
      for (const key of keys) layer.remove(key);
      installed.delete(layer);
    }
    const wanted = records.filter(isHighlightRecord), keys = new Set(wanted.map(record => keyOf(record.id)));
    for (const [layer, painted] of installed) for (const key of painted) if (!keys.has(key)) { layer.remove(key); painted.delete(key); }
    for (const record of wanted) {
      if (record.anchor.model !== "epub-cfi-range-v1") continue;
      const resolved = await owner.resolveVisible(record.anchor);
      if (disposed || ticket !== epoch || !owner.isCurrent()) return;
      const key = keyOf(record.id);
      for (const { doc, overlayer } of view.renderer.getContents()) {
        if (!overlayer) continue;
        overlayer.remove(key);
        if (resolved.status !== "resolved") continue;
        const range = resolved.value.find(candidate => candidate.startContainer.ownerDocument === doc);
        if (!range) continue;
        overlayer.add(key, range, (rects, options) => {
          const group = Overlayer.highlight(rects, options);
          group.style.opacity = "var(--highlight-opacity, .24)";
          group.style.mixBlendMode = "var(--highlight-blend, normal)";
          group.style.pointerEvents = "none";
          group.dataset.highlightId = record.id;
          return group;
        }, { color: HIGHLIGHT_HEX[highlightColor(record)], interactive: false });
        if (!installed.has(overlayer)) installed.set(overlayer, new Set());
        installed.get(overlayer)!.add(key);
      }
    }
  };
  view.addEventListener("create-overlay", schedule);
  view.addEventListener("load", schedule);
  const resize = new ResizeObserver(schedule);
  resize.observe(view);
  schedule();
  return {
    update(next) { records = next; schedule(); },
    dispose() {
      disposed = true; epoch++; cancelAnimationFrame(frame); resize.disconnect();
      view.removeEventListener("create-overlay", schedule); view.removeEventListener("load", schedule);
      for (const [layer, keys] of installed) for (const key of keys) layer.remove(key);
      installed.clear();
    },
  };
}
