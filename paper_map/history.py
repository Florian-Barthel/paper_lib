"""The papers you visited (opened in the reader), for the start page. Kept in the library folder, so the history
syncs with it: <library>/.paper-map/history/<computer>.json, one file per computer, so two computers never write the
same file. Shown is all of them together, each paper once, the last visit first.

A paper taken off the list is noted in this computer's file ("removed", with the time), as its visits may be in
another computer's; it comes back when it is visited again."""

from __future__ import annotations

import re
import secrets
import time
from pathlib import Path

from . import library, resolver

MAX_KEPT = 300          # visits kept per computer
MAX_SHOWN = 60
_KEY = re.compile(r"[0-9a-f]{20}")


def _dir() -> Path:
    return library.root() / library.DATA / "history"


def _computer() -> str:
    """This computer's name for its file: made once, kept with the app's own data."""
    p = resolver.CACHE_DIR / "computer-id"
    try:
        s = p.read_text(encoding="utf-8").strip()
        if re.fullmatch(r"[0-9a-f]{8}", s):
            return s
    except OSError:
        pass
    s = secrets.token_hex(4)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(s, encoding="utf-8")
    return s


def _own() -> Path:
    return _dir() / f"{_computer()}.json"


def _read(p: Path) -> dict:
    d = library._read(p, {})
    d = d if isinstance(d, dict) else {}
    return {"visits": [v for v in d.get("visits") or [] if isinstance(v, dict) and _KEY.fullmatch(str(v.get("key")))],
            "removed": d.get("removed") if isinstance(d.get("removed"), dict) else {}, "cleared": d.get("cleared") or 0}


def _seed() -> None:
    """The first time: the library papers that were opened before there was a history."""
    if _dir().is_dir():
        return
    ps = [p for p in library.listing()["papers"] if not p["nopdf"] and (p["opened"] or 0) > (p["added"] or 0) + 2]
    ps.sort(key=lambda p: -p["opened"])
    with library._lock:
        if ps and not _dir().is_dir():
            library._write(_own(), {"visits": [_visit(p, p["opened"]) for p in ps[:MAX_SHOWN]], "removed": {}, "cleared": 0})


def _visit(p: dict, at: float) -> dict:
    v = {k: p.get(k) for k in ("key", "title", "authors", "venue", "year", "arxiv", "ref") if p.get(k)}
    return {**v, "at": at}


def visit(p: dict) -> None:
    """A paper was opened: {key, title, authors, venue, year, arxiv, ref (its reference key, if it was cited)}."""
    if not _KEY.fullmatch(str(p.get("key"))):
        return
    _seed()
    now = time.time()
    with library._lock:
        d = _read(_own())
        first = d["visits"][0] if d["visits"] else None
        if first and first["key"] == p["key"] and now - first["at"] < 60 and p["key"] not in d["removed"]:
            return                                   # the page loaded again
        d["visits"] = [_visit(p, now), *(v for v in d["visits"] if v["key"] != p["key"])][:MAX_KEPT]
        d["removed"].pop(p["key"], None)
        library._write(_own(), d)


def set_authors(key: str, authors: list[str]) -> None:
    """A visited paper's authors, found after it was noted."""
    if not authors:
        return
    with library._lock:
        d = _read(_own())
        for v in d["visits"]:
            if v["key"] == key:
                v["authors"] = authors
                library._write(_own(), d)
                return


def _merged() -> list[dict]:
    files = [_read(p) for p in _dir().glob("*.json") if not p.name.startswith(".")] if _dir().is_dir() else []
    cleared = max((f["cleared"] for f in files), default=0)
    removed: dict[str, float] = {}
    last: dict[str, dict] = {}
    for f in files:
        for k, t in f["removed"].items():
            removed[k] = max(removed.get(k, 0), t)
        for v in f["visits"]:
            if v["key"] not in last or v.get("at", 0) > last[v["key"]].get("at", 0):
                last[v["key"]] = v
    out = [v for v in last.values() if v.get("at", 0) > max(cleared, removed.get(v["key"], 0))]
    return sorted(out, key=lambda v: -v.get("at", 0))


def get(key: str) -> dict | None:
    return next((v for v in _merged() if v["key"] == key), None)


def papers() -> list[dict]:
    """The visited papers, the last one first, with what the library knows of them now. Papers that can't be opened
    any more (removed from the library) are left out."""
    _seed()
    visits = _merged()[:MAX_SHOWN * 2]
    cards = library._parallel(lambda v: library.card(v["key"]), visits)
    out, titles = [], set()
    for v, c in zip(visits, cards):
        ref = v.get("ref")
        if not c and not ref:
            continue
        p = {k: (c or v).get(k) for k in ("title", "authors", "venue", "year")}
        same = " ".join(re.findall(r"\w+", str(p["title"]).lower()))
        if same in titles:                           # read first as a cited paper, then added: once
            continue
        titles.add(same)
        thumb = None
        if c and c["teaser"]:
            thumb = f"/api/library/{v['key']}/teaser?v={c['added'] or ''}{'-' + str(c['teaser_own']) if c['teaser_own'] else ''}"
        elif not c and resolver.thumb_path(ref).exists():
            thumb = f"/thumbs/{resolver.thumb_path(ref).name}"
        out.append({"key": v["key"], **p, "at": v["at"], "library": bool(c), "folder": c["folder"] if c else None,
                    "notes": c["notes"] + c["general"] if c else 0, "thumb": thumb})
        if len(out) == MAX_SHOWN:
            break
    return out


def remove(key: str) -> None:
    with library._lock:
        d = _read(_own())
        d["visits"] = [v for v in d["visits"] if v["key"] != key]
        d["removed"][key] = time.time()
        library._write(_own(), d)


def clear() -> None:
    with library._lock:
        library._write(_own(), {"visits": [], "removed": {}, "cleared": time.time()})
