/**
 * Animated-image inspection from file bytes (lab experiment). The browser exposes neither an
 * image's frame count nor its frame rate, and animation cost is decided by both, so the lab
 * reads the container headers before letting an image animate.
 *
 * GIF and WebP are parsed. APNG and AVIF image sequences are detected but not timed: their
 * frame rate is reported as unknown, which the cap treats as over the limit.
 */

export interface AnimationInfo {
  format: "gif" | "webp" | "png" | "avif" | "other";
  animated: boolean;
  frames: number;
  width: number;
  height: number;
  /** Shortest effective frame duration in ms (browsers show ≤10 ms frames as 100 ms); null if unknown. */
  minFrameMs: number | null;
}

/** Browsers clamp very short frame durations; 0–10 ms frames are shown for 100 ms. */
export const effectiveFrameMs = (ms: number) => (ms <= 10 ? 100 : ms);

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const u16le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const u24le = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32le = (b: Uint8Array, at: number) => (u24le(b, at) | (b[at + 3] << 24)) >>> 0;
const u32be = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;

function still(format: AnimationInfo["format"], width = 0, height = 0): AnimationInfo {
  return { format, animated: false, frames: 1, width, height, minFrameMs: null };
}

function inspectGif(b: Uint8Array): AnimationInfo {
  const width = u16le(b, 6), height = u16le(b, 8);
  let i = 13;
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 0x07) + 1));
  let frames = 0;
  let pendingDelay = 0;
  let minFrameMs = Infinity;
  const skipSubBlocks = () => {
    while (i < b.length && b[i] !== 0) i += b[i] + 1;
    i++;
  };
  while (i < b.length) {
    const tag = b[i++];
    if (tag === 0x3b) break; // trailer
    if (tag === 0x21) {
      const label = b[i++];
      if (label === 0xf9 && b[i] >= 4) pendingDelay = u16le(b, i + 2) * 10;
      skipSubBlocks();
    } else if (tag === 0x2c) {
      const packed = b[i + 8];
      i += 9;
      if (packed & 0x80) i += 3 * (1 << ((packed & 0x07) + 1));
      i++; // LZW minimum code size
      skipSubBlocks();
      frames++;
      minFrameMs = Math.min(minFrameMs, effectiveFrameMs(pendingDelay));
      pendingDelay = 0;
    } else {
      break; // malformed: stop with what was read
    }
  }
  return frames > 1 ? { format: "gif", animated: true, frames, width, height, minFrameMs } : still("gif", width, height);
}

function inspectWebp(b: Uint8Array): AnimationInfo {
  let i = 12;
  let width = 0, height = 0, animated = false, frames = 0, minFrameMs = Infinity;
  while (i + 8 <= b.length) {
    const fourcc = ascii(b, i, 4);
    const size = u32le(b, i + 4);
    const data = i + 8;
    if (fourcc === "VP8X" && size >= 10) {
      animated = (b[data] & 0x02) !== 0;
      width = u24le(b, data + 4) + 1;
      height = u24le(b, data + 7) + 1;
    } else if (fourcc === "ANMF" && size >= 16) {
      frames++;
      minFrameMs = Math.min(minFrameMs, effectiveFrameMs(u24le(b, data + 12)));
    }
    i = data + size + (size & 1);
  }
  return animated && frames > 1 ? { format: "webp", animated: true, frames, width, height, minFrameMs } : still("webp", width, height);
}

function inspectPng(b: Uint8Array): AnimationInfo {
  let i = 8;
  const width = u32be(b, 16), height = u32be(b, 20);
  while (i + 8 <= b.length) {
    const size = u32be(b, i);
    const type = ascii(b, i + 4, 4);
    if (type === "acTL") {
      const frames = u32be(b, i + 8);
      return frames > 1 ? { format: "png", animated: true, frames, width, height, minFrameMs: null } : still("png", width, height);
    }
    if (type === "IDAT" || type === "IEND") break;
    i += 12 + size;
  }
  return still("png", width, height);
}

export function inspectAnimation(bytes: ArrayBuffer | Uint8Array): AnimationInfo {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  try {
    if (b.length >= 13 && ascii(b, 0, 4) === "GIF8") return inspectGif(b);
    if (b.length >= 16 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP") return inspectWebp(b);
    if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === "PNG") return inspectPng(b);
    if (b.length >= 12 && ascii(b, 4, 4) === "ftyp") {
      const brands = ascii(b, 8, Math.min(32, b.length - 8));
      return brands.includes("avis") ? { format: "avif", animated: true, frames: 0, width: 0, height: 0, minFrameMs: null } : still("avif");
    }
  } catch {
    // Truncated or malformed: fall through to "other".
  }
  return still("other");
}

export interface AnimationCap {
  /** Long side, short side, in pixels. */
  maxLongSide: number;
  maxShortSide: number;
  maxFps: number;
}

/** Lab cap for animated images: 720p at 15 fps. */
export const ANIMATION_CAP: AnimationCap = { maxLongSide: 1280, maxShortSide: 720, maxFps: 15 };

export interface CapDecision {
  animate: boolean;
  reason: string;
}

/** Stills always pass; animations pass only when every limit is known and within the cap. */
export function checkAnimationCap(info: AnimationInfo, cap: AnimationCap = ANIMATION_CAP): CapDecision {
  if (!info.animated) return { animate: true, reason: "" };
  const long = Math.max(info.width, info.height), short = Math.min(info.width, info.height);
  if (!(long > 0) || info.minFrameMs === null) return { animate: false, reason: `${info.format} animation with unknown size or frame rate` };
  // 15 fps frames are stored as 66 or 67 ms; anything shorter than floor(1000 / maxFps) is over.
  const fps = 1000 / info.minFrameMs;
  if (long > cap.maxLongSide || short > cap.maxShortSide) return { animate: false, reason: `${info.width}×${info.height} is over ${cap.maxLongSide}×${cap.maxShortSide}` };
  if (info.minFrameMs < Math.floor(1000 / cap.maxFps)) return { animate: false, reason: `${fps.toFixed(1)} fps is over ${cap.maxFps} fps` };
  return { animate: true, reason: "" };
}
