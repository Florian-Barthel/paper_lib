// Reader: the paper's pages from top to bottom, with a card in the margin next to every
// citation. Uses the globals of app.js (state, $, esc, fillCard, openPanel, hover, CW, CH).
"use strict";

const READER = {
  PAD: 24,          // around the document
  PAGE_GAP: 18,     // between pages
  GUTTER: 34,       // between the page and the margin cards
  CARD_GAP: 10,     // between margin cards
  MERGE: 80,        // points: the same paper cited again within this distance on a page gets no new card
  MIN_PAGE: 520,    // narrowest page before two-sided margins give way to one margin on the right
  // columns of cards per margin (Settings; kept in the browser)
  SUPP_GAP: 56,     // between the paper and its supplementary material
  MAX_COLS: (() => { try { return Math.min(3, Math.max(1, +localStorage.getItem("paper-map-card-cols") || 2)); } catch { return 2; } })(),
  SMALL_H: 36,      // height of a card in the reader (the small card style)
  SMALL_GAP: 6,     // between small cards
  items: [],        // one entry per card: {ref, section, page, side, rects, y, block, card: {x, y}}
  blocks: [],       // cards of citations written in one bracket: {side, y, items, box: {x, y, w, h}}
  pageBoxes: [],    // {x, y, w, h} of every page, in reader pixels
  built: null,      // job id the reader was built for
  notes: [],        // the reader's notes: {id, rects: [[page, x0, y0, x1, y1]] in PDF points, quote, text, draft};
                    // box: true for a note on a box drawn around a figure or formula (one rect, no quote)
  boxMode: false,   // drawing a box for a note
  goNote: null,     // {key, id}: a note to show once its paper is open (from the page with all notes)
  notesJob: null,   // job the notes were loaded for
  noteBlocks: [],   // notes as layout blocks (built by renderNotes)
  showCards: true,
  showNotes: true,
  categories: {},   // note color id -> category name ("Strengths"), kept in the browser
  lastColor: "yellow",   // the selected color: new notes get it
  activeColors: ["yellow", "green", "red"],   // the colors offered (palette in the reader, note pickers)
  notesGroup: "section", // notes page: "section" or "category"
  perRow: 1,        // pages next to each other (1 to 4). From 2 on there are no margins: cited papers show
                    // when their number is hovered, notes when their text is
  zoom: 1,          // CSS zoom of the whole document (pages, cards and lines together), one per perRow
  MIN_ZOOM: 0.3,
  MAX_ZOOM: 4,
};
// note colors; each can be named as a category on the notes page
const NOTE_COLORS = [
  { id: "yellow", name: "Yellow", bg: "#fff3b0", border: "#f0d060", line: "#e0b400", ink: "#3d3415", mark: "255, 212, 10" },
  { id: "green", name: "Green", bg: "#d8f5dc", border: "#8fd19e", line: "#2f9e44", ink: "#163d1f", mark: "64, 192, 87" },
  { id: "red", name: "Red", bg: "#ffe0e0", border: "#f3a5a5", line: "#e03131", ink: "#4a1414", mark: "250, 82, 82" },
  { id: "blue", name: "Blue", bg: "#dcebfd", border: "#94bdf0", line: "#1c7ed6", ink: "#13304f", mark: "51, 154, 240" },
  { id: "purple", name: "Purple", bg: "#ece3fc", border: "#bfa6ee", line: "#7048e8", ink: "#2c1a5c", mark: "132, 94, 247" },
  { id: "orange", name: "Orange", bg: "#ffe6c7", border: "#ffbd73", line: "#e8590c", ink: "#4a2306", mark: "253, 126, 20" },
  { id: "teal", name: "Teal", bg: "#d3f4f0", border: "#7fd4c8", line: "#0c8599", ink: "#0b3a40", mark: "21, 170, 191" },
  { id: "pink", name: "Pink", bg: "#fde1ef", border: "#f2a6cb", line: "#d6336c", ink: "#4d1029", mark: "230, 73, 128" },
  { id: "gray", name: "Gray", bg: "#eceef1", border: "#c3c8d0", line: "#6b7380", ink: "#25292f", mark: "134, 142, 150" },
];
const DEFAULT_COLORS = ["yellow", "green", "red"];
const noteColor = (id) => NOTE_COLORS.find((c) => c.id === id) || NOTE_COLORS[0];
const categoryLabel = (id) => READER.categories[id] || noteColor(id).name;
const noteColorVars = (c) => `--nl-bg:${c.bg};--nl-border:${c.border};--nl-line:${c.line};--nl-ink:${c.ink};` +
  `--nd-bg:${darkShade(c.line, 0.3, 0.05)};--nd-border:${darkShade(c.line, 0.47, 0.08)};--nd-line:${darkShade(c.line, 0.76, 0.13)};--nd-ink:${darkShade(c.line, 0.94, 0.025)};` +
  `--nc-mark:rgba(${c.mark},.32);--nc-mark-weak:rgba(${c.mark},.16);--nc-mark-hot:rgba(${c.mark},.55);--nc-glow:rgba(${c.mark},.45)`;

try {
  READER.categories = JSON.parse(localStorage.getItem("paper-map-note-categories") || "{}") || {};
  const act = JSON.parse(localStorage.getItem("paper-map-note-colors") || "null");
  if (Array.isArray(act)) READER.activeColors = act.filter((id) => NOTE_COLORS.some((c) => c.id === id));
  if (!READER.activeColors.length) READER.activeColors = DEFAULT_COLORS.slice();
  READER.lastColor = noteColor(localStorage.getItem("paper-map-note-color")).id;
  if (!READER.activeColors.includes(READER.lastColor)) READER.lastColor = READER.activeColors[0];
  READER.notesGroup = localStorage.getItem("paper-map-notes-group") === "category" ? "category" : "section";
} catch { /* private window */ }
try {
  READER.showCards = localStorage.getItem("paper-map-show-cards") !== "0";
  READER.showNotes = localStorage.getItem("paper-map-show-notes") !== "0";
} catch { /* private window */ }
const zoomKey = () => "paper-map-reader-zoom" + (READER.perRow > 1 ? `-${READER.perRow}` : "");
function savedZoom() {
  try { return Math.min(READER.MAX_ZOOM, Math.max(READER.MIN_ZOOM, +localStorage.getItem(zoomKey()) || 1)); } catch { return 1; }    // private window
}
try { READER.perRow = Math.min(4, Math.max(1, Math.round(+localStorage.getItem("paper-map-pages-per-row")) || 1)); } catch { /* private window */ }
READER.zoom = savedZoom();

// pages side by side: no room for margins
const sideBySide = () => READER.perRow > 1;
// a note shown below its text instead of in the margin: while it is written, and always with pages side by side
const noteBelow = (note) => note.inline || sideBySide();

function setPagesPerRow(n) {
  n = Math.min(4, Math.max(1, n));
  if (n !== READER.perRow) {
    READER.perRow = n;
    READER.zoom = savedZoom();
    try { localStorage.setItem("paper-map-pages-per-row", String(n)); } catch { /* private window */ }
    buildReader();
  }
  showPagesPerRow();
}

function showPagesPerRow() {
  document.body.classList.toggle("side-by-side", sideBySide());
  document.querySelectorAll("#pages-ui button").forEach((b) => {
    b.classList.toggle("on", +b.dataset.v === READER.perRow);
    b.setAttribute("aria-pressed", String(+b.dataset.v === READER.perRow));
  });
}

// where in the paper the reader is: the page at the top of the window and how far down it is scrolled.
// Kept while nothing is scrolled, so going from one page to four and back returns to the same page.
function readerPlace() {
  const root = $("#reader"), was = READER.place;
  if (was && was.job === state.jobId && Math.abs(root.scrollTop - was.top) < 2) return was;
  const y = root.scrollTop / (parseFloat($("#reader-doc").style.zoom) || 1);
  const page = READER.pageBoxes.findIndex((b) => b.y + b.h + READER.PAGE_GAP > y);
  if (page < 0 || root.scrollTop < 2) return { page: 0, frac: null };
  return { page, frac: (y - READER.pageBoxes[page].y) / READER.pageBoxes[page].h };
}

// pages side by side and zoomed in: the sideways scroll that brings a page into view
function pageScrollLeft(n) {
  const b = READER.pageBoxes[n];
  return sideBySide() && b ? { left: Math.max(0, (b.x + b.w / 2) * READER.zoom - $("#reader").clientWidth / 2) } : {};
}

// views: "reader" (the paper), "notes" (the notes list) or "review" (the review form, see review.js)
const readerOn = () => state.mode === "reader";
const notesOn = () => state.mode === "notes";

function setMode(mode) {
  if (!["reader", "notes", "review"].includes(mode)) mode = "reader";      // e.g. the old map or split view
  state.mode = mode;
  try { sessionStorage.setItem("paper-map-mode", mode); } catch { /* private window */ }
  document.querySelectorAll("#viewmode button").forEach((b) => b.classList.toggle("on", b.dataset.v === mode));
  document.body.classList.toggle("reading", readerOn());
  document.body.classList.toggle("noting", mode === "notes");
  document.body.classList.toggle("reviewing", mode === "review");
  $("#reader").hidden = !readerOn();
  $("#notes-page").hidden = !notesOn();
  $("#review-page").hidden = mode !== "review";
  if (state.paper) $("#zoom-ui").hidden = !readerOn();
  setBoxMode(false);
  $("#tooltip").hidden = true;
  renderNotePalette();
  if (readerOn()) buildReader();
  if (notesOn()) renderNotesPage();
  if (mode === "review") renderReviewPage();
}

// Build (or rebuild, e.g. after a resize) the reader for the current paper: pages, citation marks and
// one element per card, box and connector. Where they go is decided by layoutReader.
function buildReader() {
  if (!readerOn() || !state.paper) return;
  const pages = state.paper.pages || [];
  const root = $("#reader");
  const doc = $("#reader-doc");
  const place = READER.built === state.jobId ? readerPlace() : { page: 0, frac: null };
  READER.built = state.jobId;
  hideCite();

  // --- geometry (at zoom 1; zooming scales the finished document). Two-column papers get a margin on each side (left column -> left margin), if the
  // window is wide enough; otherwise all cards go in one margin on the right. Each margin has
  // MAX_COLS columns of cards; the page takes the remaining width (the reader scrolls sideways if the
  // window is too narrow for that). Pages side by side share the window's width, without margins.
  const per = READER.perRow, multi = per > 1;
  const avail = root.clientWidth;
  const STEP = CW + READER.CARD_GAP;
  const span = (k) => (k ? k * STEP - READER.CARD_GAP : 0);
  const supp = state.paper.supp;
  const mainPages = supp ? pages.slice(0, supp.start) : pages;      // supplementary pages don't decide the layout
  const twoCol = mainPages.filter((p) => p[2] === 2).length >= Math.max(1, mainPages.length / 3);
  const fixed = (sides, n) => 2 * READER.PAD + sides * (READER.GUTTER + span(n));
  const both = !multi && twoCol && avail - fixed(2, 1) >= READER.MIN_PAGE;
  const sides = both ? 2 : 1;
  const cols = READER.MAX_COLS;
  const pageW = multi ? Math.max(120, Math.min(980, (avail - 2 * READER.PAD - (per - 1) * READER.PAGE_GAP) / per))
    : Math.max(600, Math.min(980, avail - fixed(sides, cols)));
  const rowW = per * pageW + (per - 1) * READER.PAGE_GAP;
  const total = pageW + sides * (READER.GUTTER + span(cols));
  // the page sits in the middle of the window; with cards on one side only, it moves left just as far as
  // needed to fit that margin
  const left = multi ? Math.max(READER.PAD, (avail - rowW) / 2) : both ? Math.max(READER.PAD, (avail - total) / 2) + span(cols) + READER.GUTTER
    : Math.max(READER.PAD, Math.min((avail - pageW) / 2, avail - total - READER.PAD));
  const marginX = left + pageW + READER.GUTTER;          // first column of the right margin
  const marginL = left - READER.GUTTER - CW;             // first column of the left margin
  let y = READER.PAD, col = 0, rowH = 0;
  const endRow = () => { if (col) y += rowH + READER.PAGE_GAP; col = rowH = 0; };
  READER.suppY = null;
  READER.pageBoxes = pages.map(([w, h], n) => {
    if (supp && n === supp.start) { endRow(); READER.suppY = y; y += READER.SUPP_GAP; }    // room for the divider
    const box = { x: left + col * (pageW + READER.PAGE_GAP), y, w: pageW, h: pageW * h / w, scale: pageW / w };
    rowH = Math.max(rowH, box.h);
    if (++col === per) endRow();
    return box;
  });
  endRow();
  READER.docH = y;
  READER.cols = cols;
  READER.both = both;
  READER.span = span;
  READER.colX = (side, c) => side === "l" ? marginL - c * STEP : marginX + c * STEP;

  // --- one item per paper and place: citations of the same paper a few lines apart share a card
  const cites = state.citations
    .filter((c) => c.page != null && c.rect && READER.pageBoxes[c.page])
    .slice()
    .sort((a, b) => a.page - b.page || a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
  // Citations written in one bracket ([11, 12, 28]) form a block: their cards sit side by side in a
  // box. A paper cited again a few lines later on the same page and side keeps its earlier card.
  const pageSide = (c) => (both && pages[c.page][2] === 2 && (c.rect[0] + c.rect[2]) / 2 < pages[c.page][0] / 2 ? "l" : "r");
  const groups = new Map();
  cites.forEach((c, k) => {
    const g = c.group ?? `c${k}`;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  });
  const items = [], blocks = [];
  for (const members of groups.values()) {
    // reading order: by line (small height differences between glyphs ignored), then left to right
    members.sort((p, q) => p.page - q.page || (Math.abs(p.rect[1] - q.rect[1]) > 3 ? p.rect[1] - q.rect[1] : p.rect[0] - q.rect[0]));
    const side = pageSide(members[0]);
    const block = { side, items: [] };
    for (const c of members) {
      const pb = READER.pageBoxes[c.page];
      const y = pb.y + (c.rect[1] + c.rect[3]) / 2 * pb.scale;
      const prev = items.findLast((it) => it.ref === c.ref && it.page === c.page && it.side === side &&
        (it.block === blocks.length || Math.abs(it.y - y) < READER.MERGE * pb.scale));
      if (prev) { prev.rects.push(c.rect); continue; }
      const it = { ref: c.ref, section: c.section, page: c.page, side, rects: [c.rect], y, block: blocks.length };
      items.push(it);
      block.items.push(items.length - 1);
    }
    if (block.items.length) {
      block.y = Math.min(...block.items.map((i) => items[i].y));
      block.page = items[block.items[0]].page;
      blocks.push(block);
    }
  }
  blocks.sort((a, b) => a.y - b.y);
  blocks.forEach((bl, bi) => bl.items.forEach((i) => { items[i].block = bi; }));
  READER.items = items;
  READER.blocks = blocks;

  // --- DOM
  const docW = multi ? Math.max(avail, left + rowW + READER.PAD) : Math.max(avail, marginX + span(cols) + READER.PAD);
  READER.docW = docW;
  doc.style.width = docW + "px";
  doc.style.zoom = READER.zoom;
  const html = [];
  if (READER.suppY != null) {
    html.push(`<div class="r-supp-head" style="left:${left}px;top:${READER.suppY}px;width:${rowW}px;height:${READER.SUPP_GAP - READER.PAGE_GAP}px">
      <span>Supplementary material</span><small>${esc(supp.name || "")} · ${supp.pages} page${supp.pages === 1 ? "" : "s"}</small></div>`);
  }
  READER.pageBoxes.forEach((b, n) => {
    html.push(`<img class="r-page" src="${pageSrc(n)}" loading="lazy" draggable="false" alt="Page ${n + 1}"
      style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px">`);
    // invisible text over the page, filled in when the page comes near the screen (see watchText)
    html.push(`<div class="r-text" data-p="${n}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`);
    // links of the page (web addresses, figure and section references), filled in with the text
    html.push(`<div class="r-links" data-p="${n}" style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px"></div>`);
  });
  items.forEach((it, i) => {
    const pb = READER.pageBoxes[it.page];
    for (const r of it.rects) {
      html.push(`<div class="r-mark" data-i="${i}" data-b="${it.block}" data-ref="${it.ref}" style="left:${pb.x + r[0] * pb.scale - 1}px;top:${pb.y + r[1] * pb.scale - 1}px;width:${(r[2] - r[0]) * pb.scale + 2}px;height:${(r[3] - r[1]) * pb.scale + 2}px"></div>`);
    }
  });
  if (!multi) blocks.forEach((bl, bi) => { if (bl.items.length > 1) html.push(`<div class="r-box" data-b="${bi}"></div>`); });
  const lines = multi ? [] : blocks.map((bl, bi) => `<path data-b="${bi}" class="r-link"/>`);    // one curve per block
  if (!multi) items.forEach((it, i) => {            // dashed lead from the citation to the page edge, shown on hover
    const pb = READER.pageBoxes[it.page];
    const r = it.rects[0], L = it.side === "l";
    const mx = pb.x + (L ? r[0] : r[2]) * pb.scale, ex = L ? pb.x : pb.x + pb.w;
    lines.push(`<path data-i="${i}" class="r-lead" d="M${mx},${it.y} L${ex},${it.y}"/>`);
  });
  doc.innerHTML = `<svg class="r-svg" width="${docW}" height="${READER.docH}">${lines.join("")}</svg>` + html.join("");
  if (!multi) items.forEach((it, i) => {
    const c = document.createElement("div");
    c.className = "card r-card small";
    c.dataset.ref = it.ref;
    c.dataset.i = i;
    c.dataset.b = it.block;
    fillCard(c, state.refs.get(it.ref));
    doc.appendChild(c);
  });
  blocks.forEach((bl, bi) => {
    bl.els = bl.items.map((i) => doc.querySelector(`.r-card[data-i="${i}"]`));
    bl.boxEl = doc.querySelector(`.r-box[data-b="${bi}"]`);
    bl.linkEl = doc.querySelector(`.r-link[data-b="${bi}"]`);
  });
  if (state.selected != null) doc.querySelectorAll(`.card[data-ref="${state.selected}"]`).forEach((c) => c.classList.add("selected"));
  markLibraryCards();
  doc.classList.toggle("hide-cards", !READER.showCards);
  doc.classList.toggle("hide-notes", !READER.showNotes);
  doc.classList.toggle("multi", multi);
  if (READER.notesJob !== state.jobId) loadNotes();
  renderNotes();
  layoutReader();
  watchText();
  const at = READER.pageBoxes[place.page];         // a new paper starts at the top
  root.scrollTop = at && place.frac != null ? Math.max(0, (at.y + place.frac * at.h) * READER.zoom) : 0;
  READER.place = { ...place, job: state.jobId, top: root.scrollTop };
  root.scrollLeft = multi && rowW * READER.zoom > avail ? (left - READER.PAD / 2) * READER.zoom      // from the first page on
    : Math.max(0, (left + rowW / 2) * READER.zoom - avail / 2);                                      // in the middle
  showReaderZoom();
  findRedraw();
}

// ---- selectable text: every text line of the PDF as transparent text exactly over the page image
const TEXT_FONT = '"Times New Roman", Times, serif';
const textCache = new Map();          // "job:page" -> lines (promise)
let textObserver = null;
let measureCtx = null;

function watchText() {
  textObserver?.disconnect();
  textObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      textObserver.unobserve(e.target);
      fillText(e.target);
      fillLinks(e.target.nextElementSibling);
    }
  }, { root: $("#reader"), rootMargin: "800px 0px" });
  $("#reader-doc").querySelectorAll(".r-text").forEach((el) => textObserver.observe(el));
}

const linkCache = new Map();

async function fillLinks(layer) {
  if (!layer?.classList.contains("r-links")) return;
  const n = +layer.dataset.p, job = state.jobId, sv = suppVersion(n), key = `${job}:${n}:${sv}`;
  if (!linkCache.has(key)) {
    linkCache.set(key, fetch(`/api/jobs/${job}/page/${n}/links${sv ? "?s=" + sv : ""}`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
  }
  const links = await linkCache.get(key);
  if (!layer.isConnected || state.jobId !== job) return;
  const s = READER.pageBoxes[n].scale;
  const frag = document.createDocumentFragment();
  for (const l of links) {
    const a = document.createElement("a");
    const [x0, y0, x1, y1] = l.r;
    a.style.cssText = `left:${x0 * s}px;top:${y0 * s}px;width:${(x1 - x0) * s}px;height:${(y1 - y0) * s}px`;
    if (l.uri) { a.href = l.uri; a.target = "_blank"; a.rel = "noopener noreferrer"; a.title = l.uri; }
    else { a.dataset.p = l.p; a.dataset.y = l.y; }       // inside the paper: see jumpTo
    frag.appendChild(a);
  }
  layer.replaceChildren(frag);
}

// follow a link inside the paper (a figure, table, section, ...); Alt+Left goes back to where it was clicked
function jumpTo(p, y) {
  const pb = READER.pageBoxes[p], root = $("#reader");
  if (!pb) return;
  (READER.back ||= []).push({ top: root.scrollTop, left: root.scrollLeft });
  root.scrollTo({ ...pageScrollLeft(p), top: Math.max(0, (pb.y + y * pb.scale) * READER.zoom - 90), behavior: "smooth" });
  toast("Alt + ← to go back", 2500);
}

// the text lines of a page: [x0, y0, x1, y1, font size, text]
function pageText(n) {
  const job = state.jobId, sv = suppVersion(n), key = `${job}:${n}:${sv}`;
  if (!textCache.has(key)) {
    textCache.set(key, fetch(`/api/jobs/${job}/page/${n}/text${sv ? "?s=" + sv : ""}`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
  }
  return textCache.get(key);
}
// how wide a text is in the font of the text layer, at 100px
function textWidth(text) {
  measureCtx ||= document.createElement("canvas").getContext("2d");
  measureCtx.font = `100px ${TEXT_FONT}`;
  return measureCtx.measureText(text).width;
}
// review copies (CVPR, ICCV, ...) number their lines in the margins: not part of the text
const isLineNumber = ([x0, , x1, , , text], pw) => /^\s*\d{1,4}\s*$/.test(text) && (x1 < 0.12 * pw || x0 > 0.88 * pw);

async function fillText(layer) {
  const n = +layer.dataset.p, job = state.jobId;
  const lines = await pageText(n);
  if (!layer.isConnected || state.jobId !== job) return;
  const pb = READER.pageBoxes[n], s = pb.scale;
  const frag = document.createDocumentFragment();
  const pw = state.paper.pages[n][0];
  for (const line of lines) {
    if (isLineNumber(line, pw)) continue;               // (not in copied text)
    const [x0, y0, x1, y1, size, text] = line;
    const el = document.createElement("div");
    const h = (y1 - y0) * s, fs = Math.max(1, size * s);
    el.textContent = text;
    el.style.cssText = `left:${x0 * s}px;top:${y0 * s}px;height:${h}px;line-height:${h}px;font-size:${fs}px`;
    const w = textWidth(text) * fs / 100;
    if (w > 0) el.style.transform = `scaleX(${((x1 - x0) * s) / w})`;
    frag.appendChild(el);
    frag.appendChild(document.createElement("br"));     // a line break between lines in copied text
  }
  layer.replaceChildren(frag);
}

// ---- notes: selecting text opens a note card beside it. Left empty, it goes away again at the next
// click or selection; with text it stays as a yellow note (saved per paper on the server).
let noteSaveTimer = null;

function loadNotes() {
  flushNotes();                       // a save still waiting goes to its own paper first
  READER.notesJob = state.jobId;
  READER.notes = [];
  READER.hadNotes = null;
  READER.notesLoaded = fetchNotes();
  return READER.notesLoaded;
}

async function fetchNotes() {
  const job = state.jobId;
  try {
    const r = await fetch(`/api/jobs/${job}/notes`);
    const notes = r.ok ? await r.json() : [];
    if (state.jobId !== job) return;
    READER.hadNotes = new Set(notes.map((n) => n?.id));       // all this page knows of: others stay when it saves
    READER.notes = notes.filter((n) => n && n.rects && n.rects.length && (n.text || "").trim());
  } catch { return; }
  if (readerOn() && READER.built === job) { renderNotes(); layoutReader(); }
  showWaitingNote();
}

// Notes are saved a moment after the last change. The list is taken right away, for the paper the notes
// belong to (READER.notesJob), so switching papers meanwhile can never save one paper's notes to another.
let pendingNotes = null;
function saveNotes() {
  const job = READER.notesJob;
  if (!job || job !== state.jobId) return;          // notes of another paper are showing: nothing to save here
  clearTimeout(noteSaveTimer);
  const keep = READER.notes.filter((n) => !n.draft && n.text.trim())
    .map(({ id, rects, quote, text, created, color, box }) => ({ id, rects, quote, text, created, color, box }));
  for (const n of keep) READER.hadNotes?.add(n.id);
  pendingNotes = { job, key: state.paper?.key, keep, had: READER.hadNotes ? [...READER.hadNotes] : keep.map((n) => n.id) };
  noteSaveTimer = setTimeout(flushNotes, 400);
}

function flushNotes() {
  clearTimeout(noteSaveTimer);
  const p = pendingNotes;
  pendingNotes = null;
  if (!p) return Promise.resolve();
  const sent = fetch(`/api/jobs/${p.job}/notes`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ notes: p.keep, had: p.had }), keepalive: true })
    .then(() => { if (p.keep.length && p.job === state.jobId) $("#btn-save-paper").hidden = true; })
    .catch(() => toast("Could not save the notes."));
  noteChannel?.postMessage({ type: "notes", key: p.key, notes: p.keep });     // other tabs with this paper
  return sent;
}
addEventListener("pagehide", flushNotes);         // closing or reloading the tab: save now

// ---- live notes across tabs: a tab that saves notes tells the others (same browser), which show
// them right away: in the reader, the notes list and the review
const noteChannel = "BroadcastChannel" in window ? new BroadcastChannel("paper-map") : null;

// notes that came from Zotero while the paper is open (see zotero.js)
async function refreshNotes() {
  const job = state.jobId;
  if (!job || READER.notesJob !== job) return;
  await flushNotes();
  const r = await fetch(`/api/jobs/${job}/notes`).catch(() => null);
  if (!r?.ok) return;
  const notes = (await r.json()).filter((n) => n && n.rects && n.rects.length && (n.text || "").trim());
  if (state.jobId === job && !pendingNotes) applyRemoteNotes(notes);
}

function applyRemoteNotes(remote) {
  for (const r of remote) READER.hadNotes?.add(r.id);
  const doc = $("#reader-doc");
  const editing = document.activeElement?.closest?.(".r-note")?.dataset.n;   // the note being typed here stays as it is
  const local = new Map(READER.notes.map((n) => [n.id, n]));
  const next = [];
  for (const r of remote) {
    const n = local.get(r.id);
    if (!n) { next.push({ ...r }); continue; }
    if (n.id !== editing) {
      const recolor = n.color !== r.color;
      Object.assign(n, { text: r.text, color: r.color, rects: r.rects, quote: r.quote, box: r.box, draft: false });
      const ta = doc.querySelector(`.r-note[data-n="${n.id}"] textarea`);
      if (ta && ta.value !== n.text) { ta.value = n.text; fitNote(ta); }
      if (recolor) paintNote(n);
    }
    next.push(n);
  }
  // keep this tab's drafts and the note being edited; drop notes deleted in the other tab
  for (const n of READER.notes) if (!remote.some((r) => r.id === n.id) && (n.draft || n.id === editing)) next.push(n);
  READER.notes = next;
  if (readerOn() && READER.built === state.jobId) { renderNotes(); layoutReader(); }
  if (notesOn()) renderNotesPage();
  if (state.mode === "review" && typeof renderReviewNotes === "function") locateNotes(next, state.jobId).then(renderReviewNotes);
}

function setCardCols(n) {
  READER.MAX_COLS = Math.min(3, Math.max(1, n));
  try { localStorage.setItem("paper-map-card-cols", String(READER.MAX_COLS)); } catch { /* private */ }
  READER.built = null;                // rebuild the margins at the next view of the reader
  if (readerOn()) buildReader();
}

// category names and palette colors (kept in the browser's storage) changed in another tab
addEventListener("storage", (e) => {
  if (e.key === "paper-map-card-cols") { READER.MAX_COLS = Math.min(3, Math.max(1, +e.newValue || 2)); READER.built = null; if (readerOn()) buildReader(); return; }
  if (!["paper-map-note-categories", "paper-map-note-colors"].includes(e.key)) return;
  try {
    if (e.key === "paper-map-note-categories") READER.categories = JSON.parse(e.newValue || "{}") || {};
    else { const a = JSON.parse(e.newValue || "null"); if (Array.isArray(a) && a.length) READER.activeColors = a; }
  } catch { return; }
  renderNotePalette();
  if (notesOn()) renderNotesPage();
  if (state.mode === "review" && typeof renderReviewNotes === "function") renderReviewNotes();
});

noteChannel?.addEventListener("message", (e) => {
  const m = e.data || {};
  if (m.type !== "notes" || !state.paper || m.key !== state.paper.key || READER.notesJob !== state.jobId) return;
  applyRemoteNotes(m.notes || []);
});

// Create the elements of notes that have none yet (the card, the highlight on the page and the
// connecting line) and remove those of deleted notes. Existing notes keep their elements (and focus).
const noteBlockById = new Map();
function renderNotes() {
  const doc = $("#reader-doc");
  const svg = doc.querySelector(".r-svg");
  if (!svg) return;
  for (const [id, bl] of noteBlockById) {
    if (bl.el.isConnected && READER.notes.includes(bl.note)) continue;
    doc.querySelectorAll(`[data-n="${id}"]`).forEach((e) => e.remove());
    noteBlockById.delete(id);
  }
  const pages = state.paper.pages || [];
  for (const note of READER.notes) {
    if (noteBlockById.has(note.id)) continue;
    const rects = note.rects.filter((r) => READER.pageBoxes[r[0]]);
    if (!rects.length) continue;
    const [page, x0, y0, x1, y1] = rects[0];
    const pb = READER.pageBoxes[page];
    const side = READER.both && pages[page][2] === 2 && (x0 + x1) / 2 < pages[page][0] / 2 ? "l" : "r";
    for (const [p, a, b, c, d] of rects) {
      const q = READER.pageBoxes[p];
      const m = document.createElement("div");
      m.className = "r-note-mark" + (note.box ? " box" : "") + (note.draft ? " draft" : "");
      m.dataset.n = note.id;
      m.style.cssText = `left:${q.x + a * q.scale}px;top:${q.y + b * q.scale}px;width:${(c - a) * q.scale}px;height:${(d - b) * q.scale}px`;
      doc.appendChild(m);
    }
    const link = document.createElementNS("http://www.w3.org/2000/svg", "path");
    link.setAttribute("class", "r-note-link" + (noteBelow(note) ? " inline" : ""));
    link.dataset.n = note.id;
    svg.appendChild(link);
    // dashed lead from the highlighted text to the page edge, shown on hover (like a citation's)
    const L = side === "l", ly = pb.y + (y0 + y1) / 2 * pb.scale;
    const lead = document.createElementNS("http://www.w3.org/2000/svg", "path");
    lead.setAttribute("class", "r-note-lead" + (noteBelow(note) ? " inline" : ""));
    lead.dataset.n = note.id;
    lead.setAttribute("d", `M${pb.x + (L ? x0 : x1) * pb.scale},${ly} L${L ? pb.x : pb.x + pb.w},${ly}`);
    svg.appendChild(lead);
    const el = document.createElement("div");
    el.className = "r-note" + (note.box ? " box" : "") + (note.draft ? " draft" : "") + (noteBelow(note) ? " inline" : "") + (note.inline ? " writing" : "");
    el.dataset.n = note.id;
    el.innerHTML = `<textarea rows="1" placeholder="Write a note…" spellcheck="true"></textarea>
      <button class="r-note-color" title="Color / category" aria-label="Color"></button>
      <button class="r-note-del" title="Delete note" aria-label="Delete note">×</button>
      ${note.box ? `<button class="r-note-teaser" title="Use this box as the paper's teaser image in the library" aria-label="Use as teaser image">${TEASER_SVG}<span>Use as teaser image</span></button>` : ""}
      <div class="r-note-pal" hidden></div>`;
    const ta = el.querySelector("textarea");
    ta.value = note.text;
    doc.appendChild(el);
    fitNote(ta);
    ta.addEventListener("input", () => {
      note.text = ta.value;
      if (note.draft && note.text.trim()) {                 // the first character makes it a real note
        note.draft = false;
        doc.querySelectorAll(`[data-n="${note.id}"]`).forEach((e) => e.classList.remove("draft"));
      }
      fitNote(ta);
      relayoutSoon();
      if (!note.draft) saveNotes();
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.stopPropagation(); ta.blur(); }
      // Enter saves the note and closes it (it is saved as you type); Shift+Enter makes a new line
      else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); e.stopPropagation(); ta.blur(); }
    });
    ta.addEventListener("blur", () => {
      if (!note.text.trim()) { setTimeout(() => removeNote(note.id), 0); return; }
      if (note.inline) setTimeout(() => toMargin(note), 0);     // written: off to the margin
    });
    el.querySelector(".r-note-del").addEventListener("click", (e) => { e.stopPropagation(); removeNote(note.id); });
    const tb = el.querySelector(".r-note-teaser");
    tb?.addEventListener("pointerdown", (e) => e.preventDefault());
    tb?.addEventListener("click", (e) => { e.stopPropagation(); boxAsTeaser(note); });
    // color picker: buttons don't take the focus, so a draft being written isn't dropped
    const pal = el.querySelector(".r-note-pal");
    el.querySelector(".r-note-color").addEventListener("pointerdown", (e) => e.preventDefault());
    pal.addEventListener("pointerdown", (e) => e.preventDefault());
    el.querySelector(".r-note-color").addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = noteColor(note.color).id;
      const ids = READER.activeColors.includes(cur) ? READER.activeColors : [...READER.activeColors, cur];
      pal.innerHTML = ids.map((id) => noteColor(id)).map((c) =>
        `<button data-c="${c.id}" class="${c.id === cur ? "on" : ""}" title="${esc(categoryLabel(c.id))}" style="${noteColorVars(c)}"></button>`).join("");
      pal.hidden = !pal.hidden;
    });
    pal.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-c]");
      if (!b) return;
      e.stopPropagation();
      note.color = b.dataset.c;
      selectNoteColor(note.color);
      paintNote(note);
      pal.hidden = true;
      if (!note.draft) saveNotes();
    });
    el.addEventListener("mouseleave", () => { pal.hidden = true; });
    paintNote(note);
    noteBlockById.set(note.id, { note, el, linkEl: link, side, page, y: pb.y + (y0 + y1) / 2 * pb.scale, items: [] });
  }
  READER.noteBlocks = READER.notes.map((n) => noteBlockById.get(n.id)).filter(Boolean);
}

// ---- the floating color palette of the reader: pick the color for new notes, name colors, add more
function saveActiveColors() {
  try { localStorage.setItem("paper-map-note-colors", JSON.stringify(READER.activeColors)); } catch { /* private */ }
  saveNotePrefs();
}

// note colours and category names live in the library folder (.paper-map/settings.json), so they come
// along to another computer; the browser keeps a copy for a quick start
let notePrefsTimer = null;
function saveNotePrefs() {
  clearTimeout(notePrefsTimer);
  notePrefsTimer = setTimeout(() => fetch("/api/library-prefs", {
    method: "PUT", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note_categories: READER.categories, note_colors: READER.activeColors }),
  }).catch(() => {}), 400);
}

async function loadNotePrefs() {
  let p;
  try { p = await (await fetch("/api/library-prefs")).json(); } catch { return; }
  if (!p.note_categories && !p.note_colors) { saveNotePrefs(); return; }    // first time: this browser's go there
  if (p.note_categories) READER.categories = p.note_categories;
  if (Array.isArray(p.note_colors) && p.note_colors.length) READER.activeColors = p.note_colors;
  try {
    localStorage.setItem("paper-map-note-categories", JSON.stringify(READER.categories));
    localStorage.setItem("paper-map-note-colors", JSON.stringify(READER.activeColors));
  } catch { /* private */ }
  renderNotePalette();
  if (notesOn()) renderNotesPage();
}

function selectNoteColor(id) {
  READER.lastColor = noteColor(id).id;
  try { localStorage.setItem("paper-map-note-color", READER.lastColor); } catch { /* private */ }
  if (!READER.activeColors.includes(READER.lastColor)) { READER.activeColors.push(READER.lastColor); saveActiveColors(); }
  // an open draft takes the new color too
  for (const n of READER.notes) if (n.draft) { n.color = READER.lastColor; paintNote(n); }
  renderNotePalette();
}

function setCategoryName(id, value) {
  const v = value.trim();
  if (v) READER.categories[id] = v; else delete READER.categories[id];
  try { localStorage.setItem("paper-map-note-categories", JSON.stringify(READER.categories)); } catch { /* private */ }
  saveNotePrefs();
}

function renderNotePalette() {
  const box = $("#note-palette");
  box.hidden = !readerOn() || !state.paper || !READER.showNotes;
  if (box.hidden) return;
  const ids = READER.activeColors;
  // rebuild only when the set of colors changes, so a name being typed keeps its field
  const sig = ids.join(",");
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    const canAdd = NOTE_COLORS.some((c) => !ids.includes(c.id));
    box.innerHTML = `<div class="npal-head">Note color</div>` + ids.map((id) => {
      const c = noteColor(id);
      return `<div class="npal-row" data-c="${c.id}" style="${noteColorVars(c)}" title="Use for new notes">
        <span class="npal-dot"></span>
        <input data-c="${c.id}" placeholder="${esc(c.name)}" value="${esc(READER.categories[c.id] || "")}" maxlength="40" title="Name this color (a category)">
        ${ids.length > 1 ? `<button class="npal-del" data-c="${c.id}" title="Remove this color from the palette (notes keep it)">×</button>` : ""}
      </div>`;
    }).join("") + (canAdd ? `<button class="npal-add" title="Add a color">+ Add color</button>` : "");
  } else {
    box.querySelectorAll("input[data-c]").forEach((inp) => { if (document.activeElement !== inp) inp.value = READER.categories[inp.dataset.c] || ""; });
  }
  box.querySelectorAll(".npal-row").forEach((r) => r.classList.toggle("on", r.dataset.c === READER.lastColor));
}

function setupNotePalette() {
  const box = $("#note-palette");
  // clicking a color must not clear the text selection (or the draft note) in the page
  box.addEventListener("pointerdown", (e) => { if (!e.target.closest("input")) e.preventDefault(); });
  box.addEventListener("click", (e) => {
    const del = e.target.closest(".npal-del");
    if (del) {
      READER.activeColors = READER.activeColors.filter((id) => id !== del.dataset.c);
      saveActiveColors();
      if (READER.lastColor === del.dataset.c) READER.lastColor = READER.activeColors[0];
      selectNoteColor(READER.lastColor);
      return;
    }
    if (e.target.closest(".npal-add")) {
      const next = NOTE_COLORS.find((c) => !READER.activeColors.includes(c.id));
      if (!next) return;
      READER.activeColors.push(next.id);
      saveActiveColors();
      selectNoteColor(next.id);
      box.querySelector(`input[data-c="${next.id}"]`)?.focus();       // name it right away
      return;
    }
    const row = e.target.closest(".npal-row");
    if (row) selectNoteColor(row.dataset.c);
  });
  box.addEventListener("focusin", (e) => {
    const inp = e.target.closest("input[data-c]");
    if (inp && READER.lastColor !== inp.dataset.c) selectNoteColor(inp.dataset.c);
  });
  box.addEventListener("input", (e) => {
    const inp = e.target.closest("input[data-c]");
    if (!inp) return;
    setCategoryName(inp.dataset.c, inp.value);
    // note cards show the name in their tooltip
    for (const n of READER.notes) if (noteColor(n.color).id === inp.dataset.c) paintNote(n);
  });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") e.target.blur?.();
  });
}

// give a note's card, highlight and lines its color
function paintNote(note) {
  const c = noteColor(note.color);
  const vars = noteColorVars(c);
  $("#reader-doc").querySelectorAll(`[data-n="${note.id}"]`).forEach((e) => {
    for (const part of vars.split(";")) {
      const [k, v] = part.split(/:(.*)/s);
      e.style.setProperty(k, v);
    }
  });
  const btn = $("#reader-doc").querySelector(`.r-note[data-n="${note.id}"] .r-note-color`);
  if (btn) btn.title = `Color / category: ${categoryLabel(c.id)}`;
}

// a note is as wide as its longest line needs (up to the whole margin) and as tall as its text
let noteMeasure = null;
function fitNote(ta) {
  const el = ta.closest(".r-note");
  if (el) {
    noteMeasure ||= document.createElement("canvas").getContext("2d");
    const cs = getComputedStyle(ta);
    noteMeasure.font = `${cs.fontSize} ${cs.fontFamily}`;
    const longest = Math.max(...(ta.value || ta.placeholder).split("\n").map((l) => noteMeasure.measureText(l).width));
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + 4;     // text padding, border, caret
    const inline = el.classList.contains("inline");
    const max = inline ? Math.max(300, READER.span(READER.cols)) : READER.span(READER.cols);
    el.style.width = Math.min(max, Math.max(inline ? 160 : 90, Math.ceil(longest + pad))) + "px";
  }
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
}

let relayoutFrame = 0;
function relayoutSoon() {
  cancelAnimationFrame(relayoutFrame);
  relayoutFrame = requestAnimationFrame(() => layoutReader());
}

function removeNote(id) {
  const i = READER.notes.findIndex((n) => n.id === id);
  if (i < 0) return;
  const [note] = READER.notes.splice(i, 1);
  renderNotes();
  layoutReader();
  if (!note.draft) saveNotes();
}

// a written note leaves its place below the text for the margin (with pages side by side it closes, and shows
// again when its text is hovered)
function toMargin(note) {
  if (!note.inline || !READER.notes.includes(note)) return;
  note.inline = false;
  const bl = noteBlockById.get(note.id);
  if (!bl) return;
  bl.el.classList.remove("writing");
  if (sideBySide()) return;
  $("#reader-doc").querySelectorAll(`[data-n="${note.id}"]`).forEach((e) => e.classList.remove("inline"));
  fitNote(bl.el.querySelector("textarea"));
  layoutReader();
}

// drop notes nobody wrote in (except the one given)
function dropEmptyNotes(exceptId) {
  const empty = READER.notes.filter((n) => n.id !== exceptId && !n.text.trim());
  if (!empty.length) return;
  READER.notes = READER.notes.filter((n) => !empty.includes(n));
  renderNotes();
  layoutReader();
  if (empty.some((n) => !n.draft)) saveNotes();     // a saved note whose text was deleted
}

// a new text selection on the pages: open a draft note beside it
function noteFromSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !READER.showNotes) return;
  const range = sel.getRangeAt(0);
  const start = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
  if (!start?.closest(".r-text") && !range.cloneContents().querySelector?.(".r-text > div")) return;
  const quote = String(sel).trim();
  if (!quote) return;
  const layers = [...$("#reader-doc").querySelectorAll(".r-text")].map((l) => ({ l, r: l.getBoundingClientRect() }));
  const rects = [];
  for (const cr of range.getClientRects()) {
    if (cr.width < 1 || cr.height < 1) continue;
    const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    const hit = layers.find(({ r }) => cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom);
    if (!hit) continue;
    const n = +hit.l.dataset.p, [pw, ph] = state.paper.pages[n];
    const fx = pw / hit.r.width, fy = ph / hit.r.height;
    const rect = [n, (cr.left - hit.r.left) * fx, (cr.top - hit.r.top) * fy, (cr.right - hit.r.left) * fx, (cr.bottom - hit.r.top) * fy]
      .map((v, i) => (i ? Math.round(v * 10) / 10 : v));
    // one rect per piece of a line: skip ones inside another (nested text boxes)
    if (!rects.some((o) => o[0] === n && o[1] <= rect[1] + 0.5 && o[3] >= rect[3] - 0.5 && o[2] <= rect[2] + 0.5 && o[4] >= rect[4] - 0.5)) rects.push(rect);
  }
  if (!rects.length) return;
  rects.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
  const same = READER.notes.find((n) => n.draft && n.quote === quote);
  if (same) return;
  dropEmptyNotes(null);
  READER.notes.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), rects, quote, text: "", draft: true, inline: true, created: Date.now(), color: READER.lastColor });
  renderNotes();
  layoutReader();
}

// ---- box notes: in box mode (the "Box note" button or B) a drag draws a box around a figure or formula, and
// a note opens below it. One box per go; Esc leaves the mode.
function setBoxMode(on) {
  READER.boxMode = !!on && readerOn() && !!state.paper;
  $("#reader").classList.toggle("boxing", READER.boxMode);
  const b = $("#btn-box");
  b.classList.toggle("on", READER.boxMode);
  b.setAttribute("aria-pressed", String(READER.boxMode));
  if (!READER.boxMode) return;
  window.getSelection()?.removeAllRanges();
  if (!READER.showNotes) { $("#opt-notes").checked = true; setReaderShow("showNotes", true); }     // or it could not be seen
  toast("Drag a box around a figure or formula. Esc to cancel.", 4000);
}

const TEASER_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M3.5 5h17v14h-17z M4 16.5l5-5 4 4 2.5-2.5 4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="15.5" cy="9" r="1.5" fill="currentColor"/></svg>`;

// a box as the paper's teaser image in the library. A box without a note has done its work then and goes away
async function boxAsTeaser(note) {
  const job = state.jobId;
  try {
    const r = await fetch(`/api/jobs/${job}/teaser`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(note.rects[0]) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  } catch (err) { toast(`Could not set the teaser image: ${err.message}`, 4000); return; }
  toast("This box is the paper's teaser image now.", 3000);
  if (job !== state.jobId) return;
  $("#btn-save-paper").hidden = true;                  // (it is in the library, at the latest since now)
  if (note.draft && !note.text.trim()) removeNote(note.id);
}

function noteFromBox(page, x0, y0, x1, y1) {
  dropEmptyNotes(null);
  const rect = [page, x0, y0, x1, y1].map((v, i) => (i ? Math.round(v * 10) / 10 : v));
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  READER.notes.push({ id, rects: [rect], quote: "", box: true, text: "", draft: true, inline: true, created: Date.now(), color: READER.lastColor });
  renderNotes();
  layoutReader();
  const ta = $("#reader-doc").querySelector(`.r-note[data-n="${id}"] textarea`);
  ta?.focus({ preventScroll: true });
  ta?.closest(".r-note").scrollIntoView({ block: "nearest" });
}

function setupBoxNotes() {
  const root = $("#reader"), doc = $("#reader-doc");
  let draw = null;                    // {page, r: the page on screen, x, y: where the drag began, el}
  $("#btn-box").addEventListener("click", () => setBoxMode(!READER.boxMode));
  document.addEventListener("keydown", (e) => {
    if (!readerOn() || !state.paper || LIB.page) return;
    if (e.key === "Escape" && READER.boxMode) { e.stopImmediatePropagation(); drop(); setBoxMode(false); $("#toast").hidden = true; return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches("input, textarea, select")) return;
    if (e.key.toLowerCase() === "b") { e.preventDefault(); setBoxMode(!READER.boxMode); }
  }, true);
  const drop = () => { draw?.el.remove(); draw = null; };
  // the box in client pixels, kept on the page it was begun on
  const boxAt = (e) => {
    const { r } = draw;
    const cx = Math.min(r.right, Math.max(r.left, e.clientX)), cy = Math.min(r.bottom, Math.max(r.top, e.clientY));
    const x = r.left + draw.x, y = r.top + draw.y;
    return [Math.min(x, cx), Math.min(y, cy), Math.max(x, cx), Math.max(y, cy)];
  };
  root.addEventListener("pointerdown", (e) => {
    if (!READER.boxMode || e.button !== 0 || e.ctrlKey || e.metaKey) return;
    const page = [...doc.querySelectorAll(".r-text")].find((l) => {
      const q = l.getBoundingClientRect();
      return e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom;
    });
    if (!page) return;
    e.preventDefault();
    const r = page.getBoundingClientRect();
    const el = document.createElement("div");
    el.className = "r-draw";
    el.style.cssText = noteColorVars(noteColor(READER.lastColor));
    doc.appendChild(el);
    draw = { page: +page.dataset.p, layer: page, r, x: e.clientX - r.left, y: e.clientY - r.top, el };
    root.setPointerCapture(e.pointerId);
  });
  root.addEventListener("pointermove", (e) => {
    if (!draw) return;
    draw.r = draw.layer.getBoundingClientRect();               // scrolled while drawing
    const [a, b, c, d] = boxAt(e), o = doc.getBoundingClientRect(), z = READER.zoom;
    Object.assign(draw.el.style, { left: (a - o.left) / z + "px", top: (b - o.top) / z + "px", width: (c - a) / z + "px", height: (d - b) / z + "px" });
  });
  root.addEventListener("pointerup", (e) => {
    if (!draw) return;
    draw.r = draw.layer.getBoundingClientRect();
    const [a, b, c, d] = boxAt(e), { r, page } = draw;
    drop();
    if (c - a < 8 || d - b < 8) return;                        // a click, not a box: still in box mode
    const [pw, ph] = state.paper.pages[page], fx = pw / r.width, fy = ph / r.height;
    root.addEventListener("click", swallow, { capture: true, once: true });     // the end of the drag is not a click
    setTimeout(() => root.removeEventListener("click", swallow, { capture: true }), 0);
    setBoxMode(false);
    $("#toast").hidden = true;
    noteFromBox(page, (a - r.left) * fx, (b - r.top) * fy, (c - r.left) * fx, (d - r.top) * fy);
  });
  const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
  root.addEventListener("pointercancel", drop);
}

// the image of a box note's region (base: "/api/jobs/<id>/page/<n>/region" takes the page in its path)
const noteRegionQuery = (n) => { const [, x0, y0, x1, y1] = n.rects[0]; return `x0=${x0}&y0=${y0}&x1=${x1}&y1=${y1}`; };
// shown as large as in print or up to 1.5 times that; the space is kept while the image loads
function noteRegionImg(n, src) {
  const [, x0, y0, x1, y1] = n.rects[0], w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  return `<div class="np-shot" style="max-width:${Math.round(w * 1.5)}px;aspect-ratio:${w.toFixed(1)}/${h.toFixed(1)}"><img src="${esc(themedSrc(src))}" alt="Part of page ${n.rects[0][0] + 1}" loading="lazy" draggable="false"
    onerror="this.parentElement.classList.add('gone')"></div>`;
}

function setReaderShow(what, on) {
  READER[what] = on;
  try { localStorage.setItem(what === "showCards" ? "paper-map-show-cards" : "paper-map-show-notes", on ? "1" : "0"); } catch { /* private */ }
  const doc = $("#reader-doc");
  doc.classList.toggle("hide-cards", !READER.showCards);
  doc.classList.toggle("hide-notes", !READER.showNotes);
  hideCite();
  if (what === "showNotes" && !on) dropEmptyNotes(null);
  renderNotePalette();
  layoutReader();
}

// ---- the notes page: every note of the paper, by section or by category, in reading order
const noteWhere = new Map();          // "job|page,x0,y0,x1,y1" -> {section, order, line, page, page_line}
let notesPageRun = 0;

// the paper changed while open (supplementary material attached or removed): new pages
function paperChanged(paper) {
  state.paper = paper;
  noteWhere.clear();
  READER.built = null;
  if (readerOn()) buildReader();
  if (notesOn()) renderNotesPage();
}

const noteWhereKey = (n, job) => `${job}|${n.rects[0].join(",")}`;

// look up (once) where notes are in the paper: section, reading order, line
async function locateNotes(notes, job) {
  const missing = notes.filter((n) => !noteWhere.has(noteWhereKey(n, job)));
  if (!missing.length) return;
  try {
    const r = await fetch(`/api/jobs/${job}/locate`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(missing.map((n) => n.rects[0])),
    });
    const where = r.ok ? await r.json() : [];
    missing.forEach((n, i) => where[i] && noteWhere.set(noteWhereKey(n, job), where[i]));
  } catch { /* shown without sections and lines */ }
}

async function renderNotesPage() {
  const wrap = $("#notes-wrap");
  renderCategoryEditor();
  if (!state.paper) { wrap.innerHTML = ""; return; }
  const run = ++notesPageRun, job = state.jobId;
  if (READER.notesJob !== job) loadNotes();
  await READER.notesLoaded;
  const notes = READER.notes.filter((n) => !n.draft && n.text.trim());
  const key = (n) => noteWhereKey(n, job);
  await locateNotes(notes, job);
  if (run !== notesPageRun || !notesOn()) return;

  const secIndex = new Map(state.sections.map((s, i) => [s.id, i]));
  secIndex.set("supp", 1e9);
  const secOf = (w) => (w.section != null && secIndex.has(w.section) ? w.section : "");
  const secTitle = (sec) => {
    if (sec === "supp") return "Supplementary material";
    const s = state.sections[secIndex.get(sec)];
    return s ? `${s.num ? s.num + " " : ""}${s.title}` : "Before the first section";
  };
  const cmp = (a, b) => {                         // reading order
    const p = a.w.order || [Infinity], q = b.w.order || [Infinity];
    return p[0] - q[0] || (p[1] ?? 0) - (q[1] ?? 0) || (p[2] ?? 0) - (q[2] ?? 0);
  };
  const byCat = READER.notesGroup === "category";
  const groups = new Map();
  for (const n of notes) {
    const w = noteWhere.get(key(n)) || {};
    const g = byCat ? noteColor(n.color).id : secOf(w);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({ n, w });
  }
  const colorRank = new Map(NOTE_COLORS.map((c, i) => [c.id, i + (READER.activeColors.includes(c.id) ? 0 : 100)]));
  READER.activeColors.forEach((id, i) => colorRank.set(id, i - 100));
  const order = [...groups.keys()].sort(byCat
    ? (a, b) => colorRank.get(a) - colorRank.get(b)
    : (a, b) => (a === "" ? -1 : b === "" ? 1 : secIndex.get(a) - secIndex.get(b)));
  const showLines = $("#np-lines").checked;
  const lineLabel = (w) => (w.line != null ? `Line ${w.line}`
    : w.supp_page ? `Supp. page ${w.supp_page}${w.page_line != null ? `, line ${w.page_line}` : ""}`
    : w.page_line != null ? `Page ${w.page}, line ${w.page_line}` : w.page ? `Page ${w.page}` : "");
  const html = [];
  for (const g of order) {
    if (byCat) {
      const c = noteColor(g);
      html.push(`<section class="np-sec" style="${noteColorVars(c)}"><h3><span class="np-dot"></span>${esc(categoryLabel(c.id))}</h3>`);
    } else {
      const s = state.sections[secIndex.get(g)];
      html.push(`<section class="np-sec${s && s.level > 1 ? " sub" : ""}"><h3>${esc(secTitle(g))}</h3>`);
    }
    for (const { n, w } of groups.get(g).sort(cmp)) {
      const c = noteColor(n.color);
      const at = n.box ? (w.supp_page ? `Supp. page ${w.supp_page}` : `Page ${n.rects[0][0] + 1}`) : lineLabel(w);    // a box has no line
      const label = showLines && at ? `<span class="np-line">${esc(at)}</span>` : "";
      const sv = suppVersion(n.rects[0][0]);
      // the other grouping as a small tag: the category in section view, the section in category view
      const tag = byCat ? `<span class="np-tag sec">${esc(secTitle(secOf(w)))}</span>`
        : READER.categories[c.id] ? `<span class="np-tag">${esc(READER.categories[c.id])}</span>` : "";
      html.push(`<div class="np-note" data-n="${esc(n.id)}" title="Show in the paper" style="${noteColorVars(c)}">
        ${tag}${n.box ? noteRegionImg(n, `/api/jobs/${job}/page/${n.rects[0][0]}/region?${noteRegionQuery(n)}${sv ? "&s=" + sv : ""}`) : `<div class="np-quote">${esc(n.quote)}</div>`}
        <div class="np-text">${label}${esc(n.text)}</div></div>`);
    }
    html.push(`</section>`);
  }
  $("#np-count").textContent = notes.length === 1 ? "1 note" : `${notes.length} notes`;
  wrap.innerHTML = html.join("") || `<p class="np-empty">No notes yet. In the reader, select text in the paper to write a note about it, or draw a box around a figure or formula with <b>Box note</b>.</p>`;
}

// the colors with a name field each, to use them as categories
function renderCategoryEditor() {
  const box = $("#np-cats");
  const usedNow = new Set(READER.notes.map((n) => noteColor(n.color).id));
  const sigNow = NOTE_COLORS.filter((c) => READER.activeColors.includes(c.id) || usedNow.has(c.id)).map((c) => c.id).join(",");
  if (box.childElementCount && box.dataset.sig === sigNow) {   // keep the fields (and the one being typed in)
    box.querySelectorAll("input").forEach((inp) => { if (document.activeElement !== inp) inp.value = READER.categories[inp.dataset.c] || ""; });
    return;
  }
  const used = new Set(READER.notes.map((n) => noteColor(n.color).id));
  const shown = NOTE_COLORS.filter((c) => READER.activeColors.includes(c.id) || used.has(c.id));
  box.dataset.sig = shown.map((c) => c.id).join(",");
  box.innerHTML = `<span class="np-cats-label">Categories</span>` + shown.map((c) =>
    `<label class="np-cat" style="${noteColorVars(c)}" title="Name this color, e.g. Strengths"><span class="np-dot"></span>
      <input data-c="${c.id}" placeholder="${esc(c.name)}" value="${esc(READER.categories[c.id] || "")}" maxlength="40"></label>`).join("");
  if (box.dataset.wired) return;
  box.dataset.wired = "1";
  box.addEventListener("input", (e) => {
    const inp = e.target.closest("input[data-c]");
    if (!inp) return;
    setCategoryName(inp.dataset.c, inp.value);
    clearTimeout(renderCategoryEditor.t);
    renderCategoryEditor.t = setTimeout(renderNotesPage, 250);
  });
}

// open the reader at a note
function showNoteInReader(id) {
  if (!readerOn()) setMode("reader");
  const bl = READER.noteBlocks.find((b) => b.note.id === id);
  if (!bl) return;
  const root = $("#reader");
  root.scrollTo({ ...pageScrollLeft(bl.page), top: Math.max(0, bl.y * READER.zoom - root.clientHeight / 2), behavior: "auto" });
  const flash = () => root.querySelectorAll(`[data-n="${id}"]`).forEach((m) => m.classList.toggle("hot"));
  flash();
  setTimeout(flash, 1600);
}

// a note picked on the page with all notes: shown once its paper is open and its notes are read
function showWaitingNote() {
  const g = READER.goNote;
  if (!g || !state.paper || state.paper.key !== g.key || READER.notesJob !== state.jobId || !READER.notes.some((n) => n.id === g.id)) return;
  READER.goNote = null;
  if (!READER.showNotes) { $("#opt-notes").checked = true; setReaderShow("showNotes", true); }
  showNoteInReader(g.id);
}

function setupNotesPage() {
  const box = $("#np-lines");
  try { box.checked = localStorage.getItem("paper-map-note-lines") === "1"; } catch { /* private */ }
  box.addEventListener("change", () => {
    try { localStorage.setItem("paper-map-note-lines", box.checked ? "1" : "0"); } catch { /* private */ }
    renderNotesPage();
  });
  const seg = $("#np-group");
  const showGroup = () => seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === READER.notesGroup));
  showGroup();
  seg.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    READER.notesGroup = b.dataset.v;
    try { localStorage.setItem("paper-map-notes-group", READER.notesGroup); } catch { /* private */ }
    showGroup();
    renderNotesPage();
  });
  $("#notes-wrap").addEventListener("click", (e) => {
    const n = e.target.closest(".np-note");
    if (n && !String(window.getSelection() || "").trim()) showNoteInReader(n.dataset.n);
  });
}

// page image sized for the current zoom and screen (the server renders in 200px steps, at most 3200)
// supplementary pages change when another supplement is attached: their URLs carry its version
function suppVersion(n) {
  const sp = state.paper && state.paper.supp;
  return sp && n >= sp.start ? sp.v : 0;
}

function pageSrc(n) {
  const b = READER.pageBoxes[n];
  const dpr = Math.min(2, window.devicePixelRatio || 1), sv = suppVersion(n);
  return `/api/jobs/${state.jobId}/page/${n}?w=${pageImgW(b.w * dpr * READER.zoom)}${sv ? "&s=" + sv : ""}${THEME.dark ? "&dark=1" : ""}`;
}

// from light to dark or back: pages near the window keep their image (dimmed when it gets dark) until the
// server's other one is there; the rest get it when they are scrolled near
function turnPages() {
  if (!state.paper || !READER.pageBoxes) return;
  for (const [, pre] of SHARPEN.loading) { pre.onload = pre.onerror = null; pre.src = ""; }
  SHARPEN.loading.clear();
  const H = innerHeight, isDark = (src) => /[?&]dark=1\b/.test(src || "");
  $("#reader-doc").querySelectorAll(".r-page").forEach((img, n) => {
    const src = pageSrc(n), r = img.getBoundingClientRect();
    if (isDark(img.getAttribute("src")) === THEME.dark) { img.classList.remove("turning"); return; }
    if (!img.naturalWidth || !r.height || r.bottom < -H || r.top > 2 * H) { img.classList.remove("turning"); img.src = src; return; }
    img.classList.add("turning");
    const pre = new Image();
    pre.onload = async () => {
      try { await pre.decode(); } catch { /* shown all the same */ }
      if (!img.isConnected || isDark(src) !== THEME.dark || !src.includes(`/jobs/${state.jobId}/`)) return;
      img.src = src;
      img.classList.remove("turning");
    };
    pre.src = src;
  });
}
const pageImgW = (w) => Math.max(400, Math.min(3200, Math.ceil(w / 200 - 0.02) * 200));     // the server's sizes

function showReaderZoom() {
  if (readerOn()) $("#zoom-level").textContent = Math.round(READER.zoom * 100) + "%";
}

// Zoom the reader, keeping the point under (cx, cy) - client pixels, default the middle - in place.
let sharpenTimer = null;
function readerZoomAt(factor, cx, cy) {
  const root = $("#reader"), doc = $("#reader-doc");
  const z0 = READER.zoom;
  const z1 = Math.min(READER.MAX_ZOOM, Math.max(READER.MIN_ZOOM, z0 * factor));
  if (Math.abs(z1 - z0) < 1e-4 || !READER.built) return;
  const rr = root.getBoundingClientRect();
  if (cx == null) { cx = rr.left + root.clientWidth / 2; cy = rr.top + root.clientHeight / 2; }
  const d0 = doc.getBoundingClientRect();
  const px = (cx - d0.left) / z0, py = (cy - d0.top) / z0;     // document point under the cursor
  READER.zoom = z1;
  doc.style.zoom = z1;
  const d1 = doc.getBoundingClientRect();
  root.scrollLeft += d1.left + px * z1 - cx;
  root.scrollTop += d1.top + py * z1 - cy;
  try { localStorage.setItem(zoomKey(), String(z1)); } catch { /* private window */ }
  showReaderZoom();
  // once zooming pauses, swap in page images with enough pixels for the new size
  clearTimeout(sharpenTimer);
  sharpenTimer = setTimeout(sharpenPages, 150);
}

function readerZoomTo(z) { readerZoomAt(z / READER.zoom); }

// Pages in view get images with enough pixels for the zoom, the one in the middle of the window first, two at a
// time; those just outside follow. A page further away keeps its image until it is scrolled near (called again
// then). An image that is sharp enough already stays when zooming out.
const SHARPEN = { loading: new Map() };       // src -> the image being loaded
function sharpenPages() {
  if (!readerOn() || !state.paper) return;
  const root = $("#reader"), rr = root.getBoundingClientRect(), near = root.clientHeight * 0.6;
  const cx = (rr.left + rr.right) / 2, cy = (rr.top + rr.bottom) / 2;
  const width = (src) => +(/[?&]w=(\d+)/.exec(src || "")?.[1] || 0);
  const want = [];
  $("#reader-doc").querySelectorAll(".r-page").forEach((img, n) => {
    const src = pageSrc(n), has = img.getAttribute("src");
    if (width(has) >= width(src)) return;
    if (!img.naturalWidth && !img.complete) {               // nothing shown yet: only this size is loaded, when it comes near
      img.src = src;
      return;
    }
    const r = img.getBoundingClientRect();
    if (r.bottom < rr.top - near || r.top > rr.bottom + near) return;
    const inView = r.bottom > rr.top && r.top < rr.bottom && r.right > rr.left && r.left < rr.right;
    const away = Math.max(0, r.left - cx, cx - r.right) + Math.max(0, r.top - cy, cy - r.bottom);
    want.push({ img, n, src, rank: away + (inView ? 0 : 1e6) });
  });
  want.sort((a, b) => a.rank - b.rank);
  // sizes no longer wanted (zoomed on meanwhile) are dropped, so they are not waited for
  const now = new Set(want.map((w) => w.src));
  for (const [src, pre] of SHARPEN.loading) if (!now.has(src)) { pre.onload = pre.onerror = null; pre.src = ""; SHARPEN.loading.delete(src); }
  for (const { img, n, src } of want) {
    if (SHARPEN.loading.size >= 2) break;
    if (SHARPEN.loading.has(src)) continue;
    const pre = new Image();                                // no flash: swap once loaded
    SHARPEN.loading.set(src, pre);
    pre.onload = async () => {
      try { await pre.decode(); } catch { /* shown all the same */ }
      if (SHARPEN.loading.get(src) !== pre) return;
      SHARPEN.loading.delete(src);
      if (img.isConnected && width(src) > width(img.getAttribute("src")) && src.includes(`/jobs/${state.jobId}/`)) img.src = src;
      sharpenPages();                                       // the next one
    };
    pre.onerror = () => SHARPEN.loading.delete(src);
    pre.src = src;
  }
}

// Position the cards (all small) as close to their citation as possible: ideally the middle of the
// card on the cited line. A block of n cards takes min(n, cols) columns and wraps into rows; columns
// count from the page outwards.
//  1. Columns: each block takes the column(s) where it would have to move least, given the blocks
//     placed before it.
//  2. Heights: in every column, neighbouring blocks that overlap are pushed apart, both moving
//     (earlier ones up, later ones down) - repeated until nothing overlaps. Each block is kept beside
//     its own page as long as there is room there; only then can it overflow.
//  3. Single cards are tried in the other column; a move is kept when the cards end up closer to
//     their lines overall.
function layoutReader() {
  const doc = $("#reader-doc");
  if (!doc.querySelector(".r-svg")) return;
  const { items, cols } = READER;
  const H = READER.SMALL_H, gap = READER.SMALL_GAP;
  // paper cards and notes share the margins (each can be hidden)
  const blocks = [...(READER.showCards && !sideBySide() ? READER.blocks : []), ...(READER.showNotes ? READER.noteBlocks.filter((b) => !noteBelow(b.note)) : [])]
    .sort((a, b) => a.y - b.y);

  // sizes, wanted tops, and the page range each block should stay in
  for (const bl of blocks) {
    if (bl.note) {                     // a note takes one column if it fits, else the whole margin
      bl.w = parseFloat(bl.el.style.width) || READER.span(cols);
      bl.k = bl.w <= CW + 0.5 ? 1 : cols; bl.rows = 1; bl.pad = 0;
      bl.h = Math.max(30, bl.el.getBoundingClientRect().height / READER.zoom);
      bl.want = bl.y - 14;
    } else {
      const n = bl.items.length;
      bl.k = Math.min(n, cols);
      bl.rows = Math.ceil(n / bl.k);
      bl.pad = n > 1 ? 4 : 0;
      bl.h = bl.rows * H + (bl.rows - 1) * gap + 2 * bl.pad;
      bl.want = bl.y - H / 2 - bl.pad;
    }
    const pb = READER.pageBoxes[bl.page];
    bl.lo = Math.max(READER.PAD, pb.y);
    bl.hi = Math.max(bl.lo, pb.y + pb.h - bl.h);
  }

  // 1. columns
  const occ = { l: [], r: [] };              // per side, per column: occupied [top, bottom) ranges
  const clash = (side, c, t, b) => (occ[side][c] || []).reduce((m, [t0, b0]) =>
    t < b0 && t0 < b ? Math.max(m, Math.min(b0 - t, b - t0)) : m, 0);
  for (const bl of blocks) {
    const t = Math.min(Math.max(bl.want, bl.lo), bl.hi);
    let best = null;
    for (let s0 = 0; s0 + bl.k <= cols; s0++) {
      let cost = 0;
      for (let c = s0; c < s0 + bl.k; c++) cost = Math.max(cost, clash(bl.side, c, t, t + bl.h + gap));
      if (!best || cost < best.cost - 0.5) best = { s0, cost };
    }
    bl.col = best.s0;
    for (let c = bl.col; c < bl.col + bl.k; c++) (occ[bl.side][c] ||= []).push([t, t + bl.h + gap]);
  }

  // 2. heights for a given column choice; returns how far the blocks are from their lines in total
  // (squared, plus a large penalty for any part outside the block's own page)
  const relax = () => {
    const chains = [];                       // per side and column: its blocks, top to bottom
    for (const side of ["l", "r"]) for (let c = 0; c < cols; c++) {
      const chain = blocks.filter((bl) => bl.side === side && c >= bl.col && c < bl.col + bl.k);
      if (chain.length > 1) chains.push(chain.sort((p, q) => p.want - q.want));
    }
    for (const bl of blocks) bl.top = Math.min(Math.max(bl.want, bl.lo), bl.hi);
    for (let iter = 0; iter < 400; iter++) {
      let worst = 0;
      for (const chain of chains) for (let j = 1; j < chain.length; j++) {
        const a = chain[j - 1], b = chain[j];
        const v = a.top + a.h + gap - b.top; // overlap of a over b
        if (v <= 0.01) continue;
        worst = Math.max(worst, v);
        // share the move; whichever one is held by its page range gives the other one more
        const upRoom = Math.max(0, a.top - a.lo), downRoom = Math.max(0, b.hi - b.top);
        let up = Math.min(v / 2, upRoom);
        const down = Math.min(v - up, downRoom);
        up = Math.min(v - down, upRoom);
        a.top -= up;
        b.top += v - up;                     // beyond its page only if there is no room left
      }
      if (worst < 0.5) break;
    }
    return blocks.reduce((sum, bl) => sum + (bl.top - bl.want) ** 2 +
      1e6 * Math.max(0, bl.top - bl.hi, bl.lo - bl.top), 0);
  };
  let cost = relax();
  // try single-column blocks in another column; keep every move that brings the cards closer
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    for (const bl of blocks) {
      if (bl.k !== 1) continue;
      const was = bl.col;
      for (let c = 0; c < cols; c++) {
        if (c === was) continue;
        const keepCol = bl.col;
        bl.col = c;
        const tryCost = relax();
        if (tryCost < cost - 1) { cost = tryCost; improved = true; } else bl.col = keepCol;
      }
    }
    if (!improved) break;
  }
  relax();
  // guarantee: no overlaps, whatever the iterations left
  const bottoms = { l: [], r: [] };
  for (const bl of [...blocks].sort((p, q) => p.top - q.top)) {
    for (let c = bl.col; c < bl.col + bl.k; c++) bl.top = Math.max(bl.top, bottoms[bl.side][c] ?? -Infinity);
    for (let c = bl.col; c < bl.col + bl.k; c++) bottoms[bl.side][c] = bl.top + bl.h + gap;
  }

  // apply
  let bottom = READER.docH;
  for (const bl of blocks) {
    if (bl.note) {
      const L = bl.side === "l", pb = READER.pageBoxes[bl.page];
      // against the page side of its column(s)
      const w = bl.w, x = L ? READER.colX("l", bl.col) + CW - w : READER.colX("r", bl.col);
      Object.assign(bl.el.style, { left: x + "px", top: bl.top + "px" });
      bottom = Math.max(bottom, bl.top + bl.h + READER.PAD);
      const ex = L ? pb.x : pb.x + pb.w, my = bl.y, cx = L ? x + w : x, cy = bl.top + 14, d = L ? -16 : 16;
      const path = `M${ex},${my} C${ex + d},${my} ${cx - d},${cy} ${cx},${cy}`;
      bl.linkEl.setAttribute("d", path);
      bl.linkEl.style.d = `path("${path}")`;
      continue;
    }
    const n = bl.items.length, k = bl.k, bx = n > 1 ? 4 : 0;
    bl.items.forEach((i, j) => {
      // left to right in bracket order: on the left side the row's last card is nearest the page
      const c = bl.side === "l" ? bl.col + k - 1 - (j % k) : bl.col + (j % k);
      items[i].card = { x: READER.colX(bl.side, c), y: bl.top + bl.pad + Math.floor(j / k) * (H + gap) };
    });
    const xs = bl.items.map((i) => items[i].card.x);
    bl.box = { x: Math.min(...xs) - bx, y: bl.top, w: Math.max(...xs) - Math.min(...xs) + CW + 2 * bx, h: bl.h };
    bottom = Math.max(bottom, bl.top + bl.h + READER.PAD);
    bl.els.forEach((el, j) => {
      const card = items[bl.items[j]].card;
      el.style.left = card.x + "px";
      el.style.top = card.y + "px";
    });
    if (bl.boxEl) Object.assign(bl.boxEl.style, { left: bl.box.x + "px", top: bl.box.y + "px", width: bl.box.w + "px", height: bl.box.h + "px" });
    const L = bl.side === "l", first = items[bl.items[0]], pb = READER.pageBoxes[bl.page];
    const ex = L ? pb.x : pb.x + pb.w, my = bl.y;
    const cx = L ? bl.box.x + bl.box.w : bl.box.x, cy = first.card.y + H / 2;
    const d = L ? -16 : 16;
    const path = `M${ex},${my} C${ex + d},${my} ${cx - d},${cy} ${cx},${cy}`;
    bl.linkEl.setAttribute("d", path);
    bl.linkEl.style.d = `path("${path}")`;
  }
  // notes being written (all notes, with pages side by side): right below the last line of their text, inside the page
  for (const bl of READER.noteBlocks) {
    if (!noteBelow(bl.note)) continue;
    const rects = bl.note.rects.filter((r) => READER.pageBoxes[r[0]]);
    const last = rects.reduce((a, r) => (r[0] > a[0] || (r[0] === a[0] && r[4] > a[4]) ? r : a), rects[0]);
    const pb = READER.pageBoxes[last[0]];
    const w = parseFloat(bl.el.style.width) || 200;
    const right = sideBySide() ? READER.docW : pb.x + pb.w;       // (a narrow page: the note may reach over the next one)
    const x = Math.max(sideBySide() ? 4 : pb.x + 4, Math.min(pb.x + last[1] * pb.scale, right - w - 4));
    const y = pb.y + last[4] * pb.scale + 6;
    Object.assign(bl.el.style, { left: x + "px", top: y + "px" });
    bottom = Math.max(bottom, y + bl.el.offsetHeight + READER.PAD);
  }
  doc.style.height = bottom + "px";
  doc.querySelector(".r-svg").setAttribute("height", bottom);
}

// highlight a citation with its card, or (hovering a box) a whole block, and the line to it
let readerHot = null;
function readerHighlight(key) {          // "i<item>" or "b<block>" or null
  if (key === readerHot) return;
  const doc = $("#reader-doc");
  doc.querySelectorAll(".hot").forEach((e) => e.classList.remove("hot"));
  readerHot = key;
  if (!key) return;
  const n = +key.slice(1);
  const sel = key[0] === "i"
    ? `[data-i="${n}"], .r-link[data-b="${READER.items[n].block}"], .r-box[data-b="${READER.items[n].block}"]`
    : `[data-b="${n}"]`;
  doc.querySelectorAll(sel).forEach((e) => e.classList.add("hot"));
}

// ---- the cited paper right below its number, while the number is hovered: when there are no cards in the margins
// (Cards switched off, or pages side by side). The pointer can move onto the card;
// a click on it opens the paper's details, like a click on the number.
const CITE = { mark: null, showT: 0, hideT: 0 };
const citeOnHover = () => !READER.showCards || sideBySide();

function hideCite() {
  clearTimeout(CITE.showT);
  clearTimeout(CITE.hideT);
  CITE.showT = CITE.hideT = 0;
  CITE.mark = null;
  const pop = $("#cite-pop");
  pop.hidden = true;
  pop.replaceChildren();
}

function citeHover(e) {
  const inPop = !!e?.target.closest?.("#cite-pop");
  const mark = citeOnHover() && !inPop && !READER.boxMode && !e?.buttons ? e?.target.closest?.(".r-mark") : null;
  if (inPop || (mark && mark === CITE.mark)) { clearTimeout(CITE.hideT); CITE.hideT = 0; return; }
  clearTimeout(CITE.showT);
  if (mark) {
    const { clientX: x, clientY: y } = e;
    CITE.showT = setTimeout(() => showCite(mark, x, y), 100);      // not for a pointer just passing over
  } else if (CITE.mark && !CITE.hideT) CITE.hideT = setTimeout(hideCite, 220);     // time to reach the card
}

function showCite(mark, x, y) {
  if (!mark.isConnected) return;
  hideCite();
  // a range like [3-7] is one spot for several papers
  const refs = [...new Set([mark, ...document.elementsFromPoint(x, y).filter((m) => m.classList.contains("r-mark"))].map((m) => +m.dataset.ref))]
    .filter((i) => state.refs.has(i)).sort((a, b) => a - b);
  if (!refs.length) return;
  const pop = $("#cite-pop");
  pop.classList.toggle("several", refs.length > 1);
  pop.replaceChildren(...refs.map((i) => {
    const c = document.createElement("div");
    c.className = "card cite-card";
    c.dataset.ref = i;
    fillCard(c, state.refs.get(i));
    return c;
  }));
  markLibraryCards();
  CITE.mark = mark;
  pop.hidden = false;
  const r = mark.getBoundingClientRect(), root = $("#reader").getBoundingClientRect(), panel = $("#panel");
  const right = (panel.classList.contains("open") ? Math.min(root.right, innerWidth - panel.offsetWidth) : root.left + $("#reader").clientWidth) - 8;
  const w = pop.offsetWidth, h = pop.offsetHeight;
  const below = r.bottom + 6, above = r.top - 6 - h;
  pop.style.left = Math.max(8, Math.min((r.left + r.right) / 2 - w / 2, right - w)) + "px";
  // below the number; above it only where the window ends
  pop.style.top = (below + h <= innerHeight - 8 ? below : above >= root.top + 4 ? above : Math.max(root.top + 4, innerHeight - 8 - h)) + "px";
}

// scroll so that a paper's citation (in a given section, if known) is in view
function readerFocus(idx, secId) {
  const it = READER.items.find((x) => x.ref === idx && (secId == null || secId === "" || x.section === secId))
    || READER.items.find((x) => x.ref === idx);
  if (!it) return;
  const root = $("#reader");
  root.scrollTo({ ...pageScrollLeft(it.page), top: Math.max(0, it.y * READER.zoom - root.clientHeight / 2), behavior: "smooth" });
  const key = "i" + READER.items.indexOf(it);
  readerHighlight(key);
  setTimeout(() => { if (readerHot === key) readerHighlight(null); }, 1600);
}

// ---- fullscreen (F, or the button beside the zoom): the paper alone on the screen. The top bar slides in while
// the pointer is at the top edge. Where the window can't go fullscreen, the paper still fills all of it.
const fullscreenOn = () => document.body.classList.contains("fullscreen");

function showFullscreen(on) {
  document.body.classList.toggle("fullscreen", on);
  if (!on) document.body.classList.remove("bar-shown");
  const b = $("#btn-fullscreen");
  b.classList.toggle("on", on);
  b.setAttribute("aria-pressed", String(on));
  b.title = on ? "Leave fullscreen (F or Esc)" : "Fullscreen: only the paper; the top bar comes when you move to the top edge (F)";
  hideCite();
}

function toggleFullscreen() {
  const on = !fullscreenOn();
  showFullscreen(on);               // at once: some windows refuse real fullscreen, or never answer
  try {
    if (on) document.documentElement.requestFullscreen()?.catch(() => {});
    else if (document.fullscreenElement) document.exitFullscreen()?.catch(() => {});
  } catch { /* not possible here: only within the window */ }
}

function setupFullscreen() {
  $("#btn-fullscreen").addEventListener("click", (e) => { e.currentTarget.blur(); toggleFullscreen(); });
  document.addEventListener("fullscreenchange", () => showFullscreen(!!document.fullscreenElement));      // also Esc
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.target.isContentEditable || e.target.matches?.("input, textarea, select")) return;
    if (e.key.toLowerCase() === "f" && (fullscreenOn() || (readerOn() && state.paper && !LIB.page))) { e.preventDefault(); toggleFullscreen(); }
    // (in real fullscreen the browser takes Esc itself; here it first closes the side panel)
    else if (e.key === "Escape" && fullscreenOn() && !document.fullscreenElement && !READER.boxMode && !$("#panel").classList.contains("open")) showFullscreen(false);
  }, true);
  document.addEventListener("mousemove", (e) => {
    if (!fullscreenOn() || e.buttons) return;
    if (e.clientY <= 3) document.body.classList.add("bar-shown");
    else if (e.clientY > 70 && !e.target.closest?.("#topbar")) document.body.classList.remove("bar-shown");
  });
}

// the horizontal scroll bar stays away until it is of use: while the paper is moved sideways, and while the pointer
// is at the bottom edge (see .hbar in style.css)
function setupSideBar() {
  const root = $("#reader");
  let near = false, timer = 0, x = 0, zoom = 0;
  const show = (on) => { if (root.classList.contains("hbar") !== on) root.classList.toggle("hbar", on); };
  const hideSoon = () => { clearTimeout(timer); timer = setTimeout(() => { if (!near) show(false); }, 900); };
  root.addEventListener("scroll", () => {
    const moved = Math.abs(root.scrollLeft - x) > 1 && zoom === READER.zoom;      // zooming moves it too: no bar for that
    x = root.scrollLeft;
    zoom = READER.zoom;
    if (moved) { show(true); hideSoon(); }
  }, { passive: true });
  root.addEventListener("mousemove", (e) => {
    const was = near;
    near = !e.buttons && root.getBoundingClientRect().bottom - e.clientY < 22 && !e.target.closest(".r-note, #cite-pop");
    if (near) show(true); else if (was) hideSoon();
  });
  root.addEventListener("mouseleave", () => { if (near) { near = false; hideSoon(); } });
}

function setupReader() {
  setupFind();
  setupFullscreen();
  setupSideBar();
  const root = $("#reader");
  root.addEventListener("mousemove", (e) => {
    citeHover(e);
    if (e.target.closest("#cite-pop")) { hover(null); return; }      // its number stays highlighted
    const el = e.target.closest("[data-i], .r-box");
    readerHighlight(!el ? null : el.dataset.i != null ? "i" + el.dataset.i : "b" + el.dataset.b);
    hover(e);   // tooltip for cards, as on the map
  });
  root.addEventListener("mouseleave", () => { readerHighlight(null); hover(null); citeHover(null); });
  root.addEventListener("scroll", () => {
    if (CITE.mark || CITE.showT) hideCite();
    clearTimeout(sharpenTimer);
    sharpenTimer = setTimeout(sharpenPages, 120);         // pages that came near, at the size of the zoom
  }, { passive: true });
  // pan: Ctrl + drag (or the middle button); a plain drag selects text on the pages
  let pan = null, panned = false;
  root.addEventListener("pointerdown", (e) => {
    const ctrl = e.ctrlKey || e.metaKey;
    if (!(e.button === 1 || (e.button === 0 && ctrl))) return;
    if (e.button === 0 && e.target.closest(".r-card, .r-mark, .r-note")) return;
    const rr = root.getBoundingClientRect();
    if (e.clientX - rr.left >= root.clientWidth || e.clientY - rr.top >= root.clientHeight) return;   // scrollbars
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    pan = { sx: e.clientX, sy: e.clientY, l: root.scrollLeft, t: root.scrollTop, moved: false };
    root.setPointerCapture(e.pointerId);
  });
  root.addEventListener("pointermove", (e) => {
    if (!pan) return;
    const dx = e.clientX - pan.sx, dy = e.clientY - pan.sy;
    if (!pan.moved && Math.abs(dx) + Math.abs(dy) > 4) { pan.moved = true; root.classList.add("panning"); }
    if (pan.moved) { root.scrollLeft = pan.l - dx; root.scrollTop = pan.t - dy; }
  });
  const endPan = () => {
    if (!pan) return;
    panned = pan.moved;
    pan = null;
    root.classList.remove("panning");
  };
  root.addEventListener("pointerup", endPan);
  root.addEventListener("pointercancel", endPan);
  addEventListener("keydown", (e) => {
    if (e.altKey && e.key === "ArrowLeft" && readerOn() && READER.back?.length) {
      e.preventDefault();
      root.scrollTo({ ...READER.back.pop(), behavior: "smooth" });
    }
  });
  // grab cursor while Ctrl is held
  const ctrlCursor = (on) => root.classList.toggle("can-pan", on);
  addEventListener("keydown", (e) => { if (e.key === "Control" || e.key === "Meta") ctrlCursor(true); });
  addEventListener("keyup", (e) => { if (e.key === "Control" || e.key === "Meta") ctrlCursor(false); });
  addEventListener("blur", () => ctrlCursor(false));
  root.addEventListener("pointermove", (e) => { if (!pan) ctrlCursor(e.ctrlKey || e.metaKey); });

  // zoom: Ctrl + wheel or a trackpad pinch, at the cursor; a plain wheel scrolls
  root.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const dy = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
    readerZoomAt(Math.exp(-Math.max(-60, Math.min(60, dy)) * 0.005), e.clientX, e.clientY);
  }, { passive: false });
  document.addEventListener("keydown", (e) => {
    if (!readerOn() || !state.paper || e.ctrlKey || e.metaKey || e.target.matches("input, textarea")) return;
    if (e.key === "+" || e.key === "=") { e.preventDefault(); readerZoomAt(1.25); }
    else if (e.key === "-" || e.key === "_") { e.preventDefault(); readerZoomAt(0.8); }
    else if (e.key === "0") { e.preventDefault(); readerZoomTo(1); }
    else if (/^[1-4]$/.test(e.key) && !e.altKey && !LIB.page && !e.target.isContentEditable && !e.target.matches("select")) { e.preventDefault(); setPagesPerRow(+e.key); }
  });
  $("#pages-ui").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (b) setPagesPerRow(+b.dataset.v);
  });
  showPagesPerRow();

  // notes: a selection opens a draft note; clicking anywhere but on a note drops empty ones
  document.addEventListener("pointerdown", (e) => {
    if (!readerOn() || e.target.closest?.("#note-palette, #notes-page")) return;   // picking a color keeps the draft
    const n = e.target.closest?.(".r-note");
    dropEmptyNotes(n ? n.dataset.n : null);
  }, true);
  root.addEventListener("pointerup", (e) => {
    if (e.button !== 0 || e.target.closest(".r-note")) return;
    setTimeout(noteFromSelection, 0);
  });
  // typing right after selecting goes into the new note (Ctrl+C etc. still copy)
  document.addEventListener("keydown", (e) => {
    if (!readerOn() || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
    if (e.target.matches("input, textarea")) return;
    const draft = READER.notes.findLast((n) => n.draft);
    if (!draft || !READER.showNotes) return;
    const ta = $("#reader-doc").querySelector(`.r-note[data-n="${draft.id}"] textarea`);
    if (ta) { ta.focus(); e.stopImmediatePropagation(); }
  }, true);
  // hovering a note or its highlighted text: highlight both, with the line and the dashed lead
  let noteHot = null, noteT = 0;
  const heatNote = (id) => {
    clearTimeout(noteT);
    noteT = 0;
    if (id === noteHot) return;
    noteHot = id;
    root.querySelectorAll(".r-note-mark.hot, .r-note-link.hot, .r-note-lead.hot, .r-note.hot").forEach((m) => m.classList.remove("hot"));
    if (id != null) root.querySelectorAll(`[data-n="${id}"]`).forEach((m) => m.classList.add("hot"));
  };
  // with pages side by side this also opens and closes the note: it stays long enough to move the pointer onto it
  const coolNote = () => { if (noteHot != null && !noteT) noteT = setTimeout(() => heatNote(null), 250); };
  root.addEventListener("mousemove", (e) => {
    if (sideBySide() && e.buttons) return;             // selecting text: no notes in the way
    let id = e.target.closest(".r-note")?.dataset.n ?? null;
    if (id == null && READER.showNotes && !e.target.closest(".r-card, .r-box, .r-mark, #cite-pop")) {
      // the highlights let the pointer through (for selecting), so test their boxes; the smallest one wins
      // (a line with a note inside a box with a note)
      let least = Infinity;
      for (const m of root.querySelectorAll(".r-note-mark")) {
        const r = m.getBoundingClientRect(), size = r.width * r.height;
        if (size < least && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) { id = m.dataset.n; least = size; }
      }
    }
    if (id == null && sideBySide()) coolNote(); else heatNote(id);
  });
  root.addEventListener("mouseleave", () => heatNote(null));
  setupNotesPage();
  setupBoxNotes();
  setupNotePalette();
  $("#opt-cards").checked = READER.showCards;
  $("#opt-notes").checked = READER.showNotes;
  $("#opt-cards").addEventListener("change", (e) => setReaderShow("showCards", e.target.checked));
  $("#opt-notes").addEventListener("change", (e) => setReaderShow("showNotes", e.target.checked));

  root.addEventListener("click", (e) => {
    if (e.target.closest(".r-note")) return;
    if (panned) { panned = false; return; }        // the end of a drag, not a click
    const link = e.target.closest(".r-links a");
    if (link) {                                     // web addresses open by themselves
      if (link.dataset.p != null) { e.preventDefault(); jumpTo(+link.dataset.p, +link.dataset.y); }
      return;
    }
    if (String(window.getSelection() || "").trim() && !e.target.closest(".r-card, .r-mark, .cite-card")) return;   // end of a text selection
    const el = e.target.closest(".r-card, .r-mark, .cite-card");
    if (el) { openPanel(+el.dataset.ref); hideCite(); }            // preview; "Read this paper" there opens it
    else if (!e.target.closest(".r-box, #cite-pop")) closePanel();
  });
  let t = null;
  addEventListener("resize", () => { clearTimeout(t); t = setTimeout(buildReader, 150); });

  document.querySelectorAll("#viewmode button").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.v)));
}
