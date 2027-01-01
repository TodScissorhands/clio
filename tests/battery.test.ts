import { afterEach, beforeEach, expect, test } from "bun:test";
import { watchBattery } from "../src/platform/battery";

const host = globalThis as unknown as Record<string, unknown>;
const names = ["window", "document", "navigator", "isTauri"];
const saved = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
let calls: string[], answer: () => Promise<unknown>, listeners: Set<() => void>, page: { visibilityState: string };
const put = (name: string, value: unknown) => Object.defineProperty(host, name, { value, configurable: true, writable: true });

beforeEach(() => {
  calls = [];
  answer = async () => true;
  listeners = new Set();
  put("isTauri", true);
  put("window", { isTauri: true, __TAURI_INTERNALS__: { invoke: (command: string) => { calls.push(command); return answer(); } } });
  page = { visibilityState: "visible" };
  put("document", Object.assign(page, { addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l) }));
  put("navigator", { userAgent: "X11; Linux x86_64" });
});
afterEach(() => {
  for (const [name, descriptor] of saved) { if (descriptor) Object.defineProperty(host, name, descriptor); else delete host[name]; }
});
const show = (visibility: string) => { page.visibilityState = visibility; for (const listener of listeners) listener(); };

test("asks at once, not while hidden, and again when shown; only a plain yes counts", async () => {
  const heard: boolean[] = [];
  const stop = watchBattery(value => heard.push(value));
  await Bun.sleep(5);
  expect([calls, heard]).toEqual([["on_battery"], [true]]);
  show("hidden");
  await Bun.sleep(5);
  expect(calls).toHaveLength(1);
  for (const reply of [async () => "true", async () => { throw new Error("refused"); }, async () => null]) { answer = reply; show("visible"); await Bun.sleep(5); }
  expect(heard).toEqual([true, false, false, false]);
  stop();
  expect(listeners.size).toBe(0);
});

test("an answer after the stop, or to an older question, is not heard", async () => {
  const heard: boolean[] = [], replies: ((value: unknown) => void)[] = [];
  answer = () => new Promise(resolve => replies.push(resolve));
  const stop = watchBattery(value => heard.push(value));
  show("visible");
  replies[1]!(false);
  await Bun.sleep(5);
  replies[0]!(true);
  await Bun.sleep(5);
  expect(heard).toEqual([false]);
  show("visible");
  stop();
  replies[2]!(true);
  await Bun.sleep(5);
  expect(heard).toEqual([false]);
});

test("does nothing outside the Linux app", async () => {
  put("navigator", { userAgent: "Windows NT 10.0" });
  watchBattery(() => { throw new Error("called"); })();
  expect([calls, listeners.size]).toEqual([[], 0]);
});
