/**
 * Image loop source (lab experiment): a still image or an animated WebP/GIF behind the idle
 * surface. An <img> cannot be paused, so pausing draws it onto a canvas and takes the <img>
 * out of rendering (display: none), which stops WebKit from advancing and decoding the
 * animation (measured: ~44% of a core running vs ~0.5% paused for a 1080p animated WebP).
 * The scheduler stays the single owner of "should anything move".
 *
 * Known limit: canvas drawImage of an animated image draws its first frame (per the HTML
 * spec, and observed in WebKitGTK), not the frame on screen. So a visible pause (settled,
 * reduced motion) shows frame 0, a jump for animations whose frames differ a lot.
 */

export type ImageFit = "cover" | "contain";

export interface ImageLoopOptions {
  dim: number;
  blurPx: number;
  fit: ImageFit;
}

export const DEFAULT_IMAGE_OPTIONS: ImageLoopOptions = { dim: 0.35, blurPx: 0, fit: "cover" };

export interface Rect { x: number; y: number; w: number; h: number }

/** object-fit geometry for drawing a source into a destination box. */
export function fitRect(sourceW: number, sourceH: number, destW: number, destH: number, fit: ImageFit): Rect {
  if (!(sourceW > 0 && sourceH > 0 && destW > 0 && destH > 0)) return { x: 0, y: 0, w: 0, h: 0 };
  const scale = fit === "cover" ? Math.max(destW / sourceW, destH / sourceH) : Math.min(destW / sourceW, destH / sourceH);
  const w = sourceW * scale;
  const h = sourceH * scale;
  return { x: (destW - w) / 2, y: (destH - h) / 2, w, h };
}

const clamp = (value: number, min: number, max: number) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min);

export function normalizeImageOptions(options: Partial<ImageLoopOptions>): ImageLoopOptions {
  const merged = { ...DEFAULT_IMAGE_OPTIONS, ...options };
  return { dim: clamp(merged.dim, 0, 1), blurPx: clamp(merged.blurPx, 0, 32), fit: merged.fit === "contain" ? "contain" : "cover" };
}

/** The subset of HTMLImageElement used here (fakeable in tests). */
export interface ImageLike {
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  style: { display: string; filter: string; objectFit: string };
  removeAttribute(name: string): void;
  addEventListener(type: "load" | "error", listener: () => void): void;
  removeEventListener(type: "load" | "error", listener: () => void): void;
}

/** A running fade on the frozen surface (Web Animations); only cancel() is used. */
export interface FadeHandle { cancel(): void }

export interface FrozenSurface {
  width: number;
  height: number;
  style: { display: string; filter: string };
  /** Web Animations API; when absent, pauses are instant. */
  animate?(keyframes: { opacity: number }[], options: { duration: number; easing: string }): FadeHandle;
  getContext(id: "2d"): {
    fillStyle: string | CanvasGradient | CanvasPattern;
    fillRect(x: number, y: number, w: number, h: number): void;
    drawImage(image: never, x: number, y: number, w: number, h: number): void;
  } | null;
}

export interface ImageLoopState {
  src: string;
  loaded: boolean;
  showing: "image" | "frozen" | "none";
  wantRunning: boolean;
  freezes: number;
  /** False when the source is shown as a still only (e.g. an animation over the cap). */
  animate: boolean;
  fading: boolean;
  lastError: string | null;
  disposed: boolean;
}

export interface ImageLoopSource {
  /**
   * running = animate; otherwise show the still. `fadeMs` > 0 dissolves into the still while
   * the animation keeps playing underneath for that long (use 0 when hidden or under reduced motion).
   */
  setRunning(running: boolean, fadeMs?: number): void;
  setOptions(options: Partial<ImageLoopOptions>): void;
  /** `animate: false` shows the image as a still even while running. */
  setSource(src: string, options?: { animate?: boolean }): void;
  /** Frozen-surface size in device pixels; redraws the frozen frame if showing. */
  setSize(width: number, height: number): void;
  setBackground(color: string): void;
  getState(): ImageLoopState;
  dispose(): void;
}

export function createImageLoopSource(
  image: ImageLike,
  frozen: FrozenSurface,
  dimmer: { style: { opacity: string } },
  initial: Partial<ImageLoopOptions> = {},
  timers: { set(callback: () => void, ms: number): unknown; clear(id: unknown): void } = {
    set: (callback, ms) => setTimeout(callback, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  },
): ImageLoopSource {
  let options = normalizeImageOptions(initial);
  let wantRunning = false;
  let loaded = false;
  let showing: ImageLoopState["showing"] = "none";
  let freezes = 0;
  let lastError: string | null = null;
  let disposed = false;
  let background = "#000";
  let generation = 0;
  let animateSource = true;
  let fadeMs = 0;
  let fade: FadeHandle | null = null;
  let fadeTimer: unknown = null;

  function stopFade() {
    if (fadeTimer !== null) { timers.clear(fadeTimer); fadeTimer = null; }
    fade?.cancel();
    fade = null;
  }

  image.style.display = "none";
  frozen.style.display = "none";

  function apply() {
    const filter = options.blurPx > 0 ? `blur(${options.blurPx}px)` : "";
    image.style.filter = filter;
    image.style.objectFit = options.fit;
    frozen.style.filter = filter;
    dimmer.style.opacity = String(options.dim);
  }

  /** Draw the image's first frame (what drawImage gives for animated images) onto the frozen surface. */
  function drawFrozen() {
    const ctx = frozen.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, frozen.width, frozen.height);
    if (!loaded) return;
    const r = fitRect(image.naturalWidth, image.naturalHeight, frozen.width, frozen.height, options.fit);
    ctx.drawImage(image as never, r.x, r.y, r.w, r.h);
  }

  function show(next: ImageLoopState["showing"]) {
    if (next === showing) return;
    const from = showing;
    stopFade();
    if (next === "frozen") {
      freezes++;
      drawFrozen();
      frozen.style.display = "";
      if (from === "image" && fadeMs > 0 && frozen.animate) {
        // Dissolve into the still over the playing animation, then stop rendering the <img>.
        fade = frozen.animate([{ opacity: 0 }, { opacity: 1 }], { duration: fadeMs, easing: "ease-in-out" });
        fadeTimer = timers.set(() => {
          fadeTimer = null;
          fade = null;
          if (showing === "frozen") image.style.display = "none";
        }, fadeMs);
      } else {
        image.style.display = "none";
      }
    } else if (next === "image") {
      image.style.display = "";
      frozen.style.display = "none";
    } else {
      image.style.display = "none";
      frozen.style.display = "none";
    }
    showing = next;
  }

  function reconcile() {
    if (disposed) return;
    if (!image.src || lastError) show("none");
    else if (!loaded) show("none");
    else show(wantRunning && animateSource ? "image" : "frozen");
  }

  const onLoad = () => {
    if (disposed || generationAtListen !== generation) return;
    loaded = true;
    reconcile();
  };
  const onError = () => {
    if (disposed || generationAtListen !== generation) return;
    lastError = "image failed to load or decode";
    reconcile();
  };
  let generationAtListen = generation;
  image.addEventListener("load", onLoad);
  image.addEventListener("error", onError);
  apply();

  return {
    setRunning(running, fade = 0) {
      wantRunning = running;
      fadeMs = Math.max(0, fade);
      // A pause that becomes instant mid-fade (e.g. blur, then hidden) finishes the fade now.
      if (!running && fadeMs === 0 && fadeTimer !== null) {
        stopFade();
        if (showing === "frozen") image.style.display = "none";
      }
      reconcile();
    },
    setOptions(next) {
      if (disposed) return;
      const fitChanged = next.fit !== undefined && next.fit !== options.fit;
      options = normalizeImageOptions({ ...options, ...next });
      apply();
      if (fitChanged && showing === "frozen") drawFrozen();
    },
    setSource(src, sourceOptions = {}) {
      if (disposed) return;
      generation++;
      animateSource = sourceOptions.animate ?? true;
      generationAtListen = generation;
      loaded = false;
      lastError = null;
      show("none");
      if (src) image.src = src;
      else image.removeAttribute("src");
      reconcile();
    },
    setSize(width, height) {
      if (disposed) return;
      frozen.width = Math.max(1, Math.round(width));
      frozen.height = Math.max(1, Math.round(height));
      if (showing === "frozen") drawFrozen();
    },
    setBackground(color) {
      background = color;
      if (showing === "frozen") drawFrozen();
    },
    getState: () => ({ src: image.src, loaded, showing, wantRunning, freezes, animate: animateSource, fading: fadeTimer !== null, lastError, disposed }),
    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      stopFade();
      image.removeEventListener("load", onLoad);
      image.removeEventListener("error", onError);
      show("none");
      image.removeAttribute("src");
    },
  };
}
