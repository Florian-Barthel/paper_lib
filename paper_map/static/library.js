// Library and Settings pages. The library lists every paper you added (kept in the library folder
// chosen in Settings, ideally a cloud folder), grouped in your folders. Uses the globals of app.js.
"use strict";

const LIB = {
  data: null, page: null,
  // how the papers are shown: a grid or the Map (kept in the browser); the cards have one size
  view: (() => { try { return localStorage.getItem("paper-map-lib-view") === "grid" ? "grid" : "map"; } catch { return "map"; } })(),
  size: "s",
  // the conference tags on the cards (CVPR'24): shown or not. Kept in the library (so another computer
  // has it too), off until switched on; taken from the library when it is first read
  venues: false,
  // Map: each folder's papers as a grid of image cells instead of cards
  tiles: (() => { try { return localStorage.getItem("paper-map-lib-tiles") === "on"; } catch { return false; } })(),
  // Map: edit mode, in which the folders can be moved, resized and deleted (off whenever the page is loaded)
  edit: false,
  // Ctrl is held: edit mode as long as it is
  ctrl: false,
  // stacks shown opened (all their papers) instead of as one card
  openStacks: new Set(),
};

const STACK_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M12 3.5l8.5 4.5-8.5 4.5L3.5 8z M3.5 12l8.5 4.5 8.5-4.5 M3.5 16l8.5 4.5 8.5-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;

// a folder's papers as cards, with the papers of one stack together: [{ paper }] or [{ stack, papers }]
// (newest first). A stack with only one paper in this folder is shown as that paper.
function stackItems(list) {
  const by = new Map();
  for (const p of list) if (p.stack) by.set(p.stack, [...(by.get(p.stack) || []), p]);
  const out = [], done = new Set();
  for (const p of list) {
    const m = p.stack && by.get(p.stack);
    if (!m || m.length < 2) { out.push({ paper: p }); continue; }
    if (done.has(p.stack)) continue;
    done.add(p.stack);
    out.push({ stack: p.stack, papers: m });
  }
  return out;
}
const stackName = (sid, papers) => LIB.data?.stacks?.[sid] || papers[0].title;
// newest publication first; within a year by the arXiv number (year and month of the preprint)
const libByDate = (a, b) => (b.year || 0) - (a.year || 0) || (b.arxiv || "").localeCompare(a.arxiv || "") || (b.added || 0) - (a.added || 0);

const TILES_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 4h16v16H4zM4 12h16M12 4v16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;

// the Tiles button: only on the Map
function paintTiles() {
  const b = $("#lib-tiles");
  if (!b) return;
  b.hidden = LIB.view !== "map";
  b.classList.toggle("on", LIB.tiles);
  b.innerHTML = `${TILES_SVG}<span>Tiles</span>`;
  b.setAttribute("aria-pressed", String(LIB.tiles));
  b.title = LIB.tiles ? "Show the papers as cards again" : "Show each folder's papers as a grid of cells, the teaser images as large as they fit";
}

const EDIT_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-4-4L4 16z M13.5 6.5l4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;

// the Edit button: only on the Map. Only in edit mode the folders can be moved, resized or deleted
function paintEdit() {
  const b = $("#lib-edit");
  if (!b) return;
  b.hidden = LIB.view !== "map";
  b.classList.toggle("on", LIB.edit);
  b.innerHTML = `${EDIT_SVG}<span>Edit</span>`;
  b.setAttribute("aria-pressed", String(LIB.edit));
  b.title = LIB.edit ? "Leave edit mode: the folders are fixed again" : "Edit mode: move, resize and delete the folders";
  $("#lib-body").classList.toggle("fmap-edit", (LIB.edit || LIB.ctrl) && LIB.view === "map");
}

const TAG_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 12.6V4.5A1.5 1.5 0 0 1 4.5 3h8.1a1.5 1.5 0 0 1 1.06.44l6.9 6.9a1.5 1.5 0 0 1 0 2.12l-8.1 8.1a1.5 1.5 0 0 1-2.12 0l-6.9-6.9A1.5 1.5 0 0 1 3 12.6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/></svg>`;

// the conference tags: the button's look, and the cards (a class on the library, so no redraw is needed)
function paintVenues() {
  const b = $("#lib-venues");
  if (!b) return;
  b.classList.toggle("on", LIB.venues);
  b.innerHTML = `${TAG_SVG}<span>Conferences</span>`;
  b.setAttribute("aria-pressed", String(LIB.venues));
  b.title = LIB.venues ? "Hide the conference tags (like CVPR'24) on the cards" : "Show the conference tags (like CVPR'24) on the cards";
  $("#lib-body").classList.toggle("no-venues", !LIB.venues);
  if (typeof fitMapTitles === "function") fitMapTitles();       // map cards: the titles get the room
}

// "A. One, B. Two, C. Three et al."
function authorLine(list) {
  if (!list || !list.length) return "";
  return list.length > 5 ? list.slice(0, 4).join(", ") + " et al." : list.join(", ");
}

// the view drawn on a plane you can pan and zoom
function isCanvasView() { return LIB.view === "map"; }

function applyLibView() {
  const box = $("#lib-body");
  box.classList.toggle("grid", LIB.view === "grid");
  box.classList.toggle("map", isCanvasView());
  box.closest(".lib-wrap")?.classList.add("wide");          // both views use the whole window
  if (LIB.view !== "grid") box.querySelectorAll(".lib-list").forEach((l) => { l.style.gridTemplateColumns = ""; });
  requestAnimationFrame(balanceRegions);
  ["l", "s"].forEach((z) => box.classList.toggle("size-" + z, LIB.size === z));
  $("#lib-view").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === LIB.view));
  if (typeof paintReadingFilter === "function") paintReadingFilter();
  paintFoldAll();
  paintTiles();
  paintEdit();
  paintGroupsButton();
}

// ---------------------------------------------------------------------------- pages
// show a page (called for the address: use goPage to go somewhere)
function showPage(name) {           // "library", "settings" or null (back to the paper / start)
  LIB.page = name;
  document.body.classList.toggle("page-open", !!name);
  document.body.classList.toggle("page-library", name === "library");
  if (name) { $("#empty").hidden = true; $("#empty").classList.remove("overlay"); }
  else if (!state.paper && !state.jobId) $("#empty").hidden = false;
  $("#library-page").hidden = name !== "library";
  $("#settings-page").hidden = name !== "settings";
  $("#btn-library").classList.toggle("on", name === "library");
  $("#btn-settings").classList.toggle("on", name === "settings");
  // on the library / settings: the way back to the paper that is open
  const title = state.paper?.title || $("#paper-title").textContent || "";
  $("#btn-to-paper").hidden = !(name && state.jobId);
  $("#to-paper-title").textContent = title || "paper";
  $("#btn-to-paper").title = title ? `Back to “${title}” (Esc)` : "Back to the paper (Esc)";
  $("#tooltip").hidden = true;
  if (name || LIB.previewKey) closePanel();     // a library paper's preview doesn't follow to the paper
  if (name === "library") renderLibrary();
  if (name === "settings") renderSettings();
}

// ---------------------------------------------------------------------------- library
const fmtDate = (t) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "");

// the name before a colon ("KISS-GS: 3D Gaussian Splatting ..." -> "KISS-GS"); the full title is the tooltip
function shortTitle(t) {
  const i = String(t || "").indexOf(":");
  return i > 0 ? t.slice(0, i).trim() : t;
}

// "CVPR'26": the conference with the short year (or only the year, if the venue is unknown)
function venueTag(p) {
  const yy = p.year ? "'" + String(p.year).slice(-2) : "";
  if (p.venue) return `<span class="venue" style="background:${venueColor(p.venue)}" title="${esc(p.venue + (p.year ? " " + p.year : ""))}">${esc(p.venue + yy)}</span>`;
  return p.year ? `<span class="venue none">${esc(String(p.year))}</span>` : "";
}

// grid view: inside each folder region, spread the cards over evenly filled rows (9 cards in a region
// with room for 8: 5 + 4, not 8 + 1); every card has the same fixed size
function balanceRegions() {
  if (typeof $ !== "function") return;          // the observer fires before app.js is loaded
  const box = $("#lib-body");
  if (!box || !box.classList.contains("grid")) return;
  const card = parseFloat(getComputedStyle(box).getPropertyValue("--lib-card")) || 210, gap = 12;
  box.querySelectorAll(".lib-folder").forEach((sec) => {
    const list = sec.querySelector(":scope > .lib-list");          // its own papers, not those of its sub-folders
    if (!list) return;
    const n = list.querySelectorAll(".lib-paper").length;
    if (!n) { list.style.gridTemplateColumns = ""; return; }
    const fit = Math.max(1, Math.floor((list.clientWidth + gap) / (card + gap)));
    const cols = Math.min(fit, Math.ceil(n / Math.ceil(n / fit)));
    list.style.gridTemplateColumns = `repeat(${cols}, ${card}px)`;
  });
}
new ResizeObserver(() => balanceRegions()).observe(document.documentElement);

// each folder gets its own colour: picked from the palette by its name (so it stays the same), the
// next free one if another folder already has it; Unsorted stays grey
// one colour per folder, all different: background, border and text colour. The list is ordered so
// that any first n colours are as different as they can be (each one is the light colour, of those a
// screen can show, farthest from all colours before it, and from the grey of Unsorted), so folders take
// them in order (sorted by name). Up to 16 folders the closest two differ by ΔE(OKLab) 0.04 or more.
const GROUP_COLORS = [
  ["#ffecc9", "#e2c387", "#70530b"], ["#adefd5", "#53d1a8", "#0a684e"], ["#f5cffd", "#db9cea", "#7b358b"], ["#bce5fe", "#7ac1eb", "#0b5f86"],
  ["#fed2ce", "#e9a29d", "#9a282b"], ["#dbe5ac", "#b3c15c", "#565f00"], ["#d8ffcf", "#9ddf8f", "#1f6a05"], ["#b2ffff", "#41e1e2", "#0d6566"],
  ["#fed7a8", "#e9a953", "#784e08"], ["#e4e0fe", "#beb6e7", "#5c42a3"], ["#d4e8d3", "#a4c5a3", "#086b16"], ["#dcfef0", "#a2ddc5", "#0a684e"],
  ["#a5f1f8", "#2bd2e0", "#0d646b"], ["#cff2fe", "#92cfe3", "#0d6277"], ["#f9fabf", "#d6d46c", "#5d5b0a"], ["#fedeeb", "#e5afc5", "#922961"],
  ["#ecdbc5", "#ceb38d", "#764f04"], ["#bafce2", "#62deb4", "#0a684e"], ["#c7f2c5", "#89d388", "#086b16"], ["#f3eab0", "#d4c359", "#655902"],
  ["#e4f1cd", "#b8ce91", "#4b6209"], ["#fecfe5", "#e89dc3", "#902a66"], ["#c0e7e7", "#82c5c6", "#0d6566"], ["#fde2d4", "#e2b6a0", "#8d3d00"],
  ["#f3f9de", "#cbd3a7", "#565f00"], ["#caf2e7", "#8ad2bf", "#046756"], ["#f8e8ff", "#d7bce2", "#77368f"], ["#ebd6ea", "#cdaacb", "#823181"],
  ["#f6e2bc", "#dab976", "#70530b"], ["#ffdafd", "#e5aae2", "#823181"], ["#abf6ea", "#3ed8c7", "#05665d"], ["#d2def6", "#a4b8de", "#2b51aa"],
];
// Each top-level folder keeps its colour (kept in the library: LIB.data.colors, a number per folder),
// so adding, renaming or removing a folder leaves the others' colours as they are. The first time, the
// colours are given as they always were (by name); after that a new folder gets the colour used least
// (the first of those). A folder inside another one has its parent's colour.
function groupColors(ids) {
  const out = {};
  const tops = [...new Set([...ids].map((id) => id.split("/")[0]))].sort((x, y) => x.localeCompare(y));
  const N = GROUP_COLORS.length;
  const kept = LIB.data?.colors || {};
  const first = !Object.keys(kept).length;
  const has = {};
  for (const id of tops) if (Number.isInteger(kept[id])) has[id] = kept[id] % N;
  tops.forEach((id, i) => {
    if (id in has) return;
    if (first) { has[id] = i % N; return; }
    const used = Array(N).fill(0);
    for (const v of Object.values(has)) used[v]++;
    has[id] = used.indexOf(Math.min(...used));
  });
  for (const id of ids) out[id] = GROUP_COLORS[has[id.split("/")[0]]];
  // what changed (a new folder, one that is gone) is kept in the library
  if (LIB.data && tops.length && (tops.some((id) => kept[id] !== has[id]) || Object.keys(kept).some((id) => !(id in has)))) {
    LIB.data.colors = has;
    fetch("/api/library-colors", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ colors: has }) }).catch(() => {});
  }
  return out;
}

// folders folded shut (kept in the browser, by folder id; "" is Unsorted)
LIB.collapsed = (() => { try { return new Set(JSON.parse(localStorage.getItem("paper-map-lib-collapsed") || "[]")); } catch { return new Set(); } })();
function saveCollapsed() {
  try { localStorage.setItem("paper-map-lib-collapsed", JSON.stringify([...LIB.collapsed])); } catch { /* private */ }
}
const FOLD_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M8 10l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// fold a folder shut or open (Alt+click: all folders at once)
function toggleFolder(sec, all) {
  const close = !sec.classList.contains("collapsed");
  const secs = all ? [...document.querySelectorAll("#lib-body .lib-folder")] : [sec];
  for (const x of secs) {
    x.classList.toggle("collapsed", close);
    x.querySelector(":scope > .lib-folder-head .lib-fold")?.setAttribute("aria-expanded", String(!close));
    if (close) LIB.collapsed.add(x.dataset.folder); else LIB.collapsed.delete(x.dataset.folder);
    renderCountsFor(x);
  }
  saveCollapsed();
  balanceRegions();
  paintFoldAll();
}

// the top bar's "Collapse all" / "Expand all": folds every folder shut if any is open, else opens them all
const FOLD_ALL_SVG = {
  close: `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 5l5 5 5-5M7 19l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  open: `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M7 9l5-5 5 5M7 15l5 5 5-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};
function paintFoldAll() {
  const b = $("#lib-fold-all");
  if (!b) return;
  const secs = document.querySelectorAll("#lib-body .lib-folder");
  b.hidden = isCanvasView() || !secs.length;
  const anyOpen = [...secs].some((x) => !x.classList.contains("collapsed"));
  b.dataset.close = anyOpen ? "1" : "";
  b.innerHTML = `${anyOpen ? FOLD_ALL_SVG.close : FOLD_ALL_SVG.open}<span>${anyOpen ? "Collapse all" : "Expand all"}</span>`;
  b.title = anyOpen ? "Fold all folders shut (only their names are shown)" : "Open all folders";
}
function foldAll() {
  const close = !!$("#lib-fold-all").dataset.close;
  // every folder, also those the reading-list filter hides at the moment
  if (close) [...(LIB.data?.folders || []).map((f) => f.id), ""].forEach((id) => LIB.collapsed.add(id));
  else LIB.collapsed.clear();
  document.querySelectorAll("#lib-body .lib-folder").forEach((x) => {
    x.classList.toggle("collapsed", close);
    x.querySelector(":scope > .lib-folder-head .lib-fold")?.setAttribute("aria-expanded", String(!close));
    renderCountsFor(x);
  });
  saveCollapsed();
  balanceRegions();
  paintFoldAll();
  if (!close) $("#library-page").scrollTop = 0;
}

async function renderLibrary() {
  const box = $("#lib-body");
  // never rebuild the list under the user's hands: a drag would lose its card (and be cancelled), a
  // rename or an open menu would close, a paper just moved on the Map would jump back while its file is
  // still being moved. Do it once they are done. (Asked before the library is read, and again once it
  // is: a drag may have begun while it was read.)
  const busy = () => LIB.dragging || LIB.moving || MAP.dragging || box.querySelector(".lib-paper.menu") || document.activeElement?.matches?.("#lib-body input.lib-folder-name, #lib-body input.lib-stack-name, #lib-body input.fmap-rename");
  const later = () => {
    LIB.renderLater = true;
    clearTimeout(LIB.laterTimer);
    if (!LIB.dragging) LIB.laterTimer = setTimeout(() => { if (LIB.page === "library") renderLibrary(); }, 1500);
  };
  if (busy()) { later(); return; }
  LIB.renderLater = false;
  let data;
  try {
    const r = await fetch("/api/library");
    data = await r.json();
  } catch {
    if (busy()) { later(); return; }
    box.innerHTML = `<p class="lib-empty">Could not read the library.</p>`;
    return;
  }
  if (busy()) { later(); return; }
  LIB.data = data;
  const { papers, folders, root } = LIB.data;
  // the conference tags as the library keeps them (read once per library, so a read that was on its way
  // while the switch was used does not switch it back)
  if (LIB.venuesRoot !== root) {
    if (LIB.venuesRoot !== undefined || !LIB.venuesSet) LIB.venues = !!data.venues;
    LIB.venuesRoot = root;
    paintVenues();
  }
  applyLibView();
  // venue and authors of papers saved before they were kept are being found: show them when ready
  clearTimeout(LIB.pendingTimer);
  if (LIB.data.pending && (LIB.pendingTries = (LIB.pendingTries || 0) + 1) < 20) {
    LIB.pendingTimer = setTimeout(() => { if (LIB.page === "library") renderLibrary(); }, 4000);
  } else if (!LIB.data.pending) LIB.pendingTries = 0;
  $("#lib-count").textContent = papers.length === 1 ? "1 paper" : `${papers.length} papers`;
  $("#lib-root").textContent = root;
  if (LIB.view === "map" && papers.length) { renderFolderMap(); return; }
  if (!papers.length && !folders.length) {
    box.innerHTML = `<p class="lib-empty">No papers yet. Add one with <b>Add paper</b> (a PDF, an arXiv ID or a link) or drop PDFs here; every paper you open is saved here automatically.</p>`;
    return;
  }
  const known = new Set(folders.map((f) => f.id));
  const label = (id) => id.split("/").join(" / ");          // "Diffusion / Video": a folder inside a folder
  const groups = [...folders.map((f) => ({ id: f.id, name: f.name, parent: f.parent || "" })), { id: "", name: "Unsorted", parent: "" }];
  // newest publication first; within a year by the arXiv number (year and month of the preprint)
  const byDate = (a, b) => (b.year || 0) - (a.year || 0) || (b.arxiv || "").localeCompare(a.arxiv || "")
    || (b.added || 0) - (a.added || 0);
  const colors = groupColors(folders.map((f) => f.id));
  const tint = (id) => { const c = colors[id]; return c ? `--g-bg:${c[0]};--g-line:${c[1]};--g-ink:${c[2]};` : ""; };
  const options = (cur) => groups.map((g) => `<option value="${esc(g.id)}"${g.id === cur ? " selected" : ""}>${esc(g.id ? label(g.id) : g.name)}</option>`).join("");
  // the "Reading list" filter: only bookmarked papers, and only the folders that hold some
  paintReadingFilter();
  const reading = LIB.readingOnly && !isCanvasView();
  const visible = reading ? papers.filter((p) => p.reading) : papers;
  const folderOf = (p) => (known.has(p.folder) ? p.folder : "");
  // a folder holds its own papers and (below them) its sub-folders, each in a box of its own
  const own = (id) => visible.filter((p) => folderOf(p) === id);
  const total = (id) => (id ? visible.filter((p) => folderOf(p) === id || folderOf(p).startsWith(id + "/")).length : own("").length);
  // cards: a closed stack takes the room of one
  const cards = (id) => stackItems(own(id).sort(byDate)).reduce((s, it) => s + (it.stack && LIB.openStacks.has(it.stack) ? it.papers.length : 1), 0);
  const totalCards = (id) => (id ? groups.filter((g) => g.id === id || g.id.startsWith(id + "/")).reduce((s, g) => s + cards(g.id), 0) : cards(""));
  const subsOf = (id) => (id ? groups.filter((g) => g.parent === id && (!reading || total(g.id))) : []);
  const shown = groups.filter((g) => !g.parent && (!reading || total(g.id)));
  if (reading && !visible.length) {
    box.innerHTML = `<p class="lib-empty">Your reading list is empty. Put a paper on it with the bookmark on its card (or in its preview, the reader's top bar, or a cited paper's panel), or click <b>Reading list</b> again to see all papers.</p>`;
    return;
  }
  const paperRow = (p, inStack) => `
        <div class="lib-paper" draggable="true" data-key="${esc(p.key)}" title="Open${inStack ? " (drag it out of the stack onto its folder to take it out)" : ""}">
          <button class="lib-more" title="Options" aria-label="Options">⋯</button>
          <button class="lib-bm${p.reading ? " on" : ""}" title="${p.reading ? "On your reading list (click to take it off)" : "Put on your reading list"}" aria-label="Reading list">${BOOKMARK_SVG}</button>
          <div class="lib-teaser">${p.teaser ? `<img src="/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}" alt="" loading="lazy" draggable="false">` : `<span>No preview</span>`}</div>
          <div class="lib-info">
            <div class="lib-title" title="${esc(p.title)}">${venueTag(p)}<span class="lib-t">${esc(shortTitle(p.title))}</span></div>
            ${p.authors.length ? `<div class="lib-authors" title="${esc(p.authors.join(", "))}">${esc(authorLine(p.authors))}</div>` : ""}
            ${p.supp || p.notes || p.review ? `<div class="lib-meta">${p.supp ? `<span class="lib-supp" title="Supplementary material: ${esc(p.supp.name || "PDF")} (${p.supp.pages} page${p.supp.pages === 1 ? "" : "s"}), shown after the paper's last page">+ supp</span>` : ""}${[
              p.notes ? `${p.notes} note${p.notes === 1 ? "" : "s"}` : "",
              p.review ? `review: ${p.review} answer${p.review === 1 ? "" : "s"}` : "",
            ].filter(Boolean).map((t) => `<span>${esc(t)}</span>`).join(`<span class="dot">·</span>`)}</div>` : ""}
          </div>
          <div class="lib-actions">
            <button class="lib-supp-add" title="Attach a supplementary material PDF (or drop one on this paper)">${p.supp ? "Replace supplementary" : "Add supplementary material"}</button>
            ${p.supp ? `<button class="lib-supp-del" title="Remove the supplementary material (moved to the library's .trash folder)">Remove supplementary</button>` : ""}
            <select class="lib-move" title="Move to folder${inStack ? " (it leaves the stack)" : ""}">${options(known.has(p.folder) ? p.folder : "")}</select>
            ${inStack ? `<button class="lib-unstack-one" title="Show this paper on its own again">Take out of the stack</button>` : ""}
            <button class="lib-del" title="Remove from the library (moved to the library's .trash folder)">Remove</button>
          </div>
        </div>`;
  // papers stacked together (DINO, DINOv2, ...): one card, the newest paper's teaser on top; opened, the
  // stack shows all its papers in a frame with its name (which can be changed)
  const stackCard = (sid, ps) => {
    const top = ps[0], name = stackName(sid, ps);
    return `
        <div class="lib-paper lib-stack" draggable="true" data-key="${esc(top.key)}" data-stack="${esc(sid)}" data-n="${ps.length}" title="${esc(name)}: a stack of ${ps.length} papers (click to open it; drop a paper on it to add it)">
          <button class="lib-more" title="Options" aria-label="Options">⋯</button>
          <div class="lib-teaser">${top.teaser ? `<img src="/api/library/${esc(top.key)}/teaser?v=${esc(String(top.added || ""))}" alt="" loading="lazy" draggable="false">` : `<span>No preview</span>`}<span class="lib-stack-n" title="${ps.length} papers">${STACK_SVG}${ps.length}</span></div>
          <div class="lib-info">
            <div class="lib-title" title="${esc(name)}">${LIB.data?.stacks?.[sid] ? "" : venueTag(top)}<span class="lib-t">${esc(shortTitle(name))}</span></div>
            <div class="lib-authors" title="${esc(ps.map((p) => p.title).join("\n"))}">${esc(ps.slice(1).map((p) => shortTitle(p.title)).join(", "))}</div>
          </div>
          <div class="lib-actions">
            <button class="lib-stack-show">Show its ${ps.length} papers</button>
            <button class="lib-stack-rename">Rename the stack</button>
            <select class="lib-move" title="Move the whole stack to a folder">${options(known.has(top.folder) ? top.folder : "")}</select>
            <button class="lib-unstack" title="Show its papers on their own again (nothing is deleted)">Unstack</button>
          </div>
        </div>`;
  };
  const stackOpen = (sid, ps) => `
        <div class="lib-stack-group" data-stack="${esc(sid)}">
          <div class="lib-stack-head">
            ${STACK_SVG}
            <input class="lib-stack-name" data-stack="${esc(sid)}" value="${esc(LIB.data?.stacks?.[sid] || "")}" placeholder="${esc(ps[0].title)}" title="Rename the stack (empty: the newest paper's title)" maxlength="200">
            <span class="lib-stack-count">${ps.length} papers</span>
            <button class="lib-unstack" title="Show its papers on their own again (nothing is deleted)">Unstack</button>
            <button class="lib-stack-close" title="Close the stack (one card again)">Close</button>
          </div>
          <div class="lib-stack-cards">${ps.map((p) => paperRow(p, true)).join("")}</div>
        </div>`;
  const itemHtml = (it) => (!it.stack ? paperRow(it.paper) : LIB.openStacks.has(it.stack) ? stackOpen(it.stack, it.papers) : stackCard(it.stack, it.papers));
  const folderHtml = (g, sub) => {
    const list = own(g.id).sort(byDate);
    const subs = subsOf(g.id);
    // grid view: each folder is a region of the window, about as many cards wide as fits its papers
    // (with those of its sub-folders) in a wide rectangle (1 -> 1, 4 -> 3, 9 -> 5, 20 -> 7 columns)
    const n = totalCards(g.id);
    const cols = Math.max(1, Math.min(n, Math.ceil(Math.sqrt(n * 2))));
    const shut = LIB.collapsed.has(g.id);
    return `<section class="lib-folder${sub ? " lib-sub" : ""}${shut ? " collapsed" : ""}" data-folder="${esc(g.id)}" data-name="${esc(g.name)}" style="--cols:${cols};${sub ? "" : tint(g.id)}">
      <div class="lib-folder-head">
        <button class="lib-fold" aria-expanded="${!shut}" title="Fold this folder shut or open (Alt+click: all folders)">${FOLD_SVG}</button>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="currentColor" opacity=".8"/></svg>
        ${g.id ? `<input class="lib-folder-name" value="${esc(g.name)}" data-id="${esc(g.id)}" title="Rename this folder (renames it on disk too)" maxlength="80">` : `<span class="lib-folder-name">${esc(g.name)}</span>`}
        <span class="lib-folder-count" title="${shut && subs.length ? "Papers in this folder and its sub-folders" : "Papers in this folder"}">${shut && subs.length ? n : list.length}</span>
        ${g.id && !reading ? `<button class="lib-folder-add" data-id="${esc(g.id)}" title="New folder inside this one">＋</button>` : ""}
        ${g.id ? `<button class="lib-folder-del" data-id="${esc(g.id)}" title="Delete this folder (its papers and sub-folders move up one level)">×</button>` : ""}
      </div>
      ${list.length ? `<div class="lib-list">${stackItems(list).map(itemHtml).join("")}</div>` : subs.length ? "" : `<div class="lib-list"><div class="lib-drop-hint">Drag papers here</div></div>`}
      ${subs.length ? `<div class="lib-subs">${subs.map((x) => folderHtml(x, true)).join("")}</div>` : ""}
    </section>`;
  };
  box.innerHTML = shown.map((g) => folderHtml(g, false)).join("") + (reading ? "" : `<div class="lib-new-drop" title="Drop a paper here to put it in a new folder, or click to make an empty one"><b>＋ New folder</b><span>Drop a paper here</span></div>`);
  paintHiddenSections();
  balanceRegions();
  markPreviewed();
  paintFoldAll();
}

// a folder's count, after folding it: with its sub-folders' papers when shut (they are hidden then)
function renderCountsFor(sec) {
  const c = sec.querySelector(":scope > .lib-folder-head .lib-folder-count");
  if (!c) return;
  const count = (els) => [...els].reduce((s, x) => s + (+x.dataset.n || 1), 0);      // a closed stack: its papers
  const own = count(sec.querySelectorAll(":scope > .lib-list .lib-paper"));
  const all = count(sec.querySelectorAll(".lib-paper"));
  const hasSubs = !!sec.querySelector(":scope > .lib-subs");
  c.textContent = sec.classList.contains("collapsed") && hasSubs ? all : own;
}

// PDFs dropped on the library page are added to it without opening them (the server reads their
// title and Figure 1 in the background, so the list is refreshed again a few seconds later)
async function addToLibrary(files) {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) { toast("Please drop a PDF file.", 2500); return; }
  let added = 0, lastKnown = null;
  const failed = [], known = [];
  for (const [i, f] of pdfs.entries()) {
    toast(pdfs.length > 1 ? `Adding ${i + 1} of ${pdfs.length}: ${f.name}…` : `Adding ${f.name}…`);
    const fd = new FormData();
    fd.append("file", f);
    try {
      const r = await fetch("/api/jobs", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      if (d.new === false) { known.push(f.name); lastKnown = d.key; }
      else added++;
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  // one PDF that was in the library already: shown where it is
  if (pdfs.length === 1 && known.length) { showKnownPaper(lastKnown); return true; }
  toast(failed.length ? `Could not add ${failed.join("; ")}`
    : (added === 1 ? "Added to the library." : added ? `${added} papers added to the library.` : "")
      + (known.length ? ` ${known.length === 1 ? "One was" : known.length + " were"} in it already.` : ""),
  failed.length || known.length ? 5000 : 2500);
  if (failed.length && !$("#empty").hidden) showEmptyError(`Could not add ${failed.join("; ")}`);
  libraryChanged();
  return added + known.length > 0;
}

// a paper added again (it was in the library already): the library shows it, with its preview open, and
// says where it is; on the maps it is brought into view, in the list or grid scrolled to
async function showKnownPaper(key) {
  toast("That paper is in your library already.", 4000);
  if (LIB.page !== "library") goPage("library");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let el = null;
  for (let i = 0; i < 240 && !(el = $(`#lib-body [data-key="${CSS.escape(key)}"]`)); i++) await sleep(250);
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (!p || !el) return;
  const known = new Set(LIB.data.folders.map((f) => f.id));
  const where = known.has(p.folder) ? p.folder.split("/").join(" / ") : "Unsorted";
  toast(`Already in your library: “${shortTitle(p.title)}”, in ${where}.`, 5000);
  previewLibraryPaper(key);
  const stage = $("#lib-body .map-stage");
  if (stage && MAP.view) {                       // Map, Connections: the card in the middle, close enough to see
    const s = stage.getBoundingClientRect(), c = el.getBoundingClientRect(), v = MAP.view;
    const wx = (c.left + c.width / 2 - s.left - v.x) / v.k, wy = (c.top + c.height / 2 - s.top - v.y) / v.k;
    // the side panel (sliding in now) will cover the map's right side
    const panel = $("#panel"), pw = panel?.classList.contains("open") ? panel.offsetWidth : 0;
    const w = Math.max(200, Math.min(s.width, window.innerWidth - pw - s.left));
    v.k = Math.max(v.k, 0.8);
    v.x = w / 2 - v.k * wx; v.y = s.height / 2 - v.k * wy;
    mapApplyView();
  } else {
    for (let sec; (sec = el.closest(".lib-folder.collapsed"));) toggleFolder(sec);    // in folded folders: unfold them
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));      // once unfolded
    el.scrollIntoView({ block: "center" });
  }
}

// the server reads a new paper's title, Figure 1, venue and authors in the background: refresh a few times
function libraryChanged() {
  if (LIB.page === "library") renderLibrary();
  for (const wait of [3000, 8000, 15000]) setTimeout(() => { if (LIB.page === "library") renderLibrary(); }, wait);
}

// ---- supplementary material: dropped on a paper of the list, or chosen with its button
async function attachSupp(key, files) {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) { toast("Please drop a PDF file.", 2500); return; }
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (p?.supp && !confirm(`Replace the supplementary material of “${p.title}” (${p.supp.name}) with ${pdfs[0].name}?\n\nThe old one is moved to the library's .trash folder.`)) return;
  toast(`Attaching ${pdfs[0].name}…`);
  const fd = new FormData();
  fd.append("file", pdfs[0]);
  try {
    const r = await fetch(`/api/library/${key}/supp`, { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    toast(`Supplementary material attached (${d.pages} page${d.pages === 1 ? "" : "s"})${pdfs.length > 1 ? "; only the first PDF was used" : ""}.`, 3000);
  } catch (e) {
    toast(`Could not attach it: ${e.message}`, 5000);
  }
  if (state.paper?.key === key) refreshOpenPaper();
  if (LIB.page === "library") renderLibrary();
}

async function removeSupp(key) {
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (!confirm(`Remove the supplementary material of “${p ? p.title : "this paper"}”?\n\nIt is moved to the library's .trash folder.`)) return;
  await fetch(`/api/library/${key}/supp`, { method: "DELETE" });
  if (state.paper?.key === key) refreshOpenPaper();
  renderLibrary();
}

// the open paper got (or lost) its supplement: fetch its new pages
function refreshOpenPaper() {
  clearTimeout(state.pollTimer);
  poll();
}

function clearSuppDrop() {
  document.querySelectorAll(".lib-paper.supp-drop").forEach((x) => x.classList.remove("supp-drop"));
}

// the folder of a saved paper, as a dropdown (in the side panel): "Diffusion / Video" is the sub-folder Video of Diffusion
const folderLabel = (id) => (id ? id.split("/").join(" / ") : "Unsorted");
function folderPicker(ids, cur) {
  const all = [...new Set([...ids, ...(cur ? [cur] : [])])].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return `<select class="p-folder" data-cur="${esc(cur)}" title="Move this paper to another folder (it is moved on disk too)">
    ${[...all, ""].map((id) => `<option value="${esc(id)}"${id === cur ? " selected" : ""}>${esc(folderLabel(id))}</option>`).join("")}</select>`;
}
// moves the paper when another folder is chosen; done(path) gets the PDF's new place
function bindFolderPicker(sel, key, done) {
  sel.onchange = async () => {
    const to = sel.value;
    sel.disabled = true;
    try {
      const r = await fetch(`/api/library/${key}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder: to }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      sel.dataset.cur = to;
      toast(`Moved to ${folderLabel(to)}.`, 2000);
      done?.(d.path, to);
    } catch (err) {
      sel.value = sel.dataset.cur;
      toast(err.message, 4000);
    }
    sel.disabled = false;
  };
}

// folders are real folders in the library folder; their id is their path there
const folderUrl = (id) => "/api/library-folders/" + id.split("/").map(encodeURIComponent).join("/");

async function folderCall(url, method, body) {
  const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || r.statusText);
  return d;
}

// delete a folder (asked first): its papers and sub-folders move up one level
async function deleteFolderAsk(id) {
  const f = LIB.data.folders.find((x) => x.id === id);
  if (!f) return;
  const where = f.parent ? `the folder “${f.parent.split("/").pop()}”` : "the library folder itself (Unsorted)";
  if (!confirm(`Delete the folder “${f.name}”?\n\nIts papers and sub-folders move up to ${where}; the folder is deleted from disk if nothing else is left in it.`)) return;
  try {
    const d = await folderCall(folderUrl(id), "DELETE");
    if (!d.removed) toast(`The folder “${f.name}” still has other files in it, so it was kept on disk.`, 5000);
  } catch (err) { toast(err.message, 4000); }
  renderLibrary();
}

async function moveToFolder(key, folder) {
  await fetch(`/api/library/${key}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folder }) });
  renderLibrary();
}

// ---- stacks: papers that belong together (DINO, DINOv2, ...), shown as one card
// the papers of a stack card: those of the stack in the card's folder
function stackKeys(sid, folder) {
  return LIB.data.papers.filter((p) => p.stack === sid && (p.folder || "") === (folder || "")).map((p) => p.key);
}
// change papers one after another: into a folder, out of their stack (stack: null), or both
async function patchPapers(keys, body) {
  for (const k of keys) await folderCall(`/api/library/${k}`, "PATCH", body);
}
async function stackPapers(keys, into) {
  return (await folderCall("/api/library-stacks", "POST", { keys, into: into || null })).id;
}
// a paper (key), or a whole stack (sid: the stack card carried), dropped onto a card (key, and its stack
// if it is a stack card or in an open stack): stacked together, in the target's folder. False: nothing to do.
async function stackOnto(carried, target) {
  const p = LIB.data.papers.find((x) => x.key === carried.key);
  const from = p?.folder || "";
  const keys = carried.sid ? stackKeys(carried.sid, from) : [carried.key];
  const t = LIB.data.papers.find((x) => x.key === target.key);
  const into = target.stack || null;
  if (!t || keys.includes(t.key) || (into && (into === carried.sid || into === p?.stack))) return false;
  const folder = t.folder || "";
  let sid = null;
  try {
    if (from !== folder) await patchPapers(keys, { folder });       // into the target's folder first
    if (into) sid = await stackPapers(keys, into);
    else if (carried.sid) sid = await stackPapers([t.key], carried.sid);
    else LIB.openStacks.delete(sid = await stackPapers([t.key, carried.key]));
  } catch (err) { toast(err.message, 4000); }
  await renderLibrary();
  if (sid && LIB.previewStack === sid) previewStack(sid);          // its panel, with the paper added
  return true;
}
async function unstack(sid) {
  try { await folderCall(`/api/library-stacks/${sid}`, "DELETE"); } catch (err) { toast(err.message, 4000); }
  LIB.openStacks.delete(sid);
  renderLibrary();
}
function openStack(sid, rename) {
  LIB.openStacks.add(sid);
  renderLibrary().then(() => {
    const inp = $(`#lib-body .lib-stack-name[data-stack="${CSS.escape(sid)}"]`);
    inp?.closest(".lib-stack-group")?.scrollIntoView({ block: "nearest" });
    if (rename && inp) { inp.focus(); inp.select(); }
  });
}

// go to a page, or (null) back to the open paper
function goPage(name) {
  const hash = name || (state.jobId ? "job=" + state.jobId : "");
  if (location.hash.replace(/^#/, "") === hash) { showPage(name); return; }
  if (hash) location.hash = hash;
  else { history.pushState(null, "", location.pathname); showPage(null); }
}

// a click on a paper (list, grid or map) shows its preview in the side panel; "Open paper" there (or a
// double click on the paper) opens it
// a stack in the side panel (Map: a click on a stack card): its name (to change), its papers (a click
// shows one), its folder for the whole stack; take a paper out, or unstack
function previewStack(sid, topKey) {
  const all = LIB.data?.papers || [];
  const top = all.find((x) => x.key === topKey) || all.filter((x) => x.stack === sid).sort(libByDate)[0];
  const ps = top ? stackKeys(sid, top.folder).map((k) => all.find((x) => x.key === k)).sort(libByDate) : [];
  if (ps.length < 2) { if (LIB.previewStack === sid) closePanel(); return; }
  const first = ps[0];
  LIB.previewKey = first.key;
  LIB.previewStack = sid;
  markPreviewed();
  const custom = LIB.data.stacks?.[sid] || "";
  const known = LIB.data.folders.some((f) => f.id === first.folder) ? first.folder : "";
  $("#panel-body").innerHTML = `
    <div class="p-stack-kicker">${STACK_SVG} Stack of ${ps.length} papers</div>
    <input class="p-stack-name" value="${esc(custom)}" placeholder="${esc(first.title)}" title="Rename the stack (empty: the newest paper's title)" maxlength="200">
    <div class="p-thumb">${first.teaser ? `<img src="/api/library/${esc(first.key)}/teaser?v=${esc(String(first.added || ""))}" alt="">` : `<div class="p-note" style="padding:14px">No teaser image.</div>`}</div>
    <div class="p-h">Papers in the stack</div>
    <div class="p-stack-list">${ps.map((p) => `
      <div class="p-stack-row" data-key="${esc(p.key)}" title="Show this paper">
        <div class="p-stack-thumb">${p.teaser ? `<img src="/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}" alt="" loading="lazy">` : ""}</div>
        <div class="p-stack-t">${venueTag(p)}<span>${esc(shortTitle(p.title))}</span></div>
        <button class="p-stack-out" title="Take this paper out of the stack">Take out</button>
      </div>`).join("")}</div>
    <div class="p-links"><button class="p-read" id="lib-open" title="Open the newest paper of the stack in the reader">Open the newest</button><button class="p-reading" id="lib-unstack" title="Show its papers on their own again (nothing is deleted)">Unstack</button></div>
    <div class="p-h">In your library</div>
    <div class="p-folder-row"><span class="p-note">Folder</span>${folderPicker(LIB.data.folders.map((f) => f.id), known)}</div>`;
  const keys = ps.map((p) => p.key);
  const again = async () => { await renderLibrary(); if (LIB.previewStack === sid) previewStack(sid); };
  const name = $("#panel-body .p-stack-name");
  name.onkeydown = (e) => { if (e.key === "Enter") name.blur(); if (e.key === "Escape") { name.value = custom; name.blur(); } };
  name.onchange = async () => {
    try { await folderCall(`/api/library-stacks/${sid}`, "PATCH", { name: name.value.trim() }); } catch (err) { toast(err.message, 4000); }
    again();
  };
  $("#panel-body .p-stack-list").onclick = async (e) => {
    const row = e.target.closest(".p-stack-row");
    if (!row) return;
    if (e.target.closest(".p-stack-out")) {
      try { await patchPapers([row.dataset.key], { stack: null }); } catch (err) { toast(err.message, 4000); }
      again();
      return;
    }
    previewLibraryPaper(row.dataset.key);
  };
  $("#panel-body .p-stack-list").ondblclick = (e) => { const row = e.target.closest(".p-stack-row"); if (row && !e.target.closest("button")) openLibraryPaper(row.dataset.key); };
  $("#lib-open").onclick = () => openLibraryPaper(first.key);
  $("#lib-unstack").onclick = () => { closePanel(); unstack(sid); };
  const sel = $("#panel-body .p-folder");
  sel.onchange = async () => {
    sel.disabled = true;
    try { await patchPapers(keys, { folder: sel.value }); toast(`Moved the stack to ${folderLabel(sel.value)}.`, 2000); } catch (err) { toast(err.message, 4000); }
    again();
  };
  const panel = $("#panel");
  panel.classList.remove("cited-by");
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  panel.scrollTop = 0;
}

async function previewLibraryPaper(key) {
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (!p) return;
  LIB.previewKey = key;
  LIB.previewStack = null;
  markPreviewed();
  const authors = p.authors?.length ? p.authors.join(", ") : "";
  const known = LIB.data.folders.some((f) => f.id === p.folder) ? p.folder : "";
  const counts = [p.notes ? `${p.notes} note${p.notes === 1 ? "" : "s"}` : "", p.general ? `${p.general} paper note${p.general === 1 ? "" : "s"}` : "", p.review ? "review started" : "", p.supp ? "+ supplementary" : ""].filter(Boolean).join(" · ");
  $("#panel-body").innerHTML = `
    <h2 class="p-title">${esc(p.title)}</h2>
    <div class="p-authors">${key === state.paper?.key ? esc(authors) : authorsHtml(p.authors, authors)}</div>
    <div class="p-thumb ">${p.teaser ? `<img src="/api/library/${esc(key)}/teaser?v=${esc(String(p.added || ""))}" alt="">` : `<div class="p-note" style="padding:14px">No teaser image.</div>`}</div>
    <div class="p-h">Abstract</div>
    <div class="p-abstract" id="lib-abstract"><span class="p-note">Reading the abstract…</span></div>
    <div class="p-meta">
      ${p.venue ? `<span class="venue" style="background:${venueColor(p.venue)};max-width:none">${esc(p.venue)}</span>` : ""}
      ${p.year ? `<span class="year">${esc(p.year)}</span>` : ""}
      ${counts ? `<span class="p-cites">${esc(counts)}</span>` : ""}
    </div>
    <div class="p-venue" id="lib-venue-full" hidden></div>
    <div class="p-links"><button class="p-read" id="lib-open" title="Open this paper in the reader (or double-click the paper)">Open paper</button><button class="p-reading" id="lib-preview-reading"></button><span id="lib-links"></span></div>
    <div class="p-h">In your library</div>
    <div class="p-folder-row"><span class="p-note">Folder</span>${folderPicker(LIB.data.folders.map((f) => f.id), known)}</div>
    ${p.stack && stackKeys(p.stack, p.folder).length > 1 ? `<div class="p-note p-in-stack">${STACK_SVG} In the stack “${esc(stackName(p.stack, stackKeys(p.stack, p.folder).map((k) => LIB.data.papers.find((x) => x.key === k)).sort(libByDate)))}” · <a href="#" id="lib-show-stack">Show the stack</a></div>` : ""}
    ${p.path ? `<div class="p-note"><span class="lib-preview-path" id="lib-path">${esc(p.path)}</span></div>` : ""}
    <div class="p-h">Notes on this paper</div>
    <div id="lib-general"></div>`;
  mountGeneralNotes($("#lib-general"), { url: async () => `/api/library/${key}/general` }, (n) => { p.general = n; });
  bindFolderPicker($("#panel-body .p-folder"), key, (path, to) => {
    p.path = path; p.folder = to;
    if ($("#lib-path")) $("#lib-path").textContent = path || "";
    if (LIB.page === "library") renderLibrary();
  });
  $("#lib-open").onclick = () => openLibraryPaper(key);
  const showStack = $("#lib-show-stack");
  if (showStack) showStack.onclick = (e) => { e.preventDefault(); previewStack(p.stack); };
  paintReading($("#lib-preview-reading"), !!p.reading);
  $("#lib-preview-reading").onclick = async () => {
    const b = $("#lib-preview-reading");
    try {
      const on = await setReading(key, !b.classList.contains("on"));
      paintReading(b, on);
      const card = document.querySelector(`#lib-body .lib-paper[data-key="${CSS.escape(key)}"] .lib-bm`);
      if (card) card.classList.toggle("on", on);
      paintReadingFilter();
      if (!on && LIB.readingOnly) renderLibrary();
    } catch (err) { toast(err.message, 4000); }
  };
  const panel = $("#panel");
  panel.classList.remove("cited-by");
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  panel.scrollTop = 0;
  let d = {};
  try { d = await (await fetch(`/api/library/${key}/details`)).json(); } catch { /* offline */ }
  if (LIB.previewKey !== key || !$("#lib-abstract")) return;
  $("#lib-abstract").innerHTML = d.abstract ? esc(d.abstract) : `<span class="p-note">No abstract found in the PDF.</span>`;
  if (d.venue_full && d.venue_full !== p.venue) { $("#lib-venue-full").hidden = false; $("#lib-venue-full").textContent = d.venue_full; }
  if (d.arxiv) $("#lib-links").innerHTML = `<a href="https://arxiv.org/abs/${esc(d.arxiv)}" target="_blank" rel="noopener">arXiv ↗</a>`;
}

// the paper shown in the panel is outlined (also after the list is drawn again)
function markPreviewed() {
  const open = $("#panel").classList.contains("open") || LIB.previewKey;
  document.querySelectorAll("#lib-body .previewed").forEach((x) => x.classList.remove("previewed"));
  if (!open || !LIB.previewKey) return;
  document.querySelectorAll(`#lib-body [data-key="${CSS.escape(LIB.previewKey)}"]`).forEach((x) => x.classList.add("previewed"));
}

async function openLibraryPaper(key) {
  LIB.previewKey = null;
  closePanel();
  const p = LIB.data?.papers.find((x) => x.key === key);
  toast(`Opening “${p ? p.title : "paper"}”…`);
  try {
    const r = await fetch(`/api/library/${key}/open`, { method: "POST" });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    toast("");
    if (d.id !== state.jobId) { state.trail = []; goToJob(d.id, p ? p.title : ""); }    // a fresh start, no Back trail
    else { goPage(null); refreshOpenPaper(); }
  } catch (e) {
    toast(e.message, 4000);
  }
}

function setupLibrary() {
  paintVenues();
  $("#lib-venues").addEventListener("click", () => {
    LIB.venues = !LIB.venues;
    LIB.venuesSet = true;
    paintVenues();
    fetch("/api/library-prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ show_venues: LIB.venues }) })
      .then((r) => { if (!r.ok) throw new Error(); })
      .catch(() => toast("Could not save the Conferences setting in the library folder.", 4000));
  });
  paintGroupsButton();
  $("#lib-groups").addEventListener("click", (e) => { e.stopPropagation(); toggleGroupsMenu(); });
  paintTiles();
  $("#lib-tiles").addEventListener("click", () => {
    LIB.tiles = !LIB.tiles;
    try { localStorage.setItem("paper-map-lib-tiles", LIB.tiles ? "on" : "off"); } catch { /* private */ }
    paintTiles();
    if (LIB.view === "map" && LIB.data) renderFolderMap();       // same places, cells instead of cards
  });
  paintEdit();
  // holding Ctrl is edit mode for as long as it is held
  const holdCtrl = (on) => { if (LIB.ctrl !== on) { LIB.ctrl = on; paintEdit(); } };
  document.addEventListener("keydown", (e) => holdCtrl(e.ctrlKey));
  document.addEventListener("keyup", (e) => holdCtrl(e.ctrlKey));
  window.addEventListener("blur", () => holdCtrl(false));
  $("#lib-edit").addEventListener("click", () => {
    LIB.edit = !LIB.edit;
    paintEdit();
    if (LIB.view === "map" && LIB.data) renderFolderMap();       // the hint at the bottom changes
  });
  const seg = (id, key, store) => $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const was = LIB[key];
    LIB[key] = b.dataset.v;
    try { localStorage.setItem(store, b.dataset.v); } catch { /* private */ }
    applyLibView();
    // the Map is drawn differently from the grid
    if (key === "view" && was !== b.dataset.v) renderLibrary();
  });
  seg("#lib-view", "view", "paper-map-lib-view");
  setupMap();
  $("#btn-library").onclick = () => goPage("library");
  $("#btn-to-paper").onclick = () => goPage(null);
  $("#btn-settings").onclick = () => goPage(LIB.page === "settings" && state.jobId ? null : "settings");
  $("#lib-change").onclick = () => goPage("settings");
  $("#lib-add").onclick = () => openStart();
  // Escape on a page goes back to the open paper
  document.addEventListener("keydown", (e) => {
    // Esc closes a paper's preview first (whichever of the two Esc handlers runs first)
    if (e.key === "Escape" && (LIB.previewKey || performance.now() - (LIB.previewClosedAt || 0) < 100)) { closePanel(); return; }
    if (e.key === "Escape" && LIB.page && state.paper && $("#empty").hidden && !e.target.matches("input, textarea, select")) goPage(null);
  });

  $("#lib-new-folder").onclick = async () => {
    if (LIB.view === "map") { fmapNewFolder(); return; }       // the Map: in the middle of the view
    let id;
    try { ({ id } = await folderCall("/api/library-folders", "POST", { name: "New folder" })); } catch (e) { toast(e.message, 4000); return; }
    await renderLibrary();
    const inp = $(`#lib-body .lib-folder-name[data-id="${id}"]`);
    if (inp) { inp.focus(); inp.select(); }
  };

  const body = $("#lib-body");
  // files dragged over a paper: it lights up as the target for supplementary material
  body.addEventListener("dragover", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
    const row = (e.target.nodeType === 1 ? e.target : e.target.parentElement)?.closest(".lib-paper:not(.lib-stack)");
    body.querySelectorAll(".lib-paper.supp-drop").forEach((x) => x !== row && x.classList.remove("supp-drop"));
    if (row) { row.classList.add("supp-drop"); e.dataTransfer.dropEffect = "copy"; }
  });
  const suppInput = $("#lib-supp-file");
  let suppKey = null;
  suppInput.onchange = () => { if (suppKey && suppInput.files.length) attachSupp(suppKey, [...suppInput.files]); suppInput.value = ""; };
  // small cards: the options open from the ⋯ button (not on hover), and close with a click elsewhere
  const closeMenus = (except) => body.querySelectorAll(".lib-paper.menu").forEach((x) => x !== except && x.classList.remove("menu"));
  document.addEventListener("click", (e) => { if (!e.target.closest(".lib-paper.menu")) closeMenus(); });
  body.addEventListener("click", async (e) => {
    const fold = e.target.closest(".lib-fold");
    const head = e.target.closest(".lib-folder-head");
    if (fold || (head && !e.target.closest("input, button, select"))) {
      e.stopPropagation();
      toggleFolder((fold || head).closest(".lib-folder"), e.altKey);
      return;
    }
    const more = e.target.closest(".lib-more");
    if (more) {
      e.stopPropagation();
      const row = more.closest(".lib-paper");
      closeMenus(row);
      row.classList.toggle("menu");
      return;
    }
    const bm = e.target.closest(".lib-bm");
    if (bm) {
      e.stopPropagation();
      const key = bm.closest(".lib-paper").dataset.key;
      try {
        const on = await setReading(key, !bm.classList.contains("on"));
        bm.classList.toggle("on", on);
        bm.title = on ? "On your reading list (click to take it off)" : "Put on your reading list";
        paintReadingFilter();
        if (LIB.previewKey === key && $("#lib-preview-reading")) paintReading($("#lib-preview-reading"), on);
        if (!on && LIB.readingOnly) renderLibrary();       // it leaves the filtered list
      } catch (err) { toast(err.message, 4000); }
      return;
    }
    const sshow = e.target.closest(".lib-stack-show, .lib-stack-rename");
    if (sshow) { e.stopPropagation(); closeMenus(); openStack(sshow.closest(".lib-paper").dataset.stack, sshow.matches(".lib-stack-rename")); return; }
    const sclose = e.target.closest(".lib-stack-close");
    if (sclose) { e.stopPropagation(); LIB.openStacks.delete(sclose.closest(".lib-stack-group").dataset.stack); renderLibrary(); return; }
    const uns = e.target.closest(".lib-unstack");
    if (uns) { e.stopPropagation(); closeMenus(); unstack((uns.closest(".lib-stack-group") || uns.closest(".lib-paper")).dataset.stack); return; }
    const one = e.target.closest(".lib-unstack-one");
    if (one) {
      e.stopPropagation();
      closeMenus();
      try { await patchPapers([one.closest(".lib-paper").dataset.key], { stack: null }); } catch (err) { toast(err.message, 4000); }
      renderLibrary();
      return;
    }
    const add = e.target.closest(".lib-supp-add");
    if (add) { e.stopPropagation(); suppKey = add.closest(".lib-paper").dataset.key; suppInput.click(); return; }
    const sdel = e.target.closest(".lib-supp-del");
    if (sdel) { e.stopPropagation(); removeSupp(sdel.closest(".lib-paper").dataset.key); return; }
    const del = e.target.closest(".lib-del");
    if (del) {
      e.stopPropagation();
      const key = del.closest(".lib-paper").dataset.key;
      const p = LIB.data.papers.find((x) => x.key === key);
      if (!confirm(`Remove “${p.title}” from the library?\n\nIts PDF, notes and review are moved to the .trash folder inside the library folder.`)) return;
      await fetch(`/api/library/${key}`, { method: "DELETE" });
      renderLibrary();
      return;
    }
    const fadd = e.target.closest(".lib-folder-add");
    if (fadd) {                                  // a folder inside this one
      let id;
      try { ({ id } = await folderCall("/api/library-folders", "POST", { name: "New folder", parent: fadd.dataset.id })); } catch (err) { toast(err.message, 4000); return; }
      await renderLibrary();
      const inp = $(`#lib-body .lib-folder-name[data-id="${CSS.escape(id)}"]`);
      if (inp) { inp.scrollIntoView({ block: "nearest" }); inp.focus(); inp.select(); }
      return;
    }
    const fdel = e.target.closest(".lib-folder-del");
    if (fdel) { deleteFolderAsk(fdel.dataset.id); return; }
    if (e.target.closest(".lib-actions, .lib-folder-head, .lib-stack-head, .lib-supp, .lib-more, .lib-bm")) return;
    const row = e.target.closest(".lib-paper");
    if (row?.dataset.stack) { openStack(row.dataset.stack); return; }          // a stack card opens the stack
    if (row) previewLibraryPaper(row.dataset.key);
  });
  body.addEventListener("dblclick", (e) => {
    if (e.target.closest?.(".lib-actions, .lib-folder-head, .lib-stack-head, .lib-supp, .lib-more, .lib-bm, input, select")) return;
    // (on the maps, the double click comes from the map, which holds the pointer: the card under it)
    const at = e.target.closest?.(".map-stage") ? document.elementFromPoint(e.clientX, e.clientY) : e.target;
    const row = at?.closest?.(".lib-paper, .map-card");
    if (row) openLibraryPaper(row.dataset.key);
  });
  body.addEventListener("change", (e) => {
    const sel = e.target.closest(".lib-move");
    if (!sel) return;
    const row = sel.closest(".lib-paper");
    const sid = row.dataset.stack;
    if (sid || row.closest(".lib-stack-group")) closeMenus();
    if (sid) {                                       // a stack card: the whole stack moves
      const p = LIB.data.papers.find((x) => x.key === row.dataset.key);
      patchPapers(stackKeys(sid, p?.folder), { folder: sel.value }).catch((err) => toast(err.message, 4000)).then(renderLibrary);
    } else if (row.closest(".lib-stack-group")) {    // a paper of an open stack: it leaves the stack
      patchPapers([row.dataset.key], { folder: sel.value, stack: null }).catch((err) => toast(err.message, 4000)).then(renderLibrary);
    } else moveToFolder(row.dataset.key, sel.value);
  });
  // rename a folder: edit its name, saved when leaving the field (or Enter)
  body.addEventListener("keydown", (e) => {
    if (e.target.matches(".lib-folder-name") && (e.key === "Enter" || e.key === "Escape")) e.target.blur();
    if (e.target.matches(".lib-stack-name") && (e.key === "Enter" || e.key === "Escape")) {
      if (e.key === "Escape") e.target.value = LIB.data?.stacks?.[e.target.dataset.stack] || "";
      e.target.blur();
    }
  });
  body.addEventListener("focusout", async (e) => {
    const inp = e.target.closest("input.lib-stack-name");
    if (!inp) return;
    const sid = inp.dataset.stack, name = inp.value.trim();
    if (name === (LIB.data?.stacks?.[sid] || "")) return;
    try { await folderCall(`/api/library-stacks/${sid}`, "PATCH", { name }); } catch (err) { toast(err.message, 4000); }
    renderLibrary();
  });
  body.addEventListener("focusout", async (e) => {
    const inp = e.target.closest("input.lib-folder-name");
    if (!inp) return;
    const name = inp.value.trim();
    if (!name || name === inp.dataset.id.split("/").pop()) { inp.value = inp.dataset.id.split("/").pop(); return; }
    try { await folderCall(folderUrl(inp.dataset.id), "PATCH", { name }); } catch (err) { toast(err.message, 4000); }
    renderLibrary();                      // the folder (and its papers' paths) have a new name
  });
  // drag papers between folders
  // ---- dragging papers: into another folder, or onto the "+ New folder" area
  // Browsers differ here: dataTransfer.types may be a list without .includes, and the element under the
  // pointer may be a bare text node. While a paper is dragged, the whole library page accepts it (no
  // "no drop" cursor anywhere); where it lands decides what happens.
  const PAPER = "application/x-lib-paper";
  const isPaperDrag = (e) => LIB.dragKey != null || Array.from(e.dataTransfer?.types || []).includes(PAPER);
  const under = (e) => {
    let t = e.target;
    if (!t || t.nodeType !== 1) t = t?.parentElement || null;
    if (!t || !t.closest) t = document.elementFromPoint(e.clientX, e.clientY);
    return t || document.body;
  };
  const targetOf = (e) => {
    const t = under(e);
    const sec = t.closest(".lib-folder");
    // a paper or stack card (not the one carried): what is dropped on it is stacked with it
    const card = t.closest(".lib-paper");
    if (card && !card.classList.contains("dragging")) return { sec, card };
    if (sec) return { sec };
    if (t.closest(".lib-new-drop") || !t.closest("button, input, select")) return { newFolder: true };
    return {};
  };
  const page = $("#library-page");
  const zone = () => body.querySelector(".lib-new-drop");
  const clearMarks = () => {
    body.querySelectorAll(".lib-folder.drop").forEach((x) => x.classList.remove("drop"));
    body.querySelectorAll(".lib-paper.stack-drop").forEach((x) => x.classList.remove("stack-drop"));
    zone()?.classList.remove("on");
  };

  // grid, while a paper is dragged: the cards fold away (overview) unless Ctrl is held, which keeps
  // everything as it is (so the folders can be reached by scrolling). Ctrl can be pressed or released
  // during the drag: the drag events report it.
  const overview = (on) => {
    if (LIB.view !== "grid" || body.classList.contains("drag-overview") === on) return;
    body.classList.toggle("drag-overview", on);
    page.scrollTop = on ? 0 : LIB.dragScroll || 0;
  };
  body.addEventListener("dragstart", (e) => {
    const row = under(e).closest(".lib-paper");
    if (!row) return;
    e.dataTransfer.setData(PAPER, row.dataset.key);
    e.dataTransfer.setData("text/plain", row.dataset.key);      // some browsers start a drag only with text
    e.dataTransfer.effectAllowed = "move";
    LIB.dragKey = row.dataset.key;
    LIB.dragStack = row.dataset.stack || null;       // a stack card: the whole stack is carried
    LIB.dragHome = row.closest(".lib-folder");
    LIB.leftHome = false;
    LIB.dragging = true;
    setTimeout(closePanel, 0);        // the preview is out of the way while a paper is carried
    row.classList.add("dragging");
    body.classList.add("dragging-paper");
    // grid: the cards fold away so that every folder and sub-folder is in view as a drop target. Not in this event
    // itself: hiding the dragged card while the drag starts would cancel it.
    // Not before the paper leaves its own folder, though: there it can be dropped on another card to stack them.
    if (LIB.view === "grid") LIB.dragScroll = page.scrollTop;
  });
  // scrolling while a paper is dragged: the mouse wheel (where the browser passes it on during a drag),
  // and near the top or bottom edge of the window the page scrolls by itself, faster closer to the edge
  const EDGE = 90;
  let edgeSpeed = 0, edgeRaf = 0, edgeLast = 0;        // speed in pixels per second
  const edgeStep = (now) => {
    edgeRaf = 0;
    if (!LIB.dragging || !edgeSpeed) { edgeLast = 0; return; }
    const dt = edgeLast ? Math.min(0.05, (now - edgeLast) / 1000) : 1 / 60;
    edgeLast = now;
    page.scrollTop += edgeSpeed * dt;
    edgeRaf = requestAnimationFrame(edgeStep);
  };
  const edgeScroll = (e) => {
    const r = page.getBoundingClientRect();
    const top = e.clientY - r.top, bottom = r.bottom - e.clientY;
    const speed = (d) => 150 + 1050 * (1 - Math.max(0, d) / EDGE);      // 150 px/s at the zone's edge, 1200 at the window's
    edgeSpeed = top < EDGE ? -speed(top) : bottom < EDGE ? speed(bottom) : 0;
    if (edgeSpeed && !edgeRaf) edgeRaf = requestAnimationFrame(edgeStep);
  };
  page.addEventListener("wheel", (e) => {
    if (!LIB.dragging) return;
    e.preventDefault();
    page.scrollTop += e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
  }, { passive: false });

  const endDrag = () => {
    edgeSpeed = 0;
    overview(false);                                        // back to the cards, where the user was
    LIB.dragging = false;
    LIB.dragKey = null;
    LIB.dragStack = null;
    LIB.dragHome = null;
    body.querySelectorAll(".lib-paper.dragging").forEach((x) => x.classList.remove("dragging"));
    body.classList.remove("dragging-paper");
    clearMarks();
    clearTimeout(LIB.springTimer);
    LIB.springSec = null;
    body.querySelectorAll(".lib-folder.drag-open").forEach((x) => x.classList.remove("drag-open"));
    if (LIB.renderLater) setTimeout(renderLibrary, 0);       // an update that waited for the drag
  };
  body.addEventListener("dragend", endDrag);
  // a mouse moving with no button pressed means no drag is running (in case a dragend never came)
  document.addEventListener("pointermove", (e) => { if (LIB.dragging && !e.buttons) endDrag(); });

  const over = (e) => {
    if (!isPaperDrag(e)) return;
    e.preventDefault();
    edgeScroll(e);
    e.dataTransfer.dropEffect = "move";
    let t = targetOf(e);
    // grid: the cards fold away (every folder in reach) once the paper leaves its own folder; Ctrl held: never
    if (LIB.dragging && LIB.view === "grid") {
      if (t.sec !== LIB.dragHome) LIB.leftHome = true;
      const was = body.classList.contains("drag-overview");
      overview(!e.ctrlKey && LIB.leftHome);
      if (was !== body.classList.contains("drag-overview")) t = targetOf(e);
    }
    body.querySelectorAll(".lib-paper.stack-drop").forEach((x) => x !== t.card && x.classList.remove("stack-drop"));
    t.card?.classList.add("stack-drop");
    const sec = t.card ? null : t.sec;
    body.querySelectorAll(".lib-folder.drop").forEach((x) => x !== sec && x.classList.remove("drop"));
    sec?.classList.add("drop");
    zone()?.classList.toggle("on", !!t.newFolder);
    // a paper held for a moment over a folded folder with sub-folders opens it, so they can be reached
    const shut = t.sec && t.sec.classList.contains("collapsed") && !t.sec.classList.contains("drag-open")
      && t.sec.querySelector(":scope > .lib-subs") ? t.sec : null;
    if (shut !== LIB.springSec) {
      clearTimeout(LIB.springTimer);
      LIB.springSec = shut;
      if (shut) LIB.springTimer = setTimeout(() => { if (LIB.dragging && LIB.springSec === shut) shut.classList.add("drag-open"); }, 550);
    }
  };
  page.addEventListener("dragenter", over);
  page.addEventListener("dragover", over);
  page.addEventListener("dragleave", (e) => { if (!e.relatedTarget || !page.contains(e.relatedTarget)) edgeSpeed = 0; });
  page.addEventListener("drop", async (e) => {
    if (!isPaperDrag(e)) return;
    e.preventDefault();
    const key = LIB.dragKey || e.dataTransfer.getData(PAPER);
    const sid = LIB.dragStack;
    const t = targetOf(e);
    endDrag();
    if (!key) return;
    const p = LIB.data.papers.find((x) => x.key === key);
    const from = p?.folder || "";
    const keys = sid ? stackKeys(sid, from) : [key];          // what is carried: a paper, or a whole stack
    if (t.card) {                                         // onto a card: stacked together
      await stackOnto({ key, sid }, { key: t.card.dataset.key, stack: t.card.dataset.stack || t.card.closest(".lib-stack-group")?.dataset.stack });
      return;
    }
    // a paper of an open stack, dropped on a folder (its own too): it leaves the stack
    const leaving = !!(!sid && p?.stack && body.querySelector(`.lib-stack-group[data-stack="${CSS.escape(p.stack)}"] .lib-paper[data-key="${CSS.escape(key)}"]`));
    const leave = leaving ? { stack: null } : {};
    if (t.sec) {
      const folder = t.sec.dataset.folder;
      if (from === folder && !leaving) return;
      try { await patchPapers(keys, { ...(from !== folder ? { folder } : {}), ...leave }); } catch (err) { toast(err.message, 4000); }
      renderLibrary();
      return;
    }
    if (!t.newFolder) return;
    let id;
    try {
      ({ id } = await folderCall("/api/library-folders", "POST", { name: "New folder" }));
      await patchPapers(keys, { folder: id, ...leave });
    } catch (err) { toast(err.message, 4000); renderLibrary(); return; }
    await renderLibrary();
    const inp = $(`#lib-body .lib-folder-name[data-id="${CSS.escape(id)}"]`);
    if (inp) { inp.scrollIntoView({ block: "nearest" }); inp.focus(); inp.select(); }
    toast("New folder: type its name.", 2500);
  });
  body.addEventListener("click", (e) => { if (e.target.closest?.(".lib-new-drop")) $("#lib-new-folder").click(); });
  $("#lib-fold-all").addEventListener("click", foldAll);

  setupSettings();
}

// ---------------------------------------------------------------------------- settings
async function renderSettings() {
  $("#st-status").textContent = "";
  $("#st-cols").querySelectorAll("button").forEach((b) => b.classList.toggle("on", +b.dataset.v === READER.MAX_COLS));
  try {
    const s = await (await fetch("/api/settings")).json();
    $("#st-dir").value = s.library_dir;
    $("#st-current").textContent = s.library_dir + (s.library_dir === s.default_dir ? "  (inside the app's folder, on this computer only)" : "");
    $("#st-papers").textContent = s.papers === 1 ? "1 paper" : `${s.papers} papers`;
    $("#st-suggest").innerHTML = s.suggestions.length
      ? `<span class="st-label">Found on this computer:</span>` + s.suggestions.map((x) => `<button class="btn st-sug" data-path="${esc(x.path)}" title="${esc(x.path)}">${esc(x.name)}</button>`).join("")
      : "";
    LIB.settings = s;
  } catch {
    $("#st-status").textContent = "Could not read the settings.";
  }
}

function setupSettings() {
  $("#st-cols").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    setCardCols(+b.dataset.v);
    $("#st-cols").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
  });
  $("#st-suggest").addEventListener("click", (e) => {
    const b = e.target.closest(".st-sug");
    if (b) $("#st-dir").value = b.dataset.path;
  });
  $("#st-browse").onclick = async () => {
    $("#st-status").textContent = "A folder dialog is open (it may be behind this window)…";
    try {
      const r = await fetch("/api/settings/browse", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ initial: $("#st-dir").value }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.statusText);
      if (d.path) $("#st-dir").value = d.path;
      $("#st-status").textContent = "";
    } catch (e) {
      $("#st-status").textContent = e.message;
    }
  };
  $("#st-save").onclick = async () => {
    const dir = $("#st-dir").value.trim();
    if (!dir) return;
    $("#st-status").textContent = "Saving…";
    try {
      const r = await fetch("/api/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ library_dir: dir, copy: $("#st-copy").checked }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.statusText);
      await renderSettings();
      $("#st-status").textContent = d.copied ? `Done: ${d.copied} files copied to the new folder.` : "Done.";
    } catch (e) {
      $("#st-status").textContent = e.message;
    }
  };
}

// ---------------------------------------------------------------------------- visible groups
// Folders can be hidden (top bar: Visible groups, an eye per folder): in the list and grid their boxes
// are left out, the Map packs the folders still shown anew, without gaps. A hidden folder's sub-folders
// are hidden with it. Kept in the browser; "" is Unsorted.
LIB.hidden = (() => { try { return new Set(JSON.parse(localStorage.getItem("paper-map-lib-hidden") || "[]")); } catch { return new Set(); } })();
function saveHidden() { try { localStorage.setItem("paper-map-lib-hidden", JSON.stringify([...LIB.hidden])); } catch { /* private */ } }

// whether a folder is hidden: it, or a folder it is in
function groupHidden(id) {
  if (LIB.hidden.has(id)) return true;
  for (let i = id.lastIndexOf("/"); i > 0; i = id.lastIndexOf("/", i - 1)) if (LIB.hidden.has(id.slice(0, i))) return true;
  return false;
}

const EYE_SVG = {
  on: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`,
  off: `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 4l16 16M9.9 5.7A10 10 0 0 1 12 5.5C18.4 5.5 22 12 22 12a17 17 0 0 1-3 3.8M6.3 7.4A17 17 0 0 0 2 12s3.6 6.5 10 6.5a9.6 9.6 0 0 0 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

// the folders, as a tree in the library's order (Unsorted last)
function groupTree() {
  const { papers, folders } = LIB.data || { papers: [], folders: [] };
  const known = new Set(folders.map((f) => f.id));
  const count = (id) => papers.filter((p) => { const f = known.has(p.folder) ? p.folder : ""; return id ? f === id || f.startsWith(id + "/") : !f; }).length;
  const out = [];
  const walk = (parent, depth) => folders.filter((f) => (f.parent || "") === parent).sort((a, b) => a.name.localeCompare(b.name))
    .forEach((f) => { out.push({ id: f.id, name: f.name, depth, n: count(f.id) }); walk(f.id, depth + 1); });
  walk("", 0);
  out.push({ id: "", name: "Unsorted", depth: 0, n: count("") });
  return out;
}

function paintGroupsButton() {
  const b = $("#lib-groups");
  if (!b) return;
  const tree = groupTree(), tops = tree.filter((g) => !g.depth);
  const hiddenN = tree.filter((g) => LIB.hidden.has(g.id)).length;        // the ones hidden themselves
  const shownTops = tops.filter((g) => !LIB.hidden.has(g.id)).length;
  b.classList.toggle("on", hiddenN > 0);
  b.innerHTML = `${EYE_SVG.on}<span>Visible groups</span>${hiddenN ? `<span class="lib-groups-n">${shownTops}/${tops.length}</span>` : ""}`;
  b.title = hiddenN ? `${hiddenN} folder${hiddenN === 1 ? " is" : "s are"} hidden: choose which folders are shown` : "Choose which folders are shown";
}

// list and grid: the boxes of hidden folders are left out (no redraw needed)
function paintHiddenSections() {
  document.querySelectorAll("#lib-body .lib-folder").forEach((s) => { s.hidden = groupHidden(s.dataset.folder || ""); });
}

function applyHiddenGroups() {
  saveHidden();
  paintGroupsButton();
  if (LIB.view === "map" && LIB.data) { renderFolderMap(); mapFit(); }      // packed anew, all of it in view
  else { paintHiddenSections(); requestAnimationFrame(balanceRegions); paintFoldAll(); }
  paintGroupsMenu();
}

function closeGroupsMenu() {
  $("#lib-groups-pop")?.remove();
  $("#lib-groups")?.setAttribute("aria-expanded", "false");
}

function toggleGroupsMenu() {
  if ($("#lib-groups-pop")) { closeGroupsMenu(); return; }
  const pop = document.createElement("div");
  pop.id = "lib-groups-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Visible groups");
  document.body.appendChild(pop);
  const r = $("#lib-groups").getBoundingClientRect();
  pop.style.top = r.bottom + 6 + "px";
  pop.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 308)) + "px";
  $("#lib-groups").setAttribute("aria-expanded", "true");
  paintGroupsMenu();
  pop.addEventListener("change", (e) => {
    const id = e.target.dataset?.id;
    if (id === undefined) return;
    if (e.target.checked) LIB.hidden.delete(id); else LIB.hidden.add(id);
    applyHiddenGroups();
  });
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b) return;
    const all = groupTree();
    if (b.dataset.act === "all") LIB.hidden.clear();
    else all.filter((g) => !g.depth).forEach((g) => LIB.hidden.add(g.id));
    applyHiddenGroups();
  });
  // Alt+click on a folder's eye: only that folder (and the folders it is in) shown
  pop.addEventListener("click", (e) => {
    const inp = e.target.closest("label")?.querySelector("input");
    if (!e.altKey || !inp) return;
    e.preventDefault();
    const id = inp.dataset.id, tree = groupTree();
    LIB.hidden = new Set(tree.filter((g) => !g.depth && g.id !== id.split("/")[0] && !(g.id === "" && id === "")).map((g) => g.id));
    if (id.includes("/")) {          // a sub-folder: its siblings (and theirs, up the tree) hidden too
      const parts = id.split("/");
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join("/"), keep = parts.slice(0, i + 1).join("/");
        tree.filter((g) => g.id.startsWith(parent + "/") && g.id.split("/").length === i + 1 && g.id !== keep).forEach((g) => LIB.hidden.add(g.id));
      }
    }
    applyHiddenGroups();
  }, true);
}

function paintGroupsMenu() {
  const pop = $("#lib-groups-pop");
  if (!pop) return;
  const tree = groupTree();
  const colors = groupColors((LIB.data?.folders || []).map((f) => f.id));
  const top = (id) => id.split("/")[0];
  const keep = pop.querySelector(".gv-list")?.scrollTop || 0;
  pop.innerHTML = `
    <div class="gv-head"><b>Visible groups</b><span class="gv-acts"><button data-act="all" type="button">Show all</button><button data-act="none" type="button">Hide all</button></span></div>
    <div class="gv-list">${tree.map((g) => {
      const on = !LIB.hidden.has(g.id), byParent = on && groupHidden(g.id), c = colors[top(g.id)];
      return `<label class="gv-row${on ? "" : " off"}${byParent ? " dim" : ""}" style="padding-left:${8 + g.depth * 18}px" title="${byParent ? "Hidden with the folder it is in" : "Show or hide this folder (Alt+click: only this one)"}">
        <input type="checkbox" data-id="${esc(g.id)}"${on ? " checked" : ""}>
        <span class="gv-eye">${on && !byParent ? EYE_SVG.on : EYE_SVG.off}</span>
        <span class="gv-dot" style="background:${c ? c[1] : "#c9ced6"}"></span>
        <span class="gv-name">${esc(g.name)}</span><span class="gv-n">${g.n}</span>
      </label>`;
    }).join("")}</div>
    <div class="gv-foot">Alt+click: show only that folder</div>`;
  pop.querySelector(".gv-list").scrollTop = keep;
}

document.addEventListener("pointerdown", (e) => {
  if ($("#lib-groups-pop") && !e.target.closest("#lib-groups-pop, #lib-groups")) closeGroupsMenu();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#lib-groups-pop")) { e.stopPropagation(); closeGroupsMenu(); } }, true);
