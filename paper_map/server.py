"""FastAPI app: upload a paper, parse it, and resolve its references in the background."""
from __future__ import annotations

import hashlib
import io
import json
import re
import sys
import threading

import httpx
import pymupdf
import time
import traceback
import uuid
from collections import deque
from html import unescape
from pathlib import Path
from urllib.parse import urljoin

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import BaseModel

from . import __version__, abstracts, history, ideas, library, links, papermeta, resolver, venues, zotero, zotero_sync
from .darkpage import darken, image_rects
from .pdfparse import parse_pdf
from .html_teaser import teaser_from_html
from .teaser import extract_teaser, teaser_from_box
from . import teaser_cut

STATIC = Path(__file__).resolve().parent / "static"
app = FastAPI(title="Paper Lib")
app.mount("/static", StaticFiles(directory=STATIC), name="static")
app.mount("/thumbs", StaticFiles(directory=resolver.THUMB_DIR), name="thumbs")

@app.middleware("http")
async def no_stale_assets(request, call_next):
    resp = await call_next(request)
    if request.url.path == "/" or request.url.path.startswith("/static/"):
        resp.headers["Cache-Control"] = "no-cache"
    elif request.url.path.startswith("/thumbs/") and resp.status_code == 200:
        resp.headers["Cache-Control"] = "public, max-age=2592000"  # teasers never change; 30 days
    return resp


JOBS: dict[str, "Job"] = {}
WORKERS = 8
IDLE_PAUSE = 90.0   # seconds without a poll after which a job's remaining lookups wait


def _jpeg(pix, quality: int, dark: list | None = None, k: float = 1, at: tuple = (0, 0)) -> bytes:
    """A pixmap (RGB) as a JPEG; with the page's image areas as `dark`, in the dark mode's colours (then k is its
    pixels per point and `at` the point at its top left corner). With Pillow: several times faster than PyMuPDF's own encoder (which takes most of
    a second for a large page), and other threads can run meanwhile."""
    out = io.BytesIO()
    img = Image.frombuffer("RGB", (pix.width, pix.height), pix.samples_mv, "raw", "RGB", pix.stride, 1)
    if dark is not None:
        img = darken(img, dark, k, *at)
    img.save(out, "JPEG", quality=quality, subsampling=0)
    return out.getvalue()


def _region_jpeg(page, rect: list[float], dark: bool = False) -> bytes:
    """A part of a page as an image (rect: x0, y0, x1, y1 in PDF points), sharp enough to read a formula."""
    clip = pymupdf.Rect(rect).normalize() & page.rect
    if clip.is_empty or clip.width < 1 or clip.height < 1:
        raise ValueError("empty region")
    k = min(3.0, 1800 / clip.width, 2400 / clip.height)
    return _jpeg(page.get_pixmap(matrix=pymupdf.Matrix(k, k), clip=clip, alpha=False), 92,
                 image_rects(page) if dark else None, k, (clip.x0, clip.y0))


_URL_RE = re.compile(r"^(?:https?://|www\.)[^\s<>]{4,}", re.I)


class Job:
    def __init__(self, name: str):
        self.id = uuid.uuid4().hex[:10]
        self.name = name
        self.lock = threading.Lock()
        self.version = 0
        self.status = "parsing"
        self.error: str | None = None
        self.paper: dict = {"title": name}
        self.sections: list[dict] = []
        self.citations: list[dict] = []
        self.paragraphs: list[dict] = []
        self.refs: list[dict] = []
        self.done = 0
        self.queue: deque[int] = deque()      # references that still need network work
        self.abs_queue: deque[int] = deque()  # references whose abstract is still to be fetched
        self.abs_done = 0
        self.abs_total = 0
        self.started = time.monotonic()
        self.last_seen = time.monotonic()     # last time a browser polled this job
        self.pdf: bytes | None = None         # the paper itself, for reader mode
        self._doc = None
        self._doc_lock = threading.Lock()
        self._pages: dict[tuple, bytes] = {}
        self.lines: list[list] = []            # text lines [page, x0, y0, x1, y1, section], reading order
        self.line_numbers: list[list] = []     # review-copy line numbers [page, x0, y0, x1, y1, n]
        self.key: str = ""                     # the PDF's hash: its name in the library
        self._snap_timer: threading.Timer | None = None
        # supplementary material: its pages come after the paper's last page (page numbers go on)
        self.supp: bytes | None = None
        self.supp_name: str | None = None
        self.supp_v = 0
        self._supp_doc = None
        self.main_dims: list[list] = []        # [w, h, columns] of the paper's own pages
        self.paper_v = 0                       # version at which job.paper last changed
        self.background = False                # a library paper: its lookups finish even unopened
        self._venues_checked = False           # arXiv-only cited papers checked for a venue
        self._venues_busy = False
        self.ref_key: str | None = None        # for a cited paper opened from a card: its reference key
        self.cited_in: str | None = None       # ... and the title of the paper citing it
        self.known: dict | None = None         # ... and its venue, year and authors as looked up there
        self.cites: str | None = None          # for a paper opened from "Cited by": the title of the paper it cites
        self.links: list[dict] | None = None   # the web links in it (found when asked for)
        self.authors: list[str] | None = None  # the paper's own authors (found when asked for)

    def _page(self, n: int):
        """Page n of the paper, or of the supplementary material after it (doc lock held)."""
        if self._doc is None:
            self._doc = pymupdf.open(stream=self.pdf, filetype="pdf")
        main = len(self._doc)
        if n < main:
            return self._doc[n]
        if self.supp is None:
            raise IndexError(n)
        if self._supp_doc is None:
            self._supp_doc = pymupdf.open(stream=self.supp, filetype="pdf")
        return self._supp_doc[n - main]

    def set_supp(self, data: bytes | None, name: str | None) -> None:
        """Attach (or with None remove) supplementary material, while the job runs."""
        with self._doc_lock:
            self.supp, self.supp_name = data, name
            self._supp_doc = None
            self.supp_v += 1
            self._pages = {k: v for k, v in self._pages.items() if k[2] == 0}
        with self.lock:
            self.apply_supp()

    def apply_supp(self) -> None:
        """Pages and supp info of job.paper (lock held), once the paper is parsed."""
        if not self.main_dims:
            return
        pages = [list(p) for p in self.main_dims]
        info = None
        if self.supp:
            try:
                d = pymupdf.open(stream=self.supp, filetype="pdf")
                extra = [[round(pg.rect.width, 1), round(pg.rect.height, 1), 1] for pg in d]
                info = {"start": len(pages), "pages": len(extra), "name": self.supp_name, "v": self.supp_v}
                pages += extra
            except Exception:
                traceback.print_exc()
        self.paper["pages"] = pages
        if info:
            self.paper["supp"] = info
        else:
            self.paper.pop("supp", None)
        self.paper_v = self.bump()

    def render_page(self, n: int, width: int, dark: bool = False) -> bytes:
        """Page n as a JPEG `width` pixels wide, for the dark mode white on black (kept in memory; PyMuPDF
        documents aren't thread-safe)."""
        with self._doc_lock:
            page = self._page(n)
            key = (n, width, self.supp_v if n >= len(self._doc) else 0, dark)
            if key in self._pages:
                return self._pages[key]
            pix = page.get_pixmap(matrix=pymupdf.Matrix(width / page.rect.width, width / page.rect.width),
                                  alpha=False)
            k, images = width / page.rect.width, image_rects(page) if dark else None
        img = _jpeg(pix, 88, images, k)                    # (the document is free for the next page meanwhile)
        with self._doc_lock:
            if key[2] in (0, self.supp_v):                 # (not of a supplement replaced meanwhile)
                self._pages[key] = img
            while len(self._pages) > 80:                   # keep memory bounded
                self._pages.pop(next(iter(self._pages)))
        return img

    def region(self, n: int, rect: list[float], dark: bool = False) -> bytes:
        """A part of page n, for a note on a box."""
        with self._doc_lock:
            return _region_jpeg(self._page(n), rect, dark)

    def teaser(self, n: int, rect: list[float]) -> bytes:
        """A part of page n, as the paper's teaser image."""
        with self._doc_lock:
            return teaser_from_box(self._page(n), rect)

    def page_text(self, n: int) -> list:
        """The text lines of page n, in reading order, as [x0, y0, x1, y1, font size, text] in PDF points,
        for the selectable text layer over the page image."""
        with self._doc_lock:
            data = self._page(n).get_text("dict", flags=pymupdf.TEXT_PRESERVE_WHITESPACE)
        out = []
        for block in data.get("blocks", []):
            for line in block.get("lines", []):
                dx, dy = line.get("dir", (1, 0))
                spans = line.get("spans", [])
                text = "".join(s.get("text", "") for s in spans)
                if abs(dy) > 0.01 or dx <= 0 or not text.strip():      # only horizontal text
                    continue
                x0, y0, x1, y1 = line["bbox"]
                size = max(s.get("size", 0) for s in spans)
                out.append([round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1), round(size, 1), text])
        return out

    def page_links(self, n: int) -> list:
        """The clickable spots of page n, in PDF points: {"r": [x0, y0, x1, y1], "uri": ...} for web links
        (also URLs that are only printed, without a link in the PDF) and {"r": ..., "p": page, "y": y} for
        links inside the paper (figures, tables, equations, sections, footnotes). Citations are left out:
        the reader marks them itself."""
        with self._doc_lock:
            page = self._page(n)
            base = len(self._doc) if self._supp_doc is not None and n >= len(self._doc) else 0   # supp pages count on
            out, uris = [], []
            for lk in page.get_links():
                r = [round(v, 1) for v in lk["from"]]
                kind = lk.get("kind")
                if kind == pymupdf.LINK_URI and lk.get("uri"):
                    out.append({"r": r, "uri": lk["uri"]})
                    uris.append(pymupdf.Rect(lk["from"]))
                elif kind in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED):
                    name = lk.get("nameddest") or lk.get("name") or ""
                    tp, to = lk.get("page"), lk.get("to")
                    if name.startswith("cite") or tp is None or tp < 0 or to is None:
                        continue
                    try:
                        height = self._page(base + tp).rect.height
                    except Exception:
                        continue
                    out.append({"r": r, "p": base + tp, "y": round(max(0.0, height - to.y), 1)})
            for x0, y0, x1, y1, word, *_ in page.get_text("words"):       # URLs without a link
                m = _URL_RE.match(word)
                if not m:
                    continue
                rect = pymupdf.Rect(x0, y0, x1, y1)
                if any(not (rect & u).is_empty for u in uris):
                    continue
                url = m.group(0).rstrip(".,;:)]}>\"'")
                out.append({"r": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)],
                            "uri": url if url.lower().startswith("http") else "https://" + url})
            return out

    def bump(self) -> int:
        self.version += 1
        return self.version

    def snapshot(self, since: int = 0) -> dict:
        with self.lock:
            out = {
                "id": self.id, "version": self.version, "status": self.status, "error": self.error,
                "progress": {"done": self.done, "total": len(self.refs)},
                "abstracts": {"done": self.abs_done, "total": self.abs_total},
                "busy": self.status not in ("done", "error") or self.abs_done < self.abs_total or self._venues_busy,
            }
            if since == 0:
                out.update(paper=self.paper, sections=self.sections, citations=self.citations,
                           paragraphs=self.paragraphs, refs=self.refs)
            else:
                out["refs"] = [r for r in self.refs if r["v"] > since]
                if self.paper_v > since:             # e.g. supplementary material attached
                    out["paper"] = self.paper
            return out


def _display(parsed: dict, meta: dict | None) -> dict:
    meta = meta or {}
    authors = meta.get("authors") or []
    first = resolver.surname(authors[0]) if authors else None
    first = first or parsed.get("first_author")
    pv, mv = parsed.get("venue"), meta.get("venue")
    if pv and pv != "arXiv":
        venue = pv
    elif mv:
        venue = mv
    else:
        venue = pv
    if venue is None and meta.get("arxiv"):
        venue = "arXiv"
    year = parsed.get("year") or meta.get("year")
    if venue and venue == mv and meta.get("venue_year"):      # the conference's year, not the preprint's
        year = meta["venue_year"]
    links = {}
    if meta.get("arxiv"):
        links["arXiv"] = f"https://arxiv.org/abs/{meta['arxiv']}"
    if meta.get("url"):
        links[meta.get("source") or "Paper"] = meta["url"]
    if meta.get("doi"):
        links["DOI"] = f"https://doi.org/{meta['doi']}"
    if meta.get("pdf_urls"):
        links["PDF"] = meta["pdf_urls"][0]
    if not links:
        q = parsed.get("title") or parsed.get("raw", "")[:200]
        links["Search"] = "https://scholar.google.com/scholar?q=" + re.sub(r"\s+", "+", q)
    return {
        "title": meta.get("title") or parsed.get("title") or parsed.get("raw", "")[:120],
        "first_author": first,
        "authors": authors,
        "year": year,
        "venue": venue,
        "venue_full": meta.get("venue_full"),
        "citation_count": meta.get("citation_count"),
        "links": links,
    }


# ---------------------------------------------------------------------------- scheduling
# One set of workers serves all jobs. They always take work from the most recently opened paper
# (the one the user is looking at), and skip papers no browser has polled for a while, so an old or
# abandoned job with slow, rate-limited lookups never holds up a new one.
_work = threading.Condition()


def _next_task() -> tuple | None:
    """Teasers first, then abstracts; papers being looked at first (newest first), then papers of the
    library that nobody has open, so what they cite ends up in the library folder too."""
    now = time.monotonic()
    seen = lambda j: now - j.last_seen < IDLE_PAUSE
    live = [j for j in JOBS.values() if seen(j) or j.background]
    for attr, fn in (("queue", _process_ref), ("abs_queue", _fetch_abstract)):
        ready = [j for j in live if getattr(j, attr)]
        if ready:
            job = max(ready, key=lambda j: (seen(j), j.started))
            return fn, job, getattr(job, attr).popleft()
    return None


def _worker() -> None:
    while True:
        try:
            with _work:
                task = _next_task()
                while task is None:
                    _work.wait(timeout=5)
                    task = _next_task()
            fn, job, i = task
            fn(job, i)
        except Exception:          # never let a worker die
            traceback.print_exc()
            time.sleep(1)


def _needs_download(meta: dict, key: str) -> bool:
    if resolver.thumb_path(key).exists() or not meta.get("pdf_urls"):
        return False
    neg = resolver.CACHE.get_entry("nothumb:" + key)
    # "no figure" is permanent; a failed download is retried after a day
    return not (neg is not None and (neg[0].get("reason") == "no figure" or neg[1] < resolver.DAY))


def _finish(job: Job, ref: dict, key: str, meta: dict | None = None) -> None:
    """Mark a reference as done (lock held by caller)."""
    if meta is not None:
        ref["display"] = _display(ref["parsed"], meta)
    thumb_path = resolver.thumb_path(key)
    if thumb_path.exists():
        ref["thumb"] = f"/thumbs/{thumb_path.name}"
    ref["status"] = "done"
    # abstract: from the cache if we have it, else fetched in the background once the teasers are done
    hit = abstracts.cached(key)
    if hit is not None:
        ref["abstract"] = {"text": hit.get("text"), "source": hit.get("source")}
    elif "abstract" not in ref:
        job.abs_queue.append(ref["idx"])
        job.abs_total += 1
    ref["v"] = job.bump()
    job.done += 1
    if job.done >= len(job.refs):
        job.status = "done"
        _snapshot_soon(job)
        if not job._venues_checked:
            job._venues_checked = True
            job._venues_busy = True
            threading.Thread(target=_upgrade_venues, args=(job,), daemon=True).start()


def _upgrade_venues(job: Job, attempt: int = 0) -> None:
    """Cited papers known only as arXiv preprints: ask arXiv (one request for all of them) whether
    the authors noted a conference or journal, e.g. "Accepted to CVPR 2024"."""
    try:
        _upgrade_venues_run(job, attempt)
    finally:
        with job.lock:
            job._venues_busy = False
            job.bump()


def _upgrade_venues_run(job: Job, attempt: int) -> None:
    try:
        todo = []
        with job.lock:
            for ref in job.refs:
                if (ref.get("display") or {}).get("venue") not in (None, "arXiv"):
                    continue
                key = resolver.ref_key(ref["parsed"])
                meta = resolver.CACHE.get("meta:" + key)
                aid = (meta or {}).get("arxiv") or ref["parsed"].get("arxiv")
                if meta is not None and aid:
                    todo.append((ref, key, meta, aid))
        if not todo:
            return
        notes = resolver.arxiv_notes([t[3] for t in todo])
        if any(re.sub(r"v\d+$", "", t[3]) not in notes for t in todo) and attempt < 3 and JOBS.get(job.id) is job:
            t = threading.Timer(600.0, _upgrade_venues, args=(job, attempt + 1))     # arXiv busy: later
            t.daemon = True
            t.start()
        changed = False
        for ref, key, meta, aid in todo:
            if resolver.apply_note(meta, notes.get(re.sub(r"v\d+$", "", aid))):
                resolver.CACHE.put("meta:" + key, meta)
                with job.lock:
                    ref["display"] = _display(ref["parsed"], meta)
                    ref["v"] = job.bump()
                changed = True
        if changed:
            _snapshot_soon(job)
    except Exception:
        traceback.print_exc()


def _snapshot_soon(job: Job) -> None:
    """Copy what was found about the references into the library (a few seconds later, once)."""
    if job._snap_timer:
        job._snap_timer.cancel()

    def run():
        try:
            library.save_cache(job.key, [resolver.ref_key(r["parsed"]) for r in job.refs])
        except Exception:
            traceback.print_exc()
    job._snap_timer = threading.Timer(3.0, run)
    job._snap_timer.daemon = True
    job._snap_timer.start()


def _fetch_abstract(job: Job, i: int) -> None:
    ref = job.refs[i]
    parsed = ref["parsed"]
    try:
        meta = resolver.cached(parsed) or resolver.CACHE.get("meta:" + resolver.ref_key(parsed)) or {}
        a = abstracts.fetch(parsed, meta)
    except Exception:
        traceback.print_exc()
        a = {"text": None, "source": None}
    with job.lock:
        ref["abstract"] = {"text": a.get("text"), "source": a.get("source")}
        ref["v"] = job.bump()
        job.abs_done += 1
        if job.abs_done >= job.abs_total:
            _snapshot_soon(job)


def _process_ref(job: Job, i: int) -> None:
    ref = job.refs[i]
    parsed = ref["parsed"]
    try:
        with job.lock:
            ref["status"] = "resolving"
            ref["v"] = job.bump()
        meta = resolver.resolve(parsed)
        with job.lock:
            ref["display"] = _display(parsed, meta)
            ref["v"] = job.bump()
        key = resolver.ref_key(parsed)
        thumb_path = resolver.thumb_path(key)
        if _needs_download(meta, key):
            with job.lock:
                ref["status"] = "downloading"
                ref["v"] = job.bump()
            jpeg = None
            # 1) arXiv HTML: the authors' own Figure 1 image, small download
            if meta.get("arxiv"):
                page = resolver.fetch_arxiv_html(meta["arxiv"])
                if page:
                    jpeg = teaser_from_html(page[0], page[1], resolver.fetch_bytes)
                    if not abstracts.have(key):
                        abstracts.store(key, abstracts.from_arxiv_html(page[0]), "arXiv")
            # 2) PDF: crop the region above the "Figure 1" caption
            pdf = None
            if jpeg is None:
                pdf = resolver.download_pdf(meta["pdf_urls"], max_bytes=60_000_000)   # only for the teaser
                res = extract_teaser(pdf) if pdf else None
                if pdf and not abstracts.have(key):
                    abstracts.store(key, abstracts.from_pdf(pdf), "PDF")
                jpeg = res[0] if res else None
            if jpeg:
                thumb_path.write_bytes(jpeg)
            else:
                resolver.CACHE.put("nothumb:" + key, {"reason": "no figure" if pdf else "download failed"})
        with job.lock:
            _finish(job, ref, key)
    except Exception as e:  # keep going with the other references
        traceback.print_exc()
        with job.lock:
            ref["error"] = str(e)
            _finish(job, ref, resolver.ref_key(parsed))
            ref["status"] = "error"


def _run(job: Job, data: bytes) -> None:
    try:
        p = parse_pdf(data)
    except Exception as e:
        traceback.print_exc()
        with job.lock:
            job.status = "error"
            job.error = f"Could not parse PDF: {e}"
            job.bump()
        return
    try:                     # the library folder may be busy (a sync client): the paper still opens
        if library.has(job.key):
            library.update(job.key, title=p.title, pages=len(p.pages))
            library.save_cites(job.key, p.references, p.citations)
            if library.claim_waiting(job.key, (p.title,)):
                print(f"[paper-lib] {p.title}: the PDF of a paper that waited for it", flush=True)
            if library.info(job.key).get("meta_v") != library.META_V:
                threading.Thread(target=library.fill_meta, args=(job.key, data, p.title), daemon=True).start()
    except OSError:
        traceback.print_exc()
    with job.lock:
        job.paper = {"title": p.title, "method": p.method, "warnings": p.warnings, "file": job.name,
                     "pages": p.pages, "key": job.key}
        job.main_dims = p.pages
        job.apply_supp()
        job.sections = [
            {"id": s.id, "num": s.num, "title": s.title, "level": s.level, "parent": s.parent,
             "appendix": s.in_appendix}
            for s in p.sections
        ]
        job.citations = p.citations
        job.lines = p.lines
        job.line_numbers = p.line_numbers
        job.paragraphs = [{k: v for k, v in q.items() if k != "float"} | {"float": bool(q.get("float"))}
                          for q in p.paragraphs]
        job.refs = [
            {"idx": r["idx"], "label": r["label"], "parsed": r, "display": _display(r, None),
             "status": "pending", "thumb": None, "v": 0}
            for r in p.references
        ]
        job.status = "resolving" if job.refs else "done"
        job.bump()
        # Everything already in the cache is filled in right away; only the rest waits for workers.
        for i, ref in enumerate(job.refs):
            meta = resolver.cached(ref["parsed"])
            if meta is not None and not _needs_download(meta, resolver.ref_key(ref["parsed"])):
                _finish(job, ref, resolver.ref_key(ref["parsed"]), meta)
            else:
                job.queue.append(i)
    with _work:
        _work.notify_all()


def _start(name: str, data: bytes, save: bool = False, source: str | None = None, touch: bool = True,
           folder: str = "") -> dict:
    """A job for a PDF. With save, the PDF goes into the library (papers you add yourself; cited
    papers opened from a card join it once you write a note or review on them)."""
    if not data.startswith(b"%PDF-"):
        raise HTTPException(400, "That file is not a PDF.")
    job = Job(name)
    job.pdf = data
    job.key = hashlib.sha1(data).hexdigest()[:20]
    job.background = save
    sp = library.supp_pdf(job.key)
    if sp:
        job.supp, job.supp_name = sp, (library.info(job.key).get("supp") or {}).get("name")
    new = None
    if save:
        try:
            new = library.add(job.key, data, name, source, touch=touch, folder=folder)
        except ValueError:
            raise HTTPException(400, "Unknown folder.")
        except OSError as e:
            traceback.print_exc()
            job.paper["warnings"] = [f"Could not save the paper to the library: {e}"]
    JOBS[job.id] = job
    threading.Thread(target=_run, args=(job, data), daemon=True).start()
    # new: False when the paper was in the library already (the page then shows where it is)
    return {"id": job.id, "key": job.key, "new": new}


@app.post("/api/jobs")
async def create_job(file: UploadFile = File(...), folder: str = Form("")):
    """folder: where in the library a new paper goes (the folder open in the library's list view)."""
    data = await file.read()
    return _start(file.filename or "paper.pdf", data, save=True, source=file.filename, folder=folder)


def _pdf_from_link(u: str) -> bytes | None:
    """The PDF a link leads to: the link itself, or where the paper's page keeps it (OpenReview and CVF
    pages have a known PDF address; many publishers name it in a citation_pdf_url tag of the page)."""
    cands = [u]
    m = re.match(r"https?://openreview\.net/forum\?id=([\w-]+)", u)
    if m:
        cands.insert(0, f"https://openreview.net/pdf?id={m.group(1)}")
    m = re.match(r"(https?://openaccess\.thecvf\.com/content[^?#]*)/html/([^/?#]+)_paper\.html", u)
    if m:
        cands.insert(0, f"{m.group(1)}/papers/{m.group(2)}_paper.pdf")
    for c in cands:
        data = resolver.download_pdf([c], strict=True)
        if data:
            return data
    page = resolver.fetch_bytes(u, 3_000_000)           # not a PDF: a web page that names one?
    if page:
        html = page.decode("utf-8", "ignore")
        for tag in re.findall(r"<meta\b[^>]*>", html, re.I):
            if re.search(r"""name\s*=\s*["']citation_pdf_url["']""", tag, re.I):
                c = re.search(r"""content\s*=\s*["']([^"']+)["']""", tag, re.I)
                if c:
                    return resolver.download_pdf([urljoin(u, unescape(c.group(1)))], strict=True)
    return None


class UrlIn(BaseModel):
    url: str
    folder: str = ""


@app.post("/api/jobs/url")
def create_job_from_url(body: UrlIn):
    u = body.url.strip()
    m = re.search(r"(\d{4}\.\d{4,5})(v\d+)?", u)
    if m and ("arxiv" in u.lower() or re.fullmatch(r"\s*\d{4}\.\d{4,5}(v\d+)?\s*", u)):
        u = f"https://arxiv.org/pdf/{m.group(1)}{m.group(2) or ''}"
    elif not u.startswith(("http://", "https://")):
        raise HTTPException(400, "Enter an arXiv ID or a link to a PDF.")
    try:
        data = _pdf_from_link(u)
    except resolver.TooLarge as e:
        raise HTTPException(400, str(e))
    if not data:
        raise HTTPException(400, "Could not download a PDF from that link.")
    return _start(u.rsplit("/", 1)[-1] or "paper.pdf", data, save=True, source=body.url.strip(), folder=body.folder)


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str, since: int = 0):
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Unknown job (the server may have restarted).")
    idle = time.monotonic() - job.last_seen >= IDLE_PAUSE
    job.last_seen = time.monotonic()
    if idle and job.queue:
        with _work:          # a paused job is being looked at again
            _work.notify_all()
    return job.snapshot(since)


PDF_DIR = resolver.CACHE_DIR / "pdfs"
OPENED: dict[str, str] = {}          # ref key -> job id of that cited paper, while the app runs
_open_lock = threading.Lock()


def _cited(job_id: str, idx: int):
    job = JOBS.get(job_id)
    if not job or not 0 <= idx < len(job.refs):
        raise HTTPException(404, "Unknown reference.")
    ref = job.refs[idx]
    return job, ref, ref["parsed"], resolver.ref_key(ref["parsed"])


def _cited_file(key: str) -> Path:
    return PDF_DIR / (hashlib.sha1(key.encode()).hexdigest() + ".pdf")


def _drop_cited(key: str | None, pkey: str) -> None:
    """The library has the paper now: the downloaded copy in the cache isn't needed any more."""
    if not key:
        return
    path = _cited_file(key)
    try:
        if path.exists() and library.has(pkey) and library.pdf(pkey) == path.read_bytes():
            path.unlink()
    except OSError:
        pass                    # (in use: it just stays)


def _cited_pdf(parsed: dict, key: str, fresh: bool = False) -> bytes:
    """A cited paper's PDF (downloaded once and kept in the cache until the paper is in the library).
    fresh: looked up online again first (asked for by hand)."""
    path = _cited_file(key)
    if path.exists():
        return path.read_bytes()
    def urls_of(meta: dict) -> list[str]:
        urls = list(meta.get("pdf_urls") or [])
        if meta.get("arxiv") and f"https://arxiv.org/pdf/{meta['arxiv']}" not in urls:
            urls.insert(0, f"https://arxiv.org/pdf/{meta['arxiv']}")
        return urls
    meta = resolver.resolve(parsed, fresh=True) if fresh else resolver.cached(parsed) or resolver.resolve(parsed)
    urls = urls_of(meta)
    data = resolver.download_pdf(urls) if urls else None
    if not data and meta.get("partial") and not fresh:
        # the lookup found nothing (a service may have been busy then): asked for now, so look again
        urls2 = [u for u in urls_of(resolver.resolve(parsed, fresh=True)) if u not in urls]
        data = resolver.download_pdf(urls2) if urls2 else None
    if not data:
        raise HTTPException(404, "No PDF found for this paper.")
    PDF_DIR.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return data


@app.post("/api/jobs/{job_id}/refs/{idx}/open")
def open_cited(job_id: str, idx: int):
    """Start a job for a cited paper."""
    job, ref, parsed, key = _cited(job_id, idx)
    with _open_lock:
        if OPENED.get(key) in JOBS and JOBS[OPENED[key]].status != "error":
            return {"id": OPENED[key]}
    found = _in_library(ref, parsed, key)          # your own copy, with your notes, if you have it
    try:
        data = library.pdf(found) if found else None
    except OSError:
        data = None
    data = data or _cited_pdf(parsed, key)
    if found and library.waits(found):             # saved without its PDF: now it has it
        try:
            library.attach_pdf(found, data, f"{(ref.get('display') or {}).get('title') or 'paper'}.pdf")
            _drop_cited(key, hashlib.sha1(data).hexdigest()[:20])
        except (ValueError, OSError):
            traceback.print_exc()
    name = (ref.get("display") or {}).get("title") or parsed.get("title") or "paper.pdf"
    out = _start(name, data, source=", ".join(filter(None, [parsed.get("title"), "cited paper"])))
    new = JOBS[out["id"]]
    new.ref_key, new.cited_in, new.known = key, job.paper.get("title"), _known(ref)
    with _open_lock:
        OPENED[key] = out["id"]
    return out


def _known(ref: dict) -> dict:
    d = ref.get("display") or {}
    return {"authors": d.get("authors") or [], "venue": d.get("venue"), "year": d.get("year")}


@app.get("/api/jobs/{job_id}/refs/{idx}/library")
def cited_in_library(job_id: str, idx: int):
    """Whether a cited paper is in the library already."""
    job, ref, parsed, key = _cited(job_id, idx)
    opened = JOBS.get(OPENED.get(key) or "")
    found = _in_library(ref, parsed, key) or (opened.key if opened and library.has(opened.key) else None)
    i = library.info(found) if found else {}
    path = i.get("pdf")
    return {"saved": found is not None, "key": found, "reading": bool(i.get("reading")), "nopdf": bool(i.get("nopdf")),
            "path": path, "folder": i.get("folder", "") if i.get("nopdf") else path.rsplit("/", 1)[0] if path and "/" in path else "",
            "folders": [f["id"] for f in library.folders()] if found else []}


@app.get("/api/jobs/{job_id}/refs-in-library")
def cited_all_in_library(job_id: str):
    """Which of the cited papers are in the library already (their indices), for the cards."""
    job = JOBS.get(job_id)
    if not job:
        raise HTTPException(404, "Unknown paper.")
    with job.lock:
        refs = list(job.refs)
    found = []
    for i, ref in enumerate(refs):
        parsed = ref["parsed"]
        if _in_library(ref, parsed, resolver.ref_key(parsed)):
            found.append(i)
    return {"saved": found}


def _in_library(ref: dict, parsed: dict, key: str) -> str | None:
    """The saved paper that a cited paper is: also one saved another way (dropped in, by arXiv link,
    or from another paper's reference list), matched by arXiv ID or title."""
    meta = resolver.cached(parsed) or {}
    d = ref.get("display") or {}
    return library.match(key, parsed.get("arxiv") or meta.get("arxiv") or d.get("arxiv"),
                         (meta.get("title"), d.get("title"), parsed.get("title")))


@app.post("/api/jobs/{job_id}/refs/{idx}/library")
def save_cited(job_id: str, idx: int, folder: str = ""):
    """Put a cited paper into the library (its PDF is downloaded if need be), without opening it: in the
    given folder, else in none."""
    job, ref, parsed, key = _cited(job_id, idx)
    title = (ref.get("display") or {}).get("title") or parsed.get("title") or "paper"
    found = _in_library(ref, parsed, key)
    if found and not library.waits(found):          # already there: nothing to download
        return {"key": found, "new": False}
    try:
        data = _cited_pdf(parsed, key)
    except HTTPException as e:
        if e.status_code != 404:
            raise
        if found:                    # waiting for its PDF already
            return {"key": found, "new": False, "nopdf": True}
        # no PDF to be had (e.g. behind a paywall): saved without it, to add the PDF later
        meta = resolver.cached(parsed) or {}
        abstract = (abstracts.cached(key) or {}).get("text")
        known = _known(ref)
        if not known["authors"] and parsed.get("authors"):      # as the reference list gives them
            known["authors"] = [str(parsed["authors"])]
        try:
            wkey, new = library.add_waiting(
                key, title, f"cited in {job.paper.get('title') or 'a paper'}", folder, known,
                {k: v for k, v in parsed.items() if k in ("raw", "title", "authors", "first_author", "year", "venue", "arxiv")},
                doi=meta.get("doi"), arxiv=meta.get("arxiv"), abstract=abstract, thumb=resolver.thumb_path(key))
        except ValueError:
            raise HTTPException(400, "Unknown folder.")
        return {"key": wkey, "new": new, "nopdf": True}
    if found:                        # waiting for its PDF: here it is
        pkey = library.attach_pdf(found, data, f"{title}.pdf")
        _drop_cited(key, pkey)
        return {"key": pkey, "new": False, "attached": True}
    pkey = hashlib.sha1(data).hexdigest()[:20]
    try:
        new = library.add(pkey, data, title, f"cited in {job.paper.get('title') or 'a paper'}", ref_key=key, folder=folder)
    except ValueError:
        raise HTTPException(400, "Unknown folder.")
    try:
        pages = len(pymupdf.open(stream=data, filetype="pdf"))
    except Exception:
        pages = None
    library.update(pkey, title=title, pages=pages)
    threading.Thread(target=library.fill_meta, args=(pkey, data, title, _known(ref)), daemon=True).start()
    _drop_cited(key, pkey)
    return {"key": pkey, "new": new}


@app.get("/api/jobs/{job_id}/page/{n}")
def get_page(job_id: str, n: int, w: int = 1200, dark: bool = False):
    """A page of the paper as an image, for reader mode."""
    job = JOBS.get(job_id)
    if not job or not job.pdf or not 0 <= n < len(job.paper.get("pages") or []):
        raise HTTPException(404, "Unknown page.")
    w = max(400, min(3200, round(w / 200) * 200))    # a few fixed sizes, so they can be cached
    return Response(job.render_page(n, w, dark), media_type="image/jpeg",
                    headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/jobs/{job_id}/page/{n}/region")
def get_page_region(job_id: str, n: int, x0: float, y0: float, x1: float, y1: float, dark: bool = False):
    """A part of a page (a figure or formula with a note on it), for the paper's notes page."""
    job = _job(job_id)
    if not 0 <= n < len(job.paper.get("pages") or []):
        raise HTTPException(404, "Unknown page.")
    try:
        img = job.region(n, [x0, y0, x1, y1], dark)
    except ValueError:
        raise HTTPException(400, "Empty region.")
    return Response(img, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/jobs/{job_id}/page/{n}/links")
def get_page_links(job_id: str, n: int):
    """The links of a page (web addresses, figure and section references), for reader mode."""
    job = JOBS.get(job_id)
    if not job or not job.pdf or not 0 <= n < len(job.paper.get("pages") or []):
        raise HTTPException(404, "Unknown page.")
    return JSONResponse(job.page_links(n), headers={"Cache-Control": "private, max-age=86400"})


@app.get("/api/jobs/{job_id}/page/{n}/text")
def get_page_text(job_id: str, n: int):
    """The text lines of a page, for selecting and copying text in reader mode."""
    job = JOBS.get(job_id)
    if not job or not job.pdf or not 0 <= n < len(job.paper.get("pages") or []):
        raise HTTPException(404, "Unknown page.")
    return JSONResponse(job.page_text(n), headers={"Cache-Control": "private, max-age=86400"})




def _locate(job: Job, rect: list[float]) -> dict:
    """Where a spot of the paper is: its section, its place in reading order, and its line - the
    review copy's printed line number if there is one, else the line within its page column."""
    page, x0, y0, x1, y1 = rect[:5]
    page = int(page)
    cy = (y0 + y1) / 2
    start = (job.paper.get("supp") or {}).get("start")
    if start is not None and page >= start:
        return _locate_supp(job, page, x0, x1, cy, start)
    best, best_score = None, None
    for i, (p, a, b, c, d, sec) in enumerate(job.lines):
        if p != page:
            continue
        ox = min(x1, c) - max(x0, a)
        oy = min(y1, d) - max(y0, b)
        if ox > 0 and oy > 0:
            score = -ox * oy                      # overlapping lines: the largest overlap wins
        else:                                     # else the nearest line
            dx = max(0, a - x1, x0 - c)
            score = 1e6 + dx + abs((b + d) / 2 - cy) * 3
        if best_score is None or score < best_score:
            best, best_score = i, score
    out = {"section": None, "order": [page, cy, x0], "line": None, "page": page + 1, "page_line": None}
    if best is None:
        return out
    p, a, b, c, d, sec = job.lines[best]
    out["section"] = sec
    out["order"] = [best, x0]
    lcy = (b + d) / 2
    # printed line numbers: the margin on the line's side (two-column review copies number each
    # column in its own margin), else any margin
    pages = job.paper.get("pages") or []
    pw = pages[page][0] if 0 <= page < len(pages) else 600
    nums = [n for n in job.line_numbers if n[0] == page]
    left = (a + c) / 2 < pw / 2
    for want in (True, False):
        cand = [n for n in nums if (((n[1] + n[3]) / 2 < pw / 2) == left) == want]
        if cand:
            n = min(cand, key=lambda n: abs((n[2] + n[4]) / 2 - lcy))
            if abs((n[2] + n[4]) / 2 - lcy) <= max(4.0, 0.7 * (d - b)):
                out["line"] = n[5]
                break
    # line within the page column: lines on this page that share the column, above this one
    out["page_line"] = 1 + sum(1 for q in job.lines
                               if q[0] == page and q[1] < c and q[3] > a and (q[2] + q[4]) / 2 < lcy - 1)
    return out


def _locate_supp(job: Job, page: int, x0: float, x1: float, cy: float, start: int) -> dict:
    """A spot in the supplementary material: its own section, after the paper; the line within
    its page column (supplements have no printed line numbers)."""
    try:
        lines = job.page_text(page)
    except Exception:
        lines = []
    near = min(lines, key=lambda q: (max(0, q[0] - x1, x0 - q[2]), abs((q[1] + q[3]) / 2 - cy)), default=None)
    page_line = None
    if near:
        a, c, lcy = near[0], near[2], (near[1] + near[3]) / 2
        page_line = 1 + sum(1 for q in lines if q[0] < c and q[2] > a and (q[1] + q[3]) / 2 < lcy - 1)
    return {"section": "supp", "order": [10_000_000 + page * 10_000 + cy, x0], "line": None,
            "page": page + 1, "page_line": page_line, "supp_page": page - start + 1}


@app.post("/api/jobs/{job_id}/locate")
def locate(job_id: str, rects: list[list[float]]):
    """Section, reading order and line of each given spot [page, x0, y0, x1, y1] (PDF points)."""
    job = JOBS.get(job_id)
    if not job or not job.paper:
        raise HTTPException(404, "Unknown job.")
    return [_locate(job, r) for r in rects[:2000]]


def _job(job_id: str) -> Job:
    job = JOBS.get(job_id)
    if not job or not job.pdf:
        raise HTTPException(404, "Unknown job.")
    return job


def _keep(job: Job) -> bool:
    """Make sure the paper is in the library (before something of yours is saved for it, or when
    you add it)."""
    if not library.has(job.key):
        source = (f"cited in {job.cited_in}" if job.cited_in else f"cites {job.cites}" if job.cites
                  else "cited paper")
        library.add(job.key, job.pdf, job.name, source, ref_key=job.ref_key)
        if job.paper.get("pages"):
            library.update(job.key, title=job.paper.get("title"), pages=len(job.paper["pages"]))
        threading.Thread(target=library.fill_meta, args=(job.key, job.pdf, job.paper.get("title"), job.known),
                         daemon=True).start()
        _snapshot_soon(job)
        _drop_cited(job.ref_key, job.key)
    return True


def _identity(job: Job) -> tuple[str | None, list[str]]:
    """The open paper's arXiv ID (from the library, or the arXiv stamp on its first page) and titles."""
    i = library.info(job.key) if library.has(job.key) else {}
    arxiv = i.get("arxiv")
    if not arxiv and job.pdf:
        try:
            first = pymupdf.open(stream=job.pdf, filetype="pdf")[0].get_text()
        except Exception:
            first = ""
        m = re.search(r"arXiv:\s*(\d{4}\.\d{4,5})", first or "")
        arxiv = m.group(1) if m else None
    return arxiv, [t for t in (i.get("title"), job.paper.get("title")) if t]


@app.get("/api/jobs/{job_id}/cited-by/library")
def cited_by_library(job_id: str):
    job = _job(job_id)
    arxiv, titles = _identity(job)
    return {"papers": library.cited_by(job.key, arxiv, titles)}


@app.get("/api/jobs/{job_id}/cited-by/online")
def cited_by_online(job_id: str, fresh: bool = False, cached: bool = False):
    """cached: only an earlier lookup ({"not_cached": true} if there is none), nothing asked online."""
    arxiv, titles = _identity(_job(job_id))
    return _citing_online(arxiv, titles, fresh, cached)


# the same for a paper of the library that is not open (its preview in the library)
def _lib_identity(key: str) -> tuple[str | None, list[str]]:
    i = library.info(_lib_key(key))
    return i.get("arxiv"), [t for t in (i.get("title"),) if t]


@app.get("/api/library/{key}/cited-by/library")
def library_cited_by_library(key: str):
    arxiv, titles = _lib_identity(key)
    return {"papers": library.cited_by(key, arxiv, titles)}


@app.get("/api/library/{key}/cited-by/online")
def library_cited_by_online(key: str, fresh: bool = False, cached: bool = False):
    arxiv, titles = _lib_identity(key)
    return _citing_online(arxiv, titles, fresh, cached)


def _citing_online(arxiv: str | None, titles: list[str], fresh: bool, cached: bool) -> dict:
    if not arxiv and not titles:
        return {"source": "Semantic Scholar", "total": 0, "papers": [], "unknown": True}
    res = resolver.citing_papers(arxiv, titles[0] if titles else None, fresh, cached)
    for p in res.get("papers") or []:       # which of them are saved already; short venue names; teasers
        p["library"] = library.match(None, p.get("arxiv"), (p.get("title"),))
        p["venue_short"] = venues.short_venue(p.get("venue")) if p.get("venue") else None
        p["thumb"] = None
        if p["library"]:
            i = library.info(p["library"])
            if (library.paper_dir(p["library"]) / "teaser.jpg").exists():
                p["thumb"] = f"/api/library/{p['library']}/teaser?v={i.get('added') or ''}{'-' + str(i['teaser_own']) if i.get('teaser_own') else ''}"
        elif p.get("arxiv") and resolver.thumb_path(resolver.ref_key({"arxiv": p["arxiv"]})).exists():
            p["thumb"] = f"/thumbs/{resolver.ref_key({'arxiv': p['arxiv']})}.jpg"
    return res


# a citing paper on arXiv: its teaser (Figure 1, found as for a cited paper's card, when the page asks for it),
# and the paper itself, opened in the app (not saved: it joins the library like a cited paper, once you write
# a note on it or add it)
_ARXIV_ID = re.compile(r"\d{4}\.\d{4,5}(v\d+)?|[a-z-]+(\.[A-Z]{2})?/\d{7}(v\d+)?")
_citing_teasers = threading.Semaphore(3)          # (arXiv is asked politely: a few at a time)


def _arxiv_id(a: str) -> str:
    a = (a or "").strip()
    if not _ARXIV_ID.fullmatch(a):
        raise HTTPException(400, "Not an arXiv ID.")
    return a


@app.get("/api/citing-teaser")
def citing_teaser(arxiv: str):
    a = _arxiv_id(arxiv)
    key = resolver.ref_key({"arxiv": a})
    path = resolver.thumb_path(key)
    if not path.exists():
        neg = resolver.CACHE.get_entry("nothumb:" + key)
        if neg is not None and (neg[0].get("reason") == "no figure" or neg[1] < resolver.DAY):
            raise HTTPException(404, "No teaser.")
        with _citing_teasers:
            if not path.exists():
                jpeg, pdf = None, None
                page = resolver.fetch_arxiv_html(a)            # 1) arXiv HTML: the authors' own Figure 1
                if page:
                    jpeg = teaser_from_html(page[0], page[1], resolver.fetch_bytes)
                if jpeg is None:                               # 2) the PDF: the region above "Figure 1"
                    pdf = resolver.download_pdf([f"https://arxiv.org/pdf/{a}"], max_bytes=60_000_000)
                    res = extract_teaser(pdf) if pdf else None
                    jpeg = res[0] if res else None
                if not jpeg:
                    resolver.CACHE.put("nothumb:" + key, {"reason": "no figure" if pdf else "download failed"})
                    raise HTTPException(404, "No teaser.")
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(jpeg)
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=2592000"})


class CitingIn(BaseModel):
    arxiv: str
    title: str = ""
    cites: str = ""                 # the title of the paper it cites (where it was opened from)
    authors: list[str] = []
    venue: str | None = None
    year: int | None = None


@app.post("/api/cited-by/open")
def open_citing(body: CitingIn):
    a = _arxiv_id(body.arxiv)
    key = resolver.ref_key({"arxiv": a})
    with _open_lock:
        if OPENED.get(key) in JOBS and JOBS[OPENED[key]].status != "error":
            return {"id": OPENED[key]}
    found = library.match(None, a, (body.title,) if body.title else ())
    try:
        data = library.pdf(found) if found else None
    except OSError:
        data = None
    if not data:
        path = _cited_file(key)                    # (downloaded once, kept until the paper is in the library)
        if path.exists():
            data = path.read_bytes()
        else:
            data = resolver.download_pdf([f"https://arxiv.org/pdf/{a}"])
            if not data:
                raise HTTPException(404, "Could not download it from arXiv.")
            PDF_DIR.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    out = _start(body.title or a, data, source=", ".join(filter(None, [body.title, "citing paper"])))
    new = JOBS[out["id"]]
    new.ref_key, new.cites = key, body.cites or None
    new.known = {"authors": body.authors, "venue": body.venue, "year": body.year}
    with _open_lock:
        OPENED[key] = out["id"]
    return out


@app.get("/api/jobs/{job_id}/library")
def job_in_library(job_id: str):
    key = _job(job_id).key
    saved = library.has(key)
    path = library.info(key).get("pdf") if saved else None
    return {"saved": saved, "key": key if saved else None, "reading": bool(saved and library.info(key).get("reading")),
            "folder": path.rsplit("/", 1)[0] if path and "/" in path else ""}


@app.post("/api/jobs/{job_id}/library")
def save_job(job_id: str):
    """Add the open paper (e.g. a cited paper opened with "Read this paper") to the library."""
    job = _job(job_id)
    _keep(job)
    return {"saved": True, "key": job.key}


@app.get("/api/jobs/{job_id}/notes")
def get_notes(job_id: str):
    return JSONResponse(library.notes(_job(job_id).key))


@app.put("/api/jobs/{job_id}/notes")
def put_notes(job_id: str, body: list[dict] | dict):
    """The notes as they are on the page; had: the ids of all it knew. One it didn't know (it came from Zotero, or
    another computer, meanwhile) stays."""
    job = _job(job_id)
    notes, had = (body, None) if isinstance(body, list) else (body.get("notes") or [], body.get("had"))
    if notes or library.has(job.key):
        _keep(job)
        with library._lock:
            if had is not None:
                known = {*had, *(n.get("id") for n in notes)}
                notes = notes + [n for n in library.notes(job.key) if isinstance(n, dict) and n.get("id") not in known]
            library.save_notes(job.key, notes)
    return {"ok": True, "count": len(notes)}


@app.put("/api/jobs/{job_id}/teaser")
def put_teaser(job_id: str, rect: list[float]):
    """Make a box in the paper, [page, x0, y0, x1, y1], its teaser image in the library."""
    job = _job(job_id)
    if len(rect) != 5 or not 0 <= int(rect[0]) < len(job.paper.get("pages") or []):
        raise HTTPException(404, "Unknown page.")
    try:
        img = job.teaser(int(rect[0]), rect[1:])
    except ValueError:
        raise HTTPException(400, "Empty region.")
    _keep(job)
    library.set_teaser(job.key, img)
    return {"ok": True}


def _save_general(key: str, bullets: list[str], body: dict) -> list[str]:
    """base: what the page started from. Lines that came since then (from Zotero, or another computer) stay, and those
    that went meanwhile don't come back. Returns what is saved."""
    base = body.get("base")
    with library._lock:
        if isinstance(base, list):
            there, base = [b.strip() for b in library.general(key) if b.strip()], {str(b).strip() for b in base}
            bullets = [b for b in bullets if b in there or b not in base]
            bullets += [b for b in there if b not in base and b not in bullets]
        library.save_general(key, bullets)
    return bullets


def _clean_general(body: dict) -> list[str]:
    """General notes as they are saved: one list of bullet points, without empty ones."""
    return [str(b).strip() for b in (body.get("bullets") or [])[:1000] if str(b).strip()]


@app.get("/api/jobs/{job_id}/authors")
def get_authors(job_id: str):
    """The authors of the open paper, to show which cited papers are by the same people."""
    job = _job(job_id)
    if job.authors is None:
        found = (library.info(job.key).get("authors") if library.has(job.key) else None) \
            or (job.known or {}).get("authors")
        if not found and job.pdf:
            try:
                found = papermeta.detect(job.pdf, job.paper.get("title"))["authors"]
            except Exception:
                traceback.print_exc()
        job.authors = [a for a in (found or []) if a and a != "Anonymous"]
    return {"authors": job.authors}


@app.get("/api/jobs/{job_id}/general")
def get_general(job_id: str):
    return JSONResponse({"bullets": library.general(_job(job_id).key)})


@app.put("/api/jobs/{job_id}/general")
def put_general(job_id: str, body: dict):
    job = _job(job_id)
    bullets = _clean_general(body)
    if bullets or library.has(job.key):
        _keep(job)
        bullets = _save_general(job.key, bullets, body)
    return {"ok": True, "count": len(bullets), "bullets": bullets}


@app.get("/api/library/{key}/general")
def get_library_general(key: str):
    return JSONResponse({"bullets": library.general(_lib_key(key))})


@app.put("/api/library/{key}/general")
def put_library_general(key: str, body: dict):
    return {"ok": True, "bullets": _save_general(_lib_key(key), _clean_general(body), body)}


@app.get("/api/jobs/{job_id}/review")
def get_review(job_id: str):
    return JSONResponse(library.review(_job(job_id).key))


@app.put("/api/jobs/{job_id}/review")
def put_review(job_id: str, review: dict):
    job = _job(job_id)
    if any(str(v).strip() for v in (review.get("fields") or {}).values()) or library.has(job.key):
        _keep(job)
        library.save_review(job.key, review)
    return {"ok": True}


# ---------------------------------------------------------------------------- library
_KEY = re.compile(r"[0-9a-f]{20}")


def _lib_key(key: str, pdf: bool = False) -> str:
    """A paper of the library (pdf: one that has its PDF, not one waiting for it)."""
    if not _KEY.fullmatch(key) or not library.exists(key):
        raise HTTPException(404, "That paper is not in the library.")
    if pdf and library.waits(key):
        raise HTTPException(409, "This paper has no PDF yet: add it in the paper's side panel.")
    return key


@app.post("/api/library/{key}/pdf")
async def attach_library_pdf(key: str, file: UploadFile = File(...)):
    """The PDF of a paper that waited for it."""
    key = _lib_key(key)
    if not library.waits(key):
        raise HTTPException(400, "This paper has its PDF already.")
    data = await file.read()
    if not data.startswith(b"%PDF-"):
        raise HTTPException(400, "That file is not a PDF.")
    try:
        return {"key": library.attach_pdf(key, data, file.filename or None)}
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/library/{key}/find-pdf")
def find_library_pdf(key: str):
    """Look online again for the PDF of a paper that waits for it."""
    key = _lib_key(key)
    i = library.info(key)
    if not i.get("nopdf"):
        return {"key": key, "found": True}
    ref = i.get("ref") or {"title": i.get("title")}
    rk = i.get("ref_key") or resolver.ref_key(ref)
    try:
        data = _cited_pdf(ref, rk, fresh=True)
    except HTTPException:
        library.update(key, pdf_checked=time.time())
        return {"key": key, "found": False}
    pkey = library.attach_pdf(key, data, f"{i.get('title') or 'paper'}.pdf")
    _drop_cited(rk, pkey)
    return {"key": pkey, "found": True}


@app.get("/api/library-graph")
def get_library_graph():
    return library.graph()


@app.get("/api/library-lab")
def get_library_lab():
    """What the test views need besides the listing: abstracts, citations, often-cited papers not saved."""
    return library.lab()


@app.get("/api/discover")
def get_discover(since: float | None = None):
    """Papers that are not saved but cite the saved ones or are cited by them (test view Explore)."""
    return JSONResponse(library.discover(since))


class LookIn(BaseModel):
    on: bool = True


@app.post("/api/discover/look")
def post_discover_look(body: LookIn):
    """Look up (in the background) the papers citing each saved paper whose citing papers are not known yet; or stop."""
    library.look_up_citing(body.on)
    return library.discover()


@app.get("/api/library")
def get_library():
    lst = library.listing()
    # papers whose cited papers were never looked up completely (e.g. added, never opened, and the
    # app closed): look them up now, a few at a time, so it all reaches the library folder
    running = {j.key for j in JOBS.values() if j.status not in ("done", "error") or j.abs_done < j.abs_total}
    todo = [p["key"] for p in lst["papers"] if not p.get("cached") and p["key"] not in running
            and not any(j.key == p["key"] for j in JOBS.values())]
    for key in todo[:max(0, 3 - len(running))]:
        data = library.pdf(key)
        if data:
            i = library.info(key)
            _start(i.get("file") or i.get("title") or "paper.pdf", data, save=True, source=i.get("source"), touch=False)
    return lst


@app.get("/api/library-search")
def get_library_search(q: str = ""):
    return library.search(q[:300])


@app.get("/api/library/{key}/card")
def get_library_card(key: str):
    """One paper as in the listing (title, authors, folder, teaser...): the card shown when it was just added."""
    c = library.card(_lib_key(key))
    if c is None:
        raise HTTPException(404, "Not in the library.")
    busy = any(j.key == c["key"] and j.status not in ("done", "error") for j in list(JOBS.values()))
    return {**c, "busy": busy}


@app.get("/api/library/{key}/details")
def get_library_details(key: str):
    return library.details(_lib_key(key))


@app.get("/api/library/{key}/links")
def get_library_links(key: str):
    """The web links in a saved paper, its own project page and code first (links.py)."""
    try:
        return {"links": library.links(_lib_key(key))}
    except HTTPException:
        raise
    except Exception:
        traceback.print_exc()
        return {"links": [], "failed": True}


@app.get("/api/jobs/{job_id}/links")
def get_job_links(job_id: str):
    """The same for the open paper."""
    job = _job(job_id)
    if job.links is None and job.pdf:
        try:
            job.links = library.links(job.key, job.pdf) if library.has(job.key) else links.find(job.pdf)
        except Exception:
            traceback.print_exc()
            return {"links": [], "failed": True}
    return {"links": job.links or []}


# ---- the papers visited last (the start page), kept in the library folder (history.py)
@app.get("/api/history")
def get_history():
    return {"papers": history.papers()}


@app.post("/api/jobs/{job_id}/visit")
def visit_job(job_id: str):
    """The paper is on the screen."""
    job = _job(job_id)
    i = library.info(job.key)
    known = job.known or {}
    ref = job.ref_key or i.get("ref_key")
    history.visit({"key": job.key, "title": i.get("title") or job.paper.get("title") or job.name,
                   "authors": i.get("authors") or known.get("authors") or job.authors, "venue": i.get("venue") or known.get("venue"),
                   "year": i.get("year") or known.get("year"), "arxiv": i.get("arxiv"), "ref": ref})
    if not i.get("authors") and not known.get("authors") and job.authors is None:
        history.set_authors(job.key, get_authors(job_id)["authors"])        # (looking them up can take a moment)
    return {"ok": True}


@app.post("/api/history/{key}/open")
def open_visited(key: str):
    """Open a visited paper: from the library, or (one only read, not saved) from its copy in the cache or online."""
    v = history.get(key)
    if not v:
        raise HTTPException(404, "It is not in the list any more.")
    if library.has(key):
        return open_library_paper(key)
    live = [j for j in JOBS.values() if j.key == key and j.status != "error"]
    if live:
        return {"id": max(live, key=lambda j: j.started).id}
    ref = v.get("ref")
    arxiv = v.get("arxiv") or (ref[6:].replace("_", ".") if ref and ref.startswith("arxiv_") else None)
    found = library.match(ref, arxiv, (v.get("title"),))     # added meanwhile (another copy of it)
    if found and library.has(found):
        return open_library_paper(found)
    if not ref:
        raise HTTPException(404, "This paper is no longer in the library.")
    data = _cited_pdf({"title": v.get("title"), **({"arxiv": arxiv} if arxiv else {})}, ref)
    out = _start(v.get("title") or "paper.pdf", data, source=", ".join(filter(None, [v.get("title"), "cited paper"])))
    new = JOBS[out["id"]]
    new.ref_key, new.known = ref, {"authors": v.get("authors") or [], "venue": v.get("venue"), "year": v.get("year")}
    with _open_lock:
        OPENED[ref] = out["id"]
    return out


@app.delete("/api/history/{key}")
def delete_visited(key: str):
    history.remove(key)
    return {"ok": True}


@app.delete("/api/history")
def delete_history():
    history.clear()
    return {"ok": True}


# ---- ideas (the Ideas page): notes of your own, kept in the library folder (ideas.py)
class IdeaIn(BaseModel):
    title: str = ""
    text: str = ""
    base: float | None = None          # when it was last changed, as the page knows it


@app.get("/api/ideas")
def get_ideas():
    return {"ideas": ideas.all_ideas()}


@app.post("/api/ideas")
def post_idea(body: IdeaIn):
    return {"idea": ideas.create(body.title, body.text)}


@app.put("/api/ideas/{iid}")
def put_idea(iid: str, body: IdeaIn):
    try:
        return ideas.save(iid, body.title, body.text, body.base)
    except ValueError as e:
        raise HTTPException(400, str(e))
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))


@app.delete("/api/ideas/{iid}")
def delete_idea(iid: str):
    try:
        ideas.delete(iid)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.get("/api/library-notes")
def get_library_notes():
    """Every note of the library, by paper (the page with all notes)."""
    return {"papers": library.all_notes()}


REGIONS = resolver.CACHE_DIR / "regions"      # images of the boxes with a note, made again when missing
_region_lock = threading.Lock()


@app.get("/api/library/{key}/region")
def get_library_region(key: str, p: int, x0: float, y0: float, x1: float, y1: float, dark: bool = False):
    """A part of a saved paper's page p (pages of the supplementary material count on after the paper's
    last one), without opening the paper."""
    key = _lib_key(key)
    supp = library.supp_path(key)
    st = supp.stat() if supp else None           # another supplement: other pages behind the paper's
    name = json.dumps([key, p, x0, y0, x1, y1, [st.st_size, int(st.st_mtime)] if st else None] + (["dark"] if dark else []))
    f = REGIONS / f"{hashlib.sha1(name.encode()).hexdigest()}.jpg"
    if not f.exists():
        with _region_lock:                       # one at a time: PyMuPDF is not made for threads
            if not f.exists():
                data = library.pdf(key)
                if not data or p < 0:
                    raise HTTPException(404, "No such page.")
                doc = pymupdf.open(stream=data, filetype="pdf")
                n = p
                if p >= len(doc):
                    n, more = p - len(doc), library.supp_pdf(key)
                    doc = pymupdf.open(stream=more, filetype="pdf") if more else None
                if doc is None or n >= len(doc):
                    raise HTTPException(404, "No such page.")
                try:
                    img = _region_jpeg(doc[n], [x0, y0, x1, y1], dark)
                except ValueError:
                    raise HTTPException(400, "Empty region.")
                library._write_bytes(f, img)
    return FileResponse(f, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


# the Map's teasers without the white of their paper (teaser_cut.py): made once per teaser, for light and dark, and
# kept on this computer. A few are made while the page waits for them; of many (a library shown so for the first
# time) the page gets the teasers as they are, and asks which are left (/api/teaser-cuts) to load the others again
CUTS = resolver.CACHE_DIR / "cuts"
_cuts_todo: dict[str, Path] = {}                 # file name -> the teaser it is made from
_cuts_cond = threading.Condition()
_cuts_busy = False


def _cut_name(key: str, st) -> str:
    return f"{key}-{teaser_cut.VERSION}-{st.st_mtime_ns:x}-{st.st_size:x}"


def _make_cuts() -> None:
    global _cuts_busy
    while True:
        with _cuts_cond:
            if not _cuts_todo:
                _cuts_busy = False
                _cuts_cond.notify_all()
                return
            name, src = next(iter(_cuts_todo.items()))
        try:
            made = teaser_cut.cut_teaser(src.read_bytes())
        except Exception:
            made = None                          # not an image that can be read: shown as it is
        try:
            key = name.rsplit("-", 3)[0]
            for old in CUTS.glob(f"{key}-*.webp"):
                if old.name.rsplit("-", 4)[0] == key:
                    old.unlink(missing_ok=True)      # of the paper's teaser before
            for mode, data in zip(("light", "dark"), made or (b"", b"")):        # (empty: nothing to take away)
                library._write_bytes(CUTS / f"{name}-{mode}.webp", data)
        except OSError:
            pass
        with _cuts_cond:
            _cuts_todo.pop(name, None)
            _cuts_cond.notify_all()


def _cut_file(key: str, src: Path, dark: bool) -> Path | None:
    """The teaser without its white, or None when it is not there yet."""
    global _cuts_busy
    name = _cut_name(key, src.stat())
    f = CUTS / f"{name}-{'dark' if dark else 'light'}.webp"
    if f.exists():
        return f
    with _cuts_cond:
        _cuts_todo[name] = src
        if not _cuts_busy:
            _cuts_busy = True
            threading.Thread(target=_make_cuts, daemon=True).start()
        if len(_cuts_todo) <= 3:
            _cuts_cond.wait_for(lambda: name not in _cuts_todo, timeout=2)
    return f if f.exists() else None


@app.get("/api/teaser-cuts")
def teaser_cuts_left():
    with _cuts_cond:
        return {"todo": [name.rsplit("-", 3)[0] for name in _cuts_todo]}


@app.get("/api/library/{key}/teaser")
def get_library_teaser(key: str, cut: bool = False, dark: bool = False, small: bool = False):
    key = _lib_key(key)
    p = library.paper_dir(key) / "teaser.jpg"
    if not p.exists():
        raise HTTPException(404, "No teaser.")
    keep = "private, max-age=3600"
    if cut:
        f = _cut_file(key, p, dark)
        if f and f.stat().st_size:
            if small:
                s = f.with_name(f.stem + ".s.webp")
                if not s.exists():
                    library._write_bytes(s, teaser_cut.small(f.read_bytes()))
                f = s
            return FileResponse(f, media_type="image/webp", headers={"Cache-Control": keep})
        if not f:
            keep = "no-store"
    return FileResponse(p, media_type="image/jpeg", headers={"Cache-Control": keep})


@app.delete("/api/library/{key}/teaser")
def delete_library_teaser(key: str):
    """Take the automatic teaser (Figure 1) again instead of the box chosen by hand."""
    try:
        library.reset_teaser(_lib_key(key))
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.post("/api/library/{key}/open")
def open_library_paper(key: str):
    """Open a saved paper: the job already running for it, or a new one (with the cited papers'
    lookups, abstracts and teasers taken from the library first, so nothing is fetched again)."""
    key = _lib_key(key, pdf=True)
    live = [j for j in JOBS.values() if j.key == key and j.status != "error"]
    if live:
        job = max(live, key=lambda j: j.started)
        library.update(key, opened=time.time())
        return {"id": job.id}
    data = library.pdf(key)
    if not data:
        raise HTTPException(404, "The PDF is missing from the library folder.")
    try:
        library.load_cache(key)
    except Exception:
        traceback.print_exc()
    i = library.info(key)
    out = _start(i.get("file") or i.get("title") or "paper.pdf", data, save=True, source=i.get("source"))
    return out


@app.post("/api/library/{key}/supp")
async def add_supp(key: str, file: UploadFile = File(...)):
    """Attach supplementary material to a saved paper (replaces an earlier one)."""
    key = _lib_key(key, pdf=True)
    data = await file.read()
    if not data.startswith(b"%PDF-"):
        raise HTTPException(400, "That file is not a PDF.")
    if hashlib.sha1(data).hexdigest()[:20] == key:
        raise HTTPException(400, "That is the paper itself.")
    try:
        n = len(pymupdf.open(stream=data, filetype="pdf"))
    except Exception:
        raise HTTPException(400, "Could not read that PDF.")
    name = file.filename or "supplementary.pdf"
    library.set_supp(key, data, name, n)
    for job in list(JOBS.values()):
        if job.key == key:
            job.set_supp(data, name)
    return {"ok": True, "name": name, "pages": n}


@app.delete("/api/library/{key}/supp")
def delete_supp(key: str):
    key = _lib_key(key)
    library.remove_supp(key)
    for job in list(JOBS.values()):
        if job.key == key:
            job.set_supp(None, None)
    return {"ok": True}


@app.patch("/api/library/{key}")
def patch_library_paper(key: str, body: dict):
    key = _lib_key(key)
    try:
        if "folder" in body:
            library.move(key, str(body["folder"] or ""))
        if body.get("title"):
            library.update(key, title=str(body["title"])[:300])
        if "reading" in body:
            library.set_reading(key, bool(body["reading"]))
        if "stack" in body:
            library.set_stack(key, str(body["stack"]) if body["stack"] else None)
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True, "path": library.info(key).get("pdf")}


@app.delete("/api/library/{key}")
def delete_library_paper(key: str):
    library.remove(_lib_key(key))
    return {"ok": True}


# A stack: papers that belong together (DINO, DINOv2), shown in the library as one card.
@app.put("/api/library-colors")
def put_folder_colours(body: dict):
    """Which colour each top-level folder has (library.folder_colours)."""
    try:
        library.save_folder_colours(body.get("colors") or {})
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.put("/api/library-layout")
def put_map_layout(body: dict):
    """The Map's layout: where each folder is (library.map_layout)."""
    try:
        stamp = body.get("stamp")
        library.save_map_layout(body.get("folders") or {}, stamp if isinstance(stamp, (int, float)) else 0)
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.post("/api/library-stacks")
def create_stack(body: dict):
    keys = [_lib_key(str(k)) for k in body.get("keys") or []]
    if len(keys) < 1:
        raise HTTPException(400, "Nothing to stack.")
    try:
        return {"id": library.make_stack(keys, str(body["into"]) if body.get("into") else None)}
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.patch("/api/library-stacks/{sid}")
def rename_stack(sid: str, body: dict):
    try:
        library.rename_stack(sid, str(body.get("name") or ""))
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.delete("/api/library-stacks/{sid}")
def delete_stack(sid: str):
    """Unstack: the papers are shown on their own again (nothing is deleted)."""
    try:
        library.unstack(sid)
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


# A folder of the library is a real folder in the library folder; its id is its path there.
@app.post("/api/library-folders")
def create_folder(body: dict):
    try:
        return {"id": library.create_folder(str(body.get("name") or "New folder"), str(body.get("parent") or ""))}
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.patch("/api/library-folders/{fid:path}")
def rename_folder(fid: str, body: dict):
    try:
        return {"id": library.rename_folder(fid, str(body.get("name") or ""))}
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.delete("/api/library-folders/{fid:path}")
def delete_folder(fid: str, empty: bool = False):
    """Remove a folder; its papers and sub-folders go up into the folder it is in. empty: only if it has none."""
    try:
        return {"ok": True, "removed": library.delete_folder(fid, empty)}
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


class FolderMoveIn(BaseModel):
    id: str
    to: str = ""                 # the folder it goes into ("" = the library folder itself)
    merge: bool = False          # its papers and sub-folders go in there and it is gone, instead of a folder inside it


@app.post("/api/folder-move")
def move_folder(body: FolderMoveIn):
    if zotero.running():
        raise HTTPException(409, "Papers are being imported from Zotero. Wait until that is done, or stop it.")
    try:
        return library.move_folder(body.id, body.to, body.merge)
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/folder-move/{token}/undo")
def undo_folder_move(token: str):
    if zotero.running():
        raise HTTPException(409, "Papers are being imported from Zotero. Wait until that is done, or stop it.")
    try:
        library.undo_move(token)
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.get("/api/library-prefs")
def get_prefs():
    return library.prefs()


@app.put("/api/library-prefs")
def put_prefs(body: dict):
    return library.save_prefs(body)


# ---------------------------------------------------------------------------- settings
@app.get("/api/settings")
def get_settings():
    lib = library.listing()
    return {"library_dir": str(library.root()), "default_dir": str(library.DEFAULT_ROOT),
            "papers": len(lib["papers"]), "suggestions": library.cloud_suggestions(), "version": __version__,
            "first_run": not library.settings().get("library_dir") and not lib["papers"]}


# The page's own settings (what it keeps in localStorage: note colours, the reader's zoom, hidden folders, …),
# also kept here, in this computer's data folder: the same in every browser or window that shows the page.
UI_STATE = resolver.CACHE_DIR / "ui-state.json"
_ui_lock = threading.Lock()


def ui_state() -> dict | None:
    d = library._read(UI_STATE, None)
    return d if isinstance(d, dict) else None


def merge_ui_state(set_: dict, delete: list | tuple = (), keep: bool = False) -> dict:
    """Write keys (keep: only those not saved yet) and delete keys; returns what is saved now."""
    with _ui_lock:
        d = ui_state() or {}
        for k, v in set_.items():
            if isinstance(k, str) and isinstance(v, str) and not (keep and k in d):
                d[k] = v
        for k in delete:
            d.pop(k, None)
        library._write(UI_STATE, d)
        return d


@app.get("/api/ui-state")
def get_ui_state():
    return {"state": ui_state()}


@app.post("/api/ui-state")
def post_ui_state(body: dict):
    """{set: {key: value}, del: [key], keep: bool}. keep: a page's own keys sent once, which don't replace
    saved ones (a browser or window that has not shown the page since this file was made)."""
    merge_ui_state(body.get("set") or {}, body.get("del") or [], bool(body.get("keep")))
    return {"ok": True}


RELEASES = "https://github.com/Florian-Barthel/paper_lib/releases"
_latest: dict = {}


@app.get("/api/app/update")
def get_update():
    """Whether a newer version is on GitHub (asked once per start, when the settings are opened)."""
    if not getattr(sys, "frozen", False):
        return {"newer": None}               # run from the code: git pull
    if "tag" not in _latest:
        try:
            r = httpx.get("https://api.github.com/repos/Florian-Barthel/paper_lib/releases/latest", timeout=8,
                          headers={"User-Agent": "paper-lib"})
            _latest["tag"] = r.json().get("tag_name") if r.status_code == 200 else None
        except (httpx.HTTPError, ValueError):
            return {"newer": None}
    nums = lambda v: [int(n) for n in re.findall(r"\d+", v or "")]
    tag = _latest["tag"]
    return {"newer": tag.lstrip("v") if tag and nums(tag) > nums(__version__) else None, "url": RELEASES}


@app.post("/api/settings")
def post_settings(body: dict):
    if zotero.running():
        raise HTTPException(409, "Papers are being imported from Zotero. Wait until that is done, or stop it.")
    try:
        return library.set_root(str(body.get("library_dir") or ""), bool(body.get("copy", True)))
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/settings/check")
def check_settings(body: dict):
    """What switching to a folder would mean (shown before it is done)."""
    try:
        return library.switch_info(str(body.get("library_dir") or ""))
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/settings/browse")
def browse_settings(body: dict):
    """A folder dialog on this computer."""
    try:
        return {"path": library.browse_folder(body.get("initial"))}
    except Exception as e:
        raise HTTPException(500, f"Could not open a folder dialog: {e}")


# ---------------------------------------------------------------------------- import from Zotero (zotero.py)
@app.get("/api/zotero")
def get_zotero(dir: str = ""):
    """What is in the Zotero library (of this folder, or the one found on this computer)."""
    try:
        return zotero.overview(dir.strip() or None)
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))


class ZoteroIn(BaseModel):
    dir: str
    collections: list[str]
    into: str = ""               # a folder to put all of it in
    notes: bool = True
    missing: bool = True         # also the papers whose PDF isn't on this computer


@app.post("/api/zotero/import")
def post_zotero_import(body: ZoteroIn):
    try:
        zotero.start(body.dir, body.collections, body.into.strip(), body.notes, body.missing,
                     lambda key: find_library_pdf(key)["found"])
    except (ValueError, OSError) as e:
        raise HTTPException(400, str(e))
    return zotero.STATE


@app.get("/api/zotero/import")
def get_zotero_import():
    return zotero.STATE


# ---- in step with Zotero (zotero_sync.py)
@app.get("/api/zotero/sync")
def get_zotero_sync(check: bool = False):
    """check: also look whether Zotero could be synced with, while the sync is off (for the settings page)."""
    return zotero_sync.check() if check else zotero_sync.status()


class SyncIn(BaseModel):
    do: str = ""                 # on (Zotero asks for permission), off, now
    opts: dict = {}              # what goes over by itself (zotero_sync.OPTS)
    folder: str | None = None    # ... and whether this folder does
    keep: bool = True


@app.post("/api/zotero/sync")
def post_zotero_sync(body: SyncIn):
    try:
        if body.do == "on":
            return zotero_sync.turn_on()
        if body.do == "off":
            return zotero_sync.turn_off()
        if body.opts or body.folder is not None:
            return zotero_sync.choose(body.opts, body.folder, body.keep)
        zotero_sync.look_now()
        return zotero_sync.status()
    except (zotero_sync.Problem, OSError) as e:
        raise HTTPException(400, str(e))


@app.get("/api/zotero/compare")
def get_zotero_compare():
    """What differs between this library and Zotero."""
    try:
        return zotero_sync.compare()
    except (zotero_sync.Problem, OSError) as e:
        raise HTTPException(400, str(e))


class SettleIn(BaseModel):
    group: str
    act: str
    ids: list[str]


@app.post("/api/zotero/settle")
def post_zotero_settle(body: SettleIn):
    """Make differences alike, one way or the other (zotero_sync.GROUPS), or no longer list them."""
    try:
        return zotero_sync.settle([(body.group, body.act, x) for x in body.ids])
    except (zotero_sync.Problem, ValueError, OSError) as e:
        raise HTTPException(400, str(e))


@app.post("/api/zotero/stop")
def stop_zotero_import():
    zotero.stop()
    return {"ok": True}


@app.get("/api/jobs/{job_id}/abstract/{idx}")
def get_abstract(job_id: str, idx: int):
    """The abstract of one cited paper: from the cache, else looked up now (and cached)."""
    job = JOBS.get(job_id)
    if not job or not 0 <= idx < len(job.refs):
        raise HTTPException(404, "Unknown reference.")
    parsed = job.refs[idx]["parsed"]
    meta = resolver.cached(parsed) or resolver.CACHE.get("meta:" + resolver.ref_key(parsed)) or {}
    a = abstracts.fetch(parsed, meta)
    with job.lock:
        job.refs[idx]["abstract"] = {"text": a.get("text"), "source": a.get("source")}
        job.refs[idx]["v"] = job.bump()
    return a


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/favicon.ico")
def favicon():
    """The tab's icon where no page names one (a PDF opened on its own)."""
    return FileResponse(STATIC / "favicon.ico")


# started last, once every function the workers call is defined
for _ in range(WORKERS):
    threading.Thread(target=_worker, daemon=True).start()
zotero_sync.start(find_library_pdf)
