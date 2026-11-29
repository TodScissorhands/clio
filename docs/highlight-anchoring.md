# H1A selection-anchor foundation

[H1B explicit creation and rendering](highlight-rendering.md) builds on this committed foundation; the original foundation-only scope below remains historical.

The original H1A evidence and status below are historical. [H1A.1 reader integration and native acceptance](highlight-native-acceptance.md) supersedes the reader-integration and native-selection gaps described here.

The exported PDF/EPUB adapters capture and resolve selections without painting, changing selection, navigating, or moving focus. They require an owner predicate supplied by the reader; callers must bind it to the current document/session, not merely component mount state. The native add/list API is callable by future UI and tests. No selection watcher, shortcut, product creation control, or persistent highlight renderer is installed.

## Contract and identity

`HighlightRecord` version 1 contains a stable native-generated ID, excerpt, anchor and creation time in Unix milliseconds. `highlights.json` has `{version:1, documents:{canonicalPath: records[]}}`. Native authorization derives the canonical path from the existing PDF bookmark lease or committed EPUB session. Browser-opened documents have no persistent identity. Validation digests detect source changes; they are not document identifiers.

PDF `pdf-text-offset-v1` segments store one-based page, half-open UTF-16 offsets into concatenated unnormalized extraction items, exact source text, 32-unit prefix/suffix context and SHA-256 of the page text. No geometry, DOM identity, bookmark offsets, inferred spaces or normalized search text is persisted. Empty extraction is unavailable. Contiguous multi-page ranges can be represented, but all intervening layers and text must be available and validated. Capture rejects an empty segment rather than silently dropping a selected page.

EPUB `epub-cfi-range-v1` stores a Foliate range CFI, `foliate-html-v1`, exact range text and SHA-256 of canonical sanitized body element structure/text. Presentation attributes are excluded. Both canonical and live trees must agree. One section is supported; selections across Documents are unavailable. CFI generation/resolution uses the installed Foliate API, including empty relative range starts.

Resolution fails closed. Changed digests, invalid boundaries, mismatched quotes, missing layers, unrecognized models and retired owners do not return ranges. Repeated passages are distinguished by coordinates; no first-match or fuzzy quote fallback is attempted. A source edit can make a previously valid record unavailable even when the selected words remain unchanged. Unsupported records remain stored.

## Persistence and security

`pdf_highlights` and `epub_highlights` accept `sessionId`, `action` (`add` or `list`) and an optional `{excerpt,anchor}` draft. They generate record IDs/timestamps natively and return `{records,changed,warning}`. The frontend wrapper discards stale responses; an operation already authorized natively may finish before retirement, under the authorization lock. There is no caller-controlled document path.

A feature-owned mutex serializes storage. Unknown JSON fields and records survive transactions. Writes reuse bookmark atomic replacement and sync behavior. Malformed JSON remains untouched on list; add validates the draft first, preserves verified original bytes in an exclusive synced corrupt sibling, then replaces storage. Unsupported versions and filesystem failures remain errors. There is no cross-process lock or new Windows durability claim.

EPUB capabilities remain limited to its own session. Publication scripts, CSP, sandbox, focus policy and rendering engine are unchanged. Existing PDF lease retirement barriers also guard this API.

## Evidence and remaining acceptance

The dedicated WebKitGTK fixture runs actual PDF.js TextLayer rendering and Foliate sessions with generated real PDF/EPUB files. With `CLIO_FOLIATE_REAL_BOOKS` supplied, the same anchor capture/reflow/reopen checks also run on the checksum-verified Alice and Pride EPUB corpus. Both corpus publications passed in this task. It checks PDF multi-item capture, original selection preservation, range resolution after layer recreation at another scale, fresh PDF reopening, cross-page capture/resolution and missing-page rejection, quote rejection and retired-owner rejection. It checks EPUB selection capture, typography/flow change, fresh-session reopening and owner retirement. Unit tests cover Unicode offsets, changed source, malformed/versioned records and Foliate empty-start range syntax. Rust storage tests cover unknown data, reopening and malformed-byte recovery. Native authorization tests reject wrong-window, uncommitted and retired sessions.

These are programmatic DOM selection tests in a native WebKitGTK widget. They do **not** establish physical drag-selection or clipboard delivery in Tauri, full application replacement/effect replay, search overlay coexistence, all publication structures, broader real-book compatibility or accessibility acceptance. No complete H1A acceptance claim is made until those checks pass. Existing sandbox-related content input limitations remain unresolved.

H1B should first exercise these adapters through real reader ownership and explicit creation intent, including native selection/copy and authorization races. Then add non-intercepting persistent rendering, recomputing geometry after renderer events separately from search overlays. Keep editing/recovery across changed publications and EPUB section composition separately scoped. Do not enable automatic persistence based on suppressed publication selection events.

## Changed files

The final task-owned file inventory (unstaged) is:

```text
 M src-tauri/build.rs
 M src-tauri/capabilities/default.json
 M src-tauri/capabilities/epub-reader.json
 M src-tauri/src/bookmarks.rs
 M src-tauri/src/epub_session.rs
 M src-tauri/src/lib.rs
 M src-tauri/src/pdf_bookmarks.rs
?? docs/highlight-anchoring.md
?? src-tauri/permissions/autogenerated/epub_highlights.toml
?? src-tauri/permissions/autogenerated/pdf_highlights.toml
?? src-tauri/src/highlights.rs
?? src/epub/selectionAnchors.ts
?? src/pdf/selectionAnchors.ts
?? src/platform/highlights.ts
?? src/reader/highlightAnchors.ts
?? tests/fixtures/highlight-anchors-runtime.html
?? tests/fixtures/highlight-anchors-runtime.ts
?? tests/highlight-anchors-runtime.test.ts
?? tests/highlight-anchors.test.ts
```

## Verification results for this task

- `GDK_SCALE=1 GDK_DPI_SCALE=1 bun test`: 1,293 passed, 2 failed, no skips, 885.82 seconds. Palette native context-click input failed; Foliate positions failed because `CLIO_FOLIATE_REAL_BOOKS` was unset. This full invocation is not reported as green.
- Provisioned both pinned EPUBs with the repository script; both SHA-256 checks passed. With that environment supplied, `tests/foliate-runtime.test.ts`: 2 passed, 0 failed. The H1A focused tests with both real EPUBs: 5 passed, 0 failed.
- Standalone palette retry: 1 passed, 0 failed. The initial native-input failure was intermittent in these runs; no keyboard/focus changes were made.
- `bunx tsc --noEmit`, `bun run build`, `cargo test --manifest-path src-tauri/Cargo.toml` (33 passed, no ignored tests), `git diff --check`, and `git diff --cached --check` passed. Build retains the existing large-chunk warning.
- Final Git status: 7 modified files and 12 untracked task-owned files, listed above; nothing staged. No commits or pushes. `report.txt` was not accessed or changed.

The fixtures establish range resolution with actual renderer implementations, including the two real EPUB publications. Physical Tauri drag-selection/clipboard behavior, direct coexistence with search overlays, and complete reader-owned end-to-end highlight persistence/replacement remain acceptance work. Exported adapters require a correct owner guard; H1B must integrate and test that binding before exposing highlight creation. Native storage authorization itself is implemented and tested. No automatic persistence or persistent painting is enabled.
