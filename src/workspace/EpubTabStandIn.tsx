/**
 * What the shell webview shows over an EPUB tab's reader (EPUB tabs). The
 * reader is a webview of its own, layered under the shell, which lies over it
 * transparent but for its chrome, so the book stays on screen, live. While the
 * book is read the shell takes the pointer only in its footer; while its tab
 * chrome is up (the footer list, the Ctrl+Tab previews, the tab switcher, an
 * error) it takes it everywhere (main_view.rs). This is that layer: an empty,
 * transparent reading area, the tab's footer, and the tab switcher palette.
 * The footer is the one a PDF tab has, exactly over the reader's: an empty
 * title box the shell's TabFooter covers, where the book is (sent by its
 * reader), and the commands. While the reader has something of its own in its
 * footer (search, a message, the palette) there is none here, as a PDF reader
 * drops its title then; only the tab list covers a message there. Nothing here animates.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ReaderCommandPalette } from "../reader/ReaderCommandPalette";
import { percentPlace, ReaderFooter } from "../reader/ReaderFooter";
import type { TabSwitcherSource } from "../reader/TabSwitcher";
import { currentHints } from "../settings/globalSettings";
import { tabFullTitle } from "./tabTitles";
import { type EpubLocation, pointerMoved } from "./useEpubTabs";

type Props = {
  name: string;
  /** The book's own title, if known. */
  title?: string | null;
  /** The footer's empty title box, which TabFooter covers (the same role as a PDF reader's). */
  onTitleSlot: (element: HTMLElement | null) => void;
  /** The pointer left the footer (the list it showed for a hovered EPUB footer ends). */
  onFooterLeave: () => void;
  /**
   * This footer came back after the reader's own, and the shell has not seen the pointer since: it may have
   * left over the reader, so what the engine still calls hovered does not count.
   */
  pointerUnknown: boolean;
  onPointerUnknown: (unknown: boolean) => void;
  /** Where the book is, as its reader last said. */
  location: EpubLocation | null;
  /** How tall the footer is in CSS pixels (0: none, the reader's own shows). */
  onFooterHeight: (height: number) => void;
  /** A slow open is announced in the title's place: this footer then shows, also over an older message in the reader's own. */
  opening: boolean;
  /** The tab list shows (Alt, the pointer on the footer, the Ctrl+Tab previews): over any message, never over an input. */
  listed: boolean;
  /** "Commands :" was clicked: the reader's palette opens. */
  onCommands: () => void;
  /** The tab switcher, while it is open from this tab (b, @, the Tabs row). */
  switcher: TabSwitcherSource | null;
  query: string;
  onQueryChange: (query: string) => void;
  onCloseSwitcher: () => void;
};

export function EpubTabStandIn({ name, title, onTitleSlot, onFooterLeave, pointerUnknown, onPointerUnknown, location, onFooterHeight, opening, listed, onCommands, switcher, query, onQueryChange, onCloseSwitcher }: Props) {
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  // The pointer is on this footer, whose list shows (TabFooter): a message does not take it away.
  const [hovered, setHovered] = useState(false);
  const returning = useRef(false), pointerAt = useRef<{ x: number; y: number } | null>(null);
  // Whether the reader's message was there before "Opening …": a newer one shows over it.
  const [older, setOlder] = useState({ opening, message: false });
  const message = !!location?.ownFooter && !location.input;
  if (older.opening !== opening) setOlder({ opening, message: opening && message });
  else if (older.message && !message) setOlder({ opening, message: false });
  useLayoutEffect(() => {
    if (!footer) { onFooterHeight(0); setHovered(false); return; }
    if (returning.current) onPointerUnknown(true);
    returning.current = true;
    const measure = () => onFooterHeight(footer.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    return () => observer.disconnect();
  }, [footer, onFooterHeight, onPointerUnknown]);
  // A move the shell sees at a new place says where the pointer is (WebKit repeats the last place by itself).
  useEffect(() => {
    const move = (event: PointerEvent) => {
      const moved = pointerMoved(pointerAt.current, event);
      pointerAt.current = { x: event.screenX, y: event.screenY };
      if (moved) onPointerUnknown(false);
    };
    window.addEventListener("pointermove", move, true);
    return () => { window.removeEventListener("pointermove", move, true); onPointerUnknown(false); };
  }, [onPointerUnknown]);
  const own = !!location?.input || message && !listed && !(hovered && !pointerUnknown) && !(opening && older.message);
  return (
    <div className="epub-stand-in" aria-label={`${tabFullTitle({ name, title })} (EPUB)`} data-own-footer={own ? "true" : undefined}
      data-overlay={switcher ? "true" : undefined}>
      <div className="epub-stand-in__area" onPointerMove={onFooterLeave} />
      {/* With the tab switcher open its input takes the footer, as a PDF's palette does. */}
      {!own && <ReaderFooter footerRef={setFooter} className="epub-stand-in__footer" hidden pointerUnknown={pointerUnknown}
        onPointerEnter={() => setHovered(true)} onPointerLeave={() => { setHovered(false); onFooterLeave(); }}
        overlay={switcher ? "commands" : null} commandsHint={!currentHints().commandsSeen} onCommandsClick={onCommands}
        title={{ boxRef: onTitleSlot }}
        place={!switcher && <span className="status-page">{percentPlace(location?.progress)}</span>} />}
      {switcher && <ReaderCommandPalette rows={[]} listKey="epub-tab-switcher" query={query}
        // Backspace over the `@` leaves the switcher, back to the book.
        onQueryChange={next => { if (next.startsWith("@")) onQueryChange(next); else onCloseSwitcher(); }}
        onClose={onCloseSwitcher} onRun={() => {}} filtered={query.length > 1} kind="column" ariaLabel="Tabs"
        switcher={switcher} switcherFilter={query.slice(1)} />}
    </div>
  );
}
