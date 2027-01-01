import { expect, test } from "bun:test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";
import type { Subprocess } from "bun";

// Observation seam only: exposes the App's real acquisition entry point.
const plugin = {
  name: "epub-retirement-observation", enforce: "pre" as const,
  transform(source: string, id: string) {
    if (!id.endsWith("/src/App.tsx")) return;
    const anchor = "  return (\n    <main";
    if (source.split(anchor).length !== 2) throw new Error("Retirement seam changed");
    return source.replace(anchor, "  window.__retirementApp = { open: openReaderSource };\n" + anchor);
  },
};

test("native App and EPUB reader keep pending opens and drain retired readers in WebKitGTK", async () => {
  const python = Bun.which("python3");
  expect(process.env.DISPLAY, "Native WebKitGTK DISPLAY is required").toBeTruthy();
  expect(python).toBeTruthy();
  const probe = Bun.spawnSync([python!, "-c", "import gi; gi.require_version('WebKit2', '4.1'); from gi.repository import WebKit2"]);
  expect(probe.exitCode).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), "clio-epub-retirement-"));
  let server: ReturnType<typeof Bun.serve> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-reader-status-documents.py"), directory]);
    expect(fixture.exitCode).toBe(0);
    const built = await build({ configFile: false, root: join(import.meta.dir, ".."), plugins: [plugin, react()], logLevel: "error",
      build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/epub-retirement-runtime.html") } } });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected single bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    // Readers fetch their publication from their own origin (item 9B).
    assets.set("/publication", new Uint8Array(await readFile(join(directory, "status.epub"))));
    // PDF tabs under an EPUB shown inside the main window.
    assets.set("/status.pdf", new Uint8Array(await readFile(join(directory, "status.pdf"))));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      const value = path === "/" ? html : assets.get(path);
      return new Response(assetBody(value), { status: value === undefined ? 404 : 200, headers: { "content-type": path === "/" ? "text/html" : /\.(js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream" } });
    } });
    child = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`, "110"], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    console.info("EPUB retirement evidence:", stdout);
    if (exit !== 0) throw new Error(`${stdout}\n${stderr}`);
    expect(JSON.parse(stdout).passed).toBe(true);
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 150_000);
