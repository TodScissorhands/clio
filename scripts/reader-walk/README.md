# Reader walk

`walk.py` presses keys in a running Clio on a virtual display, records the screen at 60 fps and flags what an eye would notice: a dead key (NONE), a flash (BLANK), a footer that loses its text (FOOTER), a slow step (SLOW), or a step that ends in the wrong place (WRONG). `sheet.png` shows every step's result side by side.

    DISPLAY=:77 python3 walk.py steps-pdf.txt /tmp/walk-pdf
    DISPLAY=:77 python3 walk.py steps-epub.txt /tmp/walk-epub

`launch.py` does the whole thing: it starts the release build twice, off the desktop, makes three PDFs and three EPUBs, opens the first ones, and runs both walks side by side (about 2 minutes). Close other heavy work first: the times suffer from it.

    bun run build && cargo build --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
    python3 scripts/reader-walk/launch.py /tmp/walk

`walk.py` only presses keys and looks; it does not start Clio or open books. Each steps file says what must be open first. The steps that open a file use `$WALK_PICK`, `$WALK_THIRD`, `$WALK_ACCEPT` and `$WALK_BROKEN`, which `launch.py` sets. Needs python3, xdotool, ffmpeg and ImageMagick, X11 only (Xvfb; no window manager needed), never the real screen.

Tested 2026-12-22 on master 8a076e2 (front end in WebKitGTK under Xvfb, not the full app): it caught a planted 60 ms flash, a planted footer blank, the PDF opening flash on the code before PR 63 (gone after it), and the frozen tab after `b`.

`same=` compares places, not every pixel: the scroll bar's thumb and a thin edge drawn a hair to one side do not count (`differs()`; `tests/reader-walk.test.ts` checks that a moved line, a missing match box or another footer still does).

Limits: it runs on software rendering, so its times are only comparable with each other, and include about 30 ms of tool start-up. It cannot tell ugly from pretty: look at `sheet.png`.
