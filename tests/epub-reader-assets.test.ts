import { expect, test } from "bun:test";
import { build, type Rollup } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Item 9B/9C. The clio-epub:// handler serves a built file to a reader only as
// `/assets/<name>`, and only when <name> passes `asset_name` in
// src-tauri/src/epub_origin.rs. Any other name is a 404 and the reader fails to
// load, so every file the built reader page loads must pass this mirror of it.
// Keep the two in step; `asset_names_follow_the_one_rule` there uses the same samples.
const ASSET_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

const root = join(import.meta.dir, "..");

test("the rule mirrors epub_origin.rs::asset_name", () => {
  for (const name of ["epubReader-C6H7qwYQ.js", "_plugin-x.js", "a.b-c_d.css", "tts-LgGAA_mQ.js", "a".repeat(128)]) {
    expect(ASSET_NAME.test(name), name).toBe(true);
  }
  for (const name of [".x", "..", "a/b.js", "a%2fb.js", "a\\b.js", "", "a".repeat(129), "-x.js", "a b.js", "a+b.js", "é.js"]) {
    expect(ASSET_NAME.test(name), name).toBe(false);
  }
});

test("every file the built reader page loads has a name the reader origin serves", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "clio-epub-reader-assets-"));
  try {
    // The repository's own Vite config, as `bun run build` uses it, in memory.
    const built = await build({
      configFile: join(root, "vite.config.ts"), root, logLevel: "error",
      build: { write: false, outDir, emptyOutDir: false },
    });
    if (Array.isArray(built) || !("output" in built)) throw Error("Expected one bundle");
    const files = new Map<string, Rollup.OutputChunk | Rollup.OutputAsset>(built.output.map(file => [file.fileName, file]));
    const page = files.get("epub-reader.html");
    if (page?.type !== "asset") throw Error("The build emits epub-reader.html");
    const text = (file: Rollup.OutputChunk | Rollup.OutputAsset) =>
      file.type === "chunk" ? file.code : typeof file.source === "string" ? file.source : "";
    // Files named in a page, stylesheet or chunk as `/assets/<name>` (or `assets/<name>`).
    const named = (source: string) => [...source.matchAll(/assets\/([^"'`()\s?#]+)/g)]
      .map(match => `assets/${match[1]}`).filter(name => files.has(name));

    const loaded = new Set<string>();
    const pending = named(text(page));
    expect(pending.length).toBeGreaterThan(0);
    while (pending.length) {
      const name = pending.pop()!;
      if (loaded.has(name)) continue;
      loaded.add(name);
      const file = files.get(name)!;
      pending.push(...named(text(file)));
      if (file.type === "chunk") {
        pending.push(...file.imports, ...file.dynamicImports);
        const meta = (file as Rollup.OutputChunk & { viteMetadata?: { importedCss: Set<string>; importedAssets: Set<string> } }).viteMetadata;
        if (meta) pending.push(...meta.importedCss, ...meta.importedAssets);
      }
    }

    expect([...loaded].some(name => /^assets\/epubReader-[^/]+\.js$/.test(name))).toBe(true);
    for (const name of loaded) {
      expect(name.startsWith("assets/"), name).toBe(true);
      const file = name.slice("assets/".length);
      expect(ASSET_NAME.test(file), `${file} would get a 404 from the reader origin`).toBe(true);
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
