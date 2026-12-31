/**
 * The links on the PDF pages in view, as plain data for the letters over them
 * (reader/linkHints.ts). Everything that knows how PDF.js draws a link is
 * here and in PdfViewerSurface; following one is a click on the link itself.
 */
import type { PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { PdfDocument } from "./engine";
import { safeExternalUrl } from "./outline";
import { visiblePart } from "../reader/linkHints";
import type { HintLink, HintPage, HintRect } from "../reader/linkHints";

/** The PDF named actions a link can ask for, and the command that does each. */
export const PDF_NAMED_ACTIONS = {
  NextPage: "next_page", PrevPage: "previous_page", FirstPage: "goto_beginning", LastPage: "goto_end", GoBack: "history_back", GoForward: "history_forward",
} as const;
export const isNamedAction = (action: unknown): action is keyof typeof PDF_NAMED_ACTIONS => typeof action === "string" && Object.keys(PDF_NAMED_ACTIONS).includes(action);

type LinkAnnotation = { id?: unknown; subtype?: unknown; url?: unknown; action?: unknown; attachment?: unknown; setOCGState?: unknown; dest?: unknown };
type LinkLayer = { div: HTMLElement | null };
type LinkPageView = {
  div: HTMLElement;
  annotationLayer?: LinkLayer | null;
  pdfPage?: { getAnnotations(options: { intent: string }): Promise<LinkAnnotation[]> } | null;
  viewport: { rotation: number };
};

/** Where a link leads, as one text; null when a click on it does nothing. The order is PDF.js's own. */
async function targetOf(pdf: PdfDocument, link: LinkAnnotation): Promise<string | null> {
  if (link.url) return safeExternalUrl(link.url);
  if (link.action) return isNamedAction(link.action) ? `action ${link.action}` : null;
  if (link.attachment || link.setOCGState || !link.dest) return null;
  const explicit: unknown = typeof link.dest === "string" ? await pdf.getDestination(link.dest).catch(() => null) : link.dest;
  const page: unknown = Array.isArray(explicit) ? explicit[0] : null;
  const leads = !!page && typeof page === "object" || Number.isInteger(page) && (page as number) >= 0 && (page as number) < pdf.numPages;
  return leads ? `page ${JSON.stringify(explicit)}` : null;
}

/** For each drawn layer of links, where they lead (null: nowhere) by PDF.js's id; none until that has been read. */
const known = new WeakMap<HTMLElement, Map<string, string | null>>();

/** A page's links were drawn: reads where they lead, so that letters need no wait. */
export async function learnPdfLinks(pdf: PdfDocument, source: unknown): Promise<void> {
  const { annotationLayer, pdfPage } = source as LinkPageView, layer = annotationLayer?.div;
  if (!layer || !pdfPage || known.has(layer)) return;
  const annotations = layer.querySelector("a") ? await pdfPage.getAnnotations({ intent: "display" }).catch(() => []) : [];
  const links = await Promise.all(annotations.filter(link => link.subtype === "Link")
    .map(async link => [String(link.id), await targetOf(pdf, link)] as const));
  known.set(layer, new Map(links));
}

export type PdfLinkBox = { box: HintRect; target: string; element: HTMLElement };

/** Top to bottom, and left to right in a row: boxes whose tops are less than half their height apart are one. */
export function inReadingOrder<T extends { box: HintRect }>(links: readonly T[]): T[] {
  const rows: { top: number; limit: number; links: T[] }[] = [];
  for (const link of [...links].sort((a, b) => a.box.top - b.box.top)) {
    const row = rows[rows.length - 1];
    if (row && link.box.top < row.limit) row.links.push(link);
    else rows.push({ top: link.box.top, limit: link.box.top + (link.box.bottom - link.box.top) / 2, links: [link] });
  }
  return rows.flatMap(row => row.links.sort((a, b) => a.box.left - b.box.left));
}

/**
 * One link of the parts PDF writers make of one, and of one drawn twice:
 * one after the other with the same target, in one row, or in the next where the text
 * goes on further left. Two rows of a contents page that lead to one page
 * start at the same place, and stay two.
 */
export function mergeNeighbours<T extends { box: HintRect; target: string }>(ordered: readonly T[]): T[] {
  return ordered.filter(({ box, target }, index) => {
    const previous = ordered[index - 1], before = previous?.box;
    if (!before || previous.target !== target) return true;
    const height = Math.min(box.bottom - box.top, before.bottom - before.top);
    if (box.top < before.top + height / 2) return box.left - before.right > height;
    return box.left >= before.left || box.top - before.bottom > height;
  });
}

const boxOf = (element: Element): HintRect => { const { left, top, right, bottom } = element.getBoundingClientRect(); return { left, top, right, bottom }; };
const meets = (a: HintRect, b: HintRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/**
 * Each line of a link's own box, where the link's box is around them all.
 * PDF.js cuts such a link to its lines: parts of its box before the page is turned.
 */
function lineBoxes(element: Element, rotation: number): HintRect[] {
  const box = boxOf(element), width = box.right - box.left, height = box.bottom - box.top;
  const lines = [...element.closest(".linkAnnotation")!.querySelectorAll("clipPath rect")];
  if (!lines.length) return [box];
  return lines.map(line => {
    let [x, y, w, h] = ["x", "y", "width", "height"].map(name => Number(line.getAttribute(name))) as [number, number, number, number];
    for (let turned = 0; turned < rotation; turned += 90) [x, y, w, h] = [1 - y - h, x, h, w];
    return { left: box.left + x * width, top: box.top + y * height, right: box.left + (x + w) * width, bottom: box.top + (y + h) * height };
  });
}

/**
 * The links that can be read in `container`, in reading order. `ready` is
 * false while a page in view has none drawn yet: what there is, is returned.
 */
export function visiblePdfLinks(viewer: PDFViewer, container: HTMLElement): HintPage & { ready: boolean } {
  const area = boxOf(container), views: LinkPageView[] = [];
  const look = (index: number) => {
    const view = index >= 0 && index < viewer.pagesCount ? viewer.getPageView(index) as LinkPageView | undefined : undefined;
    const page = view?.div.isConnected ? boxOf(view.div) : null;
    if (!view || !page || !meets(page, area)) return false;
    views.push(view);
    return true;
  };
  // The current page is in view, and the pages in view follow each other.
  const current = viewer.currentPageNumber - 1;
  for (let index = current; look(index); index--);
  views.reverse();
  for (let index = current + 1; look(index); index++);
  let ready = true;
  const links: HintLink[] = [];
  for (const view of views) {
    const layer = view.annotationLayer?.div, facts = layer ? known.get(layer) : undefined;
    if (!layer || !facts) ready = false;
    if (!layer) continue;
    const boxes: PdfLinkBox[] = [];
    for (const element of layer.querySelectorAll<HTMLAnchorElement>(".linkAnnotation a")) {
      const fact = facts?.get(element.dataset.elementId ?? ""), href = element.getAttribute("href") ?? "";
      // Not read yet, or an address PDF.js found in the text: judged by its address alone.
      const target = fact !== undefined ? fact : /^#./.test(href) ? href : safeExternalUrl(href);
      if (!target) continue;
      const box = visiblePart(lineBoxes(element, view.viewport.rotation), area);
      if (box) boxes.push({ box, target, element });
    }
    for (const { box, element } of mergeNeighbours(inReadingOrder(boxes))) links.push({ box, follow: () => { if (element.isConnected) element.click(); } });
  }
  return { area, links, ready };
}
