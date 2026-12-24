import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const root = join(dirname(fileURLToPath(import.meta.url)), "../node_modules/pdfjs-dist");
// CMaps, fonts and picture decoders PDF.js loads by URL, taken from the installed
// version. openjpeg.wasm needs relaxed SIMD, which WebKitGTK 2.52 refuses: there
// the _nowasm_fallback.js file is what decodes JPEG 2000.
const wanted: Record<string, RegExp> = {
  cmaps: /./,
  standard_fonts: /./,
  wasm: /^((jbig2|openjpeg)(\.wasm|_nowasm_fallback\.js)|LICENSE_(PDFJS_)?(JBIG2|OPENJPEG))$/,
};
const files = () => Object.entries(wanted).flatMap(([folder, want]) =>
  (readdirSync(join(root, folder)) as string[]).filter(name => want.test(name)).map(name => `${folder}/${name}`));

/** Serves them under /pdfjs/, not /assets/, which a book's own page can read. */
export function pdfjsFiles(): Plugin {
  return {
    name: "clio-pdfjs-files",
    generateBundle() {
      for (const file of files()) this.emitFile({ type: "asset", fileName: `pdfjs/${file}`, source: readFileSync(join(root, file)) });
    },
    configureServer(server) {
      const known = new Set(files());
      server.middlewares.use("/pdfjs", (request, response, next) => {
        const file = (request.url ?? "").replace(/^\//, "").split("?")[0];
        if (!known.has(file)) return next();
        // PDF.js imports the fallback decoders as modules, which need a script type.
        if (file.endsWith(".js")) response.setHeader("Content-Type", "text/javascript");
        response.end(readFileSync(join(root, file)));
      });
    },
  };
}
