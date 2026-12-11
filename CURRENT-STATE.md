# Current state

**As of 2026-12-09**, `master` after PR #15. Update this file in every PR that changes what works, what is known broken or where a phase stands.

Stable orientation: [PROJECT.md](PROJECT.md). Planning detail: [docs/ROADMAP.md](docs/ROADMAP.md).

## Works today

- PDF reading with PDF.js: page layout, fit, zoom, spreads, appearance/recoloring, text search.
- EPUB reading with Foliate: paged and continuous layouts, themes and typography preferences, whole-book search, table of contents, whole-book progress in the status bar.
- The Clio Index command palette and the single keyboard router ([reader controls](docs/reader-controls.md)).
- Reading positions per canonical path; PDF and EPUB bookmarks.
- Persistent highlights: explicit creation with `:highlight`, repainted on reopen (`7e779d4`).
- In-book EPUB links (TOC, footnotes, cross-references, SVG links) navigate inside the reader (PR #14, #15).
- Content-focused EPUB keys reach the router after clicking publication text, with a native X11 regression test (PR #13).
- Main-window Content Security Policy (PR #12); publication sanitizer, CSP and isolated EPUB sessions.
- CI: TypeScript, build, the complete WebKitGTK suite under Xvfb, and Rust tests on every PR.
- Motion v1 idle screen: the generative art from `experimental/motion` (`src/ambient/idle`, copied as its `INTEGRATION.md` lists) shows in the shell window while no book is open there, at startup and after the last tab closes; an EPUB in its own window leaves it showing. It wakes on pointer, key and wheel input (passive listeners that never consume keys), and, only after a new document commits, keeps covering the reader until its first page has painted, then crossfades out over it (250 ms, instant under reduced motion; at the latest 3 s after the commit) and unmounts. Settling after 3 minutes, reduced motion (still only) and missing WebGL (still) are the module's own. Every style, contours included, draws over a screen-sized canvas from the start (the larger of screen and window, × device pixel ratio), anchored top-left and clipped by the window, so growing the window reveals art already drawn; while it is mounted, the window, webview, html, body and layer take the theme's darkest stop (`backgroundColor` in `tauri.conf.json`, updated on theme change), and otherwise the window and webview take the reader's viewport colour (following night mode, the shown tab and PDF recoloring), so the frame before WebKit paints new area is never white. `src/ambient/idle/layers.ts`, `frame.ts` and their test now differ from `experimental/motion` for this. The `idle` section of `settings.json` (`enabled`, default on; `style`, default `contours`; `theme`, default `steel`) is validated per field in Rust and TypeScript. WebKitGTK test: `tests/idle-screen-runtime.test.ts`.

## Known gaps

- **09C not fully accepted.** EPUB keyboard delivery has native X11 and headless-sway evidence only; niri, physical keyboards, IME and dev mode are untested.
- **[Issue #5](https://github.com/TodScissorhands/clio/issues/5) stays open.** Link clicks are fixed and tested on X11; native Wayland/niri, keyboard activation of links, middle-click and close/replacement during navigation are untested.
- External links in publications are inert by design; opening them is a separate, undecided feature.
- An EPUB viewport-sizing oscillation seen once at 1000×700 is unresolved ([record](docs/ROADMAP.md#foliate-migration-history-condensed)).
- No notes, highlight management or highlight colours; no link-navigation history (Back after a link).
- No OCR: image-only PDF pages are not searchable.
- Physical input, screen-reader and cross-platform acceptance have not been done.
- Idle screen: no picker yet (style, theme and on/off are set through the settings path only); an EPUB shown in the shell window (browser path only) has no first-paint signal, so the art crossfades at its commit; the 3 s cap, the instant reduced-motion hand-off and the reduced-motion and no-WebGL stills are not covered by a Clio test; the window-colour calls are tested through a seam, the real Tauri call only by hand (the module's own measurements are on `experimental/motion`); not yet run in the real app on a desktop.
- Global settings are in the Rust settings store in the app; outside the app (browser, test runner) they stay in `localStorage`. Two open EPUB windows do not update each other live when a preference changes.

## Roadmap phases

**Phase 1: usable daily**

| # | Item | Status |
|---|---|---|
| 1 | Commands Index race and Foliate patch fix | Done, [PR #11](https://github.com/TodScissorhands/clio/pull/11) |
| 2 | Main-window CSP | Done, [PR #12](https://github.com/TodScissorhands/clio/pull/12) |
| 3 | EPUB keyboard routing | Not reproducible on X11/sway; regression test in [PR #13](https://github.com/TodScissorhands/clio/pull/13) |
| 4 | In-book links | Done, [PR #14](https://github.com/TodScissorhands/clio/pull/14) and [PR #15](https://github.com/TodScissorhands/clio/pull/15) |
| 5 | Doc cleanup and shared context files | This PR |

**Phase 2: foundations**

| # | Item | Status |
|---|---|---|
| 6 | Reader sessions as explicit state machines with cancellation | Done: session module ([PR #18](https://github.com/TodScissorhands/clio/pull/18)); EPUB reader ([PR #20](https://github.com/TodScissorhands/clio/pull/20)); PDF reader ([PR #21](https://github.com/TodScissorhands/clio/pull/21)); App acquisition: closing the current document no longer cancels a pending open, and a replaced EPUB drains its position saves (5 s limit) before retirement ([PR #22](https://github.com/TodScissorhands/clio/pull/22)). EPUB highlights and bookmarks wait for the session commit signal instead of polling ([PR #23](https://github.com/TodScissorhands/clio/pull/23)); PdfReader's local generation counter and pending-open slot are replaced by session identity, and PDF search runs only on its session's document (PR F). The commit signal uses the reader's existing lifecycle channel: the Phase A plan's `emit_to` event would have needed `core:event:allow-listen` in the EPUB reader capability, which it does not have. A window-manager close of an EPUB window still does not drain |
| 7 | Layered tests: pure logic, headless WebKit, a few real-app smoke tests | Not started |
| 8 | Serializable reader state | Done (8D deferred). A versioned, JSON-only `ReaderSnapshot` hands a reader over (detach, replacement); it is not a second store: the durable position stays in Rust and preferences stay global (item 10). Plan: 8A snapshot type, strict parser and size limit ([PR #27](https://github.com/TodScissorhands/clio/pull/27)); 8B PDF: PdfReader emits a snapshot after the final save on close or replacement and restores position, zoom, spread, continuous scrolling and search from a snapshot on the open request ([PR #28](https://github.com/TodScissorhands/clio/pull/28)); 8C EPUB: the reader hands its snapshot to Rust with `close_epub_session` after a completed drain, the shell collects it from `retire_epub_session` and hands one over through `create_epub_session`, and the reader restores CFI, flow and search from `load_epub_session_position` ([PR #29](https://github.com/TodScissorhands/clio/pull/29); no new command, permission or capability; the shell does not keep snapshots yet). A snapshot is handed over only after a close fully succeeds, and none when the position cannot be measured. Decisions: 8D (Index state, highlight draft, bookmark selection) is deferred until Workspace decides on live transfer; the recently-closed list belongs to Workspace, not item 8 |
| 9 | Per-book origin and per-webview permissions | In progress. Tauri grants a capability when the window OR the webview label matches, so a child webview hosted in `main` would inherit the shell's authority; permissions must follow webview labels before Workspace hosts readers as child webviews. Plan, in order: 9A capabilities match on `webviews` only and Rust authorizes every command by the calling webview's label through one helper (`src-tauri/src/caller.rs`; no behavior change, each window holds one webview of the same label) ([PR #30](https://github.com/TodScissorhands/clio/pull/30)); then item 10 moves EPUB preferences out of the shared `localStorage`; 9B a `clio-epub://` scheme with a per-book host serves the reader page and its publication only to the owning reader webview, giving each book its own origin and storage; 9C commands take the `Webview` extractor so child webviews can call them, with tests that an `epub-*` webview hosted in `main` gets only the reader capability. Publication frames keep sharing their reader's origin (Foliate needs it); sanitization and the publication CSP stay the in-book defense |
| 10 | Move global settings out of `localStorage` and fix the app identifier, in one migration | Done when this PR merges. In order: 10A a Rust-owned, versioned `settings.json` in the app data folder (sections `epub` and `pdfRecolor`, validated per field like the TypeScript loaders; a newer-version file is never rewritten, a malformed one is quarantined before the next save) with shell-only `load_settings` and `save_settings` ([PR #31](https://github.com/TodScissorhands/clio/pull/31)); 10B the shell imports the old PDF recolor key once per origin (`migrate_local_settings`, shell-only; each key is recorded per origin, a section already stored is never replaced and the old keys stay as the rollback path), loads the store before the PDF reader mounts, and saves PDF recolor settings through Rust one save at a time, keeping a failed save for the session ([PR #33](https://github.com/TodScissorhands/clio/pull/33)); 10C the shell also imports the EPUB key; a session reader (its own window) gets the stored EPUB preferences with `load_epub_session_position`, prepares the publication with them, never touches `localStorage`, and saves changes one at a time through `save_epub_session_preferences`, the one settings command in the reader capability, which writes only its own session's `epub` section ([PR #34](https://github.com/TodScissorhands/clio/pull/34)), so 9B can give each book its own origin; 10D the identifier is `io.github.todscissorhands.clio` and `productName` `Clio` (this PR). The shell window is declared `"create": false` and built in `setup` only after `data_migration.rs` has copied `settings.json`, `reading-positions.json`, `bookmarks.json`, `highlights.json` and, on Linux, WebKit's `localstorage/` (so old keys stay importable) from `com.tod.tauri-app`'s folder. Each copy lands by atomic rename, never overwrites a file already in the new folder, and `migration.json` is written last; a failed copy is logged, leaves no marker and retries what is missing next launch. The old folder is only read, so an older build still opens it, without data made after the move. Not yet run in the real app on a desktop; no in-app notice when a copy fails |

**Parallel workstreams**

- **Motion lab** (`experimental/motion`) runs in parallel with both phases.
- **Workspace** (`feature/document-workspace` holds the decision record). W0 is approach C, PDF tabs in the shell window, with EPUBs in their own windows. W0-1 added the pure tab rules (`src/workspace/tabs.ts`) and the [Document tabs](docs/DESIGN.md#document-tabs-workspace-w0) design section ([PR #36](https://github.com/TodScissorhands/clio/pull/36)). W0-2 (this PR) wires them into the app with keys only, no visible tab interface: Ctrl+O replaces the active tab, Ctrl+T opens a new one, Ctrl+W closes to the tab on the right, or the left for the last tab (the last tab leaves the empty reader), Ctrl/Alt+1–9 pick by tab order (the order opened), Ctrl+Tab and Ctrl+Shift+Tab go to the next and previous tab with wrapping, Ctrl+Shift+T reopens at the saved place. Three tabs stay live; a background tab keeps only its visible page's canvas and cleans its document cache; older tabs save, unmount and wake from their snapshot by reading the file again. A tab with a highlight draft or a running search never sleeps. The PDF canvas limit is 16 MP. Native X11 delivery of the tab keys is tested under Xvfb; other platforms, compositors and physical keyboards are not. An EPUB shown inside the window (browser and test path only) still replaces the PDF tabs. Next: W0-3 margin dots, title whisper and the Index Tabs list; W0-4 the Ctrl+Tab name switcher; a picture of a sleeping tab's last view while it reopens is a separate, optional speed change. There is no tab bar.

## Where to look next

- Planning and milestone history: [docs/ROADMAP.md](docs/ROADMAP.md)
- Interface rules: [docs/DESIGN.md](docs/DESIGN.md)
- Engineering, security and verification rules: [AGENTS.md](AGENTS.md); AI session rules: [CLAUDE.md](CLAUDE.md)
- EPUB input evidence and limits: [docs/epub-keyboard-focus.md](docs/epub-keyboard-focus.md)
- Highlights: [docs/highlight-rendering.md](docs/highlight-rendering.md)
- Local test prerequisites: [docs/foliate-integration-acceptance.md](docs/foliate-integration-acceptance.md#local-verification-prerequisites)
