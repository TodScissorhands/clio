/**
 * The idle screen's layer stack and crossfade: the layer shown, the one building (it fades in
 * once ready()), and the ones fading out (disposed when their fade ends). Each incoming layer
 * carries its own fade length: the first show and a new still for a grown window use
 * `crossfadeMs`, a palette pick (setStyle, setTheme) `settingsCrossfadeMs`. Under reduced
 * motion every change is instant. Timers are injected so the rules can run on a fake clock.
 */

/** What the crossfade needs of a layer. */
export interface FadingLayer {
  readonly el: { readonly style: { transition: string; opacity: string }; readonly offsetWidth: number };
  ready(): boolean;
  dispose(): void;
  /** Called once the layer is fully shown (its fade done, plus a short margin). */
  shown?(): void;
}

export interface FadeTimers {
  set(callback: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}

/** After the fade ends, `shown()` waits this much longer. */
export const SHOWN_MARGIN_MS = 250;

export interface LayerFade<L extends FadingLayer> {
  readonly current: L | null;
  readonly incoming: L | null;
  readonly outgoingCount: number;
  /** Every layer with a canvas on the stage: fading out, shown and building. */
  live(): L[];
  /** Fade `layer` in over `ms` once it is ready, replacing a layer still building. */
  begin(layer: L, ms: number): void;
  /** Dispose the layer still building, if any. */
  dropIncoming(): void;
  /** Dispose the shown layer at once (a lost context, a forced replace). */
  dropCurrent(): void;
  /** If the incoming layer is ready, fade it in and the shown one out. Returns the fade used, or null. */
  promote(): number | null;
  dispose(): void;
}

export function createLayerFade<L extends FadingLayer>(timers: FadeTimers, reduced: () => boolean): LayerFade<L> {
  let current: L | null = null;
  let incoming: L | null = null;
  let incomingMs = 0;
  const outgoing = new Map<L, unknown>();
  const shownTimers = new Set<unknown>();

  const retire = (layer: L, ms: number) => {
    if (ms <= 0) { layer.dispose(); return; }
    outgoing.set(layer, timers.set(() => { outgoing.delete(layer); layer.dispose(); }, ms));
  };

  return {
    get current() { return current; },
    get incoming() { return incoming; },
    get outgoingCount() { return outgoing.size; },
    live: () => [...outgoing.keys(), ...(current ? [current] : []), ...(incoming ? [incoming] : [])],
    begin(layer, ms) {
      if (incoming && incoming !== layer) incoming.dispose();
      incoming = layer;
      incomingMs = ms;
    },
    dropIncoming() {
      incoming?.dispose();
      incoming = null;
    },
    dropCurrent() {
      current?.dispose();
      current = null;
    },
    promote() {
      if (!incoming || !incoming.ready()) return null;
      const ms = reduced() ? 0 : incomingMs;
      const next = incoming;
      incoming = null;
      next.el.style.transition = ms > 0 ? `opacity ${ms}ms linear` : "";
      void next.el.offsetWidth; // start the transition from opacity 0
      next.el.style.opacity = "1";
      if (current) retire(current, ms);
      current = next;
      const timer = timers.set(() => { shownTimers.delete(timer); if (current === next) next.shown?.(); }, ms + SHOWN_MARGIN_MS);
      shownTimers.add(timer);
      return ms;
    },
    dispose() {
      for (const [layer, timer] of outgoing) { timers.clear(timer); layer.dispose(); }
      outgoing.clear();
      for (const timer of shownTimers) timers.clear(timer);
      shownTimers.clear();
      current?.dispose();
      incoming?.dispose();
      current = incoming = null;
    },
  };
}
