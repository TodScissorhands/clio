/**
 * A PDF's colour for the chrome (docs/DESIGN.md, Document tabs): the hue of
 * its first page, whatever page is shown, in the page's own colours. When the
 * first page is the one shown its finished picture is read; otherwise it is
 * drawn once, at the small size the hue needs, after the page shown.
 */
import { AnnotationMode } from "pdfjs-dist";
import { HUE_HEIGHT, HUE_WIDTH, hueSize, strongestHue } from "../ambient/core/coverHue";
import { shrinkSteps } from "../workspace/tabPicture";
import type { PdfDocument } from "./engine";

/** A first page not drawn within this long gives no colour. */
const HUE_LIMIT_MS = 5000;

/** The hue of a finished page picture that has not been recoloured, or null. */
export function canvasHue(page: HTMLCanvasElement): number | null {
  const size = hueSize(page.width, page.height);
  let source = page;
  const steps: HTMLCanvasElement[] = [];
  try {
    for (const width of shrinkSteps(page.width, size.width)) {
      const canvas = document.createElement("canvas");
      steps.push(canvas);
      canvas.width = width;
      canvas.height = Math.max(1, Math.round(page.height * width / page.width));
      const context = canvas.getContext("2d");
      if (!context) return null;
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      source = canvas;
    }
    return strongestHue(source.getContext("2d")!.getImageData(0, 0, source.width, source.height));
  } finally {
    for (const canvas of steps) { canvas.width = 0; canvas.height = 0; }
  }
}

/** The hue of `pdf`'s first page, drawn small; null for none, a failure or after HUE_LIMIT_MS. `inUse`: the viewer has that page, so its data stays. */
export async function firstPageHue(pdf: PdfDocument, inUse: () => boolean): Promise<number | null> {
  const canvas = document.createElement("canvas");
  let timer: number | undefined;
  try {
    const page = await pdf.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(HUE_WIDTH / natural.width, HUE_HEIGHT / natural.height) });
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const task = page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE });
    timer = window.setTimeout(() => task.cancel(), HUE_LIMIT_MS);
    await task.promise;
    const hue = strongestHue(canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height));
    if (!inUse()) page.cleanup();
    return hue;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
    canvas.width = 0;
    canvas.height = 0;
  }
}
