/**
 * Motion v1 idle screen: one self-contained module for Core to mount behind a setting.
 *
 *   const idle = mountIdleScreen(element, { style: "contours", theme: "steel" });
 *   idle.setStyle("streaks"); idle.setTheme("gold"); idle.setSheen(true);
 *   idle.wake();     // host activity: resume after settling
 *   idle.unmount();  // stops every frame, timer and observer, removes the stage
 *
 * Styles: living contours (main; WebGL, falling back to the still when WebGL is unavailable),
 * streaks (WebGL particles, Canvas 2D fallback) and flow-curve stills (Canvas 2D).
 *
 * The window is a frame onto one fixed scene anchored at the host's top-left corner: resizing
 * shows more or less of the same scene and never restarts it (see frame.ts and layers.ts).
 *
 * Pausing has one owner, the core scheduler: zero frames while the document is hidden, the
 * window unfocused, the art settled, or reduced motion is on (one still instead). The stage
 * also stops while the host is not on screen, and animated styles stop on battery power where
 * the platform reports it. The stage is aria-hidden, takes no pointer events and registers no
 * input listeners; the host element must be positioned (the stage fills it absolutely).
 */
import { createRichPalette } from "../core/palette";
import { createScheduler, type Scheduler, type SchedulerState } from "../core/scheduler";
import { themeFor, type AmbientTheme } from "../core/themes";
import type { Size } from "./frame";
import { createContoursLayer, createStillsLayer, createStreaksLayer, type Layer, type LayerContext, type LayerStats } from "./layers";
import { isIdleStyle, isIdleTheme, parseIdleOptions, type IdleSettings, type IdleStyle, type IdleTheme } from "./options";

export { IDLE_DEFAULTS, IDLE_STYLES, IDLE_THEMES, parseIdleOptions, type IdleSettings, type IdleStyle, type IdleTheme } from "./options";

/** Updates per second while each style animates or builds. */
const STYLE_HZ: Record<IdleStyle, number> = { contours: 15, streaks: 15, stills: 10 };

export interface IdleState {
  requested: IdleStyle;
  /** The style actually shown (contours fall back to stills without WebGL). */
  effective: IdleStyle | null;
  renderer: string | null;
  fallback: string;
  theme: IdleTheme;
  sheen: boolean;
  offscreen: boolean;
  onBattery: boolean;
  scheduler: SchedulerState;
  stats: LayerStats & { layersBuilt: number; frameMaxMs: number; frameP95Ms: number; frames: number };
  layers: Record<string, unknown>[];
}

export interface IdleScreen {
  setStyle(style: IdleStyle): void;
  setTheme(theme: IdleTheme): void;
  setSheen(sheen: boolean): void;
  /** Host signal (activity): resume after settling. */
  wake(): void;
  unmount(): void;
  getState(): IdleState;
}

type BatteryLike = EventTarget & { charging: boolean };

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

  const stats: LayerStats = { grows: 0, shrinks: 0, extends: 0, resizeMaxMs: 0 };
  const costs: number[] = [];
  let frameCount = 0;
  let layersBuilt = 0;
  let webglFailed = false;
  let fallback = "";
  let disposed = false;
  let current: Layer | null = null; // shown (opacity 1)
  let incoming: Layer | null = null; // building, waits for ready() before fading in
  const outgoing = new Map<Layer, ReturnType<typeof setTimeout>>();
  let hostSize: Size = { width: host.clientWidth, height: host.clientHeight };
  let offscreen = false;
  let battery: BatteryLike | null = null;

  const live = (): Layer[] => [...outgoing.keys(), ...(current ? [current] : []), ...(incoming ? [incoming] : [])];

  const context = (): LayerContext => ({
    host: hostSize,
    screen: { width: window.screen?.width || hostSize.width, height: window.screen?.height || hostSize.height },
    devicePixelRatio: window.devicePixelRatio || 1,
    seed: settings.seed,
    theme: themeOf(),
    sheen: settings.sheen,
    onLost: () => queueMicrotask(() => {
      if (disposed) return;
      webglFailed = true;
      fallback = "webgl context lost";
      rebuild(true);
    }),
    requestReplace: () => { if (!disposed) rebuild(false); },
    stats,
  });

  const build = (): Layer => {
    const ctx = context();
    let layer: Layer | null = null;
    if (settings.style === "contours") {
      layer = webglFailed ? null : createContoursLayer(ctx);
      if (!layer) {
        if (!webglFailed) { webglFailed = true; fallback = "webgl unavailable: contours shown as the still"; }
        layer = createStillsLayer(ctx);
      }
    } else if (settings.style === "streaks") {
      layer = createStreaksLayer(ctx, !webglFailed);
      if (layer?.renderer === "canvas" && !webglFailed) { webglFailed = true; fallback = "webgl unavailable: streaks on Canvas 2D"; }
    } else {
      layer = createStillsLayer(ctx);
    }
    if (!layer) throw new Error("idle screen: no 2D canvas available");
    layersBuilt++;
    stage.appendChild(layer.el);
    return layer;
  };

  const syncRate = () => {
    const hz = Math.max(...live().map((l) => STYLE_HZ[l.style]), 1);
    scheduler.setOptions({ updateHz: hz });
  };

  const retire = (layer: Layer, ms: number) => {
    if (ms <= 0) { layer.dispose(); return; }
    outgoing.set(layer, setTimeout(() => { outgoing.delete(layer); layer.dispose(); syncRate(); }, ms));
  };

  /** Fade the incoming layer in once it has something to show. */
  const promote = () => {
    if (!incoming || !incoming.ready()) return;
    const ms = scheduler.getState().reducedMotion ? 0 : settings.crossfadeMs;
    const next = incoming;
    incoming = null;
    next.el.style.transition = ms > 0 ? `opacity ${ms}ms linear` : "";
    void next.el.offsetWidth; // start the transition from opacity 0
    next.el.style.opacity = "1";
    if (current) retire(current, ms);
    current = next;
    syncRate();
  };

  /** Build a new layer for the current settings and crossfade to it (`now`: replace at once). */
  function rebuild(now: boolean) {
    if (incoming) { incoming.dispose(); incoming = null; }
    if (now && current) { current.dispose(); current = null; }
    incoming = build();
    syncRate();
    scheduler.wake();
    scheduler.renderNow();
    promote();
  }

  const recordCost = (ms: number) => {
    frameCount++;
    costs.push(ms);
    if (costs.length > 600) costs.shift();
  };

  const scheduler: Scheduler = createScheduler({
    updateHz: STYLE_HZ[settings.style],
    settleMs: settings.settleMs > 0 ? settings.settleMs : Infinity,
    reducedMotion: "system",
    pauseOnBlur: true,
    onFrame(t) {
      const started = performance.now();
      for (const layer of live()) layer.frame(t);
      recordCost(performance.now() - started);
      promote();
    },
    onStill(t) {
      for (const layer of live()) layer.still(t);
      promote();
    },
    isFinished: () => incoming === null && outgoing.size === 0 && live().every((l) => l.finished()),
    prepareStill: {
      ready: () => live().every((l) => l.stillReady?.() ?? true),
      step: () => {
        let done = true;
        for (const layer of live()) if (layer.prepareStill && !(layer.stillReady?.() ?? true)) done = layer.prepareStill() && done;
        return done;
      },
    },
  });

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
    if (disposed) return;
    const onBattery = settings.pauseOnBattery && battery?.charging === false && settings.style !== "stills";
    if (offscreen || onBattery) scheduler.stop();
    else scheduler.start();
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

  const onCharging = () => syncRunning();
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
  if (typeof nav.getBattery === "function") {
    nav.getBattery().then((b) => {
      if (disposed) return;
      battery = b;
      b.addEventListener("chargingchange", onCharging);
      syncRunning();
    }, () => { /* unavailable: never pause for battery */ });
  }

  incoming = build();
  syncRunning();
  promote();

  return {
    setStyle(style) {
      if (disposed || !isIdleStyle(style) || style === settings.style) return;
      settings = { ...settings, style };
      rebuild(false);
      syncRunning();
    },
    setTheme(theme) {
      if (disposed || !isIdleTheme(theme) || theme === settings.theme) return;
      settings = { ...settings, theme };
      stage.style.background = themeOf().background;
      const layer = incoming ?? current;
      if (!layer || !layer.setTheme(themeOf(), settings.sheen)) rebuild(false);
    },
    setSheen(sheen) {
      if (disposed || typeof sheen !== "boolean" || sheen === settings.sheen) return;
      settings = { ...settings, sheen };
      const layer = incoming ?? current;
      if (layer && !layer.setTheme(themeOf(), sheen)) rebuild(false);
    },
    wake() {
      if (!disposed) scheduler.wake();
    },
    unmount() {
      if (disposed) return;
      disposed = true;
      scheduler.dispose();
      resizeObserver.disconnect();
      intersection?.disconnect();
      battery?.removeEventListener("chargingchange", onCharging);
      for (const [layer, timer] of outgoing) { clearTimeout(timer); layer.dispose(); }
      outgoing.clear();
      current?.dispose();
      incoming?.dispose();
      current = incoming = null;
      stage.remove();
    },
    getState() {
      const sorted = costs.slice().sort((a, b) => a - b);
      const shown = current ?? incoming;
      return {
        requested: settings.style,
        effective: shown?.style ?? null,
        renderer: shown?.renderer ?? null,
        fallback,
        theme: settings.theme,
        sheen: settings.sheen,
        offscreen,
        onBattery: battery?.charging === false,
        scheduler: scheduler.getState(),
        stats: {
          ...stats,
          layersBuilt,
          frames: frameCount,
          frameMaxMs: sorted.length ? sorted[sorted.length - 1] : 0,
          frameP95Ms: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))] : 0,
        },
        layers: live().map((l) => l.info()),
      };
    },
  };
}
