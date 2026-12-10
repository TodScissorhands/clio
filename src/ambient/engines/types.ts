import type { AmbientPalette } from "../core/palette";

export interface EngineSize {
  /** Logical (CSS px) surface size. */
  cssWidth: number;
  cssHeight: number;
  /** Backing-buffer pixels per CSS px (devicePixelRatio × resolution scale). */
  pixelsPerCss: number;
}

export interface EngineStyle {
  /** Stroke width in backing-buffer pixels. */
  strokeWidth: number;
  /** Draw one designated element in the palette accent (at most one accent). */
  useAccent: boolean;
}

/**
 * Shared engine contract. Engines receive no events, document state or reader
 * references; they only compute and draw a field.
 */
export interface AmbientEngine {
  readonly name: string;
  init(size: EngineSize, seed: number, palette: AmbientPalette, style: EngineStyle): void;
  update(t: number): void;
  draw(ctx: CanvasRenderingContext2D): void;
  /** Draw the reduced-motion still frame for field time `t`. */
  still(ctx: CanvasRenderingContext2D, t: number): void;
  dispose(): void;
  /**
   * Optional: advance preparation of the reduced-motion still by one bounded slice;
   * returns true when `still()` can show the finished image. Driven by the scheduler.
   */
  prepareStill?(): boolean;
  /** Optional: whether `still()` can show the finished image without preparation. */
  stillReady?(): boolean;
  /** Optional: whether the image is final (a finished still), so the host can stop updating. */
  finished?(): boolean;
  /** Optional lab diagnostics (phase, progress); never used for behaviour. */
  describe?(): Record<string, unknown>;
}

/** Scalar field sampled on a node grid, values nominally in [0, 1]. */
export interface FieldSource {
  init(cols: number, rows: number, cellCss: number, seed: number): void;
  sample(out: Float32Array, t: number): void;
  dispose(): void;
}

export function clearSurface(ctx: CanvasRenderingContext2D, palette: AmbientPalette): void {
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

export function applyStroke(ctx: CanvasRenderingContext2D, colour: string, style: EngineStyle): void {
  ctx.strokeStyle = colour;
  ctx.lineWidth = style.strokeWidth;
  ctx.lineCap = "square";
  ctx.lineJoin = "miter";
}
