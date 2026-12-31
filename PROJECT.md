# Clio — project overview

Clio is a local-first, keyboard-first desktop reader for PDF and EPUB. The document is the interface: a small reading surface, a 24px status bar and an on-demand command palette (the Clio Index), with no toolbar, sidebar or library chrome.

This page is the stable orientation. What works today and what is next lives in [CURRENT-STATE.md](CURRENT-STATE.md). Planning lives in [docs/ROADMAP.md](docs/ROADMAP.md), interface rules in [docs/DESIGN.md](docs/DESIGN.md), and engineering and security rules in [AGENTS.md](AGENTS.md).

## Goals

- Read PDF and EPUB comfortably and quickly, entirely offline.
- Keyboard-first operation through a single command router, with equivalent explicit controls.
- Remember each document's position, bookmarks and highlights, also after its file is moved, renamed or copied.
- Treat EPUB publications as untrusted content, isolated from the privileged application.
- Stay small: prefer the existing renderers and lifecycle boundaries over new frameworks or rewrites.

## Non-goals

- Cloud services, accounts or sync.
- No library or collection-management UI.
- Elaborate chrome: persistent panels, toolbars or decorative UI.
- Electron. Clio is a Tauri application and will stay one.
- Running publication scripts.
- Cross-platform release qualification before the reader is feature-complete; architecture stays portable, but Linux/WebKitGTK is the only platform exercised today.

## Stack

| Layer | Technology |
|---|---|
| Native shell | Tauri v2 (Rust): the window and its webviews, file acquisition, session-authorized IPC commands, atomic JSON stores |
| Frontend | React 19 and TypeScript, built with Vite |
| PDF | PDF.js (`pdfjs-dist`), rendered in the application window |
| EPUB | [Foliate-js](https://github.com/readest/foliate-js), pinned by commit and patched through Bun (`patches/foliate-js-clio.patch`), rendered in a restricted webview of its own inside the main window, one per awake book |
| Web engine (Linux) | WebKitGTK 4.1 via Tauri/wry |
| Tooling | Bun (install, scripts, tests), Cargo; CI on GitHub Actions with Xvfb |

`epubjs` remains a development dependency only, as an oracle for historical CFI compatibility tests.

## Architecture in brief

`App.tsx` owns document acquisition and the committed document identity. Each reader (`src/reader/PdfReader.tsx`, `src/epub/FoliateReader.tsx`) owns its renderer lifecycle. `src/reader/interactions.ts` is the single keyboard-command router. Reading positions, bookmarks and highlights are persisted by the Rust side under one key per book, which a moved or renamed file keeps ([Book identity](docs/reading-position-storage.md#book-identity)). Details and invariants: [AGENTS.md](AGENTS.md).

## Trust boundaries

- **Application shell:** a Content Security Policy in `src-tauri/tauri.conf.json` (since PR #12).
- **EPUB reader:** a separate webview per session, shown as a tab in the main window, with its own capability set; native commands are authorized only to the live session (`src-tauri/src/epub_session.rs`). Each book is served from its own origin, `clio-epub://<host>/`, only to its own reader webview, with its own CSP (`src-tauri/src/epub_origin.rs`; one shared `clio-epub` origin on Windows). Navigation and new windows out of it are denied.
- **Publication documents:** sanitized before display, served with a `script-src 'none'` CSP (`src/epub/foliateSecurity.ts`) inside Foliate's sandboxed frames. In-book links are routed by the reader; external links are inert.

## Workstreams and worktrees

Clio is developed in three sibling git worktrees of the same repository. Only Core ships.

| Workstream | Branch | Folder | Purpose and status |
|---|---|---|---|
| **Core** | `master` | `clio/` | The reader itself. The only release line; every PR targets `master`. |
| **Workspace** | `feature/document-workspace` | `clio-workspace/` | Document Workspace: the decision record for tabs and detachable document windows, without Electron. Tabs were built in Core and ship from `master`; detachable windows are not built and need their own approval. Context in that branch's `docs/DOCUMENT-WORKSPACE.md`. |
| **Motion** | `experimental/motion` | `clio-motion/` | Idle-screen generative art (motion lab). Version 1 was copied into Core (`src/ambient`) and ships as the idle screen; the branch stays the lab for further experiments. |

How they relate:

- Workspace and Motion both branched from Core at `51efd76` and are not merged back; what ships from them was built in or copied into Core by its own PRs. They are not kept in sync by merging `master` into them.
- Motion runs in parallel with Core. What Core ships from both workstreams is recorded in [CURRENT-STATE.md](CURRENT-STATE.md#roadmap-phases).
- Each worktree is owned by its own working session. Do not edit, build or run processes in another workstream's worktree.
