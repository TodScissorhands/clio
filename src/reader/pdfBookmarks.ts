export type PdfBookmarkPosition = { page: number; offset: number };

function usableRect(rect: DOMRect): boolean {
  return [rect.left, rect.top, rect.right, rect.bottom, rect.width, rect.height].every(Number.isFinite)
    && rect.width > 0 && rect.height > 0;
}

/** First visible page in document order; the footer may lag native scrolling. */
export function capturePdfBookmark(viewer: HTMLElement, pages: (HTMLElement | null)[]): PdfBookmarkPosition | null {
  if (!viewer.isConnected) return null;
  const viewport = viewer.getBoundingClientRect();
  if (!usableRect(viewport)) return null;
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    if (!page?.isConnected) continue;
    const rect = page.getBoundingClientRect();
    if (!usableRect(rect) || rect.bottom <= viewport.top || rect.top >= viewport.bottom ||
      rect.right <= viewport.left || rect.left >= viewport.right) continue;
    const offset = (viewport.top - rect.top) / rect.height;
    if (!Number.isFinite(offset)) continue;
    return { page: index + 1, offset: Math.max(0, Math.min(1, offset)) };
  }
  return null;
}

/** Uses the same normalized vertical convention as ordinary PDF restoration. */
export function restorePdfBookmark(viewer: HTMLElement, page: HTMLElement, offset: number): boolean {
  if (!viewer.isConnected || !page.isConnected || !Number.isFinite(offset) || offset < 0 || offset > 1) return false;
  const viewport = viewer.getBoundingClientRect();
  const rect = page.getBoundingClientRect();
  if (!usableRect(rect) || !usableRect(viewport)) return false;
  viewer.scrollTop += rect.top - viewport.top + offset * rect.height;
  // Vertical bookmarks do not persist horizontal panning. Reveal a page that is
  // entirely outside the horizontal viewport, without changing visible pages.
  if (rect.right <= viewport.left) viewer.scrollLeft += rect.right - viewport.left - Math.min(rect.width, viewport.width);
  else if (rect.left >= viewport.right) viewer.scrollLeft += rect.left - viewport.left;
  return true;
}
