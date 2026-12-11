/**
 * Lab only: mounts the Motion v1 idle-screen module full-window, for looking at it and for the
 * resize harness. `window.__clioIdle` exposes the module state and its setters.
 */
import { IDLE_STYLES, IDLE_THEMES, mountIdleScreen, type IdleStyle, type IdleTheme } from "../idle";

const params = new URLSearchParams(location.search);
const num = (key: string) => (params.has(key) ? Number(params.get(key)) : undefined);
const host = document.getElementById("host") as HTMLElement;
const panel = document.getElementById("panel") as HTMLFormElement;
const readout = document.getElementById("readout") as HTMLElement;

// Options pass through as unknown; the module validates them. `?mount=0` (harness control):
// the same page with nothing mounted.
const mount = params.get("mount") !== "0";
const idle = mount ? mountIdleScreen(host, {
  style: params.get("style") ?? undefined,
  theme: params.get("theme") ?? undefined,
  sheen: params.has("sheen") ? params.get("sheen") === "1" : undefined,
  seed: num("seed"),
  settleMs: num("settle") !== undefined ? num("settle")! * 1000 : undefined,
}) : null;

const style = panel.elements.namedItem("style") as HTMLSelectElement;
const theme = panel.elements.namedItem("theme") as HTMLSelectElement;
const sheen = panel.elements.namedItem("sheen") as HTMLInputElement;
style.append(...IDLE_STYLES.map((s) => new Option(s, s)));
theme.append(...IDLE_THEMES.map((t) => new Option(t, t)));
const sync = () => {
  if (!idle) return;
  const s = idle.getState();
  style.value = s.requested;
  theme.value = s.theme;
  sheen.checked = s.sheen;
};
sync();
style.addEventListener("change", () => idle?.setStyle(style.value as IdleStyle));
theme.addEventListener("change", () => idle?.setTheme(theme.value as IdleTheme));
sheen.addEventListener("change", () => idle?.setSheen(sheen.checked));
panel.hidden = params.get("panel") !== "1" || !idle;
if (idle && !panel.hidden) {
  setInterval(() => {
    const s = idle.getState();
    readout.textContent = JSON.stringify({ effective: s.effective, renderer: s.renderer, fallback: s.fallback, running: s.scheduler.running, reasons: s.scheduler.reasons, stats: s.stats, layers: s.layers }, null, 1);
  }, 500);
}

if (idle) (window as unknown as { __clioIdle: unknown }).__clioIdle = {
  state: () => idle.getState(),
  setStyle: (s: IdleStyle) => idle.setStyle(s),
  setTheme: (t: IdleTheme) => idle.setTheme(t),
  setSheen: (b: boolean) => idle.setSheen(b),
  wake: () => idle.wake(),
  unmount: () => idle.unmount(),
};
