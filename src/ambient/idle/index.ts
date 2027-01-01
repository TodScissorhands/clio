/**
 * Motion v1 idle screen: one self-contained module for Core to mount behind a setting.
 *
 *   const idle = mountIdleScreen(element, { style: "contours", theme: "steel" });
 *   idle.setStyle("hair"); idle.setTheme("bronze");
 *   idle.wake();                         // host input: resume (smoothly) after settling
 *   idle.setOnBattery(true);             // hold still until the charger is back
 *   await idle.fadeOut("#f7f7f7", 400);  // a book opens: fade to the page colour, then stop
 *   idle.unmount();                      // stops every frame, timer and observer
 *
 * Library: Moving — living contours (default), hair (WebGL); Still — dense flow.
 * Without WebGL, or when the system prefers reduced motion, the dense-flow still is shown in
 * the chosen theme. The still is built off-screen and faded in once, and cached (memory and
 * IndexedDB) so later starts show it within moments.
 *
 * Smoothness: drawing runs on display frames (frame-paced scheduler, `maxFps`, 30 by default, an integer
 * divisor of the refresh rate); heavy work (contour keyframes, particle steps) runs on its own
 * clock inside those frames. The art has its own clock: after `settleMs` without `wake()` it
 * eases to a stop and holds (zero frames), and `wake()` eases it back. While the window is
 * unfocused it settles sooner, UNFOCUSED_SETTLE_MS after the blur, and focus wakes it.
 *
 * The window is a frame onto one fixed scene anchored at the host's top-left corner: resizing
 * shows more or less of the same scene and never restarts it (see frame.ts and layers.ts).
 *
 * Pausing has one owner, the core scheduler: zero frames while the document is hidden, the
 * art settled or finished, or the host off screen. On battery (`setOnBattery`, or the
 * platform's own report) a moving style eases to a stop as it does when it settles, and then
 * holds with zero frames: input does not wake it, a new style still shows (Hair first grows
 * into a full picture), and the charger eases it back from the same picture. Losing focus does
 * not pause it (idleSchedulerOptions): the idle screen is the window's whole content, meant to
 * be seen beside other windows. But some compositors (niri)
 * never report a window hidden when it is on another workspace, scrolled off or covered, so
 * an unfocused idle screen settles after UNFOCUSED_SETTLE_MS instead of `settleMs` (whichever
 * comes sooner), and focus wakes it like any other wake. The stage is aria-hidden, takes no
 * pointer events and registers no input listeners; the host element must be positioned (the
 * stage fills it absolutely).
 */
import { createRichPalette } from "../core/palette";
import { createLayerFade } from "./crossfade";
import { createScheduler, type Scheduler, type SchedulerOptions, type SchedulerState } from "../core/scheduler";
import { themeFor, type AmbientTheme } from "../core/themes";
import type { Size } from "./frame";
import { createContoursLayer, createDenseLayer, createHairLayer, type Layer, type LayerContext, type LayerStats } from "./layers";
import { isIdleStyle, isIdleTheme, parseIdleOptions, type IdleSettings, type IdleStyle, type IdleTheme } from "./options";

export { IDLE_DEFAULTS, IDLE_LIBRARY, IDLE_STYLES, IDLE_THEMES, parseIdleOptions, type IdleSettings, type IdleStyle, type IdleTheme } from "./options";

/** Settling: the motion eases to a stop over this long, and back to full speed on wake. */
export const EASE_OUT_MS = 4000;
export const EASE_IN_MS = 1500;
/** While the window is unfocused the art starts to settle this long after the blur (normally `settleMs`). */
export const UNFOCUSED_SETTLE_MS = 30_000;

const smoothstep = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};

/**
 * Art speed (0–1) `sinceWake` seconds after the last wake: eases in from `from` over
 * EASE_IN_MS, holds, then eases out to 0 over EASE_OUT_MS starting at `settle` seconds.
 */
export function artSpeed(sinceWake: number, from: number, settle: number): number {
  const easeIn = from + (1 - from) * smoothstep(sinceWake / (EASE_IN_MS / 1000));
  if (!Number.isFinite(settle)) return easeIn;
  const easeOut = 1 - smoothstep((sinceWake - settle) / (EASE_OUT_MS / 1000));
  return Math.min(easeIn, easeOut);
}

/**
 * Holding still on battery: `want` starts an ease-out from the speed at that moment, and ending
 * it leaves the art clock to ease back in. Where the art stands still already (just mounted,
 * settled), it holds at once. Times are field time in seconds.
 */
export function createHold() {
  let from: number | null = null;
  let since: number | null = null;
  let held = false;
  return {
    /** The art stands still and stays so. */
    get held() { return held; },
    /** Returns true when this call ended a hold, begun or complete. */
    want(hold: boolean, speed: number): boolean {
      if (hold) { from ??= speed; return false; }
      const ended = from !== null;
      from = since = null;
      held = false;
      return ended;
    },
    /** The speed to use at `t`, never above `speed`. */
    limit(t: number, speed: number): number {
      if (from === null) return speed;
      since ??= t;
      const left = from * (1 - smoothstep((t - since) / (EASE_OUT_MS / 1000)));
      held = left <= 0;
      return Math.min(speed, left);
    },
  };
}

export interface IdleState {
  requested: IdleStyle;
  /** The style actually shown: the dense still under reduced motion or without WebGL. */
  effective: IdleStyle | null;
  fallback: string;
  theme: IdleTheme;
  reducedMotion: boolean;
  offscreen: boolean;
  onBattery: boolean;
  /** Standing still because of the battery. */
  held: boolean;
  fadedOut: boolean;
  artTime: number;
  artSpeed: number;
  scheduler: SchedulerState;
  stats: LayerStats & { layersBuilt: number; frameMaxMs: number; frameP95Ms: number; frames: number; intervalP50Ms: number; intervalP95Ms: number; intervalMaxMs: number };
  layers: Record<string, unknown>[];
}

export interface IdleScreen {
  setStyle(style: IdleStyle): void;
  setTheme(theme: IdleTheme): void;
  /** Host signal (input): restart the settle period; after settling, ease the motion back in. */
  wake(): void;
  /** Host signal: the computer runs on its battery. Moving styles hold still until it does not. */
  setOnBattery(onBattery: boolean): void;
  /**
   * Soft hand-off: fades the art to `toColor` (any CSS colour) over `ms` (at once under reduced
   * motion), then stops all frames. Resolves when the fade is complete. Unmount afterwards.
   */
  fadeOut(toColor: string, ms: number): Promise<void>;
  unmount(): void;
  getState(): IdleState;
}

type BatteryLike = EventTarget & { charging: boolean };

/** Spacing of drawn frames: median, p95 and max in ms. */
function intervalStats(values: number[]) {
  const s = values.slice().sort((a, b) => a - b);
  const at = (q: number) => (s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10 : 0);
  return { intervalP50Ms: at(0.5), intervalP95Ms: at(0.95), intervalMaxMs: s.length ? Math.round(s[s.length - 1] * 10) / 10 : 0 };
}

/**
 * The idle screen's pause policy for the scheduler: it keeps drawing when the window loses
 * focus (another window beside it), but settles UNFOCUSED_SETTLE_MS after the blur (plus the
 * ease-out) unless the normal settle comes sooner; it stops at once only when the document is
 * hidden, as well as on settle, reduced motion and the other scheduler reasons.
 */
export function idleSchedulerOptions(): Pick<SchedulerOptions, "pauseOnBlur" | "blurSettleMs"> {
  return { pauseOnBlur: false, blurSettleMs: UNFOCUSED_SETTLE_MS + EASE_OUT_MS };
}

export function mountIdleScreen(host: HTMLElement, options?: unknown): IdleScreen {
  let settings: IdleSettings = parseIdleOptions(options);
  const mono = createRichPalette("dark");
  const themeOf = (): AmbientTheme => themeFor(settings.theme, mono);

  const stage = document.createElement("div");
  stage.className = "clio-idle-stage";
  stage.setAttribute("aria-hidden", "true");
  stage.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;contain:strict";
  stage.style.background = themeOf().background;
  host.appendChild(stage);

  const stats: LayerStats = { grows: 0, shrinks: 0, extends: 0, resizeMaxMs: 0, stillSource: "", stillReadyMs: 0, stillSliceMaxMs: 0, stillEncodeMs: 0 };
  const costs: number[] = [];
  const intervals: number[] = [];
  let lastFrameAt = 0;
  let frameCount = 0;
  let layersBuilt = 0;
  let webglFailed = false;
  let fallback = "";
  let disposed = false;
  // The layer shown, the one building (it fades in once ready) and the ones fading out.
  const layers = createLayerFade<Layer>({ set: (callback, ms) => setTimeout(callback, ms), clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) }, () => reduced);
  let hostSize: Size = { width: host.clientWidth, height: host.clientHeight };
  let offscreen = false;
  let battery: BatteryLike | null = null;
  let hostOnBattery = false;
  let reduced = false;
  let fade: { overlay: HTMLElement; promise: Promise<void>; timer: ReturnType<typeof setTimeout> | null } | null = null;

  // Art clock: advances with field time × speed; speed eases in after wake and out at settle.
  let artTime = 0;
  let speed = 0;
  let lastFieldT: number | null = null;
  let wakeAt: number | null = null; // field time of the last wake (set on the next frame)
  let speedFrom = 0; // speed when the last wake happened
  const hold = createHold();

  const live = (): Layer[] => layers.live();
  const onBattery = () => hostOnBattery || battery?.charging === false;
  const effectiveStyle = (): IdleStyle => (reduced || webglFailed ? "dense" : settings.style);

  const context = (): LayerContext => ({
    host: hostSize,
    screen: { width: window.screen?.width || hostSize.width, height: window.screen?.height || hostSize.height },
    devicePixelRatio: window.devicePixelRatio || 1,
    seed: settings.seed,
    theme: themeOf(),
    onLost: () => queueMicrotask(() => {
      if (disposed) return;
      webglFailed = true;
      fallback = "webgl context lost: dense-flow still";
      rebuild(true);
    }),
    requestReplace: () => { if (!disposed) rebuild(false); },
    onReady: () => { if (!disposed) { promote(); scheduler.renderNow(); } },
    stats,
  });

  const build = (): Layer => {
    const ctx = context();
    const style = effectiveStyle();
    let layer: Layer | null = null;
    if (style === "contours") layer = createContoursLayer(ctx);
    else if (style === "hair") layer = createHairLayer(ctx);
    if (!layer && style !== "dense") {
      webglFailed = true;
      fallback = "webgl unavailable: dense-flow still";
    }
    layer ??= createDenseLayer(ctx);
    if (!layer) throw new Error("idle screen: no 2D canvas available");
    layersBuilt++;
    stage.insertBefore(layer.el, fade?.overlay ?? null);
    return layer;
  };

  /** Fade the incoming layer in once it has something to show (crossfade.ts). */
  const promote = () => { layers.promote(); };

  /**
   * Build a new layer for the current settings and crossfade to it over `fadeMs` (`now`:
   * replace at once).
   */
  function rebuild(now: boolean, fadeMs = settings.crossfadeMs) {
    layers.dropIncoming();
    if (now) layers.dropCurrent();
    layers.begin(build(), fadeMs);
    scheduler.wake();
    scheduler.renderNow();
    promote();
  }

  const recordFrame = (cost: number) => {
    const now = performance.now();
    if (lastFrameAt && now - lastFrameAt < 250) {
      intervals.push(now - lastFrameAt);
      if (intervals.length > 600) intervals.shift();
    }
    lastFrameAt = now;
    frameCount++;
    costs.push(cost);
    if (costs.length > 600) costs.shift();
  };

  // Where the ease-out starts, in seconds since the last wake: the scheduler's settle point
  // (normal, or sooner while unfocused) less the ease-out it includes.
  const settleSeconds = () => {
    const at = scheduler.getState().settleAtMs;
    return Number.isFinite(at) ? Math.max(0, at - EASE_OUT_MS) / 1000 : Infinity;
  };
  /** Restart the art clock for a wake: ease in from the current speed on the next frame. */
  const restartArtClock = () => {
    speedFrom = speed;
    wakeAt = null;
  };

  const scheduler: Scheduler = createScheduler({
    updateHz: settings.maxFps,
    framePaced: { maxFps: settings.maxFps },
    // The scheduler settles (zero frames) once the ease-out has finished.
    settleMs: settings.settleMs > 0 ? settings.settleMs + EASE_OUT_MS : Infinity,
    reducedMotion: settings.reducedMotion,
    ...idleSchedulerOptions(),
    onRefocus() {
      if (!disposed && !fade) restartArtClock();
    },
    onFrame(t) {
      const started = performance.now();
      if (hold.want(settings.pauseOnBattery && onBattery() && live().every((l) => l.grown()), speed)) restartArtClock();
      if (wakeAt === null) wakeAt = t;
      speed = hold.limit(t, artSpeed(t - wakeAt, speedFrom, settleSeconds()));
      if (lastFieldT !== null) artTime += Math.max(0, t - lastFieldT) * speed;
      lastFieldT = t;
      for (const layer of live()) layer.frame(artTime);
      recordFrame(performance.now() - started);
      promote();
    },
    onStill() {
      lastFieldT = null; // no catch-up after a pause
      for (const layer of live()) layer.still(artTime);
      promote();
    },
    isFinished: () => layers.incoming === null && layers.outgoingCount === 0 && (hold.held || live().every((l) => l.finished())),
    prepareStill: {
      ready: () => live().every((l) => l.stillReady?.() ?? true),
      step: () => {
        let done = true;
        for (const layer of live()) if (layer.prepareStill && !(layer.stillReady?.() ?? true)) done = layer.prepareStill() && done;
        return done;
      },
    },
    onStateChange(state) {
      if (!state.running) lastFieldT = null;
      if (state.reducedMotion !== reduced && !disposed) {
        reduced = state.reducedMotion;
        // Reduced motion shows the dense still only; leaving it brings the chosen style back.
        if (layers.current || layers.incoming) queueMicrotask(() => { if (!disposed && (layers.incoming ?? layers.current)?.style !== effectiveStyle()) rebuild(false); });
      }
    },
  });
  reduced = scheduler.getState().reducedMotion;

  // ---- Host signals: size, on-screen, battery ----
  const resizeObserver = new ResizeObserver((entries) => {
    const box = entries[entries.length - 1]?.contentRect;
    if (!box || disposed) return;
    hostSize = { width: Math.round(box.width), height: Math.round(box.height) };
    // Synchronous, inside the rendering step: a grown canvas is redrawn before it is painted.
    for (const layer of live()) layer.resize(hostSize);
  });
  resizeObserver.observe(host);

  const syncRunning = () => {
    if (disposed || fade) return;
    if (offscreen) scheduler.stop();
    else {
      scheduler.start();
      scheduler.wake(); // the charger may have come back meanwhile; still held, it stops again
    }
  };
  /** The next frame starts or ends the hold; a charger wakes settled art, as input would. */
  let wasOnBattery = false;
  const batteryChanged = () => {
    if (disposed || fade || onBattery() === wasOnBattery) return;
    wasOnBattery = onBattery();
    if (wasOnBattery) return;
    restartArtClock();
    scheduler.wake();
  };
  const intersection = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      offscreen = !entry.isIntersecting;
      syncRunning();
    })
    : null;
  intersection?.observe(host);

  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
  if (typeof nav.getBattery === "function") {
    nav.getBattery().then((b) => {
      if (disposed) return;
      battery = b;
      b.addEventListener("chargingchange", batteryChanged);
      batteryChanged();
    }, () => { /* unavailable: never hold for the battery */ });
  }

  layers.begin(build(), settings.crossfadeMs);
  syncRunning();
  promote();

  return {
    setStyle(style) {
      if (disposed || fade || !isIdleStyle(style) || style === settings.style) return;
      settings = { ...settings, style };
      if ((layers.incoming ?? layers.current)?.style !== effectiveStyle()) rebuild(false, settings.settingsCrossfadeMs);
      syncRunning();
    },
    setTheme(theme) {
      if (disposed || fade || !isIdleTheme(theme) || theme === settings.theme) return;
      settings = { ...settings, theme };
      stage.style.background = themeOf().background;
      const layer = layers.incoming ?? layers.current;
      if (!layer || !layer.setTheme(themeOf())) rebuild(false, settings.settingsCrossfadeMs);
      else {
        // Recoloured in place: wake, as a rebuild does, so settled art shows the new colours moving.
        restartArtClock();
        scheduler.wake();
      }
    },
    wake() {
      if (disposed || fade || hold.held) return;
      restartArtClock();
      scheduler.wake();
    },
    setOnBattery(value) {
      hostOnBattery = value;
      batteryChanged();
    },
    fadeOut(toColor, ms) {
      if (disposed) return Promise.resolve();
      if (fade) return fade.promise;
      const color = typeof toColor === "string" && (typeof CSS === "undefined" || CSS.supports("color", toColor)) ? toColor : themeOf().background;
      const duration = reduced ? 0 : Math.min(10_000, Math.max(0, Number.isFinite(ms) ? ms : 0));
      const overlay = document.createElement("div");
      overlay.style.cssText = `position:absolute;inset:0;pointer-events:none;opacity:0;background:${color}`;
      stage.appendChild(overlay);
      let resolve!: () => void;
      const promise = new Promise<void>((r) => { resolve = r; });
      fade = { overlay, promise, timer: null };
      const done = () => {
        if (fade) fade.timer = null;
        scheduler.stop(); // zero frames from here; the overlay covers the art
        resolve();
      };
      if (duration === 0) {
        overlay.style.opacity = "1";
        done();
      } else {
        overlay.style.transition = `opacity ${duration}ms ease-in-out`;
        void overlay.offsetWidth;
        overlay.style.opacity = "1";
        fade.timer = setTimeout(done, duration);
      }
      return promise;
    },
    unmount() {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
      resizeObserver.disconnect();
      intersection?.disconnect();
      battery?.removeEventListener("chargingchange", batteryChanged);
      if (fade?.timer) { clearTimeout(fade.timer); fade.timer = null; }
      layers.dispose();
      stage.remove();
    },
    getState() {
      const sorted = costs.slice().sort((a, b) => a - b);
      const shown = layers.current ?? layers.incoming;
      return {
        requested: settings.style,
        effective: shown?.style ?? null,
        fallback,
        theme: settings.theme,
        reducedMotion: reduced,
        offscreen,
        onBattery: onBattery(),
        held: hold.held,
        fadedOut: fade !== null && fade.timer === null,
        artTime: Math.round(artTime * 1000) / 1000,
        artSpeed: Math.round(speed * 1000) / 1000,
        scheduler: scheduler.getState(),
        stats: {
          ...stats,
          layersBuilt,
          frames: frameCount,
          frameMaxMs: sorted.length ? Math.round(sorted[sorted.length - 1] * 10) / 10 : 0,
          frameP95Ms: sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] * 10) / 10 : 0,
          ...intervalStats(intervals),
        },
        layers: live().map((l) => l.info()),
      };
    },
  };
}
