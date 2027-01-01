"""Smoke test of the real app: real binary, real GTK file picker, real X11 keys.

Run through scripts/test-app-smoke.sh, which isolates it. It checks outcomes a
person would notice (window titles, saved positions, the exit), not pixels:
layout and rendering belong to the WebKitGTK suite.
"""
import ctypes, json, os, random, shutil, signal, subprocess, sys, time, zipfile
from pathlib import Path

if "CLIO_SMOKE_WORK" not in os.environ or "WAYLAND_DISPLAY" in os.environ:
    sys.exit("Run this through scripts/test-app-smoke.sh")
BINARY = sys.argv[1]
WORK = Path(os.environ["CLIO_SMOKE_WORK"])
FIXTURES = Path(__file__).resolve().parent.parent / "fixtures"
BOOKS = WORK / "books"
STORE = WORK / "data/io.github.todscissorhands.clio"
LOG = WORK / "app.log"

env = dict(os.environ, HOME=str(WORK / "home"), GDK_BACKEND="x11", GDK_SCALE="1", GDK_DPI_SCALE="1", NO_AT_BRIDGE="1", GSETTINGS_BACKEND="memory")
for variable, name in (("XDG_DATA_HOME", "data"), ("XDG_CONFIG_HOME", "config"), ("XDG_CACHE_HOME", "cache"), ("XDG_STATE_HOME", "state")):
    env[variable] = str(WORK / name)
env.pop("GTK_USE_PORTAL", None)  # the GTK picker, not the desktop's


def xdo(*args):
    return subprocess.run(["xdotool", *args], capture_output=True, text=True, env=env).stdout.strip()


def windows():
    """Visible named windows as {id: title}."""
    return {w: xdo("getwindowname", w) for w in xdo("search", "--onlyvisible", "--name", ".").split()}


def is_clio(name):
    return name == "Clio" or name.endswith("— Clio")


def main_window():
    return next((w for w, name in windows().items() if is_clio(name)), None)


def picker():
    # By title: GTK's popups (the picker's path completion) are named after the app.
    return next((w for w, name in windows().items() if name and not is_clio(name)), None)


def title():
    window = main_window()
    return xdo("getwindowname", window) if window else None


def until(predicate, what, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = predicate()
        if value:
            return value
        if app.poll() is not None:
            raise AssertionError(f"the app exited with {app.returncode} while waiting: {what}")
        time.sleep(0.05)
    raise AssertionError(f"{what} (title: {title()!r}, windows: {windows()}, X focus: {xdo('getwindowfocus')})")


def key(*keys):
    xdo("key", "--delay", "40", *keys)


def focus():
    """X focus for the main window, as a window manager would give it. Never a click."""
    xdo("windowfocus", "--sync", main_window())


def positions():
    try:
        return json.loads((STORE / "reading-positions.json").read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return {}


def position(book):
    return positions().get(str(book))


def fingerprinted(book):
    try:
        return json.loads((STORE / "books.json").read_text())["files"][str(book)].get("sha256")
    except (FileNotFoundError, KeyError):
        return None


def moves(book, what, press="Next"):
    """The key reaches the document on screen: its own saved position changes."""
    before = position(book)
    # A document takes its first page turn once it is laid out; a key before that is lost, as for a person.
    def turned():
        key(press)
        end = time.monotonic() + 1.5
        while time.monotonic() < end:
            if position(book) not in (None, before):
                return True
            time.sleep(0.05)
    until(turned, what)


def open_with(shortcut, path):
    # Pressed again only while no picker shows: at startup the page may not listen yet.
    def asked():
        key(shortcut)
        end = time.monotonic() + 2
        while time.monotonic() < end:
            if picker():
                return picker()
            time.sleep(0.05)
    dialog = until(asked, f"{shortcut} opens the file picker")
    xdo("windowfocus", "--sync", dialog)
    time.sleep(0.5)

    # Ctrl+L brings the path field; keys typed before it is there are dropped,
    # which cuts the path short. Typed again only if the picker stays open long
    # after Return: typed while it closes, the path would go to the app itself.
    def accepted():
        key("ctrl+l")
        time.sleep(1)
        key("ctrl+a")
        xdo("type", "--delay", "8", str(path))
        time.sleep(0.4)
        # The path completion popup can take a Return for itself.
        for _ in range(2):
            if picker():
                key("Return")
            end = time.monotonic() + 4
            while time.monotonic() < end:
                if not picker():
                    return True
                time.sleep(0.05)
    until(accepted, "the file picker closes", 40)
    focus()


def opened(shortcut, path, seconds=30):
    before = title()
    open_with(shortcut, path)
    until(lambda: title() not in (None, "Clio", before), f"{path.name} opens", seconds)


def settled_title():
    """The title once it stops changing: an EPUB shows its file name until its own title is read."""
    last, since = title(), time.monotonic()
    while time.monotonic() - since < 1:
        time.sleep(0.05)
        if title() != last:
            last, since = title(), time.monotonic()
    return last


def launch():
    global app
    app = subprocess.Popen([BINARY], env=env, stdout=LOG.open("a"), stderr=subprocess.STDOUT, start_new_session=True)
    until(main_window, "the main window appears", 30)
    focus()


def close_window():
    """Asks the window to close as a window manager does, and waits for a clean exit."""
    x = ctypes.cdll.LoadLibrary("libX11.so.6")
    x.XOpenDisplay.restype = ctypes.c_void_p
    x.XInternAtom.restype = ctypes.c_ulong
    x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
    x.XSendEvent.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_int, ctypes.c_long, ctypes.c_void_p]
    x.XCloseDisplay.argtypes = [ctypes.c_void_p]

    class ClientMessage(ctypes.Structure):
        _fields_ = [("type", ctypes.c_int), ("serial", ctypes.c_ulong), ("send_event", ctypes.c_int), ("display", ctypes.c_void_p),
                    ("window", ctypes.c_ulong), ("message_type", ctypes.c_ulong), ("format", ctypes.c_int), ("data", ctypes.c_long * 5),
                    ("pad", ctypes.c_long * 12)]

    window = int(main_window())
    display = x.XOpenDisplay(None)
    event = ClientMessage(type=33, window=window, message_type=x.XInternAtom(display, b"WM_PROTOCOLS", 0), format=32)
    event.data[0] = x.XInternAtom(display, b"WM_DELETE_WINDOW", 0)
    x.XSendEvent(display, window, 0, 0, ctypes.byref(event))
    x.XCloseDisplay(display)
    try:
        code = app.wait(15)
    except subprocess.TimeoutExpired:
        raise AssertionError("closing the window did not end the app")
    assert code == 0, f"the app exited with {code}"


def stop():
    """Ends this run's own process group."""
    if app and app.poll() is None:
        os.killpg(app.pid, signal.SIGTERM)
        try:
            app.wait(5)
        except subprocess.TimeoutExpired:
            os.killpg(app.pid, signal.SIGKILL)
            app.wait()


def prepare():
    for name in ("home", "data", "config", "cache", "state", "books"):
        (WORK / name).mkdir()
    for script in ("create-navigation-pdfs.py", "create-epub-lifecycle-document.py"):
        subprocess.run([sys.executable, "-I", str(FIXTURES / script), str(WORK / "generated")], check=True)
    shutil.copy(WORK / "generated/navigation.pdf", BOOKS / "manual.pdf")
    (BOOKS / "broken.pdf").write_bytes(b"%PDF-1.7\nnot really a PDF\n")
    library = os.environ.get("CLIO_SMOKE_BOOKS")
    if library:
        found = sorted(Path(library).rglob("*.epub"))
        assert len(found) >= 2, f"CLIO_SMOKE_BOOKS has {len(found)} EPUBs; two are needed"
        chosen = random.sample(found, 2)
        print("books: " + ", ".join(book.name for book in chosen))
    else:
        chosen = [WORK / "generated/lifecycle.epub", WORK / "generated/second.epub"]
        # The same long book under another title.
        with zipfile.ZipFile(chosen[0]) as source, zipfile.ZipFile(chosen[1], "w") as copy:
            for item in source.infolist():
                copy.writestr(item, source.read(item).replace(b"<dc:title>Keyboard lifecycle 64<", b"<dc:title>Second book<"))
    for name, source in zip(("one.epub", "two.epub"), chosen):
        shutil.copy(source, BOOKS / name)


def step(name):
    now = time.monotonic()
    print(f"ok   {name} ({now - step.last:.1f} s)", flush=True)
    step.last = now


app = None
step.last = started = time.monotonic()
try:
    prepare()
    pdf, one, two = BOOKS / "manual.pdf", BOOKS / "one.epub", BOOKS / "two.epub"
    launch()
    step("the app starts")

    opened("ctrl+o", pdf)
    pdf_title = settled_title()
    step("Ctrl+O at startup, with no click, opens the picker and a PDF")
    moves(pdf, "PageDown moves the PDF")
    first = position(pdf)
    step("PageDown reaches the PDF")

    opened("ctrl+t", one)
    moves(one, "PageDown moves the EPUB")
    one_title = settled_title()
    step("Ctrl+T opens an EPUB tab, and it has the keyboard")
    opened("ctrl+t", two)
    moves(two, "PageDown moves the second EPUB")
    two_title = settled_title()
    assert len({pdf_title, one_title, two_title}) == 3, f"the tabs share a title: {pdf_title!r}, {one_title!r}, {two_title!r}"
    step("a second EPUB tab opens, and it has the keyboard")

    for number, wanted, book in ((1, pdf_title, pdf), (2, one_title, one), (3, two_title, two)):
        key(f"ctrl+{number}")
        until(lambda: title() == wanted, f"Ctrl+{number} shows tab {number}")
        moves(book, f"PageDown moves tab {number} after Ctrl+{number}")
    step("Ctrl+1 to 3 switch between PDF and EPUB tabs, and the keyboard follows")

    xdo("keydown", "Control_L"); xdo("key", "Tab"); time.sleep(0.4)
    assert title() == two_title, "Ctrl+Tab switched before Ctrl was released"
    xdo("keyup", "Control_L")
    until(lambda: title() == pdf_title, "releasing Ctrl after Ctrl+Tab shows the next tab")
    step("Ctrl+Tab switches on release")

    key("ctrl+2")
    until(lambda: title() == one_title, "Ctrl+2 shows the EPUB")

    # The keyboard moves from book to book a moment after the tab key. A key pressed around then is not lost
    # (each gap hits another part of the change), and goes to the book chosen.
    for gap in (0, 0.03, 0.06, 0.09, 0.12, 0.15, 0.18, 0.21):
        # The book left just after its Control was pressed swallowed the first key when it was back.
        xdo("key", "ctrl+3", "sleep", str(gap), "key", "ctrl+2", "sleep", "0.3", "key", "ctrl+3")
        until(lambda: title() == two_title, f"Ctrl+3 back after {gap} s shows the second EPUB", 5)
        xdo("key", "ctrl+3", "sleep", str(gap), "key", "ctrl+2")
        until(lambda: title() == one_title, f"Ctrl+2 {gap} s after Ctrl+3 shows the EPUB", 5)
        time.sleep(0.3)
    step("a tab key pressed while the tabs change is not lost")
    key("ctrl+3"); moves(two, "PageDown moves the second EPUB")
    left, chosen = position(two), position(one)
    xdo("key", "--delay", "0", "ctrl+2", "Next")
    until(lambda: position(one) != chosen, "PageDown right after Ctrl+2 moves the EPUB chosen", 5)
    assert position(two) == left, "PageDown right after Ctrl+2 moved the EPUB left"
    step("a page key right after a tab key turns the book chosen")

    _, _, width, height = (int(line.split("=")[1]) for line in xdo("getwindowgeometry", "--shell", main_window()).splitlines() if line.split("=")[0] in ("X", "Y", "WIDTH", "HEIGHT"))
    for y in (height // 2, height - 10):
        xdo("mousemove", "--window", main_window(), str(width // 2), str(y)); time.sleep(0.5)
    moves(one, "PageDown moves the EPUB with the pointer on the footer")
    xdo("mousemove", "--window", main_window(), str(width // 2), str(height // 2)); time.sleep(0.5)
    step("the pointer on the footer leaves the keyboard with the EPUB")
    open_with("ctrl+o", BOOKS / "broken.pdf")
    time.sleep(1.5)
    assert title() == one_title, f"a broken PDF replaced the EPUB: {title()!r}"
    key("Escape")
    moves(one, "PageDown moves the EPUB after the error is dismissed")
    step("a broken PDF keeps the current EPUB")

    key("ctrl+w")
    until(lambda: title() not in (None, one_title), "Ctrl+W closes the tab")
    key("ctrl+shift+t")
    until(lambda: title() == one_title, "Ctrl+Shift+T reopens the tab")
    step("Ctrl+W closes a tab and Ctrl+Shift+T reopens it")

    saved = position(pdf)
    close_window()
    step("closing the window with three tabs open exits cleanly")

    launch()
    opened("ctrl+t", pdf)
    moves(pdf, "PageDown moves the PDF after a restart")
    # From the start of the book this page turn would land on the first position again.
    assert saved != first and position(pdf) not in (first, saved), f"the PDF did not reopen at {saved}: PageDown went to {position(pdf)}"
    until(lambda: fingerprinted(pdf), "the PDF's fingerprint is recorded")
    left = position(pdf)
    close_window()
    step("Ctrl+T works at startup, and the saved position survives a restart")

    # Its data stays under the path it had first (docs/reading-position-storage.md, Book identity).
    renamed = pdf.rename(BOOKS / "renamed.pdf")
    launch()
    opened("ctrl+o", renamed)
    moves(pdf, "PageDown moves the renamed PDF")
    assert position(pdf)["page"] > left["page"], f"the renamed PDF did not reopen at {left}: PageDown went to {position(pdf)}"
    assert position(renamed) is None, "the renamed PDF has a second position"
    close_window()
    step("a renamed PDF opens where it was left")
    print(f"App smoke test passed in {time.monotonic() - started:.0f} s.")
except BaseException:
    print("FAILED; the app's own output:", LOG.read_text(errors="replace") if LOG.exists() else "", sep="\n", file=sys.stderr)
    raise
finally:
    xdo("keyup", "Control_L")
    stop()
