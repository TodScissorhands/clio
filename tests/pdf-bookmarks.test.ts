import { expect, test } from "bun:test";
import { capturePdfBookmark, restorePdfBookmark } from "../src/reader/pdfBookmarks";
function element(left: number, top: number, width: number, height: number, connected = true): HTMLElement {
  return { isConnected: connected, scrollTop: 0, scrollLeft: 0,
    getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) } as unknown as HTMLElement;
}
test("capture follows visible geometry rather than page selection, including horizontally panned spreads", () => {
  const viewer = element(0, 0, 500, 400);
  const pages = [element(-600, -200, 500, 1000), element(0, -200, 500, 1000)];
  expect(capturePdfBookmark(viewer, pages)).toEqual({ page: 2, offset: .2 });
  expect(capturePdfBookmark(viewer, [null, element(0, -1000, 500, 1000), element(0, -250, 500, 1000)])).toEqual({ page: 3, offset: .25 });
});
test("normalized positions retain zoom and resize invariance and distinct same-page offsets", () => {
  expect(capturePdfBookmark(element(0, 0, 500, 400), [element(0, -250, 500, 1000)]))
    .toEqual(capturePdfBookmark(element(0, 0, 1000, 800), [element(0, -500, 1000, 2000)]));
  expect(capturePdfBookmark(element(0, 0, 500, 400), [element(0, -250, 500, 1000)]))
    .not.toEqual(capturePdfBookmark(element(0, 0, 500, 400), [element(0, -350, 500, 1000)]));
  expect(capturePdfBookmark(element(0, 0, 500, 400), [element(0, 20, 500, 1000)])).toEqual({page:1,offset:0});
});
test("capture rejects disconnected, empty and nonfinite positions", () => {
  const viewer = element(0, 0, 500, 400);
  expect(capturePdfBookmark(viewer, [element(0, 0, 500, 0), element(0, 0, 500, 1000, false)])).toBeNull();
  expect(capturePdfBookmark(viewer, [element(0, NaN, 500, 1000)])).toBeNull();
  expect(capturePdfBookmark(element(0,0,500,400,false), [element(0,0,500,1000)])).toBeNull();
});
test("restoration applies normalized offsets even on the same page and reveals hidden spread pages", () => {
  const viewer = element(0, 0, 500, 400);
  viewer.scrollTop = 100;
  expect(restorePdfBookmark(viewer, element(0,-100,500,1000), .35)).toBe(true);
  expect(viewer.scrollTop).toBe(350);
  expect(restorePdfBookmark(viewer, element(600,0,500,1000), .2)).toBe(true);
  expect(viewer.scrollLeft).toBe(600);
  const doubled = element(0,0,1000,800);
  expect(restorePdfBookmark(doubled, element(0,0,1000,2000), .35)).toBe(true);
  expect(doubled.scrollTop).toBe(700);
});
test("invalid restoration cannot mutate viewport position", () => {
  const viewer = element(0,0,500,400);
  expect(restorePdfBookmark(viewer, element(0,0,500,1000), NaN)).toBe(false);
  expect(restorePdfBookmark(viewer, element(0,0,500,1000), 1.1)).toBe(false);
  expect(restorePdfBookmark(viewer, element(0,0,500,1000,false), .2)).toBe(false);
  expect(viewer.scrollTop).toBe(0);
});
