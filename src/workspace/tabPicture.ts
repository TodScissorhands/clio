/**
 * A still picture of a tab's visible pages, kept in memory only, shown while
 * the tab wakes so the reader never flashes empty (docs/DESIGN.md, Document
 * tabs). It is drawn when the tab goes to sleep, at CSS pixel size (one image
 * pixel per CSS pixel, so about the window size), and kept as that canvas
 * until it is encoded as a JPEG when the reader is idle: drawing is about
 * free, encoding takes a frame's worth of main thread.
 */
export type TabPicture = {
  /** The drawn picture until it is encoded; then null. */
  canvas: HTMLCanvasElement | null;
  /** The JPEG object URL once encoded. */
  url: string | null;
  /** The viewport's place inside its slot, in CSS pixels. */
  left: number; top: number; width: number; height: number;
  /** Window size when taken: after a resize the pages no longer line up. */
  windowWidth: number; windowHeight: number;
};

const JPEG_QUALITY = 0.82;

/**
 * Draws the rendered page canvases inside `viewport` onto its background
 * colour, synchronously (call it before the reader unmounts); null when
 * nothing is rendered.
 */
export function drawTabPicture(slot: HTMLElement, viewport: HTMLElement): TabPicture | null {
  const bounds = viewport.getBoundingClientRect();
  const width = Math.round(bounds.width), height = Math.round(bounds.height);
  if (width <= 0 || height <= 0) return null;
  const canvases = [...viewport.querySelectorAll<HTMLCanvasElement>(".page canvas")].filter(canvas =>
    canvas.width > 0 && canvas.height > 0 && canvas.style.visibility !== "hidden" && !canvas.closest("[hidden]"));
  const work = document.createElement("canvas");
  work.width = width; work.height = height;
  const context = work.getContext("2d");
  if (!context) return null;
  context.fillStyle = getComputedStyle(viewport).backgroundColor || "transparent";
  context.fillRect(0, 0, width, height);
  let drawn = false;
  for (const canvas of canvases) {
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom ||
      rect.right <= bounds.left || rect.left >= bounds.right) continue;
    try {
      context.drawImage(canvas, rect.left - bounds.left, rect.top - bounds.top, rect.width, rect.height);
      drawn = true;
    } catch { /* A canvas PDF.js is resetting: skip it. */ }
  }
  const slotBounds = slot.getBoundingClientRect();
  const placement = {
    left: bounds.left - slotBounds.left, top: bounds.top - slotBounds.top, width, height,
    windowWidth: window.innerWidth, windowHeight: window.innerHeight,
  };
  if (!drawn) { work.width = 0; work.height = 0; return null; }
  return { canvas: work, url: null, ...placement };
}

/** Encodes a drawn picture as a JPEG and frees its canvas; false if it was released or failed. */
export function encodeTabPicture(picture: TabPicture): Promise<boolean> {
  const canvas = picture.canvas;
  if (!canvas || picture.url) return Promise.resolve(false);
  return new Promise(resolve => {
    canvas.toBlob(blob => {
      if (!blob || picture.canvas !== canvas) { resolve(false); return; }
      picture.url = URL.createObjectURL(blob);
      picture.canvas = null;
      canvas.width = 0; canvas.height = 0;
      resolve(true);
    }, "image/jpeg", JPEG_QUALITY);
  });
}

export function releaseTabPicture(picture: TabPicture): void {
  if (picture.url) URL.revokeObjectURL(picture.url);
  if (picture.canvas) { picture.canvas.width = 0; picture.canvas.height = 0; }
  picture.url = null;
  picture.canvas = null;
}

/** Whether `picture` still lines up with the window as it is now. */
export function pictureFits(picture: TabPicture): boolean {
  return Math.abs(picture.windowWidth - window.innerWidth) <= 1 && Math.abs(picture.windowHeight - window.innerHeight) <= 1;
}
