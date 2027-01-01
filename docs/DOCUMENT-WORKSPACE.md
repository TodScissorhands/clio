# Document Workspace — context and decision record

Status: **Proposed. Investigation only. No workspace behavior is implemented.** The main candidate is approach **B-transfer** (section 3). It is not approved for implementation.

Workstream: `feature/document-workspace`, worktree `/home/tod/Projects/clio-workspace`.
Scope: a browser-like document workspace — consistent PDF and EPUB tabs, multiple open readers and detachable tabs — **without Electron**.

[AGENTS.md](../AGENTS.md) owns engineering and security invariants. [DESIGN.md](DESIGN.md) owns interface rules. [ROADMAP.md](ROADMAP.md) lists this work under "Later — Sessions and polish"; this document records evidence, options and workstream decisions and does not change those priorities.

## Approvals and boundaries

- Approving this document does **not** approve W0 or any implementation. Documentation approval and implementation approval are separate, explicit decisions.
- **Not approved:** W0, enabling Tauri's `unstable` feature, and any capability, CSP or application-code change.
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

Audited at `51efd76` on 2026-12-08. At that time Core `master` was three commits ahead (`7e779d4`, persistent highlight rendering) and had not been merged here. Crate paths below are relative to the vendored sources in `~/.cargo/registry`.

### Versions

Tauri 2.12.5, tauri-runtime-wry 2.12.3, tauri-utils 2.10.2, Wry 0.57.1, Tao 0.37.2, gtk-rs 0.18 (GTK 3), webkit2gtk-rs 2.0.2, React 19, PDF.js 6.4.299, Foliate pinned at `22a49ac` with a Bun patch. Tauri's `unstable` feature is **not** enabled (`src-tauri/Cargo.toml`: `features = []`).

### Multiple webviews require `unstable`

`Window::add_child` is compiled only under `cfg(all(desktop, feature = "unstable"))` (`tauri-2.12.5/src/window/mod.rs`). Any design with more than one webview in a window requires the `unstable` feature, even if no webview is ever reparented. `Webview::reparent` is gated separately (see "Vendored runtime behavior relevant to transfer").

### Window and trust model

- `main` is the privileged shell. `App.tsx` presents exactly one document; PDFs render inside `main` with PDF.js.
- Each EPUB is a separate native `WebviewWindow` labelled `epub-{id}` (`src-tauri/src/epub_session.rs`, `create_epub_session`). It is prepared unfocused, revealed and focused only on commit, loads `epub-reader.html?epubSession={id}` under a restrictive meta CSP, permits navigation only for the one-time bootstrap plus `blob:`, `about:blank` and `about:srcdoc`, and denies new windows.
- Capabilities are bound by **window label**: `default` → `["main"]`, `epub-reader` → `["epub-*"]` (`src-tauri/capabilities/`). The EPUB capability grants no `core:*` permissions.
- Shell and publication windows share the effective origin `tauri://localhost`. Isolation comes from separate windows, separate capability sets and the publication CSP, not an opaque origin (ROADMAP FOL-3A).

### Capability matching uses window label OR webview label

`tauri-2.12.5/src/ipc/authority.rs` (≈ lines 477–478) allows a command when the calling webview's label matches a capability's `webviews` patterns **or** its hosting window's label matches the capability's `windows` patterns. The tauri-utils 2.10.2 documentation for `Capability::windows` states this directly: a matching window label enables the capability "on all the webviews of that window, regardless of the value of `webviews`", and recommends `webviews` for multi-webview windows.

Consequence: under the current `default` capability (`windows: ["main"]`), any child webview hosted in the window `main` — including a publication — would receive every shell permission.

### Command authorization in Rust

- Many commands authorize with `window.label() == "main"`: EPUB acquisition, creation, commit and retirement, and all PDF bookmark and highlight calls (`epub_session.rs`, `pdf_bookmarks.rs`).
- EPUB session commands require `caller == "epub-{session_id}"` (`authorized_sessions`), so session identity is window identity. A publication hosted in `main` would also pass the `"main"` checks.
- The path-based commands `canonicalize_pdf_path`, `read_pdf_file`, `canonicalize_epub_path`, `read_epub_file`, `load_reading_position`, `save_reading_position`, `load_epub_reading_position` and `save_epub_reading_position` (`lib.rs`) have **no Rust caller check**. Only the capability ACL protects them, apart from extension checks on canonicalized paths.
- Every command uses the `WebviewWindow` extractor, which **rejects child webviews** ("current webview is not a WebviewWindow", `tauri-2.12.5/src/webview/webview_window.rs`).

### Event delivery

- Rust emits two shell events with `emit_to("main", …)`: `epub-session-closed` and `epub-request-open`. A string target is `EventTarget::AnyLabel`, which matches any window, webview or webview-window with that label (`tauri-2.12.5/src/manager/mod.rs`, `emit_to`).
- A JavaScript listener's target defaults to `Any` (bundled API, `listen`). `match_any_or_filter` (`tauri-2.12.5/src/event/listener.rs`) delivers an event to every `Any`-target listener regardless of the emit target. A webview that can call `plugin:event|listen` can therefore observe events addressed to other webviews. Labels on events give routing, not confidentiality.
- The current EPUB capability does not grant event listening.

### Single-document assumptions

- `OPEN_GENERATION` is a process-global counter. `begin_epub_acquisition` cancels **every** uncommitted EPUB session; PDF bookmark activation validates against the same counter (`pdf_bookmarks.rs`, `activate`).
- `App.tsx` holds one `activeEpub`, one pending PDF request and one `openGenerationRef`. Opening either format retires the other.
- Destroying `main` shuts down all sessions and closes every `epub-*` window (`lib.rs`, `on_window_event`).

### Shared `localStorage` stores

Two settings stores use same-origin `localStorage` and are global, not per document or per window:

- `clio:epub-reading-preferences` (`src/epub/preferences.ts`), including the EPUB document theme;
- `clio:pdf-recolor-settings` (`src/pdf/recolor.ts`).

With several readers open, writes are last-writer-wins. Whether an open reader observes another webview's change (for example through `storage` events) is **not verified**.

### Reader-state inventory

| Level | State | Current owner |
| --- | --- | --- |
| **0 — durable** | PDF page and offset (debounced save with explicit flush); EPUB CFI (saved only after genuine navigation); bookmarks; highlights | Rust stores keyed by canonical path |
| **0 — durable, global** | EPUB reading preferences and theme; PDF recolor settings | `localStorage` |
| **1 — view** | PDF zoom, single/spread view, continuous scrolling and exact scroll offset; EPUB Paged/Continuous and currently visible CFI; application Light/Dark (`i`, initialized from the system preference) | React state; not persisted except as level 0 above |
| **2 — session** | PDF and EPUB search (query, matches, active match; the PDF index extracts every page on first search); EPUB progress cache; bookmark undo (Rust, keyed by session id); Index menu and filter; jump and color input | React state; Rust session map |
| **3 — live only** | Text selection, focus target, IME composition, in-flight motion, live PDF.js document and Foliate `Book` objects | The running renderer |

Clio has no document editing. Bookmarks and highlights persist immediately, so no user-authored data depends on a live renderer.

### Vendored runtime behavior relevant to transfer (read, not executed)

- `Webview::reparent` returns `CannotReparentWebviewWindow` without `unstable`. It updates Tauri's stored parent window **before** dispatching to the runtime (`tauri-2.12.5/src/webview/mod.rs`), so a runtime failure could leave Tauri state and native state disagreeing.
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

## 3. Approaches

The product objective requires **consistent PDF and EPUB tabs** within a window. Only the B family meets it; A and C are retained as fallbacks.

### B-transfer — child webviews per document; detach recreates — *main candidate*

A workspace window holds one child webview per document. Switching tabs changes visibility or bounds. Detaching creates a new window and a **new** document webview, restores it from a validated in-memory snapshot (section 4), then retires the source. No webview is reparented, so the destination-destruction path reported by R02A is not used.

- **Requires:** `unstable` for `Window::add_child`; commands migrated from `WebviewWindow` to `Webview` with webview-label authorization; webview-only capabilities (section 5); a stacking strategy compatible with the `GtkBox` container; PDF reading moved into per-document webviews so both formats behave alike.
- **Security:** publications share a native window with the privileged shell webview on `tauri://localhost`. Safe only if no capability is window-scoped and all Rust authorization uses exact webview labels (section 5). Labels are never transferred between windows.
- **Lifecycle:** detach is "prepare candidate, commit, retire source", the same shape as today's EPUB acquisition. Generations become per workspace window. An invalid or failed detach retains the source document.
- **Unknowns (W0 scope):** geometry and stacking, hidden-tab behavior, focus and keyboard routing across tabs, per-webview memory, Wayland, all non-Linux platforms.

### B-live — child webviews per document; detach reparents

As B-transfer, but detach moves the live webview into another window with `Webview::reparent`.

- **Justified only if** level-3 state becomes a requirement (section 4).
- **Additional risks:** non-atomic runtime transfer; source-first removal with no fallback; Tauri/native parent divergence; historically reported panic; the hosting window's label changes during transfer, which changes capability matching if any capability is window-scoped.

### A — one native window per document (fallback)

Each document is its own `WebviewWindow`; "tabs" are a shell-level switcher. No `unstable`; current window-label security model preserved. **Does not meet the objective:** there is no in-window tab strip, and emulating tabs by stacking windows depends on global window placement, which Wayland clients do not control.

### C — in-shell PDF tabs, EPUB windows, detach as state transfer (fallback)

No `unstable`; EPUB boundary unchanged. **Does not meet the objective as defined:** PDF and EPUB tabs behave differently. EPUB cannot move into the shell without breaking publication isolation.

### Comparison

| Criterion | B-transfer | B-live | A | C |
| --- | --- | --- | --- | --- |
| Consistent in-window PDF and EPUB tabs | Yes | Yes | No | No |
| Tauri `unstable` | Yes | Yes | No | No |
| Reparenting | No | **Yes** | No | No |
| Capability model | Webview-only (section 5) | Webview-only, plus transfer | Window labels (current) | Window labels (current) |
| Detach preserves | Levels 0–1, level 2 carried or reset | Levels 0–3 in principle | N/A | Levels 0–1 |
| Known crash path | None identified | Destination destruction (historical) | None identified | None identified |
| Cross-platform evidence | None | None | None | None |

## 4. Workstream decisions (2026-12-08)

### Detach state

- **Decided:** detach must preserve levels **0 and 1 exactly**. Level **2** must be either carried over or **visibly reset**. Level **3** is not guaranteed.
- B-transfer is the main candidate. B-live is justified only if level 3 later becomes a requirement. A and C remain fallbacks only.

Snapshot constraints for B-transfer (design requirements, not implementation approval):

- The snapshot is **not** a position store. It is held in Rust memory only, keyed by a single transfer, bound to the source session and its generation, consumed exactly once by the destination session, and discarded on success, failure, retirement or window destruction. Durable positions continue to be written only by the existing navigation and flush paths.
- EPUB positions are saved only after genuine navigation, so the snapshot carries the **currently visible** CFI separately from the stored one.
- Snapshot content originates in a reader webview and is validated as unknown: format-specific schema, size limit, CFI validation as for stored positions, no paths or labels accepted from the reader.
- Level-2 items are listed explicitly in the snapshot or explicitly reset with visible feedback. Bookmark undo is keyed by session id in Rust; carrying it means re-keying inside Rust, never through a webview.

### Provisional working defaults (R1–R9)

These are working defaults, **provisional** until W0 evidence or a later decision replaces them.

| # | Topic | Provisional default |
| --- | --- | --- |
| R1 | Tab strip vs. DESIGN.md | Tab switching first enters the command Index. A visible strip appears only with more than one tab. **A visible strip requires a DESIGN.md amendment, which is not approved.** |
| R2 | Tab shortcuts | Accepted meanings stay: Ctrl+PageUp/PageDown remain PDF page commands, Ctrl+W remains Close document. Tab keys must not conflict (for example Ctrl+Tab). Routing stays in `reader/interactions.ts`. |
| R3 | Same file opened twice | Focus the existing tab; one live session per canonical path. |
| R4 | Background tabs | Keep alive initially; decide suspend-and-restore after measurement. |
| R5 | Moving tabs between windows | Detach by command first. Re-attach and drag gestures deferred; Wayland does not expose global pointer position for drag-out. |
| R6 | Restoring tabs at launch | Out of scope; would require a new persisted store. |
| R7 | Close semantics | Each window owns its tabs; closing a window retires them; closing the last window exits. |
| R8 | Appearance scope | Keep current global stores; decide whether `i` is per window or global explicitly. |
| R9 | Platforms | Linux (GTK 3 / WebKitGTK) only, with X11 and Wayland recorded separately. |

## 5. B permissions plan (paper only)

Status: **design draft for review.** No capability, CSP, Rust or frontend change is approved. Applies to B-transfer and, with the noted additions, B-live.

### Principles

1. **No capability lists `windows`.** Every capability uses `webviews` patterns only, because a matching window label grants permissions to every webview in that window (section 1).
2. **Rust authorizes the calling webview's exact label**, never its window's label. The ACL is the first barrier; Rust checks are the second.
3. **Labels are minted only in Rust**, from monotonically increasing counters, and are never reused or transferred. No webview may create webviews or windows from JavaScript.
4. **Document webviews receive no `core:*` permissions**, including event listening, because event targets do not provide confidentiality (section 1).
5. **Least privilege per document:** a document webview can act only on its own session; only a shell webview can acquire files, and only for its own window.

### Label scheme

| Role | Window label | Webview label | Capability (`webviews`) |
| --- | --- | --- | --- |
| Workspace window | `ws-{w}` | — | none (no capability matches any window label) |
| Shell (tab strip, acquisition, workspace commands) | in `ws-{w}` | `shell-{w}` | `workspace-shell` → `["shell-*"]` |
| PDF document | in `ws-{w}` | `pdf-{s}` | `pdf-reader` → `["pdf-*"]` |
| EPUB document | in `ws-{w}` | `epub-{s}` | `epub-reader` → `["epub-*"]` |

`{w}` and `{s}` are Rust-issued numeric ids; `{s}` is the session id. Prefixes are disjoint; a single Rust classifier maps a label to `Shell(w)`, `Pdf(s)`, `Epub(s)` or `Unknown`, and `Unknown` is always rejected. Window labels use a prefix that no capability pattern matches; a static check asserts that no capability file contains `windows`.

### Permission sets

| Capability | Grants | Never grants |
| --- | --- | --- |
| `workspace-shell` | `dialog:allow-open`; window-title setting for its own window; file acquisition and canonicalization; session create, commit, retire and tab activation for its own window; detach orchestration | publication session reads; webview/window creation from JavaScript |
| `pdf-reader` | session-scoped PDF bytes, position, bookmarks and highlights; ready/close; request-open; snapshot submit and claim | path-based commands, dialog, opener, `core:*` |
| `epub-reader` | the current EPUB session commands; snapshot submit and claim | path-based commands, dialog, opener, `core:*` |

Moving PDF documents out of the shell is a security narrowing: today PDF.js runs with shell permissions including arbitrary path reads. PDF document webviews would receive bytes only through their session, as EPUB does now.

### Replacing the `"main"` checks

| Current check | Replacement |
| --- | --- |
| `WebviewWindow` extractor | `tauri::Webview` extractor; authorize `webview.label()` only |
| `window.label() == "main"` | caller is `Shell(w)` **and** every target session is owned by window `w` |
| `caller == "epub-{id}"` (`authorized_sessions`) | caller is `Epub(s)` or `Pdf(s)` with `s == session_id`, kind matching the command, session live (and committed where required today) |
| Path commands with ACL-only protection | callable only by `Shell(w)`; PDF documents use session-scoped reads |
| Global `OPEN_GENERATION` | per-window acquisition generation; `begin_acquisition` cancels only window `w`'s uncommitted candidates |
| `emit_to("main", …)` | targeted `EventTarget::Webview { label: "shell-{w}" }` for shell notifications; Rust-to-document messages use a session-bound IPC `Channel` passed by that document, not events |
| Destroying `main` ends all sessions | destroying `ws-{w}` retires sessions owned by `w`; the application exits after the last workspace window |

### Detach authorization flow (B-transfer)

1. `shell-{w}` requests detach of session `s` it owns. Rust creates transfer `t`, bound to `s` and its generation.
2. Rust asks the source document for a snapshot over its session channel. `pdf-{s}` or `epub-{s}` submits it for `t`; Rust validates and stores it in memory.
3. Rust creates `ws-{w2}`, `shell-{w2}` and a new document webview `kind-{s2}` for the same canonical path. Ownership of `s2` belongs to `w2`.
4. `kind-{s2}` claims snapshot `t`; the claim is authorized by exact label and consumes the snapshot.
5. On `s2` commit, Rust retires `s`. On any failure or window destruction before commit, `s2` and `t` are retired and `s` remains authorized and unchanged.

B-live addition: the webview label and session id would move to a different window, so window ownership maps must change atomically with the native transfer, and no permission may depend on the window label at any point.

### Native permission-denial tests

Each test must show an **ACL denial** (distinguished from a Rust business-logic error) where the ACL is expected to deny, and record environment, labels and the exact error.

| # | Caller | Attempt | Expected |
| --- | --- | --- | --- |
| N1 | `epub-{s}` in a window that also hosts `shell-{w}` | every shell command: acquisition, create/commit/retire, `dialog` open, path canonicalize/read, path position load/save | ACL denial |
| N2 | `pdf-{s}` in the same window | same as N1 | ACL denial |
| N3 | `epub-{s1}` / `pdf-{s1}` | session commands for `s2` (bytes, positions, bookmarks, highlights, close) | Rust denial; no data returned or written |
| N4 | `pdf-{s}` / `epub-{s}` | the other format's commands with its own `s` | ACL denial |
| N5 | `shell-{w1}` | commit, retire or detach a session owned by `w2` | Rust denial |
| N6 | any document webview | `plugin:event|listen`; then a shell-targeted event is emitted | ACL denial; event never observed in the document |
| N7 | any document webview | window/webview APIs: set title, create webview or window, close or move another webview, set position | ACL denial |
| N8 | after detach | old `kind-{s}` calls any session command; any label other than `kind-{s2}` claims `t`; `kind-{s2}` claims `t` twice; claim after `t` is discarded | all denied |
| N9 | detach with `ws-{w2}` destroyed before `s2` commits | — | `s` remains authorized and unchanged; `s2` and `t` retired; no orphan session or panic |
| N10 | document webviews, before and after detach | navigation outside the allow-list; `window.open` | denied as today |
| N11 | EPUB child webview | inline script and external image (FOL-3A cases) | CSP violations enforced as in separate windows |
| N12 | document and shell webviews | attempt to create a webview labelled `shell-*` or `epub-*` from JavaScript | ACL denial |

Static checks accompanying the native suite: no capability file contains `windows`; label classifier unit tests (including malformed, prefix-colliding and non-numeric labels); per-window generation and ownership unit tests mirroring the existing `authorized_sessions` tests.

### Open questions for this plan

- Whether Tauri 2.12.5 accepts a capability with an empty `windows` list in every configuration used by Clio (the schema marks both fields optional; not executed).
- Whether `core:window` title setting can be restricted to the caller's own window, or whether titles must be set from Rust.
- How the shell webview and document webviews share focus and keyboard routing while `reader/interactions.ts` remains the single router per reader.
- Whether `localStorage` changes propagate between webviews in the same process and what that means for R8.

## 6. Evidence still required before W0 can be approved

Resolved: the live-transfer requirement and the approach shortlist (section 4).

1. **R02A provenance.** Recover its artifacts, or record that they are unrecoverable and the findings remain hypotheses.
2. **Permissions plan review.** Approval of section 5, or required changes.
3. **Snapshot design.** Concrete per-format fields, validation and level-2 carry-or-reset choices, satisfying section 4.
4. **Baseline.** Whether W0 runs against this branch or a separately approved Core baseline, with locked Tauri, Wry and WebKitGTK versions.
5. **Environment matrix.** Named targets (for example GNOME/Mutter Wayland, KDE/KWin Wayland, X11, XWayland), `GDK_SCALE` settings and how each is recorded.
6. **Upstream status.** Whether Tauri has reported or fixed the destination-destruction case or changed `add_child`/capability matching after 2.12.5. Not yet researched.
7. **W0 acceptance and stop conditions.** Measurable outcomes (geometry, stacking, hidden-tab behavior, physical-input focus and keyboard routing, N1–N12, per-webview memory) and explicit stops (any panic, any authorization leak, undocumented reliance on `unstable` behavior).
8. **Probe containment.** Disposable code behind a non-default Cargo feature or in a scratch location; plain fixture pages before publications; no changes to reader code, production capabilities or CSP; owned processes stopped and instrumentation removed.
9. **Approval to enable `unstable`** for the probe only.

## 7. Design assistance

The frontend-design plugin may be used later for tab-strip layouts, detachable-tab affordances, window controls and workspace interaction design. It is an assistant, not an authority over product requirements: proposals must follow [DESIGN.md](DESIGN.md) and Clio's document-first identity, without generic dashboard styling, unnecessary gradients, decorative effects or a web-app aesthetic. It does not choose the workspace architecture.

## 8. Non-goals

No Electron. No unrestricted messaging between publication and shell. No relaxation of the publication CSP, sandbox or capabilities. No second reading-position store. No platform claims without native evidence.
