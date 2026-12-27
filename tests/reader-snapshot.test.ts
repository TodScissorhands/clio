import { expect, test } from "bun:test";
import { MAX_SNAPSHOT_BYTES, MAX_SNAPSHOT_PAGE, clampIndexState, clampPdfPosition, clampSearchActive, parseReaderSnapshot, parseReaderView, serializeReaderSnapshot } from "../src/reader/snapshot";
import type { ReaderSnapshot } from "../src/reader/snapshot";

const pdf = (): ReaderSnapshot => ({
  version: 1, format: "pdf",
  position: { kind: "pdf", page: 7, offset: 0.25 },
  view: { kind: "pdf", zoom: { mode: "manual", basis: "fit-width", factor: 1.5 }, viewMode: "spread", continuous: true },
  search: { query: "reliable reading", active: 3 },
  index: { screen: "themes", query: "", selected: 2, mode: "filter", history: [{ screen: "commands", query: "document_appearance", index: 4, mode: "filter" }] },
});
const epub = (): ReaderSnapshot => ({
  version: 1, format: "epub",
  position: { kind: "epub", cfi: "epubcfi(/6/4!/4/2/1:0)", cfiModel: "foliate-html-v1" },
  view: { kind: "epub", flow: "continuous" },
});
const mutate = (base: ReaderSnapshot, change: (value: any) => void) => {
  const value = structuredClone(base) as any; change(value); return value;
};

test("PDF and EPUB snapshots round-trip through JSON unchanged", () => {
  for (const snapshot of [pdf(), epub()]) {
    const json = serializeReaderSnapshot(snapshot);
    expect(json).not.toBeNull();
    expect(parseReaderSnapshot(json!)).toEqual(snapshot);
    expect(parseReaderSnapshot(JSON.parse(json!))).toEqual(snapshot);
  }
});

test("an EPUB place keeps its pixels past the passage, or loses only them", () => {
  const past = { offset: -312.5, layout: "[\"scrolled\",1000,676]" };
  const at = (value: unknown) => parseReaderSnapshot(mutate(epub(), v => { v.position.past = value; }))?.position;
  expect(at(past)).toEqual({ ...epub().position, past } as never);
  for (const bad of [null, 3, {}, { offset: "3", layout: "x" }, { offset: Infinity, layout: "x" }, { offset: 3, layout: "x".repeat(2000) }])
    expect(at(bad)).toEqual(epub().position);
});

test("wrong version, format or mismatched sections give null", () => {
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.version = 2; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(pdf(), v => { delete v.version; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.format = "djvu"; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.format = "epub"; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(epub(), v => { v.view = { kind: "pdf", zoom: { mode: "fit-page" }, viewMode: "single", continuous: false }; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(pdf(), v => { delete v.view; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.position.page = Number.NaN; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.view.zoom = { mode: "manual", basis: "fit-height", factor: 1 }; }))).toBeNull();
  for (const input of [null, undefined, 1, "x", "{", [], {}]) expect(parseReaderSnapshot(input)).toBeNull();
});

test("out-of-range numbers are clamped", () => {
  const parsed = parseReaderSnapshot(mutate(pdf(), v => {
    v.position = { kind: "pdf", page: -4.7, offset: 3 };
    v.view.zoom.factor = 40;
    v.search.active = -2;
    v.index.selected = 2.9;
  }))!;
  expect(parsed.position).toEqual({ kind: "pdf", page: 1, offset: 1 });
  expect(parsed.view).toMatchObject({ zoom: { mode: "manual", basis: "fit-width", factor: 3 } });
  expect(parsed.search).toEqual({ query: "reliable reading", active: 0 });
  expect(parsed.index?.selected).toBe(2);
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.view.zoom.factor = 0.01; })))
    .toMatchObject({ view: { zoom: { factor: 0.5 } } });
});

test("unknown fields are dropped and invalid optional sections are omitted", () => {
  const parsed = parseReaderSnapshot(mutate(pdf(), v => {
    v.extra = { nested: true }; v.position.extra = 1; v.view.extra = "x";
    v.search = { query: 42, active: 0 };
    v.index.history = [{ screen: "commands", query: "", index: 0, mode: "visual" }];
  }))!;
  expect(parsed).toEqual({ version: 1, format: "pdf", position: { kind: "pdf", page: 7, offset: 0.25 }, view: pdf().view });
  expect(Object.keys(parsed)).not.toContain("extra");
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.index.history = Array.from({ length: 17 }, () => v.index.history[0]); })))
    .not.toHaveProperty("index");
});

test("snapshots over the size limit are rejected", () => {
  const big = mutate(epub(), v => { v.padding = "x".repeat(MAX_SNAPSHOT_BYTES); });
  expect(parseReaderSnapshot(big)).toBeNull();
  expect(parseReaderSnapshot(JSON.stringify(big))).toBeNull();
  // Long strings in kept fields are refused per field before the total limit.
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.search.query = "q".repeat(2000); }))).not.toHaveProperty("search");
  const cyclic: any = epub(); cyclic.self = cyclic;
  expect(parseReaderSnapshot(cyclic)).toBeNull();
});

test("path, session and lease fields reject the whole snapshot at any depth", () => {
  for (const change of [
    (v: any) => { v.path = "/home/user/book.pdf"; },
    (v: any) => { v.canonicalPath = "/book.epub"; },
    (v: any) => { v.position.sessionId = "3"; },
    (v: any) => { v.view.nativeId = "epub-1"; },
    (v: any) => { v.search = { query: "q", active: 0, lease: "pdf:1" }; },
    (v: any) => { v.index = { ...pdf().index, history: [{ ...pdf().index!.history[0], url: "file:///x" }] }; },
  ]) expect(parseReaderSnapshot(mutate(epub(), change))).toBeNull();
});

test("EPUB positions need a saved-location CFI and the Foliate CFI model", () => {
  for (const cfi of ["", "epubcfi()", "/6/4!/4", "javascript:alert(1)", "epubcfi(/6/4) trailing"])
    expect(parseReaderSnapshot(mutate(epub(), v => { v.position.cfi = cfi; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(epub(), v => { delete v.position.cfiModel; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(epub(), v => { v.position.cfiModel = "epubjs-v0"; }))).toBeNull();
  expect(parseReaderSnapshot(mutate(epub(), v => { v.position.cfi = `epubcfi(/6/${"4".repeat(2000)})`; }))).toBeNull();
});

test("page is capped at the Rust store's u32 range", () => {
  expect(MAX_SNAPSHOT_PAGE).toBe(4294967295);
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.position.page = 2 ** 40; }))?.position).toEqual({ kind: "pdf", page: MAX_SNAPSHOT_PAGE, offset: 0.25 });
  expect(parseReaderSnapshot(mutate(pdf(), v => { v.position.page = MAX_SNAPSHOT_PAGE; }))?.position).toMatchObject({ page: MAX_SNAPSHOT_PAGE });
});

test("search: null and index: null are dropped, not fatal", () => {
  const parsed = parseReaderSnapshot(mutate(pdf(), v => { v.search = null; v.index = null; }));
  expect(parsed).toEqual({ version: 1, format: "pdf", position: pdf().position, view: pdf().view });
  expect(parsed).not.toHaveProperty("search");
  expect(parsed).not.toHaveProperty("index");
});

test("restore-side clamps: page to the document, active match to the rerun", () => {
  expect(clampPdfPosition({ page: 999, offset: 0.4 }, 12)).toEqual({ page: 12, offset: 0.4 });
  expect(clampPdfPosition({ page: 0, offset: -1 }, 12)).toEqual({ page: 1, offset: 0 });
  expect(clampPdfPosition({ page: 5, offset: 0.5 }, 0)).toEqual({ page: 1, offset: 0.5 });
  expect(clampSearchActive(3, 10)).toBe(3);
  expect(clampSearchActive(30, 10)).toBe(9);
  expect(clampSearchActive(4, 0)).toBe(0);
});

test("restore-side clamps: Index screens and rows", () => {
  const reader = { root: "commands", screens: ["themes", "marks"], rows: (screen: string) => ({ commands: 20, themes: 3, marks: 0 } as Record<string, number>)[screen] ?? 0 };
  const index = pdf().index!;
  expect(clampIndexState({ ...index, selected: 9 }, reader)).toEqual({ ...index, selected: 2 });
  expect(clampIndexState({ ...index, screen: "marks", selected: 4 }, reader).selected).toBe(0);
  expect(clampIndexState({ ...index, history: [{ ...index.history[0]!, index: 50 }, { screen: "gone", query: "", index: 1, mode: "filter" }] }, reader).history)
    .toEqual([{ ...index.history[0]!, index: 19 }]);
  expect(clampIndexState({ ...index, screen: "removed-screen" }, reader))
    .toEqual({ screen: "commands", query: "", selected: 0, mode: "filter", history: [] });
});

test("a book's saved view is read by itself: old, damaged or unknown ones are the default", () => {
  expect(parseReaderView("pdf", { kind: "pdf", zoom: { mode: "fit-width" }, viewMode: "single", continuous: true }))
    .toEqual({ kind: "pdf", zoom: { mode: "fit-width" }, viewMode: "single", continuous: true });
  expect(parseReaderView("epub", { kind: "epub", flow: "continuous" })).toEqual({ kind: "epub", flow: "continuous" });
  for (const input of [undefined, null, "", 1, [], {}, { kind: "pdf" }, { kind: "pdf", zoom: { mode: "fit-moon" }, viewMode: "single", continuous: false },
    { kind: "pdf", zoom: { mode: "fit-page" }, viewMode: "triple", continuous: false }, { kind: "pdf", zoom: { mode: "manual", basis: "fit-page", factor: "2" }, viewMode: "single", continuous: false },
    { kind: "pdf", zoom: { mode: "manual", basis: "fit-page", factor: -4 }, viewMode: "single", continuous: true },
    { kind: "epub", flow: "continuous" }]) expect(parseReaderView("pdf", input)).toBeNull();
  for (const input of [undefined, null, { kind: "epub" }, { kind: "epub", flow: "sideways" }, { kind: "pdf", zoom: { mode: "fit-page" }, viewMode: "single", continuous: false }]) {
    expect(parseReaderView("epub", input)).toBeNull();
  }
});
