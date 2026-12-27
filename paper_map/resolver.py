"""Resolve bibliography entries to paper metadata and a downloadable PDF.

Lookup order: Semantic Scholar (title match) -> OpenAlex (title search) -> arXiv API (title search).
Everything is cached in cache.db (see data_dir) so a paper is only looked up once.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import os
import re
import sqlite3
import threading
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import urlparse

import httpx

from .venues import short_venue, venue_from_note


def data_dir() -> Path:
    """This computer's working data (settings, lookups, images): .cache beside the code, or for the
    installed app the user's app data folder. The library itself is elsewhere (see library.py)."""
    if os.environ.get("PAPER_MAP_CACHE"):
        return Path(os.environ["PAPER_MAP_CACHE"])
    if not getattr(sys, "frozen", False):
        return Path(__file__).resolve().parent.parent / ".cache"
    home = Path.home()
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or home / "AppData" / "Local") / "Paper Lib"
    if sys.platform == "darwin":
        return home / "Library" / "Application Support" / "Paper Lib"
    return Path(os.environ.get("XDG_DATA_HOME") or home / ".local" / "share") / "paper-lib"


CACHE_DIR = data_dir()
THUMB_DIR = CACHE_DIR / "thumbs"
THUMB_DIR.mkdir(parents=True, exist_ok=True)

UA = "paper-lib/0.1 (local research tool)"
S2_KEY = os.environ.get("S2_API_KEY")
OPENALEX_KEY = os.environ.get("OPENALEX_API_KEY")  # optional; without it OpenAlex has a small daily budget
S2_FIELDS = "title,year,venue,publicationVenue,authors,externalIds,openAccessPdf,url,citationCount,abstract"


# --------------------------------------------------------------------------- utils

class HostLimiter:
    """Minimum spacing between requests to the same host (shared across threads)."""

    def __init__(self, intervals: dict[str, float], default: float = 0.2):
        self.intervals = intervals
        self.default = default
        self.next_ok: dict[str, float] = {}
        self.lock = threading.Lock()

    def wait(self, url: str) -> None:
        host = urlparse(url).netloc
        interval = next((v for k, v in self.intervals.items() if host.endswith(k)), self.default)
        with self.lock:
            now = time.monotonic()
            t = max(now, self.next_ok.get(host, 0.0))
            self.next_ok[host] = t + interval
        if t > now:
            time.sleep(t - now)


LIMITER = HostLimiter({
    "api.semanticscholar.org": 0.35 if S2_KEY else 1.1,
    "api.openalex.org": 0.15,
    "export.arxiv.org": 3.1,
    "arxiv.org": 1.0,
    "openaccess.thecvf.com": 0.5,
    "huggingface.co": 0.5,
})

_client = httpx.Client(headers={"User-Agent": UA}, timeout=httpx.Timeout(25.0, connect=10.0),
                       follow_redirects=True)


_host_paused: dict[str, float] = {}


def http_get(url: str, *, params=None, headers=None, retries: int = 3,
             return_429: bool = False) -> httpx.Response | None:
    host = urlparse(url).netloc
    for attempt in range(retries):
        if time.monotonic() < _host_paused.get(host, 0.0):
            return None  # service told us to back off (e.g. daily quota used up)
        LIMITER.wait(url)
        try:
            r = _client.get(url, params=params, headers=headers)
        except httpx.HTTPError:
            time.sleep(1.5 * (attempt + 1))
            continue
        if r.status_code == 429 and return_429:
            return r
        if r.status_code == 429 or r.status_code >= 500:
            try:
                wait = float(r.headers.get("retry-after", 0) or 0)
            except ValueError:
                wait = 0.0
            if wait > 20:
                _host_paused[host] = time.monotonic() + min(wait, 3600)
                print(f"[paper-lib] {host} is rate limiting us; skipping it for {min(wait, 3600) / 60:.0f} min")
                return None
            time.sleep(wait or 2.0 * (attempt + 1) ** 2)
            continue
        return r
    return None


def norm_title(t: str | None, join_hyphens: bool = True) -> str:
    if not t:
        return ""
    t = unicodedata.normalize("NFKD", t)
    t = "".join(c for c in t if not unicodedata.combining(c))
    if join_hyphens:
        # so "Complexity-aware", "Complexityaware" and "Real-Time"/"Realtime" compare equal
        t = re.sub(r"(?<=\w)[-\u2010\u2011]\s*(?=\w)", "", t)
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def title_sim(a: str | None, b: str | None) -> float:
    a, b = norm_title(a), norm_title(b)
    if not a or not b:
        return 0.0
    if a == b:
        return 1.0
    # titles in references sometimes drop / add a subtitle
    if len(a) > 20 and len(b) > 20 and (a.startswith(b) or b.startswith(a)):
        return 0.92
    return difflib.SequenceMatcher(None, a, b).ratio()


def _name_prefix(t: str | None) -> str | None:
    """The method name before a colon, e.g. "FisherRF" in "FisherRF: Active view selection ..."."""
    m = re.match(r"\s*([^:]{3,30}):\s", t or "")
    if not m or len(m.group(1).split()) > 3:
        return None
    name = norm_title(m.group(1))
    return name if len(name) >= 4 and re.search(r"[a-z]", name) else None


def title_match(candidate: str | None, title: str | None) -> bool:
    """Same paper? Also accepts a matching method name, since published titles often differ
    from the preprint ("FisherRF: Active view selection and mapping with ..." vs "FisherRF: Active
    View Selection and Uncertainty Quantification ..."); callers check authors/year as well."""
    if title_sim(candidate, title) >= 0.88:
        return True
    n = _name_prefix(title)
    return bool(n) and n == _name_prefix(candidate) and title_sim(candidate, title) >= 0.5


def surname(full: str | None) -> str | None:
    if not full:
        return None
    toks = full.replace(",", " ").split()
    if not toks:
        return None
    parts = [toks[-1]]
    i = len(toks) - 2
    while i >= 0 and toks[i].lower() in {"van", "von", "der", "den", "de", "del", "di", "da", "le", "la", "du"}:
        parts.insert(0, toks[i])
        i -= 1
    return " ".join(parts)


def consistent(meta: dict, ref: dict) -> bool:
    """Guard against same-title papers: first author / year must agree when known."""
    sur = norm_title(ref.get("first_author") or "").split()
    authors = [norm_title(a) for a in (meta.get("authors") or [])[:4] if a]
    if sur and authors and not any(sur[-1] in a.split() for a in authors):
        return False
    y1, y2 = ref.get("year"), meta.get("year")
    if y1 and y2 and abs(int(y1) - int(y2)) > 3:
        return False
    return True


def ref_key(ref: dict) -> str:
    if ref.get("arxiv"):
        return "arxiv_" + ref["arxiv"].replace(".", "_")
    base = norm_title(ref.get("title"), False) or norm_title(ref.get("raw"), False)
    return "t_" + hashlib.sha1(base.encode()).hexdigest()[:16]


# --------------------------------------------------------------------------- cache

class Cache:
    def __init__(self, path: Path):
        self.path = path
        self.lock = threading.Lock()
        with self._conn() as c:
            c.execute("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, data TEXT, ts REAL)")

    def _conn(self):
        return sqlite3.connect(self.path, timeout=30)

    def get(self, key: str) -> dict | None:
        entry = self.get_entry(key)
        return entry[0] if entry else None

    def get_entry(self, key: str) -> tuple[dict, float] | None:
        """(data, age in seconds) or None."""
        with self.lock, self._conn() as c:
            row = c.execute("SELECT data, ts FROM meta WHERE key=?", (key,)).fetchone()
        return (json.loads(row[0]), time.time() - (row[1] or 0)) if row else None

    def get_many(self, keys) -> dict[str, dict]:
        """Many entries in one go (one connection, not one per key)."""
        keys = list(dict.fromkeys(keys))
        out: dict[str, dict] = {}
        with self.lock:
            c = self._conn()
            try:
                for i in range(0, len(keys), 500):
                    chunk = keys[i:i + 500]
                    q = f"SELECT key, data FROM meta WHERE key IN ({','.join('?' * len(chunk))})"
                    for k, d in c.execute(q, chunk):
                        out[k] = json.loads(d)
            finally:
                c.close()
        return out

    def times(self, keys) -> dict[str, float]:
        """Which of the keys there are, and when each was kept (without reading what is in them)."""
        keys = list(dict.fromkeys(keys))
        out: dict[str, float] = {}
        with self.lock:
            c = self._conn()
            try:
                for i in range(0, len(keys), 500):
                    chunk = keys[i:i + 500]
                    out.update(c.execute(f"SELECT key, ts FROM meta WHERE key IN ({','.join('?' * len(chunk))})", chunk))
            finally:
                c.close()
        return out

    def put(self, key: str, data: dict) -> None:
        with self.lock, self._conn() as c:
            c.execute("INSERT OR REPLACE INTO meta VALUES (?,?,?)", (key, json.dumps(data), time.time()))


CACHE = Cache(CACHE_DIR / "cache.db")
DAY = 86400.0


def thumb_path(key: str) -> Path:
    return THUMB_DIR / f"{key}.jpg"


# --------------------------------------------------------------------------- sources

def _from_s2(p: dict) -> dict:
    ext = p.get("externalIds") or {}
    pv = p.get("publicationVenue") or {}
    authors = [a.get("name") for a in (p.get("authors") or []) if a.get("name")]
    pdfs = []
    if ext.get("ArXiv"):
        pdfs.append(f"https://arxiv.org/pdf/{ext['ArXiv']}")
    oa = (p.get("openAccessPdf") or {}).get("url")
    if oa:
        pdfs.append(oa)
    return {
        "title": p.get("title"),
        "authors": authors,
        "year": p.get("year"),
        "venue_full": p.get("venue") or pv.get("name"),
        "venue": short_venue(p.get("venue") or pv.get("name"), pv.get("alternate_names")),
        "arxiv": ext.get("ArXiv"),
        "doi": ext.get("DOI"),
        "url": p.get("url"),
        "citation_count": p.get("citationCount"),
        "pdf_urls": pdfs,
        "source": "Semantic Scholar",
        "abstract": p.get("abstract"),
    }


_s2_pause_until = 0.0


def _s2_get(url: str, params: dict, headers) -> httpx.Response | None:
    """GET with a circuit breaker: when Semantic Scholar throttles us, skip it for a while."""
    global _s2_pause_until
    if time.monotonic() < _s2_pause_until:
        return None
    r = http_get(url, params=params, headers=headers, retries=2, return_429=True)
    if r is not None and r.status_code == 429:
        _s2_pause_until = time.monotonic() + (5 if S2_KEY else 20)
        return None
    return r


def s2_lookup(ref: dict) -> dict | None | bool:
    """Returns a metadata dict, None if not found, or False if the service was unavailable."""
    headers = {"x-api-key": S2_KEY} if S2_KEY else None
    title, arxiv = ref.get("title"), ref.get("arxiv")
    if arxiv:
        r = _s2_get(f"https://api.semanticscholar.org/graph/v1/paper/arXiv:{arxiv}",
                    {"fields": S2_FIELDS}, headers)
        if r is not None and r.status_code == 200:
            return _from_s2(r.json())
    if not title:
        return None
    r = _s2_get("https://api.semanticscholar.org/graph/v1/paper/search/match",
                {"query": title[:300], "fields": S2_FIELDS}, headers)
    if r is None:
        return False
    if r.status_code != 200:
        return None
    data = (r.json() or {}).get("data") or []
    if not data:
        return None
    p = data[0]
    if title_sim(p.get("title"), title) < 0.82:
        return None
    meta = _from_s2(p)
    return meta if consistent(meta, ref) else None


# --------------------------------------------------------------------------- citing papers

CITED_BY_TTL = 3 * 86400.0


def _patient_get(url: str, params: dict, headers=None, tries: int = 5) -> httpx.Response | None:
    """For a request the user asked for: Semantic Scholar without a key shares one pool with all its
    users, so a 429 usually clears after a few seconds; ask again a few times."""
    for attempt in range(tries):
        r = http_get(url, params=params, headers=headers, retries=1, return_429=True)
        if r is not None and r.status_code != 429:
            return r
        time.sleep(2.5 + 1.5 * attempt)
    return None


def _citing_s2(arxiv: str | None, title: str | None) -> dict | None:
    headers = {"x-api-key": S2_KEY} if S2_KEY else None
    pid = f"arXiv:{arxiv}" if arxiv else None
    if not pid and title:
        r = _patient_get("https://api.semanticscholar.org/graph/v1/paper/search/match",
                         {"query": title[:300], "fields": "title"}, headers)
        if r is None:
            return None
        data = (r.json() or {}).get("data") or [] if r.status_code == 200 else []
        if not data or title_sim(data[0].get("title"), title) < 0.85:
            return {"source": "Semantic Scholar", "total": 0, "papers": [], "unknown": True}
        pid = data[0]["paperId"]
    papers, offset = [], 0
    while offset < 3000:
        r = _patient_get(f"https://api.semanticscholar.org/graph/v1/paper/{pid}/citations",
                         {"fields": "title,year,venue,externalIds,citationCount,publicationDate,authors,url",
                          "limit": "1000", "offset": str(offset)}, headers)
        if r is None:
            return None if not papers else {"source": "Semantic Scholar", "papers": papers, "partial": True}
        if r.status_code == 404:
            return {"source": "Semantic Scholar", "total": 0, "papers": [], "unknown": True}
        if r.status_code != 200:
            return None
        d = r.json() or {}
        for row in d.get("data") or []:
            p = row.get("citingPaper") or {}
            if not p.get("title"):
                continue
            ext = p.get("externalIds") or {}
            papers.append({"title": p["title"], "year": p.get("year"), "venue": p.get("venue") or None,
                           "arxiv": ext.get("ArXiv"), "citations": p.get("citationCount"),
                           "date": p.get("publicationDate"), "url": p.get("url"),
                           "authors": [a.get("name") for a in (p.get("authors") or [])[:3] if a.get("name")],
                           "more_authors": len(p.get("authors") or []) > 3})
        if d.get("next") is None:
            break
        offset = d["next"]
    return {"source": "Semantic Scholar", "papers": papers}


def _citing_openalex(arxiv: str | None, title: str | None) -> dict | None:
    key = {"api_key": OPENALEX_KEY} if OPENALEX_KEY else {}
    wid = None
    if arxiv:
        r = http_get(f"https://api.openalex.org/works/doi:10.48550/arXiv.{arxiv}", params={"select": "id", **key})
        if r is not None and r.status_code == 200:
            wid = r.json().get("id")
    if not wid and title:
        r = http_get("https://api.openalex.org/works", params={"search": title[:300], "per-page": "5",
                                                               "select": "id,display_name", **key})
        if r is None:
            return None
        for w in (r.json().get("results") or []) if r.status_code == 200 else []:
            if title_sim(w.get("display_name"), title) >= 0.88:
                wid = w["id"]
                break
    if not wid:
        return None
    papers = []
    for page in range(1, 6):
        r = http_get("https://api.openalex.org/works", params={
            "filter": f"cites:{wid.rsplit('/', 1)[-1]}", "per-page": "200", "page": str(page),
            "sort": "cited_by_count:desc",
            "select": "id,display_name,publication_year,publication_date,cited_by_count,primary_location,locations,authorships",
            **key})
        if r is None or r.status_code != 200:
            break
        res = r.json().get("results") or []
        for w in res:
            arx = None
            for loc in [w.get("primary_location") or {}, *(w.get("locations") or [])]:
                m = re.search(r"arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5})", (loc.get("landing_page_url") or "") + " " + (loc.get("pdf_url") or ""))
                if m:
                    arx = m.group(1)
                    break
            src = ((w.get("primary_location") or {}).get("source") or {}).get("display_name")
            auth = [a.get("author", {}).get("display_name") for a in (w.get("authorships") or [])]
            papers.append({"title": w.get("display_name"), "year": w.get("publication_year"),
                           "venue": src, "arxiv": arx, "citations": w.get("cited_by_count"),
                           "date": w.get("publication_date"), "url": w.get("id"),
                           "authors": [a for a in auth[:3] if a], "more_authors": len(auth) > 3})
        if len(res) < 200:
            break
    return {"source": "OpenAlex", "papers": papers} if papers or wid else None


def citing_key(arxiv: str | None, title: str | None) -> str:
    """Where the papers citing a paper are kept in the cache."""
    return "citedby:" + (f"arxiv:{arxiv}" if arxiv else "t:" + norm_title(title))


def citing_papers(arxiv: str | None, title: str | None, fresh: bool = False, cached_only: bool = False) -> dict:
    """Papers that cite a paper, from Semantic Scholar (or OpenAlex); kept for a few days. cached_only: only an
    earlier lookup (however old), or {"not_cached": True}; nothing is asked online."""
    ck = citing_key(arxiv, title)
    hit = CACHE.get_entry(ck)
    if cached_only:
        return {**hit[0], "cached": True} if hit else {"not_cached": True}
    if hit and not fresh and hit[1] < CITED_BY_TTL:
        return {**hit[0], "cached": True}
    res = _citing_s2(arxiv, title) or _citing_openalex(arxiv, title)
    if res is None:
        if hit:
            return {**hit[0], "cached": True, "stale": True}
        return {"error": "Semantic Scholar and OpenAlex are not answering right now (without an API key they "
                         "share a small budget with everyone; see the README for free keys). Try again in a minute."}
    res["fetched"] = time.time()
    res["total"] = len(res["papers"])
    if not res.get("partial"):
        CACHE.put(ck, res)
    return res


def openalex_lookup(ref: dict) -> dict | None | bool:
    title = ref["title"]
    params = {"search": title[:300], "per-page": "5",
              "select": "id,display_name,publication_year,authorships,primary_location,locations,"
                        "best_oa_location,doi,cited_by_count,abstract_inverted_index"}
    if OPENALEX_KEY:
        params["api_key"] = OPENALEX_KEY
    r = http_get("https://api.openalex.org/works", params=params)
    if r is None:
        return False
    if r.status_code != 200:
        return None
    best, bs = None, 0.0
    for w in r.json().get("results", []):
        s = title_sim(w.get("display_name"), title)
        probe = {"authors": [a.get("author", {}).get("display_name") for a in w.get("authorships", [])],
                 "year": w.get("publication_year")}
        if s > bs and consistent(probe, ref):
            best, bs = w, s
    if best is None or bs < 0.85:
        return None
    w = best
    arxiv = None
    pdfs = []
    venue_names = []
    for loc in [w.get("primary_location") or {}, *(w.get("locations") or [])]:
        lp = loc.get("landing_page_url") or ""
        m = re.search(r"arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5})", lp + " " + (loc.get("pdf_url") or ""))
        if m and not arxiv:
            arxiv = m.group(1)
        if loc.get("pdf_url"):
            pdfs.append(loc["pdf_url"])
        src = (loc.get("source") or {}).get("display_name")
        if src:
            venue_names.append(src)
    if arxiv:
        pdfs.insert(0, f"https://arxiv.org/pdf/{arxiv}")
    venue = None
    for v in venue_names:
        sv = short_venue(v)
        if sv and sv != "arXiv":
            venue = sv
            break
    venue = venue or (short_venue(venue_names[0]) if venue_names else None)
    return {
        "title": w.get("display_name"),
        "authors": [a.get("author", {}).get("display_name") for a in w.get("authorships", [])],
        "year": w.get("publication_year"),
        "venue_full": venue_names[0] if venue_names else None,
        "venue": venue,
        "arxiv": arxiv,
        "doi": (w.get("doi") or "").replace("https://doi.org/", "") or None,
        "url": w.get("doi") or w.get("id"),
        "citation_count": w.get("cited_by_count"),
        "pdf_urls": list(dict.fromkeys(pdfs)),
        "source": "OpenAlex",
        "abstract": _inverted(w.get("abstract_inverted_index")),
    }


def _inverted(inv: dict | None) -> str | None:
    from .abstracts import from_inverted_index
    return from_inverted_index(inv)


ATOM = "{http://www.w3.org/2005/Atom}"


def arxiv_search(title: str, ref: dict | None = None) -> dict | None | bool:
    """arXiv API title search. False = the service didn't answer (rate limited / down)."""
    q = re.sub(r"[^\w\s]", " ", title)
    stop = {"with", "from", "for", "and", "the", "via", "using", "into", "towards", "toward", "through", "over", "under"}
    words = [w for w in q.split() if len(w) > 2 and w.lower() not in stop]
    q = " AND ".join(f"ti:{w}" for w in words[:8])
    r = http_get("https://export.arxiv.org/api/query", params={"search_query": q, "max_results": "5"}, retries=2)
    if r is None or r.status_code != 200:
        return False
    try:
        root = ET.fromstring(r.text)
    except ET.ParseError:
        return None
    for e in root.findall(f"{ATOM}entry"):
        t = (e.findtext(f"{ATOM}title") or "").strip()
        if title_match(t, title):
            m = re.search(r"(\d{4}\.\d{4,5})", e.findtext(f"{ATOM}id") or "")
            if m:
                published = e.findtext(f"{ATOM}published") or ""
                cand = {"authors": [a.findtext(f"{ATOM}name") for a in e.findall(f"{ATOM}author")],
                        "year": int(published[:4]) if published[:4].isdigit() else None}
                if title_sim(t, title) < 0.88 and not consistent(cand, ref or {}):
                    continue
                return {
                    "title": re.sub(r"\s+", " ", t),
                    "authors": [a.findtext(f"{ATOM}name") for a in e.findall(f"{ATOM}author")],
                    "year": int(published[:4]) if published[:4].isdigit() else None,
                    "venue": "arXiv", "venue_full": "arXiv", "arxiv": m.group(1),
                    "url": f"https://arxiv.org/abs/{m.group(1)}",
                    "pdf_urls": [f"https://arxiv.org/pdf/{m.group(1)}"], "source": "arXiv",
                    "abstract": e.findtext(f"{ATOM}summary"),
                }
    return None


NOTE_RECHECK = 30 * 86400.0      # a preprint may be accepted somewhere later


def arxiv_notes(ids: list[str], authors: bool = False) -> dict[str, dict]:
    """The journal reference and comment of arXiv records, and the venue they name (cached; records
    naming none are checked again after NOTE_RECHECK). Asks arXiv in batches; ids it could not
    reach are left out. authors: the authors are needed too (records cached before they were kept are
    asked for again)."""
    out, todo = {}, []
    for aid in dict.fromkeys(re.sub(r"v\d+$", "", a) for a in ids if a):
        e = CACHE.get_entry("axnote:" + aid)
        if e is not None and (e[0].get("venue") or e[1] < NOTE_RECHECK):
            note = {k: e[0].get(k) for k in ("journal_ref", "comment", "doi", "authors")}
            v = venue_from_note(note["journal_ref"], note["comment"])     # read again: the rules may have improved
            if v:
                note.update(venue=v["venue"], year=v["year"], text=v["text"])
            out[aid] = note
            if authors and not note["authors"]:
                todo.append(aid)
        else:
            todo.append(aid)
    for n in range(0, len(todo), 50):
        chunk = todo[n:n + 50]
        r = http_get("https://export.arxiv.org/api/query",
                     params={"id_list": ",".join(chunk), "max_results": str(len(chunk))}, retries=2)
        if r is None or r.status_code != 200:
            break
        try:
            root = ET.fromstring(r.text)
        except ET.ParseError:
            break
        ns = "{http://arxiv.org/schemas/atom}"
        for e in root.findall(f"{ATOM}entry"):
            m = re.search(r"abs/(\d{4}\.\d{4,5})", e.findtext(f"{ATOM}id") or "")
            if not m:
                continue
            jr = re.sub(r"\s+", " ", e.findtext(f"{ns}journal_ref") or "").strip() or None
            cm = re.sub(r"\s+", " ", e.findtext(f"{ns}comment") or "").strip() or None
            names = [re.sub(r"\s+", " ", a.findtext(f"{ATOM}name") or "").strip() for a in e.findall(f"{ATOM}author")]
            note = {"journal_ref": jr, "comment": cm, "doi": e.findtext(f"{ns}doi"), "authors": [a for a in names if a]}
            v = venue_from_note(jr, cm)
            if v:
                note.update(venue=v["venue"], year=v["year"], text=v["text"])
            CACHE.put("axnote:" + m.group(1), note)
            out[m.group(1)] = note
    return out


def apply_note(meta: dict, note: dict | None) -> bool:
    """Use the venue an arXiv record names for a paper otherwise known only as a preprint."""
    if not note or not note.get("venue") or meta.get("venue") not in (None, "arXiv"):
        return False
    meta["venue"] = note["venue"]
    meta["venue_full"] = note.get("text") or note["venue"]
    meta["venue_year"] = note.get("year")
    meta["venue_from"] = "arXiv"
    return True


def _arxiv_meta(aid: str, title: str, authors: list[str], year: int | None, source: str,
                abstract: str | None = None) -> dict:
    return {"title": re.sub(r"\s+", " ", title), "authors": authors, "year": year,
            "venue": "arXiv", "venue_full": "arXiv", "arxiv": aid, "url": f"https://arxiv.org/abs/{aid}",
            "pdf_urls": [f"https://arxiv.org/pdf/{aid}"], "source": source, "abstract": abstract}


def hf_search(ref: dict) -> dict | None | bool:
    """Hugging Face paper search (arXiv papers, fuzzy full-text). False = service unavailable.

    Its budget is small (about 50 searches per 5 minutes), so we watch the RateLimit header and
    step aside for the rest of the window instead of running into 429s.
    """
    title = ref.get("title")
    r = http_get("https://huggingface.co/api/papers/search", params={"q": title[:200], "limit": "8"},
                 retries=1, return_429=True)
    if r is None:
        return False
    m = re.search(r"r=(\d+);\s*t=(\d+)", r.headers.get("ratelimit", ""))
    if r.status_code == 429 or (m and int(m.group(1)) <= 1):
        wait = int(m.group(2)) + 1 if m else 60
        _host_paused["huggingface.co"] = time.monotonic() + min(wait, 600)
        if r.status_code == 429:
            return False
    if r.status_code != 200:
        return False
    try:
        items = r.json()
    except ValueError:
        return False
    for it in items if isinstance(items, list) else []:
        p = it.get("paper") or {}
        aid, t = p.get("id") or "", p.get("title") or it.get("title") or ""
        if not re.fullmatch(r"\d{4}\.\d{4,5}", aid) or not title_match(t, title):
            continue
        pub = p.get("publishedAt") or ""
        meta = _arxiv_meta(aid, t, [a.get("name") for a in p.get("authors") or [] if a.get("name")],
                           int(pub[:4]) if pub[:4].isdigit() else None, "Hugging Face",
                           p.get("summary") or it.get("summary"))
        if consistent(meta, ref):
            return meta
    return None


def cvf_urls(meta: dict, ref: dict) -> list[str]:
    """Guess CVF open-access PDF URLs (CVPR/ICCV/WACV), named Surname_Title_VENUE_YEAR_paper.pdf."""
    venue = ref.get("venue") or meta.get("venue")
    year = meta.get("year") or ref.get("year")
    title = meta.get("title") or ref.get("title")
    authors = meta.get("authors") or []
    sur = surname(authors[0]) if authors else ref.get("first_author")
    if venue not in ("CVPR", "ICCV", "WACV") or not (year and title and sur) or int(year) < 2013:
        return []
    year = int(year)
    ascii_ = lambda x: unicodedata.normalize("NFKD", x).encode("ascii", "ignore").decode()
    sur = ascii_(sur).replace(" ", "_")
    small = {"a", "an", "the", "of", "in", "on", "for", "and", "or", "to", "at", "by", "via", "as", "from"}

    def cap(w: str, first: bool) -> str:
        if w[:1].isupper() or any(c.isupper() for c in w[1:]) or (not first and w in small):
            return w
        return w.capitalize()

    # CVF file names keep hyphens ("Structure-From-Motion") and use the paper's Title Case,
    # while bibliography styles often lowercase titles; try the likely spellings.
    tokens = [t for t in (re.sub(r"[^A-Za-z0-9-]", "", w) for w in ascii_(title).split()) if t.strip("-")]
    plain = re.findall(r"[A-Za-z0-9]+", ascii_(title))
    variants = [
        tokens,
        ["-".join(cap(part, i == 0 or j > 0) for j, part in enumerate(t.split("-"))) for i, t in enumerate(tokens)],
        plain,
        [cap(w, i == 0) for i, w in enumerate(plain)],
    ]
    folder = (f"content/{venue}{year}" if year >= 2021 else
              f"content_{venue}_{year}" if year >= 2018 else f"content_{venue.lower()}_{year}")
    urls = []
    for ws in variants:
        u = f"https://openaccess.thecvf.com/{folder}/papers/{sur}_{'_'.join(ws)}_{venue}_{year}_paper.pdf"
        if u not in urls:
            urls.append(u)
    return urls


# --------------------------------------------------------------------------- public

def cached(ref: dict) -> dict | None:
    """The cached metadata for a reference, if it is still good (no network)."""
    key = ref_key(ref)
    entry = CACHE.get_entry("meta:" + key)
    if entry is None:
        return None
    meta, age = entry
    # Complete lookups are kept forever. A lookup that found nothing is kept too (so the next run
    # is instant) and retried after a day if it found no teaser; one made while a service was
    # rate limiting us is retried after an hour, teaser or not (it may have missed the paper).
    if not meta.get("partial") or age < (3600.0 if meta.get("unavailable") else DAY):
        return meta
    if thumb_path(key).exists() and not meta.get("unavailable"):
        return meta
    return None


def resolve(ref: dict, fresh: bool = False) -> dict:
    """Return metadata for a parsed reference (cached; fresh: looked up again)."""
    key = ref_key(ref)
    hit = None if fresh else cached(ref)
    if hit is not None:
        return hit
    title = ref.get("title")
    meta = None
    unavailable = False
    res = s2_lookup(ref)
    if res is False:
        unavailable = True
    elif res:
        meta = res
    if meta is None and title:
        res = openalex_lookup(ref)
        if res is False:
            unavailable = True
        elif res:
            meta = res
            unavailable = False
    if (meta is None or not meta.get("pdf_urls")) and title and not ref.get("arxiv"):
        for search in (hf_search, lambda r: arxiv_search(r["title"], r)):
            ax = search(ref)
            if ax is False:
                unavailable = True
                continue
            if ax and consistent(ax, ref):
                if meta is None:
                    meta = ax
                else:
                    meta["arxiv"], meta["pdf_urls"] = ax["arxiv"], ax["pdf_urls"]
                    meta["abstract"] = meta.get("abstract") or ax.get("abstract")
                break
    if meta is None:
        meta = {"title": title, "authors": [], "year": None, "venue": None, "arxiv": None,
                "pdf_urls": [], "source": None}
    if ref.get("arxiv") and not meta.get("arxiv"):
        meta["arxiv"] = ref["arxiv"]
        meta["pdf_urls"] = [f"https://arxiv.org/pdf/{ref['arxiv']}", *meta.get("pdf_urls", [])]
    if not meta.get("pdf_urls"):
        meta["pdf_urls"] = cvf_urls(meta, ref)
    # abstracts are cached on their own (see abstracts.py), not in the metadata
    from . import abstracts
    found = meta.pop("abstract", None)
    if found:
        abstracts.store(key, found, meta.get("source"))
    # retry later if a service was rate limiting us, or if nothing matched at all
    meta["partial"] = unavailable or meta.get("source") is None
    meta["unavailable"] = unavailable
    CACHE.put("meta:" + key, meta)
    return meta


def fetch_bytes(url: str, max_bytes: int = 15_000_000) -> bytes | None:
    """Download a URL (rate limited per host); None on error or if it is larger than max_bytes."""
    if time.monotonic() < _host_paused.get(urlparse(url).netloc, 0.0):
        return None
    try:
        LIMITER.wait(url)
        with _client.stream("GET", url, timeout=httpx.Timeout(60.0, connect=10.0)) as r:
            if r.status_code != 200:
                return None
            buf = bytearray()
            for chunk in r.iter_bytes():
                buf += chunk
                if len(buf) > max_bytes:
                    return None
            return bytes(buf)
    except httpx.HTTPError:
        return None


PDF_MAX = 400_000_000      # papers full of images can be 100 MB and more


class TooLarge(Exception):
    pass


def pdf_size(url: str) -> int | None:
    """The size the server announces for a URL (None if it doesn't say)."""
    try:
        r = _client.head(url, timeout=httpx.Timeout(20.0, connect=10.0), follow_redirects=True)
        n = r.headers.get("content-length")
        return int(n) if r.status_code == 200 and n and n.isdigit() else None
    except httpx.HTTPError:
        return None


def download_pdf(urls: list[str], max_bytes: int = PDF_MAX, strict: bool = False) -> bytes | None:
    """The first of the URLs that gives a PDF. With strict, a PDF over max_bytes raises TooLarge
    (so the user can be told why), instead of trying the next URL."""
    for url in urls:
        if strict:
            n = pdf_size(url)
            if n and n > max_bytes:
                raise TooLarge(f"The PDF is {n / 1e6:.0f} MB, more than the {max_bytes / 1e6:.0f} MB the app downloads.")
        data = fetch_bytes(url, max_bytes)
        if data and data[:5] == b"%PDF-":
            return data
    return None


def fetch_arxiv_html(arxiv_id: str) -> tuple[str, str] | None:
    """arXiv's HTML rendering of a paper as (html, final url), or None if there is none."""
    url = f"https://arxiv.org/html/{arxiv_id}"
    if time.monotonic() < _host_paused.get("arxiv.org", 0.0):
        return None
    try:
        LIMITER.wait(url)
        r = _client.get(url, timeout=httpx.Timeout(30.0, connect=10.0))
    except httpx.HTTPError:
        return None
    if r.status_code != 200 or "text/html" not in r.headers.get("content-type", ""):
        return None
    return r.text, str(r.url)
