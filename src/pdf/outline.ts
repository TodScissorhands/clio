import type { PdfDocument } from "./engine";

/** A place inside the document: a one-based page and a normalized vertical offset, like a bookmark. */
export type PdfDestinationTarget = { page: number; offset: number };
/** One row of the PDF contents, in outline order. */
export type PdfContentsEntry = { title: string; depth: number; dest: string | unknown[] | null; url: string | null };
export type PdfContents = { entries: PdfContentsEntry[]; targets: (PdfDestinationTarget | null)[] };

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * The URL to hand to the system browser, or null. Only absolute http, https
 * and mailto links leave Clio; everything else (file:, javascript:, data:,
 * relative paths) does nothing.
 */
export function safeExternalUrl(href: unknown): string | null {
  if (typeof href !== "string" || !href) return null;
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  return EXTERNAL_PROTOCOLS.has(url.protocol) ? url.href : null;
}

/** Flattens a PDF.js outline (validated as unknown) into rows with their depth. */
export function flattenPdfOutline(items: unknown, depth = 0, out: PdfContentsEntry[] = []): PdfContentsEntry[] {
  if (!Array.isArray(items)) return out;
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.replace(/\s+/g, " ").trim() : "";
    const dest = typeof item.dest === "string" || Array.isArray(item.dest) ? item.dest as string | unknown[] : null;
    out.push({ title: title || "Untitled", depth, dest, url: safeExternalUrl(item.url) });
    flattenPdfOutline(item.items, depth + 1, out);
  }
  return out;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/**
 * Resolves a named or explicit destination to a page and the vertical place
 * the destination names (XYZ, FitH, FitBH, FitR), as a fraction of the page
 * height. Destination zoom is ignored: Clio keeps the reader's zoom.
 */
export async function resolvePdfDestination(pdf: PdfDocument, dest: unknown): Promise<PdfDestinationTarget | null> {
  try {
    const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit.length) return null;
    const [ref, mode, ...args] = explicit as [unknown, unknown, ...unknown[]];
    let page: number | null = null;
    if (ref && typeof ref === "object") page = await pdf.getPageIndex(ref as Parameters<PdfDocument["getPageIndex"]>[0]) + 1;
    else if (Number.isInteger(ref)) page = (ref as number) + 1;
    if (page === null || !Number.isInteger(page) || page < 1 || page > pdf.numPages) return null;
    const name = mode && typeof mode === "object" ? (mode as { name?: unknown }).name : null;
    const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
    const left = name === "XYZ" ? number(args[0]) : null;
    const top = name === "XYZ" ? number(args[1]) : name === "FitH" || name === "FitBH" ? number(args[0]) : name === "FitR" ? number(args[3]) : null;
    if (top === null) return { page, offset: 0 };
    const viewport = (await pdf.getPage(page)).getViewport({ scale: 1 });
    const [, y] = viewport.convertToViewportPoint(left ?? 0, top);
    return { page, offset: Number.isFinite(y) && viewport.height > 0 ? clamp01(y / viewport.height) : 0 };
  } catch {
    return null;
  }
}

/** The row for the current section: the last entry, in outline order, on the latest page at or before `page`. */
export function currentContentsIndex(targets: readonly (PdfDestinationTarget | null)[], page: number): number {
  let best = -1;
  targets.forEach((target, index) => {
    if (!target || target.page > page) return;
    const bestPage = best < 0 ? 0 : targets[best]!.page;
    if (target.page >= bestPage) best = index;
  });
  return best;
}

const contentsCache = new WeakMap<PdfDocument, Promise<PdfContents>>();

/** The document's contents with every entry resolved, read once per document. */
export function loadPdfContents(pdf: PdfDocument): Promise<PdfContents> {
  let contents = contentsCache.get(pdf);
  if (!contents) {
    contents = (async () => {
      const entries = flattenPdfOutline(await pdf.getOutline().catch(() => null));
      const targets = await Promise.all(entries.map(entry => entry.dest === null ? null : resolvePdfDestination(pdf, entry.dest)));
      return { entries, targets };
    })();
    contentsCache.set(pdf, contents);
  }
  return contents;
}

/** The pages of the outline's top-level entries that have a destination: the PDF's chapters for `]` and `[`. */
export function chapterPages(contents: { entries: readonly { depth: number }[]; targets: readonly ({ page: number } | null)[] }): number[] {
  if (!contents.entries.length) return [];
  const top = Math.min(...contents.entries.map(entry => entry.depth));
  return contents.targets.flatMap((target, i) => target && contents.entries[i]!.depth === top ? [target.page] : []);
}
