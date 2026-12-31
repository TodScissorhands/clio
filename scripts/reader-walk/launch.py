#!/usr/bin/env python3
"""Starts the real Clio for the reader walk, off the desktop, and runs walk.py in it.

  python3 scripts/reader-walk/launch.py OUT [--binary PATH] [--only pdf|epub] [--books PDF PDF EPUB EPUB]

Each walk (PDF, EPUB) gets its own app on its own Xvfb display (1280 x 800, no
window manager), D-Bus session, HOME and data folders, with native X11 keys and
the GTK file picker, as scripts/test-app-smoke.sh does; both run side by side.
OUT/pdf and OUT/epub get report.txt and sheet.png. Exit 1 if either has a flag.

Without --books it makes two PDFs (80 pages, with contents) and two EPUBs.
Books of your own are copied; the PDF walk searches "rabbit", the EPUB walk "whale".
The binary must have the frontend embedded (default: the release build):
  bun run tauri build --no-bundle
"""
import argparse, os, shutil, signal, struct, subprocess, sys, tempfile, time, zipfile, zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
BUS = """<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:dir={runtime}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>
"""


# ---- keys and windows (DISPLAY is the walk's own) ------------------------------------------

def xdo(*args):
    return subprocess.run(["xdotool", *args], capture_output=True, text=True).stdout.strip()


def windows():
    return {w: xdo("getwindowname", w) for w in xdo("search", "--onlyvisible", "--name", ".").split()}


def is_clio(name):
    return name == "Clio" or name.endswith("— Clio")


def main_window():
    return next((w for w, name in windows().items() if is_clio(name)), None)


def picker():
    return next((w for w, name in windows().items() if name and not is_clio(name)), None)


def until(predicate, what, seconds=30):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        time.sleep(0.03)
    raise SystemExit(f"Timed out: {what} (windows: {windows()})")


def pick(path):
    """The picker is opening (Ctrl+O or Ctrl+T was pressed): types the path into it."""
    xdo("windowfocus", "--sync", until(picker, "the file picker opens"))
    time.sleep(0.5)
    xdo("key", "ctrl+l")
    time.sleep(1)  # Keys typed before the path field is there are dropped.
    xdo("key", "ctrl+a")
    xdo("type", "--delay", "8", str(path))


def accept():
    """Accepts the typed path. With no window manager the app gets the focus back here."""
    for _ in range(3):  # The completion popup can take a Return for itself.
        xdo("key", "Return")
        end = time.monotonic() + 1.5
        while time.monotonic() < end:
            if not picker():
                xdo("windowfocus", "--sync", main_window())
                return
            time.sleep(0.02)
    raise SystemExit("The file picker did not close")


# ---- books ---------------------------------------------------------------------------------

TEXT = "Reading should feel like nothing at all: the page turns, the eye goes on, and the tool stays out of the way."


# The first two books of each kind have a cover of their own colour: the footer and the palette take it.
COLOURS = [(0.72, 0.16, 0.14), (0.13, 0.3, 0.68)]


def link_annotations(pages):
    """The links on page 3: to page 20, to page 30 over two lines (one annotation each, as PDF writers make them), and to the web."""
    def link(left, row, right, action):
        return f"<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [{left} {677 - row * 20} {right} {690 - row * 20}] {action} >>"
    def to(page):
        return f"/Dest [{2 + page * 2} 0 R /Fit]"
    return [link(80, 1, 200, to(20)), link(400, 4, 540, to(30)), link(60, 5, 180, to(30)),
        link(80, 8, 200, "/A << /S /URI /URI (https://example.invalid/) >>")] if pages >= 30 else []


def make_pdf(path, title, pages=80, drawing=0, colour=None):
    """`drawing`: strokes on page 1, to make its first paint slow. `colour`: a band over the top of page 1."""
    objects = [None, None, "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>"]
    links = link_annotations(pages)
    first_link = 3 + pages * 2 + 1 + len(range(1, pages + 1, 8)) + 1  # After the pages and the outline.
    for page in range(1, pages + 1):
        lines = [f"BT /F1 24 Tf 60 720 Td ({title}, page {page}) Tj ET"]
        for row in range(30):
            words = f"{page}.{row + 1} " + (TEXT if row % 9 != 4 or page % 7 else "The white rabbit looked at its watch, and hurried on.")
            lines.append(f"BT /F1 11 Tf 60 {680 - row * 20} Td ({words}) Tj ET")
        if page == 1 and colour:
            lines.insert(0, f"{' '.join(map(str, colour))} rg 0 710 612 82 re f 0 g")
        if page == 1 and drawing:
            lines.append(f"0.92 G 0.2 w {' '.join(f'{index * 37 % 612} 0 m {index * 91 % 612} 40 l' for index in range(drawing))} S")
        stream = "\n".join(lines)
        annotations = f" /Annots [{' '.join(f'{first_link + index} 0 R' for index in range(len(links)))}]" if page == 3 and links else ""
        objects.append(f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {3 + page * 2} 0 R{annotations} >>")
        objects.append(f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream")
    outline, chapters = len(objects) + 1, range(1, pages + 1, 8)
    objects.append(f"<< /Type /Outlines /First {outline + 1} 0 R /Last {outline + len(chapters)} 0 R /Count {len(chapters)} >>")
    for index, page in enumerate(chapters):
        near = (f" /Prev {outline + index} 0 R" if index else "") + (f" /Next {outline + index + 2} 0 R" if index < len(chapters) - 1 else "")
        objects.append(f"<< /Title (Chapter {index + 1}) /Parent {outline} 0 R{near} /Dest [{2 + page * 2} 0 R /Fit] >>")
    objects += links
    objects[0] = f"<< /Type /Catalog /Pages 2 0 R /Outlines {outline} 0 R >>"
    objects[1] = f"<< /Type /Pages /Count {pages} /Kids [{' '.join(f'{2 + page * 2} 0 R' for page in range(1, pages + 1))}] >>"
    data, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += f"{number} 0 obj\n{body}\nendobj\n".encode()
    table = "".join(f"{offset:010} 00000 n \n" for offset in offsets)
    data += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n{table}trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{len(data)}\n%%EOF".encode()
    path.write_bytes(data)


def cover_png(colour):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    rows = (b"\0" + bytes(round(part * 255) for part in colour) * 200) * 300
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">2I5B", 200, 300, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def make_epub(path, title, chapters=20, colour=None):
    page = '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>{0}</title></head><body>{1}</body></html>'
    numbers = range(1, chapters + 1)
    def body(n):
        # Chapter 1 begins with two note marks and a link to chapter 3; their notes, a short one and one longer than the panel, are at its end.
        marks = '<p>Two notes: a short one<a epub:type="noteref" href="#n1"><sup>1</sup></a> and a long one<a epub:type="noteref" href="#n2"><sup>2</sup></a>. See <a href="c3.xhtml">chapter 3</a>.</p>'
        notes = f'<p id="n1">1. A short note.</p><p id="n2">2. A long note. {" ".join([TEXT] * 30)}</p>'
        return f"<h1>Chapter {n}</h1>" + (marks if n == 1 else "") + "".join(
            f"<p>{n}.{p} {TEXT if p % 12 != 7 or n % 3 else 'Then the whale rose, white and slow, and the boat was still.'} {TEXT}</p>" for p in range(1, 41)) + (notes if n == 1 else "")
    with zipfile.ZipFile(path, "w") as book:
        book.writestr("mimetype", "application/epub+zip")
        book.writestr("META-INF/container.xml", '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
        book.writestr("book.opf", f'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">walk-{path.stem}</dc:identifier><dc:title>{title}</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
            + ('<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' if colour else "")
            + "".join(f'<item id="c{n}" href="c{n}.xhtml" media-type="application/xhtml+xml"/>' for n in numbers) + "</manifest><spine>" + "".join(f'<itemref idref="c{n}"/>' for n in numbers) + "</spine></package>")
        if colour:
            book.writestr("cover.png", cover_png(colour))
        book.writestr("nav.xhtml", page.format("Contents", '<nav epub:type="toc"><ol>' + "".join(f'<li><a href="c{n}.xhtml">Chapter {n}</a></li>' for n in numbers) + "</ol></nav>"))
        for n in numbers:
            book.writestr(f"c{n}.xhtml", page.format(f"Chapter {n}", body(n)))


# ---- one walk: runs inside its private D-Bus session -----------------------------------------

def session(kind, binary, first, second, out):
    """Starts the app, opens the first book (the EPUB walk: both), then runs the steps."""
    log = open(Path(out) / "app.log", "w")
    app = subprocess.Popen([binary], stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        # No window manager: fill the screen by hand, so the footer is its last lines (walk.py's FOOTER check).
        window = until(main_window, "the app starts")
        xdo("windowmove", window, "0", "0")
        xdo("windowsize", "--sync", window, *xdo("getdisplaygeometry").split())
        xdo("windowfocus", "--sync", window)
        def opened(keys, path):
            before = xdo("getwindowname", main_window())
            def asked():  # At startup the page may not listen yet.
                xdo("key", keys)
                end = time.monotonic() + 2
                while time.monotonic() < end:
                    if picker():
                        return True
                    time.sleep(0.05)
            until(asked, f"{keys} opens the file picker")
            pick(path)
            time.sleep(0.5)
            accept()
            until(lambda: xdo("getwindowname", main_window()) not in ("Clio", before), f"{path} opens")
            time.sleep(2)
        if kind == "epub":
            opened("ctrl+o", second)
            opened("ctrl+t", first)
        else:
            opened("ctrl+o", first)
        xdo("key", "--delay", "300", "Next", "Next", "Next")
        time.sleep(1.5)
        # The steps' own `sh` actions: a book opened through the picker.
        me = f"{sys.executable} -I {Path(__file__).resolve()}"
        os.environ.update(WALK_PICK=f"{me} --pick {second}", WALK_ACCEPT=f"{me} --accept", WALK_THIRD=f"{me} --pick {Path(first).parent / ('third' + Path(first).suffix)}", WALK_BROKEN=f"{me} --pick {Path(first).parent / 'broken.pdf'}")
        return subprocess.run([sys.executable, "-I", HERE / "walk.py", HERE / f"steps-{kind}.txt", out]).returncode
    finally:
        os.killpg(app.pid, signal.SIGTERM)
        try:
            app.wait(5)
        except subprocess.TimeoutExpired:
            os.killpg(app.pid, signal.SIGKILL)
            app.wait()


def start(kind, binary, books, out, work):
    """Starts one walk on a fresh display; returns its server and session processes."""
    for name in ("home", "data", "config", "cache", "state", "runtime"):
        (work / name).mkdir(parents=True)
    (work / "runtime").chmod(0o700)
    (work / "bus.conf").write_text(BUS.format(runtime=work / "runtime"))
    out.mkdir(parents=True, exist_ok=True)
    read, write = os.pipe()
    # The server picks a free display itself, so walks side by side never share one.
    server = subprocess.Popen(["Xvfb", "-displayfd", str(write), "-screen", "0", "1280x800x24", "-nolisten", "tcp", "-noreset"],
        pass_fds=[write], stderr=(work / "xvfb.log").open("w"))
    os.close(write)
    display = os.fdopen(read).readline().strip()
    if not display:
        sys.exit(f"Xvfb did not start: {(work / 'xvfb.log').read_text()}")
    env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "WAYLAND_SOCKET", "DBUS_SESSION_BUS_ADDRESS", "AT_SPI_BUS_ADDRESS", "GTK_USE_PORTAL")}
    env.update(DISPLAY=f":{display}", XDG_RUNTIME_DIR=str(work / "runtime"), HOME=str(work / "home"), XDG_DATA_HOME=str(work / "data"),
        XDG_CONFIG_HOME=str(work / "config"), XDG_CACHE_HOME=str(work / "cache"), XDG_STATE_HOME=str(work / "state"),
        GDK_BACKEND="x11", GDK_SCALE="1", GDK_DPI_SCALE="1", NO_AT_BRIDGE="1", GSETTINGS_BACKEND="memory")
    walk = subprocess.Popen(["dbus-run-session", f"--config-file={work / 'bus.conf'}", "--", sys.executable, "-I", str(Path(__file__).resolve()),
        "--session", kind, binary, *map(str, books), str(out)], env=env, stdout=(out / "walk.log").open("w"), stderr=subprocess.STDOUT)
    return server, walk


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", type=Path)
    parser.add_argument("--binary", default=ROOT / "src-tauri/target/release/clio", type=Path)
    parser.add_argument("--only", choices=["pdf", "epub"])
    parser.add_argument("--books", nargs=4, type=Path, metavar=("PDF", "PDF2", "EPUB", "EPUB2"))
    args = parser.parse_args()
    for tool in ("Xvfb", "dbus-run-session", "xdotool", "ffmpeg", "import", "convert", "montage"):
        if not shutil.which(tool):
            sys.exit(f"The reader walk needs {tool}.")
    binary, out = args.binary.resolve(), args.out.resolve()
    if not binary.is_file():
        sys.exit(f"No app at {binary}; build it first (see --help).")
    processes, results = [], {}
    with tempfile.TemporaryDirectory(prefix="clio-walk-") as folder:
        work = Path(folder)
        names = ["one.pdf", "two.pdf", "one.epub", "two.epub"]
        # The slow one: its first page takes a while to draw, or its chapters to read.
        make_pdf(work / "third.pdf", "Third book", drawing=60_000)
        make_epub(work / "third.epub", "Third book", chapters=120)
        for index, name in enumerate(names):
            if args.books:
                shutil.copy(args.books[index], work / name)
            else:
                (make_pdf if name.endswith("pdf") else make_epub)(work / name, ["First book", "Second book"][index % 2], colour=COLOURS[index % 2])
        (work / "broken.pdf").write_bytes(b"%PDF-1.7\nnot really a PDF\n")
        try:
            for kind, books in (("pdf", names[:2]), ("epub", names[2:])):
                if args.only in (None, kind):
                    processes.append((kind, *start(kind, str(binary), [work / name for name in books], out / kind, work / kind)))
            for kind, _, walk in processes:
                results[kind] = walk.wait()
        finally:
            for _, server, walk in processes:
                if walk.poll() is None:
                    walk.terminate()
                    walk.wait()
                server.terminate()
                server.wait()
    for kind, code in results.items():
        print(f"== {kind} (exit {code}): {out / kind / 'sheet.png'}\n{(out / kind / 'walk.log').read_text()}")
    sys.exit(1 if any(results.values()) else 0)


if __name__ == "__main__":
    command, rest = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("", [])
    if command in ("--session", "--pick", "--accept") and os.environ.get("DISPLAY", ":0") in (":0", ":1"):
        sys.exit("Refusing: this runs on the walk's own display only.")
    if command == "--session":
        sys.exit(session(*rest))
    elif command == "--pick":
        pick(*rest)
    elif command == "--accept":
        accept()
    else:
        main()
