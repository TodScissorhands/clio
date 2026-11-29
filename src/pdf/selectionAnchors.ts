import type { PdfDocument } from "./engine";
import { captureTextSegment, unavailable, validateTextSegment, isHighlightRecord } from "../reader/highlightAnchors";
import type { AnchorResult, PdfTextAnchor } from "../reader/highlightAnchors";

// Extraction is immutable for a PDFDocument; DOM geometry is deliberately never cached.
const sourcePages = new WeakMap<PdfDocument, Map<number, Promise<string[]>>>();
function pageText(pdf: PdfDocument, page: number): Promise<string[]> {
  let pages = sourcePages.get(pdf);
  if (!pages) { pages = new Map(); sourcePages.set(pdf, pages); }
  let pending = pages.get(page);
  if (!pending) {
    pending = (async () => {
      const content = await (await pdf.getPage(page)).getTextContent({ disableNormalization: true });
      return content.items.flatMap(item => "str" in item && item.str ? [item.str] : []);
    })();
    pages.set(page, pending);
    const entry = pending;
    void pending.catch(() => { if (pages.get(page) === entry) pages.delete(page); });
  }
  return pending;
}
function mappedNodes(layer: HTMLElement, items: string[]): Text[] | null {
  const nodes = Array.from(layer.querySelectorAll("span:not(.markedContent)")).flatMap(span => Array.from(span.childNodes).filter((n): n is Text => n.nodeType === 3));
  return nodes.length === items.length && nodes.every((n, i) => n.data === items[i]) ? nodes : null;
}
function boundaryOffset(layer: HTMLElement, node: Node, offset: number): number {
  const range = layer.ownerDocument.createRange();
  range.selectNodeContents(layer); range.setEnd(node, offset);
  return range.toString().length;
}
/** Caller supplies current page layers and an owner guard; no DOM references persist. */
export async function capturePdfSelection(pdf: PdfDocument, selection: Selection, layers: Map<number, HTMLElement>, current: () => boolean): Promise<AnchorResult<PdfTextAnchor>> {
  if (selection.rangeCount !== 1 || selection.isCollapsed) return unavailable("No single text selection");
  const range = selection.getRangeAt(0).cloneRange();
  const pages = [...layers].sort(([a], [b]) => a - b);
  const first = pages.find(([_, l]) => l.contains(range.startContainer));
  const last = pages.find(([_, l]) => l.contains(range.endContainer));
  if (!first || !last) return unavailable("Selection boundaries outside text layers");
  const segments = [];
  try {
    for (let page = first[0]; page <= last[0]; page++) {
      const layer = layers.get(page);
      if (!layer?.isConnected) return unavailable("Missing selected page");
      const items = await pageText(pdf, page);
      if (!current()) return unavailable("Retired document");
      if (!layer.isConnected || page === first[0] && !layer.contains(range.startContainer) || page === last[0] && !layer.contains(range.endContainer) || !mappedNodes(layer, items)) return unavailable("Unverified text layer mapping");
      const text = items.join("");
      const start = page === first[0] ? boundaryOffset(layer, range.startContainer, range.startOffset) : 0;
      const end = page === last[0] ? boundaryOffset(layer, range.endContainer, range.endOffset) : text.length;
      if (end <= start) return unavailable("Empty selected page");
      segments.push(await captureTextSegment(page, text, start, end));
    }
    return current() ? { status: "resolved", value: { model: "pdf-text-offset-v1", segments } } : unavailable("Retired document");
  } catch { return unavailable("Selection mapping unavailable"); }
}
export async function resolvePdfAnchor(pdf: PdfDocument, anchor: PdfTextAnchor, layers: Map<number, HTMLElement>, current: () => boolean, availableOnly = false): Promise<AnchorResult<Range[]>> {
  if (!isHighlightRecord({version:1,id:"validation",createdAt:0,excerpt:"",anchor})) return unavailable("Invalid anchor schema");
  const ranges: Range[] = [];
  try {
    for (const segment of anchor.segments) {
      const items = await pageText(pdf, segment.page);
      if (!current() || !await validateTextSegment(segment, items.join(""))) return unavailable("Invalid or changed anchor");
      const layer = layers.get(segment.page);
      const nodes = layer?.isConnected && mappedNodes(layer, items);
      if (!layer || !nodes) { if (availableOnly) continue; return unavailable("Text layer not ready"); }
      const point = (offset: number): [Text, number] => {
        for (const node of nodes) { if (offset <= node.length) return [node, offset]; offset -= node.length; }
        throw Error("Offset outside text");
      };
      const range = layer.ownerDocument.createRange();
      range.setStart(...point(segment.start)); range.setEnd(...point(segment.end)); ranges.push(range);
    }
    return current() && ranges.length && ranges.every(r => r.startContainer.isConnected && r.endContainer.isConnected) ? { status: "resolved", value: ranges } : unavailable("Retired or empty anchor");
  } catch { return unavailable("Unresolvable anchor"); }
}
