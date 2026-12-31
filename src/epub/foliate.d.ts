declare module "foliate-js/view.js" {
  export type TOCItem = { label: string; href: string; subitems?: TOCItem[] };
  export type Book = {
    transformTarget: EventTarget;
    sections: { id: string; /** Bytes of its file. */ size?: number; linear?: string; spineProperties?: string[]; resolveHref?(href: string): string; createDocument: () => Promise<Document> }[];
    toc?: TOCItem[];
    /** Null when the book has no such file. */
    resolveHref?(href: string): { index: number } | null;
    /** A web address or another that leaves the book. */
    isExternal?(href: string): boolean;
    /** A string, or a map of languages to strings. */
    metadata?: { title?: string | Record<string, string> };
    /** The cover image, if the book has one (its media type as the blob's type). */
    getCover?(): Promise<Blob | null>;
    destroy(): void;
  };
  export type SearchMatch = { cfi: string; excerpt: { pre: string; match: string; post: string }; inWord?: boolean };
  export type SearchIterator = AsyncGenerator<SearchMatch | { index: number; subitems: SearchMatch[] } | { progress: number } | "done">;
  export class View extends HTMLElement {
    book: Book;
    isFixedLayout: boolean;
    lastLocation: { cfi: string; range?: Range; fraction?: number; tocItem?: TOCItem } | null;
    renderer: HTMLElement & {
      primaryIndex: number;
      page?: number;
      pages?: number;
      setStyles?(styles: string): void;
      render?(anchor?: Range): void;
      /** A numeric anchor is a fraction of the section. */
      goTo(target: { index: number; anchor?: number | ((doc: Document) => Range | Element | number | null | undefined); offset?: number }): Promise<void>;
      /** Clio's patch, in scrolled flow: how far past a passage the page is; `goTo` with that `offset` returns to the pixel. A fixed layout has none. */
      offsetFrom?(passage: Range): number;
      /** Clio's patch: makes a huge section ready ahead of a jump into it. A fixed layout has none. */
      prepare?(index: number): Promise<void>;
      getContents(): { doc: Document; index: number; overlayer?: import("foliate-js/overlayer.js").Overlayer }[];
      scrollBy?(x: number, y: number): void;
    };
    open(book: Book): Promise<void>;
    init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
    resolveNavigation(target: string | number): { index: number; anchor?: (doc: Document) => Range | Element | number | null | undefined } | null | undefined;
    goTo(target: string | number): Promise<{ index: number; anchor?: (doc: Document) => Range | Element } | undefined>;
    goToFraction(fraction: number): Promise<void>;
    /** Where each section begins, as a fraction of the book, and then the book's end. */
    getSectionFractions(): number[];
    getCFI(index: number, range?: Range): string;
    resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range };
    getCFIProgress(cfi: string): Promise<{ fraction: number } | null>;
    next(distance?: number): Promise<void>;
    prev(distance?: number): Promise<void>;
    /** Clio's patch: with `order`, the sections to search, read lazily; each gives its result, even when empty. The caller draws its matches; `describe` adds to each one. */
    search(options: { query: string; order?: Iterable<number>; describe?: (range: Range) => { inWord: boolean } }): SearchIterator;
    clearSearch(): void;
    addAnnotation(annotation: { value: string }): Promise<unknown>;
    deleteAnnotation(annotation: { value: string }): Promise<unknown>;
    close(): void;
  }
  export function makeBook(file: File): Promise<Book>;
}

declare module "foliate-js/overlayer.js" {
  export class Overlayer {
    readonly element: SVGSVGElement;
    add(key: string, range: Range, draw: (rects: DOMRect[], options: {color?:string}) => SVGElement, options: {color?:string;interactive?:boolean}): void;
    remove(key: string): void;
    hitTest(point: {x:number;y:number}): [] | [string,Range,unknown];
    static highlight(rects: DOMRect[], options?: { color?: string }): SVGElement;
  }
}

declare module "foliate-js/epubcfi.js" {
  export type ParsedCFI = object;
  export function compare(a: string | ParsedCFI, b: string | ParsedCFI): number;
  export function collapse(cfi: string, toEnd?: boolean): string;
  export function collapse(cfi: ParsedCFI, toEnd?: boolean): ParsedCFI;
  export function collapse(cfi: string | ParsedCFI, toEnd?: boolean): string | ParsedCFI;
}

declare module "foliate-js/section-chunks.js" {
  /** A long chapter in parts: `chunk(k)` is the markup of part `k`; `locate` finds the part an anchor is in. */
  export function splitSection(html: string, count: number): {
    chunk(k: number): string;
    isEmpty(k: number): boolean;
    locate(anchor: number | ((doc: Document) => Element | Range | null)): { chunk: number; anchor?: number };
  };
}
