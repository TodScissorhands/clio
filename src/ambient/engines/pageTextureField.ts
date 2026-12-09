import { createNoise3, type Noise3 } from "../core/noise";
import { createRng, deriveSeed, rngInt, type Rng } from "../core/rng";
import type { FieldSource } from "./types";

/**
 * Abstract page-texture field: the typographic colour of an imaginary page.
 *
 * A static seeded layout of line bands (baseline rhythm, ragged right, indents,
 * paragraph gaps, optionally two columns) is rasterized onto the node grid and blurred
 * once, so text blocks become hills and white space valleys. Only a low-amplitude,
 * low-frequency noise drift moves over time; the layout itself never animates.
 *
 * Contains no glyph shapes, no real text and no document data.
 */

/** Baseline pitch in CSS px: a multiple of the 8px spacing step. */
const LINE_PITCH_CSS = 24;
/** Thickness of a line band in CSS px. */
const BAND_CSS = 8;
const BLUR_PASSES = 3;
const DRIFT_AMPLITUDE = 0.09;
const DRIFT_SPATIAL_CSS = 260;
const DRIFT_SPEED = 0.035;
/**
 * The drift is sampled every DRIFT_STEP nodes (32 CSS px at 8px cells) and bilinearly
 * interpolated. Its feature size is ~260px, so the coarse grid follows it closely:
 * maximum error ≈ 0.0025, about 2.4% of the contour level spacing.
 */
const DRIFT_STEP = 4;

export interface PageTextureOptions {
  /** Probability of a two-column layout. */
  twoColumnChance?: number;
}

export function createPageTextureField(options: PageTextureOptions = {}): FieldSource {
  let cols = 0;
  let rows = 0;
  let cell = 8;
  let base: Float32Array = new Float32Array(0);
  let noise: Noise3 = () => 0;
  let coarseCols = 0;
  let coarseRows = 0;
  let coarse: Float32Array = new Float32Array(0);

  return {
    init(nextCols, nextRows, cellCss, seed) {
      cols = nextCols;
      rows = nextRows;
      cell = cellCss;
      const rng = createRng(deriveSeed(seed, 1));
      noise = createNoise3(deriveSeed(seed, 2));
      const mask = new Float32Array(cols * rows);
      rasterizeLayout(mask, cols, rows, cell, rng, options.twoColumnChance ?? 0.35);
      base = blurAndNormalize(mask, cols, rows, Math.max(1, Math.round(16 / cell)));
      // At least two coarse samples per axis so interpolation always has a neighbour.
      coarseCols = Math.max(2, Math.ceil((cols - 1) / DRIFT_STEP) + 1);
      coarseRows = Math.max(2, Math.ceil((rows - 1) / DRIFT_STEP) + 1);
      coarse = new Float32Array(coarseCols * coarseRows);
    },
    sample(out, t) {
      const scale = (cell * DRIFT_STEP) / DRIFT_SPATIAL_CSS;
      const z = t * DRIFT_SPEED;
      for (let y = 0; y < coarseRows; y++) {
        for (let x = 0; x < coarseCols; x++) coarse[y * coarseCols + x] = DRIFT_AMPLITUDE * noise(x * scale, y * scale, z);
      }
      for (let y = 0; y < rows; y++) {
        const fy = y / DRIFT_STEP;
        const iy = Math.min(coarseRows - 2, Math.floor(fy));
        const v = fy - iy;
        const top = iy * coarseCols;
        const bottom = top + coarseCols;
        for (let x = 0; x < cols; x++) {
          const fx = x / DRIFT_STEP;
          const ix = Math.min(coarseCols - 2, Math.floor(fx));
          const u = fx - ix;
          const upper = coarse[top + ix] * (1 - u) + coarse[top + ix + 1] * u;
          const lower = coarse[bottom + ix] * (1 - u) + coarse[bottom + ix + 1] * u;
          out[y * cols + x] = base[y * cols + x] + upper * (1 - v) + lower * v;
        }
      }
    },
    dispose() {
      base = new Float32Array(0);
      coarse = new Float32Array(0);
    },
  };
}

function rasterizeLayout(mask: Float32Array, cols: number, rows: number, cell: number, rng: Rng, twoColumnChance: number) {
  const widthCss = (cols - 1) * cell;
  const heightCss = (rows - 1) * cell;
  const marginX = Math.max(32, Math.round((widthCss * 0.12) / 8) * 8);
  const marginTop = Math.max(32, Math.round((heightCss * 0.12) / 8) * 8);
  const marginBottom = marginTop + 24; // keep clear of the footer band
  const columnCount = widthCss > 900 && rng() < twoColumnChance ? 2 : 1;
  const gutter = 48;
  const columnWidth = (widthCss - marginX * 2 - gutter * (columnCount - 1)) / columnCount;
  if (columnWidth < 64) return;

  const fillBand = (x0: number, x1: number, yTop: number) => {
    const cx0 = Math.max(0, Math.round(x0 / cell));
    const cx1 = Math.min(cols - 1, Math.round(x1 / cell));
    const cy0 = Math.max(0, Math.round(yTop / cell));
    const cy1 = Math.min(rows - 1, Math.round((yTop + BAND_CSS) / cell) - 1);
    for (let y = cy0; y <= Math.max(cy0, cy1); y++) {
      for (let x = cx0; x <= cx1; x++) mask[y * cols + x] = 1;
    }
  };

  for (let c = 0; c < columnCount; c++) {
    const left = marginX + c * (columnWidth + gutter);
    let y = marginTop;
    // An occasional short heading line opens the column.
    if (rng() < 0.5) {
      fillBand(left, left + columnWidth * (0.25 + rng() * 0.3), y);
      y += LINE_PITCH_CSS * 2;
    }
    while (y + LINE_PITCH_CSS <= heightCss - marginBottom) {
      const lines = rngInt(rng, 2, 9);
      const indent = rng() < 0.7 ? rngInt(rng, 2, 4) * 8 : 0;
      for (let l = 0; l < lines && y + LINE_PITCH_CSS <= heightCss - marginBottom; l++) {
        const last = l === lines - 1;
        const start = left + (l === 0 ? indent : 0);
        const length = last ? columnWidth * (0.2 + rng() * 0.6) : columnWidth * (0.88 + rng() * 0.12);
        fillBand(start, Math.min(left + columnWidth, start + length), y);
        y += LINE_PITCH_CSS;
      }
      y += LINE_PITCH_CSS * (rng() < 0.2 ? 2 : 1);
    }
  }
}

/** Separable box blur repeated BLUR_PASSES times (≈ Gaussian), then normalized to [0, 1]. */
function blurAndNormalize(source: Float32Array, cols: number, rows: number, radius: number): Float32Array {
  let a: Float32Array = source;
  let b: Float32Array = new Float32Array(source.length);
  const span = radius * 2 + 1;
  for (let pass = 0; pass < BLUR_PASSES; pass++) {
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      for (let x = 0; x < cols; x++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += a[row + Math.min(cols - 1, Math.max(0, x + k))];
        b[row + x] = sum / span;
      }
    }
    [a, b] = [b, a];
    for (let x = 0; x < cols; x++) {
      for (let y = 0; y < rows; y++) {
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += a[Math.min(rows - 1, Math.max(0, y + k)) * cols + x];
        b[y * cols + x] = sum / span;
      }
    }
    [a, b] = [b, a];
  }
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, a[i]);
  if (max > 0) for (let i = 0; i < a.length; i++) a[i] /= max;
  return a;
}
