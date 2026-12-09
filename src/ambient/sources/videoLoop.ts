/**
 * Video loop source (lab experiment): plays a user-provided seamless loop behind the idle
 * surface. The scheduler stays the single owner of "should anything move": this source only
 * mirrors its running state, so every pause rule (hidden, unfocused, settled, reduced motion)
 * pauses the video itself, not just the canvas.
 *
 * No input handlers, no audio (always muted), no controls, no remote playback.
 *
 * Looping: WebM/Matroska uses the element's `loop` attribute, which loops at full length in
 * WebKitGTK 2.54.4. MP4/H.264 with `loop` wrapped early there (about 7.2–7.7 s into a 10 s
 * clip, after the first loop), so other containers loop in script instead: seek to 0 on
 * `ended` and play again while running.
 */

import { checkVideoSource, type MediaElementReport } from "./mediaSupport";

export type VideoFit = "cover" | "contain";
export type LoopMode = "attribute" | "script";

/** WebM/Matroska loop natively; every other container loops in script. */
export function loopModeFor(mime: string | null): LoopMode {
  return mime === "video/webm" || mime === "video/x-matroska" ? "attribute" : "script";
}

export interface VideoLoopOptions {
  /** 0 = untouched, 1 = fully covered by the app background. */
  dim: number;
  /** Playback rate, clamped to 0.25–2. */
  speed: number;
  /** CSS blur radius in CSS pixels, 0 = none. */
  blurPx: number;
  fit: VideoFit;
}

/** The subset of HTMLVideoElement this source uses (fakeable in tests). */
export interface VideoLike {
  paused: boolean;
  playbackRate: number;
  defaultPlaybackRate: number;
  loop: boolean;
  muted: boolean;
  src: string;
  currentTime: number;
  addEventListener(type: "ended", listener: () => void): void;
  removeEventListener(type: "ended", listener: () => void): void;
  play(): Promise<void> | void;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  canPlayType(type: string): string;
  style: { filter: string; objectFit: string };
}

export interface VideoLoopState {
  src: string;
  wantPlaying: boolean;
  playRequests: number;
  pauseRequests: number;
  lastError: string | null;
  /** Why the last source was not attached (capability gate), or null. */
  refused: string | null;
  loopMode: LoopMode;
  /** Times the script loop restarted playback. */
  scriptLoops: number;
  disposed: boolean;
}

export interface VideoLoopSource {
  /** Mirror the scheduler: running = play, anything else = pause on the current frame. */
  setRunning(running: boolean): void;
  setOptions(options: Partial<VideoLoopOptions>): void;
  /**
   * Attach a source only if canPlayType accepts its type (from `typeHint`, e.g. a File's
   * type, or the URL's extension). A refused source is never assigned to the element.
   */
  setSource(src: string, typeHint?: string): boolean;
  getState(): VideoLoopState;
  dispose(): void;
}

export const DEFAULT_VIDEO_OPTIONS: VideoLoopOptions = { dim: 0.35, speed: 1, blurPx: 0, fit: "cover" };

const clamp = (value: number, min: number, max: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min);

export function normalizeVideoOptions(options: Partial<VideoLoopOptions>): VideoLoopOptions {
  const merged = { ...DEFAULT_VIDEO_OPTIONS, ...options };
  return {
    dim: clamp(merged.dim, 0, 1),
    speed: clamp(merged.speed, 0.25, 2),
    blurPx: clamp(merged.blurPx, 0, 32),
    fit: merged.fit === "contain" ? "contain" : "cover",
  };
}

/**
 * @param video  a muted, looping element owned by this source until dispose().
 * @param dimmer an element covering the video, filled with the app background colour.
 */
export function createVideoLoopSource(
  video: VideoLike,
  dimmer: { style: { opacity: string } },
  initial: Partial<VideoLoopOptions> = {},
  /** Host-reported GStreamer elements; without a report no source is ever attached. */
  elements: MediaElementReport = null,
): VideoLoopSource {
  let options = normalizeVideoOptions(initial);
  let wantPlaying = false;
  let disposed = false;
  let playRequests = 0;
  let pauseRequests = 0;
  let lastError: string | null = null;
  let refused: string | null = null;
  let generation = 0;
  let loopMode: LoopMode = "attribute";
  let scriptLoops = 0;

  video.muted = true;
  video.loop = true;

  const onEnded = () => {
    if (disposed || loopMode !== "script") return;
    scriptLoops++;
    video.currentTime = 0;
    reconcile(); // plays again only while running; otherwise waits at the start
  };
  video.addEventListener("ended", onEnded);

  function apply() {
    video.defaultPlaybackRate = options.speed;
    video.playbackRate = options.speed;
    video.style.filter = options.blurPx > 0 ? `blur(${options.blurPx}px)` : "";
    video.style.objectFit = options.fit;
    dimmer.style.opacity = String(options.dim);
  }

  function reconcile() {
    if (disposed) return;
    if (wantPlaying && video.src) {
      if (!video.paused) return;
      playRequests++;
      const token = generation;
      try {
        const pending = video.play();
        if (pending && typeof pending.catch === "function") {
          pending.catch((error: unknown) => {
            // A rejected play() from an older source must not report on this one, and an
            // AbortError only means our own pause() interrupted a pending play().
            const aborted = error instanceof Error && error.name === "AbortError";
            if (token === generation && !disposed && !aborted) lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
          });
        }
      } catch (error) {
        lastError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      }
    } else if (!video.paused) {
      pauseRequests++;
      video.pause();
    }
  }

  apply();

  return {
    setRunning(running) {
      wantPlaying = running;
      reconcile();
    },
    setOptions(next) {
      if (disposed) return;
      options = normalizeVideoOptions({ ...options, ...next });
      apply();
    },
    setSource(src, typeHint) {
      if (disposed) return false;
      generation++;
      lastError = null;
      refused = null;
      if (!video.paused) { pauseRequests++; video.pause(); }
      const decision = src ? checkVideoSource((type) => video.canPlayType(type), typeHint || src, elements) : null;
      if (decision && !decision.ok) refused = decision.reason;
      loopMode = loopModeFor(decision?.mime ?? null);
      video.loop = loopMode === "attribute";
      if (src && decision?.ok) video.src = src;
      else if (video.src) { video.removeAttribute("src"); video.load(); }
      apply(); // a new load resets playbackRate to defaultPlaybackRate
      reconcile();
      return refused === null;
    },
    getState: () => ({ src: video.src, wantPlaying, playRequests, pauseRequests, lastError, refused, loopMode, scriptLoops, disposed }),
    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      video.removeEventListener("ended", onEnded);
      if (!video.paused) { pauseRequests++; video.pause(); }
      if (video.src) {
        video.removeAttribute("src");
        video.load(); // releases the decoder and network resources
      }
    },
  };
}
