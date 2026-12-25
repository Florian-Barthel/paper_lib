// The Sorted view: every paper (a stack: one) a square tile on one grid that fills the screen, alike papers next
// to each other: by text (title and abstract read alike) or by image (the teasers' colours and what they show).
// The server makes the grid (textsort.py, imagesort.py: features, then Fast Linear Assignment Sorting); it is
// panned and zoomed like the Map (libmap.js).
"use strict";

const SORT = {
  S: 120,          // a tile's pitch (px, on the plane): tile and the line between tiles
  gap: 2,          // the line between tiles
  grid: null,      // {cols, rows, cells}: from the server, for the tiles in `want`
  want: null,      // the tiles the grid is for (their keys, as sent)
  drawn: null,     // the grid drawn last (another one is shown whole)
  bounds: null,    // the plane's extent (for ⤢)
  seq: 0,
  // sorted by "text" or "image" (kept in the browser)
  by: (() => { try { return localStorage.getItem("paper-map-sort-by") === "image" ? "image" : "text"; } catch { return "text"; } })(),
  poll: null,
};

// the tiles: the papers of the folders shown (Visible groups), a stack as one (its newest paper on top)
function sortedCards() {
  const { papers, folders } = LIB.data;
  const known = new Set(folders.map((f) => f.id));
  const shown = papers.filter((p) => !groupHidden(known.has(p.folder) ? p.folder : ""));
  return stackItems([...shown].sort(libByDate)).map((it) => (it.stack ? { ...it.papers[0], stackId: it.stack, stackPapers: it.papers } : it.paper));
}
const sortedKeys = (cards) => cards.map((c) => (c.stackId ? c.stackPapers.map((x) => x.key) : [c.key]));

async function renderSorted() {
  const box = $("#lib-body");
  const my = ++SORT.seq;
  let cards = sortedCards();
  if (!cards.length) {
    box.innerHTML = `<p class="lib-empty">${LIB.data.papers.length ? "All folders are hidden. Choose some with <b>Visible groups</b> in the top bar." : "No papers yet."}</p>`;
    return;
  }
  clearTimeout(SORT.poll);
  const by = SORT.by;
  let want = by + JSON.stringify(sortedKeys(cards));
  if (SORT.grid && SORT.want === want) { drawSorted(cards); return; }      // the same tiles: the same grid
  const what = by === "image" ? "their images (colours and content)" : "their titles and abstracts";
  sortedStatus(`Sorting ${cards.length} papers by ${what}…`);
  if (by === "text") {
    try {
      const ready = await (await fetch("/api/library-sorted/ready")).json();
      if (!ready.model && my === SORT.seq) sortedStatus(`Sorting ${cards.length} papers by ${what}… The text model is downloaded first (30 MB, once).`);
    } catch { /* asked below */ }
  }
  // the screen's shape: the grid gets it, so that it fills the screen
  const stage = box.querySelector(".map-stage.sorted");
  const aspect = (stage?.clientWidth || box.clientWidth || innerWidth) / (stage?.clientHeight || Math.max(200, innerHeight - 56));
  let grid;
  try {
    const r = await fetch("/api/library-sorted", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: sortedKeys(cards), aspect, by }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `error ${r.status}`);
    grid = await r.json();
  } catch (e) {
    if (my === SORT.seq && LIB.view === "sorted") sortedStatus(`Could not sort the papers: ${e.message}`, true);
    return;
  }
  if (my !== SORT.seq || LIB.view !== "sorted" || !LIB.data) return;       // a newer one is on its way, or another view
  // by image, the first time: the images are being read (in the background); asked again in a moment
  if (grid.working) {
    const { done, total } = grid.working;
    sortedStatus(done ? `Reading the images of ${total} papers (only once)… ${done} of ${total}`
      : `Reading the images of ${total} papers (only once; the image model may be downloaded first, 89 MB)…`);
    SORT.poll = setTimeout(() => { if (my === SORT.seq && LIB.view === "sorted" && LIB.page === "library") renderSorted(); }, 1000);
    return;
  }
  SORT.grid = grid;
  SORT.want = want;
  cards = sortedCards();
  if (SORT.by + JSON.stringify(sortedKeys(cards)) !== want) { renderSorted(); return; }   // changed meanwhile
  drawSorted(cards);
}

function drawSorted(cards) {
  const box = $("#lib-body");
  const { cols, rows, cells } = SORT.grid, S = SORT.S, g = SORT.gap;
  const folders = LIB.data.folders, known = new Set(folders.map((f) => f.id));
  const colors = groupColors(folders.map((f) => f.id));
  let html = "";
  cells.forEach((i, c) => {
    const p = i >= 0 && cards[i];
    if (!p) return;
    const f = known.has(p.folder) ? p.folder : "", col = colors[f];
    const tint = col ? `--g-bg:${col[0]};--g-line:${col[1]};--g-ink:${col[2]};` : "";
    const named = p.stackId && LIB.data?.stacks?.[p.stackId];
    html += `<div class="map-card stile${p.teaser ? "" : " no-img"}${fmapStackAttrs(p)}" data-key="${esc(p.key)}" style="${tint}transform:translate(${(c % cols) * S}px,${Math.floor(c / cols) * S}px);width:${S - g}px;height:${S - g}px" title="${fmapTip(p)}${f ? "\n" + esc(f.split("/").join(" / ")) : ""}">
      ${p.teaser ? `<img src="${teaserUrl(p)}" alt="" loading="lazy" draggable="false">` : ""}${fmapBadge(p)}
      <div class="lib-title">${named ? "" : venueTag(p) + cardYear(p)}<span class="lib-t">${esc(shortTitle(fmapTitle(p)))}</span></div>
    </div>`;
  });
  SORT.bounds = { x0: 0, y0: 0, x1: cols * S - g, y1: rows * S - g };
  const world = box.querySelector(".map-stage.sorted .map-world");
  const fresh = SORT.drawn !== SORT.grid;
  if (world) world.innerHTML = html;
  else {
    box.innerHTML = `<div class="map-stage sorted">
      <div class="map-world">${html}</div>
      <label class="map-search" title="Search the whole library: title, authors, conference and abstract (${MOD}F). The tiles that do not match fade.">
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        <input id="map-q" type="search" placeholder="Search title, authors, abstract…" autocomplete="off" spellcheck="false" value="${esc(FL.q)}">
        <span id="map-q-n"></span>
      </label>
      <div class="seg sort-by" title="Sort the tiles by text or by image"><button data-by="text" title="Papers whose titles and abstracts read alike next to each other">Text</button><button data-by="image" title="Papers whose images look alike next to each other: their colours and what they show">Image</button></div>
      <div class="sort-status" hidden></div>
      <div class="map-help">${cards.length} papers · drag to pan, wheel to zoom · click a tile for its paper, double-click to open it</div>
      <div class="map-zoom"><button data-z="in" title="Zoom in">+</button><button data-z="fit" title="Show all">⤢</button><button data-z="out" title="Zoom out">−</button></div>
    </div>`;
    MAP.view = fresh ? null : MAP.views.sorted || null;
  }
  SORT.drawn = SORT.grid;
  box.querySelectorAll(".sort-by button").forEach((b) => b.classList.toggle("on", b.dataset.by === SORT.by));
  sortedStatus("");
  mapApplySearch();
  markPreviewed();
  if (!MAP.view || fresh) mapFit();
  else mapApplyView();
}

// zoomed in so far that a tile is large on the screen: the whole teaser, and the title below it
function sortedZoomed() {
  const stage = $("#lib-body .map-stage.sorted");
  if (stage && MAP.view) stage.classList.toggle("near", MAP.view.k * SORT.S >= 150);
}

// what the view is doing: over the grid while there is one (it stays until the new one is drawn), else in its place
function sortedStatus(text, error = false) {
  const box = $("#lib-body");
  const st = box.querySelector(".map-stage.sorted .sort-status");
  if (st) { st.hidden = !text; st.textContent = text; st.classList.toggle("error", error); return; }
  if (text) box.innerHTML = `<p class="lib-empty">${esc(text)}</p>`;
}

// Text / Image
function setupSorted() {
  $("#lib-body").addEventListener("click", (e) => {
    const b = e.target.closest?.(".sort-by button");
    if (!b || b.dataset.by === SORT.by) return;
    SORT.by = b.dataset.by;
    try { localStorage.setItem("paper-map-sort-by", SORT.by); } catch { /* private */ }
    $("#lib-body").querySelectorAll(".sort-by button").forEach((x) => x.classList.toggle("on", x.dataset.by === SORT.by));
    renderSorted();
  });
}
