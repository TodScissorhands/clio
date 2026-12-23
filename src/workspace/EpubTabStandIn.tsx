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
 * drops its title then. Nothing here animates.
 */
import { useLayoutEffect, useState } from "react";
import { ReaderCommandPalette } from "../reader/ReaderCommandPalette";
import type { TabSwitcherSource } from "../reader/TabSwitcher";
import { currentHints } from "../settings/globalSettings";
import { tabFullTitle } from "./tabTitles";
import type { EpubLocation } from "./useEpubTabs";

/** Where an EPUB tab's book is, in the shell's footer: over its reader, and under its picture while it wakes. */
export function EpubFooterLocation({ location }: { location: EpubLocation | null }) {
  return (
    <span className="status-document epub-stand-in__location">
      {location?.progress != null && <span className="epub-stand-in__progress">{location.progress}% · </span>}
      <span className="epub-stand-in__chapter">{location?.text || "EPUB"}</span>
    </span>
  );
}

type Props = {
  name: string;
  /** The book's own title, if known. */
  title?: string | null;
  /** The footer's empty title box, which TabFooter covers (the same role as a PDF reader's). */
  onTitleSlot: (element: HTMLElement | null) => void;
  /** The pointer left the footer (the list it showed for a hovered EPUB footer ends). */
  onFooterLeave: () => void;
  /** Where the book is, as its reader last said (none yet: "EPUB"). */
  location: EpubLocation | null;
  /** How tall the footer is in CSS pixels (0: none, the reader's own shows). */
  onFooterHeight: (height: number) => void;
  /** "Commands :" was clicked: the reader's palette opens. */
  onCommands: () => void;
  /** The tab switcher, while it is open from this tab (b, @, the Tabs row). */
  switcher: TabSwitcherSource | null;
  query: string;
  onQueryChange: (query: string) => void;
  onCloseSwitcher: () => void;
};

export function EpubTabStandIn({ name, title, onTitleSlot, onFooterLeave, location, onFooterHeight, onCommands, switcher, query, onQueryChange, onCloseSwitcher }: Props) {
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!footer) { onFooterHeight(0); return; }
    const measure = () => onFooterHeight(footer.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(footer);
    return () => observer.disconnect();
  }, [footer, onFooterHeight]);
  const own = location?.ownFooter ?? false;
  return (
    <div className="epub-stand-in" aria-label={`${tabFullTitle({ name, title })} (EPUB)`} data-own-footer={own ? "true" : undefined}
      data-overlay={switcher ? "true" : undefined}>
      <div className="epub-stand-in__area" onPointerMove={onFooterLeave} />
      {!own && <footer ref={setFooter} className="status-bar epub-stand-in__footer" aria-hidden="true" onPointerLeave={onFooterLeave}
        data-commands-hint={currentHints().commandsSeen ? undefined : "true"}>
        {/* With the tab switcher open its input takes the footer, as a PDF's palette does. */}
        {!switcher && <>
          <span className="status-title" ref={onTitleSlot} />
          <EpubFooterLocation location={location} />
          <button className="status-commands" tabIndex={-1} onPointerDown={event => event.preventDefault()} onClick={onCommands}>
            <span className="status-commands-word">Commands </span>:</button>
        </>}
      </footer>}
      {switcher && <ReaderCommandPalette rows={[]} listKey="epub-tab-switcher" query={query}
        // Backspace over the `@` leaves the switcher, back to the book.
        onQueryChange={next => { if (next.startsWith("@")) onQueryChange(next); else onCloseSwitcher(); }}
        onClose={onCloseSwitcher} onRun={() => {}} filtered={query.length > 1} kind="column" ariaLabel="Tabs"
        switcher={switcher} switcherFilter={query.slice(1)} />}
    </div>
  );
}
