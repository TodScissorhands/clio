import type { SearchMatch, View } from "foliate-js/view.js";
import { getHighlightAppearance, getSearchAppearance } from "../reader/searchAppearance";

type Content = ReturnType<View["renderer"]["getContents"]>[number];
type Overlay = NonNullable<Content["overlayer"]>;
export type EpubMatch = SearchMatch & { index: number };
export type SearchMarks = { matches: readonly EpubMatch[]; active: number };

// Foliate ignores the pointer over a mark whose name starts like this.
const PREFIX = "foliate-search:";
const drawn = new WeakMap<Overlay, Map<string, boolean>>();

function rect(box: { left: number; top: number; width: number; height: number }, className: string) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  element.setAttribute("class", className);
  for (const [name, value] of Object.entries({ x: box.left, y: box.top, width: box.width, height: box.height })) element.setAttribute(name, String(value));
  return element;
}

/** The PDF reader's marks (Reader.css): a fill for every match, and under the current one a line. */
function draw(rects: readonly DOMRect[], active: boolean): SVGElement {
  const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
  group.setAttribute("class", `clio-search-match${active ? " clio-search-active" : ""}`);
  for (const box of rects) {
    if (!box.width || !box.height) continue;
    const fill = rect(box, "clio-search-fill");
    fill.setAttribute("rx", "1");
    fill.style.fill = active ? "var(--search-fill-active)" : "var(--search-fill)";
    fill.style.mixBlendMode = "var(--search-blend, multiply)";
    group.append(fill);
    if (!active) continue;
    const line = rect({ left: box.left, top: box.top + box.height - 1, width: box.width, height: 1 }, "clio-search-line");
    line.style.fill = "var(--search-boundary, #000)";
    line.style.shapeRendering = "crispEdges";
    group.append(line);
  }
  return group;
}

/** The colour under a chapter's text: its own background, or the page's. */
function backgroundOf(doc: Document, page: string): string {
  for (const element of [doc.body, doc.documentElement]) {
    const color = element && doc.defaultView?.getComputedStyle(element).backgroundColor;
    const parts = color?.match(/[\d.]+/g)?.map(Number);
    if (parts && parts.length >= 3 && (parts[3] ?? 1) > .5) return `#${parts.slice(0, 3).map(part => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
  }
  return page;
}

/** Draws `marks` over the chapters now loaded and removes every other mark; `null` removes them all. Saved highlights fit the page here too: this runs for each new chapter and theme. */
export function syncSearchMarks(view: View, marks: SearchMarks | null, page: string): void {
  for (const { doc, index, overlayer } of view.renderer?.getContents() ?? []) {
    if (!overlayer) continue;
    const ground = backgroundOf(doc, page);
    const highlight = getHighlightAppearance(ground);
    overlayer.element.style.setProperty("--highlight-opacity", highlight.opacity);
    overlayer.element.style.setProperty("--highlight-blend", highlight.blend);
    const have = drawn.get(overlayer) ?? new Map<string, boolean>();
    drawn.set(overlayer, have);
    const want = new Map<string, boolean>();
    marks?.matches.forEach((match, at) => {
      if (match.index === index) want.set(match.cfi, want.get(match.cfi) || at === marks.active);
    });
    for (const [cfi, active] of have) if (want.get(cfi) !== active) { overlayer.remove(PREFIX + cfi); have.delete(cfi); }
    if (!want.size) continue;
    const { boundary, blend } = getSearchAppearance(ground);
    overlayer.element.style.setProperty("--search-boundary", boundary);
    overlayer.element.style.setProperty("--search-blend", blend);
    for (const [cfi, active] of want) {
      if (have.has(cfi)) continue;
      let range: Range | null = null;
      try { range = view.resolveCFI(cfi).anchor(doc); } catch { /* not in this part of the chapter */ }
      if (!range) continue;
      overlayer.add(PREFIX + cfi, range, rects => draw(rects, active), { interactive: false });
      have.set(cfi, active);
    }
  }
}
