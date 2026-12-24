"""Heuristic parsing of a single bibliography entry string.

Handles the common ML/CV styles:
  * CVPR / ICCV / NeurIPS / ICLR (natbib):  "K. He, X. Zhang, and J. Sun. Deep residual ... In CVPR, 2016."
  * ECCV / LNCS (splncs04):                  "He, K., Zhang, X., Sun, J.: Deep residual ... In: CVPR (2016)"
  * IEEE (quoted titles):                    'K. He et al., "Deep residual ...," in CVPR, 2016.'
"""
from __future__ import annotations

import re
import unicodedata

from .venues import venue_from_text

ARXIV_RE = re.compile(r"(?:arxiv[^0-9]{0,25}?|abs/)(\d{4}\.\s?\d{4,5})(?:v\d+)?", re.I)      # (a space: broken at a line end)
YEAR_RE = re.compile(r"(?<!\d)(19\d\d|20[0-4]\d)[a-z]?(?!\d)")
PARTICLES = {"van", "von", "der", "den", "de", "del", "della", "di", "da", "le", "la", "du", "dos", "ter", "ten"}


_ACCENTS = {"\u00b4": "\u0301", "`": "\u0300", "\u00a8": "\u0308", "\u02dc": "\u0303", "~": "\u0303",
            "\u02c6": "\u0302", "^": "\u0302", "\u02da": "\u030a", "\u00b8": "\u0327", "\u02c7": "\u030c"}


# Word endings that only occur when a single word was hyphenated at a line break ("reinforce-ment").
_SUFFIX_RE = re.compile(
    r"(?:ment|ments|tion|tions|sion|sions|ing|ings|ed|ity|ities|ness|ance|ances|ence|ences|ous|ive|ives|"
    r"able|ible|al|als|er|ers|or|ors|ly|ure|ures|ize|ized|izes|ise|ist|ists|ism|ics|ic|ical|ent|ents|ant|"
    r"ants|ary|ory|ies|es|s|y|ation|ations|ization)\b", re.I)
# Second halves that usually make a compound ("Complexity-aware", "Real-time", "Post-training").
_COMPOUND_TAILS = set("""aware based time scale level free shot view views wise driven guided supervised training
    trained aligned organizing organized vocabulary distortion specific invariant agnostic dependent independent
    consistent preserving efficient quality resolution end world order step stage head tuning tuned grained
    domain modal modality task source object centric conditioned conditional attention mapping""".split())


def join_hyphenated(left: str, right: str, vocab: set[str] | None = None) -> str:
    """Join two halves of a word that was split at a line break.

    Drops the hyphen for a word split in the middle ("Gaus-sian", "reinforce-ment") and keeps it for
    a compound ("Complexity-aware"). The paper's own vocabulary decides when it can; otherwise the
    word ending and a list of common compound halves do.
    """
    lw = (re.search(r"[A-Za-z]+$", left) or [""])[0].lower()
    rw = (re.match(r"[A-Za-z]+", right) or [""])[0].lower()
    hyphen = False
    if lw and rw:
        if vocab and (lw + rw) in vocab:
            hyphen = False
        elif vocab and f"{lw}-{rw}" in vocab:
            hyphen = True
        elif _SUFFIX_RE.fullmatch(rw):
            hyphen = False
        elif rw in _COMPOUND_TAILS:
            hyphen = True
        elif vocab and len(lw) >= 3 and len(rw) >= 3 and lw in vocab and rw in vocab:
            hyphen = True
    return left + ("-" if hyphen else "") + right


def join_accents(s: str) -> str:
    # LaTeX PDFs often draw accents as a separate spacing glyph before the letter: "Doll\u00b4ar"
    # (in normalised text the glyph is a space with the accent on it)
    s = re.sub(r" ([\u0300-\u030c\u0327])\s?([A-Za-z\u0131])", lambda m: ("i" if m.group(2) == "\u0131" else m.group(2)) + m.group(1), s)
    return unicodedata.normalize("NFC", s)


def clean(s: str) -> str:
    # LaTeX PDFs often draw accents as a separate spacing glyph before the letter: "Doll\u00b4ar"
    s = re.sub(r"([\u00b4`\u00a8\u02dc~\u02c6^\u02da\u00b8\u02c7])\s?([A-Za-z\u0131])",
               lambda m: ("i" if m.group(2) == "\u0131" else m.group(2)) + _ACCENTS[m.group(1)], s)
    s = unicodedata.normalize("NFKC", s)
    s = s.replace("­", "")
    s = re.sub(r"(\w)- (\w+)", lambda m: join_hyphenated(m.group(1), m.group(2)), s)
    return re.sub(r"\s+", " ", s).strip()


def strip_label(s: str) -> tuple[str | None, str]:
    m = re.match(r"^\s*\[(\d+|[A-Za-z][\w+\-]*\d{2}[a-z]?|\d?[a-z]{2,4}|[A-Z][a-z]{2,4})\]\s*", s)      # "[12]", "[Goo+14]", "[3db]", "[Stya]"
    if m:
        return m.group(1), s[m.end():]
    m = re.match(r"^\s*(\d{1,3})\.\s+(?=[A-ZÀ-ɏ])", s)
    if m:
        return m.group(1), s[m.end():]
    return None, s


def _is_initial(tok: str) -> bool:
    tok = tok.strip("(),;")
    # "J.", "J.-Y.", "Ł.", "Th.", "Jr."
    return bool(re.fullmatch(r"(?:[^\W\d_]\.)(?:-?[^\W\d_]\.)*", tok)) or tok in {
        "Jr.", "Sr.", "St.", "Th.", "Ch.", "Ph.", "Sh.", "Kh.", "Zh."}


def _split_authors_title(body: str) -> tuple[str, str, str]:
    """Return (authors, title, rest)."""
    # IEEE style quoted title
    m = re.search(r"[“\"](.{12,300}?)[,.]?[”\"]", body)
    if m:
        return body[: m.start()].strip(" ,"), m.group(1).strip(" ,."), body[m.end():]

    # LNCS style: "He, K., Sun, J.: Title. In: ..."
    m = re.search(r"(?:\b[^\W\d_]\.|et al\.)\s*:\s+", body)
    if m and m.start() < 2000 and "," in body[: m.start()]:
        authors = body[: m.start() + m.group(0).index(":")]
        rest = body[m.end():]
        tm = re.search(r"(?<=[^\W\d_]{2})[.?!]\s+(?=[A-Z(]|\d{4}|In\b)", rest)
        if tm:
            return authors, rest[: tm.start() + 1].rstrip("."), rest[tm.end():]
        return authors, rest, ""

    # natbib / CVPR style: authors end at the first period after a non-initial token
    pos = 0
    authors_end = None
    for pm in re.finditer(r"\.\s+", body):
        before = body[pos: pm.start() + 1].split()
        last = before[-1] if before else ""
        if last.endswith("al.") or not _is_initial(last):
            authors_end = pm
            break
    if authors_end is None:
        return "", body, ""
    authors = body[: authors_end.start()]
    rest = body[authors_end.end():]
    # ACM / APA style puts the year between authors and title: "Authors. 2020. Title. Venue."
    ym = re.match(r"\(?(?:19|20)\d\d[a-z]?\)?[.,:]\s+", rest)
    if ym:
        rest = rest[ym.end():]
    tm = re.search(r"(?:(?<=[^\W_]{2})|(?<=[^\W_]\)))[.?!]\s+(?=[A-Z(]|In\b|\d{4}|arXiv|abs/|preprint|pp\.|vol|https?://|www\.)", rest)
    if tm:
        title = rest[: tm.start() + 1]
        if title.endswith("."):
            title = title[:-1]
        return authors, title, rest[tm.end():]
    return authors, rest, ""


def first_author_surname(authors: str) -> str | None:
    authors = authors.strip(" ,.")
    if not authors:
        return None
    # LNCS "He, K., Zhang, X." -> surname before the first comma followed by initials
    m = re.match(r"^([^,]+?),\s*(?:[^\W\d_]{1,2}\.)", authors)
    if m and len(m.group(1).split()) <= 3 and not any(_is_initial(t) for t in m.group(1).split()):
        return m.group(1).strip()
    first = re.split(r",|\band\b|&|\bet al\b", authors, maxsplit=1)[0].strip()
    toks = [t for t in first.split() if t]
    if not toks:
        return None
    sur = [toks[-1]]
    i = len(toks) - 2
    while i >= 0 and toks[i].lower() in PARTICLES:
        sur.insert(0, toks[i])
        i -= 1
    return " ".join(sur).strip(".,*")


# not the year of a paper: the number of a preprint (1912.04958), the day a web page was looked at
_NOT_YEAR_RE = re.compile(r"(?<!\d)\d{4}\s?\.\s?\d{4,5}(?!\d)|\(?(?:visited|accessed|retrieved)\b(?: on)?:?[^)]{0,24}?\d{4}[-/\d]*\)?|\bdoi\W{0,3}10\.\S+(?<=\.)\s?\d+|\bdoi\W{0,3}10\.\S+", re.I)


def _years(text: str) -> list[str]:
    return YEAR_RE.findall(_NOT_YEAR_RE.sub(" ", text or ""))


def parse_reference(raw: str) -> dict:
    raw = clean(raw)
    label, body = strip_label(raw)
    authors, title, rest = _split_authors_title(body)
    title = re.sub(r"\s*\((?:19|20)\d\d[a-z]?\)$", "", title.strip(" .,")).strip(" .,")
    if re.match(r"https?:", title) and len(authors) >= 8:       # a web page: "StyleGAN implementation. https://..."
        # ("Wu, Y., and Girshick, R. Detectron2. https://...": the title follows the last initial)
        am = re.match(r"(.*,\s*(?:[^\W\d_]\.-?\s?)+)\s*((?!and\b|et al)[^\W_][^.]{3,}.*)$", authors)
        authors, title = (am.group(1).strip(), am.group(2)) if am else ("", authors)
        title = re.sub(r",?\s*(?:19|20)\d\d$", "", title.strip(" .,"))
    if len(title) < 8 or len(title) > 330:
        title = None
    years = _years(rest) or _years(body) or YEAR_RE.findall(rest or body) or YEAR_RE.findall(body)
    year = int(years[-1]) if years else None
    am = ARXIV_RE.search(body)
    venue = venue_from_text(rest) if rest else None
    if venue is None:
        venue = venue_from_text(body.replace(title or "\0", ""))
    if am and venue is None:
        venue = "arXiv"
    return {
        "label": label,
        "raw": raw,
        "title": title,
        "authors": authors or None,
        "first_author": first_author_surname(authors) if authors else None,
        "year": year,
        "venue": venue,
        "arxiv": re.sub(r"\s", "", am.group(1)) if am else None,
    }
