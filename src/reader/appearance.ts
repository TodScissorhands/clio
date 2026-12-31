export const DOCUMENT_THEMES = [
  { id: "original", label: "Original", background: null, foreground: null },
  { id: "light", label: "Light", background: "#FFFFFF", foreground: "#202124" },
  { id: "dark", label: "Dark", background: "#1E1E1E", foreground: "#E6E6E6" },
  { id: "sepia", label: "Tan", background: "#E3CDA6", foreground: "#3B2C20" },
  { id: "umber", label: "Umber", background: "#241C16", foreground: "#D3C0A2" },
  { id: "zathura-dark", label: "Zathura Dark", background: "#14161B", foreground: "#DCD7BA" },
] as const;

export type ReaderThemeId = (typeof DOCUMENT_THEMES)[number]["id"];

/**
 * Themes that are gone, and the Sepia that Tan replaced (it keeps the id `sepia`), which saved settings can still hold, and the
 * theme that stands in for each. `src-tauri/src/settings.rs` applies the same.
 */
export const PAST_THEMES: readonly { id: string; background: string; foreground: string; now: Exclude<ReaderThemeId, "original"> }[] = [
  { id: "gruvbox-dark", background: "#282828", foreground: "#EBDBB2", now: "umber" },
  { id: "solarized-dark", background: "#002B36", foreground: "#839496", now: "dark" },
  { id: "rose-pine-dawn", background: "#FAF4ED", foreground: "#575279", now: "sepia" },
  { id: "sepia", background: "#FBF0D9", foreground: "#3C3836", now: "sepia" },
];
