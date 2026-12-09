import { marchLevels } from "../core/marchingSquares";
import type { AmbientPalette } from "../core/palette";
import { applyStroke, clearSurface, type AmbientEngine, type EngineSize, type EngineStyle, type FieldSource } from "./types";

/**
 * Typographic topography: stepped isolines over a scalar field source, via marching
 * squares on a fixed grid of CELL_CSS cells. The field source is injected, so a later
 * source needs no engine change.
 *
 * Row-incremental: with stepped (non-interpolated) contours, a cell's segments depend
 * only on which level band each corner falls in, plus the centre average for saddle
 * cells. Each update recomputes only cell rows where a band or a saddle resolution
 * changed, and `draw` clears and restrokes only those rows (clipped, with a margin),
 * which is pixel-identical to a full redraw. Interpolated contours, level shift, a new
 * context, `init` and `still` take the full path.
 */

export const CELL_CSS = 8;

export interface TopographyOptions {
  levels?: number;
  /** Lowest/highest contour value; the lowest stays above the drift floor so white space stays empty. */
  minLevel?: number;
  maxLevel?: number;
  /** Interpolated crossings (smooth) or edge midpoints (stepped 45°/90°). */
  interpolate?: boolean;
  /** Contour steps per second for the optional slow level shift; 0 disables. */
  levelShiftRate?: number;
}

export function createTopographyEngine(source: FieldSource, options: TopographyOptions = {}): AmbientEngine {
  const levels = options.levels ?? 8;
  const minLevel = options.minLevel ?? 0.14;
  const maxLevel = options.maxLevel ?? 0.96;
  const interpolate = options.interpolate ?? false;
  const levelShiftRate = options.levelShiftRate ?? 0;
  const step = (maxLevel - minLevel) / levels;

  let cols = 0;
  let rows = 0;
  let cellRows = 0;
  let unit = CELL_CSS; // backing pixels per grid unit
  let field = new Float32Array(0);
  let bands = new Uint8Array(0);
  let palette: AmbientPalette | null = null;
  let style: EngineStyle = { strokeWidth: 1, useAccent: false };
  const levelValues = new Float32Array(levels);
  let lastPhase = NaN;

  // Per cell row: segments (grid units), accent segments, saddles as flat [x, level, above].
  let rowSegments: number[][] = [];
  let rowAccent: number[][] = [];
  let rowSaddles: number[][] = [];
  let changed = new Uint8Array(0); // rows changed by the current update
  let pendingRows = new Uint8Array(0); // rows changed since the last draw
  let strokeRows = new Uint8Array(0); // scratch for draw
  let computed = false;
  let needsFullDraw = true;
  let lastCtx: CanvasRenderingContext2D | null = null;

  const accentIndex = () => (style.useAccent ? Math.floor(levels / 2) : -1);

  /** Number of levels at or below v, using the same comparisons as marching squares. */
  function bandOf(v: number): number {
    let b = Math.floor((v - levelValues[0]) / step) + 1;
    if (b < 0) b = 0;
    else if (b > levels) b = levels;
    while (b < levels && v >= levelValues[b]) b++;
    while (b > 0 && v < levelValues[b - 1]) b--;
    return b;
  }

  function marchRow(row: number) {
    rowSegments[row].length = 0;
    rowAccent[row].length = 0;
    rowSaddles[row].length = 0;
    const accent = accentIndex();
    marchLevels(
      field, cols, rows, levelValues, interpolate,
      (k, r) => (k === accent ? rowAccent[r] : rowSegments[r]),
      row, row + 1,
      (x, r, k, above) => rowSaddles[r].push(x, k, above ? 1 : 0),
    );
  }

  function compute(t: number, forceFull: boolean) {
    source.sample(field, t);
    const phase = levelShiftRate > 0 ? (t * levelShiftRate) % 1 : 0.5;
    const levelsChanged = phase !== lastPhase;
    if (levelsChanged) {
      for (let k = 0; k < levels; k++) levelValues[k] = minLevel + (k + phase) * step;
      lastPhase = phase;
    }

    if (forceFull || !computed || interpolate || levelsChanged) {
      for (let i = 0; i < field.length; i++) bands[i] = bandOf(field[i]);
      for (let r = 0; r < cellRows; r++) marchRow(r);
      computed = true;
      needsFullDraw = true;
      return;
    }

    changed.fill(0);
    for (let y = 0; y < rows; y++) {
      const offset = y * cols;
      let rowChanged = false;
      for (let x = 0; x < cols; x++) {
        const b = bandOf(field[offset + x]);
        if (b !== bands[offset + x]) {
          bands[offset + x] = b;
          rowChanged = true;
        }
      }
      if (rowChanged) {
        if (y > 0) changed[y - 1] = 1;
        if (y < cellRows) changed[y] = 1;
      }
    }
    // Rows whose bands are unchanged can still differ where a saddle's centre average crossed its level.
    for (let r = 0; r < cellRows; r++) {
      if (changed[r]) continue;
      const saddles = rowSaddles[r];
      for (let i = 0; i < saddles.length; i += 3) {
        const x = saddles[i];
        const top = r * cols + x;
        const centre = (field[top] + field[top + 1] + field[top + cols + 1] + field[top + cols]) / 4;
        if ((centre >= levelValues[saddles[i + 1]] ? 1 : 0) !== saddles[i + 2]) {
          changed[r] = 1;
          break;
        }
      }
    }
    for (let r = 0; r < cellRows; r++) {
      if (!changed[r]) continue;
      marchRow(r);
      pendingRows[r] = 1;
    }
  }

  function pathRows(ctx: CanvasRenderingContext2D, lists: number[][], include: Uint8Array | null) {
    const offset = style.strokeWidth % 2 === 1 ? 0.5 : 0;
    ctx.beginPath();
    let any = false;
    for (let r = 0; r < lists.length; r++) {
      if (include && !include[r]) continue;
      const list = lists[r];
      for (let i = 0; i < list.length; i += 4) {
        ctx.moveTo(Math.round(list[i] * unit) + offset, Math.round(list[i + 1] * unit) + offset);
        ctx.lineTo(Math.round(list[i + 2] * unit) + offset, Math.round(list[i + 3] * unit) + offset);
        any = true;
      }
    }
    return any;
  }

  function strokeRowSets(ctx: CanvasRenderingContext2D, include: Uint8Array | null) {
    if (!palette) return;
    applyStroke(ctx, palette.stroke, style);
    if (pathRows(ctx, rowSegments, include)) ctx.stroke();
    if (style.useAccent) {
      applyStroke(ctx, palette.accent, style);
      if (pathRows(ctx, rowAccent, include)) ctx.stroke();
    }
  }

  function drawFull(ctx: CanvasRenderingContext2D) {
    if (!palette) return;
    clearSurface(ctx, palette);
    strokeRowSets(ctx, null);
    pendingRows.fill(0);
    needsFullDraw = false;
    lastCtx = ctx;
  }

  function drawIncremental(ctx: CanvasRenderingContext2D) {
    if (!palette) return;
    const width = ctx.canvas.width;
    const height = ctx.canvas.height;
    // Pixels a row's strokes can touch beyond its cell band: half width, square cap, antialiasing.
    const margin = Math.ceil(style.strokeWidth) + 2;
    const regions: number[] = [];
    for (let r = 0; r < cellRows; r++) {
      if (!pendingRows[r]) continue;
      let end = r;
      while (end + 1 < cellRows && pendingRows[end + 1]) end++;
      const y0 = Math.max(0, Math.floor(r * unit) - margin);
      const y1 = Math.min(height, Math.ceil((end + 1) * unit) + margin);
      if (regions.length > 0 && y0 <= regions[regions.length - 1]) regions[regions.length - 1] = Math.max(regions[regions.length - 1], y1);
      else regions.push(y0, y1);
      r = end;
    }
    pendingRows.fill(0);
    if (regions.length === 0) return;

    // Restroke every row whose strokes can reach a cleared region.
    strokeRows.fill(0);
    for (let i = 0; i < regions.length; i += 2) {
      const first = Math.max(0, Math.floor((regions[i] - margin) / unit) - 1);
      const last = Math.min(cellRows - 1, Math.ceil((regions[i + 1] + margin) / unit) + 1);
      for (let r = first; r <= last; r++) strokeRows[r] = 1;
    }

    ctx.save();
    ctx.beginPath();
    for (let i = 0; i < regions.length; i += 2) ctx.rect(0, regions[i], width, regions[i + 1] - regions[i]);
    ctx.clip();
    ctx.fillStyle = palette.background;
    for (let i = 0; i < regions.length; i += 2) ctx.fillRect(0, regions[i], width, regions[i + 1] - regions[i]);
    strokeRowSets(ctx, strokeRows);
    ctx.restore();
  }

  const engine: AmbientEngine = {
    name: "topography",
    init(size: EngineSize, seed, nextPalette, nextStyle) {
      palette = nextPalette;
      style = nextStyle;
      unit = CELL_CSS * size.pixelsPerCss;
      cols = Math.floor(size.cssWidth / CELL_CSS) + 1;
      rows = Math.floor(size.cssHeight / CELL_CSS) + 1;
      cellRows = Math.max(0, rows - 1);
      field = new Float32Array(cols * rows);
      bands = new Uint8Array(cols * rows);
      rowSegments = Array.from({ length: cellRows }, () => []);
      rowAccent = Array.from({ length: cellRows }, () => []);
      rowSaddles = Array.from({ length: cellRows }, () => []);
      changed = new Uint8Array(cellRows);
      pendingRows = new Uint8Array(cellRows);
      strokeRows = new Uint8Array(cellRows);
      lastPhase = NaN;
      computed = false;
      needsFullDraw = true;
      lastCtx = null;
      source.init(cols, rows, CELL_CSS, seed);
    },
    update(t) {
      compute(t, false);
    },
    draw(ctx) {
      if (needsFullDraw || ctx !== lastCtx) drawFull(ctx);
      else drawIncremental(ctx);
    },
    still(ctx, t) {
      compute(t, true);
      drawFull(ctx);
    },
    dispose() {
      source.dispose();
      field = new Float32Array(0);
      bands = new Uint8Array(0);
      rowSegments = [];
      rowAccent = [];
      rowSaddles = [];
      palette = null;
      lastCtx = null;
      computed = false;
    },
  };
  return engine;
}
