/**
 * The tab interface (docs/DESIGN.md, Document tabs): no tab bar, only the
 * footer and, while Ctrl+Tab is held, a row of page previews.
 *
 * - TabFooter renders inside the shown reader's footer title element: the
 *   current tab's short title at rest; every tab, numbered for Alt+1–9, while
 *   Alt is held or the pointer is on the footer; the full title for about a
 *   second after a switch (the whisper); and, while the switcher is open, every
 *   tab in recent order with the selected one lit.
 * - TabSwitcherTiles floats the previews above the footer.
 *
 * Colours come from the active metal ramp (useMetalRamp, set on the app root).
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { METAL_RAMPS } from "../ambient/core/themes";
import type { MetalId } from "../ambient/core/themes";
import { currentIdleSettings, subscribeIdleSettings } from "../settings/globalSettings";
import type { TabId, WorkspaceTab } from "./tabs";
import type { TabSwitcher } from "./useWorkspaceTabs";
import { fullTitle, shortTitle, titleInitials } from "./tabTitles";
import "./TabChrome.css";

/** How long the whisper keeps the full title after a switch before it fades back. */
export const WHISPER_MS = 1000;

/** The active metal ramp's stops (light to dark) as CSS variables; "mono" uses Graphite. */
export function useMetalRamp(): Record<string, string> {
  const ramp = (theme: string) => METAL_RAMPS[(theme in METAL_RAMPS ? theme : "graphite") as MetalId].stops;
  const [stops, setStops] = useState(() => ramp(currentIdleSettings().theme));
  useEffect(() => subscribeIdleSettings(settings => setStops(ramp(settings.theme))), []);
  return { "--tab-s1": stops[0], "--tab-s2": stops[1], "--tab-s3": stops[2], "--tab-s4": stops[3] };
}

/** True while Alt alone is held (released, or the window loses focus, ends it). */
function useAltHeld(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = (event: KeyboardEvent) => { if (event.key === "Alt" && !event.ctrlKey && !event.metaKey) setHeld(true); };
    const up = (event: KeyboardEvent) => { if (event.key === "Alt") setHeld(false); };
    const blur = () => setHeld(false);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", blur);
    };
  }, []);
  return held;
}

type FooterProps = {
  /** The shown reader's footer title element; null while it has none (a waking tab). */
  target: HTMLElement | null;
  tabs: readonly WorkspaceTab[];
  activeId: TabId;
  awake: readonly TabId[];
  switcher: TabSwitcher | null;
};

/** The footer's tab title, portalled into the shown reader's footer. */
export function TabFooter({ target, tabs, activeId, awake, switcher }: FooterProps) {
  const alt = useAltHeld();
  const [hover, setHover] = useState(false);
  const [whisper, setWhisper] = useState<TabId | null>(null);
  const [compact, setCompact] = useState(false);
  const listRef = useRef<HTMLSpanElement>(null);
  const previous = useRef(activeId);

  // Hovering anywhere on the footer opens the tab list.
  useEffect(() => {
    const footer = target?.closest(".status-bar");
    if (!footer) return;
    const enter = () => setHover(true), leave = () => setHover(false);
    footer.addEventListener("pointerenter", enter);
    footer.addEventListener("pointerleave", leave);
    setHover(footer.matches(":hover"));
    return () => { footer.removeEventListener("pointerenter", enter); footer.removeEventListener("pointerleave", leave); };
  }, [target]);

  // The whisper: the new tab's full title for about a second after a switch.
  useEffect(() => {
    if (previous.current === activeId) return;
    previous.current = activeId;
    setWhisper(activeId);
    const timer = window.setTimeout(() => setWhisper(null), WHISPER_MS);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  const number = (id: TabId) => tabs.findIndex(tab => tab.id === id) + 1;
  const tone = (id: TabId, lit: boolean) => lit ? "tab-name is-lit" : awake.includes(id) ? "tab-name" : "tab-name is-asleep";
  const name = (id: TabId) => tabs.find(tab => tab.id === id)?.name ?? "";

  // The switcher list is keyed by the switcher session (its order), so it
  // mounts once when switching starts; each press only moves the lit class.
  const mode = switcher ? "switcher" : alt || hover ? "list" : whisper === activeId ? "whisper" : "rest";
  const listOrder = switcher ? switcher.order : tabs.map(tab => tab.id);
  const selected = switcher ? switcher.order[switcher.index] : activeId;

  // A list that does not fit shows the other tabs as initials (the lit one keeps its name).
  useLayoutEffect(() => {
    if (mode !== "list" && mode !== "switcher") { setCompact(false); return; }
    const list = listRef.current;
    if (list && !compact && list.scrollWidth > list.clientWidth + 1) setCompact(true);
  }, [mode, compact, tabs, listOrder.join()]);

  let content;
  if (mode === "rest") {
    content = <span className="tab-name is-lit tab-title">{shortTitle(name(activeId))}</span>;
  } else if (mode === "whisper") {
    content = <span className="tab-name is-lit tab-title tab-whisper" title={fullTitle(name(activeId))}>{fullTitle(name(activeId))}</span>;
  } else {
    content = (
      <span ref={listRef} className="tab-list" key={switcher ? `switcher:${switcher.order.join()}` : "list"}>
        {listOrder.map(id => {
          const lit = id === selected;
          const n = number(id);
          return (
            <span key={id} className={tone(id, lit)}>
              {n >= 1 && n <= 9 && <sup className="tab-number">{n}</sup>}
              {compact && !lit ? titleInitials(name(id)) : shortTitle(name(id))}
            </span>
          );
        })}
      </span>
    );
  }
  // Stays mounted while the shown reader has no title element, so a switch to
  // a waking tab still gets its whisper once the footer appears.
  return target && createPortal(<span className="tab-footer" data-mode={mode}>{content}</span>, target);
}

type TilesProps = {
  switcher: TabSwitcher | null;
  awake: readonly TabId[];
  thumb: (id: TabId) => string | null;
};

/**
 * The Ctrl+Tab previews: one floating page per tab, in the switcher's order,
 * with no box or ground; the selected one has a thin light outline, the others
 * are a little darker (asleep ones darker still). Past the window width the
 * row scrolls to keep the selected page in view, its far end fading out.
 */
export function TabSwitcherTiles({ switcher, awake, thumb }: TilesProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  const visible = !!switcher?.visible;
  useLayoutEffect(() => {
    const row = rowRef.current, tile = selectedRef.current;
    if (!row) return;
    setOverflow(row.scrollWidth > row.clientWidth + 1);
    if (!tile) return;
    if (tile.offsetLeft < row.scrollLeft) row.scrollLeft = tile.offsetLeft;
    else if (tile.offsetLeft + tile.offsetWidth > row.scrollLeft + row.clientWidth) {
      row.scrollLeft = tile.offsetLeft + tile.offsetWidth - row.clientWidth;
    }
  }, [switcher?.index, visible]);
  if (!switcher) return null;
  const selected = switcher.order[switcher.index];
  return (
    <div className="tab-tiles" data-visible={visible ? "true" : "false"} data-overflow={overflow ? "true" : undefined} aria-hidden="true">
      <div className="tab-tiles-row" ref={rowRef}>
        {switcher.order.map(id => {
          const url = thumb(id);
          return (
            <div key={id} ref={id === selected ? selectedRef : undefined}
              className={`tab-tile${id === selected ? " is-selected" : ""}${awake.includes(id) ? "" : " is-asleep"}`}>
              {url ? <img src={url} alt="" draggable={false} /> : <span className="tab-tile-blank" />}
            </div>
          );
        })}
      </div>
    </div>
  );
}
