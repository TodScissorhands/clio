"""Run the shared React palette integration fixture in an offscreen WebKitGTK view."""
import json
import sys
import os
import subprocess

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2

result = {"passed": False, "error": "WebKit runtime test timed out"}
persistent = None
window = Gtk.OffscreenWindow()
window.set_default_size(1000, 700)
manager = WebKit2.UserContentManager()
manager.register_script_message_handler("test")
view = WebKit2.WebView(user_content_manager=manager)
window.add(view)
if len(sys.argv) > 3:
    # A reader's webview has the page colour of the saved theme (epub_session.rs).
    ground = Gdk.RGBA()
    ground.parse(sys.argv[3])
    view.set_background_color(ground)
if "dark-desktop" in sys.argv[4:]:
    # What `prefers-color-scheme` says, to the page and to a book.
    Gtk.Settings.get_default().set_property("gtk-application-prefer-dark-theme", True)


def receive(_manager, message):
    global result, persistent
    payload = json.loads(message.get_js_value().to_string())
    if "nativeDrag" in payload:
        native = Gtk.Window()
        native.set_default_size(*window.get_size())
        window.remove(view)
        native.add(view)
        native.show_all()
        view.grab_focus()
        def drag_ready(widget, response, _data=None):
            point = json.loads(widget.evaluate_javascript_finish(response).to_string())
            xid = str(native.get_window().get_xid())
            x, y, dy = map(lambda value: str(round(value)), point[:3])
            if payload.get("promptClick"):
                dy = y
            subprocess.run(["xdotool", "windowfocus", "--sync", xid, "mousemove", "--window", xid, x, y,
                "mousedown", "1", "sleep", "0.1", "mousemove", "--window", xid, x, dy,
                "sleep", "0.1", "mouseup", "1"], check=True)
            def drag_observed(widget, response, _data=None):
                widget.evaluate_javascript_finish(response)
                native.remove(view)
                window.add(view)
                window.show_all()
                native.destroy()
                view.evaluate_javascript("window.__snapshotDone=true", -1, None, None, None, None, None)
                return GLib.SOURCE_REMOVE
            def finish_drag():
                view.evaluate_javascript("window.__nativeDragResult={before:" + str(point[3]) + ",after:document.querySelector('.command-palette').getBoundingClientRect().top,focus:document.activeElement.className,delta:window.__dragLast-window.__dragStart}", -1, None, None, None, drag_observed, None)
                return GLib.SOURCE_REMOVE
            GLib.timeout_add(150, finish_drag)
        def begin_drag():
            selector = json.dumps(payload.get("promptTarget", ".command-prompt"))
            view.evaluate_javascript("(()=>{const target=document.querySelector(" + selector + ");const h=document.querySelector('.command-prompt');h.addEventListener('pointerdown',e=>window.__dragStart=e.clientY,{once:true});h.addEventListener('pointermove',e=>window.__dragLast=e.clientY);let r=target.getBoundingClientRect();return JSON.stringify([" + ("(r.left+r.width/2)" if payload.get("promptTarget") else "(r.right-3)") + "*devicePixelRatio,(r.top+8)*devicePixelRatio,(r.top+68)*devicePixelRatio,document.querySelector('.command-palette').getBoundingClientRect().top])})()", -1, None, None, None, drag_ready, None)
            return GLib.SOURCE_REMOVE
        GLib.timeout_add(150, begin_drag)
    elif "nativeKey" in payload:
        native = Gtk.Window()
        native.set_default_size(800, 600)
        window.remove(view)
        native.add(view)
        native.show_all()
        view.grab_focus()
        def deliver():
            subprocess.run(["xdotool", "windowfocus", "--sync", str(native.get_window().get_xid()), "key", "--clearmodifiers", payload["nativeKey"]], check=True)
            def acknowledge():
                native.remove(view)
                window.add(view)
                window.show_all()
                native.destroy()
                view.evaluate_javascript("window.__snapshotDone=true", -1, None, None, None, None, None)
                return GLib.SOURCE_REMOVE
            GLib.timeout_add(100, acknowledge)
            return GLib.SOURCE_REMOVE
        GLib.timeout_add(100, deliver)
    elif "nativeHost" in payload:
        # Move the view into one mapped X11 window for the rest of the run. Re-parenting
        # per step resizes the page and lets the reader rebuild its section frames.
        persistent = Gtk.Window()
        persistent.set_default_size(*window.get_size())
        window.remove(view)
        persistent.add(view)
        persistent.show_all()
        view.grab_focus()
        def mapped():
            # Poll for a mapped, allocated X11 window instead of a fixed delay.
            if not (persistent.get_mapped() and persistent.get_window() and view.get_allocated_width() > 1):
                return GLib.SOURCE_CONTINUE
            view.evaluate_javascript("window.__snapshotDone=true", -1, None, None, None, None, None)
            return GLib.SOURCE_REMOVE
        GLib.timeout_add(20, mapped)
    elif "nativeClickKeys" in payload:
        # Real X11 pointer click on a page-chosen point, then real key presses.
        # window.__nativeClicked() returns "pending" until the page has seen the click;
        # the page then polls for each key's outcome, so no fixed delays are needed.
        native = persistent
        xid = lambda: str(native.get_window().get_xid())
        def send_keys():
            if payload["nativeClickKeys"]:
                subprocess.run(["xdotool", "windowfocus", "--sync", xid(), "key", "--clearmodifiers", "--delay", "150",
                    *payload["nativeClickKeys"]], check=True)
            view.evaluate_javascript("window.__snapshotDone=true", -1, None, None, None, None, None)
        def click_seen(widget, response, _data=None):
            if widget.evaluate_javascript_finish(response).to_string() == "pending":
                GLib.timeout_add(20, poll_click)
            else:
                send_keys()
        def poll_click():
            view.evaluate_javascript("String(window.__nativeClicked())", -1, None, None, None, click_seen, None)
            return GLib.SOURCE_REMOVE
        def point_ready(widget, response, _data=None):
            x, y = (str(round(value)) for value in json.loads(widget.evaluate_javascript_finish(response).to_string()))
            subprocess.run(["xdotool", "windowfocus", "--sync", xid(), "mousemove", "--window", xid(), x, y,
                "click", "--repeat", str(payload.get("clicks", 1)), "--delay", "60", "1"], check=True)
            poll_click()
        if payload.get("click", True):
            view.evaluate_javascript("JSON.stringify(window.__nativeClickPoint())", -1, None, None, None, point_ready, None)
        else:
            send_keys()
    elif "pixels" in payload:
        # The colours on the screen at these points of the page (after nativeHost), as window.__pixels.
        # Neither a computed style nor a snapshot shows what the browser's own layers leave behind a frame.
        host = view.get_window()
        picture = Gdk.pixbuf_get_from_window(host, 0, 0, host.get_width(), host.get_height())
        data, stride, step = picture.get_pixels(), picture.get_rowstride(), picture.get_n_channels()
        share = picture.get_width() / view.get_allocated_width()
        colours = []
        for x, y in payload["pixels"]:
            at = round(y * share) * stride + round(x * share) * step
            colours.append("rgb(%d, %d, %d)" % tuple(data[at:at + 3]))
        view.evaluate_javascript("window.__pixels=" + json.dumps(colours), -1, None, None, None, None, None)
    elif "snapshot" in payload:
        directory = "/tmp/clio-index-evidence"
        os.makedirs(directory, exist_ok=True)
        def captured(widget, result, _data=None):
            surface = widget.get_snapshot_finish(result)
            surface.write_to_png(os.path.join(directory, payload["snapshot"]))
            widget.evaluate_javascript("window.__snapshotDone=true", -1, None, None, None, None, None)
        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, captured, None)
    elif "resize" in payload:
        width, height = payload["resize"]
        size = (round(width * payload["scale"]), round(height * payload["scale"]))
        if persistent is not None:
            # The view lives in the mapped native host window: resize that one.
            persistent.set_size_request(*size)
            persistent.resize(*size)
        else:
            window.set_size_request(*size)
            window.set_default_size(*size)
    else:
        result = payload
        Gtk.main_quit()


def failed(_view, _event, _uri, error):
    global result
    result = {"passed": False, "error": str(error)}
    Gtk.main_quit()
    return False


def timeout():
    Gtk.main_quit()
    return GLib.SOURCE_REMOVE


manager.connect("script-message-received::test", receive)
view.connect("load-failed", failed)
window.show_all()
view.load_uri(sys.argv[1])
deadline = GLib.timeout_add_seconds(int(sys.argv[2]) if len(sys.argv) > 2 else 80, timeout)
Gtk.main()
GLib.source_remove(deadline)
window.destroy()
print(json.dumps(result), flush=True)
sys.exit(0 if result.get("passed") else 1)
