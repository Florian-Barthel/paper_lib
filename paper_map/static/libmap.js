// The Map's stage: pan (drag), zoom (wheel, pinch, the buttons), and what a drag on it does (move or resize
// a folder, carry a paper, or pan). What is drawn on it is in libfolders.js.

const MAP = {
  view: null,              // {x, y, k}: pan and zoom of the view shown
  views: {},               // view name -> its pan and zoom
  drawnK: 1,               // the zoom at which the picture shown was drawn
};

// The browser keeps the map as a finished picture (backface-visibility on .map-world, in style.css) and only
// moves it while panning: drawing hundreds of cards anew is slow, most of all zoomed far out. While zooming
// it scales that picture too (will-change); the map is drawn anew, sharp, when it rests, or when the zoom has
// gone far from the one the picture was drawn at.
function mapApplyView() {
  const w = $("#lib-body .map-world");
  if (!w) return;
  mapSharpen();
  const { x, y, k } = MAP.view;
  const place = (px, py) => { w.style.transform = `translate(${px}px, ${py}px) scale(${k})`; };
  // --k is for what keeps its size on screen (a folder's resize corner, the marks on covered folders).
  // Changing it restyles every element on the map, so it waits until the map rests too.
  const rest = () => {
    w.style.willChange = "";
    w.style.setProperty("--k", k);
    MAP.drawnK = k;
    place(Math.round(x), Math.round(y));          // whole pixels: the picture is shown exactly as drawn
  };
  clearTimeout(MAP.restTimer);
  const was = w.style.getPropertyValue("--k");
  if (!was) { rest(); return; }
  if (was === String(k) && !w.style.willChange) { place(Math.round(x), Math.round(y)); return; }     // a pan
  if (k < MAP.drawnK / 1.8 || k > MAP.drawnK * 2.5) { w.style.willChange = ""; MAP.drawnK = k; }
  else w.style.willChange = "transform";
  place(x, y);
  MAP.restTimer = setTimeout(rest, 180);
}

function mapFit() {
  const stage = $("#lib-body .map-stage");
  if (!stage) return;
  const bounds = LIB.view === "map" ? FMAP.bounds : null;
  if (!bounds) return;
  const { x0, y0, x1, y1 } = bounds, pad = 40;
  const W = stage.clientWidth, H = stage.clientHeight;
  const k = Math.min(1.2, W / (x1 - x0 + 2 * pad), H / (y1 - y0 + 2 * pad));
  MAP.least = Math.min(0.08, k);                  // (a large map can be zoomed out to all of it)
  MAP.view = MAP.views[LIB.view] = { k, x: W / 2 - k * (x0 + x1) / 2, y: H / 2 - k * (y0 + y1) / 2 };
  MAP.fitted = { ...MAP.view };
  mapApplyView();
}

function mapZoomAt(factor, cx, cy) {
  const v = MAP.view, k = Math.min(3, Math.max(MAP.least || 0.08, v.k * factor));
  v.x = cx - (cx - v.x) * k / v.k; v.y = cy - (cy - v.y) * k / v.k; v.k = k;
  mapApplyView();
}

function setupMap() {
  const box = $("#lib-body");
  let drag = null;
  fmapSetupFolders(box);
  box.addEventListener("pointerdown", (e) => {
    // a name being edited (a folder's, or a stack's in the side panel) is saved by a click anywhere else (the
    // map keeps the focus where it is, so it is let go of here)
    const editing = document.activeElement;
    if (editing?.matches?.("input, textarea, [contenteditable]") && !editing.contains(e.target)) editing.blur();
    const stage = e.target.closest?.(".map-stage");
    if (!stage || e.button !== 0 || e.target.closest(".map-zoom, .map-search, .fmap-acts, .fmap-act, .fmap-rename")) return;
    const card = e.target.closest(".map-card");
    MAP.dragging = true;
    // Map: a folder's top bar moves the folder, its bottom-right corner resizes it (a folder under others
    // is moved by the tag with its name); dragging anywhere else, its title too, pans the map
    let grip = LIB.view === "map" && box.classList.contains("fmap-edit") && e.target.closest(".fmap-rs, .fmap-under-tag, .fmap-bar");
    // a resize corner is taken wherever it is under the pointer, even when another folder lies on top of it;
    // where several are, the innermost one (a sub-folder's before its folder's), then the topmost
    if (LIB.view === "map" && box.classList.contains("fmap-edit")) {
      const depth = (el) => { let n = 0; for (let f = el.closest(".fmap-folder"); f; f = f.parentElement?.closest(".fmap-folder")) n++; return n; };
      const corners = document.elementsFromPoint(e.clientX, e.clientY).filter((el) => el.classList.contains("fmap-rs"));
      if (corners.length) grip = corners.reduce((best, el) => (depth(el) > depth(best) ? el : best));
    }
    const folder = grip && (grip.closest(".fmap-folder") || box.querySelector(`.fmap-folder[data-folder="${CSS.escape(grip.dataset.folder)}"]`));
    if (folder) {
      drag = { folder, mode: grip.dataset.rs || "move", x: e.clientX, y: e.clientY, moved: false };
      stage.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    // the cards stay where they are: dragging from a card pans the map, like dragging the background.
    // The paper shown in the side panel is carried instead (to drop it on a folder).
    const carry = card && card.dataset.key === LIB.previewKey && $("#panel").classList.contains("open");
    drag = { card, carry, x: e.clientX, y: e.clientY, moved: false, start: { x: MAP.view.x, y: MAP.view.y } };
    stage.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener("pointermove", (e) => {
    if (!drag) return;
    // the mouse moves with no button held: the release was missed (outside the window, say); the drag
    // ends where it is, nothing is dropped
    if (e.pointerType === "mouse" && !e.buttons) { cancelDrag(); return; }
    dragTo(e);
  });
  // the drag follows the pointer (also with where it is released: a fast drag is released before the
  // browser has told all of its moves)
  const dragTo = (e) => {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (!drag.moved) return;
    if (drag.carry) { fmapCarryMove(drag, e); return; }
    if (drag.folder) { fmapArrangeMove(drag, e); return; }
    MAP.view.x = drag.start.x + dx; MAP.view.y = drag.start.y + dy;
    mapApplyView();
  };
  // a library read that came during the drag (and waited for it) is drawn now
  const afterDrag = () => { if (LIB.renderLater) setTimeout(() => { if (!MAP.dragging && LIB.page === "library") renderLibrary(); }, 0); };
  const cancelDrag = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    MAP.dragging = false;
    afterDrag();
    if (d.carry && d.ghost) { d.target?.classList.remove("drop"); d.target = null; d.armed = false; fmapCarryEnd(d); }
    if (d.folder && d.moved) fmapArrangeEnd(d);        // the folder stays where it was taken (never back)
  };
  box.addEventListener("pointercancel", cancelDrag);
  box.addEventListener("pointerup", (e) => {
    if (!drag) return;
    dragTo(e);
    const d = drag;
    drag = null;
    MAP.dragging = false;
    afterDrag();
    if (d.carry && d.moved) { fmapCarryEnd(d); return; }
    if (d.folder && d.moved) { fmapArrangeEnd(d, false, true); return; }
    if (d.moved) return;                                  // a pan is not a click
    if (d.card?.dataset.stack) previewStack(d.card.dataset.stack, d.card.dataset.key);   // a stack: its panel
    else if (d.card) previewLibraryPaper(d.card.dataset.key);
    else closePanel();                                    // a click on the empty map
  });
  box.addEventListener("wheel", (e) => {
    const stage = e.target.closest?.(".map-stage");
    if (!stage || !MAP.view) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    // a pinch on a trackpad comes as a wheel with Ctrl held, in small steps: at 0.01 the map follows the
    // fingers (the browser sends them so that exp(-deltaY / 100) is the pinch's own scale)
    const rate = e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.0015;
    mapZoomAt(Math.exp(-e.deltaY * rate), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  // Safari sends a pinch as gesture events (with the scale since the pinch began) instead
  let pinch = 1;
  box.addEventListener("gesturestart", (e) => { if (e.target.closest?.(".map-stage") && MAP.view) { e.preventDefault(); pinch = 1; } });
  box.addEventListener("gesturechange", (e) => {
    const stage = e.target.closest?.(".map-stage");
    if (!stage || !MAP.view) return;
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    mapZoomAt(e.scale / pinch, e.clientX - r.left, e.clientY - r.top);
    pinch = e.scale;
  });
  box.addEventListener("click", (e) => {
    const z = e.target.closest?.(".map-zoom button");
    if (!z) return;
    const stage = box.querySelector(".map-stage");
    if (z.dataset.z === "pack") { fmapPackAnew(); return; }      // all folders arranged anew
    if (z.dataset.z === "fit") mapFit();
    else mapZoomAt(z.dataset.z === "in" ? 1.3 : 1 / 1.3, stage.clientWidth / 2, stage.clientHeight / 2);
  });
}

// map cards: their titles have one size (style.css), a long one ends in "…";
// only the captions of the Map's tiles are fitted to their cells
function fitMapTitles(roots = null) {
  fitTileTitles(roots);
}

// a card's year, as two digits ('24), in front of its title
function cardYear(p) {
  return p.year ? `<b class="card-year">'${esc(String(p.year).slice(-2))}</b>` : "";
}

// Map, Tiles: the captions (tag, year, title) are one line, all of a row in one size. One that is just too wide is
// made smaller to show whole (down to 62 %: a name like ShapeGPT); a longer one keeps its size and ends in "…". The texts are
// measured on a canvas, so the page need not be laid out for it.
const TILE_TEXT = { ctx: null, known: new Map() };
function tileTextW(text, bold) {                      // a text's width, in font sizes
  const id = (bold ? "b" : "") + text;
  let w = TILE_TEXT.known.get(id);
  if (w === undefined) {
    const c = TILE_TEXT.ctx ||= document.createElement("canvas").getContext("2d");
    c.font = `${bold ? 700 : 600} 12px ${getComputedStyle(document.body).fontFamily}`;       // (system fonts are wider when small)
    TILE_TEXT.known.set(id, w = c.measureText(text).width / 12);
  }
  return w;
}
function fitTileTitles(roots = null) {
  const caps = (roots || [$("#lib-body")]).flatMap((r) => [...r.querySelectorAll(".map-card.tile:not(.no-img) .lib-title")]);
  for (const c of caps) {
    const base = parseFloat(c.dataset.font ||= c.style.fontSize), room = parseFloat(c.parentElement.style.width) - 14;
    const venue = LIB.venues && c.querySelector(".venue"), year = !venue && APPEAR.v.year && c.querySelector(".card-year");
    let w = tileTextW(c.lastElementChild.textContent);
    if (venue) w += tileTextW(venue.textContent, true) * 0.8 + 0.95;       // (its padding, and the room after it)
    else if (year) w += tileTextW(year.textContent, true) + 0.35;
    const fit = room / w * 0.95;
    c.style.fontSize = (fit < base && fit >= Math.max(10, base * 0.62) ? fit : base).toFixed(1) + "px";
  }
}
