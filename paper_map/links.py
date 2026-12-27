"""The web links in a paper (not those of its bibliography), and what they are: the paper's own project page and
code, or something it only mentions (tools, datasets, other papers' code).

Links come from the PDF itself (clickable ones) and from addresses that are only printed, also when they run over
two lines. "own" is a judgement from where a link is (first page), what is written around it ("code is available
at", "project page", but not "we use the official implementation") and its name (the method's name in the title).
"""
from __future__ import annotations

import re
from urllib.parse import unquote, urlsplit

import pymupdf

from . import pdfparse

LINKS_V = 1           # raise it when the rules change: saved papers are read again

_TLD = r"(?:com|org|net|io|ai|edu|gov|dev|app|co|me|ch|de|fr|uk|eu|cn|jp|kr|ca|at|it|es|nl|se|dk|fi|no|be|il|in|sg|hk|tw|au|us|info|cc|gl|ly|tv|science|site|page|pages|github|google|tech|cloud|space|foo|xyz|online|works|art|be|pl|cz|pt|gr|ru|br|tr|sh|fm|to|id|vision|graphics|studio|team|world|blog)"
_URL = re.compile(r"(?:https?://|www\.)(?:(?![.,;]?\d{0,2}https?://)[^\s<>\"“”|])+"          # (two may be glued together)
                  r"|(?<![\w@./-])(?:[\w-]+\.)*(?:github\.com|gitlab\.com|github\.io|gitlab\.io|huggingface\.co|bitbucket\.org|"
                  r"youtu\.be|youtube\.com|sites\.google\.com|anonymous\.4open\.science)(?:/[^\s<>\"“”|]*)?", re.I)
_SPACED = re.compile(r"https?\s*:\s*/\s*/", re.I)
_TRAIL = ".,;:!?'\"’”)]}>*†‡"

_CODE = ("github.com", "gist.github.com", "raw.githubusercontent.com", "gitlab.com", "bitbucket.org", "codeberg.org", "git.io",
         "sourceforge.net", "code.google.com", "colab.research.google.com", "anonymous.4open.science", "gitee.com")
_PAGES = (".github.io", ".gitlab.io", ".pages.dev", ".vercel.app", ".netlify.app", ".netlify.com", ".web.app", ".wixsite.com",
          ".notion.site", ".framer.website", ".surge.sh", ".weebly.com")
_DATA = ("huggingface.co", "tfhub.dev", "kaggle.com", "zenodo.org", "drive.google.com", "dropbox.com", "figshare.com",
         "modelscope.cn", "storage.googleapis.com", "archive.org", "osf.io", "hf.co")
_VIDEO = ("youtube.com", "youtu.be", "vimeo.com", "bilibili.com")
# where publications are: in a list of references that was not recognised as one, these are its entries
_PAPERS = ("arxiv.org", "doi.org", "openreview.net", "aclanthology.org", "semanticscholar.org", "openaccess.thecvf.com",
           "proceedings.mlr.press", "proceedings.neurips.cc", "papers.nips.cc", "dl.acm.org", "ieeexplore.ieee.org",
           "link.springer.com", "sciencedirect.com", "jmlr.org", "distill.pub", "eprint.iacr.org", "ecva.net", "nature.com")
_SKIP = ("orcid.org", "crossmark.crossref.org", "crossref.org", "creativecommons.org", "acm.org", "copyright.com", "w3.org",
         "overleaf.com", "latex-project.org", "ctan.org")

_SAYS_PAGE = re.compile(r"project\s*-?\s*(?:web)?\s*-?(?:page|site|website)|web\s?-?page|web\s?site|home\s?page|project\s*(?:url|link)?\s*[:\]]|"
                        r"(?:video|visual|more|additional|qualitative)\s+(?:results|examples|comparisons)", re.I)
_SAYS_CODE = re.compile(r"\bcodes?\b|\bcodebase\b|source\s*code|implementation|\brepo(?:sitory)?\b|open[\s-]?sourced?\b", re.I)
_SAYS_OURS = re.compile(r"\bour\b|\bwe\s+(?:will\s+)?(?:release|publish|provide|open|make|share)|(?:is|are|be|made)\s+(?:publicly\s+|freely\s+|openly\s+|all\s+)*(?:available|released|accessible|provided|open)|"
                        r"available\s+(?:at|on|here|via|under)|\bcodes?(?:\s*(?:,|and|&)\s*[\w\s,-]{2,40})?\s*(?:at|on|:|in)\s*$|project\s*-?\s*(?:web)?-?(?:page|site|website)", re.I)
_SAYS_THEIRS = re.compile(r"\bofficial\b|\bunofficial\b|\btheir\b|\bauthors[’']|third[\s-]party|\bwe\s+(?:use|used|adopt|adopted|employ|employed|utili[sz]e|follow|followed|build|built|adapt|adapted|modif\w+|ran|run|download\w*|took|take|borrow\w*|rely|compare|obtain\w*)\b|"
                          r"\b(?:based|built|builds|build)\s+(?:up)?on\b|\badapted\s+from\b|\bprovided\s+by\b|\bobtained\s+from\b|\btaken\s+from\b|\bdownloaded\b|\busing\s+the\b|\bre-?implementation\b|\blicen[sc]e", re.I)
_SAYS_WE = re.compile(r"\bour\b|\bwe\s+(?:will\s+)?(?:release|publish|provide|open|make|share)|\bcode\s+(?:for|of|to\s+reproduce)\s+(?:this|the)\s+(?:paper|work|project)", re.I)
_SAYS_OPEN = re.compile(r"\b(?:is|are|be|made)\s+(?:now\s+|publicly\s+|freely\s+|openly\s+|all\s+)*(?:available|released)\s*(?:at|on|here|via|under|in)?\s*:?\s*$", re.I)
_SAYS_OTHERS = re.compile(r"\bofficial\b|\btheir\b|\bauthors[’']|third[\s-]party", re.I)
# somebody else's, whatever "our" stands before it: "our implementation is based on"
_SAYS_BASED = re.compile(r"\b(?:based|built|builds?|relies|rely)\s+(?:up)?on\b|\b(?:adapted|taken|obtained|borrowed|downloaded)\s+from\b|\bour\b[^.]{0,40}\b(?:uses?|baselines?|follows?)\b|"
                         r"(?<!our )\bofficial\b|\btheir\b|\bunderlying\b|\bused\s+by\b", re.I)
_SAYS_OUR_DATA = re.compile(r"\b(?:our|we\s+(?:release|provide|publish|share|include))\b[^.]{0,40}\b(?:data(?:set)?s?|models?|weights|checkpoints?|samples?|videos?|results|paper|benchmark)\b", re.I)
_HEADING = re.compile(r"(?:Abstract|Introduction|Keywords|Index|ACM|CCS|The|We|In|This|Our|Figure|Fig|Table|Preprint|Under)\b", re.I)
_ANCHOR_PAGE = re.compile(r"project|web\s?-?(?:page|site)|home\s?page|\bsite\b|\bpage\b|\bhere\b|demo|results|link|url", re.I)


def _host(url: str) -> str:
    try:
        h = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return ""
    return h[4:] if h.startswith("www.") else h


def _is(host: str, names) -> bool:
    return any(host == n or host.endswith("." + n) for n in names)


def clean(url: str) -> str | None:
    """The address as it is opened, or None if it is none."""
    u = (url or "").strip().replace("∼", "~").replace("˜", "~").replace("\u00ad", "").replace("−", "-").replace("–", "-")
    u = re.sub(r"\s+", "", u)
    while u and (u[-1] in _TRAIL):
        if u[-1] == ")" and u.count("(") >= u.count(")"):
            break
        u = u[:-1]
    if not re.match(r"https?://", u, re.I):
        if re.match(r"[a-z][a-z0-9+.-]*:", u, re.I) and not re.match(r"[\w.-]+\.\w+:\d", u):
            return None                                     # mailto:, file:, ...
        u = "https://" + u
    u = re.sub(r"^(https?)://(?:https?:?//)+", r"\1://", u, flags=re.I)
    h = _host(u)
    if not re.fullmatch(r"(?:[a-z0-9_-]+\.)+[a-z]{2,}", h) or "@" in u.split("/")[2]:
        return None
    return u


def _parts(url: str) -> list[str]:
    """Two addresses glued together (footnotes one after another) as two."""
    if "archive.org" in url or not re.search(r".https?://", url, re.I):
        return [url]
    return [u for u in re.split(r"[.,;]?\d{0,2}(?=https?://)", url, flags=re.I) if u]


def _same(url: str) -> str:
    """The same for addresses that lead to the same place."""
    s = urlsplit(url)
    path = re.sub(r"/(?:index\.html?)?$", "", unquote(s.path))
    if _host(url) in ("github.com", "gitlab.com"):
        path = re.sub(r"\.git$", "", path.lower())
    return _host(url) + path + ("?" + s.query if s.query else "")


def _norm(t: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (t or "").lower())


def _name(title: str) -> str:
    """The method's name at the start of a title ("DepthSplat: Connecting ..." -> "depthsplat")."""
    m = re.match(r"\s*([^:–—]{2,40}?)\s*(?::|\s[–—-]\s)", title or "")
    n = _norm(m.group(1)) if m else ""
    return n if len(n) >= 4 else ""


def _goes_on(url: str, line: str) -> str | None:
    """How a printed address that ends its line goes on in the next one, if it does."""
    m = re.match(r"\s*([^\s<>\"“”|]+)", line)
    if not m:
        return None
    w = m.group(1)
    if re.search(r"https?:|www\.", w, re.I) or not re.match(r"[\w/~%?=&#.-]", w):
        return None
    if url[-1] in "/-_=?&%~#" or w[0] in "/?=&#_%" or (url[-1] == "." and re.match(rf"(?:{_TLD}\b|[\w-]+\.{_TLD}\b|html?\b|pdf\b|git\b)", w, re.I)):
        plain = re.fullmatch(r"[A-Z]?[a-z]+[.,;:)]*", w) and url[-1] != "/" and w[0] not in "/?=&#_%"
        return None if plain and url[-1] in "." else w
    if re.match(rf"\.(?:{_TLD}|html?|pdf|git)\b", w, re.I):
        return w
    if "/" in w.strip("/.,;") and not re.search(r"\.[A-Z]|^\w+/\w+$", w):
        return w                                            # ("scannet" + "pp/index")
    return None


def _printed(lines: list) -> list[dict]:
    """Addresses written in the text: {"url", "line" (where it starts), "at" (character)}."""
    out = []
    joined: dict[int, int] = {}                             # line -> characters that belong to the address before it
    for i, ln in enumerate(lines):
        t = ln.text
        if _SPACED.search(t) and not re.search(r"https?://", t, re.I):
            t = re.sub(r"(https?)\s*:\s*/\s*/\s*", r"\1://", t, flags=re.I)      # "https : / / x . com / a"
            head, _, tail = t.partition("://")
            tail = re.sub(r"\s*([/._~=?&-])\s*(?=[\w/~])", r"\1", tail)
            t = head + "://" + tail
        for m in _URL.finditer(t):
            if m.start() < joined.get(i, 0):
                continue
            url, j = m.group(0), i
            if not re.match(r"https?:|www\.", url, re.I) and not t[:m.start()].strip():
                url = re.sub(r"^(?![234]d)[1-9](?=[a-z])", "", url, flags=re.I)      # a footnote's number ("1name.github.io")
            while j + 1 < len(lines) and j - i < 3 and (m.end() >= len(t.rstrip()) or j > i):
                nx = lines[j + 1]
                up = lines[j].rect
                if nx.page != ln.page or abs(nx.size - ln.size) > 1.2 or nx.rect.y0 - up.y1 > 0.8 * max(6, up.height) or _HEADING.match(nx.text.strip()):
                    break
                more = _goes_on(url, nx.text)
                if not more:
                    break
                url += more
                j += 1
                joined[j] = nx.text.find(more) + len(more)
                if joined[j] < len(nx.text.rstrip()):
                    break
            out.append({"url": url, "line": i, "at": m.start()})
    return out


def find(data: bytes, title: str | None = None) -> list[dict]:
    """The links of a PDF outside its bibliography, the paper's own first: {"url", "kind", "own", "pages", "at"
    (page and height of the first place)}.
    kind: "project", "code", "data" (models, datasets, files), "demo", "video", "paper" or "other"."""
    doc = pymupdf.open(stream=data, filetype="pdf")
    lines = pdfparse._extract_lines(doc)
    if not lines:
        return []
    body = pdfparse._body_size(lines)
    sections, ref_idx = pdfparse._detect_sections(lines, body)
    bib: set[int] = set()
    if ref_idx is not None:
        bib = {ln.idx for ln in pdfparse._ref_lines(lines, sections, ref_idx)}
    for i, ln in enumerate(lines):                          # (idx is a line's place in the list)
        ln.idx = i if ln.idx is None else ln.idx
    order = {ln.idx: i for i, ln in enumerate(lines)}
    after = order.get(ref_idx, len(lines)) if ref_idx is not None else int(len(lines) * 0.85)
    intro = next((order.get(s.line_idx, 0) for s in sections if "introduction" in s.title.lower()), None)
    if intro is None or lines[intro].page > 1:
        intro = next((i for i, ln in enumerate(lines) if ln.page > 0), len(lines))
    first_abs = next((i for i, ln in enumerate(lines[:80]) if re.match(r"\s*a\s*b\s*s\s*t\s*r\s*a\s*c\s*t", ln.text, re.I)), 0)
    by_page: dict[int, list[int]] = {}
    for i, ln in enumerate(lines):
        by_page.setdefault(ln.page, []).append(i)
    title = title or pdfparse._paper_title(doc, lines)
    name = _name(title)

    found: list[dict] = []                                  # {"url", "page", "i" (line), "anchor", "before", "around"}

    def around(i: int, at: int | None = None) -> tuple[str, str]:
        """The text before an address (its line up to it, and the two before), and that after it."""
        prev = " ".join(lines[k].text for k in range(max(0, i - 2), i) if lines[k].page == lines[i].page)
        t = lines[i].text
        nxt = lines[i + 1].text if i + 1 < len(lines) and lines[i + 1].page == lines[i].page else ""
        return (prev + " " + (t[:at] if at is not None else t))[-220:], ((t[at:] if at is not None else "") + " " + nxt)[:160]

    def footnote(i: int, before: str, anchor: str) -> str:
        """For an address in a footnote: the text at the footnote's mark ("" if it is not one)."""
        m = re.match(r"\s*(\d{1,2})\s*(?=https?:|www|[a-z])", lines[i].text) or re.match(r"\s*(\d{1,2})\s+\D", lines[i].text)
        if not m or not (before.rstrip().endswith(m.group(1)) or anchor.startswith(m.group(1)) or m):
            return ""
        mark = re.compile(rf"(?<!Fig)(?<!Tab)(?<!Sec)(?<!Eq)(?<!Figure)(?<!Table)(?<!Section)(?<!Appendix)[a-z)\]][.,;:]?\s?{m.group(1)}(?=$|[.,;]?\s+[A-Za-z(])")
        for k in range(i - 1, -1, -1):
            if lines[k].page != lines[i].page:
                break
            hit = mark.search(lines[k].text)
            if hit and not re.search(r"(?:Fig|Tab|Sec|Eq|Alg|App|Ref)\w*\.?\s?$", lines[k].text[:hit.start() + 1] + lines[k].text[hit.start() + 1:hit.end() - len(m.group(1))]):
                return around(k, hit.end() - len(m.group(1)))[0]
        return ""

    printed = _printed(lines)
    taken: list[tuple[int, pymupdf.Rect, str]] = []
    for page in doc:
        idxs = by_page.get(page.number, [])
        tp = None
        groups: dict[str, list] = {}
        for lk in page.get_links():
            if lk.get("kind") == pymupdf.LINK_URI and lk.get("uri"):
                for u in filter(None, map(clean, _parts(lk["uri"]))):
                    groups.setdefault(u, []).append(pymupdf.Rect(lk["from"]))
        for u, rects in groups.items():
            for k, r in enumerate(rects):
                taken.append((page.number, r, u))
                best, bd = None, 1e9
                for i in idxs:
                    q = lines[i].rect
                    inter = q & r
                    d = -inter.get_area() if not inter.is_empty else max(0, q.y0 - r.y1, r.y0 - q.y1) + max(0, q.x0 - r.x1, r.x0 - q.x1)
                    if d < bd:
                        best, bd = i, d
                if best is None:
                    found.append({"url": u, "page": page.number, "y": round(r.y0), "i": None, "anchor": "", "before": "", "after": ""})
                    continue
                if lines[best].idx in bib:
                    continue
                if k and any(f["url"] == u and f["page"] == page.number and f["i"] is not None and abs(f["i"] - best) <= 2 for f in found):
                    continue                                # the same link over two lines
                tp = tp or page.get_textpage()
                anchor = re.sub(r"\s+", " ", page.get_textbox(r, textpage=tp)).strip()
                t = lines[best].text
                at = t.find(anchor[:12]) if anchor else -1
                b, a = around(best, at if at >= 0 else None)
                found.append({"url": u, "page": page.number, "y": round(r.y0), "i": best, "anchor": anchor[:80], "before": b, "after": a})
    for p in printed:
        ln = lines[p["line"]]
        if any(n == ln.page and not (r & ln.rect).is_empty and (_same(u).startswith(_same(clean(p["url"]) or "x.x")[:14])) for n, r, u in taken):
            continue                                        # a link in the PDF already
        u = clean(p["url"])
        if u:
            b, a = around(p["line"], p["at"])
            found.append({"url": u, "page": ln.page, "y": round(ln.rect.y0), "i": p["line"], "anchor": p["url"], "before": b, "after": a})

    out: dict[str, dict] = {}
    maybe: set[str] = set()                                 # code said to be available, late in the paper
    for f in found:
        i, h = f["i"], _host(f["url"])
        if _is(h, _SKIP) and not _is(h, ("dl.acm.org",)):
            continue
        if i is not None:
            if lines[i].idx in bib:
                continue
            if i >= after and _is(h, _PAPERS):
                continue
        if i is not None and (mark := footnote(i, f["before"], f["anchor"])):
            f["before"] = mark
        f["before"] = re.sub(r"(\w)- (?=[a-z])", r"\1", f["before"])       # (words broken at a line's end)
        f["before"] = re.sub(r"^.*https?://\S+", "", f["before"])            # (what is said before another address is about that one)
        kind, own = _judge(f, h, i, lines, intro, first_abs, after, name, _norm(title))
        if kind is None:
            continue
        if kind == "code" and not own and not _SAYS_BASED.search(f["before"][-150:]) and _SAYS_OPEN.search(f["before"][-150:]) and not _SAYS_THEIRS.search(f["before"][-150:]):
            maybe.add(_same(f["url"]))
        k = _same(f["url"])
        e = out.get(k)
        if e is None:
            out[k] = {"url": f["url"], "kind": kind, "own": own, "pages": [f["page"]], "at": [f["page"], f["y"]]}
        else:
            if f["page"] not in e["pages"]:
                e["pages"].append(f["page"])
            if own and not e["own"]:
                e["own"], e["kind"] = True, kind
    res = list(out.values())
    # an address cut off at the end of a line, next to the whole one
    res = [e for e in res if not any(o is not e and set(o["pages"]) & set(e["pages"]) and len(_same(o["url"])) > len(_same(e["url"])) + 1
                                     and _same(o["url"]).startswith(_same(e["url"])) and (e["url"][-1] in "-_" or not urlsplit(e["url"]).path.strip("/")
                                     and _is(_host(e["url"]), ("github.com", "gitlab.com", "huggingface.co", "youtube.com"))) for o in res)]
    # ... or without its beginning, which is on the line before
    res = [e for e in res if not any(o is not e and set(o["pages"]) & set(e["pages"]) and len(_same(o["url"])) > len(_same(e["url"]))
                                     and _same(o["url"]).endswith(_same(e["url"])) for o in res)]
    if len(maybe) == 1 and not any(e["own"] and e["kind"] == "code" for e in res):
        for e in res:
            e["own"] = e["own"] or _same(e["url"]) in maybe
    # code named like the paper's own project page is the paper's own
    names = {_norm(x) for e in res if e["own"] and e["kind"] == "project" for x in _page_names(e["url"])} - {""}
    for e in res:
        if not e["own"] and e["kind"] in ("code", "data", "demo"):
            parts = [_norm(x) for x in urlsplit(e["url"]).path.strip("/").split("/")]
            if any(n in parts for n in names if len(n) >= 4):
                e["own"] = True
    # of several pages on the paper's own site, the first one with the shortest address is the project page
    mine = [e for e in res if e["own"] and e["kind"] == "project"]
    for h in {_host(e["url"]) for e in mine}:
        site = sorted((e for e in mine if _host(e["url"]) == h), key=lambda e: (len(_same(e["url"]).split("/")), e["pages"][0]))
        for e in site[1:]:
            e["kind"] = "other"
    rank = {"project": 0, "code": 1, "demo": 2, "data": 3, "video": 4, "other": 5, "paper": 6}
    res.sort(key=lambda e: (not e["own"], rank[e["kind"]], e["pages"][0]))
    return res


def _page_names(url: str) -> list[str]:
    s = urlsplit(url)
    parts = [x for x in s.path.split("/") if x and not re.match(r"index\.", x)]
    h = _host(url)
    return [parts[-1] if parts else h.split(".")[0]]


def _judge(f: dict, h: str, i: int | None, lines: list, intro: int, first_abs: int, after: int, name: str, title: str) -> tuple[str | None, bool]:
    """What a link is, and whether it is the paper's own."""
    url, anchor = f["url"], f["anchor"]
    path = urlsplit(url).path.strip("/")
    near = f["before"][-150:]
    last = re.split(r"(?<=[a-z)\]][.!?])\s+(?=[A-Z\d∗*†])", near)[-1]      # (the sentence it is in)
    around = near + " " + f["after"]
    named = bool(name) and name in _norm(h.split(".")[0] + " " + path) \
        or any(len(x) >= max(8, len(title) / 2) and x in title for x in map(_norm, path.split("/")[1:] or [path]))
    is_url = bool(re.search(r"https?:|www\.|\w\.\w{2,}(?:/|$)|/", anchor)) or not anchor
    page1 = f["page"] == 0
    top = i is None and page1 or i is not None and i < intro
    # ("available at" says so near the start only: later on it is mostly other papers' code)
    opened = bool(_SAYS_OPEN.search(near)) and not _SAYS_OTHERS.search(last) and (f["page"] <= 1 or bool(_SAYS_WE.search(last)))
    theirs = bool(_SAYS_THEIRS.search(last)) and not opened \
        and not (re.search(r"\bour\b", last[-60:], re.I) and not _SAYS_BASED.search(last))
    ours = bool((_SAYS_OURS if f["page"] <= 1 else _SAYS_WE).search(near if f["page"] <= 1 else last)) and not theirs
    if _is(h, _CODE) or h.startswith(("gitlab.", "git.")):
        kind = "code" if path else "other"
        return kind, bool(path) and (named or (page1 and not theirs) or (ours and bool(_SAYS_CODE.search(around)))) and not (theirs and not named)
    if _is(h, _VIDEO):
        return "video", named or top or (ours and not theirs)
    if _is(h, _DATA):
        kind = "other" if re.match(r"(?:docs|blog|papers|learn)\b", path) else "demo" if path.startswith("spaces/") else "data"
        return kind, kind != "other" and (named or top or ours and (f["page"] <= 1 or bool(_SAYS_OUR_DATA.search(last))) or opened)
    if _is(h, _PAPERS):
        if page1:
            return None, False                              # the paper's own record (the stamp at the side, its DOI)
        return "paper", False
    if h.endswith("arxiv.org"):
        return None, False
    hosted = h.endswith(_PAGES) or h == "sites.google.com" or _is(h, ("sites.google.com",))
    says = bool(_SAYS_PAGE.search(near[-90:])) or (not is_url and bool(_ANCHOR_PAGE.search(anchor)))
    if hosted:
        if named:
            return "project", True
        if page1 or top:
            if not is_url and not says:                     # a person's name with their homepage behind it
                return "other", False
            return "project", not (theirs and not top)
        return "project" if is_url or says else "other", ours and (says or bool(_SAYS_CODE.search(near)))
    if named and (page1 or says):
        return "project", True
    if top and (says or (is_url and i is not None and i >= first_abs) or (is_url and anchor and path)):
        return "project", True
    if (page1 or ours) and says and not theirs and re.search(r"project", near[-90:] + " " + anchor, re.I):
        return "project", True
    return "other", False
