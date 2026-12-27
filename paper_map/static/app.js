"use strict";

// ------------------------------------------------------------------ constants
const CW = 148, CH = 132;   // paper card size (the reader shows them small, see .r-card.small)
const VENUE_COLORS = {
  CVPR: "#2f6fdf", ICCV: "#0f9d9a", ECCV: "#2f9e44", NeurIPS: "#7048e8", ICLR: "#e8590c",
  ICML: "#d6336c", TPAMI: "#8d5524", IJCV: "#a0522d", TOG: "#c2255c", SIGGRAPH: "#e64980",
  "SIGGRAPH Asia": "#f06595", "3DV": "#1098ad", WACV: "#4c6ef5", BMVC: "#5c7cfa", AAAI: "#f08c00",
  IJCAI: "#e67700", ACL: "#9c36b5", EMNLP: "#ae3ec9", NAACL: "#be4bdb", TMLR: "#f76707", JMLR: "#d9480f",
  CoRL: "#37b24d", RSS: "#40c057", ICRA: "#2b8a3e", IROS: "#5c940d", TIP: "#495057", Nature: "#c92a2a",
  Science: "#e03131", arXiv: "#868e96",
};
const OTHER_COLOR = "#6b7385";

const $ = (s) => document.querySelector(s);
// the key held for shortcuts: Command on a Mac, Ctrl elsewhere (MOD is its name, as shown)
const IS_MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
// Chrome's engine (Chrome, Edge, the Windows and Linux apps), not Safari's (the Mac app): some drawing is
// faster done one way in one and the other way in the other (style.css)
document.documentElement.classList.toggle("blink", /Chrome\//.test(navigator.userAgent));
const MOD = IS_MAC ? "⌘" : "Ctrl+";
const modKey = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = {
  jobId: null, version: 0, status: null, paper: null,
  sections: [], citations: [], refs: new Map(),
  paragraphs: new Map(), abstracts: new Map(),
  // reader | notes | review. A paper always opens in the reader; only reloading the page keeps the view it was in
  mode: (() => { try { return sessionStorage.getItem("paper-map-mode") || "reader"; } catch { return "reader"; } })(),
  selected: null, pollTimer: null,
  trail: [],              // papers you came from (cited papers opened from a card): {jobId, title, scroll, mode}
  restoreScroll: null,    // reader scroll position to restore once a paper is shown again
  opening: null,
};

// ------------------------------------------------------------------ upload / jobs
// Adding a paper (start card, or a PDF dropped anywhere) puts it into the library without opening it.
async function startUpload(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
    showEmptyError("Please drop a PDF file."); return;
  }
  if (await addToLibrary([file])) afterAdding();
}

async function startFromUrl(url) {
  showEmptyError("");
  const folder = addFolder();                       // the list view: into the folder that is open
  toast(`Downloading ${url}…`);
  try {
    const r = await fetch("/api/jobs/url", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, folder }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || r.statusText);
    if (d.new === false) { afterAdding(); showKnownPaper(d.key); return; }     // had it already: show it
    showAdded(d.key);
  } catch (e) {
    toast("");
    showEmptyError(e.message);
    return;
  }
  toast("");
  libraryChanged();
  afterAdding();
}

// Pasted text with several links: every link in it that is a paper is added. Links are web addresses and
// arXiv IDs (2304.02643, arXiv:2304.02643v2); the same arXiv paper twice (abstract page and PDF) counts once.
function extractLinks(text) {
  const out = [], seen = new Set();
  const add = (key, link) => { if (!seen.has(key)) { seen.add(key); out.push(link); } };
  const rest = text.replace(/https?:\/\/[^\s<>"'`]+/gi, (m) => {
    const url = m.replace(/[.,;:!?)\]}>]+$/, "");
    const a = url.match(/arxiv\.org\/(?:abs|pdf|html)\/(\d{4}\.\d{4,5})(?:v\d+)?/i);
    a ? add("arxiv:" + a[1], url) : add(url, url);
    return " ";
  });
  for (const m of rest.matchAll(/arxiv(?:\.org\/(?:abs|pdf)\/|:\s*)(\d{4}\.\d{4,5})(v\d+)?/gi)) add("arxiv:" + m[1], m[1] + (m[2] || ""));
  const re = /(?<![\w.\/-])(\d{4}\.\d{4,5})(v\d+)?(?![\w])/g;      // 2304.02643: year and month, then a number
  for (const m of rest.matchAll(re)) {
    const month = +m[1].slice(2, 4);
    if (month >= 1 && month <= 12 && +m[1].slice(0, 2) >= 7) add("arxiv:" + m[1], m[1] + (m[2] || ""));
  }
  return out;
}

async function addLinks(links) {
  showEmptyError("");
  const folder = addFolder();                       // the list view: into the folder that is open
  const failed = [];
  let added = 0, known = 0, done = 0, next = 0;
  const one = async (link) => {
    try {
      const r = await fetch("/api/jobs/url", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: link, folder }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      if (d.new === false) known++;
      else { added++; showAdded(d.key); }
    } catch (e) {
      failed.push(link);
    }
    toast(`Adding papers… ${++done} of ${links.length} links`);
  };
  toast(`Adding papers… 0 of ${links.length} links`);
  await Promise.all([0, 1, 2].map(async () => { while (next < links.length) await one(links[next++]); }));
  if (added || known) {
    const parts = [added ? `${added} paper${added === 1 ? "" : "s"} added to ${addedTo(folder)}` : "",
      !known ? "" : added ? `${known} ${known === 1 ? "was" : "were"} in it already`
        : known === 1 ? "that paper was in your library already" : `${known === 2 ? "both" : "all " + known} papers were in your library already`,
      failed.length ? `${failed.length} link${failed.length === 1 ? " was" : "s were"} not a paper` : ""].filter(Boolean);
    const msg = parts.join("; ") + ".";
    if (known || failed.length || added > ADDED_MAX) toast(msg.charAt(0).toUpperCase() + msg.slice(1), 6000);
    else toast("");                                 // (each new one has its card)
    libraryChanged();
    afterAdding();
  } else {
    toast("");
    showEmptyError(`None of the ${links.length} links is a paper I could download.`);
  }
  if (added && failed.length) console.info("Not papers:", failed);
}

// the start card's field: one link or ID adds that paper, a text with several adds every paper in it
function submitUrlField(text) {
  const links = extractLinks(text);
  if (links.length > 1) addLinks(links);
  else if (text) startFromUrl(links[0] || text);
}

// the start card closes; with no paper open, the library shows where the new paper is
function afterAdding() {
  $("#url-input").value = "";
  if (!state.jobId && LIB.page !== "library") { goPage("library"); return; }
  closeStart();
}

function showEmptyError(msg) {
  const el = $("#empty-error");
  el.textContent = msg; el.hidden = !msg;
}

// "Add paper" (library): the start card (PDF or arXiv ID / link) over the current page, which stays until the
// paper is added. Esc, × or a click outside the card closes it again.
function openStart() {
  const overMap = !!state.paper || !!LIB.page;      // over the paper or the library page
  $("#empty").classList.toggle("overlay", overMap);
  $("#btn-close-start").hidden = !overMap;
  showEmptyError("");
  $("#empty").hidden = false;
  $("#url-input").value = "";
  $("#url-input").focus();
}

function closeStart() {
  if (!state.paper && !LIB.page) return;
  $("#empty").hidden = true;
  $("#empty").classList.remove("overlay");
}

function resetPaper() {
  clearTimeout(state.pollTimer);
  Object.assign(state, { jobId: null, version: 0, status: null, paper: null, sections: [], citations: [], refs: new Map(), selected: null, abstracts: new Map(), authorKeys: new Set() });
  $("#reader-doc").innerHTML = ""; hideCite(); READER.built = null; READER.items = [];
  $("#empty").classList.remove("overlay"); $("#btn-close-start").hidden = true;
  closePanel();
  $("#controls").hidden = true; $("#viewmode").hidden = true; $("#btn-save-paper").hidden = true; $("#zoom-ui").hidden = true; $("#note-palette").hidden = true;
  GENERAL.editor = null; GENERAL.job = null; paintGeneralCount(null); showGeneralPanel();
  showEmptyError("");
}

// ------------------------------------------------------------------ reading cited papers
// A cited paper opens in the reader (its PDF is fetched by the server); the trail remembers where you
// came from, for the Back button and the browser's back button.
function rememberHere() {
  if (state.jobId && state.paper)
    state.trail.push({ jobId: state.jobId, title: state.paper.title || "", scroll: $("#reader").scrollTop, mode: state.mode });
}

async function openPaper(idx) {
  const r = state.refs.get(idx);
  if (!r || state.opening != null) return;
  const jobId = state.jobId;
  state.opening = idx;
  document.querySelectorAll(`.card[data-ref="${idx}"]`).forEach((c) => c.classList.add("opening"));
  toast(`Opening “${r.display.title || r.parsed.raw}”…`);
  try {
    const res = await fetch(`/api/jobs/${jobId}/refs/${idx}/open`, { method: "POST" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || res.statusText);
    if (jobId !== state.jobId) return;           // another paper was opened meanwhile
    toast("");
    rememberHere();
    goToJob(data.id, r.display.title || "");
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    state.opening = null;
    document.querySelectorAll(".card.opening").forEach((c) => c.classList.remove("opening"));
  }
}

function goToJob(id, title, mode = "reader") {
  resetPaper();
  if (mode === "reader") setMode(mode); else state.mode = mode;      // (the others are drawn once the paper is there)
  $("#empty").hidden = true;
  $("#paper-info").hidden = false;
  $("#paper-title").textContent = title;
  location.hash = "job=" + id;
  loadJob(id);
}

function goBack() {
  const prev = state.trail.pop();
  if (!prev) return;
  state.restoreScroll = prev.scroll;
  goToJob(prev.jobId, prev.title, prev.mode);       // back to the view you left it in
}

function updateBack() {
  const prev = state.trail.at(-1);
  $("#btn-back").hidden = !prev;
  if (prev) $("#btn-back").title = "Back to " + (prev.title || "the previous paper");
}

let toastTimer = null;
function toast(msg, ms = 0) {
  clearTimeout(toastTimer);
  $("#toast").textContent = msg;
  $("#toast").hidden = !msg;
  if (msg && ms) toastTimer = setTimeout(() => { $("#toast").hidden = true; }, ms);
}

async function loadJob(id) {
  updateBack();
  state.jobId = id;
  setProgress("Parsing PDF…", 0);
  poll();
}

async function poll() {
  const id = state.jobId;
  if (!id) return;
  let data;
  try {
    const res = await fetch(`/api/jobs/${id}?since=${state.paper ? state.version : 0}`);
    data = await res.json();
    if (!res.ok) throw new Error(data.detail || res.statusText);
  } catch (e) {
    if (id !== state.jobId) return;
    if (state.paper) {                 // on the screen already: it stays there
      toast(/^Unknown job/.test(e.message) ? "The app was restarted: open this paper again to go on." : `No answer from the app: ${e.message}`, 6000);
      return;
    }
    paperFailed(/^Unknown job/.test(e.message) ? "That paper is not open any more, as the app was restarted. Open it again below." : `The paper could not be shown: ${e.message}`);
    return;
  }
  if (id !== state.jobId) return;
  state.status = data.status;
  if (data.status === "error") {
    paperFailed(data.error || "The paper could not be read.");
    return;
  }
  if (data.status !== "parsing" && !state.paper && data.paper) {
    state.paper = data.paper;
    state.sections = data.sections;
    state.citations = data.citations;
    state.paragraphs = new Map((data.paragraphs || []).map((p) => [p.id, p]));
    for (const r of data.refs) state.refs.set(r.idx, r);
    state.version = data.version;
    $("#paper-title").textContent = data.paper.title;
    $("#paper-title").title = data.paper.title + (data.paper.method === "text" ? "  (no hyperlinks found: citations matched from text)" : "");
    $("#controls").hidden = false; $("#viewmode").hidden = false; $("#zoom-ui").hidden = false;
    noteVisit(id);
    checkPaperSaved();
    checkPaperReading();
    state.inLib = new Set();
    checkCardsInLibrary();
    loadOwnAuthors();
    generalForJob();
    setMode(state.mode);
    if (state.restoreScroll != null && readerOn()) $("#reader").scrollTop = state.restoreScroll;
    state.restoreScroll = null;
  } else if (state.paper && data.refs) {
    state.version = data.version;
    if (data.paper) paperChanged(data.paper);
    const changed = [];
    for (const r of data.refs) { state.refs.set(r.idx, r); changed.push(r); }
    changed.forEach(updateCards);
    if (state.selected != null && changed.some((r) => r.idx === state.selected)) openPanel(state.selected, true);
  }
  const { done, total } = data.progress;
  if (data.status === "parsing") setProgress("Parsing PDF…", 0);
  else if (data.status === "resolving") setProgress(`Fetching cited papers ${done}/${total}`, total ? done / total : 0);
  else {
    if (state.libChecked !== state.jobId) { state.libChecked = state.jobId; checkCardsInLibrary(); }   // titles are known now
    const a = data.abstracts || { done: 0, total: 0 };
    const abs = a.done < a.total ? ` · abstracts ${a.done}/${a.total}` : "";
    setProgress(`${total} references · ${countThumbs()} teasers${abs}`, abs ? a.done / a.total : 1, !abs);
  }
  // keep polling while abstracts are still being fetched in the background
  if (data.status !== "done" || data.busy) state.pollTimer = setTimeout(poll, data.status === "parsing" ? 500 : 1000);
}

// cards of cited papers that are in the library get a thin green border
async function checkCardsInLibrary() {
  const job = state.jobId;
  try {
    const d = await (await fetch(`/api/jobs/${job}/refs-in-library`)).json();
    if (job !== state.jobId) return;
    state.inLib = new Set(d.saved || []);
    markLibraryCards();
  } catch { /* no borders */ }
}

function markLibraryCards() {
  document.querySelectorAll(".card[data-ref]").forEach((c) => c.classList.toggle("in-lib", !!state.inLib?.has(+c.dataset.ref)));
}

function countThumbs() { let n = 0; for (const r of state.refs.values()) if (r.thumb) n++; return n; }

function setProgress(text, frac, done = false) {
  $("#progress-text").textContent = text;
  $("#progress-fill").style.width = `${Math.round(frac * 100)}%`;
  $("#progress").classList.toggle("done", done);
}

// ------------------------------------------------------------------ cards
function venueColor(v) { return VENUE_COLORS[v] || OTHER_COLOR; }

// ---- authors in common with the open paper (prior work by the same people)
const nameNorm = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z\s,.'-]/g, " ").trim();

// "Florian Barthel", "F. Barthel" and "Barthel, Florian" are all "barthel|f"
function authorKey(name) {
  const n = nameNorm(name);
  let sur, given;
  if (n.includes(",")) [sur, given] = n.split(/,(.*)/s);
  else { const t = n.split(/\s+/).filter(Boolean); sur = t.pop(); given = t.join(" "); }
  sur = (sur || "").trim().split(/\s+/).pop()?.replace(/[.']/g, "");
  const g = (given || "").replace(/[.-]/g, " ").trim();
  return sur && g ? `${sur}|${g[0]}` : null;
}

// a reference's authors: the looked-up list, else the names in the reference text ("Tero Karras, Timo Aila,
// and Jaakko Lehtinen", "Karras, T., Aila, T.")
function refAuthors(r) {
  const d = r.display || {};
  if (Array.isArray(d.authors) && d.authors.length) return d.authors;
  const raw = String(r.parsed?.authors || "").replace(/\bet\s+al\.?/gi, "").replace(/\s+(?:and|&)\s+/gi, ", ");
  const out = [];
  for (const piece of raw.split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean)) {
    if (/^(?:[A-Z][.-]?\s*)+$/.test(piece) && out.length) out[out.length - 1] += ", " + piece;    // "Karras, T." : the initials of the name before
    else out.push(piece);
  }
  return out;
}

// the names of a paper's author list that are also authors of the open paper
function sharedAuthors(list) {
  if (!state.authorKeys?.size || !Array.isArray(list)) return [];
  return list.filter((n) => state.authorKeys.has(authorKey(n)));
}

// an author list as HTML, the shared authors highlighted
function authorsHtml(list, fallback = "") {
  if (!Array.isArray(list) || !list.length) return esc(fallback || "");
  const shared = new Set(sharedAuthors(list));
  return list.map((n) => shared.has(n) ? `<mark class="same-author-name" title="Also an author of the open paper">${esc(n)}</mark>` : esc(n)).join(", ");
}

const SAME_AUTHOR_ICON = `<svg viewBox="0 0 24 24" width="10" height="10" aria-hidden="true"><path fill="currentColor" d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2.2c-3.6 0-8 1.8-8 5.3V21h16v-1.5c0-3.5-4.4-5.3-8-5.3z"/></svg>`;

async function loadOwnAuthors() {
  const job = state.jobId;
  state.authorKeys = new Set();
  try {
    const d = await (await fetch(`/api/jobs/${job}/authors`)).json();
    if (job !== state.jobId) return;
    state.authorKeys = new Set((d.authors || []).map(authorKey).filter(Boolean));
  } catch { return; }
  for (const r of state.refs.values()) updateCards(r);
  if (state.selected != null && $("#p-authors")) {
    const r = state.refs.get(state.selected);
    $("#p-authors").innerHTML = authorsHtml(refAuthors(r), r.parsed.authors);
  }
}

function fillCard(c, r) {
  const d = r.display;
  const shared = sharedAuthors(refAuthors(r));
  const pending = r.status !== "done" && r.status !== "error";
  const thumb = r.thumb
    ? `<img src="${esc(r.thumb)}" alt="" loading="lazy" draggable="false">`
    : `<div class="ph">${pending ? "Looking for teaser…" : "No preview"}</div>`;
  c.innerHTML = `
    <div class="thumb">${thumb}${pending ? '<span class="spin"></span>' : ""}${shared.length ? `<span class="same-author" title="Same author as this paper: ${esc(shared.join(", "))}">${SAME_AUTHOR_ICON}</span>` : ""}</div>
    <div class="meta">
      <div class="title">${esc(d.title || r.parsed.raw)}</div>
      ${c.classList.contains("cite-card") ? `<div class="cite-authors">${authorsHtml(refAuthors(r), r.parsed.authors)}</div>` : ""}
      <div class="sub">
        ${d.venue ? `<span class="venue" style="background:${venueColor(d.venue)}">${esc(d.venue)}</span>` : `<span class="venue none">—</span>`}
        <span class="year">${esc(d.year || "")}</span>
        <span class="label">[${esc(r.label)}]</span>
      </div>
    </div>`;
}

function updateCards(r) {
  document.querySelectorAll(`.card[data-ref="${r.idx}"]`).forEach((c) => fillCard(c, r));
}

// ------------------------------------------------------------------ zoom buttons (reader)
function setupZoomButtons() {
  $("#zoom-in").onclick = () => readerZoomAt(1.25);
  $("#zoom-out").onclick = () => readerZoomAt(0.8);
  $("#zoom-level").onclick = () => readerZoomTo(1);
}

let hoverRef = null;
function hover(e) {
  const card = e && e.target.closest ? e.target.closest(".card") : null;
  const idx = card ? +card.dataset.ref : null;
  const tt = $("#tooltip");
  if (card) {
    const r = state.refs.get(idx);
    const d = r.display;
    tt.innerHTML = `<div>${esc(d.title)}</div><div class="tt-sub">${esc((d.authors && d.authors.length ? d.authors.slice(0, 4).join(", ") + (d.authors.length > 4 ? " et al." : "") : d.first_author) || "")}${d.venue_full ? " · " + esc(d.venue_full) : ""}</div>${sharedAuthors(refAuthors(r)).length ? `<div class="tt-sub">Same author as this paper: ${esc(sharedAuthors(refAuthors(r)).join(", "))}</div>` : ""}`;
    tt.hidden = false;
    const x = Math.min(e.clientX + 14, innerWidth - 340), y = e.clientY + 16;
    tt.style.left = x + "px"; tt.style.top = (y + 90 > innerHeight ? e.clientY - 70 : y) + "px";
  } else tt.hidden = true;
  if (idx === hoverRef) return;
  hoverRef = idx;
  document.querySelectorAll(".card.hl").forEach((c) => c.classList.remove("hl"));
  if (idx != null) {
    const all = document.querySelectorAll(`.card[data-ref="${idx}"]`);
    if (all.length > 1) all.forEach((c) => c.classList.add("hl"));
  }
}

// ------------------------------------------------------------------ side panel
function openPanel(idx, keepScroll = false) {
  const r = state.refs.get(idx);
  if (!r) return;
  state.selected = idx;
  document.querySelectorAll(".card.selected").forEach((c) => c.classList.remove("selected"));
  document.querySelectorAll(`.card[data-ref="${idx}"]`).forEach((c) => c.classList.add("selected"));
  const d = r.display;
  const secs = new Map(state.sections.map((s) => [s.id, s]));
  const cites = state.citations.filter((c) => c.ref === idx);
  const marker = highlighter(r);
  const ctxHtml = cites.length ? cites.map((c) => {
    const s = secs.get(c.section);
    const where = s ? `${s.num ? s.num + " " : ""}${s.title}` : "Before first section";
    return `<div class="ctx"><div class="where" data-sec="${esc(c.section ?? "")}">${esc(where)}</div><div class="txt">${marker(c.context || "")}</div></div>`;
  }).join("") : `<div class="p-note">Not cited in the body text (bibliography only, or the citation could not be matched).</div>`;
  const authors = d.authors && d.authors.length ? d.authors.join(", ") : (r.parsed.authors || "");
  const status = { pending: "Waiting…", resolving: "Looking up metadata…", downloading: "Downloading PDF for teaser…" }[r.status];
  $("#panel-body").innerHTML = `
    <h2 class="p-title">${esc(d.title)}</h2>
    <div class="p-authors" id="p-authors">${authorsHtml(refAuthors(r), authors)}</div>
    <div class="p-thumb">${r.thumb ? `<img src="${esc(r.thumb)}" alt="">` : `<div class="p-note" style="padding:14px">${status ? esc(status) : "No teaser image found (no open-access PDF located)."}</div>`}</div>
    <div class="p-h">Abstract</div>
    <div class="p-abstract" id="p-abstract">${abstractHtml(idx)}</div>
    <div class="p-meta">
      ${d.venue ? `<span class="venue" style="background:${venueColor(d.venue)};max-width:none">${esc(d.venue)}</span>` : ""}
      ${d.year ? `<span class="year">${esc(d.year)}</span>` : ""}
      ${d.citation_count != null ? `<span class="p-cites">${Number(d.citation_count).toLocaleString("en-US")} citations</span>` : ""}
    </div>
    ${d.venue_full && d.venue_full !== d.venue ? `<div class="p-venue">${esc(d.venue_full)}</div>` : ""}
    <div class="p-links"><button class="p-read" data-read="${idx}" title="Open this paper in the reader, with its own citations">Read this paper</button><button class="p-save" data-save="${idx}" title="Save this paper to your library (without opening it)">+ Add to library</button><button class="p-save p-save-in" data-save-in="${idx}" hidden></button><button class="p-reading" data-reading="${idx}"></button>${Object.entries(d.links || {}).map(([k, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(k)} ↗</a>`).join("")}</div>
    <div id="p-folder"></div>
    <div class="p-h">Notes on this paper</div>
    <div id="p-general"></div>
    <div class="p-h">Cited ${cites.length}× in this paper</div>
    ${ctxHtml}
    <div class="p-h">Reference [${esc(r.label)}]</div>
    <div class="p-raw">${esc(r.parsed.raw)}</div>`;
  $("#panel-body").querySelectorAll(".where").forEach((w) => w.onclick = () => focusSection(w.dataset.sec, idx));
  $("#panel-body").querySelectorAll("[data-read]").forEach((b) => b.onclick = () => openPaper(+b.dataset.read));
  $("#panel-body").querySelectorAll("[data-save]").forEach((b) => { b.onclick = () => saveCited(+b.dataset.save, b); checkCitedSaved(idx, b); });
  showSaveIn(idx);
  $("#panel-body").querySelectorAll("[data-reading]").forEach((b) => { paintReading(b, false); b.onclick = () => toggleCitedReading(+b.dataset.reading, b); checkCitedReading(idx, b); });
  loadAbstract(idx);
  showCitedFolder(idx);
  mountGeneralNotes($("#p-general"), citedGeneralSource(idx));
  const panel = $("#panel");
  panel.classList.remove("cited-by");
  $("#btn-cited-by").classList.remove("on");
  panel.classList.remove("appearance");
  panel.classList.add("open");
  panel.setAttribute("aria-hidden", "false");
  if (!keepScroll) panel.scrollTop = 0;
}

// ---- saving papers to the library: a cited paper from its side panel, or the paper that is open
// (e.g. one opened with "Read this paper")
function markSaved(btn, nopdf = false) {
  btn.closest(".p-links")?.querySelector(".p-save-in")?.remove();
  btn.textContent = nopdf ? "✓ In library, no PDF" : "✓ In library";
  btn.disabled = true;
  btn.classList.add("saved");
  btn.title = nopdf ? "This paper is in your library without its PDF: add the PDF under Settings › Papers without a PDF" : "This paper is in your library";
  if (state.selected != null) { (state.inLib ||= new Set()).add(state.selected); markLibraryCards(); }
}

// where the general notes of a cited paper are kept: in the library, which it is put into when a note is first written
function citedGeneralSource(idx) {
  const job = state.jobId;
  let key = null;
  return {
    url: async (write) => {
      if (!key) {
        const d = await (await fetch(`/api/jobs/${job}/refs/${idx}/library`)).json();
        key = d.key || null;
      }
      if (!key && write) {
        const res = await fetch(`/api/jobs/${job}/refs/${idx}/library`, { method: "POST" });
        const d = await res.json();
        if (!res.ok) throw new Error(d.detail || res.statusText);
        key = d.key;
        if (job === state.jobId) {
          (state.inLib ||= new Set()).add(idx);
          markLibraryCards();
          const btn = document.querySelector(`#panel-body [data-save="${idx}"]`);
          if (btn?.isConnected) markSaved(btn);
          toast("Added to the library, to keep your notes.", 2500);
        }
      }
      return key ? `/api/library/${key}/general` : null;
    },
  };
}

// a cited paper that is in the library: which folder it is in, to change with a dropdown
async function showCitedFolder(idx) {
  const job = state.jobId;
  try {
    const d = await (await fetch(`/api/jobs/${job}/refs/${idx}/library`)).json();
    const box = $("#p-folder");
    if (!d.saved || !box || job !== state.jobId || state.selected !== idx) return;
    box.innerHTML = `<div class="p-h">In your library</div>
      <div class="p-folder-row"><span class="p-note">Folder</span>${folderPicker(d.folders || [], d.folder || "")}</div>
      ${d.path ? `<div class="p-note"><span class="lib-preview-path" id="p-path">${esc(d.path)}</span></div>` : ""}`;
    bindFolderPicker(box.querySelector(".p-folder"), d.key, (path) => { if ($("#p-path")) $("#p-path").textContent = path || ""; });
  } catch { /* not shown */ }
}

async function checkCitedSaved(idx, btn) {
  const job = state.jobId;
  try {
    const d = await (await fetch(`/api/jobs/${job}/refs/${idx}/library`)).json();
    if (d.saved && btn.isConnected) markSaved(btn, d.nopdf);
  } catch { /* stays a button */ }
}

// "+ Add to “Folder”" next to it: the same, into the folder the open paper is in (shown when it is in one)
async function showSaveIn(idx) {
  const job = state.jobId, b = $("#panel-body")?.querySelector(`[data-save-in="${idx}"]`);
  if (!b) return;
  try {
    const d = await (await fetch(`/api/jobs/${job}/library`)).json();
    if (!d.saved || !d.folder || job !== state.jobId || !b.isConnected || state.selected !== idx) return;
    if (b.closest(".p-links").querySelector("[data-save].saved")) return;
    const name = d.folder.split("/").pop();
    b.dataset.folder = d.folder;
    b.dataset.label = `+ Add to “${name}”`;
    b.textContent = b.dataset.label;
    b.title = `Save this paper to your library, into the folder “${d.folder.split("/").join(" / ")}” (where the open paper is)`;
    b.hidden = false;
    b.onclick = () => saveCited(idx, b.closest(".p-links").querySelector("[data-save]"), d.folder);
  } catch { /* stays hidden */ }
}

async function saveCited(idx, btn, folder = "") {
  const r = state.refs.get(idx);
  const more = btn.closest(".p-links")?.querySelector(".p-save-in");
  const shown = folder && more ? more : btn;
  btn.disabled = true;
  if (more) more.disabled = true;
  shown.textContent = "Adding…";
  try {
    const res = await fetch(`/api/jobs/${state.jobId}/refs/${idx}/library${folder ? `?folder=${encodeURIComponent(folder)}` : ""}`, { method: "POST" });
    const d = await res.json();
    if (!res.ok) throw new Error(d.detail || res.statusText);
    markSaved(btn, d.nopdf);
    showCitedFolder(idx);
    const where = folder ? `the folder “${folder.split("/").pop()}”` : "the library";
    if (d.new || d.attached) showAdded(d.key, { title: r.display.title, nopdf: d.nopdf });
    toast(d.nopdf ? (d.new ? `No PDF found online for “${r.display.title}” (it may be behind a paywall). It is saved in ${where} without one: add the PDF later under Settings › Papers without a PDF.` : "Already in the library, still without its PDF.")
      : d.new || d.attached ? "" : "Already in the library.", d.nopdf ? 6000 : 2500);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "+ Add to library";
    if (more) { more.disabled = false; more.textContent = more.dataset.label || ""; }
    toast(e.message, 4000);
  }
}

async function checkPaperSaved() {
  const job = state.jobId, btn = $("#btn-save-paper");
  btn.hidden = true;
  try {
    const d = await (await fetch(`/api/jobs/${job}/library`)).json();
    if (job === state.jobId) btn.hidden = !!d.saved;
  } catch { /* hidden */ }
}

async function savePaper() {
  const btn = $("#btn-save-paper");
  btn.disabled = true;
  try {
    const res = await fetch(`/api/jobs/${state.jobId}/library`, { method: "POST" });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
    btn.hidden = true;
    const d = await res.json().catch(() => ({}));
    if (d.key) showAdded(d.key, { title: state.paper?.title });
    else toast("Added to the library.", 2500);
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    btn.disabled = false;
  }
}

// Abstracts are fetched when a paper is opened (the server caches them for good).
function abstractHtml(idx) {
  const r = state.refs.get(idx);
  const a = (r && r.abstract) || state.abstracts.get(idx);
  if (!a || a.loading) return `<span class="p-note">Loading abstract…</span>`;
  if (!a.text) return `<span class="p-note">No abstract found.</span>`;
  const long = a.text.length > 520;
  return `<div class="abs-text${long ? " clamped" : ""}">${esc(a.text)}</div>` +
    `<div class="abs-foot">${long ? `<button class="abs-more">Show more</button>` : ""}` +
    `${a.source ? `<span class="abs-src">via ${esc(a.source)}</span>` : ""}</div>`;
}

function wireAbstract() {
  const box = $("#p-abstract");
  const more = box && box.querySelector(".abs-more");
  if (more) more.onclick = () => {
    const t = box.querySelector(".abs-text");
    t.classList.toggle("clamped");
    more.textContent = t.classList.contains("clamped") ? "Show more" : "Show less";
  };
}

async function loadAbstract(idx) {
  const r = state.refs.get(idx);
  if (r && r.abstract) { wireAbstract(); return; }        // prefetched by the server
  const have = state.abstracts.get(idx);
  if (have) { if (!have.loading) wireAbstract(); return; }
  state.abstracts.set(idx, { loading: true });
  const jobId = state.jobId;
  let a = { text: null, source: null };
  try {
    const res = await fetch(`/api/jobs/${jobId}/abstract/${idx}`);
    if (res.ok) a = await res.json();
  } catch { /* offline: show "No abstract found." */ }
  if (state.jobId !== jobId) return;
  state.abstracts.set(idx, a);
  if (state.selected === idx && $("#p-abstract")) { $("#p-abstract").innerHTML = abstractHtml(idx); wireAbstract(); }
}

function highlighter(r) {
  const label = r.label;
  const sur = r.display.first_author || r.parsed.first_author;
  const pats = [];
  if (label && /^\d+$/.test(label)) pats.push(`\\[[^\\]]*?\\b${label}\\b[^\\]]*?\\]`);
  if (sur) pats.push(sur.split(/\s+/).pop().replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + `(?:\\s+et\\s+al\\.?)?(?:,?\\s*\\(?\\d{4}[a-z]?\\)?)?`);
  const re = pats.length ? new RegExp(pats.join("|"), "g") : null;
  return (text) => {
    const t = esc(text);
    return re ? t.replace(re, (m) => `<mark>${m}</mark>`) : t;
  };
}

function closePanel() {
  state.selected = null;
  if (LIB.previewKey) { LIB.previewKey = null; LIB.previewClosedAt = performance.now(); markPreviewed(); }
  if (typeof LIB !== "undefined") LIB.previewStack = null;
  document.querySelectorAll(".card.selected").forEach((c) => c.classList.remove("selected"));
  $("#panel").classList.remove("open", "cited-by", "appearance");
  $("#panel").setAttribute("aria-hidden", "true");
  $("#btn-cited-by")?.classList.remove("on");
  CITEDBY.ctx = null;
}

function focusSection(secId, idx) {
  if (state.mode === "notes") setMode("reader");
  readerFocus(idx, secId);
}

// ------------------------------------------------------------------ wiring
function setupControls() {
  $("#btn-back").onclick = goBack;
  $("#btn-save-paper").onclick = savePaper;
  $("#btn-close-start").onclick = closeStart;
  // clicking the dimmed backdrop (not the card) goes back to the paper
  $("#empty").addEventListener("click", (e) => { if (e.target === $("#empty")) closeStart(); });
  $("#btn-pick").onclick = () => $("#file").click();
  $("#file").onchange = (e) => { const files = [...e.target.files]; e.target.value = ""; addToLibrary(files).then((ok) => ok && afterAdding()); };
  $("#url-form").onsubmit = (e) => { e.preventDefault(); submitUrlField($("#url-input").value.trim()); };
  $("#url-input").addEventListener("paste", (e) => {          // pasted text with several links: add them at once
    const text = e.clipboardData?.getData("text") || "";
    if (extractLinks(text).length < 2) return;
    e.preventDefault();
    $("#url-input").value = "";
    submitUrlField(text.trim());
  });
  $("#panel-close").onclick = closePanel;

  // a click anywhere but on the side panel closes it. Not on what opens it (a card or a paper of the
  // library), in the reader and on the map (which decide themselves: a text selection or a pan is not a click), or on the
  // floating panels. Checked before the click is handled, as handling may redraw what was clicked.
  document.addEventListener("click", (e) => {
    if (!$("#panel").classList.contains("open")) return;
    if (e.target.closest("#panel, #reader, .card, .fl-row, .map-stage, #btn-cited-by, #general-panel, #note-palette, #zoom-ui, #toast, #tooltip")) return;
    if (!e.target.isConnected) return;
    closePanel();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("#empty").classList.contains("overlay")) { closeStart(); return; }
    if (e.target.matches?.("input, textarea")) { if (e.key === "Escape") e.target.blur(); return; }
    if (e.key === "Escape") closePanel();
  });

  // drag & drop anywhere
  let depth = 0;
  const dz = $("#dropzone");
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    depth++; dz.hidden = false; e.preventDefault();
    $("#dropzone-text").textContent = "Drop PDFs to add them to the library";
  });
  addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (!depth) dz.hidden = true;
  });
  addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth = 0; dz.hidden = true;
    addToLibrary([...e.dataTransfer.files]).then((ok) => ok && afterAdding());   // added, not opened
  });
}

setupControls();
setupZoomButtons();
setupGeneralPanel();
setupReader();
setupReviewPage();
setupLibrary();
setupCitedBy();
setupReading();
setupAllNotes();
setupNoPdf();
setupStart();
setupIdeas();
loadNotePrefs();
// the address says what is shown: nothing or #start (the start page), #library, #notes (all notes), #ideas, #nopdf (papers without a PDF), #settings, or
// #job=<id> (a paper)
function loadFromHash() {
  const page = location.hash.replace(/^#/, "");
  if (["start", "library", "notes", "ideas", "settings", "nopdf"].includes(page)) { showPage(page); return; }
  showPage(null);
  const m = location.hash.match(/job=(\w+)/);
  if (!m) return;
  if (m[1] === state.jobId) return;
  const prev = state.trail.at(-1);
  if (!loadFromHash.first) state.mode = "reader";        // (the page itself being loaded: the view it was in)
  if (prev && prev.jobId === m[1]) {           // the browser's back button
    state.trail.pop();
    state.mode = prev.mode;
    state.restoreScroll = prev.scroll;
  }
  resetPaper();
  $("#empty").hidden = true;
  $("#paper-info").hidden = false;
  loadJob(m[1]);
}
addEventListener("hashchange", loadFromHash);
loadFromHash.first = true;
loadFromHash();
loadFromHash.first = false;
checkFirstRun();
