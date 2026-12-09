/**
 * Media capability gate. WebKitGTK aborts the whole web process when a media source is
 * attached and required GStreamer elements are missing (observed with WebKitGTK 2.54.2 and
 * no gst-plugins-good). So no source is ever attached unless the engine says it can play
 * that type: support is decided from canPlayType alone, before `src` is set.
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

export interface VideoPlatformSupport {
  available: boolean;
  answers: Record<string, string>;
}

export function probeVideoPlatform(canPlayType: CanPlayType): VideoPlatformSupport {
  const answers: Record<string, string> = {};
  for (const type of VIDEO_PROBE_TYPES) answers[type] = ask(canPlayType, type);
  return { available: Object.values(answers).some(supportedAnswer), answers };
}

export interface VideoSupportDecision {
  ok: boolean;
  mime: string | null;
  answer: string;
  reason: string;
}

/** Decide before attaching: unknown types and empty answers are refused. */
export function checkVideoSource(canPlayType: CanPlayType, nameOrType: string): VideoSupportDecision {
  const mime = videoMimeFor(nameOrType);
  if (!mime) return { ok: false, mime, answer: "", reason: "not a recognised video type" };
  const answer = ask(canPlayType, mime);
  return supportedAnswer(answer)
    ? { ok: true, mime, answer, reason: "" }
    : { ok: false, mime, answer, reason: `this WebKit cannot play ${mime} (GStreamer demuxer/decoder plugins missing?)` };
}
