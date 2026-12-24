#!/usr/bin/env python3
"""Reader walk: drive a running Clio on a VIRTUAL display and judge what the eye sees.

  DISPLAY=:77 python3 walk.py steps.txt out/ [--footer 24] [--slow 300]

Each step records the screen (60 fps) while its keys are pressed, then reports:
  first   ms from the key to the first visible change (NONE = nothing happened)
  settled ms from the key to the last visible change
  BLANK   the reading area went empty between two non-empty pictures (a flash)
  FOOTER  the footer lost its text for a moment
  WRONG   the step did not end where it should (see same=)
Writes out/report.txt and out/sheet.png (one picture per step). Exit 1 on any flag.

steps.txt, one step a line ("#" comments):  name | action ; action | options
  actions, split by " ; "  key ctrl+Tab · hold ctrl · release ctrl · type words · wait 0.5 · sh any command
  options  secs=1.2 (recording) · still (no change expected) · slow=600 (own limit)
           quiet (set-up only: no flags)
           same=page_40 (must end looking like the step "page 40"; else WRONG)
Times include about 30 ms of tool start-up. Only the last action is timed; earlier ones in the step are set-up.
Needs: python3, xdotool, ffmpeg, ImageMagick. Never run it on the real display.
"""
import os, subprocess, sys, time

FPS, W, H = 60, 320, 200

def act(text):
    verb, _, rest = text.strip().partition(" ")
    if verb == "key": subprocess.run(["xdotool", "key", *rest.split()], check=True)
    elif verb == "hold": subprocess.run(["xdotool", "keydown", rest], check=True)
    elif verb == "release": subprocess.run(["xdotool", "keyup", rest], check=True)
    elif verb == "type": subprocess.run(["xdotool", "type", "--delay", "20", rest], check=True)
    elif verb == "wait": time.sleep(float(rest))
    elif verb == "sh": subprocess.run(rest, shell=True, check=True)
    elif verb: sys.exit(f"unknown action: {text}")

def spread(frame, top, bottom):
    """How much is drawn between two rows: 0 for one flat colour."""
    part = frame[top * W:bottom * W]
    common = max(set(part), key=part.count)
    return sum(1 for value in part if abs(value - common) > 24)

def moved(a, b):
    """A visible change; a blinking text caret (a few pixels) is not one."""
    return a != b and sum(1 for x, y in zip(a, b) if abs(x - y) > 12) >= 6

def differs(a, b, foot):
    """Whether two pictures that should be the same place are not, for same=.

    Two things may differ while the place is the same: the scroll bar's thumb
    (the last columns; a continuous EPUB learns its length as chapters load),
    and a thin edge, such as the box round a search match, drawn a hair to one
    side. So the thumb's columns are left out, and when only a few pixels differ
    each is compared with its neighbours, as one average. The footer is always
    compared exactly.
    """
    strict = [i for i, (x, y) in enumerate(zip(a, b)) if abs(x - y) > 12 and not (i // W < foot and i % W >= W - 2)]
    if len(strict) < 6: return False
    if len(strict) > 60 or any(i // W >= foot for i in strict): return True
    def around(picture, i):
        row, column = divmod(i, W)
        part = [picture[r * W + c] for r in range(max(0, row - 1), min(H, row + 2)) for c in range(max(0, column - 1), min(W, column + 2))]
        return sum(part) / len(part)
    return sum(1 for i in strict if abs(around(a, i) - around(b, i)) > 30) >= 6

def main():
    if os.environ.get("DISPLAY", ":0") in (":0", ":1") or os.environ.get("WAYLAND_DISPLAY"):
        sys.exit("Refusing: set DISPLAY to a virtual display and unset WAYLAND_DISPLAY.")
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = dict(zip(sys.argv[1:], sys.argv[2:]))
    # The option values are not positional.
    args = [a for a in args if a not in (flags.get("--footer"), flags.get("--slow"))]
    steps, out = args[0], args[1]
    footer_px, slow = int(flags.get("--footer", 24)), int(flags.get("--slow", 300))
    os.makedirs(out, exist_ok=True)
    size = subprocess.check_output(["xdotool", "getdisplaygeometry"], text=True).split()
    screen = "x".join(size)
    foot = H - max(3, round(footer_px * H / int(size[1])))
    lines, shots, bad, ends = [], [], 0, {}
    for raw in open(steps):
        raw = raw.strip()
        if not raw or raw.startswith("#"): continue
        name, actions, *rest = [part.strip() for part in raw.split("|")]
        options = dict((o.split("=") + [""])[:2] for o in (rest[0].split() if rest else []))
        *before, last = [a for a in actions.split(" ; ") if a.strip()]
        for a in before: act(a)
        if before: time.sleep(.25)
        secs = float(options.get("secs", 1.2))
        # A raw pipe with our own clock: ffmpeg's start-up never counts.
        grab = subprocess.Popen(["ffmpeg", "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0", "-framerate", str(FPS),
            "-video_size", screen, "-i", os.environ["DISPLAY"], "-vf", f"scale={W}:{H}:flags=area", "-pix_fmt", "gray", "-f", "rawvideo", "-"],
            stdout=subprocess.PIPE)
        frames, pressed = [], None
        press = None
        while True:
            data = grab.stdout.read(W * H)
            now = time.monotonic()
            if len(data) < W * H: break
            frames.append((now, data))
            if pressed is None and len(frames) >= 6:
                pressed = time.monotonic()
                verb, _, keys = last.strip().partition(" ")
                if verb == "key": press = subprocess.Popen(["xdotool", "key", *keys.split()])
                else: act(last)
            if pressed is not None and now - pressed > secs: break
        grab.kill(); grab.wait()
        if press: press.wait()
        old = frames[0][1]
        changed = [i for i in range(1, len(frames)) if frames[i][0] >= pressed and moved(frames[i][1], frames[i - 1][1])]
        first = round((frames[changed[0]][0] - pressed) * 1000) if changed else None
        settled = round((frames[changed[-1]][0] - pressed) * 1000) if changed else None
        notes = []
        if "quiet" not in options:
            if first is None and "still" not in options: notes.append("NONE")
            if first is not None and "still" in options: notes.append("MOVED")
            if settled and settled > int(options.get("slow", slow)): notes.append("SLOW")
            new = frames[-1][1]
            if "same" in options and differs(ends[options["same"]], new, foot): notes.append("WRONG")
            for label, top, bottom in (("BLANK", 0, foot), ("FOOTER", foot, H)):
                floor = min(spread(old, top, bottom), spread(new, top, bottom)) * .1
                empty = [i for i in changed if spread(frames[i][1], top, bottom) < floor]
                if empty: notes.append(f"{label}@{round((frames[empty[0]][0] - pressed) * 1000)}ms")
        ends[name.replace(" ", "_")] = frames[-1][1]
        bad += bool(notes)
        lines.append(f"{name:34} first {str(first):>5}  settled {str(settled):>5}  {' '.join(notes)}")
        print(lines[-1], flush=True)
        shot = os.path.join(out, f"{len(shots):02}.png"); shots.append(shot)
        subprocess.run(["import", "-window", "root", shot], check=True)
        subprocess.run(["convert", shot, "-resize", "640x", "-background", "black", "-fill", "white", "-pointsize", "15",
            f"label:{name}  {' '.join(notes)}", "-append", shot], check=True)
    open(os.path.join(out, "report.txt"), "w").write("\n".join(lines) + "\n")
    subprocess.run(["montage", *shots, "-tile", "3x", "-geometry", "+6+6", "-background", "#333", os.path.join(out, "sheet.png")], check=True)
    sys.exit(1 if bad else 0)

if __name__ == "__main__": main()
