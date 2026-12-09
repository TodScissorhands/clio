import { createNoise3, type Noise3 } from "../core/noise";
import type { AmbientPalette } from "../core/palette";
import { createRng, deriveSeed } from "../core/rng";
import { applyStroke, clearSurface, type AmbientEngine, type EngineSize, type EngineStyle } from "./types";

/**
 * Flow field: sparse, evenly separated streamlines integrated through a slowly evolving
 * noise field and rebuilt from scratch each update. Seeds sit on a jittered grid fixed at
 * init; a coarse occupancy grid stops lines that approach another line. No particle
 * trails and no trail fading.
 */

export interface FlowFieldOptions {
  /** Seed spacing in CSS px. */
  separation?: number;
  /** Integration step in CSS px. */
  stepCss?: number;
  /** Maximum steps per direction (fixed maximum line length). */
  maxSteps?: number;
  /** Lines shorter than this many points are discarded. */
  minPoints?: number;
  /** 0 for continuous angles, otherwise 8 or 16 quantized directions. */
  directions?: 0 | 8 | 16;
  /** Noise feature size in CSS px. */
  featureCss?: number;
  /** Field evolution speed (noise z units per second). */
  speed?: number;
}

export function createFlowFieldEngine(options: FlowFieldOptions = {}): AmbientEngine {
  const separation = options.separation ?? 16;
  const stepCss = options.stepCss ?? 4;
  const maxSteps = options.maxSteps ?? 36;
  const minPoints = options.minPoints ?? 6;
  const directions = options.directions ?? 8;
  const featureCss = options.featureCss ?? 420;
  const speed = options.speed ?? 0.02;
  const occupancyCss = separation / 2;
  /** The angle field is sampled once per update on this fixed grid, then interpolated. */
  const fieldCellCss = 16;

  let width = 0;
  let height = 0;
  let pixelsPerCss = 1;
  let noise: Noise3 = () => 0;
  let palette: AmbientPalette | null = null;
  let style: EngineStyle = { strokeWidth: 1, useAccent: false };

  let seeds = new Float32Array(0);
  let occCols = 0;
  let occRows = 0;
  let occupancy = new Int32Array(0);
  let points = new Float32Array(0); // committed line points, CSS px
  let lineStarts: number[] = [];
  let lineLengths: number[] = [];
  let scratch = new Float32Array(0);
  let scratchCells = new Int32Array(0);
  let backPoints = new Float32Array(0);
  let backCells = new Int32Array(0);
  let fieldCols = 0;
  let fieldRows = 0;
  let fieldX = new Float32Array(0);
  let fieldY = new Float32Array(0);
  let dirCos = new Float32Array(0);
  let dirSin = new Float32Array(0);
  let stepX = 0;
  let stepY = 0;

  const quantum = directions > 0 ? (Math.PI * 2) / directions : 0;

  function sampleField(z: number) {
    for (let gy = 0; gy < fieldRows; gy++) {
      for (let gx = 0; gx < fieldCols; gx++) {
        const a = noise((gx * fieldCellCss) / featureCss, (gy * fieldCellCss) / featureCss, z) * Math.PI * 2.5;
        fieldX[gy * fieldCols + gx] = Math.cos(a);
        fieldY[gy * fieldCols + gx] = Math.sin(a);
      }
    }
  }

  /** Bilinear direction at (x, y), optionally snapped to `directions`; writes stepX/stepY. */
  function directionAt(x: number, y: number) {
    const fx = Math.min(fieldCols - 1.001, x / fieldCellCss);
    const fy = Math.min(fieldRows - 1.001, y / fieldCellCss);
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const u = fx - ix;
    const v = fy - iy;
    const i = iy * fieldCols + ix;
    const j = i + fieldCols;
    const dx = (fieldX[i] * (1 - u) + fieldX[i + 1] * u) * (1 - v) + (fieldX[j] * (1 - u) + fieldX[j + 1] * u) * v;
    const dy = (fieldY[i] * (1 - u) + fieldY[i + 1] * u) * (1 - v) + (fieldY[j] * (1 - u) + fieldY[j + 1] * u) * v;
    if (quantum > 0) {
      const k = (Math.round(Math.atan2(dy, dx) / quantum) + directions) % directions;
      stepX = dirCos[k];
      stepY = dirSin[k];
    } else {
      const length = Math.hypot(dx, dy) || 1;
      stepX = dx / length;
      stepY = dy / length;
    }
  }

  function cellOf(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= width || y >= height) return -1;
    return Math.floor(y / occupancyCss) * occCols + Math.floor(x / occupancyCss);
  }

  /** True if another line occupies `cell` or one of its 8 neighbours (≈ separation/2 clearance). */
  function blocked(cell: number, id: number): boolean {
    const cx = cell % occCols;
    const cy = (cell - cx) / occCols;
    for (let y = Math.max(0, cy - 1); y <= Math.min(occRows - 1, cy + 1); y++) {
      for (let x = Math.max(0, cx - 1); x <= Math.min(occCols - 1, cx + 1); x++) {
        const owner = occupancy[y * occCols + x];
        if (owner !== 0 && owner !== id) return true;
      }
    }
    return false;
  }

  /** Trace one direction from (x, y) into scratch; returns points written. */
  function trace(x: number, y: number, sign: 1 | -1, id: number): number {
    let n = 0;
    let lastCell = -1;
    for (let s = 0; s < maxSteps; s++) {
      directionAt(x, y);
      x += stepX * stepCss * sign;
      y += stepY * stepCss * sign;
      const cell = cellOf(x, y);
      if (cell < 0) break;
      // Occupancy only changes between traces, so a cell checked once stays valid.
      if (cell !== lastCell && blocked(cell, id)) break;
      lastCell = cell;
      scratch[n * 2] = x;
      scratch[n * 2 + 1] = y;
      scratchCells[n] = cell;
      n++;
    }
    return n;
  }

  function compute(t: number) {
    sampleField(t * speed);
    occupancy.fill(0);
    lineStarts = [];
    lineLengths = [];
    let written = 0;
    const lineCapacity = maxSteps * 2 + 1;

    for (let i = 0; i < seeds.length; i += 2) {
      const sx = seeds[i];
      const sy = seeds[i + 1];
      const seedCell = cellOf(sx, sy);
      if (seedCell < 0 || blocked(seedCell, -1)) continue;
      const id = i / 2 + 1;

      // Backward half is written reversed in front of the seed, forward half after it.
      const back = trace(sx, sy, -1, id);
      backPoints.set(scratch.subarray(0, back * 2));
      backCells.set(scratchCells.subarray(0, back));
      const forward = trace(sx, sy, 1, id);
      const total = back + 1 + forward;
      if (total < minPoints) continue;

      const start = written;
      for (let b = back - 1; b >= 0; b--) {
        points[written * 2] = backPoints[b * 2];
        points[written * 2 + 1] = backPoints[b * 2 + 1];
        written++;
      }
      points[written * 2] = sx;
      points[written * 2 + 1] = sy;
      written++;
      for (let f = 0; f < forward; f++) {
        points[written * 2] = scratch[f * 2];
        points[written * 2 + 1] = scratch[f * 2 + 1];
        written++;
      }
      for (let b = 0; b < back; b++) occupancy[backCells[b]] = id;
      for (let f = 0; f < forward; f++) occupancy[scratchCells[f]] = id;
      occupancy[seedCell] = id;
      lineStarts.push(start);
      lineLengths.push(total);
      if (written + lineCapacity > points.length / 2) break;
    }
  }

  function strokeLines(ctx: CanvasRenderingContext2D, colour: string, filter: (index: number) => boolean) {
    applyStroke(ctx, colour, style);
    const offset = style.strokeWidth % 2 === 1 ? 0.5 : 0;
    ctx.beginPath();
    for (let l = 0; l < lineStarts.length; l++) {
      if (!filter(l)) continue;
      const start = lineStarts[l];
      for (let p = 0; p < lineLengths[l]; p++) {
        const x = Math.round(points[(start + p) * 2] * pixelsPerCss) + offset;
        const y = Math.round(points[(start + p) * 2 + 1] * pixelsPerCss) + offset;
        if (p === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  const engine: AmbientEngine = {
    name: "flow-field",
    init(size: EngineSize, seed, nextPalette, nextStyle) {
      palette = nextPalette;
      style = nextStyle;
      width = size.cssWidth;
      height = size.cssHeight;
      pixelsPerCss = size.pixelsPerCss;
      noise = createNoise3(deriveSeed(seed, 3));

      // Jittered seed grid in a fixed, seeded order so lines stay stable between updates.
      const rng = createRng(deriveSeed(seed, 4));
      const list: number[] = [];
      for (let y = separation / 2; y < height; y += separation) {
        for (let x = separation / 2; x < width; x += separation) {
          list.push(x + (rng() - 0.5) * separation * 0.8, y + (rng() - 0.5) * separation * 0.8);
        }
      }
      const count = list.length / 2;
      for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [list[i * 2], list[j * 2]] = [list[j * 2], list[i * 2]];
        [list[i * 2 + 1], list[j * 2 + 1]] = [list[j * 2 + 1], list[i * 2 + 1]];
      }
      seeds = Float32Array.from(list);

      occCols = Math.ceil(width / occupancyCss);
      occRows = Math.ceil(height / occupancyCss);
      occupancy = new Int32Array(occCols * occRows);
      // Every committed point occupies a cell, so cell count bounds the total points.
      points = new Float32Array((occCols * occRows * 4 + maxSteps * 2 + 1) * 2);
      scratch = new Float32Array(maxSteps * 2);
      scratchCells = new Int32Array(maxSteps);
      backPoints = new Float32Array(maxSteps * 2);
      backCells = new Int32Array(maxSteps);
      fieldCols = Math.ceil(width / fieldCellCss) + 1;
      fieldRows = Math.ceil(height / fieldCellCss) + 1;
      fieldX = new Float32Array(fieldCols * fieldRows);
      fieldY = new Float32Array(fieldCols * fieldRows);
      const n = Math.max(1, directions);
      dirCos = new Float32Array(n);
      dirSin = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        dirCos[k] = Math.cos(k * quantum);
        dirSin[k] = Math.sin(k * quantum);
      }
    },
    update(t) {
      compute(t);
    },
    draw(ctx) {
      if (!palette) return;
      clearSurface(ctx, palette);
      let accentLine = -1;
      if (style.useAccent) {
        for (let l = 0; l < lineLengths.length; l++) {
          if (accentLine < 0 || lineLengths[l] > lineLengths[accentLine]) accentLine = l;
        }
      }
      strokeLines(ctx, palette.stroke, (l) => l !== accentLine);
      if (accentLine >= 0) strokeLines(ctx, palette.accent, (l) => l === accentLine);
    },
    still(ctx, t) {
      compute(t);
      engine.draw(ctx);
    },
    dispose() {
      seeds = new Float32Array(0);
      occupancy = new Int32Array(0);
      points = new Float32Array(0);
      fieldX = new Float32Array(0);
      fieldY = new Float32Array(0);
      lineStarts = [];
      lineLengths = [];
      palette = null;
    },
  };
  return engine;
}
