import { expect, test } from "bun:test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";
import type { Subprocess } from "bun";

// What a PDF shares with an EPUB (docs/reader-controls.md): a search that starts
// where reading is, and a book that reopens the way it was left. Disposable
// observation only: App, the tabs, PdfReader and PDF.js are real. Outside Tauri
// the fixture keeps the saved views and serves the bytes a sleeping tab wakes from.
const plugin = {
  name: "pdf-one-reader-observation", enforce: "pre" as const,
  transform(source: string, id: string) {
    const replace = (anchor: string, value: string) => {
      if (source.split(anchor).length !== 2) throw new Error(`One reader seam changed: ${anchor}`);
      source = source.replace(anchor, value);
    };
    if (id.endsWith("/src/App.tsx")) {
      replace("  return (\n    <main", "  window.__oneApp = { open: openReaderSource };\n  return (\n    <main");
      replace(`    readPdf: async path => new Uint8Array(await invoke<ArrayBuffer>("read_pdf_file", { path })),`,
        "    readPdf: path => window.__oneRead(path),");
    }
    if (id.endsWith("/src/pdf/search.ts")) {
      replace("const page = await pdf.getPage(pageNumber);", "await window.__oneGate?.(pageNumber);\n      const page = await pdf.getPage(pageNumber);");
    }
    if (id.endsWith("/src/platform/readingPosition.ts")) {
      replace("export async function loadReadingPosition(path: string): Promise<ReadingPosition | null> {",
        "export async function loadReadingPosition(path: string): Promise<ReadingPosition | null> {\n  return null;");
      replace("export async function saveReadingPosition(path: string, position: ReadingPosition): Promise<void> {",
        "export async function saveReadingPosition(path: string, position: ReadingPosition): Promise<void> {\n  return;");
    }
    if (id.endsWith("/src/platform/readingView.ts")) {
      replace("export async function loadReadingView(path: string): Promise<unknown> {", "export async function loadReadingView(path: string): Promise<unknown> {\n  return window.__oneViews.get(path) ?? null;");
      replace("export async function saveReadingView(path: string, view: ReaderSnapshotView): Promise<void> {",
        "export async function saveReadingView(path: string, view: ReaderSnapshotView): Promise<void> {\n  window.__oneViews.set(path, view); window.__oneSaves += 1; return;");
    }
    return source;
  },
};

test("PDF search from the middle, the saved view and Home in WebKitGTK", async () => {
  const python = Bun.which("python3");
  expect(process.env.DISPLAY, "Native WebKitGTK DISPLAY is required").toBeTruthy();
  expect(python).toBeTruthy();
  const probe = Bun.spawnSync([python!, "-c", "import gi; gi.require_version('WebKit2', '4.1'); from gi.repository import WebKit2"]);
  expect(probe.exitCode).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), "clio-pdf-one-reader-"));
  let server: ReturnType<typeof Bun.serve> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-navigation-pdfs.py"), directory]);
    expect(fixture.exitCode).toBe(0);
    expect(Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-search-books.py"), directory]).exitCode).toBe(0);
    const built = await build({ configFile: false, root: join(import.meta.dir, ".."), plugins: [plugin, react()], logLevel: "error",
      build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/pdf-one-reader-runtime.html") } } });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected single bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    for (const name of ["navigation.pdf", "plain.pdf", "words.pdf", "mixed.pdf"]) assets.set("/" + name, new Uint8Array(await readFile(join(directory, name))));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      const value = path === "/" ? html : assets.get(path);
      return new Response(assetBody(value), { status: value === undefined ? 404 : 200, headers: { "content-type": path === "/" ? "text/html" : /\.(js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream" } });
    } });
    child = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    console.info("PDF one reader evidence:", stdout);
    if (exit !== 0) throw new Error(`${stdout}\n${stderr}`);
    expect(JSON.parse(stdout).passed).toBe(true);
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 180_000);
