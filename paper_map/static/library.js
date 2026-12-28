// Library and Settings pages. The library lists every paper you added (kept in the library folder
// chosen in Settings, ideally a cloud folder), grouped in your folders. Uses the globals of app.js.
"use strict";

const LIB = {
  data: null, page: null,
  // how the papers are shown: a grid or the Map (kept in the browser); the cards have one size
  view: (() => { try { const v = localStorage.getItem("paper-map-lib-view"); return ["list", "mindmap", "explore", "overview"].includes(v) ? v : "map"; } catch { return "map"; } })(),
  size: "s",
  // the conference tags on the cards (CVPR'24): shown or not. Kept in the library (so another computer
  // has it too), off until switched on; taken from the library when it is first read
  venues: false,
  // Map: edit mode, in which the folders can be moved, resized and deleted (off whenever the page is loaded)
  edit: false,
  // Ctrl (Command on a Mac) is held: edit mode as long as it is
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

const APPEAR_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="15" cy="7" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="17" r="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>`;

// the Appearance button (appearance.js): only on the Map and the Mindmap; on while its panel is open
function paintAppearButton() {
  const b = $("#lib-appearance");
  if (!b) return;
  b.hidden = !isCanvasView();
  const on = $("#panel").classList.contains("open") && $("#panel").classList.contains("appearance");
  b.classList.toggle("on", on);
  b.setAttribute("aria-expanded", String(on));
  if (!b.innerHTML) b.innerHTML = `${APPEAR_SVG}<span>Appearance</span>`;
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

const COMPACT_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M4 4v6h6M20 4v6h-6M4 20v-6h6M20 20v-6h-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// the Organize button: only on the Map
function paintCompact() {
  const b = $("#lib-compact");
  if (!b) return;
  b.hidden = LIB.view !== "map";
  b.innerHTML = `${COMPACT_SVG}<span>Organize</span>`;
  b.title = "Trim every folder to what is in it (height first, then width) and close the gaps between folders. The rest of the map stays as it is. ⌘Z undoes it.";
}

// the conference tags on the cards (a class on the library, so no redraw is needed); switched in Appearance
function paintVenues() {
  $("#lib-body").classList.toggle("no-venues", !LIB.venues);
  const sw = $("#ap-venues");
  if (sw) sw.checked = LIB.venues;
  if (typeof fitMapTitles === "function") fitMapTitles();       // map cards: the titles get the room
}
// the conference tags shown or not; kept in the library folder
function setVenues(on) {
  LIB.venues = on;
  LIB.venuesSet = true;
  paintVenues();
  fetch("/api/library-prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ show_venues: LIB.venues }) })
    .then((r) => { if (!r.ok) throw new Error(); })
    .catch(() => toast("Could not save the conference tags setting in the library folder.", 4000));
}

// a paper's teaser image; the address changes when another one is chosen, so the browser fetches it anew
const teaserUrl = (p) => `/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}${p.teaser_own ? "-" + p.teaser_own : ""}`;

// "A. One, B. Two, C. Three et al."
function authorLine(list) {
  if (!list || !list.length) return "";
  return list.length > 5 ? list.slice(0, 4).join(", ") + " et al." : list.join(", ");
}

// the views drawn on a plane you can pan and zoom
function isCanvasView() { return LIB.view === "map" || LIB.view === "mindmap"; }

function applyLibView() {
  const box = $("#lib-body");
  box.classList.toggle("map", isCanvasView());
  box.classList.toggle("filelist", LIB.view === "list");
  box.classList.toggle("labv", isLabView());             // a test view (lab.js)
  // the list view has no Appearance (the column always shows the conference) and no hidden groups
  $("#lib-groups").hidden = LIB.view === "list" || isLabView();
  $("#lib-new-folder").hidden = isLabView();
  box.closest(".lib-wrap")?.classList.add("wide");          // both views use the whole window
  ["l", "s"].forEach((z) => box.classList.toggle("size-" + z, LIB.size === z));
  $("#lib-view").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === LIB.view));
  if (typeof paintReadingFilter === "function") paintReadingFilter();
  paintAppearButton();
  if (appearShown() && APPEAR.of !== LIB.view) closePanel();     // (the settings of the view left)
  paintEdit();
  paintCompact();
  paintGroupsButton();
}

// ---------------------------------------------------------------------------- pages
// show a page (called for the address: use goPage to go somewhere)
function showPage(name) {           // "start", "library", "notes", "ideas", "settings", "nopdf" or null (back to the paper; none open: start)
  if (!name && !state.paper && !state.jobId) name = "start";
  if (LIB.page === "ideas" && name !== "ideas") ideaSave();      // (what was written in an idea, saved now)
  LIB.page = name;
  document.body.classList.toggle("page-open", !!name);
  document.body.classList.toggle("page-library", name === "library");
  $("#empty").hidden = true;
  $("#empty").classList.remove("overlay");
  $("#start-page").hidden = name !== "start";
  $("#btn-start").classList.toggle("on", name === "start");
  $("#library-page").hidden = name !== "library";
  $("#settings-page").hidden = name !== "settings";
  $("#allnotes-page").hidden = name !== "notes";
  $("#nopdf-page").hidden = name !== "nopdf";
  $("#ideas-page").hidden = name !== "ideas";
  $("#btn-allnotes").classList.toggle("on", name === "notes");
  $("#btn-ideas").classList.toggle("on", name === "ideas");
  $("#btn-library").classList.toggle("on", name === "library");
  $("#btn-settings").classList.toggle("on", name === "settings" || name === "nopdf");
  // on the library / settings: the way back to the paper that is open
  const title = state.paper?.title || $("#paper-title").textContent || "";
  $("#btn-to-paper").hidden = !(name && state.jobId);
  $("#to-paper-title").textContent = title || "paper";
  $("#btn-to-paper").title = title ? `Back to “${title}” (Esc)` : "Back to the paper (Esc)";
  $("#tooltip").hidden = true;
  if (name || LIB.previewKey) closePanel();     // a library paper's preview doesn't follow to the paper
  if (name === "start") { startError(""); renderStart(); }
  if (name === "library") renderLibrary();
  if (name === "settings") renderSettings();
  if (name === "notes") renderAllNotes();
  if (name === "nopdf") renderNoPdf();
  if (name === "ideas") renderIdeas();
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

// refresh: what is shown was just drawn from LIB.data (another view chosen), so it is drawn again only if
// the library has changed since it was read
async function renderLibrary({ refresh = false } = {}) {
  const box = $("#lib-body");
  // never rebuild the list under the user's hands: a drag would lose its card (and be cancelled), a
  // rename or an open menu would close, a paper just moved on the Map would jump back while its file is
  // still being moved. Do it once they are done. (Asked before the library is read, and again once it
  // is: a drag may have begun while it was read.)
  const busy = () => LIB.dragging || LIB.moving || MAP.dragging || document.activeElement?.matches?.("#lib-body input.fmap-rename, #lib-body input.fl-rename, #lib-body #map-q, #lib-body .lab input") || LIB.fdrag;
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
  const same = refresh && LIB.data && JSON.stringify(LIB.data) === JSON.stringify(data);
  LIB.data = data;
  const { root } = LIB.data;
  // the conference tags as the library keeps them (read once per library, so a read that was on its way
  // while the switch was used does not switch it back)
  if (LIB.venuesRoot !== root) {
    if (LIB.venuesRoot !== undefined || !LIB.venuesSet) LIB.venues = !!data.venues;
    LIB.venuesRoot = root;
    paintVenues();
  }
  appearLoad(data);                 // the Map's look as the library keeps it (once per library, like the tags)
  // venue and authors of papers saved before they were kept are being found: show them when ready
  clearTimeout(LIB.pendingTimer);
  if (LIB.data.pending && (LIB.pendingTries = (LIB.pendingTries || 0) + 1) < 20) {
    LIB.pendingTimer = setTimeout(() => { if (LIB.page === "library") renderLibrary(); }, 4000);
  } else if (!LIB.data.pending) LIB.pendingTries = 0;
  if (!same) paintLibrary();
}

// the library as it was last read, in the view chosen
function paintLibrary() {
  const box = $("#lib-body");
  const { papers, folders } = LIB.data;
  applyLibView();
  paintNoPdfButton();
  $("#lib-count").textContent = papers.length === 1 ? "1 paper" : `${papers.length} papers`;
  if (LIB.view === "list") { renderFileList(); return; }
  if (isLabView()) { labRender(); return; }
  if (!papers.length && !folders.length) {
    box.innerHTML = `<p class="lib-empty">No papers yet. Add one with <b>Add paper</b> (a PDF, an arXiv ID or a link) or drop PDFs here; every paper you open is saved here automatically.</p>`;
    return;
  }
  paintReadingFilter();
  drawCanvas();
}
// the Map or the Mindmap, whichever is chosen
function drawCanvas() { if (LIB.view === "mindmap") renderMind(); else if (LIB.view === "map") renderFolderMap(); }

// PDFs dropped on the library page are added to it without opening them (the server reads their
// title and Figure 1 in the background, so the list is refreshed again a few seconds later)
async function addToLibrary(files) {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) { toast("Please drop a PDF file.", 2500); return; }
  let added = 0, lastKnown = null;
  const failed = [], known = [];
  const folder = addFolder();                       // the list view: into the folder that is open
  for (const [i, f] of pdfs.entries()) {
    toast(pdfs.length > 1 ? `Adding ${i + 1} of ${pdfs.length}: ${f.name}…` : `Adding ${f.name}…`);
    const fd = new FormData();
    fd.append("file", f);
    fd.append("folder", folder);
    try {
      const r = await fetch("/api/jobs", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      if (d.new === false) { known.push(f.name); lastKnown = d.key; }
      else { added++; showAdded(d.key, { title: f.name.replace(/\.pdf$/i, "") }); }
    } catch (e) {
      failed.push(`${f.name}: ${e.message}`);
    }
  }
  // one PDF that was in the library already: shown where it is
  if (pdfs.length === 1 && known.length) { showKnownPaper(lastKnown); return true; }
  toast(failed.length ? `Could not add ${failed.join("; ")}`          // (each new one has its card)
    : known.length ? `${added ? `${added} added. ` : ""}${known.length === 1 ? "One was" : known.length + " were"} in your library already.` : "",
  5000);
  if (failed.length && !$("#empty").hidden) showEmptyError(`Could not add ${failed.join("; ")}`);
  libraryChanged();
  return added + known.length > 0;
}

// a paper added again (it was in the library already): the library shows it, with its preview open, and
// says where it is; on the map it is brought into view, in the list scrolled to
async function showKnownPaper(key, again = true) {      // again: it was added again (says so); else just shown
  if (again) toast("That paper is in your library already.", 4000);
  if (LIB.page !== "library") goPage("library");
  if (typeof isLabView === "function" && isLabView(LIB.view)) $('#lib-view button[data-v="list"]')?.click();   // (test views show no cards)
  if (LIB.readingOnly && !LIB.data?.papers.find((x) => x.key === key)?.reading) $("#lib-reading")?.click();   // (hidden by the filter)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const there = LIB.data?.papers.find((x) => x.key === key);
  if (LIB.view === "list" && there) flGo(there.folder || "");          // the list: in its folder
  let el = null;
  for (let i = 0; i < 240 && !(el = $(`#lib-body [data-key="${CSS.escape(key)}"]`)); i++) await sleep(250);
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (!p || !el) return;
  const known = new Set(LIB.data.folders.map((f) => f.id));
  const where = known.has(p.folder) ? p.folder.split("/").join(" / ") : "Unsorted";
  if (again) toast(`Already in your library: “${shortTitle(p.title)}”, in ${where}.`, 5000);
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
    el.scrollIntoView({ block: "center" });
  }
}

// the server reads a new paper's title, Figure 1, venue and authors in the background: refresh a few times
function libraryChanged() {
  if (LIB.page === "library") renderLibrary();
  for (const wait of [3000, 8000, 15000]) setTimeout(() => { if (LIB.page === "library") renderLibrary(); }, wait);
}

// ---- supplementary material: chosen with the button in a paper's preview
async function attachSupp(key, files) {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) { toast("Please choose a PDF file.", 2500); return; }
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (p?.supp && !confirm(`Replace the supplementary material of “${p.title}” (${p.supp.name}) with ${pdfs[0].name}?\n\nThe old one is moved to the library's .trash folder.`)) return;
  toast(`Attaching ${pdfs[0].name}…`);
  const fd = new FormData();
  fd.append("file", pdfs[0]);
  try {
    const r = await fetch(`/api/library/${key}/supp`, { method: "POST", body: fd });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    toast(`Supplementary material attached (${d.pages} page${d.pages === 1 ? "" : "s"}).`, 3000);
  } catch (e) {
    toast(`Could not attach it: ${e.message}`, 5000);
  }
  if (state.paper?.key === key) refreshOpenPaper();
  if (LIB.page === "library") renderLibrary().then(() => { if (LIB.previewKey === key && !LIB.previewStack) previewLibraryPaper(key); });
}

async function removeSupp(key) {
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (!confirm(`Remove the supplementary material of “${p ? p.title : "this paper"}”?\n\nIt is moved to the library's .trash folder.`)) return;
  await fetch(`/api/library/${key}/supp`, { method: "DELETE" });
  if (state.paper?.key === key) refreshOpenPaper();
  renderLibrary().then(() => { if (LIB.previewKey === key && !LIB.previewStack) previewLibraryPaper(key); });
}

// the open paper got (or lost) its supplement: fetch its new pages
function refreshOpenPaper() {
  clearTimeout(state.pollTimer);
  poll();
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
    <div class="p-thumb">${first.teaser ? `<img src="${teaserUrl(first)}" alt="">` : `<div class="p-note" style="padding:14px">No teaser image.</div>`}</div>
    <div class="p-h">Papers in the stack</div>
    <div class="p-stack-list">${ps.map((p) => `
      <div class="p-stack-row" data-key="${esc(p.key)}" title="Show this paper">
        <div class="p-stack-thumb">${p.teaser ? `<img src="${teaserUrl(p)}" alt="" loading="lazy">` : ""}</div>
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
  panel.classList.remove("appearance");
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
    <div class="p-thumb ">${p.teaser ? `<img src="${teaserUrl(p)}" alt="">` : `<div class="p-note" style="padding:14px">No teaser image.</div>`}</div>
    <div class="p-h">Abstract</div>
    <div class="p-abstract" id="lib-abstract"><span class="p-note">Reading the abstract…</span></div>
    <div class="p-meta">
      ${p.venue ? `<span class="venue" style="background:${venueColor(p.venue)};max-width:none">${esc(p.venue)}</span>` : ""}
      ${p.year ? `<span class="year">${esc(p.year)}</span>` : ""}
      ${counts ? `<span class="p-cites">${esc(counts)}</span>` : ""}
    </div>
    <div class="p-venue" id="lib-venue-full" hidden></div>
    ${p.nopdf ? `<div class="p-nopdf"><b>No PDF yet.</b> ${p.source ? esc(p.source[0].toUpperCase() + p.source.slice(1)) + "; " : ""}its PDF couldn't be found online (it may be behind a paywall). Add it when you have it: here, by dropping it on “Papers without a PDF” (in Settings), or by putting it into the library folder.</div>
    <div class="p-links"><button class="p-read" id="lib-attach" title="Choose this paper's PDF">Add PDF…</button><button class="p-reading" id="lib-find" title="Look for a PDF online again (arXiv, Semantic Scholar, …)">Look online</button><button class="p-reading" id="lib-preview-reading"></button></div>
    <div class="p-links">${nopdfLinks(p)}</div>`
    : `<div class="p-links"><button class="p-read" id="lib-open" title="Open this paper in the reader (or double-click the paper)">Open paper</button><button class="p-reading" id="lib-preview-reading"></button><span id="lib-links"></span></div>`}
    ${p.nopdf ? "" : `<div id="lib-paper-links"></div>`}
    <div class="p-h">In your library</div>
    <div class="p-folder-row"><span class="p-note">Folder</span>${folderPicker(LIB.data.folders.map((f) => f.id), known)}</div>
    ${p.stack && stackKeys(p.stack, p.folder).length > 1 ? `<div class="p-note p-in-stack">${STACK_SVG} In the stack “${esc(stackName(p.stack, stackKeys(p.stack, p.folder).map((k) => LIB.data.papers.find((x) => x.key === k)).sort(libByDate)))}” · <a href="#" id="lib-show-stack">Show the stack</a></div>` : ""}
    ${p.path ? `<div class="p-note"><span class="lib-preview-path" id="lib-path">${esc(p.path)}</span></div>` : ""}
    <div class="p-links p-manage">
      ${p.nopdf ? "" : `<button class="p-reading" id="lib-supp" title="Choose a supplementary material PDF to attach to this paper">${p.supp ? "Replace supplementary" : "Add supplementary material"}</button>`}
      ${p.supp ? `<button class="p-reading" id="lib-supp-del" title="Remove the supplementary material (moved to the library's .trash folder)">Remove supplementary</button>` : ""}
      ${p.teaser_own ? `<button class="p-reading" id="lib-teaser-auto" title="The teaser is a box you chose in the paper: take the one found by itself again (usually Figure 1)">Use automatic teaser</button>` : ""}
      <button class="p-reading p-danger" id="lib-del" title="Remove from the library (moved to the library's .trash folder)">Remove from library</button>
    </div>
    <div class="p-h">Notes on this paper</div>
    <div id="lib-general"></div>
    <div id="lib-cited-by"></div>`;
  mountPaperLinks($("#lib-paper-links"), `/api/library/${encodeURIComponent(key)}/links`);
  mountGeneralNotes($("#lib-general"), { url: async () => `/api/library/${key}/general` }, (n) => { p.general = n; });
  mountCitedBy($("#lib-cited-by"), { base: `/api/library/${encodeURIComponent(key)}`, from: "library", title: p.title });
  bindFolderPicker($("#panel-body .p-folder"), key, (path, to) => {
    p.path = path; p.folder = to;
    if ($("#lib-path")) $("#lib-path").textContent = path || "";
    if (LIB.page === "library") renderLibrary();
  });
  if ($("#lib-open")) $("#lib-open").onclick = () => openLibraryPaper(key);
  if ($("#lib-attach")) $("#lib-attach").onclick = () => attachPdf(key);
  if ($("#lib-find")) $("#lib-find").onclick = async (e) => {
    e.target.disabled = true;
    e.target.textContent = "Looking…";
    if (!(await findPdfOnline(key)) && e.target.isConnected) { e.target.disabled = false; e.target.textContent = "Look online"; }
  };
  if ($("#lib-supp")) $("#lib-supp").onclick = () => { LIB.suppKey = key; $("#lib-supp-file").click(); };
  if ($("#lib-supp-del")) $("#lib-supp-del").onclick = () => removeSupp(key);
  if ($("#lib-teaser-auto")) $("#lib-teaser-auto").onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await fetch(`/api/library/${key}/teaser`, { method: "DELETE" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
    } catch (err) { toast(`Could not change the teaser: ${err.message}`, 4000); e.target.disabled = false; return; }
    await renderLibrary();
    if (LIB.previewKey === key && !LIB.previewStack) previewLibraryPaper(key);
  };
  $("#lib-del").onclick = async () => {
    if (!confirm(`Remove “${p.title}” from the library?\n\nIts ${p.nopdf ? "" : "PDF, "}notes and review are moved to the .trash folder inside the library folder.`)) return;
    await fetch(`/api/library/${key}`, { method: "DELETE" });
    closePanel();
    renderLibrary();
  };
  const showStack = $("#lib-show-stack");
  if (showStack) showStack.onclick = (e) => { e.preventDefault(); previewStack(p.stack); };
  paintReading($("#lib-preview-reading"), !!p.reading);
  $("#lib-preview-reading").onclick = async () => {
    const b = $("#lib-preview-reading");
    try {
      const on = await setReading(key, !b.classList.contains("on"));
      paintReading(b, on);
      const card = document.querySelector(`#lib-body .fl-paper[data-key="${CSS.escape(key)}"] .fl-bm`);
      if (card) card.classList.toggle("on", on);
      paintReadingFilter();
      if (!on && LIB.readingOnly) renderLibrary();
    } catch (err) { toast(err.message, 4000); }
  };
  const panel = $("#panel");
  panel.classList.remove("cited-by");
  panel.classList.remove("appearance");
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  panel.scrollTop = 0;
  let d = {};
  try { d = await (await fetch(`/api/library/${key}/details`)).json(); } catch { /* offline */ }
  if (LIB.previewKey !== key || !$("#lib-abstract")) return;
  $("#lib-abstract").innerHTML = d.abstract ? esc(d.abstract) : `<span class="p-note">${p.nopdf ? "No abstract known." : "No abstract found in the PDF."}</span>`;
  if (d.venue_full && d.venue_full !== p.venue) { $("#lib-venue-full").hidden = false; $("#lib-venue-full").textContent = d.venue_full; }
  if (d.arxiv && $("#lib-links")) $("#lib-links").innerHTML = `<a href="https://arxiv.org/abs/${esc(d.arxiv)}" target="_blank" rel="noopener">arXiv ↗</a>`;
}

// the paper shown in the panel is outlined (also after the list is drawn again)
function markPreviewed() {
  const open = $("#panel").classList.contains("open") || LIB.previewKey;
  document.querySelectorAll("#lib-body .previewed").forEach((x) => x.classList.remove("previewed"));
  if (!open || !LIB.previewKey) return;
  document.querySelectorAll(`#lib-body [data-key="${CSS.escape(LIB.previewKey)}"]`).forEach((x) => x.classList.add("previewed"));
}

async function openLibraryPaper(key) {
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (p?.nopdf) {
    toast("This paper has no PDF yet: add it in its side panel.", 3500);
    if (LIB.page === "library") previewLibraryPaper(key);
    return;
  }
  LIB.previewKey = null;
  closePanel();
  toast(`Opening “${p ? p.title : "paper"}”…`);
  try {
    const r = await fetch(`/api/library/${key}/open`, { method: "POST" });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    toast("");
    if (d.id !== state.jobId) { state.trail = []; goToJob(d.id, p ? p.title : ""); }    // a fresh start, no Back trail
    else { if (!readerOn()) setMode("reader"); goPage(null); refreshOpenPaper(); }
  } catch (e) {
    toast(e.message, 4000);
  }
}

function setupLibrary() {
  paintVenues();
  setupAppearance();
  paintGroupsButton();
  $("#lib-groups").addEventListener("click", (e) => { e.stopPropagation(); toggleGroupsMenu(); });
  paintCompact();
  $("#lib-compact").addEventListener("click", fmapCompactNow);
  paintEdit();
  // holding Ctrl (Command on a Mac) is edit mode for as long as it is held
  const holdCtrl = (on) => { if (LIB.ctrl !== on) { LIB.ctrl = on; paintEdit(); } };
  document.addEventListener("keydown", (e) => holdCtrl(modKey(e)));
  document.addEventListener("keyup", (e) => holdCtrl(modKey(e)));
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
    if (key !== "view" || was === b.dataset.v || !LIB.data) applyLibView();
    if (key !== "view" || was === b.dataset.v) return;
    // at once from what is known; the library is read again behind it (it can take a second or more)
    const known = !!LIB.data;
    if (known) paintLibrary();
    renderLibrary({ refresh: known });
  });
  seg("#lib-view", "view", "paper-map-lib-view");
  setupMap();
  setupFileList();
  $("#btn-library").onclick = () => goPage("library");
  $("#btn-to-paper").onclick = () => goPage(null);
  $("#btn-settings").onclick = () => goPage(LIB.page === "settings" && state.jobId ? null : "settings");
  $("#lib-add").onclick = () => openStart();
  // Escape on a page goes back to the open paper
  document.addEventListener("keydown", (e) => {
    // Esc closes a paper's preview first (whichever of the two Esc handlers runs first)
    if (e.key === "Escape" && (LIB.previewKey || performance.now() - (LIB.previewClosedAt || 0) < 100)) { closePanel(); return; }
    if (e.key === "Escape" && LIB.page && state.paper && $("#empty").hidden && !e.target.matches("input, textarea, select")) goPage(null);
  });

  $("#lib-new-folder").onclick = () => { if (isCanvasView()) fmapNewFolder(); else flNewFolder(); };   // the Map: in the middle of the view; the list: in the folder that is open

  const body = $("#lib-body");
  // supplementary material: chosen with the button in a paper's preview
  const suppInput = $("#lib-supp-file");
  suppInput.onchange = () => { if (LIB.suppKey && suppInput.files.length) attachSupp(LIB.suppKey, [...suppInput.files]); suppInput.value = ""; };
  // (on the map, the double click comes from the map, which holds the pointer: the card under it)
  body.addEventListener("dblclick", (e) => {
    if (e.target.closest?.("input, select")) return;
    const at = e.target.closest?.(".map-stage") ? document.elementFromPoint(e.clientX, e.clientY) : e.target;
    const row = at?.closest?.(".map-card");
    if (row) openLibraryPaper(row.dataset.key);
  });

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
    $("#st-suggest").innerHTML = s.suggestions.length
      ? `<span class="st-label">Found on this computer:</span>` + s.suggestions.map((x) => `<button class="btn st-sug" data-path="${esc(x.path)}" title="${esc(x.path)}">${x.path === s.library_dir ? `${esc(x.name)} · in use` : x.papers ? `${esc(x.name)} · library with ${nPapers(x.papers)}` : `New library in ${esc(x.name)}`}</button>`).join("")
      : "";
    LIB.settings = s;
    paintNoPdfButton();
    renderWelcome(s);
    showVersion(s);
    checkDir();
  } catch {
    $("#st-status").textContent = "Could not read the settings.";
  }
}

const nPapers = (n) => (n === 1 ? "1 paper" : `${n} papers`);
const inGB = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

// what the folder in the field would mean, before it is used. Papers are copied only into a folder without
// a library, unless ticked
let dirRun = 0;
async function checkDir() {
  const run = ++dirRun, dir = $("#st-dir").value.trim();
  const show = (info, copy, on) => {
    $("#st-info").textContent = info; $("#st-info").hidden = !info;
    $("#st-copy-text").textContent = copy; $("#st-copy-row").hidden = !copy; $("#st-copy").checked = !!copy && on;
  };
  $("#st-save").disabled = true;
  if (!dir) { show("", ""); return null; }
  let d;
  try {
    const r = await fetch("/api/settings/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ library_dir: dir }) });
    d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
  } catch (e) { if (run === dirRun) show(e.message, ""); return null; }
  if (run !== dirRun) return null;                   // another folder was entered meanwhile
  $("#st-save").disabled = d.inside || (d.same && !LIB.settings?.first_run);
  if (d.same) show(LIB.settings?.first_run ? "" : "This is the library in use.", "");
  else if (d.inside) show("This folder is inside the current library. Choose one outside it.", "");
  else if (d.papers) show(`This folder already has a library with ${nPapers(d.papers)}. It is opened as it is.`, d.copy ? `Also copy ${d.copy === 1 ? "the 1 paper" : `the ${d.copy} papers`} it doesn't have from the current library (${inGB(d.bytes)})` : "", false);
  else show(d.copy ? "This folder has no library yet." : "A new library is made in this folder.", d.copy ? `Copy the ${nPapers(d.copy)} of the current library to it (${inGB(d.bytes)}); otherwise the new library is empty` : "", true);
  return { ...d, dir };
}

// the first start: no library chosen yet. One already in a cloud folder is filled in
function renderWelcome(s) {
  $("#st-welcome").hidden = !s.first_run;
  if (!s.first_run) return;
  const have = s.suggestions.filter((x) => x.papers).sort((a, b) => b.papers - a.papers)[0];
  const pick = have || s.suggestions[0];
  if (pick) $("#st-dir").value = pick.path;
  $("#st-welcome-text").textContent = have
    ? `Your library was found on this computer, with ${have.papers} papers. Click “Use this folder” to open it.`
    : "Choose the folder your papers and notes are kept in, best one inside your cloud folder, then click “Use this folder”. If you have a library already, choose its folder.";
}

async function showVersion(s) {
  $("#st-version").textContent = `Paper Lib ${s.version}`;
  try {
    const u = await (await fetch("/api/app/update")).json();
    if (u.newer) $("#st-version").innerHTML = `Paper Lib ${esc(s.version)} · <a href="${esc(u.url)}" target="_blank" rel="noopener">Version ${esc(u.newer)} is available ↗</a>`;
  } catch { /* offline */ }
}

// a new install opens the settings, to choose the library
async function checkFirstRun() {
  try { if ((await (await fetch("/api/settings")).json()).first_run && !state.jobId) goPage("settings"); } catch { /* the page says so itself */ }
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
    if (b) { $("#st-dir").value = b.dataset.path; checkDir(); }
  });
  let typed = 0;
  $("#st-dir").addEventListener("input", () => { $("#st-save").disabled = true; clearTimeout(typed); typed = setTimeout(checkDir, 400); });
  $("#st-browse").onclick = async () => {
    $("#st-status").textContent = "A folder dialog is open (it may be behind this window)…";
    try {
      const r = await fetch("/api/settings/browse", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ initial: $("#st-dir").value }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.statusText);
      if (d.path) { $("#st-dir").value = d.path; checkDir(); }
      $("#st-status").textContent = "";
    } catch (e) {
      $("#st-status").textContent = e.message;
    }
  };
  $("#st-save").onclick = async () => {
    const dir = $("#st-dir").value.trim();
    if (!dir) return;
    const want = $("#st-copy").checked, info = await checkDir();
    if (!info || $("#st-save").disabled) return;
    const copy = want && info.copy > 0;
    $("#st-copy").checked = copy;
    if (copy && !confirm(`Copy ${nPapers(info.copy)} (${inGB(info.bytes)}) to this folder?\n\n${dir}\n\nPaper Lib then uses the library there. The current one stays where it is, but new papers and notes are no longer saved in it.`)) return;
    $("#st-save").disabled = true;
    $("#st-status").textContent = copy ? `Copying ${inGB(info.bytes)}… This can take a few minutes.` : "Opening…";
    try {
      const r = await fetch("/api/settings", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ library_dir: dir, copy }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.statusText);
      // everything afresh: nothing of the other library (its Map, an open paper) may be saved into this one
      location.hash = "library";
      location.reload();
    } catch (e) {
      $("#st-status").textContent = e.message;
      $("#st-save").disabled = false;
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

function applyHiddenGroups() {
  saveHidden();
  paintGroupsButton();
  if (isCanvasView() && LIB.data) { drawCanvas(); mapFit(); }      // packed anew, all of it in view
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
