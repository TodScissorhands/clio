/**
 * Marching squares over a scalar field sampled at grid nodes (cols × rows, row-major).
 * For every level, emits contour segments in grid units as flat [x0, y0, x1, y1, ...]
 * into `outFor(levelIndex, cellRow)`. Each cell is visited once and only the levels inside its
 * value range are evaluated. Saddles are resolved by the cell centre average. With
 * `interpolate` false, crossings snap to edge midpoints, producing stepped 45°/90° contours.
 * `levels` must be ascending. Only cell rows in [rowStart, rowEnd) are processed.
 * `onSaddle` reports ambiguous cells (cases 5 and 10), whose output depends on the
 * cell-centre average rather than on corner classification alone.
 */
export function marchLevels(
  field: Float32Array,
  cols: number,
  rows: number,
  levels: ArrayLike<number>,
  interpolate: boolean,
  outFor: (levelIndex: number, cellRow: number) => number[],
  rowStart = 0,
  rowEnd = rows - 1,
  onSaddle?: (cellX: number, cellRow: number, levelIndex: number, centreAbove: boolean) => void,
): void {
  const count = levels.length;
  for (let y = rowStart; y < rowEnd; y++) {
    const row = y * cols;
    for (let x = 0; x < cols - 1; x++) {
      const tl = field[row + x];
      const tr = field[row + x + 1];
      const br = field[row + cols + x + 1];
      const bl = field[row + cols + x];
      const min = Math.min(tl, tr, br, bl);
      const max = Math.max(tl, tr, br, bl);
      if (max < levels[0] || min >= levels[count - 1]) continue;
      for (let k = 0; k < count; k++) {
        const level = levels[k];
        if (level <= min) continue;
        if (level > max) break;
        const saddle = emitCell(x, y, tl, tr, br, bl, level, interpolate, outFor(k, y));
        if (saddle !== 0 && onSaddle) onSaddle(x, y, k, saddle > 0);
      }
    }
  }
}

function emitCell(
  x: number,
  y: number,
  tl: number,
  tr: number,
  br: number,
  bl: number,
  level: number,
  interpolate: boolean,
  out: number[],
): number {
  const index = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0);
  if (index === 0 || index === 15) return 0;
  const cross = (a: number, b: number) => (interpolate ? (level - a) / (b - a) : 0.5);

  // Edge crossing points: top, right, bottom, left.
  const tx = x + cross(tl, tr), ty = y;
  const rx = x + 1, ry = y + cross(tr, br);
  const bx = x + cross(bl, br), by = y + 1;
  const lx = x, ly = y + cross(tl, bl);

  switch (index) {
    case 1: case 14: out.push(lx, ly, bx, by); break;
    case 2: case 13: out.push(bx, by, rx, ry); break;
    case 3: case 12: out.push(lx, ly, rx, ry); break;
    case 4: case 11: out.push(tx, ty, rx, ry); break;
    case 6: case 9: out.push(tx, ty, bx, by); break;
    case 7: case 8: out.push(lx, ly, tx, ty); break;
    case 5:
    case 10: {
      const centreAbove = (tl + tr + br + bl) / 4 >= level;
      // Case 5: tr and bl high. Case 10: tl and br high.
      if ((index === 5) === centreAbove) out.push(lx, ly, tx, ty, bx, by, rx, ry);
      else out.push(lx, ly, bx, by, tx, ty, rx, ry);
      return centreAbove ? 1 : -1;
    }
  }
  return 0;
}
