"""One real Clio on its own Xvfb display, D-Bus session and data folders, driven with real X11 keys."""
import ctypes, importlib.util, json, os, signal, subprocess, sys, tempfile, threading, time
from pathlib import Path

sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location("launch", Path(__file__).resolve().parent.parent / "reader-walk/launch.py")
launch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launch)
TICK = os.sysconf("SC_CLK_TCK")
CPU = Path("/sys/fs/cgroup/cpu")


LIBC = ctypes.CDLL(None)


class Failed(Exception):
    pass


def tied(how=signal.SIGKILL):
    """In a new process, before it starts: it ends with the test, however the test ends (PR_SET_PDEATHSIG)."""
    LIBC.prctl(1, how)


def descendants(root):
    children = {}
    for entry in Path("/proc").iterdir():
        if entry.name.isdigit():
            try:
                parent = int((entry / "stat").read_text().rsplit(")", 1)[1].split()[1])
            except (OSError, IndexError):
                continue
            children.setdefault(parent, []).append(int(entry.name))
    found, queue = [], [root]
    while queue:
        pid = queue.pop()
        found.append(pid)
        queue += children.get(pid, [])
    return found


class Eye:
    """Watches the screen at 60 frames a second, small and grey, and says when it changed."""
    W, H = 320, 200

    def __init__(self, app):
        self.frames, size = [], self.W * self.H
        self.source = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-f", "x11grab", "-framerate", "60", "-draw_mouse", "0", "-video_size", "1280x800", "-i", app.env["DISPLAY"],
            "-vf", f"scale={self.W}:{self.H}:flags=area", "-pix_fmt", "gray", "-f", "rawvideo", "-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=app.env, preexec_fn=tied)
        def read():
            while len(data := self.source.stdout.read(size)) == size:
                # The footer's last lines are left out: only the page counts.
                self.frames.append((time.monotonic(), data[:self.W * (self.H - 8)]))
        threading.Thread(target=read, daemon=True).start()
        while not self.frames:
            time.sleep(0.01)

    def time(self, act, quiet=0.6, limit=20):
        """Runs `act`; milliseconds until the page first changed and until it last changed (None: it did not)."""
        time.sleep(0.1)
        self.frames[:] = self.frames[-1:]
        before, began = self.frames[-1][1], time.monotonic()
        act()
        first = last = None
        seen, index, previous = began, 1, before
        while time.monotonic() - began < limit:
            if index >= len(self.frames):
                if time.monotonic() - max(seen, began) > (quiet if first else 3):
                    break
                time.sleep(0.004)
                continue
            when, frame = self.frames[index]
            index += 1
            if frame != previous and sum(abs(a - b) > 12 for a, b in zip(frame[::3], previous[::3])) > 8:
                first, last, seen = first or when, when, when
            elif when - max(seen, began) > (quiet if first else 3):
                break
            previous = frame
        return (round((first - began) * 1000), round((last - began) * 1000)) if first else (None, None)

    def close(self):
        self.source.terminate()
        self.source.wait()


class App:
    """`share`: part of one core the app gets (0.25), or None. `data_size`: its data folder is a disk this big ("1m")."""

    def __init__(self, binary, share=None, data_size=None, work=None):
        self.binary, self.process, self.server, self.bus, self.disk, self.group = binary, None, None, None, None, None
        self.folder = None if work else tempfile.TemporaryDirectory(prefix="clio-stress-")
        self.work = Path(work or self.folder.name)
        try:
            self.prepare(share, data_size)
        except BaseException:
            self.__exit__()
            raise

    def prepare(self, share, data_size):
        """Its folders, display, D-Bus session and CPU group."""
        for name in ("home", "data", "config", "cache", "state", "runtime", "shots"):
            (self.work / name).mkdir(exist_ok=True)
        (self.work / "runtime").chmod(0o700)
        if data_size:
            subprocess.run(["mount", "-t", "tmpfs", "-o", f"size={data_size}", "clio-stress", str(self.work / "data")], check=True)
            self.disk = self.work / "data"
        self.store = self.work / "data/io.github.todscissorhands.clio"
        self.log = self.work / "app.log"
        read, write = os.pipe()
        self.server = subprocess.Popen(["Xvfb", "-displayfd", str(write), "-screen", "0", "1280x800x24", "-nolisten", "tcp", "-noreset"],
            pass_fds=[write], stderr=subprocess.DEVNULL, preexec_fn=tied)
        os.close(write)
        display = os.fdopen(read).readline().strip()
        (self.work / "bus.conf").write_text(launch.BUS.format(runtime=self.work / "runtime"))
        self.bus = subprocess.Popen(["dbus-daemon", f"--config-file={self.work / 'bus.conf'}", "--print-address", "--nofork"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, preexec_fn=tied)
        self.env = {k: v for k, v in os.environ.items() if k not in ("WAYLAND_DISPLAY", "WAYLAND_SOCKET", "AT_SPI_BUS_ADDRESS", "GTK_USE_PORTAL")}
        self.env.update(DISPLAY=f":{display}", DBUS_SESSION_BUS_ADDRESS=self.bus.stdout.readline().strip(), XDG_RUNTIME_DIR=str(self.work / "runtime"),
            HOME=str(self.work / "home"), XDG_DATA_HOME=str(self.work / "data"), XDG_CONFIG_HOME=str(self.work / "config"),
            XDG_CACHE_HOME=str(self.work / "cache"), XDG_STATE_HOME=str(self.work / "state"),
            GDK_BACKEND="x11", GDK_SCALE="1", GDK_DPI_SCALE="1", NO_AT_BRIDGE="1", GSETTINGS_BACKEND="memory")
        if share:
            group = CPU / f"clio-stress-{os.getpid()}-{display}"
            group.mkdir()
            self.group = group
            (self.group / "cpu.cfs_quota_us").write_text(str(int(100_000 * share)))
        self.shots = 0

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.kill()
        for process in (self.bus, self.server):
            if process:
                process.terminate()
                process.wait()
        if self.disk:
            subprocess.run(["umount", "-l", str(self.disk)])
        if self.group:
            time.sleep(0.5)
            try:
                self.group.rmdir()
            except OSError:
                pass
        if self.folder:
            self.folder.cleanup()

    # ---- the process -------------------------------------------------------------------

    def start(self, fill=True):
        def enter():
            tied()
            if self.group:
                (self.group / "cgroup.procs").write_text(str(os.getpid()))
        began = time.monotonic()
        self.process = subprocess.Popen([self.binary], env=self.env, stdout=self.log.open("a"), stderr=subprocess.STDOUT, start_new_session=True, preexec_fn=enter)
        window = self.until(self.window, "the main window appears", 60)
        self.started = time.monotonic() - began
        if fill:
            self.xdo("windowmove", window, "0", "0")
            self.xdo("windowsize", "--sync", window, "1280", "800")
        self.focus()
        return self

    def alive(self):
        return self.process is not None and self.process.poll() is None

    def kill(self, how=signal.SIGKILL):
        if not self.process:
            return
        for pid in descendants(self.process.pid) if self.alive() else []:
            try:
                os.kill(pid, how)
            except ProcessLookupError:
                pass
        self.process.wait()
        self.process = None

    def close(self, seconds=20):
        """Closes the window as a window manager does. Returns how long the exit took."""
        code = ("import sys,ctypes as c;x=c.CDLL('libX11.so.6');x.XOpenDisplay.restype=c.c_void_p;x.XInternAtom.restype=c.c_ulong;"
            "x.XInternAtom.argtypes=[c.c_void_p,c.c_char_p,c.c_int];x.XSendEvent.argtypes=[c.c_void_p,c.c_ulong,c.c_int,c.c_long,c.c_void_p];x.XCloseDisplay.argtypes=[c.c_void_p];"
            "d=x.XOpenDisplay(None);w=int(sys.argv[1]);e=(c.c_long*24)();e[0]=33;e[4]=w;e[5]=x.XInternAtom(d,b'WM_PROTOCOLS',0);e[6]=32;"
            "e[7]=x.XInternAtom(d,b'WM_DELETE_WINDOW',0);x.XSendEvent(d,w,0,0,c.byref(e));x.XCloseDisplay(d)")
        began = time.monotonic()
        subprocess.run(["python3", "-c", code, self.window()], env=self.env, check=True)
        try:
            status = self.process.wait(seconds)
        except subprocess.TimeoutExpired:
            raise Failed(f"closing the window did not end the app in {seconds} s")
        self.process = None
        if status:
            raise Failed(f"the app exited with {status}")
        return time.monotonic() - began

    # ---- keys and windows ----------------------------------------------------------------

    def xdo(self, *args):
        return subprocess.run(["xdotool", *map(str, args)], capture_output=True, text=True, env=self.env).stdout.strip()

    def key(self, *keys, delay=40):
        self.xdo("key", "--delay", delay, *keys)

    def type(self, text):
        self.xdo("type", "--delay", "12", text)

    def windows(self):
        return {w: self.xdo("getwindowname", w) for w in self.xdo("search", "--onlyvisible", "--name", ".").split()}

    def window(self):
        return next((w for w, name in self.windows().items() if launch.is_clio(name)), None)

    def picker(self):
        return next((w for w, name in self.windows().items() if name and not launch.is_clio(name)), None)

    def title(self):
        window = self.window()
        return self.xdo("getwindowname", window) if window else None

    def focus(self):
        """Gives the window the keyboard. There is no window manager to do it, and a new window can miss the first try."""
        end = time.monotonic() + 5
        while (window := self.window()) and time.monotonic() < end:
            self.xdo("windowfocus", window)
            time.sleep(0.05)
            if self.xdo("getwindowfocus") == window:
                return

    def until(self, predicate, what, seconds=20):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            value = predicate()
            if value:
                return value
            if self.process and self.process.poll() is not None:
                raise Failed(f"CRASH: the app exited with {self.process.poll()} while waiting: {what}")
            time.sleep(0.03)
        raise Failed(f"timed out after {seconds} s: {what} (title {self.title()!r})")

    def open_picker(self, keys="ctrl+t", slow=1):
        """Opens the picker with `keys` and gives it the keyboard."""
        def asked():
            self.key(keys)
            end = time.monotonic() + 2 * slow
            while time.monotonic() < end:
                if self.picker():
                    return self.picker()
                time.sleep(0.03)
        self.xdo("windowfocus", "--sync", self.until(asked, f"{keys} opens the picker", 20 * slow))
        time.sleep(0.4 * slow)

    def cancel_picker(self):
        """Opens the picker and closes it with nothing chosen."""
        self.open_picker()
        self.key("Escape")
        self.until(lambda: not self.picker(), "Escape closes the picker")
        self.focus()

    def pick(self, keys, path, slow=1, act=None):
        """Opens the picker with `keys` and gives it `path`; returns once the picker closed. `act` makes the last press."""
        self.open_picker(keys, slow)
        for _ in range(3):
            self.key("ctrl+l")
            time.sleep(0.8 * slow)
            self.key("ctrl+a")
            self.xdo("type", "--delay", int(6 * slow), path)
            time.sleep(0.3 * slow)
            if act:
                self.key("Return")  # For the completion popup.
                time.sleep(0.4)
                if self.picker():
                    act(lambda: (self.key("Return"), self.focus()))
            for _ in range(2):  # The completion popup can take a Return for itself.
                if self.picker():
                    self.key("Return")
                end = time.monotonic() + 2 * slow
                while time.monotonic() < end:
                    if not self.picker():
                        self.focus()
                        return
                    time.sleep(0.02)
        raise Failed("the picker did not close")

    def open(self, path, keys="ctrl+t", seconds=30, slow=1):
        """Opens a book in a new tab and waits for its title. Returns the seconds from the picker's close."""
        before = self.title()
        self.pick(keys, path, slow)
        began = time.monotonic()
        self.until(lambda: self.title() not in (None, "Clio", before), f"{Path(path).name} opens", seconds)
        return time.monotonic() - began

    def shot(self, name):
        self.shots += 1
        path = self.work / "shots" / f"{self.shots:02}-{name}.png"
        subprocess.run(["import", "-window", "root", str(path)], env=self.env, stderr=subprocess.DEVNULL)
        return path

    # ---- what is on disk -----------------------------------------------------------------

    def json(self, name):
        """A store's contents, {} when it is not there; a damaged one raises."""
        try:
            return json.loads((self.store / name).read_text())
        except FileNotFoundError:
            return {}

    def position(self, path):
        return self.json("reading-positions.json").get(str(path))

    def responds(self, path, keys=("Next", "Prior"), seconds=15):
        """Seconds until a page key changes the book's saved place; None if none did."""
        before, began = self.position(path), time.monotonic()
        while time.monotonic() - began < seconds:
            for press in keys:
                self.key(press)
                end = time.monotonic() + 1.2
                while time.monotonic() < end:
                    if self.position(path) not in (None, before):
                        return time.monotonic() - began
                    time.sleep(0.03)
        return None

    # ---- memory and CPU --------------------------------------------------------------------

    def memory(self):
        """PSS of the whole process tree in MiB, and the number of WebKit web processes."""
        total = web = 0
        for pid in descendants(self.process.pid):
            try:
                rollup = Path(f"/proc/{pid}/smaps_rollup").read_text()
                web += "WebKitWebProc" in Path(f"/proc/{pid}/comm").read_text()
            except OSError:
                continue
            total += next(int(line.split()[1]) for line in rollup.splitlines() if line.startswith("Pss:"))
        return round(total / 1024), web

    def split(self):
        """PSS in MiB by part: app, shell (the shell's web process), readers, other WebKit processes."""
        parts, shell = {"app": 0, "shell": 0, "readers": 0, "other": 0}, True
        for pid in sorted(descendants(self.process.pid)):
            try:
                rollup, name = Path(f"/proc/{pid}/smaps_rollup").read_text(), Path(f"/proc/{pid}/comm").read_text().strip()
            except OSError:
                continue
            part = "app" if pid == self.process.pid else "other"
            if name.startswith("WebKitWebProc"):  # The oldest is the shell's.
                part, shell = ("shell" if shell else "readers"), False
            parts[part] += next(int(line.split()[1]) for line in rollup.splitlines() if line.startswith("Pss:")) / 1024
        return {part: round(size) for part, size in parts.items()}

    def cpu_time(self):
        total = 0
        for pid in descendants(self.process.pid):
            try:
                fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
            except OSError:
                continue
            total += int(fields[11]) + int(fields[12])
        return total / TICK

    def cpu(self, seconds=5):
        """Average CPU over `seconds`, in percent of one core."""
        before = self.cpu_time()
        time.sleep(seconds)
        return round((self.cpu_time() - before) / seconds * 100, 1)
