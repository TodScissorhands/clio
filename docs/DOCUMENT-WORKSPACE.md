# Document Workspace — context and decision record

Status: **Proposed. Investigation only. No workspace behavior is implemented and no architecture is selected.**

Workstream: `feature/document-workspace`, worktree `/home/tod/Projects/clio-workspace`.
Scope: a browser-like document workspace — tabs, multiple open readers and detachable document windows — **without Electron**.

[AGENTS.md](../AGENTS.md) owns engineering and security invariants. [DESIGN.md](DESIGN.md) owns interface rules. [ROADMAP.md](ROADMAP.md) lists this work under "Later — Sessions and polish"; this document records evidence and options and does not change those priorities.

## Approvals and boundaries

- Approving this document does **not** approve W0 or any implementation. Documentation approval and implementation approval are separate, explicit decisions.
- Do not merge Core (`master`) or other branches into this branch merely to synchronize documentation. Core baseline verification is a separate workstream.
- Work only in this branch and worktree. Do not modify other worktrees.
- Do not assume this branch matches Core; check `git log master..HEAD` and `HEAD..master` before relying on shared code.
- No claims about Wayland, macOS, Windows or other platforms without native evidence.

## Starting a session in this workstream

1. Read [AGENTS.md](../AGENTS.md), this document, [DESIGN.md](DESIGN.md) and [ROADMAP.md](ROADMAP.md).
2. Inspect `git status`, the current branch and its relation to `master`.
3. Treat the evidence classes below strictly; do not promote a claim without the required evidence.
4. Confirm which approval is in force before writing code, running GUI processes or creating probes.

## Evidence classes

| Class | Meaning |
| --- | --- |
| **Verified source** | Read directly from this branch or from vendored crate sources at the locked versions. Not executed. |
| **Historical (unverified)** | Reported by earlier investigations. Not reproduced in this branch; no logs or artifacts are available here. |
| **Native evidence** | Observed in a running Tauri/WebKitGTK build with the environment recorded. *None exists yet for this workstream.* |

## 1. Verified source findings

Audited at `51efd76` on 2026-12-08. At that time Core `master` was three commits ahead (`7e779d4`, persistent highlight rendering) and had not been merged here.

### Versions

Tauri 2.12.5, tauri-runtime-wry 2.12.3, Wry 0.57.1, Tao 0.37.2, gtk-rs 0.18 (GTK 3), webkit2gtk-rs 2.0.2, React 19, PDF.js 6.4.299, Foliate pinned at `22a49ac` with a Bun patch. Tauri's `unstable` feature is **not** enabled (`src-tauri/Cargo.toml`: `features = []`), so `Window::add_child` and `Webview::reparent` are unavailable.

### Window and trust model

- `main` is the privileged shell. `App.tsx` presents exactly one document; PDFs render inside `main` with PDF.js.
- Each EPUB is a separate native `WebviewWindow` labelled `epub-{id}` (`src-tauri/src/epub_session.rs`, `create_epub_session`). It is prepared unfocused, revealed and focused only on commit, loads `epub-reader.html?epubSession={id}` under a restrictive meta CSP, permits navigation only for the one-time bootstrap plus `blob:`, `about:blank` and `about:srcdoc`, and denies new windows.
- Capabilities are bound by **window label**: `default` → `["main"]`, `epub-reader` → `["epub-*"]` (`src-tauri/capabilities/`).
- Shell and publication windows share the effective origin `tauri://localhost`. Isolation comes from separate windows, separate capability sets and the publication CSP, not an opaque origin (ROADMAP FOL-3A).

### Single-document assumptions

- `OPEN_GENERATION` is a process-global counter. `begin_epub_acquisition` cancels **every** uncommitted EPUB session; PDF bookmark activation validates against the same counter (`pdf_bookmarks.rs`, `activate`).
- Many commands authorize with `window.label() == "main"`: EPUB acquisition, commit and retirement, and all PDF bookmark and highlight calls.
- EPUB session commands require `caller == "epub-{session_id}"` (`authorized_sessions`); session identity is therefore window identity.
- Every command uses the `WebviewWindow` extractor, which **rejects child webviews** in Tauri 2.12.5 ("current webview is not a WebviewWindow", `tauri/src/webview/webview_window.rs`).
- `App.tsx` holds one `activeEpub`, one pending PDF request and one `openGenerationRef`. Opening either format retires the other.
- Destroying `main` shuts down all sessions and closes every `epub-*` window (`lib.rs`, `on_window_event`).

### Vendored runtime behavior relevant to transfer (read, not executed)

- `Webview::reparent` returns `CannotReparentWebviewWindow` without `unstable`. It updates Tauri's stored parent window **before** dispatching to the runtime (`tauri/src/webview/mod.rs`), so a runtime failure could leave Tauri state and native state disagreeing.
- On Linux, tauri-runtime-wry removes the webview from the source window's list first, then looks up the destination's `default_vbox`. If the destination is missing there is no fallback branch: the removed handle goes out of scope and the requester receives no explicit reply. The path contains several `tx.send(..).unwrap()` calls.
- Wry's GTK `reparent` calls `remove` on the current parent, then `pack_start` into a `GtkBox` (or `put` into a `GtkFixed`, or `add`). The widget object is retained, not recreated.
- Child webviews on Linux are built into the window's `default_vbox` (a `GtkBox`), not a `GtkOverlay` or `GtkFixed`.
- `src/epub/foliateSession.ts` records a separate DOM-level constraint: publication iframes must not be moved within the DOM because WebKit reloads them.

These readings are consistent with several historical reports below. Reading code is not reproduction.

## 2. Historical R02A findings (unverified)

Source: the earlier R02A investigation, as summarized by the project owner. No R02A document, log, branch, commit or stash exists in this repository. The former probe worktree `/tmp/clio-child-proof` (`2b20221`) is no longer on disk.

| Reported finding | Status | Relation to source reading |
| --- | --- | --- |
| Child-webview transfer preserved DOM, JS runtime, nonce and widget identity | Historical, unverified | Consistent with Wry retaining the widget object. |
| GTK stacked the views vertically | Historical, unverified | Consistent with `pack_start` into `GtkBox`. |
| Destroying the destination during transfer panicked in tauri-runtime-wry | Historical, unverified | Panic site and backtrace unknown; source shows candidate sites only. |
| Geometry behavior | Unresolved | — |
| Wayland behavior | Unresolved | Unknown whether R02A ran on X11, Wayland or XWayland. |
| Keyboard and focus after transfer | Unresolved | Already a documented WebKitGTK limitation area ([epub-keyboard-focus.md](epub-keyboard-focus.md)). |

Unknown for every row: Tauri/Wry versions, display server and compositor, GDK scaling, fixture type (plain page or publication), and whether `unstable` or local patches were used.

## 3. Candidate approaches

All three remain candidates. None is selected; selection depends on the evidence in section 4.

### A — One native window per document (no transfer)

Each open document, PDF or EPUB, is its own `WebviewWindow`. Every document is already "detached"; "tabs" are a shell-level switcher that raises and focuses document windows.

- **Requires:** PDF reading in per-document windows, per-document generations, no `unstable`.
- **Security:** preserves the current model. Capabilities remain window-label scoped and EPUB isolation is unchanged. PDF windows need their own capability set (PDF commands only, no EPUB session commit authority); `== "main"` checks become checks against a validated label set.
- **Lifecycle:** reuses the proven EPUB window pattern (prepare hidden, commit, retire on `Destroyed`). Requires per-window session ownership and replacing "closing `main` closes everything" with explicit workspace shutdown.
- **Limits:** not an in-window tab strip. GTK has no native window tabbing. On Wayland, clients cannot position windows globally, so tab-like shared geometry is not achievable without contrary evidence. Each window has its own web process.

### B — Workspace window hosting child webviews (live transfer)

One workspace window owns a tab strip and one child webview per document. Switching tabs changes visibility or bounds; detaching reparents the live webview into a new window.

- **Requires:** Tauri `unstable` (`Window::add_child`, `Webview::reparent`); migrating commands from `WebviewWindow` to `Webview`; capabilities re-scoped with `webviews` labels; a stacking strategy compatible with the `GtkBox` container.
- **Security:** highest risk. Publication webviews would share a native window with the privileged shell webview on `tauri://localhost`. Authorization must follow webview labels and stay correct when the hosting window's label changes during transfer. A mismatch could grant a publication shell permissions or deny it its own session. Requires a new capability/ACL review with native denial tests comparable to FOL-3A.
- **Lifecycle:** transfer is non-atomic in the runtime. Destination destruction can lose the webview or, historically, panic; Tauri's stored parent can diverge from the native parent after failure. Generations, retirement and exactly-once ownership must cover in-flight transfers. Depends on an API marked unstable and on exact runtime/Wry versions.
- **Unknowns:** geometry and stacking, Wayland, keyboard focus after transfer, macOS/Windows (different code paths, no evidence).

### C — Hybrid: in-shell PDF tabs, EPUB windows, detach as state transfer

PDF documents become tabs in the shell's React tree. EPUBs keep isolated per-session windows. Detach opens a new shell window, reopens the document from its canonical path and persisted position, then retires the original. No live widget transfer.

- **Requires:** `App.tsx` ownership generalized from one document to keyed per-document generations; PDF reader instances parked or unmounted per tab under existing PDF task and pristine-canvas cleanup; a validated shell-label set replacing `"main"` checks; no `unstable`.
- **Security:** EPUB boundary unchanged. PDF.js already runs in the privileged shell, so no new trust relationship is introduced. Additional shell windows receive only the shell capability, never `epub-*`.
- **Lifecycle:** detach is close-then-reopen through existing acquisition and persistence paths, inheriting their generation and stale-callback guarantees. Transient state (in-progress search, selection, undo) is lost unless explicitly carried. Multiple live PDF.js documents raise memory and cancellation demands.
- **Limits:** PDF and EPUB behave differently. Detach is not identity-preserving.

### Comparison

| Criterion | A | B | C |
| --- | --- | --- | --- |
| Tauri `unstable` | No | **Yes** | No |
| EPUB security boundary | Unchanged | **Redesigned** | Unchanged |
| Command authorization change | Label set | **Extractor and label model** | Label set |
| Identity-preserving detach | N/A | Historically reported | No (state transfer) |
| In-window tab strip | No | Yes | PDF only |
| Main Wayland risk | Window placement | Geometry, stacking, focus | Ordinary windows |
| Known crash path | None identified | Destination destruction (historical) | None identified |
| Cross-platform evidence | None | None | None |

## 4. Evidence required before W0 can be approved

1. **R02A provenance.** Recover its artifacts (versions, display server, compositor, fixture type, backtrace), or record that they are unrecoverable and the findings remain hypotheses.
2. **Live-transfer requirement.** Decide whether detach must preserve live, unpersisted state. If not, approach B's distinguishing benefit does not apply.
3. **Shortlist.** Which approaches W0 evaluates and which are excluded on paper.
4. **Security plan.** For each shortlisted approach: capability and label scheme; how `authorized_sessions` and `"main"` checks become per-document; native ACL-denial cases that must pass before and after any transfer or detach.
5. **Environment matrix.** Named targets (for example GNOME/Mutter Wayland, KDE/KWin Wayland, X11, XWayland), `GDK_SCALE` settings and how each environment is recorded.
6. **Baseline.** Whether W0 runs against this branch or a separately approved Core baseline, with locked Tauri, Wry and WebKitGTK versions.
7. **Acceptance and stop conditions.** Measurable outcomes (identity, geometry, stacking, physical-input focus and keyboard, destination destruction without panic or webview loss) and explicit stops (any panic, any authorization leak, undocumented reliance on `unstable` behavior).
8. **Probe containment.** Disposable code behind a non-default Cargo feature or in a scratch location; plain fixture pages, not publications; no changes to reader code, capabilities or CSP; owned processes stopped and instrumentation removed.
9. **Upstream status.** Whether Tauri has reported or fixed the destination-destruction case after 2.12.5. Not yet researched.

## 5. Design assistance

The frontend-design plugin may be used later for tab-strip layouts, detachable-tab affordances, window controls and workspace interaction design. It is an assistant, not an authority over product requirements: proposals must follow [DESIGN.md](DESIGN.md) and Clio's document-first identity, without generic dashboard styling, unnecessary gradients, decorative effects or a web-app aesthetic. It does not choose the workspace architecture.

## 6. Non-goals

No Electron. No unrestricted messaging between publication and shell. No relaxation of the publication CSP, sandbox or capabilities. No second reading-position store. No platform claims without native evidence.
