import { createRoot } from "react-dom/client";
import type { IdleScreen as Handle, IdleState } from "../../src/ambient/idle";
import { persistIdleSettings } from "../../src/settings/globalSettings";
import { IdleScreen } from "../../src/workspace/IdleScreen";
import "../../src/index.css";

// The shell's idle screen with a stand-in for Rust: `unplugged` is what the
// `on_battery` command answers, `asked` how often it was asked.
declare global { interface Window { __battery: { unplugged: boolean; asked: number }; __idleHandles: Handle[] } }

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const state = () => window.__idleHandles.at(-1)!.getState();
const brief = () => { const { held, onBattery, artTime, artSpeed, effective, scheduler } = state(); return JSON.stringify({ held, onBattery, artTime, artSpeed, effective, running: scheduler.running, reasons: scheduler.reasons }); };
async function until(predicate: () => unknown, what: string, limit = 20_000) {
  const end = performance.now() + limit;
  while (!predicate()) { check(performance.now() < end, `${what}: ${brief()}`); await sleep(20); }
}
/** The page asks at once when it shows again; the 5 s round is checked once, by itself. */
async function charger(connected: boolean, wait = false) {
  const before = window.__battery.asked;
  window.__battery.unplugged = !connected;
  if (!wait) document.dispatchEvent(new Event("visibilitychange"));
  await until(() => window.__battery.asked > before && state().onBattery === !connected, "the answer did not arrive", 8000);
}
/** Every distinct drawn state, one sample per display frame, while `work` runs. */
async function sampled(work: () => Promise<unknown>): Promise<IdleState[]> {
  const samples: IdleState[] = [state()];
  let on = true;
  const sample = () => { if (!on) return; samples.push(state()); requestAnimationFrame(sample); };
  requestAnimationFrame(sample);
  await work();
  on = false;
  samples.push(state());
  return samples;
}
/** One picture all along: the same layer, art time never back, no step larger than the time a frame had. */
function unbroken(samples: IdleState[], what: string) {
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1]!, b = samples[i]!;
    check(b.stats.layersBuilt === a.stats.layersBuilt, `${what}: the art was rebuilt`);
    const step = b.artTime - a.artTime;
    check(step >= 0 && step <= b.scheduler.fieldTime - a.scheduler.fieldTime + 0.1, `${what}: the art jumped ${step} s`);
  }
}
/** Nothing is drawn for a while, whatever the pointer does. */
async function still(what: string) {
  await until(() => state().held && !state().scheduler.running, `${what}: not still`);
  await sleep(200);
  const before = state();
  for (let i = 0; i < 10; i++) { window.dispatchEvent(new PointerEvent("pointermove", { clientX: i, clientY: i })); await sleep(50); }
  const after = state();
  check(after.artTime === before.artTime && after.stats.frames === before.stats.frames, `${what}: input moved it: ${brief()}`);
}

const evidence: Record<string, unknown> = {};
async function run() {
  // Started on battery: the whole picture is there, and it never moved.
  window.__battery = { unplugged: true, asked: 0 };
  createRoot(document.getElementById("root")!).render(
    <div style={{ position: "fixed", inset: 0 }}><IdleScreen bookOpen={false} ready paintSignal={0} readerColor={() => "rgb(0, 0, 0)"} readerKey="" /></div>);
  for (let i = 0; i < 500 && !window.__idleHandles?.length; i++) await sleep(20);
  check(window.__idleHandles?.length, "the idle screen did not mount");
  await until(() => state().held, "started on battery: not held");
  check(state().effective === "contours" && state().fallback === "", `WebGL is required: ${state().fallback}`);
  check(state().artTime < 0.2, `it moved first: ${brief()}`);
  await still("started on battery");
  evidence.start = brief();

  // The charger, noticed by itself: the same picture starts to move.
  const asked = window.__battery.asked;
  const on = await sampled(async () => { await charger(true, true); await until(() => state().artSpeed === 1, "plugged in: did not reach full speed"); });
  unbroken(on, "plugged in");
  check(on.some(s => s.artSpeed > 0.05 && s.artSpeed < 0.9), "plugged in: it started at full speed");
  check(window.__battery.asked - asked <= 2, `asked ${window.__battery.asked - asked} times in one round`);

  // Unplugged: it eases to a stop, in about four seconds.
  const from = performance.now();
  const off = await sampled(async () => { await charger(false); await until(() => state().held, "unplugged: did not stop"); });
  unbroken(off, "unplugged");
  check(off.some(s => s.artSpeed > 0.1 && s.artSpeed < 0.9), "unplugged: it stopped dead");
  evidence.stopMs = Math.round(performance.now() - from);
  await still("unplugged");

  // The plug pulled in and out while it eases: still no jump.
  const flicker = await sampled(async () => {
    await charger(true); await sleep(700); await charger(false); await sleep(700); await charger(true); await sleep(300); await charger(false);
    await until(() => state().held, "after the flicker: did not stop");
  });
  unbroken(flicker, "flicker");

  // Hair picked on battery: it grows into a full picture, then holds.
  persistIdleSettings({ enabled: true, style: "hair", theme: "steel" });
  await until(() => state().effective === "hair" && !state().held, "Hair did not show on battery");
  await until(() => state().held, "Hair did not stop on battery", 90_000);
  check(state().artTime > 9, `Hair stopped before it was full: ${brief()}`);
  await still("Hair");
  const hair = await sampled(async () => { await charger(true); await until(() => state().artSpeed === 1, "Hair did not move again"); });
  unbroken(hair, "Hair, plugged in");
  evidence.end = brief();

  // Turned off: nobody asks any more.
  persistIdleSettings({ enabled: false, style: "hair", theme: "steel" });
  await sleep(100);
  const last = window.__battery.asked;
  document.dispatchEvent(new Event("visibilitychange"));
  await sleep(200);
  check(window.__battery.asked === last, "still asking with no art on screen");
}

const bridge = (value: object) => (window as unknown as { webkit: { messageHandlers: { test: { postMessage: (message: string) => void } } } }).webkit.messageHandlers.test.postMessage(JSON.stringify(value));
void run().then(() => bridge({ passed: true, evidence }), error => bridge({ passed: false, error: String(error), evidence }));
