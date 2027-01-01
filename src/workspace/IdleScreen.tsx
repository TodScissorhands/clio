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
 * - On battery it holds still, and moves again with the charger. It asks only
 *   while the art is up (platform/battery.ts).
 *
 * The layer sits above the empty reading area and below the status bar,
 * error banners and palette; it takes no pointer input or focus.
 *
 * Window colour: whatever shows in the frame or two before WebKit paints a
 * newly exposed area (growing the window). While the art is mounted the
 * window, the webview, html, body and the layer take the theme's darkest stop;
 * otherwise the window and webview take the reader's colour (its viewport
 * background, which follows night mode and PDF recoloring). While the shell is
 * only chrome over an EPUB tab's reader (`transparent`), html, body and the
 * layer are transparent and the art is gone (a book opened from the art
 * crossfades from it, as a PDF does, once it is on screen under the shell).
 *
 * On Linux, where the shell lies over the readers, its webview's own colour is
 * transparent from the start and never changes (layers::install in
 * main_view.rs): the page alone decides, in the one frame that draws it. A
 * webview colour changed from here arrives in a frame of its own choosing, and
 * two changes can arrive in the wrong order: either way an opaque, empty shell
 * covered the book. The window's opaque colour shows through instead.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { mountIdleScreen } from "../ambient/idle";
import type { IdleScreen as IdleScreenHandle, IdleTheme } from "../ambient/idle";
import { metalTheme } from "../ambient/core/themes";
import { watchBattery } from "../platform/battery";
import { isTauriRuntime } from "../platform/tauriReaderFiles";
import { currentIdlePreview, shownIdleSettings, subscribeRecolorSettings, subscribeShownIdleSettings } from "../settings/globalSettings";

/** The art fades out while the first painted page shows through. */
export const IDLE_CROSSFADE_MS = 250;
/** After a commit, the longest the art waits for the first painted page. */
export const IDLE_PAINT_CAP_MS = 3000;
/** A previewed choice that needs a new layer is built once the highlight has rested this long. */
export const PREVIEW_REST_MS = 150;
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

/** The shell's webview is a layer over the readers, transparent for good (Linux; main_view.rs). */
const layered = () => /Linux/.test(navigator.userAgent);
let nativeBackdrop = "";
/** In the app, colours the window (and the webview, where it is not a layer); only changes are sent. */
function setNativeBackdrop(color: Rgb | string) {
  const key = String(color);
  if (!isTauriRuntime() || key === nativeBackdrop) return;
  nativeBackdrop = key;
  void (layered() ? getCurrentWindow() : getCurrentWebviewWindow()).setBackgroundColor(color).catch((error: unknown) => console.warn("Window background colour not set", error));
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
  const [enabled, setEnabled] = useState(() => shownIdleSettings().enabled);
  // The settings drawn now: a preview reaches them only after a rest.
  const drawnRef = useRef(shownIdleSettings());
  const readerColorRef = useRef(readerColor);
  readerColorRef.current = readerColor;
  const transparentRef = useRef(transparent);
  transparentRef.current = transparent;

  /** No art: the window takes the reader's colour once its DOM is current; over a reader the page is transparent. */
  const followReader = () => {
    if (transparentRef.current) {
      setPageBackdrop(hostRef.current, "transparent");
      return;
    }
    setPageBackdrop(hostRef.current, null);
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
  // A preview (the palette's idle lists) that needs a new layer waits until the
  // highlight rests, so a held arrow builds none on its way; a colour the art can take in place shows at once.
  useEffect(() => {
    let resting: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      const settings = drawnRef.current = shownIdleSettings();
      setEnabled(settings.enabled);
      const live = liveRef.current;
      if (live?.phase === "shown") {
        live.screen.setStyle(settings.style);
        live.screen.setTheme(settings.theme);
        setPageBackdrop(hostRef.current, idleBackdrop(settings.theme));
        setNativeBackdrop(idleBackdrop(settings.theme));
      }
    };
    const update = () => {
      clearTimeout(resting);
      const next = shownIdleSettings(), drawn = drawnRef.current;
      const newLayer = next.style !== drawn.style || next.enabled !== drawn.enabled
        // The still is one picture: another colour is another layer.
        || next.theme !== drawn.theme && liveRef.current?.screen.getState().effective === "dense";
      if (currentIdlePreview() && newLayer) resting = setTimeout(draw, PREVIEW_REST_MS);
      else draw();
    };
    drawnRef.current = shownIdleSettings();
    setEnabled(drawnRef.current.enabled);
    const unsubscribe = subscribeShownIdleSettings(update);
    return () => { clearTimeout(resting); unsubscribe(); };
  }, []);

  const visible = ready && enabled && !bookOpen;

  // Asked before the settings have loaded, so the art usually mounts knowing it.
  const onBatteryRef = useRef(false);
  const wanted = enabled && !bookOpen;
  useEffect(() => {
    if (!wanted) return;
    return watchBattery(onBattery => {
      onBatteryRef.current = onBattery;
      liveRef.current?.screen.setOnBattery(onBattery);
    });
  }, [wanted]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (visible) {
      // A screen still leaving from a book that has closed again is not reused.
      if (liveRef.current && liveRef.current.phase !== "shown") dispose(liveRef.current);
      if (!liveRef.current) {
        const { style, theme } = drawnRef.current;
        try {
          liveRef.current = { screen: mountIdleScreen(host, { style, theme }), phase: "shown", timer: null };
        } catch (error) {
          console.warn("Idle screen unavailable", error);
          followReader();
          return;
        }
        liveRef.current.screen.setOnBattery(onBatteryRef.current);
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
  // turn transparent; the layer keeps the art's colour as it fades). html and
  // body turn in the same frame as the rest of the page: a layout effect.
  useLayoutEffect(() => {
    if (!ready || !transparent) return;
    for (const element of [document.documentElement, document.body]) element.style.backgroundColor = "transparent";
  }, [transparent, ready]);
  useEffect(() => {
    if (!ready) return;
    const live = liveRef.current;
    if (transparent && live && live.phase !== "shown") crossfade(live);
    else if (transparent && live) dispose(live);
    else if (!live) followReader();
  }, [transparent, ready]);
  useEffect(() => subscribeRecolorSettings(() => { if (!liveRef.current) followReader(); }), []);

  useEffect(() => () => dispose(liveRef.current), []);

  return <div ref={hostRef} className="idle-screen-host" />;
}
