import type { View } from "foliate-js/view.js";
import { textDigest, unavailable, isHighlightRecord } from "../reader/highlightAnchors";
import type { AnchorResult, EpubTextAnchor } from "../reader/highlightAnchors";

/** Presentation attributes are deliberately excluded; tree/text changes fail closed. */
function treeText(doc: Document): string {
  const visit = (node: Node): unknown => node.nodeType === 3 ? ["text", node.nodeValue] : node.nodeType === 1
    ? [(node as Element).namespaceURI, (node as Element).localName, Array.from(node.childNodes, visit)] : null;
  return JSON.stringify(visit(doc.body ?? doc.documentElement));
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
    const digest = await textDigest(treeText(canonical));
    if (!current() || !view.renderer.getContents().some(c => c.doc === doc && c.index === content.index) || resolved.index !== content.index || target.toString() !== range.toString() || treeText(doc) !== treeText(canonical)) return unavailable("Unverified section mapping");
    return { status: "resolved", value: { model: "epub-cfi-range-v1", cfiModel: "foliate-html-v1", cfi, exact: range.toString(), digest } };
  } catch { return unavailable("CFI capture unavailable"); }
}
export async function resolveEpubAnchor(view: View, anchor: EpubTextAnchor, current: () => boolean): Promise<AnchorResult<Range>> {
  try {
    if (!isHighlightRecord({version:1,id:"validation",createdAt:0,excerpt:"",anchor})) return unavailable("Invalid anchor schema");
    if (anchor.model !== "epub-cfi-range-v1" || anchor.cfiModel !== "foliate-html-v1") return unavailable("Unsupported CFI model");
    const target = view.resolveCFI(anchor.cfi);
    const canonical = await view.book.sections[target.index].createDocument();
    const range = target.anchor(canonical);
    if (await textDigest(treeText(canonical)) !== anchor.digest || range.collapsed || range.toString() !== anchor.exact || !canonical.body.contains(range.commonAncestorContainer)) return unavailable("Invalid or changed CFI");
    const live = view.renderer.getContents().find(c => c.index === target.index)?.doc;
    const result = live ? target.anchor(live) : range;
    if (!current() || live && treeText(live) !== treeText(canonical) || result.toString() !== anchor.exact) return unavailable("Retired or changed section");
    return { status: "resolved", value: result };
  } catch { return unavailable("CFI resolution unavailable"); }
}
