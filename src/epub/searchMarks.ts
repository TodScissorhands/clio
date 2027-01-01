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

type Box = { left: number; top: number; width: number; height: number };
/** The PDF reader's marks (Reader.css): a fill for every match, and under the current one a line. */
function draw(rects: readonly Box[], active: boolean, lined = active): SVGElement {
  const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
  group.setAttribute("class", `clio-search-match${active ? " clio-search-active" : ""}`);
  for (const box of rects) {
    if (!box.width || !box.height) continue;
    const fill = rect(box, "clio-search-fill");
    fill.setAttribute("rx", "1");
    fill.style.fill = active ? "var(--search-fill-active)" : "var(--search-fill)";
    fill.style.mixBlendMode = "var(--search-blend, multiply)";
    group.append(fill);
    if (!lined) continue;
    const line = rect({ left: box.left, top: box.top + box.height - 1, width: box.width, height: 1 }, "clio-search-line");
    line.style.fill = "var(--search-boundary, #000)";
    line.style.shapeRendering = "crispEdges";
    group.append(line);
  }
  return group;
}

/** The colour under a chapter's text: its own background, or the page's. */
export function backgroundOf(doc: Document, page: string): string {
  for (const element of [doc.body, doc.documentElement]) {
    const color = element && doc.defaultView?.getComputedStyle(element).backgroundColor;
    const parts = color?.match(/[\d.]+/g)?.map(Number);
    if (parts && parts.length >= 3 && (parts[3] ?? 1) > .5) return `#${parts.slice(0, 3).map(part => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
  }
  return page;
}

/** Sets how marks sit on the colour under this chapter's text; true on a dark one. */
function setBlend(overlayer: Overlay, ground: string): boolean {
  const { boundary, blend } = getSearchAppearance(ground);
  overlayer.element.style.setProperty("--search-boundary", boundary);
  overlayer.element.style.setProperty("--search-blend", blend);
  return blend === "soft-light";
}

const NOTE_MARK = `${PREFIX}note-mark`;
/** How far the fill reaches past the mark, which is often one raised number. */
const NOTE_MARK_EDGE = 2;
const noteMarkOn = new WeakMap<View, Overlay>();

/** Boxes that overlap as the one around them: a fill twice over would be darker. */
function joined(rects: readonly DOMRect[]): Box[] {
  const boxes: Box[] = [];
  for (const rect of rects) {
    if (!rect.width || !rect.height) continue;
    let box: Box = { left: rect.left - NOTE_MARK_EDGE, top: rect.top - NOTE_MARK_EDGE, width: rect.width + 2 * NOTE_MARK_EDGE, height: rect.height + 2 * NOTE_MARK_EDGE };
    for (let at = 0; at < boxes.length; at++) {
      const other = boxes[at]!;
      if (box.left >= other.left + other.width || box.left + box.width <= other.left || box.top >= other.top + other.height || box.top + box.height <= other.top) continue;
      const left = Math.min(box.left, other.left), top = Math.min(box.top, other.top);
      box = { left, top, width: Math.max(box.left + box.width, other.left + other.width) - left, height: Math.max(box.top + box.height, other.top + other.height) - top };
      boxes.splice(at, 1);
      at = -1;
    }
    boxes.push(box);
  }
  return boxes;
}

/** Fills the mark whose note is open, as the current match without its line; `null`: none. The book's document is not touched. */
export function syncNoteMark(view: View, link: Element | null, page: string): void {
  noteMarkOn.get(view)?.remove(NOTE_MARK);
  noteMarkOn.delete(view);
  const content = link && view.renderer?.getContents().find(({ doc }) => doc === link.ownerDocument);
  if (!link || !content?.overlayer) return;
  const dark = setBlend(content.overlayer, backgroundOf(content.doc, page));
  const range = content.doc.createRange();
  range.selectNodeContents(link);
  content.overlayer.add(NOTE_MARK, range, rects => {
    const group = draw(joined(rects), true, false);
    // On a dark page the match's own blend is too faint for one small number with no line under it.
    if (dark) for (const fill of group.querySelectorAll<SVGElement>(".clio-search-fill")) Object.assign(fill.style, { mixBlendMode: "screen" });
    return group;
  }, { interactive: false });
  noteMarkOn.set(view, content.overlayer);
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
    setBlend(overlayer, ground);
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
