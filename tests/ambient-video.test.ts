import { describe, expect, test } from "bun:test";
// Pure-logic tests for the lab video loop source: play/pause mirroring of the scheduler,
// stale play() rejections and disposal. No WebKit media pipeline is involved.
import { createVideoLoopSource, loopModeFor, normalizeVideoOptions } from "../src/ambient/sources/videoLoop";
import { MEDIA_ELEMENT_NAMES } from "../src/ambient/sources/mediaSupport";
import { createScheduler, type SchedulerEnv } from "../src/ambient/core/scheduler";

function fakeVideo() {
  const calls: string[] = [];
  const rejecters: ((e: Error) => void)[] = [];
  const v = {
    paused: true, playbackRate: 1, defaultPlaybackRate: 1, loop: false, muted: false, currentTime: 0, addEventListener() {}, removeEventListener() {}, src: "", canPlayType: (_t: string) => "maybe",
    style: { filter: "", objectFit: "" },
    play() { calls.push("play"); v.paused = false; return new Promise<void>((_, r) => { rejecters.push(r); }).catch((e) => { v.paused = true; throw e; }); },
    pause() { calls.push("pause"); v.paused = true; },
    load() { calls.push("load"); },
    removeAttribute(name: string) { if (name === "src") v.src = ""; calls.push(`remove:${name}`); },
  };
  return { v, calls, rejectPlay: (e: Error, index = 0) => rejecters[index]?.(e), playCount: () => rejecters.length };
}

describe("video loop source", () => {
  test("is muted and looping, and applies clamped options", () => {
    const { v } = fakeVideo(); const dim = { style: { opacity: "" } };
    createVideoLoopSource(v, dim, { dim: 3, speed: 9, blurPx: -2, fit: "contain" }, MEDIA_ELEMENT_NAMES);
    expect([v.muted, v.loop]).toEqual([true, true]);
    expect([dim.style.opacity, v.playbackRate, v.style.filter, v.style.objectFit]).toEqual(["1", 2, "", "contain"]);
    expect(normalizeVideoOptions({ speed: NaN, fit: "stretch" as never })).toEqual({ dim: 0.35, speed: 0.25, blurPx: 0, fit: "cover" });
  });

  test("plays only while running with a source, pauses otherwise, never re-requests", () => {
    const { v, calls } = fakeVideo();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    s.setRunning(true);
    expect(calls).toEqual([]); // no source yet
    s.setSource("http://x/loop.webm");
    s.setRunning(true); s.setRunning(true);
    expect(calls.filter((c) => c === "play")).toHaveLength(1);
    s.setRunning(false); s.setRunning(false);
    expect(calls.filter((c) => c === "pause")).toHaveLength(1);
    expect(v.paused).toBe(true);
  });

  test("a stale play() rejection does not report on a newer source", async () => {
    const { v, rejectPlay, playCount } = fakeVideo();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    s.setSource("http://x/a.mp4"); s.setRunning(true);
    s.setSource("http://x/b.webm");
    expect(playCount()).toBe(2);
    rejectPlay(new Error("stale"), 0);
    await Bun.sleep(0);
    expect(s.getState().lastError).toBeNull();
    const current = new Error("unsupported"); current.name = "NotSupportedError";
    rejectPlay(current, 1);
    await Bun.sleep(0);
    expect(s.getState().lastError).toBe("NotSupportedError: unsupported");
  });

  test("dispose pauses, releases the source and ignores later calls", () => {
    const { v, calls } = fakeVideo();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    s.setSource("http://x/a.webm"); s.setRunning(true);
    s.dispose();
    expect(v.paused).toBe(true);
    expect(v.src).toBe("");
    expect(calls.slice(-3)).toEqual(["pause", "remove:src", "load"]);
    const before = calls.length;
    s.setRunning(true); s.setSource("http://x/b.webm"); s.setOptions({ dim: 0 });
    expect(calls.length).toBe(before);
  });

  test("scheduler pause reasons pause the video: hidden, blurred, settled, reduced motion", () => {
    let now = 0; let nextId = 1; const timers = new Map<number, () => void>();
    const listeners = new Map<string, () => void>();
    const doc = { visibilityState: "visible", hasFocus: () => true, addEventListener: (t: string, h: () => void) => listeners.set(t, h), removeEventListener() {} };
    let reduce = false;
    const mq = { get matches() { return reduce; }, addEventListener: (_: string, h: () => void) => listeners.set("mq", h), removeEventListener() {} };
    const env = { now: () => now, setTimer: (f: () => void) => { const id = nextId++; timers.set(id, f); return id; }, clearTimer: (id: number) => timers.delete(id),
      requestFrame: (f: () => void) => { const id = nextId++; timers.set(id, f); return id; }, cancelFrame: (id: number) => timers.delete(id),
      document: doc, window: { addEventListener: (t: string, h: () => void) => listeners.set(t, h), removeEventListener() {} }, matchMedia: () => mq } as unknown as SchedulerEnv;
    const { v } = fakeVideo();
    const video = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    video.setSource("http://x/a.webm");
    const sched = createScheduler({ updateHz: 2, settleMs: 5000, reducedMotion: "system", pauseOnBlur: true, onFrame() {}, onStill() {},
      onStateChange: (st) => video.setRunning(st.running) }, env);
    const run = (ms: number) => { const end = now + ms; while (now < end) { now += 10; for (const [id, f] of [...timers]) { timers.delete(id); f(); } } };
    sched.start();
    expect(v.paused).toBe(false);
    doc.visibilityState = "hidden"; listeners.get("visibilitychange")?.();
    expect(v.paused).toBe(true);
    doc.visibilityState = "visible"; listeners.get("visibilitychange")?.();
    expect(v.paused).toBe(false);
    listeners.get("blur")?.(); expect(v.paused).toBe(true);
    listeners.get("focus")?.(); expect(v.paused).toBe(false);
    run(6000);
    expect(sched.getState().reasons).toContain("settled");
    expect(v.paused).toBe(true);
    sched.wake(); expect(v.paused).toBe(false);
    reduce = true; listeners.get("mq")?.();
    expect(v.paused).toBe(true);
  });
});

test("an AbortError from our own pause() is not reported", async () => {
  const { v, rejectPlay } = fakeVideo();
  const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
  s.setSource("http://x/a.webm"); s.setRunning(true); s.setRunning(false);
  const abort = new Error("interrupted by pause"); abort.name = "AbortError";
  rejectPlay(abort, 0);
  await Bun.sleep(0);
  expect(s.getState().lastError).toBeNull();
});

describe("video loop mode", () => {
  function loopFake() {
    const listeners = new Map<string, () => void>();
    const plays: number[] = [];
    const v = {
      paused: true, playbackRate: 1, defaultPlaybackRate: 1, loop: false, muted: false, src: "", currentTime: 0,
      style: { filter: "", objectFit: "" }, canPlayType: () => "maybe",
      addEventListener(t: string, h: () => void) { listeners.set(t, h); }, removeEventListener(t: string) { listeners.delete(t); },
      play() { plays.push(v.currentTime); v.paused = false; }, pause() { v.paused = true; }, load() {}, removeAttribute() { v.src = ""; },
    };
    const end = () => { v.paused = true; listeners.get("ended")?.(); };
    return { v, plays, listeners, end };
  }
  test("WebM loops with the attribute; MP4 and others loop in script", () => {
    expect(loopModeFor("video/webm")).toBe("attribute");
    expect(loopModeFor("video/x-matroska")).toBe("attribute");
    expect(loopModeFor("video/mp4")).toBe("script");
    expect(loopModeFor(null)).toBe("script");
    const { v } = loopFake();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    s.setSource("http://x/a.webm");
    expect([v.loop, s.getState().loopMode]).toEqual([true, "attribute"]);
    s.setSource("http://x/a.mp4");
    expect([v.loop, s.getState().loopMode]).toEqual([false, "script"]);
  });
  test("script loop: on ended, seek to 0 and play again while running", () => {
    const { v, plays, end } = loopFake();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    s.setSource("http://x/a.mp4"); s.setRunning(true);
    v.currentTime = 10; end();
    expect([v.currentTime, v.paused, plays.length, s.getState().scriptLoops]).toEqual([0, false, 2, 1]);
  });
  test("script loop does not restart a paused source, and the attribute mode ignores ended", () => {
    const { v, plays, end } = loopFake();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    s.setSource("http://x/a.mp4");
    v.currentTime = 10; end();
    expect([v.currentTime, plays.length]).toEqual([0, 0]); // rewound, waiting at the start
    s.setSource("http://x/a.webm"); s.setRunning(true);
    v.currentTime = 10; end();
    expect([v.currentTime, s.getState().scriptLoops]).toEqual([10, 1]);
  });
  test("dispose removes the ended listener", () => {
    const { v, listeners } = loopFake();
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, MEDIA_ELEMENT_NAMES);
    expect(listeners.has("ended")).toBe(true);
    s.dispose();
    expect(listeners.has("ended")).toBe(false);
  });
});
