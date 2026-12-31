"""A teaser without the white of its paper, for the Map: what is drawn on the white stays, the white itself
becomes see-through. Two images are made, one for a light and one for a dark background: in the dark one, thin
dark strokes (text, axes, arrows) are turned light, photos and coloured shapes stay as they are.

Photos keep their whites: only white that reaches the image's border, or that is closed in by sharp lines (a
plot, a box, the hole of a letter), counts as paper. Pale greys running into it (a shadow, a light surface) fade
out with it. Only Pillow and the standard library: about a tenth of a second per teaser."""
from __future__ import annotations

import io
import re

from PIL import Image, ImageChops, ImageFilter, ImageMath

VERSION = 1            # another way of cutting: the images kept from before are made again
PALE = 226             # paper: every channel at least this (JPEG noise and faint tints included)
SMALL_W = 160          # the width of the small ones (libfolders.js: CUT.small)
SOFT = 186             # greys down to this fade out where they run into paper
_RUN = re.compile(rb"\xff+")


def _lut(f) -> list[int]:
    return [int(f(v)) for v in range(256)]


def _areas(mask: Image.Image, *counts):
    """The white areas of a mask: its runs [(start, end, area)], and per area [pixels, pixels at the image's
    border, *counts], where a count is a function of a run (start, end, start of its row, width)."""
    w, h = mask.size
    data = mask.tobytes()
    parent: list[int] = []
    stats: list[list[int]] = []
    runs: list[tuple[int, int, int]] = []
    above: list[tuple[int, int, int]] = []

    def root(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for y in range(h):
        o = y * w
        row = []
        j = 0
        for r in _RUN.finditer(data, o, o + w):
            s, e = r.span()
            a = len(parent)
            parent.append(a)
            stats.append([e - s, (e - s) if y in (0, h - 1) else (s == o) + (e == o + w)] + [c(s, e, o, w) for c in counts])
            while j < len(above) and above[j][1] + w <= s:
                j += 1
            k = j
            while k < len(above) and above[k][0] + w < e:          # touches a run of the row above: one area
                b = root(above[k][2])
                if b != a:
                    parent[a] = b
                    stats[b] = [x + y_ for x, y_ in zip(stats[b], stats[a])]
                    a = b
                k += 1
            row.append((s, e, a))
        runs += row
        above = row
    return [(s, e, root(a)) for s, e, a in runs], stats


def _paint(size: tuple[int, int], runs, want) -> Image.Image:
    out = bytearray(size[0] * size[1])
    for s, e, a in runs:
        if want(a):
            out[s:e] = b"\xff" * (e - s)
    return Image.frombytes("L", size, bytes(out))


def _paper(low: Image.Image) -> Image.Image:
    """Where the teaser is paper (a mask), from its lowest channel."""
    raw = low.tobytes()
    pure = low.point(_lut(lambda v: v >= 250)).tobytes()
    runs, stats = _areas(
        low.point(_lut(lambda v: 255 * (v >= PALE))),
        lambda s, e, o, w: pure.count(1, s, e),
        lambda s, e, o, w: (s >= o + 3) + (e <= o + w - 3),                       # ends of runs, and how many are sharp
        lambda s, e, o, w: (s >= o + 3 and min(raw[s - 3:s]) < 190) + (e <= o + w - 3 and min(raw[e:e + 3]) < 190))

    def kind(a: int) -> str:
        n, border, white, ends, sharp = stats[a]
        if border >= 8 and white > 0.3 * n:
            return "paper"
        if n < 60:
            return "small"
        return "paper" if white > 0.55 * n and sharp > 0.6 * ends else ""

    kinds = {a: kind(a) for a in {r[2] for r in runs}}
    paper = _paint(low.size, runs, lambda a: kinds[a] == "paper")
    small = _paint(low.size, runs, lambda a: kinds[a] == "small")                 # the holes of letters: beside paper
    return ImageChops.lighter(paper, ImageChops.darker(small, paper.filter(ImageFilter.MaxFilter(9))))


def cut(img: Image.Image) -> tuple[Image.Image, Image.Image] | None:
    """The teaser without its paper, (for a light background, for a dark one); None: it has (nearly) none."""
    img = img.convert("RGB")
    r, g, b = img.split()
    low = ImageChops.darker(ImageChops.darker(r, g), b)
    top = ImageChops.lighter(ImageChops.lighter(r, g), b)
    paper = _paper(low)
    if paper.histogram()[255] < 0.02 * img.width * img.height:
        return None
    calc = ImageMath.lambda_eval

    grey = ImageChops.subtract(top, low).point(_lut(lambda v: 255 * (v <= 18)))
    pale = ImageChops.lighter(paper, ImageChops.darker(grey, low.point(_lut(lambda v: 255 * (v >= SOFT)))))
    is_paper = paper.tobytes()
    runs, stats = _areas(pale, lambda s, e, o, w: is_paper.count(255, s, e))
    soft = _paint(img.size, runs, lambda a: stats[a][2] > 0.12 * stats[a][0])

    # how much of a pixel stays: all of it, but in the pale parts only their shade, and at the edge of something
    # dark the share it has in the pixel (measured by the darkest pixel around)
    dark_near = low.filter(ImageFilter.MinFilter(5))
    share = calc(lambda a: a["convert"](a["min"]((255 - a["low"]) * 255 / a["max"](255 - a["near"], 60), 255), "L"), low=low, near=dark_near)
    fade = low.point(_lut(lambda v: min(255, max(0, round(255 * max((255 - v) / 255, ((255 - v) / 85) ** 2) - 5)))))
    alpha = Image.composite(fade, Image.new("L", img.size, 255), soft)
    edge = ImageChops.darker(soft.filter(ImageFilter.MaxFilter(5)), dark_near.point(_lut(lambda v: 255 * (v < SOFT))))
    alpha = Image.composite(ImageChops.lighter(share, ImageChops.darker(fade, soft)), alpha, edge)
    alpha = Image.composite(ImageChops.darker(alpha, fade), alpha, paper)

    # the colours without the white mixed into them
    def bare(c):
        return calc(lambda a: a["convert"](a["max"](255 - (255 - a["c"]) * 255 / a["max"](a["alpha"], 1), 0), "L"), c=c, alpha=alpha)

    light = Image.merge("RGB", [bare(c) for c in (r, g, b)])

    # for a dark background: thin dark strokes get the lightness turned round (the hue stays)
    thick = ImageChops.invert(soft).filter(ImageFilter.MinFilter(9)).filter(ImageFilter.MaxFilter(13))
    r, g, b = light.split()
    hi, lo = ImageChops.lighter(ImageChops.lighter(r, g), b), ImageChops.darker(ImageChops.darker(r, g), b)
    ink = calc(lambda a: a["convert"]((a["hi"] + a["lo"] < 255) * 255, "L"), hi=hi, lo=lo)
    ink = ImageChops.subtract(ImageChops.subtract(ink, thick), paper)

    def turn(c):
        return calc(lambda a: a["convert"](a["max"](a["min"](a["c"] + 255 - a["hi"] - a["lo"], 235), 0), "L"), c=c, hi=hi, lo=lo)

    dark = Image.composite(Image.merge("RGB", [turn(c) for c in (r, g, b)]), light, ink)
    light.putalpha(alpha)
    dark.putalpha(alpha)
    return light, dark


def small(webp: bytes) -> bytes:
    """One of the images small, for the Map seen from far: a browser unpacks an image like these at its full size,
    however small it is drawn, and a thousand of them at once take it a second."""
    im = Image.open(io.BytesIO(webp)).convert("RGBA")
    if im.width > SMALL_W:
        im = im.resize((SMALL_W, max(1, round(im.height * SMALL_W / im.width))), Image.LANCZOS)
    f = io.BytesIO()
    im.save(f, "WEBP", quality=80, alpha_quality=85, method=2)
    return f.getvalue()


def cut_teaser(jpeg: bytes) -> tuple[bytes, bytes] | None:
    """The two images as WebP files, or None when the teaser has no paper to take away."""
    made = cut(Image.open(io.BytesIO(jpeg)))
    if not made:
        return None
    out = []
    for im in made:
        f = io.BytesIO()
        im.save(f, "WEBP", quality=74, alpha_quality=75, method=2)
        out.append(f.getvalue())
    return out[0], out[1]
