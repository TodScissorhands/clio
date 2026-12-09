import { expect, test } from "bun:test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";
import type { Subprocess } from "bun";

// Disposable observation only: the App, PDF.js and reader lifecycle are real.
const plugin = {
  name: "pdf-zoom-release-observation", enforce: "pre" as const,
  transform(source: string, id: string) {
    const replace = (anchor: string, value: string) => {
      if (source.split(anchor).length !== 2) throw new Error(`Position seam changed: ${anchor}`);
      source = source.replace(anchor, value);
    };
    if (id.endsWith("/src/App.tsx")) {
      replace("  return (\n    <main", "  window.__positionApp = { open: openReaderSource };\n  return (\n    <main");
      replace("  const handlePdfDocumentChange = useCallback((name: string | null) => {",
        "  const handlePdfDocumentChange = useCallback((name: string | null) => {\n    window.__positionCommits += 1;");
    }
    if (id.endsWith("/src/reader/PdfReader.tsx")) {
      replace('  const handleZoomChange = useCallback((direction: number, pointer?: ZoomPoint) => {',
        '  const handleZoomChange = useCallback((direction: number, pointer?: ZoomPoint) => {\n    window.__zoomTrace.push({kind:"command",time:performance.now(),direction});');
      replace('  const zoomChangeRef = useRef(handleZoomChange);',
        '  useLayoutEffect(() => { window.__zoomState = zoomState; window.__zoomTrace.push({kind:"commit",time:performance.now(),factor:zoomState.mode === "manual" ? zoomState.factor : 1}); }, [zoomState]);\n  useLayoutEffect(() => { window.__zoomTrace.push({kind:"pdf-document",time:performance.now(),pages:document?.numPages}); }, [document]);\n  const zoomChangeRef = useRef(handleZoomChange);');
    }
    if (id.endsWith("/src/platform/readingPosition.ts")) {
      replace("export async function loadReadingPosition(path: string): Promise<ReadingPosition | null> {",
        "export async function loadReadingPosition(path: string): Promise<ReadingPosition | null> {\n  return window.__positionLoad(path);");
      replace("export async function saveReadingPosition(path: string, position: ReadingPosition): Promise<void> {",
        "export async function saveReadingPosition(path: string, position: ReadingPosition): Promise<void> {\n  return window.__positionSave(path, position);");
    }
    return source;
  },
};

test("native PDF keyboard zoom stops committing steps at key release", async () => {
  const python = Bun.which("python3");
  expect(process.env.DISPLAY, "Native WebKitGTK DISPLAY is required").toBeTruthy();
  expect(python).toBeTruthy();
  const probe = Bun.spawnSync([python!, "-c", "import gi; gi.require_version('WebKit2', '4.1'); from gi.repository import WebKit2"]);
  expect(probe.exitCode).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), "clio-pdf-position-"));
  let server: ReturnType<typeof Bun.serve> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-reader-status-documents.py"), directory]);
    expect(fixture.exitCode).toBe(0);
    const progressive = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-progressive-pdfs.py"), directory]);
    expect(progressive.exitCode).toBe(0);
    const built = await build({ configFile: false, root: join(import.meta.dir, ".."), plugins: [plugin, react()], logLevel: "error",
      build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/pdf-zoom-release-runtime.html") } } });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected single bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    for (const name of ["status.pdf", "status.epub"]) assets.set("/" + name, new Uint8Array(await readFile(join(directory, name))));
    assets.set('/progressive-1000.pdf', new Uint8Array(await readFile(join(directory,'progressive-1000.pdf'))));
    if (process.env.CLIO_PDF_ZOOM_DOCUMENT) assets.set('/status.pdf', new Uint8Array(await readFile(process.env.CLIO_PDF_ZOOM_DOCUMENT)));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      const value = path === "/" ? html : assets.get(path);
      return new Response(assetBody(value), { status: value === undefined ? 404 : 200, headers: { "content-type": path === "/" ? "text/html" : /\.(js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream" } });
    } });
    child = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-pdf-zoom-webkit.py"), `http://127.0.0.1:${server.port}/?user=${process.env.CLIO_PDF_ZOOM_DOCUMENT ? "1" : "0"}`], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    await writeFile(join(tmpdir(), "clio-pdf-zoom-release-evidence.json"), stdout);
    const evidence = JSON.parse(stdout);
    console.info("PDF zoom release:", evidence.passed, "scenarios:", evidence.evidence?.length ?? 0, "evidence: /tmp/clio-pdf-zoom-release-evidence.json");
    if (exit !== 0) throw new Error(`${stdout}\n${stderr}`);
    expect(JSON.parse(stdout).passed).toBe(true);
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
