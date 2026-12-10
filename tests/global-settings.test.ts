import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_RECOLOR_SETTINGS } from "../src/pdf/recolor";
import type { PdfRecolorSettings } from "../src/pdf/recolor";
import {
  currentRecolorSettings, initGlobalSettings, persistRecolorSettings, resetGlobalSettingsForTests, settledSettingsSavesForTests,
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
    // The EPUB reader still writes its key until 10C, so only PDF recolor is offered now.
    expect(calls[0]!.args!.entries).toEqual({ [PDF_KEY]: '{"recolor":false}' });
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
