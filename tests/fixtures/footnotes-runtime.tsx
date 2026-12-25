// src/epub/footnotes.ts over real parsed documents, one case for each shape of
// note books use; then the shared text panel alone, with plain made-up content.
import { createRoot } from "react-dom/client";
import { isNoteMark, readNote } from "../../src/epub/footnotes";
import { TextPanel } from "../../src/reader/TextPanel";
import type { PanelRect } from "../../src/reader/TextPanel";
import "../../src/index.css";
import "../../src/reader/Reader.css";

const w = window as unknown as { webkit: { messageHandlers: { test: { postMessage: (text: string) => void } } } };
const bridge = (value: object) => w.webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const sleep = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const cases: string[] = [];

/** `text` paragraphs, `mark` null when the note begins with it; `null`: the link is followed; "link": not a mark at all. */
type Expected = { mark: string | null; text: string[] } | null | "link";
const NOTES: [name: string, html: string, expected: Expected][] = [
  ["epub 3 noteref and aside", '<p>Text<a id="m" epub:type="noteref" href="#n">1</a>.</p><aside epub:type="footnote" id="n"><p>First  part.</p>\n<p>Second part.</p></aside>', { mark: "1", text: ["First part.", "Second part."] }],
  ["doc-noteref role", '<p>Text<a id="m" role="doc-noteref" href="#n">see note</a>.</p><div role="doc-footnote" id="n">The note.</div>', { mark: "see note", text: ["The note."] }],
  ["gutenberg brackets", '<p>Text.<a id="A_1"></a><a id="m" href="#F_1">[1]</a></p><div class="footnote"><p><a id="F_1"></a><a href="#A_1"><span>[1]</span></a> Gutenberg note.</p><p>Its end.</p></div>', { mark: null, text: ["[1] Gutenberg note.", "Its end."] }],
  ["pandoc arrow", '<p>Text<a id="m" href="#n"><sup>1</sup></a></p><ol><li id="n"><p>Pandoc note.<a href="#m">↩︎</a></p></li></ol>', { mark: "1", text: ["Pandoc note."] }],
  ["typed back link", '<p>Text<a id="m" epub:type="noteref" href="#n">1</a></p><ol><li id="n"><p>A note. <a epub:type="backlink" href="#m">Return</a></p></li></ol>', { mark: "1", text: ["A note."] }],
  ["sup around the link", '<p>Text<sup><a id="m" href="#n">2</a></sup></p><p id="n">2. Around.</p>', { mark: null, text: ["2. Around."] }],
  ["sup inside the link", '<p>Text<a id="m" href="#n"><sup>2</sup></a></p><p id="n"><a href="#m"><sup>2</sup></a>Raised against the text.</p>', { mark: null, text: ["2 Raised against the text."] }],
  ["css superscript", '<style>.s{vertical-align:super}</style><p>Text<a id="m" class="s" href="#n">3</a></p><p id="n">CSS.</p>', { mark: "3", text: ["CSS."] }],
  ["css superscript on the child", '<style>.s{vertical-align:super}</style><p>Text<a id="m" href="#n"><span class="s">3</span></a></p><p id="n">CSS.</p>', { mark: "3", text: ["CSS."] }],
  ["a symbol", '<p>Text<a id="m" href="#n">**</a></p><p id="n">** Stars.</p>', { mark: null, text: ["** Stars."] }],
  ["brackets around the link", '<p>Text [<a id="m" href="#n">4</a>] on.</p><p id="n">4 Bracketed.</p>', { mark: null, text: ["4 Bracketed."] }],
  ["the marker in its own paragraph", '<p>Text<a id="m" href="#n">[5]</a></p><p id="n">[5]</p><p>In the next one.</p>', { mark: null, text: ["[5]", "In the next one."] }],
  ["dt and dd", '<p>Text<a id="m" href="#n">[6]</a></p><dl><dt id="n">6</dt><dd>Defined.</dd></dl>', { mark: null, text: ["6", "Defined."] }],
  ["an empty anchor in the body", '<p>Text<a id="m" href="#n">[7]</a></p><a id="n"></a><p>After the anchor.</p><a id="o"></a><p>Another note.</p>', { mark: "[7]", text: ["After the anchor."] }],
  ["empty anchors in a division of notes", '<p>Text<a id="m" href="#n">[7]</a></p><div><a id="k"></a><p>One.</p><a id="n"></a><p>Two.</p><a id="o"></a><p>Three.</p></div>', { mark: "[7]", text: ["Two."] }],
  ["control characters", '<p>Text<a id="m" href="#n">[8]</a></p><p id="n">8 a\u0007b\t c</p>', { mark: null, text: ["8 ab c"] }],
  ["a chapter list", '<p><a href="#n">1</a> <a id="m" href="#n">2</a> <a href="#n">3</a></p><p id="n">Two.</p>', "link"],
  ["a number with nothing before it", '<p><a id="m" href="#n"><sup>1</sup></a> The note itself.</p><p id="n">Text.</p>', "link"],
  ["a second back link", '<p><a href="#n">^</a> <a href="#n"><sup>a</sup></a> <a id="m" href="#n"><sup>b</sup></a> The note itself.</p><p id="n">Text.</p>', "link"],
  ["a typed back link is no mark", '<p>Text <a id="m" epub:type="backlink" href="#n"><sup>1</sup></a></p><p id="n">Text.</p>', "link"],
  ["no fragment", '<p>Text<a id="m" href="other.xhtml"><sup>1</sup></a></p>', "link"],
  ["words", '<p>See <a id="m" href="#n">chapter two</a>.</p><p id="n">Text.</p>', "link"],
  ["a missing target", '<p>Text<a id="m" href="#nowhere">[1]</a></p>', null],
  ["a heading", '<p>Text<a id="m" href="#n">[1]</a></p><h2 id="n">Notes</h2><p>All of them.</p>', null],
  ["a section with a heading", '<p>Text<a id="m" href="#n">[1]</a></p><section id="n"><h2>Notes</h2><p>All.</p></section>', null],
  ["no text", '<p>Text<a id="m" href="#n">[1]</a></p><p id="n"> </p>', null],
  ["too long", `<p>Text<a id="m" href="#n">[1]</a></p><p id="n">${"word ".repeat(801)}</p>`, null],
  ["a table", '<p>Text<a id="m" href="#n">[1]</a></p><div id="n">1 <table><tr><td>x</td></tr></table></div>', null],
  ["math", '<p>Text<a id="m" href="#n">[1]</a></p><p id="n">1 <math><mi>x</mi></math></p>', null],
  ["a picture", '<p>Text<a id="m" href="#n">[1]</a></p><p id="n">1 <img alt="map"/></p>', null],
];

async function notes() {
  for (const [name, html, expected] of NOTES) {
    const frame = document.createElement("iframe");
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.srcdoc = `<!doctype html><html><head></head><body>${html}</body></html>`;
    document.body.append(frame);
    await loaded;
    const doc = frame.contentDocument!, link = doc.getElementById("m")!;
    const note = isNoteMark(link) ? readNote(doc.getElementById(link.getAttribute("href")!.slice(1)), link.textContent!) : "link";
    const got = note && note !== "link" ? { mark: note.mark, text: note.paragraphs } : note;
    check(JSON.stringify(got) === JSON.stringify(expected), `${name}: ${JSON.stringify(got)}, not ${JSON.stringify(expected)}`);
    frame.remove();
    cases.push(name);
  }
}

async function panel() {
  const root = createRoot(document.getElementById("root")!);
  const presses = { closed: 0 };
  let key = 0;
  const show = async (text: string[] | null, avoid: PanelRect | null = null) => {
    key++;
    root.render(<TextPanel contentKey={key} lastLine="↵ do it · esc" maxShare={0.5} avoid={avoid} onClose={() => { presses.closed++; }}>
      {text && text.map((line, index) => <p key={index}>{line}</p>)}</TextPanel>);
    await sleep(80);
  };
  const sheet = () => document.querySelector<HTMLElement>(".text-panel");
  const area = () => document.querySelector<HTMLElement>(".text-panel-layer")!.getBoundingClientRect();
  await show(null);
  check(!sheet() && document.querySelector(".text-panel-layer")?.getAttribute("aria-live") === "polite", "the live region is not there before the panel");
  await show(["Short."]);
  let box = sheet()!.getBoundingClientRect();
  check(box.left === 0 && Math.abs(box.bottom - area().bottom) < 1 && box.width < 200 && !document.querySelector(".command-position"), `short: ${JSON.stringify(box)}`);
  const long = Array.from({ length: 60 }, (_, index) => `Line ${index}: ${"some words that wrap in the panel ".repeat(5)}`);
  await show(long);
  box = sheet()!.getBoundingClientRect();
  const scale = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--clio-chrome-scale")) || 1;
  check(Math.abs(box.height - area().height / 2) < 1.5 && box.width <= 560 * scale + 1 && box.width > 500 * scale, `long: ${box.width} × ${box.height} in ${area().height}`);
  const line = () => document.querySelector<HTMLElement>(".command-position i")!.style;
  check(line().top === "0%" && Number.parseFloat(line().height) < 50, `position line: ${line().top} ${line().height}`);
  const text = document.querySelector<HTMLElement>(".text-panel-text")!, keys = document.querySelector<HTMLElement>(".text-panel-keys")!;
  const at = keys.getBoundingClientRect().top;
  check(text.offsetWidth === text.clientWidth, "a scrollbar shows");
  text.scrollTop = text.scrollHeight; await sleep(120);
  check(Math.abs(Number.parseFloat(line().top) + Number.parseFloat(line().height) - 100) < 1 && keys.getBoundingClientRect().top === at, `at the end: ${line().top} ${line().height}`);
  check(getComputedStyle(text).whiteSpace === "normal" && Math.abs(Number.parseFloat(getComputedStyle(text).lineHeight) / Number.parseFloat(getComputedStyle(text).fontSize) - 1.5) < 0.05, "the palette's own text rules came along");
  await show(["Another."]);
  check(document.querySelector(".text-panel-text")!.scrollTop === 0, "the next text does not start at its top");
  // Out of the way of what it is about, at the top of the window.
  const low = { left: 20, right: 30, top: area().bottom - 30, bottom: area().bottom - 16 };
  await show(["Over the mark."], low);
  box = sheet()!.getBoundingClientRect();
  check(box.top === 0 && box.left === 0 && box.bottom < low.top, `top-left: ${JSON.stringify(box)}`);
  await show(["Beside the mark."], { ...low, left: 900, right: 910 });
  check(Math.abs(sheet()!.getBoundingClientRect().bottom - area().bottom) < 1, "a mark beside the panel moved it");
  // A press in it does not close it; one outside, or a resize, asks to.
  sheet()!.querySelector("p")!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  check(presses.closed === 0, "a press inside closed the panel");
  document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  window.dispatchEvent(new Event("resize"));
  check(Number(presses.closed) === 2, `press outside and resize: ${presses.closed}`);
  // The palette's own ground: one rule for both.
  const probe = document.createElement("div");
  probe.className = "command-palette"; probe.innerHTML = '<div class="command-sheet"></div>';
  document.body.append(probe);
  check(getComputedStyle(probe.firstElementChild!).backgroundColor === getComputedStyle(sheet()!).backgroundColor, "the panel's ground is not the palette's");
  probe.remove();
  await show(null);
  check(!sheet(), "the panel stayed");
  root.unmount();
  cases.push("panel");
}

notes().then(panel).then(() => bridge({ passed: true, cases }), error => bridge({ passed: false, error: String(error), cases }));
