# H1B explicit creation and persistent rendering

> **Status:** shipped in `7e779d4`; invocation ownership refactored in PR #11. The acceptance narrative below is a dated record; task-local evidence paths were not retained.

H1A/H1A.1 is committed separately as `51efd76c78dfeb38368357f67012dd3422cd2c56` (27 files). Its schema, canonical-path identity, native capabilities and publication security remain unchanged. H1B was creation and rendering only; the list, deletion and [colours](#colours) came later.

## Creation

Select publication text and press `H`, or open the palette (`:` or the footer's **Commands :** button), type `highlight`, then Enter. `H` captures the selection and saves it in one step (`highlightSelection` in `useHighlights`): with no usable selection it says “Select text first”, and a failed save drops its draft, so the tab can still sleep, while the selection stays for another `H`. Content-focused EPUB keyboard delivery reaches the router in native X11 and headless-sway tests ([PR #13](https://github.com/TodScissorhands/clio/pull/13)); the owner reads on niri, without a recorded check, and IME is untested; the footer button remains an explicit command entry point. The PDF button opens from pointerdown when available and has a mousedown fallback for WebKitGTK event sequences that deliver mouse activation without pointerdown. Both paths prevent default selection/focus changes, deduplicate one mouse activation, and prepare the same session-owned draft.

Opening Commands snapshots the selection before asynchronous authorization or focus changes. Only executing Highlight saves. The draft is validated and tied to the committed reader session; dismissal/replacement retires it. The palette opens at once, without waiting for that check, and Highlight is disabled until there is a valid draft. Repeating an identical anchor reports “Already highlighted.” An in-progress save cannot be duplicated, and failed saves retain the validated draft for an explicit retry. Dismissing the Index after creation intent does not cancel an already accepted native save for the same owner.

Neither capture nor painting clears or reconstructs the user's selection. Native copying remains browser-owned. Feedback is transient, and shows in the palette's bar while the palette is open, else in the footer, never in both. Browser-only documents without native identity do not persist highlights.

## List, jump, delete and undo

`a` or the root's Highlights opens the list ([reader controls](reader-controls.md#persistent-highlights)). Its rules (order, filter, labels, opening focus) are the pure module `src/reader/highlightList.ts`, shared by both readers.

- **Jump.** `ReaderHighlightSession.locate` answers with plain data (`page`, `offset`, `top`). For a PDF, `locatePdfAnchor` in `src/pdf/selectionAnchors.ts` validates the first segment and converts its text item's top edge with the page viewport, so no page has to be rendered; when the text no longer matches it is the top of the page. The reader then uses the jump bookmarks use. An EPUB goes to the CFI and checks that the passage's chapter is really shown.
- **Delete and undo.** `pdf_highlights` and `epub_highlights` take the actions `delete` (with `ids`) and `undo`. Delete matches exact ids of supported records in the session's own document; an unknown id does not write. Undo puts the last removed records back whole, unknown fields included, at their old places, once, and skips one whose id or anchor is there again. The undo step is held in memory by session id, set only after a successful write, and dropped wherever the session's bookmark undo is. Every write reads the file afresh under the lock, so two sessions on one document keep each other's records. A malformed or newer store is never rewritten by either.
- **One write at a time.** Create, delete, colour changes and undo share one guard in `useHighlights`, and `pending` keeps the tab awake meanwhile. A first listing that arrives after a delete is ignored.

## Colours

Yellow `#E5B94A`, green `#3FB24A`, blue `#2F8FF0`, red `#F0432F` and purple `#C04BE0` (`src/reader/highlightColors.ts`), on `1` to `5` in both readers, and on the olive branch by the selected text ([Colour panel](DESIGN.md#colour-panel)). In the list each excerpt lies on its colour. Text on each keeps at least 4.5:1 on every theme (`tests/reader-appearance.test.ts`).

- **File.** A record has `"color": "blue"`, and `highlights.json` has one `lastColor` for all books, which `H` uses. Both are optional and the version stays 1. A record without a colour, or with one this Clio does not know, is drawn yellow, and its saved value is kept until the reader changes it. An older Clio ignores both fields, draws every highlight yellow and keeps them when it writes.
- **Change.** The action `color` takes `ids` and `draft.color`. `add` with `draft.color` on an anchor that is already highlighted changes that highlight's colour and adds nothing. Without a colour, `H` on such a passage changes nothing. A change from the page sets `lastColor`; one from the list does not.
- **Undo.** The undo in memory has at most two steps: the last removal, then the last colour change. Colours tried in a row on one highlight in the list are one step. Undo takes back the colour first; a removal drops a colour step before it. The answer's `undid` says which it was.
- **Paint.** A colour change repaints the marks in place, without clearing them first.

## Rendering and ownership

`useHighlights` owns the session-bound draft, native record loading, creation feedback and accepted record updates. Loaded records remain unknown JSON until validation; unsupported records are preserved and never painted. An owner-cancelled retry handles only the native “Uncommitted EPUB session” readiness response for up to ten seconds, since shell commit can follow Foliate readiness. Other errors are not retried automatically. Record results are labeled with their reader owner so an outgoing result cannot appear in a replacement reader. Owner changes clear draft/record references; close, replacement and effect replay retire outstanding work. Save completion can dismiss only its original Index invocation, leaving a newer Index/search untouched. Duplicate comparison uses anchor fields, independent of native JSON property order.

PDF painting uses a separate `clio-persistent-highlights` layer, never the extracted text or search overlay. Complete-anchor source validation precedes rendering of available page ranges: an invalid offscreen segment invalidates the entire mark. This supports page recycling without requiring every selected page's text layer to remain mounted. Immutable text extraction is cached weakly by PDFDocument, never by canonical path. Geometry comes from fresh DOM Ranges after text-layer/size/style changes and is coalesced into animation frames. Old geometry is cleared in the scheduled animation frame during transitions; stale draws are discarded before DOM insertion.

EPUB painting registers `clio-highlight:<record-id>` marks directly with Foliate's exported Overlayer. Live CFI ranges are validated before registration. Foliate handles range geometry and redraw during reflow; section load/overlay recreation repopulates marks. Offline canonical ranges are used for text validation only, never painted or navigated to. Old section overlay references and owned keys are removed during reload/teardown.

The existing Foliate patch adds only an opt-in `interactive: false` hit-test exclusion. Default hit testing and search remain unchanged. Persistent marks have no hit target, cursor action or annotation click UI. The patch applies against the pinned clean dependency; no dependency was added.

Both formats draw the highlight's colour at 24% opacity with normal compositing and no pointer events; on a tinted light page (Tan, or a dark enough custom colour), where yellow is near the page's own colour, at 45% and multiplied, so the mark shows and the ink stays dark (`getHighlightAppearance`). Native screenshots inspect the actual persistent marks after a separate user-like native click dismisses the browser selection, across the existing preset themes. Arbitrary publisher/custom palettes are not rewritten and no accessibility certification is claimed.

## Verification method

The existing native acceptance runner drives actual pointer selection, the existing Commands button, command typing and Enter through XTEST. Add/list/authorization remain real Tauri commands, using a test-owned app-data profile. It checks native clipboard content, cross-item/cross-page creation, exact PDF rectangle geometry, reopening with visible paint, reflow, section replacement, search coexistence, invalid anchors, unsupported data, retirement and StrictMode remount. Delayed success and failure gates exercise direct Search transitions and Index dismissal/reopening for both formats. A temporary write-permission failure verifies feedback, no premature record creation, and explicit retry of the retained draft.

The shell and the EPUB reader share one window, named after the tab on screen: the test runner finds it by that title and its known size, and raises only that test-owned window. Raster capture is confined to that window on the fresh virtual display. Test observer code remains in disposable native builds, never the application sources or normal production bundle.

Use the installed Xvfb wrapper; never silently fall back to an active desktop:

```sh
xvfb-run -a -s '-screen 0 1440x1000x24' \
  env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE GDK_BACKEND=x11 \
  GDK_SCALE=1 GDK_DPI_SCALE=1 \
  bash -c 'export CLIO_NATIVE_DISPLAY="$DISPLAY"; bun tests/fixtures/run-highlight-native.ts'
```

Set `CLIO_ANCHOR_REACT_MODE=development` in the test environment for actual development/StrictMode effect replay. Native X11/XTEST results do not establish native Wayland, physical-human hardware, IME, screen-reader or other-OS acceptance. In-book EPUB links have since been fixed (PR #14); content-keyboard delivery beyond native X11/headless-sway remains unverified. Cross-section EPUB anchors and changed-source relocation remain unsupported and fail closed.

## H1B.2 combined-run diagnosis

The extended run initially failed at `Index missing` after PDF search coexistence. The button remained present and focused; it had not opened and then closed. Test-only DOM event observation recorded `mousedown`, `pointerup`, `mouseup`, and `click` on the button, with no `pointerdown`. The PDF button handled pointerdown and intentionally ignored mouse clicks, so this real WebKitGTK/XTEST sequence left the Index closed. `PdfReader` now handles the delivered mousedown as a fallback, prevents its default focus/selection behavior, and suppresses duplicate activation when pointerdown already ran. The focused search-coexistence reproduction then created a record from the validated pre-focus selection and resolved its exact PDF text.

The combined run also exposed test orchestration assumptions, corrected without relaxing assertions: one Escape returned from Index command mode but did not dismiss the root, so teardown now waits for two Escape transitions; a later PDF drag now queries live text-layer nodes, selects fresh page 3 text not already highlighted, and scrolls that page into the visible viewport; PDF reopen navigates to page 1 before resolving a page 1 anchor; EPUB Search clears its field after focus before typing the expected query; and failed-save paint comparison checks for new IDs while retaining existing valid paint. Each correction was reproduced from its preceding input/state and covered by the complete extended runs.

The native harness also defers the real save response while a newer Index is opened, and delays native EPUB commit to exercise initial record loading. These delays exist only in test-owned builds; authorization, storage transactions and actual UI actions remain real. The command-state fixture now calculates wrapping over enabled commands rather than assuming every advanced catalog row is enabled.

The first final full-suite run reported 1,298 passes and two PDF resize-purity failures, both `ResizeObserver loop completed with undelivered notifications`. Disabling only the painter in a temporary test build made both pass. The hook returned a fresh empty record array before loading, repeatedly recreating the painter effect and observer during layout. A stable empty array fixes that lifetime; both unchanged development/production resize tests pass with painting enabled. Observer-triggered DOM cleanup also runs in the animation frame rather than during observer delivery. The temporary diagnostic seam was removed; the original failed run is retained at a task-local path (not retained).

## Final evidence

The original H1B acceptance passed 14 native groups in production and development (task-local evidence, not retained). The accepted H1B.1 baseline passed 15 groups in each mode (task-local evidence, not retained). The extended H1B.2 suite passed **all 23 groups** in both modes: production evidence a task-local path (not retained), development/StrictMode evidence a task-local path (not retained). These runs used fresh isolated Xvfb X11/XTEST displays and real Tauri/WebKitGTK windows. Existing preset raster inspection remains applicable to the unchanged painter; the current native suite also captured the seven presets plus Original, but arbitrary publication palettes remain unverified.

| Acceptance | Lane | Result |
| --- | --- | --- |
| Native drag, explicit creation, exact clipboard, highlighted-text copy | Tauri/WebKitGTK + XTEST | Pass in production and development |
| Delayed accepted save followed directly by Search in PDF and EPUB; Search focus/query preserved while mark persists/renders | Tauri/WebKitGTK + XTEST | Pass in both modes |
| Delayed accepted save, Index dismissal/reopening, preserved query/focus, persistence and paint in PDF and EPUB | Tauri/WebKitGTK + XTEST | Pass in both modes |
| Delayed failed save to Search in PDF and EPUB; query/focus preserved, no stale error, records unchanged and no new paint | Tauri/WebKitGTK + XTEST | Pass in both modes |
| Multi-item/cross-page PDF, exact geometry, zoom/layout/viewport changes, text-layer recreation | Tauri/PDF.js | Pass in both modes |
| EPUB paged/continuous, typography/reflow, section replacement, reopen paint | Tauri/Foliate | Pass in both modes |
| Canonical identity, mixed-format persistence, invalid/unsupported records, retired IPC and replacement | Real session-authorized Tauri commands | Pass in both modes |
| Search coexistence, unchanged capture, no navigation from resolution | Native Tauri reader instances | Pass in both modes |
| Write failure/retry, duplicate creation, delayed completion vs newer Index, delayed EPUB commit | Test-owned orchestration of real native APIs | Pass in both modes |
| Physical-human hardware, native niri/Wayland, IME, accessibility, other OS | Separate acceptance lanes | Not exercised |

No keyboard router, publication permission or CSP change was introduced. Save-delay and observer globals are confined to disposable test builds, absent from application sources and the normal production bundle. The normal native app was rebuilt after disposable observer builds.

## H1B.1 asynchronous interface ownership

The pre-commit review identified that a delayed Highlight completion could close Search when Search was opened directly from the still-open command Index. Document ownership was already checked for accepting the native save, but the completion's permission to close the UI was represented only by the draft epoch; direct command transitions did not always advance it. That mixed the lifetime of an accepted document write with the lifetime of its initiating interface.

The hook exposes a shared UI invocation invalidation operation. Reader command dispatch and non-command overlay transitions invalidate the initiating invocation, while the session owner remains live. Thus a successful native transaction still updates records and rendering for its document, and completion cannot close or refocus a superseding interface. Failure feedback was already limited to the current invocation; final review found that success and duplicate feedback were not. Both are now gated by the same invocation epoch, while accepted record updates remain owner-bound and proceed after UI invalidation. Ordinary completion with the originating Index still active keeps its normal behavior. This covers interface transitions generally, rather than special-casing Search.

Since [PR #11](https://github.com/TodScissorhands/clio/pull/11), this invocation ownership lives in `src/reader/highlightInvocation.ts` (`createHighlightInvocations`): `prepare()` reports `superseded` only when a newer UI action (another prepare, an invalidation or a discard) replaced it, while a document-owner change only invalidates the draft. A request to open the Commands Index is therefore either honoured or replaced by a newer request, never silently dropped.

The extended native test-only delayed-response seam holds the real save result while each reader transitions directly from the Index to Search, or dismisses and reopens the Index. Production and development/StrictMode X11/XTEST runs verify that the newer interface stays open, focused and retains its typed query, while a successful save updates and paints the same document. Delayed failures leave the newer Search intact, preserve existing records and introduce no new paint IDs. Replacement, retirement, stale IPC and focus checks remain in the harness. Physical desktop/Wayland behavior remains untested.

H1B.2 closed both missing EPUB gaps: delayed success followed by Index dismissal/reopening, and delayed failure followed directly by Search. Each was first run independently, then both formats passed in complete extended production and development suites. The latest full runs after the success-feedback ownership correction passed all 23 native groups in production (task-local evidence, not retained) and development/StrictMode (task-local evidence, not retained). The direct Search and reopened Index checks now also assert that stale success or duplicate feedback does not appear. The combined-run diagnosis and each test-only sequencing correction are recorded above; no failure was reclassified as intermittent.

## Commits

H1A/H1A.1: `51efd76` (27 files). H1B, H1B.1 and H1B.2: `7e779d4`. Use `git show --stat` on either commit for the file list.

## Complete gate results

After the success-feedback ownership correction, the complete Bun run passed **1,300 tests across 37 files, zero failures and no skipped tests**, with 8,702 expectations (task-local evidence, not retained). It used a fresh `xvfb-run` display, `GDK_BACKEND=x11`, `GDK_SCALE=1`, `GDK_DPI_SCALE=1`, Wayland/session environment unset, and `CLIO_FOLIATE_REAL_BOOKS` pointing at a task-local corpus directory. Both corpus EPUB checksums were verified before the run.

`bunx tsc --noEmit`, `bun run build`, and `cargo test --manifest-path src-tauri/Cargo.toml` (**33 passed, zero failed/ignored**) also pass after the production hook change. The build retains its existing large-chunk advisory. The Foliate patch dry-run against the clean pinned dependency remains accepted from H1B.1 (task-local evidence, not retained). The H1B.2 native evidence is Linux X11/Xvfb only and does not establish physical hardware, Wayland/niri, IME, assistive technology, or other-OS behavior. Temporary evidence may disappear after cleanup or reboot.
