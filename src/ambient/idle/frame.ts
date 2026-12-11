/**
 * Motion v1 idle screen: the window is a frame onto one fixed scene.
 *
 * The scene is anchored at the host's top-left corner: scene position (x, y) in CSS px is always
 * drawn at the same place inside the host. A larger host shows more of the scene, a smaller one
 * less; nothing already on screen moves or is redrawn differently. Pure sizing rules only, so
 * they can be tested without a browser.
 */

export interface Size {
  width: number;
  height: number;
}

/** Scene areas for styles that keep state (streaks, stills) are rounded up to this step. */
export const SCENE_STEP_CSS = 64;
/** Contours grow their canvas in steps this large, so a drag does not resize it on every event. */
export const CONTOUR_STEP_CSS = 256;
/** Largest drawing buffer side used, in device px (well inside common WebGL limits). */
export const MAX_BUFFER_PX = 8192;

const roundUp = (value: number, step: number) => Math.max(step, Math.ceil(Math.max(0, value) / step) * step);

/**
 * The fixed scene area for styles that keep state: large enough for the host and for the whole
 * screen, so resizing within the screen (maximising included) never needs more scene.
 */
export function sceneExtent(host: Size, screen: Size): Size {
  return {
    width: roundUp(Math.max(host.width, screen.width), SCENE_STEP_CSS),
    height: roundUp(Math.max(host.height, screen.height), SCENE_STEP_CSS),
  };
}

/** Whether the host shows area outside a scene extent (a window larger than the screen). */
export function outgrows(host: Size, extent: Size): boolean {
  return host.width > extent.width || host.height > extent.height;
}

/**
 * The contour canvas size (CSS px) for a host. Without `allowShrink` it only grows, to the next
 * step at once; shrinking (a saving, never visible) is left to a debounced call with
 * `allowShrink`.
 */
export function contourCanvas(host: Size, current: Size | null, allowShrink: boolean): Size {
  const target = { width: roundUp(host.width, CONTOUR_STEP_CSS), height: roundUp(host.height, CONTOUR_STEP_CSS) };
  if (!current || allowShrink) return target;
  return { width: Math.max(current.width, target.width), height: Math.max(current.height, target.height) };
}

/** Limits a CSS size so its drawing buffer stays within `maxPx` device px per side. */
export function capToBuffer(size: Size, pixelsPerCss: number, maxPx = MAX_BUFFER_PX): Size {
  const limit = Math.floor(maxPx / Math.max(1e-6, pixelsPerCss));
  return { width: Math.min(size.width, limit), height: Math.min(size.height, limit) };
}

export const sameSize = (a: Size | null, b: Size | null) => !!a && !!b && a.width === b.width && a.height === b.height;
