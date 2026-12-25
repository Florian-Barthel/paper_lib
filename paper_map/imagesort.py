"""The Sorted view, by image: the teasers' look, their colours and what they show, for textsort.arrange.

Two features per teaser image:
- colour: the image as the tile shows it (its middle square) shrunk to 4 x 4, in CIELAB (perceptual colours)
- content: what the whole image shows, from CLIP's image encoder (ViT-B/32, OpenAI, MIT License; the ONNX
  conversion of Xenova/clip-vit-base-patch32, quantized, 89 MB), run with onnxruntime. The model is downloaded
  once into this computer's app data folder.
They are kept there too (image-features.npz), by a hash of the image, so each teaser is read only once; the first
time the whole library takes a while (about 30 ms an image), which is done in the background, with its progress
asked for by the page.
"""
from __future__ import annotations

import hashlib
import io
import threading
from pathlib import Path

import numpy as np
from PIL import Image

from . import library, resolver
from .textsort import fetch_model

MODEL = "Xenova/clip-vit-base-patch32"
REVISION = "6b7c523703ae26e39be4b03774966f8571c7f523"
FILES = {"onnx/vision_model_quantized.onnx": "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299"}
MEAN = np.array([0.48145466, 0.4578275, 0.40821073], np.float32)
STD = np.array([0.26862954, 0.26130258, 0.27577711], np.float32)

_lock = threading.Lock()
_feats: dict[str, tuple[str, np.ndarray, np.ndarray]] = {}   # key -> (hash of its teaser, colour, content)
_loaded = False
_job: dict = {"thread": None, "done": 0, "total": 0, "error": None}
_session = None
_hashes: dict[str, tuple[tuple[int, int], str]] = {}         # key -> ((mtime, size) of its teaser, its hash)
WHITE = np.tile(np.array([100, 0, 0], np.float32), 16)        # the colour feature of no image


def _store() -> Path:
    return resolver.data_dir() / "image-features.npz"


def _load() -> None:
    global _loaded
    if _loaded:
        return
    _loaded = True
    try:
        with np.load(_store(), allow_pickle=False) as z:
            for k, h, c, f in zip(z["keys"], z["hashes"], z["colour"], z["content"]):
                _feats[str(k)] = (str(h), c.astype(np.float32), f.astype(np.float32))
    except (OSError, KeyError, ValueError):
        pass


def _save() -> None:
    with _lock:
        items = list(_feats.items())
    if not items:
        return
    p = _store()
    tmp = p.with_name(p.stem + ".part.npz")
    np.savez(tmp, keys=np.array([k for k, _ in items]), hashes=np.array([v[0] for _, v in items]),
             colour=np.stack([v[1] for _, v in items]).astype(np.float32),
             content=np.stack([v[2] for _, v in items]).astype(np.float16))
    tmp.replace(p)


def _teaser(key: str) -> tuple[str, Path] | None:
    """The hash of a paper's teaser image (read again only when the file changed) and its path."""
    p = library.paper_dir(key) / "teaser.jpg"
    try:
        st = p.stat()
        stamp = (st.st_mtime_ns, st.st_size)
        if _hashes.get(key, (None,))[0] != stamp:
            _hashes[key] = (stamp, hashlib.sha1(p.read_bytes()).hexdigest())
        return _hashes[key][1], p
    except OSError:
        return None


def _lab(rgb: np.ndarray) -> np.ndarray:
    c = rgb / 255.0
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    M = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    xyz = c @ M.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def _colour(im: Image.Image) -> np.ndarray:
    w, h = im.size
    s = min(w, h)
    sq = im.crop(((w - s) // 2, (h - s) // 2, (w - s) // 2 + s, (h - s) // 2 + s))       # as the tile shows it
    return _lab(np.asarray(sq.resize((4, 4), Image.BOX), np.float64)).ravel().astype(np.float32)


def _pixels(im: Image.Image) -> np.ndarray:
    w, h = im.size
    s = max(w, h)
    sq = Image.new("RGB", (s, s), (255, 255, 255))                # the whole image, on white
    sq.paste(im, ((s - w) // 2, (s - h) // 2))
    a = np.asarray(sq.resize((224, 224), Image.BICUBIC), np.float32) / 255
    return ((a - MEAN) / STD).transpose(2, 0, 1)


def _get_session():
    global _session
    if _session is None:
        import onnxruntime as ort
        d = fetch_model(MODEL, REVISION, FILES)
        _session = ort.InferenceSession(str(d / "vision_model_quantized.onnx"), providers=["CPUExecutionProvider"])
    return _session


def _work(todo: list[tuple[str, str, Path]]) -> None:
    try:
        sess = _get_session()
        name = sess.get_inputs()[0].name
        for i in range(0, len(todo), 16):
            batch = []
            for key, h, path in todo[i:i + 16]:
                try:
                    im = Image.open(io.BytesIO(path.read_bytes()))
                    im.draft("RGB", (448, 448))
                    im = im.convert("RGB")
                    batch.append((key, h, _colour(im), _pixels(im)))
                except Exception:              # not an image after all: as without one
                    with _lock:
                        _feats[key] = (h, WHITE, np.zeros(512, np.float32))
            if batch:
                out = sess.run(None, {name: np.stack([b[3] for b in batch])})[0]
                out /= np.maximum(np.linalg.norm(out, axis=1, keepdims=True), 1e-9)
                with _lock:
                    for (key, h, col, _), f in zip(batch, out):
                        _feats[key] = (h, col, f.astype(np.float32))
            _job["done"] = min(len(todo), i + 16)
            if i % 160 == 144:
                _save()
        _save()
    except Exception as e:                    # (the model could not be had, say)
        _job["error"] = str(e)


def features(keys: list[str]) -> tuple[np.ndarray, np.ndarray] | dict:
    """The colour and content features of these papers' teasers (a paper without one: white, and no content),
    or, while they are still being read, {"done", "total"} (asked again, it goes on where it is)."""
    with _lock:
        _load()
    hashes = {}
    todo = []
    for k in keys:
        t = _teaser(k)
        if t is None:
            continue
        hashes[k] = t[0]
        if _feats.get(k, ("",))[0] != t[0]:
            todo.append((k, t[0], t[1]))
    t = _job["thread"]
    if t and t.is_alive():
        return {"done": _job["done"], "total": _job["total"]}
    if _job["error"]:
        err, _job["error"] = _job["error"], None
        raise RuntimeError(err)
    if todo:
        _job.update(done=0, total=len(todo), error=None)
        _job["thread"] = threading.Thread(target=_work, args=(todo,), daemon=True)
        _job["thread"].start()
        return {"done": 0, "total": len(todo)}
    col = np.stack([_feats[k][1] if k in hashes else WHITE for k in keys])
    con = np.stack([_feats[k][2] if k in hashes else np.zeros(512, np.float32) for k in keys])
    return col, con
