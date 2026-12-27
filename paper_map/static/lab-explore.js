// Test view "Explore": new papers around your library. Two lists: the papers that cite your papers (newer work
// building on them; looked up online, one of your papers at a time, in the background) and the papers your
// papers cite that you do not have (from their reference lists). The ones linked to most of your papers come
// first; filters by your folder or topic they are linked to, their year and conference, and how many of your
// papers they are linked to, each with how many papers it would leave. Each paper shows which of yours it is
// linked to; it can be read, or added to the library (to the folder most of those are in).

LAB_RENDER.explore = function (box, m) {
  const st = LAB.st.explore = LAB.st.explore || { mode: "citing", q: "", folder: null, topics: new Set(), years: null, venues: new Set(), min: 1, arxiv: false, sort: "linked", shown: 40, more: {}, added: new Map(), open: new Set() };
  box.innerHTML = `<div class="lab lab-explore">
    <aside class="lab-facets">
      <div class="seg lab-seg lab-modes"><button data-v="citing">Citing your papers</button><button data-v="cited">Cited by your papers</button></div>
      <p class="lab-modehint"></p>
      <input class="lab-q lab-q-big" type="search" placeholder="Search titles, authors, abstracts…" value="${esc(st.q)}" spellcheck="false" autocomplete="off">
      <div class="lab-fx"></div>
    </aside>
    <section class="lab-results">
      <div class="lab-look"></div>
      <div class="lab-rhead"><b class="lab-count"></b><span class="lab-chips"></span>
        <label class="lab-sort">Sort <select>
          <option value="linked">Linked to most of your papers</option><option value="new">Newest first</option><option value="old">Oldest first</option>
          <option value="cites">Most cited overall</option><option value="title">Title</option>
        </select></label></div>
      <div class="lab-list"><p class="lab-empty">Finding the papers around your library…</p></div>
    </section>
  </div>`;
  const root = box.querySelector(".lab-explore"), fx = root.querySelector(".lab-fx"), list = root.querySelector(".lab-list"), look = root.querySelector(".lab-look");
  root.querySelector(".lab-sort select").value = st.sort;
  const h = LAB.hand;                       // from Overview: the new papers around a folder, topic, year, author, venue
  if (h) {
    LAB.hand = null;
    Object.assign(st, { q: "", folder: null, topics: new Set(), years: null, venues: new Set(), min: 1, shown: 40 });
    if (h.folder !== undefined) st.folder = h.folder;
    if (h.topic !== undefined) st.topics.add(h.topic);
    if (h.year) st.years = [h.year, h.year];
    if (h.author || h.venue) st.q = h.author || h.venue;
    root.querySelector(".lab-q").value = st.q;
  }
  let D = null, items = [];

  // ---- the data: /api/discover. The server keeps the lists, so they are there at once; they are asked for again
  // when it is bringing them up to date (papers were added), and every few seconds during a lookup
  const prep = (e, mode) => {
    e.mode = mode;
    e.linked = (e.links || []).map((k) => m.byKey.get(k)).filter(Boolean);
    const fc = new Map();
    for (const p of e.linked) fc.set(p.folder, (fc.get(p.folder) || 0) + 1);
    e.home = [...fc.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
    e.id = mode + ":" + (e.arxiv || e.title);
    return e;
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
      if (same) {                                           // the same lists: only how far the lookup is
        Object.assign(D, d);
        if (root.isConnected) { paintLook(); again(); }
        return;
      }
    } catch { if (!D) list.innerHTML = `<p class="lab-empty">Could not read the papers around your library.</p>`; return; }
    if (!root.isConnected) return;
    use(st.raw);
  }
  // (drawn at once from what was read last time, while it is read again: the library changed meanwhile)
  function use(raw) {
    D = { ...raw };
    D.cited = raw.cited.map((e) => prep({ ...e }, "cited")).filter((e) => e.linked.length);
    D.citing = raw.citing.map((e) => prep({ ...e }, "citing")).filter((e) => e.linked.length);
    const first = !list.querySelector(".lab-new");
    paint();
    if (first && st.scroll) list.scrollTop = st.scroll;
    again();
  }
  function again() {
    clearTimeout(LAB.discoverTimer);
    if (D.running || D.updating) LAB.discoverTimer = setTimeout(() => { if (root.isConnected && LIB.view === "explore") load(); }, D.running ? 6000 : 1500);
  }

  const venueOf = (e) => e.venue || "Unknown";
  const shortVenue = (v) => (v && v.length > 40 ? v.slice(0, 38) + "…" : v);
  const ys = () => items.map((e) => e.year).filter(Boolean).sort((a, b) => a - b);
  const tests = {
    folder: (e) => st.folder === null || e.linked.some((p) => p.folder === st.folder || p.folder.startsWith(st.folder + "/") || (st.folder === "" && !p.folder)),
    topics: (e) => !st.topics.size || e.linked.some((p) => st.topics.has(p.topic.id)),
    years: (e) => !st.years || (e.year && e.year >= st.years[0] && e.year <= st.years[1]),
    venues: (e) => !st.venues.size || st.venues.has(venueOf(e)),
    min: (e) => e.linked.length >= st.min,
    arxiv: (e) => !st.arxiv || e.arxiv,
  };
  let found = null;
  const search = () => {
    const words = st.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    const res = new Map();
    for (const e of items) {
      const fields = [[e.title, 5], [(e.authors || []).join(" "), 3], [`${e.venue || ""} ${e.year || ""}`, 2], [e.abstract, 1]];
      let total = 0, ok = true;
      for (const w of words) {
        const re = new RegExp("(^|[^a-z0-9])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
        let best = 0;
        for (const [t, wt] of fields) if (t && wt > best && re.test(t)) best = wt;
        if (!best) { ok = false; break; }
        total += best;
      }
      if (ok) res.set(e.id, total);
    }
    return res;
  };
  const pass = (e, except) => (!found || found.has(e.id)) && Object.entries(tests).every(([k, f]) => k === except || f(e));
  const count = (except, keyOf) => {
    const c = new Map();
    for (const e of items) if (pass(e, except)) for (const k of new Set([].concat(keyOf(e)))) c.set(k, (c.get(k) || 0) + 1);
    return c;
  };
  const facet = (title, key, list, opts = {}) => {
    const all = list.filter((it) => it.n || it.on), lim = st.more[key] ? 999 : opts.limit || 8;
    if (!all.length) return "";
    return `<div class="lab-facet"><div class="lab-fh">${title}${opts.clear ? `<button class="linkbtn" data-clear="${key}">clear</button>` : ""}</div>
      ${all.slice(0, lim).map((it) => `<button class="lab-fi${it.on ? " on" : ""}" data-f="${key}" data-v="${esc(String(it.v))}" style="${it.pad ? `padding-left:${8 + it.pad * 14}px` : ""}">
        ${it.color ? `<span class="lab-sw" style="background:${it.color}"></span>` : ""}<span class="lab-fl">${esc(it.label)}</span><span class="lab-n">${it.n}</span></button>`).join("")}
      ${all.length > lim || st.more[key] ? `<button class="linkbtn lab-more" data-more="${key}">${st.more[key] ? "Fewer" : `All ${all.length}`}</button>` : ""}</div>`;
  };

  function paintLook() {
    if (!D) return;
    const pct = Math.round((D.looked_up / Math.max(1, D.total)) * 100);
    const upd = D.updating && !D.running ? `<div class="lab-looktext lab-sub">Bringing the list up to date with your library…</div>` : "";
    if (st.mode !== "citing") { look.innerHTML = upd; return; }
    if (D.running) {
      look.innerHTML = `<div class="lab-lookbar"><div class="lab-lookfill" style="width:${pct}%"></div></div>
        <div class="lab-looktext">Looking up the papers citing yours: ${D.looked_up} of ${D.total} of your papers done${D.error ? ` · <span class="lab-warn">${esc(D.error)}</span>` : ""}
        <button class="btn lab-lookbtn" data-look="off">Stop</button></div>`;
    } else if (D.looked_up < D.total) {
      const left = D.total - D.looked_up, min = Math.max(1, Math.round((left * 2.5) / 60));
      look.innerHTML = `<div class="lab-looktext">The papers citing yours are known for <b>${D.looked_up} of ${D.total}</b> of your papers.
        <button class="btn primary lab-lookbtn" data-look="on">Look up the other ${left}</button>
        <span class="lab-sub">about ${min} min, in the background (Semantic Scholar, or OpenAlex); you can keep working. Only once: what is found is kept, and papers you add later are looked up by themselves.</span></div>` + upd;
    } else look.innerHTML = `<div class="lab-looktext lab-sub">Citing papers known for all ${D.total} of your papers (looked up again after three days, when you open a paper’s Cited by).${D.auto ? " Papers you add are looked up by themselves." : ""}</div>` + upd;
  }

  function paint() {
    if (!D) return;
    items = st.mode === "citing" ? D.citing : D.cited;
    root.querySelectorAll(".lab-modes button").forEach((b) => b.classList.toggle("on", b.dataset.v === st.mode));
    root.querySelector(".lab-modes [data-v=citing]").innerHTML = `Citing your papers <span class="lab-n">${D.citing.length}</span>`;
    root.querySelector(".lab-modes [data-v=cited]").innerHTML = `Cited by your papers <span class="lab-n">${D.cited.length}</span>`;
    root.querySelector(".lab-modehint").textContent = st.mode === "citing"
      ? "Newer work that builds on your papers and is not in your library."
      : "What your papers build on that is not in your library (from their reference lists).";
    paintLook();
    found = search();
    // filters
    const fc = new Map();
    for (const e of items) if (pass(e, "folder")) {
      const seen = new Set();
      for (const p of e.linked) { const parts = (p.folder || "").split("/"); for (let i = 1; i <= parts.length; i++) seen.add(parts.slice(0, i).join("/")); }
      for (const f of seen) fc.set(f, (fc.get(f) || 0) + 1);
    }
    const folders = [...LIB.data.folders].sort((a, b) => a.id.localeCompare(b.id)).map((f) => ({ v: f.id, label: f.name, n: fc.get(f.id) || 0, on: st.folder === f.id, pad: f.id.split("/").length - 1, color: f.id.includes("/") ? null : m.topColor(f.id)[1] }));
    if (fc.get("")) folders.push({ v: "", label: "Unsorted", n: fc.get(""), on: st.folder === "", color: "#c3c8d2" });
    const tc = count("topics", (e) => e.linked.map((p) => p.topic.id));
    const topics = m.topics.map((t) => ({ v: t.id, label: t.name, n: tc.get(t.id) || 0, on: st.topics.has(t.id), color: t.color })).sort((a, b) => b.on - a.on || b.n - a.n);
    const vc = count("venues", venueOf);
    const vlist = [...new Set([...vc.keys(), ...st.venues])].map((v) => ({ v, label: shortVenue(v), n: vc.get(v) || 0, on: st.venues.has(v) })).sort((a, b) => b.on - a.on || b.n - a.n);
    const mc = (k) => items.filter((e) => pass(e, "min") && e.linked.length >= k).length;
    const minHtml = `<div class="lab-facet"><div class="lab-fh">Linked to at least</div><div class="seg lab-seg lab-min">${[1, 2, 3, 5, 10].map((k) => `<button data-min="${k}" class="${st.min === k ? "on" : ""}" title="${mc(k)} papers">${k}</button>`).join("")}</div>
      <div class="lab-hx"><span>of your papers</span><span>${mc(st.min)} papers</span></div></div>`;
    const yall = ys(), lo = yall.length ? Math.max(yall[0], yall[Math.floor(yall.length * 0.03)]) : 0, hi = yall[yall.length - 1] || 0;
    const yc = count("years", (e) => (e.year ? Math.max(e.year, lo) : []));
    const bars = []; for (let y = lo; yall.length && y <= hi; y++) bars.push(y);
    const ymax = Math.max(1, ...bars.map((y) => yc.get(y) || 0));
    const yearsHtml = bars.length ? `<div class="lab-facet"><div class="lab-fh">Year${st.years ? `<button class="linkbtn" data-clear="years">clear</button>` : ""}</div>
      <div class="lab-hist">${bars.map((y) => `<button class="lab-hb${st.years && y >= st.years[0] && y <= st.years[1] ? " on" : ""}" data-y="${y}" title="${y === lo && yall[0] < lo ? `${lo} and before` : y}: ${yc.get(y) || 0} papers"><i style="height:${Math.round(((yc.get(y) || 0) / ymax) * 46)}px"></i></button>`).join("")}</div>
      <div class="lab-hx"><span>${yall[0] < lo ? "≤" : ""}${lo}</span><span>${st.years ? (st.years[0] === st.years[1] ? st.years[0] : `${st.years[0]}–${st.years[1]}`) : "click a year, shift-click for a range"}</span><span>${hi}</span></div></div>` : "";
    const ax = items.filter((e) => pass(e, "arxiv") && e.arxiv).length;
    fx.innerHTML = minHtml
      + facet("Linked to your folder", "folder", folders, { clear: st.folder !== null, limit: 14 })
      + facet("Linked to your topic <span class=\"lab-sub\">topics of your papers</span>", "topics", topics, { clear: st.topics.size, limit: 8 })
      + yearsHtml
      + facet("Conference / journal", "venues", vlist, { clear: st.venues.size, limit: 8 })
      + `<div class="lab-facet"><div class="lab-fh">Status</div><button class="lab-fi${st.arxiv ? " on" : ""}" data-arxiv="1"><span class="lab-fl">On arXiv (can be added at once)</span><span class="lab-n">${ax}</span></button></div>`;
    // the papers
    const res = items.filter((e) => pass(e, null));
    const sorts = {
      linked: (a, b) => (found ? found.get(b.id) - found.get(a.id) : 0) || b.linked.length - a.linked.length || (b.year || 0) - (a.year || 0) || (b.citations || 0) - (a.citations || 0),
      new: (a, b) => (b.year || 0) - (a.year || 0) || (b.date || "").localeCompare(a.date || "") || b.linked.length - a.linked.length,
      old: (a, b) => (a.year || 9999) - (b.year || 9999),
      cites: (a, b) => (b.citations || 0) - (a.citations || 0) || b.linked.length - a.linked.length,
      title: (a, b) => a.title.localeCompare(b.title),
    };
    res.sort(sorts[st.sort]);
    root.querySelector(".lab-count").textContent = `${res.length} of ${items.length} papers`;
    const chips = [];
    if (st.q) chips.push(["q", "", `“${st.q}”`]);
    if (st.min > 1) chips.push(["min", "", `linked to ${st.min}+ of yours`]);
    if (st.folder !== null) chips.push(["folder", "", labFolderName(st.folder)]);
    for (const t of st.topics) chips.push(["topics", t, m.topics[t].name]);
    if (st.years) chips.push(["years", "", st.years[0] === st.years[1] ? String(st.years[0]) : `${st.years[0]}–${st.years[1]}`]);
    for (const v of st.venues) chips.push(["venues", v, shortVenue(v)]);
    if (st.arxiv) chips.push(["arxiv", "", "on arXiv"]);
    root.querySelector(".lab-chips").innerHTML = chips.map(([k, v, l]) => `<button class="lab-chip" data-k="${k}" data-v="${esc(String(v))}">${esc(l)} ×</button>`).join("") + (chips.length > 1 ? `<button class="linkbtn" data-k="all">Clear all</button>` : "");
    const folderOpts = (cur) => [["", "Unsorted"], ...[...LIB.data.folders].sort((a, b) => a.id.localeCompare(b.id)).map((f) => [f.id, f.id.split("/").join(" / ")])]
      .map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("");
    const row = (e) => {
      const thumb = e.thumb || (e.arxiv ? `/api/citing-teaser?arxiv=${encodeURIComponent(e.arxiv)}` : "");
      const open = st.open.has(e.id), shown = open ? e.linked : e.linked.slice(0, 4);
      const added = st.added.get(e.id);
      const canAdd = e.arxiv || (e.pdf_urls && e.pdf_urls.length);
      const scholar = `https://scholar.google.com/scholar?q=${encodeURIComponent(e.title)}`;
      return `<article class="lab-res lab-new" data-id="${esc(e.id)}">
        <div class="lab-rt">${thumb ? `<img src="${thumb}" alt="" loading="lazy" draggable="false" onerror="this.remove()">` : ""}</div>
        <div class="lab-rb">
          <div class="lab-rtitle">${labMark(e.title, st.q)}</div>
          <div class="lab-rauth">${labMark((e.authors || []).join(", "), st.q)}${e.more_authors || (e.authors || []).length >= 4 ? " et al." : ""}</div>
          <div class="lab-rmeta">${[shortVenue(e.venue), e.year].filter(Boolean).length ? `<button class="lab-v" data-v="${esc(venueOf(e))}">${esc([shortVenue(e.venue), e.year].filter(Boolean).join(" "))}</button>` : ""}
            ${e.citations ? `<span class="lab-cited">cited ${e.citations.toLocaleString()} times</span>` : ""}</div>
          <div class="lab-links"><span class="lab-lk">${e.mode === "citing" ? "Cites" : "Cited by"} <b>${e.linked.length}</b> of your papers:</span>
            ${shown.map((p) => `<button class="lab-lp" data-k="${esc(p.key)}" style="--c:${p.color[1]}" title="${esc(p.title)}">${esc(shortTitle(p.title))}</button>`).join("")}
            ${e.linked.length > 4 ? `<button class="linkbtn lab-lmore">${open ? "fewer" : `+${e.linked.length - 4} more`}</button>` : ""}</div>
          ${e.abstract ? `<div class="lab-rsnip">${labMark(labSnippet(e, st.q), st.q)}</div>` : ""}
          <div class="lab-acts">
            ${added ? `<span class="lab-ok">${esc(added)}</span>` : canAdd ? `<select class="lab-to" title="The folder it goes to (where most of the papers it is linked to are)">${folderOpts(e.home)}</select><button class="btn primary lab-add">Add to library</button>` : `<span class="lab-sub">No PDF known: find it online, then add it with Add paper.</span>`}
            ${e.arxiv ? `<button class="btn lab-read" title="Open it in the app without saving it">Read</button><a href="https://arxiv.org/abs/${esc(e.arxiv)}" target="_blank" rel="noopener">arXiv</a>` : ""}
            ${e.doi ? `<a href="https://doi.org/${esc(e.doi)}" target="_blank" rel="noopener">DOI</a>` : ""}
            ${e.url && /^https?:/.test(e.url) ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${e.url.includes("openalex") ? "OpenAlex" : "Semantic Scholar"}</a>` : ""}
            <a href="${scholar}" target="_blank" rel="noopener">Google Scholar</a>
          </div>
        </div></article>`;
    };
    let empty;
    if (st.mode === "citing" && !D.looked_up) empty = `<p class="lab-empty">No citing papers known yet: look them up above.</p>`;
    else empty = `<p class="lab-empty">No paper matches. Remove a filter, or search for fewer words.</p>`;
    list.innerHTML = res.length ? res.slice(0, st.shown).map(row).join("") + (res.length > st.shown ? `<button class="btn lab-showmore">Show ${Math.min(40, res.length - st.shown)} more</button>` : "") : empty;
  }

  // ---- what a click does
  list.addEventListener("scroll", () => { st.scroll = list.scrollTop; }, { passive: true });
  const q = root.querySelector(".lab-q");
  let t = 0;
  q.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { st.q = q.value.trim(); st.shown = 40; paint(); list.scrollTop = 0; }, 150); });
  root.querySelector(".lab-sort select").addEventListener("change", (e) => { st.sort = e.target.value; paint(); });
  root.querySelector(".lab-modes").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b && b.dataset.v !== st.mode) { st.mode = b.dataset.v; st.shown = 40; st.years = null; st.venues.clear(); paint(); list.scrollTop = 0; } });
  look.addEventListener("click", (e) => { const b = e.target.closest("[data-look]"); if (b) { b.disabled = true; load(b.dataset.look === "on"); } });
  const toggle = (set, v) => { if (set.has(v)) set.delete(v); else set.add(v); };
  fx.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    st.shown = 40;
    if (b.dataset.clear) { const k = b.dataset.clear; if (k === "folder") st.folder = null; else if (k === "years") st.years = null; else st[k].clear(); }
    else if (b.dataset.more) st.more[b.dataset.more] = !st.more[b.dataset.more];
    else if (b.dataset.min) st.min = +b.dataset.min;
    else if (b.dataset.arxiv) st.arxiv = !st.arxiv;
    else if (b.dataset.y) {
      const y = +b.dataset.y;
      if (e.shiftKey && st.years) st.years = [Math.min(st.years[0], y), Math.max(st.years[1], y)];
      else st.years = st.years && st.years[0] === y && st.years[1] === y ? null : [y, y];
    } else if (b.dataset.f) {
      const k = b.dataset.f, v = b.dataset.v;
      if (k === "folder") st.folder = st.folder === v ? null : v;
      else if (k === "topics") toggle(st.topics, +v);
      else toggle(st[k], v);
    }
    paint();
  });
  root.querySelector(".lab-chips").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    const k = b.dataset.k, v = b.dataset.v;
    if (k === "all") Object.assign(st, { q: "", folder: null, years: null, topics: new Set(), venues: new Set(), min: 1, arxiv: false });
    else if (k === "q") st.q = "";
    else if (k === "folder") st.folder = null;
    else if (k === "years") st.years = null;
    else if (k === "min") st.min = 1;
    else if (k === "arxiv") st.arxiv = false;
    else if (k === "topics") st.topics.delete(+v);
    else st[k].delete(v);
    q.value = st.q;
    paint();
  });
  const itemOf = (el) => { const r = el.closest(".lab-res"); return r && items.find((x) => x.id === r.dataset.id); };
  list.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.classList.contains("lab-showmore")) { st.shown += 40; paint(); return; }
    if (b.classList.contains("lab-lp")) { labPreview(m.byKey.get(b.dataset.k)); return; }
    if (b.classList.contains("lab-v")) { st.venues.add(b.dataset.v); paint(); return; }
    const e = itemOf(b);
    if (!e) return;
    if (b.classList.contains("lab-lmore")) { toggle(st.open, e.id); paint(); return; }
    if (b.classList.contains("lab-read")) {
      b.disabled = true; toast("Opening it…");
      try {
        const r = await fetch("/api/cited-by/open", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ arxiv: e.arxiv, title: e.title, authors: e.authors || [], venue: e.venue || null, year: e.year || null, cites: e.mode === "citing" ? e.linked[0]?.title || "" : "" }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.detail || r.statusText);
        toast(""); closePanel(); LIB.previewKey = null; state.trail = []; goToJob(d.id, e.title);
      } catch (err) { toast(`Could not open it: ${err.message}`, 5000); b.disabled = false; }
      return;
    }
    if (b.classList.contains("lab-add")) {
      const folder = b.parentElement.querySelector(".lab-to")?.value ?? e.home;
      b.disabled = true; b.textContent = "Adding…";
      try {
        const url = e.arxiv || e.pdf_urls[0];
        const r = await fetch("/api/jobs/url", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, folder }) });
        const d = await r.json();
        if (!r.ok) throw new Error(d.detail || r.statusText);
        st.added.set(e.id, d.new === false ? "Already in your library" : `✓ Added to ${labFolderName(folder)}`);
        if (d.new === false) toast("Already in your library.", 3000);
        else showAdded(d.key, { title: e.title });
      } catch (err) { st.added.set(e.id, ""); toast(`Could not add it: ${err.message}`, 6000); }
      paint();
    }
  });
  if (st.raw) use(st.raw);
  load();
};
