import { useLayoutEffect, useRef, useState } from "react";
import type { TabPicture } from "./tabPicture";

/**
 * A waking tab's last view, shown over its slot until the reader paints its
 * first page, then removed at once (no fade). Decorative: hidden from
 * assistive technology and pointer input.
 *
 * With `onDrawn` (a picture the shell waits for before it is shown, EPUB
 * tabs) a JPEG is drawn into a canvas once decoded, and `onDrawn` is called
 * then: a canvas shows in the next frame drawn, where a large decoded image
 * may still miss it, so what lies under it would show for a frame. Pixels
 * kept decoded (`picture.decoded`) are drawn at once instead.
 */
export function TabPictureCover({ picture, painted, onDrawn }: { picture: TabPicture; painted: boolean; onDrawn?: () => void }) {
  // The picture as it was when this cover mounted: a JPEG, or a copy of the
  // not yet encoded canvas (encoding or release may free the original).
  const [url] = useState(picture.url);
  const [drawsJpeg] = useState(() => !!url && !!onDrawn);
  const [decoded] = useState(() => onDrawn ? picture.decoded ?? null : null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const onDrawnRef = useRef(onDrawn);
  onDrawnRef.current = onDrawn;
  useLayoutEffect(() => {
    const target = canvasRef.current, source = picture.canvas;
    if (!target) return;
    const clear = () => { target.width = 0; target.height = 0; };
    if (decoded && decoded.width > 0) {
      target.width = decoded.width; target.height = decoded.height;
      target.getContext("2d")?.drawImage(decoded, 0, 0);
      onDrawnRef.current?.();
      return clear;
    }
    if (drawsJpeg && url) {
      let live = true;
      const image = new Image();
      image.src = url;
      void image.decode().then(() => {
        if (!live) return;
        target.width = image.naturalWidth; target.height = image.naturalHeight;
        target.getContext("2d")?.drawImage(image, 0, 0);
        onDrawnRef.current?.();
      }, () => undefined);
      return () => { live = false; clear(); };
    }
    if (!source || url) return;
    target.width = source.width; target.height = source.height;
    target.getContext("2d")?.drawImage(source, 0, 0);
    onDrawnRef.current?.();
    return clear;
  }, []);
  if (painted || (!url && !picture.canvas && !canvasRef.current)) return null;
  const style = { left: picture.left, top: picture.top, width: picture.width, height: picture.height };
  return url && !drawsJpeg
    ? <img className="tab-picture" src={url} alt="" aria-hidden="true" draggable={false} style={style} />
    : <canvas ref={canvasRef} className="tab-picture" aria-hidden="true" style={style} />;
}
