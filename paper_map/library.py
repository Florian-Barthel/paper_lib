"""The library: every paper you add, kept in a folder you choose (ideally inside OneDrive, iCloud Drive,
Dropbox, ...), so the app on another computer pointed at the same folder continues where you left off.

The library folder is meant to be read by people too: its folders are the library's folders and every
paper is a PDF named after its title. The app's own data sits in one hidden-ish folder, .paper-map:

    CVPR Reviews/                              a folder of the library
      Some Paper Title.pdf                     a paper
      Some Paper Title - Supplementary.pdf     its supplementary material
      Diffusion/                               a folder inside it (a sub-folder), with papers of its own
    Another Paper Title.pdf                    a paper in no folder ("Unsorted")
    .paper-map/
      papers/<key>/paper.json      title, where its PDF (and supplement) are, source, dates
      papers/<key>/notes.json      your notes on lines of the paper, and on boxes drawn around a figure or formula
      papers/<key>/general.json    your general notes on the paper: one list of bullet points
      papers/<key>/review.json     your review
      papers/<key>/teaser.jpg      Figure 1 of the paper (or a box you chose), for the library list
      papers/<key>/cache.json      lookups and abstracts of its cited papers (imported into the local cache)
      thumbs/<ref key>.jpg         teaser images of cited papers, shared by all papers
      trash/                       papers and supplements removed from the library

key = first 20 hex digits of the PDF's SHA-1. A PDF moved or renamed outside the app is found again by
its content. Moving and renaming folders in the app moves and renames them on disk.

A cited paper can be saved before you have its PDF (behind a paywall): it waits in the library with what is
known about it (paper.json: "nopdf", its folder, the reference it was saved from) and no file on disk. Its
key is made from its reference key. When its PDF comes (attached to it, opened or added in the app, or put
into the library folder by hand), it becomes an ordinary paper, with everything written on it meanwhile.

Which folder is used is a setting of this computer (settings.json, see resolver.data_dir), not part of the library.
Every file is written to a temporary name and then renamed, so a sync client never sees half a file.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import stat
import sys
import threading
import time
import uuid
from pathlib import Path

from . import resolver

SETTINGS = resolver.CACHE_DIR / "settings.json"
DEFAULT_ROOT = resolver.CACHE_DIR / "library"
LEGACY_NOTES = resolver.CACHE_DIR / "notes"
LEGACY_REVIEWS = resolver.CACHE_DIR / "reviews"
DATA = ".paper-map"
SUPP_SUFFIX = " - Supplementary"
_lock = threading.RLock()
_migrated: set[str] = set()


# ---------------------------------------------------------------------------- files

def _read(path: Path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _replace(tmp: Path, path: Path) -> None:
    """Put tmp in place of path. Sync clients (OneDrive, Dropbox, ...) lock a file for a moment while
    they upload it, so a refused rename is tried again for a few seconds."""
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 19:
                try:
                    tmp.unlink()
                except OSError:
                    pass
                raise
            time.sleep(min(1.0, 0.1 * (attempt + 1)))


def _write(path: Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    _replace(tmp, path)


def _write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex[:6]}.tmp")
    tmp.write_bytes(data)
    _replace(tmp, path)


_BAD = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def safe_name(text: str | None, limit: int = 120) -> str:
    """A file or folder name that works on Windows, macOS and Linux (and in cloud folders)."""
    s = re.sub(r"\s*:\s+", " - ", text or "")        # "Title: Subtitle" -> "Title - Subtitle"
    s = _BAD.sub(" ", s)
    s = re.sub(r"\s+", " ", s).strip().strip(".").strip()
    if len(s) > limit:
        cut = s[:limit].rsplit(" ", 1)[0]
        s = (cut if len(cut) > limit * 0.6 else s[:limit]).rstrip(" .,;:-")
    if not s or s.lower() in _RESERVED:
        s = (s + "_") if s else "Untitled"
    return s


def _unique(path: Path, own: Path | None = None) -> Path:
    """path, or "name (2).pdf", "name (3).pdf", ... if that is taken by another file."""
    cand, i = path, 2
    while cand.exists() and not (own is not None and _same(cand, own)):
        cand = path.with_name(f"{path.stem} ({i}){path.suffix}")
        i += 1
    return cand


def _same(a: Path, b: Path) -> bool:
    try:
        return os.path.samefile(a, b)
    except OSError:
        return False


def _rel(p: Path) -> str:
    return p.relative_to(root()).as_posix()


def _sha(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()[:20]


def _file_sha(p: Path) -> str | None:
    """A PDF's key, remembered per path, size and date (so a scan reads each file once)."""
    try:
        st = p.stat()
    except OSError:
        return None
    ck = f"pdfsha:{p}|{st.st_size}|{int(st.st_mtime)}"
    hit = resolver.CACHE.get(ck)
    if hit:
        return hit.get("sha")
    try:
        h = hashlib.sha1()
        with open(p, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
    except OSError:
        return None
    sha = h.hexdigest()[:20]
    resolver.CACHE.put(ck, {"sha": sha})
    return sha


# ---------------------------------------------------------------------------- settings

def settings() -> dict:
    return _read(SETTINGS, {})


def root() -> Path:
    d = settings().get("library_dir")
    r = Path(d) if d else DEFAULT_ROOT
    if str(r) not in _migrated:
        _migrated.add(str(r))
        try:
            migrate(r)
        except Exception:
            import traceback
            traceback.print_exc()
    return r


def _new_root(path: str) -> Path:
    new = Path(path).expanduser()
    if not new.is_absolute():
        raise ValueError("Choose a full folder path.")
    if new.exists() and not new.is_dir():
        raise ValueError("That is a file, not a folder.")
    return new


def _size(p: Path) -> int:
    try:
        return p.stat().st_size
    except OSError:
        return 0


def switch_info(path: str) -> dict:
    """What using this folder as the library would mean: whether it is the current one, how many papers
    are in it already, and how many papers (and bytes) of the current one a copy would add."""
    new, cur = _new_root(path), root()
    a, b = cur.resolve(), new.resolve()
    if a == b:
        return {"same": True, "inside": False, "papers": _existing(cur), "copy": 0, "bytes": 0, "free": None}
    have = {d.name for d in (new / DATA / "papers").iterdir()} if _existing(new) else set()
    src = cur / DATA / "papers"
    add = [d for d in src.iterdir() if d.is_dir() and d.name not in have] if src.is_dir() else []

    def size(d: Path) -> int:
        i = _read(d / "paper.json", {})
        return (sum(_size(cur / i[f]) for f in ("pdf", "supp_file") if i.get(f))
                + sum(_size(f) for f in d.rglob("*") if f.is_file()))
    n = sum(_parallel(size, add))
    if add:
        thumbs, there = cur / DATA / "thumbs", new / DATA / "thumbs"
        known = {t.name for t in os.scandir(there)} if there.is_dir() else set()
        n += sum(t.stat().st_size for t in os.scandir(thumbs) if t.name not in known) if thumbs.is_dir() else 0
    at = new
    while not at.exists() and at != at.parent:
        at = at.parent
    try:
        free = shutil.disk_usage(at).free
    except OSError:
        free = None
    return {"same": False, "inside": a in b.parents, "papers": len(have), "copy": len(add), "bytes": n, "free": free}


def set_root(path: str, copy_existing: bool) -> dict:
    """Use another library folder; with copy_existing, papers of the current one are copied there
    (papers already in the new folder are kept, so two computers' libraries merge)."""
    new = _new_root(path)
    old = root()
    if old.resolve() in new.resolve().parents:
        raise ValueError("That folder is inside the current library. Choose one outside it.")
    if copy_existing:
        i = switch_info(path)
        if i["copy"] and i["free"] is not None and i["bytes"] * 1.02 > i["free"]:
            raise ValueError("There is not enough free space for the copy.")
    new.mkdir(parents=True, exist_ok=True)
    copied = 0
    with _lock:
        if copy_existing and old.exists() and old.resolve() != new.resolve():
            migrate(new)
            copied = _merge_copy(old, new)
        s = settings()
        s["library_dir"] = str(new)
        _write(SETTINGS, s)
        _migrated.discard(str(new))
    root()                       # migrate the new folder if it has the old layout
    return {"library_dir": str(new), "copied": copied}


def _merge_copy(src: Path, dst: Path) -> int:
    """Copy the papers of library src into library dst (papers dst already has are left alone), with what
    belongs to the library as a whole: folders, their places on the Map and colours, stacks, note colours."""
    n = 0
    for d in (src / DATA / "papers").iterdir() if (src / DATA / "papers").exists() else []:
        target = dst / DATA / "papers" / d.name
        if target.exists():
            continue
        meta = _read(d / "paper.json", {})
        for field in ("pdf", "supp_file"):
            rel = meta.get(field)
            if rel and (src / rel).exists():
                to = _unique(dst / rel)
                to.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src / rel, to)
                meta[field] = to.relative_to(dst).as_posix()
                n += 1
        shutil.copytree(d, target, ignore=shutil.ignore_patterns("*.tmp"))
        _write(target / "paper.json", meta)
        n += 1
    st, dt = src / DATA / "thumbs", dst / DATA / "thumbs"
    for t in st.iterdir() if st.exists() else []:
        if not (dt / t.name).exists():
            dt.mkdir(parents=True, exist_ok=True)
            shutil.copy2(t, dt / t.name)
            n += 1
    for at, dirs, _ in os.walk(src):           # empty folders of the library, and those in folders
        dirs[:] = [x for x in dirs if not x.startswith(".")]
        for x in dirs:
            (dst / Path(at).relative_to(src) / x).mkdir(parents=True, exist_ok=True)
    for name in ("colors.json", "stacks.json", "settings.json"):       # what dst says goes first
        a, b = _read(src / DATA / name, {}), _read(dst / DATA / name, {})
        if isinstance(a, dict) and isinstance(b, dict) and {**a, **b} != b:
            _write(dst / DATA / name, {**a, **b})
    for h in (src / DATA / "history").glob("*.json"):                  # visited papers (history.py)
        if not (dst / DATA / "history" / h.name).exists():
            (dst / DATA / "history").mkdir(parents=True, exist_ok=True)
            shutil.copy2(h, dst / DATA / "history" / h.name)
    if (src / DATA / "map-layout.json").exists() and not (dst / DATA / "map-layout.json").exists():
        shutil.copy2(src / DATA / "map-layout.json", dst / DATA / "map-layout.json")
    return n


def _existing(p: Path) -> int:
    """How many papers the library in this folder has; 0 if it isn't one."""
    try:
        return sum(1 for d in (p / DATA / "papers").iterdir() if d.is_dir())
    except OSError:
        return 0


def cloud_suggestions() -> list[dict]:
    """Cloud folders found on this computer: libraries that are in them already (with their number of
    papers), else a "Paper Lib" folder inside as the suggestion."""
    home = Path.home()
    found: list[tuple[str, Path]] = []
    for var, label in (("OneDriveConsumer", "OneDrive"), ("OneDriveCommercial", None), ("OneDrive", "OneDrive")):
        v = os.environ.get(var)
        if v:
            found.append((label or Path(v).name, Path(v)))
    found += [
        ("iCloud Drive", home / "iCloudDrive"),
        ("iCloud Drive", home / "Library" / "Mobile Documents" / "com~apple~CloudDocs"),
        ("Dropbox", home / "Dropbox"),
        ("Google Drive", home / "Google Drive"),
        ("Google Drive", Path("G:/My Drive") if sys.platform == "win32" else home / "Google Drive" / "My Drive"),
    ]
    out, seen = [], set()
    for label, p in found:
        try:
            if p.is_dir() and str(p).lower() not in seen:
                seen.add(str(p).lower())
                have = [(d, _existing(d)) for d in sorted(p.iterdir()) if (d / DATA).is_dir()]
                out += [{"name": label, "path": str(d), "papers": n} for d, n in have if n]
                if not any(n for _, n in have):
                    out.append({"name": label, "path": str(p / "Paper Lib"), "papers": 0})
        except OSError:
            pass
    return out


_TK_DIALOG = """
import sys, tkinter
from tkinter import filedialog
tk = tkinter.Tk()
tk.withdraw()
tk.attributes("-topmost", True)
p = filedialog.askdirectory(parent=tk, title="Choose the Paper Lib library folder",
                            initialdir=sys.argv[1], mustexist=False)
tk.destroy()
print(p or "", end="")
"""

_MAC_DIALOG = """
on run argv
  try
    set f to choose folder with prompt "Choose the Paper Lib library folder" default location (POSIX file (item 1 of argv))
    return POSIX path of f
  on error number -128
    return ""
  end try
end run
"""


folder_dialog = None         # the desktop app's own dialog: (start folder) -> path or None


def browse_folder(initial: str | None = None) -> str | None:
    """A native folder dialog on this computer (the app runs locally).
    It runs in its own process: the server answers requests on worker threads, and on macOS a Tk
    window made off the main thread deadlocks while holding the GIL, which froze the whole server."""
    import subprocess
    start = Path(initial).expanduser() if initial else Path.home()
    while not start.is_dir() and start != start.parent:      # the dialog needs a folder that exists
        start = start.parent
    if not start.is_dir():
        start = Path.home()
    if folder_dialog:
        path = folder_dialog(start)
        return str(Path(path)) if path else None
    if sys.platform == "darwin":
        cmd = ["osascript", "-e", _MAC_DIALOG, str(start)]
    else:
        cmd = [sys.executable, "-c", _TK_DIALOG, str(start)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(r.stderr.strip() or f"the dialog exited with code {r.returncode}")
    path = r.stdout.strip()
    return str(Path(path)) if path else None


# ---------------------------------------------------------------------------- the old layout

def migrate(r: Path) -> int:
    """Turn a library in the first layout (papers/<key>/paper.pdf, library.json) into this one."""
    old = r / "papers"
    if not old.is_dir() or not any((d / "paper.pdf").exists() for d in old.iterdir() if d.is_dir()):
        return 0
    with _lock:
        names = {f.get("id"): f.get("name") for f in _read(r / "library.json", {}).get("folders", [])}
        data = r / DATA / "papers"
        n = 0
        for d in list(old.iterdir()):
            if not (d / "paper.pdf").exists():
                continue
            meta = _read(d / "paper.json", {})
            folder = names.get(meta.pop("folder", None) or "")
            where = r / safe_name(folder) if folder else r
            where.mkdir(parents=True, exist_ok=True)
            title = safe_name(meta.get("title") or Path(meta.get("file") or d.name).stem)
            pdf = _unique(where / f"{title}.pdf")
            shutil.move(str(d / "paper.pdf"), str(pdf))
            meta["pdf"] = pdf.relative_to(r).as_posix()
            if (d / "supp.pdf").exists():
                supp = _unique(where / f"{title}{SUPP_SUFFIX}.pdf")
                shutil.move(str(d / "supp.pdf"), str(supp))
                meta["supp_file"] = supp.relative_to(r).as_posix()
                meta["supp_sha"] = _file_sha(supp)
            meta["named"] = title
            target = data / d.name
            target.mkdir(parents=True, exist_ok=True)
            for f in d.iterdir():
                if f.name != "paper.json":
                    shutil.move(str(f), str(target / f.name))
            _write(target / "paper.json", meta)
            shutil.rmtree(d, ignore_errors=True)
            n += 1
        for f in names.values():                       # empty folders stay folders
            if f:
                (r / safe_name(f)).mkdir(exist_ok=True)
        for a, b in (("thumbs", "thumbs"), (".trash", "trash")):
            if (r / a).is_dir():
                (r / DATA / b).mkdir(parents=True, exist_ok=True)
                for f in (r / a).iterdir():
                    if not (r / DATA / b / f.name).exists():
                        shutil.move(str(f), str(r / DATA / b / f.name))
                shutil.rmtree(r / a, ignore_errors=True)
        if (r / "library.json").exists():
            shutil.move(str(r / "library.json"), str(r / DATA / "library-v1.json"))
        try:
            old.rmdir()
        except OSError:
            pass
        return n


# ---------------------------------------------------------------------------- papers

def paper_dir(key: str) -> Path:
    """The app's data about a paper (notes, review, teaser, ...)."""
    return root() / DATA / "papers" / key


def info(key: str) -> dict:
    return _read(paper_dir(key) / "paper.json", {})


def _save_info(key: str, d: dict) -> None:
    _write(paper_dir(key) / "paper.json", d)
    _invalidate_index()


def _add_info(key: str, **fields) -> dict:
    """Keep something read from the PDF in its paper.json (if the folder can be written)."""
    with _lock:
        i = info(key)
        i.update(fields)
        if i.get("added") or i.get("pdf"):
            try:
                _save_info(key, i)
            except OSError:
                pass
        return i


def links(key: str, data: bytes | None = None) -> list[dict]:
    """The web links in a saved paper (links.py), read from its PDF once and then kept in paper.json."""
    from . import links as finder
    had = info(key).get("links") or {}
    if had.get("v") == finder.LINKS_V:
        return had.get("items") or []
    data = data or pdf(key)
    if not data:
        return []
    items = finder.find(data)
    _add_info(key, links={"v": finder.LINKS_V, "items": items})
    return items


def _no_abstract_yet(i: dict) -> bool:
    """Whether a paper's abstract is still to be read: never tried, or not found by an earlier version."""
    from . import abstracts
    return "abstract" not in i or (not i["abstract"] and i.get("abstract_v") != abstracts.PDF_V)


def details(key: str) -> dict:
    """For the library's preview: the paper's abstract (read from its PDF once, then kept in paper.json)."""
    i = info(key)
    if _no_abstract_yet(i):
        from . import abstracts
        data = pdf(key)
        text = None
        try:
            text = abstracts.from_pdf(data) if data else None
        except Exception:
            text = None
        if data:                       # also when none was found, so the PDF isn't read again each time
            i = _add_info(key, abstract=text, abstract_v=abstracts.PDF_V)
    return {"abstract": i.get("abstract"), "arxiv": i.get("arxiv"), "venue_full": i.get("venue_full"),
            "source": i.get("source")}


# ---------------------------------------------------------------------------- search
# The library's search (the list view): every word typed must be in the paper's title, its authors, its
# conference or its abstract. Abstracts are read from the PDFs once (as the preview does); papers that
# have none yet are read in the background after a first search, which says how many are still to go.

_abstract_filler: threading.Thread | None = None


def _fold(s) -> str:
    """Lower case and without accents, so that "Muller" finds "Müller"."""
    import unicodedata
    return "".join(c for c in unicodedata.normalize("NFKD", str(s or "").lower()) if not unicodedata.combining(c))


def _read_abstracts(keys: list[str]) -> None:
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(lambda k: _safely(details, k), keys))


def _safely(fn, *a):
    try:
        return fn(*a)
    except Exception:
        return None


def search(q: str) -> dict:
    """The papers matching q: {"keys": [...], "snippets": {key: abstract excerpt}, "pending": how many
    abstracts are still being read}. A match only in the abstract comes with an excerpt of it."""
    terms = [t for t in _fold(q).split() if t]
    if not terms:
        return {"keys": [], "snippets": {}, "pending": 0}
    r = root()
    base = r / DATA / "papers"
    dirs, infos = _paper_infos(base) if base.exists() else ([], [])
    keys, snippets, todo = [], {}, []
    for d, i in zip(dirs, infos):
        if not i or not i.get("pdf") or not (r / i["pdf"]).exists():
            continue
        if _no_abstract_yet(i):
            todo.append(d.name)
        head = _fold(" ".join([str(i.get("title") or ""), " ".join(i.get("authors") or []), str(i.get("venue") or ""),
                               str(i.get("year") or ""), str(i.get("file") or "")]))
        ab = i.get("abstract") or ""
        full = _fold(ab)
        both = head + "\n" + full
        if not all(t in both for t in terms):
            continue
        keys.append(d.name)
        if not all(t in head for t in terms) and ab:
            # the excerpt: around the first of the words found in the abstract (its characters are those
            # of the folded text, which has the same length as the original unless a letter expanded)
            at = min((full.find(t) for t in terms if t in full), default=0)
            a, b = max(0, at - 60), min(len(ab), at + 120)
            snippets[d.name] = ("…" if a else "") + ab[a:b].strip() + ("…" if b < len(ab) else "")
    global _abstract_filler
    if todo and not (_abstract_filler and _abstract_filler.is_alive()):
        _abstract_filler = threading.Thread(target=_read_abstracts, args=(todo,), daemon=True)
        _abstract_filler.start()
    return {"keys": keys, "snippets": snippets, "pending": len(todo)}


def pdf_path(key: str) -> Path | None:
    """Where the paper's PDF is (found again by content if it was moved or renamed outside the app)."""
    rel = info(key).get("pdf")
    if rel and (root() / rel).exists():
        return root() / rel
    _relocate()
    rel = info(key).get("pdf")
    return root() / rel if rel and (root() / rel).exists() else None


def supp_path(key: str) -> Path | None:
    i = info(key)
    rel = i.get("supp_file")
    if rel and (root() / rel).exists():
        return root() / rel
    if rel or i.get("supp"):
        _relocate()
        rel = info(key).get("supp_file")
        return root() / rel if rel and (root() / rel).exists() else None
    return None


_last_scan = 0.0


def _relocate(force: bool = False) -> None:
    """Find PDFs that are no longer where the library expects them (moved or renamed in Explorer,
    Finder, ...) by their content. At most every few seconds."""
    global _last_scan
    if not force and time.time() - _last_scan < 5:
        return
    _last_scan = time.time()
    r = root()
    base = r / DATA / "papers"
    if not base.exists():
        return
    want: dict[str, tuple[str, str]] = {}          # sha -> (key, field) of files that went missing
    known: set[str] = set()
    for d in base.iterdir():
        m = _read(d / "paper.json", {})
        if m.get("nopdf"):
            continue
        for field, sha in (("pdf", d.name), ("supp_file", m.get("supp_sha"))):
            rel = m.get(field)
            if rel and (r / rel).exists():
                known.add(rel)
            elif sha and (rel or field == "pdf"):
                want[sha] = (d.name, field)
    if not want:
        return
    for p in r.rglob("*.pdf"):
        rel = p.relative_to(r).as_posix()
        if rel.startswith(DATA + "/") or rel in known:
            continue
        sha = _file_sha(p)
        if sha in want:
            key, field = want.pop(sha)
            with _lock:
                m = info(key)
                m[field] = rel
                _save_info(key, m)
            if not want:
                break


def find_ref(ref_key: str) -> str | None:
    """The saved paper that is this cited paper (by its reference key), if any."""
    base = root() / DATA / "papers"
    for d in base.iterdir() if base.exists() else []:
        if _read(d / "paper.json", {}).get("ref_key") == ref_key and pdf_path(d.name) is not None:
            return d.name
    return None


def has(key: str) -> bool:
    return (paper_dir(key) / "paper.json").exists() and pdf_path(key) is not None


def waits(key: str) -> bool:
    """A paper saved without its PDF (see the top of this file)."""
    return bool(info(key).get("nopdf"))


def exists(key: str) -> bool:
    """In the library: with its PDF, or waiting for it."""
    return has(key) or waits(key)


class _Index:
    """Finds the saved paper that a reference is: by its reference key, arXiv ID, title, or a title
    that differs only slightly (most words shared and nearly the same text)."""

    def __init__(self, papers: list[dict]):
        self.by_arxiv, self.by_ref, self.by_title, self.words = {}, {}, {}, []
        self.inv: dict[str, list[int]] = {}        # word -> the entries of self.words that have it
        for p in papers:
            self.add(p["key"], p["title"], p.get("arxiv"), p.get("ref_key"))

    def add(self, key: str, title: str | None, arxiv: str | None = None, ref_key: str | None = None) -> None:
        if arxiv:
            self.by_arxiv[_bare(arxiv)] = key
        if ref_key:
            self.by_ref[ref_key] = key
        nt = resolver.norm_title(title)
        if nt:
            self.by_title[nt] = key
            words = _words(title)
            for w in words:
                self.inv.setdefault(w, []).append(len(self.words))
            self.words.append((key, title, words))

    def find(self, ref_key: str | None, arxiv: str | None, titles) -> str | None:
        if arxiv and _bare(arxiv) in self.by_arxiv:
            return self.by_arxiv[_bare(arxiv)]
        if ref_key and ref_key in self.by_ref:
            return self.by_ref[ref_key]
        titles = [t for t in titles if t]
        for t in titles:
            nt = resolver.norm_title(t)
            if nt in self.by_title:
                return self.by_title[nt]
        for t in titles:
            w = _words(t)
            if len(w) < 3:
                continue
            # only titles that share enough words can be one (most words shared: at least 60 % of this one's)
            shared: dict[int, int] = {}
            for x in w:
                for n in self.inv.get(x, ()):
                    shared[n] = shared.get(n, 0) + 1
            for n, c in sorted(shared.items()):            # (in the order of the papers, as before)
                if c < 0.6 * len(w):
                    continue
                k, title, lw = self.words[n]
                if c / max(1, len(w | lw)) >= 0.6 and resolver.title_sim(t, title) >= 0.9:
                    return k
        return None


def _bare(arxiv: str) -> str:
    return re.sub(r"v\d+$", "", arxiv.strip())


def cited_by(key: str | None, arxiv: str | None, titles) -> list[dict]:
    """The saved papers whose reference lists contain this paper, with how often each cites it."""
    titles = [t for t in titles if t]
    me = _Index([])
    if arxiv:
        me.by_arxiv[_bare(arxiv)] = "me"
    for t in titles:
        nt = resolver.norm_title(t)
        if nt:
            me.by_title[nt] = "me"
            me.words.append(("me", t, _words(t)))
    if key:
        rk = info(key).get("ref_key")
        if rk:
            me.by_ref[rk] = "me"
    out = []
    for p in listing()["papers"]:
        if p["key"] == key:
            continue
        c = _read(paper_dir(p["key"]) / "cites.json", None)
        if not c:
            continue
        refs = c.get("refs", [])
        metas = resolver.CACHE.get_many("meta:" + r["key"] for r in refs)
        for r in refs:
            meta = metas.get("meta:" + r["key"]) or {}
            if me.find(r["key"], r.get("arxiv") or meta.get("arxiv"), (meta.get("title"), r.get("title"))):
                out.append({"key": p["key"], "title": p["title"], "venue": p.get("venue"), "year": p.get("year"),
                            "authors": p.get("authors") or [], "teaser": p.get("teaser"), "teaser_own": p.get("teaser_own"),
                            "added": p.get("added"), "n": r.get("n") or 0})
                break
    return out


_index_memo: tuple[float, _Index] | None = None
INDEX_TTL = 60


def _invalidate_index() -> None:
    global _index_memo
    _index_memo = None


def match(ref_key: str | None = None, arxiv: str | None = None, titles=()) -> str | None:
    """The saved paper that a cited paper is, if any (see _Index)."""
    global _index_memo
    if not _index_memo or time.time() - _index_memo[0] > INDEX_TTL:
        _index_memo = (time.time(), _Index(listing()["papers"]))
    k = _index_memo[1].find(ref_key, arxiv, titles)
    return k if k and exists(k) else None


def update(key: str, **fields) -> None:
    """Change what the library knows about a paper; a new title renames its PDF (and supplement)."""
    with _lock:
        d = info(key)
        title = fields.get("title")
        d.update({k: v for k, v in fields.items() if v is not None})
        _save_info(key, d)
        if title and safe_name(title) != d.get("named"):
            _rename_files(key, safe_name(title))


def set_reading(key: str, on: bool) -> None:
    """Put a paper on the reading list (with the time it was put there) or take it off."""
    with _lock:
        d = info(key)
        if on:
            d.setdefault("reading", time.time())
        else:
            d.pop("reading", None)
        _save_info(key, d)


def _rename_files(key: str, base: str) -> None:
    """Name the paper's PDF (and supplement) after its title, in the folder they are in (lock held)."""
    d = info(key)
    p = pdf_path(key)
    if p is None:
        return
    try:
        to = _unique(p.with_name(f"{base}.pdf"), own=p)
        if to != p:
            os.replace(p, to)
        d["pdf"] = _rel(to)
        s = supp_path(key)
        if s is not None:
            st = _unique(to.with_name(f"{base}{SUPP_SUFFIX}.pdf"), own=s)
            if st != s:
                os.replace(s, st)
            d["supp_file"] = _rel(st)
        d["named"] = base
    except OSError:
        pass                     # e.g. the file is open elsewhere; keep its name
    _save_info(key, d)


def add(key: str, pdf: bytes, name: str, source: str | None = None, ref_key: str | None = None,
        touch: bool = True, folder: str = "", teaser: bool = True) -> bool:
    """Put a paper into the library (once): its PDF goes into the library folder (or the given folder of
    it), named after the file name until its title is known. teaser: find its teaser, in the background.
    Returns True if it was new."""
    with _lock:
        cur = info(key)
        new = pdf_path(key) is None
        now = time.time()
        if new:
            stem = Path(name).stem if name.lower().endswith(".pdf") else name
            base = safe_name(cur.get("title") or stem)
            where = _folder_dir(folder)
            where.mkdir(parents=True, exist_ok=True)
            p = _unique(where / f"{base}.pdf")
            _write_bytes(p, pdf)
            cur.update(pdf=_rel(p), named=base)
            d = paper_dir(key)
            # notes and review written before the library existed
            for legacy, fname in ((LEGACY_NOTES, "notes.json"), (LEGACY_REVIEWS, "review.json")):
                f = legacy / f"{key}.json"
                if f.exists() and not (d / fname).exists():
                    d.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(f, d / fname)
        cur.update({"key": key, "title": cur.get("title") or name, "file": cur.get("file") or name,
                    "source": cur.get("source") or source, "added": cur.get("added") or now,
                    "opened": now if touch else cur.get("opened") or now})
        if ref_key and not cur.get("ref_key"):
            cur["ref_key"] = ref_key           # a cited paper: its reference key, to recognise it in other papers
        _save_info(key, cur)
    if teaser and (new or not (paper_dir(key) / "teaser.jpg").exists()):
        threading.Thread(target=_make_teaser, args=(key, pdf), daemon=True).start()
    return new


def set_teaser(key: str, jpeg: bytes) -> None:
    """A teaser you chose (a box drawn in the paper), kept instead of the one found by itself."""
    with _lock:
        _write_bytes(paper_dir(key) / "teaser.jpg", jpeg)
        update(key, teaser_own=round(time.time()))


def reset_teaser(key: str) -> None:
    """Back to the teaser found by itself (Figure 1)."""
    from .teaser import extract_teaser
    data = pdf(key)
    if not data:
        raise ValueError("The PDF is missing from the library folder.")
    res = extract_teaser(data)
    with _lock:
        f = paper_dir(key) / "teaser.jpg"
        if res:
            _write_bytes(f, res[0])
        else:
            f.unlink(missing_ok=True)
        d = info(key)
        d.pop("teaser_own", None)
        _save_info(key, d)


def _make_teaser(key: str, pdf: bytes) -> None:
    from .teaser import extract_teaser
    try:
        res = extract_teaser(pdf)
        if res and not info(key).get("teaser_own"):          # not over one you chose meanwhile
            _write_bytes(paper_dir(key) / "teaser.jpg", res[0])
    except Exception:
        pass


def _read_file(p: Path | None) -> bytes | None:
    """A file's bytes; a sync client (OneDrive) may hold a file it is uploading for a few seconds."""
    if p is None:
        return None
    for attempt in range(15):
        try:
            return p.read_bytes()
        except PermissionError:
            if attempt == 14:
                raise
            time.sleep(min(1.0, 0.2 * (attempt + 1)))


def pdf(key: str) -> bytes | None:
    return _read_file(pdf_path(key))


def supp_pdf(key: str) -> bytes | None:
    p = supp_path(key)
    try:
        return _read_file(p)
    except OSError:
        return None


def set_supp(key: str, data: bytes, name: str, pages: int) -> None:
    """Supplementary material, next to the paper's PDF as "<title> - Supplementary.pdf"."""
    with _lock:
        old = supp_path(key)
        if old is not None:
            _to_trash(old, f"{key}-supp")
        p = pdf_path(key)
        base = info(key).get("named") or (p.stem if p else key)
        to = _unique((p.parent if p else root()) / f"{base}{SUPP_SUFFIX}.pdf")
        _write_bytes(to, data)
        d = info(key)
        d.update(supp_file=_rel(to), supp_sha=_sha(data),
                 supp={"name": name, "pages": pages, "added": time.time()}, modified=time.time())
        _save_info(key, d)


def remove_supp(key: str) -> None:
    with _lock:
        p = supp_path(key)
        if p is not None:
            _to_trash(p, f"{key}-supp")
        d = info(key)
        for k in ("supp", "supp_file", "supp_sha"):
            d.pop(k, None)
        _save_info(key, d)


def _to_trash(path: Path, name: str) -> None:
    trash = root() / DATA / "trash" / f"{name}-{int(time.time())}{path.suffix}"
    trash.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(path), str(trash))


def remove(key: str) -> None:
    """Out of the library, into .paper-map/trash (nothing is deleted)."""
    _invalidate_index()
    with _lock:
        trash = root() / DATA / "trash" / f"{key}-{int(time.time())}"
        trash.mkdir(parents=True, exist_ok=True)
        for p in (pdf_path(key), supp_path(key)):
            if p is not None:
                shutil.move(str(p), str(trash / p.name))
        d = paper_dir(key)
        if d.exists():
            shutil.move(str(d), str(trash / "data"))


def restore(key: str) -> bool:
    """A removed paper back out of the trash, with its notes, into the folder it was in. False: it isn't there."""
    with _lock:
        base, own = root() / DATA / "trash", paper_dir(key)
        old = sorted(base.glob(f"{key}-*/data/paper.json"), key=lambda p: p.stat().st_mtime) if base.is_dir() else []
        if own.exists() or not old:
            return False
        trash, d = old[-1].parents[1], _read(old[-1], {})
        files = {f: trash / Path(d[f]).name for f in ("pdf", "supp_file") if d.get(f)}
        if not d.get("nopdf") and not ("pdf" in files and files["pdf"].is_file()):
            return False
        own.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(trash / "data"), str(own))
        for f, p in files.items():
            if p.is_file():
                to = root() / d[f]
                to.parent.mkdir(parents=True, exist_ok=True)
                to = _unique(to)
                shutil.move(str(p), str(to))
                d[f] = _rel(to)
        _save_info(key, d)
        _invalidate_index()
        _rmdir(trash)
        return True


# ---------------------------------------------------------------------------- notes and review

def notes(key: str) -> list:
    data = _read(paper_dir(key) / "notes.json", None)
    if data is None:
        data = _read(LEGACY_NOTES / f"{key}.json", [])
    return data if isinstance(data, list) else []


HISTORY_KEEP = 50          # earlier versions kept per paper and kind
HISTORY_EVERY = 600.0      # seconds between routine copies


def _history(key: str, kind: str, old, risky: bool) -> None:
    """Keep the version about to be replaced in .paper-map/papers/<key>/history/: always when
    something is being removed (risky), else at most every HISTORY_EVERY seconds."""
    if not old:
        return
    hist = paper_dir(key) / "history"
    olds = sorted(hist.glob(f"{kind}-*.json")) if hist.exists() else []
    if not risky and olds and time.time() - olds[-1].stat().st_mtime < HISTORY_EVERY:
        return
    if olds and _read(olds[-1], None) == old:
        return
    _write(hist / f"{kind}-{time.strftime('%Y%m%d-%H%M%S')}.json", old)
    for f in olds[:max(0, len(olds) + 1 - HISTORY_KEEP)]:
        try:
            f.unlink()
        except OSError:
            pass


def save_notes(key: str, data: list) -> None:
    old = _read(paper_dir(key) / "notes.json", [])
    gone = {n.get("id") for n in old if isinstance(n, dict)} - {n.get("id") for n in data if isinstance(n, dict)}
    _history(key, "notes", old, bool(gone))
    _write(paper_dir(key) / "notes.json", data)
    update(key, modified=time.time())


def general(key: str) -> list[str]:
    """The general notes on the paper as a whole: one list of bullet points (general.json)."""
    data = _read(paper_dir(key) / "general.json", {})
    if isinstance(data, list):               # an earlier shape: notes with a title and bullets
        data = {"bullets": [b for n in data if isinstance(n, dict) for b in [n.get("title"), *(n.get("bullets") or [])] if b]}
    bullets = data.get("bullets") if isinstance(data, dict) else None
    return [str(b) for b in bullets] if isinstance(bullets, list) else []


def save_general(key: str, bullets: list[str]) -> None:
    old = general(key)
    _history(key, "general", old, len(bullets) < len(old))
    _write(paper_dir(key) / "general.json", {"bullets": bullets})
    update(key, modified=time.time())


def all_notes() -> list[dict]:
    """The notes of every paper that has some, the papers last worked on first: {key, title, venue, year,
    folder, modified, pages, added, teaser, teaser_own, general: [bullet, ...], notes: [...] in the order
    of the pages}."""
    r = root()
    base = r / DATA / "papers"
    dirs = list(base.iterdir()) if base.exists() else []

    def one(d: Path) -> dict | None:
        if not (d / "notes.json").exists() and not (d / "general.json").exists():
            return None
        found = [n for n in notes(d.name) if isinstance(n, dict) and (n.get("text") or "").strip() and n.get("rects")]
        bullets = [b for b in general(d.name) if b.strip()]
        i = info(d.name) if found or bullets else {}
        rel = i.get("pdf")
        if not rel or not (r / rel).exists():
            return None
        # by page, then the left column before the right one (all of the note is in the page's right half)
        def place(n):
            page = n["rects"][0][0]
            return page, min(q[1] for q in n["rects"] if q[0] == page) > 300, n["rects"][0][2], n["rects"][0][1]
        found.sort(key=place)
        return {"key": d.name, "title": i.get("title") or d.name, "venue": i.get("venue"), "year": i.get("year"),
                "folder": rel.rsplit("/", 1)[0] if "/" in rel else "", "modified": i.get("modified"),
                "pages": i.get("pages"), "added": i.get("added"), "teaser": (d / "teaser.jpg").exists(),
                "teaser_own": i.get("teaser_own"), "general": bullets, "notes": found}

    out = [p for p in _parallel(one, dirs) if p]
    return sorted(out, key=lambda p: -(p["modified"] or 0))


def review(key: str) -> dict:
    data = _read(paper_dir(key) / "review.json", None)
    if data is None:
        data = _read(LEGACY_REVIEWS / f"{key}.json", {})
    return data if isinstance(data, dict) else {}


def save_review(key: str, data: dict) -> None:
    old = _read(paper_dir(key) / "review.json", {})
    of, nf = old.get("fields") or {}, data.get("fields") or {}
    shrunk = any(len(str(nf.get(k) or "")) < len(str(v or "")) - 40 or (v and not nf.get(k)) for k, v in of.items())
    _history(key, "review", old if any(str(v).strip() for v in of.values()) else None, shrunk)
    _write(paper_dir(key) / "review.json", data)
    update(key, modified=time.time())


# ---------------------------------------------------------------------------- library-wide settings
# Note colours and their category names, whether the cards show the conference tags and the Map's look
# (Appearance) belong to the library (so they come along to another computer), kept in .paper-map/settings.json.

def prefs() -> dict:
    return _read(root() / DATA / "settings.json", {})


def save_prefs(changes: dict) -> dict:
    with _lock:
        d = prefs()
        d.update({k: v for k, v in changes.items() if k in ("note_categories", "note_colors")})
        if "show_venues" in changes:
            d["show_venues"] = bool(changes["show_venues"])
        if isinstance(changes.get("appearance"), dict):     # the Map's look (Appearance): numbers, switches, choices
            d["appearance"] = {str(k)[:40]: v for k, v in list(changes["appearance"].items())[:60]
                               if isinstance(v, (bool, int, float)) or (isinstance(v, str) and len(v) <= 40)}
        plan = changes.get("map_plan")                      # (the sizes the Map's folders are laid out for: see libtree.js)
        if isinstance(plan, dict) and isinstance(plan.get("folders"), dict):
            d["map_plan"] = {"stamp": int(plan.get("stamp") or 0), "folders": {
                str(k)[:500]: [int(n) for n in v] for k, v in plan["folders"].items()
                if isinstance(v, list) and len(v) == 2 and all(isinstance(n, int) and 0 <= n < 1_000_000 for n in v)}}
        _write(root() / DATA / "settings.json", d)
        return d


def _rename_in_plan(old: str, new: str | None) -> None:
    """A folder is at new now, or (None) a new one is made there: the size the Map keeps for it goes along, or is forgotten."""
    with _lock:
        d = prefs()
        sizes = (d.get("map_plan") or {}).get("folders") or {}
        inside = [k for k in sizes if k == old or k.startswith(old + "/")]
        if not inside:
            return
        for k in inside:
            v = sizes.pop(k)
            if new is not None:
                sizes[new + k[len(old):]] = v
        _write(root() / DATA / "settings.json", d)


# ---------------------------------------------------------------------------- folders
# A folder of the library is a folder of the library folder; its id is its path there ("" = none).

def _folder_dir(fid: str) -> Path:
    r = root()
    p = (r / fid).resolve() if fid else r
    if fid and (p == r.resolve() or r.resolve() not in p.parents or fid.split("/")[0].startswith(".")):
        raise ValueError("Unknown folder.")
    return p


def folders(papers: list[dict] | None = None) -> list[dict]:
    """Every folder of the library, sub-folders included (a folder inside another one): id = its path,
    name = its own name, parent = the id of the folder it is in ("" = the library folder itself)."""
    r = root()
    ids: set[str] = set()
    if r.exists():
        for dirpath, dirs, _files in os.walk(r):
            dirs[:] = [d for d in dirs if not d.startswith(".")]
            for d in dirs:
                ids.add(_rel(Path(dirpath) / d))
    for p in papers or []:
        if p.get("folder"):
            ids.add(p["folder"])
    for i in list(ids):                       # a folder holding only a sub-folder is a folder too
        while "/" in i:
            i = i.rsplit("/", 1)[0]
            ids.add(i)
    return [{"id": i, "name": i.rsplit("/", 1)[-1], "parent": i.rsplit("/", 1)[0] if "/" in i else ""}
            for i in sorted(ids, key=str.lower)]


def create_folder(name: str, parent: str = "") -> str:
    """A new folder, in the library folder or (parent) inside another folder. Returns its id."""
    with _lock:
        base = safe_name(name, 80)
        where = _folder_dir(parent)
        p, i = where / base, 2
        while p.exists():
            p = where / f"{base} ({i})"
            i += 1
        p.mkdir(parents=True)
        _rename_in_plan(_rel(p), None)
        return _rel(p)


def _repoint(old: str, new: str, keys=None) -> None:
    """A folder moved from old to new (ids): the papers in it (and in its sub-folders) are there now.
    keys: the only papers that can be in it, if known (else all are looked at)."""
    base = root() / DATA / "papers"
    for d in [base / k for k in keys] if keys is not None else base.iterdir() if base.exists() else []:
        m = _read(d / "paper.json", {})
        changed = False
        for field in ("pdf", "supp_file"):
            rel = m.get(field) or ""
            if rel.startswith(old + "/"):
                m[field] = new + rel[len(old):]
                changed = True
        f = m.get("folder") or ""
        if m.get("nopdf") and (f == old or f.startswith(old + "/")):
            m["folder"] = new + f[len(old):]
            changed = True
        if changed:
            _write(d / "paper.json", m)


def rename_folder(fid: str, name: str) -> str:
    """Rename a folder on disk (and remember where its papers are now). Returns its new id."""
    with _lock:
        src = _folder_dir(fid)
        new = safe_name(name, 80)
        dst = src.with_name(new)
        if dst == src or new == src.name:
            return fid
        if dst.exists() and not _same(dst, src):
            raise ValueError(f"There is already a folder named “{new}”.")
        os.replace(src, dst)
        nid = _rel(dst)
        _repoint(fid, nid)
        _rename_in_layout(fid, nid)
        _rename_colour(fid, nid)
        _rename_in_plan(fid, nid)
        return nid


def move(key: str, fid: str) -> None:
    """Move a paper (and its supplement) into a folder ("" = the library folder itself)."""
    with _lock:
        where = _folder_dir(fid)
        d = info(key)
        if d.get("nopdf"):                      # no file: the folder is kept in paper.json
            d["folder"] = _rel(where) if fid else ""
            _save_info(key, d)
            return
        where.mkdir(parents=True, exist_ok=True)
        for field in ("pdf", "supp_file"):
            p = pdf_path(key) if field == "pdf" else supp_path(key)
            if p is None or p.parent == where:
                continue
            to = _unique(where / p.name)
            shutil.move(str(p), str(to))
            d[field] = _rel(to)
        _save_info(key, d)


def delete_folder(fid: str, empty: bool = False) -> bool:
    """Remove a folder: its papers and sub-folders go up into the folder it is in (the library folder
    itself for a top-level one); the folder on disk is deleted if nothing else is left in it.
    empty: only if no papers and folders are in it (now, whatever the page showed). Returns whether it was."""
    with _lock:
        src = _folder_dir(fid)
        if not fid:
            raise ValueError("Unknown folder.")
        if empty and (_papers_in(fid) or (src.is_dir() and any(p.is_dir() and not p.name.startswith(".") for p in src.iterdir()))):
            raise ValueError(f"The folder “{src.name}” is not empty any more, so it was kept.")
        up = fid.rsplit("/", 1)[0] if "/" in fid else ""
        for p in listing()["papers"]:
            if p.get("folder") == fid:
                move(p["key"], up)
        for sub in sorted(src.iterdir()) if src.is_dir() else []:
            if sub.is_dir() and not sub.name.startswith("."):
                to = _unique(_folder_dir(up) / sub.name)
                old = _rel(sub)
                os.replace(sub, to)
                _repoint(old, _rel(to))
                _rename_in_plan(old, _rel(to))
        _drop_junk(src)
        return _rmdir(src)


# ---- a folder moved into another one: as a folder inside it, or merged with it

_moves: dict[str, dict] = {}            # how to take back the last moves (while the app runs): token -> what was done
JUNK = {".ds_store", "desktop.ini", "thumbs.db"}       # what Finder and Explorer leave in a folder


def move_folder(fid: str, to: str, merge: bool = False) -> dict:
    """Move a folder into another one ("" = the library folder itself), with all that is in it. merge: its papers
    and sub-folders go into that folder and it is gone; sub-folders with the same name are merged too. Returns
    {"id": where its papers are now, "undo": a token for undo_move}."""
    with _lock:
        src, dst = _folder_dir(fid), _folder_dir(to)
        if not fid:
            raise ValueError("Unknown folder.")
        if to == fid or to.startswith(fid + "/"):
            raise ValueError("A folder can't be moved into itself.")
        inside = _papers_in(fid)
        for p, i in ((src, fid), (dst, to)):
            if not p.is_dir():                  # (a folder with only papers without a PDF may not be on disk)
                if not _papers_in(i):
                    raise ValueError("Unknown folder.")
                p.mkdir(parents=True, exist_ok=True)
        done = {"id": fid, "steps": [], "gone": [], "colour": folder_colours().get(fid)}
        token = uuid.uuid4().hex[:12]
        _moves[token] = done                    # (also when it fails half way: what was moved so far)
        for old in list(_moves)[:-50]:
            del _moves[old]
        if merge:
            _merge_folder(src, dst, inside, done)
            return {"id": to, "undo": token}
        to_dir = dst / src.name
        if to_dir == src:
            raise ValueError("The folder is there already.")
        if to_dir.exists():
            raise ValueError(f"There is already a folder named “{src.name}” there.")
        _move_dir(src, to_dir, inside, done)
        return {"id": _rel(to_dir), "undo": token}


def _papers_in(fid: str) -> dict[str, str]:
    """The papers in a folder and its sub-folders: key -> the folder each is in."""
    base = root() / DATA / "papers"
    if not base.exists():
        return {}
    out = {}
    for d, i in zip(*_paper_infos(base)):
        rel = (i or {}).get("pdf") or ""
        f = (i or {}).get("folder") or "" if (i or {}).get("nopdf") else rel.rsplit("/", 1)[0] if "/" in rel else ""
        if f == fid or f.startswith(fid + "/"):
            out[d.name] = f
    return out


def _move_dir(src: Path, dst: Path, papers, done: dict) -> None:
    old, new = _rel(src), _rel(dst)
    os.replace(src, dst)
    done["steps"].append(("dir", old, new))
    _repoint(old, new, papers)
    _move_in_layout(old, new)
    _rename_in_plan(old, new)


def _merge_folder(src: Path, dst: Path, papers: dict[str, str], done: dict) -> None:
    """What is in src goes into dst, and src is deleted (lock held)."""
    fid, to = _rel(src), "" if _same(dst, root()) else _rel(dst)
    for key, f in papers.items():
        if f == fid:
            move(key, to)
            done["steps"].append(("paper", key, fid))
    for p in sorted(src.iterdir()):
        if p.is_dir() and not p.name.startswith("."):
            sub = {k: f for k, f in papers.items() if f == _rel(p) or f.startswith(_rel(p) + "/")}
            # (its name as it is on disk: "GANs" and "gans" are one folder on Windows and macOS)
            there = next((x for x in dst.iterdir() if x.is_dir() and _same(x, dst / p.name)), None)
            if there is None:
                _move_dir(p, dst / p.name, sub, done)
            elif there != src:
                _merge_folder(p, there, sub, done)
        elif not p.name.startswith(".") and p.name.lower() not in JUNK:       # a file of your own
            q = _unique(dst / p.name)
            shutil.move(str(p), str(q))
            done["steps"].append(("file", _rel(p), _rel(q)))
    _drop_junk(src)
    if _rmdir(src):
        done["gone"].append(fid)


def _drop_junk(path: Path) -> None:
    """Finder's and Explorer's own files, if nothing else is in the folder: it is empty to anyone who looks at it."""
    left = list(path.iterdir()) if path.is_dir() else []
    if all(p.is_file() and p.name.lower() in JUNK for p in left):
        for p in left:
            p.unlink(missing_ok=True)


def undo_move(token: str) -> None:
    """Take back a move_folder: everything goes back to where it was."""
    with _lock:
        done = _moves.pop(token, None)
        if done is None:
            raise ValueError("This move can't be undone any more.")
        r = root()
        for fid in reversed(done["gone"]):
            (r / fid).mkdir(parents=True, exist_ok=True)
        for kind, a, b in reversed(done["steps"]):
            if kind == "paper":
                if exists(a):
                    move(a, b)
            elif (r / b).exists() and not (r / a).exists():
                (r / a).parent.mkdir(parents=True, exist_ok=True)
                os.replace(r / b, r / a)
                if kind == "dir":
                    _repoint(b, a)
                    _rename_in_layout(b, a)
                    _rename_in_plan(b, a)
        if done["colour"] is not None:              # (a top-level folder: the same colour again)
            save_folder_colours({**folder_colours(), done["id"]: done["colour"]})


def _rmdir(path: Path) -> bool:
    """Delete an empty folder. Sync clients (OneDrive) mark their folders read-only, which Windows
    refuses to delete, and may hold one for a moment after files were moved out of it."""
    for attempt in range(10):
        if not path.exists():
            return True
        if any(path.iterdir()):
            return False
        try:
            os.chmod(path, stat.S_IWRITE | stat.S_IREAD | stat.S_IEXEC)     # clears the read-only flag
            path.rmdir()
            return True
        except OSError:
            time.sleep(0.3 * (attempt + 1))
    return False


# ---------------------------------------------------------------------------- venue, year, authors

META_V = 1
_meta_busy: set[str] = set()
_meta_lock = threading.Lock()


def fill_meta(key: str, data: bytes | None = None, title: str | None = None, known: dict | None = None) -> None:
    """Find a saved paper's venue, year and authors (see papermeta.py) and keep them with it. known:
    what the citing paper's lookup found (for a cited paper), used where the PDF says less."""
    from . import papermeta
    with _meta_lock:
        if key in _meta_busy:
            return
        _meta_busy.add(key)
    try:
        data = data or pdf(key)
        if not data:
            return
        found = papermeta.detect(data, title or info(key).get("title"))
        aid = found["arxiv"] or _arxiv_id(info(key).get("source"))
        if aid and (found["venue"] in (None, "arXiv") or not found["authors"]):
            note = resolver.arxiv_notes([aid], authors=not found["authors"]).get(aid) or {}
            if found["venue"] in (None, "arXiv") and note.get("venue"):   # the authors' note, e.g. "Proc. VISAPP 2025"
                found["venue"], found["year"] = note["venue"], note.get("year") or found["year"]
            found["authors"] = found["authors"] or note.get("authors") or []
        known = known or info(key).get("known") or {}
        if known:
            if not found["authors"] and known.get("authors"):
                found["authors"] = known["authors"]
            if known.get("venue") and found["venue"] in (None, "arXiv"):      # e.g. the ECCV version of a preprint
                found["venue"] = known["venue"]
                found["year"] = known.get("year") or found["year"]
            found["year"] = found["year"] or known.get("year")
        with _lock:
            d = info(key)
            if not d:
                return
            if known:
                d["known"] = known
            d.update(authors=found["authors"], venue=found["venue"], year=found["year"],
                     review_copy=found["review_copy"], arxiv=found["arxiv"], meta_v=META_V)
            _save_info(key, d)
        claim_waiting(key, (d.get("title"),), found["arxiv"])
    except Exception:
        import traceback
        traceback.print_exc()
    finally:
        with _meta_lock:
            _meta_busy.discard(key)


def _arxiv_id(text: str | None) -> str | None:
    m = re.search(r"(\d{4}\.\d{4,5})", text or "")
    return m.group(1) if m else None


def _check_notes(keys: list[str]) -> None:
    """Saved papers known only as preprints: ask arXiv (all at once) whether a venue is noted."""
    ids = {k: info(k).get("arxiv") or _arxiv_id(info(k).get("source")) for k in keys}
    notes = resolver.arxiv_notes([a for a in ids.values() if a])
    for k, aid in ids.items():
        note = notes.get(aid) if aid else None
        with _lock:
            d = info(k)
            if not d or d.get("venue") not in (None, "arXiv"):
                continue
            if note and note.get("venue"):
                d.update(venue=note["venue"], year=note.get("year") or d.get("year"))
            if note is not None or not aid:      # arXiv answered, or there is nothing to ask
                d["note_checked"] = time.time()
            _save_info(k, d)


def _fill_missing(keys: list[str], notes: list[str] | None = None) -> None:
    for k in keys:
        fill_meta(k)
    if notes:
        _check_notes(notes)


_filler: threading.Thread | None = None


# ---------------------------------------------------------------------------- listing

def _parallel(fn, items) -> list:
    """fn over items on a few threads, results in the order of items. In a cloud folder (OneDrive,
    iCloud Drive) a file kept only online is downloaded when it is first read, which takes a moment;
    one file after another, a large library took minutes to list."""
    from concurrent.futures import ThreadPoolExecutor
    items = list(items)
    if len(items) < 2:
        return [fn(x) for x in items]
    with ThreadPoolExecutor(max_workers=min(32, len(items))) as ex:
        return list(ex.map(fn, items))


def _paper_infos(base: Path) -> tuple[list[Path], list[dict | None]]:
    """Each paper folder with its paper.json (None where there is none)."""
    dirs = list(base.iterdir())
    return dirs, [s["info"] for s in _parallel(_seen_folder, dirs)]


_seen: dict[Path, dict] = {}


def _seen_folder(d: Path) -> dict:
    """What is in a paper's folder: "info" (its paper.json) and, once asked for, "counts". Kept as long as none of
    its files changed (name, time, size): reading all of them each time took seconds in a large library."""
    try:
        with os.scandir(d) as it:
            sig = sorted((e.name, e.stat().st_mtime_ns, e.stat().st_size) for e in it)
    except OSError:                    # (a file, or gone)
        return {"info": None}
    s = _seen.get(d)
    if not s or s["sig"] != sig:
        i = _read(d / "paper.json", None)
        s = {"sig": sig, "info": i if i is not None else {} if any(x[0] == "paper.json" for x in sig) else None}
        if i is not None:              # (unreadable just now, while it is synced: read again next time)
            _seen[d] = s
    return s


def _counts(d: Path) -> dict:
    n = [x for x in _read(d / "notes.json", []) if isinstance(x, dict) and (x.get("text") or "").strip()]
    rv = _read(d / "review.json", {}).get("fields", {})
    return {"notes": len(n), "general": len(general(d.name)), "review": sum(1 for v in rv.values() if str(v).strip()),
            "teaser": (d / "teaser.jpg").exists(), "cached": (d / "cache.json").exists()}


def _entry(r: Path, d: Path, i: dict | None, seen: dict | None = None) -> dict | None:
    """One paper of the listing, or None when its PDF is not in the library folder."""
    i = i or {}
    rel = i.get("pdf")
    nopdf = bool(i.get("nopdf"))
    if not nopdf and (not rel or not (r / rel).exists()):
        return None
    if seen is None:
        c = _counts(d)
    else:
        c = seen.get("counts") or _counts(d)
        seen["counts"] = c
    folder = (i.get("folder") or "") if nopdf else rel.rsplit("/", 1)[0] if "/" in rel else ""
    return {
        "key": d.name, "title": i.get("title") or d.name, "file": i.get("file"), "source": i.get("source"),
        "path": None if nopdf else rel, "folder": folder, "nopdf": nopdf, "doi": i.get("doi"), "added": i.get("added"), "opened": i.get("opened"),
        "modified": i.get("modified"), "pages": i.get("pages"),
        "teaser": c["teaser"], "teaser_own": i.get("teaser_own"), "notes": c["notes"], "general": c["general"],
        "supp": i.get("supp") if i.get("supp_file") and (r / i["supp_file"]).exists() else None,
        "review": c["review"],
        "authors": i.get("authors") or [], "venue": i.get("venue"), "year": i.get("year"),
        "arxiv": i.get("arxiv"), "ref_key": i.get("ref_key"), "reading": i.get("reading"),
        "meta": i.get("meta_v") == META_V,
        "cached": c["cached"],
        "stack": i.get("stack"),
    }


def card(key: str) -> dict | None:
    """One paper as the listing has it (the card shown when it was just added), or None."""
    d = paper_dir(key)
    if not d.is_dir():
        return None
    return _entry(root(), d, info(key))


_listing_runs: list[dict] = []        # listings being read right now: {"root", "done" (an event), "papers"}
_listing_last: dict | None = None     # the last one read
LISTING_FRESH = 3


def _papers_lately() -> list[dict]:
    """The saved papers, from a listing that is being read or was read just now, or else a new one. (Opening
    Explore asks for the library, its links and its lists at once: one reading of all the files does for them.)"""
    here = str(root())
    last = _listing_last
    if last and last["root"] == here and time.time() - last["t"] < LISTING_FRESH:
        return last["papers"]
    for run in list(_listing_runs):
        if run["root"] == here and run["done"].wait(30) and run["papers"] is not None:
            return run["papers"]
    return listing()["papers"]


def listing() -> dict:
    """The library: its papers (read anew from its folder each time), folders and settings."""
    global _listing_last
    run = {"root": str(root()), "t": time.time(), "papers": None, "done": threading.Event()}
    _listing_runs.append(run)
    try:
        res = _listing()
        run["papers"] = res["papers"]
        _listing_last = run
        return res
    finally:
        run["done"].set()
        _listing_runs.remove(run)


def _listing() -> dict:
    papers = []
    known: dict[str, dict] = {}            # each paper's paper.json, read once
    r = root()
    base = r / DATA / "papers"
    if base.exists():
        dirs, infos = _paper_infos(base)
        if any(i is not None and not i.get("nopdf") and not (r / (i.get("pdf") or "-")).exists() for i in infos):
            _relocate()
            dirs, infos = _paper_infos(base)
        known = {d.name: i or {} for d, i in zip(dirs, infos)}
        papers = [p for p in _parallel(lambda a: _entry(r, *a, _seen.get(a[0])), zip(dirs, infos)) if p]
    # papers saved before venue and authors were kept (or whose lookup is still running): in the background
    global _filler
    missing = [p["key"] for p in papers if not p["meta"] and not p["nopdf"] and not str(p["title"]).lower().endswith(".pdf")]
    preprints = [p["key"] for p in papers if p["meta"] and p["venue"] in (None, "arXiv")
                 and time.time() - (known.get(p["key"], {}).get("note_checked") or 0) > resolver.NOTE_RECHECK]
    if (missing or preprints) and not (_filler and _filler.is_alive()):
        _filler = threading.Thread(target=_fill_missing, args=(missing, preprints), daemon=True)
        _filler.start()
    if any(p["nopdf"] for p in papers):
        scan_for_waiting()
    return {"root": str(root()), "folders": folders(papers), "papers": papers, "pending": bool(missing),
            "stacks": stack_names(), "colors": folder_colours(), "venues": bool(prefs().get("show_venues", False)),
            "appearance": prefs().get("appearance") or {}, "map_plan": prefs().get("map_plan") or {},
            **_layout_fields()}


# ---------------------------------------------------------------------------- the Map's layout
# Where each folder is on the library's Map, in cells of its grid (a cell is one card): x, y, its width
# and height (the title row is one of them), z (later ones on top). A sub-folder's place is counted
# from the top-left cell below its folder's title. Kept in .paper-map/map-layout.json, so it syncs.


def map_layout() -> dict:
    d = _read(root() / DATA / "map-layout.json", {})
    return d if isinstance(d, dict) else {}


def save_map_layout(folders: dict, stamp: float = 0) -> None:
    out = {}
    for fid, r in folders.items():
        if not isinstance(fid, str) or not isinstance(r, dict):
            raise ValueError("Not a layout.")
        try:
            # places and sizes in cells: sideways on quarters, up and down on a step that follows the cards'
            # shape (as many px as a quarter of a cell's width), so kept as they are
            exact = lambda v: (lambda h: int(h) if h == int(h) else h)(float(v))
            vals = {k: exact(r[k]) for k in ("x", "y", "w", "h")}
            if not all(math.isfinite(v) for v in vals.values()):
                raise ValueError("Not a layout.")
            out[fid[:500]] = vals | {"z": int(r.get("z") or 0)}
        except (KeyError, TypeError, ValueError):
            raise ValueError("Not a layout.")
    with _lock:
        _write(root() / DATA / "map-layout.json", {"folders": out, "stamp": float(stamp or time.time() * 1000)})


def _layout_fields() -> dict:
    lay = map_layout()
    stamp = lay.get("stamp")
    return {"layout": lay.get("folders") or {}, "layout_stamp": stamp if isinstance(stamp, (int, float)) else 0}


def _rename_in_layout(old: str, new: str) -> None:
    """A renamed folder (and what is in it) keeps its place on the Map."""
    with _lock:
        lay = map_layout()
        fs = lay.get("folders")
        if not isinstance(fs, dict):
            return
        moved = {(new + k[len(old):] if k == old or k.startswith(old + "/") else k): v for k, v in fs.items()}
        if moved != fs:
            _write(root() / DATA / "map-layout.json", {"folders": moved, "stamp": time.time() * 1000})


def _move_in_layout(old: str, new: str) -> None:
    """A folder moved into another one: what is in it keeps its places. Its own place there is below what that
    folder has already; in one with no places yet, and at the top of the library, the Map finds one."""
    with _lock:
        lay = map_layout()
        fs = lay.get("folders")
        if not isinstance(fs, dict) or old not in fs:
            return
        up = new.rsplit("/", 1)[0] + "/" if "/" in new else None
        beside = [v for k, v in fs.items() if up and k.startswith(up) and "/" not in k[len(up):] and k != old]
        moved = {(new + k[len(old):] if k == old or k.startswith(old + "/") else k): v for k, v in fs.items()}
        try:
            if beside:
                moved[new] = {**moved[new], "x": 0, "y": max(q["y"] + q["h"] for q in beside) + 0.5, "z": 0}
            else:
                del moved[new]
        except (KeyError, TypeError):
            moved.pop(new, None)
        _write(root() / DATA / "map-layout.json", {"folders": moved, "stamp": time.time() * 1000})


# ---------------------------------------------------------------------------- folder colours
# Each top-level folder keeps its colour (a number: which of the app's colours), so adding, renaming or
# removing a folder does not change the colours of the others. Kept in .paper-map/colors.json; the app
# gives a folder without one the colour used least.


def folder_colours() -> dict:
    d = _read(root() / DATA / "colors.json", {})
    return {k: v for k, v in d.items() if isinstance(k, str) and isinstance(v, int)} if isinstance(d, dict) else {}


def save_folder_colours(colours: dict) -> None:
    out = {}
    for k, v in colours.items():
        if not isinstance(k, str) or isinstance(v, bool) or not isinstance(v, int) or not 0 <= v < 1000:
            raise ValueError("Not a colour.")
        out[k[:500]] = v
    with _lock:
        _write(root() / DATA / "colors.json", out)


def _rename_colour(old: str, new: str) -> None:
    """A renamed top-level folder keeps its colour."""
    if "/" in old:
        return
    with _lock:
        cs = folder_colours()
        if old in cs:
            cs[new] = cs.pop(old)
            _write(root() / DATA / "colors.json", cs)


# ---------------------------------------------------------------------------- stacks
# Papers that belong together (DINO, DINOv2, ...) can be stacked: the library shows them as one card.
# Which stack a paper is in is kept in its paper.json ("stack": id), so it moves, syncs and goes to the
# trash with the paper; the names given to stacks are kept in .paper-map/stacks.json.

STACK_ID = re.compile(r"[0-9a-f]{6,32}")


def stack_names() -> dict:
    d = _read(root() / DATA / "stacks.json", {})
    return {k: str(v) for k, v in d.items() if isinstance(v, str)} if isinstance(d, dict) else {}


def _stack_members(sid: str) -> list[str]:
    base = root() / DATA / "papers"
    if not base.exists():
        return []
    dirs, infos = _paper_infos(base)
    return [d.name for d, i in zip(dirs, infos) if i and i.get("stack") == sid]


def _put_in_stack(key: str, sid: str | None) -> str | None:
    """Set a paper's stack (None: in no stack); returns the stack it was in."""
    with _lock:
        d = info(key)
        old = d.get("stack")
        if sid:
            d["stack"] = sid
        else:
            d.pop("stack", None)
        if d.get("stack") != old:
            _save_info(key, d)
    return old


def _tidy_stack(sid: str) -> None:
    """A stack with one paper left is no stack: that paper is on its own again, and the name goes."""
    left = _stack_members(sid)
    if len(left) > 1:
        return
    for k in left:
        _put_in_stack(k, None)
    with _lock:
        names = stack_names()
        if names.pop(sid, None) is not None:
            _write(root() / DATA / "stacks.json", names)


def set_stack(key: str, sid: str | None) -> None:
    if sid and not STACK_ID.fullmatch(sid):
        raise ValueError("Not a stack.")
    old = _put_in_stack(key, sid)
    if old and old != sid:
        _tidy_stack(old)


def make_stack(keys: list[str], into: str | None = None) -> str:
    """Stack papers together: into an existing stack, or a new one. Returns the stack's id."""
    if into and not STACK_ID.fullmatch(into):
        raise ValueError("Not a stack.")
    sid = into or uuid.uuid4().hex[:12]
    for k in keys:
        set_stack(k, sid)
    return sid


def rename_stack(sid: str, name: str) -> None:
    """Name a stack; an empty name goes back to the default (the newest paper's title)."""
    if not STACK_ID.fullmatch(sid):
        raise ValueError("Not a stack.")
    name = " ".join(name.split())[:200]
    with _lock:
        names = stack_names()
        if name:
            names[sid] = name
        else:
            names.pop(sid, None)
        _write(root() / DATA / "stacks.json", names)


def unstack(sid: str) -> None:
    if not STACK_ID.fullmatch(sid):
        raise ValueError("Not a stack.")
    for k in _stack_members(sid):
        _put_in_stack(k, None)
    _tidy_stack(sid)


# ---------------------------------------------------------------------------- citation map
# For the library's map view: which saved papers cite which, and how often. Each paper keeps the list of
# its references with the number of in-text citations ("Cited 3x in this paper") in cites.json.

CITES_V = 2             # 2: references in Springer, APA and ICML style read right (lists of older versions are read again)


def save_cites(key: str, references: list[dict], citations: list[dict]) -> None:
    if not (paper_dir(key) / "paper.json").exists():
        return
    counts: dict[int, int] = {}
    for c in citations:
        counts[c.get("ref")] = counts.get(c.get("ref"), 0) + 1
    refs = []
    for r in references:
        refs.append({"key": resolver.ref_key(r), "title": r.get("title") or "", "arxiv": r.get("arxiv"),
                     "n": counts.get(r.get("idx"), 0)})
    d = {"v": CITES_V, "refs": refs}
    path = paper_dir(key) / "cites.json"
    if _read(path, None) != d:        # (written each time a paper is opened, all links would count as changed)
        _write(path, d)


_cites_thread: threading.Thread | None = None
GRAPH_TTL = 600     # the links change with the papers, or when cited papers get looked up: looked at again after this


def _index_missing(keys: list[str]) -> None:
    """Read the references of saved papers that have no citation index yet (one at a time)."""
    from .pdfparse import parse_pdf
    for k in keys:
        try:
            if (_read(paper_dir(k) / "cites.json", None) or {}).get("v", 1) >= CITES_V:
                continue
            data = pdf(k)
            if not data:
                continue
            p = parse_pdf(data)
            save_cites(k, p.references, p.citations)
        except Exception:
            import traceback
            traceback.print_exc()
            try:      # don't try this paper again and again
                _write(paper_dir(k) / "cites.json", {"v": CITES_V, "refs": [], "failed": True})
            except OSError:
                pass


def _words(t: str) -> set[str]:
    return {w for w in resolver.norm_title(t).split() if len(w) > 2}


# What the links and Explore's lists were worked out to be is kept (in the local cache folder, so also when the app
# is closed): the same library gives them at once, and with a new paper only that paper's part is worked out.
EXPLORE = resolver.CACHE_DIR / "explore"
EXPLORE_V = 1
_graph_memo: dict | None = None       # {"root", "sig", "t", "edges", "outside"}
_match_memo: dict | None = None       # {"root", "papers": {key: [title, arxiv, ref_key]}, "hits": {reference: key or ""}}
_cites_memo: dict[Path, tuple] = {}   # cites.json -> (its time, what is in it)
_graph_lock, _work_lock = threading.Lock(), threading.Lock()
_graph_thread: threading.Thread | None = None


def _kept(name: str) -> dict | None:
    d = _read(EXPLORE / f"{name}.json", None)
    return d if isinstance(d, dict) and d.get("v") == EXPLORE_V and d.get("root") == str(root()) else None


def _keep_result(name: str, d: dict) -> None:
    try:
        EXPLORE.mkdir(parents=True, exist_ok=True)
        _write_bytes(EXPLORE / f"{name}.json", json.dumps({"v": EXPLORE_V, **d}, ensure_ascii=False).encode("utf-8", "replace"))
    except OSError:
        pass                          # (it is worked out again then)


def _links_sig(papers: list[dict]) -> list:
    """What the links depend on: the papers and when their reference lists were read."""
    base = root() / DATA / "papers"

    def one(p: dict) -> list:
        try:
            m = (base / p["key"] / "cites.json").stat().st_mtime_ns
        except OSError:
            m = None
        return [p["key"], p["title"], p.get("arxiv"), p.get("ref_key"), m]
    return [one(p) for p in papers]


def _cites_of(sig: list) -> dict[str, dict | None]:
    """Each paper's reference list (only those that changed are read again)."""
    base = root() / DATA / "papers"

    def one(e: list) -> dict | None:
        path = base / e[0] / "cites.json"
        if e[4] is None:
            return None
        had = _cites_memo.get(path)
        if had and had[0] == e[4]:
            return had[1]
        d = _read(path, None)
        if d is not None:
            _cites_memo[path] = (e[4], d)
        return d
    return dict(zip([e[0] for e in sig], _parallel(one, sig)))


def _matches(papers: list[dict], refs: dict[str, tuple]) -> dict[str, str]:
    """Which saved paper each reference is ("" for none). Known ones are kept; they are only compared with the
    papers that are new or changed since. refs: reference -> (its key, arXiv ID, titles)."""
    global _match_memo
    here = str(root())
    if not _match_memo or _match_memo["root"] != here:
        _match_memo = _kept("matches") or {"root": here, "papers": {}, "hits": {}}
    old, hits = _match_memo["papers"], _match_memo["hits"]
    now = {p["key"]: [p["title"], p.get("arxiv"), p.get("ref_key")] for p in papers}
    changed = [p for p in papers if old.get(p["key"]) != now[p["key"]]]
    gone = {k for k, v in old.items() if now.get(k) != v}
    anew = len(changed) > len(papers) / 5
    new = _Index(changed) if changed and not anew else None
    full = None
    out = {}
    for h, (rk, arxiv, titles) in refs.items():
        m = None if anew else hits.get(h)
        if m is None or m in gone or (new and new.find(rk, arxiv, titles)):
            full = full or _Index(papers)
            m = full.find(rk, arxiv, titles) or ""
        out[h] = m
    if full or changed or gone or len(out) != len(hits):
        _match_memo = {"root": here, "papers": now, "hits": out}
        _keep_result("matches", _match_memo)
    return out


def _work_out_graph(papers: list[dict], sig: list) -> dict:
    global _cites_thread
    cites = _cites_of(sig)
    metas = resolver.CACHE.get_many("meta:" + r["key"] for c in cites.values() if c for r in c.get("refs", []))
    refs: dict[str, tuple] = {}
    ids: dict[str, list[str]] = {}                 # paper -> its references, as named in refs
    for k, c in cites.items():
        ids[k] = []
        for ref in (c or {}).get("refs", []):
            meta = metas.get("meta:" + ref["key"]) or {}
            what = (ref["key"], ref.get("arxiv") or meta.get("arxiv"), (meta.get("title"), ref.get("title")))
            h = hashlib.blake2b(repr(what).encode("utf-8", "replace"), digest_size=9).hexdigest()
            refs[h] = what
            ids[k].append(h)
    found = _matches(papers, refs)

    edges: dict[tuple[str, str], dict] = {}
    outside: dict[str, dict] = {}          # cited papers that are not saved: by arXiv ID or title
    missing = []
    for p in papers:
        c = cites[p["key"]]
        if c is None:
            missing.append(p["key"])
            continue
        seen = set()
        for ref, h in zip(c.get("refs", []), ids[p["key"]]):
            t = found[h]
            if not t:
                meta = metas.get("meta:" + ref["key"]) or {}
                title = meta.get("title") or ref.get("title")
                ax = ref.get("arxiv") or meta.get("arxiv")
                k = "a:" + _bare(ax) if ax else "t:" + resolver.norm_title(title)
                if k in ("a:", "t:") or not title:
                    continue
                o = outside.setdefault(k, {"title": title, "arxiv": ax, "year": meta.get("year"), "venue": meta.get("venue"),
                                           "authors": (meta.get("authors") or [])[:4], "citers": [], "ref": ref["key"],
                                           "doi": meta.get("doi"), "pdf_urls": (meta.get("pdf_urls") or [])[:3]})
                if p["key"] not in o["citers"]:
                    o["citers"].append(p["key"])
                continue
            if t == p["key"] or t in seen:
                continue
            seen.add(t)
            a, b = sorted((p["key"], t))
            e = edges.setdefault((a, b), {"a": a, "b": b, "w": 0, "cites": []})
            n = ref.get("n") or 0
            e["w"] += max(n, 0.5)            # listed in the bibliography only: a weak link
            e["cites"].append({"from": p["key"], "to": t, "n": n})
    # lists read by an older version: used until they are read again (after the missing ones, in the background)
    stale = [k for k, c in cites.items() if c and not c.get("failed") and c.get("v", 1) < CITES_V]
    if (missing or stale) and not (_cites_thread and _cites_thread.is_alive()):
        _cites_thread = threading.Thread(target=_index_missing, args=(missing + stale,), daemon=True)
        _cites_thread.start()
    # all of the outside ones, the most cited first (keyed by ref, for their teasers and abstracts)
    top = sorted(outside.values(), key=lambda o: (-len(o["citers"]), o["title"]))
    return {"root": str(root()), "sig": sig, "t": time.time(), "edges": list(edges.values()), "outside": top,
            "pending": len(missing)}


def _refresh_graph(papers: list[dict], sig: list) -> dict:
    """Work the links out and keep them (the signature changes once missing lists are read)."""
    global _graph_memo
    with _work_lock:
        g = _graph_memo
        if g and g["root"] == str(root()) and g["sig"] == sig and time.time() - g["t"] < GRAPH_TTL:
            return g                  # (another request just did)
        g = _work_out_graph(papers, sig)
        _graph_memo = g
        _keep_result("links", g)
        return g


def graph(papers: list[dict] | None = None, current: bool = False) -> dict:
    """Nodes are the saved papers; an edge joins two of them when one cites the other, weighted by
    how often (in-text citations, both directions added up). Links kept for this same library are given at once;
    old ones are worked out again in the background (current: before they are given)."""
    global _graph_memo, _graph_thread
    if papers is None:
        papers = _papers_lately()
    sig = _links_sig(papers)
    with _graph_lock:
        g = _graph_memo if _graph_memo and _graph_memo["root"] == str(root()) else _kept("links")
        _graph_memo = g or _graph_memo
        age = time.time() - g["t"] if g else 0
        reading = bool(_cites_thread and _cites_thread.is_alive())     # (lists being read: worked out again each minute)
        if g and g["sig"] == sig:
            if age > GRAPH_TTL and current:
                g = _refresh_graph(papers, sig)
            elif age > GRAPH_TTL and not (_graph_thread and _graph_thread.is_alive()):
                _graph_thread = threading.Thread(target=_refresh_graph, args=(papers, sig), daemon=True)
                _graph_thread.start()
        elif not (g and reading and age < 60):
            g = _refresh_graph(papers, sig)
    return {"papers": papers, "edges": g["edges"], "outside": g["outside"], "pending": g.get("pending") or 0}


def lab() -> dict:
    """For the test views (static/lab*.js): the citations between the saved papers and the papers they
    cite most that are not saved (graph()), and every saved paper's abstract (as far as it was read)."""
    g = graph()
    base = root() / DATA / "papers"
    dirs, infos = _paper_infos(base) if base.exists() else ([], [])
    keys = {p["key"] for p in g["papers"]}
    abstracts = {d.name: (i or {}).get("abstract") or "" for d, i in zip(dirs, infos) if d.name in keys}
    cites = [[c["from"], c["to"], c["n"]] for e in g["edges"] for c in e["cites"]]   # (who cites whom, how often in the text)
    outside = [o for o in g["outside"] if len(o["citers"]) >= 2][:150]
    return {"cites": cites, "outside": outside, "pending": g["pending"], "abstracts": abstracts}


# ---------------------------------------------------------------------------- new papers around the library
# (test view Explore): papers that are not saved, but that the saved ones cite (from their reference lists), or
# that cite the saved ones (looked up online, Semantic Scholar or OpenAlex, one saved paper at a time; kept for days)

_look = {"thread": None, "done": 0, "todo": 0, "error": None, "stop": False}
_look_tried: set[str] = set()         # looked up since the app was started (not tried again by itself)
_LOOK_ON = "explore:look"             # (in the cache) whether papers not known yet are looked up by themselves


def _look_up_citing(todo: list[tuple[str, str | None, str]]) -> None:
    _look.update(done=0, todo=len(todo), error=None, stop=False)
    for _key, arxiv, title in todo:
        if _look["stop"]:
            break
        _look_tried.add(_key)
        res = resolver.citing_papers(arxiv, title)
        if res.get("error"):
            _look["error"] = res["error"]
            for _ in range(60):                     # (the services are busy: a minute's pause, then on)
                if _look["stop"]:
                    break
                time.sleep(1)
        else:
            _look["error"] = None
        _look["done"] += 1


def look_up_citing(on: bool) -> None:
    """Start (or go on with) looking up the saved papers whose citing papers are not known yet; or stop. Once
    started, it goes on by itself the next time Explore is open: after a restart, and for papers added since."""
    resolver.CACHE.put(_LOOK_ON, {"on": on})
    if not on:
        _look["stop"] = True
        return
    _look_tried.clear()
    _look_on(listing()["papers"])


def _look_on(papers: list[dict]) -> None:
    if _look["thread"] and _look["thread"].is_alive():
        return
    ids = [(p["key"], p.get("arxiv"), p["title"]) for p in sorted(papers, key=lambda p: -(p.get("added") or 0))]
    known = resolver.CACHE.times(resolver.citing_key(a, t) for _, a, t in ids)
    todo = [x for x in ids if x[0] not in _look_tried and resolver.citing_key(x[1], x[2]) not in known]
    if todo:
        _look["thread"] = threading.Thread(target=_look_up_citing, args=(todo,), daemon=True)
        _look["thread"].start()


_lists_memo: dict | None = None       # {"root", "sig", "looked", "t", "cited", "citing"}
_lists_thread: threading.Thread | None = None
_lists_lock, _lists_work = threading.Lock(), threading.Lock()
_citing_all: dict = {"from": {}, "by": {}}     # the papers citing saved ones, put together: "from": paper -> its lookup


def _gather_citing(looked: dict[str, list]) -> dict[str, dict]:
    """All the looked-up lists, together; only the lists that are new (or looked up again) are read."""
    have, by = _citing_all["from"], _citing_all["by"]
    drop = {k for k, v in have.items() if looked.get(k) != v}
    if drop:
        for ak, e in list(by.items()):
            e["links"] = [k for k in e["links"] if k not in drop]
            if not e["links"]:
                del by[ak]
        for k in drop:
            del have[k]
    new = [k for k in looked if k not in have]
    for i in range(0, len(new), 50):
        part = new[i:i + 50]
        lists = resolver.CACHE.get_many(looked[k][0] for k in part)
        for k in part:
            for c in (lists.get(looked[k][0]) or {}).get("papers") or []:
                t = c.get("title")
                if not t:
                    continue
                ak = "a:" + _bare(c["arxiv"]) if c.get("arxiv") else "t:" + resolver.norm_title(t)
                e = by.get(ak)
                if e is None:
                    e = by[ak] = {"title": t, "authors": c.get("authors") or [], "more_authors": c.get("more_authors"),
                                  "year": c.get("year"), "venue": c.get("venue"), "arxiv": c.get("arxiv"),
                                  "citations": c.get("citations"), "url": c.get("url"), "date": c.get("date"), "links": []}
                if k not in e["links"]:
                    e["links"].append(k)
            have[k] = looked[k]
    return by


def _work_out_lists(papers: list[dict], sig: list, looked: dict[str, list], limit: int) -> dict:
    global _lists_memo
    with _lists_work:
        g = graph(papers, current=True)
        index = _Index(papers)
        citing = []
        for e in sorted(_gather_citing(looked).values(),
                        key=lambda e: (-len(e["links"]), -(e.get("year") or 0), -(e.get("citations") or 0))):
            if len(citing) >= limit:
                break
            if index.find(None, e["arxiv"], (e["title"],)):
                continue
            e = {**e, "links": list(e["links"])}
            if e["arxiv"]:
                t = resolver.thumb_path(resolver.ref_key({"arxiv": e["arxiv"]}))
                if t.exists():
                    e["thumb"] = f"/thumbs/{t.name}"
            citing.append(e)
        # cited: from the reference lists (graph), with what is known of them
        cited = []
        texts = resolver.CACHE.get_many("abs:" + o["ref"] for o in g["outside"][:limit])
        for o in g["outside"][:limit]:
            e = {k: o.get(k) for k in ("title", "authors", "year", "venue", "arxiv", "doi", "pdf_urls")} | {"links": o["citers"]}
            t = resolver.thumb_path(o["ref"])
            if t.exists():
                e["thumb"] = f"/thumbs/{t.name}"
            ab = texts.get("abs:" + o["ref"])
            if ab and ab.get("text"):
                e["abstract"] = ab["text"]
            cited.append(e)
        _lists_memo = {"root": str(root()), "sig": sig, "looked": looked, "t": time.time(), "cited": cited, "citing": citing}
        _keep_result("lists", _lists_memo)
        return _lists_memo


def discover(since: float | None = None, limit: int = 1500) -> dict:
    """The papers around the library that are not in it: "cited" (cited by saved papers) and "citing" (citing
    them, as far as looked up), each with the saved papers it is linked to ("links"), the most linked first.
    The lists kept from last time are given at once; when the library changed since, they are brought up to date in
    the background ("updating"). since: the "t" of the lists the page has: they are left out if still the same."""
    global _lists_memo, _lists_thread
    papers = _papers_lately()
    sig = _links_sig(papers)
    keys = {p["key"]: resolver.citing_key(p.get("arxiv"), p["title"]) for p in papers}
    times = resolver.CACHE.times([*keys.values(), _LOOK_ON])
    looked = {k: [ck, times[ck]] for k, ck in keys.items() if ck in times}
    auto = bool((resolver.CACHE.get(_LOOK_ON) or {}).get("on"))
    if auto and len(looked) < len(papers):
        _look_on(papers)
    with _lists_lock:
        d = _lists_memo if _lists_memo and _lists_memo["root"] == str(root()) else _kept("lists")
        updating = False
        if d is None:
            d = _work_out_lists(papers, sig, looked, limit)
        else:
            _lists_memo = d
            updating = d["sig"] != sig or d["looked"] != looked
            if (updating or time.time() - d["t"] > GRAPH_TTL) and not (_lists_thread and _lists_thread.is_alive()):
                _lists_thread = threading.Thread(target=_work_out_lists, args=(papers, sig, looked, limit), daemon=True)
                _lists_thread.start()
    running = bool(_look["thread"] and _look["thread"].is_alive())
    lists = {"same": True} if since == d["t"] else {"cited": d["cited"], "citing": d["citing"]}
    return {**lists, "t": d["t"], "updating": updating, "looked_up": len(looked), "total": len(papers),
            "running": running, "auto": auto,
            "done": _look["done"] if running else 0, "todo": _look["todo"] if running else 0, "error": _look["error"] if running else None}


# ---------------------------------------------------------------------------- cited papers' cache

def _poorer(new: dict | None, old: dict | None) -> bool:
    """Whether a lookup or abstract found less than the one kept (it failed here, but not on the
    computer that made the snapshot), so it must not replace it."""
    new, old = new or {}, old or {}
    if not new.get("source") or not old.get("source"):
        return bool(old.get("source"))
    return bool(new.get("partial")) and not old.get("partial")


def save_cache(key: str, ref_keys: list[str]) -> None:
    """Snapshot what the local cache knows about a paper's references (lookups, abstracts, teaser
    images), so another computer can show them without looking anything up again."""
    if not (paper_dir(key) / "paper.json").exists():
        return
    entries = _read(paper_dir(key) / "cache.json", {})
    before = json.dumps(entries, sort_keys=True)
    thumbs = root() / DATA / "thumbs"
    kinds = ("meta", "abs", "nothumb")
    here = resolver.CACHE.get_many(f"{kind}:{rk}" for rk in ref_keys for kind in kinds)
    for rk in ref_keys:
        e = entries.get(rk, {})
        for kind in kinds:
            v = here.get(f"{kind}:{rk}")
            if v is not None and not (kind != "nothumb" and _poorer(v, e.get(kind))):
                e[kind] = v
        t = resolver.thumb_path(rk)
        if t.exists() and not (thumbs / t.name).exists():
            try:
                _write_bytes(thumbs / t.name, t.read_bytes())
            except OSError:
                pass
        if e:
            entries[rk] = e
    if json.dumps(entries, sort_keys=True) != before:
        _write(paper_dir(key) / "cache.json", entries)


def load_cache(key: str) -> int:
    """Fill the local cache from a paper's snapshot (entries this computer lacks). Returns how many."""
    entries = _read(paper_dir(key) / "cache.json", {})
    thumbs = root() / DATA / "thumbs"
    n = 0
    for rk, e in entries.items():
        for kind in ("meta", "abs", "nothumb"):
            if kind in e and resolver.CACHE.get(f"{kind}:{rk}") is None:
                resolver.CACHE.put(f"{kind}:{rk}", e[kind])
                n += 1
        t = resolver.thumb_path(rk)
        src = thumbs / t.name
        if not t.exists() and src.exists():
            try:
                shutil.copy2(src, t)
                n += 1
            except OSError:
                pass
    return n


# ---------------------------------------------------------------------------- papers waiting for their PDF
# (see the top of this file)

def waiting_key(ref_key: str) -> str:
    return hashlib.sha1(f"nopdf:{ref_key}".encode()).hexdigest()[:20]


def add_waiting(ref_key: str, title: str, source: str | None = None, folder: str = "", known: dict | None = None,
                ref: dict | None = None, doi: str | None = None, arxiv: str | None = None,
                abstract: str | None = None, thumb: Path | None = None) -> tuple[str, bool]:
    """Save a cited paper without its PDF. Returns its key and whether it was new."""
    key = waiting_key(ref_key)
    with _lock:
        if exists(key):
            return key, False
        where = _folder_dir(folder)                      # (checks the folder)
        known = known or {}
        d = {"key": key, "nopdf": True, "title": title, "folder": _rel(where) if folder else "", "source": source,
             "ref_key": ref_key, "ref": ref or {}, "doi": doi, "arxiv": arxiv, "known": known,
             "authors": known.get("authors") or [], "venue": known.get("venue"), "year": known.get("year"),
             "meta_v": META_V, "added": time.time(), "opened": time.time()}
        if abstract:
            d["abstract"] = abstract
        _save_info(key, d)
        if thumb and thumb.exists():                     # the cited paper's teaser, as on its card
            try:
                _write_bytes(paper_dir(key) / "teaser.jpg", thumb.read_bytes())
            except OSError:
                pass
    return key, True


def waiting() -> list[dict]:
    """The papers waiting for their PDF (their paper.json)."""
    base = root() / DATA / "papers"
    if not base.exists():
        return []
    dirs, infos = _paper_infos(base)
    return [dict(i, key=d.name) for d, i in zip(dirs, infos) if i and i.get("nopdf")]


def attach_pdf(wkey: str, data: bytes, name: str | None = None, file: Path | None = None) -> str:
    """A waiting paper's PDF has come: it becomes an ordinary paper (key = the PDF's), in the folder it
    waited in, with its notes, reading list and stack. file: the PDF is in the library folder already
    (put there by hand). If the PDF is in the library already, the two become one. Returns the key."""
    real = _sha(data)
    with _lock:
        w = info(wkey)
        if not w.get("nopdf"):
            raise ValueError("That paper has its PDF already.")
        folder = w.get("folder") or ""
        if has(real):
            _merge_waiting(wkey, real, w)
            return real
        if paper_dir(real).exists():                    # data of a paper removed earlier: kept aside
            os.replace(paper_dir(real), paper_dir(real).with_name(f".{real}-{int(time.time())}"))
        os.replace(paper_dir(wkey), paper_dir(real))
        try:
            where = _folder_dir(folder)
        except ValueError:
            where = root()
        where.mkdir(parents=True, exist_ok=True)
        base = safe_name(w.get("title") or (Path(name).stem if name else "paper"))
        to = _unique(where / f"{base}.pdf", own=file)
        if file is not None:
            if file != to:
                shutil.move(str(file), str(to))
        else:
            _write_bytes(to, data)
        d = info(real)
        for k in ("nopdf", "folder", "meta_v", "abstract", "pdf_checked"):
            d.pop(k, None)
        d.update(key=real, pdf=_rel(to), named=base, file=d.get("file") or name or to.name, pdf_added=time.time())
        _save_info(real, d)
        if not d.get("teaser_own"):                     # Figure 1 of the PDF, not the cited paper's thumbnail
            (paper_dir(real) / "teaser.jpg").unlink(missing_ok=True)
    threading.Thread(target=_make_teaser, args=(real, data), daemon=True).start()
    threading.Thread(target=fill_meta, args=(real, data, d.get("title")), daemon=True).start()
    return real


def _merge_waiting(wkey: str, real: str, w: dict) -> None:
    """The waiting paper is a paper in the library already: what was written on it goes over (lock held)."""
    r = info(real)
    if w.get("folder") and not (r.get("pdf") or "").count("/"):     # it waited in a folder; the paper is in none
        move(real, w["folder"])
        r = info(real)
    extra = [b for b in general(wkey) if b not in general(real)]
    if extra:
        _write(paper_dir(real) / "general.json", {"bullets": general(real) + extra})
    for k in ("reading", "stack", "ref_key", "zotero"):
        if w.get(k) and not r.get(k):
            r[k] = w[k]
    _save_info(real, r)
    remove(wkey)


def claim_waiting(key: str, titles=(), arxiv: str | None = None) -> str | None:
    """A paper just added or opened (with its PDF): if a waiting paper is the same paper (by arXiv ID or
    title), they become one. Returns the waiting paper's key, if any."""
    waits = waiting()
    if not waits or not has(key):
        return None
    ix = _Index([])
    for w in waits:
        if w.get("arxiv"):
            ix.by_arxiv[_bare(w["arxiv"])] = w["key"]
        nt = resolver.norm_title(w.get("title"))
        if nt:
            ix.by_title[nt] = w["key"]
            ix.words.append((w["key"], w.get("title"), _words(w.get("title"))))
    wkey = ix.find(None, arxiv, [t for t in titles if t])
    if not wkey:
        return None
    data = pdf(key)
    if not data:
        return None
    try:
        attach_pdf(wkey, data)
    except (ValueError, OSError):
        return None
    _invalidate_index()
    return wkey


_scan_at = 0.0
_scanned: set[str] = set()              # PDFs looked at already (path, size, date)
_scanner: threading.Thread | None = None


def scan_for_waiting(wait: bool = False) -> None:
    """PDFs put into the library folder by hand (Finder, Explorer) that are a waiting paper's: found by its
    title (or DOI) on their first page. In the background, at most every 20 seconds."""
    global _scan_at, _scanner
    if time.time() - _scan_at < 20 or (_scanner and _scanner.is_alive()):
        return
    _scan_at = time.time()
    _scanner = threading.Thread(target=_scan, daemon=True)
    _scanner.start()
    if wait:
        _scanner.join(60)


def _scan() -> None:
    import pymupdf
    try:
        waits = [(w["key"], resolver.norm_title(w.get("title")), (w.get("doi") or "").lower()) for w in waiting()]
        waits = [w for w in waits if len(w[1]) >= 12 or w[2]]
        if not waits:
            return
        r = root()
        known: set[str] = set()
        for d in (r / DATA / "papers").iterdir():
            m = _read(d / "paper.json", {})
            known.update(x for x in (m.get("pdf"), m.get("supp_file")) if x)
        for p in r.rglob("*.pdf"):
            rel = p.relative_to(r).as_posix()
            if rel.startswith(DATA + "/") or rel in known:
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            sig = f"{rel}|{st.st_size}|{int(st.st_mtime)}"
            if sig in _scanned:
                continue
            _scanned.add(sig)
            try:
                with pymupdf.open(p) as doc:
                    text = doc[0].get_text() if len(doc) else ""
            except Exception:
                continue
            # the title is at the top of the first page (further down, a reference list could name it)
            flat, low = " " + resolver.norm_title(text[:1000]) + " ", text.lower()
            for wkey, nt, doi in waits:
                if (nt and f" {nt} " in flat) or (doi and doi in low):
                    try:
                        attach_pdf(wkey, p.read_bytes(), p.name, file=p)
                        print(f"[paper-lib] {rel} is the PDF of a waiting paper", flush=True)
                    except (ValueError, OSError):
                        import traceback
                        traceback.print_exc()
                    waits = [w for w in waits if w[0] != wkey]
                    break
            if not waits:
                break
    except OSError:
        import traceback
        traceback.print_exc()
