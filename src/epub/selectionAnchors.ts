import { collapse } from "foliate-js/epubcfi.js";
import type { View } from "foliate-js/view.js";
import { textDigest, unavailable, isHighlightRecord } from "../reader/highlightAnchors";
import type { AnchorResult, EpubTextAnchor } from "../reader/highlightAnchors";

/** Presentation attributes are deliberately excluded; tree/text changes fail closed. */
function treeText(root: Element): string {
  const visit = (node: Node): unknown => node.nodeType === 3 ? ["text", node.nodeValue] : node.nodeType === 1
    ? [(node as Element).namespaceURI, (node as Element).localName, Array.from(node.childNodes, visit)] : null;
  return JSON.stringify(visit(root));
}
const rootOf = (doc: Document): Element => doc.body ?? doc.documentElement;

/** Set on the empty elements that stand in for the other parts of a long chapter (foliate-js/section-chunks.js). */
const ELSEWHERE = "data-foliate-chunk";
const isElsewhere = (element: Element) => element.hasAttribute(ELSEWHERE) && !element.hasChildNodes();

/** The text before, between and after an element's child elements. */
function textBetween(element: Element): string[] {
  const text = [""];
  for (const node of element.childNodes) {
    if (node.nodeType === 1) text.push("");
    else if (node.nodeType === 3) text[text.length - 1] += node.nodeValue;
  }
  return text;
}

/** Whether a rendered document is the whole chapter, or one part of it: what the part holds is the same, node for node. */
function sameTree(rendered: Document, canonical: Document): boolean {
  const same = (a: Element, b: Element): boolean => {
    if (a.localName !== b.localName || a.namespaceURI !== b.namespaceURI) return false;
    if (isElsewhere(a)) return true;
    if (!a.querySelector(`[${ELSEWHERE}]`)) return treeText(a) === treeText(b);
    // A wrapper that goes on in other parts: its own words are in one of them.
    const words = textBetween(b);
    return a.children.length === b.children.length && textBetween(a).every((text, i) => !text || text === words[i])
      && Array.from(a.children).every((child, i) => same(child, b.children[i]!));
  };
  return same(rootOf(rendered), rootOf(canonical));
}

/** What a part holds of a passage of its chapter, `range` in the whole chapter; null if nothing. */
function pieceOf(view: View, cfi: string, range: Range, canonical: Document, rendered: Document): Range | null {
  /** The empty element, if any, in place of what holds this end of the passage. */
  const elsewhere = (node: Node): Element | null => {
    const path: number[] = [];
    for (let at = node.nodeType === 1 ? node as Element : node.parentElement; at && at !== rootOf(canonical); at = at.parentElement)
      path.unshift(Array.prototype.indexOf.call(at.parentElement!.children, at));
    let element: Element | undefined = rootOf(rendered);
    for (const index of path) {
      element = element?.children[index];
      if (element && isElsewhere(element)) return element;
    }
    return null;
  };
  const before = elsewhere(range.startContainer), after = elsewhere(range.endContainer);
  const piece = rendered.createRange();
  if (before) piece.setStartBefore(before);
  else { const start = view.resolveCFI(collapse(cfi)).anchor(rendered); piece.setStart(start.startContainer, start.startOffset); }
  if (after) piece.setEndAfter(after);
  else { const end = view.resolveCFI(collapse(cfi, true)).anchor(rendered); piece.setEnd(end.startContainer, end.startOffset); }
  const held = piece.toString(), exact = range.toString();
  const right = before ? after ? exact.includes(held) : exact.endsWith(held) : after ? exact.startsWith(held) : held === exact;
  return right && held.trim() ? piece : null;
}

export async function captureEpubSelection(view: View, doc: Document, current: () => boolean): Promise<AnchorResult<EpubTextAnchor>> {
  try {
    const content = view.renderer.getContents().find(c => c.doc === doc);
    const selection = doc.getSelection();
    if (!content || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return unavailable("No live section selection");
    const range = selection.getRangeAt(0).cloneRange();
    if (!doc.body.contains(range.commonAncestorContainer) || !range.toString()) return unavailable("Unsupported section boundaries");
    const canonical = await view.book.sections[content.index].createDocument();
    const cfi = view.getCFI(content.index, range);
    const resolved = view.resolveCFI(cfi);
    const target = resolved.anchor(canonical);
    const digest = await textDigest(treeText(rootOf(canonical)));
    if (!current() || !view.renderer.getContents().some(c => c.doc === doc && c.index === content.index) || resolved.index !== content.index || target.toString() !== range.toString() || !sameTree(doc, canonical)) return unavailable("Unverified section mapping");
    return { status: "resolved", value: { model: "epub-cfi-range-v1", cfiModel: "foliate-html-v1", cfi, exact: range.toString(), digest } };
  } catch { return unavailable("CFI capture unavailable"); }
}
/** The passage in every rendered document that holds some of it: a long chapter is rendered in parts. In the whole chapter, unrendered, if none does. */
export async function resolveEpubAnchor(view: View, anchor: EpubTextAnchor, current: () => boolean): Promise<AnchorResult<Range[]>> {
  try {
    if (!isHighlightRecord({version:1,id:"validation",createdAt:0,excerpt:"",anchor})) return unavailable("Invalid anchor schema");
    if (anchor.model !== "epub-cfi-range-v1" || anchor.cfiModel !== "foliate-html-v1") return unavailable("Unsupported CFI model");
    const target = view.resolveCFI(anchor.cfi);
    const canonical = await view.book.sections[target.index].createDocument();
    const range = target.anchor(canonical);
    if (await textDigest(treeText(rootOf(canonical))) !== anchor.digest || range.collapsed || range.toString() !== anchor.exact || !canonical.body.contains(range.commonAncestorContainer)) return unavailable("Invalid or changed CFI");
    if (!current()) return unavailable("Retired or changed section");
    const pieces: Range[] = [];
    for (const { doc } of view.renderer.getContents().filter(c => c.index === target.index)) {
      if (!sameTree(doc, canonical)) return unavailable("Retired or changed section");
      let piece: Range | null = null;
      try { piece = pieceOf(view, anchor.cfi, range, canonical, doc); } catch { /* an end of it is not in this document */ }
      if (piece) pieces.push(piece);
      else if (!doc.querySelector(`[${ELSEWHERE}]`)) return unavailable("Retired or changed section");
    }
    return { status: "resolved", value: pieces.length ? pieces : [range] };
  } catch { return unavailable("CFI resolution unavailable"); }
}
