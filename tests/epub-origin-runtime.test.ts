import { expect, test } from "bun:test";
import type { Subprocess } from "bun";
import react from "@vitejs/plugin-react";
import { build } from "vite";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");

/** READER_CSP from src-tauri/src/epub_origin.rs: the header the real handler sends. */
async function readerCsp() {
  const source = await readFile(join(root, "src-tauri/src/epub_origin.rs"), "utf8");
  const match = source.match(/pub\(crate\) const READER_CSP: &str = "([^"]+)";/);
  if (!match) throw new Error("READER_CSP not found in epub_origin.rs");
  return match[1];
}

// Roadmap item 9B. The real custom protocol and Tauri IPC from it are covered by
// the native check only; this proves WebKitGTK's side of the design.
test("a reader on clio-epub://<host>/ has its own origin, fetches its publication and keeps its storage apart", async () => {
  const python = Bun.which("python3");
  if (process.platform !== "linux" || !process.env.DISPLAY || !python) {
    throw new Error("EPUB origin runtime requires Linux, an X11 DISPLAY (use xvfb-run), and python3");
  }
  const probe = Bun.spawnSync([python, "-c", "import gi; gi.require_version('Gtk', '3.0'); gi.require_version('WebKit2', '4.1'); gi.require_version('Soup', '3.0'); from gi.repository import Gtk, WebKit2, Soup"], { stdout: "pipe", stderr: "pipe" });
  if (probe.exitCode !== 0) throw new Error(`EPUB origin runtime requires PyGObject, GTK 3, WebKit2 4.1 and Soup 3:\n${new TextDecoder().decode(probe.stderr)}`);
  const directory = await mkdtemp(join(tmpdir(), "clio-epub-origin-"));
  let child: Subprocess<"ignore", "pipe", "pipe"> | undefined;
  try {
    const fixture = Bun.spawnSync([python, join(import.meta.dir, "fixtures/create-epub-acquisition-document.py"), directory]);
    if (fixture.exitCode !== 0) throw new Error(new TextDecoder().decode(fixture.stderr));
    const csp = await readerCsp();
    const meta = (await readFile(join(root, "epub-reader.html"), "utf8")).match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)" \/>/)?.[1];
    expect(meta).toBe(csp);
    const built = await build({
      configFile: false, root, plugins: [react()], logLevel: "error",
      build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/epub-origin-runtime.html") } },
    });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected one EPUB origin bundle");
    const dist = join(directory, "dist");
    for (const output of built.output) {
      let content = output.type === "chunk" ? output.code : output.source;
      let name = output.fileName;
      if (name.endsWith(".html")) {
        // The page carries the reader's own CSP meta, exactly as epub-reader.html does.
        name = "epub-reader.html";
        content = String(content).replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${csp}" />`);
      }
      await mkdir(dirname(join(dist, name)), { recursive: true });
      await writeFile(join(dist, name), content);
    }
    const [hostA, hostB] = ["b0123456789abcdef0123456789abcdef", "bfedcba9876543210fedcba9876543210"];
    child = Bun.spawn([python, join(import.meta.dir, "fixtures/run-epub-origin-webkit.py"), dist, join(directory, "acquisition-a.epub"), csp, hostA, hostB], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    console.info("EPUB origin evidence:", stdout);
    if (exitCode !== 0) throw new Error(`WebKit EPUB origin test failed:\n${stdout}\n${stderr}`);
    const result = JSON.parse(stdout);
    expect(result.passed).toBe(true);
    const steps = Object.fromEntries(result.steps.map((step: { done: string }) => [step.done, step]));
    expect(steps.a.origin).toBe(`clio-epub://${hostA}`);
    expect(steps.b.origin).toBe(`clio-epub://${hostB}`);
    expect(steps.a.sectionOrigin).toBe(`clio-epub://${hostA}`);
    expect(steps.shell.origin).toBe("tauri://localhost");
    // Storage must work on the scheme for the separation checks to mean anything.
    for (const step of ["a", "b", "c"]) expect(steps[step].storage).toBeUndefined();
    expect(steps.shell.storage).toBe("ok");
    expect(steps.b.seen).toBeNull();
    expect(steps.shell.probe).toBeNull();
    expect(steps.c.seen).toBe(hostA);
    // The CSP, not the handler, stopped the fetch to the other book's origin.
    const duringA: string[] = result.requests.slice(0, result.requests.indexOf("-- a"));
    expect(duringA).toContain(`${hostA}/publication`);
    expect(duringA.filter(request => request.startsWith(hostB))).toEqual([]);
  } finally {
    child?.kill();
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);
