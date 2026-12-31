/** Persistent coordinates are UTF-16 offsets, never normalized search offsets. */
export type PdfTextSegment = { page: number; start: number; end: number; exact: string; prefix: string; suffix: string; digest: string };
export type PdfTextAnchor = { model: "pdf-text-offset-v1"; segments: PdfTextSegment[] };
export type EpubTextAnchor = { model: "epub-cfi-range-v1"; cfiModel: "foliate-html-v1"; cfi: string; exact: string; digest: string };
export type HighlightAnchor = PdfTextAnchor | EpubTextAnchor;
export type HighlightRecord = { version: 1; id: string; excerpt: string; anchor: HighlightAnchor; createdAt: number; /** Not checked: read it with highlightColor. */ color?: unknown };
export type AnchorResult<T> = { status: "resolved"; value: T } | { status: "unavailable"; reason: string };
export const unavailable = (reason: string): AnchorResult<never> => ({ status: "unavailable", reason });
export async function textDigest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
}
export async function captureTextSegment(page: number, text: string, start: number, end: number): Promise<PdfTextSegment> {
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > text.length) throw Error("Invalid text boundaries");
  const splitsPair = (offset: number) => offset > 0 && offset < text.length && /[\uD800-\uDBFF]/.test(text[offset - 1]!) && /[\uDC00-\uDFFF]/.test(text[offset]!);
  if (splitsPair(start) || splitsPair(end)) throw Error("Boundary splits a surrogate pair");
  let prefixStart = Math.max(0, start - 32), suffixEnd = Math.min(text.length, end + 32);
  if (splitsPair(prefixStart)) prefixStart++;
  if (splitsPair(suffixEnd)) suffixEnd--;
  return { page, start, end, exact: text.slice(start, end), prefix: text.slice(prefixStart, start), suffix: text.slice(end, suffixEnd), digest: await textDigest(text) };
}
export async function validateTextSegment(segment: PdfTextSegment, text: string): Promise<boolean> {
  try {
    const expected = await captureTextSegment(segment.page, text, segment.start, segment.end);
    return expected.digest === segment.digest && expected.exact === segment.exact && expected.prefix === segment.prefix && expected.suffix === segment.suffix;
  } catch { return false; }
}
export function isHighlightRecord(value: unknown): value is HighlightRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  if (r.version !== 1 || typeof r.id !== "string" || !r.id || typeof r.excerpt !== "string" || typeof r.createdAt !== "number" || !Number.isSafeInteger(r.createdAt) || r.createdAt < 0) return false;
  const a = r.anchor as Record<string, unknown> | null;
  const digest = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (!a || typeof a !== "object") return false;
  if (a.model === "epub-cfi-range-v1") return a.cfiModel === "foliate-html-v1" && typeof a.cfi === "string" && /^epubcfi\(.+,[^,]*,[^,]*\)$/.test(a.cfi) && typeof a.exact === "string" && !!a.exact && digest(a.digest);
  if (a.model !== "pdf-text-offset-v1" || !Array.isArray(a.segments) || !a.segments.length) return false;
  let previous = 0;
  return a.segments.every((s: PdfTextSegment) => {
    if (!s || !Number.isSafeInteger(s.page) || s.page <= previous || previous > 0 && s.page !== previous + 1 || !Number.isSafeInteger(s.start) || !Number.isSafeInteger(s.end) || s.start < 0 || s.end <= s.start || typeof s.exact !== "string" || s.exact.length !== s.end - s.start || typeof s.prefix !== "string" || s.prefix.length > 32 || typeof s.suffix !== "string" || s.suffix.length > 32 || !digest(s.digest)) return false;
    previous = s.page; return true;
  });
}

/** Native JSON object key order is not part of anchor identity. */
export function sameHighlightAnchor(a: HighlightAnchor, b: HighlightAnchor): boolean {
  if (a.model !== b.model) return false;
  if (a.model === "epub-cfi-range-v1" && b.model === a.model)
    return a.cfiModel === b.cfiModel && a.cfi === b.cfi && a.exact === b.exact && a.digest === b.digest;
  if (a.model !== "pdf-text-offset-v1" || b.model !== a.model || a.segments.length !== b.segments.length) return false;
  return a.segments.every((segment, index) => {
    const other = b.segments[index]!;
    return segment.page === other.page && segment.start === other.start && segment.end === other.end
      && segment.exact === other.exact && segment.prefix === other.prefix && segment.suffix === other.suffix && segment.digest === other.digest;
  });
}
