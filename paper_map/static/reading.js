// Reading list: a bookmark on a paper. Set from a library card or its preview, from the reader's top
// bar (the open paper) and from a cited paper's side panel (which saves it to the library first).
// The Reading list page (#reading-list) lists those papers like the library's List view, without the
// folders: each row says which folder its paper is in. Uses the rows of liblist.js.

const BOOKMARK_SVG = `<svg class="bm" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4.2-6.5 4.2v-16a1 1 0 0 1 1-1z"/></svg>`;

function readingLabel(on) {
  return `${BOOKMARK_SVG}<span>${on ? "On reading list" : "Add to reading list"}</span>`;
}

// set a library paper's bookmark (on the server and in what the page has loaded)
async function setReading(key, on) {
  const r = await fetch(`/api/library/${key}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reading: on }) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  const p = LIB.data?.papers.find((x) => x.key === key);
  if (p) p.reading = on ? Date.now() / 1000 : null;
  return on;
}

function paintReading(btn, on) {
  btn.classList.toggle("on", on);
  btn.innerHTML = readingLabel(on);
  btn.title = on ? "On your reading list (click to take it off)" : "Put this paper on your reading list";
}

// ---- the open paper (reader top bar)
async function checkPaperReading() {
  const job = state.jobId, btn = $("#btn-reading");
  try {
    const d = await (await fetch(`/api/jobs/${job}/library`)).json();
    if (job !== state.jobId) return;
    btn.dataset.key = d.key || "";
    paintReading(btn, !!d.reading);
  } catch { /* stays as it is */ }
}

async function toggleOpenPaperReading() {
  const btn = $("#btn-reading"), job = state.jobId;
  btn.disabled = true;
  try {
    let key = btn.dataset.key;
    if (!key) {                                  // not in the library yet: save it first
      const res = await fetch(`/api/jobs/${job}/library`, { method: "POST" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || res.statusText);
      const d = await (await fetch(`/api/jobs/${job}/library`)).json();
      key = d.key;
      $("#btn-save-paper").hidden = true;
    }
    const on = await setReading(key, !btn.classList.contains("on"));
    btn.dataset.key = key;
    paintReading(btn, on);
    toast(on ? "On your reading list." : "Taken off your reading list.", 2000);
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    btn.disabled = false;
  }
}

// ---- a cited paper (its side panel)
async function checkCitedReading(idx, btn) {
  const job = state.jobId;
  try {
    const d = await (await fetch(`/api/jobs/${job}/refs/${idx}/library`)).json();
    if (!btn.isConnected) return;
    btn.dataset.key = d.key || "";
    paintReading(btn, !!d.reading);
  } catch { /* stays */ }
}

async function toggleCitedReading(idx, btn) {
  btn.disabled = true;
  try {
    let key = btn.dataset.key, added = false;
    if (!key) {                                  // save it to the library first (downloads the PDF)
      btn.querySelector("span").textContent = "Adding…";
      const res = await fetch(`/api/jobs/${state.jobId}/refs/${idx}/library`, { method: "POST" });
      const d = await res.json();
      if (!res.ok) throw new Error(d.detail || res.statusText);
      key = d.key;
      added = !!d.new;
      const add = $("#panel-body [data-save]");
      if (add) markSaved(add);
    }
    const on = await setReading(key, !btn.classList.contains("on"));
    btn.dataset.key = key;
    paintReading(btn, on);
    if (added) showAdded(key);
    toast(on ? (added ? "Added to your library and your reading list." : "On your reading list.") : "Taken off your reading list.", 2500);
  } catch (e) {
    paintReading(btn, btn.classList.contains("on"));
    toast(e.message, 4000);
  } finally {
    btn.disabled = false;
  }
}

// ---- the page
const RL = {
  sort: (() => {
    try { const s = JSON.parse(localStorage.getItem("paper-map-reading-sort")); if (s && s.key && (s.dir === "asc" || s.dir === "desc")) return s; } catch { /* none */ }
    return { key: "added", dir: "desc" };
  })(),
  q: "", hits: null, seq: 0,         // the search text, and the server's answer for it: { q, keys: Set, snippets }
  sel: null,                         // the key of the selected row
};
// "Added" is here the day a paper was put on the list
const RL_KEYS = { ...FL_KEYS, added: (p) => p.reading || null };

function renderReadList() {
  if (LIB.data) paintReadList();                 // at once from what is known, then read again
  else $("#rl-rows").innerHTML = `<p class="lib-empty fl-empty">Reading your library…</p>`;
  renderLibrary({ refresh: !!LIB.data });
}

function paintReadList() {
  const all = LIB.data.papers.filter((p) => p.reading), terms = flFold(RL.q).split(/\s+/).filter(Boolean);
  const hits = RL.hits?.q === RL.q.trim() ? RL.hits : null;
  const quick = (p) => { const h = flFold([p.title, (p.authors || []).join(" "), p.venue, p.year, p.folder].join(" ")); return terms.every((t) => h.includes(t)); };
  const list = flSortPapers(all.filter((p) => !terms.length || hits?.keys.has(p.key) || quick(p)), RL.sort, RL_KEYS);
  const n = `${all.length} paper${all.length === 1 ? "" : "s"}`;
  $("#rl-count").textContent = !all.length ? "" : terms.length ? `${list.length} of ${n}` : n;
  $("#rl-head").innerHTML = flHeadHtml(true, RL.sort);
  $("#rl-rows").innerHTML = list.map((p) => flPaperRow(p, { terms, snip: terms.length ? hits?.snippets[p.key] : "", where: true, added: p.reading, sel: RL.sel === p.key, drag: false })).join("")
    || `<p class="lib-empty fl-empty">${all.length ? `Nothing found for “${esc(RL.q.trim())}”.` : "No papers on your reading list yet. Put one on it with its bookmark in the library’s list, or with <b>Add to reading list</b> in its preview or in the paper."}</p>`;
  markPreviewed();
}

// the words are looked for in the abstracts too, by the server
async function readListSearch() {
  const q = RL.q.trim(), my = ++RL.seq;
  if (!q) return;
  try {
    const d = await (await fetch("/api/library-search?q=" + encodeURIComponent(q))).json();
    if (my !== RL.seq) return;
    RL.hits = { q, keys: new Set(d.keys), snippets: d.snippets || {} };
    if (LIB.page === "reading-list" && LIB.data) paintReadList();
  } catch { /* offline: what was found by the titles stays */ }
}

// taken off the list: the row goes at once; Undo in the message puts it back
async function readListRemove(key) {
  const p = LIB.data.papers.find((x) => x.key === key), at = p?.reading;
  try { await setReading(key, false); } catch (e) { toast(e.message, 4000); return; }
  const shown = () => {
    if (LIB.page === "reading-list") paintReadList();
    if (LIB.previewKey === key && $("#lib-preview-reading")) paintReading($("#lib-preview-reading"), !!LIB.data.papers.find((x) => x.key === key)?.reading);
  };
  shown();
  toastAct(`“${shortTitle(p?.title || "The paper")}” is off your reading list.`, "Undo", async () => {
    try { await setReading(key, true); } catch (e) { toast(e.message, 4000); return; }
    const now = LIB.data.papers.find((x) => x.key === key);
    if (now) now.reading = at;                   // (where it was, until the library is read again)
    shown();
  });
}

function readListSelect(row, preview) {
  $("#rl-rows").querySelectorAll(".fl-row.sel").forEach((x) => x.classList.remove("sel"));
  RL.sel = row?.dataset.key || null;
  if (!row) return;
  row.classList.add("sel");
  row.scrollIntoView({ block: "nearest" });
  if (preview) previewLibraryPaper(row.dataset.key);
}

function setupReadList() {
  const page = $("#readlist-page"), q = $("#rl-q");
  $("#btn-readlist").onclick = () => goPage(LIB.page === "reading-list" && state.jobId ? null : "reading-list");
  let typing;
  q.addEventListener("input", () => {
    RL.q = q.value;
    if (LIB.data) paintReadList();               // at once, by the titles and authors; then by the server's answer
    clearTimeout(typing);
    typing = setTimeout(readListSearch, 250);
  });
  q.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); q.value = RL.q = ""; RL.seq++; if (LIB.data) paintReadList(); q.blur(); }
    if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); q.blur(); readListSelect(page.querySelector(".fl-row"), false); }
  });
  page.addEventListener("click", (e) => {
    const h = e.target.closest(".fl-h[data-sort]");
    if (h) {
      const k = h.dataset.sort;
      RL.sort = RL.sort.key === k ? { key: k, dir: RL.sort.dir === "asc" ? "desc" : "asc" } : { key: k, dir: FL_FIRST[k] };
      try { localStorage.setItem("paper-map-reading-sort", JSON.stringify(RL.sort)); } catch { /* private */ }
      paintReadList();
      return;
    }
    const row = e.target.closest(".fl-row");
    if (!row) return;
    if (e.target.closest(".fl-bm")) readListRemove(row.dataset.key);
    else readListSelect(row, true);
  });
  page.addEventListener("dblclick", (e) => {
    const row = e.target.closest(".fl-row");
    if (row && !e.target.closest("button")) openLibraryPaper(row.dataset.key);
  });
  // the keyboard: arrows, Enter, and Ctrl+F (⌘F on a Mac) for the search
  document.addEventListener("keydown", (e) => {
    if (LIB.page !== "reading-list" || e.altKey) return;
    if (modKey(e) && !e.shiftKey && e.key.toLowerCase() === "f") { e.preventDefault(); q.focus(); q.select(); return; }
    if (e.ctrlKey || e.metaKey || e.target.closest?.("button, input, textarea, select, [contenteditable]")) return;
    const rows = [...page.querySelectorAll(".fl-row")], cur = rows.findIndex((r) => r.dataset.key === RL.sel);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = cur < 0 ? (e.key === "ArrowDown" ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, cur + (e.key === "ArrowDown" ? 1 : -1)));
      if (rows[i]) readListSelect(rows[i], $("#panel").classList.contains("open"));
    } else if (e.key === "Enter" && cur >= 0) { e.preventDefault(); openLibraryPaper(rows[cur].dataset.key); }
  });
}

function setupReading() {
  $("#btn-reading").onclick = toggleOpenPaperReading;
  setupReadList();
}
