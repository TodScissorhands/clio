# Working rules for AI sessions

[AGENTS.md](../AGENTS.md) is the source of truth for engineering, security, verification and preservation rules. Read it first; this file only adds what it does not cover. Orientation: [PROJECT.md](../docs/development/PROJECT.md), then [CURRENT-STATE.md](../docs/development/CURRENT-STATE.md).

## Local testing

- Run locally: `bun run typecheck` (application and tests), `bun run build`, `cargo test --manifest-path src-tauri/Cargo.toml`, `git diff --check`, plus only the test files you touched.
- Run touched Bun tests under Xvfb only, for example `GDK_SCALE=1 GDK_DPI_SCALE=1 xvfb-run -a bun test tests/<file>.test.ts`. Confirm the run is isolated (its own `DISPLAY`, Wayland variables unset) before trusting it.
- Never run bare `bun test`, and never run tests or the app against the host display.
- Leave the complete suite to CI, which runs `xvfb-run -a bash scripts/test-webkit-required.sh`. AGENTS.md lists the complete gate for PR acceptance.
- Stop every process you start; leave no Xvfb, compositor or app instance behind. Do not touch processes or displays owned by other sessions.
- Throwaway probes and evidence go in the session scratchpad, never in the repository.
- Before handing over any change a reader can see, run the reader walk for PDF and EPUB, open both sheets, and compare them. Report every flag and every difference between the two, fixed or not. Add a step for each new key or screen. A gap the owner finds by hand becomes a new step.

## Typography

- All app chrome uses the chrome font tokens `--clio-chrome-font` and `--clio-chrome-size` (`src/index.css`; [DESIGN.md](../docs/DESIGN.md#typography)). Never add a new `font-family` or chrome font size. Book content (PDF pages, EPUB text) keeps its own fonts.
- Clio's chrome font tokens ([DESIGN.md](../docs/DESIGN.md#typography)) take precedence over any design-skill or plugin advice on fonts.

## Approval gates

- No commit, push, pull request or merge without explicit approval in the current task. Merging is the owner's decision.
- Ask before any manual run of the real app.
- Approval of a document or plan is not approval to implement it.
- Report git status at the end of a task.

## Repository hygiene

- Never open, modify, stage or commit `report.txt`. Preserve the untracked `.agents/` directory.
- Stage explicit files only and run `git diff --cached --check`.
- Branch from a freshly fetched `origin/master`.
- Work only in this worktree. The Workspace and Motion worktrees belong to their own sessions ([PROJECT.md](../docs/development/PROJECT.md#workstreams-and-worktrees)); do not merge `master` into their branches.
- Update [CURRENT-STATE.md](../docs/development/CURRENT-STATE.md) in any PR that changes what works, a known gap or a roadmap item.
