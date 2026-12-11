/**
 * Motion v1 idle screen: the window is a frame onto one fixed scene.
 *
 * The scene is anchored at the host's top-left corner: scene position (x, y) in CSS px is always
 * drawn at the same place inside the host. A larger host shows more of the scene, a smaller one
 * less; nothing already on screen moves or is redrawn differently. Every style's canvas covers
 * the scene extent from the start, so a resize within the screen reveals art already drawn. Pure
 * sizing rules only, so they can be tested without a browser.
 */

export interface Size {
  width: number;
  height: number;
}

/** Scene areas are rounded up to this step. */
export const SCENE_STEP_CSS = 64;
/** Largest drawing buffer side used, in device px (well inside common WebGL limits). */
export const MAX_BUFFER_PX = 8192;

const roundUp = (value: number, step: number) => Math.max(step, Math.ceil(Math.max(0, value) / step) * step);

/**
 * The fixed scene area, for every style: large enough for the host and for the whole screen, so
 * resizing within the screen (maximising included) never needs more scene or a larger canvas.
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

/** Limits a CSS size so its drawing buffer stays within `maxPx` device px per side. */
export function capToBuffer(size: Size, pixelsPerCss: number, maxPx = MAX_BUFFER_PX): Size {
  const limit = Math.floor(maxPx / Math.max(1e-6, pixelsPerCss));
  return { width: Math.min(size.width, limit), height: Math.min(size.height, limit) };
}

export const sameSize = (a: Size | null, b: Size | null) => !!a && !!b && a.width === b.width && a.height === b.height;
