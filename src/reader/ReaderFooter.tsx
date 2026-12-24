/**
 * The one footer (docs/DESIGN.md, Footer), drawn by both readers and by the
 * shell where it stands in for one: over an EPUB tab's reader, and under the
 * picture of a page. From the left: the title, where the book is, what is
 * being typed (`/ query`, `Go to 12`), what a search found, a message, and
 * the commands. The title goes while something is typed.
 */
import { useId, useRef } from "react";
import type { CSSProperties, ReactNode, Ref } from "react";
import type { ReaderOverlay } from "./interactions";
import "./ReaderStatus.css";

type FooterInput = {
  inputRef: Ref<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

type Props = {
  /** What is open: an input takes the title's place, the palette the commands'. */
  overlay?: ReaderOverlay;
  /** The left side: the empty box the shell's tab title lies over, or a title of its own. */
  title?: ReactNode;
  /** Where the book is: `Page 40 / 99` or `40 %`. */
  place: ReactNode;
  search?: FooterInput;
  /** `3 / 54 matches` (searchStatus); shown at rest too, for n and N. */
  searchStatus?: string;
  /** `range`: what may be typed, such as `1–99`; `error`: why it was not. */
  jump?: FooterInput & { label: string; range: string; error: string };
  /** One more input (the PDF reader's colours). */
  children?: ReactNode;
  messages?: readonly (string | null | undefined | false)[];
  /** The palette was never opened: the word Commands shows, not only on hover. */
  commandsHint?: boolean;
  /** Opens the palette, on press. */
  onCommands?: () => void;
  /** Opens the palette of the reader under the shell, on click. */
  onCommandsClick?: () => void;
  footerRef?: Ref<HTMLElement>;
  className?: string;
  label?: string;
  live?: "polite" | "off";
  /** Drawn for the eye only: another footer says the same. */
  hidden?: boolean;
  style?: CSSProperties;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
};

/** An EPUB's place: how much of the book is read (nothing until it is known). */
export function percentPlace(percent: number | null | undefined): string {
  return percent == null ? "" : `${percent} %`;
}

export function ReaderFooter({ overlay = null, title, place, search, searchStatus, jump, children, messages = [], commandsHint, onCommands, onCommandsClick,
  footerRef, className, label, live, hidden, style, onPointerEnter, onPointerLeave }: Props) {
  const rangeId = useId(), errorId = useId();
  const pressed = useRef(false);
  const words = <><span className="status-commands-word">Commands </span>:</>;
  return (
    <footer ref={footerRef} className={className ? `status-bar ${className}` : "status-bar"} style={style} aria-label={label} aria-live={live}
      aria-hidden={hidden ? true : undefined} data-overlay={overlay ?? undefined} data-commands-hint={commandsHint ? "true" : undefined}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      {overlay === null && title}
      <span className="status-document">{place}</span>
      {overlay === "search" && search && <>
        <span className="status-prefix">/</span>
        <input ref={search.inputRef} className="status-input" aria-label="Search document" placeholder="Search"
          value={search.value} disabled={search.disabled} onChange={event => search.onChange(event.currentTarget.value)} />
      </>}
      {searchStatus && (overlay === null || overlay === "search") && <span className="search-status" role="status" title={searchStatus}>{searchStatus}</span>}
      {overlay === "jump" && jump && <>
        <span className="status-prefix">Go to</span>
        <input ref={jump.inputRef} className="status-input" aria-label={jump.label} aria-invalid={jump.error ? true : undefined}
          aria-describedby={jump.error ? errorId : rangeId} inputMode="numeric" placeholder={jump.range}
          value={jump.value} disabled={jump.disabled} onChange={event => jump.onChange(event.currentTarget.value)} />
        <span id={rangeId} className="status-range" hidden={!!jump.error}>{jump.range}</span>
        <span id={errorId} className={jump.error ? "status-feedback" : "visually-hidden"} role="alert" title={jump.error}>{jump.error}</span>
      </>}
      {children}
      {messages.map((message, index) => message && <span key={index} className="status-feedback" role="status">{message}</span>)}
      {overlay === null && (onCommandsClick
        ? <button className="status-commands" tabIndex={-1} onPointerDown={event => event.preventDefault()} onClick={onCommandsClick}>{words}</button>
        : onCommands
          ? <button className="status-commands" aria-label="Open reader commands (:)"
            // On press, before a selection in the page is lost; a click without one is the keyboard's.
            onPointerDown={event => { event.preventDefault(); pressed.current = true; onCommands(); }}
            onPointerUp={() => { pressed.current = false; }}
            onMouseDown={event => {
              event.preventDefault();
              if (pressed.current) { pressed.current = false; return; }
              onCommands();
            }}
            onClick={event => { if (!event.detail) onCommands(); }}>{words}</button>
          : <span className="status-commands">{words}</span>)}
    </footer>
  );
}
