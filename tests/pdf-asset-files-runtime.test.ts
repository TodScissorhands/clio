import { afterAll, beforeAll, expect, test } from "bun:test";
import { build } from "vite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pdfjsFiles } from "../scripts/pdfjs-files";
import tauriConfig from "../src-tauri/tauri.conf.json";
import { assetBody } from "./fixtures/bun-io";

type Look = { center: number[]; corner: number[]; text: string };
const samples = ["jpx.pdf", "jbig2.pdf", "ccitt.pdf", "cjk.pdf", "symbol.pdf"];
const assets = new Map<string, string | Uint8Array>();
const requests: { path: string; status: number }[] = [];
let result: { passed: boolean; error?: string; violations: string[]; pages: Record<string, Look> };

// Each sample needs files that PDF.js fetches or imports from /pdfjs/. The page
// opens them through the app's own loading task, under the app's own policy.
beforeAll(async () => {
  const python = Bun.which("python3");
  expect(process.env.DISPLAY, "Native WebKitGTK DISPLAY is required").toBeTruthy();
  expect(python).toBeTruthy();
  const directory = await mkdtemp(join(tmpdir(), "clio-pdf-asset-files-"));
  let server: ReturnType<typeof Bun.serve> | undefined;
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const created = Bun.spawnSync([python!, join(import.meta.dir, "fixtures/create-pdf-asset-documents.py"), directory]);
    expect(created.exitCode).toBe(0);
    const encoded: Record<string, string> = {};
    for (const name of samples) encoded[name] = (await readFile(join(directory, name))).toString("base64");
    const built = await build({ configFile: false, root: join(import.meta.dir, ".."), plugins: [pdfjsFiles()], logLevel: "error",
      define: { __PDF_SAMPLES__: JSON.stringify(encoded) },
      build: { write: false, rollupOptions: { input: join(import.meta.dir, "fixtures/pdf-asset-files-runtime.html") } } });
    if (Array.isArray(built) || !("output" in built)) throw new Error("Expected single bundle");
    let html = "";
    for (const output of built.output) {
      const content = output.type === "chunk" ? output.code : output.source;
      assets.set("/" + output.fileName, content);
      if (output.fileName.endsWith(".html")) html = String(content);
    }
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      const path = new URL(request.url).pathname;
      const value = path === "/" ? html : assets.get(path);
      const status = value === undefined ? 404 : 200;
      requests.push({ path, status });
      // Tauri sends the policy with HTML only, so PDF.js's worker runs without one.
      const headers: Record<string, string> = path === "/"
        ? { "content-type": "text/html", "content-security-policy": tauriConfig.app.security.csp }
        : { "content-type": /\.m?js$/.test(path) ? "text/javascript" : "application/octet-stream" };
      return new Response(assetBody(value), { status, headers });
    } });
    const run = Bun.spawn([python!, join(import.meta.dir, "fixtures/run-palette-webkit.py"), `http://127.0.0.1:${server.port}/`], {
      env: { ...process.env, GDK_BACKEND: "x11", GDK_SCALE: "1", GDK_DPI_SCALE: "1" }, stdout: "pipe", stderr: "pipe",
    });
    child = run;
    const [stdout, stderr, exit] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    if (exit !== 0) throw new Error(`${stdout}\n${stderr}`);
    result = JSON.parse(stdout);
    console.info("PDF data file evidence:", stdout, JSON.stringify(requests.filter(({ path }) => path.startsWith("/pdfjs/"))));
  } finally {
    child?.kill(); server?.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
}, 180_000);

afterAll(() => { assets.clear(); });

// JPEG 2000 is lossy, so its colours are only near the drawn ones.
function near(actual: number[], expected: number[]) {
  const furthest = Math.max(...expected.map((value, index) => Math.abs(value - actual[index])));
  expect(furthest, `${actual} is not near ${expected}`).toBeLessThanOrEqual(12);
}

test("a JPEG 2000 picture is drawn", () => {
  near(result.pages["jpx.pdf"].center, [238, 68, 34]);
  near(result.pages["jpx.pdf"].corner, [34, 170, 119]);
});

for (const name of ["jbig2.pdf", "ccitt.pdf"]) {
  test(`a scan is drawn: ${name}`, () => {
    expect(result.pages[name].center).toEqual([0, 0, 0]);
    expect(result.pages[name].corner).toEqual([255, 255, 255]);
  });
}

// Text only: the glyphs come from the system, which may have no Japanese font.
test("Japanese text in a predefined CMap can be read", () => {
  expect(result.pages["cjk.pdf"].text).toBe("日本語の本");
});

test("Symbol and ZapfDingbats come from PDF.js's own fonts", () => {
  expect(requests.some(({ path }) => path.startsWith("/pdfjs/standard_fonts/"))).toBe(true);
});

test("every PDF.js data file asked for exists and the policy blocks none", () => {
  expect(requests.filter(({ path, status }) => path.startsWith("/pdfjs/") && status !== 200)).toEqual([]);
  expect(result.violations).toEqual([]);
});

// Fails when a PDF.js update renames something Clio copies.
test("the build holds the CMaps, fonts, decoders, fallbacks and licences", () => {
  for (const file of [
    "cmaps/90ms-RKSJ-H.bcmap", "cmaps/LICENSE",
    "standard_fonts/FoxitSymbol.pfb", "standard_fonts/LICENSE_FOXIT", "standard_fonts/LICENSE_LIBERATION",
    "wasm/jbig2.wasm", "wasm/jbig2_nowasm_fallback.js", "wasm/openjpeg.wasm", "wasm/openjpeg_nowasm_fallback.js",
    "wasm/LICENSE_JBIG2", "wasm/LICENSE_PDFJS_JBIG2", "wasm/LICENSE_OPENJPEG", "wasm/LICENSE_PDFJS_OPENJPEG",
  ]) expect([...assets.keys()]).toContain(`/pdfjs/${file}`);
});
