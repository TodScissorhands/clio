import type { ReaderCommand } from "./interactions";

/** Index modes of the earlier palette, kept for snapshots (8D, deferred). */
export type IndexMode = "normal" | "filter" | "command";
export function commandAlias(command: ReaderCommand): string {
  const aliases: Record<string, string> = {
    highlight_selection: "highlight", show_bookmarks: "marks", show_highlights: "highlights", show_tabs: "tabs", open_document: "open", close_document: "close", search: "search", go_to_chapter: "chapter",
    goto_page_with_page_number: "page", document_appearance: "theme", epub_reading_preferences: "typography",
    show_links: "links", look_up_word: "define", fit_to_page_width: "fit width", go_to_contents: "contents", history_back: "back", history_forward: "forward",
  };
  if (command.key === "index-layout") return "layout";
  if (command.key === "index-page-layout") return "page layout";
  if (command.id.startsWith("theme_")) return `theme ${command.id.slice(6).replace(/_/g, " ").replace(/ dark$/, "")}`;
  return aliases[command.id] ?? command.id.replace(/_/g, " ");
}
/** Every authored alias, the first being `commandAlias`. */
export function commandAliases(command: ReaderCommand): string[] {
  const more: Partial<Record<ReaderCommand["id"], string[]>> = { show_links: ["hints", "footnote", "endnote"], look_up_word: ["dictionary", "definition", "meaning"], toggle_recolor: ["toggle document theme"], theme_sepia: ["sepia"] };
  return [commandAlias(command), ...more[command.id] ?? []];
}
export function commandLineMatches(query: string, catalog: ReaderCommand[]): ReaderCommand[] {
  const raw = query.trim().toLowerCase().replace(/\s+/g, " ");
  const text = raw === "bookmarks" ? "marks" : raw === "toc" ? "contents" : raw;
  let exact = catalog.filter(command => commandAliases(command).includes(text));
  // EPUB contents are its chapter list.
  if (!exact.length && text === "contents") exact = catalog.filter(command => commandAlias(command) === "chapter");
  return exact.length ? exact : catalog.filter(command => commandAliases(command).some(alias => alias.startsWith(text)));
}
export function moveIndex(commands: ReaderCommand[], index: number, distance: number): number {
  const enabled = commands.flatMap((command, i) => command.disabled ? [] : [i]);
  if (!enabled.length) return 0;
  const current = enabled.indexOf(index);
  return enabled[((current < 0 ? (distance > 0 ? -1 : 0) : current) + distance % enabled.length + enabled.length) % enabled.length]!;
}
