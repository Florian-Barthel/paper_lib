"""Paper Lib as a desktop app: the same pages as in the browser, in a window of its own.

The server runs inside this process, on this computer only (127.0.0.1). The app's working data (settings,
lookups, window size) is in the user's app data folder (see resolver.data_dir); papers and notes are in the
library folder. Starting the app a second time brings the open window to the front.
"""
from __future__ import annotations

import argparse
import faulthandler
import json
import os
import socket
import sys
import threading
import time
import traceback
import urllib.request
from pathlib import Path

from . import resolver

HOST = "127.0.0.1"
PORT = 8766            # the same one every time if it is free: the page's own settings belong to its address
DATA = resolver.CACHE_DIR
STATE, INSTANCE, LOCK = DATA / "window.json", DATA / "instance.json", DATA / "instance.lock"
SPLASH = """<html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#f4f5f8;
color:#6b7280;font:15px 'Segoe UI',system-ui,sans-serif">Opening your library…</body></html>"""


def _read(path: Path) -> dict:
    try:
        d = json.loads(path.read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _log_to_file() -> None:
    """A windowed app has no console: what would be printed goes to a file (a new one each start)."""
    if sys.stdout is None or sys.stderr is None:
        f = open(DATA / "log.txt", "w", encoding="utf-8", buffering=1, errors="replace")
        sys.stdout, sys.stderr = sys.stdout or f, sys.stderr or f


# ---------------------------------------------------------------------------- one app at a time

def _lock():
    """The open lock file if this is the only Paper Lib running, else None. Released when it ends."""
    f = open(LOCK, "a+")
    try:
        if sys.platform == "win32":
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return f
    except OSError:
        f.close()
        return None


def _show_running(wait: float = 15) -> bool:
    """Ask the Paper Lib that is running to show its window (it may still be starting)."""
    end = time.monotonic() + wait
    while time.monotonic() < end:
        port = _read(INSTANCE).get("port")
        if port:
            try:
                req = urllib.request.Request(f"http://{HOST}:{port}/api/app/show", method="POST")
                with urllib.request.urlopen(req, timeout=3) as r:
                    return r.status == 200
            except OSError:
                pass
        time.sleep(0.3)
    return False


# ---------------------------------------------------------------------------- the server

def _socket(port: int) -> socket.socket:
    """A listening socket on the given port, or on a free one if that is taken."""
    for p in (port, 0):
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        if sys.platform == "win32":
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind((HOST, p))
            return s
        except OSError:
            s.close()
    raise OSError("No free port.")


class Server:
    def __init__(self, port: int):
        import uvicorn

        from .server import app
        self.app = app
        self.sock = _socket(port)
        self.port = self.sock.getsockname()[1]
        self.url = f"http://{HOST}:{self.port}"
        # log_config: uvicorn's own expects a console
        self.uv = uvicorn.Server(uvicorn.Config(app, log_config=None, loop="asyncio", http="h11", ws="none",
                                                timeout_graceful_shutdown=5))
        self.thread = threading.Thread(target=self.uv.run, kwargs={"sockets": [self.sock]}, daemon=True)

    def start(self) -> None:
        self.thread.start()
        end = time.monotonic() + 30
        while not self.uv.started:
            if not self.thread.is_alive() or time.monotonic() > end:
                raise RuntimeError("The server did not start.")
            time.sleep(0.02)

    def stop(self) -> None:
        """Requests still being answered (the last notes) are finished first."""
        self.uv.should_exit = True
        self.thread.join(8)


# ---------------------------------------------------------------------------- the window

def _run_window(check: bool = False) -> None:
    import webview

    from . import library
    st = _read(STATE)
    size = [max(700, int(st.get("width") or 1440)), max(500, int(st.get("height") or 920))]
    window = webview.create_window("Paper Lib", html=SPLASH, width=size[0], height=size[1], min_size=(700, 500),
                                   maximized=bool(st.get("maximized")), text_select=True, background_color="#f4f5f8")
    state = {"maximized": bool(st.get("maximized")), "size": size, "closing": False}
    server: list[Server] = []
    first_page = threading.Event()

    def folder_dialog(start: Path) -> str | None:
        got = window.create_file_dialog(webview.FileDialog.FOLDER, directory=str(start))
        return got[0] if got else None

    def show() -> None:
        if not state["maximized"]:
            window.restore()
        window.show()
        window.on_top = True           # (to the front, also when another app has the focus)
        window.on_top = False

    def resized(w, h):
        if not state["maximized"]:
            state["size"] = [int(w), int(h)]

    def closing():
        """Save what is being written, then close."""
        if state["closing"]:
            return True
        state["closing"] = True

        def finish():
            try:
                window.evaluate_js("document.activeElement && document.activeElement.blur(); dispatchEvent(new Event('pagehide')); 1")
                time.sleep(0.4)
            except Exception:
                traceback.print_exc()
            window.destroy()
        threading.Thread(target=finish, daemon=True).start()
        return False

    window.events.loaded += first_page.set
    window.events.resized += resized
    window.events.maximized += lambda: state.update(maximized=True)
    window.events.restored += lambda: state.update(maximized=False)
    window.events.closing += closing

    def start():
        try:
            s = Server(PORT)
            s.app.post("/api/app/show")(lambda: (show(), {"ok": True})[1])
            library.folder_dialog = folder_dialog
            s.start()
            server.append(s)
            library._write(INSTANCE, {"port": s.port, "pid": os.getpid()})
            first_page.wait(20)
            _browser_keys(window)
            window.load_url(s.url + "/#library")
            if check:
                _check_window(window, s.url)
        except Exception as e:
            traceback.print_exc()
            if check:
                _end(1)
            window.load_html(f"<body style='font:15px system-ui;padding:40px'><h3>Paper Lib could not start</h3><p>{e}</p>"
                             f"<p>Details are in {DATA / 'log.txt'}</p></body>")

    webview.start(start, private_mode=False, storage_path=str(DATA / "webview"), icon=_icon())
    if server:
        server[0].stop()
    try:
        library._write(STATE, {"width": state["size"][0], "height": state["size"][1], "maximized": state["maximized"]})
        INSTANCE.unlink(missing_ok=True)
    except OSError:
        pass


def _browser_keys(window) -> None:
    """Windows: find (Ctrl+F) and the menu to copy, as in the browser. They count from the next page on."""
    if sys.platform != "win32":
        return
    try:
        from System import Action
        view = window.native.browser.webview

        def on():
            view.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = True
            view.CoreWebView2.Settings.AreDefaultContextMenusEnabled = True
        window.native.Invoke(Action(on))
    except Exception:
        traceback.print_exc()


def _icon() -> str | None:
    p = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent / "packaging")) / "icon.png"
    return str(p) if sys.platform.startswith("linux") and p.exists() else None


# ---------------------------------------------------------------------------- the build's own test

def _check() -> None:
    """Without a window: the bundled app serves its pages and reads a paper (run after every build)."""
    import pymupdf

    import webview  # noqa: F401  (that it is bundled)
    if sys.platform.startswith("linux"):
        import webview.platforms.qt  # noqa: F401  (and Qt's browser, with the libraries it needs)
    s = Server(0)
    s.start()

    def get(path: str, **kw):
        with urllib.request.urlopen(urllib.request.Request(s.url + path, **kw), timeout=20) as r:
            return r.read()
    assert b"Paper Lib" in get("/") and len(get("/static/app.js")) > 1000
    assert "papers" in json.loads(get("/api/library")) and json.loads(get("/api/settings"))["version"]
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 90), "A Paper Made for the Test", fontsize=18)
    pdf, b = doc.tobytes(), "paperlibcheck"
    body = (f'--{b}\r\nContent-Disposition: form-data; name="file"; filename="t.pdf"\r\n'
            f"Content-Type: application/pdf\r\n\r\n").encode() + pdf + f"\r\n--{b}--\r\n".encode()
    job = json.loads(get("/api/jobs", data=body, headers={"Content-Type": f"multipart/form-data; boundary={b}"}))
    for _ in range(100):
        d = json.loads(get(f"/api/jobs/{job['id']}"))
        if d.get("status") != "parsing":
            break
        time.sleep(0.1)
    assert d["status"] != "error", d
    assert get(f"/api/jobs/{job['id']}/page/0")[:2] == b"\xff\xd8"
    s.stop()
    print("check ok")


def _end(code: int) -> None:
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(code)


def _check_window(window, url: str) -> None:
    """With the window open: the library page is drawn from the server's data, also after the window is brought
    to the front. Ends the app. (If it hangs, main() ends it and prints where it was.)"""
    def page() -> str:
        return str(window.evaluate_js(
            "[location.origin, document.readyState, typeof LIB !== 'undefined' && !!LIB.data].join(' ')"))

    def wait_for_page() -> None:
        end = time.monotonic() + 40
        while (now := page()) != f"{url} complete true":
            if time.monotonic() > end:
                raise RuntimeError(f"The library page did not open: {now}")
            time.sleep(0.3)
    print("server at", url, flush=True)
    wait_for_page()
    print("page open", flush=True)
    urllib.request.urlopen(urllib.request.Request(url + "/api/app/show", method="POST"), timeout=10).close()
    time.sleep(2)
    wait_for_page()
    print("window ok")
    _end(0)


def main() -> None:
    ap = argparse.ArgumentParser(description="Paper Lib")
    ap.add_argument("--check", action="store_true", help="test the app without a window (use an empty PAPER_MAP_CACHE)")
    ap.add_argument("--check-window", action="store_true", help="the same with its window, which closes again")
    args = ap.parse_args()
    _log_to_file()
    if args.check:
        try:
            _check()
        except BaseException:
            traceback.print_exc()
            _end(1)
        _end(0)
    if args.check_window:
        faulthandler.dump_traceback_later(100, exit=True)
    lock = _lock()
    if lock is None:
        _show_running()
        return
    INSTANCE.unlink(missing_ok=True)        # (of a run that was ended the hard way)
    _run_window(check=args.check_window)
    sys.stdout.flush()
    os._exit(0)                             # lookups still running in the background don't hold it open


if __name__ == "__main__":
    main()
