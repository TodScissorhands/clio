/**
 * The one footer (docs/DESIGN.md, Footer), drawn by both readers and by the
 * shell where it stands in for one: over an EPUB tab's reader, and under the
 * picture of a page. From the left: the title, or what is there in its place
 * (a message, `/ query`, `Go to 12`), then where the book is and the commands,
 * which nothing on the left ever moves.
 */
import { useId, useRef } from "react";
import type { CSSProperties, ReactNode, Ref } from "react";
import type { ReaderOverlay } from "./interactions";
import { messageText } from "./footerMessages";
import type { FooterMessage, FooterPost } from "./footerMessages";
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
  /** The left side: the empty box the shell's tab title lies over (`boxRef`), or a title of its own (`full`: whole, on hover). */
  title?: { boxRef?: Ref<HTMLSpanElement>; className?: string; text?: string | null; full?: string } | null;
  /** Where the book is: `Page 40 / 99` or `40 %`. Without a title a message takes its place. */
  place: ReactNode;
  search?: FooterInput;
  /** `3 / 54 matches` (searchStatus), beside the search input. */
  searchStatus?: string;
  /** `range`: what may be typed, such as `1–99`; `error`: why it was not. */
  jump?: FooterInput & { label: string; range: string; error: string };
  /** One more input (the PDF reader's colours). */
  children?: ReactNode;
  /** In the title's place (footerMessages.ts). */
  message?: FooterPost | null;
  /** What a screen reader is told, once. */
  said?: string;
  /** A key that does something now, before the place. */
  keyHint?: ReactNode;
  /** Beside an open input. */
  note?: FooterMessage;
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
  /** The pointer may have left unseen: nothing here looks hovered (EpubTabStandIn). */
  pointerUnknown?: boolean;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
};

/** An EPUB's place: how much of the book is read (nothing until it is known). */
export function percentPlace(percent: number | null | undefined): string {
  return percent == null ? "" : `${percent} %`;
}

/** A message's bright and dim parts, in the footer and in the palette's bar. */
export function MessageParts({ message: { text, detail, detailFirst, error } }: { message: FooterMessage }) {
  const dim = detail && <span className="message-detail">{detail}</span>;
  return <>{detailFirst && dim}{detailFirst && dim && " "}<span className={error ? "message-text message-error" : "message-text"}>{text}</span>{!detailFirst && dim && " "}{!detailFirst && dim}</>;
}

export function ReaderFooter({ overlay = null, title, place, search, searchStatus, jump, children, message = null, said, keyHint, note, commandsHint, onCommands, onCommandsClick,
  footerRef, className, label, live, hidden, style, pointerUnknown, onPointerEnter, onPointerLeave }: Props) {
  const rangeId = useId(), errorId = useId();
  const pressed = useRef(false);
  const words = <><span className="status-commands-word">Commands </span>:</>;
  const shown = overlay === null ? message : null;
  const editing = overlay !== null && overlay !== "commands";
  return (
    <footer ref={footerRef} className={className ? `status-bar ${className}` : "status-bar"} style={style} aria-label={label} aria-live={live}
      aria-hidden={hidden ? true : undefined} data-overlay={overlay ?? undefined} data-commands-hint={commandsHint ? "true" : undefined}
      data-pointer-unknown={pointerUnknown ? "true" : undefined}
      // The shell's tab title (TabFooter), which lies over this one's box, steps aside for it.
      data-message={shown?.id}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      {overlay === null && (title || shown) && <span ref={title?.boxRef} className={title?.className ? `status-title ${title.className}` : "status-title"}
        title={shown ? messageText(shown.message) : title?.full}>
        {shown
          // Said by the line below, so one that comes back is not said again.
          ? <span className={`status-message ${shown.source === "search" ? "search-status" : shown.source === "whisper" ? "" : "status-feedback"}`} aria-hidden="true">
            <MessageParts message={shown.message} /></span>
          : title?.text && <span className="status-title-text">{title.text}</span>}
      </span>}
      {editing && <span className="status-editor">
        {overlay === "search" && search && <>
          <span className="status-prefix">/</span>
          <input ref={search.inputRef} className="status-input" aria-label="Search document" placeholder="Search"
            value={search.value} disabled={search.disabled} onChange={event => search.onChange(event.currentTarget.value)} />
          {searchStatus && <span className="search-status" role="status" title={searchStatus}>{searchStatus}</span>}
        </>}
        {overlay === "jump" && jump && <>
          <span className="status-prefix">Go to</span>
          <input ref={jump.inputRef} className="status-input" aria-label={jump.label} aria-invalid={jump.error ? true : undefined}
            aria-describedby={jump.error ? errorId : rangeId} inputMode="numeric" placeholder={jump.range}
            value={jump.value} disabled={jump.disabled} onChange={event => jump.onChange(event.currentTarget.value)} />
          <span id={rangeId} className="status-range" hidden={!!jump.error}>{jump.range}</span>
          <span id={errorId} className={jump.error ? "status-feedback message-error" : "visually-hidden"} role="alert" title={jump.error}>{jump.error}</span>
        </>}
        {children}
        {note && <span className="status-feedback" aria-hidden="true"><MessageParts message={note} /></span>}
      </span>}
      {overlay === null && keyHint}
      {(title || !shown) && <span className="status-document">{place}</span>}
      <span className="visually-hidden" role="status">{said}</span>
      {overlay === null ? (onCommandsClick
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
          : <span className="status-commands">{words}</span>)
        // It stays drawn while an input is open: the page number does not move, and nothing is empty after it.
        : editing && <span className="status-commands-room" aria-hidden="true">{words}</span>}
    </footer>
  );
}
