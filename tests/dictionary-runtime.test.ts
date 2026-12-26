import { expect, test } from "bun:test";
import type { Server, Subprocess } from "bun";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetBody } from "./fixtures/bun-io";

// The fixture opens its PDF through App's own opening; nothing else is changed.
const plugin = {
  name: "dictionary-app", enforce: "pre" as const,
  transform(source: string, id: string) {
    if (!id.endsWith("/src/App.tsx")) return source;
    const anchor = "  return (\n    <main";
    if (source.split(anchor).length !== 2) throw new Error("App's seam changed");
    return source.replace(anchor, `  window.__dictionaryApp = { open: openReaderSource };\n${anchor}`);
  },
};
const shared = ["keys", "messages", "stale", "closing", "command", "palette"];

for (const [format, cases] of [["pdf", [...shared, "top-left", "speed"]], ["epub", [...shared, "notes", "top-left", "speed"]]] as const) {
  test(`looking up a word in ${format === "pdf" ? "a PDF" : "an EPUB"}: d, the panel, the command and the palette, in WebKitGTK`, async () => {
    const python = Bun.which("python3");
    if (process.platform !== "linux" || !process.env.DISPLAY || !python) {
      throw new Error("The dictionary runtime requires Linux, an X11 DISPLAY (use xvfb-run), and python3");
    }
    const probe = Bun.spawnSync([python, "-c", "import gi; gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.1'); from gi.repository import Gtk, WebKit2"], { stdout: "pipe", stderr: "pipe" });
    if (probe.exitCode !== 0) throw new Error(`The dictionary runtime requires PyGObject, GTK 3 and WebKit2 4.1:\n${new TextDecoder().decode(probe.stderr)}`);
    const directory = await mkdtemp(join(tmpdir(), "clio-dictionary-"));
    let server: Server<undefined> | undefined;
    let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
    try {
      const fixture = Bun.spawnSync([python, join(import.meta.dir, `fixtures/${format === "pdf" ? "create-navigation-pdfs" : "create-footnotes-book"}.py`), directory]);
      if (fixture.exitCode !== 0) throw new Error(new TextDecoder().decode(fixture.stderr));
      const built = await build({
        configFile: false, root: join(import.meta.dir, ".."), plugins: [plugin, react()], logLevel: "error",
        build: { write: false, outDir: directory, emptyOutDir: false, rollupOptions: { input: join(import.meta.dir, "fixtures/dictionary-runtime.html") } },
      });
      if (Array.isArray(built) || !("output" in built)) throw new Error("Expected one dictionary bundle");
      const assets = new Map<string, string | Uint8Array>();
      let html = "";
      for (const output of built.output) {
        const content = output.type === "chunk" ? output.code : output.source;
        assets.set("/" + output.fileName, content);
        if (output.fileName.endsWith(".html")) html = String(content);
      }
      if (format === "pdf") assets.set("/navigation.pdf", new Uint8Array(await readFile(join(directory, "navigation.pdf"))));
      else assets.set("/publication", new Uint8Array(await readFile(join(directory, "footnotes.epub"))));
      server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path === "/") return new Response(html, { headers: { "content-type": "text/html" } });
        const asset = assets.get(path);
        const type = /\.(?:js|mjs)$/.test(path) ? "application/javascript" : path.endsWith(".css") ? "text/css" : "application/octet-stream";
        return asset === undefined ? new Response(null, { status: 404 }) : new Response(assetBody(asset), { headers: { "content-type": type } });
      } });
      child = Bun.spawn([python, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/?${format}`, "100"], {
        env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      if (exitCode !== 0) throw new Error(`WebKit dictionary regression failed:\n${stdout}\n${stderr}`);
      const result = JSON.parse(stdout);
      expect(result.passed).toBe(true);
      expect(result.cases).toEqual([...cases]);
      console.info(`Key to panel in ${format}, ms:`, JSON.stringify(result.times));
    } finally {
      child?.kill();
      server?.stop(true);
      await rm(directory, { recursive: true, force: true });
    }
  }, 130_000);
}
