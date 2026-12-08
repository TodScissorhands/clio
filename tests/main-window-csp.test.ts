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

// CSP Level 3 fallback chains for fetch directives.
const fallbacks: Record<string, string[]> = {
  script: ["script-src", "default-src"],
  style: ["style-src", "default-src"],
  img: ["img-src", "default-src"],
  font: ["font-src", "default-src"],
  connect: ["connect-src", "default-src"],
  media: ["media-src", "default-src"],
  object: ["object-src", "default-src"],
  frame: ["frame-src", "child-src", "default-src"],
  worker: ["worker-src", "child-src", "script-src", "default-src"],
  "base-uri": ["base-uri"],
  "form-action": ["form-action"],
};

function effective(policy: Policy, type: string): string[] | null {
  for (const directive of fallbacks[type]) {
    const sources = policy.get(directive);
    if (sources) return sources.filter(source => source !== "'none'");
  }
  return null; // unrestricted
}

test("the main window CSP is the reviewed policy", () => {
  expect(Object.fromEntries(mainPolicy)).toEqual({
    "default-src": ["'self'"],
    "script-src": ["'self'"],
    "style-src": ["'self'", "'unsafe-inline'", "blob:"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'", "data:", "blob:"],
    "connect-src": ["ipc:", "http://ipc.localhost"],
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

test("the main CSP allows every resource the EPUB window's own CSP allows", () => {
  // Tauri's csp is served for epub-reader.html too, and publication blob: frames inherit it.
  // Both policies are enforced, so the main policy must not be narrower than the EPUB one.
  expect(epubPolicy.size).toBeGreaterThan(0);
  expect(epubPolicy.has("connect-src")).toBe(true);
  for (const type of Object.keys(fallbacks)) {
    const epub = effective(epubPolicy, type);
    const main = effective(mainPolicy, type);
    if (main === null) continue;
    expect({ type, missing: (epub ?? ["*"]).filter(source => !main.includes(source)) }).toEqual({ type, missing: [] });
  }
});

test("HTML entry points have no inline script or style, so Tauri adds no nonce that would void 'unsafe-inline'", () => {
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
