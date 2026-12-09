/** Lab-only measurement helpers. Script timing excludes compositor/GPU time. */

const WINDOW = 300;

export class FrameCostRecorder {
  private samples = new Float64Array(WINDOW);
  private count = 0;
  private frameTimes: number[] = [];
  private raw: { cost: number; at: number; label: string }[] = [];

  record(costMs: number, at: number, label = "") {
    if (this.raw.length < 5000) this.raw.push({ cost: costMs, at, label });
    this.samples[this.count % WINDOW] = costMs;
    this.count++;
    this.frameTimes.push(at);
    while (this.frameTimes.length > 0 && at - this.frameTimes[0] > 1000) this.frameTimes.shift();
  }

  reset() {
    this.count = 0;
    this.frameTimes = [];
    this.raw = [];
  }

  /** Every sample since the last reset (capped at 5000), for harness statistics. */
  rawSamples() {
    return this.raw.slice();
  }

  summary(now: number) {
    const n = Math.min(this.count, WINDOW);
    const sorted = Array.from(this.samples.subarray(0, n)).sort((a, b) => a - b);
    const pick = (q: number) => (n === 0 ? NaN : sorted[Math.min(n - 1, Math.floor(q * n))]);
    const recent = this.frameTimes.filter((t) => now - t <= 1000).length;
    return { samples: n, medianMs: pick(0.5), p95Ms: pick(0.95), activeFps: recent };
  }
}

/**
 * Ink coverage: fraction of pixels differing from the background, and a weighted
 * coverage normalized by the stroke colour distance (accounts for antialiasing).
 */
export function measureInk(ctx: CanvasRenderingContext2D, background: [number, number, number], stroke: [number, number, number]) {
  const { width, height } = ctx.canvas;
  const data = ctx.getImageData(0, 0, width, height).data;
  const full = Math.abs(stroke[0] - background[0]) + Math.abs(stroke[1] - background[1]) + Math.abs(stroke[2] - background[2]) || 1;
  let touched = 0;
  let weighted = 0;
  for (let i = 0; i < data.length; i += 4) {
    const d = Math.abs(data[i] - background[0]) + Math.abs(data[i + 1] - background[1]) + Math.abs(data[i + 2] - background[2]);
    if (d > 0) {
      touched++;
      weighted += Math.min(1, d / full);
    }
  }
  const total = width * height;
  return { touched: touched / total, weighted: weighted / total };
}
