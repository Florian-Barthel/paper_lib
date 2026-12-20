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
