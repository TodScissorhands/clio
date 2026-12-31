# Stress test

`stress.py` runs the real release app, off the desktop, and tries to break it: many tabs, fast keys, a slow computer, broken and very big files, a full disk, kills, damaged stores, and a long session. Each scenario starts its own Clio on its own Xvfb display, D-Bus session and temporary data folders, and drives it with real X11 keys. It never touches your books, settings or screen.

    bun run tauri build --no-bundle
    python3 scripts/stress/stress.py /tmp/stress                              # everything but the measures, about 15 minutes
    python3 scripts/stress/stress.py /tmp/stress --only links closing         # some of it
    python3 scripts/stress/stress.py /tmp/stress --jobs 1 --only speed switching memory cpu
    python3 scripts/stress/stress.py --help                                   # what each scenario does

The first run makes the test books in `/tmp/clio-stress-books` (`books.py`, about 540 MB; nothing in them is anyone's work). `--jobs` is how many scenarios run at once (3), `--minutes` how long `long_session` reads (5), `--binary` another build to compare with.

A line that starts with `WRONG` is a finding, and the run ends with 1 if there is one. Each scenario leaves `report.txt` and its screenshots in `OUT/<scenario>/`; look at the pictures of a `WRONG` before you believe it. It replaces only folders an earlier run made. It is run by hand, not in CI.

The measures (`speed`, `switching`, `memory`, `cpu`) only report numbers. Run them alone. They are comparable with each other on one machine, not with a real desktop: drawing is in software, and times include 30 to 100 ms for the tools.

Needs python3, xdotool, ffmpeg, ImageMagick and dbus-daemon, and `qpdf` for the password book. `slow` (a CPU limit through cgroup v1) and `full_disk` (a small tmpfs) need root, so run those in a container; without it they are skipped.

## Known to fail

On master d92dbb6 (2026-12-31), until they are fixed:

- `closing`, and now and then `mash` and `churn`: while an EPUB tab wakes, a page key turns the page of the book left behind, and Ctrl+W closes that one or does nothing.
- `idle_memory` and `long_session`: the idle screen's art keeps memory each time it comes back.
- `two_clios`: two Clios saving a highlight at the same moment lose some.
- `closed_fast`: a page turned, or now and then a setting changed, about 0.1 s before a window-manager close is not saved.
