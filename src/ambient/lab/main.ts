/**
 * Motion lab (dev only). Served by the Vite dev server at /motion-lab.html and absent
 * from the production build inputs. Not part of the application.
 *
 * The stage plays one source at a time (generator, image loop or video loop) and crossfades
 * between them. One scheduler owns pause state for all of them. The controls here are lab
 * tooling; the ambient engines, sources and scheduler register no input handlers.
 */
import { createPalette, createRichPalette, parseHex, type AmbientPalette } from "../core/palette";
import { createScheduler, type Scheduler, type SchedulerState } from "../core/scheduler";
import { createDenseFlowEngine } from "../engines/denseFlow";
import { createFlowCurvesEngine } from "../engines/flowCurves";
import { createStageMotion, type StageMotion } from "./motion";
import { createStreamEngine } from "./stream/engine";
import { STREAM_PRESETS } from "./stream/presets";
import { themeFor, themeInks, themePalette, type AmbientTheme } from "../core/themes";
import { createFlowFieldEngine } from "../engines/flowField";
import { createPageTextureField } from "../engines/pageTextureField";
import { createTopographyEngine } from "../engines/topography";
import type { AmbientEngine } from "../engines/types";
import { ANIMATION_CAP, checkAnimationCap, inspectAnimation, type AnimationInfo } from "../sources/animationInfo";
import { createImageLoopSource } from "../sources/imageLoop";
import { checkVideoSource, probeVideoPlatform, type MediaElementReport } from "../sources/mediaSupport";
import { createVideoLoopSource, type VideoLoopSource } from "../sources/videoLoop";
import { configQuery, crossfadeMs, loadLabConfig, persistableConfig, STORAGE_KEY, type LabConfig, type SourceId } from "./config";
import { FrameCostRecorder, measureInk } from "./metrics";

/** Settings that require a new generator engine; anything else is applied in place. */
const GENERATOR_KEYS: readonly (keyof LabConfig)[] = ["engine", "appearance", "seed", "viewport", "res", "dirs", "interp", "shift", "accent", "contrast", "ink", "attractors", "quiet", "render", "cstart", "cdistort", "srender", "particles", "sspeed", "trail", "lwidth", "drift", "spreset", "smode", "isolines", "isowidth", "theme", "ramp"];
/** Update rate while a media source is showing: the scheduler only tracks pause state then. */
const MEDIA_SCHEDULER_HZ = 1;
/** Visible pauses dissolve into the still; hidden or reduced-motion pauses are instant. */
const PAUSE_FADE_MS = 1000;
/** Lab cost note for video (WebKitGTK 2.54.4, software decode, 1440×800, measured in the lab). */
const VIDEO_COST_NOTE = "Video is opt-in. 1080p decodes in software: ~39% of a core for VP9, ~54% for H.264 (dense generator ~4%). Prefer WebM/VP9: MP4 loops in script.";
/** Lab cost note for animated images (WebKitGTK, software decode, measured in the lab). */
const ANIMATION_COST_NOTE = `animated images decode every frame in software: ~44% of a core for 1080p at 12 fps; capped at ${ANIMATION_CAP.maxLongSide}×${ANIMATION_CAP.maxShortSide}, ${ANIMATION_CAP.maxFps} fps`;

function createEngine(config: LabConfig): AmbientEngine {
  if (config.engine === "curves") {
    const theme = themeOf(config);
    return createFlowCurvesEngine({ starts: config.cstart, distortion: config.cdistort, inks: theme.id === "mono" ? undefined : themeInks(theme, 4) });
  }
  if (config.engine === "stream") {
    return createStreamEngine(
      { renderer: config.srender, particles: config.particles, speed: config.sspeed, trail: config.trail, width: config.lwidth, drift: config.drift, theme: themeOf(config), fullRamp: config.ramp === "full", look: config.spreset !== "default" ? STREAM_PRESETS[config.spreset] : undefined, mode: config.smode, contourDensity: config.isolines, contourWidth: config.isowidth },
      document.getElementById("layer-generator") as HTMLElement,
    );
  }
  if (config.engine === "dense") return createDenseFlowEngine({ attractors: config.attractors, quietAreas: config.quiet, render: config.render });
  return config.engine === "flow"
    ? createFlowFieldEngine({ directions: config.dirs })
    : createTopographyEngine(createPageTextureField(), { interpolate: config.interp, levelShiftRate: config.shift ? 1 / 60 : 0 });
}

/** Motion v1 theme for the moving styles (stream lines, contours, flow-curve stills). */
function themeOf(config: LabConfig): AmbientTheme {
  return themeFor(config.theme, createRichPalette(config.appearance, config.ink));
}

function paletteFor(config: LabConfig): AmbientPalette {
  if (config.engine === "curves" || config.engine === "stream") return themePalette(themeOf(config), createRichPalette(config.appearance, config.ink));
  return config.engine === "dense" ? createRichPalette(config.appearance, config.ink) : createPalette(config.appearance, config.contrast);
}

// ---- Storage (lab only) -----------------------------------------------------

function readStored(): unknown {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

let storageNote = "";
function writeStored(c: LabConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persistableConfig(c)));
    storageNote = "";
  } catch {
    storageNote = "settings not saved: storage unavailable";
  }
}

type Slot = "image" | "video";
interface StoredFile { name: string; type: string; blob: Blob }

function openFiles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("clio-motion-lab", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function putLocalFile(slot: Slot, file: File): Promise<boolean> {
  try {
    const db = await openFiles();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("files", "readwrite");
      tx.objectStore("files").put({ name: file.name, type: file.type, blob: file }, slot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

async function getLocalFile(slot: Slot): Promise<StoredFile | null> {
  try {
    const db = await openFiles();
    const value: unknown = await new Promise((resolve, reject) => {
      const request = db.transaction("files").objectStore("files").get(slot);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    return typeof v.name === "string" && typeof v.type === "string" && v.blob instanceof Blob ? { name: v.name, type: v.type, blob: v.blob } : null;
  } catch {
    return null;
  }
}

// ---- DOM -------------------------------------------------------------------

const stage = document.getElementById("stage") as HTMLDivElement;
const canvas = document.getElementById("ambient") as HTMLCanvasElement;
const panel = document.getElementById("panel") as HTMLFormElement;
const readout = document.getElementById("readout") as HTMLPreElement;
const layers: Record<SourceId, HTMLElement> = {
  generator: document.getElementById("layer-generator") as HTMLElement,
  image: document.getElementById("layer-image") as HTMLElement,
  video: document.getElementById("layer-video") as HTMLElement,
};
const imageElement = document.getElementById("image") as HTMLImageElement;
const frozenCanvas = document.getElementById("image-frozen") as HTMLCanvasElement;
const videoElement = document.getElementById("loop") as HTMLVideoElement;
const videoNote = document.getElementById("video-note") as HTMLElement;
const ctx = canvas.getContext("2d", { alpha: false });
if (!ctx) throw new Error("2D canvas unavailable");

/**
 * GStreamer elements present on the host. A page cannot read the registry, so the host
 * provides it (the lab harness queries the real registry; in the app this would come from the
 * native side). Read as unknown: anything but an array of strings counts as no report.
 */
function hostElementReport(): MediaElementReport {
  const raw: unknown = (window as unknown as { __clioMediaElements?: unknown }).__clioMediaElements;
  return Array.isArray(raw) && raw.every((x) => typeof x === "string") ? raw : null;
}
const mediaElements = hostElementReport();

// Capability gate: decided once, before any media source exists.
const videoPlatform = probeVideoPlatform((type) => videoElement.canPlayType(type), mediaElements);
const videoOption = panel.querySelector<HTMLOptionElement>('select[name="source"] option[value="video"]');
if (!videoPlatform.available) {
  if (videoOption) { videoOption.disabled = true; videoOption.textContent = "video loop (unavailable)"; }
  videoNote.hidden = false;
  const why = mediaElements === null
    ? "the host reported no GStreamer elements"
    : Object.values(videoPlatform.answers).every((a) => a === "") ? "this WebKit reports no playable video type" : `missing: ${[...new Set(Object.values(videoPlatform.missing).flat())].join("; ")}`;
  videoNote.textContent = `Video is unavailable (${why}). No video source is attached.`;
}

/** The video note: why video is unavailable, or its cost while it is the chosen source. */
function syncVideoNote() {
  if (!videoPlatform.available) return;
  videoNote.hidden = config.source !== "video";
  videoNote.textContent = VIDEO_COST_NOTE;
}

let stageNote = "";
let config = loadLabConfig(readStored(), location.search);
if (config.source === "video" && !videoPlatform.available) {
  config = { ...config, source: "generator" };
  stageNote = "stored source was video; video is unavailable here, showing the generator";
}
let engine: AmbientEngine | null = null;
let palette: AmbientPalette = paletteFor(config);
let ink: { touched: number; weighted: number } | null = null;
const recorder = new FrameCostRecorder();
let pausedAtCallbacks: number | null = null;
let lastReadout = 0;
let shownSource: SourceId | null = null;
let fadeStartedAt = 0;

const imageSource = createImageLoopSource(imageElement, frozenCanvas, layers.image.querySelector(".dimmer") as HTMLElement);
let videoSource: VideoLoopSource | null = null;
let imageInfo: AnimationInfo | null = null;
let imageNote = "";
const objectUrls: Partial<Record<Slot, string>> = {};
const mediaGeneration: Record<Slot, number> = { image: 0, video: 0 };
const appliedMedia: Record<Slot, string | null> = { image: null, video: null };

// ---- Motion modes over the finished flow-curves still (lab) ----
const motionSurfaces = {
  under: document.getElementById("motion-under") as HTMLCanvasElement,
  ink: document.getElementById("motion-ink") as HTMLCanvasElement,
  over: document.getElementById("motion-over") as HTMLCanvasElement,
};
const MOTION_KEYS: readonly (keyof LabConfig)[] = ["motion", "glints", "glen", "gspeed", "damping", "tlines"];
let motion: StageMotion | null = null;
let motionLastT: number | null = null;

function disposeMotion() {
  motion?.dispose();
  motion = null;
  motionLastT = null;
}

/** Created once the still is finished; it then lives inside the stage loop. */
function motionFor(): StageMotion | null {
  if (config.engine !== "curves" || config.motion === "none" || !engine?.finished?.()) return null;
  if (!motion) {
    const { width, height } = stageSize();
    motion = createStageMotion(
      { mode: config.motion, glints: config.glints, glintLengthCss: config.glen, glintSpeedCss: config.gspeed, damping: config.damping, tideLines: config.tlines },
      { stage: ctx!, ...motionSurfaces }, config.seed, width, height, canvas.width / width, palette, config.cdistort,
    );
  }
  return motion;
}

// ---- Battery (lab): moving lines pause on battery power, where the platform reports it ----
type BatteryLike = EventTarget & { charging: boolean };
const power = { api: "checking", charging: null as boolean | null, paused: false };

/** Pause through the scheduler's own stop/start ("inactive"); blur/hidden pauses are unaffected. */
function syncBatteryPause() {
  const want = config.bpause && power.charging === false && config.source === "generator" && config.engine === "stream";
  if (want && !power.paused) {
    power.paused = true;
    scheduler.stop();
  } else if (!want && power.paused) {
    power.paused = false;
    scheduler.start();
  }
}

async function watchBattery() {
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
  if (typeof nav.getBattery !== "function") {
    power.api = "unavailable (no navigator.getBattery)";
    return;
  }
  try {
    const battery = await nav.getBattery();
    power.api = "navigator.getBattery";
    const apply = () => {
      power.charging = battery.charging;
      syncBatteryPause();
    };
    battery.addEventListener("chargingchange", apply);
    apply();
  } catch (error) {
    power.api = `unavailable (getBattery failed: ${String(error)})`;
  }
}

const schedulerHz = () => (config.source !== "generator" ? MEDIA_SCHEDULER_HZ : config.engine === "stream" ? config.shz : config.hz);

const scheduler: Scheduler = createScheduler({
  updateHz: schedulerHz(),
  settleMs: config.settle > 0 ? config.settle * 1000 : Infinity,
  reducedMotion: config.rm,
  pauseOnBlur: config.blur,
  onFrame(t) {
    if (!engine || config.source !== "generator") return;
    const phase = String(engine.describe?.().phase ?? "");
    const started = performance.now();
    engine.update(t);
    engine.draw(ctx);
    const moving = motionFor();
    if (moving) {
      moving.frame(t, motionLastT === null ? 0 : Math.min(0.25, t - motionLastT));
      motionLastT = t;
    }
    if (config.readback) ctx.getImageData(0, 0, 1, 1);
    const ended = performance.now();
    const after = String(engine.describe?.().phase ?? "");
    const label = moving ? `motion:${config.motion}:${moving.stats.phase}${moving.stats.step ? `:${moving.stats.step}` : ""}` : after === phase ? phase : `${phase}→${after}`;
    recorder.record(ended - started, ended, label);
    // Only updates that build the still count towards its resolution fallback (not holding, not motion).
    if (!moving && phase !== "hold") checkCurvesBudget(ended - started, `${after}${engine.describe?.().lastAction ? `:${engine.describe?.().lastAction}` : ""}`);
    if (ended - lastReadout > 250) renderReadout();
  },
  onStill(t) {
    if (config.source === "generator") engine?.still(ctx, t);
    motion?.onStillRedrawn();
  },
  // A finished still (flow curves) stops the ticks; a new build or another source wakes them.
  isFinished: () => config.source === "generator" && (engine?.finished?.() ?? false) && (config.engine !== "curves" || config.motion === "none"),
  prepareStill: {
    ready: () => config.source !== "generator" || !engine?.prepareStill || (engine.stillReady?.() ?? true),
    step: () => {
      if (config.source !== "generator" || !engine?.prepareStill) return true;
      const started = performance.now();
      const done = engine.prepareStill();
      const ended = performance.now();
      recorder.record(ended - started, ended, "prepare-still");
      return done;
    },
  },
  onStateChange(state) {
    syncMedia(state);
    // Under reduced motion only the still shows; the overlays hold their last frame otherwise.
    motion?.setVisible(!state.reducedMotion);
    if (!state.running) motionLastT = null; // no catch-up step after a pause
    pausedAtCallbacks = state.running ? null : (pausedAtCallbacks ?? state.scheduledCallbacks);
    renderReadout();
  },
});

/** Only the shown source may move, and only while the scheduler runs. */
function syncMedia(state: SchedulerState = scheduler.getState()) {
  const instant = state.reasons.includes("hidden") || state.reasons.includes("reduced-motion") || config.source !== "image";
  imageSource.setRunning(state.running && config.source === "image", instant ? 0 : PAUSE_FADE_MS);
  videoSource?.setRunning(state.running && config.source === "video");
}

function stageSize(): { width: number; height: number } {
  if (config.viewport === "window") return { width: window.innerWidth, height: window.innerHeight };
  const [width, height] = config.viewport.split("x").map(Number);
  return { width, height };
}

function layout() {
  const { width, height } = stageSize();
  document.documentElement.dataset.appearance = config.appearance;
  stage.style.width = `${width}px`;
  stage.style.height = `${height}px`;
  panel.hidden = !config.panel;
  // Flow curves: smooth scaling, whatever the lab's pixelated setting.
  canvas.style.imageRendering = config.pixelated && config.engine !== "curves" ? "pixelated" : "auto";
  const dpr = window.devicePixelRatio || 1;
  imageSource.setSize(width * dpr, height * dpr);
}

/**
 * Flow curves resolution: 1× device pixels, falling back to 0.5× for the rest of the session's
 * builds of this configuration if a drawing update goes over budget (p95 > 2 ms or any update
 * over ~4 ms). Only updates that draw count: resolution changes nothing else, and computing
 * slices are bounded by the engine's work budget. Script timing only, at the 1 ms resolution
 * WebKitGTK gives here.
 */
const curvesRes = { res: 1, fellBack: false, reason: "", samples: [] as number[], slow: [] as string[] };
const CURVES_FALLBACK_MIN_SAMPLES = 20;

function checkCurvesBudget(cost: number, label: string) {
  if (config.engine !== "curves" || curvesRes.res !== 1) return;
  if (cost > 2 && curvesRes.slow.length < 50) curvesRes.slow.push(`${cost.toFixed(1)} ms at ${label}`);
  if (!/:(stroke|clear)$/.test(label)) return;
  curvesRes.samples.push(cost);
  const sorted = curvesRes.samples.slice().sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(0.95 * sorted.length))];
  const over = cost > 4.5 ? `an update took ${cost.toFixed(1)} ms (${label})` : sorted.length >= CURVES_FALLBACK_MIN_SAMPLES && p95 > 2 ? `p95 ${p95.toFixed(1)} ms` : "";
  if (!over) return;
  curvesRes.res = 0.5;
  curvesRes.fellBack = true;
  curvesRes.reason = over;
  queueMicrotask(rebuildGenerator);
}

function rebuildGenerator() {
  const { width, height } = stageSize();
  palette = paletteFor(config);
  curvesRes.samples = [];
  const res = config.engine === "curves" ? curvesRes.res : config.res;
  const pixelsPerCss = (window.devicePixelRatio || 1) * res;
  canvas.width = Math.max(1, Math.round(width * pixelsPerCss));
  canvas.height = Math.max(1, Math.round(height * pixelsPerCss));
  engine?.dispose();
  disposeMotion();
  // Moving lines draw trails on a transparent stage canvas over the theme background.
  canvas.style.background = config.engine === "stream" ? palette.background : "";
  canvas.style.visibility = "visible";
  engine = createEngine(config);
  engine.init({ cssWidth: width, cssHeight: height, pixelsPerCss }, config.seed, palette, { strokeWidth: 1, useAccent: config.accent });
  imageSource.setBackground(palette.background);
  recorder.reset();
  ink = null;
  scheduler.wake(); // a new build resumes ticking after a finished still
  scheduler.renderNow();
}

function showSource(next: SourceId, animate: boolean) {
  if (next === shownSource) return;
  const ms = animate ? crossfadeMs(config, scheduler.getState().reducedMotion) : 0;
  stage.style.setProperty("--fade", `${ms}ms`);
  for (const [id, layer] of Object.entries(layers) as [SourceId, HTMLElement][]) layer.classList.toggle("active", id === next);
  shownSource = next;
  fadeStartedAt = performance.now();
}

async function resolveMedia(slot: Slot, value: string): Promise<{ url: string; type: string; blob?: Blob } | null> {
  if (value.startsWith("local:")) {
    const file = await getLocalFile(slot);
    if (!file) return null;
    if (objectUrls[slot]) URL.revokeObjectURL(objectUrls[slot]!);
    objectUrls[slot] = URL.createObjectURL(file.blob);
    return { url: objectUrls[slot]!, type: file.type || file.name, blob: file.blob };
  }
  return value ? { url: new URL(value, location.href).href, type: "" } : null;
}

/** Read the image's container headers; unreadable images are treated as unknown animations. */
async function inspectImage(resolved: { url: string; blob?: Blob }): Promise<AnimationInfo | null> {
  try {
    const bytes = resolved.blob ? await resolved.blob.arrayBuffer() : await (await fetch(resolved.url)).arrayBuffer();
    return inspectAnimation(bytes);
  } catch {
    return null;
  }
}

async function applyMedia(slot: Slot) {
  const value = slot === "image" ? config.image : config.video;
  // Video is attached only while it is the chosen source; otherwise it holds no decoder.
  const wanted = slot === "video" && config.source !== "video" ? "" : value;
  if (appliedMedia[slot] === wanted) return;
  appliedMedia[slot] = wanted;
  const token = ++mediaGeneration[slot];
  const resolved = wanted ? await resolveMedia(slot, wanted) : null;
  if (token !== mediaGeneration[slot]) return; // superseded while reading the file
  if (slot === "image") {
    imageInfo = resolved ? await inspectImage(resolved) : null;
    if (token !== mediaGeneration[slot]) return;
    const decision = imageInfo ? checkAnimationCap(imageInfo) : { animate: false, reason: "could not read the image to check for animation" };
    imageNote = resolved && !decision.animate ? `shown as a still: ${decision.reason} (${ANIMATION_COST_NOTE})` : "";
    imageSource.setSource(resolved?.url ?? "", { animate: decision.animate });
  } else if (resolved) {
    videoSource ??= createVideoLoopSource(videoElement, layers.video.querySelector(".dimmer") as HTMLElement, {}, mediaElements);
    videoSource.setOptions({ dim: config.dim, speed: config.speed, blurPx: config.vblur, fit: config.fit });
    if (!videoSource.setSource(resolved.url, resolved.type)) stageNote = `video not attached: ${videoSource.getState().refused}`;
  } else if (videoSource) {
    videoSource.dispose();
    videoSource = null;
  }
  syncMedia();
  renderReadout();
}

function applyConfig(previous: LabConfig | null) {
  const changed = (k: keyof LabConfig) => !previous || previous[k] !== config[k];
  layout();
  syncBatteryPause();
  if (MOTION_KEYS.some(changed) && !GENERATOR_KEYS.some(changed)) {
    disposeMotion();
    if (config.engine === "curves") scheduler.wake(); // a finished still ticks again for motion
  }
  if (GENERATOR_KEYS.some(changed)) {
    // A new curves configuration starts again at 1×.
    if (config.engine === "curves") Object.assign(curvesRes, { res: 1, fellBack: false, reason: "", slow: [] });
    rebuildGenerator();
  }
  imageSource.setOptions({ dim: config.idim, blurPx: config.iblur, fit: config.ifit });
  videoSource?.setOptions({ dim: config.dim, speed: config.speed, blurPx: config.vblur, fit: config.fit });
  scheduler.setOptions({
    updateHz: schedulerHz(),
    settleMs: config.settle > 0 ? config.settle * 1000 : Infinity,
    reducedMotion: config.rm,
    pauseOnBlur: config.blur,
  });
  if (changed("source")) scheduler.wake(); // media sources tick; a finished generator still must not hold them
  showSource(config.source, previous !== null);
  void applyMedia("image");
  void applyMedia("video");
  syncMedia();
  renderReadout();
}

function videoStats() {
  const v = videoElement;
  const q = typeof v.getVideoPlaybackQuality === "function" ? v.getVideoPlaybackQuality() : null;
  return {
    paused: v.paused, currentTime: Number(v.currentTime.toFixed(3)), readyState: v.readyState, networkState: v.networkState,
    videoWidth: v.videoWidth, videoHeight: v.videoHeight, playbackRate: v.playbackRate,
    mediaError: v.error ? { code: v.error.code, message: v.error.message } : null,
    decodedFrames: q?.totalVideoFrames ?? null, droppedFrames: q?.droppedVideoFrames ?? null,
  };
}

function fmt(n: number, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : "–";
}

function renderReadout() {
  lastReadout = performance.now();
  const s: SchedulerState = scheduler.getState();
  const cost = recorder.summary(lastReadout);
  const sincePause = pausedAtCallbacks === null ? "–" : String(s.scheduledCallbacks - pausedAtCallbacks);
  const img = imageSource.getState();
  readout.textContent = [
    `source        ${config.source}${stageNote ? `  (${stageNote})` : ""}`,
    ...(config.engine === "curves" ? [`curves res    ${curvesRes.res}×${curvesRes.fellBack ? ` (fell back: ${curvesRes.reason})` : ""}`] : []),
    `state         ${s.running ? "running" : "paused"}  [${s.reasons.join(", ") || "—"}]`,
    `reduced       ${s.reducedMotion ? "yes" : "no"}  (mode: ${config.rm}${config.rm === "system" ? "" : ", lab override"})`,
    `field t       ${fmt(s.fieldTime, 1)} s   since wake ${fmt(s.activeSinceWakeMs / 1000, 1)} s`,
    `callbacks     scheduled ${s.scheduledCallbacks}  fired ${s.firedCallbacks}  stale ${s.staleCallbacks}`,
    `while paused  ${sincePause} scheduled (expect 0)`,
    ...(config.source === "generator" ? [
      `engine        ${engine?.name ?? "–"}  seed ${config.seed}  buffer ${canvas.width}×${canvas.height}`,
      `frame cost    median ${fmt(cost.medianMs)} ms  p95 ${fmt(cost.p95Ms)} ms  (n=${cost.samples}, ${config.readback ? "incl. 1×1 readback" : "no forced raster"})`,
      `still prep    ${s.preparing ? "preparing" : "idle"}  slices ${s.prepareCallbacks}`,
      `engine state  ${engine?.describe ? JSON.stringify(engine.describe()) : "–"}`,
      `ink           ${ink ? `${fmt(ink.touched * 100)}% px touched, ${fmt(ink.weighted * 100)}% weighted` : "not measured"}`,
    ] : []),
    ...(config.source === "image" ? [
      `image         ${img.loaded ? "loaded" : "not loaded"}  showing ${img.showing}${img.fading ? " (fading)" : ""}  freezes ${img.freezes}${img.lastError ? `  error: ${img.lastError}` : ""}`,
      `image file    ${imageInfo ? `${imageInfo.format} ${imageInfo.width}×${imageInfo.height}${imageInfo.animated ? ` animated ${imageInfo.frames} frames, ${imageInfo.minFrameMs ? (1000 / imageInfo.minFrameMs).toFixed(1) : "?"} fps` : " still"}` : "–"}`,
      ...(imageNote ? [`image note    ${imageNote}`] : []),
    ] : []),
    `video         ${videoPlatform.available ? "available" : "unavailable (no playable type)"}${videoSource ? `  ${JSON.stringify(videoSource.getState())}` : ""}`,
    ...(storageNote ? [`storage       ${storageNote}`] : []),
  ].join("\n");
}

function doMeasureInk() {
  ink = measureInk(ctx!, parseHex(palette.background), parseHex(palette.stroke));
  renderReadout();
  return ink;
}

// ---- Controls --------------------------------------------------------------

function syncControls() {
  for (const element of Array.from(panel.elements)) {
    const input = element as HTMLInputElement | HTMLSelectElement;
    const key = input.name as keyof LabConfig;
    if (!key || !(key in config)) continue;
    const value = config[key];
    if (input instanceof HTMLInputElement && input.type === "checkbox") input.checked = Boolean(value);
    else input.value = String(value);
  }
  panel.dataset.engine = config.engine;
  panel.dataset.source = config.source;
  syncVideoNote();
}

function setConfig(patch: Partial<LabConfig>) {
  if (patch.source === "video" && !videoPlatform.available) {
    stageNote = "video is unavailable here; source unchanged";
    const { source: _ignored, ...rest } = patch;
    patch = rest;
  } else if (patch.source !== undefined) {
    stageNote = "";
  }
  const previous = config;
  config = loadLabConfig(JSON.stringify(persistableConfig({ ...config, ...patch })), "");
  config = { ...config, panel: patch.panel ?? previous.panel, readback: patch.readback ?? previous.readback };
  const query = configQuery(config);
  history.replaceState(null, "", query ? `?${query}` : location.pathname);
  writeStored(config);
  syncControls();
  applyConfig(previous);
}

panel.addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement | HTMLSelectElement;
  const key = input.name as keyof LabConfig;
  if (!key || !(key in config)) return;
  const current = config[key];
  const value =
    typeof current === "boolean"
      ? (input as HTMLInputElement).checked
      : typeof current === "number"
        ? Number(input.value)
        : input.value;
  setConfig({ [key]: value } as Partial<LabConfig>);
});

async function pickFile(slot: Slot, file: File | undefined) {
  if (!file) return;
  if (slot === "video") {
    const decision = checkVideoSource((type) => videoElement.canPlayType(type), file.type || file.name, mediaElements);
    if (!decision.ok) { stageNote = `video not attached: ${decision.reason}`; renderReadout(); return; }
  }
  const stored = await putLocalFile(slot, file);
  if (!stored) storageNote = `${slot} file not saved: IndexedDB unavailable`;
  appliedMedia[slot] = null; // same "local:" value, new file
  setConfig({ source: slot, [slot]: `local:${file.name}` } as Partial<LabConfig>);
}

panel.addEventListener("submit", (event) => event.preventDefault());
document.getElementById("wake")?.addEventListener("click", () => scheduler.wake());
document.getElementById("ink")?.addEventListener("click", () => doMeasureInk());
document.getElementById("image-file")?.addEventListener("change", (event) => void pickFile("image", (event.target as HTMLInputElement).files?.[0]));
document.getElementById("video-file")?.addEventListener("change", (event) => void pickFile("video", (event.target as HTMLInputElement).files?.[0]));
document.getElementById("reseed")?.addEventListener("click", () => setConfig({ seed: (config.seed + 1) >>> 0 }));
window.addEventListener("resize", () => {
  if (config.viewport !== "window") return;
  layout();
  rebuildGenerator();
});

// Harness hook for the WebKitGTK measurement runs (lab only).
(window as unknown as { __clioMotionLab: unknown }).__clioMotionLab = {
  getConfig: () => ({ ...config }),
  setConfig,
  getState: () => scheduler.getState(),
  getCost: () => recorder.summary(performance.now()),
  describeEngine: () => engine?.describe?.() ?? null,
  timeStill: () => { const t0 = performance.now(); engine?.still(ctx, scheduler.getState().fieldTime); return performance.now() - t0; },
  getRawCost: () => recorder.rawSamples(),
  resetCost: () => recorder.reset(),
  getPalette: () => ({ ...palette }),
  measureInk: doMeasureInk,
  wake: () => scheduler.wake(),
  start: () => scheduler.start(),
  stop: () => scheduler.stop(),
  getVideo: () => (videoSource ? { ...videoSource.getState(), ...videoStats() } : null),
  canPlay: (types: string[]) => Object.fromEntries(types.map((t) => [t, videoElement.canPlayType(t)])),
  mediaElements: () => mediaElements,
  getPower: () => ({ ...power }),
  getMotion: () => (motion ? { ...motion.stats } : null),
  getCurvesRes: () => ({ res: curvesRes.res, fellBack: curvesRes.fellBack, reason: curvesRes.reason, slow: curvesRes.slow.slice() }),
  getImage: () => ({ ...imageSource.getState(), imgDisplay: imageElement.style.display, frozenDisplay: frozenCanvas.style.display, info: imageInfo, note: imageNote }),
  getStage: () => ({
    source: config.source, shown: shownSource, note: stageNote, videoPlatform, fadeMs: crossfadeMs(config, scheduler.getState().reducedMotion),
    sinceFadeMs: performance.now() - fadeStartedAt,
    layers: Object.fromEntries(Object.entries(layers).map(([id, el]) => [id, { opacity: Number(getComputedStyle(el).opacity), visibility: getComputedStyle(el).visibility }])),
    videoElementSrc: videoElement.getAttribute("src"), stored: readStored(),
  }),
};

syncControls();
applyConfig(null);
scheduler.start();
void watchBattery();
