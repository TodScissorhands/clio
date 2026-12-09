import { describe, expect, test } from "bun:test";
// Pure-logic tests for the motion lab stage (dev only): config persistence, the video
// capability gate, the image loop source and animated-image inspection. No canvas, no WebKit.
import { DEFAULTS, configQuery, crossfadeMs, loadLabConfig, persistableConfig, storedLookup } from "../src/ambient/lab/config";
import { checkMediaElements, checkVideoSource, codecOf, MEDIA_ELEMENT_NAMES, probeVideoPlatform, videoMimeFor } from "../src/ambient/sources/mediaSupport";
import { createVideoLoopSource } from "../src/ambient/sources/videoLoop";
import { createImageLoopSource, fitRect } from "../src/ambient/sources/imageLoop";
import { ANIMATION_CAP, checkAnimationCap, inspectAnimation } from "../src/ambient/sources/animationInfo";

describe("lab config persistence", () => {
  test("defaults < stored < URL, each validated", () => {
    const stored = JSON.stringify({ source: "image", image: "/images/a.webp", idim: 0.6, ifit: "contain", seed: 7, fade: 99, blur: false });
    const c = loadLabConfig(stored, "?seed=3&ifit=cover");
    expect([c.source, c.image, c.idim, c.ifit, c.seed, c.fade, c.blur]).toEqual(["image", "/images/a.webp", 0.6, "cover", 3, 10, false]);
  });
  test("malformed storage is ignored key by key, never throws", () => {
    for (const raw of [null, undefined, "", "{", "[]", "42", JSON.stringify([1]), { source: 5, idim: "x", fit: "stretch", image: { a: 1 } }]) {
      const c = loadLabConfig(raw, "");
      expect(c.source).toBe(DEFAULTS.source);
      expect([c.idim, c.fit, c.image]).toEqual([DEFAULTS.idim, DEFAULTS.fit, DEFAULTS.image]);
    }
    expect(loadLabConfig({ idim: "0.8" }, "").idim).toBe(0.8);
    expect(loadLabConfig({ image: "x".repeat(5000) }, "").image).toBe("");
  });
  test("session-only keys are neither persisted nor restored", () => {
    const c = { ...DEFAULTS, panel: false, readback: true };
    expect(Object.keys(persistableConfig(c))).not.toContain("panel");
    expect(storedLookup({ panel: false, readback: true })("panel")).toBeNull();
    expect(loadLabConfig({ panel: false }, "").panel).toBe(true);
  });
  test("round trip through storage and URL keeps every setting", () => {
    const c = { ...DEFAULTS, source: "image" as const, image: "local:loop.gif", idim: 0.5, iblur: 4, ifit: "contain" as const, engine: "topo" as const, fade: 2.5 };
    const back = loadLabConfig(JSON.stringify(persistableConfig(c)), "");
    expect(back).toEqual(c);
    expect(loadLabConfig(null, "?" + configQuery(c))).toEqual(c);
    expect(configQuery(DEFAULTS)).toBe("");
  });
  test("crossfade is instant under reduced motion", () => {
    expect(crossfadeMs({ fade: 3 }, false)).toBe(3000);
    expect(crossfadeMs({ fade: 3 }, true)).toBe(0);
  });
});

describe("video capability gate", () => {
  const none = () => "";
  const vp9Only = (t: string) => (t.startsWith("video/webm") ? "maybe" : "");
  // A host with every element the gate looks for.
  const full = MEDIA_ELEMENT_NAMES;
  test("types from names, URLs and MIME strings", () => {
    expect(videoMimeFor("loop.MP4")).toBe("video/mp4");
    expect(videoMimeFor("http://x/a/b.webm?v=1#t")).toBe("video/webm");
    expect(videoMimeFor('video/webm; codecs="vp9"')).toBe("video/webm");
    expect(videoMimeFor("http://x/folder.mp4/file")).toBeNull();
    expect(videoMimeFor("notes.txt")).toBeNull();
  });
  test("platform probe: unavailable when every answer is empty, and a throwing canPlayType counts as no", () => {
    expect(probeVideoPlatform(none, full).available).toBe(false);
    expect(probeVideoPlatform(() => { throw new Error("x"); }, full).available).toBe(false);
    expect(probeVideoPlatform(vp9Only, full).available).toBe(true);
  });
  test("per-source decision", () => {
    expect(checkVideoSource(none, "a.mp4", full).ok).toBe(false);
    expect(checkVideoSource(vp9Only, "a.mp4", full).ok).toBe(false);
    expect(checkVideoSource(vp9Only, "a.webm", full)).toMatchObject({ ok: true, mime: "video/webm", answer: "maybe" });
    expect(checkVideoSource(vp9Only, "a.bin", full).ok).toBe(false);
  });
  test("a refused source is never assigned to the element", () => {
    const assigned: string[] = [];
    const v = { paused: true, playbackRate: 1, defaultPlaybackRate: 1, loop: false, muted: false, currentTime: 0, addEventListener() {}, removeEventListener() {}, style: { filter: "", objectFit: "" },
      _src: "", get src() { return this._src; }, set src(x: string) { assigned.push(x); this._src = x; },
      canPlayType: vp9Only, play() { v.paused = false; }, pause() { v.paused = true; }, load() {}, removeAttribute() { v._src = ""; } };
    const s = createVideoLoopSource(v, { style: { opacity: "" } }, {}, full);
    s.setRunning(true);
    expect(s.setSource("http://x/a.mp4")).toBe(false);
    expect(s.getState().refused).toContain("video/mp4");
    expect(assigned).toEqual([]);
    expect(v.paused).toBe(true);
    expect(s.setSource("http://x/b.mp4", "video/webm")).toBe(true); // a file's own type wins over its name
    expect(assigned).toEqual(["http://x/b.mp4"]);
  });
  test("host elements: demuxer, audio sink and a decoder are all required", () => {
    const fedora = ["qtdemux", "matroskademux", "autoaudiosink", "avdec_h264", "vp9dec"]; // no AV1 decoder
    expect(checkMediaElements(fedora, "video/mp4", "h264")).toEqual({ ok: true, missing: [] });
    expect(checkMediaElements(fedora, "video/mp4", "av1").missing[0]).toContain("av1 decoder");
    expect(checkMediaElements(fedora, "video/mp4", null).ok).toBe(true); // codec unknown: any decoder
    expect(checkMediaElements(["qtdemux", "avdec_h264"], "video/mp4", "h264").missing).toEqual(["audio sink (autoaudiosink)"]);
    expect(checkMediaElements(["autoaudiosink", "avdec_h264"], "video/webm", null).missing[0]).toContain("matroskademux");
    expect(checkMediaElements(null, "video/mp4", "h264")).toEqual({ ok: false, missing: ["no GStreamer element report from the host"] });
    expect(checkMediaElements([], "video/x-unknown", null).missing[0]).toBe("demuxer for video/x-unknown");
  });
  test("codec from a type's codecs parameter; file names carry none", () => {
    expect(codecOf('video/mp4; codecs="avc1.640028"')).toBe("h264");
    expect(codecOf('video/webm; codecs="vp9"')).toBe("vp9");
    expect(codecOf('video/mp4; codecs="vp09.00.40.08"')).toBe("vp9");
    expect(codecOf('video/mp4; codecs="av01.0.08M.08"')).toBe("av1");
    expect(codecOf("loop.mp4")).toBeNull();
  });
  test("the platform is offered only with WebKit support and host elements together", () => {
    const yes = () => "maybe";
    // The crash case: WebKit would answer, but the audio sink is missing.
    expect(probeVideoPlatform(yes, ["qtdemux", "matroskademux", "avdec_h264", "vp9dec"]).available).toBe(false);
    expect(probeVideoPlatform(yes, null).available).toBe(false);
    const p = probeVideoPlatform(yes, ["qtdemux", "autoaudiosink", "avdec_h264"]);
    expect(p.available).toBe(true);
    expect(p.missing['video/mp4; codecs="avc1.640028"']).toEqual([]);
    expect(p.missing['video/webm; codecs="vp9"'].length).toBe(2); // no matroskademux, no VP9 decoder
  });
  test("a video source without a host report never attaches", () => {
    const assigned: string[] = [];
    const v = { paused: true, playbackRate: 1, defaultPlaybackRate: 1, loop: false, muted: false, currentTime: 0, addEventListener() {}, removeEventListener() {}, style: { filter: "", objectFit: "" },
      _src: "", get src() { return this._src; }, set src(x: string) { assigned.push(x); this._src = x; },
      canPlayType: () => "probably", play() {}, pause() {}, load() {}, removeAttribute() {} };
    const s = createVideoLoopSource(v, { style: { opacity: "" } });
    expect(s.setSource("http://x/a.mp4")).toBe(false);
    expect(s.getState().refused).toContain("no GStreamer element report");
    expect(assigned).toEqual([]);
  });
});

describe("image loop source", () => {
  function setup() {
    const listeners = new Map<string, () => void>();
    const draws: number[][] = [];
    const img = { src: "", naturalWidth: 0, naturalHeight: 0, style: { display: "", filter: "", objectFit: "" },
      removeAttribute(n: string) { if (n === "src") img.src = ""; },
      addEventListener(t: string, h: () => void) { listeners.set(t, h); }, removeEventListener(t: string) { listeners.delete(t); } };
    const ctx = { fillStyle: "" as unknown, fillRect() {}, drawImage(_i: unknown, x: number, y: number, w: number, h: number) { draws.push([x, y, w, h]); } };
    const frozen = { width: 0, height: 0, style: { display: "", filter: "" }, getContext: () => ctx as never };
    const dimmer = { style: { opacity: "" } };
    const s = createImageLoopSource(img, frozen, dimmer, { dim: 0.5, blurPx: 4, fit: "cover" });
    s.setSize(1440, 800);
    const load = (w = 1920, h = 1080) => { img.naturalWidth = w; img.naturalHeight = h; listeners.get("load")?.(); };
    return { s, img, frozen, dimmer, draws, load, listeners };
  }
  test("fit geometry", () => {
    expect(fitRect(1920, 1080, 1440, 800, "cover")).toEqual({ x: 0, y: -5, w: 1440, h: 810 });
    const exact = fitRect(1920, 1080, 1440, 800, "contain");
    expect(exact.h).toBeCloseTo(800); expect(exact.w).toBeCloseTo(1422.222, 2); expect(exact.x).toBeCloseTo(8.889, 2); expect(exact.y).toBeCloseTo(0);
    const cover = fitRect(1920, 1080, 1440, 800, "cover");
    expect(cover.w / cover.h).toBeCloseTo(16 / 9);
    expect(cover.w).toBeGreaterThanOrEqual(1440); expect(cover.h).toBeGreaterThanOrEqual(800);
    expect(cover.x).toBeCloseTo((1440 - cover.w) / 2);
    const contain = fitRect(1920, 1080, 1440, 800, "contain");
    expect(contain.w).toBeLessThanOrEqual(1440); expect(contain.h).toBeLessThanOrEqual(800);
    expect(Math.max(contain.w / 1440, contain.h / 800)).toBeCloseTo(1);
    expect(fitRect(0, 10, 10, 10, "cover")).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
  test("options: dim and blur apply to both the image and its frozen frame", () => {
    const { img, frozen, dimmer } = setup();
    expect([dimmer.style.opacity, img.style.filter, frozen.style.filter, img.style.objectFit]).toEqual(["0.5", "blur(4px)", "blur(4px)", "cover"]);
  });
  test("running shows the <img>; pausing freezes the current frame and takes the <img> out of rendering", () => {
    const { s, img, frozen, draws, load } = setup();
    s.setSource("http://x/a.webp"); load();
    expect(s.getState().showing).toBe("frozen"); // not running yet: frame 0, <img> never rendered
    expect(img.style.display).toBe("none");
    s.setRunning(true);
    expect([img.style.display, frozen.style.display]).toEqual(["", "none"]);
    const before = draws.length;
    s.setRunning(false);
    expect(draws.length).toBe(before + 1);
    expect([img.style.display, frozen.style.display]).toEqual(["none", ""]);
    s.setRunning(false);
    expect(draws.length).toBe(before + 1); // no repeated work while paused
    expect(s.getState().freezes).toBe(2);
  });
  test("under reduced motion from the start the <img> is never rendered", () => {
    const { s, img, load } = setup();
    s.setRunning(false);
    s.setSource("http://x/a.gif"); load();
    expect(img.style.display).toBe("none");
    expect(s.getState().showing).toBe("frozen");
  });
  test("a load event from a replaced source is ignored; errors show nothing", () => {
    const { s, load, listeners } = setup();
    s.setSource("http://x/a.webp");
    s.setSource("http://x/b.webp");
    load();
    expect(s.getState().loaded).toBe(true); // listener is for the current generation
    s.setSource("http://x/c.webp");
    listeners.get("error")?.();
    expect(s.getState()).toMatchObject({ loaded: false, showing: "none", lastError: "image failed to load or decode" });
  });
  test("dispose removes listeners and the source, and ignores later calls", () => {
    const { s, img, listeners, load } = setup();
    s.setSource("http://x/a.webp"); load(); s.setRunning(true);
    s.dispose();
    expect([img.src, img.style.display, listeners.size]).toEqual(["", "none", 0]);
    s.setRunning(true); s.setSource("http://x/b.webp");
    expect(img.src).toBe("");
  });
});

describe("image pause fade and cap", () => {
  function setup() {
    const listeners = new Map<string, () => void>();
    const img = { src: "", naturalWidth: 0, naturalHeight: 0, style: { display: "", filter: "", objectFit: "" },
      removeAttribute(n: string) { if (n === "src") img.src = ""; },
      addEventListener(t: string, h: () => void) { listeners.set(t, h); }, removeEventListener(t: string) { listeners.delete(t); } };
    const fades: { duration: number; cancelled: boolean }[] = [];
    const ctx = { fillStyle: "" as unknown, fillRect() {}, drawImage() {} };
    const frozen = { width: 0, height: 0, style: { display: "", filter: "" }, getContext: () => ctx as never,
      animate(_k: { opacity: number }[], o: { duration: number }) { const f = { duration: o.duration, cancelled: false, cancel() { f.cancelled = true; } }; fades.push(f); return f; } };
    const timers = new Map<number, () => void>(); let next = 1;
    const s = createImageLoopSource(img, frozen, { style: { opacity: "" } }, {}, {
      set: (cb, _ms) => { const id = next++; timers.set(id, cb); return id; }, clear: (id) => timers.delete(id as number) });
    const load = () => { img.naturalWidth = 1280; img.naturalHeight = 720; listeners.get("load")?.(); };
    const flush = () => { for (const [id, cb] of [...timers]) { timers.delete(id); cb(); } };
    return { s, img, frozen, fades, timers, load, flush };
  }
  test("a visible pause dissolves into the still, then stops rendering the <img>", () => {
    const { s, img, frozen, fades, load, flush } = setup();
    s.setSource("http://x/a.webp"); load(); s.setRunning(true);
    s.setRunning(false, 1000);
    expect(fades.map((f) => f.duration)).toEqual([1000]);
    expect([img.style.display, frozen.style.display, s.getState().fading]).toEqual(["", "", true]); // animation underneath for the fade
    flush();
    expect([img.style.display, s.getState().fading]).toEqual(["none", false]);
  });
  test("resuming during the fade cancels it and the pending hide", () => {
    const { s, img, frozen, fades, timers, load, flush } = setup();
    s.setSource("http://x/a.webp"); load(); s.setRunning(true);
    s.setRunning(false, 1000);
    s.setRunning(true, 1000);
    expect(fades[0].cancelled).toBe(true);
    expect(timers.size).toBe(0);
    flush();
    expect([img.style.display, frozen.style.display]).toEqual(["", "none"]);
  });
  test("hidden or reduced-motion pauses (fade 0) are instant; no fade without a playing image", () => {
    const { s, img, fades, load } = setup();
    s.setSource("http://x/a.webp"); load();
    s.setRunning(false, 1000); // was never showing the image
    expect(fades).toHaveLength(0);
    s.setRunning(true); s.setRunning(false, 0);
    expect([fades.length, img.style.display]).toEqual([0, "none"]);
  });
  test("a fade in progress ends at once when the pause becomes instant (blur, then hidden)", () => {
    const { s, img, fades, timers, load } = setup();
    s.setSource("http://x/a.webp"); load(); s.setRunning(true);
    s.setRunning(false, 1000);
    s.setRunning(false, 0);
    expect([fades[0].cancelled, timers.size, img.style.display, s.getState().fading]).toEqual([true, 0, "none", false]);
  });
  test("animate: false shows a still even while running", () => {
    const { s, img, load } = setup();
    s.setSource("http://x/big.webp", { animate: false }); load(); s.setRunning(true);
    expect([s.getState().showing, img.style.display, s.getState().animate]).toEqual(["frozen", "none", false]);
    s.setSource("http://x/small.webp"); load();
    expect(s.getState().showing).toBe("image");
  });
  test("dispose during a fade cancels it", () => {
    const { s, fades, timers, load } = setup();
    s.setSource("http://x/a.webp"); load(); s.setRunning(true); s.setRunning(false, 1000);
    s.dispose();
    expect([fades[0].cancelled, timers.size]).toEqual([true, 0]);
  });
});

describe("animated image inspection", () => {
  const bytes = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
  const le16 = (n: number) => [n & 255, n >> 8];
  const le24 = (n: number) => [n & 255, (n >> 8) & 255, n >> 16];
  const le32 = (n: number) => [...le24(n), n >>> 24];
  function gif(width: number, height: number, delaysCs: number[]) {
    const frame = (delay: number) => [0x21, 0xf9, 4, 0, ...le16(delay), 0, 0, 0x2c, 0, 0, 0, 0, ...le16(width), ...le16(height), 0, 2, 2, 0x4c, 0x01, 0];
    return bytes("GIF89a", [...le16(width), ...le16(height), 0, 0, 0], ...delaysCs.map(frame), [0x3b]);
  }
  function webp(width: number, height: number, durations: number[], animatedFlag = true) {
    const chunk = (cc: string, data: number[]) => [...[...cc].map((c) => c.charCodeAt(0)), ...le32(data.length), ...data, ...(data.length & 1 ? [0] : [])];
    const body = [..."WEBP"].map((c) => c.charCodeAt(0)).concat(
      chunk("VP8X", [animatedFlag ? 0x02 : 0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1)]),
      chunk("ANIM", [0, 0, 0, 0, 0, 0]),
      ...durations.map((d) => chunk("ANMF", [0, 0, 0, 0, 0, 0, ...le24(width - 1), ...le24(height - 1), ...le24(d), 0])));
    return bytes("RIFF", le32(body.length), body);
  }
  test("GIF: frames, size and effective frame time (≤10 ms shows as 100 ms)", () => {
    expect(inspectAnimation(gif(960, 540, [7, 7, 7]))).toEqual({ format: "gif", animated: true, frames: 3, width: 960, height: 540, minFrameMs: 70 });
    expect(inspectAnimation(gif(100, 100, [0, 1])).minFrameMs).toBe(100);
    expect(inspectAnimation(gif(100, 100, [5])).animated).toBe(false);
  });
  test("WebP: VP8X animation flag and ANMF durations", () => {
    expect(inspectAnimation(webp(1280, 720, [67, 66, 67]))).toEqual({ format: "webp", animated: true, frames: 3, width: 1280, height: 720, minFrameMs: 66 });
    expect(inspectAnimation(webp(1920, 1080, [83, 84], false)).animated).toBe(false);
  });
  test("truncated or unknown bytes never throw", () => {
    expect(inspectAnimation(new Uint8Array([0x47, 0x49]))).toMatchObject({ format: "other", animated: false });
    expect(inspectAnimation(gif(960, 540, [7, 7]).subarray(0, 30)).format).toBe("gif");
    expect(inspectAnimation(webp(1280, 720, [67, 67]).subarray(0, 40)).format).toBe("webp");
  });
  test("cap: 720p at 15 fps; stills always pass; unknown timing is refused", () => {
    expect(ANIMATION_CAP).toEqual({ maxLongSide: 1280, maxShortSide: 720, maxFps: 15 });
    const anim = (width: number, height: number, minFrameMs: number | null) => ({ format: "webp" as const, animated: true, frames: 10, width, height, minFrameMs });
    expect(checkAnimationCap(anim(1280, 720, 66)).animate).toBe(true);
    expect(checkAnimationCap(anim(720, 1280, 67)).animate).toBe(true); // portrait
    expect(checkAnimationCap(anim(1920, 1080, 83))).toMatchObject({ animate: false, reason: "1920×1080 is over 1280×720" });
    expect(checkAnimationCap(anim(1280, 720, 41)).reason).toContain("fps is over 15 fps");
    expect(checkAnimationCap(anim(1280, 720, null)).animate).toBe(false);
    expect(checkAnimationCap({ format: "webp", animated: false, frames: 1, width: 4000, height: 3000, minFrameMs: null }).animate).toBe(true);
  });
});
