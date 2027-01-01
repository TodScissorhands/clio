#!/usr/bin/env python3
"""Stress test of the real app. See README.md.

  python3 scripts/stress/stress.py OUT [--only NAME ...] [--jobs N] [--binary PATH] [--books FOLDER] [--minutes M]
"""
import argparse, json, os, random, re, shutil, signal, subprocess, sys, time, traceback
from multiprocessing import connection, get_context
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from app import CPU, App, Eye, Failed, tied  # noqa: E402

ROOT = HERE.parent.parent
SCENARIOS = {}


def scenario(run):
    SCENARIOS[run.__name__] = run
    return run


MARK = ".clio-stress"


class Run:
    """What a scenario is given: the binary, the books, and where its findings and pictures go."""

    def __init__(self, name, options):
        self.name, self.options, self.binary = name, options, str(options.binary)
        self.books, self.out = options.books, options.out / name
        if self.out.exists():
            shutil.rmtree(self.out)  # An earlier run's: main() checked.
        self.out.mkdir(parents=True)
        (self.out / MARK).touch()
        self.report, self.bad = (self.out / "report.txt").open("w"), 0

    def say(self, text):
        print(f"[{self.name}] {text}", flush=True)
        print(text, file=self.report, flush=True)

    def check(self, good, text):
        self.bad += not good
        self.say(("ok    " if good else "WRONG ") + text)
        return good

    def app(self, **how):
        return App(self.binary, **how)

    def normal(self, kind, count):
        return [self.books / "normal" / f"{kind}{n:02}.{'pdf' if kind == 'p' else 'epub'}" for n in range(1, count + 1)]

    def keep(self, app, name):
        shutil.copy(app.shot(name), self.out / f"{name}.png")


def shown(app, path, name=None):
    """Waits until the book in `path` is the one with the keyboard: a page key moves it."""
    took = app.responds(path)
    if took is None:
        raise Failed(f"HANG: {name or Path(path).name} does not answer page keys")
    return took


def settled(app, seconds=1.6):
    """The saved places once they stop changing."""
    last = None
    while True:
        now = app.json("reading-positions.json")
        if now == last:
            return now
        last = now
        time.sleep(seconds)


def line(row):
    """Where text line `row` of a test PDF is, at fit page in 1280 x 800."""
    return 114 + round(row * 19.66)


def drag(app, path, row=0):
    """Selects some words in the book on screen and presses H."""
    y = line(row) if path.suffix == ".pdf" else 62 + row * 20
    left, right = (700, 860) if path.suffix == ".pdf" else (120, 420)
    app.xdo("mousemove", left, y, "mousedown", 1)
    # An EPUB page can begin with a heading and its gap: two lines down there is text.
    app.xdo("mousemove", (left + right) // 2, y, "mousemove", right, y if path.suffix == ".pdf" else y + 50)
    time.sleep(0.1)
    app.xdo("mouseup", 1)
    time.sleep(0.15)
    app.key("H")


def close_all(run, app, count_ignored=True):
    """Closes tab after tab; a Ctrl+W that does nothing is counted and pressed again. Returns how many tabs there were."""
    count = lost = 0
    while app.title() != "Clio":
        # An open search field keeps Ctrl+W to itself.
        app.key("Escape", "Escape")
        before, pressed = app.title(), time.monotonic()
        app.key("ctrl+w")
        while app.title() == before and time.monotonic() - pressed < 4:
            time.sleep(0.03)
        if app.title() == before:
            lost += 1
            run.keep(app, f"ignored-{lost}")
            if lost > 5:
                raise Failed(f"HANG: Ctrl+W does nothing (title {before!r})")
            continue
        count += 1
        time.sleep(0.3)
    if count_ignored:
        run.check(not lost, f"every Ctrl+W closed a tab ({lost} ignored for 4 s)")
    return count


def highlights(app, path):
    return app.json("highlights.json").get("documents", {}).get(str(path), [])


def stores_whole(run, app):
    for file in sorted(app.store.glob("*.json")):
        try:
            json.loads(file.read_text())
        except ValueError as cause:
            run.check(False, f"{file.name} is damaged: {cause}")
    strays = [f.name for f in app.store.iterdir() if ".corrupt." in f.name or ".tmp." in f.name]
    run.check(not strays, f"no damaged or leftover store files {strays or ''}")


# ---- many tabs ---------------------------------------------------------------------------------

@scenario
def tabs(run):
    """20 tabs: each keeps its place through fast switching, closing and a restart."""
    books = [b for pair in zip(run.normal("p", 10), run.normal("e", 10)) for b in pair]
    with run.app() as app:
        app.start()
        for index, book in enumerate(books):
            app.open(book)
            shown(app, book)
            app.key(*["Next"] * (index % 7 + 2), delay=70)
            if index + 1 in (1, 2, 5, 10, 20):
                time.sleep(2)
                run.say(f"      {index + 1} tabs: {app.memory()} (MiB PSS, web processes)")
        before = settled(app)
        run.check(len(before) == 20, f"{len(before)} of 20 places saved")
        for keys, delay in ((["ctrl+Tab"] * 60, 30), (["ctrl+shift+Tab"] * 60, 15), ([f"ctrl+{n % 9 + 1}" for n in range(90)], 40)):
            app.key(*keys, delay=delay)
        app.key("ctrl+1")
        time.sleep(1)
        after = settled(app)
        moved = {Path(k).name: (before[k], after.get(k)) for k in before if after.get(k) != before[k]}
        run.check(not moved, f"places unchanged by 210 fast switches {moved or ''}")
        # The switches pile up while EPUBs wake, so this can take a while.
        took = app.responds(books[0], seconds=60)
        run.check(took is not None, f"tab 1 answers {took or 60:.1f} s after the storm settled")
        run.say(f"      after the storm: {app.memory()}")
        before = settled(app)
        app.key(*["ctrl+w"] * 20, delay=150)
        time.sleep(5)
        # `closing` tests a Ctrl+W that does nothing; here only the places count.
        run.say(f"      {close_all(run, app, count_ignored=False)} tabs left by 20 fast Ctrl+W")
        time.sleep(3)
        run.say(f"      all closed: {app.memory()}")
        after = settled(app)
        moved = {Path(k).name: (before[k], after.get(k)) for k in before if after.get(k) != before[k]}
        run.check(not moved, f"places unchanged by closing all tabs quickly {moved or ''}")
        app.close()
        app.start()
        for book in books[:4]:
            app.open(book)
            time.sleep(1.5)
        after = settled(app)
        moved = {b.name: (before[str(b)], after.get(str(b))) for b in books if after.get(str(b)) != before[str(b)]}
        run.check(not moved, f"places unchanged by a restart and reopening {moved or ''}")
        stores_whole(run, app)


# ---- fast input ----------------------------------------------------------------------------------

@scenario
def held(run):
    """A page key held down: every press counts and nothing is still running after."""
    with run.app() as app:
        app.start()
        for book in (run.normal("p", 1)[0], run.normal("e", 1)[0], run.books / "big/pages-5000.pdf"):
            app.open(book)
            shown(app, book)
            app.key("Home"); app.key("g", "g")
            start = settled(app)[str(book)]
            began = time.monotonic()
            app.key(*["Next"] * 150, delay=33)
            pressed = time.monotonic() - began
            end = settled(app)[str(book)]
            run.say(f"      {book.name}: 150 presses in {pressed:.1f} s: {start} to {end}, settled {time.monotonic() - began - pressed:.1f} s later")
            app.key(*["Prior"] * 150, delay=33)
            back = settled(app)[str(book)]
            run.check(back == start, f"{book.name}: 150 pages back returns to the start ({back})")
            run.keep(app, f"held-{book.stem}")


MASH = ["Next", "f", "f", "Prior", "Down", "Up", "Left", "Right", "space", "Home", "End", "G", "g", "c", "s", "r", "i", "b", "t", "M", "m", "a", "H", "d", "n", "N", "plus", "minus",
    "bracketleft", "bracketright", "BackSpace", "shift+BackSpace", "Escape", "Escape", "Return", "colon", "slash", "1", "5", "9", "Tab", "ctrl+Tab", "ctrl+shift+Tab", "ctrl+1", "ctrl+2",
    "ctrl+3", "ctrl+4", "ctrl+w", "ctrl+shift+t", "ctrl+shift+t", "ctrl+plus", "ctrl+minus", "ctrl+f", "alt+1", "alt+2", "ctrl+alt+equal", "ctrl+alt+minus", "ctrl+alt+0"]


@scenario
def mash(run, seed=1):
    """Random keys at 25 a second over two PDFs and two EPUBs, then the app must still answer."""
    pick = random.Random(seed)
    p, e = run.normal("p", 2), run.normal("e", 2)
    with run.app() as app:
        app.start()
        for book in (p[0], e[0], p[1], e[1]):
            app.open(book)
        time.sleep(1)
        end, sent = time.monotonic() + 45, []
        while time.monotonic() < end and app.alive():
            keys = pick.choices(MASH, k=40)
            sent += keys
            app.key(*keys, delay=40)
        run.check(app.alive(), f"seed {seed}: alive after {len(sent)} random keys")
        (run.out / "keys.txt").write_text(" ".join(sent))
        run.keep(app, "after")
        app.key(*["Escape"] * 6, delay=120)
        close_all(run, app)
        for book in (p[0], e[0]):
            app.open(book)
            time.sleep(0.5)
            if app.position(book) and app.responds(book, ("Prior", "Next")) is None:
                run.keep(app, f"stuck-{book.stem}")
                run.check(False, f"{book.name} does not answer page keys after the mash")
            else:
                run.check(True, f"{book.name} answers after the mash")
        run.say(f"      {app.memory()}")
        stores_whole(run, app)
        app.close()


@scenario
def mash2(run):
    """`mash` with other keys."""
    mash(run, 2)


@scenario
def churn(run):
    """Open, close, reopen and switch without waiting for anything."""
    p, e = run.normal("p", 3), run.normal("e", 3)
    with run.app() as app:
        app.start()
        for book in p + e:
            app.open(book)
        time.sleep(1)
        for _ in range(12):
            app.key("ctrl+w", "ctrl+w", "ctrl+shift+t", "ctrl+1", "ctrl+shift+t", "ctrl+6", "ctrl+w", "ctrl+Tab", "ctrl+shift+t", delay=25)
        time.sleep(4)
        run.check(app.alive(), "alive after 108 fast closes, reopens and switches")
        count = close_all(run, app)
        time.sleep(3)
        run.say(f"      {count} tabs were left; memory with none: {app.memory()}")
        run.check(count == 6, f"{count} of 6 tabs left after equal numbers of closes and reopens")
        stores_whole(run, app)
        app.close()


@scenario
def links(run):
    """Letters on the links: many links in view, typed fast, hammered, and left by a page turn or a tab change."""
    with run.app() as app:
        app.start()
        books = [run.books / "links/links.pdf", run.books / "links/links.epub"]
        for book in books:
            app.open(book)
            shown(app, book)
        for number, book in enumerate(books, 1):
            app.key(f"ctrl+{number}")
            time.sleep(1.5)
            app.key("f")
            time.sleep(0.4)
            run.keep(app, f"letters-{book.suffix[1:]}")
            app.key("Escape")
            for delay in (40, 5):
                times, missed = [], 0
                for turn in range(15):
                    before, began = app.position(book), time.monotonic()
                    app.key("f", "a", "sadjklewcm"[turn % 10], delay=delay)
                    while app.position(book) == before and time.monotonic() - began < 3:
                        time.sleep(0.02)
                    missed += app.position(book) == before
                    times.append(time.monotonic() - began)
                    time.sleep(0.3)
                run.check(not missed, f"{book.name}: 15 links followed, keys {delay} ms apart ({missed} not followed, {sorted(times)[7]:.2f} s to the saved place)")
            before = settled(app)
            app.key(*["f", "Escape", "f", "a", "BackSpace", "Escape"] * 15, delay=15)
            run.check(settled(app) == before, f"{book.name}: letters shown and put away 30 times, fast, leave the place alone")
            app.key(*["f", "Next"] * 20, delay=30)
            app.key(*["f", "ctrl+Tab"] * 10, delay=60)
            time.sleep(2)
            app.key(f"ctrl+{number}", "Escape", delay=400)
            run.check(app.responds(book) is not None, f"{book.name}: answers after letters and page turns and tab changes")
        stores_whole(run, app)


@scenario
def closing(run):
    """Keys while an EPUB tab wakes go to the tab just chosen: a page key 0.4 s after the switch, and Ctrl+W."""
    p, e = run.normal("p", 2), run.normal("e", 3)
    with run.app() as app:
        app.start()
        for book in (p[0], *e):
            app.open(book)
            time.sleep(1)
        app.key("ctrl+4"); time.sleep(1.5)
        # Tab 2 (Novel 01) sleeps.
        app.key("ctrl+2"); time.sleep(0.15); app.key("ctrl+w")
        time.sleep(3)
        left = set()
        for tab in range(1, 5):
            app.key(f"ctrl+{tab}")
            time.sleep(1.8)
            left.add(app.title().replace(" — Clio", ""))
        run.check("Novel 01" not in left and len(left) == 3, f"Ctrl+W right after a switch closes the tab switched to (Novel 01); left: {sorted(left)}")
    with run.app() as app:
        app.start()
        for book in (*p, *e):
            app.open(book)
            time.sleep(0.5)
        time.sleep(1.5)
        for tab, book in ((3, e[0]), (4, e[1]), (5, e[2])):
            before = settled(app)
            app.key(f"ctrl+{tab}")
            time.sleep(0.4)
            app.key("Next")
            time.sleep(5)
            after = app.json("reading-positions.json")
            moved = [Path(b).name for b in after if after[b] != before.get(b)]
            run.check(moved == [book.name], f"a page key 0.4 s after switching to {book.name} turns its page; moved: {moved}")
        # A tab closed and brought back asleep has no picture while it wakes.
        app.key("ctrl+w", "ctrl+shift+t", "ctrl+1", delay=60)
        time.sleep(5)
        close_all(run, app)


# ---- a slow computer -------------------------------------------------------------------------------

@scenario
def slow(run):
    """A quarter of one core: places are kept and nothing hangs."""
    p, e = run.normal("p", 2), run.normal("e", 2)
    with run.app(share=0.25) as app:
        app.start()
        run.say(f"      window after {app.started:.1f} s")
        for book in (p[0], e[0], p[1], e[1]):
            took = app.open(book, seconds=90, slow=3)
            run.say(f"      {book.name}: title after {took:.1f} s, answers after {shown(app, book):.1f} s more")
        app.key(*["Next"] * 40, delay=33)
        app.key(*["ctrl+Tab"] * 12, delay=60)
        time.sleep(8)
        for n, book in enumerate((p[0], e[0], p[1], e[1]), 1):
            app.key(f"ctrl+{n}")
            time.sleep(1)
            run.say(f"      tab {n} answers in {shown(app, book):.1f} s")
        before = settled(app, 4)
        run.say(f"      the window closes in {app.close(60):.1f} s")
        run.check(app.json("reading-positions.json") == before, "places unchanged by closing")


# ---- files --------------------------------------------------------------------------------------------

def try_files(run, files, limit):
    """Tries each file beside two good books. A Clio that failed is replaced for the files left."""
    left = list(enumerate(files))
    while left:
        with run.app() as app:
            try_with(run, app, left, limit)


def try_with(run, app, left, limit):
    """Tries files from `left` in `app` until one fails or none is left."""
    good = [run.books / "broken/good.pdf", run.books / "broken/good.epub"]
    number, file = left[0]
    try:
        app.start()
        for book in good:
            app.open(book)
            shown(app, book)
        while left:
            number, file = left.pop(0)
            # From the PDF, then from the EPUB: the message shows over either.
            app.key(f"ctrl+{number % 2 + 1}")
            time.sleep(0.5)
            home, before = good[number % 2], app.title()
            idle = app.memory()[0]
            app.pick("ctrl+t", file)
            began, peak = time.monotonic(), 0
            while time.monotonic() - began < limit and app.alive() and app.title() == before:
                peak = max(peak, app.memory()[0])
                time.sleep(0.1)
            took = time.monotonic() - began
            opened = app.alive() and app.title() != before
            time.sleep(1.5)
            if not app.alive():
                raise Failed("CRASH")
            peak = max(peak, app.memory()[0])
            run.keep(app, file.name)
            moved = app.responds(file, seconds=6) if opened else None
            run.say(f"      {file.name}: " + (f"opened in {took:.1f} s as {app.title()!r}, page keys {'%.1f s' % moved if moved is not None else 'do not move it'}" if opened else "not opened")
                + f", memory {idle} to {peak} MiB")
            app.key("Escape", "Escape")
            if opened:
                app.key("ctrl+w")
                app.until(lambda: app.title() in (before, good[0].name) or "Good" in (app.title() or ""), f"{file.name} closes", 15)
            app.key(f"ctrl+{number % 2 + 1}")
            time.sleep(0.4)
            shown(app, home, f"the open book after {file.name}")
        stores_whole(run, app)
    except Failed as cause:
        run.check(False, f"{file.name}: {cause}")
        if left and left[0][1] == file:
            left.pop(0)
        if app.alive():
            run.keep(app, f"failed-{file.name}")


@scenario
def broken_pdf(run):
    """Damaged PDFs: a message or what can be read, and the open book stays."""
    try_files(run, sorted(f for f in (run.books / "broken").glob("*.pdf") if f.name != "good.pdf"), 5)


@scenario
def broken_epub(run):
    """Damaged EPUBs, the same."""
    try_files(run, sorted(f for f in (run.books / "broken").glob("*.epub") if f.name not in ("good.epub", "bomb.epub")), 5)


@scenario
def big_files(run):
    """Very big books."""
    try_files(run, sorted((run.books / "big").iterdir()) + [run.books / "broken/bomb.epub"], 60)


@scenario
def changed_files(run):
    """A book deleted, cut short or replaced while it is open or asleep."""
    with run.app() as app:
        folder = app.work / "books"
        folder.mkdir()
        books = [Path(shutil.copy(b, folder)) for b in run.normal("p", 6) + run.normal("e", 4)]
        app.start()
        for book in books:
            app.open(book)
            shown(app, book)
        before = settled(app)
        books[0].unlink(); books[6].unlink()                                          # asleep, then gone
        books[1].write_bytes(books[1].read_bytes()[:5000]); books[7].write_bytes(b"")   # asleep, then damaged
        books[9].unlink()                                                             # on screen, then gone
        run.check(app.responds(books[9]) is not None, "the EPUB on screen still turns pages after its file is deleted")
        for n, what in ((1, "PDF deleted while asleep"), (7, "EPUB deleted while asleep"), (2, "PDF cut short while asleep"), (8, "EPUB emptied while asleep")):
            app.key(f"ctrl+{n}")
            time.sleep(3)
            run.keep(app, what.replace(" ", "-"))
            run.check(app.alive(), f"{what}: alive, title {app.title()!r}")
            app.key("Escape")
        app.key("ctrl+3")
        time.sleep(1)
        run.say(f"      a good tab answers in {shown(app, books[2]):.2f} s after them")
        after = settled(app)
        lost = [b.name for b in books if str(b) not in after and str(b) in before]
        run.check(not lost, f"no saved place is lost {lost or ''}")
        stores_whole(run, app)
        app.close()


# ---- lost data ---------------------------------------------------------------------------------------

@scenario
def killed(run):
    """The app is killed at random moments while reading and highlighting: nothing older than a second is lost."""
    pick, books = random.Random(3), (run.normal("p", 1)[0], run.normal("e", 1)[0])
    with run.app() as app:
        made = {b: 0 for b in books}
        for turn in range(8):
            book = books[turn % 2]
            app.start()
            app.open(book)
            shown(app, book)
            app.key(*["Next"] * 3, delay=100)
            time.sleep(0.8)
            count = len(highlights(app, book))
            drag(app, book, turn)
            time.sleep(1)
            saved, place = highlights(app, book), app.position(book)
            made[book] += 1
            if len(saved) != count + 1:
                run.keep(app, f"no-highlight-{turn}")
            run.check(len(saved) == count + 1, f"turn {turn + 1}: a highlight in {book.name} is on disk within a second")
            # Killed while pages turn.
            turning = subprocess.Popen(["xdotool", "key", "--delay", "40", *["Next"] * 25], env=app.env)
            time.sleep(pick.uniform(0.1, 0.9))
            app.kill()
            turning.wait()
            stores_whole(run, app)
            run.check(highlights(app, book) == saved and app.position(book) is not None, f"turn {turn + 1}: highlights and a place are there after the kill ({place} to {app.position(book)})")


@scenario
def closed_fast(run):
    """The window is closed right after a page key, a highlight or a setting."""
    with run.app() as app:
        for book in (run.normal("p", 1)[0], run.normal("e", 1)[0]):
            app.start()
            app.open(book)
            shown(app, book)
            app.key("Next", "Next", "Next", delay=300)
            before = settled(app)[str(book)]
            app.key("Next")
            app.close()
            run.check(app.position(book) != before, f"{book.name}: a page turned just before closing is saved ({before} to {app.position(book)})")
            app.start()
            app.open(book)
            shown(app, book)
            time.sleep(0.8)
            drag(app, book)
            app.close()
            run.check(len(highlights(app, book)) == 1, f"{book.name}: a highlight made just before closing is saved")
            app.start()
            app.open(book)
            shown(app, book)
            size = app.json("settings.json").get("chrome", {}).get("size")
            app.key("ctrl+alt+equal")
            app.close()
            run.check(app.json("settings.json").get("chrome", {}).get("size") != size, f"{book.name}: a setting changed just before closing is saved ({size} to {app.json('settings.json').get('chrome')})")


@scenario
def full_disk(run):
    """The disk fills up while reading: old data stays, and saving works again once there is room."""
    with run.app(data_size="24m") as app:
        p, e = run.normal("p", 1)[0], run.normal("e", 1)[0]
        app.start()
        for book in (p, e):
            app.open(book)
            shown(app, book)
            time.sleep(1)
            drag(app, book)
            time.sleep(1)
        kept = {f.name: f.read_bytes() for f in app.store.glob("*.json")}
        run.check(all(len(highlights(app, b)) == 1 for b in (p, e)), "a highlight in each before the disk fills")
        filler = app.disk / "filler"
        with filler.open("wb", 0) as out:
            try:
                while True:
                    out.write(b"0" * 65536)
            except OSError:
                pass
            try:
                while True:
                    out.write(b"0")
            except OSError:
                pass
        for number, book in enumerate((p, e), 1):
            app.key(f"ctrl+{number}")
            time.sleep(1)
            app.key("Next", "Next", delay=300)
            time.sleep(1.5)
            run.keep(app, f"full-page-{book.stem}")
            app.key("Escape")
            drag(app, book, 3)
            time.sleep(1.5)
            run.keep(app, f"full-highlight-{book.stem}")
            app.key("Escape")
        run.check(app.alive(), "alive with a full disk")
        changed = [n for n, data in kept.items() if n in ("highlights.json", "reading-positions.json", "settings.json", "bookmarks.json") and (app.store / n).read_bytes() != data]
        run.check(not changed, f"the stores keep their old contents while the disk is full {changed or ''}")
        filler.unlink()
        for number, book in enumerate((p, e), 1):
            app.key(f"ctrl+{number}")
            time.sleep(1)
            run.check(app.responds(book) is not None, f"{book.name}: places are saved again once there is room")
            drag(app, book, 5)
            time.sleep(1.5)
            run.check(len(highlights(app, book)) >= 2, f"{book.name}: highlights are saved again once there is room")
        stores_whole(run, app)
        app.close()


@scenario
def damaged_stores(run):
    """Every store damaged, empty or from a newer version at the start: the app runs and keeps the old bytes."""
    p, e = run.normal("p", 1)[0], run.normal("e", 1)[0]
    with run.app() as app:
        app.start()
        for book in (p, e):
            app.open(book)
            shown(app, book)
            time.sleep(1)
            drag(app, book)
            app.key("m")
            app.key("ctrl+alt+equal")
            time.sleep(1.2)
        app.close()
        names = [f.name for f in sorted(app.store.glob("*.json"))]
        run.say(f"      stores: {names}")
        good = {n: (app.store / n).read_bytes() for n in names}
        def moves(book):
            """Page keys move the book and its place is saved, also if the store starts damaged."""
            try:
                return app.responds(book) is not None
            except ValueError:
                app.key("Next")
                time.sleep(1.5)
                return app.position(book) is not None
        for what, spoil in (("cut in half", lambda data: data[:len(data) // 2]), ("empty", lambda data: b""), ("a newer version", lambda data: re.sub(rb'"version":\s*1', b'"version":99', data))):
            for f in app.store.iterdir():
                if ".json" in f.name:
                    f.unlink()
            spoiled = {n: spoil(data) for n, data in good.items()}
            for n, data in spoiled.items():
                (app.store / n).write_bytes(data)
            app.start()
            for book in (p, e):
                try:
                    app.open(book)
                    run.check(moves(book) or what == "a newer version", f"{what}: {book.name} opens and turns pages, and its place is saved")
                    drag(app, book, 2)
                    time.sleep(1)
                    run.keep(app, f"{what.replace(' ', '-')}-{book.stem}")
                except Failed as cause:
                    run.check(False, f"{what}: {book.name}: {cause}")
            app.close()
            contents = [f.read_bytes() for f in app.store.iterdir() if f.is_file()]
            gone = [n for n, data in spoiled.items() if data and data != good[n] and data not in contents]
            run.check(not gone, f"{what}: the old bytes of every store are still there {gone or ''}")


@scenario
def two_clios(run):
    """Clio started twice on the same data, both reading and highlighting at once."""
    p, q = run.normal("p", 2)
    with run.app() as one, App(run.binary, work=one.work) as two:
        for app, book in ((one, p), (two, q)):
            app.start()
            app.open(book)
            shown(app, book)
            time.sleep(0.8)
        turning = [subprocess.Popen(["xdotool", "key", "--delay", "120", *["Next", "Next", "Prior"] * 20], env=app.env) for app in (one, two)]
        for t in turning:
            t.wait()
        both = settled(one)
        run.check({str(p), str(q)} <= both.keys(), "both places are saved")
        made = 0
        for row in range(12):
            presses = []
            for app, book in ((one, p), (two, q)):
                y = line(row)
                app.xdo("mousemove", 700, y, "mousedown", 1); app.xdo("mousemove", 780, y, "mousemove", 860, y); time.sleep(0.1); app.xdo("mouseup", 1)
            time.sleep(0.2)
            for app in (one, two):
                presses.append(subprocess.Popen(["xdotool", "key", "H"], env=app.env))
            for press in presses:
                press.wait()
            made += 1
            time.sleep(0.7)
        found = len(highlights(one, p)), len(highlights(one, q))
        run.check(found == (made, made), f"{found} of {made} highlights each when both save at the same moment")
        stores_whole(run, one)


# ---- long session and the baseline -----------------------------------------------------------------------

@scenario
def long_session(run):
    """The same reading round again and again: memory must level off. --minutes sets how long."""
    p, e = run.normal("p", 10), run.normal("e", 10)
    with run.app() as app:
        app.start()
        end, turn, seen = time.monotonic() + run.options.minutes * 60, 0, []
        while time.monotonic() < end:
            books = [p[turn % 10], e[turn % 10], p[(turn + 3) % 10], e[(turn + 3) % 10]]
            for book in books:
                app.open(book)
                app.key(*["Next"] * 12, delay=60)
            app.key("slash"); app.type("rabbit" if turn % 2 else "whale"); app.key("Return"); time.sleep(1); app.key("n", "n", "Escape", delay=200)
            app.key(*["ctrl+Tab"] * 8, delay=250)
            app.key("i", "i", "t", "Escape", "b", "Escape", "c", "c", delay=200)
            time.sleep(1)
            full = app.memory()
            for _ in books:
                app.key("ctrl+w")
                time.sleep(0.4)
            app.until(lambda: app.title() == "Clio", "all tabs close")
            time.sleep(2)
            turn += 1
            seen.append(app.memory())
            run.say(f"      round {turn}: {full} with 4 tabs, {seen[-1]} with none")
        third = max(1, len(seen) // 3)
        middle, last = (sum(m for m, _ in part) / len(part) for part in (seen[third:2 * third] or seen, seen[-third:]))
        run.check(last < middle * 1.1, f"memory with no book levels off: {middle:.0f} MiB in the middle third, {last:.0f} in the last")
        run.check(seen[-1][1] <= 1, f"{seen[-1][1]} web process(es) left with no book open")
        app.close()


@scenario
def idle_memory(run):
    """One PDF opened and closed 12 times: the idle screen's art comes back each time and must not add memory."""
    with run.app() as app:
        app.start()
        shell = []
        for turn in range(12):
            app.open(run.normal("p", 1)[0])
            time.sleep(0.5)
            app.key("ctrl+w")
            time.sleep(1.2)
            shell.append(app.split()["shell"])
        run.say(f"      the shell's memory: {shell}")
        grown = shell[-1] - shell[3]
        run.check(grown < 70, f"{grown} MiB more after 8 further rounds")


@scenario
def picker_memory(run):
    """The GTK file dialog opened and cancelled 30 times with no book: the app's own process must not grow."""
    with run.app() as app:
        app.start()
        sizes = []
        for turn in range(30):
            app.cancel_picker()
            if turn % 5 == 4:
                time.sleep(0.5)
                sizes.append(app.split()["app"])
        run.say(f"      the app's memory, every 5 dialogs: {sizes}")
        grown = sizes[-1] - sizes[1]
        run.check(grown < 10, f"{grown} MiB more after 20 further dialogs")


MEASURES = ("speed", "switching", "memory", "cpu")


def median(pairs):
    """The middle of several (first change, last change) times."""
    good = sorted(p for p in pairs if p[0] is not None)
    return f"{good[len(good) // 2][0]} ms to the first change, {good[len(good) // 2][1]} ms to the last" + ("" if len(good) == len(pairs) else f" ({len(pairs) - len(good)} without a change)") if good else "no change seen"


@scenario
def speed(run):
    """How long starting, opening, switching, turning and jumping take, seen on the screen. Run it alone."""
    p, e = run.normal("p", 6), run.normal("e", 4)
    with run.app() as app:
        eye = Eye(app)
        def start():
            app.process = None
            app.start(fill=False)
        starts = []
        for _ in range(3):
            app.kill()
            time.sleep(0.5)
            starts.append(eye.time(start, quiet=0.3, limit=2))
            app.xdo("windowsize", "--sync", app.window(), 1280, 800)
        run.say(f"      start: {median(starts)}")
        for kind, books in (("PDF", p), ("EPUB", e)):
            times = []
            for book in books:
                app.pick("ctrl+t", book, act=lambda press: times.append(eye.time(press)))
                app.until(lambda: app.title() != "Clio", "it opens")
                app.key("Next")
                time.sleep(1)
            run.say(f"      open a {kind}: {median(times)}")
        press = lambda *keys: eye.time(lambda: app.key(*keys, delay=0))
        # Tabs: 1 to 6 PDFs, 7 to 10 EPUBs. Ctrl+9 is the last tab, 10, which is awake.
        run.say(f"      to a sleeping EPUB: {median([press('ctrl+7')])}")
        time.sleep(2)
        run.say(f"      back to an awake EPUB: {median([press('ctrl+9')])}")
        run.say(f"      to a sleeping PDF: {median([press('ctrl+1')])}")
        time.sleep(2)
        run.say(f"      to a prepared next PDF: {median([press('ctrl+2')])}")
        time.sleep(1)
        run.say(f"      back to an awake PDF: {median([press('ctrl+1')])}")
        for name, tab in (("PDF", "ctrl+1"), ("EPUB", "ctrl+7")):
            app.key(tab)
            time.sleep(2)
            run.say(f"      {name} page turn: {median([press('Next') for _ in range(9)])}")
        for book, places in ((run.books / "big/pages-5000.pdf", (2500, 4800, 100)), (run.books / "big/chapters-3000.epub", (50, 95, 10))):
            times = []
            app.pick("ctrl+t", book, act=lambda go: times.append(eye.time(go)))
            time.sleep(4)
            run.say(f"      {book.name} opens: {median(times)}")
            run.say(f"      {book.name} page turn: {median([press('Next') for _ in range(5)])}")
            jumps = []
            for place in places:
                app.key("g")
                app.type(str(place))
                time.sleep(0.3)
                jumps.append(press("Return"))
            run.say(f"      {book.name} jumps to {places}: {median(jumps)}")
        eye.close()


@scenario
def switching(run):
    """Six EPUB tabs: how long until the book answers after one switch, and after a burst of 13. Run it alone."""
    e = run.normal("e", 6)
    with run.app() as app:
        app.start()
        for book in e:
            app.open(book)
            app.key(*["Next"] * 7, delay=120)
            time.sleep(0.8)
        lost = []
        def answer(book):
            """From now until a page key has moved the book. Keys pressed too early can be lost or move the book left behind."""
            before, others = app.position(book), {b: app.position(b) for b in e if b != book}
            began = time.monotonic()
            while app.position(book) == before:
                if time.monotonic() - began > 30:
                    raise Failed(f"HANG: {book.name} does not answer after a switch")
                app.key("Next", delay=0)
                time.sleep(0.05)
            took = time.monotonic() - began
            time.sleep(1.2)
            lost.append(any(app.position(b) != place for b, place in others.items()))
            return took
        def middle(times):
            return f"{sorted(times)[len(times) // 2]:.2f} s ({min(times):.2f} to {max(times):.2f})"
        for what, order in (("asleep", (1, 2, 3, 4, 5, 6)), ("awake", (2, 3, 2, 3, 2, 3))):
            times = []
            for tab in order:
                app.key(f"ctrl+{tab}", delay=0)
                times.append(answer(e[tab - 1]))
                time.sleep(0.8)
            run.say(f"      one switch, {what}: a page key takes effect after {middle(times)}")
        run.say(f"      page keys pressed right after a switch turned pages in another book {sum(lost)} of {len(lost)} times")
        for each, delay in ((240, 120), (80, 40)):
            times, wrong = [], 0
            for _ in range(3):
                app.key("ctrl+1")
                time.sleep(3)
                app.key(*["ctrl+Tab"] * 13, delay=delay)
                began, title, changed = time.monotonic(), app.title(), 0
                while time.monotonic() - began - changed < 5:
                    if app.title() != title:
                        title, changed = app.title(), time.monotonic() - began
                    time.sleep(0.03)
                times.append(changed)
                wrong += title != "Novel 02 — Clio"
            run.say(f"      13 Ctrl+Tab, {each} ms apart: the last tab shows after {middle(times)}; the wrong tab {wrong} of 3 times")


@scenario
def memory(run):
    """Memory by process with 1, 5, 10 and 20 tabs, and after closing them."""
    books = [b for pair in zip(run.normal("p", 10), run.normal("e", 10)) for b in pair]
    def note(what):
        time.sleep(5)
        split = app.split()
        run.say(f"      {what}: {sum(split.values())} MiB {split}")
    with run.app() as app:
        app.start()
        note("no book")
        for index, book in enumerate(books, 1):
            app.open(book)
            app.key("Next", "Next", delay=200)
            time.sleep(0.5)
            if index in (1, 2, 5, 10, 20):
                note(f"{index} tabs")
        while app.title() != "Clio":
            app.key("ctrl+w")
            time.sleep(0.8)
        note("all closed")
        time.sleep(20)
        note("25 s later")


@scenario
def cpu(run):
    """CPU while reading still, turning pages and on the idle screen. Run it alone."""
    p, e = run.normal("p", 1)[0], run.normal("e", 1)[0]
    with run.app() as app:
        app.start()
        for after in (3, 5, 15):
            time.sleep(after)
            run.say(f"      idle screen: {app.cpu(5)} % of a core")
        for kind, book in (("PDF", p), ("EPUB", e)):
            app.open(book)
            shown(app, book)
            time.sleep(6)
            run.say(f"      {kind}, reading still: {app.cpu(10)} %")
            used, began = app.cpu_time(), time.monotonic()
            app.key(*["Next"] * 40, delay=250)
            time.sleep(1)
            run.say(f"      {kind}: {(app.cpu_time() - used) / 40 * 1000:.0f} ms of CPU for each page turned")
        app.key("ctrl+w", "ctrl+w", delay=1500)
        time.sleep(200)
        run.say(f"      idle screen, untouched for over 3 minutes: {app.cpu(8)} %")


def cannot(name):
    """Why `name` cannot run on this machine, or None."""
    if name == "slow" and (os.geteuid() or not os.access(CPU / "cgroup.procs", os.W_OK)):
        return "it needs root and cgroup v1"
    if name == "full_disk" and os.geteuid():
        return "it needs root, to mount a small disk"


def one(name, options):
    run = Run(name, options)
    began = time.monotonic()
    try:
        SCENARIOS[name](run)
    except Failed as cause:
        run.check(False, str(cause))
    except Exception:
        run.check(False, "the test itself failed:\n" + traceback.format_exc())
    run.say(f"== {name}: {'all well' if not run.bad else f'{run.bad} wrong'}, {time.monotonic() - began:.0f} s")
    return run.bad


def alone(name, options):
    """`one` in a process of its own, which ends cleanly on SIGTERM. Ctrl+C is the parent's to pass on."""
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    tied(signal.SIGTERM)
    sys.exit(bool(one(name, options)))


def run_all(names, options):
    """Runs the scenarios, `--jobs` at a time; whether each found something wrong. However it ends, nothing stays behind."""
    left, running, wrong = list(names), {}, {}
    fork = get_context("fork")
    try:
        while left or running:
            while left and len(running) < options.jobs:
                name = left.pop(0)
                process = fork.Process(target=alone, args=(name, options))
                process.start()
                running[process.sentinel] = name, process
            for sentinel in connection.wait(list(running)):
                name, process = running.pop(sentinel)
                process.join()
                wrong[name] = process.exitcode != 0
    finally:
        for _, process in running.values():
            process.terminate()
        for _, process in running.values():
            process.join(10)
            process.kill()
    return {name: wrong[name] for name in names}


def main():
    parser = argparse.ArgumentParser(description=__doc__ + "\n" + "\n".join(f"  {name}: {run.__doc__}" for name, run in SCENARIOS.items()), formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", type=Path)
    parser.add_argument("--only", nargs="+", choices=SCENARIOS, default=[name for name in SCENARIOS if name not in MEASURES])
    parser.add_argument("--jobs", type=int, default=3)
    parser.add_argument("--binary", type=Path, default=ROOT / "src-tauri/target/release/clio")
    parser.add_argument("--books", type=Path, default=Path("/tmp/clio-stress-books"))
    parser.add_argument("--minutes", type=float, default=5)
    options = parser.parse_args()
    options.out, options.binary, options.books = options.out.resolve(), options.binary.resolve(), options.books.resolve()
    if not options.binary.is_file():
        sys.exit(f"No app at {options.binary}; build it first: bun run tauri build --no-bundle")
    missing = [tool for tool in ("Xvfb", "xdotool", "ffmpeg", "dbus-daemon", "import", "convert") if not shutil.which(tool)]
    if missing:
        sys.exit(f"Missing: {', '.join(missing)}")
    others = [str(options.out / name) for name in options.only if (options.out / name).exists() and not (options.out / name / MARK).is_file()]
    if others:
        sys.exit(f"Not made by this test, so not replaced: {', '.join(others)}. Choose another folder for OUT.")
    skipped = {name: why for name in options.only if (why := cannot(name))}
    if not options.books.is_dir():
        subprocess.run([sys.executable, "-I", str(HERE / "books.py"), str(options.books)], check=True)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        wrong = run_all([name for name in options.only if name not in skipped], options)
    except KeyboardInterrupt:
        sys.exit("Stopped.")
    for name, bad in wrong.items():
        print("WRONG" if bad else "ok   ", name)
    for name, why in skipped.items():
        print(f"skipped {name}: {why}")
    sys.exit(any(wrong.values()))


if __name__ == "__main__":
    main()
