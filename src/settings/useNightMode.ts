/**
 * Light/dark for a window: the stored `chrome.appearance`, or with "system" the
 * desktop's `prefers-color-scheme`, followed live. The toggle stores the
 * opposite of what shows now (globalSettings.toggleAppearance).
 */
import { useCallback, useEffect, useState } from "react";
import { currentAppearance, resolveNightMode, subscribeAppearance, toggleAppearance, type Appearance } from "./globalSettings";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function desktopQuery(): MediaQueryList | null {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" ? null : window.matchMedia(DARK_QUERY);
}

export function useNightMode(): { nightMode: boolean; toggleNightMode: () => void } {
  const [appearance, setAppearance] = useState<Appearance>(currentAppearance);
  const [prefersDark, setPrefersDark] = useState(() => desktopQuery()?.matches ?? false);
  useEffect(() => { setAppearance(currentAppearance()); return subscribeAppearance(setAppearance); }, []);
  useEffect(() => {
    const query = desktopQuery();
    if (!query) return;
    const follow = () => setPrefersDark(query.matches);
    follow();
    query.addEventListener("change", follow);
    return () => query.removeEventListener("change", follow);
  }, []);
  const toggleNightMode = useCallback(() => { toggleAppearance(desktopQuery()?.matches ?? false); }, []);
  return { nightMode: resolveNightMode(appearance, prefersDark), toggleNightMode };
}
