import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_RECOLOR_SETTINGS } from "../src/pdf/recolor";
import type { PdfRecolorSettings } from "../src/pdf/recolor";
import {
  currentHints, currentIdleSettings, currentPaletteSettings, currentRecolorSettings, DEFAULT_HINTS, DEFAULT_IDLE_SETTINGS,
  DEFAULT_PALETTE_SETTINGS, initGlobalSettings, markCommandsSeen, normalizeHints, normalizeIdleSettings, normalizePaletteSettings,
  persistIdleSettings, setTabPreview,
  persistRecolorSettings, resetGlobalSettingsForTests, settledSettingsSavesForTests, subscribeIdleSettings,
  adoptChromeSettings, currentAppearance, currentChromeSize, normalizeAppearance, normalizeChromeSettings, persistAppearance, persistChromeSize,
  resolveNightMode, setChromeSessionSaver, subscribeAppearance, toggleAppearance, toggledAppearance,
  currentWorkspaceSettings, DEFAULT_WORKSPACE_SETTINGS, normalizeWorkspaceSettings, setEpubPlacement,
} from "../src/settings/globalSettings";

const EPUB_KEY = "clio:epub-reading-preferences";
const PDF_KEY = "clio:pdf-recolor-settings";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => { data.set(key, value); },
      removeItem: (key: string) => { data.delete(key); },
    } as unknown as Storage,
  };
}

type Call = { command: string; args?: Record<string, unknown> };
function fakeBackend(answers: Record<string, (args?: Record<string, unknown>) => unknown>) {
  const calls: Call[] = [];
  const backend = async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    const answer = answers[command];
    if (!answer) throw new Error(`unexpected ${command}`);
    return answer(args);
  };
  return { calls, backend };
}

const stored: PdfRecolorSettings = { ...DEFAULT_RECOLOR_SETTINGS, recolor: true, recolorLightcolor: "#112233", activePreset: "custom" };
let original: PropertyDescriptor | undefined;
let local: ReturnType<typeof memoryStorage>;

beforeEach(() => {
  resetGlobalSettingsForTests();
  original = Object.getOwnPropertyDescriptor(globalThis, "window");
  local = memoryStorage({ [EPUB_KEY]: '{"version":1,"theme":"sepia"}', [PDF_KEY]: '{"recolor":false}' });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { localStorage: local.storage } });
});
afterEach(() => {
  resetGlobalSettingsForTests();
  if (original) Object.defineProperty(globalThis, "window", original);
  else Reflect.deleteProperty(globalThis, "window");
});

describe("global settings in the app", () => {
  test("imports the old keys once, then loads the store before readers read it", async () => {
    const { calls, backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: ["epub", "pdfRecolor"], alreadyImported: false }),
      load_settings: () => ({ revision: 1, epub: {}, pdfRecolor: { ...stored, unknown: 1 } }),
    });
    await Promise.all([initGlobalSettings(backend), initGlobalSettings(backend)]);
    expect(calls.map(call => call.command)).toEqual(["migrate_local_settings", "load_settings"]);
    expect(calls[0]!.args!.entries).toEqual({ [PDF_KEY]: '{"recolor":false}', [EPUB_KEY]: '{"version":1,"theme":"sepia"}' });
    expect(typeof calls[0]!.args!.origin).toBe("string");
    expect(currentRecolorSettings()).toEqual(stored);
    expect(local.data.get(PDF_KEY)).toBe('{"recolor":false}');
    expect(local.data.get(EPUB_KEY)).toBe('{"version":1,"theme":"sepia"}');
  });

  test("a failed import still loads the store and retries on the next launch", async () => {
    const { calls, backend } = fakeBackend({
      migrate_local_settings: () => { throw new Error("disk full"); },
      load_settings: () => ({ revision: 0, pdfRecolor: stored }),
    });
    await initGlobalSettings(backend);
    expect(calls.map(call => call.command)).toEqual(["migrate_local_settings", "load_settings"]);
    expect(currentRecolorSettings()).toEqual(stored);
  });

  test("an unavailable store falls back to this window's old values for the session", async () => {
    local.data.set(PDF_KEY, JSON.stringify(stored));
    const { backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => { throw new Error("Only the shell may load settings"); },
    });
    await initGlobalSettings(backend);
    expect(currentRecolorSettings()).toEqual(stored);
  });

  test("saves go to Rust, normalized, and survive a failed save for the session", async () => {
    let fail = false;
    const { calls, backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 0, pdfRecolor: DEFAULT_RECOLOR_SETTINGS }),
      save_settings: args => { if (fail) throw new Error("read-only"); return { revision: 1, value: args!.value }; },
    });
    await initGlobalSettings(backend);
    persistRecolorSettings({ ...stored, recolorDarkcolor: "#abc" });
    const save = calls.at(-1)!;
    expect(save.command).toBe("save_settings");
    expect(save.args).toEqual({ section: "pdfRecolor", value: { ...stored, recolorDarkcolor: "#AABBCC" } });
    fail = true;
    const unsaved = { ...stored, recolorReverseVideo: true };
    persistRecolorSettings(unsaved);
    await Promise.resolve(); await Promise.resolve();
    expect(currentRecolorSettings()).toEqual(unsaved);
    expect(local.data.get(PDF_KEY)).toBe('{"recolor":false}');
  });
});

test("quick changes send one save at a time and leave the newest value last", async () => {
  const sent: PdfRecolorSettings[] = [];
  const releases: (() => void)[] = [];
  let inFlight = 0, most = 0;
  const backend = async (command: string, args?: Record<string, unknown>) => {
    if (command === "migrate_local_settings") return { imported: [] };
    if (command === "load_settings") return { revision: 0, pdfRecolor: DEFAULT_RECOLOR_SETTINGS };
    inFlight++; most = Math.max(most, inFlight);
    sent.push(args!.value as PdfRecolorSettings);
    // A save that would finish after a later one if they overlapped.
    await new Promise<void>(resolve => releases.push(resolve));
    inFlight--;
    return { revision: sent.length, value: args!.value };
  };
  await initGlobalSettings(backend);
  const first = { ...DEFAULT_RECOLOR_SETTINGS, recolor: true };
  const second = { ...first, recolorKeephue: true };
  const third = { ...second, recolorReverseVideo: true };
  persistRecolorSettings(first);
  persistRecolorSettings(second);
  persistRecolorSettings(third);
  expect(currentRecolorSettings()).toEqual(third);
  const settled = settledSettingsSavesForTests();
  // Release in reverse order of arrival: with one in flight it cannot matter.
  while (releases.length || sent.length < 2) { await Promise.resolve(); releases.pop()?.(); }
  await settled;
  expect(most).toBe(1);
  expect(sent).toEqual([first, third]);
});

describe("global settings outside the app", () => {
  test("stay in localStorage exactly as before", async () => {
    await initGlobalSettings(null);
    expect(currentRecolorSettings()).toEqual({ ...DEFAULT_RECOLOR_SETTINGS, recolor: false });
    persistRecolorSettings(stored);
    expect(JSON.parse(local.data.get(PDF_KEY)!)).toEqual(stored);
    expect(currentRecolorSettings()).toEqual(stored);
  });
});

describe("idle screen settings", () => {
  test("default on, living contours, Steel; read as unknown, each field on its own", () => {
    expect(DEFAULT_IDLE_SETTINGS).toEqual({ enabled: true, style: "contours", theme: "steel" });
    for (const junk of [undefined, null, 3, "contours", [], { enabled: "no", style: "video", theme: "mono" }]) {
      expect(normalizeIdleSettings(junk)).toEqual(DEFAULT_IDLE_SETTINGS);
    }
    expect(normalizeIdleSettings({ enabled: false, style: "hair", theme: "copper", extra: 1 })).toEqual({ enabled: false, style: "hair", theme: "copper" });
    // Streaks, removed before v0.1: living contours, with the saved colour.
    expect(normalizeIdleSettings({ enabled: true, style: "streaks", theme: "copper" })).toEqual({ enabled: true, style: "contours", theme: "copper" });
    expect(normalizeIdleSettings({ theme: "bronze" })).toEqual({ enabled: true, style: "contours", theme: "bronze" });
    // So do the five colours removed then: each becomes its nearest one.
    for (const [removed, nearest] of [["titanium", "graphite"], ["aluminum", "silver"], ["platinum", "silver"], ["gold", "bronze"], ["brass", "bronze"]]) {
      expect(normalizeIdleSettings({ enabled: false, style: "hair", theme: removed })).toEqual({ enabled: false, style: "hair", theme: nearest! as "bronze" });
    }
  });

  test("load from the Rust store; a store without the section, or none at all, gives the defaults", async () => {
    const { backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 2, pdfRecolor: stored, idle: { enabled: false, style: "hair", theme: "bronze" } }),
    });
    await initGlobalSettings(backend);
    expect(currentIdleSettings()).toEqual({ enabled: false, style: "hair", theme: "bronze" });
    resetGlobalSettingsForTests();
    await initGlobalSettings(fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => ({ revision: 0, pdfRecolor: stored }) }).backend);
    expect(currentIdleSettings()).toEqual(DEFAULT_IDLE_SETTINGS);
    resetGlobalSettingsForTests();
    await initGlobalSettings(fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => { throw new Error("gone"); } }).backend);
    expect(currentIdleSettings()).toEqual(DEFAULT_IDLE_SETTINGS);
  });

  test("listeners subscribed before the store loads hear the loaded settings once, without a save", async () => {
    const { backend, calls } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 2, pdfRecolor: stored, idle: { enabled: false, style: "hair", theme: "bronze" } }),
    });
    const heard: unknown[] = [];
    subscribeIdleSettings(settings => heard.push(settings));
    const loading = initGlobalSettings(backend);
    expect(heard).toEqual([]);
    await loading;
    expect(heard).toEqual([{ enabled: false, style: "hair", theme: "bronze" }]);
    expect(calls.map(call => call.command)).toEqual(["migrate_local_settings", "load_settings"]);
    // A copy: changing it does not change the stored settings.
    (heard[0] as { enabled: boolean }).enabled = true;
    expect(currentIdleSettings().enabled).toBe(false);
  });

  test("on the fallback path the listeners hear the defaults once, without a save", async () => {
    const { backend, calls } = fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => { throw new Error("gone"); } });
    const heard: unknown[] = [];
    subscribeIdleSettings(settings => heard.push(settings));
    await initGlobalSettings(backend);
    expect(heard).toEqual([DEFAULT_IDLE_SETTINGS]);
    expect(calls.map(call => call.command)).toEqual(["migrate_local_settings", "load_settings"]);
  });

  test("without a backend, init notifies no one", async () => {
    const heard: unknown[] = [];
    subscribeIdleSettings(settings => heard.push(settings));
    await initGlobalSettings(null);
    expect(heard).toEqual([]);
  });

  test("saves go to the idle section, one at a time, newest last; listeners hear each change; a failed save is kept", async () => {
    const sent: unknown[] = [];
    const releases: (() => void)[] = [];
    let fail = false;
    const backend = async (command: string, args?: Record<string, unknown>) => {
      if (command === "migrate_local_settings") return { imported: [] };
      if (command === "load_settings") return { revision: 0, pdfRecolor: DEFAULT_RECOLOR_SETTINGS };
      expect(args!.section).toBe("idle");
      sent.push(args!.value);
      await new Promise<void>(resolve => releases.push(resolve));
      if (fail) throw new Error("read-only");
      return { revision: sent.length, value: args!.value };
    };
    await initGlobalSettings(backend);
    const heard: unknown[] = [];
    const stop = subscribeIdleSettings(settings => heard.push(settings));
    persistIdleSettings({ style: "hair" });
    persistIdleSettings({ style: "hair", theme: "bronze" });
    persistIdleSettings({ enabled: false, style: "hair", theme: "nope" });
    const last = { enabled: false, style: "hair", theme: "steel" } as const;
    expect(currentIdleSettings()).toEqual(last);
    expect(heard).toHaveLength(3);
    const settled = settledSettingsSavesForTests();
    while (releases.length || sent.length < 2) { await Promise.resolve(); releases.pop()?.(); }
    await settled;
    expect(sent).toEqual([{ enabled: true, style: "hair", theme: "steel" }, last]);
    expect(currentRecolorSettings()).toEqual(DEFAULT_RECOLOR_SETTINGS);
    stop();
    fail = true;
    persistIdleSettings({ enabled: true, style: "dense" });
    const failing = settledSettingsSavesForTests();
    while (releases.length || sent.length < 3) { await Promise.resolve(); releases.pop()?.(); }
    await failing;
    expect(currentIdleSettings()).toEqual({ enabled: true, style: "dense", theme: "steel" });
    expect(heard).toHaveLength(3);
  });

  test("outside the app they last for the session and never touch localStorage", async () => {
    await initGlobalSettings(null);
    expect(currentIdleSettings()).toEqual(DEFAULT_IDLE_SETTINGS);
    const before = new Map(local.data);
    persistIdleSettings({ enabled: false });
    expect(currentIdleSettings()).toEqual({ ...DEFAULT_IDLE_SETTINGS, enabled: false });
    expect(local.data).toEqual(before);
  });
});

describe("interface hints", () => {
  test("default unseen; read as unknown", () => {
    expect(DEFAULT_HINTS).toEqual({ commandsSeen: false });
    for (const junk of [undefined, null, 3, [], { commandsSeen: "yes" }]) expect(normalizeHints(junk)).toEqual(DEFAULT_HINTS);
    expect(normalizeHints({ commandsSeen: true, extra: 1 })).toEqual({ commandsSeen: true });
  });

  test("load from the store; marking seen saves the hints section once; a failed save is kept", async () => {
    const saves: unknown[] = [];
    const { backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 0, pdfRecolor: stored }),
      save_settings: args => { saves.push(args); throw new Error("read-only"); },
    });
    await initGlobalSettings(backend);
    expect(currentHints()).toEqual(DEFAULT_HINTS);
    markCommandsSeen();
    markCommandsSeen();
    await settledSettingsSavesForTests();
    expect(saves).toEqual([{ section: "hints", value: { commandsSeen: true } }]);
    expect(currentHints()).toEqual({ commandsSeen: true });
    resetGlobalSettingsForTests();
    await initGlobalSettings(fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => ({ revision: 1, hints: { commandsSeen: true } }) }).backend);
    expect(currentHints()).toEqual({ commandsSeen: true });
  });

  test("outside the app they last for the session and never touch localStorage", async () => {
    await initGlobalSettings(null);
    const before = new Map(local.data);
    markCommandsSeen();
    expect(currentHints()).toEqual({ commandsSeen: true });
    expect(local.data).toEqual(before);
  });
});

describe("palette settings (palette.tabPreview)", () => {
  test("the tab preview is off by default; read as unknown", () => {
    expect(DEFAULT_PALETTE_SETTINGS).toEqual({ tabPreview: false });
    for (const junk of [undefined, null, 3, [], { tabPreview: "yes" }]) expect(normalizePaletteSettings(junk)).toEqual(DEFAULT_PALETTE_SETTINGS);
    expect(normalizePaletteSettings({ tabPreview: true, extra: 1 })).toEqual({ tabPreview: true });
  });

  test("loads from the store and saves the palette section; a failed save is kept for the session", async () => {
    const saves: unknown[] = [];
    const { backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 0, pdfRecolor: stored, palette: { tabPreview: "junk" } }),
      save_settings: args => { saves.push(args); throw new Error("read-only"); },
    });
    await initGlobalSettings(backend);
    expect(currentPaletteSettings()).toEqual({ tabPreview: false });
    setTabPreview(true);
    await settledSettingsSavesForTests();
    expect(saves).toEqual([{ section: "palette", value: { tabPreview: true } }]);
    expect(currentPaletteSettings()).toEqual({ tabPreview: true });
    resetGlobalSettingsForTests();
    await initGlobalSettings(fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => ({ revision: 1, palette: { tabPreview: true } }) }).backend);
    expect(currentPaletteSettings()).toEqual({ tabPreview: true });
  });

  test("outside the app it lasts for the session and never touches localStorage", async () => {
    await initGlobalSettings(null);
    const before = new Map(local.data);
    setTabPreview(true);
    expect(currentPaletteSettings()).toEqual({ tabPreview: true });
    expect(local.data).toEqual(before);
  });
});

describe("workspace settings (workspace.epubPlacement)", () => {
  test("EPUBs open in their own window by default; read as unknown, like Rust", () => {
    expect(DEFAULT_WORKSPACE_SETTINGS).toEqual({ epubPlacement: "main" });
    for (const junk of [undefined, null, 3, [], {}, { epubPlacement: "Main" }, { epubPlacement: "tab" }, { epubPlacement: true }]) {
      expect(normalizeWorkspaceSettings(junk)).toEqual(DEFAULT_WORKSPACE_SETTINGS);
    }
    expect(normalizeWorkspaceSettings({ epubPlacement: "main", extra: 1 })).toEqual({ epubPlacement: "main" });
  });

  test("loads from the store and saves the workspace section, newest last; a failed save is kept for the session", async () => {
    const saves: unknown[] = [];
    const { backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 0, pdfRecolor: stored, workspace: { epubPlacement: "sideways" } }),
      save_settings: args => { saves.push(args); throw new Error("read-only"); },
    });
    await initGlobalSettings(backend);
    expect(currentWorkspaceSettings()).toEqual({ epubPlacement: "main" });
    setEpubPlacement("window");
    setEpubPlacement("main");
    setEpubPlacement("window");
    await settledSettingsSavesForTests();
    expect(saves).toEqual([{ section: "workspace", value: { epubPlacement: "window" } }, { section: "workspace", value: { epubPlacement: "window" } }]);
    expect(currentWorkspaceSettings()).toEqual({ epubPlacement: "window" });
    resetGlobalSettingsForTests();
    await initGlobalSettings(fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => ({ revision: 1, workspace: { epubPlacement: "window" } }) }).backend);
    expect(currentWorkspaceSettings()).toEqual({ epubPlacement: "window" });
  });

  test("an unavailable store opens EPUBs as tabs in the main window", async () => {
    await initGlobalSettings(fakeBackend({ migrate_local_settings: () => ({}), load_settings: () => { throw new Error("gone"); } }).backend);
    expect(currentWorkspaceSettings()).toEqual({ epubPlacement: "main" });
  });

  test("outside the app it lasts for the session and never touches localStorage", async () => {
    await initGlobalSettings(null);
    const before = new Map(local.data);
    setEpubPlacement("window");
    expect(currentWorkspaceSettings()).toEqual({ epubPlacement: "window" });
    expect(local.data).toEqual(before);
  });
});

describe("Light/dark (chrome.appearance)", () => {
  test("system by default; read as unknown, like Rust", () => {
    expect(["system", "light", "dark"].map(normalizeAppearance)).toEqual(["system", "light", "dark"]);
    for (const junk of [undefined, null, "Dark", "night", true, 1, ["dark"], {}]) expect(normalizeAppearance(junk)).toBe("system");
    expect(normalizeChromeSettings({ size: 14 })).toEqual({ size: 14, appearance: "system" });
    expect(normalizeChromeSettings({ size: 14, appearance: "dark", extra: 1 })).toEqual({ size: 14, appearance: "dark" });
  });

  test("the resolver: system follows the desktop, a stored choice wins over it", () => {
    expect(resolveNightMode("system", true)).toBe(true);
    expect(resolveNightMode("system", false)).toBe(false);
    expect(resolveNightMode("light", true)).toBe(false);
    expect(resolveNightMode("dark", false)).toBe(true);
    // The first press stores the opposite of what shows; later presses flip between light and dark.
    expect([toggledAppearance("system", true), toggledAppearance("system", false)]).toEqual(["light", "dark"]);
    expect([toggledAppearance("light", true), toggledAppearance("dark", true)]).toEqual(["dark", "light"]);
  });

  test("loads from the store, listeners subscribed before the load hear it, and a toggle saves only the appearance", async () => {
    const saves: unknown[] = [];
    const { backend } = fakeBackend({
      migrate_local_settings: () => ({ imported: [] }),
      load_settings: () => ({ revision: 0, chrome: { size: 14, appearance: "dark" } }),
      save_settings: args => { saves.push(args); return { value: args?.value }; },
    });
    const heard: string[] = [];
    subscribeAppearance(appearance => heard.push(appearance));
    expect(currentAppearance()).toBe("system");
    await initGlobalSettings(backend);
    expect(heard).toEqual(["dark"]);
    expect(currentAppearance()).toBe("dark");
    expect(toggleAppearance(false)).toBe("light");
    persistAppearance("light"); // unchanged: no save
    await settledSettingsSavesForTests();
    expect(saves).toEqual([{ section: "chrome", value: { appearance: "light" } }]);
    expect(currentChromeSize()).toBe(14);
    expect(heard).toEqual(["dark", "light"]);
  });

  test("an EPUB window saves through its session, one save at a time; changes made meanwhile go out as one merged save", async () => {
    await initGlobalSettings(null);
    adoptChromeSettings({ size: 12, appearance: "system" });
    const patches: unknown[] = [];
    let release: () => void = () => {};
    setChromeSessionSaver(patch => { patches.push(patch); return new Promise<void>(resolve => { release = resolve; }); });
    persistChromeSize(13);
    // While the size is being saved: two appearance changes, of which only the newest is sent.
    expect(toggleAppearance(true)).toBe("light");
    persistAppearance("dark");
    expect(currentAppearance()).toBe("dark");
    adoptChromeSettings({ appearance: "system" }); // a stale re-read while saving cannot undo it
    expect(currentAppearance()).toBe("dark");
    release();
    await Promise.resolve(); await Promise.resolve();
    release();
    await settledSettingsSavesForTests();
    expect(patches).toEqual([{ size: 13 }, { appearance: "dark" }]);
    // Afterwards a change made elsewhere is taken without a save, and fields it lacks are kept.
    adoptChromeSettings({ appearance: "light" });
    expect(currentAppearance()).toBe("light");
    expect(currentChromeSize()).toBe(13);
    expect(patches).toHaveLength(2);
  });
});
