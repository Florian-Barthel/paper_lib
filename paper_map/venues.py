"""Map free-form venue strings to short conference / journal names."""
from __future__ import annotations

import re

# (short name, acronym regex (case-sensitive), long-name regex (case-insensitive))
_VENUES: list[tuple[str, str | None, str | None]] = [
    ("CVPR", r"\bCVPRW?\b", r"computer vision and pattern recognition"),
    ("ICCV", r"\bICCVW?\b", r"international conference on computer vision"),
    ("ECCV", r"\bECCVW?\b", r"european conference on computer vision"),
    ("NeurIPS", r"\b(?:NeurIPS|NIPS)\b", r"neural information processing systems"),
    ("ICLR", r"\bICLR\b", r"learning representations"),
    ("ICML", r"\bICML\b", r"international conference on machine learning"),
    ("TPAMI", r"\b(?:T?PAMI|TPAMI)\b", r"pattern analysis and machine intelligence"),
    ("IJCV", r"\bIJCV\b", r"international journal of computer vision"),
    ("TOG", r"\b(?:TOG|ToG)\b", r"(?:acm )?trans(?:actions|\.)? (?:on )?graph(?:ics|\.)"),
    ("SIGGRAPH Asia", r"\bSIGGRAPH Asia\b", None),
    ("SIGGRAPH", r"\bSIGGRAPH\b", None),
    ("3DV", r"\b3DV\b", r"international conference on 3d vision"),
    ("WACV", r"\bWACV\b", r"winter conference on applications of computer vision"),
    ("BMVC", r"\bBMVC\b", r"british machine vision conference"),
    ("TIP", r"\bTIP\b", r"transactions on image processing"),
    ("TMLR", r"\bTMLR\b", r"transactions on machine learning research"),
    ("JMLR", r"\bJMLR\b", r"journal of machine learning research"),
    ("AAAI", r"\bAAAI\b", r"aaai conference"),
    ("IJCAI", r"\bIJCAI\b", r"international joint conference on artificial intelligence"),
    ("ACL", r"\bACL\b", r"association for computational linguistics"),
    ("EMNLP", r"\bEMNLP\b", r"empirical methods in natural language processing"),
    ("NAACL", r"\bNAACL\b", r"north american chapter of the association"),
    ("CoRL", r"\bCoRL\b", r"conference on robot learning"),
    ("RSS", r"\bRSS\b", r"robotics: science and systems"),
    ("ICRA", r"\bICRA\b", r"international conference on robotics and automation"),
    ("IROS", r"\bIROS\b", r"intelligent robots and systems"),
    ("RA-L", r"\bRA-?L\b", r"robotics and automation letters"),
    ("MICCAI", r"\bMICCAI\b", r"medical image computing"),
    ("ICASSP", r"\bICASSP\b", r"acoustics,? speech,? and signal processing"),
    ("KDD", r"\bKDD\b", r"knowledge discovery and data mining"),
    ("CHI", r"\bCHI\b", r"human factors in computing systems"),
    ("EGSR", r"\bEGSR\b", r"eurographics symposium on rendering"),
    ("Eurographics", r"\bEurographics\b", None),
    ("CGF", r"\bCGF\b", r"computer graphics forum"),
    ("TVCG", r"\bTVCG\b", r"transactions on visualization and computer graphics"),
    ("AISTATS", r"\bAISTATS\b", r"artificial intelligence and statistics"),
    ("UAI", r"\bUAI\b", r"uncertainty in artificial intelligence"),
    ("COLT", r"\bCOLT\b", r"conference on learning theory"),
    ("ACCV", r"\bACCV\b", r"asian conference on computer vision"),
    ("VISAPP", r"\bVISAPP\b", r"computer vision theory and applications"),
    ("VISIGRAPP", r"\bVISIGRAPP\b", None),
    ("GCPR", r"\bGCPR\b", r"german conference on pattern recognition"),
    ("ISMAR", r"\bISMAR\b", r"mixed and augmented reality"),
    ("IEEE VR", r"\bIEEE ?VR\b", r"virtual reality and 3d user interfaces"),
    ("I3D", r"\bI3D\b", r"interactive 3d graphics and games"),
    ("HPG", r"\bHPG\b", r"high[- ]performance graphics"),
    ("Pacific Graphics", r"\bPacific Graphics\b", None),
    ("ICME", r"\bICME\b", r"international conference on multimedia and expo"),
    ("ICMR", r"\bICMR\b", r"international conference on multimedia retrieval"),
    ("EUSIPCO", r"\bEUSIPCO\b", r"european signal processing conference"),
    ("ISBI", r"\bISBI\b", r"international symposium on biomedical imaging"),
    ("ICPR", r"\bICPR\b", r"international conference on pattern recognition"),
    ("ICIP", r"\bICIP\b", r"international conference on image processing"),
    ("ACM MM", r"\bACM ?MM\b", r"acm (?:international conference on )?multimedia"),
    ("CVIU", r"\bCVIU\b", r"computer vision and image understanding"),
    ("TNNLS", r"\bTNNLS\b", r"neural networks and learning systems"),
    ("TNN", r"\bTNN\b", r"transactions on neural networks(?! and)"),
    ("TCSVT", r"\bTCSVT\b", r"circuits and systems for video technology"),
    ("Neural Comput.", None, r"^neural computation"),
    ("PNAS", r"\bPNAS\b", r"proceedings of the national academy of sciences"),
    ("Proc. IEEE", None, r"^proceedings of the ieee$"),
    ("Nature", r"\bNature\b", None),
    ("Science", r"\bScience\b(?! and)", None),
    ("JAIR", r"\bJAIR\b", None),
    ("arXiv", r"\b(?:arXiv|ArXiv|CoRR)\b", r"\barxiv\b"),
]

_COMPILED = [
    (name, re.compile(acr) if acr else None, re.compile(long, re.I) if long else None)
    for name, acr, long in _VENUES
]


def venue_from_text(text: str | None) -> str | None:
    """Find the first known venue mentioned in text (arXiv only if nothing else matches)."""
    if not text:
        return None
    hits = []
    for name, acr, long in _COMPILED:
        for rx in (acr, long):
            if rx is None:
                continue
            m = rx.search(text)
            if m:
                hits.append((name == "arXiv", m.start(), name))
                break
    if not hits:
        return None
    hits.sort()
    return hits[0][2]


_STOP = {"on", "of", "and", "the", "for", "in", "a", "an", "to", "annual", "international", "proceedings"}


def short_venue(name: str | None, alternates: list[str] | None = None) -> str | None:
    """Normalize a venue name coming from an API (Semantic Scholar / OpenAlex)."""
    for cand in [name, *(alternates or [])]:
        v = venue_from_text(cand)
        if v:
            return v
    if name:
        name = re.sub(r"^(?:Proceedings of the |Proc\. )", "", name.strip())
        if len(name) <= 16:
            return name
        words = [w for w in re.findall(r"[A-Za-z]+", name) if w.lower() not in _STOP]
        if len(words) >= 3:
            return "".join(w[0].upper() for w in words)[:8]
        return name[:14].rstrip() + "…"
    return None


# ---------------------------------------------------------------------------- arXiv notes
# Authors often say where a preprint was published, in its arXiv record: the journal reference
# ("Proc. VISAPP 2025") or the comment ("Accepted to CVPR 2024 (highlight). Project page: ...").

_NOT_YET = re.compile(r"submitted|submission|under review|in review|preprint|extended version of|extension of"
                      r"|journal version of|based on our|builds on", re.I)
_YEAR = re.compile(r"(?<!\d)((?:19[89]|20[0-4])\d)(?!\d)")


def venue_from_note(journal_ref: str | None, comment: str | None) -> dict | None:
    """{"venue", "year", "text"} for the venue an arXiv record names, or None. A workshop only
    counts when nothing else is named (shown as e.g. "CVPR W")."""
    found = []
    for strong, text in ((True, journal_ref), (False, comment)):
        if not text:
            continue
        text = re.sub(r"https?://\S+|www\.\S+|\S+@\S+", " ", text)
        text = re.sub(r"([A-Za-z])((?:19|20)\d\d)\b", r"\1 \2", text)     # CVPR2024 -> CVPR 2024
        for clause in re.split(r"[;\n|]|\.\s+(?=[A-Z])|,\s+(?=(?:and |also )?(?:project|code|video|website|page))",
                               text, flags=re.I):
            if _NOT_YET.search(clause):
                continue
            v = venue_from_text(clause)
            if not v or v == "arXiv" or v in ("Nature", "Science") and not strong:
                continue
            workshop = bool(re.search(r"workshop", clause, re.I)) or bool(re.search(r"\b[A-Z]+W\b", clause))
            y = _YEAR.search(clause)
            found.append((workshop, not strong, {"venue": v + (" W" if workshop else ""),
                                                 "year": int(y.group(1)) if y else None,
                                                 "text": clause.strip()[:200]}))
    if not found and journal_ref and not _NOT_YET.search(journal_ref):
        # the journal reference always names where it was published: an acronym we don't know
        # ("XYZCONF '24", "ABC 2025") is still better than "arXiv"
        m = re.search(r"\b(?!(?:IEEE|ACM|SPIE|LNCS|PROC|USA|IET|CEUR|IAPR|AAAS)\b)([A-Z][A-Z0-9-]{2,9})\b\s*(?:'(\d\d)|((?:19|20)\d\d))?",
                      re.sub(r"https?://\S+", " ", journal_ref))
        if m:
            y = m.group(3) or (f"20{m.group(2)}" if m.group(2) else None) or (_YEAR.search(journal_ref) or [None, None])[1]
            return {"venue": m.group(1), "year": int(y) if y else None, "text": journal_ref[:200]}
    if not found:
        return None
    found.sort(key=lambda f: (f[0], f[1]))
    return found[0][2]
