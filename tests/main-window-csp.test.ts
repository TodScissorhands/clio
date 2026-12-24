import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

type Policy = Map<string, string[]>;

function parsePolicy(value: string): Policy {
  const policy: Policy = new Map();
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (!name) continue;
    expect(policy.has(name)).toBe(false);
    policy.set(name.toLowerCase(), sources);
  }
  return policy;
}

const security = JSON.parse(read("src-tauri/tauri.conf.json")).app.security as Record<string, unknown>;
const mainPolicy = parsePolicy(security.csp as string);

const epubMeta = read("epub-reader.html").match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
const epubPolicy = parsePolicy(epubMeta?.[1] ?? "");

test("the main window CSP is the reviewed policy", () => {
  expect(Object.fromEntries(mainPolicy)).toEqual({
    "default-src": ["'self'"],
    "script-src": ["'self'"],
    "style-src": ["'self'", "'unsafe-inline'", "blob:"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:", "blob:"],
    // 'self' is Clio's own built files: PDF.js fetches its data from /pdfjs/.
    "connect-src": ["'self'", "ipc:", "http://ipc.localhost"],
    "worker-src": ["'self'"],
    "frame-src": ["blob:", "about:"],
    "media-src": ["'none'"],
    "object-src": ["'none'"],
    "base-uri": ["'none'"],
    "form-action": ["'none'"],
    "frame-ancestors": ["'none'"],
  });
});

test("the main window CSP never allows script evaluation or inline script", () => {
  const scriptSources = [...(mainPolicy.get("script-src") ?? []), ...(mainPolicy.get("default-src") ?? [])];
  for (const forbidden of ["'unsafe-eval'", "'wasm-unsafe-eval'", "'unsafe-inline'", "'unsafe-hashes'", "*", "data:", "blob:"]) {
    expect(scriptSources).not.toContain(forbidden);
  }
  expect(mainPolicy.has("script-src-elem")).toBe(false);
  expect(mainPolicy.has("script-src-attr")).toBe(false);
  expect(security.csp as string).not.toContain("unsafe-eval");
});

test("dev mode has no separate, looser CSP", () => {
  // devCsp falls back to csp; on desktop with devUrl, Tauri does not inject a CSP at all.
  expect(security.devCsp ?? null).toBeNull();
  expect(security.dangerousDisableAssetCspModification ?? false).toBe(false);
});

// Since item 9B the reader page is served by Clio's clio-epub:// handler, not by
// Tauri, so the main policy no longer applies to it: the reader's own policy is
// the whole of it, sent as a header and repeated in the page's <meta>.
const readerCsp = read("src-tauri/src/epub_origin.rs").match(/pub\(crate\) const READER_CSP: &str = "([^"]+)";/)?.[1];

test("the EPUB reader page's CSP meta is the policy its handler sends", () => {
  expect(readerCsp).toBeTruthy();
  expect(epubMeta?.[1]).toBe(readerCsp!);
  expect(read("epub-reader.html").match(/Content-Security-Policy/g)).toHaveLength(1);
});

test("the EPUB reader CSP is the reviewed policy", () => {
  expect(Object.fromEntries(epubPolicy)).toEqual({
    "default-src": ["'none'"],
    "script-src": ["'self'"],
    "style-src": ["'self'", "'unsafe-inline'", "blob:"],
    "img-src": ["blob:", "data:"],
    "font-src": ["blob:", "data:"],
    // 'self' is the book's own clio-epub:// origin: the reader fetches /publication.
    "connect-src": ["'self'", "ipc:", "http://ipc.localhost"],
    "frame-src": ["blob:", "about:"],
    "child-src": ["blob:", "about:"],
    "worker-src": ["'none'"],
    "object-src": ["'none'"],
    "form-action": ["'none'"],
    "base-uri": ["'none'"],
  });
});

test("the EPUB reader CSP never allows script evaluation, inline script or foreign script", () => {
  const scriptSources = epubPolicy.get("script-src") ?? [];
  for (const forbidden of ["'unsafe-eval'", "'wasm-unsafe-eval'", "'unsafe-inline'", "'unsafe-hashes'", "*", "data:", "blob:"]) {
    expect(scriptSources).not.toContain(forbidden);
  }
  expect(epubPolicy.has("script-src-elem")).toBe(false);
  expect(epubPolicy.has("script-src-attr")).toBe(false);
});

// The shell page is served by Tauri, which would add a nonce voiding 'unsafe-inline';
// the reader page is served by Clio's handler, and its CSP allows no inline script.
test("HTML entry points have no inline script or style", () => {
  for (const page of ["index.html", "epub-reader.html"]) {
    const html = read(page);
    expect(html).not.toMatch(/<style[\s>]/i);
    for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) expect(tag).toMatch(/\ssrc=/);
  }
});

test("PDF.js resource URLs stay unset unless connect-src allows same-origin fetches", () => {
  const sources: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) sources.push(readFileSync(path, "utf8"));
    }
  };
  walk(join(root, "src"));
  const usesResourceUrls = sources.some(source => /\b(cMapUrl|standardFontDataUrl|wasmUrl|iccUrl)\b/.test(source));
  if (usesResourceUrls) expect(mainPolicy.get("connect-src")).toContain("'self'");
  else expect(mainPolicy.get("connect-src")).not.toContain("'self'");
});
