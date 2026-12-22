// Library map: every folder a square of its papers, the squares packed together on a plane that can be
// panned and zoomed like the Connections view. Sub-folders are squares inside their folder.
//
// The places are kept (per card size, in the browser): each folder keeps its left edge and its order
// from top to bottom, and settles as high as it can below the folders above it. A folder that grows by a
// row pushes the ones under it down by that much; a folder that shrinks lets them move up. New folders
// go to the lowest free spot. Folders keep their number of columns while they are still about square,
// so adding a paper or two does not change their shape. "Arrange anew" (↻) packs everything again.

const FMAP = {
  bounds: null,
  gap: 10,            // between cards
  pad: 16,            // inside a folder
  head: 72,           // a folder's title
  subHead: 54,
  space: 36,          // between folders
  subSpace: 16,       // between sub-folders
  ownPad: 8,          // around a folder's own papers, when it has sub-folders too
  tileLine: 2,        // Tiles: the line between cells
  tileInset: 6,       // Tiles: between a folder's edge and its cells
  tileFont: [12, 22], // Tiles: the caption's font size, smallest and largest (13 % of the cell's height between)
  tileAspect: 2,      // Tiles: the usual teaser shape (width / height; the median of the library), for the columns
};

// (v3: a folder's own papers always in its top-left corner, shapes with room to grow; v4: wider cards; v5: larger folder titles.
// The places kept before are packed anew once.)
const fmapStore = () => "paper-map-fmap5-" + LIB.size;

// the Map's cards: wide, their image area shaped like the usual teaser (2 : 1, the median of the
// library), so the images fill it; the title below. (Connections keeps its own, narrower cards.)
const FMAP_CARD = { l: { w: 230, h: 150 }, s: { w: 170, h: 116 } };
function fmapMemory() {
  try { return JSON.parse(localStorage.getItem(fmapStore()) || "{}"); } catch { return {}; }
}
function fmapSave(mem) {
  try { localStorage.setItem(fmapStore(), JSON.stringify(mem)); } catch { /* private */ }
}

// n cards in c columns: the size of the block
function fmapCards(n, c, card) {
  const g = FMAP.gap;
  return { w: c * (card.w + g) - g, h: Math.ceil(n / c) * (card.h + g) - g };
}

// the number of columns, as choices, the first preferred: the one it had (so a folder does not change
// shape with every paper) while that is within a factor 1.8 of square; up to a factor 4 (as far as the
// packing goes) the one it had and the squarest one, and the folder takes whichever keeps it higher
// (fmapArrange; the one it had if both do); beyond that the squarest one.
function fmapColumnChoices(n, prev, extraW, extraH, card) {
  if (n <= 1) return [1];
  const dev = (c) => { const b = fmapCards(n, c, card); return Math.abs(Math.log((b.w + extraW) / (b.h + extraH))); };
  const had = prev >= 1 && prev <= Math.min(n, 14);
  if (had && dev(prev) <= Math.log(1.8)) return [prev];
  let best = 1;
  for (let c = 2; c <= n; c++) if (dev(c) < dev(best)) best = c;
  return had && prev !== best && dev(prev) <= Math.log(4) + 0.01 ? [prev, best] : [best];
}

// every shape n cards can be put in (1 to 14 columns), with the room around them added
function fmapShapes(n, addW, addH, card) {
  if (!n) return null;
  const out = [];
  for (let c = 1; c <= Math.min(n, 14); c++) { const b = fmapCards(n, c, card); out.push({ c, w: b.w + addW, h: b.h + addH }); }
  return out;
}

// items packed from scratch, as tightly as possible: each may take any of its shapes (it.all), several
// widths of the area are tried, and the one needing the least room (and closest to the wanted aspect) wins
function fmapPackFresh(items, gap, aspect, width = 0) {
  // shapes up to 2.5 times as tall as wide (or wide as tall): a folder keeps its shape up to 4 times
  // (fmapColumnChoices), so it can take a few more papers before it has to change shape
  const dev = (o) => Math.abs(Math.log(o.w / o.h));
  const shapes = (it) => {
    const all = it.all || [{ c: it.c, w: it.w, h: it.h }];
    const sq = Math.min(...all.map(dev));
    return all.filter((o) => dev(o) <= Math.max(sq + 0.01, Math.log(2.5)));
  };
  const area = items.reduce((t, it) => t + (it.w + gap) * (it.h + gap), 0);
  const narrowest = Math.max(...items.map((it) => Math.min(...shapes(it).map((o) => o.w))));
  let best = null;
  // with a width: that width or narrower; else around the width that gives the wanted aspect
  for (const f of width ? [0.7, 0.8, 0.9, 1] : [0.75, 0.9, 1, 1.12, 1.3]) {
    const W = width ? Math.max(narrowest, width * f) : Math.max(narrowest, Math.sqrt(area * aspect) * f - gap);
    const r = packBest(items.map((it) => ({ sec: it, first: it.pin, opts: shapes(it).filter((o) => o.w <= W + 0.5) })), W, gap);
    const placed = r.placed.map((p) => ({ ...p.sec, c: p.opt.c, w: p.opt.w, h: p.opt.h, x: p.x, y: p.y }));
    const w = Math.max(...placed.map((q) => q.x + q.w)), h = Math.max(...placed.map((q) => q.y + q.h));
    const score = (w + gap) * (h + gap) * (1 + 0.35 * Math.abs(Math.log(w / h / aspect)));
    if (!best || score < best.score) best = { placed, score, w, h };
  }
  return best;
}

// places for items ({id, w, h, c}) in one area (the plane, or a folder): kept from last time where
// there is one, see above. Writes them back to mem[scope] and returns their places and the area's size.
function fmapArrange(items, scope, gap, aspect, mem, repair = false) {
  const old = mem[scope] || {};
  const placed = [];
  // as high as possible at x: below every placed item it would share columns with
  const yAt = (x, w) => {
    let y = 0;
    for (const q of placed) if (q.x < x + w + gap && q.x + q.w + gap > x) y = Math.max(y, q.y + q.h + gap);
    return y;
  };
  // a pinned item (a folder's own papers) is always first, in the top-left corner, with or without a
  // kept place
  const known = items.filter((it) => old[it.id] || (it.pin && items.some((q) => old[q.id])));
  if (!known.length && items.length) {
    // nothing kept: pack them as tightly as possible
    placed.push(...fmapPackFresh(items, gap, aspect).placed);
  } else {
    known.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || old[a.id].y - old[b.id].y || old[a.id].x - old[b.id].x);
    const areaW = Math.max(0, ...Object.values(old).map((v) => v.x + (v.w || 0)));
    const later = (i) => known.slice(i + 1).filter((q) => old[q.id]?.h).map((q) => old[q.id]);
    known.forEach((it, i) => {
      const was = it.pin ? { x: 0, y: 0, w: it.w } : old[it.id], x0 = Math.max(0, was.x);
      let pick = null;
      for (const o of it.opts || [it]) {
        // where it was; and, if it got wider, with its right edge where it was (growing to the left)
        const xs = [x0];
        if (was.w && o.w > was.w && x0 + was.w - o.w >= 0) xs.push(x0 + was.w - o.w);
        for (const x of xs) {
          const y = yAt(x, o.w);
          if (!pick || y < pick.y - 0.5) pick = { o, x, y };
        }
      }
      // it may move sideways to a free spot nearby (within twice its width) that is higher: when it is
      // pushed down (something above it grew), any higher spot; else only one at least its own height
      // higher (a hole left next to it). Never onto where the folders after it are kept.
      if (!it.pin) {
        const o = pick.o, reach = 2 * Math.max(o.w, 260), after = later(i);
        const pushed = pick.y > was.y + 0.5, need = pushed ? 0.5 : o.h + gap;
        const xs = new Set(placed.flatMap((q) => [q.x, q.x + q.w + gap, q.x + q.w - o.w]));
        for (const x of xs) {
          if (x < 0 || x + o.w > Math.max(areaW, x0 + o.w) + 0.5 || Math.abs(x - x0) > reach) continue;
          const y = yAt(x, o.w);
          if (y >= pick.y - 0.5 || (!pushed && y > pick.y - need)) continue;
          if (after.some((q) => q.x < x + o.w + gap && q.x + q.w + gap > x && q.y < y + o.h + gap && q.y + q.h + gap > y)) continue;
          if (y < pick.y - 0.5 || Math.abs(x - x0) < Math.abs(pick.x - x0)) pick = { o, x, y };
        }
      }
      placed.push({ ...it, c: pick.o.c, w: pick.o.w, h: pick.o.h, x: pick.x, y: pick.y });
    });
    // new ones: the lowest free spot within the width already used (or the width they need)
    const fresh = items.filter((it) => !known.includes(it)).sort((a, b) => b.w * b.h - a.w * a.h);
    for (const it of fresh) {
      const area = [...placed, it].reduce((t, q) => t + (q.w + gap) * (q.h + gap), 0);
      const W = Math.max(it.w, ...placed.map((q) => q.x + q.w), Math.sqrt(area * aspect) - gap);
      const xs = new Set([0, ...placed.map((q) => q.x), ...placed.map((q) => q.x + q.w + gap), ...placed.map((q) => q.x + q.w - it.w)]);
      let pick = null;
      for (const x of xs) {
        if (x < 0 || x + it.w > W + 0.5) continue;
        const y = yAt(x, it.w);
        if (!pick || y < pick.y - 0.5 || (Math.abs(y - pick.y) <= 0.5 && x < pick.x)) pick = { x, y };
      }
      placed.push({ ...it, x: pick ? pick.x : 0, y: pick ? pick.y : yAt(0, it.w) });
    }
  }
  // when what was kept has become loose, it is packed anew. Inside a folder ("inner"): only if that
  // needs at least 15 % less room without the folder getting wider or taller, so nothing around it is
  // pushed. The whole map ("all"): if the kept places need at least a third more room than packing anew.
  if (repair && items.length > 1 && known.length) {
    const w = Math.max(...placed.map((q) => q.x + q.w)), h = Math.max(...placed.map((q) => q.y + q.h));
    const room = (w + gap) * (h + gap);
    if (repair === "inner") {
      const fresh = fmapPackFresh(items, gap, aspect, w);
      if (fresh.w <= w + 0.5 && fresh.h <= h + 0.5 && (fresh.w + gap) * (fresh.h + gap) <= room * 0.85) placed.splice(0, placed.length, ...fresh.placed);
    } else {
      const fresh = fmapPackFresh(items, gap, aspect);
      if ((fresh.w + gap) * (fresh.h + gap) * 1.33 <= room) placed.splice(0, placed.length, ...fresh.placed);
    }
  }
  mem[scope] = Object.fromEntries(placed.map((q) => [q.id, { x: Math.round(q.x), y: Math.round(q.y), w: Math.round(q.w), h: Math.round(q.h), c: q.c }]));
  return {
    at: new Map(placed.map((q) => [q.id, q])),
    w: Math.max(0, ...placed.map((q) => q.x + q.w)),
    h: Math.max(0, ...placed.map((q) => q.y + q.h)),
  };
}

// a folder's size and the places of what is in it (its cards, its sub-folders), for all folders below it
function fmapSize(node, scope, mem, card) {
  const sub = node.depth > 0;
  const head = sub ? FMAP.subHead : FMAP.head, pad = FMAP.pad;
  const prev = mem[scope]?.[node.id]?.c;
  const n = node.cards.length;               // a stack is one card
  if (!node.subs.length) {
    node.opts = fmapColumnChoices(n, prev, 2 * pad, head + pad, card).map((c) => {
      const b = n ? fmapCards(n, c, card) : { w: card.w, h: 40 };
      return { c, w: b.w + 2 * pad, h: head + b.h + pad };
    });
    Object.assign(node, node.opts[0], { cardsAt: { x: pad, y: head } });
    node.all = fmapShapes(n, 2 * pad, head + pad, card);
    return node;
  }
  // with sub-folders: its own cards are one block, each sub-folder another; these are arranged inside
  const inner = "in:" + node.id;
  const items = [];
  if (n) {
    const op = 2 * FMAP.ownPad;
    const opts = fmapColumnChoices(n, mem[inner]?._own?.c, op, op, card).map((c) => { const b = fmapCards(n, c, card); return { c, w: b.w + op, h: b.h + op }; });
    items.push({ id: "_own", ...opts[0], opts, all: fmapShapes(n, op, op, card), pin: true });
  }
  for (const s of node.subs) {
    fmapSize(s, inner, mem, card);
    items.push({ id: s.id, c: s.c, w: s.w, h: s.h, opts: s.opts, all: s.all, node: s });
  }
  const lay = fmapArrange(items, inner, FMAP.subSpace, 1, mem, "inner");
  for (const s of node.subs) { const q = lay.at.get(s.id); Object.assign(s, { c: q.c, w: q.w, h: q.h }); }
  node.inside = lay;
  node.c = prev || 1;
  const own = lay.at.get("_own");
  node.ownC = own ? own.c : 0;
  Object.assign(node, { w: lay.w + 2 * pad, h: head + lay.h + pad, cardsAt: own ? { x: pad + own.x + FMAP.ownPad, y: head + own.y + FMAP.ownPad } : null });
  return node;
}

// no gaps between the boxes: each grows down to the box below it (or the bottom of the area, if that is
// within `edge` times its own height), then to the right and to the left up to the box beside it (or
// the area's edge, likewise), keeping the spacing between boxes. Only
// what is drawn grows; the places that are kept stay as they were.
function fmapStretch(rects, W, H, gap, fixed, edge = Infinity) {
  const cols = (a, b) => a.x < b.x + b.w + gap - 0.5 && a.x + a.w + gap > b.x + 0.5;
  const rows = (a, b) => a.y < b.y + b.h + gap - 0.5 && a.y + a.h + gap > b.y + 0.5;
  for (const r of rects) {
    if (fixed(r)) continue;
    let lim = Infinity;
    for (const q of rects) if (q !== r && q.y >= r.y + r.h - 0.5 && cols(q, r)) lim = Math.min(lim, q.y - gap);
    if (lim === Infinity) lim = H - (r.y + r.h) <= edge * r.h ? H : r.y + r.h;     // nothing below: the edge, if near
    r.h = Math.max(r.h, lim - r.y);
  }
  for (const r of rects) {
    if (fixed(r)) continue;
    let lim = Infinity;
    for (const q of rects) if (q !== r && q.x >= r.x + r.w - 0.5 && rows(q, r)) lim = Math.min(lim, q.x - gap);
    if (lim === Infinity) lim = W - (r.x + r.w) <= edge * r.w ? W : r.x + r.w;
    r.w = Math.max(r.w, lim - r.x);
  }
  // and to the left, into room beside it (a box placed right-aligned over a narrower one leaves some)
  for (const r of rects) {
    if (fixed(r)) continue;
    let lim = -Infinity;
    for (const q of rects) if (q !== r && q.x + q.w <= r.x + 0.5 && rows(q, r)) lim = Math.max(lim, q.x + q.w + gap);
    if (lim === -Infinity) lim = r.x <= edge * r.w ? 0 : r.x;
    if (lim < r.x) { r.w += r.x - lim; r.x = lim; }
  }
}

// a folder that grew: its sub-folders grow into the room inside it, and so on down
function fmapFill(node) {
  if (!node.inside) return;
  const head = node.depth ? FMAP.subHead : FMAP.head;
  fmapStretch([...node.inside.at.values()], node.w - 2 * FMAP.pad, node.h - head - FMAP.pad, FMAP.subSpace, () => false);
  for (const sub of node.subs) {
    const q = node.inside.at.get(sub.id);
    sub.w = q.w; sub.h = q.h;
    fmapFill(sub);
  }
}

// a card of the Map: a paper, or a stack (p.stackId: the newest paper's teaser, the stack's name, the number of papers)
const fmapStackAttrs = (p) => (p.stackId ? ` stack" data-stack="${esc(p.stackId)}` : "");
const fmapTitle = (p) => (p.stackId ? stackName(p.stackId, p.stackPapers) : p.title);
const fmapBadge = (p) => (p.stackId ? `<span class="lib-stack-n">${STACK_SVG}${p.stackPapers.length}</span>` : "");
const fmapTip = (p) => esc(p.stackId ? `${fmapTitle(p)}: a stack of ${p.stackPapers.length} papers\n${p.stackPapers.map((x) => x.title).join("\n")}` : p.title);
function fmapCardHtml(p, x, y, card) {
  const named = p.stackId && LIB.data?.stacks?.[p.stackId];
  return `<div class="map-card${fmapStackAttrs(p)}" data-key="${esc(p.key)}" style="transform:translate(${x}px,${y}px);width:${card.w}px;height:${card.h}px" title="${fmapTip(p)}">
      <div class="map-teaser">${p.teaser ? `<img src="/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}" alt="" loading="lazy" draggable="false">` : ""}${fmapBadge(p)}</div>
      <div class="lib-title">${named ? "" : venueTag(p) + cardYear(p)}<span class="lib-t">${esc(shortTitle(fmapTitle(p)))}</span></div>
    </div>`;
}

// Tiles (top bar): a folder's papers as one grid of cells that fills its space, each cell all teaser
// image, the cells parted by thin lines; the title shows when the pointer is on a cell. The folders keep
// the same places and sizes as with cards.
// a cell: the image above, the caption below (the year as two digits, then the title, centred)
function fmapTileCellHtml(p, x, y, w, h, font, capH) {
  const named = p.stackId && LIB.data?.stacks?.[p.stackId];
  return `<div class="map-card tile${p.teaser ? "" : " no-img"}${fmapStackAttrs(p)}" data-key="${esc(p.key)}" style="transform:translate(${x}px,${y}px);width:${w}px;height:${h}px" title="${fmapTip(p)}">
      <div class="tile-img">${p.teaser ? `<img src="/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}" alt="" loading="lazy" draggable="false">` : ""}${fmapBadge(p)}</div>
      <div class="lib-title" style="font-size:${font.toFixed(1)}px;height:${capH.toFixed(1)}px">${named ? "" : venueTag(p) + cardYear(p)}<span class="lib-t">${esc(shortTitle(fmapTitle(p)))}</span></div>
    </div>`;
}

// the caption of cells this tall: its font size and height
function fmapTileCaption(ch) {
  const font = Math.max(FMAP.tileFont[0], Math.min(FMAP.tileFont[1], ch * 0.13));
  return { font, capH: Math.round(font * 1.35 + 6) };
}

// papers in a box of W x H: the number of columns that gives the largest images (of the usual teaser
// shape, shown whole), the last row's cells widened to fill it
function fmapTilesHtml(papers, X, Y, W, H) {
  const n = papers.length, b = FMAP.tileLine, A = FMAP.tileAspect;
  if (!n) return "";
  let best = null;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const cw = (W - (c - 1) * b) / c, ch = (H - (rows - 1) * b) / rows;
    if (cw <= 0 || ch <= 0) continue;
    const s = Math.min(cw, (ch - fmapTileCaption(ch).capH) * A);     // the image's width in a cell
    if (!best || s > best.s + 0.01) best = { c, rows, s, ch };
  }
  if (!best) return "";
  const { c, rows, ch } = best, { font, capH } = fmapTileCaption(ch);
  let html = `<div class="fmap-tiles" style="left:${X}px;top:${Y}px;width:${W}px;height:${H}px"></div>`;
  papers.forEach((p, i) => {
    const r = Math.floor(i / c), inRow = r === rows - 1 ? n - r * c : c, k = i - r * c;
    const cw = (W - (inRow - 1) * b) / inRow;
    html += fmapTileCellHtml(p, X + k * (cw + b), Y + r * (ch + b), cw, ch, font, capH);
  });
  return html;
}

function fmapFolderHtml(node, x, y, tint, card) {
  const c = node.subs.length ? node.ownC : node.c;
  const head = node.depth ? FMAP.subHead : FMAP.head;
  const ownRect = node.subs.length && node.inside.at.get("_own");
  const cards = !node.cards.length ? ""
    : LIB.tiles ? (ownRect ? fmapTilesHtml(node.cards, FMAP.pad + ownRect.x, head + ownRect.y, ownRect.w, ownRect.h)
      : fmapTilesHtml(node.cards, FMAP.tileInset, head, node.w - 2 * FMAP.tileInset, node.h - head - FMAP.tileInset))
    : node.cardsAt ? node.cards.map((p, i) => fmapCardHtml(p,
      node.cardsAt.x + (i % c) * (card.w + FMAP.gap), node.cardsAt.y + Math.floor(i / c) * (card.h + FMAP.gap), card)).join("") : "";
  const subs = node.subs.map((s) => {
    const at = node.inside.at.get(s.id);
    return fmapFolderHtml(s, FMAP.pad + at.x, (node.depth ? FMAP.subHead : FMAP.head) + at.y, "", card);
  }).join("");
  const total = node.total;
  // a folder with sub-folders: its own papers in a box of their own (no title), which fills its space too
  const ownAt = node.subs.length && node.inside.at.get("_own");
  const ownBox = ownAt && !LIB.tiles ? `<div class="fmap-own" style="left:${FMAP.pad + ownAt.x}px;top:${(node.depth ? FMAP.subHead : FMAP.head) + ownAt.y}px;width:${ownAt.w}px;height:${ownAt.h}px"></div>` : "";
  return `<div class="fmap-folder${node.depth ? " sub" : ""}" data-folder="${esc(node.id)}" style="${tint}left:${x}px;top:${y}px;width:${node.w}px;height:${node.h}px">
      <div class="fmap-head" title="${esc(node.label)}"><span class="fmap-name">${esc(node.name)}</span><span class="fmap-count">${total}</span></div>
      ${!node.papers.length && !node.subs.length ? `<div class="fmap-empty" style="top:${FMAP.head}px">No papers</div>` : ""}
      ${ownBox}${cards}${subs}
    </div>`;
}

// a folder's name too long for its (narrow) folder is made smaller until it fits, down to about half;
// still too long then, it ends in "…". Layout sizes, so the zoom does not matter.
function fmapFitNames() {
  const names = [...document.querySelectorAll("#lib-body .fmap-name")];
  const need = names.map((n) => [n.scrollWidth, n.parentElement.clientWidth - (n.nextElementSibling?.offsetWidth || 0) - 12]);
  names.forEach((n, i) => {
    const [want, room] = need[i];
    if (want <= room) return;
    const base = parseFloat(getComputedStyle(n).fontSize);
    n.style.fontSize = Math.max(base * 0.5, base * room / want * 0.97).toFixed(1) + "px";
  });
}

function renderFolderMap() {
  const box = $("#lib-body");
  const { papers, folders } = LIB.data;
  const card = FMAP_CARD[LIB.size] || FMAP_CARD.l;
  const known = new Set(folders.map((f) => f.id));
  const folderOf = (p) => (known.has(p.folder) ? p.folder : "");
  const byDate = (a, b) => (b.year || 0) - (a.year || 0) || (b.arxiv || "").localeCompare(a.arxiv || "") || (b.added || 0) - (a.added || 0);
  // the folder tree; Unsorted (papers in no folder) is a folder of its own
  const nodes = new Map();
  for (const f of folders) nodes.set(f.id, { id: f.id, name: f.name, label: f.id.split("/").join(" / "), parent: f.parent || "", papers: [], subs: [] });
  nodes.set("", { id: "", name: "Unsorted", label: "Unsorted", parent: null, papers: [], subs: [] });
  for (const p of papers) nodes.get(folderOf(p)).papers.push(p);
  for (const n of nodes.values()) {
    n.papers.sort(byDate);
    // the cards: a stack's papers are one card (the newest on top)
    n.cards = stackItems(n.papers).map((it) => (it.stack ? { ...it.papers[0], stackId: it.stack, stackPapers: it.papers } : it.paper));
  }
  // hidden folders (Visible groups) are left out, with what is in them
  const tops = [];
  for (const n of nodes.values()) {
    if (LIB.hidden.has(n.id)) continue;
    if (n.parent && nodes.has(n.parent)) nodes.get(n.parent).subs.push(n);
    else tops.push(n);
  }
  const depth = (n, d) => { n.depth = d; n.subs.sort((a, b) => a.name.localeCompare(b.name)); n.subs.forEach((s) => depth(s, d + 1)); n.total = n.papers.length + n.subs.reduce((t, s) => t + s.total, 0); };
  tops.forEach((n) => depth(n, 0));
  const shown = tops.filter((n) => n.total || n.id);           // Unsorted only when it holds papers
  if (!shown.length) {
    box.innerHTML = `<p class="lib-empty">All folders are hidden. Choose some with <b>Visible groups</b> in the top bar.</p>`;
    return;
  }

  // with folders hidden, the rest is packed anew (from a copy of the kept places, which stay as they are
  // for when all are shown again): the folders in the top level, and the insides with sub-folders hidden
  const saved = fmapMemory(), hiding = [...LIB.hidden].filter((id) => nodes.has(id));
  const mem = hiding.length ? JSON.parse(JSON.stringify(saved)) : saved;
  if (hiding.length) {
    delete mem.top;
    for (const id of hiding) { const n = nodes.get(id); if (n.parent) delete mem["in:" + n.parent]; }
  }
  for (const n of shown) fmapSize(n, "top", mem, card);
  const lay = fmapArrange(shown.map((n) => ({ id: n.id, c: n.c, w: n.w, h: n.h, opts: n.opts, all: n.all })), "top", FMAP.space, 1.6, mem, "all");
  for (const n of shown) { const q = lay.at.get(n.id); Object.assign(n, { c: q.c, w: q.w, h: q.h }); }
  if (!hiding.length) fmapSave(mem);
  // gaps between folders are filled; at the map's outer edge a folder grows by at most 60 % of its size
  fmapStretch([...lay.at.values()], lay.w, lay.h, FMAP.space, () => false, 0.6);
  for (const n of shown) { const q = lay.at.get(n.id); n.w = q.w; n.h = q.h; fmapFill(n); }
  FMAP.bounds = { x0: 0, y0: 0, x1: lay.w, y1: lay.h };

  const colors = groupColors(folders.map((f) => f.id));
  const tint = (id) => { const c = colors[id]; return c ? `--g-bg:${c[0]};--g-line:${c[1]};--g-ink:${c[2]};` : ""; };
  const html = shown.map((n) => { const at = lay.at.get(n.id); return fmapFolderHtml(n, at.x, at.y, tint(n.id), card); }).join("");
  MAP.view = MAP.views.map || null;
  box.innerHTML = `<div class="map-stage fmap">
      <div class="map-world">${html}</div>
      <div class="map-help">${shown.reduce((t, n) => t + n.total, 0)} papers in ${shown.length} folders${hiding.length ? ` (${hiding.length} hidden)` : ""} · drag to pan, wheel to zoom · drag the selected paper onto a folder to move it there, or hold it over another paper to stack them · the folders keep their places; ↻ arranges them anew</div>
      <div class="map-zoom"><button data-z="in" title="Zoom in">+</button><button data-z="fit" title="Show all">⤢</button><button data-z="out" title="Zoom out">−</button><button data-z="pack" title="Arrange the folders anew, packed as tightly as possible">↻</button></div>
    </div>`;
  fitMapTitles();
  fmapFitNames();
  markPreviewed();
  if (!MAP.view) mapFit();
  else mapApplyView();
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
  return document.elementsFromPoint(x, y).find((el) => el.matches?.("#lib-body .fmap-folder")) || null;
}
// held this long over another card, the carried paper is stacked with it when released (before that,
// and anywhere else, the folder under the pointer is the target, as usual)
const FMAP_STACK_HOLD = 600;
function fmapCardAt(x, y, except) {
  return document.elementsFromPoint(x, y).find((el) => el !== except && el.matches?.("#lib-body .map-card")) || null;
}

function fmapCarryMove(d, e) {
  if (!d.ghost) {
    const r = d.card.getBoundingClientRect();
    d.dx = e.clientX - r.left; d.dy = e.clientY - r.top;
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
  if (over !== d.over) {                         // another card (or none): the hold starts again
    clearTimeout(d.holdTimer);
    d.over?.classList.remove("stack-drop");
    d.ghost.classList.remove("stacking");
    d.over = over;
    d.armed = false;
    if (over) d.holdTimer = setTimeout(() => {
      if (d.over !== over || !d.ghost) return;
      d.armed = true;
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
  d.over?.classList.remove("stack-drop");
  d.ghost?.remove();
  d.card.classList.remove("carried");
  $("#lib-body .map-stage")?.classList.remove("carrying");
  d.target?.classList.remove("drop");
  const key = d.card.dataset.key, sid = d.card.dataset.stack || null;
  if (d.armed && d.over) {                       // held over a card: stacked with it
    if (await stackOnto({ key, sid }, { key: d.over.dataset.key, stack: d.over.dataset.stack })) toast("Stacked.", 1500);
    return;
  }
  if (!d.target) return;
  const to = d.target.dataset.folder;
  const p = LIB.data.papers.find((x) => x.key === key);
  const known = new Set(LIB.data.folders.map((f) => f.id));
  if (!p || (known.has(p.folder) ? p.folder : "") === to) return;            // dropped on its own folder
  if (sid) {                                     // a stack: all its papers move
    try { await patchPapers(stackKeys(sid, p.folder), { folder: to }); toast(`Moved the stack to ${to ? to.split("/").join(" / ") : "Unsorted"}`, 2000); } catch (err) { toast(err.message, 4000); }
    await renderLibrary();
    if (LIB.previewStack === sid) previewStack(sid);
    return;
  }
  // shown moved at once, from what the page already knows; the file is moved meanwhile, and the
  // library is not read again for it (reading it takes a second or more). Undone if the move fails.
  const was = { folder: p.folder, path: p.path };
  const redraw = () => {
    if (LIB.view === "map") renderFolderMap();
    if (LIB.previewKey === key) previewLibraryPaper(key);                   // its folder in the side panel
  };
  p.folder = to;
  if (p.path) p.path = (to ? to + "/" : "") + p.path.split("/").pop();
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
