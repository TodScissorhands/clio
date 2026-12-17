/**
 * Frame scheduler for ambient drawing.
 *
 * Frames run only while no pause reason holds. Pausing cancels the pending callback
 * synchronously, so no frame is scheduled while hidden, blurred (only with `pauseOnBlur`;
 * the idle screen leaves it off), settled, under reduced motion, inactive or disposed. A
 * generation token rejects any callback that still fires after cancellation (counted as
 * `staleCallbacks`, expected to stay 0).
 *
 * The scheduler listens only to visibility, window focus/blur and the reduced-motion media
 * query. It registers no keyboard, pointer or wheel handlers; resuming after settle needs
 * a host signal (`wake()`).
 */

export const MAX_UPDATE_HZ = 30;

export type PauseReason = "inactive" | "hidden" | "blurred" | "settled" | "finished" | "reduced-motion" | "disposed";
export type ReducedMotionMode = "system" | "reduce" | "no-preference";

export interface SchedulerEnv {
  now(): number;
  requestFrame(callback: () => void): number;
  cancelFrame(id: number): void;
  setTimer(callback: () => void, ms: number): number;
  clearTimer(id: number): void;
  /** Event target for `visibilitychange`; null to ignore visibility. */
  document: {
    visibilityState: string;
    hasFocus(): boolean;
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  } | null;
  /** Event target for `focus`/`blur`; null to ignore focus. */
  window: {
    addEventListener(type: string, listener: () => void): void;
    removeEventListener(type: string, listener: () => void): void;
  } | null;
  matchMedia(query: string): {
    matches: boolean;
    addEventListener(type: "change", listener: () => void): void;
    removeEventListener(type: "change", listener: () => void): void;
  } | null;
}

export interface SchedulerOptions {
  /** Field updates per second, clamped to [1, MAX_UPDATE_HZ]. Ignored when `framePaced` is set. */
  updateHz: number;
  /**
   * Frame-paced mode (opt-in): `onFrame` runs on display frames, every frame or every n-th so
   * the rate is the largest integer divisor of the measured refresh rate not above `maxFps`.
   * Heavy work is then the caller's to spread over frames by time.
   */
  framePaced?: { maxFps: number };
  /** Running time after which drawing settles; `Infinity` disables settling. */
  settleMs: number;
  reducedMotion: ReducedMotionMode;
  pauseOnBlur: boolean;
  /**
   * Optional shorter settle while the window is unfocused: drawing settles at most this much
   * running time after the blur (or after a wake while unfocused), or at the normal settle if
   * that comes sooner. Focus cancels it and wakes, so the normal settle period starts over.
   * Leave it out (or `Infinity`) for no change on blur or focus.
   */
  blurSettleMs?: number;
  /** Called on that wake at focus, just before it, so the host can restart its own clocks as on wake(). */
  onRefocus?(): void;
  /** Advance and draw one animated frame at field time `t` (seconds). */
  onFrame(t: number): void;
  /** Draw a single still frame at field time `t`. */
  onStill(t: number): void;
  /**
   * Optional bounded preparation for the reduced-motion still (e.g. an image built in
   * slices). Runs only while reduced motion is the sole pause reason (plus settled), one
   * slice per animation frame, then the still is drawn once. Stops like frames do.
   */
  prepareStill?: { ready(): boolean; step(): boolean };
  /**
   * Optional: true once the last frame drawn is final (a finished still). Ticking then stops
   * (pause reason `finished`) until wake(), so a finished still costs nothing.
   */
  isFinished?(): boolean;
  onStateChange?(state: SchedulerState): void;
}

export interface SchedulerState {
  running: boolean;
  reasons: PauseReason[];
  reducedMotion: boolean;
  fieldTime: number;
  activeSinceWakeMs: number;
  /** Running time since the last wake at which drawing settles now: the normal settle, or sooner while unfocused (blurSettleMs). */
  settleAtMs: number;
  frames: number;
  scheduledCallbacks: number;
  firedCallbacks: number;
  staleCallbacks: number;
  preparing: boolean;
  prepareCallbacks: number;
  /** Frame-paced mode: measured display frame interval (ms) and the divisor in use (0 / 1 otherwise). */
  refreshMs: number;
  frameDivisor: number;
}

export interface Scheduler {
  start(): void;
  stop(): void;
  /** Host signal: clear `settled` and `finished`, and restart the settle period. */
  wake(): void;
  /** Synchronously redraw the current state (e.g. after resize); never schedules. */
  renderNow(): void;
  setOptions(patch: Partial<Pick<SchedulerOptions, "updateHz" | "settleMs" | "reducedMotion" | "pauseOnBlur" | "framePaced" | "blurSettleMs">>): void;
  getState(): SchedulerState;
  dispose(): void;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
/** Below this delay, wait for the next animation frame directly instead of a timer. */
const TIMER_THRESHOLD_MS = 8;

export function browserSchedulerEnv(): SchedulerEnv {
  return {
    now: () => performance.now(),
    requestFrame: (cb) => window.requestAnimationFrame(() => cb()),
    cancelFrame: (id) => window.cancelAnimationFrame(id),
    setTimer: (cb, ms) => window.setTimeout(cb, ms),
    clearTimer: (id) => window.clearTimeout(id),
    document,
    window,
    matchMedia: (q) => (typeof window.matchMedia === "function" ? window.matchMedia(q) : null),
  };
}

export function createScheduler(initial: SchedulerOptions, env: SchedulerEnv = browserSchedulerEnv()): Scheduler {
  const options = { ...initial };
  const reasons = new Set<PauseReason>(["inactive"]);
  const mql = env.matchMedia(REDUCED_MOTION_QUERY);

  let generation = 0;
  let pendingFrame: number | null = null;
  let pendingTimer: number | null = null;
  let running = false;
  let resumedAt = 0;
  let lastFrameAt = 0;
  let accumulatedMs = 0; // running time before the current run segment
  let settleBaseMs = 0; // accumulatedMs at the last wake/start
  let focused = true;
  let blurSettleAt: number | null = null; // running time since wake at which the unfocused settle falls
  let stillDrawn = false;
  let frames = 0;
  let scheduledCallbacks = 0;
  let firedCallbacks = 0;
  let staleCallbacks = 0;
  let preparing = false;
  let prepareCallbacks = 0;

  const interval = () => 1000 / Math.min(MAX_UPDATE_HZ, Math.max(1, options.updateHz));
  // Frame-paced mode: the display frame interval is measured over every rAF for a short warm-up
  // after each resume (median of the deltas); then the scheduler sleeps on a timer until half a
  // frame before the n-th display frame, so skipped frames cost no wakeups.
  const WARMUP_FRAMES = 12;
  const recentDeltas: number[] = [];
  let refreshMs = 0;
  let lastRafAt = 0;
  let warmup = 0;
  let skip = 0;
  const divisor = () => {
    if (!options.framePaced || refreshMs <= 0) return 1;
    // Refresh intervals read slightly short or long (timer-driven rAF, rounding): allow 10%.
    return Math.max(1, Math.ceil(1000 / options.framePaced.maxFps / refreshMs - 0.1));
  };
  const noteRaf = (now: number) => {
    if (lastRafAt > 0) {
      const d = now - lastRafAt;
      if (d > 2 && d < 50) {
        recentDeltas.push(d);
        if (recentDeltas.length > 31) recentDeltas.shift();
        const sorted = recentDeltas.slice().sort((a, b) => a - b);
        refreshMs = sorted[sorted.length >> 1];
      }
    }
    lastRafAt = now;
  };
  const activeMs = () => accumulatedMs + (running ? env.now() - resumedAt : 0);
  const blurSettles = () => options.blurSettleMs !== undefined && Number.isFinite(options.blurSettleMs);
  /** The settle point in running time since the last wake: the sooner of the normal and the unfocused one. */
  const settleAt = () => Math.min(options.settleMs, blurSettleAt ?? Infinity);
  /** While unfocused, (re)start the unfocused countdown from now. */
  const armBlurSettle = () => {
    blurSettleAt = !focused && blurSettles() ? activeMs() - settleBaseMs + options.blurSettleMs! : null;
  };
  const fieldTime = () => activeMs() / 1000;

  const isReduced = () =>
    options.reducedMotion === "reduce" || (options.reducedMotion === "system" && Boolean(mql?.matches));

  function getState(): SchedulerState {
    return {
      running,
      reasons: [...reasons],
      reducedMotion: isReduced(),
      fieldTime: fieldTime(),
      activeSinceWakeMs: activeMs() - settleBaseMs,
      settleAtMs: settleAt(),
      frames,
      scheduledCallbacks,
      firedCallbacks,
      staleCallbacks,
      preparing,
      prepareCallbacks,
      refreshMs: Math.round(refreshMs * 100) / 100,
      frameDivisor: options.framePaced ? divisor() : 0,
    };
  }

  function cancelPending() {
    generation++;
    if (pendingFrame !== null) env.cancelFrame(pendingFrame);
    if (pendingTimer !== null) env.clearTimer(pendingTimer);
    pendingFrame = null;
    pendingTimer = null;
  }

  function schedule(delayMs: number, run: (token: number) => void = tick) {
    const token = generation;
    const requestFrame = () => {
      pendingTimer = null;
      scheduledCallbacks++;
      pendingFrame = env.requestFrame(() => run(token));
    };
    if (delayMs > TIMER_THRESHOLD_MS) {
      scheduledCallbacks++;
      pendingTimer = env.setTimer(() => {
        firedCallbacks++;
        if (token !== generation || !(running || preparing)) {
          staleCallbacks++;
          return;
        }
        requestFrame();
      }, delayMs);
    } else {
      requestFrame();
    }
  }

  function tick(token: number) {
    pendingFrame = null;
    firedCallbacks++;
    if (token !== generation || !running) {
      staleCallbacks++;
      return;
    }
    const warming = options.framePaced && warmup < WARMUP_FRAMES;
    if (warming) {
      warmup++;
      noteRaf(env.now());
      if (++skip < divisor()) {
        schedule(0);
        return;
      }
      skip = 0;
    }
    const started = env.now();
    lastFrameAt = started;
    frames++;
    options.onFrame(fieldTime());
    if (options.isFinished?.()) {
      reasons.add("finished");
      reconcile();
      return;
    }
    if (activeMs() - settleBaseMs >= settleAt()) {
      reasons.add("settled");
      reconcile();
      return;
    }
    if (options.framePaced) {
      const d = divisor();
      const warm = warmup >= WARMUP_FRAMES;
      // Warm: sleep until half a frame before the d-th display frame, then wait for it.
      schedule(warm && d > 1 ? Math.max(0, (d - 0.5) * refreshMs - (env.now() - started)) : 0);
      return;
    }
    schedule(Math.max(0, interval() - (env.now() - started)));
  }

  function prepareTick(token: number) {
    pendingFrame = null;
    firedCallbacks++;
    if (token !== generation || !preparing) {
      staleCallbacks++;
      return;
    }
    prepareCallbacks++;
    if (options.prepareStill!.step()) {
      preparing = false;
      stillDrawn = true;
      options.onStill(fieldTime());
      options.onStateChange?.(getState());
      return;
    }
    schedule(0, prepareTick);
  }

  function stopPreparing() {
    if (!preparing) return;
    preparing = false;
    cancelPending();
  }

  function reconcile() {
    const shouldRun = reasons.size === 0;
    if (shouldRun && !running) {
      running = true;
      lastRafAt = 0; // a pause is not a frame interval
      skip = 0;
      warmup = 0; // measure the refresh rate again (the window may be on another display now)
      resumedAt = env.now();
      stillDrawn = false;
      cancelPending();
      // First frame immediately on resume, then at the capped rate.
      const sinceLast = env.now() - lastFrameAt;
      schedule(lastFrameAt === 0 || options.framePaced ? 0 : Math.max(0, interval() - sinceLast));
    } else if (!shouldRun && running) {
      accumulatedMs += env.now() - resumedAt;
      running = false;
      cancelPending();
    }
    const reducedStill = !running && reasons.has("reduced-motion") && !reasons.has("inactive") && !reasons.has("disposed");
    const canPrepare = reducedStill && [...reasons].every((r) => r === "reduced-motion" || r === "settled" || r === "finished");
    if (preparing && !(canPrepare && !stillDrawn)) stopPreparing();
    if (reducedStill && !stillDrawn) {
      const prep = options.prepareStill;
      if (!prep || prep.ready()) {
        stillDrawn = true;
        options.onStill(fieldTime());
      } else if (canPrepare && !preparing) {
        preparing = true;
        cancelPending();
        schedule(0, prepareTick);
      }
    }
    options.onStateChange?.(getState());
  }

  function setReason(reason: PauseReason, on: boolean) {
    if (on) reasons.add(reason);
    else reasons.delete(reason);
  }

  function syncEnvironment() {
    setReason("hidden", env.document?.visibilityState === "hidden");
    setReason("blurred", options.pauseOnBlur && env.document !== null && !env.document.hasFocus());
    setReason("reduced-motion", isReduced());
  }

  const onVisibility = () => {
    setReason("hidden", env.document?.visibilityState === "hidden");
    reconcile();
  };
  const onBlur = () => {
    const wasFocused = focused;
    focused = false;
    if (wasFocused && !reasons.has("inactive")) armBlurSettle();
    setReason("blurred", options.pauseOnBlur);
    reconcile();
  };
  const onFocus = () => {
    const wasFocused = focused;
    focused = true;
    blurSettleAt = null;
    setReason("blurred", false);
    // Back in focus: wake as any other wake does, so the normal settle period starts over.
    if (!wasFocused && blurSettles() && !reasons.has("inactive") && !reasons.has("disposed")) {
      options.onRefocus?.();
      wakeNow();
    }
    reconcile();
  };

  function wakeNow() {
    reasons.delete("settled");
    reasons.delete("finished");
    settleBaseMs = activeMs();
    armBlurSettle();
  }
  const onMotionChange = () => {
    setReason("reduced-motion", isReduced());
    stillDrawn = false;
    reconcile();
  };

  env.document?.addEventListener("visibilitychange", onVisibility);
  env.window?.addEventListener("blur", onBlur);
  env.window?.addEventListener("focus", onFocus);
  mql?.addEventListener("change", onMotionChange);

  return {
    start() {
      if (reasons.has("disposed") || !reasons.has("inactive")) return;
      reasons.delete("inactive");
      reasons.delete("settled");
      settleBaseMs = activeMs();
      syncEnvironment();
      focused = env.document === null || env.document.hasFocus();
      armBlurSettle();
      stillDrawn = false;
      if (reasons.size > 0) {
        // Paused from the outset: present one still frame instead of an empty surface.
        // If the reduced-motion still needs preparation, this frame is provisional and the
        // real still follows once preparation completes.
        const prep = options.prepareStill;
        stillDrawn = !(reasons.has("reduced-motion") && prep && !prep.ready());
        options.onStill(fieldTime());
      }
      reconcile();
    },
    stop() {
      if (reasons.has("disposed")) return;
      reasons.add("inactive");
      reconcile();
    },
    wake() {
      if (reasons.has("disposed") || reasons.has("inactive")) return;
      wakeNow();
      reconcile();
    },
    renderNow() {
      if (reasons.has("disposed") || reasons.has("inactive")) return;
      if (running) options.onFrame(fieldTime());
      else options.onStill(fieldTime());
    },
    setOptions(patch) {
      if (reasons.has("disposed")) return;
      Object.assign(options, patch);
      if (!reasons.has("inactive")) syncEnvironment();
      if ("blurSettleMs" in patch && !reasons.has("inactive")) armBlurSettle();
      stillDrawn = false;
      reconcile();
    },
    getState,
    dispose() {
      if (reasons.has("disposed")) return;
      reasons.add("disposed");
      reconcile();
      env.document?.removeEventListener("visibilitychange", onVisibility);
      env.window?.removeEventListener("blur", onBlur);
      env.window?.removeEventListener("focus", onFocus);
      mql?.removeEventListener("change", onMotionChange);
    },
  };
}
