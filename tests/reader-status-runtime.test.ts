import { expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";

const python = Bun.which("python3");
const probe = process.platform === "linux" && process.env.DISPLAY && python
  ? Bun.spawnSync([python, "-c", "import gi; gi.require_version('WebKit2', '4.1'); from gi.repository import WebKit2"], { stdout: "ignore", stderr: "ignore" })
  : null;

// Only this disposable bundle exposes observation/acquisition seams. Engines,
// PDF worker, App, CFI session and publication sandbox remain the real ones.
function observationPlugin() {
  const replace = (source: string, anchor: string, replacement: string) => {
    if (source.split(anchor).length !== 2) throw new Error(`Status observation anchor changed: ${anchor}`);
    return source.replace(anchor, replacement);
  };
  return {
    name: "reader-status-observation",
    enforce: "pre" as const,
    transform(source: string, id: string) {
      if (id.endsWith("/src/epub/FoliateReader.tsx")) {
        source = replace(source, "        setLocation(statusLabel(current.cfi));", "        setLocation(statusLabel(current.cfi));\n        window.__readerStatusChapter?.(statusLabel(current.cfi));");
        const anchor = "      viewRef.current = view;";
        return replace(source, anchor, `${anchor}\n      window.__readerStatusView?.(view);`);
      }
      if (id.endsWith("/src/epub/foliateSession.ts")) {
        source = replace(source,
          "export async function prepareFoliateSession(file: File, signal?: AbortSignal, preferences?: EpubPreferences, { start = true }: { start?: boolean } = {}): Promise<FoliateSession> {",
          'export async function prepareFoliateSession(file: File, signal?: AbortSignal, preferences?: EpubPreferences, { start = true }: { start?: boolean } = {}): Promise<FoliateSession> {\n  window.__readerStatusEngine?.("epub");');
        return replace(source,
          "    return { book, view, root: staging, surface, chrome, isLegacyCfiCompatible, dispose };",
          '    await window.__readerStatusGate?.("epub", book);\n    return { book, view, root: staging, surface, chrome, isLegacyCfiCompatible, dispose };');
      }
      if (id.endsWith("/src/pdf/engine.ts")) {
        return replace(source, "const pdf = await task.promise;", 'const pdf = await task.promise;\n  await window.__readerStatusGate?.("pdf", task);');
      }
      if (id.endsWith("/src/App.tsx")) {
        source = replace(source,
          'import { useNightMode } from "./settings/useNightMode";',
          'import { useNightMode } from "./settings/useNightMode";\nimport { persistAppearance } from "./settings/globalSettings";');
        return replace(source, "  return (\n    <main", '  window.__readerStatusApp?.({ open: openReaderSource, appearance: (dark: boolean) => persistAppearance(dark ? "dark" : "light") });\n  return (\n    <main');
      }
      if (id.endsWith("/src/platform/readingPosition.ts")) {
        source = replace(source,
          "export async function loadEpubReadingPosition(path: string): Promise<EpubReadingPosition | null> {",
          "export async function loadEpubReadingPosition(path: string): Promise<EpubReadingPosition | null> {\n  if (window.__readerStatusPositions) return window.__readerStatusPositions.get(path) ?? null;");
        return replace(source,
          "export async function saveEpubReadingPosition(path: string, position: EpubReadingPosition): Promise<void> {",
          "export async function saveEpubReadingPosition(path: string, position: EpubReadingPosition): Promise<void> {\n  if (window.__readerStatusPositions) { window.__readerStatusPositions.set(path, position); return; }");
      }
    },
  };
}

// "complete" replaces EPUBs with PDFs and covers reading itself; "epub-only"
// covers only what changes when no PDF is ever opened.
test.skipIf(!probe || probe.exitCode !== 0).each(["complete", "epub-only"] as const)("real App %s EPUB status, shared document identity and acquisition ownership in WebKitGTK", async mode => {
  const directory = await mkdtemp(join(tmpdir(), "clio-reader-status-"));
  let server: Server<undefined> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-reader-status-documents.py"), directory]);
    if (fixture.exitCode !== 0) throw new Error(new TextDecoder().decode(fixture.stderr));
    const built = await build({
      configFile: false, root: join(import.meta.dir, ".."),
      plugins: [observationPlugin(), react()], logLevel: "error",
      build: {
        write: false, outDir: directory, emptyOutDir: false,
        rollupOptions: { input: join(import.meta.dir, "fixtures/reader-status-runtime.html") },
      },
    });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected one status runtime bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    for (const name of ["status.pdf", "status.epub", "destinations.epub", "reversal.epub", "no-toc.epub", "invalid.pdf", "invalid.epub"]) {
      assets.set("/__fixtures/" + name, new Uint8Array(await readFile(join(directory, name))));
    }
    server = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/") return new Response(html, { headers: { "content-type": "text/html" } });
        const asset = assets.get(path);
        const type = /\.(?:js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream";
        return asset === undefined ? new Response(null, { status: 404 }) : new Response(assetBody(asset), { headers: { "content-type": type } });
      },
    });
    child = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/` + (mode === "epub-only" ? "?epubOnly=1" : ""), "220"], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (exitCode !== 0) {
      const evidence = await mkdtemp(join(tmpdir(), "clio-reader-status-failure-"));
      await writeFile(join(evidence, "result.json"), stdout);
      await writeFile(join(evidence, "stderr.log"), stderr);
      throw new Error(`WebKit reader status regression failed; complete evidence: ${evidence}\n${stdout}\n${stderr}`);
    }
    const result = JSON.parse(stdout);
    expect(result.passed).toBe(true);
    expect(result.cases.map((entry: { width: number; height: number; dark: boolean }) => [entry.width, entry.height, entry.dark])).toEqual(mode === "epub-only" ? [] : [
      [420, 600, false], [1000, 700, false], [1440, 800, false],
      [420, 600, true], [1000, 700, true], [1440, 800, true],
    ]);
    expect(result.coverage).toEqual(mode === "epub-only" ? [
      "cfi-close-reopen", "failed-epub-replacement", "epub-supersession-and-close-continues", "browser-array-buffer-ordering", "literal-filename",
    ] : [
      "paged-and-page-turns", "nested-fragments-aliases-and-parent-gap", "continuous-scroll-and-layout-switch",
      "six-geometries-and-appearances", "resize-freshness", "empty-toc-and-section-fallback",
      "cfi-close-reopen", "failed-replacements-both-formats", "pdf-status-navigation-and-close",
      "prepared-pdf-supersession-and-close-continues", "epub-supersession-and-close-continues", "browser-array-buffer-ordering", "literal-filename",
    ]);
    console.info("WebKit reader status results:", JSON.stringify(result));
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 240_000);
