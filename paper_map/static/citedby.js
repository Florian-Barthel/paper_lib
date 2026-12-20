// "Cited by": the papers that cite the open paper, in the side panel. First the papers in the library
// whose reference lists contain it (with how often they cite it), then all citing papers known to
// Semantic Scholar (or OpenAlex), most cited or newest first.

const CITEDBY = { job: null, online: null, sort: "cited", filter: "", shown: 50 };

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
  CITEDBY.job = job;
  CITEDBY.online = null;
  CITEDBY.shown = 50;
  CITEDBY.filter = "";
  $("#btn-cited-by").classList.add("on");
  $("#panel-body").innerHTML = `
    <h2 class="p-title">Cited by</h2>
    <div class="p-authors">Papers that cite “${esc(state.paper?.title || "this paper")}”</div>
    <div class="p-h">In your library <span class="cb-count" id="cb-lib-count"></span></div>
    <div id="cb-lib"><div class="p-note">Looking through your library…</div></div>
    <div class="p-h">All citing papers <span class="cb-count" id="cb-all-count"></span></div>
    <div id="cb-all"><div class="p-note">Asking Semantic Scholar…</div></div>`;
  const panel = $("#panel");
  panel.classList.add("open", "cited-by");
  panel.setAttribute("aria-hidden", "false");
  panel.scrollTop = 0;
  loadCitedLibrary(job);
  loadCitedOnline(job);
}

async function loadCitedLibrary(job) {
  let d;
  try { d = await (await fetch(`/api/jobs/${job}/cited-by/library`)).json(); } catch { d = { papers: [] }; }
  if (CITEDBY.job !== job || !$("#cb-lib")) return;
  const list = (d.papers || []).sort((a, b) => (b.n || 0) - (a.n || 0) || (b.year || 0) - (a.year || 0));
  $("#cb-lib-count").textContent = `(${list.length})`;
  $("#cb-lib").innerHTML = list.length ? list.map((p) => `
    <div class="cb-row cb-lib" data-key="${esc(p.key)}" title="Open this paper">
      ${p.teaser ? `<img class="cb-thumb" src="/api/library/${esc(p.key)}/teaser?v=${esc(String(p.added || ""))}" alt="" loading="lazy">` : `<div class="cb-thumb"></div>`}
      <div class="cb-main">
        <div class="cb-title">${venueTag(p)} <span>${esc(shortTitle(p.title))}</span></div>
        <div class="cb-sub">${p.n ? `cites it ${p.n}×` : "in its references"}${p.authors?.length ? ` · ${esc(p.authors[0])}${p.authors.length > 1 ? " et al." : ""}` : ""}</div>
      </div>
    </div>`).join("") : `<div class="p-note">No paper in your library cites this one.</div>`;
  $("#cb-lib").querySelectorAll(".cb-lib").forEach((r) => r.onclick = () => openLibraryPaper(r.dataset.key));
}

async function loadCitedOnline(job, fresh = false) {
  let d;
  try { d = await (await fetch(`/api/jobs/${job}/cited-by/online${fresh ? "?fresh=1" : ""}`)).json(); } catch { d = { error: "Could not reach the app's server." }; }
  if (CITEDBY.job !== job || !$("#cb-all")) return;
  if (d.error) {
    $("#cb-all-count").textContent = "";
    $("#cb-all").innerHTML = `<div class="p-note">${esc(d.error)}</div><button class="btn cb-retry">Try again</button>`;
    $("#cb-all .cb-retry").onclick = () => { $("#cb-all").innerHTML = `<div class="p-note">Asking Semantic Scholar…</div>`; loadCitedOnline(job, true); };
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
  const rows = list.slice(0, CITEDBY.shown).map((p, i) => {
    const link = p.arxiv ? `https://arxiv.org/abs/${p.arxiv}` : p.url;
    const action = p.library
      ? `<button class="cb-act saved" data-open="${esc(p.library)}" title="Open it from your library">✓ In library</button>`
      : p.arxiv ? `<button class="cb-act" data-add="${esc(p.arxiv)}" title="Download it from arXiv into your library (not opened)">+ Add</button>` : "";
    return `<div class="cb-row">
      <div class="cb-main">
        <div class="cb-title">${citedVenue(p)} ${link ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(p.title)}</a>` : `<span>${esc(p.title)}</span>`}</div>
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
  box.querySelector(".cb-refresh").onclick = (e) => { e.preventDefault(); box.innerHTML = `<div class="p-note">Asking Semantic Scholar…</div>`; loadCitedOnline(CITEDBY.job, true); };
  box.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => openLibraryPaper(b.dataset.open));
  box.querySelectorAll("[data-add]").forEach((b) => b.onclick = () => addCitingPaper(b));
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
    btn.onclick = () => saved && openLibraryPaper(saved.key);
    toast("Added to the library.", 2500);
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
