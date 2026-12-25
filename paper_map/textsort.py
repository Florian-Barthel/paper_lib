"""The Sorted view: every paper a square tile on one grid, papers whose title and abstract read alike next to
each other.

The text of a paper (title and abstract) becomes a vector with a small static embedding model (model2vec's
potion-base-8M: one vector per WordPiece token, the text's vector is their mean). It is downloaded once (30 MB)
into this computer's app data folder, not the library. The vectors are then put on a grid with Fast Linear
Assignment Sorting (FLAS), ported from the reference implementation of the Visual Computing Group, HTW Berlin
(https://github.com/Visual-Computing/LAS_FLAS, Apache License 2.0): K. U. Barthel, N. Hezel, K. Jung, K. Schall,
"Improved Evaluation and Generation of Grid Layouts using Distance Preservation Quality and Linear Assignment
Sorting", Computer Graphics Forum 42(1), 2023. Changed here: a grid that need not be square, with the cells left
over (holes) at the end of its last row, which the filter leaves out.
"""
from __future__ import annotations

import hashlib
import json
import struct
import threading
import unicodedata
from pathlib import Path

import httpx
import numpy as np
from scipy.ndimage import uniform_filter1d
from scipy.optimize import linear_sum_assignment

from . import library, resolver

MODEL = "minishlab/potion-base-8M"
REVISION = "bf8b056651a2c21b8d2565580b8569da283cab23"        # the model as it was tested here
FILES = {"tokenizer.json": "e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50",
         "model.safetensors": "f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2"}

_lock = threading.Lock()
_model: tuple[WordPiece, np.ndarray] | None = None
_vectors: dict[str, tuple[str, np.ndarray]] = {}             # paper key -> (hash of its text, its vector)
_arranged: dict[str, dict] = {}                              # the last grids made (the same papers: the same grid)


# ---------------------------------------------------------------------------- the text model

def model_dir(repo: str) -> Path:
    """Where a model is kept: this computer's app data folder (not the library)."""
    return resolver.data_dir() / "models" / repo.split("/")[1]


def model_ready() -> bool:
    return all((model_dir(MODEL) / f).exists() for f in FILES)


def fetch_model(repo: str, revision: str, files: dict[str, str]) -> Path:
    """Downloads the files of a model (from Hugging Face, at this revision) once, each checked against its
    SHA-256; returns its folder. A file is kept under its own name (onnx/model.onnx: model.onnx)."""
    d = model_dir(repo)
    d.mkdir(parents=True, exist_ok=True)
    for name, sha in files.items():
        p = d / Path(name).name
        if p.exists():
            continue
        url = f"https://huggingface.co/{repo}/resolve/{revision}/{name}"
        with httpx.Client(follow_redirects=True, timeout=httpx.Timeout(30, read=300)) as c:
            r = c.get(url)
            r.raise_for_status()
        if hashlib.sha256(r.content).hexdigest() != sha:
            raise RuntimeError(f"{repo}: {name} did not download correctly; try again.")
        tmp = p.with_suffix(p.suffix + ".part")
        tmp.write_bytes(r.content)
        tmp.replace(p)
    return d


def _load_safetensors(p: Path) -> np.ndarray:
    raw = p.read_bytes()
    n = struct.unpack("<Q", raw[:8])[0]
    head = json.loads(raw[8:8 + n])
    info = next(v for k, v in head.items() if k != "__metadata__")
    dtype = {"F32": np.float32, "F16": np.float16}[info["dtype"]]
    a, b = info["data_offsets"]
    return np.frombuffer(raw[8 + n + a:8 + n + b], dtype=dtype).reshape(info["shape"]).astype(np.float32)


class WordPiece:
    """BERT's uncased WordPiece tokenizer (its normalizer, pre-tokenizer and greedy longest match), read from
    tokenizer.json."""

    def __init__(self, path: Path):
        t = json.loads(path.read_text(encoding="utf-8"))
        m = t["model"]
        self.vocab: dict[str, int] = m["vocab"]
        self.unk = self.vocab.get(m.get("unk_token", "[UNK]"))
        self.prefix = m.get("continuing_subword_prefix", "##")
        self.max_chars = m.get("max_input_chars_per_word", 100)
        self._pieces: dict[str, list[int]] = {}

    @staticmethod
    def _punct(c: str) -> bool:
        o = ord(c)
        return 33 <= o <= 47 or 58 <= o <= 64 or 91 <= o <= 96 or 123 <= o <= 126 or unicodedata.category(c).startswith("P")

    def _words(self, text: str) -> list[str]:
        out = []
        for c in unicodedata.normalize("NFD", text.lower()):           # lower case, accents taken off
            cat = unicodedata.category(c)
            if cat == "Mn" or c == "\ufffd" or (cat.startswith("C") and c not in "\t\n\r"):
                continue
            o = ord(c)
            if c.isspace():
                out.append(" ")
            elif self._punct(c) or 0x4E00 <= o <= 0x9FFF or 0x3400 <= o <= 0x4DBF or 0xF900 <= o <= 0xFAFF:
                out.append(f" {c} ")                                   # punctuation and CJK: words of their own
            else:
                out.append(c)
        return "".join(out).split()

    def _piece(self, w: str) -> list[int]:
        if w in self._pieces:
            return self._pieces[w]
        ids: list[int] = []
        if len(w) > self.max_chars:
            ids = [self.unk]
        i = 0
        while i < len(w) and ids != [self.unk]:
            j = len(w)
            while j > i and ((self.prefix if i else "") + w[i:j]) not in self.vocab:
                j -= 1
            if j == i:
                ids = [self.unk]
                break
            ids.append(self.vocab[(self.prefix if i else "") + w[i:j]])
            i = j
        self._pieces[w] = ids
        return ids

    def ids(self, text: str) -> list[int]:
        return [t for w in self._words(text) for t in self._piece(w) if t != self.unk]


def _get_model() -> tuple[WordPiece, np.ndarray]:
    global _model
    with _lock:
        if _model is None:
            d = fetch_model(MODEL, REVISION, FILES)
            _model = (WordPiece(d / "tokenizer.json"), _load_safetensors(d / "model.safetensors"))
        return _model


def embed(texts: list[str]) -> np.ndarray:
    """One unit vector per text: the mean of its tokens' vectors (zeros for a text without any)."""
    tok, E = _get_model()
    out = np.zeros((len(texts), E.shape[1]), np.float32)
    for i, t in enumerate(texts):
        ids = tok.ids(t)
        if ids:
            v = E[ids].mean(0)
            out[i] = v / (np.linalg.norm(v) or 1)
    return out


def _paper_text(key: str) -> str:
    i = library.info(key)
    return f"{i.get('title') or ''}. {i.get('abstract') or ''}".strip()


def paper_vectors(keys: list[str]) -> np.ndarray:
    texts = {k: _paper_text(k) for k in keys}
    sig = {k: hashlib.sha1(t.encode()).hexdigest() for k, t in texts.items()}
    todo = [k for k in keys if _vectors.get(k, ("",))[0] != sig[k]]
    if todo:
        for k, v in zip(todo, embed([texts[k] for k in todo])):
            _vectors[k] = (sig[k], v)
    return np.stack([_vectors[k][1] for k in keys]) if keys else np.zeros((0, 1), np.float32)


# ---------------------------------------------------------------------------- FLAS

def flas(X: np.ndarray, H: int, W: int, nc: int = 49, radius_factor: float = 0.97, seed: int = 7) -> np.ndarray:
    """Sorts the N vectors X (N x D, N <= H * W) onto a grid of H rows and W columns: similar vectors next to
    each other. Returns, for each cell in reading order, the index of its vector, or -1 for a hole (the holes are
    the last cells of the grid)."""
    rng = np.random.default_rng(seed)
    N, D = X.shape
    M = H * W
    order = np.full(M, -1)
    order[:N] = rng.permutation(N)
    valid = np.arange(M) < N
    idx = np.arange(M).reshape(H, W)
    weight = valid.astype(np.float32).reshape(H, W, 1)
    radius_f = max(H, W) / 2 - 1

    def smooth(a, fy, fx):
        return uniform_filter1d(uniform_filter1d(a, fy, axis=0, mode="reflect"), fx, axis=1, mode="reflect")

    while True:
        radius = int(radius_f)
        fx, fy = max(1, min(W - 1, 2 * radius + 1)), max(1, min(H - 1, 2 * radius + 1))
        # the map: the vectors as they lie, smoothed (an average over the cells around; the holes left out)
        g = np.zeros((M, D), np.float32)
        g[valid] = X[order[valid]]
        grid = (smooth(g.reshape(H, W, D), fy, fx) / np.maximum(smooth(weight, fy, fx), 1e-6)).reshape(M, D)
        r = int(round(max(radius, (np.sqrt(nc) - 1) / 2)))
        for _ in range(2 * (N // nc) + 1):
            # a few cells around a random one: their vectors are given to them anew, each to the cell of the
            # map it is nearest to (an optimal assignment)
            y, x = divmod(int(rng.integers(N)), W)
            ys, ye = max(0, min(y - r, H - 2 * r - 1)), min(H, max(y + r + 1, 2 * r + 1))
            xs, xe = max(0, min(x - r, W - 2 * r - 1)), min(W, max(x + r + 1, 2 * r + 1))
            pos = idx[ys:ye, xs:xe].ravel()
            pos = pos[valid[pos]]
            if len(pos) > nc:
                pos = rng.choice(pos, nc, replace=False)
            if len(pos) < 2:
                continue
            v, gv = X[order[pos]], grid[pos]
            cost = (v * v).sum(1)[:, None] - 2 * v @ gv.T + (gv * gv).sum(1)[None, :]
            _, to = linear_sum_assignment(cost)
            new = np.empty_like(pos)
            new[to] = order[pos]
            order[pos] = new
        radius_f *= radius_factor
        if radius_f < 1:
            break
    return order


def grid_size(n: int, aspect: float) -> tuple[int, int]:
    """Columns and rows for n square tiles on a screen of this shape (width / height)."""
    if n <= 0:
        return 0, 0
    aspect = min(8.0, max(0.125, aspect or 1.6))
    c0 = round((n * aspect) ** 0.5)
    # around that: the one with the fewest empty cells and a shape nearest the screen's
    score = lambda c: (c * -(-n // c) - n) / n + abs(np.log(c / -(-n // c) / aspect))
    cols = min(range(max(1, c0 - 3), min(n, c0 + 3) + 1), key=score)
    return cols, -(-n // cols)


def arrange(items: list[list[str]], aspect: float, by: str = "text") -> dict:
    """items: the tiles, each a list of paper keys (a stack: several, the one shown first). by: "text" (title and
    abstract) or "image" (the teaser's colours and content, half each). Returns the grid: its columns, rows, and
    for each cell (in reading order) the index of its tile in items, or -1. By image, while the images are still
    being read the first time: {"working": {"done", "total"}} instead."""
    items = [[k for k in it if isinstance(k, str) and k] for it in items]
    items = [it for it in items if it]
    cols, rows = grid_size(len(items), aspect)
    if not items:
        return {"cols": 0, "rows": 0, "cells": []}
    if by == "image":
        from . import imagesort
        r = imagesort.features([it[0] for it in items])          # a stack: the image it shows
        if isinstance(r, dict):
            return {"working": r}
        colour, content = r

        def scaled(A):          # centred, and scaled to a mean length of 1: both count the same
            A = A - A.mean(0)
            return A / max(float(np.mean(np.linalg.norm(A, axis=1))), 1e-9)
        X = np.concatenate([scaled(content), scaled(colour)], 1).astype(np.float32)
    else:
        keys = sorted({k for it in items for k in it})
        vecs = dict(zip(keys, paper_vectors(keys)))
        X = np.stack([np.mean([vecs[k] for k in it], 0) for it in items]).astype(np.float32)
        X /= np.maximum(np.linalg.norm(X, axis=1, keepdims=True), 1e-9)
    sig = hashlib.sha1(json.dumps([by, items, cols, rows, X.round(4).tolist()]).encode()).hexdigest()
    if sig not in _arranged:
        order = flas(X, rows, cols)
        if len(_arranged) > 8:
            _arranged.clear()
        _arranged[sig] = {"cols": cols, "rows": rows, "cells": [int(i) for i in order]}
    return _arranged[sig]
