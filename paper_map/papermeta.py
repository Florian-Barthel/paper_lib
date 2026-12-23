"""Venue, year and authors of a saved paper (not of its references), for the library list.

In order: the PDF's own properties (authors), its first page (venue and year from headers such as
"CVPR 2027 Submission", "Published as a conference paper at ICLR 2024", "This ICCV paper is the Open
Access version"; an arXiv stamp), then the same lookup used for cited papers (Semantic Scholar,
OpenAlex, ...). Anonymous review copies are not looked up online, so a double-blind paper stays
anonymous in the library. A paper with arXiv's stamp is public, also when it says "Under review".
"""
from __future__ import annotations

import re

import pymupdf

from . import resolver

_VENUES = [
    "CVPR", "ICCV", "ECCV", "WACV", "ACCV", "BMVC", "3DV", "NeurIPS", "NIPS", "ICLR", "ICML", "AAAI", "IJCAI",
    "SIGGRAPH Asia", "SIGGRAPH", "Eurographics", "TPAMI", "IJCV", "TOG", "TVCG", "ICRA", "IROS", "CoRL", "RSS",
    "MICCAI", "ISMAR", "IEEE VR", "ACM MM", "ICASSP", "Interspeech", "ACL", "EMNLP", "NAACL", "KDD", "CHI",
]
_VENUE_RE = re.compile(r"\b(" + "|".join(re.escape(v) for v in sorted(_VENUES, key=len, reverse=True))
                       + r")(?:\s*['’]?\s*(\d{4}|\d{2})\b)?")
_REVIEW_RE = re.compile(r"anonymous\s+\w*\s*submission|confidential review copy|under review|paper id\s*\d+"
                        r"|submission\s*#\s*\d+|anonymous authors?", re.I)
_ARXIV_RE = re.compile(r"arXiv:\s*(\d{4}\.\d{4,5})(v\d+)?", re.I)
# the stamp arXiv prints on the first page, "arXiv:2208.09392v1 [cs.CV] 19 Aug 2022": with version and
# subject, so that a preprint merely cited there is not taken for it
_STAMP_RE = re.compile(r"arXiv:\s*\d{4}\.\d{4,5}v\d+\s*\[[a-z-]+(\.[a-z-]+)?\]\s*\d{1,2}\s+[a-z]{3}\s+\d{4}", re.I)


def _authors_from_props(doc) -> list[str]:
    raw = (doc.metadata or {}).get("author") or ""
    if not raw.strip() or re.search(r"anonymous|^\s*(user|admin|author)\s*$", raw, re.I):
        return []
    parts = re.split(r"\s*;\s*|\s+and\s+|\s*,\s*(?=[A-Z][^,]*\s[A-Z])", raw)
    names = [p.strip(" ,.") for p in parts if p.strip(" ,.")]
    # a single word or an e-mail is not a list of authors
    return names if names and all(" " in n and "@" not in n for n in names) else []


def detect(pdf: bytes, title: str | None) -> dict:
    out = {"authors": [], "venue": None, "year": None, "review_copy": False, "arxiv": None}
    try:
        doc = pymupdf.open(stream=pdf, filetype="pdf")
        first = doc[0].get_text() if len(doc) else ""
    except Exception:
        return out
    head = first[:2500]
    out["review_copy"] = bool(_REVIEW_RE.search(head)) and not _STAMP_RE.search(first)
    found = list(_VENUE_RE.finditer(head))
    m = next((x for x in found if x.group(2)), found[0] if found else None)     # "CVPR 2027" over "CVPR #123"
    if m:
        out["venue"] = "NeurIPS" if m.group(1) == "NIPS" else m.group(1)
        y = m.group(2)
        if y:
            out["year"] = int(y) if len(y) == 4 else 2000 + int(y)
    a = _ARXIV_RE.search(first)
    if a:
        out["arxiv"] = a.group(1)
        if not out["year"]:
            out["year"] = 2000 + int(a.group(1)[:2])
    if out["review_copy"]:
        out["authors"] = ["Anonymous"]
        return out
    out["authors"] = _authors_from_props(doc)
    if title or out["arxiv"]:
        try:
            meta = resolver.resolve({"title": title, "raw": title or "", "arxiv": out["arxiv"]})
        except Exception:
            meta = {}
        if meta.get("authors") and not out["authors"]:
            out["authors"] = meta["authors"]
        if not out["venue"] and meta.get("venue"):
            out["venue"] = meta["venue"]
        if not out["year"] and meta.get("year"):
            out["year"] = meta["year"]
    if not out["venue"] and out["arxiv"]:
        out["venue"] = "arXiv"
    return out
