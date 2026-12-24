# PyInstaller: the desktop app for the system it is run on (see README, "Building the app").
#   uv run --group build pyinstaller packaging/paper-lib.spec --noconfirm
import re
import sys
from pathlib import Path

ROOT = Path(SPECPATH).parent
VERSION = re.search(r'__version__ = "(.+?)"', (ROOT / "paper_map/__init__.py").read_text()).group(1)
WIN, MAC = sys.platform == "win32", sys.platform == "darwin"

a = Analysis(
    [str(ROOT / "packaging/run.py")],
    pathex=[str(ROOT)],
    datas=[(str(ROOT / "paper_map/static"), "paper_map/static"), (str(ROOT / "packaging/icon.png"), "."),
           (str(ROOT / "LICENSE"), ".")],
    hiddenimports=["paper_map.server"] + ([] if WIN or MAC else ["webview.platforms.qt"]),
    # come along with PyMuPDF (its layout models) but are not used
    excludes=["numpy", "onnxruntime", "networkx", "pymupdf4llm", "pymupdf.layout", "tkinter", "flatbuffers"],
)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, exclude_binaries=True, name="Paper Lib" if WIN or MAC else "paper-lib", console=False,
          icon=str(ROOT / "packaging" / ("icon.icns" if MAC else "icon.ico")))
coll = COLLECT(exe, a.binaries, a.datas, name="Paper Lib")
if MAC:
    app = BUNDLE(coll, name="Paper Lib.app", icon=str(ROOT / "packaging/icon.icns"), version=VERSION,
                 bundle_identifier="io.github.florian-barthel.paper-lib",
                 info_plist={"NSHighResolutionCapable": True,
                             # the window shows the app's own server on this computer
                             "NSAppTransportSecurity": {"NSAllowsLocalNetworking": True,
                                                        "NSAllowsArbitraryLoadsInWebContent": True}})
