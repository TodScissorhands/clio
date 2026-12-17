import { expect, test } from "bun:test";
import { idleColorEntries, idleScreenEntries, themeName } from "../src/reader/idlePaletteEntries";
import { IDLE_THEMES } from "../src/ambient/idle/options";
import type { IdleScreenSettings } from "../src/settings/globalSettings";

// The palette's idle screen lists (docs/DESIGN.md, Commands and focus).
const steel: IdleScreenSettings = { enabled: true, style: "hair", theme: "steel" };

test("the Idle screen list: the four styles by their library names, Off, then Colors with the theme", () => {
  const rows = idleScreenEntries(steel);
  expect(rows.map(row => row.label)).toEqual(["Living contours", "Streaks", "Hair", "Dense flow", "Off", "Colors"]);
  expect(rows.map(row => row.right)).toEqual([undefined, undefined, undefined, "still", undefined, "Steel"]);
  expect(rows[5]).toMatchObject({ opens: "idle_colors", current: false });
  expect(rows[5]!.settings).toBeUndefined();
  expect(idleScreenEntries({ ...steel, theme: "copper" })[5]!.right).toBe("Copper");
});

test("the current style is marked when the art is on; Off when it is off", () => {
  expect(idleScreenEntries(steel).map(row => row.current)).toEqual([false, false, true, false, false, false]);
  expect(idleScreenEntries({ ...steel, enabled: false }).map(row => row.current)).toEqual([false, false, false, false, true, false]);
});

test("a style turns the art on with that style; Off keeps the style and theme", () => {
  const off = { ...steel, enabled: false };
  expect(idleScreenEntries(off)[1]!.settings).toEqual({ enabled: true, style: "streaks", theme: "steel" });
  expect(idleScreenEntries(off)[3]!.settings).toEqual({ enabled: true, style: "dense", theme: "steel" });
  expect(idleScreenEntries(steel)[4]!.settings).toEqual({ enabled: false, style: "hair", theme: "steel" });
});

test("Colors: the ten themes in order, capitalised, the current one marked; a pick turns the art on", () => {
  const rows = idleColorEntries({ enabled: false, style: "streaks", theme: "bronze" });
  expect(rows.map(row => row.label)).toEqual(IDLE_THEMES.map(themeName));
  expect(rows.map(row => row.label)).toEqual(["Graphite", "Steel", "Titanium", "Bronze", "Aluminum", "Silver", "Platinum", "Gold", "Brass", "Copper"]);
  expect(rows.filter(row => row.current).map(row => row.label)).toEqual(["Bronze"]);
  expect(rows[7]!.settings).toEqual({ enabled: true, style: "streaks", theme: "gold" });
});
