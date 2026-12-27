// Reading list: a bookmark on a paper. Set from a library card or its preview, from the reader's top
// bar (the open paper) and from a cited paper's side panel (which saves it to the library first).
// The library's "Reading list" filter shows only those papers (list and grid).

const BOOKMARK_SVG = `<svg class="bm" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4.2-6.5 4.2v-16a1 1 0 0 1 1-1z"/></svg>`;

function readingLabel(on) {
  return `${BOOKMARK_SVG}<span>${on ? "On reading list" : "Reading list"}</span>`;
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

// ---- the library: the filter
LIB.readingOnly = (() => { try { return localStorage.getItem("paper-map-lib-reading") === "1"; } catch { return false; } })();

function paintReadingFilter() {
  const b = $("#lib-reading");
  if (!b) return;
  const n = (LIB.data?.papers || []).filter((p) => p.reading).length;
  b.classList.toggle("on", LIB.readingOnly);
  b.innerHTML = `${BOOKMARK_SVG}<span>Reading list</span><span class="lib-reading-n">${n}</span>`;
  b.hidden = isCanvasView() || isLabView();      // the map and the test views always show the whole library
}

function setupReading() {
  $("#btn-reading").onclick = toggleOpenPaperReading;
  $("#lib-reading").onclick = () => {
    LIB.readingOnly = !LIB.readingOnly;
    try { localStorage.setItem("paper-map-lib-reading", LIB.readingOnly ? "1" : "0"); } catch { /* private */ }
    renderLibrary();
  };
}
