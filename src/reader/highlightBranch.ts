/**
 * The olive branch the highlight colours grow on (HighlightPanel.tsx), after
 * the app icon: five leaves to press, slim silver ones between them, all
 * placed along one curved stem. Drawn in a 218 by 58 box, where the chrome's
 * 11 px letters are 13 high.
 */
type Point = readonly [number, number];
export type Leaf = { transform: string; number: { x: number; y: number } };

export const BRANCH_BOX = "0 0 218 58";
const START: Point = [2, 34], BEND: Point = [98, 42], END: Point = [186, 19];
export const STEM = `M${START}Q${BEND} ${END}`;
/** One leaf along its own x axis, from the stem to the tip, and its shaded lower half. */
export const LEAF = "M0 0C9-12 27-12 41-1C28 9 10 10 0 0Z", LEAF_SHADE = "M0 0C13-1 28-1 41-1C28 9 10 10 0 0Z";

const round = (value: number) => Math.round(value * 10) / 10;
/** The place on the stem at `t` (0 to 1), and the stem's direction there in degrees. */
function onStem(t: number) {
  const at = (k: 0 | 1) => (1 - t) ** 2 * START[k] + 2 * t * (1 - t) * BEND[k] + t * t * END[k];
  const slope = (k: 0 | 1) => (1 - t) * (BEND[k] - START[k]) + t * (END[k] - BEND[k]);
  return { x: at(0), y: at(1), angle: Math.atan2(slope(1), slope(0)) * 180 / Math.PI };
}
function leaf(t: number, turn: number, scale = ""): Leaf {
  const { x, y, angle } = onStem(t), degrees = angle + turn, radians = degrees * Math.PI / 180;
  return {
    transform: `translate(${round(x)} ${round(y)}) rotate(${round(degrees)})${scale && ` scale(${scale})`}`,
    number: { x: round(x + 20 * Math.cos(radians)), y: round(y + 20 * Math.sin(radians) - 0.5) },
  };
}
/** How far the page's colour reaches round the branch, as strokes: the last is solid. */
export const FADE_WIDTHS = [28, 25, 22, 19, 16, 13, 10];
const PLACES = [0.06, 0.25, 0.44, 0.64, 0.82];
/** In key order, by turns over and under the stem. */
export const COLOR_LEAVES = PLACES.map((t, at) => leaf(t, at % 2 ? 24 : -30));
export const SILVER_LEAVES = [
  ...PLACES.map((t, at) => leaf(t, at % 2 ? -36 : 33, "0.66 0.5")),
  ...[0.155, 0.345, 0.54, 0.73, 0.9].map((t, at) => leaf(t, at % 2 ? 30 : -33, "0.5 0.42")),
  leaf(0.99, -3, "0.72 0.55"), leaf(0.95, 30, "0.55 0.45"),
];
