# Clio — roadmap and delivery pipeline

This is the single planning reference for Clio's next milestones; [CURRENT-STATE.md](../CURRENT-STATE.md) tracks phase status per PR. Keep it short and update decisions in place; use GitHub Issues/PRs for individual tasks and evidence. [AGENTS.md](../AGENTS.md) owns engineering/security invariants; [DESIGN.md](DESIGN.md) owns the interface specification.

## Product boundary

Clio is a local-first, document-first PDF/EPUB desktop reader. Prefer a small, responsive, keyboard-friendly reading surface and an on-demand command palette. Preserve the existing PDF.js and Foliate readers unless a demonstrated requirement justifies replacing a component. No cloud services, library database, elaborate chrome, or platform-specific assumptions for ordinary reading.

## Priority order

| Order | Milestone | Deliverable and acceptance |
| --- | --- | --- |
| 1 — P0, unresolved | **09C: essential EPUB interactions** | Ordinary reading, including after clicking publication text without activating links: Clio shortcuts and keyboard/palette chapter navigation work; text selection and native copy remain intact; untrusted EPUB scripts/URLs cannot gain native privileges; closing/replacing the document retires all events. Startup activation is accepted within the native Wayland scope recorded by `575ec81`; broader content-focus reliability remains open. Check paged and continuous modes, editable targets and held keys with native evidence. Content-focused keys reach the router in native X11 and headless-sway runs, with a native regression since [PR #13](https://github.com/TodScissorhands/clio/pull/13); niri, physical input and IME remain untested. In-content hyperlinks navigate inside the reader since [PR #14](https://github.com/TodScissorhands/clio/pull/14) ([details](#09c-acceptance-and-in-content-hyperlinks)); 09C is **not fully accepted**. |
| 2 — decision closed | **09C: wheel** | Keep native scrolling in continuous EPUB. Do **not** build paged EPUB wheel-to-turn or Ctrl+Wheel font gestures. Explicit keyboard/palette page navigation remains. |
| 3 — approved | **09D: interface design** | The approved hierarchy, focus/Escape rules, status, PDF search visibility, EPUB preferences, terminology and responsive/accessibility decisions live in [DESIGN.md](DESIGN.md#09d-review-and-09e-boundary). In-content hyperlinks did not block this design. |
| 4 — implementation | **09E: interface implementation** | **09E-A:** command Back/discovery, keyboard guidance, terminology and six EPUB preference choosers implemented within the existing palette/footer. **09E-B:** borderless PDF search fills with active underline, persistent match status and full-match reveal implemented; human physical-input acceptance remains open. Preserve selection/copying and keyboard/wheel semantics; verify responsive layout and accessibility. This does not accept unresolved 09C native keyboard/focus behavior. |
| 5 | **Task 10: core reading features** | EPUB publication-wide text search is implemented through Foliate with CFI navigation, highlights, match count and active excerpt; Task 10A adds EPUB bookmarks through `m` while reading and `:marks`, with session-authorized atomic storage and deliberate multi-selection removal/undo; native physical-input acceptance remains separate. Link-navigation history (back after following a link) is not implemented and is not a prerequisite for search/bookmarks. Reuse the same search interaction vocabulary in PDF and EPUB. |
| 6 | **Task 10: reading tools** | H1A session-authorized PDF/EPUB anchors are committed. H1B adds explicit `:highlight` creation and persistent rendering; see [implementation and acceptance](highlight-rendering.md). H1C: the highlights list (`a`) with jump, delete and undo is done; notes, export and multiple colors remain deferred. |
| Done | **EPUB in the main window** | A native EPUB can open inside the main window as a child webview, with the reader's origin, storage and capability unchanged. Needs Tauri's `unstable` feature, which on Linux builds every window's webview as a child; the separate-window path was rechecked under it (native harness in production and development mode, a release build under Xvfb). |
| Done | **EPUB tabs** | EPUBs as tabs beside PDF tabs in the main window, the default (`workspace.epubPlacement` `"main"`; Own window keeps separate EPUB windows): the shell chooses the shown webview, the hosted reader forwards the tab keys, the shell stands in with a title card while tab chrome is up, EPUB tabs wake only when shown and at most two stay awake ([design](DESIGN.md#commands-and-focus); gaps in [CURRENT-STATE.md](../CURRENT-STATE.md)). Native page snapshots for EPUB previews are a possible follow-up. |
| Later | **Sessions and polish** | Tabs; multi-window/detach; optional motion, TTS and other features only when requirements justify them. |
| In progress | **Offline dictionary** | Part 1, the data and the lookup, is done: Open English WordNet and a small list of older words embedded in the binary (`src-tauri/src/dictionary.rs`, built by hand with `scripts/build-dictionary.ts`), with one command for the shell and one for a live EPUB session. Part 2 adds the key and the panel. |
| Pre-release | **Distribution** | Validate packaged builds, keyboard/IME/accessibility, file handling and behavior on Windows, macOS, and representative Linux distributions. Avoid OS-specific features without an explicit fallback. |

A known, user-visible P0 safety or essential-reading failure blocks acceptance of its feature. Other reproducible defects are prioritized without restarting the whole roadmap. The historical intermittent full-app freeze remains an issue to observe; it is not established as fixed and is not automatically a new audit campaign.

## Foliate migration history (condensed)

Lasting outcomes of the FOL checkpoints and the whole-book progress work. Full contracts, failure classifications and hashes live in [Foliate integration acceptance](foliate-integration-acceptance.md); its consolidated acceptance superseded the intermediate FOL-4A blockers. Task-local evidence paths from these checkpoints were not retained.

- **FOL-2A:** typography reflow keeps the first-visible passage until navigation replaces it. Explicit navigation awaits an active screen turn, and durable writes follow genuine renderer navigation only, never restoration or reflow-only relocations.
- **FOL-2B1:** the Foliate loader patch rejects loads and completions after retirement and clears resource ownership on destroy (72/72 Blob URLs revoked in the acquisition fixture).
- **FOL-2B2:** EPUB positions are canonical-path `{cfi}` records; new writes add `cfiModel: "foliate-html-v1"`, and only an absent tag is legacy. Unknown, malformed and incompatible records are preserved raw, never migrated automatically. Legacy compatibility is sampled (two Gutenberg books), not universal.
- **FOL-3A:** reader and publication share the reader's origin (then `tauri://localhost`; since item 9B each book's own `clio-epub://<host>` origin); isolation comes from per-webview capabilities and Rust checks by webview label (item 9C) plus the publication CSP, not an opaque publication origin. ACL denials, own-session reads and CSP enforcement were observed natively; retired-resource expiry was not established.
- **FOL-4A:** the epub.js reader, adapters and runtime patch were removed. Unpatched `epubjs@0.3.93` remains a development-only oracle for historical CFI tests. The pinned Foliate revision and patch reproduce byte-for-byte from a frozen install.
- **FOL-4A.1–4A.7:** the Foliate patch guards NAV/NCX URIError per entry, keeps continuous-scroll relocation after anchoring, and `foliateStatus.ts` labels TOC locations per section. The blockers recorded at these checkpoints were resolved by the consolidated acceptance.
- **Whole-book progress (`575ec81`, `600ccbf`):** the footer shows Foliate CFI progress. A timing-sensitive paged→continuous→paged anchor recapture lost the addressed passage (p20); the patch now retains the visible anchor for continuous `scroll` relocations and the pre-flow flush (`600ccbf`). Regression coverage keeps painted-passage, saved-position and reopening assertions across three settle schedules and three real books.
- **Sizing anomaly (unresolved):** `short-final-chapter-return-0` once failed at 1000×700 with the viewport oscillating around 857×325 CSS px (widths 0.025px apart, page count flipping 0/1). The passage and CFI stayed correct. It has not reproduced since; failure-only diagnostics are retained to classify it if it recurs.

## 09C acceptance and in-content hyperlinks

- Native WebView startup activation is accepted within the `575ec81` scope (20/20 cold, 20/20 warm, 3/3 fresh-footer and 3/3 focus-return native Wayland trials). Broader EPUB keyboard/focus reliability remains an unresolved essential-reading acceptance requirement: PR #13's native X11/headless-sway evidence and regression do not cover niri, physical input, IME or dev mode. A working on-screen Commands control is discoverability, not evidence that content-focused shortcuts work. See existing [native evidence](epub-keyboard-focus.md); require native WebKitGTK/Tauri verification before claiming acceptance.
- In-content chapter, fragment and footnote hyperlinks ([Issue #5](https://github.com/TodScissorhands/clio/issues/5)) navigate inside the reader since [PR #14](https://github.com/TodScissorhands/clio/pull/14). Foliate routes `a[href]` clicks through `view.goTo`; the sanitizer gives SVG `xlink:href` links a plain `href` and drops undecodable in-book hrefs; a per-section fallback guard in `FoliateReader` cancels any link click still not handled, so no link can navigate a section frame. External links stay inert: the sanitizer strips scheme and protocol-relative hrefs. Opening them through an allow-listed path is a separate, undecided feature.
- Evidence: 38 native X11 clicks in the real app (paged and continuous, 19 link kinds) and the native regression `tests/epub-internal-links-native-runtime.test.ts`, which shows a blank reader without the fix. Not covered: Wayland, physical input, Enter on a focused link, middle-click/Ctrl-click and link drag-and-drop.
- The main window has its own Content Security Policy since [PR #12](https://github.com/TodScissorhands/clio/pull/12) (`app.security.csp` in `src-tauri/tauri.conf.json`), served for every HTML asset including the EPUB reader; publication documents keep their stricter sanitized-document CSP.
- Preserve script-disabled publication sandboxing, native permission boundaries, selection/copy, the single keyboard command router, CFI restoration and reader-generation cleanup. No focus theft or publication scripting as an input workaround.

Continuous keyboard-scroll tuning: the installed patched Foliate source holds each smooth turn for about 300ms. Initial line-key presses retain 40px; accepted native repeat events now request 160px through the existing router, with no queue or new animation/repeat scheduler. PageUp/PageDown, reduced motion and Foliate section boundaries retain their existing paths. A matched native GTK-event/WebKitGTK 2.54.2 comparison moves 200→680px for a 1.4-second j hold (36 delivered keydowns, five accepted movements); k/ArrowUp give the same reverse result. Taps remain 40px and screen moves 647px in the measured 996×671 CSS viewport. Intermediate paint, release, section crossing and saved-passage reopening pass. The 11-case focused motion probe, three lifecycle/router runtime tests, 45 PDF navigation tests, TypeScript and production build pass. Compositor/XTEST setup delivered no input; GTK event injection establishes the WebView/router path, not physical-keyboard or compositor-level acceptance. The complete acceptance suite was not rerun for this bounded correction. Evidence: a task-local path (not retained).

## 09D approval boundary

The approved unchanged/refine/consolidate/09E/deferred split lives in [DESIGN.md](DESIGN.md#09d-review-and-09e-boundary). 09E-A implements the six-field preference hierarchy and palette refinements; retained PDF search count and active-match visibility/positioning are implemented in 09E-B. Neither closes 09C. Keep the approved EPUB wheel decision above unchanged.

## Search baseline

- PDF 09E-B: marker overlays, persistent result status and contextual two-axis reveal are implemented within the existing index/reader ownership; interface decisions remain in [DESIGN.md](DESIGN.md#search). The real WebKitGTK search regression covers detail rendering, recoloring, multiline/tagged geometry and replacement cancellation. Spread transitions give retained search results priority over old page-top offsets while preserving zoom anchors; both directions are checked immediately and across subsequent render frames. Native Tauri smoke with real PDFs includes X11-injected navigation and clipboard copy; human physical-input acceptance remains open.
- EPUB publication-wide text search is implemented through Foliate: incremental results, match count and active excerpt, CFI navigation and temporary highlights. Query changes, close and replacement retire pending search work; chapter filtering remains separate.
- Both: share palette controls and next/previous semantics. Search highlights are temporary; saved annotations are separate data. Image-only PDFs remain unsearchable until an explicitly scoped OCR feature.

## Hardening and stabilization delivery pipeline

1. **Scope** — One issue/task with user impact, severity, acceptance criteria, and owned files. Reuse the existing roadmap/design and avoid new task-specific reports unless they capture a lasting decision.
2. **Implement** — Small feature branch/PR. Preserve unrelated local modifications, dependencies and `report.txt`. Prefer existing engine APIs and lifecycle boundaries. Never silently expand into refactoring.
3. **Verify locally** — Fast relevant unit/focused checks first. For native input, actual WebKitGTK/Tauri/physical smoke is required; synthetic event dispatch is not sufficient. Do not repeat complete suites during every edit.
4. **CI gate** — Run the complete checks required by [AGENTS.md](../AGENTS.md) for a candidate PR: frozen dependencies, Bun/native suites, TypeScript, frontend build, Rust and diff checks. Fix a demonstrated production issue or a proven invalid test assumption; no weakening solely for green checks.
5. **Review and merge** — Review the exact diff, security boundaries, lifecycle cleanup and manual user-facing behavior. Merge after required CI and acceptance; record limitations concisely.
6. **Continue** — New findings become prioritized GitHub Issues. Reopen architecture only for a demonstrated boundary failure, recurring real-world regression, or an explicitly approved feature requirement.

### Test time

CI runs on every PR, so its slowest job is what every PR waits for. In Verify run 50985513492 (2026-12-22) that was a WebKitGTK shard: 543 s of tests, 1046 s over both shards, of which 397 s was one file running the same reading checks twice.

- **Done with item 7:** `tests/reader-status-runtime.test.ts` runs the shared checks once (its EPUB-only case keeps only what differs without a PDF); three shards, balanced with fresh timings; the app smoke test in its own parallel job.
- **Next:** split the longest scenarios (`reader-status` 200 s, `reader-command-state` 131 s, `workspace-tabs` 77 s) into files that can land on different shards. Until then more shards do not help: no shard can be shorter than its longest file.
- **Then:** replace fixed waits in the runtime fixtures with waits for the state they stand for, one file at a time, each compared with the old timing over repeated runs.
- **Rules:** a check is removed only when another test makes the same one, and the PR says which. Timing-sensitive files never run beside each other on one runner. Prefer a pure test, then a WebKitGTK one; the smoke test only gets what needs the real app.

### Triage and time budget

- **P0:** exploitable security issue, data loss, reproducible full-app lockup, or essential reading blocked. Address before accepting affected work.
- **P1:** significant usability/rendering issue (e.g. poor search visibility, wrong navigation) with product impact. Schedule in the current track.
- **P2:** polish, rare edge case, speculative risk, or test-only fluctuation without product evidence. Backlog.
- Investigate to the first reproducible violating transition. If not reproduced within a bounded attempt, retain a concise issue and stop; no arbitrary sleeps, repeated full-suite loops or growing fixture matrices.
- At each milestone boundary, review open P0/P1 items and dependency/security updates once; defer broad cross-platform release qualification until feature completeness, while keeping portability in architectural decisions.

**Definition of done:** consumer-visible acceptance achieved; focused tests pass; required CI passes; native manual evidence for native interaction changes; no broken security/copy/links or stale ownership; documentation changed only where behavior or decisions changed.
