/**
 * Media capability gate. WebKitGTK aborts the whole web process when a media source is
 * attached and required GStreamer elements are missing (observed with WebKitGTK 2.54.2 and
 * no gst-plugins-good: "autoaudiosink not found"). So no source is ever attached unless
 * WebKit accepts the type (canPlayType) and the host reports the elements that playback
 * needs (demuxer, decoder, audio sink). Both are decided before `src` is set.
 */

export type CanPlayType = (type: string) => string;

const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
  ts: "video/mp2t",
};

/** Types probed to decide whether video can be offered at all. */
export const VIDEO_PROBE_TYPES = [
  'video/mp4; codecs="avc1.640028"',
  'video/webm; codecs="vp9"',
  'video/webm; codecs="av01.0.08M.08"',
  'video/mp4; codecs="av01.0.08M.08"',
  "video/mp4",
  "video/webm",
] as const;

/** MIME type for a file name, URL or already-known type; null when it is not a video type. */
export function videoMimeFor(nameOrType: string): string | null {
  const value = nameOrType.trim().toLowerCase();
  if (value.startsWith("video/")) return value.split(";")[0].trim();
  const path = value.split(/[?#]/)[0];
  const dot = path.lastIndexOf(".");
  if (dot < 0 || dot < path.lastIndexOf("/")) return null;
  return VIDEO_MIME_BY_EXTENSION[path.slice(dot + 1)] ?? null;
}

const supportedAnswer = (answer: string) => answer === "maybe" || answer === "probably";

function ask(canPlayType: CanPlayType, type: string): string {
  try {
    return canPlayType(type);
  } catch {
    return "";
  }
}

/**
 * GStreamer element names present on the host, as the host reports them (the page cannot
 * read the GStreamer registry). null means no report: video is then never offered, because
 * WebKitGTK aborts the web process when a required element (seen: autoaudiosink) is missing.
 */
export type MediaElementReport = readonly string[] | null;

type Codec = "h264" | "vp9" | "av1";

const DEMUXERS: Record<string, readonly string[]> = {
  "video/mp4": ["qtdemux"],
  "video/quicktime": ["qtdemux"],
  "video/webm": ["matroskademux"],
  "video/x-matroska": ["matroskademux"],
  "video/ogg": ["oggdemux"],
  "video/mp2t": ["tsdemux"],
};
const DECODERS: Record<Codec, readonly string[]> = {
  h264: ["avdec_h264", "openh264dec", "vah264dec", "vaapih264dec", "nvh264dec", "vulkanh264dec"],
  vp9: ["vp9dec", "avdec_vp9", "vavp9dec", "vaapivp9dec", "nvvp9dec", "vulkanvp9dec"],
  av1: ["dav1ddec", "av1dec", "avdec_av1", "vaav1dec", "nvav1dec"],
};
/** WebKitGTK's media player requires this sink even for muted video. */
const AUDIO_SINKS: readonly string[] = ["autoaudiosink"];

/** Every element name the gate may ask about: what a host should look up. */
export const MEDIA_ELEMENT_NAMES: readonly string[] = [...new Set([...Object.values(DEMUXERS).flat(), ...Object.values(DECODERS).flat(), ...AUDIO_SINKS])].sort();

/** Codec named by a type's codecs parameter, if any (file names carry no codec). */
export function codecOf(type: string): Codec | null {
  const codecs = /codecs\s*=\s*"?([^";]+)/i.exec(type)?.[1]?.toLowerCase() ?? "";
  if (/\bavc[13]/.test(codecs)) return "h264";
  if (/\bvp0?9/.test(codecs)) return "vp9";
  if (/\bav01/.test(codecs)) return "av1";
  return null;
}

export interface ElementDecision {
  ok: boolean;
  missing: string[];
}

/**
 * Required: the container's demuxer, the audio sink, and a decoder (for the named codec, or
 * any video decoder when the codec is unknown).
 */
export function checkMediaElements(report: MediaElementReport, mime: string, codec: Codec | null = null): ElementDecision {
  if (!report) return { ok: false, missing: ["no GStreamer element report from the host"] };
  const has = (names: readonly string[]) => names.some((name) => report.includes(name));
  const missing: string[] = [];
  const demuxers = DEMUXERS[mime];
  if (!demuxers || !has(demuxers)) missing.push(`demuxer for ${mime}${demuxers ? ` (${demuxers.join(" or ")})` : ""}`);
  if (!has(AUDIO_SINKS)) missing.push(`audio sink (${AUDIO_SINKS.join(" or ")})`);
  const decoders = codec ? DECODERS[codec] : Object.values(DECODERS).flat();
  if (!has(decoders)) missing.push(codec ? `${codec} decoder (${decoders.join(", ")})` : "any video decoder");
  return { ok: missing.length === 0, missing };
}

export interface VideoPlatformSupport {
  available: boolean;
  answers: Record<string, string>;
  /** Per probe type: elements missing on the host (empty when present). */
  missing: Record<string, string[]>;
}

/** Video is offered only when WebKit accepts a type and the host has its elements. */
export function probeVideoPlatform(canPlayType: CanPlayType, elements: MediaElementReport): VideoPlatformSupport {
  const answers: Record<string, string> = {};
  const missing: Record<string, string[]> = {};
  let available = false;
  for (const type of VIDEO_PROBE_TYPES) {
    answers[type] = ask(canPlayType, type);
    const check = checkMediaElements(elements, type.split(";")[0].trim(), codecOf(type));
    missing[type] = check.missing;
    if (supportedAnswer(answers[type]) && check.ok) available = true;
  }
  return { available, answers, missing };
}

export interface VideoSupportDecision {
  ok: boolean;
  mime: string | null;
  answer: string;
  reason: string;
}

/** Decide before attaching: unknown types, empty answers and missing host elements are refused. */
export function checkVideoSource(canPlayType: CanPlayType, nameOrType: string, elements: MediaElementReport): VideoSupportDecision {
  const mime = videoMimeFor(nameOrType);
  if (!mime) return { ok: false, mime, answer: "", reason: "not a recognised video type" };
  const answer = ask(canPlayType, mime);
  if (!supportedAnswer(answer)) return { ok: false, mime, answer, reason: `this WebKit cannot play ${mime}` };
  const check = checkMediaElements(elements, mime, codecOf(nameOrType));
  return check.ok ? { ok: true, mime, answer, reason: "" } : { ok: false, mime, answer, reason: `missing on this system: ${check.missing.join("; ")}` };
}
