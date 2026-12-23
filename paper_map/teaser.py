"""Find and render the teaser figure (Figure 1) of a paper PDF as a small JPEG."""
from __future__ import annotations

import io
import re

import pymupdf
from PIL import Image

CAPTION_RE = re.compile(r"^\s*(?:Figure|Fig\.?)\s*1\s*[:.|\-–—]", re.I)
TARGET_W = 480


def _render(page: pymupdf.Page, clip: pymupdf.Rect, width: int = TARGET_W) -> bytes:
    zoom = min(4.0, max(0.6, width / max(clip.width, 1)))
    pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip, alpha=False)
    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    if img.width > width:
        img = img.resize((width, max(1, round(img.height * width / img.width))), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=82, optimize=True)
    return out.getvalue()


def teaser_from_box(page: pymupdf.Page, rect: list[float]) -> bytes:
    """A box you drew on a page as the teaser (a little larger than the found ones, to be sharp up close)."""
    clip = pymupdf.Rect(rect).normalize() & page.rect
    if clip.is_empty or clip.width < 1 or clip.height < 1:
        raise ValueError("empty region")
    return _render(page, clip, 800)


def _graphics(page: pymupdf.Page) -> list[pymupdf.Rect]:
    pr = page.rect
    rects = []
    for info in page.get_image_info():
        r = pymupdf.Rect(info["bbox"]) & pr
        if r.width > 8 and r.height > 8:
            rects.append(r)
    try:
        clusters = page.cluster_drawings()
    except Exception:
        clusters = [pymupdf.Rect(d["rect"]) for d in page.get_drawings()]
    for r in clusters:
        r = pymupdf.Rect(r) & pr
        if r.is_empty:
            continue
        if r.width > 0.95 * pr.width and r.height > 0.95 * pr.height:
            continue  # page background
        if r.width < 4 and r.height < 4:
            continue
        rects.append(r)
    return rects


def _text_blocks(page: pymupdf.Page) -> list[tuple[pymupdf.Rect, str]]:
    """Horizontal text blocks (skips rotated text such as the arXiv side stamp)."""
    out = []
    for b in page.get_text("dict")["blocks"]:
        if b.get("type") != 0:
            continue
        lines = [ln for ln in b["lines"] if abs(ln["dir"][1]) < 0.1 and ln["dir"][0] > 0.9]
        if not lines:
            continue
        text = " ".join("".join(s["text"] for s in ln["spans"]) for ln in lines).strip()
        if text:
            r = pymupdf.Rect(lines[0]["bbox"])
            for ln in lines[1:]:
                r |= pymupdf.Rect(ln["bbox"])
            out.append((r, text))
    return out


def _captions(blocks: list[tuple[pymupdf.Rect, str]]):
    for r, t in blocks:
        if CAPTION_RE.match(t):
            # caption label and text are sometimes separate blocks on the same baseline
            cap = pymupdf.Rect(r)
            for r2, _ in blocks:
                if abs(r2.y0 - r.y0) < 3:
                    cap |= r2
            yield cap


def _column(page: pymupdf.Page, cap: pymupdf.Rect) -> tuple[float, float]:
    W = page.rect.width
    cx = (cap.x0 + cap.x1) / 2
    if cap.width > 0.55 * W or 0.4 * W <= cx <= 0.6 * W:
        return 0.03 * W, 0.97 * W
    return (0.0, W / 2 + 2) if cx < 0.4 * W else (W / 2 - 2, W)


def _region_above(page: pymupdf.Page, cap: pymupdf.Rect, graphics: list[pymupdf.Rect],
                  blocks: list[tuple[pymupdf.Rect, str]]) -> pymupdf.Rect | None:
    x0, x1 = _column(page, cap)
    colw = x1 - x0
    # the figure lies between the caption and the nearest body-text paragraph above it
    top = page.rect.y0
    for r, t in blocks:
        if r.y1 <= cap.y0 - 1 and r.x1 > x0 and r.x0 < x1 and len(t) > 120 and r.width > 0.6 * colw:
            top = max(top, r.y1)
    area = pymupdf.Rect(x0, top, x1, cap.y0)
    inside = []
    for g in graphics:
        c = g & area
        if not c.is_empty and (c.width > 3 or c.height > 3):
            inside.append(c)
    if not inside:
        return None
    region = inside[0]
    for c in inside[1:]:
        region |= c
    region.y1 = cap.y0
    # sub-captions and labels below / beside the graphics
    for r, t in blocks:
        if r.y0 >= region.y0 - 12 and r.y1 <= cap.y0 + 1 and r.x1 > x0 and r.x0 < x1 and not (r & cap).get_area():
            region |= (r & area)
    region = pymupdf.Rect(region.x0 - 3, region.y0 - 3, region.x1 + 3, min(region.y1, cap.y0) - 1.5) & page.rect
    if region.height < 40 or region.width < 60:
        return None
    return region


def _region_below(page: pymupdf.Page, cap: pymupdf.Rect, graphics: list[pymupdf.Rect]) -> pymupdf.Rect | None:
    """Rare layout: caption placed above the figure."""
    pr = page.rect
    x0, x1 = _column(page, cap)
    cands = sorted([g for g in graphics if g.y0 >= cap.y1 - 4 and g.x1 > x0 and g.x0 < x1],
                   key=lambda g: g.y0)
    region, bottom = None, cap.y1
    for g in cands:
        if g.y0 > bottom + 40:
            break
        region = g if region is None else region | g
        bottom = max(bottom, g.y1)
    if region is None or region.height < 40 or region.width < 60:
        return None
    return pymupdf.Rect(max(x0, region.x0) - 2, region.y0 - 2, min(x1, region.x1) + 2, region.y1 + 2) & pr


def extract_teaser(pdf: bytes) -> tuple[bytes, str] | None:
    """Return (jpeg bytes, kind) where kind is 'figure', 'image' or 'page'."""
    try:
        doc = pymupdf.open(stream=pdf, filetype="pdf")
    except Exception:
        return None
    if len(doc) == 0:
        return None
    n = min(5, len(doc))
    for pno in range(n):
        page = doc[pno]
        blocks = _text_blocks(page)
        caps = list(_captions(blocks))
        if not caps:
            continue
        graphics = _graphics(page)
        for cap in caps:
            region = _region_above(page, cap, graphics, blocks) or _region_below(page, cap, graphics)
            if region is not None:
                return _render(page, region), "figure"
    # fallback: largest raster image in the first pages
    best = None
    for pno in range(n):
        page = doc[pno]
        for info in page.get_image_info():
            r = pymupdf.Rect(info["bbox"]) & page.rect
            if r.width > 80 and r.height > 60 and (best is None or r.get_area() > best[1].get_area()):
                best = (pno, r)
    if best:
        return _render(doc[best[0]], best[1]), "image"
    page = doc[0]
    return _render(page, pymupdf.Rect(0, 0, page.rect.width, page.rect.height * 0.5)), "page"
