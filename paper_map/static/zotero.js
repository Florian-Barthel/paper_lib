// Import from Zotero, in the settings: what is in the Zotero library on this computer, its collections to choose
// from, and the import's progress (it runs in the server, see zotero.py; this page can be left meanwhile).
// Uses the globals of app.js and library.js.
"use strict";

const ZOT = { data: null, off: new Set(), into: "Zotero", notes: true, missing: true, timer: 0, watching: false };
const ZOT_LOOSE = "0";                // "in no collection"
const zoCount = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

async function zoteroApi(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.detail || r.statusText);
  return d;
}

// read the Zotero library (of a folder, or the one found here) and show what can be imported
async function zoteroLoad(dir = "") {
  $("#zo-open").disabled = true;
  $("#zo-status").textContent = "Reading your Zotero library…";
  try {
    const d = await zoteroApi(`/api/zotero?dir=${encodeURIComponent(dir)}`);
    ZOT.data = d;
    ZOT.off = new Set();
    if (d.found) ZOT.into = LIB.settings?.papers ? "Zotero" : "";      // beside the folders there are, or as the library itself
    $("#zo-status").textContent = "";
    paintZotero();
  } catch (e) {
    $("#zo-status").textContent = e.message;
    if (!ZOT.data) { ZOT.data = { found: false }; paintZotero(); }
  } finally { $("#zo-open").disabled = false; }
}

// the collections as a tree, each with how many papers are in it itself
function zoteroTree() {
  const { collections, papers } = ZOT.data, n = {};
  for (const p of papers) for (const c of p.c) n[c] = (n[c] || 0) + 1;
  const out = [];
  const walk = (parent, depth) => collections.filter((c) => c.parent === parent).sort((a, b) => a.name.localeCompare(b.name))
    .forEach((c) => { out.push({ ...c, depth, n: n[c.id] || 0 }); walk(c.id, depth + 1); });
  walk("", 0);
  if (n[ZOT_LOOSE]) out.push({ id: ZOT_LOOSE, name: "In no collection", parent: "", depth: 0, n: n[ZOT_LOOSE] });
  return out;
}

function paintZotero() {
  const box = $("#zo-box"), d = ZOT.data;
  box.hidden = false;
  const where = `<div class="st-row"><input class="zo-dir" spellcheck="false" placeholder="Zotero's data folder" value="${esc(d.dir || "")}">
    <button class="btn" data-zo="browse">Browse…</button><button class="btn" data-zo="read">Read</button></div>`;
  if (!d.found) {
    box.innerHTML = `<p>No Zotero library was found on this computer. Choose Zotero's data folder: the one with the file
      <code>zotero.sqlite</code> (in Zotero: Settings, Advanced, Files and Folders).</p>${where}`;
    return;
  }
  box.innerHTML = `${where}
    <div class="st-row"><span class="st-field">Collections</span><button class="zo-all" data-zo="all">All</button><button class="zo-all" data-zo="none">None</button></div>
    <div class="zo-tree">${zoteroTree().map((c) => `<label style="padding-left:${8 + c.depth * 20}px"><input type="checkbox" data-c="${esc(c.id)}"${ZOT.off.has(c.id) ? "" : " checked"}>${esc(c.name)}<span class="n">${c.n || ""}</span></label>`).join("")}</div>
    <div class="st-row"><span class="st-field">Put the folders</span><div class="seg" id="zo-into">
      <button data-v="Zotero"${ZOT.into ? ' class="on"' : ""}>In a folder “Zotero”</button><button data-v=""${ZOT.into ? "" : ' class="on"'}>At the top of the library</button></div></div>
    <label class="st-check"><input type="checkbox" data-o="notes"${ZOT.notes ? " checked" : ""}><span>Notes and highlights</span></label>
    <label class="st-check"><input type="checkbox" data-o="missing"${ZOT.missing ? " checked" : ""}><span class="zo-missing"></span></label>
    <p class="zo-sum"></p>
    <div class="st-row"><button class="btn primary" data-zo="start"></button></div>`;
  sumZotero();
}

// what the choice comes to
function sumZotero() {
  const box = $("#zo-box"), on = ZOT.data.papers.filter((p) => p.c.some((c) => !ZOT.off.has(c)));
  const have = on.filter((p) => p.have).length, gone = on.filter((p) => !p.have && !p.pdf).length;
  const fresh = on.length - have - (ZOT.missing ? 0 : gone), notes = on.reduce((s, p) => s + p.notes, 0);
  box.querySelector(".zo-missing").textContent = `Papers whose PDF isn't on this computer (${gone}): look for it online, and save the ones not found without a PDF`;
  box.querySelector(".zo-sum").textContent = [`${zoCount(on.length, "paper")} chosen`, have ? `${have} already in your library` : "",
    notes && ZOT.notes ? zoCount(notes, "note or highlight", "notes and highlights") : ""].filter(Boolean).join(" · ");
  const go = box.querySelector("[data-zo=start]");
  go.textContent = fresh || !have ? `Import ${zoCount(fresh, "paper")}` : "Import their notes";
  go.disabled = !on.length || !(fresh || (have && ZOT.notes));
}

// ---- the import itself
async function startZotero() {
  const ids = [...ZOT.data.collections.map((c) => c.id), ZOT_LOOSE].filter((c) => !ZOT.off.has(c));
  try {
    paintZoteroRun(await zoteroApi("/api/zotero/import", { dir: ZOT.data.dir, collections: ids, into: ZOT.into, notes: ZOT.notes, missing: ZOT.missing }));
    watchZotero();
  } catch (e) { $("#zo-status").textContent = e.message; }
}

function watchZotero() {
  if (ZOT.watching) return;
  ZOT.watching = true;
  const tick = async () => {
    let s = null;
    try { s = await zoteroApi("/api/zotero/import"); } catch { /* again */ }
    if (s) paintZoteroRun(s);
    if (s && !s.running) {
      ZOT.watching = false;
      LIB.data = null;                                  // read anew: the library has more papers now
      if (LIB.page === "library") renderLibrary();
      else if (LIB.page === "settings") paintNoPdfButton();
      if (LIB.page !== "settings") toast(s.error ? `The Zotero import stopped: ${s.error}` : `Zotero import finished: ${zoCount(s.new + s.online, "new paper")}.`, 5000);
      return;
    }
    setTimeout(tick, 700);
  };
  tick();
}

function paintZoteroRun(s) {
  const box = $("#zo-box");
  box.hidden = false;
  $("#zo-open").hidden = s.running;
  $("#zo-status").textContent = "";
  if (s.running) {
    const what = s.phase === "online" ? "Looking online for missing PDFs" : "Copying papers";
    box.innerHTML = `<p class="zo-sum">${what}: ${s.done} of ${s.total}${s.phase === "online" ? ` · ${s.online} found` : ""}</p>
      <div class="zo-bar"><i style="width:${s.total ? (100 * s.done) / s.total : 0}%"></i></div>
      <p class="zo-now">${esc(s.now || "")}</p>
      <div class="st-row"><button class="btn" data-zo="stop">Stop</button><span class="st-label">You can use the library meanwhile.</span></div>`;
    return;
  }
  const li = [`${zoCount(s.new + s.online, "paper")} added${s.online ? `, ${s.online} of them with a PDF found online` : ""}`,
    s.nopdf ? `${zoCount(s.nopdf, "paper")} saved without a PDF (see <a href="#nopdf">Papers without a PDF</a>)` : "",
    s.have ? `${zoCount(s.have, "paper")} already in your library, left where ${s.have === 1 ? "it is" : "they are"}` : "",
    s.twice ? `${zoCount(s.twice, "paper")} in Zotero more than once, added once` : "",
    s.notes ? `${zoCount(s.notes, "note or highlight", "notes and highlights")} added` : "",
    s.skipped ? `${zoCount(s.skipped, "paper")} without a PDF left out` : "",
    s.failed.length ? `${zoCount(s.failed.length, "paper")} could not be imported: ${s.failed.slice(0, 10).map((f) => `${esc(f.title)} (${esc(f.why)})`).join("; ")}` : ""].filter(Boolean);
  box.innerHTML = `<p class="zo-sum">${s.error ? `The import stopped: ${esc(s.error)}` : s.stopped ? "Stopped. Import again to continue; what is here already is not added twice." : "The import is done."}</p>
    <ul class="zo-done">${li.map((x) => `<li>${x}</li>`).join("")}</ul>`;
}

// the settings were opened: an import that is running shows its progress
async function zoteroResume() {
  if (ZOT.watching) return;
  try { const s = await zoteroApi("/api/zotero/import"); if (s.running) { paintZoteroRun(s); watchZotero(); } } catch { /* not running */ }
}

function setupZotero() {
  $("#zo-open").onclick = () => zoteroLoad();
  const box = $("#zo-box");
  box.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-zo]"), seg = e.target.closest("#zo-into button");
    if (seg) {
      ZOT.into = seg.dataset.v;
      box.querySelectorAll("#zo-into button").forEach((x) => x.classList.toggle("on", x === seg));
    }
    if (!b) return;
    const what = b.dataset.zo;
    if (what === "start") { b.disabled = true; startZotero(); }
    else if (what === "stop") { b.disabled = true; b.textContent = "Stopping…"; zoteroApi("/api/zotero/stop", {}).catch(() => {}); }
    else if (what === "read") zoteroLoad(box.querySelector(".zo-dir").value.trim());
    else if (what === "browse") {
      try {
        const d = await zoteroApi("/api/settings/browse", { initial: box.querySelector(".zo-dir").value });
        if (d.path) zoteroLoad(d.path);
      } catch (err) { $("#zo-status").textContent = err.message; }
    } else {
      ZOT.off = new Set(what === "none" ? [...ZOT.data.collections.map((c) => c.id), ZOT_LOOSE] : []);
      box.querySelectorAll("[data-c]").forEach((x) => { x.checked = what === "all"; });
      sumZotero();
    }
  });
  box.addEventListener("change", (e) => {
    const c = e.target.dataset.c, o = e.target.dataset.o, on = e.target.checked;
    if (o) ZOT[o] = on;
    if (c) {                                            // with the collections inside it
      const set = (id) => {
        ZOT.off[on ? "delete" : "add"](id);
        const x = box.querySelector(`[data-c="${CSS.escape(id)}"]`);
        if (x) x.checked = on;
        ZOT.data.collections.filter((k) => k.parent === id).forEach((k) => set(k.id));
      };
      set(c);
    }
    if (c || o) sumZotero();
  });
}
