// Connections: every saved paper as a card on a 2D map. Papers that cite each other are pulled together,
// and the more often one cites the other (in-text citations, "Cited 3× in this paper"), the stronger
// and shorter the link. Lines show the links. Drag the background to pan, the wheel zooms, cards can be
// moved, a click opens the paper.

const MAP = {
  pos: new Map(),          // key -> {x, y}: kept between renders, so the map stays put
  view: null,              // {x, y, k}: pan and zoom of the view shown
  views: {},               // view name -> its pan and zoom (Map and Connections each keep theirs)
  graph: null,
  pollTimer: null,
};

const MAP_CARD = { l: { w: 150, h: 128 }, s: { w: 110, h: 98 } };      // both sizes show the teaser

function mapHash(s) { return [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 17); }

// force layout that forms clusters (LinLog, Noack 2007, as used by ForceAtlas2): every link pulls its
// two papers together, the more often one cites the other the harder; papers that do not cite each
// other push apart, also from far away. Groups of papers that cite each other therefore gather in
// clusters with space between them. The push grows with how many links the two papers have, so a
// paper cited by almost everything (NeRF, say) does not glue all clusters into one. A weak pull to
// the centre keeps unconnected papers and clusters on the map. The scale adapts to the library.
const MAP_FORCES = { attract: 1, push: 5, spacing: 2.2, gravity: 0.1, rim: 1.6, allPairs: false };

function mapLayout(all, edges, iterations) {
  const has = new Set(edges.flatMap((e) => [e.a, e.b]));
  const nodes = all.filter((d) => has.has(d.key));
  const loose = all.filter((d) => !has.has(d.key));
  mapSimulate(nodes, edges, iterations);
  mapUnoverlap(nodes);
  mapPlaceLoose(nodes, loose);
}

// papers without a link to any other paper in the library: in rows under the map
function mapPlaceLoose(nodes, loose) {
  MAP.looseLabel = null;
  if (!loose.length) return;
  let x0 = 0, x1 = 0, y1 = 0;
  if (nodes.length) {
    x0 = Math.min(...nodes.map((d) => d.x - d.w / 2)); x1 = Math.max(...nodes.map((d) => d.x + d.w / 2));
    y1 = Math.max(...nodes.map((d) => d.y + d.h / 2));
  }
  const w = loose[0].w + 14, h = loose[0].h + 14;
  const perRow = Math.max(1, Math.min(loose.length, Math.floor(Math.max(x1 - x0, w * 6) / w)));
  const rowW = perRow * w, left = (x0 + x1) / 2 - rowW / 2, top = y1 + 140;
  loose.sort((a, b) => a.key.localeCompare(b.key)).forEach((d, i) => {
    d.x = left + (i % perRow) * w + w / 2;
    d.y = top + Math.floor(i / perRow) * h + h / 2;
  });
  MAP.looseLabel = { x: left, y: top - 30, n: loose.length };
}

function mapSimulate(nodes, edges, iterations) {
  const n = nodes.length;
  if (!n) return;
  const P = MAP_FORCES;
  const idx = new Map(nodes.map((d, i) => [d.key, i]));
  const W = nodes[0].w + 22, H = nodes[0].h + 22, unit = Math.max(W, H);
  const mass = new Float64Array(n).fill(1);
  const springs = [];
  const linked = new Set();
  for (const e of edges) {
    const a = idx.get(e.a), b = idx.get(e.b);
    if (a == null || b == null || a === b) continue;
    const s = Math.log2(1 + e.w);                      // 0.5 -> 0.6, 1 -> 1, 3 -> 2, 7 -> 3
    springs.push({ a, b, s });
    mass[a] += s; mass[b] += s;
    linked.add(a < b ? a * n + b : b * n + a);
  }
  const total = mass.reduce((x, v) => x + v, 0);
  // balance: linked papers end up about `spacing` cards apart on average
  const R = P.push * P.attract * P.spacing * unit / total;
  const rim = P.rim * unit * Math.sqrt(n);      // about the radius the cards need, with room between clusters
  const X = new Float64Array(n), Y = new Float64Array(n);
  nodes.forEach((d, i) => { X[i] = d.x; Y[i] = d.y; });
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    const fx = new Float64Array(n), fy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = X[i] - X[j], dy = Y[i] - Y[j];
        if (!dx && !dy) { dx = (i - j) * 0.1; dy = 0.1; }
        const d = Math.sqrt(dx * dx + dy * dy);
        const isLinked = linked.has(i * n + j);
        let f = isLinked && !P.allPairs ? 0 : R * mass[i] * mass[j] / d;       // push apart
        const ox = W - Math.abs(dx), oy = H - Math.abs(dy);
        if (ox > 0 && oy > 0) f += R * mass[i] * mass[j] / unit * 6 * Math.min(ox, oy) / unit + 0.5;   // overlap
        f /= d;
        fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
      }
    }
    for (const s of springs) {          // pull together: the same strength at any distance (LinLog)
      const dx = X[s.b] - X[s.a], dy = Y[s.b] - Y[s.a], d = Math.sqrt(dx * dx + dy * dy) || 1;
      if (d < unit * 1.05) continue;
      const f = P.attract * s.s / d;
      fx[s.a] += dx * f; fy[s.a] += dy * f; fx[s.b] -= dx * f; fy[s.b] -= dy * f;
    }
    const max = unit * (0.5 * cool + 0.02);
    for (let i = 0; i < n; i++) {
      if (nodes[i].pinned) continue;
      // the pull to the centre grows beyond the rim, so papers without links stay near the rest
      const r = Math.sqrt(X[i] * X[i] + Y[i] * Y[i]) || 1;
      const g = P.gravity * mass[i] * Math.max(1, (r / rim) ** 2);
      fx[i] -= g * X[i] / r; fy[i] -= g * Y[i] / r;
      // heavier papers (many links) move less per step, so hubs don't jitter
      let sx = fx[i] / mass[i] * unit * 0.4, sy = fy[i] / mass[i] * unit * 0.4;
      const step = Math.sqrt(sx * sx + sy * sy);
      if (step > max) { sx *= max / step; sy *= max / step; }
      X[i] += sx; Y[i] += sy;
    }
  }
  nodes.forEach((d, i) => { d.x = X[i]; d.y = Y[i]; });
}

// last: nudge cards that still overlap apart, along the shorter way, until none do (or close to it)
function mapUnoverlap(nodes) {
  const gap = 10;
  for (let pass = 0; pass < 200; pass++) {
    let moved = false;
    const order = nodes.map((d, i) => i).sort((a, b) => nodes[a].x - nodes[b].x);
    for (let oi = 0; oi < order.length; oi++) {
      const a = nodes[order[oi]];
      for (let oj = oi + 1; oj < order.length; oj++) {
        const b = nodes[order[oj]];
        if (b.x - a.x >= (a.w + b.w) / 2 + gap) break;            // sorted by x: no more overlaps for a
        const ox = (a.w + b.w) / 2 + gap - Math.abs(b.x - a.x), oy = (a.h + b.h) / 2 + gap - Math.abs(b.y - a.y);
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const pa = a.pinned ? 0 : b.pinned ? 1 : 0.5, pb = 1 - pa;
        if (ox < oy) {
          const s = b.x >= a.x ? 1 : -1;
          a.x -= s * ox * pa; b.x += s * ox * pb;
        } else {
          const s = b.y >= a.y ? 1 : -1;
          a.y -= s * oy * pa; b.y += s * oy * pb;
        }
      }
    }
    if (!moved) break;
  }
}

async function renderMap() {
  const box = $("#lib-body");
  clearTimeout(MAP.pollTimer);
  if (!box.querySelector(".map-stage")) box.innerHTML = `<p class="lib-empty">Drawing the citation map…</p>`;
  let g;
  try { g = await (await fetch("/api/library-graph")).json(); } catch { box.innerHTML = `<p class="lib-empty">Could not read the library.</p>`; return; }
  if (LIB.view !== "connections") return;
  MAP.graph = g;
  MAP.view = MAP.views.connections || null;
  const size = MAP_CARD[LIB.size] || MAP_CARD.l;
  const colors = groupColors(LIB.data.folders.map((f) => f.id));
  const known = new Set(LIB.data.folders.map((f) => f.id));
  const nodes = g.papers.map((p) => {
    let at = MAP.pos.get(p.key);
    if (!at) {           // a new paper: next to a paper it is linked to, else somewhere around the middle
      const e = g.edges.find((x) => (x.a === p.key && MAP.pos.has(x.b)) || (x.b === p.key && MAP.pos.has(x.a)));
      const near = e && MAP.pos.get(e.a === p.key ? e.b : e.a);
      const h = mapHash(p.key), ang = (h % 3600) / 3600 * Math.PI * 2, r = near ? 160 : 200 + (h % 997);
      at = { x: (near?.x || 0) + Math.cos(ang) * r, y: (near?.y || 0) + Math.sin(ang) * r, fresh: true };
    }
    return { key: p.key, p, x: at.x, y: at.y, w: size.w, h: size.h, fresh: at.fresh };
  });
  const fresh = nodes.some((d) => d.fresh) || MAP.sizeWas !== LIB.size;
  if (MAP.sizeWas !== LIB.size) MAP.pos.clear();
  MAP.sizeWas = LIB.size;
  if (fresh) mapLayout(nodes, g.edges, MAP.pos.size ? 250 : 700);
  nodes.forEach((d) => MAP.pos.set(d.key, { x: d.x, y: d.y }));

  const byKey = new Map(nodes.map((d) => [d.key, d]));
  const title = (k) => byKey.get(k)?.p.title || "";
  const lines = g.edges.map((e, i) => {
    const desc = e.cites.map((c) => `${shortTitle(title(c.from))} cites ${shortTitle(title(c.to))}${c.n ? ` ${c.n}×` : " (bibliography only)"}`).join("\n");
    const sw = Math.min(7, 0.8 + 1.3 * Math.log2(1 + e.w));
    return `<line data-i="${i}" data-a="${esc(e.a)}" data-b="${esc(e.b)}" stroke-width="${sw.toFixed(1)}"><title>${esc(desc)}</title></line>`;
  }).join("");
  const cards = nodes.map((d) => {
    const p = d.p, folder = known.has(p.folder) ? p.folder : "", c = colors[folder];
    const tint = c ? `--g-bg:${c[0]};--g-line:${c[1]};--g-ink:${c[2]};` : "";
    return `<div class="map-card" data-key="${esc(p.key)}" style="${tint}width:${d.w}px" title="${esc(p.title)}${folder ? "\n" + esc(folder.split("/").join(" / ")) : ""}">
      <div class="map-teaser">${p.teaser ? `<img src="/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}" alt="" loading="lazy" draggable="false">` : ""}</div>
      <div class="lib-title">${venueTag(p)}${cardYear(p)}<span class="lib-t">${esc(shortTitle(p.title))}</span></div>
    </div>`;
  }).join("");
  const legend = [...LIB.data.folders.map((f) => f.id), ""].filter((id) => g.papers.some((p) => (known.has(p.folder) ? p.folder : "") === id))
    .map((id) => { const c = colors[id]; return `<span class="map-chip" data-folder="${esc(id)}" style="${c ? `--g-bg:${c[0]};--g-line:${c[1]};--g-ink:${c[2]}` : ""}">${esc(id.split("/").join(" / ") || "Unsorted")}</span>`; }).join("");
  box.innerHTML = `<div class="map-stage">
      <div class="map-world"><svg class="map-lines" width="1" height="1" overflow="visible">${lines}</svg>${cards}${MAP.looseLabel ? `<div class="map-loose" style="transform:translate(${MAP.looseLabel.x}px,${MAP.looseLabel.y}px)">Not linked to other papers in the library (${MAP.looseLabel.n})</div>` : ""}</div>
      <div class="map-legend">${legend}</div>
      <div class="map-help">${g.edges.length} citation link${g.edges.length === 1 ? "" : "s"}${g.pending ? ` · reading the references of ${g.pending} paper${g.pending === 1 ? "" : "s"}…` : ""} · drag to pan, wheel to zoom, hover a card for its links</div>
      <div class="map-zoom"><button data-z="in" title="Zoom in">+</button><button data-z="fit" title="Show all">⤢</button><button data-z="out" title="Zoom out">−</button></div>
    </div>`;
  fitMapTitles();
  mapPlace();
  markPreviewed();
  if (!MAP.view) mapFit();
  else mapApplyView();
  MAP.sig = mapSig(g);
  if (g.pending) MAP.pollTimer = setTimeout(mapPoll, 3000);
}

function mapSig(g) { return `${g.papers.length}/${g.edges.length}/${g.edges.reduce((s, e) => s + e.w, 0)}/${g.pending}`; }

// while references are still being read: look again now and then, and redraw only if something changed
async function mapPoll() {
  if (LIB.page !== "library" || LIB.view !== "connections") return;
  let g;
  try { g = await (await fetch("/api/library-graph")).json(); } catch { return; }
  if (mapSig(g) !== MAP.sig && !MAP.dragging) { renderMap(); return; }
  if (g.pending) MAP.pollTimer = setTimeout(mapPoll, 3000);
}

function mapNodes() { return [...$("#lib-body").querySelectorAll(".map-card")]; }

// cards and lines at their positions (world coordinates)
function mapPlace() {
  const box = $("#lib-body");
  for (const el of mapNodes()) {
    const at = MAP.pos.get(el.dataset.key);
    el.style.transform = `translate(${at.x - el.offsetWidth / 2}px, ${at.y - el.offsetHeight / 2}px)`;
  }
  for (const ln of box.querySelectorAll(".map-lines line")) {
    const a = MAP.pos.get(ln.dataset.a), b = MAP.pos.get(ln.dataset.b);
    ln.setAttribute("x1", a.x); ln.setAttribute("y1", a.y); ln.setAttribute("x2", b.x); ln.setAttribute("y2", b.y);
  }
}

function mapApplyView() {
  const w = $("#lib-body .map-world");
  if (!w) return;
  w.style.transform = `translate(${MAP.view.x}px, ${MAP.view.y}px) scale(${MAP.view.k})`;
  w.style.setProperty("--k", MAP.view.k);            // for what keeps its size on screen (a folder's resize edges)
}

function mapFit() {
  const stage = $("#lib-body .map-stage");
  if (!stage) return;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, pad = 120;
  if (LIB.view === "map") {
    if (!FMAP.bounds) return;
    ({ x0, y0, x1, y1 } = FMAP.bounds);
    pad = 40;
  } else {
    if (!MAP.pos.size) return;
    for (const { x, y } of MAP.pos.values()) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  }
  const W = stage.clientWidth, H = stage.clientHeight;
  const k = Math.min(1.2, W / (x1 - x0 + 2 * pad), H / (y1 - y0 + 2 * pad));
  MAP.view = MAP.views[LIB.view] = { k, x: W / 2 - k * (x0 + x1) / 2, y: H / 2 - k * (y0 + y1) / 2 };
  mapApplyView();
}

function mapZoomAt(factor, cx, cy) {
  const v = MAP.view, k = Math.min(3, Math.max(0.08, v.k * factor));
  v.x = cx - (cx - v.x) * k / v.k; v.y = cy - (cy - v.y) * k / v.k; v.k = k;
  mapApplyView();
}

// hovering a card: its links and linked papers stand out, the rest fades
function mapHighlight(key) {
  const box = $("#lib-body");
  const stage = box.querySelector(".map-stage");
  if (!stage) return;
  stage.classList.toggle("focus", !!key);
  box.querySelectorAll(".map-card.hot, .map-lines line.hot").forEach((x) => x.classList.remove("hot"));
  if (!key) return;
  const linked = new Set([key]);
  box.querySelectorAll(`.map-lines line[data-a="${CSS.escape(key)}"], .map-lines line[data-b="${CSS.escape(key)}"]`).forEach((ln) => {
    ln.classList.add("hot"); linked.add(ln.dataset.a); linked.add(ln.dataset.b);
  });
  mapNodes().forEach((el) => el.classList.toggle("hot", linked.has(el.dataset.key)));
}

function setupMap() {
  const box = $("#lib-body");
  let drag = null;
  fmapSetupFolders(box);
  box.addEventListener("pointerdown", (e) => {
    // a folder's name being edited is saved by a click anywhere else (the map keeps the focus where it
    // is, so it is let go of here)
    const editing = document.activeElement;
    if (editing?.matches?.(".fmap-rename") && !e.target.closest?.(".fmap-rename")) editing.blur();
    const stage = e.target.closest?.(".map-stage");
    if (!stage || e.button !== 0 || e.target.closest(".map-zoom, .map-legend, .fmap-acts, .fmap-act, .fmap-rename")) return;
    const card = e.target.closest(".map-card");
    MAP.dragging = true;
    // Map: a folder's top bar moves the folder, its bottom-right corner resizes it (a folder under others
    // is moved by the tag with its name); dragging anywhere else, its title too, pans the map
    const grip = LIB.view === "map" && e.target.closest(".fmap-rs, .fmap-under-tag, .fmap-bar");
    const folder = grip && (grip.closest(".fmap-folder") || box.querySelector(`.fmap-folder[data-folder="${CSS.escape(grip.dataset.folder)}"]`));
    if (folder) {
      drag = { folder, mode: grip.dataset.rs || "move", x: e.clientX, y: e.clientY, moved: false };
      stage.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    // the cards stay where they are: dragging from a card pans the map, like dragging the background.
    // On the Map, the paper shown in the side panel is carried instead (to drop it on a folder).
    const carry = LIB.view === "map" && card && card.dataset.key === LIB.previewKey && $("#panel").classList.contains("open");
    drag = { card, carry, x: e.clientX, y: e.clientY, moved: false, start: { x: MAP.view.x, y: MAP.view.y } };
    stage.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener("pointermove", (e) => {
    if (!drag) {
      if (LIB.view !== "connections") return;            // only Connections has links to show
      const card = e.target.closest?.(".map-card");
      const key = card?.dataset.key || null;
      if (key !== MAP.hover) { MAP.hover = key; mapHighlight(key); }
      return;
    }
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
    if (d.folder && d.moved) { fmapArrangeEnd(d); return; }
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
    if (z.dataset.z === "pack") { fmapPackAnew(); return; }      // Map: all folders arranged anew
    if (z.dataset.z === "fit") mapFit();
    else mapZoomAt(z.dataset.z === "in" ? 1.3 : 1 / 1.3, stage.clientWidth / 2, stage.clientHeight / 2);
  });
  // hovering a folder in the legend: its papers stand out
  box.addEventListener("mouseover", (e) => {
    const chip = e.target.closest?.(".map-chip");
    const stage = box.querySelector(".map-stage");
    if (!stage) return;
    if (!chip) {                      // not on a legend chip (any more): back to what the pointer is on, if a card
      if (MAP.onChip) { MAP.onChip = false; mapHighlight(MAP.hover); }
      return;
    }
    MAP.onChip = true;
    stage.classList.add("focus");
    const known = new Set(LIB.data.folders.map((f) => f.id));
    mapNodes().forEach((el) => {
      const p = LIB.data.papers.find((x) => x.key === el.dataset.key);
      el.classList.toggle("hot", (known.has(p?.folder) ? p.folder : "") === chip.dataset.folder);
    });
  });
}

// map cards (Map and Connections): their titles have one size (style.css), a long one ends in "…";
// only the captions of the Map's tiles are fitted to their cells
function fitMapTitles() {
  fitTileTitles();
}

// a card's year, as two digits ('24), in front of its title
function cardYear(p) {
  return p.year ? `<b class="card-year">'${esc(String(p.year).slice(-2))}</b>` : "";
}

// Map, Tiles: a caption (tag, year, title) too wide for its cell is made smaller until it fits, down to
// 10 px; one too long even then keeps its size and ends in "…". Layout sizes, so the zoom does not matter.
function fitTileTitles() {
  const caps = [...document.querySelectorAll("#lib-body .map-card.tile:not(.no-img) .lib-title")];
  if (!caps.length) return;
  for (const c of caps) { c.style.fontSize = c.dataset.font || c.style.fontSize; c.dataset.font = c.style.fontSize; c.lastElementChild.style.flexShrink = "0"; }
  const need = caps.map((c) => [c.scrollWidth, c.clientWidth]);
  caps.forEach((c, i) => {
    const [want, room] = need[i], base = parseFloat(c.dataset.font);
    c.lastElementChild.style.flexShrink = "";
    if (want <= room) return;
    const fit = base * (room - 12) / Math.max(1, want - 12) * 0.97;     // 12: the padding, which stays
    if (fit >= 10) c.style.fontSize = fit.toFixed(1) + "px";
  });
}
