/**
 * The tab interface (docs/DESIGN.md, Document tabs): no tab bar, only the
 * footer and, while Ctrl+Tab is held, a row of page previews.
 *
 * - TabFooter is one shell element laid over the shown reader's (empty)
 *   footer title element, so switching never remounts it: the current tab's
 *   short title at rest (dim, so what takes its place stands out: a message
 *   in the reader's own footer, for which it steps aside); a terminal-style window list of the tabs in tab
 *   order (tabList.ts, always one line) while Alt is held or the pointer is
 *   on the footer; the full title for about a second after a switch made with
 *   no list showing (the whisper); and, once the switcher's previews show,
 *   the same list with the selection lit.
 * - TabSwitcherTiles floats the previews above the footer.
 *
 * Colours come from the active metal ramp (useMetalRamp, set on the app root).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { rampVariables } from "../ambient/core/themes";
import { currentIdleSettings, subscribeIdleSettings } from "../settings/globalSettings";
import type { TabId, WorkspaceTab } from "./tabs";
import type { TabSwitcher } from "./useWorkspaceTabs";
import type { TabThumb } from "./tabPicture";
import { tabFullTitle, tabShortTitle, WHISPER_MS } from "./tabTitles";
import { planTabList } from "./tabList";
import type { TabListPlan } from "./tabList";
import "./TabChrome.css";

export { WHISPER_MS };

let measureContext: CanvasRenderingContext2D | null | undefined;
let measureFont = "";
const measureCache = new Map<string, number>();
/**
 * Text widths in `font`, from one shared canvas context (cached per text,
 * cleared when the font changes); null where there is no 2D canvas.
 */
function textMeasure(font: string): ((text: string) => number) | null {
  if (measureContext === undefined) measureContext = document.createElement("canvas").getContext("2d");
  const context = measureContext;
  if (!context) return null;
  if (font !== measureFont) { measureFont = font; measureCache.clear(); }
  return text => {
    let width = measureCache.get(text);
    if (width === undefined) {
      context.font = font;
      width = context.measureText(text).width;
      measureCache.set(text, width);
    }
    return width;
  };
}

/** The active metal ramp's stops (light to dark) as CSS variables; "mono" uses Graphite. */
export function useMetalRamp(): Record<string, string> {
  const [theme, setTheme] = useState(() => currentIdleSettings().theme);
  useEffect(() => subscribeIdleSettings(settings => setTheme(settings.theme)), []);
  return useMemo(() => rampVariables(theme), [theme]);
}

type FooterProps = {
  /**
   * The shown reader's empty footer title element, whose box the tab footer
   * covers; null while it has none (a waking tab, or a footer input is open).
   */
  target: HTMLElement | null;
  tabs: readonly WorkspaceTab[];
  activeId: TabId;
  awake: readonly TabId[];
  switcher: TabSwitcher | null;
  /**
   * The list is asked for from outside this element: Alt is held (useEpubTabs
   * keeps that across switches), or the pointer is over an EPUB reader's
   * footer (the shell then shows itself in the reader's place).
   */
  listed?: boolean;
  /** "Opening …", while a slow document has not appeared yet: in the title's place, without the list. */
  opening?: string | null;
};

type Box = { left: number; top: number; width: number; height: number };

/**
 * Follows the box of the shown reader's footer title element: its left and
 * width, and the footer's top and height (the title element is empty, so the
 * footer's centring gives it no height of its own). While there is none, it
 * keeps the last box (a waking tab's footer comes back in the same place),
 * unless the shown footer has an input open (an EPUB tab's tab switcher too),
 * or an EPUB tab's reader shows its own footer: then it reports hidden.
 */
function useTitleBox(target: HTMLElement | null): { box: Box | null; hidden: boolean } {
  const [box, setBox] = useState<Box | null>(null);
  const [hidden, setHidden] = useState(false);
  useLayoutEffect(() => {
    if (!target) {
      const footer = document.querySelector<HTMLElement>('.workspace-slot[data-shown="true"] .status-bar');
      // Over an EPUB tab, the reader's own footer shows (EpubTabStandIn).
      setHidden(!!footer?.dataset.overlay || !!document.querySelector('.epub-stand-in[data-own-footer="true"], .epub-stand-in[data-overlay="true"]'));
      return;
    }
    setHidden(false);
    const bar = target.closest<HTMLElement>(".status-bar") ?? target;
    const measure = () => {
      const span = target.getBoundingClientRect(), row = bar.getBoundingClientRect();
      const next = { left: span.left, top: row.top, width: span.width, height: row.height };
      setBox(current => current && current.left === next.left && current.top === next.top && current.width === next.width && current.height === next.height
        ? current : next);
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(target);
    if (bar !== target) observer?.observe(bar);
    window.addEventListener("resize", measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [target]);
  return { box, hidden };
}

/**
 * The message in the shown reader's footer (`data-message`: its id, higher is
 * newer), or null. Read again before the change is painted, so the title and
 * the message are never both on screen.
 */
function useReaderMessage(target: HTMLElement | null): number | null {
  const [id, setId] = useState<number | null>(null);
  useLayoutEffect(() => {
    const bar = target?.closest<HTMLElement>(".status-bar");
    const read = () => setId(bar?.dataset.message ? Number(bar.dataset.message) : null);
    read();
    if (!bar) return;
    const observer = new MutationObserver(() => flushSync(read));
    observer.observe(bar, { attributes: true, attributeFilter: ["data-message"] });
    return () => observer.disconnect();
  }, [target]);
  return id;
}

/**
 * The footer's tab title: one element owned by the shell, laid over the shown
 * reader's footer title element, so a switch never remounts it. It holds two
 * layers that are always mounted: the title (short at rest, full during the
 * whisper) and the tab list. Only a mode change (rest and list) crossfades
 * them; a switch changes only text and the lit class.
 */
export function TabFooter({ target, tabs, activeId, awake, switcher, listed: asked = false, opening = null }: FooterProps) {
  const [hover, setHover] = useState(false);
  const [whisper, setWhisper] = useState<TabId | null>(null);
  // The planned list, with the tab ids it was planned for.
  const [planned, setPlanned] = useState<{ plan: TabListPlan; ids: TabId[] } | null>(null);
  const listRef = useRef<HTMLSpanElement>(null);
  const previous = useRef(activeId);
  // The previously active tab (flag "-"), updated in the render that switches.
  const [history, setHistory] = useState<{ active: TabId; previous: TabId | null }>({ active: activeId, previous: null });
  if (history.active !== activeId) setHistory({ active: activeId, previous: history.active });
  const previousId = history.active === activeId ? history.previous : history.active;
  const { box, hidden } = useTitleBox(target);
  const message = useReaderMessage(target);

  // Hovering anywhere on the shown footer opens the tab list (this element
  // lets the pointer through to it).
  useEffect(() => {
    const footer = target?.closest(".status-bar");
    if (!footer) return;
    const enter = () => setHover(true), leave = () => setHover(false);
    footer.addEventListener("pointerenter", enter);
    footer.addEventListener("pointerleave", leave);
    setHover(footer.matches(":hover"));
    return () => { footer.removeEventListener("pointerenter", enter); footer.removeEventListener("pointerleave", leave); };
  }, [target]);

  // The switcher's list shows only with its previews, so a quick tap never
  // shows it. It is the same tab-order list as the Alt list.
  const switching = !!switcher?.visible;
  const listed = switching || hover || asked;
  // The whisper and "Opening …" count as messages: a newer one covers them, and they cover an older one.
  const own = opening !== null ? "opening" : whisper === activeId ? "whisper" : null;
  const [since, setSince] = useState<{ own: typeof own; message: number }>({ own: null, message: 0 });
  if (since.own !== own) setSince({ own, message: message ?? 0 });
  const covered = message !== null && (own === null || since.own === own && message > since.message);
  const mode = switching ? "switcher" : hover || asked ? "list" : covered ? "message" : whisper === activeId ? "whisper" : "rest";
  const selected = switching ? switcher.order[switcher.index] : activeId;
  const tabOrder = tabs.map(tab => `${tab.id}:${tab.name}:${tab.title ?? ""}`).join("|");
  const width = box?.width ?? 0;

  // Whether the list showed before this render: a switch made from the list
  // (Alt+number, the switcher, a hovered footer) gets no whisper, since the
  // lit name was just seen; other switches whisper the full title.
  const listedAtCommit = useRef(false);
  const listedBefore = listedAtCommit.current;
  useLayoutEffect(() => { listedAtCommit.current = listed; });
  useLayoutEffect(() => {
    if (previous.current === activeId) return;
    previous.current = activeId;
    if (listedBefore || listed) { setWhisper(null); return; }
    setWhisper(activeId);
    const timer = window.setTimeout(() => setWhisper(null), WHISPER_MS);
    return () => window.clearTimeout(timer);
  }, [activeId]);

  // The list is planned to fit the footer on one line, measured in its font,
  // whether or not it shows (it is laid out while transparent). A switch
  // re-plans it before the next paint, with no transition.
  const ids = tabs.map(tab => tab.id);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || width <= 0) return;
    const style = getComputedStyle(list);
    const measure = textMeasure(`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
    if (!measure) return;
    // One pixel spare for rounding between the canvas and the laid-out text.
    setPlanned({ ids, plan: planTabList({ names: tabs, lit: ids.indexOf(selected), active: ids.indexOf(activeId),
      previous: previousId === null ? -1 : ids.indexOf(previousId) }, measure, Math.floor(width) - 1) });
  }, [width, tabOrder, activeId, previousId, selected]);

  const tone = (id: TabId, lit: boolean) => lit ? "tab-name is-lit" : awake.includes(id) ? "tab-name" : "tab-name is-asleep";
  const named = (id: TabId) => tabs.find(tab => tab.id === id) ?? { name: "" };
  const title = opening ?? (mode === "whisper" ? tabFullTitle(named(activeId)) : tabShortTitle(named(activeId)));
  const style = box ? { left: box.left, top: box.top, width: box.width, height: box.height } : undefined;

  return (
    <div className="tab-footer" data-mode={mode} style={style} hidden={!box || hidden} aria-hidden="true">
      <span className="tab-layer tab-title-layer">
        <span className={mode === "whisper" || opening !== null ? "tab-name is-lit tab-title" : "tab-name tab-title"}>{title}</span>
      </span>
      <span ref={listRef} className="tab-layer tab-list">
        {planned?.plan.start && <span className="tab-range">{planned.plan.start.text}</span>}
        {planned?.plan.tabs.map(tab => {
          const id = planned.ids[tab.index];
          return (
            <span key={id} className={tone(id, tab.lit)}>
              <span className="tab-index">{tab.number}</span>
              <span className="tab-label">{tab.name}</span>
              {tab.flag && <span className="tab-flag">{tab.flag}</span>}
            </span>
          );
        })}
        {planned?.plan.end && <span className="tab-range">{planned.plan.end.text}</span>}
      </span>
    </div>
  );
}

type TilesProps = {
  switcher: TabSwitcher | null;
  awake: readonly TabId[];
  thumb: (id: TabId) => TabThumb | null;
};

/**
 * The Ctrl+Tab previews: one floating page per tab, in tab order (as the footer list),
 * with no box or ground; the selected one has a thin light outline, the others
 * are much darker (asleep ones darker still). Past the window width the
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
          const url = thumb(id)?.url;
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
