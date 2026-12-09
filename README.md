# Clio

Clio is a keyboard-first desktop reader for PDF and EPUB, built with Tauri, React, PDF.js and Foliate.

Clio is under active development. PDF and EPUB reading, search, themes, EPUB reading preferences, reading-position persistence, PDF and EPUB bookmarks and persistent highlights are implemented. Native input and accessibility acceptance are still in progress. See the [roadmap](docs/ROADMAP.md) for planned work and current priorities.

## Features

- PDF rendering with PDF.js and EPUB rendering with Foliate.
- Search across PDF text and EPUB publications. Image-only PDF pages without extractable text are not searchable.
- The floating **Clio Index** opens with `:` or the reader's Commands control. It has a compact contextual command list, command-line aliases, catalog filtering and focused choosers. Drag its header to reposition it; it returns to top-center when reopened.
- PDF page layout, fit and appearance controls; EPUB paged/continuous layout, document themes and typography preferences.
- Per-document reading positions, and PDF and EPUB bookmarks saved independently per canonical document path.
- Persistent highlights: select text and run `:highlight` from the Clio Index; highlights are anchored per document and repainted when it reopens.
- In-book EPUB links (table of contents, footnotes, cross-references) navigate inside the reader. External links are inert by design.
- Native EPUB documents run in a separate session-restricted WebView. Publication scripting is disabled and native operations are authorized to the live reader session.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl/Cmd+O` | Open a document (`o` also opens in EPUB) |
| `Ctrl/Cmd+W` | Close the current document |
| `Ctrl/Cmd+F` or `/` | Search the document |
| `:` | Open the Clio Index |
| `m` | Add a bookmark at the current reading position |
| `n` / `Shift+N` | Next/previous search match in PDF; next/previous chapter in EPUB |
| `Ctrl+PageDown` / `Ctrl+PageUp` | Next/previous PDF page group |
| `j` / `k` | Move or scroll in the reader; in the Index, move through commands |

See [reader controls](docs/reader-controls.md) for Index modes, focus transitions, all reader shortcuts, PDF wheel/zoom behavior and EPUB bookmark management. Shortcuts apply when the reader receives input and no editor owns it.

## Getting started

Install Bun (CI uses 1.3.14), a stable Rust toolchain with Cargo, and the system development libraries needed by Tauri 2. On Linux, native development and WebKitGTK checks require GTK, WebKitGTK 4.1, Python GObject/WebKitGTK introspection bindings, and a graphical display. This repository's native integration checks target Linux; cross-platform behavior is not yet qualified. Ubuntu 24.04 CI installs these build and test prerequisites:

```sh
sudo apt-get install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
  libgtk-3-dev librsvg2-dev libssl-dev pkg-config patchelf \
  python3-gi python3-gi-cairo gir1.2-webkit2-4.1 xvfb xauth
```

```sh
git clone https://github.com/TodScissorhands/clio.git
cd clio
bun install --frozen-lockfile
```

Run the complete desktop application, including the native Tauri window and readers:

```sh
bun run tauri dev
```

Tauri starts Vite on port 1420 through its configured development hook; do not start a second Vite process first. Use `Ctrl+O` or the Commands control to open a local PDF or EPUB. `bun run dev` starts only the browser frontend, without native file/session commands or durable canonical-path positions.

## Architecture

Tauri owns native windows, file acquisition and restricted EPUB session capabilities. React coordinates reader state and command routing. PDF.js renders PDFs in the application shell; Foliate renders EPUB in a separate native window with a restricted WebView. The readers retain their own renderer lifecycles. Reading positions use canonical paths and tagged EPUB CFIs; bookmarks use a separate versioned store. Moving or renaming a document gives it a new persistence identity. EPUB publication documents are sanitized with a script-blocking CSP and sandboxed separately from the privileged shell. The application shell has its own Content Security Policy in `src-tauri/tauri.conf.json`. Foliate is pinned and patched through Bun; epub.js is development-only for historical CFI compatibility tests.

## Known limitations

- Image-only PDF content has no searchable text; OCR is not implemented.
- EPUB content-focused keyboard delivery reaches the reader in native X11 and headless-sway tests; native Wayland on other compositors (including niri), physical input and IME remain unverified. See the [EPUB input notes](docs/epub-keyboard-focus.md).
- External links in EPUB publications do not open; in-book links do.
- Physical-keyboard, IME and screen-reader acceptance is not complete, and the project has not completed cross-platform release validation.
- Notes, highlight management and highlight colours are not implemented.

## Development and verification

Useful checks:

```sh
bunx tsc --noEmit
bun run build
GDK_SCALE=1 GDK_DPI_SCALE=1 xvfb-run -a bash scripts/test-webkit-required.sh
cargo test --manifest-path src-tauri/Cargo.toml
git diff --check
```

The full Bun suite includes native WebKitGTK integration and requires its Python bindings and an X11 display. Run it through `scripts/test-webkit-required.sh`, which makes missing native prerequisites fail instead of letting runtime checks skip, under `xvfb-run -a` so it never uses your desktop display; CI runs the same command. Some Foliate CFI compatibility tests additionally need historical EPUB fixtures; see [Foliate integration acceptance](docs/foliate-integration-acceptance.md).

## Documentation

Start with [PROJECT.md](PROJECT.md) (what Clio is, stack, workstreams) and [CURRENT-STATE.md](CURRENT-STATE.md) (what works today, known gaps, roadmap phases).

Current reference:

- [Reader controls and Clio Index](docs/reader-controls.md)
- [Interface specification](docs/DESIGN.md)
- [Roadmap](docs/ROADMAP.md)
- [Reading-position and bookmark storage](docs/reading-position-storage.md)
- [Highlight anchoring](docs/highlight-anchoring.md), [native anchor acceptance](docs/highlight-native-acceptance.md) and [highlight rendering](docs/highlight-rendering.md)
- [Foliate integration acceptance and evidence](docs/foliate-integration-acceptance.md)
- [PDF reading-position lifecycle](docs/pdf-reading-position-lifecycle.md), [pristine-canvas lifecycle](docs/pdf-pristine-lifecycle.md), [progressive opening](docs/pdf-progressive-opening.md) and [cooperative recoloring](docs/pdf-cooperative-recoloring.md)
- [EPUB keyboard and focus notes](docs/epub-keyboard-focus.md)
- [EPUB wheel-input notes](docs/epub-wheel-input.md)

Historical records (superseded, kept for provenance):

- [Foliate CI correction](docs/foliate-ci-correction.md)
- [EPUB reading status (epub.js era)](docs/epub-reading-status.md)
- [EPUB trusted-surface prototype (epub.js era)](docs/epub-trusted-surface-prototype.md)

For required native checks and historical EPUB fixture provisioning, see [local verification prerequisites](docs/foliate-integration-acceptance.md#local-verification-prerequisites). Dependency attribution is retained in [Foliate notices](public/licenses/foliate-js.txt).
