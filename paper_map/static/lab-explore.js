// "Explore": the papers around your library that are not in it, in two columns, like past and future. Left: the papers
// your papers cite most (from their reference lists). Right: the papers that cite most of yours (looked up online, one of
// your papers at a time, in the background). Each says how many of your papers it is linked to (a click lists them), and
// can be read, or added to the library (to the folder most of those are in).

const EX_COLS = {
  cited: { title: "Often cited by your papers", text: "The past: what your library builds on.", link: "Cited by" },
  citing: { title: "Often cite your papers", text: "The future: newer work that builds on your library.", link: "Cites" },
};
const EX_STEP = 40;

LAB_RENDER.explore = function (box, m) {
  const st = LAB.st.explore = LAB.st.explore || { raw: null, only: null, shown: { cited: EX_STEP, citing: EX_STEP }, scroll: {}, added: new Map(), open: new Set() };
  if (LAB.hand) {                           // from Overview: only the papers around a folder, topic, year, author or venue
    st.only = LAB.hand;
    LAB.hand = null;
    Object.assign(st, { shown: { cited: EX_STEP, citing: EX_STEP }, scroll: {} });
  }
  box.innerHTML = `<div class="lab lab-explore"><div class="ex-only" hidden></div><div class="ex-cols">
    ${Object.entries(EX_COLS).map(([k, c]) => `<section class="ex-col" data-col="${k}" aria-label="${c.title}">
      <header><h2>${c.title}</h2><p>${c.text}</p><div class="ex-look"></div></header>
      <div class="ex-list"><p class="lab-empty">Finding the papers around your library…</p></div>
    </section>`).join("")}</div></div>`;
  const root = box.querySelector(".lab"), col = (k) => root.querySelector(`[data-col="${k}"]`), look = col("citing").querySelector(".ex-look");
  let D = null;
  const seen = { cited: [], citing: [] };   // what each column lists now

  // ---- the data: /api/discover. The server keeps the lists, so they are there at once; they are asked for again
  // when it is bringing them up to date (papers were added), and every few seconds during a lookup
  const prep = (e, mode) => {
    const linked = (e.links || []).map((k) => m.byKey.get(k)).filter(Boolean), n = new Map();
    for (const p of linked) n.set(p.folder, (n.get(p.folder) || 0) + 1);
    return { ...e, mode, linked, home: [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "", id: mode + ":" + (e.arxiv || e.title) };
  };
  async function load(post = null) {
    try {
      const early = post === null && LAB.early;             // (asked for while the library was being read)
      LAB.early = null;
      const r = early ? await early : post === null ? await fetch("/api/discover" + (st.raw ? `?since=${st.raw.t}` : ""))
        : await fetch("/api/discover/look", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: post }) });
      if (!r.ok) throw new Error(r.status);
      const d = await r.json();
      if (d.same && !st.raw) return load(post);
      const same = d.same && D;
      st.raw = { ...st.raw, ...d };
      if (!root.isConnected) return;
      if (same) { Object.assign(D, d); paintLook(); again(); return; }      // the same lists: only how far the lookup is
    } catch {
      if (!D) root.querySelectorAll(".ex-list").forEach((l) => { l.innerHTML = `<p class="lab-empty">Could not read the papers around your library.</p>`; });
      return;
    }
    use(st.raw);
  }
  // (drawn at once from what was read last time, while it is read again: the library changed meanwhile)
  function use(raw) {
    const first = !D;
    D = { ...raw };
    for (const k of ["cited", "citing"]) {
      D[k] = raw[k].map((e) => prep(e, k)).filter((e) => e.linked.length).sort(most);
    }
    paint();
    if (first) for (const k of ["cited", "citing"]) col(k).querySelector(".ex-list").scrollTop = st.scroll[k] || 0;
    again();
  }
  function again() {
    clearTimeout(LAB.discoverTimer);
    if (D.running || D.updating) LAB.discoverTimer = setTimeout(() => { if (root.isConnected && LIB.view === "explore") load(); }, D.running ? 6000 : 1500);
  }

  // ---- what came with a click on Overview: its name, and the papers of a list that belong to it. Around a folder or a
  // topic, only the links to the papers in there count
  const most = (a, b) => b.linked.length - a.linked.length || (b.date || String(b.year || "")).localeCompare(a.date || String(a.year || ""));
  const around = (is) => (list) => list.map((e) => ({ ...e, linked: e.linked.filter(is) })).filter((e) => e.linked.length).sort(most);
  const only = () => {
    const o = st.only;
    if (!o) return null;
    if (o.folder !== undefined) return [labFolderName(o.folder), around((p) => p.folder === o.folder || (o.folder && p.folder.startsWith(o.folder + "/")))];
    if (o.topic !== undefined) return [m.topics[o.topic]?.name || "this topic", around((p) => p.topic.id === o.topic)];
    if (o.year) return [String(o.year), (list) => list.filter((e) => e.year === o.year)];
    const word = (o.author || o.venue || "").toLowerCase();
    return [o.author || o.venue || "", (list) => list.filter((e) => `${(e.authors || []).join(" ")} ${e.venue || ""}`.toLowerCase().includes(word))];
  };

  function paintLook() {
    const left = D.total - D.looked_up;
    look.innerHTML = D.running
      ? `<div class="ex-bar"><i style="width:${Math.round((D.looked_up / Math.max(1, D.total)) * 100)}%"></i></div>
        <span>Looking them up: ${D.looked_up} of ${D.total} of your papers done${D.error ? ` · <span class="lab-warn">${esc(D.error)}</span>` : ""}</span> <button class="linkbtn" data-look="off">Stop</button>`
      : left > 0 ? `<span>Known for ${D.looked_up} of your ${D.total} papers.</span> <button class="linkbtn" data-look="on" title="In the background, about ${Math.max(1, Math.round(left * 2.5 / 60))} min (Semantic Scholar, or OpenAlex). What is found is kept, and papers you add later are looked up by themselves.">Look up the other ${left}</button>` : "";
  }

  function row(e) {
    const thumb = e.thumb || (e.arxiv ? `/api/citing-teaser?arxiv=${encodeURIComponent(e.arxiv)}` : ""), open = st.open.has(e.id), added = st.added.get(e.id);
    const who = (e.authors || []).slice(0, 3).join(", ") + (e.more_authors || (e.authors || []).length > 3 ? " et al." : "");
    const venue = e.venue && e.venue.length > 40 ? e.venue.slice(0, 38) + "…" : e.venue;
    const arxivYear = /^\d{4}\.\d/.test(e.arxiv || "") ? `arXiv 20${e.arxiv.slice(0, 2)}` : "";     // (nothing else known)
    const web = e.arxiv ? `https://arxiv.org/abs/${encodeURIComponent(e.arxiv)}` : e.doi ? `https://doi.org/${encodeURI(e.doi)}` : `https://scholar.google.com/scholar?q=${encodeURIComponent(e.title)}`;
    return `<article class="ex-paper" data-id="${esc(e.id)}">
      <div class="lab-rt">${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" draggable="false" onerror="this.remove()">` : ""}</div>
      <div class="ex-what">
        <h3>${esc(e.title)}</h3>
        <p>${esc([who, [venue, e.year].filter(Boolean).join(" ") || arxivYear].filter(Boolean).join(" · "))}</p>
        <div class="ex-acts"><button class="ex-links" aria-expanded="${open}" title="Show which ones">${EX_COLS[e.mode].link} <b>${e.linked.length}</b> of ${st.only?.folder !== undefined || st.only?.topic !== undefined ? "these" : "yours"}</button>
          <span class="ex-do">${added ? `<span class="lab-ok">${esc(added)}</span>` : e.arxiv || e.pdf_urls?.length ? `<button data-do="add" title="Add it to the library, into: ${esc(labFolderName(e.home))} (where most of the papers it is linked to are)">Add</button>` : ""}
          ${e.arxiv ? `<button data-do="read" title="Open it here without saving it">Read</button>` : ""}
          <a href="${esc(web)}" target="_blank" rel="noopener">${e.arxiv ? "arXiv" : e.doi ? "DOI" : "Google Scholar"}</a></span></div>
        ${open ? `<ul class="ex-mine">${e.linked.map((p) => `<li><button data-k="${esc(p.key)}" style="--c:${p.color[1]}">${esc(p.title)}</button></li>`).join("")}</ul>` : ""}
      </div></article>`;
  }

  function paint() {
    const o = only(), bar = root.querySelector(".ex-only");
    bar.hidden = !o;
    bar.innerHTML = o ? `Only around <b>${esc(o[0])}</b> <button class="linkbtn">Show all</button>` : "";
    paintLook();
    for (const k of ["cited", "citing"]) {
      const res = seen[k] = o ? o[1](D[k]) : D[k], n = st.shown[k];
      col(k).querySelector(".ex-list").innerHTML = res.length
        ? res.slice(0, n).map(row).join("") + (res.length > n ? `<button class="btn ex-more">Show more</button>` : "")
        : `<p class="lab-empty">${k === "citing" && D.looked_up < D.total && !o ? "None known yet: look them up above." : "No papers found."}</p>`;
    }
  }

  // ---- what a click does
  root.querySelector(".ex-only").addEventListener("click", (e) => { if (e.target.closest("button")) { st.only = null; paint(); } });
  look.addEventListener("click", (e) => { const b = e.target.closest("[data-look]"); if (b) { b.disabled = true; load(b.dataset.look === "on"); } });
  root.querySelectorAll(".ex-list").forEach((list) => {
    const k = list.parentElement.dataset.col;
    list.addEventListener("scroll", () => { st.scroll[k] = list.scrollTop; }, { passive: true });
    list.addEventListener("click", (ev) => {
      const b = ev.target.closest("button"), e = b && seen[k].find((x) => x.id === b.closest(".ex-paper")?.dataset.id);
      if (b?.classList.contains("ex-more")) { st.shown[k] += EX_STEP; paint(); }
      else if (b?.dataset.k) labPreview(m.byKey.get(b.dataset.k));
      else if (b?.classList.contains("ex-links")) { st.open[st.open.has(e.id) ? "delete" : "add"](e.id); b.closest(".ex-paper").outerHTML = row(e); }
      else if (b?.dataset.do === "read") read(e, b);
      else if (b?.dataset.do === "add") add(e, b);
    });
  });
  async function post(url, body) {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    return d;
  }
  async function read(e, b) {
    b.disabled = true;
    toast("Opening it…");
    try {
      const d = await post("/api/cited-by/open", { arxiv: e.arxiv, title: e.title, authors: e.authors || [], venue: e.venue || null, year: e.year || null, cites: e.mode === "citing" ? e.linked[0]?.title || "" : "" });
      toast(""); closePanel(); LIB.previewKey = null; goToJob(d.id, e.title);
    } catch (err) { toast(`Could not open it: ${err.message}`, 5000); b.disabled = false; }
  }
  async function add(e, b) {
    b.disabled = true; b.textContent = "Adding…";
    try {
      const d = await post("/api/jobs/url", { url: e.arxiv || e.pdf_urls[0], folder: e.home });
      st.added.set(e.id, d.new === false ? "Already in your library" : `✓ Added to ${labFolderName(e.home)}`);
      if (d.new === false) toast("Already in your library.", 3000);
      else showAdded(d.key, { title: e.title });
    } catch (err) { toast(`Could not add it: ${err.message}`, 6000); }
    const at = [...root.querySelectorAll(".ex-paper")].find((x) => x.dataset.id === e.id);
    if (at) at.outerHTML = row(e);
  }
  if (st.raw) use(st.raw);
  load();
};
