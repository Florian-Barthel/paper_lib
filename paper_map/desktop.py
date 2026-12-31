"""Paper Lib as a desktop app: the pages open in the default browser, and the app is an icon in the menu bar
or tray (see _run_tray); where there is no tray, in a window of its own.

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
SPLASH = """<html><body style="margin:0;height:100vh;display:grid;place-items:center;background:%s;
color:#7b8290;font:15px 'Segoe UI',system-ui,sans-serif">Opening your library…</body></html>"""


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
    back = "#17181b" if _read(DATA / "ui-state.json").get("paper-map-theme") == "dark" else "#f4f5f8"
    window = webview.create_window("Paper Lib", html=SPLASH % back, width=size[0], height=size[1], min_size=(700, 500),
                                   maximized=bool(st.get("maximized")), text_select=True, background_color=back)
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
            window.load_url(s.url + ("/#library" if check else "/"))            # (the start page)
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


# ---------------------------------------------------------------------------- an icon in the menu bar / tray
# The app shows no window of its own: it runs the server with an icon in the menu bar (macOS) or the tray
# (Windows: by the clock; Ubuntu: top right), and the pages open in the default browser. The icon's menu opens
# them again or quits the app; starting the app again opens them too. Without a tray (a Linux desktop without
# one, such as plain GNOME), or with PAPER_LIB_WINDOW=1, the app's own window as before.
# (On macOS the own window is Safari's engine, which draws the Map much more slowly than Chrome.)

def _use_tray() -> bool:
    return not os.environ.get("PAPER_LIB_WINDOW")


def _asset(name: str) -> Path:
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent / "packaging")) / name


def _open_in_browser(url: str) -> None:
    if os.environ.get("PAPER_LIB_NO_BROWSER"):              # (the build's test)
        print("would open", url, flush=True)
        return
    if sys.platform.startswith("linux") and getattr(sys, "frozen", False):
        # the browser must not get the bundle's libraries and Qt paths (they would break it)
        import subprocess
        env = dict(os.environ)
        orig = env.pop("LD_LIBRARY_PATH_ORIG", None)
        if orig is not None:
            env["LD_LIBRARY_PATH"] = orig
        else:
            env.pop("LD_LIBRARY_PATH", None)
        for k in [k for k in env if k.startswith(("QT_", "QTWEBENGINE", "QML", "GTK_", "GIO_", "GDK_"))]:
            env.pop(k)
        try:
            subprocess.Popen(["xdg-open", url], env=env, start_new_session=True,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return
        except OSError:
            traceback.print_exc()
    import webbrowser
    webbrowser.open(url)


def _webkit_settings() -> dict:
    """The page's settings that the app's own window (WKWebView) kept, to be taken over once."""
    import glob
    import shutil
    import sqlite3
    import tempfile
    out: dict = {}
    base = Path.home() / "Library" / "WebKit" / "io.github.florian-barthel.paper-lib" / "WebsiteData"
    for db in glob.glob(str(base / "Default" / "*" / "*" / "LocalStorage" / "localstorage.sqlite3")):
        try:
            origin = Path(db).parent.parent / "origin"
            if origin.exists() and b"127.0.0.1" not in origin.read_bytes():
                continue
            with tempfile.TemporaryDirectory() as tmp:          # (with its -wal: what was written last)
                for f in glob.glob(db + "*"):
                    shutil.copy(f, tmp)
                con = sqlite3.connect(Path(tmp) / "localstorage.sqlite3")
                for k, v in con.execute("SELECT key, value FROM ItemTable"):
                    if isinstance(k, str) and k.startswith("paper-map-") and isinstance(v, bytes):
                        out.setdefault(k, v.decode("utf-16-le", "replace"))
                con.close()
        except (OSError, sqlite3.Error):
            traceback.print_exc()
    return out




class Tray:
    """The server behind the icon. check: the build's test (opens no browser; quits by itself)."""
    def __init__(self, check: bool = False):
        from . import library
        from . import server as srv
        if sys.platform == "darwin" and not srv.UI_STATE.exists():
            srv.merge_ui_state(_webkit_settings(), keep=True)
        self.check = check
        self.s = Server(PORT)
        self.s.app.post("/api/app/show")(lambda: (self.open(), {"ok": True})[1])
        self.s.start()
        library._write(INSTANCE, {"port": self.s.port, "pid": os.getpid()})
        print("Paper Lib at", self.s.url, flush=True)

    def open(self, page: str = "#library") -> None:
        _open_in_browser(self.s.url + "/" + page)

    def ready(self, quit) -> None:
        """The icon is shown: open the pages (or, as the test, ask the server and quit)."""
        if not self.check:
            self.open("")                   # (the start page; asked for again later: the library)
            return

        def test():
            try:
                with urllib.request.urlopen(self.s.url + "/", timeout=20) as r:
                    assert b"Paper Lib" in r.read()
                req = urllib.request.Request(self.s.url + "/api/app/show", method="POST")
                with urllib.request.urlopen(req, timeout=20) as r:
                    assert r.status == 200
                print("tray ok", flush=True)
            except Exception:
                traceback.print_exc()
                _end(1)
            quit()
            time.sleep(15)
            print("the tray did not quit", flush=True)
            _end(1)
        threading.Thread(target=test, daemon=True).start()

    def end(self) -> None:
        """Requests still being answered (notes being saved) are finished first."""
        self.s.stop()
        INSTANCE.unlink(missing_ok=True)


def _run_tray(check: bool = False) -> bool:
    """Run the app as an icon until it is quit. False if there is no tray to show it in (then nothing ran)."""
    if sys.platform == "darwin":
        _run_menubar(check)
    elif sys.platform == "win32":
        _run_pystray(check)
    else:
        return _run_qt_tray(check)
    return True


def _run_menubar(check: bool) -> None:
    """macOS: an icon in the menu bar (AppKit)."""
    import objc
    from AppKit import NSApplication, NSImage, NSMenu, NSMenuItem, NSStatusBar, NSVariableStatusItemLength
    from Foundation import NSObject
    tray = Tray(check)

    class MenuBarIcon(NSObject):
        def openPage_(self, sender):
            tray.open()

        def quit_(self, sender):
            NSApplication.sharedApplication().terminate_(None)

        @objc.typedSelector(b"Z@:@Z")
        def applicationShouldHandleReopen_hasVisibleWindows_(self, app, visible):
            tray.open()                             # the app opened again (Dock, Finder, Spotlight)
            return False

        def applicationWillTerminate_(self, note):
            tray.end()

    app = NSApplication.sharedApplication()
    app.setActivationPolicy_(1)                     # NSApplicationActivationPolicyAccessory: no Dock icon
    me = MenuBarIcon.alloc().init()
    app.setDelegate_(me)
    item = NSStatusBar.systemStatusBar().statusItemWithLength_(NSVariableStatusItemLength)
    img = NSImage.alloc().initWithContentsOfFile_(str(_asset("menubar.png")))
    if img:
        img.setSize_((18, 18))
        img.setTemplate_(True)                      # drawn in the menu bar's own colour (light or dark)
        item.button().setImage_(img)
    else:
        item.button().setTitle_("Paper Lib")
    item.button().setToolTip_("Paper Lib")
    menu = NSMenu.alloc().init()
    for title, action, key in (("Open Paper Lib", "openPage:", "o"), (None, None, None),
                               ("Quit Paper Lib", "quit:", "q")):
        if title is None:
            menu.addItem_(NSMenuItem.separatorItem())
            continue
        mi = NSMenuItem.alloc().initWithTitle_action_keyEquivalent_(title, action, key)
        mi.setTarget_(me)
        menu.addItem_(mi)
    item.setMenu_(menu)
    tray.ready(lambda: me.performSelectorOnMainThread_withObject_waitUntilDone_("quit:", None, False))
    app.run()                                       # (quitting ends the process from in here)


def _run_pystray(check: bool) -> None:
    """Windows: an icon in the tray (pystray). A click on it opens the pages."""
    import pystray
    from PIL import Image
    tray = Tray(check)
    icon = pystray.Icon("Paper Lib", Image.open(_asset("icon.png")), "Paper Lib", menu=pystray.Menu(
        pystray.MenuItem("Open Paper Lib", lambda: tray.open(), default=True),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Quit Paper Lib", lambda icon: icon.stop())))

    def setup(icon):
        icon.visible = True
        tray.ready(icon.stop)
    icon.run(setup=setup)
    tray.end()


def _qt_tray_available() -> bool:
    """Linux: whether the desktop shows tray icons (Ubuntu does; plain GNOME doesn't). Makes Qt's application
    object, which the window takes over if it comes to that."""
    import webview.platforms.qt  # noqa: F401  (Qt's browser first: it must be loaded before the application object)
    from qtpy.QtWidgets import QApplication, QSystemTrayIcon
    QApplication.instance() or QApplication(sys.argv[:1])
    return QSystemTrayIcon.isSystemTrayAvailable()


def _run_qt_tray(check: bool) -> bool:
    """Linux: an icon in the tray (Qt, as for the window: Ubuntu shows it top right). False without a tray."""
    if not _qt_tray_available():
        print("No tray on this desktop: the app's own window.", flush=True)
        return False
    from qtpy.QtCore import QMetaObject, Qt
    from qtpy.QtGui import QIcon
    from qtpy.QtWidgets import QApplication, QMenu, QSystemTrayIcon
    app = QApplication.instance()
    tray = Tray(check)
    app.setQuitOnLastWindowClosed(False)
    icon = QSystemTrayIcon(QIcon(str(_asset("icon.png"))), app)
    icon.setToolTip("Paper Lib")
    menu = QMenu()
    menu.addAction("Open Paper Lib").triggered.connect(tray.open)
    menu.addSeparator()
    menu.addAction("Quit Paper Lib").triggered.connect(app.quit)
    icon.setContextMenu(menu)
    icon.activated.connect(lambda why: why == QSystemTrayIcon.ActivationReason.Trigger and tray.open())
    icon.show()
    tray.ready(lambda: QMetaObject.invokeMethod(app, "quit", Qt.ConnectionType.QueuedConnection))
    app.exec()
    icon.hide()
    tray.end()
    return True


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
    p = _asset("icon.png")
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
    ap.add_argument("--check-tray", action="store_true", help="the same with its icon in the tray, which quits again")
    args = ap.parse_args()
    _log_to_file()
    if args.check:
        try:
            _check()
        except BaseException:
            traceback.print_exc()
            _end(1)
        _end(0)
    if args.check_window or args.check_tray:
        faulthandler.dump_traceback_later(100, exit=True)
    lock = _lock()
    if lock is None:
        _show_running()
        return
    INSTANCE.unlink(missing_ok=True)        # (of a run that was ended the hard way)
    if args.check_window and sys.platform.startswith("linux"):
        print("tray here:", _qt_tray_available(), flush=True)      # (the window after that, as without a tray)
    if args.check_window or not (_use_tray() and _run_tray(check=args.check_tray)):
        if args.check_tray:
            _end(2)                         # (no tray here)
        _run_window(check=args.check_window)
    sys.stdout.flush()
    os._exit(0)                             # lookups still running in the background don't hold it open


if __name__ == "__main__":
    main()
