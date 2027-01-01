// Library, List view: the library like a file browser. One folder at a time (the path is shown at the
// top and every part of it can be clicked or dropped on), the folder's sub-folders first, then its
// papers, one row each, on the whole width: teaser, title, conference and year, authors, date added.
//   click          a paper: its preview in the side panel          a folder: selects it
//   double click   a paper: opens it                               a folder: opens it in this list
//   drag           a paper onto a folder, the ".." row or a part of the path: moves it there
// The search (title, authors, conference, abstract) looks through the whole library. The columns' titles
// sort the list. Uses the globals of app.js and library.js.
"use strict";

const FL = {
  path: (() => { try { return localStorage.getItem("paper-map-lib-path") || ""; } catch { return ""; } })(),
  sort: (() => {
    try { const s = JSON.parse(localStorage.getItem("paper-map-lib-sort")); if (s && s.key && (s.dir === "asc" || s.dir === "desc")) return s; } catch { /* none */ }
    return { key: "name", dir: "asc" };
  })(),
  q: "",             // the search text
  hits: null,        // the server's answer for the search text: { q, keys: Set, snippets, pending }
  seq: 0, tries: 0,
  sel: null,         // the selected row: "paper:<key>", "folder:<id>" or "up"
  drag: null,        // the key of the paper being dragged
};

const FL_SVG = {
  folder: `<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" fill="currentColor"/></svg>`,
  up: `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 19V6M6 11l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  search: `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M15 15l5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
  home: `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3.5 11 12 4l8.5 7M6 9.5V20h12V9.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

// ---------------------------------------------------------------------------- sorting
// the value a column sorts by (null: nothing there, always last). Folders are always above the papers.
const FL_LAST = (p) => {
  const a = (p.authors && p.authors[0]) || "";
  return a.trim().split(/\s+/).pop().toLowerCase();         // the first author's family name
};
const FL_KEYS = {
  name: (p) => String(p.title || "").toLowerCase(),
  venue: (p) => (p.venue ? p.venue.toLowerCase() : null),
  date: (p) => (p.year ? p.year * 10000 + (parseInt(String(p.arxiv || "").slice(0, 4), 10) || 0) : null),   // the year, then the arXiv month
  author: (p) => FL_LAST(p) || null,
  added: (p) => p.added || null,
  folder: (p) => (p.folder || "").toLowerCase() || null,
};
// a click on a column's title: that column ascending (dates: newest first); again: the other way round
const FL_FIRST = { name: "asc", venue: "asc", date: "desc", author: "asc", added: "desc", folder: "asc" };

function flSortPapers(list, sort = FL.sort, keys = FL_KEYS) {
  const key = keys[sort.key] || keys.name, sign = sort.dir === "asc" ? 1 : -1;
  const tie = (a, b) => String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base", numeric: true });
  return [...list].sort((a, b) => {
    const x = key(a), y = key(b);
    if (x === null && y === null) return tie(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    const c = typeof x === "number" ? x - y : x.localeCompare(y, undefined, { numeric: true });
    return c ? c * sign : tie(a, b);
  });
}

// ---------------------------------------------------------------------------- search
const flFold = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const flTerms = () => flFold(FL.q).split(/\s+/).filter(Boolean);

// before the server has answered: the words in the title, authors and conference
function flQuick(p, terms) {
  const h = flFold([p.title, (p.authors || []).join(" "), p.venue, p.year].join(" "));
  return terms.every((t) => h.includes(t));
}

// the words found in a text, marked
function flMark(text, terms) {
  const s = String(text || "");
  if (!terms.length) return esc(s);
  const f = flFold(s);
  if (f.length !== s.length) return esc(s);                  // letters that fold to another length: no marks
  const hit = new Array(s.length).fill(false);
  for (const t of terms) for (let i = f.indexOf(t); i >= 0; i = f.indexOf(t, i + t.length)) for (let k = i; k < i + t.length; k++) hit[k] = true;
  let out = "", open = false;
  for (let i = 0; i < s.length; i++) {
    if (hit[i] !== open) { out += open ? "</mark>" : "<mark>"; open = hit[i]; }
    out += esc(s[i]);
  }
  return out + (open ? "</mark>" : "");
}

// a key -> does the paper match the search text: by the server's answer once it has come, until then by the
// title, authors and conference
function flMatcher() {
  const terms = flTerms(), hits = FL.hits && FL.hits.q === FL.q.trim() ? FL.hits : null;
  if (hits) return (key) => hits.keys.has(key);
  const by = new Map((LIB.data?.papers || []).map((p) => [p.key, p]));
  return (key) => { const p = by.get(key); return !!p && flQuick(p, terms); };
}

// the search text changed (or its answer came): the list or the map shows it
function flRefresh() {
  if (LIB.view === "list") renderFileList();
  else if (isCanvasView()) mapApplySearch();
}

async function flSearch() {
  const q = FL.q.trim(), my = ++FL.seq;
  clearTimeout(FL.pollTimer);
  if (!q) { FL.hits = null; flRefresh(); return; }
  try {
    const d = await (await fetch("/api/library-search?q=" + encodeURIComponent(q))).json();
    if (my !== FL.seq) return;
    FL.hits = { q, keys: new Set(d.keys), snippets: d.snippets || {}, pending: d.pending || 0 };
    flRefresh();
    // abstracts not read yet are being read: ask again in a moment
    if (d.pending && FL.tries++ < 80) {
      FL.pollTimer = setTimeout(() => { if (FL.q.trim() === q && (LIB.view === "list" || isCanvasView()) && LIB.page === "library") flSearch(); }, 3000);
    }
  } catch { /* offline: what was found by the titles stays */ }
}

// ---------------------------------------------------------------------------- the list
// a paper's row; with its folder, and with a date of its own in the last column, where asked for
function flPaperRow(p, { terms = [], snip = "", where = false, added = p.added, sel = false, drag = true } = {}) {
  const folder = LIB.data.folders.some((f) => f.id === p.folder) ? p.folder : "";
  return `<div class="fl-row fl-paper${p.nopdf ? " nopdf" : ""}${sel ? " sel" : ""}${LIB.previewKey === p.key ? " previewed" : ""}"${drag ? ` draggable="true"` : ""} data-key="${esc(p.key)}" title="Click for the preview, double click to open">
      <div class="fl-ico">${p.teaser ? `<img src="${teaserUrl(p)}" alt="" loading="lazy" draggable="false">` : `<span class="fl-noimg">PDF</span>`}</div>
      <div class="fl-name">${p.nopdf ? `<span class="lib-nopdf" title="No PDF yet">No PDF</span>` : ""}<span class="fl-t" title="${esc(p.title)}">${flMark(p.title, terms)}</span>${snip ? `<span class="fl-snip">${flMark(snip, terms)}</span>` : ""}</div>
      <div class="fl-venue">${venueTag(p)}</div>
      <div class="fl-date" title="${p.arxiv ? "Date of the arXiv preprint" : "Year"}">${esc(flDate(p))}</div>
      <div class="fl-auth" title="${esc((p.authors || []).join(", "))}">${flMark(authorLine(p.authors), terms)}</div>
      ${where ? `<div class="fl-where" title="${esc(folderLabel(folder))}">${flMark(folderLabel(folder), terms)}</div>` : ""}
      <div class="fl-added">${esc(fmtDate(added))}</div>
      <div class="fl-act"><button class="fl-bm${p.reading ? " on" : ""}" title="${p.reading ? "On your reading list (click to take it off)" : "Put on your reading list"}" aria-label="Reading list">${BOOKMARK_SVG}</button></div>
    </div>`;
}

// the date of a paper: the month of its arXiv preprint ("Mar 2024", from 2403.xxxxx), else its year
const FL_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function flDate(p) {
  const m = /^(\d\d)(\d\d)\./.exec(String(p.arxiv || ""));
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${FL_MONTHS[+m[2] - 1]} ${2000 + +m[1]}`;
  return p.year ? String(p.year) : "";
}
const flOwn = (p, known) => (known.has(p.folder) ? p.folder : "");

function flCrumbs() {
  const parts = FL.path ? FL.path.split("/") : [];
  let acc = "";
  const items = [`<button class="fl-crumb" data-path="" title="The library folder">${FL_SVG.home}<span>Library</span></button>`];
  parts.forEach((name, i) => {
    acc = acc ? acc + "/" + name : name;
    const last = i === parts.length - 1;
    items.push(`<span class="fl-sep">›</span>${last ? `<span class="fl-crumb cur" data-path="${esc(acc)}">${esc(name)}</span>` : `<button class="fl-crumb" data-path="${esc(acc)}">${esc(name)}</button>`}`);
  });
  return items.join("");
}

function flShell() {
  const box = $("#lib-body");
  if (box.querySelector(":scope > .fl")) return box.querySelector(":scope > .fl");
  box.innerHTML = `<div class="fl">
    <div class="fl-nav">
      <button class="fl-upbtn" id="fl-up" title="Up one folder (Backspace)" aria-label="Up one folder">${FL_SVG.up}</button>
      <nav class="fl-path" id="fl-path" aria-label="Where you are"></nav>
      <label class="fl-search" title="Search the whole library: title, authors, conference and abstract (${MOD}F)">
        ${FL_SVG.search}<input id="fl-q" type="search" placeholder="Search title, authors, abstract…" autocomplete="off" spellcheck="false">
      </label>
    </div>
    <div class="fl-head" id="fl-head"></div>
    <div class="fl-rows" id="fl-rows" tabindex="-1"></div>
    <div class="fl-status" id="fl-status"></div>
  </div>`;
  $("#fl-q").value = FL.q;
  return box.querySelector(":scope > .fl");
}

function flHeadHtml(where, sort = FL.sort) {
  const b = (k, label, cls = "") => {
    const on = sort.key === k;
    return `<button class="fl-h ${cls}${on ? " on" : ""}" data-sort="${k}" title="Sort by ${label.toLowerCase()}">${label}${on ? `<span class="arr">${sort.dir === "asc" ? "▲" : "▼"}</span>` : ""}</button>`;
  };
  return `<span class="fl-h-ico"></span>${b("name", "Name")}${b("venue", "Conference")}${b("date", "Date")}${b("author", "Authors")}${where ? b("folder", "Folder") : ""}${b("added", "Added", "right")}<span></span>`;
}

function renderFileList() {
  const { papers, folders } = LIB.data;
  const box = $("#lib-body");
  const fl = flShell();
  const known = new Set(folders.map((f) => f.id));
  if (FL.path && !known.has(FL.path)) FL.path = "";
  const terms = flTerms();
  const searching = terms.length > 0;
  const colors = groupColors(folders.map((f) => f.id));

  fl.classList.toggle("searching", searching);
  $("#fl-path").innerHTML = searching
    ? `<span class="fl-sep">Search in the whole library</span><button class="fl-crumb" id="fl-clear" title="Clear the search (Esc)">Clear ×</button>`
    : flCrumbs();
  $("#fl-up").disabled = searching || !FL.path;
  $("#fl-head").innerHTML = flHeadHtml(searching);

  // what is listed: the folder's sub-folders and papers, or the papers found in the whole library
  let subs = [], list;
  const serverHits = FL.hits && FL.hits.q === FL.q.trim() ? FL.hits : null;
  if (searching) {
    list = papers.filter((p) => (serverHits ? serverHits.keys.has(p.key) : flQuick(p, terms)));
  } else {
    list = papers.filter((p) => flOwn(p, known) === FL.path);
    const total = (id) => papers.filter((p) => flOwn(p, known) === id || flOwn(p, known).startsWith(id + "/")).length;
    subs = folders.filter((f) => (f.parent || "") === FL.path)
      .map((f) => ({ f, papers: total(f.id), folders: folders.filter((g) => g.parent === f.id).length }));
    const sign = FL.sort.key === "name" && FL.sort.dir === "desc" ? -1 : 1;
    subs.sort((a, b) => sign * a.f.name.localeCompare(b.f.name, undefined, { sensitivity: "base", numeric: true }));
  }
  list = flSortPapers(list);

  const rows = [];
  if (!searching && FL.path) rows.push(`<div class="fl-row fl-up${FL.sel === "up" ? " sel" : ""}" data-up="1" title="Up one folder (double click)"><div class="fl-ico">${FL_SVG.up}</div><div class="fl-name"><span class="fl-t">..</span></div><span></span><span></span><span></span><span></span><span></span></div>`);
  for (const s of subs) {
    const c = colors[s.f.id];
    const what = [s.folders ? `${s.folders} folder${s.folders === 1 ? "" : "s"}` : "", `${s.papers} paper${s.papers === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
    rows.push(`<div class="fl-row fl-folder${FL.sel === "folder:" + s.f.id ? " sel" : ""}" draggable="true" data-folder="${esc(s.f.id)}" title="${esc(s.f.id)} (double click to open)">
      <div class="fl-ico" style="${c ? `${groupVars(c)}color:var(--g-ink)` : ""}">${FL_SVG.folder}</div>
      <div class="fl-name"><span class="fl-t">${esc(s.f.name)}</span></div>
      <span class="fl-venue"></span><span class="fl-date"></span><div class="fl-auth muted">${what}</div><span class="fl-added"></span>
      <div class="fl-act"><button class="fl-ren" title="Rename this folder (F2)">✎</button><button class="fl-mv" title="Move this folder into another one, or merge it with one">${MOVE_SVG}</button><button class="fl-del" title="Delete this folder (its papers and sub-folders move up one level)">×</button></div>
    </div>`);
  }
  for (const p of list) rows.push(flPaperRow(p, { terms, snip: searching && serverHits?.snippets[p.key], where: searching, sel: FL.sel === "paper:" + p.key }));
  if (!rows.length) {
    const none = searching ? `Nothing found for “${esc(FL.q.trim())}”.`
      : FL.path ? "This folder is empty. Drag papers here, or add one with <b>Add paper</b>." : "No papers yet. Add one with <b>Add paper</b> (a PDF, an arXiv ID or a link) or drop PDFs here.";
    rows.push(`<p class="lib-empty fl-empty">${none}</p>`);
  }
  $("#fl-rows").innerHTML = rows.join("");

  const status = [];
  if (!searching) { if (subs.length) status.push(`${subs.length} folder${subs.length === 1 ? "" : "s"}`); status.push(`${list.length} paper${list.length === 1 ? "" : "s"}`); }
  else status.push(`${list.length} paper${list.length === 1 ? "" : "s"} found`);
  if (searching && serverHits?.pending) status.push(`reading the abstracts of ${serverHits.pending} more papers… (the search is complete once this is gone)`);
  $("#fl-status").textContent = status.join(" · ");
  markPreviewed();
}

// the way to a folder of the list (also from a link in the path)
function flGo(path) {
  FL.path = path || "";
  FL.sel = null;
  try { localStorage.setItem("paper-map-lib-path", FL.path); } catch { /* private */ }
  if (FL.q) { FL.q = ""; FL.hits = null; const q = $("#fl-q"); if (q) q.value = ""; }
  closePanel();
  renderFileList();
  $("#library-page").scrollTop = 0;
}

// ---------------------------------------------------------------------------- folders
async function flNewFolder() {
  let id;
  try { ({ id } = await folderCall("/api/library-folders", "POST", { name: "New folder", ...(FL.path ? { parent: FL.path } : {}) })); } catch (e) { toast(e.message, 4000); return; }
  if (FL.q) flGo(FL.path);
  await renderLibrary();
  flRename(id);
}

// the folder's name made editable in its row: Enter (or leaving the field) renames it on disk, Escape keeps it
function flRename(id) {
  const row = $(`#lib-body .fl-folder[data-folder="${CSS.escape(id)}"]`);
  if (!row) return;
  const cell = row.querySelector(".fl-name"), old = id.split("/").pop();
  cell.innerHTML = `<input class="fl-rename" value="${esc(old)}" maxlength="80" spellcheck="false">`;
  const inp = cell.querySelector("input");
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const name = inp.value.trim();
    // the field goes first: while it is there (and focused) the library is not redrawn
    cell.innerHTML = `<span class="fl-t">${esc(save && name ? name : old)}</span>`;
    if (save && name && name !== old) {
      try { await folderCall(folderUrl(id), "PATCH", { name }); } catch (e) { toast(e.message, 4000); }
    }
    renderLibrary();
  };
  inp.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); inp.blur(); }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  inp.addEventListener("blur", () => finish(true));
  inp.addEventListener("click", (e) => e.stopPropagation());
  inp.addEventListener("dblclick", (e) => e.stopPropagation());
  inp.focus();
  inp.select();
}

// where a paper added now goes: the folder that is open in the list view ("" = the library folder
// itself: not in the list view, while searching, or when the folder is gone)
function addFolder() {
  if (LIB.page !== "library" || LIB.view !== "list" || FL.q.trim()) return "";
  return FL.path && LIB.data?.folders.some((f) => f.id === FL.path) ? FL.path : "";
}
const addedTo = (f) => (f ? `the folder “${f.split("/").pop()}”` : "the library");

// ---------------------------------------------------------------------------- moving papers
async function flMove(key, folder) {
  const p = LIB.data.papers.find((x) => x.key === key);
  if (!p || (p.folder || "") === folder) return;
  try {
    const d = await folderCall(`/api/library/${key}`, "PATCH", { folder });
    toast(`Moved to ${folder ? folder.split("/").join(" / ") : "the library folder (Unsorted)"}.`, 2200);
    if (d.path) p.path = d.path;
  } catch (e) { toast(e.message, 4000); }
  renderLibrary();
}

// ---------------------------------------------------------------------------- selection and keys
function flRowEl(sel) {
  if (!sel) return null;
  if (sel === "up") return $("#lib-body .fl-up");
  const [kind, id] = [sel.slice(0, sel.indexOf(":")), sel.slice(sel.indexOf(":") + 1)];
  return $(`#lib-body .fl-${kind}[${kind === "paper" ? "data-key" : "data-folder"}="${CSS.escape(id)}"]`);
}
const flSelOf = (row) => (row.classList.contains("fl-up") ? "up" : row.classList.contains("fl-folder") ? "folder:" + row.dataset.folder : "paper:" + row.dataset.key);

function flSelect(row, { preview = false } = {}) {
  document.querySelectorAll("#lib-body .fl-row.sel").forEach((x) => x.classList.remove("sel"));
  FL.sel = row ? flSelOf(row) : null;
  if (!row) return;
  row.classList.add("sel");
  row.scrollIntoView({ block: "nearest" });
  if (row.classList.contains("fl-paper")) { if (preview) previewLibraryPaper(row.dataset.key); }
  else if (LIB.previewKey) closePanel();
}

const flParent = () => (FL.path.includes("/") ? FL.path.slice(0, FL.path.lastIndexOf("/")) : "");

function flOpenRow(row) {
  if (row.classList.contains("fl-paper")) openLibraryPaper(row.dataset.key);
  else if (row.classList.contains("fl-folder")) flGo(row.dataset.folder);
  else if (row.classList.contains("fl-up")) flGo(flParent());
}

function setupFileList() {
  const body = $("#lib-body");
  const inList = (e) => LIB.view === "list" && LIB.page === "library" && !!body.querySelector(":scope > .fl");

  // search
  let typing;
  body.addEventListener("input", (e) => {
    if (e.target.id !== "fl-q" && e.target.id !== "map-q") return;
    FL.q = e.target.value;
    FL.tries = 0;
    flRefresh();                              // at once, by the titles and authors; then by the server's answer
    clearTimeout(typing);
    typing = setTimeout(flSearch, 250);
  });
  body.addEventListener("keydown", (e) => {
    if ((e.target.id === "fl-q" || e.target.id === "map-q") && e.key === "Escape") { e.stopPropagation(); FL.q = ""; e.target.value = ""; flSearch(); e.target.blur(); }
    if (e.target.id === "fl-q" && (e.key === "Enter" || e.key === "ArrowDown")) { e.preventDefault(); e.target.blur(); const r = $("#lib-body .fl-row:not(.fl-up)"); if (r) flSelect(r); }
  });

  // clicks
  body.addEventListener("click", async (e) => {
    if (!inList(e)) return;
    const t = e.target;
    if (t.closest("#fl-up")) { if (!$("#fl-up").disabled) flGo(flParent()); return; }
    const crumb = t.closest(".fl-crumb[data-path]");
    if (crumb && crumb.tagName === "BUTTON") { flGo(crumb.dataset.path); return; }
    if (t.closest("#fl-clear")) { FL.q = ""; $("#fl-q").value = ""; flSearch(); return; }
    const h = t.closest(".fl-h[data-sort]");
    if (h) {
      const k = h.dataset.sort;
      FL.sort = FL.sort.key === k ? { key: k, dir: FL.sort.dir === "asc" ? "desc" : "asc" } : { key: k, dir: FL_FIRST[k] };
      try { localStorage.setItem("paper-map-lib-sort", JSON.stringify(FL.sort)); } catch { /* private */ }
      renderFileList();
      return;
    }
    const row = t.closest(".fl-row");
    if (!row) return;
    const bm = t.closest(".fl-bm");
    if (bm) {
      e.stopPropagation();
      const key = row.dataset.key;
      try {
        const on = await setReading(key, !bm.classList.contains("on"));
        bm.classList.toggle("on", on);
        bm.title = on ? "On your reading list (click to take it off)" : "Put on your reading list";
        if (LIB.previewKey === key && $("#lib-preview-reading")) paintReading($("#lib-preview-reading"), on);
      } catch (err) { toast(err.message, 4000); }
      return;
    }
    if (t.closest(".fl-ren")) { flRename(row.dataset.folder); return; }
    if (t.closest(".fl-mv")) { moveFolderAsk(row.dataset.folder); return; }
    if (t.closest(".fl-del")) { deleteFolderAsk(row.dataset.folder); return; }
    if (t.closest("input")) return;
    flSelect(row, { preview: true });
  });
  body.addEventListener("dblclick", (e) => {
    if (!inList(e)) return;
    const row = e.target.closest(".fl-row");
    if (row && !e.target.closest("button, input")) flOpenRow(row);
  });
  // a click on the empty part of the list: nothing selected
  body.addEventListener("mousedown", (e) => {
    if (inList(e) && e.target.id === "fl-rows") { document.querySelectorAll("#lib-body .fl-row.sel").forEach((x) => x.classList.remove("sel")); FL.sel = null; }
  });

  // dragging a paper or a folder onto a folder, the ".." row or a part of the path
  const dropOf = (e) => {
    let t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    const el = t?.closest?.(".fl-folder, .fl-up, .fl-crumb[data-path]");
    if (!el || (el.classList.contains("cur"))) return null;
    if (el.classList.contains("fl-folder")) return { el, folder: el.dataset.folder };
    if (el.classList.contains("fl-up")) return { el, folder: flParent() };
    return { el, folder: el.dataset.path };
  };
  const clearDrop = () => body.querySelectorAll(".fl-drop").forEach((x) => x.classList.remove("fl-drop"));
  body.addEventListener("dragstart", (e) => {
    const row = e.target.closest?.(".fl-paper, .fl-folder");
    if (!row || !inList(e) || row.querySelector(".fl-rename")) return;
    FL.drag = row.dataset.key || null;
    FL.dragFolder = row.dataset.folder || null;
    LIB.fdrag = true;
    e.dataTransfer.setData("application/x-fl-paper", FL.drag || "");
    e.dataTransfer.setData("text/plain", FL.drag || FL.dragFolder);       // some browsers start a drag only with text
    e.dataTransfer.effectAllowed = "move";
    row.classList.add("dragging");
    body.classList.add("fl-dragging");
    setTimeout(closePanel, 0);             // the preview is out of the way while a paper is carried
  });
  body.addEventListener("dragover", (e) => {
    if (!FL.drag && !FL.dragFolder) return;
    const t = dropOf(e);
    clearDrop();
    if (t && !(FL.dragFolder && !canMoveFolder(FL.dragFolder, t.folder))) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; t.el.classList.add("fl-drop"); }
  });
  body.addEventListener("dragleave", (e) => { if (!e.relatedTarget || !body.contains(e.relatedTarget)) clearDrop(); });
  body.addEventListener("drop", (e) => {
    if (!FL.drag && !FL.dragFolder) return;
    const t = dropOf(e), key = FL.drag, dir = FL.dragFolder;
    if (t) { e.preventDefault(); e.stopPropagation(); }
    clearDrop();
    if (t && key) flMove(key, t.folder);
    if (t && dir && canMoveFolder(dir, t.folder)) {        // (a folder of that name there: the dialog asks)
      LIB.fdrag = false;
      if (folderNamed(t.folder, dir.split("/").pop())) moveFolderAsk(dir, t.folder); else moveFolderTo(dir, t.folder, false);
    }
  });
  body.addEventListener("dragend", () => {
    FL.drag = FL.dragFolder = null;
    LIB.fdrag = false;
    clearDrop();
    body.classList.remove("fl-dragging");
    body.querySelectorAll(".fl-row.dragging").forEach((x) => x.classList.remove("dragging"));
    if (LIB.renderLater) renderLibrary();
  });

  // the keyboard: arrows, Enter, Backspace, F2, and Ctrl+F (⌘F on a Mac) for the search
  document.addEventListener("keydown", (e) => {
    const find = modKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
    // on the Map: its search box
    if (isCanvasView() && LIB.page === "library" && find && $("#map-q")) {
      e.preventDefault(); $("#map-q").focus(); $("#map-q").select(); return;
    }
    if (!inList(e) || e.altKey) return;
    if (find) { e.preventDefault(); $("#fl-q").focus(); $("#fl-q").select(); return; }
    if (e.ctrlKey || e.metaKey || e.target.closest?.("input, textarea, select, [contenteditable]") || $("#lib-body .fl-rename")) return;
    const rows = [...body.querySelectorAll(".fl-row")];
    const cur = rows.findIndex((r) => r.classList.contains("sel"));
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = cur < 0 ? (e.key === "ArrowDown" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
      if (rows[i]) flSelect(rows[i], { preview: $("#panel").classList.contains("open") });
    } else if (e.key === "Enter" && cur >= 0) { e.preventDefault(); flOpenRow(rows[cur]); }
    else if (e.key === "Backspace" && FL.path && !FL.q) { e.preventDefault(); flGo(flParent()); }
    else if (e.key === "F2" && cur >= 0 && rows[cur].classList.contains("fl-folder")) { e.preventDefault(); flRename(rows[cur].dataset.folder); }
  });
}
