import { expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";

test("chapters sized to the window keep one height in continuous, and are as authored in pages, in WebKitGTK", async () => {
  const python = Bun.which("python3");
  if (process.platform !== "linux" || !process.env.DISPLAY || !python) {
    throw new Error("EPUB tall sections runtime requires Linux, an X11 DISPLAY (use xvfb-run), and python3");
  }
  const probe = Bun.spawnSync([python, "-c", "import gi; gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.1'); from gi.repository import Gtk, WebKit2"], { stdout: "pipe", stderr: "pipe" });
  if (probe.exitCode !== 0) throw new Error(`EPUB tall sections runtime requires PyGObject, GTK 3 and WebKit2 4.1:\n${new TextDecoder().decode(probe.stderr)}`);
  const directory = await mkdtemp(join(tmpdir(), "clio-epub-tall-sections-"));
  let server: Server<undefined> | undefined;
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python, join(import.meta.dir, "fixtures/create-search-books.py"), directory]);
    if (fixture.exitCode !== 0) throw new Error(new TextDecoder().decode(fixture.stderr));
    const built = await build({
      configFile: false,
      root: join(import.meta.dir, ".."),
      plugins: [react()],
      logLevel: "error",
      build: {
        write: false, outDir: directory, emptyOutDir: false,
        rollupOptions: { input: join(import.meta.dir, "fixtures/epub-tall-sections-runtime.html") },
      },
    });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected one tall sections bundle");
    const assets = new Map<string, string | Uint8Array>();
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    assets.set("/publication", new Uint8Array(await readFile(join(directory, "tall.epub"))));
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/") return new Response(html, { headers: { "content-type": "text/html" } });
      const asset = assets.get(path);
      const type = /\.(?:js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream";
      return asset === undefined ? new Response(null, { status: 404 }) : new Response(assetBody(asset), { headers: { "content-type": type } });
    } });
    child = Bun.spawn([python, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`, "60"], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
    ]);
    if (exitCode !== 0) throw new Error(`WebKit EPUB tall sections regression failed:\n${stdout}\n${stderr}`);
    const result = JSON.parse(stdout);
    expect(result.passed).toBe(true);
    expect(result.cases).toEqual(["paged", "continuous", "saved-place", "percent", "no-gap", "resize-and-layout"]);
  } finally {
    child?.kill();
    server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
