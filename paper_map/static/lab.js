// Test views of the library (the buttons after "Test" in the top bar): Explore (new papers around the library)
// and Overview.
// They are tried out here, apart from the List and the Map: each view is its own file (lab-*.js, lab.css), and
// this one has what they share: the data (the listing, plus /api/library-lab: abstracts, who cites whom, the
// papers cited most that are not saved) and a small topic model of the library, worked out in the page:
//   - every paper's words (title twice, abstract once; single words and pairs of words), weighed by TF-IDF;
//   - its nearest papers by those words (cosine), joined in a graph (a citation between two adds to it);
//   - topics: groups of that graph (Louvain), each named by the words most its own (c-TF-IDF).
// Nothing of it is kept: it is worked out again when the library changes (a second or so).

const LAB_VIEWS = ["explore", "overview"];
const isLabView = (v = LIB.view) => LAB_VIEWS.includes(v);
const LAB = {
  sig: null,          // the library the model is of (keys, titles, folders, years)
  model: null,
  loading: null,      // the request for /api/library-lab under way
  early: null,        // the request for Explore's lists, sent along with it (lab-explore.js takes it)
  drawn: null,        // view + signature drawn last (a re-read of the same library draws nothing anew)
  hand: null,         // a filter handed to the next view (Overview → Explore): { folder, author, venue, topic, year }
  st: {},             // each view's own state (camera, filters, sort), kept while the page is open
};
const LAB_RENDER = {};    // view -> function (box, model), set by lab-*.js

// called by paintLibrary for a test view
async function labRender(force = false) {
  const box = $("#lib-body");
  const view = LIB.view;
  const papers = LIB.data?.papers || [];
  const sig = papers.map((p) => `${p.key}|${p.title}|${p.folder}|${p.year}|${p.venue}|${p.reading ? 1 : 0}|${p.notes}`).join("\n") + "|" + (LIB.data?.folders || []).map((f) => f.id).join("/");
  if (!force && LAB.drawn === view + sig && box.querySelector(".lab")) return;
  if (LAB.sig !== sig || !LAB.model) {
    if (!box.querySelector(".lab")) box.innerHTML = `<div class="lab lab-wait"><div>Reading the library’s abstracts and citations…</div></div>`;
    try {
      LAB.loading = LAB.loading || fetch("/api/library-lab").then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
      if (view === "explore" && !LAB.early && !LAB.st.explore?.raw) { LAB.early = fetch("/api/discover"); LAB.early.catch(() => {}); }
      const d = await LAB.loading;
      LAB.loading = null;
      if (LIB.view !== view) return;
      if (LAB.drawn === view + sig && box.querySelector(".lab:not(.lab-wait)")) return;     // (drawn meanwhile by another call)
      const t0 = performance.now();
      LAB.model = labModel(LIB.data, d);
      LAB.model.ms = Math.round(performance.now() - t0);
      LAB.sig = sig;
    } catch (e) {
      LAB.loading = null;
      box.innerHTML = `<div class="lab lab-wait"><div>Could not read the library for this view (${esc(String(e.message || e))}).</div></div>`;
      return;
    }
  }
  LAB.drawn = view + sig;
  LAB_RENDER[view](box, LAB.model);
}

// another view, with a filter for it (Overview → Explore with a folder chosen, say)
function labGo(view, hand = null) {
  LAB.hand = hand;
  const b = $(`#lib-view button[data-v="${view}"]`);
  if (b) b.click();
}

// ---------------------------------------------------------------------------- the model

const LAB_STOP = new Set((`a about above across after again against all almost along also although always am among an and another any are
around as at away back based be became because become been before being below best better between beyond both but by can cannot could
did do does doing done down due during each easily either else enable enables enabling even ever every existing extensive extensively fail
far few first for from further furthermore get gets given gives go good great had has have having he her here high higher highly his how
however i if ii iii in include includes including instead into is it its itself just key known large larger largely last later lead
leads least less let like likely low lower made main mainly make makes making many may me might more moreover most mostly much must my
namely near nearly need needs neither never new next no nor not novel now of off often on once one only onto or other others otherwise
our ours out over overall own paper papers particular particularly per perform performance performs possible potential present presents
presented prior problem problems propose proposed proposes provide provided provides providing rather recent recently related remain
remains respectively result results same second see several shall she should show showing shown shows significant significantly similar
simple simply since so some specifically state still studies study such suggest take takes than that the their them themselves then
there therefore these they third this those though three through throughout thus to together too toward towards two under unlike until
up upon us use used useful uses using usually various very via was way ways we well were what whereas whether which while who whose why
will with within without work works would yet you your approach approaches method methods technique techniques framework frameworks model
models modeling modelling task tasks art sota achieve achieves achieved achieving demonstrate demonstrates demonstrated demonstrating
outperform outperforms outperforming superior improve improves improved improving improvement improvements experiment experiments
experimental evaluate evaluation evaluations extensive effective effectively efficient efficiently existing compared comparison
comparisons introduce introduces introduced introducing leverage leverages leveraging utilize utilizes address addresses addressing
challenge challenges challenging important crucial able allow allows allowing previous previously typically commonly widely code
available project page github com https http www org e g i et al etc thereby wherein whereby able ability terms term furthermore
additionally specifically end aim aims enable enabled conduct conducted obtain obtained obtains achieve show capable capability
benchmark benchmarks dataset datasets baseline baselines quantitative qualitative qualitatively quantitatively extensive state-of-the-art`).split(/\s+/));

// a word as one stem (plural s off): "fields" and "field" are one word, shown as the form seen most
function labStem(w) {
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (w.length > 3 && w.endsWith("s") && !/(ss|us|is|ous|sis)$/.test(w)) return w.slice(0, -1);
  return w;
}

// the words of a text: runs of words (no stop word, no break between them), each word a [stem, as written]
function labRuns(text) {
  const runs = [];
  let run = [];
  const parts = String(text || "").toLowerCase().replace(/[’']/g, "").split(/([^a-z0-9]+)/);
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i];
    if (i % 2) {                                         // what is between two words: a space or a hyphen keeps the run
      if (!/^[\s-]+$/.test(w) || /\n\s*\n/.test(w)) { if (run.length) runs.push(run); run = []; }
      continue;
    }
    if (!w) continue;
    const ok = w.length >= 3 ? !LAB_STOP.has(w) && !/^\d+$/.test(w) : /^\d[a-z]$/.test(w);   // (2d, 3d, 4d)
    if (!ok) { if (run.length) runs.push(run); run = []; continue; }
    run.push([labStem(w), w]);
  }
  if (run.length) runs.push(run);
  return runs;
}

function labModel(lib, d) {
  const papers = lib.papers.map((p) => ({ ...p }));
  const N = papers.length;
  const byKey = new Map(papers.map((p, i) => { p.i = i; return [p.key, p]; }));
  const abstracts = d.abstracts || {};
  // folders and their colours (as on the Map)
  const folderIds = lib.folders.map((f) => f.id);
  const colors = groupColors(folderIds);
  const tops = [...new Set(papers.map((p) => (p.folder || "").split("/")[0]))].sort((a, b) => (a === "") - (b === "") || a.localeCompare(b));
  const topColor = (t) => (t && colors[t] ? colors[t] : ["#eceef2", "#c3c8d2", "#5b6475"]);
  for (const p of papers) {
    p.top = (p.folder || "").split("/")[0];
    p.color = topColor(p.top);
    p.abstract = abstracts[p.key] || "";
    p.cites = []; p.citedBy = [];
  }
  // who cites whom (in the library)
  for (const [from, to, n] of d.cites || []) {
    const a = byKey.get(from), b = byKey.get(to);
    if (!a || !b || a === b) continue;
    a.cites.push({ p: b, n }); b.citedBy.push({ p: a, n });
  }
  // ---- words
  const df = new Map(), forms = new Map(), docs = [], tri = new Map();   // (tri: three words in a row, in how many papers)
  for (const p of papers) {
    const tf = new Map(), tris = new Set();
    const add = (text, weight) => {
      for (const run of labRuns(text)) {
        for (let i = 0; i < run.length; i++) {
          const [s, w] = run[i];
          tf.set(s, (tf.get(s) || 0) + weight);
          const f = forms.get(s) || new Map(); f.set(w, (f.get(w) || 0) + 1); forms.set(s, f);
          if (i + 1 < run.length) {
            const [s2, w2] = run[i + 1];
            const bs = s + " " + s2, bw = w + " " + w2;
            tf.set(bs, (tf.get(bs) || 0) + weight);
            const g = forms.get(bs) || new Map(); g.set(bw, (g.get(bw) || 0) + 1); forms.set(bs, g);
            if (i + 2 < run.length) tris.add(bs + " " + run[i + 2][0]);
          }
        }
      }
    };
    add(p.title, 2);
    add(p.abstract, 1);
    for (const t of tris) tri.set(t, (tri.get(t) || 0) + 1);
    docs.push(tf);
    for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  }
  const shown = (t) => { const f = forms.get(t); if (!f) return t; let best = t, n = -1; for (const [w, c] of f) if (c > n) { best = w; n = c; } return best; };
  // the vectors: words in at least 2 papers and at most 40 % of them; 1 + log tf, times idf; unit length
  const idf = new Map();
  for (const [t, n] of df) if (n >= 2 && n <= 0.4 * N) idf.set(t, Math.log(N / n));
  const vecs = docs.map((tf) => {
    const v = new Map();
    let norm = 0;
    for (const [t, c] of tf) {
      const w = idf.get(t);
      if (!w) continue;
      const x = (1 + Math.log(c)) * w * (t.includes(" ") ? 1.4 : 1);
      v.set(t, x); norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, x] of v) v.set(t, x / norm);
    return v;
  });
  // ---- nearest papers (by an inverted index), and the graph
  const post = new Map();
  vecs.forEach((v, i) => { for (const [t, x] of v) { let l = post.get(t); if (!l) post.set(t, (l = [])); l.push(i, x); } });
  const K = 10, near = [];
  const score = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const touched = [];
    for (const [t, x] of vecs[i]) {
      const l = post.get(t);
      for (let j = 0; j < l.length; j += 2) {
        const e = l[j];
        if (e === i) continue;
        if (!score[e]) touched.push(e);
        score[e] += x * l[j + 1];
      }
    }
    touched.sort((a, b) => score[b] - score[a]);
    near.push(touched.slice(0, 30).map((e) => ({ j: e, s: score[e] })));
    for (const e of touched) score[e] = 0;
  }
  const sim = (i, j) => { let s = 0; const a = vecs[i], b = vecs[j]; const [x, y] = a.size < b.size ? [a, b] : [b, a]; for (const [t, w] of x) { const u = y.get(t); if (u) s += w * u; } return s; };
  const adj = papers.map(() => new Map());
  const link = (i, j, w) => { if (i === j || w <= 0) return; adj[i].set(j, Math.max(adj[i].get(j) || 0, w)); adj[j].set(i, Math.max(adj[j].get(i) || 0, w)); };
  near.forEach((l, i) => l.slice(0, K).forEach(({ j, s }) => link(i, j, s)));
  for (const p of papers) for (const { p: q } of p.cites) {
    const s = adj[p.i].get(q.i) ?? sim(p.i, q.i);
    if (s >= 0.12) link(p.i, q.i, s + 0.1);             // a citation between two papers on the same subject
  }
  for (const p of papers) p.near = near[p.i].slice(0, 12).filter((x) => x.s > 0.08).map((x) => ({ p: papers[x.j], s: x.s }));
  // ---- topics
  let comm = labLouvain(adj, 1.0);
  comm = labTidyTopics(comm, adj, N);
  const groups = new Map();
  comm.forEach((c, i) => { let g = groups.get(c); if (!g) groups.set(c, (g = [])); g.push(i); });
  const termsOf = (members, n = 4) => labTerms(members.map((i) => vecs[i]), vecs, shown, n, (t) => (tri.get(t) || 0) >= 2);
  const topics = [...groups.values()].sort((a, b) => b.length - a.length).map((members, id) => {
    const terms = termsOf(members);
    const ps = members.map((i) => papers[i]);
    const folders = new Map();
    for (const p of ps) folders.set(p.top, (folders.get(p.top) || 0) + 1);
    const years = ps.map((p) => p.year).filter(Boolean).sort((a, b) => a - b);
    return {
      id, papers: ps, terms, name: labTopicName(terms),
      folders: [...folders.entries()].sort((a, b) => b[1] - a[1]),
      year: years.length ? years[Math.floor(years.length / 2)] : null,
    };
  });
  topics.forEach((t, i) => { t.color = LAB_TOPIC_COLORS[i % LAB_TOPIC_COLORS.length]; for (const p of t.papers) p.topic = t; });
  // each folder's words (Overview)
  const folderTerms = new Map();
  for (const t of tops) folderTerms.set(t, termsOf(papers.filter((p) => p.top === t).map((p) => p.i), 3));
  // ---- the rest
  const years = papers.map((p) => p.year).filter(Boolean);
  const outside = (d.outside || []).map((o) => ({ ...o, citers: o.citers.map((k) => byKey.get(k)).filter(Boolean) })).filter((o) => o.citers.length >= 2);
  return {
    papers, byKey, vecs, topics, tops, topColor, folderTerms, outside, pending: d.pending || 0,
    yearMin: years.length ? Math.min(...years) : null, yearMax: years.length ? Math.max(...years) : null,
    words: idf.size,
  };
}

// groups of a weighted graph (Louvain: nodes move to the neighbouring group that gains the most modularity,
// then each group becomes one node, until nothing moves). adj: [Map(j -> w)], symmetric. In a fixed order,
// so the same library gives the same topics.
function labLouvain(adj, res = 1) {
  let n = adj.length;
  let g = adj.map((m) => new Map(m));
  let member = adj.map((_, i) => i);                 // original node -> node of the current level
  for (let level = 0; level < 10; level++) {
    const k = g.map((m) => { let s = 0; for (const w of m.values()) s += w; return s; });
    const m2 = k.reduce((a, b) => a + b, 0) || 1;
    const comm = g.map((_, i) => i), tot = k.slice();
    const order = [...Array(n).keys()].sort((a, b) => ((a * 7919) % n) - ((b * 7919) % n));
    let movedAny = false;
    for (let pass = 0; pass < 30; pass++) {
      let moved = 0;
      for (const i of order) {
        const ci = comm[i], wc = new Map();
        for (const [j, w] of g[i]) if (j !== i) wc.set(comm[j], (wc.get(comm[j]) || 0) + w);
        tot[ci] -= k[i];
        let best = ci, gain = (wc.get(ci) || 0) - res * tot[ci] * k[i] / m2;
        for (const [c, w] of wc) {
          const x = w - res * tot[c] * k[i] / m2;
          if (x > gain + 1e-12) { gain = x; best = c; }
        }
        tot[best] += k[i];
        if (best !== ci) { comm[i] = best; moved++; }
      }
      if (!moved) break;
      movedAny = true;
    }
    if (!movedAny) break;
    const ids = new Map();
    for (const c of comm) if (!ids.has(c)) ids.set(c, ids.size);
    const g2 = [...Array(ids.size)].map(() => new Map());
    g.forEach((m, i) => { const a = ids.get(comm[i]); for (const [j, w] of m) { const b = ids.get(comm[j]); g2[a].set(b, (g2[a].get(b) || 0) + w); } });
    member = member.map((x) => ids.get(comm[x]));
    g = g2; n = g.length;
  }
  return member;
}

// topics of a useful size: one of fewer than 5 papers joins the topic it is most linked to; one of more
// than a sixth of the library is split once more
function labTidyTopics(comm, adj, N) {
  comm = comm.slice();
  const big = Math.max(40, N / 6);
  const sizes = () => { const s = new Map(); for (const c of comm) s.set(c, (s.get(c) || 0) + 1); return s; };
  let next = Math.max(...comm) + 1;
  for (const [c, n] of sizes()) {
    if (n <= big) continue;
    const idx = comm.map((x, i) => (x === c ? i : -1)).filter((i) => i >= 0), pos = new Map(idx.map((v, i) => [v, i]));
    const sub = idx.map((i) => { const m = new Map(); for (const [j, w] of adj[i]) if (pos.has(j)) m.set(pos.get(j), w); return m; });
    const sc = labLouvain(sub, 1.4);
    if (new Set(sc).size > 1) idx.forEach((i, x) => { comm[i] = next + sc[x]; });
    next += Math.max(...sc) + 1;
  }
  for (let round = 0; round < 3; round++) {
    const s = sizes();
    comm.forEach((c, i) => {
      if (s.get(c) >= 5) return;
      const w = new Map();
      for (const [j, x] of adj[i]) if (comm[j] !== c && s.get(comm[j]) >= 5) w.set(comm[j], (w.get(comm[j]) || 0) + x);
      let best = null, bw = 0;
      for (const [cc, x] of w) if (x > bw) { bw = x; best = cc; }
      if (best !== null) comm[i] = best;
    });
  }
  return comm;
}

// the words most a group's own: their weight in it, times how much of their weight overall is in it
function labTerms(groupVecs, allVecs, shown, n, isPhrase = () => false) {
  if (!groupVecs.length) return [];
  const inG = new Map();
  for (const v of groupVecs) for (const [t, x] of v) inG.set(t, (inG.get(t) || 0) + x);
  if (!labTerms.all || labTerms.allOf !== allVecs) {
    labTerms.all = new Map(); labTerms.allOf = allVecs;
    for (const v of allVecs) for (const [t, x] of v) labTerms.all.set(t, (labTerms.all.get(t) || 0) + x);
  }
  const scored = [...inG].filter(([, x]) => x > 0).map(([t, x]) => [t, (x / groupVecs.length) * (x / labTerms.all.get(t)) * (t.includes(" ") ? 1.25 : 1)])
    .sort((a, b) => b[1] - a[1]);
  const out = [];
  for (const [t] of scored) {
    const ws = t.split(" ");
    // a word of a pair already chosen, or a pair of words already there: left out; two pairs that chain
    // ("neural radiance", "radiance field") become one ("neural radiance field")
    if (out.some((o) => o.stems.includes(t) || (ws.length === 1 && o.stems.split(" ").includes(t)))) continue;
    // (only into three words that are written so in several papers, and not one word twice)
    const chain = out.find((o) => {
      const a = o.stems.split(" ");
      if (ws.length !== 2 || a.length !== 2 || ws.includes(a[0]) && ws.includes(a[1])) return false;
      if (a[1] === ws[0] && a[0] !== ws[1]) return isPhrase(`${a[0]} ${a[1]} ${ws[1]}`);
      if (a[0] === ws[1] && a[1] !== ws[0]) return isPhrase(`${ws[0]} ${a[0]} ${a[1]}`);
      return false;
    });
    if (chain) {
      const a = chain.stems.split(" ");
      if (a[1] === ws[0]) { chain.stems = `${a[0]} ${a[1]} ${ws[1]}`; chain.text = `${chain.text} ${shown(t).split(" ")[1]}`; }
      else { chain.stems = `${ws[0]} ${a[0]} ${a[1]}`; chain.text = `${shown(t).split(" ")[0]} ${chain.text}`; }
      continue;
    }
    // a pair that overlaps one chosen but is not written together with it: left out ("3D editing", "editing 3D")
    if (ws.length === 2 && out.some((o) => { const a = o.stems.split(" "); return a.length >= 2 && (a[a.length - 1] === ws[0] || a[0] === ws[1]); })) continue;
    if (ws.length === 2 && out.some((o) => o.stems.split(" ").length === 1 && ws.includes(o.stems))) {
      const o = out.find((x) => ws.includes(x.stems));
      o.stems = t; o.text = shown(t);                    // a word, then the pair it is in: the pair
      continue;
    }
    out.push({ stems: t, text: shown(t) });
    if (out.length >= n) break;
  }
  return out.map((o) => labPretty(o.text));
}

const LAB_UPPER = new Set(["nerf", "nerfs", "gan", "gans", "vae", "vaes", "clip", "llm", "llms", "vit", "cnn", "cnns", "rgb", "rgbd", "slam", "sdf", "sdfs",
  "lora", "dit", "mlp", "mlps", "3d", "2d", "4d", "ai", "hdr", "lidar", "gpu", "ddpm", "ddim", "ode", "sde", "smpl", "bev", "mvs", "sfm", "pbr", "brdf", "vqa", "ocr", "rl", "llama"]);
const labPretty = (t) => t.split(" ").map((w) => (LAB_UPPER.has(w) ? w.toUpperCase().replace(/S$/, "s") : w)).join(" ");
const labTopicName = (terms) => (terms.length ? terms.slice(0, 2).map((t) => t[0].toUpperCase() + t.slice(1)).join(" · ") : "Other");

// colours of the topics: distinct, mid-light, readable with dark text on their light tint
const LAB_TOPIC_COLORS = ["#4c6ef5", "#e8590c", "#2f9e44", "#ae3ec9", "#1098ad", "#f08c00", "#d6336c", "#5c940d", "#7048e8", "#0c8599",
  "#c2255c", "#74b816", "#3b5bdb", "#e67700", "#9c36b5", "#099268", "#f76707", "#1971c2", "#a61e4d", "#66a80f", "#5f3dc4", "#0b7285",
  "#d9480f", "#2b8a3e", "#862e9c", "#1864ab", "#e03131", "#495057"];

// ---------------------------------------------------------------------------- shared pieces

// a search over the papers: every word of the query must be found (at the start of a word) in the title,
// authors, conference, folder, topic or abstract; a score for the order (title counts most)
function labSearch(m, q) {
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const res = new Map();
  for (const p of m.papers) {
    const fields = [[p.title, 6], [(p.authors || []).join(" "), 4], [`${p.venue || ""} ${p.year || ""}`, 3], [p.folder, 2], [p.topic?.name, 2], [p.abstract, 1]];
    let total = 0, all = true;
    for (const w of words) {
      const re = new RegExp("(^|[^a-z0-9])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      let best = 0;
      for (const [text, wt] of fields) if (text && wt > best && re.test(text)) best = wt;
      if (!best) { all = false; break; }
      total += best;
    }
    if (all) res.set(p.key, total);
  }
  return res;
}

// a word of the query marked in a text (escaped)
function labMark(text, q) {
  const s = esc(text || "");
  const words = String(q || "").split(/\s+/).filter((w) => w.length > 1).map((w) => esc(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return s;
  return s.replace(new RegExp(`(^|[^a-z0-9])(${words.join("|")})`, "gi"), "$1<mark>$2</mark>");
}

// an excerpt of the abstract around the first word of the query found in it
function labSnippet(p, q, n = 220) {
  const a = p.abstract || "";
  if (!a) return "";
  const words = String(q || "").toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  let at = -1;
  for (const w of words) { const i = a.toLowerCase().indexOf(w); if (i >= 0 && (at < 0 || i < at)) at = i; }
  if (at < 0) return a.length > n ? a.slice(0, n).replace(/\s+\S*$/, "") + " …" : a;
  const s = Math.max(0, at - 70);
  const out = a.slice(s, s + n).replace(/\s+\S*$/, "");
  return (s ? "… " : "") + out + (s + n < a.length ? " …" : "");
}

const labVenue = (p) => [p.venue, p.year].filter(Boolean).join(" ");
const labFolderName = (f) => (f ? f.split("/").join(" / ") : "Unsorted");

// a paper chosen in a test view: its preview (as in the library), opened with a double click
function labPreview(p) { if (p) previewLibraryPaper(p.key); }

// a teaser image (the same address as the Map's cards)
const labTeaser = (p) => (p.teaser ? teaserUrl(p) : "");
