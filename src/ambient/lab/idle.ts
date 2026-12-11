/**
 * Lab only: mounts the Motion v1 idle-screen module full-window, for looking at it and for the
 * harnesses. The panel lists the library (grouped, with descriptions) and the themes. This page,
 * not the module, listens for input and calls `wake()`. `window.__clioIdle` exposes the module
 * state and its methods.
 * URL: ?style=contours|streaks|hair|dense&theme=steel&settle=180&motion=reduce&maxFps=60&panel=1&mount=0&wake=0
 */
import { IDLE_LIBRARY, IDLE_THEMES, mountIdleScreen, type IdleStyle, type IdleTheme } from "../idle";
import { METAL_RAMPS } from "../core/themes";

const params = new URLSearchParams(location.search);
const num = (key: string) => (params.has(key) ? Number(params.get(key)) : undefined);
const host = document.getElementById("host") as HTMLElement;
const panel = document.getElementById("panel") as HTMLFormElement;
const readout = document.getElementById("readout") as HTMLElement;
const description = document.getElementById("description") as HTMLElement;

// Options pass through as unknown; the module validates them. `?mount=0` (harness control):
// the same page with nothing mounted. `?motion=reduce` is a labelled reduced-motion override.
const mount = params.get("mount") !== "0";
const idle = mount ? mountIdleScreen(host, {
  style: params.get("style") ?? undefined,
  theme: params.get("theme") ?? undefined,
  seed: num("seed"),
  settleMs: num("settle") !== undefined ? num("settle")! * 1000 : undefined,
  crossfadeMs: num("fade"),
  reducedMotion: params.get("motion") ?? undefined,
  maxFps: num("maxFps") ?? num("fps"),
}) : null;

const style = panel.elements.namedItem("style") as HTMLSelectElement;
const theme = panel.elements.namedItem("theme") as HTMLSelectElement;
for (const group of ["Moving", "Still"] as const) {
  const optgroup = document.createElement("optgroup");
  optgroup.label = group;
  for (const entry of IDLE_LIBRARY.filter((e) => e.group === group)) optgroup.append(new Option(entry.name, entry.id));
  style.append(optgroup);
}
theme.append(...IDLE_THEMES.map((t) => new Option(METAL_RAMPS[t].label, t)));
const sync = () => {
  if (!idle) return;
  const s = idle.getState();
  style.value = s.requested;
  theme.value = s.theme;
  description.textContent = IDLE_LIBRARY.find((e) => e.id === s.requested)?.description ?? "";
};
sync();
style.addEventListener("change", () => { idle?.setStyle(style.value as IdleStyle); sync(); });
theme.addEventListener("change", () => idle?.setTheme(theme.value as IdleTheme));
(document.getElementById("fade-out") as HTMLButtonElement).addEventListener("click", () => void idle?.fadeOut("#f7f7f7", 600));
panel.hidden = params.get("panel") !== "1" || !idle;
if (idle && !panel.hidden) {
  setInterval(() => {
    const s = idle.getState();
    readout.textContent = JSON.stringify({ effective: s.effective, fallback: s.fallback, speed: s.artSpeed, running: s.scheduler.running, reasons: s.scheduler.reasons, refreshMs: s.scheduler.refreshMs, divisor: s.scheduler.frameDivisor, stats: s.stats, layers: s.layers }, null, 1);
  }, 500);
}

// Input wakes the art (the host's job; the module registers no input listeners).
// `?wake=0` (harness control): no input wake, so window moves and resizes cannot wake the art.
if (idle && params.get("wake") !== "0") for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) window.addEventListener(type, () => idle.wake(), { passive: true });

if (idle) (window as unknown as { __clioIdle: unknown }).__clioIdle = {
  state: () => idle.getState(),
  setStyle: (s: IdleStyle) => idle.setStyle(s),
  setTheme: (t: IdleTheme) => idle.setTheme(t),
  wake: () => idle.wake(),
  fadeOut: (c: string, ms: number) => idle.fadeOut(c, ms),
  unmount: () => idle.unmount(),
};
