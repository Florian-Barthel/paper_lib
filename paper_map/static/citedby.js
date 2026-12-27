// "Cited by": the papers that cite a paper, in the side panel: the open paper's (its Cited by button), and a
// library paper's, below its preview. First the papers in the library whose reference lists contain it (with how
// often they cite it); then all citing papers known to Semantic Scholar (or OpenAlex), most cited or newest
// first: an earlier lookup is shown at once, else they are looked up when asked for (a button). A title opens the
// paper here in the app: from the library if it is there, else from arXiv (not saved: like a cited paper, it joins
// the library once you write a note on it); one that is neither is plain text. Each row shows the paper's teaser
// when there is one.

// ctx: where the list is shown: { token, base (its API), from ("reader" or "library"), job, title }
const CITEDBY = { ctx: null, seq: 0, online: null, sort: "cited", filter: "", shown: 50, list: [], opening: false, io: null, queue: [], loading: 0 };

function citedVenue(p) {
  const v = p.venue_short || p.venue, y = p.year ? `'${String(p.year).slice(-2)}` : "";
  // a tag only for a real abbreviation (CVPR, TPAMI, ...); a long or unknown journal name shows the year
  const tag = p.venue_short && p.venue_short.length <= 12 && !/[…\s]/.test(p.venue_short.replace(/ W$/, ""));
  if (tag) return `<span class="venue" style="background:${venueColor(p.venue_short)}">${esc(p.venue_short + y)}</span>`;
  return `<span class="venue none" title="${esc(p.venue || "")}">${esc(p.year || "—")}</span>`;
}

function citedCount(n) {
  if (n == null) return "";
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n);
}

async function openCitedBy() {
  const job = state.jobId;
  if (!job) return;
  closePanel();                 // (this also forgets an earlier list)
  $("#btn-cited-by").classList.add("on");
  $("#panel-body").innerHTML = `
    <h2 class="p-title">Cited by</h2>
    <div class="p-authors">Papers that cite “${esc(state.paper?.title || "this paper")}”</div>
    <div id="cb-box"></div>`;
  const panel = $("#panel");
  panel.classList.add("open", "cited-by");
  panel.setAttribute("aria-hidden", "false");
  panel.scrollTop = 0;
  mountCitedBy($("#cb-box"), { base: `/api/jobs/${job}`, from: "reader", job, title: state.paper?.title || "" });
}

// the lists, into box (in the side panel)
function mountCitedBy(box, ctx) {
  ctx.token = ++CITEDBY.seq;
  CITEDBY.ctx = ctx;
  CITEDBY.online = null;
  CITEDBY.shown = 50;
  CITEDBY.filter = "";
  const lib = ctx.from === "library";
  box.innerHTML = `
    <div class="p-h">${lib ? "Cited by papers in your library" : "In your library"} <span class="cb-count" id="cb-lib-count"></span></div>
    <div id="cb-lib"><div class="p-note">Looking through your library…</div></div>
    <div class="p-h">${lib ? "Cited by: all papers" : "All citing papers"} <span class="cb-count" id="cb-all-count"></span></div>
    <div id="cb-all"><div class="p-note">…</div></div>`;
  loadCitedLibrary(ctx.token);
  loadCitedOnline(ctx.token, { cached: true });
}

const citedHere = (token) => CITEDBY.ctx?.token === token && $("#cb-lib");

async function loadCitedLibrary(token) {
  let d;
  try { d = await (await fetch(`${CITEDBY.ctx.base}/cited-by/library`)).json(); } catch { d = { papers: [] }; }
  if (!citedHere(token)) return;
  const list = (d.papers || []).sort((a, b) => (b.n || 0) - (a.n || 0) || (b.year || 0) - (a.year || 0));
  $("#cb-lib-count").textContent = `(${list.length})`;
  $("#cb-lib").innerHTML = list.length ? list.map((p) => `
    <div class="cb-row cb-lib" data-key="${esc(p.key)}" title="Open this paper">
      ${p.teaser ? `<img class="cb-thumb" src="${teaserUrl(p)}" alt="" loading="lazy">` : `<div class="cb-thumb"></div>`}
      <div class="cb-main">
        <div class="cb-title">${venueTag(p)} <span>${esc(shortTitle(p.title))}</span></div>
        <div class="cb-sub">${p.n ? `cites it ${p.n}×` : "in its references"}${p.authors?.length ? ` · ${esc(p.authors[0])}${p.authors.length > 1 ? " et al." : ""}` : ""}</div>
      </div>
    </div>`).join("") : `<div class="p-note">No paper in your library cites this one.</div>`;
  $("#cb-lib").querySelectorAll(".cb-lib").forEach((r) => {
    const p = list.find((x) => x.key === r.dataset.key);
    r.onclick = () => openCitingPaper({ library: p.key, title: p.title }, r);
  });
}

// cached: only an earlier lookup (none: the button that looks them up); fresh: looked up again
async function loadCitedOnline(token, { cached = false, fresh = false } = {}) {
  if (!cached) $("#cb-all").innerHTML = `<div class="p-note">Asking Semantic Scholar… (a paper cited thousands of times takes a while)</div>`;
  let d;
  const q = cached ? "?cached=1" : fresh ? "?fresh=1" : "";
  try { d = await (await fetch(`${CITEDBY.ctx.base}/cited-by/online${q}`)).json(); } catch { d = { error: "Could not reach the app's server." }; }
  if (!citedHere(token)) return;
  if (d.not_cached) {
    $("#cb-all-count").textContent = "";
    $("#cb-all").innerHTML = `<button class="btn cb-load" title="Ask Semantic Scholar (or OpenAlex) for every paper that cites this one">Load all citing papers</button>
      <div class="p-note cb-source">From Semantic Scholar, online; kept for a few days.</div>`;
    $("#cb-all .cb-load").onclick = () => loadCitedOnline(token);
    return;
  }
  if (d.error) {
    $("#cb-all-count").textContent = "";
    $("#cb-all").innerHTML = `<div class="p-note">${esc(d.error)}</div><button class="btn cb-retry">Try again</button>`;
    $("#cb-all .cb-retry").onclick = () => loadCitedOnline(token, { fresh: true });
    return;
  }
  CITEDBY.online = d;
  renderCitedOnline();
}

function renderCitedOnline() {
  const d = CITEDBY.online, box = $("#cb-all");
  if (!d || !box) return;
  const all = d.papers || [];
  $("#cb-all-count").textContent = `(${all.length.toLocaleString("en-US")}${d.partial ? "+" : ""})`;
  if (!all.length) {
    box.innerHTML = `<div class="p-note">${d.unknown ? `${esc(d.source)} doesn't know this paper.` : `${esc(d.source)} lists no citing papers yet.`}</div>`;
    return;
  }
  // every word of the filter must appear (in the title, authors or venue)
  const words = CITEDBY.filter.toLowerCase().split(/\s+/).filter(Boolean);
  let list = words.length ? all.filter((p) => {
    const t = `${p.title} ${(p.authors || []).join(" ")} ${p.venue || ""} ${p.venue_short || ""}`.toLowerCase();
    return words.every((w) => t.includes(w));
  }) : all.slice();
  list.sort(CITEDBY.sort === "new"
    ? (a, b) => (b.date || String(b.year || "")).localeCompare(a.date || String(a.year || ""))
    : (a, b) => (b.citations || 0) - (a.citations || 0));
  const age = d.fetched ? Math.round((Date.now() / 1000 - d.fetched) / 3600) : 0;
  CITEDBY.list = list;
  const rows = list.slice(0, CITEDBY.shown).map((p, i) => {
    const opens = p.library || p.arxiv;
    const action = p.library
      ? `<button class="cb-act saved" data-open="${i}" title="Open it from your library">✓ In library</button>`
      : p.arxiv ? `<button class="cb-act" data-add="${esc(p.arxiv)}" title="Download it from arXiv into your library (not opened)">+ Add</button>` : "";
    // the teaser: known already, or asked for (arXiv papers) once the row is in view; none: an empty box
    const thumb = p.thumb ? `<img class="cb-thumb" src="${esc(p.thumb)}" alt="" loading="lazy">`
      : p.arxiv ? `<img class="cb-thumb wait" data-src="/api/citing-teaser?arxiv=${encodeURIComponent(p.arxiv)}" alt="">`
      : `<div class="cb-thumb"></div>`;
    return `<div class="cb-row${opens ? " opens" : ""}" ${opens ? `data-i="${i}" title="Open it here${p.library ? " (from your library)" : " (from arXiv)"}"` : `title="Not on arXiv: it can't be opened here"`}>
      ${thumb}
      <div class="cb-main">
        <div class="cb-title">${citedVenue(p)} <span class="cb-name">${esc(p.title)}</span></div>
        <div class="cb-sub">${esc((p.authors || []).join(", "))}${p.more_authors ? " et al." : ""}${p.citations != null ? ` · <b>${citedCount(p.citations)}</b> citations` : ""}</div>
      </div>${action}
    </div>`;
  }).join("");
  const scroll = $("#panel").scrollTop;
  box.innerHTML = `
    <div class="cb-tools">
      <div class="seg" id="cb-sort"><button data-v="cited" class="${CITEDBY.sort === "cited" ? "on" : ""}">Most cited</button><button data-v="new" class="${CITEDBY.sort === "new" ? "on" : ""}">Newest</button></div>
      <input id="cb-filter" type="search" placeholder="Filter by title, author, venue" value="${esc(CITEDBY.filter)}">
    </div>
    ${rows || `<div class="p-note">No citing paper matches “${esc(CITEDBY.filter)}”.</div>`}
    ${list.length > CITEDBY.shown ? `<button class="btn cb-more">Show more (${(list.length - CITEDBY.shown).toLocaleString("en-US")} left)</button>` : ""}
    <div class="p-note cb-source">From ${esc(d.source)}${d.cached ? `, looked up ${age < 1 ? "within the last hour" : age < 48 ? `${age} h ago` : `${Math.round(age / 24)} days ago`}` : ""}${d.stale ? " (it isn't answering now)" : ""} · <a href="#" class="cb-refresh">Look up again</a></div>`;
  $("#panel").scrollTop = scroll;
  box.querySelectorAll("#cb-sort button").forEach((b) => b.onclick = () => { CITEDBY.sort = b.dataset.v; CITEDBY.shown = 50; renderCitedOnline(); });
  const f = $("#cb-filter");
  f.oninput = () => { CITEDBY.filter = f.value; CITEDBY.shown = 50; clearTimeout(CITEDBY.ft); CITEDBY.ft = setTimeout(() => { renderCitedOnline(); const g = $("#cb-filter"); g.focus(); g.setSelectionRange(g.value.length, g.value.length); }, 200); };
  box.querySelector(".cb-more")?.addEventListener("click", () => { CITEDBY.shown += 100; renderCitedOnline(); });
  box.querySelector(".cb-refresh").onclick = (e) => { e.preventDefault(); loadCitedOnline(CITEDBY.ctx.token, { fresh: true }); };
  box.querySelectorAll(".cb-row.opens").forEach((r) => r.onclick = (e) => {
    if (e.target.closest("[data-add]")) return;
    openCitingPaper(CITEDBY.list[+r.dataset.i], r);
  });
  box.querySelectorAll("[data-add]").forEach((b) => b.onclick = () => addCitingPaper(b));
  citedTeasers(box);
}

// the teasers of the rows in view are asked for, a few at a time (each may be looked up on arXiv first)
function citedTeasers(box) {
  CITEDBY.io?.disconnect();
  CITEDBY.queue = [];
  CITEDBY.io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      CITEDBY.io.unobserve(en.target);
      CITEDBY.queue.push(en.target);
    }
    citedTeaserNext();
  }, { root: $("#panel"), rootMargin: "200px 0px" });
  box.querySelectorAll("img.cb-thumb[data-src]").forEach((img) => CITEDBY.io.observe(img));
}

function citedTeaserNext() {
  while (CITEDBY.loading < 3 && CITEDBY.queue.length) {
    const img = CITEDBY.queue.shift();
    if (!img.isConnected) continue;
    CITEDBY.loading++;
    const done = () => { CITEDBY.loading--; citedTeaserNext(); };
    img.onload = () => { img.classList.remove("wait"); done(); };
    img.onerror = () => { img.replaceWith(Object.assign(document.createElement("div"), { className: "cb-thumb" })); done(); };
    img.src = img.dataset.src;
    img.removeAttribute("data-src");
  }
}

// open a citing paper here in the app: from the reader, Back returns to the paper it cites; from the library,
// as a library paper opens (a fresh start)
async function openCitingPaper(p, row) {
  if (!p || CITEDBY.opening || !CITEDBY.ctx) return;
  const ctx = CITEDBY.ctx;
  if (ctx.from === "library" && p.library) { openLibraryPaper(p.library); return; }
  CITEDBY.opening = true;
  row?.classList.add("opening");
  toast(`Opening “${p.title}”…`);
  try {
    const r = p.library
      ? await fetch(`/api/library/${encodeURIComponent(p.library)}/open`, { method: "POST" })
      : await fetch("/api/cited-by/open", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ arxiv: p.arxiv, title: p.title || "", authors: p.authors || [], venue: p.venue || null, year: p.year || null, cites: ctx.title || "" }),
      });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    if (CITEDBY.ctx !== ctx) return;                 // the panel shows something else meanwhile
    if (ctx.from === "reader" && ctx.job !== state.jobId) return;
    toast("");
    closePanel();
    if (ctx.from === "library") {
      LIB.previewKey = null;
      if (d.id !== state.jobId) { state.trail = []; goToJob(d.id, p.title || ""); }
      else { if (!readerOn()) setMode("reader"); goPage(null); }
      return;
    }
    if (d.id === state.jobId) return;
    rememberHere();
    goToJob(d.id, p.title || "");
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    CITEDBY.opening = false;
    row?.classList.remove("opening");
  }
}

async function addCitingPaper(btn) {
  const arxiv = btn.dataset.add;
  btn.disabled = true;
  btn.textContent = "Adding…";
  try {
    const r = await fetch("/api/jobs/url", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: arxiv }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    const p = (CITEDBY.online?.papers || []).find((x) => x.arxiv === arxiv);
    const lib = await (await fetch("/api/library")).json();
    const saved = lib.papers.find((x) => (x.arxiv || "").replace(/v\d+$/, "") === arxiv) || lib.papers.sort((a, b) => (b.added || 0) - (a.added || 0))[0];
    if (p && saved) p.library = saved.key;
    btn.textContent = "✓ In library";
    btn.classList.add("saved");
    btn.disabled = false;
    btn.removeAttribute("data-add");
    btn.onclick = () => saved && openCitingPaper({ library: saved.key, title: saved.title }, btn.closest(".cb-row"));
    if (d.new === false) toast("Already in the library.", 2500);
    else showAdded(d.key, { title: p?.title });
    if (LIB.page === "library") renderLibrary();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "+ Add";
    toast(e.message, 4000);
  }
}

function setupCitedBy() {
  $("#btn-cited-by").onclick = () => {
    if ($("#panel").classList.contains("cited-by") && $("#panel").classList.contains("open")) closePanel();
    else openCitedBy();
  };
}
