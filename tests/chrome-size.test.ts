import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  adoptChromeSettings, adoptChromeSize, changeChromeSize, currentChromeSize, initGlobalSettings, normalizeChromeSettings, normalizeChromeSize,
  persistChromeSize, resetGlobalSettingsForTests, setChromeSessionSaver, settledSettingsSavesForTests, stepChromeSize, subscribeChromeSize,
} from "../src/settings/globalSettings";
import { resolveChromeSizeKey, resolvePdfControlCommand } from "../src/reader/interactions";

const key = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });

beforeEach(resetGlobalSettingsForTests);
afterEach(resetGlobalSettingsForTests);

describe("chrome size keys", () => {
  test("Ctrl+Alt+= and Ctrl+Alt+- step, Ctrl+Alt+0 resets, Shift ignored, numpad too", () => {
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, key: "=", code: "Equal" }))).toBe(1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, key: "-", code: "Minus" }))).toBe(-1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, key: "0", code: "Digit0" }))).toBe(0);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, shiftKey: true, key: "+", code: "Equal" }))).toBe(1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, code: "NumpadAdd" }))).toBe(1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, code: "NumpadSubtract" }))).toBe(-1);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, code: "Numpad0" }))).toBe(0);
    expect(resolveChromeSizeKey(key({ ctrlKey: true, altKey: true, metaKey: true, code: "Equal" }))).toBeNull();
    expect(resolveChromeSizeKey(key({ altKey: true, code: "Equal" }))).toBeNull();
  });
  test("Ctrl++, Ctrl+=, Ctrl+- and the numpad stay book zoom, never a chrome step", () => {
    const zoom: [Partial<KeyboardEvent>, "zoom_in" | "zoom_out"][] = [
      [{ ctrlKey: true, shiftKey: true, key: "+", code: "Equal" }, "zoom_in"],
      [{ ctrlKey: true, key: "=", code: "Equal" }, "zoom_in"],
      [{ ctrlKey: true, key: "-", code: "Minus" }, "zoom_out"],
      [{ ctrlKey: true, key: "+", code: "NumpadAdd" }, "zoom_in"],
      [{ ctrlKey: true, key: "-", code: "NumpadSubtract" }, "zoom_out"],
    ];
    for (const [init, command] of zoom) {
      expect(resolvePdfControlCommand(key(init))).toBe(command);
      expect(resolveChromeSizeKey(key(init))).toBeNull();
    }
    expect(resolvePdfControlCommand(key({ ctrlKey: true, altKey: true, key: "=", code: "Equal" }))).toBeNull();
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
    expect(normalizeChromeSettings({ size: 13.2, extra: 1 })).toEqual({ size: 13, appearance: "system" });
    expect(normalizeChromeSettings(null)).toEqual({ size: 11, appearance: "system" });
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
  test("an EPUB window's change reaches the store and the shell's currentChromeSize()", async () => {
    // A fake settings.json shared by both windows; Rust merges into the chrome section only, normalised.
    const store: { chrome: { size: number; appearance: string }; epub: { theme: string } } = { chrome: { size: 11, appearance: "dark" }, epub: { theme: "sepia" } };
    const emitted: { size: number; appearance: string }[] = [];
    const saveEpubSessionChrome = async (sessionId: string, patch: object) => {
      expect(sessionId).toBe("7");
      store.chrome = normalizeChromeSettings({ ...store.chrome, ...patch });
      emitted.push(store.chrome); // emit_to("main", "chrome-changed", section)
      return { revision: 2, value: store.chrome };
    };

    // The EPUB window: no settings backend; opening read, then a change saved through its session.
    adoptChromeSize(store.chrome.size);
    setChromeSessionSaver(patch => saveEpubSessionChrome("7", patch));
    expect(changeChromeSize(1)).toBe(12);
    expect(changeChromeSize(1)).toBe(13);
    await settledSettingsSavesForTests();
    expect(store).toEqual({ chrome: { size: 13, appearance: "dark" }, epub: { theme: "sepia" } });
    expect(emitted.at(-1)).toEqual({ size: 13, appearance: "dark" });
    // A stale re-read while a save is in flight cannot undo the change.
    changeChromeSize(1);
    adoptChromeSize(11);
    expect(currentChromeSize()).toBe(14);
    await settledSettingsSavesForTests();
    expect(store.chrome.size).toBe(14);

    // The shell window: loads the store, then takes the event without saving again.
    resetGlobalSettingsForTests();
    const saves: unknown[] = [];
    await initGlobalSettings(async (command, args) => {
      if (command === "migrate_local_settings") return { imported: [] };
      if (command === "load_settings") return { chrome: { size: 12 } };
      if (command === "save_settings") { saves.push(args); return { value: args?.value }; }
      throw Error(command);
    });
    const seen: number[] = [];
    subscribeChromeSize(size => seen.push(size));
    adoptChromeSettings(emitted.at(-1));
    expect(currentChromeSize()).toBe(14);
    expect(seen).toEqual([14]);
    await settledSettingsSavesForTests();
    expect(saves).toEqual([]);
  });
});
