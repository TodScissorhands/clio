/**
 * Lab only: looks for the moving-lines WebGL engine after Tyler Hobbs' flow-field work
 * ("Flow Fields", https://www.tylerxhobbs.com/words/flow-fields). Same drifting field, same
 * pause rules; a preset sets colours, widths, trail, density and the field's shape.
 */
import type { StreamLook } from "./engine";

export type StreamPresetId = "default" | "hair" | "ink" | "dots";

export const STREAM_PRESETS: Record<Exclude<StreamPresetId, "default">, StreamLook> = {
  // Long, soft white hairs on black over a smooth, large-scale field.
  hair: {
    background: "#0a0a0b",
    colors: ["#f3f0e8"],
    weights: [1],
    widthCss: [1, 3],
    antialias: true,
    alpha: 0.22,
    dotSpacingCss: 0,
    dropRate: 0.0012,
    dropRateBump: 0.002,
    particles: 7000,
    speed: 20,
    trail: 9,
    field: { scaleCss: 950, detail: 0.15, angleRange: 1.1 },
  },
  // Dark ink on paper; particles live long enough to gather into dense bands where the
  // field converges ("Perlin noise for angles").
  ink: {
    background: "#f1ece2",
    colors: ["#1c1a18"],
    weights: [1],
    widthCss: [0.8, 2.6],
    antialias: true,
    alpha: 0.3,
    dotSpacingCss: 0,
    dropRate: 0.0015,
    dropRateBump: 0.002,
    particles: 10000,
    speed: 22,
    trail: 4,
    field: { scaleCss: 620, detail: 0.3, angleRange: 2 },
  },
  // Slow round dots spaced along the paths: cream and teal on dark, rare yellow and red
  // ("Side Effects Included").
  dots: {
    background: "#11171a",
    colors: ["#ede3c9", "#4d9690", "#e5b42e", "#c4432e"],
    weights: [0.56, 0.415, 0.015, 0.01],
    widthCss: [3, 7],
    antialias: true,
    alpha: 0.9,
    dotSpacingCss: 12,
    dropRate: 0.003,
    dropRateBump: 0.003,
    particles: 5000,
    speed: 9,
    trail: 14,
    field: { scaleCss: 760, detail: 0.2, angleRange: 1.3 },
  },
};
