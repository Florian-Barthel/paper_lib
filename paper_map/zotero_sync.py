"""In step with Zotero: papers added here appear in Zotero and papers added there appear here, each PDF saved once.

It talks to the Zotero app on this computer (its local API, http://localhost:23119/api, which can be written to
since Zotero 10), so it works while Zotero is open; what was missed is caught up when it is opened again.

- The PDF is a file of the library folder. Zotero gets a link to it, which follows when the paper is moved or renamed.
- A paper added here becomes an entry in Zotero, in the collection named like its folder.
- A paper added in Zotero is copied into the folder named like its collection. Then its entry gets the link, its
  highlights move to that, and Zotero's own copy of the PDF goes into Zotero's bin (only if both are the same file).
- Folders and collections stay in step: a paper moved, or a folder renamed or moved, on one side is on the other, too.
  What each side looked like at the last look is remembered (PLACES in class Look), so it is known which one changed; if
  both did, the folder here counts. Papers that lay in different places when they were first matched stay there.
- Notes and highlights come from Zotero to here (class Look, "notes"), and go there if that is turned on ("notes_send",
  off at first). What both sides last had is kept with the paper (zotero.json), so it is known which one changed; if both
  did, what is here counts. A highlight or box here is a highlight or image annotation there, on the same PDF; the lines of
  the paper notes that came from no note in Zotero are one note there (TITLE). What is deleted on one side goes on the other:
  here with a copy in the paper's history, there into the bin. Only what this computer itself saw here before counts as
  deleted (HERE), not what a cloud folder has not brought yet.
- What Zotero had before the sync keeps its own PDFs, until you ask to replace those that are here, too, by links
  (copies()); a copy of Zotero's database is made first.
- Only papers added after the sync was turned on, unless asked for all of them (send_all).
- Nothing is deleted on the other side by itself.
- What goes over by itself can be chosen (OPTS), and folders left out (SKIP: neither their papers nor what happens to them
  goes over). What happened while something was off stays as it is ("passed"); it is a difference like all others:
- compare() lists what differs between the two libraries, and settle() makes chosen ones alike, one way or the other.

Which entry a paper is, is kept with the paper (paper.json: "zotero": {"item", "att" (the link's key), "rel" (the PDF's
place that Zotero knows)}), so another computer with the same library knows it too. A new entry's key is made from the
paper's key: made twice (from two computers), it is still one entry. The rest is of this computer: zotero-sync.json.

Never change the linkMode of an attachment that is there: Zotero fails half way and keeps a link to nowhere.
"""
from __future__ import annotations

import calendar
import difflib
import hashlib
import html
import json
import os
import re
import shutil
import sqlite3
import threading
import time
import traceback
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import url2pathname

import httpx

from . import library, resolver, zotero
from .venues import _VENUES

URL = os.environ.get("PAPER_MAP_ZOTERO", "http://127.0.0.1:23119").rstrip("/")
FILE = resolver.CACHE_DIR / "zotero-sync.json"
APP = "Paper Lib"
EVERY = 15                      # seconds between two looks
SETTLE = 45                     # a new entry in Zotero gets its PDF a moment later: not looked at before this many seconds
NO_PDF = 180                    # ... and taken without one after this many
UNKNOWN = 300                   # a new paper here goes over once its authors and venue are looked up, or after this many
OLDER = 14 * 86400              # an entry this much older than the sync that turns up later (from a phone) is a new one, too
RELOAD = 3600
ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ"
STORED = ("imported_file", "imported_url")
ME = "users/0/"
KINDS = {"highlight": zotero.HIGHLIGHT, "note": zotero.STICKY, "image": zotero.IMAGE, "ink": zotero.INK,
         "underline": zotero.UNDERLINE, "text": zotero.TEXT}
MARK = ("note", "annotationType", "annotationText", "annotationComment", "annotationColor", "annotationPageLabel", "annotationPosition")
FIELDS = ("rects", "quote", "color", "text")      # of a note here, that come from Zotero
OPTS = {"send": True, "get": True, "moves_send": True, "moves_get": True, "notes": True, "notes_send": False, "links": True}
TITLE = "Notes from Paper Lib"
QUIET = 10                      # seconds after the last change of a paper's notes before they go over (not while typing)
BACKUPS = 10
_shas: dict[tuple, str | None] = {}                # of PDFs attached in Zotero

JOURNALS = {
    "TPAMI": "IEEE Transactions on Pattern Analysis and Machine Intelligence", "TOG": "ACM Transactions on Graphics",
    "IJCV": "International Journal of Computer Vision", "TIP": "IEEE Transactions on Image Processing",
    "TMLR": "Transactions on Machine Learning Research", "JMLR": "Journal of Machine Learning Research",
    "CGF": "Computer Graphics Forum", "TVCG": "IEEE Transactions on Visualization and Computer Graphics",
    "RA-L": "IEEE Robotics and Automation Letters", "TCSVT": "IEEE Transactions on Circuits and Systems for Video Technology",
    "TNNLS": "IEEE Transactions on Neural Networks and Learning Systems",
}
CONFERENCES = {
    "CVPR": "IEEE/CVF Conference on Computer Vision and Pattern Recognition (CVPR)",
    "ICCV": "IEEE/CVF International Conference on Computer Vision (ICCV)",
    "ECCV": "European Conference on Computer Vision (ECCV)",
    "NeurIPS": "Advances in Neural Information Processing Systems (NeurIPS)",
    "ICLR": "International Conference on Learning Representations (ICLR)",
    "ICML": "International Conference on Machine Learning (ICML)",
    "3DV": "International Conference on 3D Vision (3DV)",
    "WACV": "IEEE/CVF Winter Conference on Applications of Computer Vision (WACV)",
    "BMVC": "British Machine Vision Conference (BMVC)", "AAAI": "AAAI Conference on Artificial Intelligence",
    "SIGGRAPH": "ACM SIGGRAPH Conference", "SIGGRAPH Asia": "ACM SIGGRAPH Asia Conference",
}


class Problem(Exception):
    """Why there is no sync right now: what (for the page) and a sentence for people."""

    def __init__(self, what: str, text: str = ""):
        super().__init__(text or what)
        self.what = what


# ---------------------------------------------------------------------------- what is remembered on this computer

_lock = threading.RLock()
_wake = threading.Event()
_busy = threading.Lock()                         # held during a look, so there is only one
_waiting = 0                                     # someone wants to have it: a look ends early then
STATUS: dict = {"state": "off", "text": "", "last": None, "sent": 0, "got": 0, "keys": [], "changed": 0, "notes": 0, "noted": [], "wrote": 0, "jobs": 0, "done": 0, "failed": [], "left": 0}   # changed: papers and folders moved here
_fails: dict[str, tuple[int, float, str, str]] = {}     # paper or entry -> times, when last, title, why


_kept: dict | None = None                         # (only this program writes the file: read once)


def _state() -> dict:
    global _kept
    with _lock:
        if _kept is None:
            _kept = library._read(FILE, {})
        return dict(_kept)


def _change(**fields) -> dict:
    global _kept
    with _lock:
        s = {**_state(), **fields}
        library._write(FILE, s)
        _kept = s
        try:
            os.chmod(FILE, 0o600)                # (the key Zotero gave)
        except OSError:
            pass
        return dict(s)


def _on() -> bool:
    return bool(_state().get("on"))


@contextmanager
def _mine():
    """For what the page asks for: a look that is going on ends after the paper it is at, and goes on afterwards."""
    global _waiting
    with _lock:
        _waiting += 1
    try:
        with _busy:
            yield
    finally:
        with _lock:
            _waiting -= 1
        _wake.set()


# ---------------------------------------------------------------------------- Zotero's API

class Zotero:
    def __init__(self, key: str | None = None, server: str | None = None):
        self.key, self.server = key, server
        # (trust_env: no proxy between two programs of this computer)
        self.http = httpx.Client(base_url=URL + "/api/", timeout=60, trust_env=False)

    def call(self, method: str, path: str, body=None, version: int | None = None, timeout: float = 60) -> httpx.Response:
        head = {"Zotero-API-Version": "3"}
        if self.server:
            head["Zotero-Server-ID"] = self.server
        if method != "GET" and self.key:
            head["Zotero-API-Key"] = self.key
        if version is not None:
            head["If-Unmodified-Since-Version"] = str(version)
        try:
            r = self.http.request(method, path, json=body, headers=head, timeout=timeout)
        except httpx.TimeoutException:
            raise Problem("slow", "Zotero does not answer.")
        except httpx.TransportError:
            raise Problem("closed", "Zotero is not open.")
        if r.status_code == 401:
            raise Problem("denied", "Zotero no longer lets Paper Lib make changes.")
        if r.status_code == 403 and "not enabled" in r.text:
            raise Problem("disabled", "Zotero does not let other apps talk to it yet.")
        if r.status_code == 412 and "Server-ID" in r.text:
            raise Problem("other", "This is another Zotero library than the one the sync was turned on with.")
        return r

    def hello(self) -> str:
        """The id of the Zotero library that is open."""
        r = self.call("GET", "")
        if not r.headers.get("Zotero-Server-ID"):
            raise Problem("old", f"This is Zotero {r.headers.get('X-Zotero-Version') or ''}. The sync needs Zotero 10 or newer.")
        return r.headers["Zotero-Server-ID"]

    def make(self, what: str, body: dict) -> dict | None:
        """A new entry, link or collection. None: its key is there already."""
        r = self.call("POST", ME + what, [body])
        if r.status_code != 200:
            raise OSError(f"Zotero refused it ({r.status_code}): {r.text[:200]}")
        d = r.json()
        if d["successful"].get("0"):
            return d["successful"]["0"]
        bad = d["failed"].get("0") or {}
        if bad.get("code") == 412 and body.get("key"):
            return None
        raise OSError(f"Zotero refused it: {bad.get('message') or 'no reason given'}")

    def patch(self, key: str, body, what: str = "items") -> bool:
        """Change an item (or a collection) as it is now; body can be a function of that. False: it is gone."""
        for _ in range(3):
            r = self.call("GET", f"{ME}{what}/{key}")
            if r.status_code == 404:
                return False
            r = self.call("PATCH", f"{ME}{what}/{key}", body(r.json()["data"]) if callable(body) else body, version=r.json()["version"])
            if r.status_code in (200, 204):
                return True
            if r.status_code != 412:             # (412: changed in between, look again)
                break
        raise OSError(f"Zotero refused the change ({r.status_code}): {r.text[:200]}")


def _key(kind: str, paper: str) -> str:
    n = int.from_bytes(hashlib.sha256(f"paper-lib:{kind}:{paper}".encode()).digest()[:8], "big")
    out = ""
    for _ in range(8):
        n, r = divmod(n, len(ALPHABET))
        out += ALPHABET[r]
    return out


# ---- the Zotero library as it was at the last look; only what changed since is read
_mem: dict = {"server": None, "version": 0, "items": {}, "at": 0.0}


def _load(z: Zotero) -> dict[str, dict]:
    m = _mem
    if m["server"] != z.server or time.time() - m["at"] > RELOAD:
        m.update(server=z.server, version=0, items={}, at=time.time())
    r = z.call("GET", f"{ME}items?since={m['version']}&includeTrashed=1", timeout=300)
    if r.status_code != 200:
        raise OSError(f"Zotero's library could not be read ({r.status_code}).")
    for e in r.json():
        d = e["data"]
        href = ((e.get("links") or {}).get("enclosure") or {}).get("href") or ""
        d["file"] = Path(url2pathname(urlparse(href).path)) if href.startswith("file:") else None
        m["items"][e["key"]] = d
    m["version"] = int(r.headers.get("Last-Modified-Version") or 0)
    for kind in ("annotation", "note"):                  # (Zotero's reader deletes for good: nothing tells of it)
        r = z.call("GET", f"{ME}items?itemType={kind}&includeTrashed=1&format=keys")
        if r.status_code != 200:
            raise OSError(f"Zotero's notes could not be read ({r.status_code}).")
        there = set(r.text.split())
        for k in [k for k, d in m["items"].items() if d["itemType"] == kind and k not in there]:
            del m["items"][k]
    return m["items"]


def _plain(line: str) -> str:
    """A line as it comes back from a note in Zotero."""
    return " ".join(line.split())


def _lines(text: list[str], old: list[str], new: list[str]) -> list[str]:
    """The paper's notes after a note in Zotero changed from old to new: its lines that went are taken out, the new ones
    put in, next to the others. Lines that were edited or deleted here stay as they are."""
    text, at = list(text), None
    flat = [_plain(x) for x in text]
    for x in old:
        if x not in new and x in flat:
            i = flat.index(x)
            at = i if at is None else min(at, i)
            del text[i], flat[i]
    for x in new:
        if x in flat:
            at = flat.index(x) + 1
        elif x not in old:
            at = len(text) if at is None else at
            text.insert(at, x)
            flat.insert(at, x)
            at += 1
    return text


# ---- a note of Zotero (HTML), changed line by line, so that all the rest of it stays as it is
_BREAK = re.compile(r"<br\s*/?>|</(?:p|li|h\d|div|tr|blockquote|pre)>|<(?:ul|ol)\b[^>]*>", re.I)      # (as in zotero._bullets)


def _spans(note: str) -> list[tuple[int, int]]:
    cuts = [(0, 0), *(m.span() for m in _BREAK.finditer(note)), (len(note), len(note))]
    return [(a[1], b[0]) for a, b in zip(cuts, cuts[1:])]


def _find(note: str, line: str) -> tuple[int, int] | None:
    return next((s for s in _spans(note) if zotero._text(note[s[0]:s[1]]) == line), None)


def _reword(note: str, line: str, new: str) -> str:
    """Only the part of the line that is different is replaced: bold words, links and citations around it stay."""
    at = _find(note, line)
    if not at:
        return note
    atoms: list[tuple[str, int, int]] = []               # what is read, and where it is written
    for m in re.finditer(r"<[^>]+>|&(?:#\w+|\w+);|.", note[at[0]:at[1]], re.S):
        if m.group().startswith("<") and len(m.group()) > 1:
            continue
        c = html.unescape(m.group())
        if c.isspace():
            if not atoms or atoms[-1][0] == " ":
                continue
            c = " "
        atoms.append((c, at[0] + m.start(), at[0] + m.end()))
    if atoms and atoms[-1][0] == " ":
        atoms.pop()
    if "".join(a[0] for a in atoms) != line or any(len(a[0]) != 1 for a in atoms):
        raise OSError("A line of a note in Zotero could not be changed there.")
    i = len(os.path.commonprefix([line, new]))
    j = len(os.path.commonprefix([line[i:][::-1], new[i:][::-1]]))
    old, put = atoms[i:len(atoms) - j], html.escape(new[i:len(new) - j], quote=False)
    where = old[0][1] if old else atoms[i - 1][2] if i else atoms[0][1]
    for _, a, b in reversed(old):
        note = note[:a] + note[b:]
    return note[:where] + put + note[where:]


def _drop(note: str, line: str) -> str:
    """Without this line, and without the bullet point or paragraph it was."""
    at = _find(note, line)
    if not at:
        return note
    part = note[at[0]:at[1]]
    if "<img" in part:
        return note
    head = re.match(r"(?:\s*</?(?:div|p|li|ul|ol|h\d|blockquote|pre|table|tbody|tr|td|th|hr)\b[^>]*>)*", part, re.I).end()
    note, n = note[:at[0] + head] + "\0" + note[at[1]:], 1
    while n:
        note, n = re.subn(r"<(p|li|ul|ol|h\d|blockquote|pre)\b[^>]*>\s*\0\s*</\1>", "\0", note, flags=re.I)
    return re.sub(r"\0(?:\s*<br\s*/?>)?", "", note, count=1)


def _add(note: str, line: str, after: str | None) -> str:
    """With a new bullet point: after that line, else at the end."""
    new = f"<li>{html.escape(line, quote=False)}</li>"
    if not note.strip():
        return f"<h1>{TITLE}</h1>\n<ul>\n{new}\n</ul>"
    at = _find(note, after) if after else None
    m = re.compile(r"\s*(?:</p>\s*)?</li>", re.I).match(note, at[1]) if at else None
    if m:
        return note[:m.end()] + "\n" + new + note[m.end():]
    end = note.lower().rfind("</ul>")
    if end >= 0 and not zotero._text(note[end:]):
        return note[:end] + new + "\n" + note[end:]
    end = m.start() if (m := re.search(r"\s*</div>\s*$", note, re.I)) else len(note)
    return note[:end] + f"\n<ul>\n{new}\n</ul>" + note[end:]


def _own_lines(note: str | None) -> list[str]:
    """The lines of a note in Zotero; the heading of the one with the lines from here is none."""
    lines = zotero._bullets(note)
    return lines[1:] if lines[:1] == [TITLE] else lines


def _mark(d: dict) -> dict:
    """A highlight of Zotero, as zotero._as_notes wants it."""
    return {"id": "z" + d["key"].lower(), "key": d["key"], "kind": KINDS.get(d.get("annotationType"), 0),
            "quote": (d.get("annotationText") or "").strip(), "text": zotero._comment(d.get("annotationComment")),
            "colour": zotero.COLOURS.get((d.get("annotationColor") or "").lower(), "yellow"),
            "page": d.get("annotationPageLabel"), "position": d.get("annotationPosition"), "added": _time(d)}


def _comment_of(n: dict) -> str:
    """What is written on a note here, as the comment of a highlight (none: the word it has here for that)."""
    text = (n.get("text") or "").strip()
    return "" if text in zotero.NO_TEXT else text


def _colour_of(n: dict) -> str:
    return next((c for c, name in zotero.COLOURS.items() if name == n.get("color")), "#ffd400")


def _agreed(on: str, here: dict, there: dict) -> dict:
    """What both sides last had of a highlight: as it is written here, and as it comes from Zotero, if that is not the same."""
    return {"on": on, "note": here, **({"there": there} if there != here else {})}


def _is_entry(d: dict) -> bool:
    return d["itemType"] not in zotero.NOT_ITEMS and not d.get("deleted")


def _pdfs(items: dict, item: str) -> list[dict]:
    return [d for d in items.values() if d["itemType"] == "attachment" and d.get("parentItem") == item and not d.get("deleted")
            and (d.get("contentType") == "application/pdf" or str(d.get("filename") or d.get("path") or "").lower().endswith(".pdf"))]


def _age(d: dict) -> float:
    return time.time() - _time(d)


def _time(d: dict) -> float:
    try:
        return calendar.timegm(time.strptime(d.get("dateAdded") or "", "%Y-%m-%dT%H:%M:%SZ"))
    except ValueError:
        return 0.0


def _people(d: dict) -> list[tuple[str, str, str]]:
    return [(c["name"], c["name"], c.get("creatorType") or "") if c.get("name") else
            (f"{c.get('firstName') or ''} {c.get('lastName') or ''}".strip(), c.get("lastName") or "", c.get("creatorType") or "")
            for c in d.get("creators") or []]


def _sha(p: Path | None) -> str | None:
    try:
        return library._sha(p.read_bytes()) if p else None
    except OSError:
        return None


# ---------------------------------------------------------------------------- folders and collections

def _collections(z: Zotero) -> dict[str, dict]:
    r = z.call("GET", ME + "collections")
    if r.status_code != 200:
        raise OSError(f"Zotero's collections could not be read ({r.status_code}).")
    return {c["key"]: c["data"] for c in r.json() if not c["data"].get("deleted")}


def _path(cols: dict, key: str) -> list[str]:
    names: list[str] = []
    while key in cols and len(names) < 30:
        names.insert(0, cols[key]["name"])
        key = cols[key].get("parentCollection") or ""
    return names


def _up(folder: str) -> str:
    return folder.rsplit("/", 1)[0] if "/" in folder else ""


def _last(folder: str) -> str:
    return folder.rsplit("/", 1)[-1]


def _named(collection: dict) -> str:
    """What the folder of a collection is called."""
    return library.safe_name(collection["name"], 80)


# ---------------------------------------------------------------------------- a paper of the library, as an entry of Zotero

def _creators(names: list) -> list[dict]:
    out = []
    for name in names:
        name = re.sub(r"[\d*†‡§]+(?:,\d+)*\s*$", "", str(name)).strip()
        parts = [p.strip() for p in re.split(r"\s*[,|]\s*(?:and\s+)?|\s+and\s+", name) if p.strip()]
        if len(parts) == 2 and "," in name and " and " not in name and " " not in parts[0]:       # "Huang, Xun"
            out.append({"creatorType": "author", "firstName": parts[1], "lastName": parts[0]})
            continue
        for p in parts:
            w = p.split()
            if len(w) == 1:
                out.append({"creatorType": "author", "name": p})
                continue
            n = len(w) - 1                       # "Laurens van der Maaten", "Luc Van Gool": the small words belong to the last name
            while n > 1 and w[n - 1].lower() in ("van", "von", "der", "den", "de", "del", "della", "di", "da", "dos", "la", "le", "ter", "zu", "zur", "bin", "al"):
                n -= 1
            out.append({"creatorType": "author", "firstName": " ".join(w[:n]), "lastName": " ".join(w[n:])})
    return out


def entry(i: dict, abstract: str | None = None) -> dict:
    """A paper (its paper.json) as Zotero describes one."""
    venue, year, aid, doi = i.get("venue"), i.get("year"), i.get("arxiv"), i.get("doi")
    bare = re.sub(r"v\d+$", "", aid) if aid else None
    d = {"title": i.get("title") or "", "creators": _creators(i.get("authors") or []), "date": str(year or "")}
    if abstract:
        d["abstractNote"] = abstract
    if venue in (None, "", "arXiv", "arXiv.org"):
        d["itemType"] = "preprint"
        if bare:
            d.update(repository="arXiv", archiveID=f"arXiv:{bare}", DOI=doi or f"10.48550/arXiv.{bare}")
        elif doi:
            d["DOI"] = doi
    else:
        base = re.sub(r" W$", "", venue)
        if base in CONFERENCES or venue in CONFERENCES or (base not in JOURNALS and any(base == v[0] for v in _VENUES)) or base != venue:
            full = CONFERENCES.get(base, base) + (" Workshops" if base != venue else "")
            d.update(itemType="conferencePaper", proceedingsTitle=full, conferenceName=f"{venue} {year}" if year else venue)
        else:
            d.update(itemType="journalArticle", publicationTitle=JOURNALS.get(venue, venue))
        if doi:
            d["DOI"] = doi
        if bare:
            d["extra"] = f"arXiv:{bare}"
    if bare:
        d["url"] = f"https://arxiv.org/abs/{bare}"
    elif doi:
        d["url"] = f"https://doi.org/{doi}"
    return d


def _venue(v: str | None) -> str:
    """"" for none and for arXiv: that is where a paper is before it is published."""
    return "" if v in (None, "", "arXiv", "arXiv.org") else v


# ---------------------------------------------------------------------------- one look

class Look:
    def __init__(self, find_pdf):
        self.find_pdf = find_pdf
        self.s = _state()
        self.z = Zotero(self.s.get("key"), self.s.get("server"))
        self.cols: dict | None = None
        self.o = {**OPTS, **(self.s.get("opts") or {})}
        self.skip: set[str] = set(self.s.get("skip") or [])      # folders, and "#key" for a collection that has none here
        self._ix: dict[str, library._Index] = {}

    # ---- what there is
    def read(self) -> None:
        self.read_here()
        if self.z.hello() != self.s.get("server"):
            raise Problem("other", "This is another Zotero library than the one the sync was turned on with.")
        self.items = _load(self.z)

    def read_here(self) -> None:
        base = library.root() / library.DATA / "papers"
        with library._lock:                              # (not in the middle of moving a folder)
            dirs, infos = library._paper_infos(base) if base.is_dir() else ([], [])
            on_disk = {f["id"] for f in library.folders()}
        self.papers = {d.name: i for d, i in zip(dirs, infos) if i and not d.name.startswith(".") and (i.get("pdf") or i.get("nopdf"))}
        self.whole = all(i is not None for d, i in zip(dirs, infos) if not d.name.startswith("."))    # (none half synced)
        self.seen: dict = dict(self.s.get("seen") or {})
        if self.seen and not self.papers:
            raise Problem("library", "The library folder can't be reached.")
        self.pairs = {i["zotero"]["item"]: k for k, i in self.papers.items() if (i.get("zotero") or {}).get("item")}
        root = str(library.root())
        self.passed = set(self.s.get("passed") or [])
        self.moved = self.s.get("root") not in (None, root)
        if self.moved and not self.pairs:
            _change(on=False)
            raise Problem("off", "The sync was turned off, since the library folder is another one now.")
        self.seen.update(self.pairs)
        self.dirs = on_disk | self.with_ups()
        # PLACES: {collection: [its folder, its name, its parent]} and {paper: [its folder, its collections]}, as last seen
        self.map: dict[str, list] = dict(self.s.get("folders") or {})
        self.places: dict[str, list] = dict(self.s.get("places") or {})
        self.items = _mem["items"] if _mem["server"] == self.s.get("server") else {}
        self.old = set(self.s.get("base") or [])

    def go_on(self) -> bool:
        return _on() and not _waiting and not zotero.running()

    # ---- what is left alone
    def rests(self, folder: str) -> bool:
        if not folder:
            return "" in self.skip
        return any(s and not s.startswith("#") and (folder + "/").startswith(s + "/") for s in self.skip) or any(
            s[1:] in self.map and (folder + "/").startswith(self.map[s[1:]][0] + "/") for s in self.skip if s.startswith("#"))

    def rests_there(self, col: str) -> bool:
        while col in self.collections():
            if f"#{col}" in self.skip:
                return True
            if col in self.map:
                return self.rests(self.map[col][0])
            col = self.cols[col].get("parentCollection") or ""
        return False

    def in_cols(self, d: dict) -> list[str]:
        return [c for c in d.get("collections") or [] if c in self.collections()]

    def rests_entry(self, d: dict) -> bool:
        cols = self.in_cols(d)
        return all(self.rests_there(c) for c in cols) if cols else "" in self.skip

    def new_here(self) -> list[str]:
        """Papers added since the sync is on that Zotero should get."""
        since = self.s.get("since") or time.time()
        return [k for k, i in self.papers.items() if self.o["send"] and k not in self.passed and (i.get("added") or 0) >= since
                and not (i.get("zotero") or {}).get("item") and not self.rests(self.folder(i))]

    def new_there(self) -> list[str]:
        since = self.s.get("since") or time.time()
        return [k for k, d in self.items.items() if self.o["get"] and k not in self.passed and not d.get("parentItem") and _is_entry(d)
                and k not in self.old and k not in self.seen and _time(d) >= since - OLDER and not self.rests_entry(d)]

    def skip_in_step(self) -> None:
        """A folder that is left out was renamed or moved: the new one is left out, too (its papers tell, see "rest")."""
        rest = self.s.get("rest") or {}
        for f, papers in rest.items():
            if f not in self.skip or f in self.dirs:
                continue
            votes: dict[str, int] = {}
            for key, was in papers.items():
                if key in self.papers:
                    tail, now = was[len(f):], self.folder(self.papers[key])
                    to = now[:len(now) - len(tail)] if now.endswith(tail) else ""
                    votes[to] = votes.get(to, 0) + 1
            to = max(votes, key=votes.get, default="")
            # (not when they went into a folder that has other papers, too)
            others = any(k not in papers and (self.folder(i) + "/").startswith(to + "/") for k, i in self.papers.items())
            if to and not others and to in self.dirs and votes[to] * 2 > sum(votes.values()):
                rest = {**rest, to: {k: self.folder(self.papers[k]) for k in papers if k in self.papers}}
                self.skip = self.skip - {f} | {to}
        # (those that were in it are kept: a folder renamed on another computer arrives here paper by paper)
        rest = {s: {**{k: v for k, v in (rest.get(s) or {}).items() if k in self.papers},
                    **{k: self.folder(i) for k, i in self.papers.items() if (self.folder(i) + "/").startswith(s + "/")}}
                for s in self.skip if s and not s.startswith("#")}
        new = {"skip": sorted(self.skip), "rest": rest}
        if any(self.s.get(f) != v for f, v in new.items()):
            _change(**new)

    def collections(self) -> dict:
        if self.cols is None:
            self.cols = _collections(self.z)
        return self.cols

    # ---- which folder is which collection
    def with_ups(self) -> set[str]:
        """The folders that have papers, and those they are in."""
        out: set[str] = set()
        for i in self.papers.values():
            f = self.folder(i)
            while f:
                out.add(f)
                f = _up(f)
        return out

    def folders(self) -> set[str]:
        return {f["id"] for f in library.folders([{"folder": self.folder(i)} for i in self.papers.values()])}

    def folder_of(self, col: str) -> str:
        """The folder of a collection, made if need be."""
        if col in self.map and self.map[col][0] in self.dirs:
            return self.map[col][0]
        c = self.collections()[col]
        parent = c.get("parentCollection") or ""
        up = self.folder_of(parent) if parent in self.collections() else ""
        f = self.child(up, _named(c)) or library.create_folder(c["name"], up)
        self.dirs.add(f)
        self.map[col] = [f, c["name"], parent]
        return f

    def child(self, up: str, name: str) -> str | None:
        return next((f for f in self.dirs if _up(f) == up and zotero._same_name(_last(f)) == zotero._same_name(name)), None)

    def sibling(self, parent: str, name: str, but: str = "") -> str | None:
        """The collection with this name in another one ("" = at the top)."""
        return next((k for k, c in self.collections().items() if k != but and (c.get("parentCollection") or "") == parent
                     and zotero._same_name(_named(c)) == zotero._same_name(name)), None)

    def collections_of(self, folder: str) -> list[str]:
        return [k for k, (f, *_) in self.map.items() if f == folder and k in self.collections()]

    def collection_of(self, folder: str) -> str:
        """The collection of a folder, made if need be ("" for no folder)."""
        if not folder:
            return ""
        there = self.collections_of(folder)
        if there:
            return there[0]
        parent = self.collection_of(_up(folder))
        k = self.sibling(parent, _last(folder))
        if not k:
            c = self.z.make("collections", {"name": _last(folder), **({"parentCollection": parent} if parent else {})})
            k = c["key"]
            self.cols[k] = c["data"]
        self.map[k] = [folder, self.cols[k]["name"], parent]
        return k

    def rebase(self, old: str, new: str) -> None:
        """A folder is somewhere else now, with all that is in it."""
        def at(f: str) -> str:
            return new + f[len(old):] if f == old or f.startswith(old + "/") else f
        self.map = {k: [at(v[0]), *v[1:]] for k, v in self.map.items()}
        self.places = {k: [at(v[0]), v[1]] for k, v in self.places.items()}

    def folders_in_step(self) -> None:
        cols = self.collections()
        self.map = {k: v for k, v in self.map.items() if k in cols}
        for k in sorted(self.map, key=lambda k: self.map[k][0].count("/")):
            now = [cols[k]["name"], cols[k].get("parentCollection") or ""]
            if self.map[k][1:] != now and (not self.o["moves_get"] or self.rests(self.map[k][0])):
                self.map[k][1:] = now                    # (seen, and left as it is)
            elif self.map[k][1:] != now and self.go_on():
                self.one(k, cols[k]["name"], lambda: self.folder_from_zotero(k))
        for k in sorted(self.map, key=lambda k: self.map[k][0].count("/")):
            if k in self.map and self.map[k][0] not in self.dirs and self.go_on():
                self.one(k, self.map[k][0], lambda: self.folder_to_zotero(k))
        for k in sorted(cols, key=lambda k: len(_path(cols, k))):        # those not matched yet, by name
            parent = cols[k].get("parentCollection") or ""
            if k not in self.map and (not parent or parent in self.map):
                f = self.child(self.map[parent][0] if parent else "", _named(cols[k]))
                if f:
                    self.map[k] = [f, cols[k]["name"], parent]

    def folder_from_zotero(self, k: str) -> None:
        """A collection was renamed or moved in Zotero: its folder follows."""
        c = self.cols[k]
        f, name, parent = self.map[k]
        to_name, to_parent = c["name"], c.get("parentCollection") or ""
        up = _up(f) if to_parent == parent else self.folder_of(to_parent) if to_parent in self.cols else ""
        if f in self.dirs:
            try:
                if up != _up(f):
                    new = library.move_folder(f, up)["id"]
                    self.changed_here(f, new)
                    f = new
                if to_name != name and _last(f) != _named(c):
                    self.changed_here(f, library.rename_folder(f, to_name))
            except ValueError:                           # (there is one with that name: both stay as they are)
                pass
        else:                                            # it was renamed here as well: the same way?
            there = self.child(up, _named(c))
            if there and not self.collections_of(there):
                self.rebase(f, there)
        self.map[k] = [self.map[k][0], to_name, to_parent]

    def changed_here(self, old: str, new: str) -> None:
        STATUS["changed"] += 1
        self.rebase(old, new)
        for key in self.papers:
            self.papers[key] = library.info(key) or self.papers[key]
        self.dirs = self.folders()

    def folder_to_zotero(self, k: str) -> None:
        """A folder is not there any more. If its papers are together in a new one, it was renamed or moved (here, or on
        another computer), and so is its collection. Else its papers were moved one by one, and the collection stays
        (known as that folder's until all of them are out of it: see run)."""
        f = self.map[k][0]
        votes: dict[str, int] = {}
        for key, (was, _) in self.places.items():
            if key in self.papers and (was == f or was.startswith(f + "/")):
                rest, now = was[len(f):], self.folder(self.papers[key])
                to = now[:len(now) - len(rest)] if now.endswith(rest) else ""
                votes[to] = votes.get(to, 0) + 1
        to = max(votes, key=votes.get, default="")
        if not to or votes[to] * 2 <= sum(votes.values()) or to not in self.dirs or self.collections_of(to) or (f + "/").startswith(to + "/"):
            return
        if not self.o["moves_send"] or self.rests(to):   # (the two stay a pair, under different names)
            self.rebase(f, to)
            return
        parent = self.collection_of(_up(to))
        if self.sibling(parent, _last(to), but=k):       # Zotero has a collection like that: the papers go into it
            return
        name = self.cols[k]["name"] if _named(self.cols[k]) == _last(to) else _last(to)
        if self.z.patch(k, {"name": name, "parentCollection": parent or False}, "collections"):
            self.cols[k] = {**self.cols[k], "name": name, "parentCollection": parent or False}
            self.rebase(f, to)
            self.map[k] = [to, name, parent]

    # ---- a paper that was moved
    def place(self, key: str, item: str) -> None:
        i, e = self.papers[key], self.items.get(item)
        if not e or not _is_entry(e):
            return
        here, there = self.folder(i), self.in_cols(e)
        rests = self.rests(here)
        was, had = self.places.get(key) or (here, there)
        if here != was and self.o["moves_send"] and not rests:       # here (that counts, too, when it was moved on both sides)
            to, old = self.collection_of(here), set() if self.rests(was) else set(self.collections_of(was))

            def want(d: dict) -> list[str]:
                left = [c for c in d.get("collections") or [] if c == to or c not in old]
                return left if not to or to in left else [*left, to]
            if set(want(e)) != set(e.get("collections") or []):
                self.z.patch(item, lambda d: {"collections": want(d)})
                e["collections"] = want(e)
            there = [c for c in e.get("collections") or [] if c in self.cols]
        elif set(there) != set(had) and self.o["moves_get"] and not rests:
            new, gone = set(there) - set(had), set(had) - set(there)
            mine = set(self.collections_of(here))
            # out of its folder's collection (not: that collection was deleted), or out of another one into a new one
            left = mine & gone or (new and (gone & set(self.cols) or not had))
            into = [c for c in new or there if not self.rests_there(c)]
            if into and left and not mine & set(there):
                to = self.folder_of(max(into, key=lambda c: len(_path(self.cols, c))))
                if to != here and self.folder(library.info(key)) == here:
                    library.move(key, to)
                    STATUS["changed"] += 1
                    self.papers[key] = library.info(key)
                    here = self.folder(self.papers[key])
        self.places[key] = [here, there]

    # ---- notes and highlights: from Zotero to here (and the other way: notes_there)
    def notes(self) -> None:
        if not self.o["notes"]:
            return
        done = dict(self.s.get("notes") or {})           # entry -> what it was written from (on this computer)
        under: dict[str, list[dict]] = {}
        for d in self.items.values():
            if d["itemType"] in ("annotation", "note") and not d.get("deleted") and not d.get("annotationIsExternal"):
                under.setdefault(d.get("parentItem") or "", []).append(d)
        try:
            for item, key in list(self.seen.items()):
                if key not in self.papers or item not in self.items or not _is_entry(self.items[item]):
                    continue
                if self.rests(self.folder(self.papers[key])):
                    continue
                pdfs = _pdfs(self.items, item)
                mine = [*under.get(item, []), *(d for a in pdfs for d in under.get(a["key"], []))]
                if not mine and item not in done:
                    continue
                sig = hashlib.sha1(json.dumps([key, sorted([d["key"], d["parentItem"], *(d.get(f) for f in MARK)] for d in mine)],
                                              default=str).encode()).hexdigest()[:16]
                if sig == done.get(item) or not self.go_on():
                    continue
                if self.one(key, self.papers[key].get("title"), lambda: self.write_notes(key, item, pdfs, mine, item in done)):
                    done[item] = sig
        finally:
            if done != (self.s.get("notes") or {}):
                _change(notes=done)

    def alive_here(self, k: str) -> bool:
        return k in self.items and not self.items[k].get("deleted")

    def alive(self, k: str) -> bool:
        """Whether an item is still in Zotero (and not in its bin), asked now."""
        r = self.z.call("GET", f"{ME}items/{k}")
        if r.status_code == 404:
            self.items.pop(k, None)
        return r.status_code == 200 and not r.json()["data"].get("deleted")

    def same_pdf(self, key: str, a: dict) -> bool:
        """Whether an attached PDF is the paper's, so that its highlights are where they are here."""
        if a["key"] == (self.papers[key].get("zotero") or {}).get("att"):
            return True
        memo = (a["key"], a.get("md5"), str(a["file"]))
        if memo not in _shas:
            _shas[memo] = _sha(a["file"])
        return _shas[memo] == key

    def write_notes(self, key: str, item: str, pdfs: list[dict], mine: list[dict], again: bool) -> bool:
        same = {a["key"] for a in pdfs if self.same_pdf(key, a)}
        place, lines, new = [], {}, {}
        on_arxiv = self.papers[key].get("arxiv") or zotero._arxiv(self.items[item])
        for d in sorted(mine, key=lambda d: (d["parentItem"], d.get("annotationSortIndex") or "", d.get("dateAdded") or "")):
            if d["itemType"] == "note":
                # (arXiv's own remark, which Zotero adds as a note, is none of yours)
                if not (on_arxiv and re.match(r"\s*Comment:", zotero._text(d.get("note")))):
                    lines[d["key"]] = _own_lines(d.get("note"))
                continue
            m = _mark(d)
            if d["parentItem"] in same:
                place.append(m)
            else:
                lines[d["key"]] = [x for x in [zotero._mark_line(m)] if x]
        path = library.pdf_path(key) if place else None
        placed, rest = zotero._as_notes(place, path.read_bytes()) if path else ([], place)
        for m in rest:
            lines[m["key"]] = [x for x in [zotero._mark_line(m)] if x]
        ids = {m["id"]: m["key"] for m in place}
        on = {d["key"]: d["parentItem"] for d in mine}
        for n in placed:
            new[ids[n["id"]]] = {"on": on[ids[n["id"]]], "note": {f: n[f] for f in FIELDS}}
        for k, x in lines.items():
            new[k] = {"on": on[k], "lines": x}
        file = library.paper_dir(key) / "zotero.json"
        # (an entry erased in Zotero is only missed by asking for it: its notes stay here)
        there_still = {on: self.alive(on) for on in {v.get("on") for k, v in (library._read(file, {}).get("notes") or {}).items()
                                                      if k not in new and k not in self.items}}
        with library._lock:
            had = library._read(file, {})
            old = had.get("notes") or {}
            notes, bullets = library.notes(key), library.general(key)
            notes, text = [dict(n) if isinstance(n, dict) else n for n in notes], list(bullets)
            here = self.by_mark(key, notes)
            for k, n in here.items():                    # (came from Zotero before the cloud folder brought the original)
                if n.get("id") != "z" + k.lower():
                    notes = [x for x in notes if not isinstance(x, dict) or x.get("id") != "z" + k.lower()]
            keep = dict(old)
            for n in placed:
                k = ids[n["id"]]
                was, there = old.get(k) or {}, here.get(k)
                if was.get("note"):                      # changed in Zotero: here as well, except what was changed here
                    seen = was.get("there") or was["note"]
                    other = {f: n[f] for f in FIELDS if n[f] != seen.get(f)}
                    for f in other if there else ():
                        if there.get(f) == was["note"].get(f):
                            there[f] = n[f]
                    new[k] = _agreed(new[k]["on"], {**was["note"], **other}, new[k]["note"])
                elif not there:
                    notes.append(n)
            for k, v in new.items():
                text = _lines(text, (old.get(k) or {}).get("lines") or [], v.get("lines") or [])
                keep[k] = v
            for k, v in old.items():                     # deleted in Zotero (not: with its PDF or the whole entry)
                d = self.items.get(k)
                if k in new or (d and not d.get("deleted")) or not again or not there_still.get(v.get("on"), self.alive_here(v.get("on"))):
                    continue
                there = here.get(k)
                if there and v.get("note") and all(there.get(f) == v["note"].get(f) for f in FIELDS):
                    notes.remove(there)
                text = _lines(text, v.get("lines") or [], [])
                del keep[k]
            changed = notes != library.notes(key) or text != bullets
            if changed:
                at = library.info(key).get("modified")
                if notes != library.notes(key):
                    library.save_notes(key, notes)
                if text != bullets:
                    library.save_general(key, text)
                # (as old as they are in Zotero: the papers you worked on last stay first on the notes page)
                library.update(key, modified=max([at or 0, *(_time({"dateAdded": d.get("dateModified")}) for d in mine)]) or time.time())
            if keep != old:
                library._write(file, {**had, "notes": keep})
        if changed:
            self.papers[key] = library.info(key)
            STATUS.update(notes=STATUS["notes"] + 1, noted=[*STATUS["noted"], key][-200:])
        return True

    # ---- notes and highlights: from here to Zotero
    @staticmethod
    def mark(key: str, n: dict) -> str:
        """The key a note here has in Zotero: that of the highlight it came from, or one made from its own id."""
        i = str(n.get("id") or "")
        return i[1:].upper() if re.fullmatch(r"z[2-9a-z]{8}", i) else _key("mark", f"{key}:{i}")

    def by_mark(self, key: str, notes: list) -> dict[str, dict]:
        out: dict[str, dict] = {}
        for n in notes:
            if isinstance(n, dict):
                k = self.mark(key, n)
                if k not in out or str(out[k].get("id")) == "z" + k.lower():
                    out[k] = n
        return out

    def written(self, key: str, had: dict) -> tuple[list[dict], list[str]] | None:
        """The notes and lines here. None: a file that was there can't be read (a cloud folder that is still busy)."""
        got = []
        for name, default, part in (("notes.json", [], "marks"), ("general.json", {}, "lines")):
            try:
                got.append(json.loads((library.paper_dir(key) / name).read_text(encoding="utf-8")))
            except FileNotFoundError:
                if had.get(part):
                    return None
                got.append(default)
            except (OSError, ValueError):
                return None
        notes = [n for n in library.notes(key) if isinstance(n, dict) and n.get("id") and n.get("rects") and (n.get("text") or "").strip()]
        return notes, [x for x in map(_plain, library.general(key)) if x]

    def stamp(self, key: str) -> list | None:
        """When the paper's notes were last changed. None: it has none."""
        out = []
        for name in ("notes.json", "general.json"):
            try:
                st = (library.paper_dir(key) / name).stat()
                out.append([st.st_mtime_ns, st.st_size])
            except OSError:
                out.append(None)
        return out if any(out) else None

    def to_send(self, kids: dict[str, list[dict]]):
        """The papers whose notes may go over: (paper, entry, the attachment there that is the paper's PDF or None)."""
        for item, key in self.pairs.items():
            if key in self.papers and self.alive_here(item) and not self.rests(self.folder(self.papers[key])) and self.stamp(key):
                pdfs = kids.get(item, [])
                mine = (self.papers[key].get("zotero") or {}).get("att")
                att = next((a["key"] for a in sorted(pdfs, key=lambda a: a["key"] != mine) if self.same_pdf(key, a)), None)
                yield key, item, None if self.papers[key].get("nopdf") else att

    def kids(self) -> dict[str, list[dict]]:
        """The PDFs of every entry."""
        out: dict[str, list[dict]] = {}
        for d in self.items.values():
            if d["itemType"] == "attachment" and d.get("parentItem"):
                out.setdefault(d["parentItem"], []).append(d)
        return {k: _pdfs({d["key"]: d for d in v}, k) for k, v in out.items()}

    def plan_notes(self, key: str, att: str | None, had: dict) -> dict | None:
        """What is to be done in Zotero so that it has the paper's notes as they are here. had: what this computer saw
        here at the last look, {"marks": [keys], "lines": [...]}. Changes nothing."""
        mine = self.written(key, had)
        if mine is None:
            return None
        notes, now = mine
        base = library._read(library.paper_dir(key) / "zotero.json", {}).get("notes") or {}
        pages = self.papers[key].get("pages")
        p: dict = {"new": [], "edit": [], "bin": [], "left": 0, "lines": {}, "add": [], "base": base, "now": now, "marks": []}
        here = self.by_mark(key, notes)
        for k, n in here.items():
            there, b = self.alive_here(k), base.get(k) or {}
            if there:
                was = b.get("note") or {}
                fields = [f for f in ("text", "color") if n.get(f) != was.get(f)]
                p["marks"].append(k)
                if fields and (was or self.items[k].get("annotationType")):
                    p["edit"].append((k, n, fields))
            elif b and self.alive_here(b.get("on")):     # (deleted there: that is for the other way to settle)
                continue
            elif att and all(not pages or r[0] < pages for r in n["rects"]):
                p["new"].append((k, n))
            else:
                p["left"] += 1
        p["bin"] = [k for k in had.get("marks") or [] if k not in here and k in base and self.alive_here(k)]
        # the lines of the paper notes: whose they are, and what became of them
        owners = {k: v["lines"] for k, v in base.items() if v.get("lines") and self.alive_here(k)}
        theirs = {x for v in owners.values() for x in v}
        fresh = [x for x in dict.fromkeys(now) if x not in theirs and not any(x in (v.get("lines") or []) for v in base.values())]
        prev, became = had.get("lines") or [], {}
        for tag, a, b, c, d in difflib.SequenceMatcher(None, prev, now, autojunk=False).get_opcodes() if prev != now else []:
            gone = [x for x in prev[a:b] if x in theirs and x not in now] if tag in ("delete", "replace") else []
            new = [y for y in now[c:d] if y in fresh]
            for x in gone:
                close = lambda y: difflib.SequenceMatcher(None, x, y).ratio()          # noqa: E731
                y = max(new, key=close, default=None)
                y = y if y and (len(gone) == len(new) == 1 or close(y) > 0.5) else None
                if y:
                    new.remove(y)
                became[x] = y
        own = next((k for k in owners if zotero._bullets(self.items[k].get("note"))[:1] == [TITLE]), _key("note", key))
        for k, v in owners.items():
            d = self.items[k]
            for x in v:
                if x not in became:
                    continue
                y = became[x]
                if d["itemType"] == "note":
                    p["lines"].setdefault(k, []).append((x, y))
                elif y is None:
                    p["bin"].append(k)
                else:                                    # a highlight that is a line here: what is written on it
                    m = _mark(d)
                    head = zotero._mark_line({**m, "text": ""}) or (f"p. {m['page']}:" if m["page"] else "")
                    says = y[len(head):].removeprefix(" –").strip() if head and y.startswith(head) else None
                    if says is None:
                        continue
                    p["edit"].append((k, {"text": says, "line": y}, ["line"]))
                if y in fresh:
                    fresh.remove(y)
        for y in fresh:
            i = now.index(y)
            p["add"].append((y, now[i - 1] if i else None))
        p["own"] = own
        return p

    def notes_there(self) -> None:
        if not self.o["notes_send"]:
            return
        had, kids = dict(self.s.get("here") or {}), self.kids()
        was = dict(had)
        try:
            for key, item, att in list(self.to_send(kids)):
                at = [self.stamp(key), att]
                new = max(x[0] for x in at[0] if x) / 1e9
                if at == (had.get(key) or {}).get("at") or 0 <= time.time() - new < QUIET:
                    continue
                if not self.go_on():
                    return
                now = self.one(f"notes:{key}", self.papers[key].get("title"), lambda: self.send_notes(key, item, att, had.get(key) or {}))
                if now:
                    had[key] = {**now, "at": at}
        finally:
            had = {k: v for k, v in had.items() if k in self.papers}
            if had != was:
                _change(here=had)

    def again(self, k: str) -> dict:
        """An item as Zotero has it now."""
        r = self.z.call("GET", f"{ME}items/{k}")
        if r.status_code != 200:
            raise OSError("Zotero did not take a note.")
        self.items[k] = {**r.json()["data"], "file": None}
        return self.items[k]

    def send_notes(self, key: str, item: str, att: str | None, had: dict) -> dict | None:
        p = self.plan_notes(key, att, had)
        if p is None:
            return None
        base, put = p["base"], {}                        # put: what both sides have from now on (None: nothing any more)
        try:
            pdf = library.pdf_path(key).read_bytes() if p["new"] or any(f != ["line"] for *_, f in p["edit"]) else None
            for k, n in p["new"]:
                self.new_mark(k, n, att, pdf)
                put[k] = self.both(k, n, pdf, {})
            for k, n, fields in p["edit"]:
                self.z.patch(k, {**({"annotationComment": _comment_of(n)} if {"text", "line"} & set(fields) else {}),
                                 **({"annotationColor": _colour_of(n)} if "color" in fields else {})})
                d = self.again(k)
                put[k] = {"on": d["parentItem"], "lines": [n["line"]]} if "line" in fields else self.both(k, n, pdf, base.get(k) or {}, fields)
            for k in dict.fromkeys(p["bin"]):
                self.z.patch(k, {"deleted": 1})
                self.items[k]["deleted"] = True
                put[k] = None
            own = p["own"]
            for k in {**p["lines"], **({own: 1} if p["add"] else {})}:
                put[k] = self.edit_note(k, item, p["lines"].get(k) or [], p["add"] if k == own else [], (base.get(k) or {}).get("lines") or [])
        finally:
            if put:
                file = library.paper_dir(key) / "zotero.json"
                with library._lock:
                    d = library._read(file, {})
                    notes = {**(d.get("notes") or {}), **put}
                    library._write(file, {**d, "notes": {k: v for k, v in notes.items() if v}})
                STATUS["wrote"] += len([k for k in put if k != p["own"]]) + (len(p["add"]) if put.get(p["own"]) else 0)
        return {"marks": [k for k in {**dict.fromkeys(p["marks"]), **put} if k not in p["lines"] and (put.get(k, base.get(k)) or {}).get("note")],
                "lines": p["now"]}

    def both(self, k: str, n: dict, pdf: bytes, was: dict, fields: list[str] | None = None) -> dict:
        """What is agreed on a highlight, after these fields of it went over (none: all of it)."""
        d = self.again(k)
        placed, _ = zotero._as_notes([_mark(d)], pdf)
        if not placed:
            raise OSError("Zotero did not take a highlight as it is here.")
        there, here = {f: placed[0][f] for f in FIELDS}, {f: n.get(f) for f in FIELDS}
        if fields and was.get("note"):                   # (the others may have been changed there just now)
            here = {**was["note"], **{f: here[f] for f in fields}}
            there = {**(was.get("there") or was["note"]), **{f: there[f] for f in fields}}
        return _agreed(d["parentItem"], here, there)

    def new_mark(self, k: str, n: dict, att: str, pdf: bytes) -> None:
        with zotero.pymupdf.open(stream=pdf, filetype="pdf") as doc:
            at = zotero._position(n["rects"], doc)
            page, r = doc[at["pageIndex"]], n["rects"][0]
            words, before = page.get_text("words", sort=False), 0
            for x0, y0, x1, y1, w, *_ in words:          # (Zotero lists them in the order of the text)
                if x1 > r[1] and x0 < r[3] and y1 > r[2] and y0 < r[4]:
                    break
                before += len(w) + 1
            label = page.get_label() or str(at["pageIndex"] + 1)
        box = bool(n.get("box"))
        body = {"parentItem": att, "annotationType": "image" if box else "highlight", "annotationComment": _comment_of(n),
                "annotationColor": _colour_of(n), "annotationPageLabel": label, "annotationPosition": json.dumps(at, separators=(",", ":")),
                "annotationSortIndex": f"{at['pageIndex']:05d}|{min(before, 999999):06d}|{max(0, int(r[2])):05d}",
                **({} if box else {"annotationText": _plain(n.get("quote") or "")})}
        if self.z.make("items", {"key": k, "version": 0, "itemType": "annotation", **body}) is None:
            self.z.patch(k, {"deleted": 0, "parentItem": att, "annotationComment": body["annotationComment"], "annotationColor": body["annotationColor"]})

    def edit_note(self, k: str, item: str, changes: list, add: list, lines: list[str]) -> dict | None:
        """Lines of a note in Zotero, changed as they were here. Returns what is agreed on it."""
        want = [x for x in (dict(changes).get(x, x) for x in lines) if x]

        def text(note: str) -> str:
            for x, y in changes:
                note = _drop(note, x) if y is None else _reword(note, x, y)
            for y, after in add:
                note = _add(note, y, after)
            return note
        want += [y for y, _ in add]
        if k not in self.items or self.items[k].get("deleted"):     # the one with the lines from here, for the first time or again
            body = {"note": text(""), "parentItem": item}
            want = [y for y, _ in add]
            if self.z.make("items", {"key": k, "version": 0, "itemType": "note", **body}) is None:
                self.z.patch(k, {**body, "deleted": 0})
        else:
            self.z.patch(k, lambda d: {"note": text(d.get("note") or "")})
        d = self.again(k)
        there = _own_lines(d.get("note"))
        if not there and "<img" not in (d.get("note") or ""):
            self.z.patch(k, {"deleted": 1})
            self.items[k]["deleted"] = True
            return None
        return {"on": d.get("parentItem") or item, "lines": [x for x in there if x in want]}

    def unsent(self) -> dict:
        """How many notes would go over if that were on."""
        n = {"marks": 0, "lines": 0, "edits": 0, "papers": 0, "left": 0}
        for key, _, att in self.to_send(self.kids()):
            p = self.plan_notes(key, att, {})
            if p:
                n["marks"] += len(p["new"])
                n["lines"] += len(p["add"])
                n["edits"] += len(p["edit"])
                n["left"] += p["left"]
                n["papers"] += bool(p["new"] or p["add"] or p["edit"])
        return n

    # ---- which entry a paper is
    def pair(self, key: str, item: str) -> None:
        had = library.info(key).get("zotero") or {}
        if had.get("item") != item:                      # (a link belongs to its entry)
            library._add_info(key, zotero={"item": item})
        self.papers[key] = library.info(key)
        self.pairs[item] = key
        self.seen[item] = key
        _change(seen=self.seen)

    def other(self, key: str, item: str) -> bool:
        """Whether the paper has an entry already that is another one than this (it is in Zotero twice)."""
        had = (library.info(key).get("zotero") or {}).get("item")
        return bool(had and had != item and had in self.items and not self.items[had].get("deleted"))

    def entries(self) -> library._Index:
        """The entries that are no paper's yet, to be found by arXiv ID or title."""
        out = []
        for k, d in self.items.items():
            if _is_entry(d) and k not in self.seen:
                about = zotero.describe(d, _people(d))
                out.append({"key": k, "title": about["title"], "arxiv": about["arxiv"]})
        return library._Index(out)

    def index(self, side: str) -> library._Index:
        if side not in self._ix:
            self._ix[side] = self.entries() if side == "there" else library._Index(
                [{"key": k, "title": i.get("title"), "arxiv": i.get("arxiv"), "ref_key": i.get("ref_key")} for k, i in self.papers.items()])
        return self._ix[side]

    # ---- the link to its PDF
    def link(self, key: str) -> None:
        i = library.info(key)
        pair, path = i.get("zotero") or {}, library.pdf_path(key)
        item = self.items.get(pair.get("item"))
        if path is None or not pair.get("item") or (item is not None and item.get("deleted")):
            return
        rel = library.info(key).get("pdf")
        if pair.get("att"):
            if pair.get("rel") != rel or self.moved:
                there = self.items.get(pair["att"]) or {}
                if not there.get("deleted"):
                    self.z.patch(pair["att"], {"path": str(path)})
                library._add_info(key, zotero={**pair, "rel": rel})
            return
        if pair.get("rel") == rel:                       # looked at before: no link wanted (see below)
            return
        if not self.o["links"]:                          # (its links are kept right, but there are no new ones)
            return
        kids = _pdfs(self.items, pair["item"])
        att = next((d["key"] for d in kids if d.get("linkMode") == "linked_file" and d["file"] and library._same(d["file"], path)), None)
        stored = [d for d in kids if d.get("linkMode") in STORED]
        fresh = pair["item"] not in self.old
        if not att and kids and not fresh:             # an entry from before the sync, with a PDF of its own: left as it is
            library._add_info(key, zotero={**pair, "rel": rel})
            return
        if not att:
            att = _key("pdf", key)
            made = self.z.make("items", {"key": att, "version": 0, "itemType": "attachment", "linkMode": "linked_file",
                                         "parentItem": pair["item"], "title": "PDF", "contentType": "application/pdf", "path": str(path)})
            if made is None and not self.z.patch(att, {"path": str(path)}):
                return
        library._add_info(key, zotero={**pair, "att": att, "rel": rel})
        for d in stored:
            if fresh:
                self.once(key, path, att, d)

    def once(self, key: str, path: Path, att: str, stored: dict) -> None:
        """Zotero's own copy of a PDF goes into its bin, now that the entry has the link: only if it is the very same file."""
        if not _sha(path) == key == _sha(stored["file"]) or self.cited(stored["key"]):
            return
        r = self.z.call("GET", f"{ME}items/{att}/file/view/url")
        if r.status_code != 200 or not library._same(Path(url2pathname(urlparse(r.text.strip()).path)), path):
            return
        r = self.z.call("GET", ME + "items?itemType=annotation", timeout=300)
        marks = [e["key"] for e in r.json() if e["data"].get("parentItem") == stored["key"]] if r.status_code == 200 else None
        if marks is None:
            return
        _change(swapped={**(_state().get("swapped") or {}), stored["key"]: att})
        for m in marks:
            self.z.patch(m, {"parentItem": att})
        self.z.patch(stored["key"], {"deleted": 1})
        stored["deleted"] = True

    def cited(self, att: str) -> bool:
        """Whether a note in Zotero leads to this PDF (a quote with its page): the way would end in the bin."""
        return any(d["itemType"] == "note" and att in (d.get("note") or "") for d in self.items.values())

    def copies(self) -> dict[str, list[dict]]:
        """The PDFs Zotero has saved itself although the very same file is here: entry -> its attachments. (Not those of a
        second entry of a paper: a link there would not follow when the paper is moved.)"""
        out = {}
        for item, key in self.pairs.items():
            if key in self.papers and self.alive_here(item) and not self.papers[key].get("nopdf"):
                same = [d for d in _pdfs(self.items, item) if d.get("linkMode") in STORED and d["file"] and d["file"].is_file()
                        and self.same_pdf(key, d) and not self.cited(d["key"])]
                if same:
                    out[item] = same
        return out

    def replace(self, key: str, item: str) -> int:
        """Zotero's own copies of a paper's PDF become a link to the one here. Returns how many."""
        path = library.pdf_path(key)
        if path is None or _sha(path) != key:
            raise OSError("The PDF in the library folder can't be read, or was changed.")
        pair = library.info(key).get("zotero") or {}
        if pair.get("item") != item:
            return 0
        links = [d for d in _pdfs(self.items, item) if d.get("linkMode") == "linked_file"]
        att = next((d["key"] for d in links if d["key"] == pair.get("att") or (d["file"] and library._same(d["file"], path))), None)
        stored = [d for d in _pdfs(self.items, item) if d.get("linkMode") in STORED]
        if not att:
            att = _key("pdf", key)
            body = {"path": str(path), **{f: d[f] for d in stored[:1] for f in ("tags", "note") if d.get(f)}}
            if self.z.make("items", {"key": att, "version": 0, "itemType": "attachment", "linkMode": "linked_file", "parentItem": item,
                                     "title": "PDF", "contentType": "application/pdf", **body}) is None:
                self.z.patch(att, {**body, "deleted": 0})
        library._add_info(key, zotero={**pair, "att": att, "rel": library.info(key).get("pdf")})
        self.papers[key] = library.info(key)
        for d in stored:
            self.once(key, path, att, d)
        if any(not d.get("deleted") and self.same_pdf(key, d) and not self.cited(d["key"]) for d in stored):
            raise OSError("Zotero did not take the link, so its own copy stays.")
        return sum(1 for d in stored if d.get("deleted"))

    def follow(self) -> None:
        """Highlights made on Zotero's own copy after it went into the bin (it was still open): to the link as well."""
        swapped = self.s.get("swapped") or {}
        for k, d in list(self.items.items()) if swapped else []:
            if d["itemType"] == "annotation" and d.get("parentItem") in swapped and not d.get("deleted"):
                self.z.patch(k, {"parentItem": swapped[d["parentItem"]]})

    # ---- from here to Zotero
    def give(self, key: str, ix) -> bool:
        """Returns whether an entry was made (False: Zotero had the paper)."""
        i = library.info(key)
        if not i:                                        # (deleted just now)
            return False
        item = ix.find(None, i.get("arxiv"), (i.get("title"),))
        made = False
        if not item:
            try:
                abstract = library.details(key)["abstract"]
            except Exception:
                abstract = None
            item = _key("item", key)
            where = self.collection_of(self.folder(i))
            e = self.z.make("items", {"key": item, "version": 0, **entry(i, abstract), "collections": [where] if where else []})
            made = e is not None
            if e:
                self.items[item] = {**e["data"], "file": None}
        self.pair(key, item)
        self.link(key)
        return made

    @staticmethod
    def folder(i: dict) -> str:
        if i.get("nopdf"):
            return i.get("folder") or ""
        rel = i.get("pdf") or ""
        return rel.rsplit("/", 1)[0] if "/" in rel else ""

    def ready(self, i: dict) -> bool:
        if (i.get("zotero") or {}).get("item"):
            return False
        age = time.time() - (i.get("added") or 0)
        raw = not i.get("title") or str(i["title"]).lower().endswith(".pdf")
        return age > UNKNOWN or (age > 10 and i.get("meta_v") == library.META_V and not raw)

    # ---- from Zotero to here
    def take(self, item: str, d: dict, ix) -> bool | None:
        """Returns whether it is a new paper here; None: not yet, its PDF may still come."""
        files = [a for a in _pdfs(self.items, item) if a["file"] and a["file"].is_file()]
        files.sort(key=lambda a: (bool(re.search(r"suppl|appendix", f"{a.get('title')} {a.get('filename')}", re.I)), a.get("dateAdded") or ""))
        data = None
        for a in files:
            data = a["file"].read_bytes()
            pages = zotero._pages(data)
            if pages:
                break
            data = None
        if data is None and (_age(d) < NO_PDF or d["itemType"] not in zotero.PAPERS):
            return None
        p = {**zotero.describe(d, _people(d)), "added": _time(d) or time.time(), "alone": False, "supp": None}
        if not p["title"]:
            return None
        ref = zotero._ref(p)
        rk = resolver.ref_key(ref)
        key, new = library._sha(data) if data else None, False
        if not (key and library.has(key)):
            found = ix.find(rk, p["arxiv"], (p["title"],))
            found = found if found and library.exists(found) else None
            cols = self.collections()
            into = [c for c in self.in_cols(d) if not self.rests_there(c)] or self.in_cols(d)
            inside = max(into, key=lambda c: len(_path(cols, c)), default=None)
            if found and self.other(found, item):
                key = found
            elif found and data and library.waits(found):
                key = library.attach_pdf(found, data, f"{p['title']}.pdf")
            elif found:
                key = found
            elif data:
                zotero._add_paper(key, data, pages, p, rk, self.folder_of(inside) if inside else "")
                new = True
            else:
                known = {"authors": p["authors"], "venue": p["venue"], "year": p["year"]}
                key, new = library.add_waiting(rk, p["title"], "Zotero", self.folder_of(inside) if inside else "", known, ref, doi=p["doi"],
                                               arxiv=p["arxiv"], abstract=p["abstract"])
                self.pair(key, item)
                key = (self.find_pdf(key) or {}).get("key") or key
        if self.other(key, item):                        # the same paper once more: this entry is left alone
            self.seen[item] = key
            _change(seen=self.seen)
            return False
        ix.add(key, p["title"], p["arxiv"], rk)
        self.pair(key, item)
        self.link(key)
        if new:
            STATUS["keys"] = [*STATUS["keys"], key][-20:]        # (for the page: it shows them)
        return new

    # ---- all of it
    def run(self) -> None:
        self.read()
        try:
            self.steps()
        finally:
            places = {k: v for k, v in self.places.items() if k in self.papers}
            used = self.dirs | {f for f, _ in places.values()}
            folders = {k: v for k, v in self.map.items() if v[0] in used}
            if places != self.s.get("places") or folders != self.s.get("folders"):
                _change(places=places, folders=folders)

    def steps(self) -> None:
        self.follow()
        self.collections()
        if self.whole:
            self.skip_in_step()
            self.folders_in_step()
        self.jobs()
        for item in self.new_there():
            d = self.items[item]
            if _age(d) < SETTLE:
                continue
            if not self.go_on():
                return
            new = self.one(item, d.get("title"), lambda: self.take(item, d, self.index("here")))
            STATUS["got"] += bool(new)
        for item, key in list(self.pairs.items()):       # a paper without its PDF, and Zotero has it now
            if self.o["get"] and library.waits(key) and key in self.papers and not self.rests(self.folder(self.papers[key])) and self.go_on():
                f = next((a["file"] for a in _pdfs(self.items, item) if a["file"] and a["file"].is_file()), None)
                if f:
                    self.one(key, self.papers[key].get("title"), lambda: self.late(key, item, f))
        fresh = [k for k in self.new_here() if self.ready(self.papers[k])]
        STATUS["left"] = len(fresh)
        for n, key in enumerate(fresh):
            if not self.go_on():
                return
            STATUS["sent"] += bool(self.one(key, self.papers[key].get("title"), lambda: self.give(key, self.index("there"))))
            STATUS["left"] = len(fresh) - n - 1
        for item, key in list(self.pairs.items()):
            if key in self.papers and self.go_on():
                self.one(key, self.papers[key].get("title"), lambda: self.place(key, item))
        for key in list(self.pairs.values()):            # links to PDFs that were moved, renamed, or came later
            pair, i = (self.papers[key].get("zotero") or {}), self.papers[key]
            if not i.get("nopdf") and (pair.get("rel") != i.get("pdf") or self.moved) and self.go_on():
                self.one(key, i.get("title"), lambda: self.link(key))
        self.notes()
        self.notes_there()
        passed = {k for k in self.passed if (k in self.papers and k not in self.pairs.values()) or (k in self.items and k not in self.seen)}
        if passed != self.passed:
            _change(passed=sorted(passed))
        _change(seen=self.seen, **({} if self.moved and _fails else {"root": str(library.root())}))

    # ---- what differs, and making it alike
    def places_of(self, d: dict) -> list[str]:
        """The folders an entry is in: where its collections are here, or would be."""
        def at(c: str) -> str:
            if c in self.map:
                return self.map[c][0]
            up = self.cols[c].get("parentCollection") or ""
            return (at(up) + "/" if up in self.cols else "") + _named(self.cols[c])
        return [at(c) for c in self.in_cols(d)]

    def tree(self) -> list[dict]:
        """The folders here and the collections that have none here, in one tree, with how many papers each has."""
        n: dict[str, int] = {}
        for i in self.papers.values():
            n[self.folder(i)] = n.get(self.folder(i), 0) + 1
        m: dict[str, int] = {}
        for d in self.items.values():
            if not d.get("parentItem") and _is_entry(d):
                for c in self.in_cols(d) or [""]:
                    m[c] = m.get(c, 0) + 1
        kids: dict[str, list] = {}
        for f in self.dirs:
            kids.setdefault(_up(f), []).append({"id": f, "name": _last(f), "here": n.get(f, 0), "there": sum(m.get(c, 0) for c in self.collections_of(f))})
        for c, d in self.cols.items():
            if c not in self.map:
                up = d.get("parentCollection") or ""
                kids.setdefault(self.map[up][0] if up in self.map else f"#{up}" if up in self.cols else "", []).append(
                    {"id": f"#{c}", "name": d["name"], "here": 0, "there": m.get(c, 0)})
        out = []

        def walk(up: str, depth: int, off: bool) -> None:
            for x in sorted(kids.get(up, []), key=lambda x: x["name"].lower()):
                mine = x["id"] in self.skip or any(f"#{c}" in self.skip for c in self.collections_of(x["id"]))
                out.append({**x, "depth": depth, "off": off or mine, "up": off})
                walk(x["id"], depth + 1, off or mine)
        walk("", 0, False)
        if n.get("") or m.get(""):
            out.append({"id": "", "name": "", "depth": 0, "here": n.get("", 0), "there": m.get("", 0), "off": "" in self.skip, "up": False})
        return out

    def about(self, item: str) -> dict:
        return zotero.describe(self.items[item], _people(self.items[item]))

    def differences(self) -> dict:
        g: dict[str, list[dict]] = {k: [] for k in GROUPS}
        left = other = both = 0
        differ: set[str] = set()
        soon_here, soon_there = set(self.new_here()), set(self.new_there())
        for key, i in self.papers.items():
            here, item = self.folder(i), (i.get("zotero") or {}).get("item")
            row = {"id": key, "title": i.get("title") or key, "key": key}
            d = self.items.get(item) if item else None
            rests = self.rests(here)
            if not d or d.get("deleted"):
                found = None if item else self.index("there").find(None, i.get("arxiv"), (i.get("title"),))
                why = "bin" if d else "gone" if item else "soon" if key in soon_here else "connect" if found else ""
                left += rests
                if not rests:
                    g["here"].append({**row, "here": here, "note": why})
                continue
            both += 1
            row["item"], a, rows = item, self.about(item), {}
            at = self.places_of(d)
            if here not in at and (here or at):
                rows["folder"] = {"here": here, "there": sorted(at)}
            if resolver.norm_title(a["title"]) != resolver.norm_title(i.get("title")):
                rows["title"] = {"here": i.get("title") or "", "there": a["title"]}
            if str(a["year"] or "") != str(i.get("year") or ""):
                rows["year"] = {"here": str(i.get("year") or ""), "there": str(a["year"] or "")}
            mine, there = _venue(i.get("venue")), _venue(a["venue"])
            if there not in (mine, _venue(zotero.describe(entry(i), [])["venue"])):
                rows["venue"] = {"here": mine, "there": there}
            for group, r in rows.items():
                left += rests
                if not rests:
                    differ.add(key)
                    g[group].append({**row, **r})
        for item, d in self.items.items():
            if d.get("parentItem") or not _is_entry(d) or item in self.pairs:
                continue
            a = self.about(item)
            row = {"id": item, "title": a["title"] or "(no title)", "item": item, "there": sorted(self.places_of(d))}
            was = self.seen.get(item)
            twin = was if was in self.papers else None if was else self.index("here").find(None, a["arxiv"], (a["title"],))
            if twin:
                if (self.papers[twin].get("zotero") or {}).get("item") in self.items:
                    g["twice"].append({**row, "key": twin})
            elif d["itemType"] not in zotero.PAPERS and not _pdfs(self.items, item):
                other += 1
            elif self.rests_entry(d):
                left += 1
            else:
                g["there"].append({**row, "note": "deleted" if was else "soon" if item in soon_there else ""})
        for item, same in self.copies().items():
            key = self.pairs[item]
            if self.rests(self.folder(self.papers[key])):
                left += 1
            else:
                g["pdf"].append({"id": item, "title": self.papers[key].get("title") or key, "key": key, "item": item,
                                 "n": len(same), "bytes": sum(d["file"].stat().st_size for d in same)})
        away = sum(1 for item, key in self.pairs.items() if key in self.papers and self.alive_here(item)
                   for d in _pdfs(self.items, item) if d.get("linkMode") in STORED and not (d["file"] and d["file"].is_file()))
        ignore = set(self.s.get("ignore") or [])
        for group, rows in g.items():
            rows.sort(key=lambda r: ((r.get("here") or "").lower() if group == "folder" else "", r["title"].lower()))
            for r in rows:
                r["ignored"] = f"{group}:{r['id']}" in ignore
        entries = sum(1 for d in self.items.values() if not d.get("parentItem") and _is_entry(d))
        return {"groups": g, "papers": len(self.papers), "entries": entries, "both": both, "same": both - len(differ), "left": left,
                "other": other, "away": away, "tree": self.tree(), "notes": self.unsent()}

    def jobs(self) -> None:
        todo = list(self.s.get("jobs") or [])
        if not todo:
            STATUS["jobs"] = 0
            return
        again, n = [], 0
        try:
            for n, (group, act, x) in enumerate(todo):
                STATUS["jobs"] = len(todo) - n + len(again)
                if not self.go_on():
                    return
                tag = f"{group}:{act}:{x}"
                title = (self.papers.get(x) or self.items.get(x) or {}).get("title")
                self.one(tag, title, lambda: self.job(group, act, x))
                if tag in _fails and _fails[tag][0] < 3:
                    again.append([group, act, x])
                else:
                    STATUS["done"] += 1
            n = len(todo)
        finally:
            _change(jobs=[*again, *todo[n:]])
            STATUS["jobs"] = len(again) + len(todo) - n

    def job(self, group: str, act: str, x: str) -> None:
        if group == "here":
            if x in self.papers:
                STATUS["sent"] += self.send(x)
            return
        if group in ("there", "pdf"):
            if not self.alive_here(x):
                return
            if act == "bin":
                self.z.patch(x, {"deleted": 1})
                self.items[x]["deleted"] = True
            elif act == "replace" and x in self.pairs:
                self.replace(self.pairs[x], x)
            elif act == "take":
                self.fetch(x)
            return
        i = self.papers.get(x) or {}
        item = (i.get("zotero") or {}).get("item")
        if not self.alive_here(item):
            return
        d, a = self.items[item], self.about(item)
        if group == "folder":
            here = self.folder(i)
            if act == "there":
                to = self.collection_of(here)
                self.z.patch(item, {"collections": [to] if to else []})
                d["collections"] = [to] if to else []
            else:
                cols = self.in_cols(d)
                to = self.folder_of(max(cols, key=lambda c: len(_path(self.cols, c)))) if cols else ""
                if to != here:
                    library.move(x, to)
                    STATUS["changed"] += 1
                    self.papers[x] = library.info(x)
            self.places[x] = [self.folder(self.papers[x]), self.in_cols(d)]
        elif act == "here":
            if a.get(group):
                library.update(x, **{group: a[group][:300] if group == "title" else a[group]})
                library._invalidate_index()
                STATUS["changed"] += 1
                self.papers[x] = library.info(x)
        else:
            mine = entry(i)
            if group == "title" and i.get("title"):
                new = {"title": i["title"]}
            elif group == "year" and i.get("year"):
                new = {"date": str(i["year"])}
            elif group == "venue" and _venue(i.get("venue")):
                new = {f: mine[f] for f in ("itemType", "proceedingsTitle", "conferenceName", "publicationTitle") if f in mine}
                if mine.get("extra") and mine["extra"] not in (d.get("extra") or ""):
                    new["extra"] = "\n".join(v for v in (d.get("extra"), mine["extra"]) if v)
            else:
                return
            self.z.patch(item, new)

    def send(self, key: str) -> bool:
        """A paper Zotero doesn't have, or not any more. Returns whether an entry was made."""
        item = (library.info(key).get("zotero") or {}).get("item")
        if item and self.items.get(item, {}).get("deleted") and self.z.patch(item, {"deleted": 0}):     # out of Zotero's bin
            self.items[item]["deleted"] = False
            return False
        if item and self.alive(item):
            return False
        if item:                                         # erased there: from the beginning
            library._add_info(key, zotero={})
            self.pairs.pop(item, None)
            self.seen.pop(item, None)
            self.places.pop(key, None)
        return self.give(key, self.index("there"))

    def fetch(self, item: str) -> None:
        """An entry as a paper here; one that was deleted here comes back with its notes."""
        was = self.seen.get(item)
        key = was if was and was not in self.papers and library.restore(was) else None
        if key:
            self.papers[key] = library.info(key)
            self.pair(key, item)
            self.link(key)
        else:
            if was and was not in self.papers:
                self.seen.pop(item)
            self.take(item, self.items[item], self.index("here"))
            key = self.pairs.get(item)
            if not key and item not in self.seen:
                raise OSError("Zotero may still be saving it, or its PDF is not on this computer.")
        if key:
            STATUS["got"] += 1
            STATUS["keys"] = [*(k for k in STATUS["keys"] if k != key), key][-20:]

    def late(self, key: str, item: str, file: Path) -> None:
        data = file.read_bytes()
        if zotero._pages(data):
            real = library.attach_pdf(key, data, file.name)
            self.papers.pop(key, None)
            self.seen = {k: real if v == key else v for k, v in self.seen.items()}
            self.pair(real, item)
            self.link(real)

    def one(self, key: str, title: str | None, do):
        """One paper; when that fails it is tried again, less and less often, and the others go on."""
        n, at, *_ = _fails.get(key, (0, 0.0))
        if n and time.time() - at < min(3600, 30 * 4 ** n):
            return None
        try:
            done = do()
            _fails.pop(key, None)
            return done
        except Problem:
            raise
        except Exception as e:
            traceback.print_exc()
            _fails[key] = (n + 1, time.time(), title or key, str(e) or type(e).__name__)
            return None


def _look(find_pdf) -> None:
    with _busy:
        if not _on():
            STATUS["left"] = 0                           # (why it could not be turned on stays to be read)
            return
        if zotero.running():
            return
        try:
            Look(find_pdf).run()
            STATUS.update(state="ok", text="", last=time.time())
        except Problem as e:
            STATUS.update(state=e.what, text=str(e), left=0)
        except Exception as e:
            traceback.print_exc()
            STATUS.update(state="error", text=str(e) or type(e).__name__, left=0)
        STATUS["failed"] = [{"title": t, "why": why} for _, _, t, why in list(_fails.values())[:20]]


def start(find_pdf) -> None:
    """Look every few seconds, for as long as the app runs (only while it is turned on)."""
    def loop():
        while True:
            _wake.clear()
            _look(find_pdf)
            _wake.wait(EVERY if _on() else None)
    threading.Thread(target=loop, daemon=True).start()


# ---------------------------------------------------------------------------- for the settings page

def status() -> dict:
    s = _state()
    return {**STATUS, "on": bool(s.get("on")), "since": s.get("since"), "backup": s.get("backup"),
            "opts": {**OPTS, **(s.get("opts") or {})}}


def check() -> dict:
    """While the sync is off and the settings are open: whether Zotero could be synced with now, so that the page can
    say what is missing, and that it is there. Changes nothing, and Zotero asks nothing."""
    before = STATUS["state"]
    if _on() or before == "asking":
        return status()
    what, text = "ready", ""
    z = Zotero()
    try:
        z.server = z.hello()
        z.call("GET", ME + "collections?limit=1", timeout=5)
    except Problem as e:
        what, text = e.what, str(e)
    finally:
        z.http.close()
    if STATUS["state"] == before and (what != "ready" or not STATUS["text"] or before in ("closed", "disabled", "old", "slow")):
        STATUS.update(state=what, text=text)
    return status()


def turn_on() -> dict:
    """Ask Zotero for the permission (it shows a dialog) and begin: what is there now is left as it is."""
    if STATUS["state"] == "asking":
        return status()
    before = dict(STATUS)
    STATUS.update(state="asking", text="")
    try:
        with _busy:
            z = Zotero()
            z.server = z.hello()
            z.call("GET", ME + "collections")             # (allowed at all?)
            r = z.call("POST", "local/authorize", {"appName": APP}, timeout=300)
            if r.status_code == 429:
                raise Problem("denied", "Zotero was asked too often. Try again in a minute.")
            d = r.json() if r.status_code == 200 else {}
            if not d.get("key"):
                raise Problem("denied", "The permission was not given in Zotero.")
            if not d.get("remember"):                      # (good for one change only)
                raise Problem("once", "Choose “Always Allow” in Zotero: with “Allow” it would ask again for every single change.")
            s = _state()
            if s.get("on") and s.get("server") == z.server:       # (only the permission was missing)
                _change(key=d["key"])
            else:
                items = _load(z)
                same = s.get("server") == z.server
                _change(on=True, key=d["key"], server=z.server, since=time.time(), root=str(library.root()), jobs=[], passed=[],
                        base=[k for k, d in items.items() if not d.get("parentItem")],
                        places={}, folders={}, notes={}, here={}, seen=s.get("seen") or {} if same else {}, ignore=s.get("ignore") or [] if same else [])
            _fails.clear()
            STATUS.update(state="ok", text="", sent=0, got=0, keys=[], left=0, jobs=0, done=0, failed=[])
    except Problem as e:
        STATUS.update(before, state=e.what, text=str(e))
    except Exception as e:
        traceback.print_exc()
        STATUS.update(before, state="error", text=str(e) or type(e).__name__)
    _wake.set()
    return status()


def turn_off() -> dict:
    _change(on=False)
    STATUS.update(state="off", text="", left=0)
    _wake.set()
    return status()


def look_now() -> None:
    _fails.clear()
    _wake.set()


GROUPS = {"here": ("send",), "there": ("take", "bin"), "folder": ("there", "here"), "title": ("there", "here"),
          "year": ("there", "here"), "venue": ("there", "here"), "pdf": ("replace",), "twice": ()}      # what can be done about each


def _looked() -> Look:
    if not _on():
        raise Problem("off", "The sync is off.")
    look = Look(None)
    look.read()
    r = look.z.call("GET", f"{ME}items?includeTrashed=1&format=keys", timeout=300)
    if r.status_code != 200:
        raise OSError(f"Zotero's library could not be read ({r.status_code}).")
    there = set(r.text.split())
    for k in [k for k in look.items if k not in there]:          # (erased there: nothing tells of it)
        del look.items[k]
    look.collections()
    return look


def compare() -> dict:
    """What differs between the two libraries, and the folders with what is left out."""
    with _mine():
        return _looked().differences()


def choose(opts: dict | None = None, folder: str | None = None, on: bool = True) -> dict:
    """What goes over by itself: some of OPTS, or whether a folder does. What was added while it was off stays as it is."""
    with _mine():
        if (opts or {}).get("notes_send") and not status()["opts"]["notes_send"]:
            # (many notes may go over now; what was deleted here before stays in Zotero)
            _change(backup=str(_backup(_data_dir())), here={})
        look = Look(None)
        look.read_here()
        try:
            look.collections()
            look.read()
        except Problem:                                  # (Zotero is closed: what it had when it was last seen)
            look.cols = look.cols or {}
        before = {*look.new_here(), *look.new_there()}
        look.o = {**look.o, **{k: bool(v) for k, v in (opts or {}).items() if k in OPTS}}
        if folder is not None:
            also = {f"#{c}" for c in look.collections_of(folder)} if folder else set()
            look.skip = look.skip - {folder} - also if on else look.skip | {folder}
        new = {*look.new_here(), *look.new_there()} - before
        _change(opts=look.o, skip=sorted(look.skip), passed=sorted({*(_state().get("passed") or []), *new}))
    return status()


def settle(rows: list[tuple[str, str, str]]) -> dict:
    """[(group, act, id)] of compare(): done one after the other in the next looks. Acts "ignore" and "show" only change
    whether the page lists it."""
    if any(g not in GROUPS or a not in (*GROUPS[g], "ignore", "show") for g, a, _ in rows):
        raise ValueError("Unknown choice.")
    with _mine():
        s = _state()
        if not s.get("on"):
            raise Problem("off", "The sync is off.")
        ignore = set(s.get("ignore") or [])
        ignore |= {f"{g}:{x}" for g, a, x in rows if a == "ignore"}
        ignore -= {f"{g}:{x}" for g, a, x in rows if a != "ignore"}
        todo = [[g, a, x] for g, a, x in rows if a not in ("ignore", "show")]
        theirs = [r for r in todo if r[1] in ("there", "replace", "bin")]
        if len(theirs) > 1 or any(r[1] == "replace" for r in theirs):
            _change(backup=str(_backup(_data_dir())))
        chosen = {(g, x) for g, _, x in todo}            # (chosen anew: the last word counts)
        jobs = [*(r for r in s.get("jobs") or [] if (r[0], r[2]) not in chosen), *todo]
        for tag in [t for t in _fails if t.count(":") >= 2]:
            _fails.pop(tag)
        _change(jobs=jobs, ignore=sorted(ignore))
        STATUS["jobs"] = len(jobs)
    return status()


def _data_dir() -> Path:
    """The folder of the Zotero that is open (<data>/storage/<key>/<file>)."""
    look = _looked()
    for d in look.items.values():
        if d.get("linkMode") in STORED and d.get("file") and (d["file"].parents[2] / "zotero.sqlite").is_file():
            return d["file"].parents[2]
    d = zotero.data_dir()
    if not d:
        raise OSError("Zotero's database was not found for a backup, so nothing was changed.")
    return d


def _backup(data: Path) -> Path:
    """A copy of Zotero's database, as it is now, on this computer. Checked: it can be opened and is whole."""
    to = resolver.CACHE_DIR / "zotero-backup" / time.strftime("%Y-%m-%d %H-%M-%S")
    to.mkdir(parents=True, exist_ok=True)
    for _ in range(4):                                   # (Zotero may be writing: then once more)
        for name in ("zotero.sqlite", "zotero.sqlite-journal", "zotero.sqlite-wal"):
            (to / name).unlink(missing_ok=True)
            if (data / name).is_file():
                shutil.copyfile(data / name, to / name)
        try:
            db = sqlite3.connect(to / "zotero.sqlite")
            try:
                db.execute("PRAGMA journal_mode=DELETE").fetchone()      # (all in the one file)
                if db.execute("PRAGMA quick_check").fetchone()[0] == "ok" and db.execute("SELECT count(*) FROM items").fetchone()[0]:
                    for old in sorted(p for p in to.parent.iterdir() if p.is_dir())[:-BACKUPS]:
                        shutil.rmtree(old, ignore_errors=True)
                    return to / "zotero.sqlite"
            finally:
                db.close()
        except sqlite3.Error:
            pass
        time.sleep(1)
    shutil.rmtree(to, ignore_errors=True)
    raise OSError("Zotero's database could not be copied, so nothing was changed.")
