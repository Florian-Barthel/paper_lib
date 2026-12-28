"""PDF pages for the dark mode: white text on black paper. Colours keep their hue (a blue link stays blue, a red
curve red) and only turn from dark to light or back; the images in the paper stay as they are."""
import functools
import math
import traceback

import pymupdf
from PIL import Image, ImageFilter
from pymupdf import mupdf

PAPER, TEXT = 12, 238        # what white paper and black text become (0-255)
SCAN = 0.8                   # images over more of the page than this are the page itself (a scan): dark as well


def _dark(r: float, g: float, b: float) -> tuple[float, float, float]:
    """The colour (0-1) for the dark page: as light as it was dark, of the same hue."""
    lum = lambda c: 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]
    turn = 1 - max(r, g, b) - min(r, g, b)
    c = (r + turn, g + turn, b + turn)
    want, have = 1 - lum((r, g, b)), lum(c)
    # full blue is as dark on black as full yellow is light on white: moved towards the wanted lightness
    if have < want:
        t = 0.62 * (want - have) / (1 - have)
        c = tuple(v + (1 - v) * t for v in c)
    elif have > want:
        t = (want / have) ** 0.6
        c = tuple(v * t for v in c)
    return tuple((PAPER + v * (TEXT - PAPER)) / 255 for v in c)


@functools.cache
def _table() -> ImageFilter.Color3DLUT:
    return ImageFilter.Color3DLUT.generate(33, _dark)


class _Images(mupdf.FzDevice2):
    """Collects where a page shows its images: the part of each one that is not cut off (a figure is often
    trimmed when it is placed, and would else reach over the text around it)."""

    def __init__(self):
        super().__init__()
        self.use_virtual_fill_image()
        self.rects: list[tuple[float, float, float, float]] = []

    def fill_image(self, ctx, image, ctm, alpha, color_params):
        r = mupdf.ll_fz_transform_rect(mupdf.fz_unit_rect, ctm)
        s = mupdf.ll_fz_device_current_scissor(self.m_internal)
        x0, y0, x1, y1 = max(r.x0, s.x0), max(r.y0, s.y0), min(r.x1, s.x1), min(r.y1, s.y1)
        if x1 > x0 and y1 > y0:
            self.rects.append((x0, y0, x1, y1))


def image_rects(page) -> list[tuple[float, float, float, float]]:
    """Where the page (PyMuPDF) shows images, in its points from the top left; none for a scanned page."""
    try:
        dev = _Images()
        mupdf.fz_run_page(page.this if isinstance(page.this, mupdf.FzPage) else mupdf.FzPage(page.this), dev,
                          mupdf.FzMatrix(), mupdf.FzCookie())
        mupdf.fz_close_device(dev)
        rects = dev.rects
    except Exception:
        traceback.print_exc()
        rects = [tuple(i["bbox"]) for i in page.get_image_info()]
    full = page.rect.width * page.rect.height
    if sum((x1 - x0) * (y1 - y0) for x0, y0, x1, y1 in rects) > SCAN * full:
        return []
    return rects


def darken(img: Image.Image, rects, k: float, x: float = 0, y: float = 0) -> Image.Image:
    """The picture of a page (k pixels a point; its top left corner at x, y in points) in dark."""
    out = img.filter(_table())
    for x0, y0, x1, y1 in rects:
        edges = (x0 - x) * k, (y0 - y) * k, (x1 - x) * k, (y1 - y) * k
        # the pixels it fills; those it only touches at its edges are half paper (a white line on black) and get
        # the colours next to them
        a, b, c, d = (max(0, math.ceil(edges[0] - .02)), max(0, math.ceil(edges[1] - .02)),
                      min(img.width, math.floor(edges[2] + .02)), min(img.height, math.floor(edges[3] + .02)))
        if c <= a or d <= b:
            continue
        part = img.crop((a, b, c, d))
        o = (max(0, math.floor(edges[0])), max(0, math.floor(edges[1])),
             min(img.width, math.ceil(edges[2])), min(img.height, math.ceil(edges[3])))
        for dx in {o[0] - a, 0, o[2] - c}:
            for dy in {o[1] - b, 0, o[3] - d}:
                if dx or dy:
                    out.paste(part, (a + dx, b + dy))
        out.paste(part, (a, b))
    return out
