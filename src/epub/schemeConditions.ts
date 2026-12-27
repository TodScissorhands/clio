// A book's rules for a dark desktop (`prefers-color-scheme`) turn its text and ornaments white,
// which on a light page makes them vanish. Whether a frame's own `color-scheme` changes what the
// book sees depends on the WebKitGTK version, so the conditions themselves are rewritten.

type Condition = { read: () => string; write: (text: string) => void; original: string };
const conditions = new WeakMap<Document, Condition[]>();

const SCHEME = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi;
// One feature for one feature, so whatever stands around it (`and`, `not`, a comma) keeps its sense.
const ALWAYS = "(min-width: 0px)";
const NEVER = "(min-width: 99999999px)";

/** Finds the chapter's conditions, once its stylesheets are there. True when it has any. */
export function findSchemeConditions(doc: Document): boolean {
  const found: Condition[] = [];
  const add = (read: () => string, write: (text: string) => void) => {
    const original = read();
    if (original.search(SCHEME) >= 0) found.push({ read, write, original });
  };
  const addMedia = (owner: { readonly media: MediaList }) => add(() => owner.media.mediaText, text => { owner.media.mediaText = text; });
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      const { media, styleSheet, cssRules } = rule as CSSRule & { media?: MediaList; styleSheet?: CSSStyleSheet | null; cssRules?: CSSRuleList };
      if (media) addMedia(rule as CSSMediaRule);
      const nested = styleSheet?.cssRules ?? cssRules;
      if (nested) walk(nested);
    }
  };
  for (const sheet of doc.styleSheets) {
    addMedia(sheet);
    try { walk(sheet.cssRules); } catch (error) { console.warn(error); }
  }
  for (const source of doc.querySelectorAll("picture > source[media]")) {
    add(() => source.getAttribute("media") ?? "", text => source.setAttribute("media", text));
  }
  conditions.set(doc, found);
  return found.length > 0;
}

/** Makes the chapter's conditions answer for this scheme whatever the desktop has; null puts the book's own text back. */
export function setScheme(doc: Document, scheme: "light" | "dark" | null): void {
  for (const { read, write, original } of conditions.get(doc) ?? []) {
    const text = scheme ? original.replace(SCHEME, (_, value: string) => value.toLowerCase() === scheme ? ALWAYS : NEVER) : original;
    if (read() !== text) write(text);
  }
}
