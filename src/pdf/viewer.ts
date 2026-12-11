import * as pdfjs from "pdfjs-dist";
import type { EventBus, PDFLinkService, PDFViewer, ScrollMode } from "pdfjs-dist/web/pdf_viewer.mjs";

export type PdfJsViewerModule = {
  EventBus: typeof EventBus;
  PDFViewer: typeof PDFViewer;
  ScrollMode: typeof ScrollMode;
  PDFLinkService: typeof PDFLinkService;
};

let viewerModule: Promise<PdfJsViewerModule> | null = null;

export function loadPdfJsViewer(): Promise<PdfJsViewerModule> {
  if (!viewerModule) {
    (globalThis as typeof globalThis & { pdfjsLib?: typeof pdfjs }).pdfjsLib = pdfjs;
    viewerModule = import("pdfjs-dist/web/pdf_viewer.mjs");
  }
  return viewerModule;
}
