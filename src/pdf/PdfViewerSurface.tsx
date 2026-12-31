import { AnnotationMode, PixelsPerInch } from "pdfjs-dist";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";
import type { EventBus, PDFViewer as PDFViewerInstance } from "pdfjs-dist/web/pdf_viewer.mjs";
import type { PdfDocument } from "./engine";
import { canvasHue, firstPageHue } from "./firstPageHue";
import { learnPdfLinks } from "./links";
import type { SearchMatch } from "./search";
import { loadPdfJsViewer } from "./viewer";
import type { PdfJsViewerModule } from "./viewer";
import "pdfjs-dist/web/pdf_viewer.css";
import { isScaleEffectivelyEqual } from "../reader/layout";
import { RecolorShaderRenderer } from "./recolor";
import type { NormalizedRect, PdfRecolorSettings } from "./recolor";

export type PdfViewerHandle = { current: PDFViewerInstance | null };
type PageMatch = { index: number; match: SearchMatch };
type RenderViewLayers = { canvas?: HTMLCanvasElement; renderingState?: number };
type PageViewLayers = RenderViewLayers & {
  id?: number;
  div?: HTMLDivElement;
  detailView?: RenderViewLayers;
  imageCoordinates?: unknown;
  pdfPage?: { imageCoordinates?: unknown };
};
type DetailPristine = { canvas: HTMLCanvasElement; pristine: HTMLCanvasElement };
type ResettablePageView = PageViewLayers & { reset?: () => void };
/** What a click on a link in the PDF asks the reader to do. */
export type PdfLinkHandlers = {
  /** A named or explicit destination inside the document. */
  destination: (dest: unknown) => void;
  /** A one-based page number. */
  page: (page: number) => void;
  /** A PDF named action such as NextPage or GoBack. */
  namedAction: (action: string) => void;
  /** An absolute link out of the document; the reader decides whether it may leave Clio. */
  external: (href: string) => void;
};

/**
 * The largest canvas PDF.js draws for one page, about 16 MP. Deeper zoom is
 * drawn by PDF.js's detail canvas for the visible area only.
 */
export const MAX_CANVAS_PIXELS = 16 * 1024 * 1024;
/** Lets PDF.js finish its scheduling (it pre-renders a neighbour) before a background trim. */
const BACKGROUND_TRIM_DELAY_MS = 50;

type PageRecolorRequest = {
  pageNumber: number;
  pageView: PageViewLayers;
  renderView: RenderViewLayers;
  pdf: PdfDocument;
  pristine: HTMLCanvasElement;
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  settings: PdfRecolorSettings | undefined;
  controller: AbortController;
};

function extractNormalizedImageRects(rawCoords: ArrayLike<number> | undefined, crop?: NormalizedRect): NormalizedRect[] {
  const rects: NormalizedRect[] = [];
  if (!rawCoords || rawCoords.length < 6) return rects;
  const left = crop?.minX ?? 0;
  const top = crop?.minY ?? 0;
  const width = (crop?.maxX ?? 1) - left;
  const height = (crop?.maxY ?? 1) - top;
  for (let i = 0; i < rawCoords.length; i += 6) {
    const x1 = rawCoords[i];
    const y1 = rawCoords[i + 1];
    const x2 = rawCoords[i + 2];
    const y2 = rawCoords[i + 3];
    const x3 = rawCoords[i + 4];
    const y3 = rawCoords[i + 5];
    const x4 = x2 + x3 - x1;
    const y4 = y2 + y3 - y1;
    const rect = {
      minX: Math.max(0, (Math.min(x1, x2, x3, x4) - left) / width),
      minY: Math.max(0, (Math.min(y1, y2, y3, y4) - top) / height),
      maxX: Math.min(1, (Math.max(x1, x2, x3, x4) - left) / width),
      maxY: Math.min(1, (Math.max(y1, y2, y3, y4) - top) / height),
    };
    if (rect.minX <= rect.maxX && rect.minY <= rect.maxY) rects.push(rect);
  }
  return rects;
}

function prunePristineCanvases(
  pristineMap: Map<number, HTMLCanvasElement>,
  viewer: PDFViewerInstance | null,
  activePageNumber?: number,
): void {
  if (!viewer || pristineMap.size === 0) return;
  const cachedViews = viewer.getCachedPageViews?.() as Set<PageViewLayers> | undefined;
  if (!cachedViews) return;
  const cachedIds = new Set(Array.from(cachedViews, (v) => v.id));

  for (const [num] of pristineMap) {
    if (num === activePageNumber) continue;
    const pageView = viewer.getPageView(num - 1) as PageViewLayers | undefined;
    if (!pageView) {
      pristineMap.delete(num);
      continue;
    }
    if (pageView.renderingState === 1) continue;

    if (!cachedIds.has(num) && !pageView.canvas) {
      pristineMap.delete(num);
    }
  }
}

function clearPristineCanvases(pristineMap: Map<number, HTMLCanvasElement>): void {
  for (const canvas of pristineMap.values()) {
    canvas.width = 0;
    canvas.height = 0;
  }
  pristineMap.clear();
}

function clearDetailPristines(details: Map<number, DetailPristine>): void {
  for (const { pristine } of details.values()) {
    pristine.width = 0;
    pristine.height = 0;
  }
  details.clear();
}

export function PdfViewerSurface({
  containerRef,
  viewerRef,
  viewerHandle,
  pdf,
  pageNumber,
  scale,
  spread,
  continuousScrolling,
  matchesByPage,
  activeMatch,
  onPageChange,
  onLayoutScroll,
  onActiveMatchElement,
  onPageElements,
  onPageRendered,
  onPageShown,
  onRenderError,
  recolorSettings,
  previewing = false,
  onHue,
  background = false,
  releaseDocument = false,
  links,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  viewerRef: RefObject<HTMLDivElement | null>;
  viewerHandle: { current: PDFViewerInstance | null };
  pdf: PdfDocument | null;
  pageNumber: number;
  scale: number;
  spread: boolean;
  continuousScrolling: boolean;
  matchesByPage: Map<number, PageMatch[]>;
  activeMatch: number;
  onPageChange: (page: number) => void;
  /** How far PDF.js itself moved the view while a committed layout was applied. */
  onLayoutScroll?: (distance: number) => void;
  onActiveMatchElement: (index: number, element: HTMLDivElement | null) => void;
  onPageElements: (pages: (HTMLDivElement | null)[]) => void;
  onPageRendered?: (pageNumber: number) => void;
  /**
   * A page's main canvas became visible with current pixels: at its render,
   * or, with saved colours in a pixel mode, once its recolour commits (or
   * fails, so nothing waits forever). Later than `onPageRendered` then.
   */
  onPageShown?: (pageNumber: number) => void;
  onRenderError: (message: string) => void;
  recolorSettings?: PdfRecolorSettings;
  /**
   * `recolorSettings` are only being shown (live preview): to them and back,
   * a page keeps its last picture until the new one is ready, never empty.
   */
  previewing?: boolean;
  /** The document's hue from its first page (firstPageHue.ts), once, with its first drawn page or soon after. */
  onHue?: (hue: number | null) => void;
  /**
   * A live background tab: every page canvas except the visible pages is
   * released (width and height 0), with its recolor copies.
   */
  background?: boolean;
  /** Also release the document's cached page data with pdfDocument.cleanup(). */
  releaseDocument?: boolean;
  /** Link clicks; without handlers, links do nothing. */
  links?: PdfLinkHandlers;
}) {
  const linksRef = useRef(links);
  linksRef.current = links;
  const pageChangeRef = useRef(onPageChange);
  const activeMatchRef = useRef(onActiveMatchElement);
  const pageElementsRef = useRef(onPageElements);
  const renderErrorRef = useRef(onRenderError);
  const pageRenderedRef = useRef(onPageRendered);
  pageRenderedRef.current = onPageRendered;
  const pageShownRef = useRef(onPageShown);
  pageShownRef.current = onPageShown;
  const matchesRef = useRef(matchesByPage);
  const activeIndexRef = useRef(activeMatch);
  const pdfRef = useRef<PdfDocument | null>(null);
  const pageNumberRef = useRef(pageNumber);
  const scaleRef = useRef(scale);
  const spreadRef = useRef(spread);
  const continuousScrollingRef = useRef(continuousScrolling);
  const scrollModeRef = useRef<PdfJsViewerModule["ScrollMode"] | null>(null);
  const syncHighlightsRef = useRef<(number: number) => void>(() => {});
  pageChangeRef.current = onPageChange;
  // Pages PDF.js reported and React has not shown yet, and the page last shown.
  const reportedPagesRef = useRef<number[]>([]);
  const syncedPageRef = useRef<number | null>(null);
  // PDF.js passes through other pages while it applies a scale; those are not the reader's.
  const scalingRef = useRef(false);
  const layoutScrollRef = useRef(onLayoutScroll);
  layoutScrollRef.current = onLayoutScroll;
  activeMatchRef.current = onActiveMatchElement;
  pageElementsRef.current = onPageElements;
  renderErrorRef.current = onRenderError;
  matchesRef.current = matchesByPage;
  activeIndexRef.current = activeMatch;
  pageNumberRef.current = pageNumber;
  scaleRef.current = scale;
  spreadRef.current = spread;
  continuousScrollingRef.current = continuousScrolling;
  const recolorSettingsRef = useRef(recolorSettings);
  recolorSettingsRef.current = recolorSettings;
  const pristineCanvasesRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const detailPristineCanvasesRef = useRef<Map<number, DetailPristine>>(new Map());
  const cancelRecolorRef = useRef<() => void>(() => {});
  const backgroundRef = useRef(background);
  backgroundRef.current = background;
  const releaseDocumentRef = useRef(releaseDocument);
  releaseDocumentRef.current = releaseDocument;
  const scheduleTrimRef = useRef<() => void>(() => {});
  // A background trim released page canvases that showing the tab must redraw.
  const trimmedRef = useRef(false);
  const refreshRecolorRef = useRef<(appearanceChanged?: boolean, hold?: boolean) => void>(() => {});
  const drawnColorsRef = useRef({ settings: recolorSettings, previewing });
  const hueRef = useRef(onHue);
  hueRef.current = onHue;
  const huedPdfRef = useRef<PdfDocument | null>(null);

  useEffect(() => {
    let disposed = false;
    let eventBus: EventBus | null = null;
    let viewer: PDFViewerInstance | null = null;
    let listeners: [string, (event: { pageNumber?: number; error?: unknown }) => void][] = [];
    let highlightObserver: ResizeObserver | undefined;
    let highlightFrame: number | undefined;
    const requests = new Map<HTMLCanvasElement, PageRecolorRequest>();
    let completed = new WeakMap<HTMLCanvasElement, {
      pristine: HTMLCanvasElement; settings: PdfRecolorSettings | undefined; width: number; height: number;
    }>();
    let active: PageRecolorRequest | null = null;
    let queuedTimer: number | undefined;
    let trimTimer: number | undefined;
    /**
     * Background tab: keep only the pages inside the viewport. PDF.js redraws
     * the others when the tab is shown again. Document cleanup waits until no
     * visible page is rendering (PDF.js refuses it mid-render).
     */
    const trimBackground = () => {
      trimTimer = undefined;
      const pdf = pdfRef.current;
      const container = containerRef.current;
      if (disposed || !viewer || !backgroundRef.current || !pdf || viewer.pdfDocument !== pdf || !container) return;
      const bounds = container.getBoundingClientRect();
      let rendering = false;
      for (let index = 0; index < viewer.pagesCount; index += 1) {
        const pageView = viewer.getPageView(index) as ResettablePageView | undefined;
        if (!pageView?.div) continue;
        const rect = pageView.div.getBoundingClientRect();
        if (rect.bottom > bounds.top && rect.top < bounds.bottom && rect.right > bounds.left && rect.left < bounds.right) {
          if (pageView.renderingState === 1 || pageView.renderingState === 2) rendering = true;
          continue;
        }
        if (pageView.renderingState === 0 && !pageView.canvas) continue;
        for (const canvas of [pageView.canvas, pageView.detailView?.canvas]) {
          if (!canvas) continue;
          cancelCanvas(canvas);
          canvas.width = 0;
          canvas.height = 0;
        }
        pageView.reset?.();
        trimmedRef.current = true;
        const pristine = pristineCanvasesRef.current.get(index + 1);
        if (pristine) { pristine.width = 0; pristine.height = 0; pristineCanvasesRef.current.delete(index + 1); }
        const detail = detailPristineCanvasesRef.current.get(index + 1);
        if (detail) { detail.pristine.width = 0; detail.pristine.height = 0; detailPristineCanvasesRef.current.delete(index + 1); }
      }
      if (!rendering && releaseDocumentRef.current) void pdf.cleanup().catch(() => undefined);
    };
    scheduleTrimRef.current = () => {
      if (trimTimer === undefined && !disposed) trimTimer = window.setTimeout(trimBackground, BACKGROUND_TRIM_DELAY_MS);
    };
    const hiddenVisibility = new WeakMap<HTMLCanvasElement, string>();
    const hideCanvas = (canvas: HTMLCanvasElement) => {
      if (!hiddenVisibility.has(canvas)) hiddenVisibility.set(canvas, canvas.style.visibility);
      canvas.style.visibility = "hidden";
    };
    const showCanvas = (canvas: HTMLCanvasElement) => {
      const visibility = hiddenVisibility.get(canvas);
      if (visibility !== undefined && canvas.style.visibility === "hidden") canvas.style.visibility = visibility;
      hiddenVisibility.delete(canvas);
    };

    const pixelMode = () => {
      const settings = recolorSettingsRef.current;
      return settings?.recolor && (settings.recolorKeephue || settings.recolorReverseVideo);
    };
    const current = (request: PageRecolorRequest) => !disposed && !request.controller.signal.aborted &&
      requests.get(request.canvas) === request && pdfRef.current === request.pdf &&
      viewer?.pdfDocument === request.pdf && viewer.getPageView(request.pageNumber - 1) === request.pageView &&
      (request.renderView === request.pageView || request.pageView.detailView === request.renderView) &&
      request.renderView.canvas === request.canvas && request.renderView.renderingState === 3 &&
      (request.renderView === request.pageView
        ? pristineCanvasesRef.current.get(request.pageNumber)
        : detailPristineCanvasesRef.current.get(request.pageNumber)?.pristine) === request.pristine &&
      recolorSettingsRef.current === request.settings &&
      request.pristine.width === request.width && request.pristine.height === request.height &&
      request.canvas.width === request.width && request.canvas.height === request.height;
    const cancelCanvas = (canvas: HTMLCanvasElement) => {
      const request = requests.get(canvas);
      if (!request) return;
      requests.delete(canvas);
      request.controller.abort();
      // A cancelled raw/old-theme output stays hidden until a current result
      // commits. PDF.js alone removes or replaces its output canvases.
    };
    const cancelRecolor = () => {
      window.clearTimeout(queuedTimer);
      queuedTimer = undefined;
      for (const canvas of requests.keys()) cancelCanvas(canvas);
      active?.controller.abort();
      // Completed metadata also owns pristine references while PDF.js holds its
      // canvas keys. Drop that document's metadata even if those keys survive.
      if (disposed || !pdfRef.current) completed = new WeakMap();
    };
    cancelRecolorRef.current = cancelRecolor;
    const pruneDetailPristines = () => {
      for (const [number, detail] of detailPristineCanvasesRef.current) {
        const page = viewer?.getPageView(number - 1) as PageViewLayers | undefined;
        if (page?.detailView?.canvas === detail.canvas && detail.canvas.width && detail.canvas.height) continue;
        cancelCanvas(detail.canvas);
        completed.delete(detail.canvas);
        detail.pristine.width = 0;
        detail.pristine.height = 0;
        detailPristineCanvasesRef.current.delete(number);
      }
    };
    const captureDetailPristine = (pageNumber: number, pageView: PageViewLayers) => {
      const detail = pageView.detailView;
      const canvas = detail?.canvas;
      if (!pixelMode() || detail?.renderingState !== 3 || !canvas?.width || !canvas.height ||
        detailPristineCanvasesRef.current.has(pageNumber)) return;
      const pristine = document.createElement("canvas");
      pristine.width = canvas.width;
      pristine.height = canvas.height;
      pristine.getContext("2d")?.drawImage(canvas, 0, 0);
      detailPristineCanvasesRef.current.set(pageNumber, { canvas, pristine });
    };

    const schedule = () => {
      if (disposed || active || queuedTimer !== undefined || requests.size === 0) return;
      queuedTimer = window.setTimeout(() => {
        queuedTimer = undefined;
        processNext();
      }, 0);
    };
    const finish = (request: PageRecolorRequest, applied: boolean, error?: unknown) => {
      const wasCurrent = current(request);
      if (requests.get(request.canvas) === request) {
        if (applied && wasCurrent) {
          completed.set(request.canvas, {
            pristine: request.pristine, settings: request.settings, width: request.width, height: request.height,
          });
          delete request.canvas.dataset.held;
          showCanvas(request.canvas);
          if (request.renderView === request.pageView) pageShownRef.current?.(request.pageNumber);
        } else if (!applied && wasCurrent) {
          delete request.canvas.dataset.held;
          hideCanvas(request.canvas);
          // The canvas stays hidden and the error banner reports it; a cover over it must not stay forever.
          if (request.renderView === request.pageView) pageShownRef.current?.(request.pageNumber);
        }
        requests.delete(request.canvas);
      }
      active = null;
      schedule();
      if (error && wasCurrent) {
        renderErrorRef.current(`Could not recolor page ${request.pageNumber}: ${String(error)}`);
      }
    };
    function processNext() {
      if (disposed || active) return;
      let next: PageRecolorRequest | null = null;
      let priority = Number.POSITIVE_INFINITY;
      const page = viewer?.currentPageNumber ?? pageNumberRef.current;
      for (const request of requests.values()) {
        if (!current(request)) {
          cancelCanvas(request.canvas);
          continue;
        }
        const distance = Math.abs(request.pageNumber - page);
        const score = distance + (request.pageView.div?.isConnected ? 0 : 10000);
        if (score < priority) {
          next = request;
          priority = score;
        }
      }
      if (!next) return;
      const request = next;
      active = request;
      try {
        const settings = request.settings;
        if (settings?.recolor && (settings.recolorKeephue || settings.recolorReverseVideo)) {
          const rawCoords = (request.pageView.imageCoordinates ?? request.pageView.pdfPage?.imageCoordinates) as ArrayLike<number> | undefined;
          // PDF.js positions a detail canvas as percentages of the full page.
          // Image coordinates belong to that full page, not to its cropped bitmap.
          const style = request.canvas.style;
          const crop = request.renderView === request.pageView ? undefined : {
            minX: parseFloat(style.left) / 100,
            minY: parseFloat(style.top) / 100,
            maxX: (parseFloat(style.left) + parseFloat(style.width)) / 100,
            maxY: (parseFloat(style.top) + parseFloat(style.height)) / 100,
          };
          const result = RecolorShaderRenderer.getInstance().render(
            request.pristine, request.canvas, settings, extractNormalizedImageRects(rawCoords, crop),
            { signal: request.controller.signal, isCurrent: () => current(request) },
          );
          if (typeof result === "boolean") {
            finish(request, result);
          } else {
            void result.then(
              (applied) => finish(request, applied),
              (error: unknown) => finish(request, false, error),
            );
          }
        } else {
          const context = request.canvas.getContext("2d");
          if (context && current(request)) context.drawImage(request.pristine, 0, 0);
          finish(request, !!context);
        }
      } catch (error) {
        finish(request, false, error);
      }
    }
    const enqueue = (pageNumber: number, detail = false) => {
      const pdf = pdfRef.current;
      if (!viewer || !pdf || viewer.pdfDocument !== pdf) return;
      const pageView = viewer.getPageView(pageNumber - 1) as PageViewLayers | undefined;
      const renderView = detail ? pageView?.detailView : pageView;
      const canvas = renderView?.canvas;
      const pristine = detail
        ? detailPristineCanvasesRef.current.get(pageNumber)?.pristine
        : pristineCanvasesRef.current.get(pageNumber);
      if (!pageView || !renderView || renderView.renderingState !== 3 || !canvas || !pristine ||
        !canvas.width || !canvas.height || canvas.width !== pristine.width || canvas.height !== pristine.height) return;
      const settings = recolorSettingsRef.current;
      const previous = requests.get(canvas);
      if (previous && current(previous)) return;
      const applied = completed.get(canvas);
      if (applied?.pristine === pristine && applied.settings === settings &&
        applied.width === canvas.width && applied.height === canvas.height) {
        delete canvas.dataset.held;
        showCanvas(canvas);
        return;
      }
      if (previous) cancelCanvas(canvas);
      const request: PageRecolorRequest = {
        pageNumber, pageView, renderView, pdf, pristine, canvas, settings,
        width: canvas.width, height: canvas.height, controller: new AbortController(),
      };
      requests.set(canvas, request);
      // Only a complete current image may become visible, including cached pages.
      if (!canvas.dataset.held) hideCanvas(canvas);
    };
    const cancelStaleRequests = () => {
      for (const request of requests.values()) {
        if (!current(request)) cancelCanvas(request.canvas);
      }
    };
    const refreshRecolor = (appearanceChanged = false, hold = false) => {
      if (!viewer || viewer.pdfDocument !== pdfRef.current) return;
      if (appearanceChanged) {
        // Include PDF.js's previous canvases and off-DOM render targets. Old
        // outputs must not flash when settings change during a replacement.
        // For a preview a finished page keeps its old picture instead, marked so no tab picture is taken of it.
        const hideStale = (canvas?: HTMLCanvasElement) => {
          if (hold && canvas && !hiddenVisibility.has(canvas)) {
            if (completed.has(canvas)) canvas.dataset.held = "true";
            return;
          }
          if (canvas && (pixelMode() || completed.has(canvas) || hiddenVisibility.has(canvas))) hideCanvas(canvas);
        };
        viewerRef.current?.querySelectorAll<HTMLCanvasElement>(".canvasWrapper canvas").forEach(hideStale);
        for (let index = 0; index < viewer.pagesCount; index++) {
          const pageView = viewer.getPageView(index) as PageViewLayers;
          hideStale(pageView?.canvas);
          hideStale(pageView?.detailView?.canvas);
        }
      }
      cancelStaleRequests();
      pruneDetailPristines();
      for (const pageNumber of pristineCanvasesRef.current.keys()) {
        const pageView = viewer.getPageView(pageNumber - 1) as PageViewLayers | undefined;
        if (pageView) {
          captureDetailPristine(pageNumber, pageView);
          if (!detailPristineCanvasesRef.current.has(pageNumber) &&
            pageView.detailView?.renderingState === 3 && pageView.detailView.canvas) showCanvas(pageView.detailView.canvas);
        }
        enqueue(pageNumber);
      }
      for (const pageNumber of detailPristineCanvasesRef.current.keys()) enqueue(pageNumber, true);
      const visible = viewer.getPageView(viewer.currentPageNumber - 1) as PageViewLayers | undefined;
      if (active && active.pageNumber !== viewer.currentPageNumber &&
        ((visible?.canvas && requests.has(visible.canvas)) ||
          (visible?.detailView?.canvas && requests.has(visible.detailView.canvas)))) {
        const pageNumber = active.pageNumber;
        cancelCanvas(active.canvas);
        enqueue(pageNumber, active.renderView !== active.pageView);
      }
      if (!active && queuedTimer === undefined) processNext();
    };
    refreshRecolorRef.current = refreshRecolor;

    const syncPageElements = () => {
      if (!viewer) return;
      const pages = Array.from({ length: viewer.pagesCount }, (_, index) => {
        const pageView = viewer!.getPageView(index) as PageViewLayers;
        return pageView?.div ?? null;
      });
      pageElementsRef.current(pages);
      prunePristineCanvases(pristineCanvasesRef.current, viewer);
      pruneDetailPristines();
      cancelStaleRequests();
    };
    const syncHighlights = (number: number) => {
      if (disposed || !viewer || !pdfRef.current || viewer.pdfDocument !== pdfRef.current) return;
      const page = viewer.getPageView(number - 1)?.div as HTMLDivElement | undefined;
      if (!page?.isConnected || !viewerRef.current?.contains(page)) return;
      const textLayer = page.querySelector<HTMLElement>(".textLayer");
      const textDivs = textLayer?.querySelectorAll<HTMLElement>("span:not(.markedContent)");
      let layer = page.querySelector<HTMLDivElement>(".pdfjs-search-highlights");
      if (!layer) {
        layer = document.createElement("div");
        layer.className = "pdfjs-search-highlights";
        layer.setAttribute("aria-hidden", "true");
        page.append(layer);
      }
      layer.replaceChildren();
      if (!textLayer?.isConnected || !textDivs?.length) return;
      let activeElement: HTMLDivElement | null = null;
      const pageRect = page.getBoundingClientRect();
      for (const { index, match } of matchesRef.current.get(number) ?? []) {
        const rectangles: DOMRect[] = [];
        let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
        for (const segment of match.segments) {
          const textNode = textDivs[segment.itemIndex]?.firstChild;
          if (!textNode || textNode.nodeType !== Node.TEXT_NODE) continue;
          const range = document.createRange();
          range.setStart(textNode, Math.min(segment.start, textNode.textContent?.length ?? 0));
          range.setEnd(textNode, Math.min(segment.end, textNode.textContent?.length ?? 0));
          for (const rect of range.getClientRects()) {
            if (!rect.width || !rect.height) continue;
            rectangles.push(rect);
            left = Math.min(left, rect.left);
            top = Math.min(top, rect.top);
            right = Math.max(right, rect.right);
            bottom = Math.max(bottom, rect.bottom);
          }
        }
        if (!rectangles.length) continue;
        // One bounds element for reveal, separate glyph-run marks for painting.
        const group = document.createElement("div");
        group.className = "pdfjs-search-match";
        Object.assign(group.style, {
          left: `${left - pageRect.left}px`, top: `${top - pageRect.top}px`,
          width: `${right - left}px`, height: `${bottom - top}px`,
        });
        for (const rect of rectangles) {
          const mark = document.createElement("div");
          mark.className = `pdfjs-search-highlight${index === activeIndexRef.current ? " is-active" : ""}`;
          mark.dataset.match = String(index);
          Object.assign(mark.style, {
            left: `${rect.left - left}px`, top: `${rect.top - top}px`,
            width: `${rect.width}px`, height: `${rect.height}px`,
          });
          group.append(mark);
        }
        layer.append(group);
        if (index === activeIndexRef.current) activeElement = group;
      }
      if (activeElement) activeMatchRef.current(activeIndexRef.current, activeElement);
    };
    syncHighlightsRef.current = syncHighlights;

    // Links never navigate the window. Internal links are PDF.js anchors whose
    // own click handler calls the link service below; any other anchor is a
    // link out of the document, handed to the reader. Middle clicks never open
    // a window.
    const onLinkClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>(".annotationLayer a") : null;
      if (!link) return;
      const href = link.getAttribute("href") ?? "";
      if (!href || href.startsWith("#")) {
        if (event.type === "auxclick") event.preventDefault();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "click" ? event.button === 0 : event.button === 1) linksRef.current?.external(href);
    };
    const linkContainer = containerRef.current;
    linkContainer?.addEventListener("click", onLinkClick, true);
    linkContainer?.addEventListener("auxclick", onLinkClick, true);

    void loadPdfJsViewer().then(({ EventBus, PDFViewer, ScrollMode, PDFLinkService }: PdfJsViewerModule) => {
      const container = containerRef.current;
      const viewerElement = viewerRef.current;
      if (disposed || !container || !viewerElement) return;
      eventBus = new EventBus();
      // PDF.js draws link anchors through this service; every jump goes to
      // the reader, which keeps its own zoom, layout and history.
      class ClioLinkService extends PDFLinkService {
        override async goToDestination(dest: string | unknown[]) { linksRef.current?.destination(dest); }
        override goToPage(value: number | string) {
          const page = typeof value === "number" ? value : Number(value);
          if (Number.isInteger(page)) linksRef.current?.page(page);
        }
        override goToXY() {}
        override setHash() {}
        override executeNamedAction(action: string) { linksRef.current?.namedAction(action); }
        override async executeSetOCGState() {}
      }
      const linkService = new ClioLinkService({ eventBus });
      viewer = new PDFViewer({
        container,
        viewer: viewerElement,
        eventBus,
        linkService,
        textLayerMode: 1,
        // Shows annotation appearances and the link layer; forms stay non-interactive.
        annotationMode: AnnotationMode.ENABLE,
        removePageBorders: true,
        minDurationToUpdateCanvas: 500,
        maxCanvasPixels: MAX_CANVAS_PIXELS,
        imagesRightClickMinSize: 0,
      });
      scrollModeRef.current = ScrollMode;
      linkService.setViewer(viewer);
      viewerHandle.current = viewer;
      highlightObserver = new ResizeObserver(() => {
        if (highlightFrame !== undefined) cancelAnimationFrame(highlightFrame);
        highlightFrame = requestAnimationFrame(() => {
          highlightFrame = undefined;
          for (const number of matchesRef.current.keys()) syncHighlights(number);
        });
      });
      highlightObserver.observe(container);
      highlightObserver.observe(viewerElement);
      const pageChanged = (event: { pageNumber?: number }) => {
        if (scalingRef.current) return;
        if (event.pageNumber && event.pageNumber !== pageNumberRef.current) {
          reportedPagesRef.current.push(event.pageNumber);
          pageChangeRef.current(event.pageNumber);
        }
        refreshRecolor();
      };
      const pageRendering = (event: { pageNumber?: number; source?: unknown }) => {
        if (disposed || !viewer || !pdfRef.current || viewer.pdfDocument !== pdfRef.current || !event.pageNumber) return;
        const pageView = viewer.getPageView(event.pageNumber - 1) as PageViewLayers | undefined;
        if (!pageView || (event.source !== pageView && event.source !== pageView.detailView)) return;
        const renderView = event.source as RenderViewLayers;
        if (renderView.canvas) {
          cancelCanvas(renderView.canvas);
          // This event precedes PDF.js's progressive/complete canvas insertion.
          if (pixelMode()) hideCanvas(renderView.canvas);
        }
        pruneDetailPristines();
      };
      const pageRendered = (event: { pageNumber?: number; error?: unknown; source?: unknown; cssTransform?: boolean }) => {
        if (disposed || !viewer || !pdfRef.current || viewer.pdfDocument !== pdfRef.current) return;
        if (event.pageNumber) {
          const pageNum = event.pageNumber;
          const pageView = viewer.getPageView(pageNum - 1) as PageViewLayers | undefined;
          // A previous document can finish rendering after this page number is reused.
          if (!pageView || (event.source !== pageView &&
            (!pageView.detailView || event.source !== pageView.detailView))) return;
          if (event.error) {
            renderErrorRef.current(`Could not render page ${pageNum}: ${String(event.error)}`);
          }
          const canvas = pageView.canvas;
          if (event.source === pageView && canvas && canvas.width > 0 && canvas.height > 0) {
            cancelCanvas(canvas);
            const bitmapChanged = !event.cssTransform;
            // Only this renderer's new bitmap is pristine. Detail completion
            // and CSS transforms must never recapture the recolored main image.
            if (bitmapChanged) completed.delete(canvas);
            let pristine = pristineCanvasesRef.current.get(pageNum);
            if (bitmapChanged || !pristine || pristine.width !== canvas.width || pristine.height !== canvas.height) {
              if (!pristine || pristine.width !== canvas.width || pristine.height !== canvas.height) {
                pristine = document.createElement("canvas");
                pristine.width = canvas.width;
                pristine.height = canvas.height;
                pristineCanvasesRef.current.set(pageNum, pristine);
              }
              const pCtx = pristine.getContext("2d");
              if (pCtx) {
                pCtx.clearRect(0, 0, pristine.width, pristine.height);
                pCtx.drawImage(canvas, 0, 0);
              }
            }
          }
          pruneDetailPristines();
          if (event.source === pageView.detailView) {
            captureDetailPristine(pageNum, pageView);
            if (!detailPristineCanvasesRef.current.has(pageNum) && pageView.detailView?.canvas) {
              showCanvas(pageView.detailView.canvas);
            }
          }
          prunePristineCanvases(pristineCanvasesRef.current, viewer, pageNum);
          refreshRecolor();
          if (event.source === pageView && canvas) reportHue(pageNum);
          pageRenderedRef.current?.(pageNum);
          // Hidden for a recolour: finish reports it once it shows.
          if (event.source === pageView && canvas && !hiddenVisibility.has(canvas)) pageShownRef.current?.(pageNum);
          if (backgroundRef.current) scheduleTrimRef.current();
        }
      };
      /** The first drawn page: the document's hue, from it if it is page 1, else from page 1 drawn small behind it. */
      const reportHue = (pageNum: number) => {
        const pdf = pdfRef.current;
        if (!pdf || !hueRef.current || huedPdfRef.current === pdf) return;
        huedPdfRef.current = pdf;
        const pristine = pageNum === 1 ? pristineCanvasesRef.current.get(1) : undefined;
        if (pristine) { hueRef.current(canvasHue(pristine)); return; }
        void firstPageHue(pdf, () => !!(viewer?.getPageView(0) as PageViewLayers | undefined)?.renderingState)
          .then(hue => { if (!disposed && pdfRef.current === pdf) hueRef.current?.(hue); });
      };
      const pagesInitialized = () => {
        if (!viewer) return;
        const desiredSpread = spreadRef.current ? 1 : 0;
        if (viewer.spreadMode !== desiredSpread) viewer.spreadMode = desiredSpread;
        const ScrollMode = scrollModeRef.current;
        if (ScrollMode) {
          const desiredScroll = continuousScrollingRef.current ? ScrollMode.VERTICAL : ScrollMode.PAGE;
          if (viewer.scrollMode !== desiredScroll) viewer.scrollMode = desiredScroll;
        }
        const targetScale = scaleRef.current / PixelsPerInch.PDF_TO_CSS_UNITS;
        if (Number.isFinite(targetScale) && targetScale > 0 && !isScaleEffectivelyEqual(viewer.currentScale, targetScale)) {
          viewer.currentScale = targetScale;
        }
        if (viewer.currentPageNumber !== pageNumberRef.current) {
          viewer.currentPageNumber = pageNumberRef.current;
        }
        syncPageElements();
      };
      const textRendered = (event: { pageNumber?: number; source?: unknown }) => {
        if (!disposed && viewer?.pdfDocument === pdfRef.current && event.pageNumber &&
          viewer?.getPageView(event.pageNumber - 1) === event.source) {
          syncHighlights(event.pageNumber);
          pageRenderedRef.current?.(event.pageNumber);
        }
      };
      const linksRendered = (event: { source?: unknown }) => {
        const pdf = pdfRef.current;
        if (!disposed && pdf && viewer?.pdfDocument === pdf) void learnPdfLinks(pdf, event.source);
      };
      listeners = [
        ["pagechanging", pageChanged],
        ["pagesinit", pagesInitialized],
        ["pagerender", pageRendering],
        ["pagerendered", pageRendered],
        ["textlayerrendered", textRendered],
        ["annotationlayerrendered", linksRendered],
      ];
      for (const [name, listener] of listeners) eventBus.on(name, listener);
      viewer.setDocument(pdfRef.current);
    }).catch((cause: unknown) => {
      renderErrorRef.current(`Could not initialize the PDF.js viewer: ${cause instanceof Error ? cause.message : String(cause)}`);
    });

    return () => {
      disposed = true;
      linkContainer?.removeEventListener("click", onLinkClick, true);
      linkContainer?.removeEventListener("auxclick", onLinkClick, true);
      if (trimTimer !== undefined) window.clearTimeout(trimTimer);
      scheduleTrimRef.current = () => {};
      highlightObserver?.disconnect();
      if (highlightFrame !== undefined) cancelAnimationFrame(highlightFrame);
      cancelRecolor();
      cancelRecolorRef.current = () => {};
      refreshRecolorRef.current = () => {};
      if (eventBus) for (const [name, listener] of listeners) eventBus.off(name, listener);
      viewer?.setDocument(null);
      viewerHandle.current = null;
      pageElementsRef.current([]);
      clearPristineCanvases(pristineCanvasesRef.current);
      clearDetailPristines(detailPristineCanvasesRef.current);
    };
  }, [containerRef, viewerRef, viewerHandle]);

  useLayoutEffect(() => {
    pdfRef.current = pdf;
    reportedPagesRef.current = [];
    syncedPageRef.current = null;
    return () => {
      // Invalidate before releasing resources so late events cannot recreate them.
      pdfRef.current = null;
      cancelRecolorRef.current();
      clearPristineCanvases(pristineCanvasesRef.current);
      clearDetailPristines(detailPristineCanvasesRef.current);
    };
  }, [pdf]);

  useEffect(() => {
    viewerHandle.current?.setDocument(pdf);
  }, [pdf, viewerHandle]);

  useLayoutEffect(() => {
    const viewer = viewerHandle.current;
    if (!viewer || !pdf || viewer.pdfDocument !== pdf || !viewer.getPageView(0)) return;
    const scrollTop = viewer.container.scrollTop;
    const targetScale = scale / PixelsPerInch.PDF_TO_CSS_UNITS;
    const ScrollMode = scrollModeRef.current;
    const desiredScroll = continuousScrolling ? ScrollMode?.VERTICAL : ScrollMode?.PAGE;
    if (viewer.spreadMode !== (spread ? 1 : 0) ||
      (desiredScroll !== undefined && viewer.scrollMode !== desiredScroll) ||
      (Number.isFinite(targetScale) && targetScale > 0 && !isScaleEffectivelyEqual(viewer.currentScale, targetScale))) {
      cancelRecolorRef.current();
    }
    const desiredSpread = spread ? 1 : 0;
    if (viewer.spreadMode !== desiredSpread) {
      viewer.spreadMode = desiredSpread;
    }
    if (ScrollMode) {
      const desiredScroll = continuousScrolling ? ScrollMode.VERTICAL : ScrollMode.PAGE;
      if (viewer.scrollMode !== desiredScroll) {
        viewer.scrollMode = desiredScroll;
      }
    }
    if (Number.isFinite(targetScale) && targetScale > 0 && !isScaleEffectivelyEqual(viewer.currentScale, targetScale)) {
      const before = viewer.currentPageNumber;
      scalingRef.current = true;
      // A new scale scrolls to the place PDF.js last recorded, a frame old: after a jump, the page left behind.
      // Only for a new page: on a resize this could pick a neighbour and lose the place kept on this one.
      if (pageNumber !== syncedPageRef.current) viewer.update();
      viewer.currentScale = targetScale;
      scalingRef.current = false;
      const after = viewer.currentPageNumber;
      if (after !== before && after !== pageNumber) {
        reportedPagesRef.current.push(after);
        pageChangeRef.current(after);
      }
    }
    // Setting the page scrolls to its top. In continuous scrolling only a page that was asked for
    // does: one PDF.js reported while scrolling, or one shown already, must not move the view.
    const reported = reportedPagesRef.current;
    const followed = reported.indexOf(pageNumber);
    if (viewer.currentPageNumber !== pageNumber) {
      if (!continuousScrolling || (followed < 0 && pageNumber !== syncedPageRef.current)) viewer.currentPageNumber = pageNumber;
      // The view has moved back since that report, which said nothing new then.
      else if (followed >= 0 && followed === reported.length - 1) pageChangeRef.current(viewer.currentPageNumber);
    }
    reported.splice(0, followed + 1);
    syncedPageRef.current = pageNumber;
    const moved = viewer.container.scrollTop - scrollTop;
    if (moved) layoutScrollRef.current?.(moved);
    refreshRecolorRef.current();
    for (const number of matchesRef.current.keys()) syncHighlightsRef.current(number);
  }, [pdf, pageNumber, scale, spread, continuousScrolling, viewerHandle]);

  useEffect(() => {
    const viewer = viewerHandle.current;
    if (!viewer) return;
    for (let number = 1; number <= viewer.pagesCount; number += 1) syncHighlightsRef.current(number);
  }, [matchesByPage, activeMatch, viewerHandle]);

  useLayoutEffect(() => {
    const last = drawnColorsRef.current;
    drawnColorsRef.current = { settings: recolorSettings, previewing };
    // A choice kept as it was shown: nothing to draw.
    if (last.settings === recolorSettings && last.previewing !== previewing) return;
    cancelRecolorRef.current();
    refreshRecolorRef.current(true, previewing || last.previewing);
  }, [recolorSettings, previewing, viewerHandle]);

  const wasBackgroundRef = useRef(background);
  useEffect(() => {
    if (background) {
      wasBackgroundRef.current = true;
      // Left during a theme preview: a page kept in the colour shown must not come back in it.
      if (viewerRef.current?.querySelector("canvas[data-held]")) refreshRecolorRef.current(true);
      cancelRecolorRef.current();
      scheduleTrimRef.current();
      return;
    }
    if (!wasBackgroundRef.current) return;
    wasBackgroundRef.current = false;
    // Shown again: redraw what the trim released, if it released anything.
    if (trimmedRef.current) viewerHandle.current?.update();
    trimmedRef.current = false;
    refreshRecolorRef.current();
  }, [background, releaseDocument, viewerRef, viewerHandle]);

  return null;
}
