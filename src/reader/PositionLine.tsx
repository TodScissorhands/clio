/**
 * The vertical position line along a column list's right rule (docs/DESIGN.md,
 * Commands and focus): the track, and a brighter segment over the rows in view.
 * Shown only when the list has more entries than it shows (paletteModel.positionLine).
 */
export function PositionLine({ line }: { line: { top: number; height: number } }) {
  return <div className="command-position" aria-hidden="true"><i style={{ top: `${line.top * 100}%`, height: `${line.height * 100}%` }} /></div>;
}
