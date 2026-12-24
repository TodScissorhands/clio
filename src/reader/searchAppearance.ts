import { parseHexColor } from "../pdf/recolor";

/** How search marks sit on a page of this colour, in both readers: ink stays readable under the fill; the current match's line is not blended. */
export function getSearchAppearance(background: string): { boundary: string; blend: "multiply" | "soft-light" } {
  const [r, g, b] = parseHexColor(background);
  const linear = (channel: number) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  const luminance = linear(r) * .2126 + linear(g) * .7152 + linear(b) * .0722;
  const darkBoundary = (luminance + .05) / .05 >= 1.05 / (luminance + .05);
  return darkBoundary
    ? { boundary: "#000000", blend: "multiply" }
    : { boundary: "#FFFFFF", blend: "soft-light" };
}
