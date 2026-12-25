"""Create a deterministic, script-free EPUB 3 with in-book and external links."""
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
import zipfile

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
words = "the keeper walked along the quiet shore and counted every lamp that burned above the water while the tide returned".split()


def filler(chapter, count):
    return "".join(f'<p>Chapter {chapter} filler {i}. ' + " ".join(words[(i + k) % len(words)] for k in range(60)) + ".</p>"
                   for i in range(count))


def page(title, body):
    return (f'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{title}</title>'
            f'<link rel="stylesheet" href="style.css"/></head><body>{body}</body></html>')


chapter1 = ('<h1 id="h1">Chapter 1</h1>'
    '<p id="fnref1">A sentence with a footnote<a id="link-footnote" href="#fn1"><sup>1</sup></a>, and one in another file<a id="link-endnote" href="c3.xhtml#en1"><sup>2</sup></a>.</p>'
    '<p><a id="link-cross" href="c2.xhtml#target2">Cross-reference to chapter 2</a></p>'
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="320" height="40">'
    '<a id="link-svg" xlink:href="c3.xhtml#target3"><rect width="320" height="40" fill="#ddd"/>'
    '<text x="8" y="26">SVG link to chapter 3</text></a></svg>'
    '<p><a id="link-external" href="https://example.invalid/page">External site</a></p>'
    '<p><a id="link-badfragment" href="c2.xhtml#%E0%A4">Undecodable fragment</a></p>'
    # An image-map area keeps its same-document href through the sanitizer, but Foliate
    # routes only a[href]: this click reaches Clio's fallback guard uncancelled.
    '<p><img id="map-image" usemap="#map" alt="Image map" width="320" height="40" src="data:image/png;base64,'
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="/>'
    '<map name="map"><area id="link-area" shape="rect" coords="0,0,320,40" href="#fn1" alt="Footnote"/></map></p>'
    + filler(1, 16)
    + '<p id="fn1"><strong>FOOTNOTE-1</strong> The footnote text.</p>' + filler(1, 2))
resources = {
    "META-INF/container.xml": '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    "EPUB/style.css": "html { background: white; color: #222; } body { margin: 16px; font: 16px/1.5 serif; }",
    "EPUB/c1.xhtml": page("Chapter 1", chapter1),
    "EPUB/c2.xhtml": page("Chapter 2", '<h1 id="h2">Chapter 2</h1>' + filler(2, 8) + '<p id="target2"><strong>TARGET-2</strong> destination.</p>' + filler(2, 8)),
    "EPUB/c3.xhtml": page("Chapter 3", '<h1>Chapter 3</h1>' + filler(3, 8) + '<p id="target3"><strong>TARGET-3</strong> destination.</p>' + filler(3, 8) + '<p id="en1">2. ENDNOTE-1 The endnote text.</p>'),
    "EPUB/nav.xhtml": ('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head>'
        '<body><nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li><li><a href="c2.xhtml">Two</a></li>'
        '<li><a href="c3.xhtml">Three</a></li></ol></nav></body></html>'),
}
manifest = ('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="style" href="style.css" media-type="text/css"/>'
            + "".join(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>' for i in (1, 2, 3)))
resources["EPUB/book.opf"] = ('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
    '<dc:identifier id="id">clio-epub-internal-links</dc:identifier><dc:title>Internal links</dc:title><dc:language>en</dc:language>'
    '<meta property="dcterms:modified">2026-12-09T00:00:00Z</meta></metadata><manifest>' + manifest
    + '</manifest><spine><itemref idref="c1"/><itemref idref="c2"/><itemref idref="c3"/></spine></package>')
# Parse every XML resource before writing; no external assets or dependencies.
for name, content in resources.items():
    if name.endswith((".xml", ".opf", ".xhtml")):
        ET.fromstring(content)
with zipfile.ZipFile(folder / "links.epub", "w", compression=zipfile.ZIP_DEFLATED) as book:
    book.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
    for name, content in resources.items():
        book.writestr(name, content)
