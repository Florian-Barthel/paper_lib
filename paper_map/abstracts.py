"""Abstracts of cited papers: collected for free during lookups, fetched on demand, cached for good.

Cache entries live in the same sqlite cache as the metadata, under "abs:<ref key>":
{"text": "...", "source": "arXiv"} or {"text": None} when no source had one (retried after a day).
"""
from __future__ import annotations

import html as htmllib
import re

import pymupdf

from . import resolver

_MIN_LEN = 120          # shorter "abstracts" are usually a stub or a parsing accident
_MAX_LEN = 4000


def clean(text: str | None) -> str | None:
    if not text:
        return None
    t = htmllib.unescape(re.sub(r"<[^>]+>", " ", text))       # some sources return JATS / HTML tags
    t = re.sub(r"^\s*(abstract|summary)\s*[:.—–-]?\s*", "", t, flags=re.I)
    t = re.sub(r"(\w)-\s*\n\s*(\w)", r"\1\2", t)
    t = re.sub(r"\s+", " ", t).strip()
    t = re.sub(r"([.!?])\d{1,2}$", r"\1", t)                    # trailing footnote mark
    if len(t) < _MIN_LEN:
        return None
    return t[:_MAX_LEN].rstrip() + ("…" if len(t) > _MAX_LEN else "")


def from_inverted_index(inv: dict | None) -> str | None:
    """OpenAlex stores abstracts as {word: [positions]}."""
    if not inv:
        return None
    pos = {}
    for word, idxs in inv.items():
        for i in idxs:
            pos[i] = word
    return " ".join(pos[i] for i in sorted(pos)) if pos else None


def from_arxiv_abs_page(page: str) -> str | None:
    m = re.search(r'<blockquote class="abstract[^"]*">(.*?)</blockquote>', page, re.S)
    if not m:
        return None
    return clean(re.sub(r'<span class="descriptor">.*?</span>', "", m.group(1), flags=re.S))


def from_arxiv_html(page: str) -> str | None:
    """The abstract of arXiv's HTML (LaTeXML) rendering of a paper."""
    m = re.search(r'<div[^>]*class="ltx_abstract"[^>]*>(.*?)</div>', page, re.S)
    if not m:
        return None
    body = re.sub(r'<h6 class="ltx_title[^"]*">.*?</h6>', "", m.group(1), flags=re.S)
    body = _drop_elements(body, "ltx_note")          # footnotes inside the abstract
    body = re.sub(r"<math.*?</math>", lambda x: _math_text(x.group(0)), body, flags=re.S)
    return clean(body)


def _drop_elements(html: str, cls: str) -> str:
    """Remove every element whose class contains `cls`, including nested children."""
    out, i = [], 0
    opener = re.compile(r'<(\w+)[^>]*class="[^"]*\b' + re.escape(cls) + r'\b[^"]*"[^>]*>')
    while True:
        m = opener.search(html, i)
        if not m:
            out.append(html[i:])
            return "".join(out)
        out.append(html[i:m.start()])
        tag, depth, j = m.group(1), 1, m.end()
        tok = re.compile(rf"<(/?){tag}\b[^>]*>")
        while depth and (t := tok.search(html, j)):
            depth += -1 if t.group(1) else 1
            j = t.end()
        i = j if not depth else len(html)


def _math_text(mathml: str) -> str:
    alt = re.search(r'alttext="([^"]*)"', mathml)
    return alt.group(1) if alt else ""


PDF_V = 2             # raise it when more abstracts are found in PDFs: papers without one are read again

_INTRO = re.compile(r"\s*(?:(?:1|I)\s*[.|:]?\s*\|?\s*)?I\s?(?:NTRODUCTION|ntroduction)\b(?!\s+of\b).{0,40}$")
_AFTER = re.compile(r"\s*(?:Key\s?words|KEYWORDS|Index Terms|CCS Concepts|CCS CONCEPTS|Contents\s*$|Additional Key Words)\b", re.I)
_HEAD = re.compile(r"[\s–—-]*A\s?B\s?S\s?T\s?R\s?A\s?C\s?T\b\.?\s*[:.—–-]*\s*", re.I)
# paragraphs of a first page that are not the abstract
_NOT_ABSTRACT = re.compile(r"\s*(?:Fig(?:ure|\.)|Table|Permission|Authors?[’']|©|Copyright|This work (?:is|was) (?:licensed|supported|done)|Publication rights|"
                           r"ACM Reference|HAL is a|[*∗†‡§]|\d{0,2}\s?(?:Equal|Corresponding)|Project (?:lead|page)|(?:Conference|Proceedings|Preprint))", re.I)


def _paragraphs(lines: list) -> list[list]:
    """Lines set alike and close below one another, as one group each (in reading order)."""
    out: list[list] = []
    for ln in lines:
        last = out[-1][-1] if out else None
        h = max(6, ln.rect.height)
        gap = ln.rect.y0 - last.rect.y1 if last is not None else 0
        # (a caption over the whole page, and the column below it)
        narrower = last is not None and gap > 0.3 * h and max(x.rect.width for x in out[-1]) > 1.6 * ln.rect.width and ln.rect.width > 150
        # (a line with bold words or symbols can measure a little smaller than its neighbours)
        flush = last is not None and abs(last.rect.x0 - ln.rect.x0) < 3 and abs(last.rect.x1 - ln.rect.x1) < 4
        if last is not None and not narrower and last.page == ln.page and abs(last.size - ln.size) <= (1.6 if flush else 0.4) and -0.6 * h < gap < 0.65 * h \
                and ln.rect.x0 < last.rect.x1 and ln.rect.x1 > last.rect.x0:
            out[-1].append(ln)
        elif last is not None and last.page == ln.page and abs(last.rect.y0 - ln.rect.y0) < 0.4 * h and abs(last.size - ln.size) <= 0.4:
            out[-1].append(ln)                              # (the same line, in pieces)
        else:
            out.append([ln])
    return out


def _is_prose(text: str) -> bool:
    words = re.findall(r"[^\W\d_]+", text)
    low = sum(w[0].islower() for w in words)
    return len(text) >= 250 and low >= 0.62 * max(1, len(words)) and len(re.findall(r"[a-z)\]%][.!?](?:\s+[A-Z]|\s*$)", text)) >= 2


def _without_landmarks(lines: list, join) -> str | None:
    """The abstract of a paper without the heading "Abstract" (ACM, Meta, ...), or without an introduction right
    after it: the paragraph of prose under the heading, or the largest one before the introduction."""
    start = next((i for i, ln in enumerate(lines[:90]) if (m := _HEAD.match(ln.text)) and (m.end() >= len(ln.text) or ln.text[m.end()].isupper())
                  and not re.match(r"\s*abstract\b", ln.text)), None)
    first = lines[start].text[_HEAD.match(lines[start].text).end():].strip() if start is not None else ""
    at = start + 1 if start is not None else 0
    end = next((i for i in range(at + (1 if start is not None else 0), len(lines)) if _INTRO.match(lines[i].text) or _AFTER.match(lines[i].text)
                and (start is not None or not re.match(r"\s*(?:key|index)", lines[i].text, re.I))), None)
    groups = _paragraphs(lines[at:end if end is not None else at + 130])
    good = [(n, g, t) for n, g in enumerate(groups) if (t := join(g).strip()) and _is_prose(t) and not _NOT_ABSTRACT.match(t)]
    if not good:
        return None
    if start is not None:
        n, g, text = good[0]
        if n and not first and sum(len(join(x)) for x in groups[:n]) > 600:
            return None
    else:
        n, g, text = max(good, key=lambda x: len(x[2]) * (1.5 if x[1][0].size > 8.4 else 1))
        if end is None and g[0].page > 0:
            return None
        # its beginning: at the foot of the column before
        for prev in reversed(groups[:n]):
            t = join(prev).strip()
            if abs(prev[0].size - g[0].size) > 0.4:
                continue
            before = prev[0].page < g[0].page or prev[-1].rect.y1 > g[0].rect.y0      # (not just further up)
            if len(t) < 60 or t[-1] in ".!?" or _NOT_ABSTRACT.match(t) or not before:
                break
            g = [*prev, *g]
        while len(g) > 3 and re.match(r"(?:[A-Z][A-Z.’'-]+\s+){2}|.*\b(?:University|Institute)\b[^.]*$", g[0].text):
            g = g[1:]                                       # (the authors, set like the text)
        text = join(g).strip()
    size = g[0].size
    # it goes on: further paragraphs under the heading, or the rest at the top of the next column
    for nxt in groups[n + 1:]:
        t = join(nxt).strip()
        if abs(nxt[0].size - size) > 0.4 or _NOT_ABSTRACT.match(t) or re.match(r"\s*(?:\d|[IVX]+)[.\s|]", t):
            if text.rstrip()[-1:] in ".!?":
                break
            continue
        more = text.rstrip()[-1:] not in ".!?"
        if not more and not (start is not None and end is not None and nxt[0].page == g[0].page and _is_prose(t)):
            break
        text = join([*g, *nxt])
        g = [*g, *nxt]
        if len(text) > _MAX_LEN:
            break
    if end is None and len(text) > 2600:                    # (nothing says where it ends)
        text = re.sub(r"(?s)^(.{400,2000}[.!?])\s.*$", r"\1", text)
    return clean((first + " " + text).strip())


def _of_thesis(pdf: bytes) -> str | None:
    """A thesis has its abstract on a page of its own, some pages in."""
    from .pdfparse import _extract_lines, _join
    doc = pymupdf.open(stream=pdf, filetype="pdf")
    if len(doc) < 35:
        return None
    doc.select(list(range(16)))
    lines = _extract_lines(doc)
    for i, ln in enumerate(lines):
        if not re.fullmatch(r"\s*(?:Abstract|ABSTRACT|Summary)\s*", ln.text):
            continue
        body = []
        for x in lines[i + 1:i + 90]:
            if x.page > ln.page + 1 or _AFTER.match(x.text) or _INTRO.match(x.text) or (body and x.size > body[0].size + 1.5):
                break
            if body and x.page > body[-1].page and body[-1].text.rstrip()[-1:] in ".!?":
                break
            body.append(x)
        text = _join(body).strip() if body else ""
        if _is_prose(text):
            return clean(re.sub(r"(?<=[.!?])\s+(?:[ivxl]+|\d+)$", "", text))      # (the page's number)
    return None


def from_pdf(pdf: bytes) -> str | None:
    """The text between the "Abstract" heading and the introduction on the first pages."""
    from .pdfparse import _extract_lines, _join     # same cleanup as the main parser (line numbers, headers)
    try:
        doc = pymupdf.open(stream=pdf, filetype="pdf")
        # a few pages, so running headers/footers repeat often enough to be recognized and dropped
        doc.select(list(range(min(4, len(doc)))))
        lines = [ln for ln in _extract_lines(doc) if ln.page < 2]
    except Exception:
        return None
    return _between(lines, _join) or _of_thesis(pdf) or _without_landmarks(lines, _join)


def _between(lines: list, _join) -> str | None:
    start = None
    for i, ln in enumerate(lines):
        m = re.match(r"\s*A\s?(?:BSTRACT|bstract)\b\.?\s*[:.—–-]?\s*", ln.text)
        if m:
            start = i
            first = ln.text[m.end():].strip()
            break
    if start is None:
        return None
    body = [ln for ln in lines[start + 1:start + 60]]
    end = len(body)
    for j, ln in enumerate(body):
        if re.match(r"\s*(?:1\.?|I\.)?\s*I(?:NTRODUCTION|ntroduction)\s*$|\s*(?:Keywords|Index Terms|CCS Concepts)\b",
                    ln.text):
            end = j
            break
    else:
        return None
    body = body[:end]
    if not body:
        return None
    # footnotes ("31st Conference on ...", "* Equal contribution") are set smaller than the abstract
    size = sorted(ln.size for ln in body)[len(body) // 2]
    text = _join([ln for ln in body if ln.size >= size - 0.8])
    return clean((first + " " + text).strip())


# ---------------------------------------------------------------------------- cache

def cached(key: str) -> dict | None:
    """The cache entry, if it is still good: an abstract, or a recent "none found"."""
    entry = resolver.CACHE.get_entry("abs:" + key)
    if entry is None:
        return None
    data, age = entry
    if data.get("text") or age < resolver.DAY:
        return data
    return None


def store(key: str, text: str | None, source: str | None) -> None:
    """Remember an abstract (a found one is never overwritten by a miss)."""
    text = clean(text)
    if text is None:
        current = resolver.CACHE.get("abs:" + key)
        if current and current.get("text"):
            return
    resolver.CACHE.put("abs:" + key, {"text": text, "source": source if text else None})


def have(key: str) -> bool:
    data = resolver.CACHE.get("abs:" + key)
    return bool(data and data.get("text"))


# ---------------------------------------------------------------------------- on demand

def fetch(ref: dict, meta: dict) -> dict:
    """Return {"text", "source"} for a reference, looking it up if it isn't cached."""
    key = resolver.ref_key(ref)
    hit = cached(key)
    if hit is not None:
        return hit
    text, source = None, None
    arxiv = meta.get("arxiv") or ref.get("arxiv")
    if arxiv:
        r = resolver.http_get(f"https://arxiv.org/abs/{arxiv}", retries=2)
        if r is not None and r.status_code == 200:
            text, source = from_arxiv_abs_page(r.text), "arXiv"
    if not text and meta.get("doi"):
        text, source = _by_doi(meta["doi"])
    if not text and meta.get("pdf_urls") and not arxiv:
        pdf = resolver.download_pdf(meta["pdf_urls"][:2], max_bytes=25_000_000)
        if pdf:
            text, source = from_pdf(pdf), "PDF"
    store(key, text, source)
    return {"text": clean(text), "source": source if clean(text) else None}


def _by_doi(doi: str) -> tuple[str | None, str | None]:
    headers = {"x-api-key": resolver.S2_KEY} if resolver.S2_KEY else None
    r = resolver._s2_get(f"https://api.semanticscholar.org/graph/v1/paper/DOI:{doi}",
                         {"fields": "abstract"}, headers)
    if r is not None and r.status_code == 200 and (r.json() or {}).get("abstract"):
        return r.json()["abstract"], "Semantic Scholar"
    params = {"select": "abstract_inverted_index"}
    if resolver.OPENALEX_KEY:
        params["api_key"] = resolver.OPENALEX_KEY
    r = resolver.http_get(f"https://api.openalex.org/works/doi:{doi}", params=params, retries=2)
    if r is not None and r.status_code == 200:
        text = from_inverted_index((r.json() or {}).get("abstract_inverted_index"))
        if text:
            return text, "OpenAlex"
    r = resolver.http_get(f"https://api.crossref.org/works/{doi}", retries=1)
    if r is not None and r.status_code == 200:
        text = ((r.json() or {}).get("message") or {}).get("abstract")
        if text:
            return text, "Crossref"
    return None, None
