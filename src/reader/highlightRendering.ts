import type { View } from "foliate-js/view.js";
import { Overlayer } from "foliate-js/overlayer.js";
import { isHighlightRecord } from "./highlightAnchors";
import type { ReaderHighlightSession } from "./highlightSession";

const color = "#E5B94A";
const layerClass = "clio-persistent-highlights";

/** Paint only current text layers; cached geometry never survives a layout transition. */
export function mountPdfHighlights(root: HTMLElement, records: unknown[], owner: ReaderHighlightSession) {
  let disposed = false, frame = 0, generation = 0;
  const layers = new Set<HTMLElement>();
  const clear = () => { for (const layer of layers) layer.remove(); layers.clear(); };
  const schedule = () => {
    generation++;
    cancelAnimationFrame(frame);
    // Observer delivery must remain read-only: removing geometry can change
    // scrollbar layout and trigger another resize within the same delivery.
    frame = requestAnimationFrame(() => { clear(); void draw(generation); });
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
            width: `${rect.width}px`, height: `${rect.height}px`, background: color, pointerEvents: "none",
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
      if ((change.target as Element).closest?.(`.${layerClass}`)) return false;
      if (change.type === "attributes") return true;
      return ![...change.addedNodes, ...change.removedNodes].every(node => node instanceof Element && node.classList.contains(layerClass));
    });
    if (external) schedule();
  });
  observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class"] });
  const resize = new ResizeObserver(schedule);
  resize.observe(root);
  schedule();
  return () => { disposed = true; generation++; cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect(); clear(); };
}

/** Foliate owns geometry/reflow. This manager owns only namespaced, non-interactive marks. */
export function mountEpubHighlights(view: View, records: unknown[], owner: ReaderHighlightSession) {
  let disposed = false, frame = 0, epoch = 0;
  const installed = new Map<Overlayer, Set<string>>();
  const schedule = () => { epoch++; cancelAnimationFrame(frame); frame = requestAnimationFrame(() => void draw(epoch)); };
  const draw = async (ticket: number) => {
    if (disposed || !owner.isCurrent()) return;
    const active = new Set(view.renderer.getContents().flatMap(content => content.overlayer ? [content.overlayer] : []));
    for (const [layer, keys] of installed) if (!active.has(layer)) {
      for (const key of keys) layer.remove(key);
      installed.delete(layer);
    }
    for (const record of records.filter(isHighlightRecord)) {
      if (record.anchor.model !== "epub-cfi-range-v1") continue;
      const resolved = await owner.resolveVisible(record.anchor);
      if (disposed || ticket !== epoch || !owner.isCurrent()) return;
      const key = `clio-highlight:${record.id}`;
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
        }, { color, interactive: false });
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
  return () => {
    disposed = true; epoch++; cancelAnimationFrame(frame); resize.disconnect();
    view.removeEventListener("create-overlay", schedule); view.removeEventListener("load", schedule);
    for (const [layer, keys] of installed) for (const key of keys) layer.remove(key);
    installed.clear();
  };
}
