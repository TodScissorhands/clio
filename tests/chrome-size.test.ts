import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  adoptChromeSize, changeChromeSize, currentChromeSize, initGlobalSettings, normalizeChromeSettings, normalizeChromeSize,
  persistChromeSize, resetGlobalSettingsForTests, settledSettingsSavesForTests, stepChromeSize, subscribeChromeSize,
} from "../src/settings/globalSettings";
import { resolveChromeSizeKey, resolvePdfControlCommand } from "../src/reader/interactions";

const key = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });

beforeEach(resetGlobalSettingsForTests);
afterEach(resetGlobalSettingsForTests);

describe("chrome size keys", () => {
  test("Ctrl+Shift+= and Ctrl+Shift+- step, Ctrl+Shift+0 resets", () => {
    expect(resolveChromeSizeKey(key({ ctrlKey: true, shiftKey: true, key: "+", code: "Equal" }))).toBe(1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, shiftKey: true, key: "_", code: "Minus" }))).toBe(-1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, shiftKey: true, key: ")", code: "Digit0" }))).toBe(0);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, key: "=", code: "Equal" }))).toBeNull();
    expect(resolveChromeSizeKey(key({ ctrlKey: true, shiftKey: true, altKey: true, code: "Equal" }))).toBeNull();
  });
  test("Ctrl+= and Ctrl+- stay book zoom; the Shift chords no longer zoom", () => {
    expect(resolvePdfControlCommand(key({ ctrlKey: true, key: "=", code: "Equal" }))).toBe("zoom_in");
    expect(resolvePdfControlCommand(key({ ctrlKey: true, key: "-", code: "Minus" }))).toBe("zoom_out");
    expect(resolvePdfControlCommand(key({ ctrlKey: true, key: "+", code: "NumpadAdd" }))).toBe("zoom_in");
    expect(resolvePdfControlCommand(key({ ctrlKey: true, shiftKey: true, key: "+", code: "Equal" }))).toBeNull();
  });
  test("steps go 11, 12, 13, 14, 16 and clamp at both ends", () => {
    expect([11, 12, 13, 14].map(size => stepChromeSize(size, 1))).toEqual([12, 13, 14, 16]);
    expect(stepChromeSize(16, 1)).toBe(16);
    expect(stepChromeSize(11, -1)).toBe(11);
    expect(stepChromeSize(16, -1)).toBe(14);
    expect(stepChromeSize(14, 0)).toBe(11);
    let size = 11;
    for (let i = 0; i < 9; i++) size = changeChromeSize(1);
    expect(size).toBe(16);
    expect(changeChromeSize(0)).toBe(11);
  });
});

describe("chrome size settings", () => {
  test("values outside the steps go to the nearest step (TypeScript mirror of Rust)", () => {
    expect([11, 12, 15, 15.5, 12.4, 9, 40, -3].map(normalizeChromeSize)).toEqual([11, 12, 14, 16, 12, 11, 16, 11]);
    expect(normalizeChromeSize("14")).toBe(11);
    expect(normalizeChromeSize(Number.NaN)).toBe(11);
    expect(normalizeChromeSettings({ size: 13.2, extra: 1 })).toEqual({ size: 13 });
    expect(normalizeChromeSettings(null)).toEqual({ size: 11 });
  });
  test("round-trips through the store: loaded, saved once per change, listeners told", async () => {
    const saves: unknown[] = [];
    await initGlobalSettings(async (command, args) => {
      if (command === "migrate_local_settings") return { imported: [] };
      if (command === "load_settings") return { chrome: { size: 15 } };
      if (command === "save_settings") { saves.push(args); return { value: args?.value }; }
      throw Error(command);
    });
    expect(currentChromeSize()).toBe(14);
    const seen: number[] = [];
    const unsubscribe = subscribeChromeSize(size => seen.push(size));
    expect(changeChromeSize(1)).toBe(16);
    persistChromeSize(16); // unchanged: no save
    await settledSettingsSavesForTests();
    expect(saves).toEqual([{ section: "chrome", value: { size: 16 } }]);
    expect(seen).toEqual([16]);
    unsubscribe();
  });
  test("an EPUB window adopts its opening's size and keeps changes for itself", () => {
    adoptChromeSize(13);
    expect(currentChromeSize()).toBe(13);
    expect(changeChromeSize(1)).toBe(14);
  });
});
