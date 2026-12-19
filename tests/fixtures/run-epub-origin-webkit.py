"""Serve a built reader page and an EPUB from a clio-epub:// scheme at two hosts in WebKitGTK.

The scheme is registered as wry registers it for Tauri (secure only), on an
ephemeral context. The handler models src-tauri/src/epub_origin.rs: the page
(with the reader CSP header), built assets and the publication, at two book
hosts; 404 for any other path, 403 for any other host. A tauri://localhost page
stands in for the shell's origin. Steps: book A renders and writes storage,
book B must not see it, the shell must not see it, book A still has it.

Usage: run-epub-origin-webkit.py <dist folder> <epub> <csp> <host A> <host B>
"""
import json
import os
import sys
from urllib.parse import urlsplit

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
gi.require_version("Soup", "3.0")
from gi.repository import Gio, GLib, Gtk, Soup, WebKit2

dist, epub, csp, host_a, host_b = sys.argv[1:6]
publication = open(epub, "rb").read()
books = {host_a: "1", host_b: "2"}
result = {"passed": False, "error": "WebKit EPUB origin test timed out"}
steps = []
requests = []
types = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8"}


def finish(request, status, body=b"", content_type="application/octet-stream", headers=()):
    stream = Gio.MemoryInputStream.new_from_bytes(GLib.Bytes.new(body))
    response = WebKit2.URISchemeResponse.new(stream, len(body))
    response.set_status(status, None)
    response.set_content_type(content_type)
    message_headers = Soup.MessageHeaders.new(Soup.MessageHeadersType.RESPONSE)
    for name, value in (("X-Content-Type-Options", "nosniff"), ("Cross-Origin-Resource-Policy", "same-origin"), *headers):
        message_headers.append(name, value)
    response.set_http_headers(message_headers)
    request.finish_with_response(response)


def serve_book(request):
    url = urlsplit(request.get_uri())
    requests.append(f"{url.hostname}{url.path}")
    if url.hostname not in books:
        return finish(request, 403)
    if url.path == "/epub-reader.html":
        with open(os.path.join(dist, "epub-reader.html"), "rb") as page:
            return finish(request, 200, page.read(), types[".html"], (("Content-Security-Policy", csp),))
    if url.path == "/publication":
        return finish(request, 200, publication, "application/epub+zip", (("Cache-Control", "no-store"),))
    name = url.path.removeprefix("/assets/")
    if url.path.startswith("/assets/") and name and "/" not in name and not name.startswith("."):
        path = os.path.join(dist, "assets", name)
        if os.path.isfile(path):
            with open(path, "rb") as asset:
                return finish(request, 200, asset.read(), types.get(os.path.splitext(name)[1], "application/octet-stream"))
    finish(request, 404)


def serve_shell(request):
    finish(request, 200, b"<!doctype html><title>shell</title><p>shell</p>", types[".html"])


context = WebKit2.WebContext.new_ephemeral()
context.get_security_manager().register_uri_scheme_as_secure("clio-epub")
context.register_uri_scheme("clio-epub", serve_book)
context.get_security_manager().register_uri_scheme_as_secure("tauri")
context.register_uri_scheme("tauri", serve_shell)

window = Gtk.OffscreenWindow()
window.set_default_size(1000, 700)
manager = WebKit2.UserContentManager()
manager.register_script_message_handler("test")
view = WebKit2.WebView(web_context=context, user_content_manager=manager)
window.add(view)


def book(host, step):
    other = host_b if host == host_a else host_a
    return f"clio-epub://{host}/epub-reader.html?epubSession={books[host]}&step={step}&other={other}"


def stop(outcome):
    global result
    result = outcome
    Gtk.main_quit()


def receive(_manager, message):
    payload = json.loads(message.get_js_value().to_string())
    steps.append(payload)
    requests.append(f"-- {payload.get('done')}")
    if not payload.get("passed"):
        return stop({"passed": False, "error": payload.get("error"), "steps": steps, "requests": requests})
    if payload["done"] == "a":
        view.load_uri(book(host_b, "b"))
    elif payload["done"] == "b":
        view.load_uri("tauri://localhost/shell.html")
    elif payload["done"] == "c":
        stop({"passed": True, "steps": steps, "requests": requests})


def shell_checked(widget, response, _data=None):
    shell = json.loads(widget.evaluate_javascript_finish(response).to_string())
    steps.append({"done": "shell", **shell})
    if shell.get("probe") is not None:
        return stop({"passed": False, "error": f"the shell origin sees a book's storage: {shell}", "steps": steps, "requests": requests})
    view.load_uri(book(host_a, "c"))


def changed(_view, event):
    if event == WebKit2.LoadEvent.FINISHED and view.get_uri().startswith("tauri://"):
        view.evaluate_javascript(
            "(()=>{let probe=null,storage='ok';try{probe=localStorage.getItem('clio-origin-probe')}catch(e){storage='denied: '+e}"
            "return JSON.stringify({origin:location.origin,probe,storage})})()",
            -1, None, None, None, shell_checked, None)


def failed(_view, _event, uri, error):
    stop({"passed": False, "error": f"{uri}: {error}", "steps": steps, "requests": requests})
    return False


manager.connect("script-message-received::test", receive)
view.connect("load-changed", changed)
view.connect("load-failed", failed)
window.show_all()
view.load_uri(book(host_a, "a"))


def timeout():
    global deadline
    deadline = None
    stop(result | {"steps": steps, "requests": requests})
    return GLib.SOURCE_REMOVE


deadline = GLib.timeout_add_seconds(90, timeout)
Gtk.main()
if deadline is not None:
    GLib.source_remove(deadline)
window.destroy()
print(json.dumps(result), flush=True)
sys.exit(0 if result.get("passed") else 1)
