import type { PdfDocument } from "./engine";
import { captureTextSegment, unavailable, validateTextSegment, isHighlightRecord } from "../reader/highlightAnchors";
import type { AnchorResult, PdfTextAnchor } from "../reader/highlightAnchors";
import type { HighlightPlace } from "../reader/highlightSession";

// Extraction is immutable for a PDFDocument; DOM geometry is deliberately never cached.
const sourcePages = new WeakMap<PdfDocument, Map<number, Promise<PageItem[]>>>();
type PageItem = { str: string; transform: number[]; width: number };
const pageText = async (pdf: PdfDocument, page: number) => (await pageItems(pdf, page)).map(item => item.str);
function pageItems(pdf: PdfDocument, page: number): Promise<PageItem[]> {
  let pages = sourcePages.get(pdf);
  if (!pages) { pages = new Map(); sourcePages.set(pdf, pages); }
  let pending = pages.get(page);
  if (!pending) {
    pending = (async () => {
      const content = await (await pdf.getPage(page)).getTextContent({ disableNormalization: true });
      return content.items.flatMap(item => "str" in item && item.str ? [{ str: item.str, transform: item.transform as number[], width: item.width }] : []);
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

/** Space left above a passage a jump goes to: about two lines, in heights of its text. */
const SPACE_ABOVE = 2.5;
const fraction = (value: number) => Math.max(0, Math.min(1, value));
/**
 * Where an anchor's passage starts, from the page's text items: no rendered
 * page or text layer is needed. The page's top when the text there is no
 * longer the anchor's, or anything fails.
 */
export async function locatePdfAnchor(pdf: PdfDocument, anchor: PdfTextAnchor): Promise<HighlightPlace> {
  const segment = anchor.segments[0]!, top = { page: segment.page, offset: 0, top: 0 };
  try {
    const items = await pageItems(pdf, segment.page);
    if (!await validateTextSegment(segment, items.map(item => item.str).join(""))) return top;
    let into = segment.start;
    const item = items.find(({ str }) => into < str.length || (into -= str.length, false));
    if (!item) return top;
    const viewport = (await pdf.getPage(segment.page)).getViewport({ scale: 1 });
    // The item's baseline starts at (e, f), runs along (a, b) and is as high as (c, d).
    const [a, b, c, d, e, f] = item.transform as [number, number, number, number, number, number];
    const run = Math.hypot(a, b) || 1, along = item.width * into / item.str.length;
    const y = (x: number, up: number) => viewport.convertToViewportPoint(e + a / run * x + c * up, f + b / run * x + d * up)[1] as number;
    // On a turned page the text runs down or up the screen: its start is the passage's own letter.
    const edge = Math.min(y(along, 0), y(along, 1));
    const place = { page: segment.page, offset: fraction((edge - SPACE_ABOVE * Math.hypot(c, d)) / viewport.height), top: fraction(edge / viewport.height) };
    return Number.isFinite(place.offset) && Number.isFinite(place.top) ? place : top;
  } catch { return top; }
}
