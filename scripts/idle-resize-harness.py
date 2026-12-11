#!/usr/bin/env python3
"""Resize harness for the Motion v1 idle-screen lab (dev only; not part of the app or CI).

Measures, for one style (contours | streaks | hair | dense; "none" = the lab page with nothing
mounted, as a control):
  - CPU (% of one core) of this process tree (UI + WebKit web/network processes) and of Xvfb,
    while animating, during a continuous ~6 s drag-resize, and while settled or unmounted;
  - frame gaps (in-page rAF monitor, drag and past-the-screen phases only), the module's update
    cost and resize counters (grows, shrinks, extensions, layers built);
  - pixel stability: with the art frozen (settled, or a finished still), grow / shrink / move the
    window and compare the overlapping top-left region of root-window captures.

It must run on an isolated Xvfb, never on the desktop session: it refuses to start unless
WAYLAND_DISPLAY is unset and GDK_BACKEND=x11. There is no window manager under Xvfb, so the
window is re-focused after each resize (the art pauses while unfocused). Example:

  Xvfb :97 -screen 0 1920x1080x24 -nolisten tcp & XVFB=$!
  bunx vite --port 5191 --strictPort &
  env -u WAYLAND_DISPLAY DISPLAY=:97 GDK_BACKEND=x11 GDK_SCALE=1 GDK_DPI_SCALE=1 XVFB_PID=$XVFB \
    python3 scripts/idle-resize-harness.py http://localhost:5191 contours out.json

Usage: idle-resize-harness.py BASE_URL STYLE [OUT_JSON]
"""
import json, os, sys, time
import gi
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
gi.require_version("Gdk", "3.0")
from gi.repository import Gtk, WebKit2, GLib, Gdk

if os.environ.get("WAYLAND_DISPLAY") or os.environ.get("GDK_BACKEND") != "x11":
    sys.exit("refusing to run outside Xvfb: unset WAYLAND_DISPLAY and set GDK_BACKEND=x11")
BASE, STYLE = sys.argv[1], sys.argv[2]
OUT = sys.argv[3] if len(sys.argv) > 3 else None
TICK = os.sysconf("SC_CLK_TCK")
XVFB_PID = int(os.environ.get("XVFB_PID", "0"))

def proc_ticks(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            parts = f.read().rsplit(")", 1)[1].split()
        return int(parts[11]) + int(parts[12])  # utime + stime
    except OSError:
        return 0

def tree_pids(root):
    kids = {}
    for d in os.listdir("/proc"):
        if not d.isdigit():
            continue
        try:
            with open(f"/proc/{d}/stat") as f:
                ppid = int(f.read().rsplit(")", 1)[1].split()[1])
            kids.setdefault(ppid, []).append(int(d))
        except OSError:
            pass
    out, stack = [], [root]
    while stack:
        p = stack.pop()
        out.append(p)
        stack.extend(kids.get(p, []))
    return out

def cpu_sample():
    pids = tree_pids(os.getpid())
    return sum(proc_ticks(p) for p in pids), proc_ticks(XVFB_PID) if XVFB_PID else 0, time.monotonic()

def cpu_pct(a, b):
    dt = b[2] - a[2]
    return round(100 * (b[0] - a[0]) / TICK / dt, 1), round(100 * (b[1] - a[1]) / TICK / dt, 1)

win = Gtk.Window()
win.set_default_size(1000, 700)
win.move(0, 0)
view = WebKit2.WebView()
s = view.get_settings()
s.set_enable_webgl(True)
s.set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.ALWAYS)
win.add(view)
win.show_all()

def pump(seconds):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)
        time.sleep(0.002)

def js(code, timeout=10):
    box = {}
    def done(v, res):
        try:
            r = v.evaluate_javascript_finish(res)
            box["v"] = json.loads(r.to_json(0)) if r and not r.is_undefined() else None
        except Exception as e:  # noqa
            box["e"] = str(e)
    view.evaluate_javascript(code, -1, None, None, None, done)
    end = time.monotonic() + timeout
    while "v" not in box and "e" not in box and time.monotonic() < end:
        while Gtk.events_pending():
            Gtk.main_iteration_do(False)
        time.sleep(0.002)
    if "e" in box:
        raise RuntimeError(box["e"])
    return box.get("v")

def load(query):
    view.load_uri(f"{BASE}/idle-lab.html?{query}")
    end = time.monotonic() + 20
    while time.monotonic() < end:
        pump(0.2)
        try:
            if js("typeof window.__clioIdle === 'object' || location.search.includes('mount=0')"):
                return
        except RuntimeError:
            pass
    raise RuntimeError("lab did not load")

def state():
    return js("JSON.stringify(window.__clioIdle.state())") and json.loads(js("JSON.stringify(window.__clioIdle.state())"))

def focus():
    gw = win.get_window()
    if gw:
        gw.focus(Gdk.CURRENT_TIME)

def resize(w, h):
    win.resize(w, h)
    focus()

def capture(w, h, x=0, y=0):
    pump(0.6)
    root = Gdk.get_default_root_window()
    pb = Gdk.pixbuf_get_from_window(root, x, y, w, h)
    return pb.get_pixels(), pb.get_rowstride(), pb.get_n_channels()

def compare(a, b, w, h):
    pa, ra, na = a
    pb, rb, nb = b
    diff = 0
    maxd = 0
    for y in range(0, h):
        rowa = pa[y * ra: y * ra + w * na]
        rowb = pb[y * rb: y * rb + w * nb]
        if rowa != rowb:
            for i in range(0, w * na):
                d = abs(rowa[i] - rowb[i])
                if d:
                    maxd = max(maxd, d)
                    diff += 1
    return {"differingChannels": diff, "maxDelta": maxd, "pixels": w * h}

RAF_MONITOR = """
window.__gaps = { max: 0, over50: 0, over100: 0, frames: 0, last: 0, on: true };
(function loop(ts) { const g = window.__gaps; if (!g.on) return;
  if (g.last) { const d = ts - g.last; g.max = Math.max(g.max, d); if (d > 50) g.over50++; if (d > 100) g.over100++; g.frames++; }
  g.last = ts; requestAnimationFrame(loop); })(0);
"""

result = {"style": STYLE}

def drag_path():
    path = []
    for i in range(60):
        t = i / 59
        path.append((int(1000 + 700 * t), int(700 + 300 * t)))
    for i in range(60):
        t = i / 59
        path.append((int(1700 - 1000 * t), int(1000 - 500 * t)))
    for i in range(60):
        t = i / 59
        path.append((int(700 + 300 * t), int(500 + 200 * t)))
    return path

if STYLE == "none":
    load("mount=0")
    pump(5)
    a = cpu_sample(); pump(15); b = cpu_sample()
    result["steady"] = {"cpu": cpu_pct(a, b)}
    js(RAF_MONITOR + "; true")
    a = cpu_sample()
    for w, h in drag_path():
        resize(w, h)
        pump(1 / 30)
    b = cpu_sample()
    result["drag"] = {"cpu": cpu_pct(a, b), "seconds": round(b[2] - a[2], 2), "rafGaps": json.loads(js("JSON.stringify((window.__gaps.on = false, window.__gaps))"))}
    text = json.dumps(result, indent=1)
    print(text)
    if OUT:
        open(OUT, "w").write(text)
    sys.exit(0)

# ---- 1. Animated: steady CPU, then a continuous drag-resize ----
load(f"style={STYLE}&settle=0&panel=0")
t_load = time.monotonic()
if STYLE == "dense":
    while time.monotonic() - t_load < 90 and "finished" not in state()["scheduler"]["reasons"]:
        pump(0.25)
    result["stillBuiltSeconds"] = round(time.monotonic() - t_load, 1)
else:
    pump(10)  # warm up (the layer fades in)
st0 = state()
a = cpu_sample(); pump(15); b = cpu_sample()
result["steady"] = {"reasons": state()["scheduler"]["reasons"], "cpu": cpu_pct(a, b), "effective": st0["effective"], "frameSpacing": {k: st0["stats"][k] for k in ("intervalP50Ms", "intervalP95Ms", "intervalMaxMs")}, "fallback": st0["fallback"], "layers": st0["layers"]}

js(RAF_MONITOR + "; true")
st_b = state()
before = st_b["stats"]
reasons_before = st_b["scheduler"]["reasons"]
path = []
# 6 s at ~30 Hz: grow to 1700x1000, shrink to 700x500, back to 1000x700.
for i in range(60):
    t = i / 59
    path.append((int(1000 + 700 * t), int(700 + 300 * t)))
for i in range(60):
    t = i / 59
    path.append((int(1700 - 1000 * t), int(1000 - 500 * t)))
for i in range(60):
    t = i / 59
    path.append((int(700 + 300 * t), int(500 + 200 * t)))
a = cpu_sample()
for w, h in path:
    resize(w, h)
    pump(1 / 30)
b = cpu_sample()
pump(1.5)  # debounced work (contour shrink)
gaps = js("JSON.stringify((window.__gaps.on = false, window.__gaps))")
after = state()["stats"]
st_a = state()
result["drag"] = {"reasonsBefore": reasons_before, "reasonsAfter": st_a["scheduler"]["reasons"], "layers": st_a["layers"], "cpu": cpu_pct(a, b), "seconds": round(b[2] - a[2], 2), "rafGaps": json.loads(gaps), "statsBefore": before, "statsAfter": after}

# ---- 2. Window larger than the 1920x1080 screen ----
js(RAF_MONITOR + "; true")
resize(2400, 1300)
a = cpu_sample(); pump(4); b = cpu_sample()
st = state()
result["overScreen"] = {"rafGaps": json.loads(js("JSON.stringify((window.__gaps.on = false, window.__gaps))")), "cpu": cpu_pct(a, b), "stats": st["stats"], "layers": st["layers"]}
resize(1000, 700)
pump(2)

# ---- 3. Settled (frozen) frame: pixel stability under resize and move ----
load(f"style={STYLE}&settle={60 if STYLE == 'dense' else 6}&panel=0&wake=0")
t_load = time.monotonic()
while time.monotonic() - t_load < 90 and not any(r in ("settled", "finished") for r in state()["scheduler"]["reasons"]):
    pump(0.25)
pump(4 if STYLE != "dense" else 1)
st = state()
result["settled"] = {"reasons": st["scheduler"]["reasons"], "running": st["scheduler"]["running"]}
a = cpu_sample(); pump(8); b = cpu_sample()
result["settled"]["cpu"] = cpu_pct(a, b)
base = capture(1000, 700)
result["captureDistinctColours"] = len(set(bytes(base[0][i:i + 3]) for i in range(0, min(len(base[0]), 3 * 1000 * 300), 3)))
resize(1500, 950)
grown = capture(1000, 700)
resize(800, 550)
shrunk = capture(800, 550)
resize(1000, 700)
back = capture(1000, 700)
win.move(200, 150)
focus()
moved = capture(1000, 700, 200, 150)
win.move(0, 0)
st2 = state()
result["pixels"] = {
    "grow1000x700": compare(base, grown, 1000, 700),
    "shrink800x550": compare(base, shrunk, 800, 550),
    "back1000x700": compare(base, back, 1000, 700),
    "moved1000x700": compare(base, moved, 1000, 700),
    "statsAfter": st2["stats"],
    "reasonsAfter": st2["scheduler"]["reasons"],
}

# ---- 4. Floor: unmounted ----
js("window.__clioIdle.unmount(); true")
a = cpu_sample(); pump(6); b = cpu_sample()
result["unmounted"] = {"cpu": cpu_pct(a, b), "stageGone": js("document.querySelector('.clio-idle-stage') === null")}

text = json.dumps(result, indent=1)
print(text)
if OUT:
    with open(OUT, "w") as f:
        f.write(text)
