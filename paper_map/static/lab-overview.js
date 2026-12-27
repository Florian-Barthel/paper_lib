// Test view "Overview": the library on one page. Its research areas (the folders, as large as they are, with
// the words most their own), how it grew year by year, the topics found across folders, the papers your
// papers build on most, the ones they cite most that you do not have, the authors and conferences you read
// most, and what was added last. Everything leads on: a click opens Explore (the new papers around it), or the paper.

LAB_RENDER.overview = function (box, m) {
  const P = m.papers;
  const authors = new Map(), venues = new Map();
  for (const p of P) { for (const a of p.authors || []) authors.set(a, (authors.get(a) || 0) + 1); if (p.venue) venues.set(p.venue, (venues.get(p.venue) || 0) + 1); }
  const topAuthors = [...authors].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12);
  const topVenues = [...venues].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const key = [...P].filter((p) => p.citedBy.length).sort((a, b) => b.citedBy.length - a.citedBy.length).slice(0, 10);
  const recent = [...P].filter((p) => p.added).sort((a, b) => b.added - a.added).slice(0, 8);
  const nFolders = LIB.data.folders.length, subs = LIB.data.folders.filter((f) => f.id.includes("/")).length;
  // years: stacked by top folder
  const ys = P.map((p) => p.year).filter(Boolean).sort((a, b) => a - b);
  const early = ys.length ? Math.max(ys[0], ys[Math.floor(ys.length * 0.03)]) : 0;
  const yearCols = []; for (let y = early; ys.length && y <= ys[ys.length - 1]; y++) yearCols.push(y);
  const yb = (y) => (y ? Math.max(y, early) : null);
  const ymax = Math.max(1, ...yearCols.map((y) => P.filter((p) => yb(p.year) === y).length));
  const growth = yearCols.map((y) => {
    const ps = P.filter((p) => yb(p.year) === y);
    let acc = 0;
    const segs = m.tops.map((t) => { const n = ps.filter((p) => p.top === t).length; const s = { t, n, y0: acc }; acc += n; return s; }).filter((s) => s.n);
    return { y, n: ps.length, segs };
  });
  const bw = 34, bh = 150;
  const growthSvg = `<svg class="lab-growth" viewBox="0 0 ${yearCols.length * bw} ${bh + 34}" width="100%" preserveAspectRatio="xMinYMin meet">
    ${growth.map((g, i) => `<g class="lab-gy" data-y="${g.y}"><title>${g.y === early && ys[0] < early ? `${early} and before` : g.y}: ${g.n} papers\n${g.segs.slice().sort((a, b) => b.n - a.n).map((s) => `${labFolderName(s.t)}: ${s.n}`).join("\n")}</title>
      <rect x="${i * bw}" y="0" width="${bw}" height="${bh + 34}" fill="transparent"/>
      ${g.segs.map((s) => `<rect x="${i * bw + 5}" y="${bh - ((s.y0 + s.n) / ymax) * bh}" width="${bw - 10}" height="${Math.max(0.5, (s.n / ymax) * bh - 0.6)}" fill="${m.topColor(s.t)[1]}"/>`).join("")}
      <text x="${i * bw + bw / 2}" y="${bh - (g.n / ymax) * bh - 4}" text-anchor="middle" class="lab-gn">${g.n || ""}</text>
      <text x="${i * bw + bw / 2}" y="${bh + 16}" text-anchor="middle" class="lab-gl">${i === 0 && ys[0] < early ? "≤" : ""}${String(g.y).slice(i === 0 ? 0 : 2).replace(/^(\d\d)$/, "’$1")}</text></g>`).join("")}
  </svg>`;
  // the areas: a treemap of the top folders
  const areas = m.tops.map((t) => ({ t, n: P.filter((p) => p.top === t).length })).filter((a) => a.n).sort((a, b) => b.n - a.n);
  const TW = 1000, TH = 430;
  const rects = labSquarify(areas.map((a) => a.n), 0, 0, TW, TH);
  const treemap = areas.map((a, i) => {
    const r = rects[i], c = m.topColor(a.t);
    const subsOf = LIB.data.folders.filter((f) => f.id.startsWith(a.t + "/") && f.id.split("/").length === 2)
      .map((f) => [f.name, P.filter((p) => p.folder === f.id || p.folder.startsWith(f.id + "/")).length]).filter((x) => x[1]).sort((x, y) => y[1] - x[1]);
    const terms = (m.folderTerms.get(a.t) || []).join(" · ");
    const big = r.w > 150 && r.h > 80;
    return `<button class="lab-area" data-f="${esc(a.t)}" style="left:${(r.x / TW) * 100}%;top:${(r.y / TH) * 100}%;width:${(r.w / TW) * 100}%;height:${(r.h / TH) * 100}%;--bg:${c[0]};--line:${c[1]};--ink:${c[2]}"
      title="${esc(labFolderName(a.t))}: ${a.n} papers${terms ? "\n" + esc(terms) : ""}${subsOf.length ? "\n\n" + subsOf.map((s) => `${esc(s[0])}: ${s[1]}`).join("\n") : ""}">
      <b>${esc(labFolderName(a.t))}</b><span class="lab-an">${a.n}</span>
      ${big && terms ? `<span class="lab-aw">${esc(terms)}</span>` : ""}
      ${big && subsOf.length ? `<span class="lab-as">${subsOf.slice(0, 4).map((s) => `${esc(s[0])} ${s[1]}`).join(" · ")}</span>` : ""}</button>`;
  }).join("");
  const bar = (label, n, max, attrs, color = "var(--accent)") => `<button class="lab-hbar2" ${attrs}><span class="lab-hl">${esc(label)}</span><span class="lab-ht"><i style="width:${Math.max(3, (n / max) * 100)}%;background:${color}"></i></span><span class="lab-n">${n}</span></button>`;
  const spread = (t) => `<span class="lab-spread">${t.folders.map(([f, n]) => `<i style="flex:${n};background:${m.topColor(f)[1]}" title="${esc(labFolderName(f))}: ${n}"></i>`).join("")}</span>`;
  const paperRow = (p, right) => `<button class="lab-prow" data-k="${esc(p.key)}">${p.teaser ? `<img src="${labTeaser(p)}" alt="" loading="lazy" draggable="false">` : `<span class="lab-noimg"></span>`}
    <span class="lab-pt"><b>${esc(p.title)}</b><span>${esc([authorLine(p.authors?.slice(0, 3)), labVenue(p)].filter(Boolean).join(" · "))}</span></span><span class="lab-pr">${right}</span></button>`;
  const scholar = (o) => `https://scholar.google.com/scholar?q=${encodeURIComponent(o.title)}`;
  const multi = m.topics.filter((t) => t.folders.length >= 3 && t.folders[0][1] / t.papers.length < 0.6).length;
  box.innerHTML = `<div class="lab lab-over"><div class="lab-ovin">
    <div class="lab-stats">
      ${[[P.length, "papers"], [nFolders - subs, `folders${subs ? ` (+${subs} inside)` : ""}`], [m.topics.length, "topics found"], [ys.length ? `${ys[0]}–${ys[ys.length - 1]}` : "—", "years"],
         [authors.size, "authors"], [venues.size, "conferences & journals"], [P.filter((p) => p.reading).length, "on the reading list", "reading"], [P.filter((p) => p.notes || p.general).length, "with notes", "notes"]]
        .map(([v, l]) => `<div class="lab-stat"><b>${v}</b><span>${l}</span></div>`).join("")}
    </div>
    <div class="lab-cards">
      <section class="lab-card lab-wide"><h3>Research areas <span class="lab-sub">your folders, as large as they are, with the words most their own · click one to explore it</span></h3>
        <div class="lab-tree">${treemap}</div></section>
      <section class="lab-card"><h3>Growth <span class="lab-sub">papers per year, by folder · click a year</span></h3>${growthSvg}</section>
      <section class="lab-card"><h3>Topics across your folders <span class="lab-sub">${multi} of ${m.topics.length} span several folders · the bar: which folders</span></h3>
        <div class="lab-tlist">${m.topics.slice(0, 14).map((t) => `<button class="lab-trow" data-t="${t.id}"><span class="lab-sw" style="background:${t.color}"></span><span class="lab-tt"><b>${esc(t.name)}</b><span>${esc(t.terms.slice(2).join(" · ") || "")}${t.year ? ` · mostly ${t.year}` : ""}</span></span>${spread(t)}<span class="lab-n">${t.papers.length}</span></button>`).join("")}</div></section>
      <section class="lab-card"><h3>What your papers build on <span class="lab-sub">cited by most of your papers</span></h3>
        ${key.map((p) => paperRow(p, `<b>${p.citedBy.length}</b><span>cite it</span>`)).join("") || `<p class="lab-sub">No citations between your papers known yet.</p>`}</section>
      <section class="lab-card"><h3>Often cited, not in your library <span class="lab-sub">cited by many of your papers${m.pending ? ` · ${m.pending} papers’ references still being read` : ""}</span></h3>
        ${m.outside.slice(0, 10).map((o) => `<div class="lab-orow"><span class="lab-pt"><b>${esc(o.title)}</b><span>${esc([authorLine(o.authors), o.venue, o.year].filter(Boolean).join(" · "))}</span></span>
          <span class="lab-pr" title="${esc(o.citers.map((p) => p.title).join("\n"))}"><b>${o.citers.length}</b><span>cite it</span></span>
          <span class="lab-olinks"><a href="${scholar(o)}" target="_blank" rel="noopener">Scholar</a>${o.arxiv ? ` · <a href="https://arxiv.org/abs/${esc(o.arxiv)}" target="_blank" rel="noopener">arXiv</a>` : ""}</span></div>`).join("") || `<p class="lab-sub">None found.</p>`}</section>
      <section class="lab-card"><h3>Authors you read most</h3>${topAuthors.map(([a, n]) => bar(a, n, topAuthors[0][1], `data-a="${esc(a)}"`)).join("")}</section>
      <section class="lab-card"><h3>Where they were published</h3>${topVenues.map(([v, n]) => bar(v, n, topVenues[0][1], `data-v="${esc(v)}"`, "#2f9e44")).join("")}</section>
      <section class="lab-card"><h3>Added last</h3>${recent.map((p) => paperRow(p, `<span>${new Date(p.added * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>`)).join("")}</section>
    </div>
    <p class="lab-foot">Topics are found from the titles and abstracts of your papers (${m.words} words and pairs of words, ${m.ms} ms); citations between your papers from their reference lists.</p>
  </div></div>`;
  const root = box.querySelector(".lab-over");
  root.addEventListener("click", (e) => {
    const t = e.target.closest("[data-f], [data-t], [data-a], [data-v], [data-k], [data-s], .lab-gy");
    if (!t || e.target.closest("a")) return;
    if (t.dataset.k) { labPreview(m.byKey.get(t.dataset.k)); return; }
    if (t.dataset.f !== undefined) labGo("explore", { folder: t.dataset.f });
    else if (t.dataset.t) labGo("explore", { topic: +t.dataset.t });
    else if (t.dataset.a) labGo("explore", { author: t.dataset.a });
    else if (t.dataset.v) labGo("explore", { venue: t.dataset.v });
    else if (t.dataset.y) labGo("explore", { year: +t.dataset.y });
  });
  root.addEventListener("dblclick", (e) => { const t = e.target.closest("[data-k]"); if (t) openLibraryPaper(t.dataset.k); });
};

// a squarified treemap: rectangles for the values (largest first), as square as can be, filling x, y, w, h
function labSquarify(values, x, y, w, h) {
  const total = values.reduce((a, b) => a + b, 0) || 1;
  const area = values.map((v) => (v / total) * w * h);
  const out = [];
  let i = 0;
  while (i < area.length) {
    const short = Math.min(w, h);
    let row = [area[i]], j = i + 1;
    const worst = (r) => { const s = r.reduce((a, b) => a + b, 0); return Math.max(...r.map((a) => Math.max((short * short * a) / (s * s), (s * s) / (short * short * a)))); };
    while (j < area.length && worst([...row, area[j]]) <= worst(row)) row.push(area[j++]);
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= h) {             // a column on the left
      const cw = s / h; let yy = y;
      for (const a of row) { out.push({ x, y: yy, w: cw, h: a / cw }); yy += a / cw; }
      x += cw; w -= cw;
    } else {                  // a row at the top
      const rh = s / w; let xx = x;
      for (const a of row) { out.push({ x: xx, y, w: a / rh, h: rh }); xx += a / rh; }
      y += rh; h -= rh;
    }
    i = j;
  }
  return out;
}
