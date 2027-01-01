import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "./tauriReaderFiles";

/** How often a page on screen asks. Three small files are read for an answer. */
export const BATTERY_CHECK_MS = 5000;

/**
 * Tells `listener` whether the computer runs on its own battery: now, every
 * BATTERY_CHECK_MS, and when a hidden page shows again (a hidden one does not
 * ask). Returns the stop. Only in the app on Linux, where WebKitGTK tells pages
 * nothing about it (src-tauri/src/battery.rs); elsewhere it never calls.
 */
export function watchBattery(listener: (onBattery: boolean) => void): () => void {
  if (!isTauriRuntime() || !/Linux/.test(navigator.userAgent)) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let round = 0; // an answer to an earlier round is not used
  const ask = async () => {
    clearTimeout(timer);
    const own = ++round;
    if (document.visibilityState === "hidden") return;
    // No answer is no battery: the art moves, as where there is none.
    const onBattery = await invoke<unknown>("on_battery").then(answer => answer === true, () => false);
    if (own !== round) return;
    listener(onBattery);
    timer = setTimeout(ask, BATTERY_CHECK_MS);
  };
  const visibility = () => void ask();
  document.addEventListener("visibilitychange", visibility);
  void ask();
  return () => {
    round++;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", visibility);
  };
}
