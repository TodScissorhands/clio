import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { TabPicture } from "./tabPicture";

/** How long the picture fades out over the live page (instant under reduced motion). */
export const PICTURE_FADE_MS = 120;

/**
 * A waking tab's last view, shown over its slot until the reader paints its
 * first page, then crossfaded out. Decorative: hidden from assistive
 * technology and pointer input.
 */
export function TabPictureCover({ picture, painted }: { picture: TabPicture; painted: boolean }) {
  const [gone, setGone] = useState(false);
  const filterId = `tab-picture-filter-${useId().replace(/:/g, "")}`;
  // The picture as it was when this cover mounted: a JPEG, or a copy of the
  // not yet encoded canvas (encoding or release may free the original).
  const [url] = useState(picture.url);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const target = canvasRef.current, source = picture.canvas;
    if (!target || !source || url) return;
    target.width = source.width; target.height = source.height;
    target.getContext("2d")?.drawImage(source, 0, 0);
    return () => { target.width = 0; target.height = 0; };
  }, []);
  useEffect(() => {
    if (!painted) { setGone(false); return; }
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setGone(true), reduced ? 0 : PICTURE_FADE_MS);
    return () => window.clearTimeout(timer);
  }, [painted]);
  if (gone || (!url && !picture.canvas && !canvasRef.current)) return null;
  const style = {
    left: picture.left, top: picture.top, width: picture.width, height: picture.height,
    // The reader's SVG recolor filter, applied to the raw pixels as on its canvases.
    filter: picture.filterMatrix ? `url(#${filterId})` : undefined,
  };
  const filter = picture.filterMatrix && (
    <svg className="visually-hidden" aria-hidden="true" style={{ position: "absolute", width: 0, height: 0 }}>
      <defs><filter id={filterId} colorInterpolationFilters="sRGB"><feColorMatrix type="matrix" values={picture.filterMatrix} /></filter></defs>
    </svg>
  );
  return <>
    {filter}
    {url
      ? <img className="tab-picture" src={url} alt="" aria-hidden="true" draggable={false} data-leaving={painted ? "true" : "false"} style={style} />
      : <canvas ref={canvasRef} className="tab-picture" aria-hidden="true" data-leaving={painted ? "true" : "false"} style={style} />}
  </>;
}
