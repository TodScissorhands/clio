/**
 * The palette's idle screen lists (docs/DESIGN.md, Commands and focus): the
 * styles, Off and Colors, then the five metal themes. Pure: each entry says
 * what it shows and the settings it saves (or the list it opens); the reader
 * runs it with persistIdleSettings. Names come from the idle library.
 */
import { IDLE_LIBRARY, IDLE_THEMES } from "../ambient/idle/options";
import type { IdleScreenSettings } from "../settings/globalSettings";

export type IdlePaletteEntry = {
  key: string;
  label: string;
  /** Dim on the right: `still`, or the current theme on the Colors row. */
  right?: string;
  current: boolean;
  /** Saved when the row runs; absent on Colors, which opens a list. */
  settings?: IdleScreenSettings;
  opens?: "idle_colors";
};

/** A theme id as the lists show it: `steel` → `Steel`. */
export function themeName(theme: string): string {
  return theme.charAt(0).toUpperCase() + theme.slice(1);
}

/** The Idle screen list: the three styles, Off and Colors, the current one marked. */
export function idleScreenEntries(settings: IdleScreenSettings): IdlePaletteEntry[] {
  return [
    ...IDLE_LIBRARY.map(style => ({
      key: `idle:${style.id}`, label: style.name, right: style.group === "Still" ? "still" : undefined,
      current: settings.enabled && settings.style === style.id,
      settings: { ...settings, style: style.id, enabled: true },
    })),
    { key: "idle:off", label: "Off", current: !settings.enabled, settings: { ...settings, enabled: false } },
    { key: "idle:colors", label: "Colors", right: themeName(settings.theme), current: false, opens: "idle_colors" },
  ];
}

/** The Colors list: the five metal themes in order; picking one also turns the art on. */
export function idleColorEntries(settings: IdleScreenSettings): IdlePaletteEntry[] {
  return IDLE_THEMES.map(theme => ({
    key: `idle-theme:${theme}`, label: themeName(theme), current: settings.theme === theme,
    settings: { ...settings, theme, enabled: true },
  }));
}
