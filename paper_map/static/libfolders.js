// Library map: every folder is a box of cells on a grid. A cell is one card with the room around it. A
// folder's title takes its top row of cells, and its papers fill the cells below, row by row, newest
// first. A sub-folder is a box of cells inside its folder; the folder's own papers fill the cells left
// around it. Everything lines up with the grid, so every card sits in a cell.
//
// Folders stay where they are put. Drag one by its title to move it, by its right or bottom edge (or
// the corner) to resize it, always by whole cells. Folders may overlap; the one moved last is on top.
// The places are kept in the library (.paper-map/map-layout.json, so they sync), in cells, the same for
// both card sizes. Only a folder that runs out of cells changes by itself: it grows by a row at its
// bottom, and only what is then newly in its way moves down. New folders go to the highest free spot;
// ↻ arranges everything anew.

const FMAP = {
  bounds: null,
  // (G, tileLine, tileAspect, pad and inset follow Appearance: see appearApply)
  G: 22,              // the room around a card in its cell: the space between two cards (and, half of it, to a folder's border)
  tileLine: 2,        // Tiles: the line between cells
  tileFont: [12, 26], // Tiles: the caption's font size, smallest and largest (18 % of the cell's height between)
  tileAspect: 2,      // Tiles: the usual teaser shape (width / height; the median of the library), for the columns
  pad: 0.25,          // the room between a folder's border and its cells, sideways, in cells (Appearance: padding inside folders)
  padY: 0.25,         // the same room above and below, in rows: as many px as sideways
  qy: 0.25,           // a quarter of a cell's width, in rows: the vertical step and gap, as many px as the sideways ones
  inset: 2,           // a folder's border, in from the edge of its box (px; Appearance: space around folders)
  P: null,            // the size of a cell as drawn (px)
  nodes: null,        // the folders as drawn, by id
  tops: null,         // the top-level folders that have a place
  layout: null,       // the places as drawn: {id: {x, y, w, h, z}}, in cells
  next: null,         // places to draw next instead of the kept ones (while a folder is dragged, ↻)
  dragging: false,
  kept: null,         // the places as last saved here or read from the library
  stamp: 0,           // when those were saved (ms; by this page or another one, on another computer, say)
};

// the Map's cards: as wide as Appearance says, their image area shaped like the teasers (Appearance; 2 : 1,
// the median of the library, unless changed), so the images fill it; the title below (its lines and size)
function fmapCard() {
  const v = APPEAR.v, lines = v.titleLines;
  const title = lines ? lines * v.titleSize * 1.35 + 4 : 0;          // (4: the room above the title)
  return { w: v.cardW, h: Math.ceil(3 + 8 + (v.cardW - 11) / v.aspect + title) + 2 };   // (3: border, 8: padding)
}
const fmapPitch = (card) => ({ w: card.w + FMAP.G, h: card.h + FMAP.G });
// a folder's edge, in from the edge of its box: a little, so that two folders side by side show two borders
const fmapInset = () => FMAP.inset;
// A folder with sub-folders and papers of its own: those papers are in a box of their own (a pseudo
// sub-folder, "<folder>/•own", with no title row): always at the top of its folder, below the title, and always
// as wide as the folder: every row it starts is the papers' alone, the sub-folders go below it. It is not resized
// by hand: a wider or narrower folder lays its papers out in fewer or more rows. (Its id is also
// its key in the saved layout and a data attribute, so a plain character; a rename of the folder renames it.)
const fmapOwnId = (id) => id + "/\u2022own";
const fmapHead = (node) => (node.own ? 0 : 1);                  // the rows of a folder's title
// Every room is a quarter of a cell: between a folder's border and what is in it (and below its title), between
// a group and the next, between the folders (and the papers' box) inside a group. Only the papers keep the full
// spacing of a cell, and they do not live on a grid of the whole map: a folder's papers begin where it does (in a
// quarter of a cell), a sub-folder is wherever it is put (on a grid of quarter cells, like every folder), and its own
// papers begin there. A folder is w = columns + 1/2 cells wide and h = rows + 1 1/2 high (its title row, and the
// room above and below the cells). The papers' box (a folder's own papers, when it has sub-folders) is sized in
// whole cells. (FMAP.pad: Appearance can change that room.)
// A cell is wider than it is tall, so up and down these are not a quarter of a row but as many px as a quarter of a
// cell's width (FMAP.qy rows): the room between folders, the grid they move on and their padding look the same
// sideways and down.
const FMAP_GAP = 0.25;                                   // Organize: between groups, and between the boxes in a group (sideways)
const fmapGapY = (gap = FMAP_GAP) => gap * FMAP.qy / 0.25;   // the same room up and down, in rows
const fmapUpY = (v) => Math.ceil(v / FMAP.qy - 1e-9) * FMAP.qy;  // a height on the vertical grid
const FMAP_V = "\u2022layout 3";                         // saved with the places: they are in this scheme
const FMAP_V2 = "\u2022layout 2";                        // (the one before: folders on half lines)
const fmapOff = (node) => (node.own ? { x: 0, y: 0 } : { x: FMAP.pad, y: fmapHead(node) + FMAP.padY });   // where its cells begin, in from its top left
const fmapGrid = (node) => ({ off: 0, step: node.own ? 1 : 0.25, sy: node.own ? 1 : FMAP.qy });   // where its top left can be (sy: up and down)
const fmapGridY = (g) => ({ off: g.off, step: g.sy ?? g.step });
const fmapSnap = (v, g) => g.off + Math.ceil((v - g.off) / g.step - 1e-9) * g.step;               // the next place on the grid
const fmapNear = (v, g) => g.off + Math.round((v - g.off) / g.step) * g.step;
const fmapCols = (node, r) => Math.max(1, Math.floor(r.w - (node.own ? 0 : 2 * FMAP.pad) + 1e-9));     // the columns of cells it has
// the rows of a folder's own papers (its papers' box) at the folder's (outer) width w: they use the whole width
const fmapOwnRows = (node, w) => Math.max(1, Math.ceil(node.cards.length / fmapCols(node, { w })));
const fmapHit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

// a folder's own cards: the cells inside it (x from 0 to w - 1, y from 0 down, below its title) that
// its sub-folders leave free, row by row; n of them
function fmapFreeCells(w, subs, n) {
  const out = [];
  w = Math.max(1, w);
  for (let y = 0; out.length < n && y < 100000; y++)
    for (let x = 0; x < w && out.length < n; x++)
      if (!subs.some((r) => fmapHit(r, { x, y, w: 1, h: 1 }))) out.push({ x, y });
  return out;
}

// the rows of cells a folder needs at (outer) width w: for its sub-folders and its own cards
function fmapRows(node, L, w = L[node.id].w) {
  const cols = fmapCols(node, { w });
  if (node.own) return Math.max(1, Math.ceil(node.cards.length / cols));
  // its papers' box laid out anew at width w: what is below it moves by as many rows as that box changes
  const ob = node.ownBox && L[node.ownBox.id], oh = ob ? fmapOwnRows(node, w) : 0, d = ob ? oh - ob.h : 0;
  const subs = node.all.filter((s) => L[s.id] && !s.own);
  const cells = fmapFreeCells(cols, [], node.ownBox ? 0 : node.cards.length);
  return Math.max(1, oh, ...subs.map((s) => L[s.id].y + (ob && L[s.id].y >= ob.h - 1e-6 ? d : 0) + L[s.id].h), ...cells.map((c) => c.y + 1));
}
// the height a folder has at width w (with its title and the room above and below its cells)
const fmapHeight = (node, L, w = L[node.id].w) => (node.own ? 0 : fmapHead(node) + 2 * FMAP.padY) + fmapRows(node, L, w);
// (not counting its papers' box, which takes the folder's width)
const fmapMinW = (node, L) => (node.own ? 1 : 2 * FMAP.pad + Math.max(1, ...node.all.filter((s) => L[s.id] && !s.own).map((s) => L[s.id].x + L[s.id].w)));

// a box that grew (from height h0): what is newly in its way moves down below it, and so on for what
// that pushes. What overlapped it already (put there by hand) stays where it is.
function fmapPushDown(rects, grown, h0) {
  const queue = [[grown, { ...grown, h: h0 }]];
  for (let guard = 0; queue.length && guard < 10000; guard++) {
    const [r, old] = queue.shift();
    for (const q of rects) {
      if (q === r || q === grown || !fmapHit(q, r) || fmapHit(q, old)) continue;
      const before = { ...q };
      q.y = r.y + r.h;
      queue.push([q, before]);
    }
  }
}

// makes a folder hold what is in it: its sub-folders (each made to fit first) within its width, and
// enough rows for them and its own cards. A sub-folder that grew pushes down what is newly in its way.
function fmapFit(node, L) {
  const r = L[node.id];
  const rects = node.all.map((s) => L[s.id]);
  for (const s of node.all) {
    if (s.own) continue;                              // (its papers' box: below)
    const q = L[s.id], h0 = q.h;
    fmapFit(s, L);
    if (q.h > h0) fmapPushDown(rects, q, h0);
  }
  for (const s of node.all) {                         // (inside the folder's cells, on the grid)
    const q = L[s.id];
    q.x = Math.max(0, q.x); q.y = Math.max(0, q.y);
  }
  const up = (v) => Math.ceil(v / 0.25 - 1e-9) * 0.25;
  r.w = up(Math.max(r.w, fmapMinW(node, L)));         // the folder grows to the right with a sub-folder
  fmapFitOwnBox(node, L);
  const need = fmapHeight(node, L, r.w);              // (and down, to the next step of the vertical grid, only when it must)
  if (r.h < need - 1e-9) r.h = fmapUpY(need);
}

// a folder's own papers: at the top, as wide as the folder, as many rows as that takes. What was below
// them moves with their bottom; a sub-folder still in their way is moved down below them
function fmapFitOwnBox(node, L) {
  const ob = node.ownBox && L[node.ownBox.id];
  if (!ob) return;
  const r = L[node.id], h0 = ob.h, others = node.all.filter((s) => !s.own && L[s.id]).map((s) => L[s.id]);
  Object.assign(ob, { x: 0, y: 0, w: r.w - 2 * FMAP.pad, h: fmapOwnRows(node, r.w) });
  if (ob.h !== h0) for (const q of others) if (q.y >= h0 - 1e-6) q.y = Math.max(ob.h + fmapGapY(), q.y + ob.h - h0);
  for (const q of others) if (fmapHit(q, ob)) { q.y = ob.h + fmapGapY(); fmapPushDown(others, q, 0); }
}
const fmapFitOwnBoxes = (n, L) => { n.all.forEach((s) => fmapFitOwnBoxes(s, L)); fmapFitOwnBox(n, L); };

// the shapes (in cells) a box of n cards can take: 1 to 12 columns (a folder: with its title row and the room
// around its cells)
function fmapShapes(n, title) {
  const out = [];
  for (let c = 1; c <= Math.max(1, Math.min(n, 12)); c++) {
    const rows = Math.max(1, Math.ceil(n / c));
    out.push(title ? { w: c + 2 * FMAP.pad, h: rows + 1 + 2 * FMAP.padY } : { w: c, h: rows });
  }
  return out;
}

// boxes packed afresh, as tightly as possible (packBest, in px, so that "about square" is as drawn):
// items {id, opts: [{w, h}], pin} in cells. Returns their places, grown to fill the holes, and the size.
function fmapPackGrid(items, P, aspect) {
  const px = items.map((it) => ({ sec: it, first: it.pin, opts: it.opts.map((o) => ({ w: o.w * P.w, h: o.h * P.h })) }));
  const area = px.reduce((t, it) => t + Math.min(...it.opts.map((o) => o.w * o.h)), 0);
  const narrowest = Math.max(...px.map((it) => Math.min(...it.opts.map((o) => o.w))));
  let best = null;
  for (const f of [0.75, 0.9, 1, 1.12, 1.3]) {
    const W = Math.max(narrowest, Math.round(Math.sqrt(area * aspect) * f / P.w) * P.w);
    const r = packBest(px.map((it) => ({ ...it, opts: it.opts.filter((o) => o.w <= W + 0.5) })), W, 0);
    const placed = r.placed.map((q) => ({ id: q.sec.id, x: Math.round(q.x / P.w), y: Math.round(q.y / P.h), w: Math.round(q.w / P.w), h: Math.round(q.h / P.h) }));
    const w = Math.max(...placed.map((q) => q.x + q.w)), h = Math.max(...placed.map((q) => q.y + q.h));
    const score = w * h * P.w * P.h * (1 + 0.35 * Math.abs(Math.log(w * P.w / (h * P.h) / aspect)));
    if (!best || score < best.score) best = { placed, score, w, h };
  }
  return best;
}

// a folder arranged inside from scratch (its sub-folders' places go to L); returns the shapes it can take
function fmapFreshInside(node, L, P) {
  if (!node.all.length) return fmapShapes(node.cards.length, true);
  const whole = (opts) => opts.map((o) => ({ w: Math.ceil(o.w - 1e-9), h: Math.ceil(o.h - 1e-9) }));     // (packed in whole cells)
  const items = node.all.filter((s) => !s.own).map((s) => ({ id: s.id, opts: whole(fmapFreshInside(s, L, P)) }));
  const best = fmapPackGrid(items, P, 1.4);
  // packed on whole cells (Organize then brings the boxes to a quarter of a cell from each other); the
  // folder's own papers above them, as wide as the folder (at least about square)
  let W = best.w, top = 0;
  if (node.ownBox) {
    const n = node.cards.length;
    W = Math.max(W, Math.min(n, 12, Math.max(2, Math.round(Math.sqrt(n * 1.5)))));
    const oh = Math.ceil(n / W);
    L[node.ownBox.id] = { x: 0, y: 0, w: W, h: oh, z: 0 };
    top = oh + fmapGapY();
  }
  for (const q of best.placed) L[q.id] = { x: q.x, y: q.y + top, w: q.w, h: q.h, z: 0 };
  return [{ w: W + 2 * FMAP.pad, h: best.h + top + 1 + 2 * FMAP.padY }];
}
// of a new folder's shapes, the one closest to square as drawn (two columns at least, for its title)
const fmapSquarest = (opts, P) => opts.reduce((b, o) => {
  const dev = (q) => Math.abs(Math.log(q.w * P.w / (q.h * P.h))) + (q.w < 2 ? 1 : 0);
  return dev(o) < dev(b) ? o : b;
});

// Organize leaves a quarter of a cell between the groups (the top level), sideways and down, and at the corners; the
// boxes inside a group touch (their borders are on the half lines, so they are never closer than that); anywhere else
// they can be put as you like. items: [{ id, r, grid }] (r: the box in cells, changed here; grid: where its top left can be).
// A box in the way is moved right or down, whichever is nearer, past what it meets, and so on for what that meets in
// turn; of two, the one higher up (then more to the left) stays.
function fmapSeparate(items, last = null, gap = FMAP_GAP) {
  const order = [...items].sort((a, b) => (a.id === last) - (b.id === last) || a.r.y - b.r.y || a.r.x - b.r.x);
  const gy = fmapGapY(gap), ratio = FMAP.P ? FMAP.P.h / FMAP.P.w : 1;   // (rows to cells' widths)
  const near = (a, b) => a.x < b.x + b.w + gap - 1e-9 && b.x < a.x + a.w + gap - 1e-9 && a.y < b.y + b.h + gy - 1e-9 && b.y < a.y + a.h + gy - 1e-9;
  for (let guard = 0, moved = true; moved && guard < 500; guard++) {
    moved = false;
    order.forEach((B, i) => {
      const g = B.grid || { off: 0, step: 0.25, sy: FMAP.qy };
      for (const A of order.slice(0, i)) {
        if (!near(A.r, B.r)) continue;
        const right = A.r.x + A.r.w + gap - B.r.x, down = A.r.y + A.r.h + gy - B.r.y;
        if (right > 0 && right < down * ratio) B.r.x = fmapSnap(B.r.x + right, g); else B.r.y = fmapSnap(B.r.y + Math.max(gy, down), fmapGridY(g));
        moved = true;
      }
    });
  }
}

// the highest free spot for a w x h box among the others, within the columns they take
function fmapFreeSpot(rects, w, h) {
  if (!rects.length) return { x: 0, y: 0 };
  const x0 = Math.min(...rects.map((q) => q.x)), x1 = Math.max(...rects.map((q) => q.x + q.w));
  const y0 = Math.min(...rects.map((q) => q.y)), y1 = Math.max(...rects.map((q) => q.y + q.h));
  for (let y = y0; y < y1; y++)
    for (let x = x0; x + w <= x1; x++)
      if (!rects.some((q) => fmapHit(q, { x, y, w, h }))) return { x, y };
  return { x: x0, y: y1 };
}

// where a folder's own papers go when they have no box yet (a layout from before, or papers added to a folder
// that had none): at the top, as wide as the folder. A sub-folder in the way is moved down by fmapFit.
function fmapOwnSpot(host, own, L) {
  const w = L[host.id].w;
  return { x: 0, y: 0, w: w - 2 * FMAP.pad, h: fmapOwnRows(host, w), z: 0 };
}

// the places of all folders (in cells): the kept ones, new folders added, each made to hold its papers
function fmapLayout(tops, P) {
  // the library's places, unless the ones here are newer: a read of the library that began before a
  // folder was moved here must not put it back
  const stamp = LIB.data.layout_stamp || 0;
  if (!FMAP.kept || stamp > FMAP.stamp) { FMAP.kept = LIB.data.layout || {}; FMAP.stamp = stamp; }
  const src = FMAP.next || FMAP.kept;
  const L = JSON.parse(JSON.stringify(src));
  const scheme = L[FMAP_V] ? 3 : L[FMAP_V2] ? 2 : 1;     // places from before are converted
  delete L[FMAP_V]; delete L[FMAP_V2];
  for (const q of Object.values(L)) if (!(q.w >= 1 && q.h >= 1)) Object.assign(q, { w: Math.max(1, q.w | 0), h: Math.max(1, q.h | 0) });
  const fresh = !tops.some((n) => L[n.id]);
  if (fresh) {                                      // nothing kept: all packed afresh, then brought together
    for (const id of Object.keys(L)) delete L[id];
    const items = tops.map((n) => ({ id: n.id, opts: fmapFreshInside(n, L, P).map((o) => ({ w: Math.ceil(o.w - 1e-9), h: Math.ceil(o.h - 1e-9) })) }));
    for (const q of fmapPackGrid(items, P, 1.6).placed) L[q.id] = { x: q.x, y: q.y, w: q.w, h: q.h, z: 0 };
  } else if (scheme < 3) {                          // from folders on half lines (2) or on whole cells (1)
    // (a folder: a half cell less (2) or more (1) in each direction: the room around its cells; a sub-folder in
    // scheme 2 is half a cell out from where its cells began)
    const d = scheme === 2 ? -0.5 : 0.5;
    const walk = (n) => n.all.forEach((s) => { const q = L[s.id]; if (q && !s.own) { q.w += d; q.h += d; if (scheme === 2) { q.x -= 0.5; q.y -= 0.5; } } walk(s); });
    tops.forEach((n) => { const q = L[n.id]; if (q) { q.w += d; q.h += d; } walk(n); });
  }
  // every folder on its grid (quarter cells; the papers' box in whole ones)
  const onGrid = (n) => {
    const q = L[n.id];
    if (q && !n.own) {
      // (sideways only: up and down they stay as they are, as the vertical grid changes with Appearance;
      // Organize brings them onto it)
      const g = fmapGrid(n), step = g.step;
      q.x = fmapNear(q.x, g);
      if (n.up) { q.x = Math.max(0, q.x); q.y = Math.max(0, q.y); }
      q.w = Math.ceil(q.w / step - 1e-9) * step;
    }
    n.all.forEach(onGrid);
  };
  tops.forEach(onGrid);
  const topZ = () => Math.max(0, ...tops.map((n) => L[n.id]?.z || 0)) + 1;
  // new folders: arranged inside, then a top-level one at the highest free spot, a sub-folder below
  // what is in its folder
  const place = (n, parent) => {
    if (n.own) {
      if (!L[n.id]) L[n.id] = fmapOwnSpot(parent, n, L);
      return;
    }
    if (!L[n.id]) {
      const o = fmapSquarest(fmapFreshInside(n, L, P), P);
      if (parent) {
        const pr = L[parent.id];
        const bottoms = parent.all.filter((s) => L[s.id]).map((s) => L[s.id].y + L[s.id].h);
        L[n.id] = { x: 0, y: bottoms.length ? fmapUpY(Math.max(...bottoms) + fmapGapY()) : 0, w: o.w, h: o.h, z: 0 };
      } else {
        // a folder just made here: in the middle of what is in view; else the highest free spot
        const at = FMAP.spawn?.[n.id] || fmapFreeSpot(tops.filter((t) => L[t.id]).map((t) => L[t.id]), o.w, o.h);
        L[n.id] = { ...at, w: o.w, h: o.h, z: topZ() };
      }
    }
    n.all.forEach((s) => place(s, n));
  };
  tops.forEach((n) => place(n, null));
  FMAP.spawn = null;
  // each made to hold what is in it; one that grew pushes down what is newly in its way
  const rects = tops.map((n) => L[n.id]);
  for (const n of tops) {
    const r = L[n.id], h0 = r.h;
    fmapFit(n, L);
    if (r.h > h0) fmapPushDown(rects, r, h0);
  }
  // only the folders there are (Unsorted's place is kept while it is empty and not shown)
  if (fresh) {                                      // (packed on whole cells: closer together)
    fmapCompactAll(tops, L);
    tops.forEach((n) => fmapFitOwnBoxes(n, L));     // (the papers' boxes as wide as their trimmed folders)
  }
  if (!fresh && scheme < 3) {                       // converted: the boxes that grew are apart again, inside out
    const relax = (n) => {
      n.all.forEach(relax);
      fmapSeparate(n.all.filter((s) => L[s.id]).map((s) => ({ id: s.id, r: L[s.id], grid: fmapGrid(s) })), null, 0);
      fmapFit(n, L);
    };
    tops.forEach(relax);
    fmapSeparate(tops.filter((n) => !LIB.hidden.has(n.id)).map((n) => ({ id: n.id, r: L[n.id] })));
  }
  const keep = { [FMAP_V]: { x: 2, y: 0, w: 1, h: 1, z: 0 } };
  const walk = (n) => { keep[n.id] = L[n.id]; n.all.forEach(walk); };
  tops.forEach(walk);
  if (!keep[""] && src[""]) keep[""] = src[""];
  return keep;
}

// ---- Organize (top bar button, once per click): the folders are only trimmed and the gaps between them closed;
// the map is not arranged anew. Each folder first loses the rows it does not use (its height), then the columns (its
// width); its shape stays as it is. Then a folder moves up or left by the room that freed beside it, and
// every gap between it and the folder above it (then the one beside it) is closed, so it touches its
// neighbour. A folder with no neighbour above (or beside) it stays where it is.

// items: [{ r: the box now (moved here), o: the box as it was before it was trimmed, g: the grid its top left is on,
// f: the edge of the folder the box is in (counts as a neighbour: the box may go up to it), or null (none) }].
// gap: the room left between neighbours.
function fmapClose(items, gap = 0) {
  const snap = (B, v) => fmapSnap(v, B.g), snapY = (B, v) => fmapSnap(v, fmapGridY(B.g)), gy = fmapGapY(gap);
  const byY = [...items].sort((a, b) => a.o.y - b.o.y || a.o.x - b.o.x);
  byY.forEach((B, i) => {                                   // up, by what the boxes above gave up
    let y = null;
    for (const A of byY.slice(0, i)) {
      if (A.o.x < B.o.x + B.o.w && B.o.x < A.o.x + A.o.w) y = Math.max(y ?? -Infinity, A.r.y + A.r.h + (B.o.y - (A.o.y + A.o.h)));
    }
    if (y !== null) B.r.y = Math.max(B.f ?? 0, Math.min(B.o.y, snapY(B, y)));
  });
  const byX = [...items].sort((a, b) => a.o.x - b.o.x || a.o.y - b.o.y);
  byX.forEach((B, i) => {                                   // left, by what the boxes to the left gave up
    let x = null;
    for (const A of byX.slice(0, i)) {
      if (A.r.y < B.r.y + B.r.h && B.r.y < A.r.y + A.r.h) x = Math.max(x ?? -Infinity, A.r.x + A.r.w + (B.o.x - (A.o.x + A.o.w)));
    }
    if (x !== null) B.r.x = Math.max(B.f ?? 0, Math.min(B.o.x, snap(B, x)));
  });
  // gaps between neighbours (or the folder's edge) are closed, up first, then left
  for (let pass = 0; pass < 2; pass++) {
    for (const B of items.sort((a, b) => a.r.y - b.r.y || a.r.x - b.r.x)) {
      const above = items.filter((A) => A !== B && A.r.y + A.r.h <= B.r.y && A.r.x < B.r.x + B.r.w && B.r.x < A.r.x + A.r.w);
      const top = above.length ? snapY(B, Math.max(...above.map((A) => A.r.y + A.r.h)) + gy) : B.f;
      if (top !== null && B.r.y > top) B.r.y = top;
    }
    for (const B of items.sort((a, b) => a.r.x - b.r.x || a.r.y - b.r.y)) {
      const beside = items.filter((A) => A !== B && A.r.x + A.r.w <= B.r.x && A.r.y < B.r.y + B.r.h && B.r.y < A.r.y + A.r.h);
      const left = beside.length ? snap(B, Math.max(...beside.map((A) => A.r.x + A.r.w)) + gap) : B.f;
      if (left !== null && B.r.x > left) B.r.x = left;
    }
  }
}

function fmapTrimNode(node, L, old) {
  if (node.own) return;                                          // (its papers' box: as wide as the folder)
  const r = L[node.id];
  const subs = node.all.filter((s) => L[s.id]);
  for (const s of subs) fmapTrimNode(s, L, old);
  // (a folder's own papers are a box among the others: nothing is moved through them)
  fmapClose(subs.map((s) => ({ r: L[s.id], o: old[s.id], g: fmapGrid(s), f: 0 })), FMAP_GAP);
  fmapSeparate(subs.map((s) => ({ id: s.id, r: L[s.id], grid: fmapGrid(s) })), null, FMAP_GAP);
  const minW = fmapMinW(node, L), step = 0.25;
  r.w = Math.max(r.w, minW);                                     // (a box moved right to leave room)
  r.h = fmapUpY(fmapHeight(node, L, r.w));                       // height first (on the vertical grid)
  while (r.w - step >= minW && fmapHeight(node, L, r.w - step) <= r.h) r.w -= step;     // then width, if the height stays
}

function fmapCompactAll(tops, L) {
  const old = JSON.parse(JSON.stringify(L));
  for (const n of tops) fmapTrimNode(n, L, old);
  const shown = tops.filter((n) => !LIB.hidden.has(n.id)), g = { off: 0, step: 0.25, sy: FMAP.qy };
  fmapClose(shown.map((n) => ({ r: L[n.id], o: old[n.id], g, f: null })), FMAP_GAP);       // (a quarter of a cell stays between groups)
  fmapSeparate(shown.map((n) => ({ id: n.id, r: L[n.id], grid: g })));
}

// the places Organize would give the folders, or null when they are those they have
function fmapCompacted() {
  if (FMAP.organized && fmapSame(FMAP.organized, FMAP.layout)) return null;      // (just organized)
  let L = FMAP.layout;
  for (let i = 0; i < 6; i++) {                       // (a gap closed can open the way for the next one)
    const next = JSON.parse(JSON.stringify(L));
    fmapCompactAll(FMAP.tops, next);
    FMAP.tops.forEach((n) => fmapFitOwnBoxes(n, next));
    if (fmapSame(next, L)) break;
    L = next;
  }
  return fmapSame(L, FMAP.layout) ? null : L;
}

// the Organize button: trims what is on the map now, once (⌘Z puts the folders back)
function fmapCompactNow() {
  if (LIB.view !== "map" || !FMAP.layout || !FMAP.tops) return;
  const L = fmapCompacted();
  if (!L) { toast("Nothing to organize.", 1800); return; }
  fmapRemember("organizing the folders", FMAP.layout);
  FMAP.next = L;
  renderFolderMap();
  FMAP.organized = JSON.parse(JSON.stringify(FMAP.layout));
  toast("Organized. ⌘Z puts the folders back.", 2500);
}

// the places are saved in the library when they change
function fmapSame(a, b) {
  const ka = Object.keys(a), kb = Object.keys(b || {});
  return ka.length === kb.length && ka.every((k) => b[k] && ["x", "y", "w", "h", "z"].every((f) => (a[k][f] || 0) === (b[k][f] || 0)));
}
async function fmapSaveLayout(L) {
  FMAP.kept = L;
  FMAP.stamp = Math.max(Date.now(), FMAP.stamp + 1);
  try {
    const r = await fetch("/api/library-layout", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folders: L, stamp: FMAP.stamp }) });
    if (!r.ok) toast("Could not save the places of the folders.", 3000);
  } catch { toast("Could not save the places of the folders.", 3000); }
}

const SUB_VEIL = { light: 0.42, dark: 0.24 };         // the veil of a sub-folder over the folder it is in (style.css: .fmap-folder.sub)

// a teaser on the Map: without the white of its paper, for the mode shown (Appearance; server.py makes them).
// v: another number when they are made in another way (teaser_cut.py), so none is taken from the browser's cache
// From far, the Map shows them small (160 px wide): all of them unpacked at full size would make it halt. big: the
// papers shown large enough to need the full one (mapSharpen)
const CUT = { v: 1, small: 160, timer: 0, waiting: new Set(), fresh: new Set(), big: new Set(), sharpTimer: 0 };
const mapTeaserUrl = (p) => (APPEAR.v.clear ? themedSrc(`${teaserUrl(p)}&cut=1&c=${CUT.v}${CUT.fresh.has(p.key) ? "&r=1" : ""}${CUT.big.has(p.key) ? "" : "&small=1"}`) : teaserUrl(p));
// once the Map rests: the full images for the papers in the window that are drawn large, the small ones for the rest
function mapSharpen() {
  clearTimeout(CUT.sharpTimer);
  CUT.sharpTimer = setTimeout(() => {
    const stage = $("#lib-body .map-stage.fmap"), k = MAP.view?.k;
    if (!stage || !k || !APPEAR.v.clear) return;
    const win = stage.getBoundingClientRect(), need = CUT.small * 1.1 / (k * (devicePixelRatio || 1));
    stage.querySelectorAll('.map-card img[src*="cut=1"]').forEach((img) => {
      const card = img.closest(".map-card"), src = img.getAttribute("src"), key = src.split("/")[3], isSmall = src.includes("&small=1");
      // (as wide as the whole image is drawn: a wide one that fills its area, cropped, is much wider than its card)
      const w = img.clientWidth, across = img.naturalWidth ? img.clientHeight * img.naturalWidth / img.naturalHeight : w;
      const big = (APPEAR.v.fit === "cover" ? Math.max(w, across) : Math.min(w, across)) > need;
      if (big && isSmall) {
        const r = card.getBoundingClientRect();
        if (r.right < win.left || r.left > win.right || r.bottom < win.top || r.top > win.bottom) return;      // when it comes into the window
      }
      if (big === !isSmall) return;
      if (big) CUT.big.add(key); else CUT.big.delete(key);
      const to = big ? src.replace("&small=1", "") : src.replace("cut=1", "cut=1&small=1"), im = new Image();
      im.src = to;                                     // (ready before it is put in: no flicker)
      im.decode().then(() => { if (img.getAttribute("src") === src) img.src = to; }, () => {});
    });
  }, 220);
}
// the first time, they are made while the Map shows the teasers as they are: each is loaded again once it is there
function cutWatch() {
  if (!APPEAR.v.clear || CUT.timer) return;
  const look = async () => {
    CUT.timer = 0;
    let todo;
    try { todo = (await (await fetch("/api/teaser-cuts")).json()).todo; } catch { return; }
    if (!todo) return;
    const left = new Set(todo);
    todo.forEach((k) => CUT.waiting.add(k));
    if (!CUT.waiting.size) return;
    document.querySelectorAll('#lib-body .fmap img[src*="cut=1"]').forEach((img) => {
      const src = img.getAttribute("src"), key = src.split("/")[3];
      if (left.has(key) || src.includes("&r=1") || (left.size && !CUT.waiting.has(key))) return;
      CUT.fresh.add(key);
      img.src = src.replace("cut=1", "cut=1&r=1");
    });
    if (left.size) CUT.timer = setTimeout(look, 2000);
    else CUT.waiting.clear();
  };
  CUT.timer = setTimeout(look, 1500);
}

// a card of the Map: a paper, or a stack (p.stackId: the newest paper's teaser, the stack's name, the number of papers)
const fmapStackAttrs = (p) => (p.stackId ? ` stack" data-stack="${esc(p.stackId)}" data-keys="${p.stackPapers.map((x) => esc(x.key)).join(" ")}` : "");
const fmapTitle = (p) => (p.stackId ? stackName(p.stackId, p.stackPapers) : p.title);
const fmapBadge = (p) => (p.stackId ? `<span class="lib-stack-n">${STACK_SVG}${p.stackPapers.length}</span>` : "");
const NOPDF_BADGE = (p) => (p.nopdf && !p.stackId ? `<span class="lib-nopdf" title="No PDF yet">No PDF</span>` : "");
const fmapTip = (p) => esc(p.stackId ? `${fmapTitle(p)}: a stack of ${p.stackPapers.length} papers\n${p.stackPapers.map((x) => x.title).join("\n")}` : p.title);
function fmapCardHtml(p, x, y, card) {
  const named = p.stackId && LIB.data?.stacks?.[p.stackId];
  return `<div class="map-card${p.nopdf ? " nopdf" : ""}${fmapStackAttrs(p)}" data-key="${esc(p.key)}" style="transform:translate(${x}px,${y}px);width:${card.w}px;height:${card.h}px" title="${fmapTip(p)}">
      <div class="map-teaser">${p.teaser ? `<img src="${mapTeaserUrl(p)}" alt="" loading="lazy" draggable="false">` : ""}${fmapBadge(p)}${NOPDF_BADGE(p)}</div>
      <div class="lib-title">${named ? "" : venueTag(p) + cardYear(p)}<span class="lib-t">${esc(shortTitle(fmapTitle(p)))}</span></div>
    </div>`;
}

// Tiles (Appearance): a folder's papers as one grid of cells that fills its space, each cell all teaser
// image, the cells parted by thin lines; the title shows when the pointer is on a cell. The folders keep
// the same places and sizes as with cards.
// a cell: the image above, the caption below (the year as two digits, then the title, centred)
function fmapTileCellHtml(p, x, y, w, h, font, capH, more = "") {
  const named = p.stackId && LIB.data?.stacks?.[p.stackId];
  return `<div class="map-card tile${p.teaser ? "" : " no-img"}${p.nopdf ? " nopdf" : ""}${fmapStackAttrs(p)}" data-key="${esc(p.key)}" style="transform:translate(${x}px,${y}px);width:${w}px;height:${h}px${more}" title="${fmapTip(p)}">
      <div class="tile-img">${p.teaser ? `<img src="${mapTeaserUrl(p)}" alt="" loading="lazy" draggable="false">` : ""}${fmapBadge(p)}${NOPDF_BADGE(p)}</div>
      <div class="lib-title" style="font-size:${font.toFixed(1)}px;height:${capH.toFixed(1)}px">${named ? "" : venueTag(p) + cardYear(p)}<span class="lib-t">${esc(shortTitle(fmapTitle(p)))}</span></div>
    </div>`;
}

// the caption of cells of this size, one line: its font size and height. In cells much wider than high it is smaller
function fmapTileCaption(cw, ch) {
  const less = Math.max(0.55, Math.min(1, 1.3 * ch / cw));
  const font = Math.max(FMAP.tileFont[0], Math.min(FMAP.tileFont[1], ch * 0.18) * less) * APPEAR.v.titleSize / 14;
  return { font, capH: APPEAR.v.titleLines ? Math.round(font * 1.35 + 5) : 0 };
}

// papers in a box of W x H: the number of columns that gives the largest images (of the usual teaser
// shape, shown whole), the last row's cells widened to fill it; round: the two bottom corners' radius, for a grid
// that reaches its folder's rounded corners. Above it is a line like those between the cells; lined: below it, too
function fmapTilesHtml(papers, X, Y, W, H, round = 0, lined = false) {
  const n = papers.length, b = FMAP.tileLine, A = FMAP.tileAspect;
  if (!n) return "";
  // (from a whole pixel on, in rows of whole pixels: else the browser rounds the outer lines to another strength than the others)
  H += Y - Math.round(Y) - (lined ? 2 : 1) * b;
  Y = Math.round(Y);
  let best = null;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const cw = (W - (c - 1) * b) / c, ch = (H - (rows - 1) * b) / rows;
    if (cw <= 0 || ch <= 0) continue;
    const s = Math.min(cw, (ch - fmapTileCaption(cw, ch).capH) * A);     // the image's width in a cell
    if (!best || s > best.s + 0.01) best = { c, rows, s, ch };
  }
  if (!best) return "";
  const { c, rows } = best, ch = Math.floor(best.ch), above = (rows - 1) * (ch + b);
  const end = lined ? ch : H - above;                                   // (the last row reaches the folder's bottom)
  let html = `<div class="fmap-tiles${lined ? " lined" : ""}${X ? " in" : ""}" style="left:${X}px;top:${Y}px;width:${W}px;height:${above + end + (lined ? 2 : 1) * b}px${round ? `;border-radius:0 0 ${round}px ${round}px` : ""}"></div>`;
  Y += b;
  papers.forEach((p, i) => {
    const r = Math.floor(i / c), inRow = r === rows - 1 ? n - r * c : c, k = i - r * c;
    const cw = (W - (inRow - 1) * b) / inRow, { font, capH } = fmapTileCaption(cw, ch);
    const last = round && r === rows - 1, corners = last && (!k || k === inRow - 1) ? `;border-radius:0 0 ${k === inRow - 1 ? round : 0}px ${k ? 0 : round}px` : "";
    html += fmapTileCellHtml(p, X + k * (cw + b), Y + r * (ch + b), cw, r === rows - 1 ? end : ch, font, capH, corners);
  });
  return html;
}

// the sub-folders shown in a folder use its width evenly, as drawn (their kept places stay as they are): those
// side by side in a row (none above another) share the room left in the row out equally, at both ends and
// between them (never closer than they were); a set that is not one row (one above another) is centred as a
// whole. Returns how far each is drawn to the right of its place, in cells.
function fmapSubShifts(node) {
  if (treeOn()) return {};                           // (they fill it)
  const L = FMAP.layout, out = {}, avail = L[node.id].w - 2 * FMAP.pad;
  const subs = node.subs.filter((s) => L[s.id]).sort((a, b) => L[a.id].y - L[b.id].y);
  // rows: sub-folders whose heights overlap, one after another
  const bands = [];
  for (const s of subs) {
    const q = L[s.id], b = bands[bands.length - 1];
    if (b && q.y < b.end - 1e-6) { b.items.push(q); b.ids.push(s.id); b.end = Math.max(b.end, q.y + q.h); }
    else bands.push({ items: [q], ids: [s.id], end: q.y + q.h });
  }
  for (const { items, ids } of bands) {
    const order = items.map((q, i) => i).sort((a, b) => items[a].x - items[b].x);
    const row = order.every((i, k) => !k || items[order[k - 1]].x + items[order[k - 1]].w <= items[i].x + 1e-6);
    const x0 = Math.min(...items.map((q) => q.x)), x1 = Math.max(...items.map((q) => q.x + q.w));
    if (x1 > avail + 1e-6) continue;                 // (wider than the folder: as it is)
    if (row) {
      const n = items.length, widths = items.reduce((t, q) => t + q.w, 0);
      const now = order.slice(1).map((i, k) => items[i].x - items[order[k]].x - items[order[k]].w);   // the gaps between them now
      const free = avail - widths;
      let edge = free / (n + 1), gaps = now.map(() => edge);
      if (now.some((g, k) => gaps[k] < g - 1e-6)) {  // (equal gaps would bring two closer: those keep their gap)
        gaps = now.map((g) => Math.max(g, 0));
        edge = Math.max(0, (free - gaps.reduce((t, g) => t + g, 0)) / 2);
      }
      let x = edge;
      order.forEach((i, k) => { if (k) x += gaps[k - 1]; out[ids[i]] = x - items[i].x; x += items[i].w; });
    } else {
      const dx = (avail - (x1 - x0)) / 2 - x0;
      ids.forEach((id) => { out[id] = dx; });
    }
  }
  return out;
}

// a folder at cell (ax, ay) (its top-left), drawn inside an element whose top-left is at (ox, oy) px
function fmapFolderHtml(node, ax, ay, ox, oy, tint, card) {
  const L = FMAP.layout, P = FMAP.P, r = L[node.id], m = fmapInset(node), g2 = FMAP.G / 2;
  // (the papers' box has no border that needs space around it: its rows keep their full height; sideways it is in line
  // with the sub-folders below it)
  const mv = node.own ? 0 : m;
  // (Tiles: the papers' box is as wide as its folder, from border to border, between a line above and one below it)
  const full = node.own && APPEAR.v.tiles, host = full ? L[node.host.id] : r;
  const left = full ? ox : ax * P.w + m, top = ay * P.h + mv, W = host.w * P.w - 2 * m, H = r.h * P.h - 2 * mv;
  // the cards, in the cells they fill: all of the folder's cells, or (with sub-folders) its box of its own.
  // The cells begin in from the folder's top left (the room around them, the title row).
  const off = fmapOff(node), cx0 = ax + off.x, cy0 = ay + off.y, cols = fmapCols(node, r);
  const cells = node.own ? node.cards.map((_, i) => ({ x: i % cols, y: Math.floor(i / cols) })) : fmapFreeCells(cols, [], node.cards.length);
  // the cards are centred in the folder's width: the room a wider folder has to the right of its columns is
  // shared out on both sides (a last row that is not full stays in the columns above it)
  const used = Math.min(cols, Math.max(1, node.cards.length));
  const dx = Math.max(0, ((node.own ? r.w : r.w - 2 * FMAP.pad) - used) * P.w / 2);
  const at = (c) => [(cx0 + c.x) * P.w + g2 - left + dx, (cy0 + c.y) * P.h + g2 - top];
  let cards = "";
  if (node.ownBox) cards = "";                                     // (drawn in its box)
  else if (node.cards.length && APPEAR.v.tiles) {    // Tiles: one grid filling the folder below its title (a papers' box too), Appearance's margin around it
    const tm = APPEAR.v.tileMargin, y0 = (node.own ? 0 : fmapHead(node) * P.h - m) + tm;
    const tw = Math.max(20, W - 2 * tm), th = Math.max(20, H - y0 - tm);
    cards = full ? fmapTilesHtml(node.cards, tm, y0, tw, th, 0, true)
      : fmapTilesHtml(node.cards, tm, y0, tw, th, Math.max(0, (node.depth ? 12 : 16) - tm));      // (12, 16: .fmap-folder's corners)
  }
  else if (treeOn()) cards = treeCardsHtml(node.cards, off.x * P.w - m, off.y * P.h - mv, (r.w - 2 * off.x) * P.w, (r.h - off.y - (node.own ? 0 : FMAP.padY)) * P.h);
  else cards = node.cards.map((p, i) => fmapCardHtml(p, ...at(cells[i]), card)).join("");
  if (node.own)                                                     // a folder's own papers, in a box of their own
    return `<div class="fmap-folder fmap-ownf" data-folder="${esc(node.id)}" style="left:${left - ox}px;top:${top - oy}px;width:${W}px;height:${H}px;z-index:${r.z || 0}">
      ${cards}
    </div>`;
  const shift = fmapSubShifts(node);
  const subs = [...node.subs].sort((a, b) => (L[a.id].z || 0) - (L[b.id].z || 0))
    .map((s) => { const q = L[s.id]; return fmapFolderHtml(s, cx0 + q.x + (shift[s.id] || 0), cy0 + q.y, left, top, "", card); }).join("");
  // the title row: the name in its middle; in Edit mode a bar at its top (dragged to move the folder; its buttons on the right)
  const row = P.h - m, bar = Math.round(row * (node.depth ? 0.24 : 0.22));
  const pad = Math.max(10, g2 - m + 6);
  // (with sub-folders, or as Cards, what is in the folder begins lower, in from its edge: the name is in the middle of all the room above)
  const inset = node.all.length && !node.ownBox ? fmapInset(node.subs[0] || node) : APPEAR.v.tiles ? APPEAR.v.tileMargin : g2;
  const room = node.all.length || (node.cards.length && !APPEAR.v.tiles) ? Math.max(row, cy0 * P.h - top + inset) : row;
  // the name as large as that room allows (0.82: a "g" just stays clear of the line below); made smaller only when it is too
  // long for the folder (fmapFitNames), and below the bar in Edit mode (--bar, --below in style.css)
  const fs = Math.min(room, row + FMAP.padY * P.h) * 0.82 * APPEAR.v.folderName / 100;
  const acts = node.id ? `<span class="fmap-acts"><button class="fmap-act" data-act="sub" title="New folder inside this one">＋</button><button class="fmap-act" data-act="del" title="Delete this folder (its papers and sub-folders move up one level)">×</button></span>` : "";
  const empty = !node.papers.length && !node.all.length ? `<div class="fmap-empty" style="top:${P.h - m}px">${node.id ? removeButton(Math.min((H - row) * 0.3, W * 0.14), node.name) : "No papers"}</div>` : "";
  // (--veiled: how much of its main folder's colour the veils over it, one per level, have covered: SUB_VEIL)
  const cover = (a) => (100 * (1 - (1 - a) ** node.depth)).toFixed(1) + "%";
  const veiled = node.depth ? `--veiled:${cover(SUB_VEIL.light)};--veiled-dark:${cover(SUB_VEIL.dark)};` : "";
  return `<div class="fmap-folder${node.depth ? " sub" : ""}" data-folder="${esc(node.id)}" style="${tint}${veiled}left:${left - ox}px;top:${top - oy}px;width:${W}px;height:${H}px;z-index:${r.z || 0}">
      <div class="fmap-bar" title="${treeOn() ? `Drag onto another folder to put “${esc(node.label)}” in there` : `Drag to move “${esc(node.label)}”`}" style="height:${bar}px;font-size:${(bar * 0.5).toFixed(1)}px"><span class="fmap-grip"></span>${acts}</div>
      <div class="fmap-head" title="${esc(node.label)} · ${node.total} paper${node.total === 1 ? "" : "s"}${node.id ? " · double-click to rename it" : ""}" style="left:${pad}px;right:${pad}px;top:0;height:${room.toFixed(1)}px;--bar:${bar}px;--below:${(1 - bar / room).toFixed(3)}"><span class="fmap-name" style="font-size:${fs.toFixed(1)}px">${esc(node.name)}</span></div>
      ${empty}${cards}${subs}
      <div class="fmap-rs" data-rs="rb" title="Drag to resize"></div>
    </div>`;
}

// a folder's name too long for its (narrow) folder is made smaller until it fits, down to a sixth;
// still too long then, it ends in "…". Layout sizes, so the zoom does not matter.
function fmapFitNames(roots = null) {
  const names = (roots || [$("#lib-body")]).flatMap((r) => [...r.querySelectorAll(".fmap-name")]);
  const beside = (n) => [...n.parentElement.children].filter((c) => c !== n && c.offsetWidth).reduce((t, c) => t + c.offsetWidth + 12, 0);
  const need = names.map((n) => [n.scrollWidth, n.parentElement.clientWidth - beside(n)]);
  names.forEach((n, i) => {
    const [want, room] = need[i];
    if (want <= room) return;
    const base = parseFloat(getComputedStyle(n).fontSize);
    n.style.fontSize = Math.max(base / 6, base * room / want * 0.97).toFixed(1) + "px";
  });
}

function renderFolderMap() {
  const box = $("#lib-body");
  const { papers, folders } = LIB.data;
  const card = fmapCard();
  const P = fmapPitch(card);
  // the padding inside folders (a share of a card's width) and the grid's step and gap: as many px up and down as
  // sideways. (A wider space around a folder takes nothing from its padding.)
  const padPx = APPEAR.v.folderPad * P.w + Math.max(0, FMAP.inset - 2);
  Object.assign(FMAP, { P, pad: padPx / P.w, padY: padPx / P.h, qy: 0.25 * P.w / P.h });
  const known = new Set(folders.map((f) => f.id));
  const folderOf = (p) => (known.has(p.folder) ? p.folder : "");
  const byDate = (a, b) => (b.year || 0) - (a.year || 0) || (b.arxiv || "").localeCompare(a.arxiv || "") || (b.added || 0) - (a.added || 0);
  // the folder tree; Unsorted (papers in no folder) is a folder of its own
  const nodes = new Map();
  for (const f of folders) nodes.set(f.id, { id: f.id, name: f.name, label: f.id.split("/").join(" / "), parent: f.parent || "", papers: [], subs: [], all: [] });
  nodes.set("", { id: "", name: "Unsorted", label: "Unsorted", parent: null, papers: [], subs: [], all: [] });
  for (const p of papers) nodes.get(folderOf(p)).papers.push(p);
  for (const n of nodes.values()) {
    n.papers.sort(byDate);
    // the cards: a stack's papers are one card (the newest on top)
    n.cards = stackItems(n.papers).map((it) => (it.stack ? { ...it.papers[0], stackId: it.stack, stackPapers: it.papers } : it.paper));
  }
  // every folder has its place, hidden ones too (Visible groups), so the others stay where they are;
  // only the shown ones are drawn
  const tops = [];
  for (const n of nodes.values()) {
    const up = n.parent && nodes.get(n.parent);
    if (up) { n.up = up; up.all.push(n); if (!LIB.hidden.has(n.id)) up.subs.push(n); } else tops.push(n);
  }
  const depth = (n, d) => { n.depth = d; n.all.sort((a, b) => a.name.localeCompare(b.name)); n.all.forEach((s) => depth(s, d + 1)); n.total = n.papers.length + n.all.reduce((t, s) => t + s.total, 0); };
  tops.forEach((n) => depth(n, 0));
  // a folder with sub-folders and papers: its papers are a box of their own among the sub-folders
  for (const n of [...nodes.values()]) {
    if (!n.all.length || !n.cards.length) continue;
    const id = fmapOwnId(n.id);
    const o = { id, own: true, host: n, up: n, name: "", label: n.label, papers: n.papers, cards: n.cards, subs: [], all: [], depth: n.depth + 1, total: n.papers.length };
    n.ownBox = o;
    n.all.push(o);
    n.subs.push(o);
    nodes.set(id, o);
  }
  // Unsorted only when it holds papers (by size: it keeps its place, too, until the folders are organized)
  const placed = tops.filter((n) => n.id || n.total || (treeOn() && TREE.plan[""]?.[0]));
  const shown = placed.filter((n) => !LIB.hidden.has(n.id));
  if (!shown.length) {
    $("#map-organize").hidden = true;
    box.innerHTML = `<p class="lib-empty">All folders are hidden. Choose some with <b>Visible groups</b> in the menu (top right).</p>`;
    return;
  }

  // the folders by size (libtree.js): their places follow from the papers, and what moves glides there
  const auto = treeOn(), glide = !TREE.still && (auto || TREE.from === "size") ? treeSnapshot() : null;
  TREE.from = auto ? "size" : "hand";
  box.classList.toggle("fmap-auto", auto);
  const L = auto ? treeLayout(shown, P) : fmapLayout(placed, P);
  FMAP.next = null;
  Object.assign(FMAP, { P, nodes, tops: placed, layout: L });
  if (!auto && !FMAP.dragging && !fmapSame(L, FMAP.kept)) fmapSaveLayout(L);
  const rs = shown.map((n) => L[n.id]);
  FMAP.bounds = { x0: Math.min(...rs.map((q) => q.x)) * P.w, y0: Math.min(...rs.map((q) => q.y)) * P.h, x1: Math.max(...rs.map((q) => q.x + q.w)) * P.w, y1: Math.max(...rs.map((q) => q.y + q.h)) * P.h };

  const colors = groupColors(folders.map((f) => f.id));
  const tint = (id) => groupVars(colors[id]);
  const parts = [...shown].sort((a, b) => (L[a.id].z || 0) - (L[b.id].z || 0))
    .map((n) => [n.id, fmapFolderHtml(n, L[n.id].x, L[n.id].y, 0, 0, tint(n.id), card)]);
  const under = fmapUnderHtml(shown, tint), html = parts.map((x) => x[1]).join("") + under;
  const world = box.querySelector(".map-stage.fmap .map-world");
  let fresh = null;                                   // the folders drawn anew, when not all of them are
  if (!auto && (FMAP.dragging || FMAP.inPlace) && world) {    // a folder being resized, or let go of: only the folders that changed
    fresh = fmapRedrawChanged(world, parts, under);
  } else {
    MAP.view = MAP.views.map || null;
    const hidden = placed.length - shown.length;
    box.innerHTML = `<div class="map-stage fmap">
      <div class="map-world">${html}</div>
      ${mapSearchHtml()}
      <div class="map-help">${shown.reduce((t, n) => t + n.total, 0)} papers in ${shown.length} folders${hidden ? ` (${hidden} hidden)` : ""} · drag to pan, wheel to zoom${LIB.edit ? (auto ? ` · drag a folder by its top bar onto another one to put it in there · ${MOD}Z undoes` : ` · drag a folder by its top bar to move it, onto another folder to put it in there, by its bottom-right corner to resize it · ${MOD}Z undoes`) : ` · Edit (or hold ${IS_MAC ? "⌘" : "Ctrl"}): ${auto ? "add, move or delete folders" : "move, resize or delete folders"}`} · drag the selected paper onto a folder (or a paper in it) to move it there, or hold it still over another paper to stack them</div>
      <div class="map-zoom"><button data-z="in" title="Zoom in">+</button><button data-z="fit" title="Show all">⤢</button><button data-z="out" title="Zoom out">−</button><button data-z="pack" title="Arrange all folders anew, packed as tightly as possible">↻</button></div>
    </div>`;
  }
  if (glide) treeKeepCards(box.querySelector(".map-world"), glide.cards);
  FMAP.drawn = new Map([...parts, ["", under]]);
  fitMapTitles(fresh);
  fmapFitNames(fresh);
  mapApplySearch();
  markPreviewed();
  if (!MAP.view || FMAP.refit || (auto && treeFitted())) mapFit();
  else mapApplyView();
  FMAP.refit = false;
  if (glide) treeGlide(glide);
  if (!FMAP.dragging) treeOffer();
  cutWatch();
}

// While a folder is resized, the map is drawn at every step (and once more when it is let go of): only the top folders whose drawing changed
// (the one resized, the folders it is in, the ones that moved) are put in anew, the others stay as they are.
// Drawing all of them again, hundreds of cards each time, made a resize lag, most of all in the Mac app
// (Safari's engine). Returns the folders put in anew, or null when all were.
function fmapRedrawChanged(world, parts, under) {
  const was = FMAP.drawn, kids = [...world.children].filter((el) => el.classList.contains("fmap-folder"));
  if (!was || kids.length !== parts.length || kids.some((el, i) => el.dataset.folder !== parts[i][0])) {
    world.innerHTML = parts.map((x) => x[1]).join("") + under;
    return null;
  }
  const fresh = [], tpl = document.createElement("template");
  const head = (h) => h.slice(0, h.indexOf(">") + 1);
  parts.forEach(([id, h], i) => {
    const w = was.get(id);
    if (w === h) return;
    if (w && w.slice(head(w).length) === h.slice(head(h).length)) {     // only moved (pushed down): its place changes
      tpl.innerHTML = head(h) + "</div>";
      kids[i].setAttribute("style", tpl.content.firstElementChild.getAttribute("style") || "");
      return;
    }
    tpl.innerHTML = h;
    fmapMorph(kids[i], tpl.content.firstElementChild);
    fresh.push(kids[i]);                           // (the folder itself is kept: the same one)
  });
  if (was.get("") !== under) {
    world.querySelector(":scope > .fmap-unders")?.remove();
    if (under) { tpl.innerHTML = under; world.append(tpl.content.firstElementChild); }
  }
  return fresh;
}

// an element made to look like another (a folder drawn anew), keeping what is the same: mostly only the
// places (styles) of cards change, so the browser need not lay out, decode and paint them all again
function fmapMorph(a, b) {
  const same = a.nodeType === b.nodeType && a.nodeName === b.nodeName
    && (a.nodeType !== 1 || (a.dataset.key === b.dataset.key && a.dataset.folder === b.dataset.folder));
  if (!same) { a.replaceWith(b); return; }
  if (a.nodeType === 3) { if (a.data !== b.data) a.data = b.data; return; }
  if (a.nodeType !== 1) return;
  for (const at of b.attributes) if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
  for (const at of [...a.attributes]) if (!b.hasAttribute(at.name)) a.removeAttribute(at.name);
  const ac = [...a.childNodes], bc = [...b.childNodes];
  if (ac.length !== bc.length) { a.replaceChildren(...bc); return; }
  ac.forEach((c, i) => fmapMorph(c, bc[i]));
}

// the search box of the Map
const mapSearchHtml = () => `<label class="map-search" title="Search the whole library: title, authors, conference and abstract (${MOD}F). Cards that do not match are hidden.">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input id="map-q" type="search" placeholder="Search title, authors, abstract…" autocomplete="off" spellcheck="false" value="${esc(FL.q)}">
        <span id="map-q-n"></span>
      </label>`;

// the search: the cards that do not match are hidden (a stack is shown when any of its papers matches), a
// folder with none left is faded
function mapApplySearch() {
  const stage = $("#lib-body .map-stage.fmap");
  if (!stage) return;
  const terms = flTerms(), on = terms.length > 0;
  const ok = on ? flMatcher() : null;
  stage.classList.toggle("searching", on);
  let found = 0, all = 0;
  stage.querySelectorAll(".map-card").forEach((c) => {
    const hit = !on || (c.dataset.keys ? c.dataset.keys.split(" ") : [c.dataset.key]).some(ok);
    c.classList.toggle("nomatch", !hit);
    all++;
    if (hit) found++;
  });
  stage.querySelectorAll(".fmap-folder").forEach((f) => f.classList.toggle("nohit", on && !f.querySelector(".map-card:not(.nomatch)")));
  const n = $("#map-q-n");
  if (n) {
    const pending = on && FL.hits && FL.hits.q === FL.q.trim() ? FL.hits.pending : 0;
    n.textContent = on ? `${found} of ${all}` : "";
    n.title = pending ? `The abstracts of ${pending} papers are still being read: more may match` : "";
    n.classList.toggle("wait", !!pending);
  }
}

// folders under others (put there by hand, or shown again with Visible groups) are never moved out of
// the way; they are marked on top of everything instead: their outline dashed, the part that is covered
// hatched, in their own colour. One whose title is covered gets a tag with its name, which can be
// dragged like the title to move it.
function fmapUnderHtml(shown, tint) {
  const L = FMAP.layout, P = FMAP.P;
  const byZ = (a, b) => (L[a.id].z || 0) - (L[b.id].z || 0);
  const px = (n, ax, ay, top) => {
    const r = L[n.id], m = fmapInset(n);
    return { n, top, x: ax * P.w + m, y: ay * P.h + m, w: r.w * P.w - 2 * m, h: r.h * P.h - 2 * m, head: n.own ? 0 : P.h - m };
  };
  const meet = (a, b) => {
    const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y), x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
    return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
  };
  let html = "";
  // each set of folders side by side (the top level; the sub-folders of one folder), in the order drawn
  const group = (sibs) => {
    sibs.forEach((a, i) => {
      const parts = sibs.slice(i + 1).map((b) => meet(a, b)).filter(Boolean);
      if (!parts.length) return;
      const t = tint(a.top);
      html += `<div class="fmap-under" style="${t}left:${a.x}px;top:${a.y}px;width:${a.w}px;height:${a.h}px"></div>`;
      for (const q of parts) html += `<div class="fmap-under-part" style="${t}left:${q.x}px;top:${q.y}px;width:${q.w}px;height:${q.h}px"></div>`;
      if (!a.n.own && sibs.slice(i + 1).some((b) => meet({ ...a, h: a.head }, b)))
        html += `<div class="fmap-under-tag" data-folder="${esc(a.n.id)}" style="${t}left:${a.x}px;top:${a.y}px" title="${esc(a.n.label)} is under other folders · drag to move it">${esc(a.n.name)}</div>`;
    });
    for (const a of sibs) if (a.n.subs.length) {
      const o = fmapOff(a.n), ax = (a.x - fmapInset(a.n)) / P.w + o.x, ay = (a.y - fmapInset(a.n)) / P.h + o.y;
      const shift = fmapSubShifts(a.n);
      group([...a.n.subs].sort(byZ).map((s) => px(s, ax + L[s.id].x + (shift[s.id] || 0), ay + L[s.id].y, a.top)));
    }
  };
  group([...shown].sort(byZ).map((n) => px(n, L[n.id].x, L[n.id].y, n.id)));
  return html && `<div class="fmap-unders">${html}</div>`;
}

// Map: folders are made, renamed and deleted here too, with the buttons on a folder's title (shown
// while the pointer is on it); a double click on its name renames it as well. A new folder appears in
// the middle of what is in view, a new sub-folder below what is in its folder; both are named at once.
// an empty folder has a large button in its middle that removes it. Nothing is lost with it, so
// it does not ask first; ⌘Z, or Undo in the message, makes the folder again
const removeButton = (px, name) => `<button class="fmap-act fmap-remove" data-act="remove" title="“${esc(name)}” is empty: remove it (on disk too)" style="font-size:${px.toFixed(1)}px">Remove</button>`;
async function removeEmptyFolder(id) {
  const f = LIB.data.folders.find((x) => x.id === id);
  if (!f) return;
  const layout = FMAP.layout, colour = LIB.data.colors?.[id];
  let d;
  try { d = await folderCall(`${folderUrl(id)}?empty=true`, "DELETE"); } catch (e) { toast(e.message, 4000); renderLibrary(); return; }
  if (!d.removed) { toast(`The folder “${f.name}” still has other files in it, so it was kept on disk.`, 5000); return; }
  fmapRemember(`removing “${f.name}”`, layout, async () => {
    await folderCall("/api/library-folders", "POST", { name: f.name, ...(f.parent ? { parent: f.parent } : {}) });
    if (Number.isInteger(colour)) await folderCall("/api/library-colors", "PUT", { colors: { ...LIB.data.colors, [id]: colour } });
  });
  const mine = FMAP.undo[FMAP.undo.length - 1];
  await renderLibrary();
  toastUndo(`The empty folder “${f.name}” is removed.`, mine);
}

async function fmapNewFolder(parent = "") {
  const layout = FMAP.layout;
  let id;
  try { ({ id } = await folderCall("/api/library-folders", "POST", { name: "New folder", ...(parent ? { parent } : {}) })); } catch (e) { toast(e.message, 4000); return; }
  const stage = $("#lib-body .map-stage");
  if (!parent && LIB.view === "map" && !treeOn() && stage && MAP.view && FMAP.P) {
    const k = MAP.view.k;
    const wx = (stage.clientWidth / 2 - MAP.view.x) / k, wy = (stage.clientHeight / 2 - MAP.view.y) / k;
    FMAP.spawn = { [id]: { x: Math.round(wx / FMAP.P.w) - 1, y: Math.round(wy / FMAP.P.h) - 1 } };
  }
  await renderLibrary();
  if (LIB.view === "map" && treeOn()) treeShowFolder(id);
  // undone: the folder deleted again (by then empty again: what was put in it later is undone first)
  const remember = (final) => fmapRemember("making the folder", layout, () => folderCall(folderUrl(final), "DELETE"));
  if (!fmapRename(id, remember)) remember(id);
}

// a folder's name made editable where it is: Enter (or leaving it) renames the folder, Escape keeps it.
// made: called with the folder's id when done (a folder just made); else a rename is remembered for ⌘Z.
function fmapRename(id, made = null) {
  const name = id && $(`#lib-body .fmap-folder[data-folder="${CSS.escape(id)}"] > .fmap-head > .fmap-name`);
  if (!name) return false;
  const layout = FMAP.layout;
  const was = id.split("/").pop();
  const inp = document.createElement("input");
  Object.assign(inp, { className: "fmap-rename", value: was, maxLength: 80 });
  inp.style.setProperty("--fs", name.style.fontSize);
  name.replaceWith(inp);
  inp.focus({ preventScroll: true });
  inp.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const v = inp.value.trim();
    // the new name shows at once: renaming the folder on disk and reading the library again take a moment
    const head = inp.parentElement;
    if (save && v) name.textContent = v;
    inp.replaceWith(name);
    if (head) fmapFitNames([head]);
    let now = id;
    if (save && v && v !== was) {
      try { now = (await folderCall(folderUrl(id), "PATCH", { name: v })).id || id; } catch (e) { toast(e.message, 4000); }
    }
    // (what is drawn is that folder from now on, so it stays or glides instead of appearing anew)
    if (now !== id) for (const f of document.querySelectorAll("#lib-body .fmap-folder")) {
      const of = f.dataset.folder;
      if (of === id || of.startsWith(id + "/")) f.dataset.folder = now + of.slice(id.length);
    }
    if (made) made(now);
    else if (now !== id) fmapRemember("renaming the folder", layout, () => folderCall(folderUrl(now), "PATCH", { name: was }));
    await renderLibrary();
  };
  inp.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    if (e.key === "Escape") finish(false);
  });
  inp.addEventListener("blur", () => finish(true));
  return true;
}

function fmapSetupFolders(box) {
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
    if (LIB.page !== "library" || !isCanvasView() || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    fmapUndo();
  });
  box.addEventListener("click", (e) => {
    const b = e.target.closest?.(".fmap-act");
    if (!b || !isCanvasView()) return;
    const id = b.closest(".fmap-folder").dataset.folder;
    if (b.dataset.act === "sub") fmapNewFolder(id);
    else if (b.dataset.act === "del") deleteFolderAsk(id);
    else if (b.dataset.act === "remove") { b.disabled = true; removeEmptyFolder(id).finally(() => { b.disabled = false; }); }
  });
  // (the map holds the pointer while it is pressed, so the double click comes from the map itself: what
  // was clicked is what is under the pointer)
  box.addEventListener("dblclick", (e) => {
    const head = isCanvasView() && document.elementFromPoint(e.clientX, e.clientY)?.closest(".fmap-head");
    if (head) fmapRename(head.closest(".fmap-folder").dataset.folder);
  });
}

// ↻: all folders arranged anew (the places given by hand are lost, so it asks first)
function fmapPackAnew() {
  fmapRemember("arranging the folders anew", FMAP.layout);
  FMAP.next = {};
  renderFolderMap();
  mapFit();
  toast("Arranged anew. ⌘Z puts the folders back.", 2500);
}

// ⌘Z (Ctrl+Z) on the Map undoes the last change made there: a folder moved or resized, the folders
// arranged anew, a paper (or stack) moved to another folder or stacked, a folder made, renamed or moved into another.
// (Deleting a folder is asked first instead.) Each change keeps the places of the folders from before,
// and how to undo what it changed in the library.
FMAP.undo = [];
function fmapRemember(what, layout, revert = null) {
  FMAP.undo.push({ what, layout: layout && !treeOn() ? JSON.parse(JSON.stringify(layout)) : null, revert });
  if (FMAP.undo.length > 50) FMAP.undo.shift();
}
async function fmapUndo() {
  let u = FMAP.undo.pop();
  while (u && !u.revert && treeOn()) u = FMAP.undo.pop();      // (places given by hand do not show now)
  if (!u) { toast("Nothing to undo.", 1500); return; }
  try { if (u.revert) await u.revert(); } catch (e) { toast(`Could not undo ${u.what}: ${e.message}`, 4000); }
  if (u.layout && !treeOn()) FMAP.next = u.layout;
  await renderLibrary();
  if (LIB.previewKey && !LIB.previewStack && $("#panel").classList.contains("open")) previewLibraryPaper(LIB.previewKey);
  toast(`Undone: ${u.what}.`, 1800);
}
// papers put back as they were: their folder and their stack
function fmapPutBack(was) {
  return Promise.all(was.map((p) => folderCall(`/api/library/${p.key}`, "PATCH", { folder: p.folder, stack: p.stack || null })));
}

// skyline packing: the free space is the outline (segments [x, x + w) free from height y) of what has
// been placed. Each item, in order, goes where its bottom edge ends highest ("low"), or where it leaves
// the least empty space below it ("snug"); each item can have a few sizes, the best one is taken.
function skylinePack(items, W, rule) {
  let sky = [{ x: 0, w: W, y: 0 }];
  const placed = [];
  for (const it of items) {
    let pick = null;
    for (const o of it.opts) {
      const xs = new Set();
      for (const s of sky) { xs.add(s.x); xs.add(s.x + s.w - o.w); }
      for (const x of xs) {
        if (x < 0 || x + o.w > W + 0.5) continue;
        let y = 0, waste = 0;
        for (const s of sky) if (s.x < x + o.w && s.x + s.w > x) y = Math.max(y, s.y);
        for (const s of sky) if (s.x < x + o.w && s.x + s.w > x) waste += (y - s.y) * (Math.min(s.x + s.w, x + o.w) - Math.max(s.x, x));
        const key = rule === "low" ? [y + o.h, waste, x] : [waste, y + o.h, x];
        if (!pick || key[0] < pick.key[0] - 0.5 || (Math.abs(key[0] - pick.key[0]) <= 0.5 && (key[1] < pick.key[1] - 0.5 || (Math.abs(key[1] - pick.key[1]) <= 0.5 && key[2] < pick.key[2]))))
          pick = { x, y, o, key };
      }
    }
    const { x, y, o } = pick;
    placed.push({ sec: it.sec, c: o.c, lay: o.lay, opt: o.base || o, x, y, w: o.w, h: o.h });
    const next = [];
    for (const s of sky) {
      if (s.x + s.w <= x || s.x >= x + o.w) { next.push(s); continue; }
      if (s.x < x) next.push({ x: s.x, w: x - s.x, y: s.y });
      if (s.x + s.w > x + o.w) next.push({ x: x + o.w, w: s.x + s.w - x - o.w, y: s.y });
    }
    next.push({ x, w: o.w, y: y + o.h });
    next.sort((p, q) => p.x - q.x);
    sky = next.reduce((m, s) => { const l = m[m.length - 1]; if (l && Math.abs(l.y - s.y) < 0.5) l.w += s.w; else m.push(s); return m; }, []);
  }
  return { placed, H: Math.max(0, ...placed.map((r) => r.y + r.h)) };
}


// several packings are tried (how square the items must be, which go first, what a good spot is); the
// one that needs the least height wins, a squarer one if it is about as low. Items are spaced by gap:
// each is packed one gap wider and taller, in a space one gap wider. Then every item grows down and to
// the right into the empty space next to it, so no holes are left.
function packBest(entries, W, gap) {
  const dev = (o) => Math.abs(Math.log(o.w / o.h));
  let best = null;
  for (const tol of [1.3, 1.6, 2.2, 4]) {
    const items = entries.map(({ sec, opts, first }) => {
      const sq = Math.min(...opts.map(dev));
      const near = opts.filter((o) => dev(o) <= Math.max(sq + 0.05, Math.log(tol)))
        .map((o) => ({ ...o, base: o, w: o.w + gap, h: o.h + gap }));
      const mid = near.reduce((m, o) => (dev(o) < dev(m) ? o : m), near[0]);
      return { sec, opts: near, area: mid.w * mid.h, h: mid.h, w: mid.w, first };
    });
    for (const order of ["area", "h", "w"]) {
      const sorted = [...items.filter((i) => i.first), ...items.filter((i) => !i.first).sort((p, q) => q[order] - p[order] || q.area - p.area)];
      for (const rule of ["low", "snug"]) {
        const r = skylinePack(sorted, W + gap, rule);
        r.tol = tol;
        if (!best || r.H < best.H * 0.97 || (r.H <= best.H * 1.01 && r.tol < best.tol) || (r.H < best.H && r.tol <= best.tol)) best = r;
      }
    }
  }
  const placed = best.placed, H = best.H;
  for (const r of placed) {
    let lim = H;
    for (const q of placed) if (q !== r && q.x < r.x + r.w - 0.5 && q.x + q.w > r.x + 0.5 && q.y >= r.y + r.h - 0.5) lim = Math.min(lim, q.y);
    r.h = lim - r.y;
  }
  for (const r of placed) {
    let lim = W + gap;
    for (const q of placed) if (q !== r && q.y < r.y + r.h - 0.5 && q.y + q.h > r.y + 0.5 && q.x >= r.x + r.w - 0.5) lim = Math.min(lim, q.x);
    r.w = lim - r.x;
  }
  for (const r of placed) { r.w -= gap; r.h -= gap; }
  return { placed, H: Math.max(0, H - gap), tol: best.tol };
}

// Map: the paper shown in the side panel can be carried to another folder. A copy of its card follows
// the pointer (at the map's zoom), the folder under it is marked, and dropping it there moves the paper.
function fmapFolderAt(x, y) {
  return document.elementsFromPoint(x, y).find((el) => el.matches?.("#lib-body .fmap-folder:not(.fmap-ownf)")) || null;
}
// held this long over another card, and still (moved less than FMAP_STACK_STILL px), the carried paper is
// stacked with it when released; before that, and anywhere else, the folder under the pointer is the target,
// as usual, so a paper dropped on a paper goes into that paper's folder. A bar filling below the card shows
// the hold.
const FMAP_STACK_HOLD = 1200;
const FMAP_STACK_STILL = 10;
function fmapCardAt(x, y, except) {
  return document.elementsFromPoint(x, y).find((el) => el !== except && el.matches?.("#lib-body .map-card")) || null;
}

function fmapCarryMove(d, e) {
  if (!d.ghost) {
    const r = d.card.getBoundingClientRect();
    d.dx = d.x - r.left; d.dy = d.y - r.top;            // (held where it was taken)
    d.ghost = d.card.cloneNode(true);
    d.ghost.classList.add("fmap-ghost");
    d.ghost.style.transform = `scale(${MAP.view.k})`;
    document.body.append(d.ghost);
    d.card.classList.add("carried");
    $("#lib-body .map-stage")?.classList.add("carrying");
  }
  d.ghost.style.left = e.clientX - d.dx + "px";
  d.ghost.style.top = e.clientY - d.dy + "px";
  const over = fmapCardAt(e.clientX, e.clientY, d.card);
  // another card (or none), or the pointer moved on before the hold was over: the hold starts again
  const moved = !d.armed && d.holdAt && Math.hypot(e.clientX - d.holdAt.x, e.clientY - d.holdAt.y) > FMAP_STACK_STILL;
  if (over !== d.over || moved) {
    clearTimeout(d.holdTimer);
    d.over?.classList.remove("stack-drop", "stack-wait");
    d.ghost.classList.remove("stacking");
    d.over = over;
    d.armed = false;
    d.holdAt = over ? { x: e.clientX, y: e.clientY } : null;
    if (over) { void over.offsetWidth; over.classList.add("stack-wait"); }       // (the bar starts anew)
    if (over) d.holdTimer = setTimeout(() => {
      if (d.over !== over || !d.ghost) return;
      d.armed = true;
      over.classList.remove("stack-wait");
      over.classList.add("stack-drop");
      d.ghost.classList.add("stacking");
      d.target?.classList.remove("drop");
      d.target = null;
    }, FMAP_STACK_HOLD);
  }
  const f = d.armed ? null : fmapFolderAt(e.clientX, e.clientY);
  if (f !== d.target) {
    d.target?.classList.remove("drop");
    d.target = f;
    f?.classList.add("drop");
  }
}

async function fmapCarryEnd(d) {
  clearTimeout(d.holdTimer);
  d.over?.classList.remove("stack-drop", "stack-wait");
  FMAP.dropped = d.ghost && d.target ? { key: d.card.dataset.key, at: d.ghost.getBoundingClientRect() } : null;
  d.ghost?.remove();
  d.card.classList.remove("carried");
  $("#lib-body .map-stage")?.classList.remove("carrying");
  d.target?.classList.remove("drop");
  const key = d.card.dataset.key, sid = d.card.dataset.stack || null;
  const known = new Set(LIB.data.folders.map((f) => f.id));
  const folderOf = (x) => (known.has(x.folder) ? x.folder : "");
  const layout = FMAP.layout;
  if (d.armed && d.over) {                       // held over a card: stacked with it
    // (to undo it: the folder and stack of every paper in the stacks involved, as they were)
    const tkey = d.over.dataset.key, tstack = d.over.dataset.stack || null;
    const was = LIB.data.papers.filter((x) => x.key === key || x.key === tkey || (x.stack && (x.stack === sid || x.stack === tstack)))
      .map((x) => ({ key: x.key, folder: folderOf(x), stack: x.stack || null }));
    if (await stackOnto({ key, sid }, { key: tkey, stack: tstack })) {
      fmapRemember("stacking", layout, () => fmapPutBack(was));
      toast("Stacked.", 1500);
    }
    return;
  }
  if (!d.target) return;
  const to = d.target.dataset.folder;
  const p = LIB.data.papers.find((x) => x.key === key);
  if (!p || folderOf(p) === to) return;           // dropped on its own folder
  const from = folderOf(p);
  if (sid) {                                     // a stack: all its papers move
    const keys = stackKeys(sid, p.folder);
    try {
      await patchPapers(keys, { folder: to });
      fmapRemember("moving the stack", layout, () => patchPapers(keys, { folder: from }));
      toast(`Moved the stack to ${to ? to.split("/").join(" / ") : "Unsorted"}`, 2000);
    } catch (err) { toast(err.message, 4000); }
    await renderLibrary();
    if (LIB.previewStack === sid) previewStack(sid);
    return;
  }
  // shown moved at once, from what the page already knows; the file is moved meanwhile, and the
  // library is not read again for it (reading it takes a second or more). Undone if the move fails.
  const was = { folder: p.folder, path: p.path };
  const redraw = () => {
    drawCanvas();
    if (LIB.previewKey === key) previewLibraryPaper(key);                   // its folder in the side panel
  };
  p.folder = to;
  if (p.path) p.path = (to ? to + "/" : "") + p.path.split("/").pop();
  fmapRemember("moving the paper", layout, () => folderCall(`/api/library/${key}`, "PATCH", { folder: from }));
  redraw();
  toast(`Moved to ${to ? to.split("/").join(" / ") : "Unsorted"}`, 2000);
  LIB.moving = (LIB.moving || 0) + 1;                // a library read meanwhile would show it unmoved
  let r = null;
  try { r = await fetch(`/api/library/${key}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: to }) }); } catch { /* below */ }
  LIB.moving--;
  if (!r?.ok) {
    if (p.folder === to) { Object.assign(p, was); redraw(); }
    toast("Could not move the paper.", 3000);
    return;
  }
  const j = await r.json().catch(() => ({}));
  if (j.path && p.folder === to) {                   // the file's name may have changed (a paper of that name there)
    p.path = j.path;
    if (LIB.previewKey === key && $("#lib-path")) $("#lib-path").textContent = j.path;
  }
}

// Map: a folder dragged by its title moves, by its right or bottom edge (or the corner) it is resized,
// by whole cells. While moved, it follows the pointer and an outline shows the cells it lands on; while
// resized, it is drawn at its new size (never smaller than what is in it needs). Nothing else moves out
// of its way: folders may overlap, and the one moved last is on top.
// a folder dragged over another one (the pointer is on it; that it only covers a part of it is not enough) can go
// into it: that one is marked, and when released there it is asked how. Not the folder it is in, and not one the
// pointer was on already when the drag began (folders may overlap) until it has left it.
function fmapDropInto(d, x, y) {
  const node = FMAP.nodes.get(d.folder.dataset.folder);
  let f = node.own || !node.id ? null : fmapFolderAt(x, y);
  if (d.from === undefined) d.from = fmapFolderAt(d.x, d.y);
  if (f !== d.from) d.from = null;
  if (f && (f === d.from || !f.dataset.folder || !canMoveFolder(node.id, f.dataset.folder))) f = null;
  if (f !== d.into) {
    d.into?.classList.remove("drop");
    f?.classList.add("drop");
    d.into = f;
  }
  if (d.slot) d.slot.hidden = !!f;
}

function fmapArrangeMove(d, e) {
  const id = d.folder.dataset.folder, node = FMAP.nodes.get(id), P = FMAP.P;
  if (!d.base) {
    d.base = JSON.parse(JSON.stringify(FMAP.layout));
    $("#lib-body .map-stage")?.classList.add("arranging");
  }
  const s = d.base[id], up = node.up && d.base[node.up.id];
  const k = MAP.view.k, dx = (e.clientX - d.x) / k, dy = (e.clientY - d.y) / k;
  const unit = node.own ? 1 : 0.25, unitY = node.own ? 1 : FMAP.qy;   // a folder moves by quarter cells (up and down: as many px)
  const cx = Math.round(dx / (P.w * unit)) * unit, cy = Math.round(dy / (P.h * unitY)) * unitY;
  if (d.mode === "move") {
    d.folder.classList.add("lifted");
    d.folder.style.transform = `translate(${dx}px,${dy}px)`;
    d.at = { x: e.clientX, y: e.clientY };           // (looked up once a frame: the pointer can move more often)
    if (!d.rafInto) d.rafInto = requestAnimationFrame(() => { d.rafInto = 0; fmapDropInto(d, d.at.x, d.at.y); });
    if (treeOn()) return;                            // (by size: only onto another folder, it has no place of its own)
    let x = s.x + cx, y = s.y + cy;
    if (up) {                                       // (inside its folder)
      x = Math.max(0, Math.min(x, up.w - 2 * FMAP.pad - s.w)); y = Math.max(0, y);
    }
    d.to = { x, y };
    if (!d.slot) {
      d.slot = document.createElement("div");
      d.slot.className = "fmap-slot";
      Object.assign(d.slot.style, { width: d.folder.style.width, height: d.folder.style.height });
      d.folder.parentElement.append(d.slot);
    }
    d.slot.style.left = parseFloat(d.folder.style.left) + (x - s.x) * P.w + "px";
    d.slot.style.top = parseFloat(d.folder.style.top) + (y - s.y) * P.h + "px";
    return;
  }
  // resized: drawn at most once a frame (the pointer can move more often than the map can be drawn)
  d.pending = e;
  if (!d.raf) d.raf = requestAnimationFrame(() => { d.raf = 0; fmapResizeStep(d, d.pending); });
}

// resized by a corner: the opposite corner stays where it is
function fmapResizeStep(d, e) {
  const id = d.folder.dataset.folder, node = FMAP.nodes.get(id), P = FMAP.P;
  const s = d.base[id], up = node.up && d.base[node.up.id];
  const k = MAP.view.k, dx = (e.clientX - d.x) / k, dy = (e.clientY - d.y) / k;
  const unit = node.own ? 1 : 0.25, unitY = node.own ? 1 : FMAP.qy;
  const cx = Math.round(dx / (P.w * unit)) * unit, cy = Math.round(dy / (P.h * unitY)) * unitY;
  const L = JSON.parse(JSON.stringify(d.base));
  const left = d.mode.includes("l"), topc = d.mode.includes("t");
  let w = s.w + (left ? -cx : cx), h = s.h + (topc ? -cy : cy);
  // a sub-folder stays inside its folder, which grows to the right (and down) with it
  const maxW = up && left ? s.x + s.w : Infinity, maxH = up && topc ? s.y + s.h : Infinity;
  w = Math.max(fmapMinW(node, L), Math.min(w, maxW));
  // of the sizes that hold what is in it, the one closest to the pointer (too small for its papers, it
  // gets wider or taller, whichever is nearer)
  let best = null;
  for (let w2 = w; w2 <= w + 40 && (w2 <= maxW || w2 === w); w2 += unit) {
    const h2 = Math.max(Math.min(h, maxH), fmapHeight(node, L, w2));
    const dist = (w2 - w) * P.w + Math.abs(h2 - h) * P.h;
    if (!best || dist < best.dist) best = { w: w2, h: h2, dist };
  }
  ({ w, h } = best);
  const x = left ? s.x + s.w - w : s.x, y = topc ? s.y + s.h - h : s.y;
  if (d.size && d.size.w === w && d.size.h === h && d.size.x === x && d.size.y === y) return;
  d.size = { x, y, w, h };
  Object.assign(L[id], d.size);
  FMAP.dragging = true;
  FMAP.next = L;
  renderFolderMap();
  d.folder = $(`#lib-body .fmap-folder[data-folder="${CSS.escape(id)}"]`) || d.folder;
}

function fmapArrangeEnd(d, cancel = false, ask = false) {
  if (d.raf) { cancelAnimationFrame(d.raf); d.raf = 0; if (!cancel) fmapResizeStep(d, d.pending); }   // the last step, not drawn yet
  if (d.rafInto) { cancelAnimationFrame(d.rafInto); d.rafInto = 0; }
  if (d.mode === "move" && d.at) fmapDropInto(d, d.at.x, d.at.y);      // where it is released
  const into = d.into?.dataset.folder;
  d.into?.classList.remove("drop");
  $("#lib-body .map-stage")?.classList.remove("arranging");
  d.slot?.remove();
  if (treeOn()) {                                     // by size: back to its place, gliding
    const from = d.folder.style.transform;
    d.folder.classList.remove("lifted");
    d.folder.style.transform = "";
    if (from) d.folder.animate([{ transform: from, zIndex: 5 }, { transform: "translate(0,0)", zIndex: 5 }], { duration: 350, easing: "ease-out" });
    if (ask && into) dropFolderAsk(d.folder.dataset.folder, into, null);
    return;
  }
  d.folder.classList.remove("lifted");                // (kept as it is when it is put back where it was)
  d.folder.style.transform = "";
  FMAP.dragging = false;
  if (!d.base) return;
  const id = d.folder.dataset.folder, node = FMAP.nodes.get(id);
  const L = JSON.parse(JSON.stringify(d.base));
  if (!cancel) {
    const r = L[id];
    if (d.mode === "move" && d.to) Object.assign(r, d.to);
    if (d.mode !== "move" && d.size) Object.assign(r, d.size);
    const was = d.base[id];
    if (["x", "y", "w", "h"].some((f) => r[f] !== was[f])) {
      fmapRemember(d.mode === "move" ? "moving the folder" : "resizing the folder", d.base);
      FMAP.undo[FMAP.undo.length - 1].dragged = d.base;
    }
    // on top of the others around it
    const others = (node.up ? node.up.all : FMAP.tops).filter((n) => n.id !== id).map((n) => L[n.id]?.z || 0);
    const z = Math.max(0, ...others);
    if ((r.z || 0) <= z) r.z = z + 1;
  }
  FMAP.next = L;
  FMAP.inPlace = true;
  try { renderFolderMap(); } finally { FMAP.inPlace = false; }
  if (ask && into) dropFolderAsk(id, into, d.base);
}
