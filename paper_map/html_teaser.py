"""Teaser from arXiv's HTML rendering of a paper: the image file(s) of the figure captioned "Figure 1".

arXiv serves LaTeXML-rendered HTML at https://arxiv.org/html/<id>. Figures are <figure class="ltx_figure">
elements with <img> children (nested <figure> for sub-panels) and a <figcaption> starting "Figure 1:".
This gives the authors' original image instead of a crop of the rendered PDF page. Vector figures that the
conversion could not turn into images have no <img>; the caller then falls back to the PDF.
"""
from __future__ import annotations

import io
import math
import re
from html.parser import HTMLParser
from typing import Callable
from urllib.parse import urljoin

from PIL import Image

TARGET_W = 480
CAPTION_RE = re.compile(r"^\s*(?:Figure|Fig\.?)\s*1\s*[:.|\-–—]", re.I)
MAX_IMAGES = 9
Image.MAX_IMAGE_PIXELS = 60_000_000


class _FigureParser(HTMLParser):
    """Collects top-level figures: their <img> sources and caption text."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.figures: list[dict] = []
        self.depth = 0            # nesting depth of <figure>
        self.cap_depth = 0        # >0 while inside a <figcaption> of the top-level figure
        self.cur: dict | None = None
        self.loose: list[str] = []  # images outside any figure since the last block of text

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "figure":
            self.depth += 1
            if self.depth == 1:
                self.cur = {"imgs": [], "caption": "", "cls": a.get("class") or "", "before": self.loose}
                self.loose = []
        elif self.cur is None:
            # Teasers under the title (CVPR \twocolumn trick) become an uncaptioned <img>
            # followed by a <figure> that only holds the "Figure 1" caption.
            if tag == "img" and a.get("src"):
                self.loose.append(a["src"])
            elif tag in ("p", "section", "h1", "h2", "h3", "h4", "table"):
                self.loose = []
            return
        elif tag == "img" and a.get("src"):
            self.cur["imgs"].append(a["src"])
        elif tag == "figcaption" and self.depth == 1:
            self.cap_depth = 1
        elif self.cap_depth:
            self.cap_depth += 1

    def handle_endtag(self, tag):
        if tag == "figure" and self.depth:
            self.depth -= 1
            if self.depth == 0 and self.cur is not None:
                self.figures.append(self.cur)
                self.cur = None
        elif self.cap_depth and self.cur is not None:
            if tag == "figcaption":
                self.cap_depth = 0
            else:
                self.cap_depth -= 1

    def handle_data(self, data):
        if self.cap_depth and self.cur is not None:
            self.cur["caption"] += data


def figure1_images(html: str, base_url: str) -> list[str] | None:
    """Absolute URLs of the raster images of the first figure, or None if it has none."""
    p = _FigureParser()
    try:
        p.feed(html)
    except Exception:
        return None
    figs = [f for f in p.figures if "ltx_table" not in f["cls"]
            and re.match(r"\s*(?:Figure|Fig\.?)\s*[\dA-Z]", f["caption"], re.I)]
    # "Figure 1", or else the first numbered figure (some templates number them per section: "Figure 0.1")
    first = [f for f in figs if CAPTION_RE.match(re.sub(r"\s+", " ", f["caption"]))] or figs[:1]
    for fig in first:
        srcs = fig["imgs"] or fig["before"]
        urls = [urljoin(base_url, s) for s in srcs
                if not s.startswith("data:") and not s.lower().endswith(".svg")]
        return urls[:MAX_IMAGES] or None
    return None


def _to_rgb(img: Image.Image) -> Image.Image:
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        img = img.convert("RGBA")
        bg = Image.new("RGB", img.size, "white")
        bg.paste(img, mask=img.split()[-1])
        return bg
    return img.convert("RGB")


def _compose(images: list[Image.Image]) -> Image.Image:
    """Lay sub-panels out in a grid of rows with a common height."""
    if len(images) == 1:
        return images[0]
    n = len(images)
    cols = n if n <= 3 else math.ceil(math.sqrt(n))
    h = 320
    rows = [images[i:i + cols] for i in range(0, n, cols)]
    scaled = [[im.resize((max(1, round(im.width * h / im.height)), h), Image.LANCZOS) for im in row] for row in rows]
    gap = 8
    width = max(sum(im.width for im in row) + gap * (len(row) - 1) for row in scaled)
    canvas = Image.new("RGB", (width, len(scaled) * h + gap * (len(scaled) - 1)), "white")
    y = 0
    for row in scaled:
        x = (width - (sum(im.width for im in row) + gap * (len(row) - 1))) // 2
        for im in row:
            canvas.paste(im, (x, y))
            x += im.width + gap
        y += h + gap
    return canvas


def teaser_from_html(html: str, base_url: str, fetch: Callable[[str], bytes | None]) -> bytes | None:
    """Return a JPEG of Figure 1 from arXiv HTML, using fetch(url) -> bytes to download images."""
    urls = figure1_images(html, base_url)
    if not urls:
        return None
    images = []
    for u in urls:
        data = fetch(u)
        if not data:
            continue
        try:
            im = Image.open(io.BytesIO(data))
            im.load()
        except Exception:
            continue
        if im.width < 24 or im.height < 24:   # icons / spacer images
            continue
        images.append(_to_rgb(im))
    if not images:
        return None
    img = _compose(images)
    if img.width > TARGET_W:
        img = img.resize((TARGET_W, max(1, round(img.height * TARGET_W / img.width))), Image.LANCZOS)
    if img.height > 3 * img.width:  # extremely tall figure: keep the top part
        img = img.crop((0, 0, img.width, 3 * img.width))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=82, optimize=True)
    return out.getvalue()
