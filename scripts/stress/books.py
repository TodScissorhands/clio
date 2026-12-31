"""Makes the stress test's books: normal, links, big and broken. Nothing in them is anyone's work.

  python3 books.py FOLDER
"""
import importlib.util, os, subprocess, sys, tempfile, zipfile
from pathlib import Path

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("launch", Path(__file__).resolve().parent.parent / "reader-walk/launch.py")
launch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launch)
TEXT = launch.TEXT
XHTML = '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{0}</title></head><body>{1}</body></html>'


def pdf(path, objects, trailer=""):
    """Writes objects (bytes or str; 1 is the catalog) as a PDF."""
    with open(path, "wb") as out:
        out.write(b"%PDF-1.4\n")
        offsets = []
        for number, body in enumerate(objects, 1):
            offsets.append(out.tell())
            out.write(f"{number} 0 obj\n".encode() + (body if isinstance(body, bytes) else body.encode()) + b"\nendobj\n")
        start = out.tell()
        out.write(f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode())
        out.write("".join(f"{offset:010} 00000 n \n" for offset in offsets).encode())
        out.write(f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R {trailer}>>\nstartxref\n{start}\n%%EOF".encode())


def image_pdf(path, jpeg, width, height, pages, box=(612, 792)):
    """A scan: one full-page JPEG on each page, each its own copy."""
    data = Path(jpeg).read_bytes()
    objects = ["<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Count {pages} /Kids [{' '.join(f'{3 + 3 * n} 0 R' for n in range(pages))}] >>"]
    for n in range(pages):
        draw = f"q {box[0]} 0 0 {box[1]} 0 0 cm /I Do Q"
        objects += [f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {box[0]} {box[1]}] /Resources << /XObject << /I {5 + 3 * n} 0 R >> >> /Contents {4 + 3 * n} 0 R >>",
            f"<< /Length {len(draw)} >>\nstream\n{draw}\nendstream",
            f"<< /Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(data)} >>\nstream\n".encode() + data + b"\nendstream"]
    pdf(path, objects)


def one_page(path, box, content, extra=""):
    pdf(path, ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {box[0]} {box[1]}] {extra}/Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(content)} >>\nstream\n{content}\nendstream", "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>"])


def epub(path, title, bodies, files=(), raw=None, skip=(), container=True, spine=None):
    """`raw`: {chapter: whole file text}. `skip`: chapters in the manifest whose file is missing."""
    numbers = range(1, len(bodies) + 1)
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as book:
        book.writestr("mimetype", "application/epub+zip", zipfile.ZIP_STORED)
        if container:
            book.writestr("META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        book.writestr("book.opf", f'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">stress-{Path(path).stem}</dc:identifier><dc:title>{title}</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
            + "".join(f'<item id="f{i}" href="{name}" media-type="{kind}"/>' for i, (name, kind, _) in enumerate(files))
            + "".join(f'<item id="c{n}" href="c{n}.xhtml" media-type="application/xhtml+xml"/>' for n in numbers)
            + "</manifest><spine>" + "".join(f'<itemref idref="c{n}"/>' for n in (numbers if spine is None else spine)) + "</spine></package>")
        book.writestr("nav.xhtml", '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol>'
            + "".join(f'<li><a href="c{n}.xhtml">Chapter {n}</a></li>' for n in numbers) + "</ol></nav></body></html>")
        for name, _, data in files:
            book.writestr(name, data, zipfile.ZIP_STORED)
        for n, body in zip(numbers, bodies):
            if n not in skip:
                book.writestr(f"c{n}.xhtml", (raw or {}).get(n) or XHTML.format(f"Chapter {n}", f"<h1>Chapter {n}</h1>{body}"))


def paragraphs(chapter, count):
    return "".join(f"<p>{chapter}.{p} {TEXT} {TEXT}</p>" for p in range(1, count + 1))


def normal(folder, count=10):
    """`count` PDFs and as many EPUBs, each with its own title, text and cover colour."""
    folder.mkdir(parents=True, exist_ok=True)
    for n in range(1, count + 1):
        # Each its own text, so a switch between two always changes the screen.
        launch.TEXT = " ".join(TEXT.split()[n:] + TEXT.split()[:n])
        colour = ((n * 37 % 100) / 100, (n * 61 % 100) / 100, (n * 83 % 100) / 100)
        launch.make_pdf(folder / f"p{n:02}.pdf", f"Paper {n:02}", pages=200, colour=colour)
        launch.make_epub(folder / f"e{n:02}.epub", f"Novel {n:02}", chapters=40, colour=colour)
    launch.TEXT = TEXT


def links(folder):
    """A PDF with 250 links on every page and an EPUB with a link in every sentence, each to another page or chapter."""
    folder.mkdir(parents=True, exist_ok=True)
    pages, each = 40, 250
    objects = ["<< /Type /Catalog /Pages 2 0 R >>", f"<< /Type /Pages /Count {pages} /Kids [{' '.join(f'{4 + 2 * n} 0 R' for n in range(pages))}] >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>"]
    for n in range(pages):
        spots = [(40 + i % 10 * 54, 740 - i // 10 * 28, (n + 1 + i % (pages - 1)) % pages) for i in range(each)]
        text = " ".join(f"1 0 0 1 {x} {y} Tm (to {to + 1}) Tj" for x, y, to in spots)
        notes = " ".join(f"<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [{x} {y - 3} {x + 40} {y + 11}] /Dest [{4 + 2 * to} 0 R /Fit] >>" for x, y, to in spots)
        content = f"BT /F1 12 Tf {text} ET"
        objects += [f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2 * n} 0 R /Annots [{notes}] >>",
            f"<< /Length {len(content)} >>\nstream\n{content}\nendstream"]
    pdf(folder / "links.pdf", objects)
    chapters = 40
    epub(folder / "links.epub", "Links", ["".join("<p>" + " ".join(f'Read <a href="c{(n + i + k) % chapters + 1}.xhtml">chapter {(n + i + k) % chapters + 1}</a> next.' for k in range(12)) + "</p>" for i in range(30))
        for n in range(1, chapters + 1)])


def big(folder):
    folder.mkdir(parents=True, exist_ok=True)
    launch.make_pdf(folder / "pages-5000.pdf", "Five thousand pages", pages=5000)
    page, plate = folder / "page.jpg", folder / "plate.jpg"
    # A noisy A4 page at 300 dpi (about 4 MB as JPEG), and a picture for the EPUB.
    subprocess.run(["convert", "-seed", "7", "-size", "2480x3508", "plasma:tan-white", "-attenuate", "0.6", "+noise", "Gaussian", "-quality", "88", str(page)], check=True)
    subprocess.run(["convert", "-seed", "8", "-size", "3000x2000", "plasma:navy-gold", "-attenuate", "0.4", "+noise", "Gaussian", "-quality", "85", str(plate)], check=True)
    scan = page.stat().st_size
    image_pdf(folder / "scan-300mb.pdf", page, 2480, 3508, max(2, 300_000_000 // scan))
    lines = " ".join(f"{i * 37 % 14400} {i * 53 % 14400} m {i * 91 % 14400} {i * 17 % 14400} l" for i in range(20000))
    one_page(folder / "poster-200in.pdf", (14400, 14400), f"BT /F1 900 Tf 600 13000 Td (Poster) Tj ET 1 w {lines} S")
    one_page(folder / "drawing-1m-lines.pdf", (612, 792), "0.1 w " + " ".join(f"{i * 37 % 612} {i * 53 % 792} m {i * 91 % 612} {i * 17 % 792} l S" for i in range(1_000_000)))
    epub(folder / "chapters-3000.epub", "Three thousand chapters", [paragraphs(n, 12) for n in range(1, 3001)])
    epub(folder / "paragraph-3mb.epub", "One paragraph", ["<p>" + (TEXT + " ") * 28000 + "</p>", paragraphs(2, 20)])
    epub(folder / "chapter-8mb.epub", "One long chapter", [paragraphs(1, 37000), paragraphs(2, 20)])
    picture = plate.read_bytes()
    count = max(2, 200_000_000 // len(picture))
    epub(folder / "pictures-200mb.epub", "Pictures", [f'<p>{TEXT}</p><img src="i{n}.jpg" alt=""/>{paragraphs(n, 6)}' for n in range(1, count + 1)],
        files=[(f"i{n}.jpg", "image/jpeg", picture) for n in range(1, count + 1)])
    page.unlink(); plate.unlink()


def broken(folder):
    folder.mkdir(parents=True, exist_ok=True)
    good_pdf, good_epub = folder / "good.pdf", folder / "good.epub"
    launch.make_pdf(good_pdf, "Good paper", pages=60)
    epub(good_epub, "Good novel", [paragraphs(n, 30) for n in range(1, 21)])
    data, book = good_pdf.read_bytes(), good_epub.read_bytes()
    (folder / "empty.pdf").write_bytes(b"")
    (folder / "header-only.pdf").write_bytes(b"%PDF-1.7\n")
    (folder / "half.pdf").write_bytes(data[:len(data) // 2])
    (folder / "no-xref.pdf").write_bytes(data[:data.rindex(b"xref\n0")])
    (folder / "bad-xref.pdf").write_bytes(data.replace(b"startxref\n", b"startxref\n9"))
    (folder / "noise.pdf").write_bytes(b"%PDF-1.7\n" + os.urandom(200_000))
    # Every content stream damaged, the structure intact.
    (folder / "bad-streams.pdf").write_bytes(data.replace(b" Tf ", b" (( "))
    (folder / "text-named.pdf").write_bytes(b"Just a text file.\n" * 50)
    (folder / "epub-named.pdf").write_bytes(book)
    (folder / "pdf-named.epub").write_bytes(data)
    pdf(folder / "no-pages.pdf", ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 0 /Kids [] >>"])
    pdf(folder / "page-loop.pdf", ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 9 /Kids [2 0 R] /Parent 2 0 R >>"])
    # Says 60 pages, has 1.
    pdf(folder / "wrong-count.pdf", ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Count 60 /Kids [3 0 R] >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"])
    one_page(folder / "zero-size.pdf", (0, 0), "BT /F1 20 Tf 10 10 Td (Nothing) Tj ET")
    one_page(folder / "thin-page.pdf", (100000, 1), "0 0 m 100000 1 l S")
    if subprocess.run(["which", "qpdf"], capture_output=True).returncode == 0:
        subprocess.run(["qpdf", "--encrypt", "secret", "owner", "256", "--", str(good_pdf), str(folder / "password.pdf")], check=True)
    (folder / "empty.epub").write_bytes(b"")
    (folder / "half.epub").write_bytes(book[:len(book) // 2])
    (folder / "noise.epub").write_bytes(b"PK\x03\x04" + os.urandom(100_000))
    # The archive's list is right, the packed chapters are damaged.
    spoiled = bytearray(book)
    for place in range(len(book) // 4, len(book) // 2, 97):
        spoiled[place] ^= 0x5A
    (folder / "damaged-data.epub").write_bytes(spoiled)
    epub(folder / "no-container.epub", "No container", [paragraphs(1, 5)], container=False)
    epub(folder / "empty-spine.epub", "Empty spine", [paragraphs(1, 5)], spine=[])
    epub(folder / "missing-chapters.epub", "Missing chapters", [paragraphs(n, 20) for n in range(1, 11)], skip=(2, 3, 7))
    epub(folder / "missing-first.epub", "Missing first chapter", [paragraphs(n, 20) for n in range(1, 6)], skip=(1,))
    epub(folder / "bad-markup.epub", "Bad markup", [paragraphs(n, 20) for n in range(1, 6)],
        raw={1: "<html><body><p>Not closed <b>at all & so on", 3: "\x01\x02 not markup"})
    epub(folder / "deep-nesting.epub", "Deep nesting", ["<div>" * 5000 + TEXT + "</div>" * 5000, paragraphs(2, 20)])
    # 1 GB of spaces in a chapter that packs to about 1 MB.
    with zipfile.ZipFile(folder / "bomb.epub", "w", zipfile.ZIP_DEFLATED) as out, zipfile.ZipFile(good_epub) as source:
        for item in source.infolist():
            if item.filename != "c2.xhtml":
                out.writestr(item, source.read(item))
        with out.open("c2.xhtml", "w", force_zip64=True) as member:
            member.write(b'<html xmlns="http://www.w3.org/1999/xhtml"><head><title>2</title></head><body><p>')
            for _ in range(1024):
                member.write(b" " * 1048576)
            member.write(b"</p></body></html>")


if __name__ == "__main__":
    root = Path(sys.argv[1])
    if root.exists():
        sys.exit(f"{root} is already there")
    # Under its own name only once complete: an interrupted run leaves nothing a later one would use.
    with tempfile.TemporaryDirectory(prefix=f"{root.name}-", dir=root.parent) as part:
        made = Path(part) / "books"
        normal(made / "normal"), links(made / "links"), broken(made / "broken"), big(made / "big")
        made.rename(root)
