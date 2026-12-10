/**
 * Frame scheduler for ambient drawing.
 *
 * Frames run only while no pause reason holds. Pausing cancels the pending callback
 * synchronously, so no frame is scheduled while hidden, blurred, settled, under reduced
 * motion, inactive or disposed. A generation token rejects any callback that still fires
 * after cancellation (counted as `staleCallbacks`, expected to stay 0).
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
  /** Field updates per second, clamped to [1, MAX_UPDATE_HZ]. */
  updateHz: number;
  /** Running time after which drawing settles; `Infinity` disables settling. */
  settleMs: number;
  reducedMotion: ReducedMotionMode;
  pauseOnBlur: boolean;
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
  frames: number;
  scheduledCallbacks: number;
  firedCallbacks: number;
  staleCallbacks: number;
  preparing: boolean;
  prepareCallbacks: number;
}

export interface Scheduler {
  start(): void;
  stop(): void;
  /** Host signal: clear `settled` and `finished`, and restart the settle period. */
  wake(): void;
  /** Synchronously redraw the current state (e.g. after resize); never schedules. */
  renderNow(): void;
  setOptions(patch: Partial<Pick<SchedulerOptions, "updateHz" | "settleMs" | "reducedMotion" | "pauseOnBlur">>): void;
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
  let stillDrawn = false;
  let frames = 0;
  let scheduledCallbacks = 0;
  let firedCallbacks = 0;
  let staleCallbacks = 0;
  let preparing = false;
  let prepareCallbacks = 0;

  const interval = () => 1000 / Math.min(MAX_UPDATE_HZ, Math.max(1, options.updateHz));
  const activeMs = () => accumulatedMs + (running ? env.now() - resumedAt : 0);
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
      frames,
      scheduledCallbacks,
      firedCallbacks,
      staleCallbacks,
      preparing,
      prepareCallbacks,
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
    const started = env.now();
    lastFrameAt = started;
    frames++;
    options.onFrame(fieldTime());
    if (options.isFinished?.()) {
      reasons.add("finished");
      reconcile();
      return;
    }
    if (activeMs() - settleBaseMs >= options.settleMs) {
      reasons.add("settled");
      reconcile();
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
      resumedAt = env.now();
      stillDrawn = false;
      cancelPending();
      // First frame immediately on resume, then at the capped rate.
      const sinceLast = env.now() - lastFrameAt;
      schedule(lastFrameAt === 0 ? 0 : Math.max(0, interval() - sinceLast));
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
    setReason("blurred", options.pauseOnBlur);
    reconcile();
  };
  const onFocus = () => {
    setReason("blurred", false);
    reconcile();
  };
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
      reasons.delete("settled");
      reasons.delete("finished");
      settleBaseMs = activeMs();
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
