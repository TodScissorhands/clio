"""Makes footnotes.epub: marks near the top of chapter 1 (one at its bottom left), pages with none, and notes in files of their own.
c3 is the notes, c4 is about 1 MB of them, c5 has 120 links on one page, after three that lead nowhere."""
from pathlib import Path
import sys
import zipfile

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
HTML = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>{0}</title><style>body{{margin:0;font:16px/24px serif}}p{{margin:0 0 24px}}</style></head><body>{1}</body></html>'
WORDS = "The page turns, the eye goes on, and the tool stays out of the way of whoever is reading. "


def fill(name, count):
    return "".join(f"<p>{name} {row}. {WORDS * 2}</p>" for row in range(count))


chapters = [
    '<p>One<a id="m1" epub:type="noteref" href="c3.xhtml#n1">1</a>, two<a id="m2" href="c3.xhtml#n2"><sup>2</sup></a>, three<a id="m3" href="#n3">*</a>, '
    'a picture<a id="m4" href="c3.xhtml#n4"><sup>4</sup></a>, last<a id="m5" href="c3.xhtml#n1"><sup>5</sup></a>, a <a id="plain" href="c2.xhtml#there">plain link</a>.</p>'
    + fill("One", 40) + '<p id="n3">* The third note.</p><p>Hostile<a id="mh" href="c3.xhtml#nh"><sup>9</sup></a>, large<a id="mb" href="c4.xhtml#b4000"><sup>7</sup></a>, '
    'large too<a id="mb2" href="c4.xhtml#b4001"><sup>8</sup></a>, and a low one:</p><p>x<a id="low" href="c3.xhtml#n1"><sup>1</sup></a></p>',
    fill("Two", 30) + '<p id="there">There.</p>' + fill("Two", 10),
    '<h1>Notes</h1><ol><li id="n1"><p>The first note. <a epub:type="backlink" href="c1.xhtml#m1">Back</a></p></li>'
    f'<li id="n2"><p>The long note begins. {WORDS * 14}</p><p>{WORDS * 14} The long note ends.</p></li>'
    '<li id="n4"><p>A map: <img src="map.png" alt="map"/></p></li>'
    '<li id="nh"><p class="evil" id="evil">Hostile <b>note</b><script>window.top.__hacked=1</script><style>.status-bar{display:none}</style>'
    '<a href="javascript:window.top.__hacked=2">click</a> &lt;img src=x onerror="window.__hacked=3"&gt; &lt;b&gt;bold&lt;/b&gt;</p></li></ol>',
    "<h1>Many</h1>" + "".join(f'<p id="b{n}"><a href="c1.xhtml#m1">{n}</a> Entry {n}. <i>Words</i> {WORDS}{WORDS}</p>' for n in range(5000)),
    '<p><a href="https://example.org/?q=caf%E9">web</a>, <a href="https://example.org/a#l0">web</a>, <a href="100%25.xhtml">lost</a>, ' + ", ".join(f'<a id="l{n}" href="c2.xhtml#there">entry {n}</a>' for n in range(120)) + "</p>",
]
numbers = range(1, len(chapters) + 1)
with zipfile.ZipFile(folder / "footnotes.epub", "w", compression=zipfile.ZIP_DEFLATED) as book:
    book.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
    book.writestr("META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
    for number, body in zip(numbers, chapters):
        book.writestr(f"c{number}.xhtml", HTML.format(f"Chapter {number}", body))
    book.writestr("nav.xhtml", HTML.format("Contents", '<nav epub:type="toc"><ol>' + "".join(f'<li><a href="c{n}.xhtml">Chapter {n}</a></li>' for n in numbers) + "</ol></nav>"))
    book.writestr("book.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
        '<dc:identifier id="id">clio-footnotes</dc:identifier><dc:title>Footnotes</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-25T00:00:00Z</meta></metadata><manifest>'
        '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
        + "".join(f'<item id="c{n}" href="c{n}.xhtml" media-type="application/xhtml+xml"/>' for n in numbers)
        + "</manifest><spine>" + "".join(f'<itemref idref="c{n}"/>' for n in numbers) + "</spine></package>")
