#!/usr/bin/env bash
# Drives the real app binary with real X11 keys, on its own Xvfb display, D-Bus
# session and data folders, so it never touches the desktop it is run from.
#
#   bash scripts/test-app-smoke.sh [BINARY]
#
# Without BINARY it builds a debug app with the frontend embedded. Set
# CLIO_SMOKE_BOOKS to a folder to read copies of three of its EPUBs instead of
# the generated ones (the folder itself is only read).
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

for tool in Xvfb dbus-run-session xdotool python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "The app smoke test requires $tool." >&2; exit 1; }
done

if [[ $# -gt 0 ]]; then
  binary=$(realpath -- "$1")
else
  bun run build
  # custom-protocol embeds dist/, as `tauri build` does; without it the binary loads the dev server.
  cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
  binary=$(realpath -- "${CARGO_TARGET_DIR:-src-tauri/target}/debug/tauri-app")
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/clio-smoke.XXXXXX")
server=
finish() {
  if [[ -n "$server" ]]; then kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true; fi
  # WebKit's own processes can outlive the app for a moment and still write here.
  for _ in 1 2 3 4 5; do rm -rf -- "$work" 2>/dev/null && return; sleep 1; done
  rm -rf -- "$work"
}
trap finish EXIT
# A private bus that starts no services, and a private runtime folder: no portal
# or accessibility bus of the desktop session is reached or replaced.
mkdir -m 700 -- "$work/runtime"
cat > "$work/bus.conf" <<BUS
<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:dir=$work/runtime</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
BUS
# The server picks a free display itself. Runs started together with `xvfb-run -a`
# can end up sharing one, and then type into each other's windows.
# -noreset: else it restarts whenever its last client leaves (each xdotool call
# before the app has connected), and the app can fail to start.
mkfifo -- "$work/display"
Xvfb -displayfd 3 -screen 0 1280x800x24 -nolisten tcp -noreset 3> "$work/display" 2> "$work/xvfb.log" &
server=$!
read -r -t 20 display < "$work/display" || { echo "Xvfb did not start:" >&2; cat -- "$work/xvfb.log" >&2; exit 1; }

env -u WAYLAND_DISPLAY -u WAYLAND_SOCKET -u DBUS_SESSION_BUS_ADDRESS -u AT_SPI_BUS_ADDRESS \
  DISPLAY=":$display" XDG_RUNTIME_DIR="$work/runtime" CLIO_SMOKE_WORK="$work" \
  dbus-run-session --config-file="$work/bus.conf" -- python3 -I tests/smoke/app.py "$binary"
