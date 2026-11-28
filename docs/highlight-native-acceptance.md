# H1A.1 reader ownership and native acceptance

This extends [the H1A foundation](highlight-anchoring.md). The storage schema, native command authorization, publication CSP/sandbox, and search renderer remain unchanged. There is no persistent painting, selection watcher, automatic creation, shortcut, or debug UI.

## Reader ownership

PDF creates one highlight session for the committed PDF/task, bookmark lease and committed acquisition generation. It reads the current page layers on each operation. Failed acquisition leaves the committed owner intact; replacement, close and effect cleanup invalidate the previous session. The existing outgoing-lease retirement barrier runs before native transactions. A closing reader cannot start or complete anchor work.

EPUB creates its session after Foliate readiness, bound to the owned publication, Book and View. Capture accepts exactly one selected Document from the existing live-Document registrar and checks it again after deferred work. Section replacement does not replace the Book-scoped owner. Close intent and effect cleanup retire the session. Resolution of an unloaded section uses the existing sanitized canonical document without navigating.

The shared session checks owner identity before and after asynchronous capture/resolution. A native authorization-only action verifies that an external retirement has not already revoked the lease; add/list use the existing native APIs. Authorization-only checks do not read or repair the highlights file, so malformed storage cannot prevent capture followed by the existing explicit-add recovery. This is an additional action on the same commands, not a new capability or schema. A stale response is discarded. As with bookmarks, a transaction authorized before retirement may finish for its original canonical document while retirement waits. Captured drafts belong to their session; another session cannot add them. No guard depends only on component mount state.

## Native test method

`tests/fixtures/run-highlight-native.ts` builds a disposable production bundle and a temporary Tauri binary from the actual native sources. Observation transforms expose reader-owned session references only in that bundle. A native observer polls test state in the trusted top-level WebViews; it does not execute scripts in publication frames. Test orchestration is a filesystem spool, so the EPUB CSP and all Tauri capabilities remain unchanged. All highlight operations use the real native session-authorized commands and a temporary app-data profile.

The runner requires an explicit `CLIO_NATIVE_DISPLAY` matching `DISPLAY`; it never selects the host display as fallback. XTEST through `xdotool` supplies native drag-selection and Ctrl+C, and GTK reads the actual clipboard. These are automated native-input results, not human physical-hardware or accessibility certification. The driver measures geometry using DOM Ranges but never uses Selection.addRange or synthetic input events to establish selection.

For this task Xvfb ran on `:2`, outside the active niri display. No active-desktop pointer, keyboard or focus interaction was used. Xvfb was extracted from a distribution package into a task-owned temporary directory; no system package or repository dependency was installed.

Run on an explicitly authorized or isolated X11 display:

```sh
DISPLAY="$CLIO_NATIVE_DISPLAY" GDK_BACKEND=x11 GDK_SCALE=1 GDK_DPI_SCALE=1 \
  bun tests/fixtures/run-highlight-native.ts
DISPLAY="$CLIO_NATIVE_DISPLAY" CLIO_ANCHOR_REACT_MODE=development \
  GDK_BACKEND=x11 GDK_SCALE=1 GDK_DPI_SCALE=1 \
  bun tests/fixtures/run-highlight-native.ts
```

The development React build exercises actual StrictMode effect replay without a development-server bootstrap in the restricted EPUB window. Both builds explicitly remount the actual App/reader while anchor resolution is pending, then reopen the native document.

## Demonstrated behavior

- PDF native drag spans two extracted text-layer items. Clipboard text matches the Selection; capture preserves text and both boundary nodes/offsets. Capture → native add → close → reopen → list → resolve succeeds with the same record ID and canonical key.
- PDF resolution survives zoom, spread/continuous layout, page-view reset and actual text-layer recreation. Close/remount/replacement rejects outstanding and retained old session handles. Rapid replacement and invalid replacement retaining the existing reader pass.
- EPUB native drag/copy and unchanged capture pass inside the sandboxed publication in paged and continuous layouts. Resolution survives typography changes, section unload/reload and a fresh native EPUB session. Reopening lists and resolves the original saved record; the new window cannot use the retired session ID.
- PDF and EPUB records coexist in one real highlights store. A future-version opaque record inserted by the test survives later operations. Changed anchors are rejected.
- PDF normal search paints the existing overlay; anchor resolution preserves its element count and scroll position. EPUB normal publication search runs through its existing controller; resolution preserves search location, top-level focus and the current publication selection. No additional router or navigation is introduced.

Development native evidence: `/tmp/clio-h1a1-native-MR6hbs`. Final production native evidence: `/tmp/clio-h1a1-native-WrMUIM`. Both passed nine scenario groups; the final production run compares exact clipboard strings without trimming. These task-temporary evidence paths are not durable repository artifacts. The reproducible harness and fixture sources are retained in the repository; generated native instrumentation and test processes are removed.

## Limits

This verifies Linux Tauri/WebKitGTK through native X11 input on Xvfb, not native Wayland input, every desktop scale, human mouse/keyboard hardware, or assistive technology. The documented content-focused EPUB keyboard and hyperlink limitations remain unchanged. This task does not accept or fix those platform issues.

Search itself may navigate as it already does; anchor operations do not. Anchor capture still rejects unsupported/unverified mappings and cross-section EPUB selections. Source edits invalidate digest-guarded anchors rather than triggering speculative relocation. Persistent rendering and creation controls remain H1B work.

## H1A.1 files and worktree

Reader ownership changes are in `src/reader/PdfReader.tsx`, `src/epub/FoliateReader.tsx` and the new `src/reader/highlightSession.ts`. Native authorization-only checks extend `src/platform/highlights.ts` and the existing PDF/EPUB session handlers. The new ownership tests and native driver/observer/runner live under `tests`; this report and the H1A report link document the acceptance boundary. Other worktree entries below are the preserved uncommitted H1A foundation.

```text
 M src-tauri/build.rs
 M src-tauri/capabilities/default.json
 M src-tauri/capabilities/epub-reader.json
 M src-tauri/src/bookmarks.rs
 M src-tauri/src/epub_session.rs
 M src-tauri/src/lib.rs
 M src-tauri/src/pdf_bookmarks.rs
 M src/epub/FoliateReader.tsx
 M src/reader/PdfReader.tsx
?? docs/highlight-anchoring.md
?? docs/highlight-native-acceptance.md
?? src-tauri/permissions/autogenerated/epub_highlights.toml
?? src-tauri/permissions/autogenerated/pdf_highlights.toml
?? src-tauri/src/highlights.rs
?? src/epub/selectionAnchors.ts
?? src/pdf/selectionAnchors.ts
?? src/platform/highlights.ts
?? src/reader/highlightAnchors.ts
?? src/reader/highlightSession.ts
?? tests/fixtures/highlight-anchors-runtime.html
?? tests/fixtures/highlight-anchors-runtime.ts
?? tests/fixtures/highlight-native-driver.ts
?? tests/fixtures/highlight-native-observer.rs
?? tests/fixtures/run-highlight-native.ts
?? tests/highlight-anchors-runtime.test.ts
?? tests/highlight-anchors.test.ts
?? tests/highlight-session.test.ts
```

Nothing is staged, committed or pushed. `report.txt` has not been opened or changed.

## Final H1A acceptance gate

The finalized isolated Linux run passed 1,298 Bun tests across 37 files, with zero failures and no skips. TypeScript, production build, all 33 Rust tests and whitespace checks passed. The real-book corpus was checksum verified. The earlier palette failure remains an unexplained intermittent observation, not a claimed fix. The worktree listing above is the pre-commit snapshot.
