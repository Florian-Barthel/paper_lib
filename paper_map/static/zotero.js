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

// ---------------------------------------------------------------------------- in step with Zotero (zotero_sync.py)
// diff: what differs (/api/zotero/compare); at: the state it was read in; going: rows being settled; ask: the button of a
// whole group that waits for a second click; open: the unfolded parts; hidden: also list the rows left as they are
const ZSYNC = { s: null, got: null, changed: null, notes: null, timer: 0, busy: false, error: "",
  diff: null, at: "", reading: false, going: new Set(), ask: "", open: new Set(), hidden: false };
// what to do in Zotero first (the names are the ones in its settings; the switch counts at once, without a restart)
const zsAllow = () => `<p class="zo-sum"><b>One switch in Zotero is needed first</b></p>
  <ol class="zs-steps">
    <li>In Zotero, open the settings: ${IS_MAC ? "<b>Zotero › Settings…</b> in the menu bar, or <kbd>⌘</kbd> <kbd>,</kbd>" : "<b>Edit › Settings</b>"}</li>
    <li>Choose <b>Advanced</b> on the left.</li>
    <li>Under <b>Miscellaneous</b>, at the top, tick this box:
      <span class="zs-tick"><i>✓</i>Allow other applications on this computer to communicate with Zotero</span></li>
    <li>Come back here. This page notices it by itself.</li>
  </ol>`;

async function loadSync() {
  clearTimeout(ZSYNC.timer);
  // while the settings show it: every 2 seconds; else only to show what came from Zotero, if it is on
  const near = LIB.page === "settings";
  try {
    const s = ZSYNC.busy ? null : await zoteroApi(`/api/zotero/sync${near ? "?check=1" : ""}`);
    if (s && !ZSYNC.busy) syncIs(s);
  } catch { /* again */ }
  clearTimeout(ZSYNC.timer);
  if (near || !ZSYNC.s || ZSYNC.s.on) ZSYNC.timer = setTimeout(loadSync, document.hidden ? 60000 : near ? 2000 : 15000);
}

function syncIs(s) {
  const news = ZSYNC.got != null && s.got > ZSYNC.got ? s.keys.slice(-(s.got - ZSYNC.got)) : [];
  const moved = ZSYNC.changed != null && s.changed > ZSYNC.changed;
  ZSYNC.s = s; ZSYNC.got = s.got; ZSYNC.changed = s.changed;
  const noted = ZSYNC.notes != null && s.notes > ZSYNC.notes ? s.noted.slice(-(s.notes - ZSYNC.notes)) : [];
  ZSYNC.notes = s.notes;
  if (noted.length) showNewNotes(noted);
  if (news.length) {
    if (news.length <= 3) news.forEach((k) => showAdded(k));
    else toast(`${news.length} new papers from Zotero.`, 5000);
  }
  if (news.length || moved || noted.length) libraryChanged();
  if (LIB.page === "settings") paintSync();
}

// notes and highlights came from Zotero: shown where these papers are open
function showNewNotes(keys) {
  if (keys.includes(state.paper?.key)) { refreshNotes(); GENERAL.editor?.refresh(); }
  if (keys.includes(LIB.previewKey)) $("#lib-general")?.gnEditor?.refresh();
  if (LIB.page === "notes" && !document.activeElement?.closest?.("textarea, input, [contenteditable]")) renderAllNotes();
}

// a part of the block is only drawn anew when it changed (not under a click), and stays where it was scrolled to
function zsPut(id, html) {
  const box = $(id);
  if (box.dataset.html === html) return;
  const at = [...box.querySelectorAll("[data-scroll]")].map((x) => [x.dataset.scroll, x.scrollTop]);
  const had = box.contains(document.activeElement) ? document.activeElement : null;
  const focus = had && [...had.attributes].filter((a) => a.name.startsWith("data-")).map((a) => `[${a.name}="${CSS.escape(a.value)}"]`).join("");
  box.innerHTML = html;
  box.dataset.html = html;
  at.forEach(([k, y]) => { const x = box.querySelector(`[data-scroll="${k}"]`); if (x) x.scrollTop = y; });
  if (focus) box.querySelector(focus)?.focus({ preventScroll: true });
}

const zsBtn = (what, text, main) => `<button class="btn${main ? " primary" : ""}" data-zs="${what}"${ZSYNC.busy ? " disabled" : ""}>${text}</button>`;

function paintSync() {
  const s = ZSYNC.s;
  if (!s) return;
  const counts = [s.sent ? `${zoCount(s.sent, "paper")} sent to Zotero` : "", s.got ? `${zoCount(s.got, "paper")} came from Zotero` : "",
    s.wrote ? `${zoCount(s.wrote, "note")} sent` : ""].filter(Boolean).join(" · ");
  let html;
  if (s.state === "asking" || ZSYNC.busy === "on") {
    html = `<p class="zo-sum">Zotero is asking for your permission: choose <b>Always Allow</b> in its window.</p>`;
  } else {
    const hint = { ready: "Zotero is ready. When you turn the sync on, Zotero asks for your permission: choose <b>Always Allow</b> there.",
      closed: s.on ? "Zotero is not open. The sync goes on when you open it." : "Open Zotero first, then turn the sync on.",
      denied: `${esc(s.text)} Choose “Always Allow” when it asks.` }[s.state] || esc(s.text || "");
    const line = !s.on ? hint : s.state === "ok" ? (s.jobs ? `Working on your choices: ${s.jobs} to go` : s.left ? `Sending papers to Zotero: ${s.left} to go` : "The sync is on") + (counts ? ` · ${counts}` : "")
      : s.state === "off" ? "Looking at Zotero…" : hint;
    html = `${s.state === "disabled" ? zsAllow() : line ? `<p class="zo-sum">${line}</p>` : ""}
      <div class="st-row">${!s.on && s.state === "disabled" ? `<span class="zs-wait">Waiting for the switch in Zotero…</span>` : s.on ? (s.state === "denied" ? zsBtn("on", "Ask Zotero again", true) : "") + zsBtn("off", "Turn the sync off") : zsBtn("on", "Turn the sync on…", true)}</div>`;
    if (s.failed.length) {
      html += `<p class="zo-sum">${zoCount(s.failed.length, "change")} could not be made yet:</p>
        <ul class="zo-done">${s.failed.slice(0, 10).map((f) => `<li>${esc(f.title)} (${esc(f.why)})</li>`).join("")}</ul>`;
    }
  }
  if (ZSYNC.error) html += `<p class="zo-sum" role="alert">${esc(ZSYNC.error)}</p>`;
  zsPut("#zs-box", html);
  zsPut("#zs-opts", s.on ? zsOptions(s) : "");
  zsPut("#zs-diff", s.on ? zsDiff(s) : "");
  // what differs is read anew when something was synced
  const at = [s.on, s.sent, s.got, s.changed, s.done, s.backup, s.wrote].join();
  if (s.on && s.state === "ok" && s.last && !s.jobs && !s.left && !ZSYNC.reading && !ZSYNC.busy && (!ZSYNC.diff || ZSYNC.at !== at)) zsCompare(at);
}

async function zsCompare(at = ZSYNC.at) {
  ZSYNC.reading = true;
  try {
    ZSYNC.diff = await zoteroApi("/api/zotero/compare");
    ZSYNC.going.clear();
  } catch (e) { ZSYNC.error = e.message; }
  ZSYNC.at = at;                              // (also after an error: not again and again)
  ZSYNC.reading = false;
  if (LIB.page === "settings") paintSync();
}

// ---- what goes over by itself
function zsOptions(s) {
  const tick = (o, label) => `<input type="checkbox" data-opt="${o}" aria-label="${label}"${s.opts[o] ? " checked" : ""}${ZSYNC.busy ? " disabled" : ""}>`;
  const rows = [["New papers", "send", "get"], ["Moved papers, renamed folders", "moves_send", "moves_get"], ["Notes and highlights", "notes_send", "notes"], ["Links to your PDFs", "links", ""]];
  const n = ZSYNC.diff?.notes, most = n && [n.marks ? zoCount(n.marks, "highlight") : "", n.lines ? zoCount(n.lines, "line of your paper notes", "lines of your paper notes") : "",
    n.edits ? zoCount(n.edits, "note you changed here", "notes you changed here") : ""].filter(Boolean);
  const all = most?.length ? `${most.length > 1 ? `${most.slice(0, -1).join(", ")} and ${most.at(-1)}` : most[0]} on ${zoCount(n.papers, "paper")}` : "";
  const ask = ZSYNC.ask === "notes_send" ? `<div class="zs-sure zs-ask"><span>${all ? `Zotero gets ${all} now.` : ""} From now on, what you write, change or delete
      ${s.opts.notes ? "in Paper Lib or Zotero is changed in the other one, too" : "here is changed in Zotero, too"}. Notes you delete here go into Zotero's bin. Zotero's database is copied first.</span>
      <button class="btn primary" data-notes="1">Yes, share my notes with Zotero</button><button class="btn" data-notes="">Cancel</button></div>` : "";
  const tree = ZSYNC.diff?.tree, off = tree?.filter((f) => f.off && !f.up).length;
  return `<h4>What is synced</h4>
    <table class="zs-opts"><tr><th></th><th>To Zotero</th><th>To Paper Lib</th></tr>
      ${rows.map(([t, a, b]) => `<tr><td>${t}</td><td>${a ? tick(a, `${t}, to Zotero`) : "–"}</td><td>${b ? tick(b, `${t}, to Paper Lib`) : "–"}</td></tr>`).join("")}</table>
    ${ask}${n?.left && s.opts.notes_send ? `<p>${zoCount(n.left, "highlight")} can't go to Zotero, since it doesn't have that PDF on this computer.</p>` : ""}
    <p>What you add or move while a switch is off stays as it is when you turn it on again; you find it under Differences.
      Notes and links are caught up on. Without links to your PDFs, papers go to Zotero without a PDF.</p>
    ${tree ? `<details data-part="tree"${ZSYNC.open.has("tree") ? " open" : ""}><summary>Folders <span class="n">${off ? `${off} left out` : "all are synced"}</span></summary>
      <p>Nothing goes over by itself in a folder without a tick, or in the folders inside it.</p>
      <div class="zo-tree" data-scroll="tree"><div class="zs-head"><span>Papers here</span><span>in Zotero</span></div>
      ${tree.map((f) => `<label style="padding-left:${8 + f.depth * 20}px"><input type="checkbox" data-folder="${esc(f.id)}"${f.off ? "" : " checked"}${f.up || ZSYNC.busy ? " disabled" : ""}><span class="zs-name">${f.id ? esc(f.name) : "<i>In no folder</i>"}</span><span class="n">${f.here || "–"}</span><span class="n">${f.there || "–"}</span></label>`).join("")}</div></details>` : ""}`;
}

// ---- the differences: per kind, what it is, and what can be done about it [act, for one, for all, "are you sure"]
const zsFolder = (f) => (f ? esc(f.split("/").join(" › ")) : "no folder");
const ZS_GROUPS = [
  ["here", "Only in Paper Lib", "", [["send", "Send to Zotero", (n) => `Send ${n} to Zotero`]]],
  ["there", "Only in Zotero", "", [["take", "Add here", (n) => `Add ${n} here`]]],
  ["folder", "In different folders", "", [["there", "Move in Zotero", (n) => `Use the folders here for ${n}`, "They are then only in this one collection in Zotero."], ["here", "Move here", (n) => `Use Zotero's folders for ${n}`, "Folders that are missing here are made."]]],
  ["title", "Different titles", "", [["there", "Use Paper Lib's", (n) => `Use Paper Lib's for ${n}`], ["here", "Use Zotero's", (n) => `Use Zotero's for ${n}`, "The PDF files are renamed, too."]]],
  ["year", "Different years", "Often the year on arXiv and the year of the conference.", [["there", "Use Paper Lib's", (n) => `Use Paper Lib's for ${n}`], ["here", "Use Zotero's", (n) => `Use Zotero's for ${n}`]]],
  ["venue", "Different venues", "", [["there", "Use Paper Lib's", (n) => `Use Paper Lib's for ${n}`], ["here", "Use Zotero's", (n) => `Use Zotero's for ${n}`]]],
  ["pdf", "PDFs saved twice", `Zotero has its own copy of a PDF that is in your library folder. It can get a link to your file instead, highlights
    included; its copy goes into Zotero's bin, and the space is free once you empty that. Zotero's phone and tablet apps, and
    computers without this library folder, can't open these PDFs afterwards.`, [["replace", "Replace with a link", (n) => `Replace ${n} with links`, "Zotero's phone and tablet apps can't open them afterwards."]]],
  ["twice", "More than once in Zotero", "Zotero can merge them: choose “Duplicate Items” on the left in Zotero.", []],
];
const ZS_NOTES = { bin: "in Zotero's bin", gone: "deleted in Zotero", soon: "goes over by itself in a moment", connect: "Zotero has it, not matched yet", deleted: "you deleted it here" };
// whether a row can be settled this way: a venue or year that a side doesn't have can't be taken from it
const zsCan = (group, act, r) => !["title", "year", "venue"].includes(group) || !!r[act === "there" ? "here" : "there"];

function zsRow(group, acts, r) {
  const id = `${group}:${r.id}`, busy = ZSYNC.going.has(id);
  const val = (v) => (group === "folder" ? (Array.isArray(v) ? v.map(zsFolder).join(", ") || "no folder" : zsFolder(v)) : esc(v) || "none");
  const about = r.here !== undefined && r.there !== undefined
    ? `<span class="zs-two"><i>Paper Lib</i><b>${val(r.here)}</b><i>Zotero</i><b>${val(r.there)}</b></span>`
    : `<span class="zs-one">${[group === "pdf" ? inGB(r.bytes) : zsFolder(Array.isArray(r.there) ? r.there.join(", ") : r.here ?? r.there), ZS_NOTES[r.note] || ""].filter(Boolean).join(" · ")}</span>`;
  const one = (act, text) => `<button data-act="${act}" data-group="${group}" data-id="${esc(r.id)}">${text}</button>`;
  const links = [r.key ? `<a href="#" data-open="${esc(r.key)}">Open</a>` : "", r.item ? `<a href="zotero://select/library/items/${esc(r.item)}">Show in Zotero</a>` : ""].filter(Boolean).join("");
  return `<div class="zs-row${busy ? " busy" : ""}${r.ignored ? " off" : ""}"><div class="zs-what">${group === "title" ? "" : `<span class="zs-title">${esc(r.title)}</span>`}${about}</div>
    <div class="zs-acts">${busy ? "<span>In a moment…</span>" : `${r.ignored ? one("show", "List it again") : acts.filter(([a]) => zsCan(group, a, r)).map(([a, t]) => one(a, t)).join("")
      + (r.note === "deleted" ? one("bin", "Move to Zotero's bin") : "") + one("ignore", "Leave as it is")}${links}`}</div></div>`;
}

function zsDiff(s) {
  const d = ZSYNC.diff;
  if (!d) return s.state === "ok" ? `<h4>Differences</h4><p class="zs-wait">Comparing the two libraries…</p>` : "";
  let hidden = 0, html = "";
  for (const [group, name, text, acts] of ZS_GROUPS) {
    const all = d.groups[group], live = all.filter((r) => !r.ignored), rows = ZSYNC.hidden ? all : live;
    hidden += all.length - live.length;
    if (!rows.length) continue;
    const free = live.filter((r) => !ZSYNC.going.has(`${group}:${r.id}`));
    const size = group === "pdf" ? `, ${inGB(all.reduce((n, r) => n + r.bytes, 0))}` : "";
    const bulk = acts.map(([act, , label, sure]) => {
      const n = free.filter((r) => zsCan(group, act, r)).length, id = `${group}:${act}`;
      if (n < 2) return "";
      return ZSYNC.ask === id ? `<span class="zs-sure">${sure ? `${sure} ` : ""}<button class="btn primary" data-all="${id}" data-sure="1">Yes, ${label(n)[0].toLowerCase()}${label(n).slice(1)}</button><button class="btn" data-all="">Cancel</button></span>`
        : ZSYNC.ask.startsWith(`${group}:`) ? "" : `<button class="btn" data-all="${id}">${label(n)}</button>`;
    }).join("");
    html += `<details data-part="${group}"${ZSYNC.open.has(group) ? " open" : ""}><summary>${name} <span class="n">${live.length}${size}</span></summary>
      ${text ? `<p>${text}</p>` : ""}${bulk ? `<div class="st-row zs-bulk">${bulk}</div>` : ""}
      ${ZSYNC.open.has(group) ? `<div class="zs-list" data-scroll="${group}">${rows.map((r) => zsRow(group, acts, r)).join("")}</div>` : ""}</details>`;
  }
  const more = [d.left ? `${zoCount(d.left, "difference")} in folders that are left out ${d.left === 1 ? "is" : "are"} not listed.` : "",
    d.other ? `${zoCount(d.other, "other entry", "other entries")} in Zotero (web pages and the like) ${d.other === 1 ? "is" : "are"} not a paper.`.replace("are not a paper", "are not papers") : "",
    d.away ? `${zoCount(d.away, "PDF")} in Zotero ${d.away === 1 ? "is" : "are"} not downloaded on this computer, so ${d.away === 1 ? "it" : "they"} can't be compared.` : ""].filter(Boolean).join(" ");
  return `<h4>Differences</h4>
    <p class="zo-sum">Paper Lib has ${zoCount(d.papers, "paper")}, Zotero ${zoCount(d.entries, "entry", "entries")}. ${d.both} are in both, ${d.same} of them alike.</p>
    ${html || "<p>There is nothing to decide.</p>"}
    ${more ? `<p>${more}</p>` : ""}
    <div class="st-row">${zsBtn("compare", ZSYNC.reading ? "Comparing…" : "Compare again")}${hidden ? `<button class="zo-all" data-zs="hidden">${ZSYNC.hidden ? "Hide" : "Show"} ${hidden} left as ${hidden === 1 ? "it is" : "they are"}</button>` : ""}</div>
    ${s.backup ? `<p>Before larger changes in Zotero, its database is copied. The latest copy: <code>${esc(s.backup)}</code></p>` : ""}`;
}

async function zsDo(busy, path, body) {
  ZSYNC.busy = busy; ZSYNC.error = "";
  paintSync();
  let ok = true;
  try { ZSYNC.s = await zoteroApi(path, body); } catch (e) { ZSYNC.error = e.message; ok = false; }
  ZSYNC.busy = false;
  return ok;
}

async function doSync(what) {
  if (what === "hidden") { ZSYNC.hidden = !ZSYNC.hidden; paintSync(); return; }
  if (what === "compare") { if (!ZSYNC.reading) { ZSYNC.error = ""; const run = zsCompare(); paintSync(); await run; } return; }
  await zsDo(what, "/api/zotero/sync", { do: what });
  ZSYNC.diff = null;
  paintSync();
  loadSync();
}

async function zsSettle(group, act, ids) {
  const quiet = act === "ignore" || act === "show";
  if (!quiet) ids.forEach((x) => ZSYNC.going.add(`${group}:${x}`));
  ZSYNC.ask = "";
  const ok = await zsDo("settle", "/api/zotero/settle", { group, act, ids });
  if (quiet && ok) ZSYNC.diff.groups[group].filter((r) => ids.includes(r.id)).forEach((r) => { r.ignored = act === "ignore"; });
  if (!ok) ids.forEach((x) => ZSYNC.going.delete(`${group}:${x}`));
  paintSync();
  loadSync();
}

function setupSync() {
  $("#zs-box").addEventListener("click", (e) => { const b = e.target.closest("[data-zs]"); if (b && !ZSYNC.busy) doSync(b.dataset.zs); });
  $("#zs-opts").addEventListener("change", async (e) => {
    const { opt, folder } = e.target.dataset, on = e.target.checked;
    if (opt === undefined && folder === undefined) return;
    ZSYNC.ask = opt === "notes_send" && on ? opt : "";
    if (ZSYNC.ask) { e.target.checked = false; paintSync(); return; }
    await zsDo("opts", "/api/zotero/sync", opt ? { opts: { [opt]: on } } : { folder, keep: on });
    if (folder !== undefined) await zsCompare();
    paintSync();
  });
  $("#zs-opts").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-notes]");
    if (!b || ZSYNC.busy) return;
    ZSYNC.ask = "";
    if (b.dataset.notes) await zsDo("opts", "/api/zotero/sync", { opts: { notes_send: true } });
    paintSync();
  });
  const diff = $("#zs-diff");
  diff.addEventListener("click", (e) => {
    const open = e.target.closest("[data-open]"), b = e.target.closest("button");
    if (open) { e.preventDefault(); openLibraryPaper(open.dataset.open); return; }
    if (!b || ZSYNC.busy) return;
    if (b.dataset.zs) doSync(b.dataset.zs);
    else if (b.dataset.act) zsSettle(b.dataset.group, b.dataset.act, [b.dataset.id]);
    else if (b.dataset.sure) {
      const [group, act] = b.dataset.all.split(":");
      zsSettle(group, act, ZSYNC.diff.groups[group].filter((r) => !r.ignored && zsCan(group, act, r) && !ZSYNC.going.has(`${group}:${r.id}`)).map((r) => r.id));
    } else if (b.dataset.all !== undefined) { ZSYNC.ask = b.dataset.all; paintSync(); }
  });
  // (the lists are only written when they are unfolded: there can be hundreds of rows)
  for (const box of [diff, $("#zs-opts")]) box.addEventListener("toggle", (e) => {
    const part = e.target.dataset.part;
    if (!part || ZSYNC.open.has(part) === e.target.open) return;
    ZSYNC.open[e.target.open ? "add" : "delete"](part);
    paintSync();
  }, true);
}

function setupZotero() {
  setupSync();
  loadSync();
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
