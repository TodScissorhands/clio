/**
 * The highlight colours, in key order: `1` to `5` (docs/DESIGN.md). Mirrors
 * COLORS in src-tauri/src/highlights.rs. How strongly they show on a page is
 * the theme's (getHighlightAppearance), one strength for all five.
 */
export const HIGHLIGHT_COLORS = ["yellow", "green", "blue", "red", "purple"] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export const HIGHLIGHT_HEX: Record<HighlightColor, string> = {
  yellow: "#E5B94A", green: "#3FB24A", blue: "#2F8FF0", red: "#F0432F", purple: "#C04BE0",
};

/** A record's colour. One from before colours, or with a later version's colour, is yellow; its saved value stays. */
export function highlightColor(record: { color?: unknown }): HighlightColor {
  return HIGHLIGHT_COLORS.find(color => color === record.color) ?? "yellow";
}

/** The colour `step` places after this one, in key order, wrapping. */
export function nextHighlightColor(color: HighlightColor, step: 1 | -1): HighlightColor {
  const count = HIGHLIGHT_COLORS.length;
  return HIGHLIGHT_COLORS[(HIGHLIGHT_COLORS.indexOf(color) + step + count) % count]!;
}

/** What a reader command highlights in: a colour, null for the last one used (`H`), undefined for any other command. */
export function highlightCommandColor(command: string): HighlightColor | null | undefined {
  if (command === "highlight_selection") return null;
  return HIGHLIGHT_COLORS.find(color => command === `highlight_${color}`);
}
