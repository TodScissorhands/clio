// What a book's `prefers-color-scheme` conditions say after a load and after each change of theme, on a
// dark desktop. It looks at the conditions, not at what the frame makes of them, so every WebKitGTK must pass.
import { applyFoliatePreferences, prepareFoliateSession } from "../../src/epub/foliateSession";
import { DEFAULT_EPUB_PREFERENCES } from "../../src/epub/preferences";
import type { EpubPreferences } from "../../src/epub/preferences";
import "../../src/index.css";
import "../../src/epub/FoliateReader.css";

const bridge = (value: object) => (window as unknown as { webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } }).webkit.messageHandlers.test.postMessage(JSON.stringify(value));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const themed = (theme: string) => ({ ...DEFAULT_EPUB_PREFERENCES, theme }) as EpubPreferences;

/** The conditions as the book has them, in order: each sheet's own, then its rules'. */
const BOOK = [
  "(prefers-color-scheme: dark)", "(prefers-color-scheme: dark)", "(prefers-color-scheme: light)", "(prefers-color-scheme: dark) and (min-width: 10px)",
  "(prefers-color-scheme: light) and (max-width: 1px)", "not all and (prefers-color-scheme: dark)", "(prefers-color-scheme: dark)", "(prefers-color-scheme: dark)",
  "(prefers-color-scheme: dark)", "(prefers-color-scheme: light)",
];
function texts(doc: Document): string[] {
  const found: string[] = [];
  const walk = (rules: CSSRuleList) => { for (const rule of rules) {
    const { media, cssRules } = rule as CSSMediaRule;
    if (media && media.mediaText !== "all") found.push(media.mediaText);
    if (cssRules) walk(cssRules);
  } };
  for (const sheet of doc.styleSheets) { if (sheet.media.mediaText) found.push(sheet.media.mediaText); walk(sheet.cssRules); }
  return [...found, ...[...doc.querySelectorAll("source")].map(source => source.media)];
}
/** The properties the matching rules set on the root (create-search-books.py). */
const seen = (doc: Document) => ["dark", "light", "both", "narrow", "not-dark", "nested", "sheet", "import"]
  .filter(name => doc.defaultView!.getComputedStyle(doc.documentElement).getPropertyValue(`--${name}`).trim()).join();

function light(doc: Document, when: string) {
  const now = texts(doc), matches = now.map(text => doc.defaultView!.matchMedia(text).matches);
  const expected = BOOK.map(text => text.startsWith("not") || text === "(prefers-color-scheme: light)");
  check(matches.join() === expected.join(), `${when}: ${now.map((text, at) => `${text} is ${matches[at]}`).join("; ")}`);
  check(now[3]!.endsWith(" and (min-width: 10px)") && now[4]!.endsWith(" and (max-width: 1px)"), `${when}: the rest of a condition changed: ${now[3]}, ${now[4]}`);
  check(seen(doc) === "light,not-dark", `${when}: the rules for ${seen(doc)} are on`);
}
function own(doc: Document, when: string) {
  check(texts(doc).join("; ") === BOOK.join("; "), `${when}: the book's conditions are ${texts(doc).join("; ")}`);
  const dark = doc.defaultView!.matchMedia("(prefers-color-scheme: dark)").matches;
  check(seen(doc) === (dark ? "dark,both,nested,sheet,import" : "light,not-dark"), `${when}: the rules for ${seen(doc)} are on, dark ${dark}`);
}

const cases: string[] = [];
const open = async (name: string, theme: string) => {
  const file = new File([await (await fetch(`/${name}`)).arrayBuffer()], name, { type: "application/epub+zip" });
  const session = await prepareFoliateSession(file, undefined, themed(theme));
  const docs = () => session.view.renderer.getContents().map(({ doc }) => doc);
  const end = performance.now() + 5_000;
  while (docs().length < 2) { check(performance.now() < end, `${name}: the next chapter did not load`); await sleep(20); }
  await sleep(200);
  return { ...session, docs };
};

(async () => {
  check(matchMedia("(prefers-color-scheme: dark)").matches, "the desktop is not dark");
  for (const theme of ["original", "light", "sepia", "rose-pine-dawn", "dark"]) {
    const { view, docs, dispose } = await open("schemes.epub", theme);
    const back = theme === "dark" ? "original" : theme;
    for (const doc of docs()) (theme === "dark" ? own : light)(doc, `loaded with ${theme}`);
    for (let turn = 0; turn < 2; turn++) {
      applyFoliatePreferences(view, themed("dark"), "paged");
      for (const doc of docs()) own(doc, `${theme} to dark, turn ${turn}`);
      // The dark rules' picture is from the network: it must not reach the reader's own page, which has no such limit.
      const behind = view.renderer.shadowRoot!.querySelector("#background")!.outerHTML;
      check(!behind.includes("clio.invalid") && docs().every(doc => !doc.defaultView!.getComputedStyle(doc.body).backgroundImage.includes("clio.invalid")), `${theme} to dark: the picture is on the page`);
      applyFoliatePreferences(view, themed(back), "paged");
      for (const doc of docs()) light(doc, `dark to ${back}, turn ${turn}`);
    }
    dispose(); cases.push(theme);
  }
  // A chapter in vertical writing gives the whole book its own colours as it loads, whatever the theme.
  const { view, docs, dispose } = await open("upright.epub", "dark");
  await view.goTo(1); await sleep(300);
  check(docs().some(doc => doc.defaultView!.getComputedStyle(doc.documentElement).writingMode === "vertical-rl"), "no chapter in vertical writing");
  for (const doc of docs()) light(doc, "vertical writing, opened with dark");
  dispose(); cases.push("vertical writing");
  bridge({ passed: true, cases });
})().catch(error => bridge({ passed: false, error: String(error), cases }));
