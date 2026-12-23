import { expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";

const python = Bun.which("python3");
const probe = process.platform === "linux" && process.env.DISPLAY && python
  ? Bun.spawnSync([python, "-c", "import gi; gi.require_version('WebKit2', '4.1'); from gi.repository import WebKit2"], { stdout: "ignore", stderr: "ignore" })
  : null;

// Regression for roadmap 09C: after a real click on publication text, real key presses
// must still reach the shared router (Index, page and chapter navigation) in paged and
// continuous layouts. X11/XTEST input only; native Wayland and physical input are not covered.
test.skipIf(!probe || probe.exitCode !== 0)("native click on EPUB text, then keys reach the reader router", async () => {
  if (!Bun.which("xdotool")) throw new Error("xdotool is required for native EPUB content-keyboard input");
  const directory = await mkdtemp(join(tmpdir(), "clio-epub-content-keyboard-"));
  let server: Server<undefined> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-epub-lifecycle-document.py"), directory]);
    if (fixture.exitCode !== 0) throw new Error(new TextDecoder().decode(fixture.stderr));
    const built = await build({
      configFile: false,
      root: join(import.meta.dir, ".."),
      plugins: [react()],
      logLevel: "error",
      build: {
        write: false, outDir: directory, emptyOutDir: false,
        rollupOptions: { input: join(import.meta.dir, "fixtures/epub-content-keyboard-native-runtime.html") },
      },
    });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected one EPUB content-keyboard bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    assets.set("/__fixtures/lifecycle.epub", new Uint8Array(await readFile(join(directory, "lifecycle.epub"))));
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
    child = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`, "110"], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`WebKit EPUB content-keyboard regression failed:\n${stdout}\n${stderr}`);
    const result = JSON.parse(stdout);
    expect(result.passed).toBe(true);
    expect(result.cases).toEqual([
      "paged: click text, ':' opens the Index",
      "paged: click text, PageDown moves the reader",
      "paged: click text, j moves the reader",
      "paged: click text, ] and [ change chapter and ':' still works",
      "paged: click text, n is a search-match key and does nothing without a search",
      "continuous: click text, ':' opens the Index",
      "continuous: click text, PageDown moves the reader",
      "continuous: click text, j moves the reader",
      "continuous: three quick PageDowns move three screens",
      "continuous: click text, ] and [ change chapter and ':' still works",
      "continuous: click text, n is a search-match key and does nothing without a search",
    ]);
    console.info("WebKit EPUB content-keyboard results:", JSON.stringify(result));
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 140_000);
