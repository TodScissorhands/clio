// Splits the Bun test files into CI shards so the native WebKitGTK suite can
// run on parallel runners. Every test file lands in exactly one shard, so the
// union of all shards is the same set of files that a bare `bun test` runs.
//
//   bun scripts/test-shards.ts <index> <count>   print shard <index> (1-based)
//   bun scripts/test-shards.ts --check <count>   verify shards cover every file once
//
// Durations are seconds from CI (Verify run 50985513492, 2026-12-22), except
// reader-status, whose EPUB-only case was cut since (measured locally). They only
// balance the shards: a missing or stale entry never drops a file, it is just
// placed with DEFAULT_SECONDS.

const MEASURED_SECONDS: Record<string, number> = {
  "tests/reader-status-runtime.test.ts": 210,
  "tests/reader-command-state-runtime.test.ts": 131,
  "tests/pdf-detail-rendering-runtime.test.ts": 85,
  "tests/workspace-tabs-runtime.test.ts": 77,
  "tests/pdf-zoom-release-runtime.test.ts": 49,
  "tests/epub-preferences-runtime.test.ts": 47,
  "tests/pdf-reading-position-runtime.test.ts": 32,
  "tests/epub-retirement-runtime.test.ts": 25,
  "tests/foliate-runtime.test.ts": 24,
  "tests/reader-feedback.test.ts": 22,
  "tests/reader-command-palette.test.ts": 21,
  "tests/pdf-bookmarks-runtime.test.ts": 18,
  "tests/pdf-search-rendering-runtime.test.ts": 17,
  "tests/pdf-navigation-runtime.test.ts": 12,
  "tests/epub-content-keyboard-native-runtime.test.ts": 12,
  "tests/epub-internal-links-native-runtime.test.ts": 10,
  "tests/pdf-state-purity-runtime.test.ts": 9,
  "tests/pdf-cooperative-rendering-runtime.test.ts": 9,
};
const DEFAULT_SECONDS = 5;

// Bun's default test file patterns.
const TEST_FILE = /(^|\/)[^/]*(\.test|_test|\.spec|_spec)\.(c|m)?(j|t)sx?$/;

function discoverTestFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { stdout: "pipe", stderr: "inherit" });
  if (listed.exitCode !== 0) throw new Error("git ls-files failed");
  return listed.stdout
    .toString()
    .split("\0")
    .filter((path) => path && !path.includes("node_modules/") && TEST_FILE.test(path))
    .sort();
}

// Longest-processing-time-first: deterministic for identical input.
function planShards(files: string[], count: number): string[][] {
  const weight = (file: string) => MEASURED_SECONDS[file] ?? DEFAULT_SECONDS;
  const ordered = [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b));
  const shards = Array.from({ length: count }, () => ({ total: 0, files: [] as string[] }));
  for (const file of ordered) {
    let target = shards[0];
    for (const shard of shards) if (shard.total < target.total) target = shard;
    target.files.push(file);
    target.total += weight(file);
  }
  return shards.map((shard) => shard.files.sort());
}

function parsePositive(value: string | undefined, name: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

const args = process.argv.slice(2);
const files = discoverTestFiles();
if (files.length === 0) throw new Error("No test files found");

if (args[0] === "--check") {
  const count = parsePositive(args[1], "count");
  const assigned = planShards(files, count).flat();
  const unique = new Set(assigned);
  const missing = files.filter((file) => !unique.has(file));
  if (missing.length > 0 || unique.size !== assigned.length || assigned.length !== files.length) {
    throw new Error(`Shard plan does not cover every test file exactly once. Missing: ${missing.join(", ") || "none"}`);
  }
  console.log(`${files.length} test files covered exactly once by ${count} shards.`);
} else {
  const count = parsePositive(args[1], "count");
  const index = parsePositive(args[0], "index");
  if (index > count) throw new Error("index must not exceed count");
  // "./" makes Bun treat each entry as a path, not a substring filter.
  for (const file of planShards(files, count)[index - 1]) console.log(`./${file}`);
}
