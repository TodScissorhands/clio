// Drive the palette from consumer scenarios: `:` opens it with the filter focused,
// a sub-list's crumb is its Back control, Escape goes back or closes.
const settleIndex = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
/** The filter is always there once the palette is open; this only lets it settle. */
export async function indexFilter() {
  await settleIndex();
}
// Opening the root Index awaits the highlight capture first, so the palette can
// mount several frames after the click. Wait for it instead of assuming it is there.
export async function indexOpened(limit = 1500) {
  for (let i = 0; i < limit && !document.querySelector(".command-palette"); i++) await settleIndex();
  if (!document.querySelector(".command-palette")) throw new Error("Index never opened");
}
export async function indexBack() {
  const back = document.querySelector<HTMLButtonElement>('[aria-label="Return to parent chooser"]');
  if (!back) throw new Error("Index parent control missing");
  back.click(); await settleIndex(); await indexFilter();
}
export async function indexClose() {
  for (let i = 0; i < 8 && document.querySelector(".command-palette"); i++) {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settleIndex();
  }
  if (document.querySelector(".command-palette")) throw new Error("Index failed to dismiss");
}

// Palette v2 rows carry their command id in data-key; root entries stand for catalog commands.
const STANDS_FOR: Record<string, string[]> = {
  open_document: ["root:open"], search: ["root:search"], goto_page_with_page_number: ["root:page"],
  go_to_contents: ["root:contents"], go_to_chapter: ["root:contents"], show_bookmarks: ["root:marks"], show_highlights: ["root:highlights"],
  document_appearance: ["root:theme"], close_document: ["root:close_tab"], toggle_night_mode: ["root:light_dark"],
  pdf_advanced_appearance: ["advanced"],
};
/** The visible palette row for a command id, if the open list has one. */
export function paletteRow(id: string) {
  const rows = [...document.querySelectorAll<HTMLElement>('.command-list [role="option"]')];
  return [id, ...(STANDS_FOR[id] ?? [])].map(key => rows.find(row => row.dataset.key === key)).find(Boolean);
}
async function typeFilter(text: string) {
  const input = document.querySelector<HTMLInputElement>(".command-filter")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settleIndex();
}
/** Opens the palette with `:` from the focused element (no-op when open). */
export async function indexOpen() {
  if (document.querySelector(".command-filter")) return;
  const target = document.activeElement ?? document.body;
  target.dispatchEvent(new KeyboardEvent("keydown", { key: ":", code: "Semicolon", shiftKey: true, bubbles: true, cancelable: true }));
  target.dispatchEvent(new KeyboardEvent("keyup", { key: ":", code: "Semicolon", shiftKey: true, bubbles: true }));
  await indexOpened();
  for (let i = 0; i < 120 && !document.querySelector(".command-filter"); i++) await settleIndex();
}
/**
 * Runs a reader command by typing its id into the palette and clicking its row,
 * from the open list or else the root. Choices that apply in place leave the
 * palette open; `close` then dismisses it as a person would with Escape.
 */
export async function paletteCommand(id: string, { close = true } = {}) {
  await indexOpen();
  await typeFilter(id);
  if (!paletteRow(id)) {
    while (document.querySelector(".command-crumb")) await indexBack();
    await typeFilter(id);
  }
  const row = paletteRow(id);
  if (!row) throw new Error(`palette command unavailable: ${id}`);
  row.click();
  await settleIndex();
  // A sub-list opens with an empty filter; an in-place choice keeps the typed id.
  if (close && document.querySelector<HTMLInputElement>(".command-filter")?.value === id) await indexClose();
}
