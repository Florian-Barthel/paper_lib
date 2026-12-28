"""Extract sections, bibliography entries and in-text citations from a paper PDF.

Two strategies:
  1. hyperref links (almost every arXiv / CVF / NeurIPS PDF): citation link rects point at
     named destinations "cite.<key>" inside the bibliography. Very reliable, works for both
     numeric ([12]) and author-year (Smith et al., 2020) styles.
  2. Text fallback: parse bracketed numbers or "Surname ... Year" patterns in the body text.
"""
from __future__ import annotations

import bisect
import re
import threading
import statistics
import unicodedata
from collections import Counter
from dataclasses import dataclass, field

import pymupdf

from .refparse import clean, join_accents, join_hyphenated, parse_reference, strip_label

BOLD_FONT_RE = re.compile(r"bold|medi|semibold|black|heavy|cmbx|cmb\b|\.b\b|-b\b|demi", re.I)
# heading titles start with a letter, or with something like "3D" / "2D"
NUM_HEAD_RE = re.compile(r"^((?:\d{1,2})(?:\.\d{1,2}){0,3})\.?\s+((?:[A-Za-zÀ-ɏ]|\d{1,2}[A-Z]|\d{1,3}°).{1,90})$")
# appendix headings: "A", "A.1", and supplementary sections numbered on from the paper's: "S7", "S10"
APPX_HEAD_RE = re.compile(r"^([A-Z]\d{0,2}(?:\.\d{1,2}){0,3})\.?\s+([A-ZÀ-ɏ].{1,90})$")
ALPHA_LABEL_RE = re.compile(r"^\[[A-Za-z][\w+\-]*\d{2}[a-z]?\]")      # "[Goo+14]"
UNNUMBERED = {
    "abstract", "introduction", "related work", "related works", "conclusion", "conclusions",
    "discussion", "acknowledgements", "acknowledgments", "acknowledgement", "acknowledgment",
    "references", "bibliography", "appendix", "appendices", "supplementary material",
    "supplementary materials", "neurips paper checklist", "checklist", "limitations",
    "broader impact", "broader impacts", "ethics statement", "reproducibility statement",
    "impact statement", "author contributions", "method", "methods", "experiments",
    "results", "conclusion and future work", "limitations and future work",
    "list of figures", "list of tables",
}
REF_HEADS = {"references", "bibliography", "literature cited", "reference"}


@dataclass
class Line:
    page: int
    rect: pymupdf.Rect
    text: str
    size: float
    bold: bool
    max_size: float = 0.0
    idx: int = 0
    section: str | None = None
    lead: str = ""          # run-in heading at the start of the line ("Neural radiance fields.")


@dataclass
class Section:
    id: str
    num: str
    title: str
    level: int
    parent: str | None
    line_idx: int
    in_appendix: bool = False


@dataclass
class Parsed:
    title: str
    sections: list[Section]
    references: list[dict]
    citations: list[dict]          # {ref, section, para, context}
    method: str
    warnings: list[str] = field(default_factory=list)
    paragraphs: list[dict] = field(default_factory=list)   # {id, section, label, heading}
    pages: list[list[float]] = field(default_factory=list)  # [width, height, columns] of every page (points)
    lines: list[list] = field(default_factory=list)          # [page, x0, y0, x1, y1, section] in reading order
    line_numbers: list[list] = field(default_factory=list)   # review-copy margin numbers: [page, x0, y0, x1, y1, n]


# --------------------------------------------------------------------------- lines

def _extract_lines(doc: pymupdf.Document, numbers: list | None = None) -> list[Line]:
    lines: list[Line] = []
    for page in doc:
        H, W = page.rect.height, page.rect.width
        d = page.get_text("dict", flags=pymupdf.TEXT_DEHYPHENATE * 0)
        raw: list[Line] = []
        for b in d["blocks"]:
            if b.get("type") != 0:
                continue
            for ln in b["lines"]:
                dx, dy = ln["dir"]
                if abs(dy) > 0.1 or dx < 0.9:   # rotated text, e.g. the arXiv side stamp
                    continue
                spans = [s for s in ln["spans"] if s["text"].strip()]
                if not spans:
                    continue
                text = "".join(s["text"] for s in ln["spans"]).strip()
                nchars = sum(len(s["text"].strip()) for s in spans)
                bold_chars = sum(len(s["text"].strip()) for s in spans
                                 if (s["flags"] & 16) or BOLD_FONT_RE.search(s["font"]))
                size = max(spans, key=lambda s: len(s["text"]))["size"]
                raw.append(Line(page.number, pymupdf.Rect(ln["bbox"]), text, round(size, 1),
                                bold_chars >= 0.85 * nchars, round(max(s["size"] for s in spans), 1),
                                lead=_run_in(ln["spans"])))
        raw = _drop_line_numbers(raw, numbers)
        # merge pieces that sit on the same baseline and are horizontally adjacent
        merged: list[Line] = []
        for ln in raw:
            if merged:
                p = merged[-1]
                same_row = abs((p.rect.y0 + p.rect.y1) / 2 - (ln.rect.y0 + ln.rect.y1) / 2) < 2.5
                gap = ln.rect.x0 - p.rect.x1
                if same_row and -2 < gap < 45:
                    if (not p.lead and p.bold and not ln.bold and 3 <= len(p.text) <= 80
                            and p.text.endswith((".", ":")) and p.text[:1].isalnum()):
                        p.lead = p.text            # run-in heading set as its own piece
                    p.text = p.text + " " + ln.text
                    p.rect |= ln.rect
                    p.bold = p.bold and ln.bold
                    p.size = max(p.size, ln.size)
                    p.max_size = max(p.max_size, ln.max_size)
                    continue
            merged.append(ln)
        for ln in merged:
            # drop bare page numbers in the margins
            if re.fullmatch(r"\d{1,3}", ln.text) and (ln.rect.y0 > 0.92 * H or ln.rect.y1 < 0.07 * H):
                continue
            lines.append(ln)
    # drop running headers / footers (same text in the page margin on several pages)
    def _mkey(ln: Line) -> str | None:
        H = doc[ln.page].rect.height
        if ln.rect.y1 < 0.08 * H or ln.rect.y0 > 0.92 * H:
            return re.sub(r"\d+", "#", ln.text.strip().lower())
        return None
    rep = Counter(k for ln in lines if (k := _mkey(ln)))
    lines = [ln for ln in lines if not ((k := _mkey(ln)) and rep[k] >= 3)]
    # ... or the heading of a section, repeated at the top of its later pages (theses, books)
    def _hkey(ln: Line) -> str:
        return re.sub(r"^[\d.]+\s+", "", ln.text.strip().lower())
    heads = {_hkey(ln): ln.page for ln in reversed(lines)
             if ln.bold and len(ln.text) >= 6 and ln.rect.y0 >= 0.08 * doc[ln.page].rect.height}
    lines = [ln for ln in lines if not (ln.rect.y1 < 0.08 * doc[ln.page].rect.height
                                        and heads.get(_hkey(ln), ln.page) < ln.page)]
    # a short bold line ending in "." or ":" right before normal text is a paragraph heading
    for a, b in zip(lines, lines[1:]):
        if (a.bold and not b.bold and not a.lead and a.text.endswith((".", ":")) and 3 <= len(a.text) <= 80
                and a.text[:1].isalnum() and not re.match(r"(Table|Figure|Fig\.|Algorithm)\s*\d", a.text)):
            a.lead = a.text
    for i, ln in enumerate(lines):
        ln.idx = i
    return lines


def _run_in(spans: list[dict]) -> str:
    """A bold (or italic) run-in heading that starts a line and is followed by normal text,
    as made by LaTeX's \\paragraph{...}: "Neural radiance fields. NeRF [32] represents ..."."""
    def style(sp):
        if (sp["flags"] & 16) or BOLD_FONT_RE.search(sp["font"]):
            return "b"
        if (sp["flags"] & 2) or re.search(r"ital|obli|cmti|-it\b|\.i\b", sp["font"], re.I):
            return "i"
        return ""
    spans = [sp for sp in spans if sp["text"]]
    while spans and not spans[0]["text"].strip():
        spans = spans[1:]
    if not spans:
        return ""
    first = style(spans[0])
    if not first:
        return ""
    head = []
    for sp in spans:
        if sp["text"].strip() and style(sp) != first:
            break
        head.append(sp["text"])
    else:
        return ""                      # the whole line is bold/italic
    lead = "".join(head).strip()
    if not (3 <= len(lead) <= 80) or not (lead[:1].isupper() or lead[:1].isdigit()):
        return ""
    if first == "i" and not lead.endswith((".", ":")):
        return ""                      # italic emphasis, not a heading
    if re.match(r"(Table|Figure|Fig\.|Algorithm)\s*\d", lead):
        return ""
    return lead


def _drop_line_numbers(raw: list[Line], out: list | None = None) -> list[Line]:
    """Remove review-copy line numbers (a column of increasing numbers in the page margin).

    Without this they get glued into the text ("Deep reinforce553 ment learning"), which garbles
    reference titles so they can't be looked up.
    """
    nums = [ln for ln in raw if re.fullmatch(r"\d{1,4}", ln.text)]
    if len(nums) < 8:
        return raw
    drop: set[int] = set()
    for edge in (lambda r: r.x0, lambda r: r.x1):        # left- or right-aligned numbers
        groups: dict[int, list[Line]] = {}
        for ln in nums:
            groups.setdefault(round(edge(ln.rect) / 4), []).append(ln)
        for g in groups.values():
            if len(g) < 8:
                continue
            g.sort(key=lambda ln: ln.rect.y0)
            vals = [int(ln.text) for ln in g]
            rising = sum(1 for a, b in zip(vals, vals[1:]) if 0 < b - a <= 3)
            if rising >= 0.8 * (len(vals) - 1):
                drop.update(id(ln) for ln in g)
    if out is not None:
        out.extend(ln for ln in raw if id(ln) in drop)
    return [ln for ln in raw if id(ln) not in drop] if drop else raw


def _body_size(lines: list[Line]) -> float:
    c = Counter()
    for ln in lines:
        c[ln.size] += len(ln.text)
    return c.most_common(1)[0][0] if c else 10.0


# --------------------------------------------------------------------------- sections

def _norm_head(t: str) -> str:
    t = unicodedata.normalize("NFKC", t).strip().rstrip(".:")
    return re.sub(r"\s+", " ", t)


_CONTENTS = {"contents", "table of contents", "inhaltsverzeichnis", "inhalt"}
_ENTRY_RE = re.compile(r"(?:\. ?){4,}|[.…]{4,}")                 # the dots that lead to an entry's page number
_PAGE_NO_RE = re.compile(r"(?:\d{1,3}|[ivxlc]{1,7})")


def _contents_lines(lines: list[Line], body: float) -> set[int]:
    """The lines of the table of contents. Its entries look like headings ("Bibliography", in bold), but
    the sections are elsewhere."""
    out: set[int] = set()
    for n, ln in enumerate(lines):
        if n in out or _norm_head(ln.text).lower() not in _CONTENTS or not (ln.bold or ln.max_size >= body + 0.9):
            continue
        last, entries = n, 0
        for i in range(n + 1, len(lines)):
            a = lines[i]
            if i - last > 6 or a.page - lines[last].page > 1:
                break
            # an entry: dots, or its page number at the end of the row (often a line of its own)
            row = lines[i - 1]
            number = (_PAGE_NO_RE.fullmatch(a.text) and row.page == a.page
                      and abs(row.rect.y0 - a.rect.y0) < 3 and a.rect.x0 > row.rect.x1)
            if _ENTRY_RE.search(a.text) or number:
                last, entries = i, entries + 1
        # the last entries, when their page numbers were not read
        while last + 1 < len(lines) and lines[last + 1].page == lines[last].page and (
                _norm_head(lines[last + 1].text).lower() in REF_HEADS | {"list of figures", "list of tables"}):
            last += 1
        if entries >= 4:
            out.update(range(n, last + 1))
    return out


def _detect_sections(lines: list[Line], body: float) -> tuple[list[Section], int | None]:
    contents = _contents_lines(lines, body)
    sections: list[Section] = []
    ref_idx = None
    cur_top = 0
    after_refs = False
    for ln in lines:
        t = _norm_head(ln.text)
        if len(t) > 100 or len(t) < 3 or ln.idx in contents:
            continue
        # small caps headings ("R EFERENCES") have a large first letter only
        emph = ln.bold or ln.size >= body + 0.9 or (ln.max_size >= body + 1.5 and ln.size >= body - 1.0)
        if not emph:
            # ICLR-style small-caps subsection headings: body size, not bold, all capitals
            letters = re.sub(r"[^A-Za-z]", "", t)
            emph = bool(NUM_HEAD_RE.match(t)) and len(letters) >= 4 and letters.isupper() and ln.max_size >= body - 0.2
        if not emph:
            continue
        low = t.lower()
        if low in REF_HEADS or re.fullmatch(r"(?:\d+\.?\s+)?(references|bibliography)", low):
            if ref_idx is None:
                ref_idx = ln.idx
                after_refs = True
                sections.append(Section(f"s{len(sections)}", "", "References", 1, None, ln.idx))
            continue
        m = NUM_HEAD_RE.match(t)
        num = None
        title = None
        if m and not after_refs:
            num, title = m.group(1), m.group(2)
        elif after_refs:
            m = APPX_HEAD_RE.match(t) or NUM_HEAD_RE.match(t)
            if m:
                num, title = m.group(1), m.group(2)
        if num is not None:
            title = title.strip()
            letters = sum(ch.isalpha() for ch in title)
            if letters < 3 or letters < 0.5 * len(title) or title.endswith((",", ";")):
                continue
            if re.search(r"\.\s+[a-z]", title):  # run-in paragraph, not a heading
                continue
            if title.endswith("-") and num.isdigit() and (title.count("(") > title.count(")") or re.search(r"[^\W\d_)]{2,}\)?\.\s+[A-Z]", title)):
                continue                       # a sentence of a numbered list, broken at the line's end
            parts = num.split(".")
            level = len(parts)
            if not after_refs:
                top = int(parts[0])
                if level == 1:
                    if not (cur_top < top <= cur_top + 2 or (cur_top == 0 and top <= 2)):
                        continue
                    cur_top = top
                else:
                    if top == cur_top + 1 and set(parts[1:]) == {"1"}:
                        cur_top = top              # the chapter's own heading was not recognised
                    if top != cur_top:
                        continue
                    if any(s.num == num and s.title.lower()[:12] == title.lower()[:12] for s in sections):
                        continue                   # repeated at the top of a later page
            if title.isupper():
                title = " ".join(w if any(c.isdigit() for c in w) else w.capitalize() for w in title.split())
            sections.append(Section(f"s{len(sections)}", num, title, level, None, ln.idx, after_refs))
            continue
        if low in UNNUMBERED and (ln.max_size >= body - 0.2):
            sections.append(Section(f"s{len(sections)}", "", t.title() if t.isupper() else t, 1,
                                    None, ln.idx, after_refs))
    for s in sections:
        s.title = re.sub(r"\s+", " ", join_accents(s.title))
    # parents
    stack: list[Section] = []
    for s in sections:
        while stack and stack[-1].level >= s.level:
            stack.pop()
        s.parent = stack[-1].id if stack else None
        stack.append(s)
    return sections, ref_idx


def _assign_sections(lines: list[Line], sections: list[Section]) -> None:
    starts = {s.line_idx: s.id for s in sections}
    cur = None
    for ln in lines:
        if ln.idx in starts:
            cur = starts[ln.idx]
        ln.section = cur


def _title_shown(title: str, lines: list[Line]) -> bool:
    """Whether a title from the PDF's properties is the one printed at the top of the paper: most of its
    words are there. Templates leave their own in the properties ("Overleaf Example")."""
    def plain(t: str) -> str:
        return re.sub(r"[^\w\s]", "", unicodedata.normalize("NFKD", t).lower())
    words = {w for w in plain(title).split() if len(w) > 2}
    text = re.sub(r"\s", "", plain(" ".join(ln.text for ln in lines)))
    return not words or sum(w in text for w in words) >= 0.6 * len(words)


def _plain_math(title: str) -> str:
    """A title from the PDF's properties with its formulas in plain characters: "$\\pi^3$" -> "π^3"."""
    def greek(m: re.Match) -> str:
        name = m[1]
        try:
            return unicodedata.lookup(f"GREEK {'CAPITAL' if name[0].isupper() else 'SMALL'} LETTER {name.upper().replace('LAMBDA', 'LAMDA')}")
        except KeyError:
            return m[0]
    def formula(m: re.Match) -> str:
        if not re.search(r"[\\^_]", m[1]):                # (dollars)
            return m[0]
        t = re.sub(r"\\[A-Za-z]+\s*(?=\{)", "", m[1])     # \mathcal{X}
        return re.sub(r"\\([A-Za-z]+)\s*", greek, t).replace("{", "").replace("}", "")
    return re.sub(r"\$([^$]+)\$", formula, title)


def _paper_title(doc: pymupdf.Document, lines: list[Line]) -> str:
    t = _plain_math(((doc.metadata or {}).get("title") or "").strip())
    if len(t) <= 12 or t.lower().endswith((".dvi", ".pdf", ".tex")):
        t = ""
    first = [ln for ln in lines if ln.page == 0 and ln.rect.y1 < doc[0].rect.height * 0.45
             and not ln.text.lower().startswith("arxiv")]
    if t and (not first or _title_shown(t, first)):
        return t
    if not first:
        return "Untitled paper"
    title = ""
    for big in sorted({ln.size for ln in first}, reverse=True):
        title = clean(" ".join(ln.text for ln in first if big - 0.3 <= ln.size <= big))[:250]
        # (larger than the title: the first letter of the text, set over two lines, or a number in a figure)
        if len(re.findall(r"[^\W\d_]", title)) >= 3:
            break
    else:
        big = max(ln.size for ln in first)
        title = clean(" ".join(ln.text for ln in first if ln.size >= big - 0.3))[:250]
    return (_thesis_title(doc, lines) or title) if _INSTITUTION_RE.search(title) else title


_INSTITUTION_RE = re.compile(r"\b(universit\w*|institut\w*|hochschule|fakult\w+|faculty|department|college|polytechnic)\b", re.I)
_THESIS_RE = re.compile(r"\b(?:(?:master|bachelor|diplom|doktor|seminar)\W?s?\W?(?:thesis|arbeit)|(?:ph\.?\s?d\.?|doctoral)\s+thesis"
                        r"|thesis|dissertation)\b", re.I)


def _thesis_title(doc: pymupdf.Document, lines: list[Line]) -> str | None:
    """The title on a thesis' first page, where the university is often printed larger: the largest text
    that is neither the university nor "Master Thesis", up to a wider gap (the author's name follows)."""
    page = [ln for ln in lines if ln.page == 0 and re.search(r"[^\W\d_]{2}", ln.text)]
    if not any(_THESIS_RE.search(ln.text) for ln in page):
        return None
    rest = [ln for ln in page if ln.size >= 5 and not _INSTITUTION_RE.search(clean(ln.text))
            and not _THESIS_RE.fullmatch(clean(ln.text))]
    if not rest:
        return None
    big = max(ln.size for ln in rest)
    title: list[Line] = []
    for ln in rest:
        if ln.size < big - 0.3:
            if title:
                break
            continue
        if title and (ln.rect.y0 - title[-1].rect.y0 > 1.6 * ln.size or ln.bold != title[0].bold):
            break
        title.append(ln)
    out = clean(" ".join(ln.text for ln in title))[:250]
    return out if len(out) >= 8 else None


# --------------------------------------------------------------------------- section text / contexts

def _columns(page, lines: list["Line"]) -> int:
    """2 if the page's body text is set in two columns, else 1."""
    mid = page.rect.width / 2
    left = right = full = 0
    for ln in lines:
        if ln.page != page.number or len(ln.text) < 25:
            continue
        if ln.rect.x1 < mid + 4:
            left += 1
        elif ln.rect.x0 > mid - 4:
            right += 1
        else:
            full += 1
    return 2 if left >= 8 and right >= 8 and left + right > 2 * full else 1


def _box(r: pymupdf.Rect) -> list[float]:
    return [round(r.x0, 1), round(r.y0, 1), round(r.x1, 1), round(r.y1, 1)]


def _paragraph_starts(lines: list[Line], skip: set[int]) -> set[int]:
    """Line indices that begin a new paragraph: a first-line indent, a run-in heading, or a
    clearly larger gap to the previous line of the same column."""
    body = [ln for ln in lines if ln.idx not in skip]
    # left edges of the text columns on each page (the most common x0 values)
    lefts: dict[int, list[float]] = {}
    for page in {ln.page for ln in body}:
        xs = Counter(round(ln.rect.x0) for ln in body if ln.page == page)
        cols: list[float] = []
        for x, n in xs.most_common():
            if n < 4:
                break
            if all(abs(x - c) > 25 for c in cols):
                cols.append(x)
        lefts[page] = sorted(cols)
    gaps = [b.rect.y0 - a.rect.y0 for a, b in zip(body, body[1:])
            if a.page == b.page and abs(a.rect.x0 - b.rect.x0) < 20 and 0 < b.rect.y0 - a.rect.y0 < 30]
    pitch = statistics.median(gaps) if gaps else 12.0
    starts: set[int] = set()
    prev = None
    for ln in body:
        cols = [c for c in lefts.get(ln.page, []) if c <= ln.rect.x0 + 1.5]
        indent = ln.rect.x0 - cols[-1] if cols else 0.0
        new = False
        if ln.lead:
            new = True
        elif 6 <= indent <= 30 and (ln.text[:1].isupper() or ln.text[:1] in "“\"("):
            new = True
        elif prev is not None and prev.section == ln.section and prev.page == ln.page \
                and abs(prev.rect.x0 - ln.rect.x0) < 20 and ln.rect.y0 - prev.rect.y0 > 1.7 * pitch \
                and ln.text[:1].isupper():
            new = True
        if new:
            starts.add(ln.idx)
        prev = ln
    return starts


class SectionText:
    """Concatenated text of each section with per-line offsets, used for context snippets."""

    def __init__(self, lines: list[Line], end_idx: int, skip: set[int] = frozenset()):
        self.text: dict[str | None, str] = {}
        self.offset: dict[int, tuple[str | None, int]] = {}
        # paragraphs: per section a sorted list of (start offset, paragraph id)
        self.paragraphs: list[dict] = []
        self.para_starts: dict[str | None, list[tuple[int, int]]] = {}
        buf: dict[str | None, list[str]] = {}
        lens: dict[str | None, int] = {}
        self._line_pos: dict[str | None, list[tuple[int, Line]]] = {}   # per section: (offset, line)
        starts = _paragraph_starts(lines[:end_idx], skip)
        plines: list[list[Line]] = []
        for ln in lines[:end_idx]:
            if ln.idx in skip:
                continue
            parts = buf.setdefault(ln.section, [])
            pos = lens.get(ln.section, 0)
            if ln.idx in starts or not parts:
                lead = ln.lead.rstrip(" .:")
                self.paragraphs.append({"id": len(self.paragraphs), "section": ln.section,
                                        "label": lead or None, "heading": bool(lead), "_line": ln.idx})
                self.para_starts.setdefault(ln.section, []).append(
                    (pos + (1 if parts else 0), len(self.paragraphs) - 1))
                plines.append([])
            plines[-1].append(ln)
            t = ln.text
            if parts and parts[-1].endswith("-") and t[:1].islower():
                parts[-1] = parts[-1][:-1]
                pos -= 1
                sep = ""
            else:
                sep = " " if parts else ""
            self.offset[ln.idx] = (ln.section, pos + len(sep))
            self._line_pos.setdefault(ln.section, []).append((pos + len(sep), ln))
            parts.append(sep + t)
            lens[ln.section] = pos + len(sep) + len(t)
        for k, v in buf.items():
            self.text[k] = "".join(v)
        self._merge_floats(plines, lines[:end_idx], skip)
        # label paragraphs without a run-in heading by their opening words
        for sec, lst in self.para_starts.items():
            txt = self.text.get(sec, "")
            for n, (start, pid) in enumerate(lst):
                p = next(q for q in self.paragraphs if q["id"] == pid)
                p.pop("_line", None)
                if not p["label"]:
                    end = lst[n + 1][0] if n + 1 < len(lst) else len(txt)
                    words = txt[start:end].split()
                    snippet = ""
                    for w in words:
                        if len(snippet) + len(w) > 48:
                            snippet += "…"
                            break
                        snippet = (snippet + " " + w).strip()
                    p["label"] = snippet or None

    def _merge_floats(self, plines: list[list[Line]], lines: list[Line], skip: set[int]) -> None:
        """Table contents and figure captions are not paragraphs of the text: label them
        "Table / figure" and merge neighbouring ones, so a table doesn't become a dozen groups."""
        sizes = [ln.size for ln in lines if ln.idx not in skip]
        body = statistics.median(sizes) if sizes else 10.0
        for p, pls in zip(self.paragraphs, plines):
            txt = " ".join(ln.text for ln in pls)
            digits = sum(c.isdigit() for c in txt)
            letters = sum(c.isalpha() for c in txt)
            small = sum(1 for ln in pls if ln.size < body - 0.6)
            cap = re.match(r"(Table|Figure|Fig\.)\s*(\d+)", txt)
            if cap or small > len(pls) / 2 or digits > 0.25 * max(1, digits + letters) or "↑" in txt or "↓" in txt:
                p["heading"] = False
                p["label"] = "Table / figure"
                p["float"] = True
        for sec, lst in self.para_starts.items():
            keep = []
            for start, pid in lst:
                if keep and self.paragraphs[pid].get("float") and self.paragraphs[keep[-1][1]].get("float"):
                    continue                       # continues the previous table / figure
                keep.append((start, pid))
            self.para_starts[sec] = keep
        kept = {pid for lst in self.para_starts.values() for _, pid in lst}
        self.paragraphs = [p for p in self.paragraphs if p["id"] in kept]

    def where(self, section: str | None, pos: int) -> tuple[int, list[float]] | None:
        """Page and approximate box of the text at `pos` (for citations found in the text)."""
        lst = self._line_pos.get(section)
        if not lst:
            return None
        k = bisect.bisect_right([p for p, _ in lst], pos) - 1
        start, ln = lst[max(k, 0)]
        frac = min(1.0, max(0.0, (pos - start) / max(1, len(ln.text))))
        x = ln.rect.x0 + frac * ln.rect.width
        return ln.page, _box(pymupdf.Rect(x, ln.rect.y0, min(ln.rect.x1, x + 24), ln.rect.y1))

    def where_span(self, section: str | None, start: int, end: int) -> tuple[int, list[float]] | None:
        """Page and approximate box of the text from `start` to `end` (one number of "[4, 7, 9, 17]"),
        by its share of its line's characters (made exact with the page's words afterwards: _snap_cites)."""
        lst = self._line_pos.get(section)
        if not lst:
            return None
        k = bisect.bisect_right([p for p, _ in lst], start) - 1
        ls, ln = lst[max(k, 0)]
        n = max(1, len(ln.text))
        f0 = min(1.0, max(0.0, (start - ls) / n))
        f1 = min(1.0, max(f0, (end - ls) / n))
        x0, x1 = ln.rect.x0 + f0 * ln.rect.width, ln.rect.x0 + f1 * ln.rect.width
        return ln.page, _box(pymupdf.Rect(x0, ln.rect.y0, max(x1, x0 + 4), ln.rect.y1))

    def para_at(self, section: str | None, pos: int) -> int | None:
        lst = self.para_starts.get(section)
        if not lst:
            return None
        k = bisect.bisect_right(lst, (pos, float("inf"))) - 1
        return lst[max(k, 0)][1]

    def context(self, section: str | None, pos: int, width: int = 240) -> str:
        txt = self.text.get(section, "")
        if not txt:
            return ""
        lo = max(0, pos - width)
        hi = min(len(txt), pos + width)
        left = txt[lo:pos]
        right = txt[pos:hi]
        m = list(re.finditer(r"(?<![A-Z]\.)(?<!al\.)(?<!e\.g\.)(?<!i\.e\.)(?<!Fig\.)(?<!Eq\.)[.!?]\s+(?=[A-Z])", left))
        start = lo + m[-1].end() if m else lo
        if not m and lo > 0:
            sp = txt.find(" ", lo, pos)
            start = sp + 1 if sp >= 0 else lo
        m2 = re.search(r"(?<!al)(?<!e\.g)(?<!i\.e)(?<!Fig)(?<!Eq)[.!?](?=\s+[A-Z]|$)", right[1:])
        end = pos + 1 + m2.end() if m2 else hi
        snippet = txt[start:end].strip()
        return ("…" if start > lo or start == lo and lo > 0 else "") + snippet + ("" if m2 else "…")


# --------------------------------------------------------------------------- bibliography

def _ref_lines(lines: list[Line], sections: list[Section], ref_idx: int) -> list[Line]:
    end = len(lines)
    for s in sections:
        if s.line_idx > ref_idx:
            end = s.line_idx
            break
    return [ln for ln in lines[ref_idx + 1:end] if ln.size >= 5]


def _split_entries_text(rlines: list[Line]) -> list[list[Line]]:
    """Split bibliography lines into entries without hyperlink anchors."""
    if not rlines:
        return []
    starts_br = [i for i, ln in enumerate(rlines) if re.match(r"^\[\d+\]", ln.text)]
    if len(starts_br) < 3:                     # "[Goo+14]"
        starts_br = [i for i, ln in enumerate(rlines) if ALPHA_LABEL_RE.match(ln.text)]
    if len(starts_br) >= 3:
        return _cut(rlines, starts_br)
    # LNCS: "12. Author, A.: ..." sequential numbers
    cand = [(i, int(m.group(1))) for i, ln in enumerate(rlines)
            if (m := re.match(r"^(\d{1,3})\.\s+\S", ln.text))]
    seq, expect = [], 1
    for i, n in cand:
        if n == expect:
            seq.append(i)
            expect += 1
    if len(seq) >= 3:
        return _cut(rlines, seq)
    # geometric: hanging indent or vertical gaps
    starts = [0]
    gaps = [b.rect.y0 - a.rect.y1 for a, b in zip(rlines, rlines[1:]) if b.page == a.page and 0 <= b.rect.y0 - a.rect.y1 < 20]
    med_gap = statistics.median(gaps) if gaps else 2.0
    colmins: dict[tuple[int, int], float] = {}
    for ln in rlines:
        key = (ln.page, int(ln.rect.x0 > 300))
        colmins[key] = min(colmins.get(key, 1e9), ln.rect.x0)
    indents = [ln.rect.x0 - colmins[(ln.page, int(ln.rect.x0 > 300))] for ln in rlines]
    hanging = sum(1 for d in indents if d > 4) > 0.25 * len(rlines)
    for i in range(1, len(rlines)):
        a, b = rlines[i - 1], rlines[i]
        new_col = b.page != a.page or b.rect.y0 < a.rect.y0 - 5
        if hanging:
            if indents[i] < 2:
                starts.append(i)
        elif new_col:
            if a.text.rstrip().endswith(".") and b.text[:1].isupper():
                starts.append(i)
        elif b.rect.y0 - a.rect.y1 > med_gap + 1.5:
            starts.append(i)
    return _cut(rlines, starts)


def _cut(rlines: list[Line], starts: list[int]) -> list[list[Line]]:
    starts = sorted(set(starts))
    out = []
    for a, b in zip(starts, starts[1:] + [len(rlines)]):
        out.append(rlines[a:b])
    return out


_vocab = threading.local()   # words of the paper being parsed, to judge hyphens at line breaks


def _build_vocab(lines: list[Line]) -> set[str]:
    vocab: set[str] = set()
    broken = False                       # previous line ended in a hyphenated word
    for ln in lines:
        words = re.findall(r"[A-Za-z]+(?:-[A-Za-z]+)*", ln.text)
        ends_broken = ln.text.rstrip().endswith("-")
        for i, w in enumerate(words):
            if (i == 0 and broken) or (i == len(words) - 1 and ends_broken):
                continue
            w = w.lower()
            vocab.add(w)
            vocab.update(w.split("-"))
        broken = ends_broken
    return vocab


def _join(lns: list[Line]) -> str:
    s = ""
    for ln in lns:
        t = ln.text
        if s.endswith("-") and t[:1].islower():
            # keep the hyphen for compounds ("Structure-" + "from-motion", "Complexity-" + "aware")
            first = t.split(" ", 1)[0]
            s = (s + t) if "-" in first.rstrip("-.,;:") else join_hyphenated(s[:-1], t, getattr(_vocab, "words", None))
        else:
            s = (s + " " + t) if s else t
    return s


# --------------------------------------------------------------------------- main

def parse_pdf(data: bytes) -> Parsed:
    doc = pymupdf.open(stream=data, filetype="pdf")
    numbers: list[Line] = []
    lines = _extract_lines(doc, numbers)
    _vocab.words = _build_vocab(lines)
    if not lines:
        raise ValueError("No text found in PDF (scanned document?)")
    body = _body_size(lines)
    sections, ref_idx = _detect_sections(lines, body)
    warnings = []
    if ref_idx is None:
        warnings.append("Could not find a References heading; using the last 15% of the document.")
        ref_idx = int(len(lines) * 0.85)
        sections.append(Section(f"s{len(sections)}", "", "References", 1, None, ref_idx))
        sections.sort(key=lambda s: s.line_idx)
    _assign_sections(lines, sections)
    title = _paper_title(doc, lines)
    if title.isupper():
        small = {"a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with", "via"}
        words = title.lower().split()
        title = " ".join(w if (i and w in small) else (w.upper() if any(c.isdigit() for c in w) else w.capitalize())
                         for i, w in enumerate(words))
    rlines = _ref_lines(lines, sections, ref_idx)
    stext = SectionText(lines, len(lines), {s.line_idx for s in sections})
    ref_section_ids = {s.id for s in sections if s.line_idx == ref_idx}

    result = _parse_with_links(doc, lines, rlines, stext, ref_section_ids)
    method = "hyperlinks"
    if result is None:
        result = _parse_with_text(lines, rlines, stext, ref_idx, sections)
        method = "text"
        _snap_cites(doc, result[1])
    references, citations = result
    sec_out = [s for s in sections if s.line_idx != ref_idx]
    pages = [[round(pg.rect.width, 1), round(pg.rect.height, 1), _columns(pg, lines)] for pg in doc]
    r1 = lambda v: round(v, 1)
    line_pos = [[ln.page, r1(ln.rect.x0), r1(ln.rect.y0), r1(ln.rect.x1), r1(ln.rect.y1), ln.section] for ln in lines]
    num_pos = [[ln.page, r1(ln.rect.x0), r1(ln.rect.y0), r1(ln.rect.x1), r1(ln.rect.y1), int(ln.text)] for ln in numbers]
    return Parsed(title, sec_out, references, citations, method, warnings, stext.paragraphs, pages, line_pos, num_pos)


def _locate_anchor(page_lines: list[Line], x: float, y: float) -> Line | None:
    """The bibitem anchor sits a few points above the first line of its entry."""
    best, bd = None, 1e9
    for ln in page_lines:
        if not (x - 6 <= ln.rect.x0 <= x + 45):
            continue
        if ln.rect.y0 < y - 2.5:
            continue
        d = (ln.rect.y0 - y) + (0 if abs(ln.rect.x0 - x) < 6 else 8)
        if d < bd:
            best, bd = ln, d
    return best if bd < 40 else None


def _parse_with_links(doc, lines, rlines, stext, ref_section_ids):
    if not rlines:
        return None
    rset = {ln.idx for ln in rlines}
    by_page: dict[int, list[Line]] = {}
    for ln in rlines:
        by_page.setdefault(ln.page, []).append(ln)

    anchors: dict[str, Line] = {}     # key -> first line of the entry

    def target_line(page_no, to):
        if page_no is None or to is None or page_no not in by_page:
            return None
        H = doc[page_no].rect.height
        x, y = (to.x, to.y) if hasattr(to, "x") else to
        return _locate_anchor(by_page[page_no], x, H - y)

    try:
        names = doc.resolve_names()
    except Exception:
        names = {}
    for k, v in names.items():
        if k.startswith("cite."):
            ln = target_line(v.get("page"), v.get("to"))
            if ln is not None:
                anchors.setdefault(k, ln)

    raw_cites = []  # (key, Line)
    for page in doc:
        plines = [ln for ln in lines if ln.page == page.number and ln.idx not in rset]
        if not plines:
            continue
        for lk in page.get_links():
            if lk.get("kind") not in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED):
                continue
            name = lk.get("nameddest") or lk.get("name") or ""
            if name and not name.startswith("cite.") and not name.startswith("cite"):
                if lk.get("kind") == pymupdf.LINK_NAMED:
                    continue
            key = name if name.startswith("cite") else None
            if key is None or key not in anchors:
                tl = target_line(lk.get("page"), lk.get("to"))
                if tl is None:
                    continue
                if key is None:
                    key = f"@{tl.idx}"
                anchors.setdefault(key, tl)
            r = pymupdf.Rect(lk["from"])
            best, bo = None, 0.0
            for ln in plines:
                inter = (ln.rect & r)
                o = inter.get_area() if not inter.is_empty else 0
                if o > bo:
                    best, bo = ln, o
            if best is not None:
                raw_cites.append((key, best, r))
    if len(anchors) < 3 or not raw_cites:
        return None

    # entries: each anchor starts an entry that runs to the next start. For numbered
    # bibliographies the printed labels give extra (more reliable) entry starts.
    rl_index = {ln.idx: i for i, ln in enumerate(rlines)}
    anchor_starts = sorted({rl_index[a.idx] for a in anchors.values() if a.idx in rl_index})
    label_starts = []
    if sum(1 for ln in rlines if re.match(r"^\[\d+\]", ln.text)) >= 3:
        label_starts = [i for i, ln in enumerate(rlines) if re.match(r"^\[\d+\]", ln.text)]
    starts = sorted(set(anchor_starts) | set(label_starts))
    entry_of: dict[int, int] = {}       # rline position -> entry start position
    for a, b in zip(starts, starts[1:] + [len(rlines)]):
        for i in range(a, b):
            entry_of[i] = a

    references: list[dict] = []
    ref_of_line: dict[int, int] = {}
    for a in anchor_starts:
        s = entry_of[a]
        li = rlines[s].idx
        if li in ref_of_line:
            ref_of_line[rlines[a].idx] = ref_of_line[li]
            continue
        nxt = next((x for x in starts if x > s), len(rlines))
        ref = parse_reference(_join(rlines[s:min(nxt, s + 30)]))
        ref["idx"] = len(references)
        ref_of_line[li] = ref_of_line[rlines[a].idx] = ref["idx"]
        references.append(ref)
    # number references 1..N for display if they have no explicit label
    for i, r in enumerate(references):
        if not r["label"]:
            r["label"] = str(i + 1)

    citations = []
    seen = set()
    groups = _cite_groups(doc, raw_cites)
    for n, (key, ln, rect) in enumerate(raw_cites):
        if ln.section in ref_section_ids:
            continue
        ri = ref_of_line.get(anchors[key].idx)
        if ri is None:
            continue
        sec, off = stext.offset.get(ln.idx, (ln.section, 0))
        frac = (rect.x0 - ln.rect.x0) / max(1.0, ln.rect.width)
        pos = off + int(frac * len(ln.text))
        dkey = (ri, ln.section, ln.idx)
        if dkey in seen:
            continue
        seen.add(dkey)
        citations.append({"ref": ri, "section": ln.section, "para": stext.para_at(sec, pos),
                          "context": stext.context(sec, pos), "page": ln.page, "rect": _box(rect),
                          "group": groups[n]})
    return references, citations


def _cite_groups(doc, raw_cites) -> list[int]:
    """A group number per link citation: links written in one bracket, as in [11, 12, 28] or
    [Barron et al. 2022; Hedman et al. 2018], share it. Two links are in one bracket when no word
    stands between them and the first one's last word does not close a bracket."""
    out = list(range(len(raw_cites)))
    by_page: dict[int, list[int]] = {}
    for n, (_, ln, _) in enumerate(raw_cites):
        by_page.setdefault(ln.page, []).append(n)
    for pno, ns in by_page.items():
        words = doc[pno].get_text("words")
        span = {}
        for n in ns:
            r = raw_cites[n][2]
            hit = []
            for i, w in enumerate(words):
                ix = min(w[2], r.x1) - max(w[0], r.x0)
                iy = min(w[3], r.y1) - max(w[1], r.y0)
                # compared with the smaller box: "[29,32,53,72]" is one word holding four links
                small = min((w[2] - w[0]) * (w[3] - w[1]), r.width * r.height)
                if ix > 0 and iy > 0 and ix * iy > 0.3 * max(1e-3, small):
                    hit.append(i)
            if hit:
                span[n] = (hit[0], hit[-1])
        order = sorted(span, key=lambda n: span[n])
        for a, b in zip(order, order[1:]):
            (_, a1), (b0, _) = span[a], span[b]
            if b0 > a1 + 1:
                continue                        # words in between: separate citations
            if b0 > a1 and words[a1][4].rstrip(".,;:").endswith(("]", ")")):
                continue                        # "[13] [14]": the first bracket is closed
            out[b] = out[a]
    return out


def _where(stext: SectionText, sec, pos) -> dict:
    w = stext.where(sec, pos)
    return {"page": w[0], "rect": w[1]} if w else {}


def _where_span(stext: SectionText, sec, start: int, end: int) -> dict:
    w = stext.where_span(sec, start, end)
    return {"page": w[0], "rect": w[1]} if w else {}


def _numeric_parts(inner: str, base: int) -> list[tuple[int, int, int, str | None]]:
    """Each number of "4, 7, 9-12" with where it is written: (number, start, end, its digits as printed).
    The numbers inside a range ("10, 11" of "9-12") are not printed: the whole range is their place."""
    out = []
    for m in re.finditer(r"(\d+)(?:\s*[-–—]\s*(\d+))?", inner):
        a = int(m.group(1))
        if m.group(2) is None:
            out.append((a, base + m.start(1), base + m.end(1), m.group(1)))
            continue
        b = int(m.group(2))
        if not 0 < b - a < 30:
            continue
        out.append((a, base + m.start(1), base + m.end(1), m.group(1)))
        out += [(n, base + m.start(), base + m.end(), None) for n in range(a + 1, b)]
        out.append((b, base + m.start(2), base + m.end(2), m.group(2)))
    return out


def _snap_cites(doc, citations: list[dict]) -> None:
    """Citations found in the text: each box moved onto its number as printed (the page's words), as the
    box from the share of characters is only near it (letters are not all as wide)."""
    words: dict[int, list] = {}
    for c in citations:
        tok = c.pop("_tok", None)
        if not tok or c.get("page") is None or not c.get("rect"):
            continue
        if c["page"] not in words:
            words[c["page"]] = doc[c["page"]].get_text("words")
        x0, y0, x1, y1 = c["rect"]
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        best, bd = None, 40.0
        rx = re.compile(rf"(?<!\d){tok}(?!\d)")
        for w in words[c["page"]]:
            if not (w[1] - 1 <= cy <= w[3] + 1):
                continue
            for m in rx.finditer(w[4]):
                n = max(1, len(w[4]))
                wx0 = w[0] + (w[2] - w[0]) * m.start() / n
                wx1 = w[0] + (w[2] - w[0]) * m.end() / n
                d = abs((wx0 + wx1) / 2 - cx)
                if d < bd:
                    best, bd = [wx0, w[1], wx1, w[3]], d
        if best:
            c["rect"] = _box(pymupdf.Rect(*best))


def _expand_numeric(inner: str) -> list[int]:
    out = []
    for part in re.split(r"[,;]", inner):
        part = part.strip()
        m = re.fullmatch(r"(\d+)\s*[-–—]\s*(\d+)", part)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            if 0 < b - a < 30:
                out.extend(range(a, b + 1))
        elif part.isdigit():
            out.append(int(part))
        else:
            return []
    return out


def _parse_with_text(lines, rlines, stext, ref_idx, sections):
    entries = _split_entries_text(rlines)
    references = []
    for e in entries:
        txt = _join(e)
        if len(txt) < 25:
            continue
        ref = parse_reference(txt)
        if not (ref["year"] or ref["arxiv"]) or re.match(r"^(Table|Figure|Fig\.)\s*\d", ref["raw"]):
            continue
        ref["idx"] = len(references)
        references.append(ref)
    numeric = sum(1 for r in references if r["label"] and r["label"].isdigit()) > 0.6 * max(1, len(references))
    alpha = sum(1 for r in references if r["label"] and not r["label"].isdigit()) > 0.6 * max(1, len(references))
    if not numeric and not alpha:
        for i, r in enumerate(references):
            r["label"] = str(i + 1)
    body_sections = {s.id for s in sections if s.line_idx < ref_idx} | {None}
    after = {s.id for s in sections if s.line_idx > ref_idx}
    citations = []
    seen = set()
    gid = 100000          # group numbers (one per bracket), apart from those of link citations
    for sec, txt in stext.text.items():
        if sec not in body_sections and sec not in after:
            continue
        if numeric:
            by_label = {int(r["label"]): r["idx"] for r in references if r["label"] and r["label"].isdigit()}
            for m in re.finditer(r"\[(\s*\d+(?:\s*[-–—,;]\s*\d+)*\s*)\]", txt):
                gid += 1
                if not _expand_numeric(m.group(1)):
                    continue
                for n, s0, s1, tok in _numeric_parts(m.group(1), m.start(1)):    # each number its own box
                    ri = by_label.get(n)
                    if ri is None or (ri, sec, m.start()) in seen:
                        continue
                    seen.add((ri, sec, m.start()))
                    citations.append({"ref": ri, "section": sec, "para": stext.para_at(sec, m.start()),
                                      "context": stext.context(sec, m.start()), "group": gid,
                                      **_where_span(stext, sec, s0, s1), "_tok": tok})
        elif alpha:                          # "[Goo+14; KLA19]"
            by_label = {r["label"]: r["idx"] for r in references if r["label"]}
            for m in re.finditer(r"\[([^\[\]]{2,160})\]", txt):
                gid += 1
                for lm in re.finditer(r"[^,;]+", m.group(1)):          # each label its own box
                    lab = lm.group(0)
                    ri = by_label.get(re.sub(r"\s+", "", lab))
                    if ri is None or (ri, sec, m.start()) in seen:
                        continue
                    seen.add((ri, sec, m.start()))
                    s0 = m.start(1) + lm.start() + (len(lab) - len(lab.lstrip()))
                    citations.append({"ref": ri, "section": sec, "para": stext.para_at(sec, m.start()),
                                      "context": stext.context(sec, m.start()), "group": gid,
                                      **_where_span(stext, sec, s0, m.start(1) + lm.start() + len(lab.rstrip()))})
        else:
            for r in references:
                if not r["first_author"] or not r["year"]:
                    continue
                sur = re.escape(r["first_author"].split()[-1])
                rx = re.compile(rf"\b{sur}\b[^()\[\]]{{0,45}}?\(?{r['year']}[a-z]?\b")
                for m in rx.finditer(txt):
                    if (r["idx"], sec) in seen:
                        break
                    seen.add((r["idx"], sec))
                    gid += 1
                    citations.append({"ref": r["idx"], "section": sec, "para": stext.para_at(sec, m.start()),
                                      "context": stext.context(sec, m.start()), "group": gid,
                                      **_where_span(stext, sec, m.start(), m.end())})
    return references, citations
