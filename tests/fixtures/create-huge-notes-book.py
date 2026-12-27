"""Write huge.epub: a long chapter of marks, then their notes, one long chapter for each shape a book gives them.

And pictures.epub: a chapter of pictures, each with a window's height of its own, between chapters of text.
And jumps.epub: long and short chapters, with one between two short ones that is not in the reading order.
"""
from pathlib import Path
import sys
import zipfile

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
HTML = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>{0}</title><style>.full {{ height: 98vh; margin: 0 }}</style></head><body>{1}</body></html>'
WORDS = "The page turns, the eye goes on, and the tool stays out of the way of whoever is reading. "


def write_epub(name, chapters, aside=()):
    with zipfile.ZipFile(folder / name, "w", compression=zipfile.ZIP_DEFLATED) as book:
        book.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        book.writestr("META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        for file, body in chapters.items():
            book.writestr(f"{file}.xhtml", HTML.format(file, body))
        book.writestr("nav.xhtml", HTML.format("Contents", '<nav epub:type="toc"><ol>' + "".join(f'<li><a href="{file}.xhtml">{file}</a></li>' for file in chapters) + "</ol></nav>"))
        book.writestr("picture.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><rect width="300" height="400" fill="#789"/></svg>')
        book.writestr("book.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            f'<dc:identifier id="id">clio-{name}</dc:identifier><dc:title>{name}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-26T00:00:00Z</meta></metadata><manifest>'
            '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="picture" href="picture.svg" media-type="image/svg+xml"/>'
            + "".join(f'<item id="{file}" href="{file}.xhtml" media-type="application/xhtml+xml"/>' for file in chapters)
            + "</manifest><spine>" + "".join(f'<itemref idref="{file}"{" linear=" + chr(34) + "no" + chr(34) if file in aside else ""}/>' for file in chapters) + "</spine></package>")


def notes(shape, count, one):
    """`one`: a note's markup, from its number and its words."""
    return "".join(one(n, f"{shape} note {n}. " + WORDS * 5) for n in range(1, count + 1))


NOTES = {
    # As in The Divine Comedy: a list in a section, with blocks inside its items. One item says its own number.
    "list": '<section epub:type="endnotes"><h2>Notes</h2><ol>' + notes("list", 1400, lambda n, words: f'<li id="list-{n}"{" value=" + chr(34) + "2000" + chr(34) if n == 1200 else ""}><p>{words}</p><blockquote><p>{WORDS}</p></blockquote></li>') + "</ol></section>",
    "flat": "<h1>Notes</h1>" + notes("flat", 1600, lambda n, words: f'<p id="flat-{n}">{words}</p>'),
    # Wrappers in wrappers: a group to a chapter, and one group with nearly all of them.
    "nested": "<div><div><h1>Notes</h1>" + "<div>" + notes("nested", 1600, lambda n, words: f'<div><p id="nested-{n}">{words}</p></div>' + ("</div><div>" if n in (40, 80) else "")) + "</div></div></div>",
    "table": "<div><table><tbody>" + notes("table", 1600, lambda n, words: f'<tr id="table-{n}"><td>{n}</td><td>{words}</td></tr>') + "</tbody></table></div>",
    # One paragraph: nowhere to cut it.
    "single": "<p>" + notes("single", 1200, lambda n, words: f'<a id="single-{n}"></a>{words}') + "</p>",
    # Under the size at which a chapter is cut.
    "short": "<div>" + notes("short", 600, lambda n, words: f'<p id="short-{n}">{words}</p>') + "</div>",
}
MARKS = "".join(f'<p>To the {shape} notes:<a epub:type="noteref" href="{shape}.xhtml#{shape}-{n}"><sup>{n}</sup></a>.</p>' for shape, n in
    [("list", 700), ("flat", 1500), ("nested", 900), ("table", 1000), ("single", 1100), ("short", 500)])
TEXT = "<section><section>" + "".join(f"<p>Line {n}. {WORDS * 3}</p>" for n in range(1, 801)) + MARKS + "".join(f"<p>After {n}. {WORDS * 3}</p>" for n in range(1, 801)) + "</section></section>"
# Chapters in one file, each in wrappers that begin with bare words. All are as long as each other and nearly two parts,
# so every other cut falls between the last words of one and the first words of the next.
def lead(chapter):
    lines = "".join(f'<p id="lead-{chapter * 1000 + n}">{chapter}, {n}: {WORDS * 5}</p>' for n in range(100, 630))
    begin, end = f"<div>PART {chapter} opens<div>CHAPTER {chapter} begins<br/>{lines}<p>", "</p></div></div>"
    return begin + "x" * (2 * 128 * 1024 - 200 - len(begin) - len(end)) + end


LEAD = "".join(map(lead, range(1, 6)))
# One picture larger than a part, between chapters of text.
DRAWING = "<div>" + notes("drawing", 600, lambda n, words: f'<p id="drawing-{n}">{words}</p>') + '<div><svg xmlns="http://www.w3.org/2000/svg" width="300" height="300">' + "".join(f'<path d="M{n % 300} 0L{n % 300} 300"/>' for n in range(9000)) + "</svg></div>" + "".join(f'<p id="drawing-{n}">After {n}. {WORDS * 5}</p>' for n in range(601, 1201)) + "</div>"
write_epub("huge.epub", {"text": TEXT, **NOTES, "lead": LEAD, "drawing": DRAWING})

AROUND = "".join(f"<p>Line {n}. {WORDS}</p>" for n in range(1, 61))
write_epub("pictures.epub", {"before": AROUND, "pictures": "<div>" + '<div class="full"><div><img src="picture.svg" alt="" width="300" height="400"/></div><p>A picture.</p></div>' * 9 + "</div>", "after": AROUND})

SHORT = "".join(f"<p>Line {n}. {WORDS}</p>" for n in range(1, 10))
write_epub("jumps.epub", {"one": AROUND, "two": AROUND, "three": SHORT, "four": SHORT, "aside": SHORT, "five": SHORT, "six": SHORT, "seven": AROUND, "eight": SHORT}, aside=["aside"])
