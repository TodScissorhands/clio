import { expect, test } from "bun:test";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";
import type { Subprocess } from "bun";

// App, the tabs, PdfReader, PDF.js and the idle art are real; the seam opens documents and reads the art's state.
const plugin = {
  name: "live-preview-observation", enforce: "pre" as const,
  transform(source: string, id: string) {
    const replace = (anchor: string, value: string) => {
      if (source.split(anchor).length !== 2) throw new Error(`Live preview seam changed: ${anchor}`);
      source = source.replace(anchor, value);
    };
    if (id.endsWith("/src/App.tsx")) replace("  return (\n    <main", "  window.__previewApp = { open: openReaderSource };\n  return (\n    <main");
    if (id.endsWith("/src/workspace/IdleScreen.tsx")) replace("screen: mountIdleScreen(host, { style, theme })", "screen: window.__previewMount(mountIdleScreen, host, { style, theme })");
    return source;
  },
};

test("arrows show themes and idle art without saving, and the footer takes the colour of the book on screen in WebKitGTK", async () => {
  const python = Bun.which("python3");
  expect(process.env.DISPLAY, "Native WebKitGTK DISPLAY is required").toBeTruthy();
  expect(python).toBeTruthy();
  const probe = Bun.spawnSync([python!, "-c", "import gi; gi.require_version('WebKit2', '4.1'); from gi.repository import WebKit2"]);
  expect(probe.exitCode).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), "clio-live-preview-"));
  let server: ReturnType<typeof Bun.serve> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const built = await build({ configFile: false, root: join(import.meta.dir, ".."), plugins: [plugin, react()], logLevel: "error",
      build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/live-preview-runtime.html") } } });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected single bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      const value = path === "/" ? html : assets.get(path);
      return new Response(assetBody(value), { status: value === undefined ? 404 : 200, headers: { "content-type": path === "/" ? "text/html" : /\.(js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream" } });
    } });
    child = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    console.info("Live preview evidence:", stdout);
    if (exit !== 0) throw new Error(`${stdout}\n${stderr}`);
    expect(JSON.parse(stdout).passed).toBe(true);
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 180_000);
