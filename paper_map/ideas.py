"""Ideas: notes of your own, not on a paper (the Ideas page). Kept in the library folder, so they sync with it:
<library>/.paper-map/ideas/<id>.json, one file per idea ({"title", "text", "created", "modified"}), so two
computers that change different ideas never write the same file. A deleted idea goes to ideas/.trash/.

Changed on two computers at once (the file on disk is not the one the page started from): the version on disk
stays, and the page's text is kept as a new idea beside it, so nothing written is lost."""

from __future__ import annotations

import re
import secrets
import time
from pathlib import Path

from . import library

_ID = re.compile(r"[0-9a-f]{8,24}")
MAX_TEXT = 1_000_000


def _dir() -> Path:
    return library.root() / library.DATA / "ideas"


def _path(iid: str) -> Path:
    if not _ID.fullmatch(iid or ""):
        raise ValueError("Unknown idea.")
    return _dir() / f"{iid}.json"


def _new_id() -> str:
    return f"{int(time.time() * 1000):x}{secrets.token_hex(2)}"


def _out(iid: str, d: dict) -> dict:
    return {"id": iid, "title": str(d.get("title") or ""), "text": str(d.get("text") or ""),
            "created": d.get("created") or 0, "modified": d.get("modified") or 0}


def all_ideas() -> list[dict]:
    """Every idea, the last changed first."""
    out = []
    d = _dir()
    if d.is_dir():
        for p in d.glob("*.json"):
            if p.name.startswith(".") or not _ID.fullmatch(p.stem):
                continue
            data = library._read(p, None)
            if isinstance(data, dict):
                out.append(_out(p.stem, data))
    return sorted(out, key=lambda i: -(i["modified"] or 0))


def create(title: str = "", text: str = "") -> dict:
    now = time.time()
    iid = _new_id()
    data = {"title": title[:300], "text": text[:MAX_TEXT], "created": now, "modified": now}
    with library._lock:
        library._write(_path(iid), data)
    return _out(iid, data)


def save(iid: str, title: str, text: str, base: float | None) -> dict:
    """Write the idea. base: when it was last changed as the page knows it; if the file was changed since
    (on another computer), it stays as it is and this text becomes a new idea ({"idea", "copy": True})."""
    p = _path(iid)
    with library._lock:
        cur = library._read(p, None)
        if not isinstance(cur, dict):
            raise FileNotFoundError("This idea was deleted (perhaps on another computer).")
        if base is not None and abs((cur.get("modified") or 0) - base) > 1e-6:
            if cur.get("title") == title and cur.get("text") == text:
                return {"idea": _out(iid, cur)}
            copy = create(title or cur.get("title") or "", text)
            return {"idea": copy, "copy": True, "other": _out(iid, cur)}
        data = {**cur, "title": title[:300], "text": text[:MAX_TEXT], "modified": time.time()}
        library._write(p, data)
        return {"idea": _out(iid, data)}


def delete(iid: str) -> None:
    p = _path(iid)
    with library._lock:
        if not p.exists():
            return
        trash = _dir() / ".trash"
        trash.mkdir(parents=True, exist_ok=True)
        library._replace(p, trash / p.name)
