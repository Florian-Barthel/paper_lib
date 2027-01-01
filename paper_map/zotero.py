"""Import from Zotero: its papers with their PDFs, its collections as folders, and the notes and highlights.

Zotero keeps everything in its data folder (~/Zotero unless changed in its settings): zotero.sqlite, and each
attached file in storage/<attachment key>/. The database is only read, from a copy, since Zotero locks its own
while it runs; nothing in Zotero is changed and the PDFs are copied.

What differs from Zotero:
- A paper can be in several collections there but is a file in one folder here: it goes into the deepest of them.
- A PDF Zotero knows but never downloaded to this computer (it can fetch files only when they are opened) is
  looked for online; if there is none, the paper is saved without its PDF (see library.py).
- A paper that is in the library already (same PDF, arXiv ID or title) stays where it is and only gets the notes.
- Highlights go on the page if the paper here is the very PDF they were made in, else into the paper notes.

Importing again adds only what is missing, so an import that was stopped can be started again.
"""
from __future__ import annotations

import calendar
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
import threading
import time
import traceback
import unicodedata
from html import unescape
from pathlib import Path

import pymupdf

from . import library, resolver
from .pdfparse import _plain_math, parse_pdf
from .venues import short_venue, venue_from_text

LOOSE = "0"              # the id of "in no collection" (a group library's is its own id, "L<number>")
NOT_ITEMS = ("attachment", "note", "annotation")
# without a PDF, only these are papers worth keeping (not web pages, videos, software, ...)
PAPERS = {"journalArticle", "conferencePaper", "preprint", "bookSection", "book", "thesis", "report", "manuscript"}
COLOURS = {"#ffd400": "yellow", "#ff6666": "red", "#5fb236": "green", "#2ea8e5": "blue", "#a28ae5": "purple",
           "#e56eee": "pink", "#f19837": "orange", "#aaaaaa": "gray", "#15aabf": "teal"}    # (Zotero itself has no teal)
HIGHLIGHT, STICKY, IMAGE, INK, UNDERLINE, TEXT = range(1, 7)
NO_TEXT = ("Highlight", "Marked area")


# ---------------------------------------------------------------------------- where Zotero keeps its data

def _prefs() -> list[dict]:
    """The settings of each Zotero profile on this computer that matter here."""
    home = Path.home()
    if sys.platform == "darwin":
        bases = [home / "Library/Application Support/Zotero/Profiles"]
    elif sys.platform == "win32":
        bases = [Path(os.environ.get("APPDATA") or home / "AppData/Roaming") / "Zotero/Zotero/Profiles"]
    else:
        bases = [home / ".zotero/zotero", home / "snap/zotero-snap/common/.zotero/zotero",
                 home / ".var/app/org.zotero.Zotero/.zotero/zotero"]
    out = []
    for base in bases:
        for f in sorted(base.glob("*/prefs.js")) if base.is_dir() else []:
            try:
                text = f.read_text(encoding="utf-8", errors="ignore")
            except OSError:
                continue
            d = {}
            for name, value in re.findall(r'user_pref\("extensions\.zotero\.(dataDir|baseAttachmentPath)", (".*")\);', text):
                try:
                    d[name] = json.loads(value)
                except ValueError:
                    pass
            out.append(d)
    return out


def data_dir() -> Path | None:
    """Zotero's data folder on this computer, if it is found."""
    home = Path.home()
    for d in [*(p["dataDir"] for p in _prefs() if p.get("dataDir")), home / "Zotero",
              home / "snap/zotero-snap/common/Zotero", home / ".var/app/org.zotero.Zotero/data/zotero"]:
        if (Path(d) / "zotero.sqlite").is_file():
            return Path(d)
    return None


# ---------------------------------------------------------------------------- reading it

def _text(html: str | None) -> str:
    return re.sub(r"\s+", " ", unescape(re.sub(r"<[^>]+>", "", html or ""))).strip()


def _comment(text: str | None) -> str:
    """What was written on a highlight: plain text with its lines, in which Zotero only knows these four tags."""
    lines = unescape(re.sub(r"</?(?:b|i|sub|sup)>", "", text or "")).splitlines()
    return "\n".join(re.sub(r"\s+", " ", x).strip() for x in lines).strip()


def _bullets(html: str | None) -> list[str]:
    """A Zotero note (HTML) as bullet points: one per paragraph, list item, heading, ..."""
    lines = re.sub(r"<br\s*/?>|</(?:p|li|h\d|div|tr|blockquote|pre)>|<(?:ul|ol)\b[^>]*>", "\n", html or "", flags=re.I)
    return [t for t in (_text(x) for x in lines.split("\n")) if t]


def _stamp(t: str | None) -> float | None:
    try:
        return float(calendar.timegm(time.strptime((t or "")[:19], "%Y-%m-%d %H:%M:%S")))
    except ValueError:
        return None


def _arxiv(f: dict) -> str | None:
    for text in (f.get("archiveID"), f.get("extra"), f.get("DOI"), f.get("url"), f.get("publicationTitle")):
        m = re.search(r"arxiv(?:\.org/(?:abs|pdf|html)/|[.:]\s*)(\d{4}\.\d{4,5})", text or "", re.I)
        if m:
            return m.group(1)
    return None


def _file(d: Path, bases: list[str], key: str, mode: int, path: str | None) -> Path | None:
    """Where an attached file should be."""
    if not path:
        return None
    if path.startswith("storage:"):
        return d / "storage" / key / path[8:]
    if path.startswith("attachments:"):                 # linked, relative to a folder set in Zotero
        return next((p for p in (Path(b) / path[12:] for b in bases) if p.is_file()), None)
    return Path(path) if mode == 2 else None


def read(where: str | Path) -> dict:
    """What is in a Zotero data folder: {"dir", "collections": [{id, name, parent}], "papers": [...], "other"}.
    A group library is a collection too (id "L<number>") that holds the group's collections."""
    d = Path(where).expanduser()
    if d.name == "zotero.sqlite":
        d = d.parent
    if not (d / "zotero.sqlite").is_file():
        raise ValueError("There is no Zotero library in this folder (it has no file zotero.sqlite).")
    with tempfile.TemporaryDirectory(prefix="paper-lib-zotero-") as tmp:
        # with its journal: a change Zotero is in the middle of writing is then taken back in the copy
        for name in ("zotero.sqlite", "zotero.sqlite-journal", "zotero.sqlite-wal"):
            if (d / name).is_file():
                shutil.copyfile(d / name, Path(tmp) / name)
        db = sqlite3.connect(Path(tmp) / "zotero.sqlite")
        try:
            return _read_db(db, d)
        except sqlite3.Error as e:
            raise ValueError(f"Could not read the Zotero library: {e}")
        finally:
            db.close()


def _title(f: dict) -> str:
    return _plain_math(re.sub(r"\$?\s*\^\{?\\circ\}?\s*\$?", "°", _text(f.get("title"))))


def describe(f: dict, who: list[tuple[str, str, str]]) -> dict:
    """What Zotero knows about a paper, as the library keeps it. f: its fields; who: its people
    (name, last name, role)."""
    authors = [p for p in who if p[2] == "author"] or who
    year = re.search(r"(?<!\d)(?:1[89]|20)\d\d(?!\d)", f.get("date") or "")
    aid = _arxiv(f)
    where = [f.get(k) for k in ("proceedingsTitle", "conferenceName", "publicationTitle", "bookTitle", "journalAbbreviation")]
    where = [w for w in where if w]
    venue = next((v for v in map(venue_from_text, where) if v), None) or (short_venue(where[0]) if where else None)
    return {"title": _title(f), "authors": [p[0] for p in authors if p[0]], "first_author": authors[0][1] if authors else None,
            "year": int(year.group()) if year else None, "venue": venue or ("arXiv" if aid else None),
            "arxiv": aid, "doi": f.get("DOI"), "abstract": _text(f.get("abstractNote")) or None}


def _read_db(db: sqlite3.Connection, d: Path) -> dict:
    tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    bases = [p["baseAttachmentPath"] for p in _prefs() if p.get("baseAttachmentPath")]
    gone = {r[0] for r in db.execute("SELECT itemID FROM deletedItems")}
    groups = dict(db.execute("SELECT libraryID, name FROM groups")) if "groups" in tables else {}
    own = {r[0] for r in db.execute("SELECT libraryID FROM libraries WHERE type = 'user'")}

    # collections (without those in Zotero's bin and what is in them; a group with nothing in it is left out)
    binned = {r[0] for r in db.execute("SELECT collectionID FROM deletedCollections")} if "deletedCollections" in tables else set()
    rows = {c: (name, parent, lib) for c, name, parent, lib in db.execute(
        "SELECT collectionID, collectionName, parentCollectionID, libraryID FROM collections") if lib in own or lib in groups}

    def kept(c):
        while c is not None:
            if c in binned or c not in rows:
                return False
            c = rows[c][1]
        return True
    used = {r[0] for r in db.execute("SELECT libraryID FROM items UNION SELECT libraryID FROM collections")}
    cols = [{"id": f"L{lib}", "name": name, "parent": ""} for lib, name in groups.items() if lib in used]
    cols += [{"id": str(c), "name": name, "parent": str(parent) if parent else f"L{lib}" if lib in groups else ""}
             for c, (name, parent, lib) in rows.items() if kept(c)]
    known = {c["id"] for c in cols}

    items = {i: {"type": t, "lib": lib, "key": k, "added": _stamp(added)} for i, t, lib, k, added in db.execute(
        "SELECT itemID, typeName, libraryID, key, dateAdded FROM items JOIN itemTypes USING (itemTypeID)")
        if i not in gone and (lib in own or lib in groups)}
    fields: dict[int, dict] = {}
    for i, name, value in db.execute("SELECT itemID, fieldName, value FROM itemData JOIN fields USING (fieldID)"
                                     " JOIN itemDataValues USING (valueID)"):
        fields.setdefault(i, {})[name] = str(value)
    people: dict[int, list] = {}
    for i, first, last, role in db.execute(
            "SELECT itemID, firstName, lastName, creatorType FROM itemCreators JOIN creators USING (creatorID)"
            " JOIN creatorTypes USING (creatorTypeID) ORDER BY itemID, orderIndex"):
        people.setdefault(i, []).append((f"{first or ''} {last or ''}".strip(), last or "", role))
    member: dict[int, list[str]] = {}
    for i, c in db.execute("SELECT itemID, collectionID FROM collectionItems"):
        if str(c) in known:
            member.setdefault(i, []).append(str(c))

    notes: dict[int, list[str]] = {}
    for i, parent, note in db.execute("SELECT itemID, parentItemID, note FROM itemNotes WHERE parentItemID IS NOT NULL"):
        if i in items:
            notes.setdefault(parent, []).append(note or "")
    marks: dict[int, list[dict]] = {}
    if "itemAnnotations" in tables:
        # (isExternal: made in another program and saved in the PDF itself, so it shows on the page anyway)
        for i, parent, kind, text, comment, colour, page, position in db.execute(
                "SELECT itemID, parentItemID, type, text, comment, color, pageLabel, position FROM itemAnnotations"
                " WHERE NOT isExternal ORDER BY parentItemID, sortIndex"):
            if i in items:
                marks.setdefault(parent, []).append({
                    "id": "z" + items[i]["key"].lower(), "kind": kind, "quote": (text or "").strip(),
                    "text": _comment(comment), "colour": COLOURS.get((colour or "").lower(), "yellow"),
                    "page": page, "position": position, "added": items[i]["added"]})
    files: dict[int, list[dict]] = {}
    for i, parent, mode, kind, path in db.execute(
            "SELECT itemID, parentItemID, linkMode, contentType, path FROM itemAttachments"):
        if i not in items or mode == 3 or not (kind == "application/pdf" or (path or "").lower().endswith(".pdf")):
            continue
        p = _file(d, bases, items[i]["key"], mode, path)
        name = f"{fields.get(i, {}).get('title') or ''} {re.split(r'[/:]', path or '')[-1]}"
        files.setdefault(parent or i, []).append({
            "id": i, "path": p if p and p.is_file() else None, "added": items[i]["added"] or 0,
            "supp": bool(re.search(r"suppl|appendix", name, re.I))})

    papers, other = [], 0
    for i, it in items.items():
        alone = it["type"] == "attachment" and i in files and files[i][0]["id"] == i       # a PDF without an entry
        if it["type"] in NOT_ITEMS and not alone:
            continue
        f = fields.get(i, {})
        pdfs = sorted(files.get(i, []), key=lambda a: (a["supp"], a["path"] is None, a["added"]))
        about = describe(f, people.get(i, []))
        title, aid = about["title"], about["arxiv"]
        if alone:
            title = re.sub(r"\.pdf$", "", title, flags=re.I)
        if not title or not pdfs and it["type"] not in PAPERS:
            other += 1
            continue
        main = pdfs[0] if pdfs else None
        supp = next((a for a in pdfs[1:] if a["supp"] and a["path"]), None)
        bullets = [b for n in notes.get(i, []) for b in _bullets(n)
                   if not (aid and re.match(r"\s*Comment:", _text(n)))]    # arXiv's own remark, which Zotero adds as a note
        papers.append({
            **about, "title": title, "added": it["added"],
            "collections": member.get(i) or [f"L{it['lib']}" if it["lib"] in groups else LOOSE],
            "pdf": main["path"] if main else None, "supp": supp["path"] if supp else None, "alone": alone,
            "bullets": bullets, "marks": marks.get(main["id"], []) if main else [],
            "marks_else": [m for a in pdfs[1:] for m in marks.get(a["id"], [])]})
    papers.sort(key=lambda p: p["added"] or 0)
    return {"dir": str(d), "collections": cols, "papers": papers, "other": other}


# ---------------------------------------------------------------------------- what an import would do

def _ref(p: dict) -> dict:
    """A paper of Zotero, as a cited paper is described (for the lookups, and to recognise it)."""
    return {"title": p["title"], "raw": p["title"], "arxiv": p["arxiv"], "year": p["year"], "venue": p["venue"],
            "first_author": p["first_author"], "authors": ", ".join(p["authors"]) or None}


def _find(ix, p: dict) -> str | None:
    return ix.find(resolver.ref_key(_ref(p)), p["arxiv"], (p["title"],))


def _unfinished(key: str) -> bool:
    """A paper of an import that was stopped before its PDF was looked for."""
    i = library.info(key)
    return bool(i.get("nopdf") and i.get("source") == "Zotero" and not i.get("pdf_checked"))


def overview(where: str | None) -> dict:
    """For the settings page: the collections, and per paper just what the counts there need."""
    d = Path(where).expanduser() if where else data_dir()
    if d is None:
        return {"found": False}
    z = read(d)
    ix = library._Index(library.listing()["papers"])

    def have(p: dict) -> bool:                  # (not one that still gets its PDF)
        k = _find(ix, p)
        return k is not None and not (library.waits(k) and (p["pdf"] or _unfinished(k)))
    return {"found": True, "dir": z["dir"], "collections": z["collections"], "other": z["other"],
            "papers": [{"c": p["collections"], "pdf": p["pdf"] is not None, "have": have(p),
                        "notes": len(p["bullets"]) + len(p["marks"]) + len(p["marks_else"])} for p in z["papers"]]}


# ---------------------------------------------------------------------------- notes and highlights

def _on_page(page) -> pymupdf.Matrix:
    """From where something is in the PDF's own measure to where it is on the page as it is shown."""
    turn, by = page.rotation_matrix, page.rotation
    if by:                                               # (the other matrix forgets the margins cut off a turned page)
        page.set_rotation(0)
    m = page.transformation_matrix * turn
    if by:
        page.set_rotation(by)
    return m


def _boxes(m: dict, doc) -> list[list[float]]:
    """Where a highlight is, as a note's rects: [page, x0, y0, x1, y1], from the top left of the page (a PDF
    counts from the bottom left)."""
    pos = json.loads(m["position"])
    n = int(pos["pageIndex"])
    if m["kind"] == INK:
        pts = [xy for path in pos.get("paths") or [] for xy in zip(path[::2], path[1::2])]
        parts = [(n, [[min(x for x, _ in pts), min(y for _, y in pts), max(x for x, _ in pts), max(y for _, y in pts)]])] if pts else []
    else:
        parts = [(n, pos.get("rects") or []), (n + 1, pos.get("nextPageRects") or [])]
    out = []
    for n, rects in parts:
        if not 0 <= n < len(doc):
            continue
        to = _on_page(doc[n])
        for r in rects:
            b = pymupdf.Rect(r) * to
            b.normalize()
            out.append([n, *(round(v, 1) for v in b)])
    return out


def _position(rects: list, doc) -> dict:
    """The other way round: where a note's rects are, as Zotero writes it. (At most two pages, one after the other.)"""
    n = int(rects[0][0])

    def on(k: int) -> list[list[float]]:
        out = []
        for _, *r in (r for r in rects if r[0] == k):
            b = pymupdf.Rect(r) * ~_on_page(doc[k])
            b.normalize()
            out.append([round(v, 3) for v in b])
        return out
    more = on(n + 1) if n + 1 < len(doc) else []
    return {"pageIndex": n, "rects": on(n), **({"nextPageRects": more} if more else {})}


def _as_notes(marks: list[dict], pdf: bytes) -> tuple[list[dict], list[dict]]:
    """Highlights as notes on the page, and those that can't be placed on it."""
    notes, rest = [], []
    if not marks:
        return notes, rest
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        for m in marks:
            try:
                rects = _boxes(m, doc) if m["kind"] in (HIGHLIGHT, UNDERLINE, IMAGE, INK) else []
            except (ValueError, KeyError, TypeError):
                rects = []
            if not rects:
                rest.append(m)
                continue
            area = m["kind"] in (IMAGE, INK)
            n = {"id": m["id"], "rects": rects, "quote": "" if area else m["quote"], "color": m["colour"],
                 "text": m["text"] or NO_TEXT[area],       # (a note here has a text)
                 "created": int((m["added"] or time.time()) * 1000)}
            if area:
                n["box"] = True
            notes.append(n)
    return notes, rest


def _mark_line(m: dict) -> str | None:
    """A highlight as a line of the paper notes."""
    quote = re.sub(r"\s+", " ", m["quote"])
    said = " – ".join(x for x in (f"“{quote}”" if quote else "", re.sub(r"\s+", " ", m["text"])) if x)
    return (f"p. {m['page']}: {said}" if m["page"] else said) if said else None


def _add_notes(key: str, p: dict, pdf: bytes | None) -> int:
    """Put a paper's notes and highlights on it, those it doesn't have yet. Returns how many."""
    placed, rest = _as_notes(p["marks"], pdf) if pdf else ([], p["marks"])
    n = 0
    if placed:
        have = library.notes(key)
        ids = {x.get("id") for x in have if isinstance(x, dict)}
        new = [x for x in placed if x["id"] not in ids]
        if new:
            library.save_notes(key, have + new)
            n += len(new)
    lines = p["bullets"] + [x for x in map(_mark_line, rest + p["marks_else"]) if x]
    if lines:
        have = library.general(key)
        new = [x for x in dict.fromkeys(lines) if x not in have]
        if new:
            library.save_general(key, have + new)
            n += len(new)
    return n


# ---------------------------------------------------------------------------- folders

def _same_name(s: str) -> str:
    return unicodedata.normalize("NFC", s).casefold()


def _folder(names: list[str]) -> str:
    """The folder with this path (collection names), made where it isn't there yet. Returns its id. A folder
    whose name differs only in case is the same one (it is, on Windows and macOS)."""
    fid = ""
    for name in names:
        want = _same_name(library.safe_name(name, 80))
        here = library._folder_dir(fid)
        there = next((x for x in here.iterdir() if x.is_dir() and _same_name(x.name) == want), None) if here.is_dir() else None
        fid = library._rel(there) if there else library.create_folder(name, fid)
    return fid


# ---------------------------------------------------------------------------- the import (one at a time)

_lock = threading.Lock()
_stop = threading.Event()
STATE: dict = {"running": False}


def running() -> bool:
    return bool(STATE.get("running"))


def stop() -> None:
    _stop.set()


def start(where: str, chosen: list[str], into: str, notes: bool, missing: bool, find_pdf) -> None:
    """Import the papers of the chosen collections into the library (into: a folder for all of it, or "").
    missing: also the papers whose PDF isn't here; find_pdf(key) looks online for a waiting paper's PDF."""
    with _lock:
        if running():
            raise ValueError("An import is running already.")
        z = read(where)
        _stop.clear()
        STATE.clear()
        STATE.update(running=True, phase="papers", done=0, total=0, now="", new=0, have=0, twice=0, nopdf=0, online=0,
                     notes=0, skipped=0, folders=0, failed=[], stopped=False, error=None)
    threading.Thread(target=_run, args=(z, set(chosen), into, notes, missing, find_pdf), daemon=True).start()


def _run(z: dict, chosen: set[str], into: str, notes: bool, missing: bool, find_pdf) -> None:
    try:
        _import(z, chosen, into, notes, missing, find_pdf)
    except Exception as e:
        traceback.print_exc()
        STATE["error"] = str(e) or type(e).__name__
    finally:
        STATE.update(running=False, now="", stopped=_stop.is_set())


def _import(z: dict, chosen: set[str], into: str, notes: bool, missing: bool, find_pdf) -> None:
    by_id = {c["id"]: c for c in z["collections"]}

    def path(c: str) -> list[str]:
        names = []
        while c in by_id:
            names.insert(0, by_id[c]["name"])
            c = by_id[c]["parent"]
        return ([into] if into else []) + names

    folder = {c: _folder(path(c)) for c in [x["id"] for x in z["collections"]] + [LOOSE] if c in chosen}
    STATE["folders"] = sum(1 for c in folder if c != LOOSE)
    todo = [(p, max((c for c in p["collections"] if c in chosen), key=lambda c: len(path(c))))
            for p in z["papers"] if any(c in chosen for c in p["collections"])]
    todo.sort(key=lambda t: t[1] == LOOSE)       # last: one that is in Zotero twice goes where its collection is
    STATE["total"] = len(todo)
    ix = library._Index(library.listing()["papers"])
    waits: dict[str, str] = {}               # the papers saved without their PDF: key -> title
    mine: set[str] = set()                   # what this import put into the library (a paper can be in Zotero twice)
    for p, c in todo:
        if _stop.is_set():
            return
        STATE["now"] = p["title"]
        try:
            _import_one(p, folder[c], ix, notes, missing, waits, mine)
        except Exception as e:
            traceback.print_exc()
            STATE["failed"].append({"title": p["title"], "why": str(e) or type(e).__name__})
        STATE["done"] += 1
    if waits:
        STATE.update(phase="online", done=0, total=len(waits))
        for key, title in waits.items():
            if _stop.is_set():
                return
            STATE["now"] = title
            try:
                if library.waits(key) and find_pdf(key):
                    STATE["online"] += 1
                    STATE["nopdf"] -= 1
            except Exception:
                traceback.print_exc()               # it stays without its PDF
            STATE["done"] += 1


def _import_one(p: dict, folder: str, ix, notes: bool, missing: bool, waits: dict, mine: set) -> None:
    data = p["pdf"].read_bytes() if p["pdf"] else None
    pages = _pages(data)
    if not pages:                                   # damaged, or not a PDF at all: as if it weren't there
        data = None
    ref = _ref(p)
    rk = resolver.ref_key(ref)
    key = library._sha(data) if data else None
    if key and library.has(key):
        STATE["twice" if key in mine else "have"] += 1
    else:
        found = _find(ix, p)
        if found and not library.exists(found):
            found = None
        if found and data and library.waits(found):          # it waited for this PDF
            key = library.attach_pdf(found, data, f"{p['title']}.pdf")
            STATE["new"] += 1
            if waits.pop(found, None):                      # (it is in Zotero twice, first without the PDF)
                STATE["nopdf"] -= 1
                STATE["twice"] += 1
            mine.add(key)
        elif found:
            key = found
            if missing and key not in mine and _unfinished(key):      # (the import goes on where it was stopped)
                STATE["nopdf"] += 1
                waits[key] = p["title"]
                mine.add(key)
            else:
                STATE["twice" if key in mine else "have"] += 1
        elif data:
            _add_paper(key, data, pages, p, rk, folder)
            STATE["new"] += 1
            mine.add(key)
        elif missing:
            known = {"authors": p["authors"], "venue": p["venue"], "year": p["year"]}
            key, _ = library.add_waiting(rk, p["title"], "Zotero", folder, known, ref, doi=p["doi"], arxiv=p["arxiv"],
                                         abstract=p["abstract"])
            if p["added"]:
                library.update(key, added=p["added"])
            STATE["nopdf"] += 1
            waits[key] = p["title"]
            mine.add(key)
        else:
            STATE["skipped"] += 1
            return
        ix.add(key, p["title"], p["arxiv"], rk)
    if notes:
        STATE["notes"] += _add_notes(key, p, data if data and key == library._sha(data) else None)


def _pages(data: bytes | None) -> int:
    """How many pages a PDF has; 0 if it can't be read."""
    if not data or not data.startswith(b"%PDF-"):
        return 0
    try:
        with pymupdf.open(stream=data, filetype="pdf") as doc:
            return len(doc)
    except Exception:
        return 0


def _add_paper(key: str, data: bytes, pages: int, p: dict, rk: str, folder: str) -> None:
    title = p["title"]
    if p["alone"]:                                  # only a file: its title is read from the PDF
        try:
            title = parse_pdf(data).title or title
        except Exception:
            pass
    library.add(key, data, title, "Zotero", ref_key=rk, touch=False, folder=folder, teaser=False)
    known = {"authors": p["authors"], "venue": p["venue"], "year": p["year"]}
    # (venue, year and authors are looked up later as for any paper, with what Zotero knows to fill the gaps)
    library.update(key, title=title, pages=pages, arxiv=p["arxiv"], doi=p["doi"], known=known, added=p["added"],
                   **{k: v for k, v in known.items() if v})
    library._make_teaser(key, data)                 # here, not in a thread per paper
    if p["supp"]:
        extra = p["supp"].read_bytes()
        if extra != data and _pages(extra):
            library.set_supp(key, extra, p["supp"].name, _pages(extra))
