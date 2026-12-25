"""Write words.pdf and words.epub: the same three pages (chapters) of words for the search rule (reader/wordStart.ts).

And notes.epub: six long chapters, then hidden notes outside the reading order (linear="no"), for going to a percent and to the end.
And pictures.epub: three chapters of little text around tall pictures, where a share of the height is not a share of the text.
"""
from pathlib import Path
import sys
import zipfile

folder = Path(sys.argv[1])
folder.mkdir(parents=True, exist_ok=True)
# In order, "hell" begins a word four times, "shell" twice; "helle" is only inside Michelle.
PAGES = [
    ["The shell was empty.", "Seashells lay in a row."],
    ["A hell-bent sailor said hello.", "Star-shells burst: a 'hell' of a noise."],
    ["Hell was hot.", "Michelle laughed."],
]

objects = [b"<< /Type /Catalog /Pages 2 0 R >>",
    f"<< /Type /Pages /Kids [{' '.join(f'{4 + n * 2} 0 R' for n in range(len(PAGES)))}] /Count {len(PAGES)} >>".encode(),
    b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
for number, lines in enumerate(PAGES):
    stream = "\n".join(f"BT /F1 20 Tf 40 {620 - 60 * at} Td ({line}) Tj ET" for at, line in enumerate(lines)).encode()
    objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 700] /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + number * 2} 0 R >>".encode())
    objects.append(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
pdf, offsets = bytearray(b"%PDF-1.4\n"), []
for number, content in enumerate(objects, 1):
    offsets.append(len(pdf))
    pdf += f"{number} 0 obj\n".encode() + content + b"\nendobj\n"
xref = len(pdf)
pdf += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode() + b"".join(f"{offset:010} 00000 n \n".encode() for offset in offsets)
pdf += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF".encode()
(folder / "words.pdf").write_bytes(pdf)

# As books have it: a word with its first letter in an element of its own, and paragraphs with nothing between them.
HTML = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>{0}</title></head><body>{1}</body></html>'

def write_epub(name, title, chapters, hidden=(), files=()):
    """`chapters`: the body of each; the ones numbered in `hidden` are linear="no" and not in the contents. `files`: name, media type and bytes of the pictures."""
    numbers = range(1, len(chapters) + 1)
    with zipfile.ZipFile(folder / name, "w", compression=zipfile.ZIP_DEFLATED) as book:
        book.writestr("mimetype", "application/epub+zip", compress_type=zipfile.ZIP_STORED)
        book.writestr("META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        for number, body in zip(numbers, chapters):
            book.writestr(f"c{number}.xhtml", HTML.format(f"Chapter {number}", f"<h1>Chapter {number}</h1>{body}"))
        for file, _, data in files:
            book.writestr(file, data)
        book.writestr("nav.xhtml", HTML.format("Contents", '<nav epub:type="toc"><ol>' + "".join(f'<li><a href="c{n}.xhtml">Chapter {n}</a></li>' for n in numbers if n not in hidden) + "</ol></nav>"))
        book.writestr("book.opf", '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
            f'<dc:identifier id="id">clio-search-{title.lower()}</dc:identifier><dc:title>{title}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-12-24T00:00:00Z</meta></metadata><manifest>'
            '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
            + "".join(f'<item id="f{at}" href="{file}" media-type="{kind}"/>' for at, (file, kind, _) in enumerate(files))
            + "".join(f'<item id="c{n}" href="c{n}.xhtml" media-type="application/xhtml+xml"/>' for n in numbers)
            + "</manifest><spine>" + "".join(f'<itemref idref="c{n}"' + (' linear="no"' if n in hidden else "") + "/>" for n in numbers) + "</spine></package>")


write_epub("words.epub", "Words", ["".join(f"<p>{line}</p>" for line in lines).replace("The shell", "The <span>s</span>hell") for lines in PAGES])
LONG = [[f"Chapter {number}, paragraph {row}: the page turns, the eye goes on, and the tool stays out of the way of whoever is reading." for row in range(1, 61)] for number in range(1, 7)]
LONG[-1].append("The last line of the story.")
write_epub("notes.epub", "Notes", ["".join(f"<p>{line}</p>" for line in lines) for lines in [*LONG, ["A hidden note."]]], hidden=(7,))

PICTURE = b'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><rect width="300" height="500" fill="#789"/></svg>'
# Text, six pictures with nothing between them, text: half of the text comes before most of the height.
FEW = [f"Line {row}: a few words beside the pictures, and then a few more of them." for row in range(1, 13)]
AROUND = "".join(f"<p>{line}</p>" for line in FEW) + '<div><img src="picture.svg" alt="" width="300" height="500"/></div>' * 6 + "".join(f"<p>{line}</p>" for line in FEW)
write_epub("pictures.epub", "Pictures", [AROUND] * 3, files=[("picture.svg", "image/svg+xml", PICTURE)])
