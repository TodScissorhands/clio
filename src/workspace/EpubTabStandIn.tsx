/**
 * What the shell webview shows over an EPUB tab's reader (EPUB tabs). The
 * reader is a webview of its own, layered under the shell: while the shell's
 * tab chrome is up (the footer list, the Ctrl+Tab previews, the tab switcher,
 * an error) the shell lies over the reader, transparent but for its chrome, so
 * the book stays on screen, live. This is that layer: an empty, transparent
 * reading area, an opaque footer exactly over the reader's, whose empty title
 * box the shell's TabFooter covers, and the tab switcher palette. Nothing here
 * animates.
 */
import { ReaderCommandPalette } from "../reader/ReaderCommandPalette";
import type { TabSwitcherSource } from "../reader/TabSwitcher";
import { fullTitle } from "./tabTitles";

type Props = {
  name: string;
  /** The footer's empty title box, which TabFooter covers (the same role as a PDF reader's). */
  onTitleSlot: (element: HTMLElement | null) => void;
  /** The pointer left the footer (the list it showed for a hovered EPUB footer ends). */
  onFooterLeave: () => void;
  /** The tab switcher, while it is open from this tab (b, @, the Tabs row). */
  switcher: TabSwitcherSource | null;
  query: string;
  onQueryChange: (query: string) => void;
  onCloseSwitcher: () => void;
};

export function EpubTabStandIn({ name, onTitleSlot, onFooterLeave, switcher, query, onQueryChange, onCloseSwitcher }: Props) {
  return (
    <div className="epub-stand-in" aria-label={`${fullTitle(name)} (EPUB)`}>
      <div className="epub-stand-in__area" onPointerMove={onFooterLeave} />
      <footer className="status-bar epub-stand-in__footer" aria-hidden="true" onPointerLeave={onFooterLeave}>
        <span className="status-title" ref={onTitleSlot} />
        <span className="status-commands"><span className="status-commands-word">Commands </span>:</span>
      </footer>
      {switcher && <ReaderCommandPalette rows={[]} listKey="epub-tab-switcher" query={query}
        // Backspace over the `@` leaves the switcher, back to the book.
        onQueryChange={next => { if (next.startsWith("@")) onQueryChange(next); else onCloseSwitcher(); }}
        onClose={onCloseSwitcher} onRun={() => {}} filtered={query.length > 1} kind="column" ariaLabel="Tabs"
        switcher={switcher} switcherFilter={query.slice(1)} />}
    </div>
  );
}
