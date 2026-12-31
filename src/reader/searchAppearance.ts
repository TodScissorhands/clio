import { parseHexColor } from "../pdf/recolor";

function luminanceOf(color: string): number {
  const [r, g, b] = parseHexColor(color);
  const linear = (channel: number) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
  return linear(r) * .2126 + linear(g) * .7152 + linear(b) * .0722;
}

/** How search marks sit on a page of this colour, in both readers: ink stays readable under the fill; the current match's line is not blended. */
export function getSearchAppearance(background: string): { boundary: string; blend: "multiply" | "soft-light" } {
  const luminance = luminanceOf(background);
  const darkBoundary = (luminance + .05) / .05 >= 1.05 / (luminance + .05);
  return darkBoundary
    ? { boundary: "#000000", blend: "multiply" }
    : { boundary: "#FFFFFF", blend: "soft-light" };
}

/** How saved highlights sit on a page of this colour, in both readers. On a tinted light page (Tan) their yellow is near the page's own colour, so it is stronger there and multiplied, which leaves the ink dark. */
export function getHighlightAppearance(background: string): { opacity: string; blend: "multiply" | "normal" } {
  return getSearchAppearance(background).blend === "multiply" && luminanceOf(background) < .8
    ? { opacity: ".45", blend: "multiply" }
    : { opacity: ".24", blend: "normal" };
}
