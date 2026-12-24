/**
 * Writes the licence notices that go into Clio's packages (docs/packaging.md):
 *
 *   bun scripts/third-party-notices.ts     → src-tauri/target/notices/
 *
 * The lists come from Cargo and from Vite's own output, never from a list kept
 * by hand. Anything whose licence text cannot be found is an error, so that a new
 * dependency gets noticed. The same commit and tools give the same bytes.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { build } from "vite";

const root = join(import.meta.dir, "..");
const out = join(root, "src-tauri/target/notices");
const read = (path: string) => readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
const fail = (message: string): never => { throw new Error(message); };
const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function run(...command: string[]) {
  const result = Bun.spawnSync(command, { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (!result.success) fail(`${command.join(" ")} failed:\n${result.stderr}`);
  return result.stdout.toString();
}

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

/** A file that only names a licence (LICENSE.spdx) is not enough: one must hold its terms. */
const TERMS = /Permission is hereby granted|Permission to use, copy|TERMS AND CONDITIONS FOR USE|Redistribution and use|Mozilla Public License|unencumbered|provided 'as-is'|UNICODE LICENSE|CC0 1\.0 Universal/i;
const hasTerms = (texts: Text[]) => texts.some(({ text }) => TERMS.test(text.replace(/\s+/g, " ")));

interface Text { label: string; text: string }
interface Entry { name: string; version?: string; licence: string; link: string; note?: string; texts: Text[] }

/** The entries first, then every licence text once, by number. */
function document(intro: string, entries: Entry[]) {
  const numbers = new Map<string, number>();
  const bodies: string[] = [];
  const list = entries.map(entry => {
    const refs = entry.texts.map(({ label, text }) => {
      const key = text.replace(/\s+/g, " ").trim();
      if (!numbers.has(key)) {
        numbers.set(key, numbers.size + 1);
        bodies.push(text.replace(/[ \t]+$/gm, "").replace(/^\n+|\n+$/g, ""));
      }
      return `  [${numbers.get(key)}] ${label}`;
    });
    return [
      `${entry.name}${entry.version ? ` ${entry.version}` : ""}`,
      `  Licence: ${entry.licence}`, `  Source: ${entry.link}`, ...(entry.note ? [`  ${entry.note}`] : []), ...refs,
    ].join("\n");
  });
  const rule = "=".repeat(78);
  return `${intro}\n\nThe numbers in brackets are the licence texts, printed once each after this list.\n\n${list.join("\n\n")}\n\n`
    + bodies.map((body, i) => `${rule}\n[${i + 1}]\n${rule}\n\n${body}\n`).join("\n");
}

const LICENCE_FILE = /^(un)?licen[sc]e|^copying|^notice|^copyright/i;
/** The licence files of a package's folder, and those of code it carries in src/. */
function licenceFiles(folder: string): Text[] {
  const inside = existsSync(join(folder, "src")) ? (readdirSync(join(folder, "src"), { recursive: true }) as string[]).map(name => `src/${name}`) : [];
  return [...readdirSync(folder), ...inside]
    .filter(name => LICENCE_FILE.test(basename(name)) && !name.endsWith(".rs") && !name.endsWith(".html"))
    .sort(byName)
    .filter(name => Bun.file(join(folder, name)).size > 0)
    .map(name => ({ label: name, text: read(join(folder, name)) }));
}

// ---- Rust ----

interface Crate { id: string; name: string; version: string; license: string | null; repository: string | null; authors: string[]; manifest_path: string }

function rustCrates(): Crate[] {
  const metadata = JSON.parse(run("cargo", "metadata", "--locked", "--format-version", "1",
    "--filter-platform", "x86_64-unknown-linux-gnu", "--manifest-path", "src-tauri/Cargo.toml"));
  const packages = new Map<string, Crate>(metadata.packages.map((item: Crate) => [item.id, item]));
  const nodes = new Map<string, any>(metadata.resolve.nodes.map((node: any) => [node.id, node]));
  const seen = new Set<string>([metadata.resolve.root]);
  // A set visits what is added to it while it is walked.
  for (const id of seen) for (const dep of nodes.get(id).deps) {
    if (dep.dep_kinds.some((kind: any) => kind.kind === null)) seen.add(dep.pkg);
  }
  seen.delete(metadata.resolve.root);
  return [...seen].map(id => packages.get(id)!).sort((a, b) => byName(a.name, b.name) || byName(a.version, b.version));
}

/** Crates published without a licence file, and where the text of their licence comes from. */
const WITHOUT_FILE: Record<string, { licence: string; from: string }> = {
  "alloc-stdlib": { licence: "BSD-3-Clause", from: "alloc-no-stdlib" }, // the same repository
  dlopen2: { licence: "MIT", from: "MIT" },
  dlopen2_derive: { licence: "MIT", from: "MIT" },
  "libappindicator-sys": { licence: "Apache-2.0 OR MIT", from: "MIT" },
  selectors: { licence: "MPL-2.0", from: "cssparser" },
};

function rustEntries(crates: Crate[]): Entry[] {
  const problems: string[] = [];
  const entries = crates.map(crate => {
    const licence = crate.license ?? "";
    let texts = licenceFiles(dirname(crate.manifest_path));
    let note: string | undefined;
    if (!texts.length) {
      const known = WITHOUT_FILE[crate.name];
      if (known?.licence === licence) {
        const from = crates.find(other => other.name === known.from);
        note = `The crate has no licence file; this is the standard text. Authors: ${crate.authors.map(author => author.replace(/\s*<.*>/, "")).join(", ") || "see the source"}.`;
        texts = known.from === "MIT" ? [{ label: "MIT", text: MIT }]
          : from ? licenceFiles(dirname(from.manifest_path)).map(({ label, text }) => ({ label: `${label} of ${from.name}`, text })) : [];
      }
    }
    if (!licence || !hasTerms(texts)) problems.push(`${crate.name} ${crate.version} (${licence || "no licence named"})`);
    return { name: crate.name, version: crate.version, licence, link: crate.repository ?? `https://crates.io/crates/${crate.name}`, note, texts };
  });
  if (problems.length) fail(`No licence text found for these crates:\n  ${problems.join("\n  ")}`);
  return entries;
}

// ---- Web ----

/** Everything Vite puts in the build: npm packages by folder, and PDF.js's data files. */
async function webBuild() {
  const modules = new Set<string>();
  const dataFiles = new Set<string>();
  await build({
    root, logLevel: "error", build: { write: false },
    plugins: [{
      name: "clio-notices",
      generateBundle(_options, bundle) {
        for (const item of Object.values(bundle)) {
          if (item.type === "chunk") Object.keys(item.modules).forEach(id => modules.add(id));
          else if (item.fileName.startsWith("pdfjs/")) dataFiles.add(item.fileName.slice("pdfjs/".length));
          else item.originalFileNames.forEach(name => modules.add(join(root, name)));
        }
      },
    }],
  });
  const packages = new Map<string, Set<string>>();
  for (const raw of modules) {
    const id = raw.replace(/\0/g, "").split("?")[0];
    const inNpm = id.split("/node_modules/").pop()!;
    let name: string;
    if (inNpm !== id) name = inNpm.split("/").slice(0, inNpm.startsWith("@") ? 2 : 1).join("/");
    else if (/^(vite|rolldown)\//.test(id)) name = id.split("/")[0]; // their small runtime helpers
    else if (id.startsWith(`${root}/src/`) || /^[\w-]+\.html$/.test(id.slice(root.length + 1))) continue;
    else fail(`The build contains a file of unknown origin: ${raw}`);
    if (!packages.has(name!)) packages.set(name!, new Set());
    packages.get(name!)!.add(inNpm.slice(name!.length + 1));
  }
  return { packages, dataFiles: [...dataFiles].sort(byName) };
}

const foliateNotice = join(root, "public/licenses/foliate-js.txt");
const pdfjs = join(root, "node_modules/pdfjs-dist");

function npmEntry(name: string, files: Set<string>): Entry {
  const folder = join(root, "node_modules", name);
  const info = JSON.parse(read(join(folder, "package.json")));
  const repository = typeof info.repository === "string" ? info.repository : info.repository?.url;
  let texts = licenceFiles(folder);
  if (name === "foliate-js") {
    const notice = read(foliateNotice);
    for (const file of files) {
      if (file.startsWith("vendor/") && !notice.includes(basename(file))) fail(`${foliateNotice} does not name foliate-js/${file}`);
    }
    texts = [{ label: "foliate-js and what it bundles", text: notice }];
  } else if (name === "vite") {
    // The rest of Vite's file is about its own dependencies, which are not in Clio.
    texts = texts.map(({ label, text }) => ({ label, text: text.split("# Licenses of bundled dependencies")[0] }));
  } else if (name === "rolldown") {
    texts = texts.filter(({ label }) => label === "LICENSE");
  } else if (name.startsWith("@tauri-apps/") && !hasTerms(texts)) {
    // The plugins only ship LICENSE.spdx, which names the licences.
    texts.push(...licenceFiles(join(root, "node_modules/@tauri-apps/api")).filter(({ label }) => !label.endsWith(".spdx")));
  }
  for (const file of files) if (file.startsWith("external/")) {
    const header = read(join(folder, file)).match(/^\/\*[\s\S]*?\*\//)?.[0];
    if (!header || !/copyright/i.test(header)) fail(`${name}/${file} has no licence notice at its top`);
    texts.push({ label: file, text: header! });
  }
  // foliate-js still names the project it was forked from.
  const link = name === "foliate-js" ? "https://github.com/readest/foliate-js" : repository?.replace(/^git\+/, "").replace(/\.git$/, "");
  if (!info.license || !hasTerms(texts)) fail(`No licence text found for the npm package ${name}`);
  return { name, version: info.version, licence: info.license, link: link ?? `https://www.npmjs.com/package/${name}`, texts };
}

/** Third-party code compiled into PDF.js's worker. Brotli's notice is not in the npm package. */
function pdfjsWorkerEntries(): Entry[] {
  const found = new Set([...read(join(pdfjs, "build/pdf.worker.mjs")).matchAll(/^;\/\/ \.\/external\/([^/]+)\//gm)].map(match => match[1]));
  const wasm = (...names: string[]) => names.map(name => ({ label: name, text: read(join(pdfjs, "wasm", name)) }));
  const known: Record<string, Entry> = {
    brotli: { name: "Brotli decoder (in PDF.js)", licence: "MIT", link: "https://github.com/google/brotli",
      texts: [{ label: "MIT", text: `Copyright (c) 2009, 2010, 2013-2016 by the Brotli Authors.\n\n${MIT}` }] },
    jbig2: { name: "PDFium's JBIG2 decoder (in PDF.js)", licence: "BSD-3-Clause; Apache-2.0", link: "https://pdfium.googlesource.com/pdfium/",
      texts: wasm("LICENSE_JBIG2", "LICENSE_PDFJS_JBIG2") },
    openjpeg: { name: "OpenJPEG (in PDF.js)", licence: "BSD-2-Clause", link: "https://github.com/uclouvain/openjpeg",
      texts: wasm("LICENSE_OPENJPEG", "LICENSE_PDFJS_OPENJPEG") },
    qcms: { name: "qcms bindings (in PDF.js)", licence: "MIT", link: "https://github.com/mozilla/pdf.js.qcms",
      texts: wasm("LICENSE_QCMS", "LICENSE_PDFJS_QCMS") },
  };
  if (!found.size) fail("PDF.js's worker no longer marks its third-party code; look at what it contains");
  return [...found].sort(byName).map(name => known[name] ?? fail(`PDF.js's worker contains ${name}, which has no notice here`));
}

/** Code adapted inside src/ambient/idle/; the notices are comments there. */
function adaptedEntries(): Entry[] {
  const comment = (file: string, from: string, to: string) => {
    const text = read(join(root, "src/ambient/idle", file));
    const start = text.indexOf(from), end = text.indexOf(to, start);
    if (start < 0 || end < 0) fail(`The licence comment in src/ambient/idle/${file} has moved`);
    return text.slice(start, end).replace(/^ \* ?/gm, "").trim();
  };
  const hash = "Copyright (c) 2014 David Hoskins";
  if (!read(join(root, "src/ambient/idle/windGl.ts")).includes(hash)) fail("The Hash without Sine notice has moved");
  return [
    { name: "webgl-wind (adapted in the idle screen)", licence: "ISC", link: "https://github.com/mapbox/webgl-wind",
      texts: [{ label: "ISC", text: comment("windGl.ts", "ISC License", " * Changes for Clio") }] },
    { name: "webgl-noise (adapted in the idle screen)", licence: "MIT", link: "https://github.com/ashima/webgl-noise",
      texts: [{ label: "notice", text: comment("contourField.ts", "2D simplex noise:", " */") }, { label: "MIT", text: MIT }] },
    { name: "Hash without Sine (adapted in the idle screen)", licence: "MIT", link: "https://www.shadertoy.com/view/4djSRW",
      texts: [{ label: "MIT", text: `${hash}\n\n${MIT}` }] },
  ];
}

// ---- Output ----

const crates = rustCrates();
const rust = rustEntries(crates);
const { packages, dataFiles } = await webBuild();
const web = [
  ...[...packages].sort(([a], [b]) => byName(a, b)).map(([name, files]) => npmEntry(name, files)),
  ...pdfjsWorkerEntries(), ...adaptedEntries(),
];

const dictionary = read(join(root, "public/licenses/open-english-wordnet.txt"));
for (const needed of ["Open English WordNet", "https://creativecommons.org/licenses/by/4.0/", "WordNet 3.1 Copyright 2011 by Princeton University"]) {
  if (!dictionary.includes(needed)) fail(`public/licenses/open-english-wordnet.txt lacks "${needed}"`);
}

const files: Record<string, string> = {
  "LICENSE.txt": read(join(root, "LICENSE")),
  "THIRD-PARTY-RUST.txt": document(`The Rust crates compiled into Clio (${rust.length}).\nThe Rust standard library's own notices are in RUST-STANDARD-LIBRARY.html.`, rust),
  "THIRD-PARTY-WEB.txt": document("The web code in Clio's interface. Its other data files have notices of their own\nin this folder: pdfjs-*.txt (fonts, CMaps, decoders) and open-english-wordnet.txt.", web),
  "RUST-STANDARD-LIBRARY.html": read(join(run("rustc", "--print", "sysroot").trim(), "share/doc/rust/COPYRIGHT-library.html")),
  "foliate-js.txt": read(foliateNotice),
  "open-english-wordnet.txt": dictionary,
};

for (const folder of new Set(dataFiles.map(file => dirname(file)))) {
  const licences = dataFiles.filter(file => dirname(file) === folder && basename(file).startsWith("LICENSE"));
  if (!licences.length) fail(`PDF.js's ${folder} files are in the build without a licence file`);
  for (const file of licences) {
    files[`pdfjs-${folder}-${basename(file)}.txt`] = read(join(pdfjs, file));
  }
}

const commit = run("git", "rev-parse", "HEAD").trim();
const changed = run("git", "status", "--porcelain", "--untracked-files=no").trim() !== "";
const mpl = crates.filter(crate => /MPL/.test(crate.license!) && !/ OR |\//.test(crate.license!));
files["SOURCE.txt"] = `Clio is free software under the GNU Affero General Public License, version 3 only.
Its complete source code:

  https://github.com/TodScissorhands/clio
  commit ${commit}${changed ? "\n  WITH LOCAL CHANGES that are not in that commit: do not pass this build on" : ""}

These crates are under the Mozilla Public License 2.0 and are used unmodified.
Their source code, by version:

${mpl.map(({ name, version }) => `  ${name} ${version}: https://crates.io/crates/${name}/${version}`).join("\n")}

The Liberation Sans 1.07.4 fonts that come with PDF.js are under the GNU General
Public License, version 2, with exceptions for documents. Their source:

  https://github.com/liberationfonts/liberation-1.7-fonts
`;

// Nothing is written until everything was found.
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [name, text] of Object.entries(files)) writeFileSync(join(out, name), text.endsWith("\n") ? text : `${text}\n`);
console.log(`${rust.length} crates (${mpl.length} MPL-2.0), ${packages.size} npm packages, ${Object.keys(files).length} files in src-tauri/target/notices/`);
