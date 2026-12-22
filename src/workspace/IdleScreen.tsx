/**
 * The Motion v1 idle screen in the shell: the art shown while no book is open
 * in this window (src/ambient/idle; its INTEGRATION.md is the contract).
 *
 * - Mounted while `bookOpen` is false and the setting is on: at startup and
 *   after the last tab closes. A fresh screen each time.
 * - Wakes on pointer, key and wheel input. The listeners are passive and only
 *   observe: keys stay with reader/interactions.ts.
 * - `bookOpen` turns true only when App commits a document, so an invalid or
 *   abandoned open leaves the screen alone. The art keeps covering the reader
 *   until its first page has painted, then crossfades out over it (the page
 *   shows through as the art fades, so nothing blank comes between) and
 *   unmounts. If no paint is reported within 3 s of the commit, it crossfades
 *   anyway, so it can never cover a document for good.
 * - Settle, reduced motion and missing WebGL are the module's own defaults;
 *   under reduced motion the hand-off is instant.
 * - It keeps moving when the window loses focus (another window beside it),
 *   but settles 30 s after the blur instead of the normal settle time, since
 *   niri never reports the window hidden; focus wakes it. A hidden page stops
 *   it at once (idleSchedulerOptions in src/ambient/idle).
 *
 * The layer sits above the empty reading area and below the status bar,
 * spinner, error banners and palette; it takes no pointer input or focus.
 *
 * Window colour: whatever shows in the frame or two before WebKit paints a
 * newly exposed area (growing the window). While the art is mounted the
 * window, the webview, html, body and the layer take the theme's darkest stop;
 * otherwise the window and webview take the reader's colour (its viewport
 * background, which follows night mode and PDF recoloring). While the shell is
 * only chrome over an EPUB tab's reader (`transparent`), the webview, html,
 * body and the layer are transparent (the webview's colour has alpha 0) and
 * the art is gone (a book opened from the art crossfades from it, as a PDF
 * does, once it is on screen under the shell); the window keeps its opaque
 * colour, so only the webview is ever transparent.
 */
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { mountIdleScreen } from "../ambient/idle";
import type { IdleScreen as IdleScreenHandle, IdleTheme } from "../ambient/idle";
import { metalTheme } from "../ambient/core/themes";
import { isTauriRuntime } from "../platform/tauriReaderFiles";
import { currentIdleSettings, subscribeIdleSettings, subscribeRecolorSettings } from "../settings/globalSettings";

/** The art fades out while the first painted page shows through. */
export const IDLE_CROSSFADE_MS = 250;
/** After a commit, the longest the art waits for the first painted page. */
export const IDLE_PAINT_CAP_MS = 3000;
const WAKE_EVENTS = ["pointermove", "pointerdown", "keydown", "wheel"] as const;

type Rgb = [number, number, number];
/** When the reader's colour cannot be read: WebKit's own default. */
export const FALLBACK_BACKDROP: Rgb = [255, 255, 255];
type Live = {
  screen: IdleScreenHandle;
  /** shown: the art; leaving: a book committed, waiting for its first page; crossfading: on its way out. */
  phase: "shown" | "leaving" | "crossfading";
  timer: ReturnType<typeof setTimeout> | null;
};

/** The colour behind the art: the theme's darkest stop (the stage's own background). */
export const idleBackdrop = (theme: IdleTheme) => metalTheme(theme).background;

/** An opaque computed colour (`rgb(…)` or `rgba(…, 1)`) as RGB; null when transparent or unreadable. */
export function opaqueRgb(css: string): Rgb | null {
  const parts = css.match(/[\d.]+/g)?.map(Number);
  if (!parts || parts.length < 3 || (parts.length > 3 && parts[3] < 1)) return null;
  return parts.slice(0, 3).map(v => Math.round(Math.min(255, Math.max(0, v)))) as Rgb;
}

let nativeBackdrop = "";
let nativeTransparent = false;
/**
 * In the app, colours the window and webview together; only changes are
 * sent. `transparent` makes the webview's colour transparent (alpha 0) and
 * leaves the window as it is: the window is never transparent.
 */
function setNativeBackdrop(color: Rgb | string, transparent = false) {
  const key = transparent ? "transparent" : String(color);
  if (!isTauriRuntime() || key === nativeBackdrop) return;
  nativeBackdrop = key;
  nativeTransparent = transparent;
  const failed = (error: unknown) => console.warn("Window background colour not set", error);
  if (transparent) {
    void invoke("plugin:webview|set_webview_background_color", { label: getCurrentWebviewWindow().label, value: [0, 0, 0, 0] }).catch(failed);
    return;
  }
  void getCurrentWebviewWindow().setBackgroundColor(color).catch(failed);
}

/** html, body and the idle layer: the art's colour, none (the page is unchanged under the reader), or transparent. */
function setPageBackdrop(host: HTMLElement | null, color: string | null) {
  for (const element of [document.documentElement, document.body, host]) {
    if (element) element.style.backgroundColor = color ?? "";
  }
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function IdleScreen({ bookOpen, ready, paintSignal, readerColor, readerKey, transparent = false }: {
  /** A document is committed and shown in this window. */
  bookOpen: boolean;
  /** The shell is only chrome over an EPUB tab's reader: nothing behind its chrome may paint. */
  transparent?: boolean;
  /** Settings have loaded. */
  ready: boolean;
  /** Changes each time the shown reader paints its document's first page. */
  paintSignal: number;
  /** The reader's colour behind its pages (computed), read whenever the art is not mounted. */
  readerColor: () => string;
  /** Changes whenever the reader's colour may have (night mode, the shown tab or book). */
  readerKey: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<Live | null>(null);
  const [enabled, setEnabled] = useState(() => currentIdleSettings().enabled);
  const readerColorRef = useRef(readerColor);
  readerColorRef.current = readerColor;
  const transparentRef = useRef(transparent);
  transparentRef.current = transparent;

  /** No art: the window takes the reader's colour once its DOM is current; over a reader the webview is transparent. */
  const followReader = () => {
    if (transparentRef.current) {
      setPageBackdrop(hostRef.current, "transparent");
      setNativeBackdrop(FALLBACK_BACKDROP, true);
      return;
    }
    setPageBackdrop(hostRef.current, null);
    // Leaving transparency: opaque at once, so no frame of the page shows through.
    if (nativeTransparent) setNativeBackdrop(opaqueRgb(readerColorRef.current()) ?? FALLBACK_BACKDROP);
    requestAnimationFrame(() => {
      if (!liveRef.current && !transparentRef.current) setNativeBackdrop(opaqueRgb(readerColorRef.current()) ?? FALLBACK_BACKDROP);
    });
  };

  const dispose = (live: Live | null) => {
    if (!live) return;
    if (live.timer !== null) clearTimeout(live.timer);
    live.timer = null;
    live.screen.unmount();
    const host = hostRef.current;
    if (host) { host.style.transition = ""; host.style.opacity = ""; }
    if (liveRef.current === live) liveRef.current = null;
    if (!liveRef.current) followReader();
  };

  /** The page has painted (or the cap ran out): fade the art out over it, then unmount. */
  const crossfade = (live: Live) => {
    if (live.phase !== "leaving" || liveRef.current !== live) return;
    live.phase = "crossfading";
    if (live.timer !== null) clearTimeout(live.timer);
    const host = hostRef.current;
    const ms = reducedMotion() ? 0 : IDLE_CROSSFADE_MS;
    if (!host || ms === 0) { dispose(live); return; }
    host.style.transition = `opacity ${ms}ms linear`;
    void host.offsetWidth; // start from the current opacity
    host.style.opacity = "0";
    live.timer = setTimeout(() => dispose(live), ms);
  };

  // Settings changes: style and theme crossfade in place within 400 ms (settingsCrossfadeMs); `enabled` shows or removes it.
  useEffect(() => {
    setEnabled(currentIdleSettings().enabled);
    return subscribeIdleSettings(settings => {
      setEnabled(settings.enabled);
      const live = liveRef.current;
      if (live?.phase === "shown") {
        live.screen.setStyle(settings.style);
        live.screen.setTheme(settings.theme);
        setPageBackdrop(hostRef.current, idleBackdrop(settings.theme));
        setNativeBackdrop(idleBackdrop(settings.theme));
      }
    });
  }, []);

  const visible = ready && enabled && !bookOpen;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (visible) {
      // A screen still leaving from a book that has closed again is not reused.
      if (liveRef.current && liveRef.current.phase !== "shown") dispose(liveRef.current);
      if (!liveRef.current) {
        const { style, theme } = currentIdleSettings();
        try {
          liveRef.current = { screen: mountIdleScreen(host, { style, theme }), phase: "shown", timer: null };
        } catch (error) {
          console.warn("Idle screen unavailable", error);
          followReader();
          return;
        }
        setPageBackdrop(host, idleBackdrop(theme));
        setNativeBackdrop(idleBackdrop(theme));
      }
      const screen = liveRef.current.screen;
      const wake = () => screen.wake();
      const options = { passive: true, capture: true } as const;
      for (const type of WAKE_EVENTS) window.addEventListener(type, wake, options);
      return () => { for (const type of WAKE_EVENTS) window.removeEventListener(type, wake, options); };
    }
    const live = liveRef.current;
    // Nothing mounted (turned off, or no settings yet): the window follows the reader.
    // tauri.conf.json starts it on the default theme's colour, for a dark first frame.
    if (!live) { if (ready) followReader(); return; }
    if (live.phase !== "shown") return;
    if (!bookOpen) { dispose(live); return; } // turned off
    live.phase = "leaving";
    live.timer = setTimeout(() => crossfade(live), IDLE_PAINT_CAP_MS);
  }, [visible, bookOpen, ready]);

  // The first page of the committed document has painted: crossfade to it.
  useEffect(() => {
    const live = liveRef.current;
    if (paintSignal && live) crossfade(live);
  }, [paintSignal]);

  // The reader's colour may have changed: night mode, another tab or book, PDF recoloring.
  useEffect(() => { if (ready && !liveRef.current) followReader(); }, [readerKey, ready]);
  // Over an EPUB tab's reader nothing behind the chrome paints. A book opened
  // from the art is on screen under it now, its page ready: the art crossfades
  // out over it, as over a PDF's first page (only the webview, html and body
  // turn transparent; the layer keeps the art's colour as it fades).
  useEffect(() => {
    if (!ready) return;
    const live = liveRef.current;
    if (transparent && live && live.phase !== "shown") {
      for (const element of [document.documentElement, document.body]) element.style.backgroundColor = "transparent";
      setNativeBackdrop(FALLBACK_BACKDROP, true);
      crossfade(live);
    } else if (transparent && live) dispose(live);
    else if (!live) followReader();
  }, [transparent, ready]);
  useEffect(() => subscribeRecolorSettings(() => { if (!liveRef.current) followReader(); }), []);

  useEffect(() => () => dispose(liveRef.current), []);

  return <div ref={hostRef} className="idle-screen-host" />;
}
