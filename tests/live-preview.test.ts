import { afterEach, expect, test } from "bun:test";
import { PREVIEW_LIST_KEYS, previewList, shownIn } from "../src/reader/livePreview";
import { currentIdlePreview, currentIdleSettings, initGlobalSettings, persistIdleSettings, previewIdleSettings, resetGlobalSettingsForTests, settledSettingsSavesForTests, shownIdleSettings, subscribeIdleSettings, subscribeShownIdleSettings } from "../src/settings/globalSettings";
import { hueOnScreen } from "../src/workspace/bookTint";

afterEach(resetGlobalSettingsForTests);

test("only the Theme, Idle screen and Colors lists preview", () => {
  for (const screen of ["theme", "idle", "idle_colors"]) expect(previewList(true, screen, "")).not.toBeNull();
  for (const screen of ["root", "size", "view", "advanced", "contents", "marks", "highlights", "epub_window", "preferences", "preference-field"]) expect(previewList(true, screen, "")).toBeNull();
  expect(PREVIEW_LIST_KEYS).toBe("↵ keep · esc put back");
});

test("a choice shows only in the list it was shown in: every way out puts the saved one back", () => {
  const shown = { list: previewList(true, "theme", "")!, value: "sepia" };
  expect(shownIn(shown, previewList(true, "theme", ""))).toBe("sepia");
  // Closed, or its tab left.
  expect(shownIn(shown, previewList(false, "theme", ""))).toBeNull();
  // Back to the root, or on into Advanced colors.
  expect(shownIn(shown, previewList(true, "root", ""))).toBeNull();
  expect(shownIn(shown, previewList(true, "advanced", ""))).toBeNull();
  // A filter typed.
  expect(shownIn(shown, previewList(true, "theme", "d"))).toBeNull();
  expect(shownIn(null, previewList(true, "theme", ""))).toBeNull();
});

test("an idle preview is shown, never saved, and ends with a save", async () => {
  const sent: unknown[] = [];
  await initGlobalSettings(async (command, args) => { if (command === "save_settings") sent.push(args); return {}; });
  await settledSettingsSavesForTests();
  sent.length = 0;
  const saved = currentIdleSettings();
  let changes = 0, savedChanges = 0;
  const stop = [subscribeShownIdleSettings(() => { changes += 1; }), subscribeIdleSettings(() => { savedChanges += 1; })];
  previewIdleSettings({ settings: { ...saved, theme: "bronze" }, metal: true });
  expect(shownIdleSettings().theme).toBe("bronze");
  expect(currentIdleSettings()).toEqual(saved);
  previewIdleSettings(null);
  expect(shownIdleSettings()).toEqual(saved);
  await settledSettingsSavesForTests();
  expect([changes, savedChanges, sent.length]).toEqual([2, 0, 0]);
  previewIdleSettings({ settings: { ...saved, theme: "bronze" }, metal: true });
  persistIdleSettings({ ...saved, theme: "bronze" });
  await settledSettingsSavesForTests();
  expect(currentIdlePreview()).toBeNull();
  expect(currentIdleSettings().theme).toBe("bronze");
  expect(sent.length).toBe(1);
  for (const off of stop) off();
});

test("the chrome's colour changes with the page, once", () => {
  const hues = new Map<number, number | null>([[1, 30], [2, null]]);
  expect(hueOnScreen({ id: 1, drawn: true }, hues, 200)).toBe(30);
  expect(hueOnScreen({ id: 2, drawn: true }, hues, 200)).toBeNull();
  expect(hueOnScreen({ id: null, drawn: true }, hues, 200)).toBeNull();
  // The next page is not drawn yet, or its colour is still worked out: the colour before it stays.
  expect(hueOnScreen({ id: 1, drawn: false }, hues, 200)).toBe(200);
  expect(hueOnScreen({ id: 3, drawn: true }, hues, 200)).toBe(200);
});
