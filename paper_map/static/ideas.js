// The Ideas page (#ideas): notes of your own, not on a paper. A list on the left (search, newest change
// first), the open idea in the middle: a title and a page written like in Notion (ideas-md.js; kept as
// Markdown), saved as you type. On the right your notes and papers, to drag into the idea: a box note comes
// as its image, a note on text as a quote, a paper as a link to it. Kept in the library folder (one file per
// idea, see ideas.py), so they sync to your other computers; the list is read again now and then, and an
// idea changed there shows here (unless you are writing in it).

const IDEAS = { list: [], open: null, q: "", dirty: false, saving: null, timer: 0, poll: 0 };
const IDEA_SAVE_MS = 600;

async function renderIdeas() {
  if (!IDEAS.list.length) $("#ideas-list").innerHTML = `<p class="np-empty">Reading your ideas…</p>`;
  await ideasLoad();
  if (IDEAS.open == null || !IDEAS.list.some((i) => i.id === IDEAS.open)) {
    let last = null;
    try { last = localStorage.getItem("paper-map-idea"); } catch { /* private */ }
    IDEAS.open = IDEAS.list.some((i) => i.id === last) ? last : IDEAS.list[0]?.id ?? null;
  }
  paintIdeas();
  paintIdea();
  paintIdeaPanel();
  if (IDEAP.open) ideaPanelLoad();                 // (notes written meanwhile)
  clearInterval(IDEAS.poll);
  IDEAS.poll = setInterval(() => { if (LIB.page === "ideas" && !document.hidden) ideasRefresh(); else if (LIB.page !== "ideas") clearInterval(IDEAS.poll); }, 15000);
}

async function ideasLoad() {
  try {
    const d = await (await fetch("/api/ideas")).json();
    IDEAS.list = d.ideas || [];
    return true;
  } catch {
    if (!IDEAS.list.length) $("#ideas-list").innerHTML = `<p class="np-empty">Could not read your ideas.</p>`;
    return false;
  }
}

// read again (changes from another computer, synced into the folder): the open idea follows, unless it
// has changes not saved yet
async function ideasRefresh() {
  const before = IDEAS.list.find((i) => i.id === IDEAS.open);
  if (!(await ideasLoad())) return;
  const now = IDEAS.list.find((i) => i.id === IDEAS.open);
  if (IDEAS.open && !now && !IDEAS.dirty) IDEAS.open = IDEAS.list[0]?.id ?? null;
  paintIdeas();
  if (!IDEAS.dirty && !IDEAS.saving && (!now || !before || now.modified !== before.modified)) paintIdea();
}

const ideaLines = (i) => mdPlain(i.text).split("\n").map((x) => x.trim()).filter(Boolean);
const ideaTitle = (i) => i.title.trim() || (ideaLines(i)[0] || "").slice(0, 80) || "Untitled idea";
function ideaWhen(t) {
  if (!t) return "";
  const d = new Date(t * 1000), now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

function paintIdeas() {
  const words = IDEAS.q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = IDEAS.list.filter((i) => words.every((w) => (i.title + "\n" + mdPlain(i.text)).toLowerCase().includes(w)));
  $("#ideas-count").textContent = IDEAS.list.length ? `${IDEAS.list.length} idea${IDEAS.list.length === 1 ? "" : "s"}` : "";
  if (!IDEAS.list.length) {
    $("#ideas-list").innerHTML = `<p class="np-empty">No ideas yet. Start one with “New idea”: it is saved in your library folder as you type, and syncs with it.</p>`;
    return;
  }
  if (!shown.length) { $("#ideas-list").innerHTML = `<p class="np-empty">No idea contains “${esc(IDEAS.q)}”.</p>`; return; }
  $("#ideas-list").innerHTML = shown.map((i) => {
    const body = (i.title.trim() ? ideaLines(i) : ideaLines(i).slice(1)).join(" · ").replace(/\s+/g, " ").trim();
    return `<button class="idea-item${i.id === IDEAS.open ? " on" : ""}" data-id="${esc(i.id)}">
      <span class="idea-it">${esc(ideaTitle(i))}</span>
      <span class="idea-is"><span class="idea-iw">${esc(ideaWhen(i.modified))}</span>${esc(body.slice(0, 140))}</span>
    </button>`;
  }).join("");
}

function paintIdea() {
  const i = IDEAS.list.find((x) => x.id === IDEAS.open);
  const ed = $("#idea-editor");
  ed.hidden = !i;
  $("#idea-none").hidden = !!i || !IDEAS.list.length;
  if (!i) return;
  try { localStorage.setItem("paper-map-idea", i.id); } catch { /* private */ }
  $("#idea-title").value = i.title;
  const doc = $("#idea-doc");
  if (IDEA_HIST.id === i.id) ideaHistFlush(doc);   // (typing not in the history yet: kept first)
  doc.innerHTML = mdToHtml(i.text);
  ideaHistLoad(i.id, doc, i.text);
  doc.classList.toggle("empty", ideaEmpty(doc));
  ed.dataset.id = i.id;
  ideaStatus(i.modified ? `Saved · ${ideaWhen(i.modified)}` : "");
}

const ideaStatus = (t) => { $("#idea-status").textContent = t; };
function ideaChanged() {
  IDEAS.dirty = true;
  ideaStatus("Editing…");
  const i = IDEAS.list.find((x) => x.id === IDEAS.open);
  if (i) { i.title = $("#idea-title").value; i.text = htmlToMd($("#idea-doc")); }
  paintIdeasSoon();
  clearTimeout(IDEAS.timer);
  IDEAS.timer = setTimeout(ideaSave, IDEA_SAVE_MS);
}
let ideasPaintT = 0;
const paintIdeasSoon = () => { clearTimeout(ideasPaintT); ideasPaintT = setTimeout(paintIdeas, 250); };

async function ideaSave() {
  clearTimeout(IDEAS.timer);
  if (!IDEAS.dirty) return;
  if (IDEAS.saving) { await IDEAS.saving; return ideaSave(); }
  const id = IDEAS.open, i = IDEAS.list.find((x) => x.id === id);
  if (!i) return;
  IDEAS.dirty = false;
  ideaStatus("Saving…");
  const run = (async () => {
    try {
      const r = await fetch(`/api/ideas/${encodeURIComponent(id)}`, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: i.title, text: i.text, base: i.base ?? i.modified }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      if (d.copy) {                  // changed on another computer meanwhile: both are kept
        Object.assign(i, d.other);
        IDEAS.list.unshift(d.idea);
        if (IDEAS.open === id) { IDEAS.open = d.idea.id; }
        toast("This idea was changed on another computer meanwhile. Both are kept: yours is the new idea at the top.", 7000);
        paintIdeas(); if (!IDEAS.dirty) paintIdea();
        return;
      }
      i.modified = d.idea.modified; i.base = d.idea.modified;
      if (IDEAS.open === id && !IDEAS.dirty) ideaStatus(`Saved · ${ideaWhen(i.modified)}`);
      IDEAS.list.sort((a, b) => (b.modified || 0) - (a.modified || 0));
      paintIdeasSoon();
    } catch (e) {
      IDEAS.dirty = true;
      ideaStatus(`Not saved: ${e.message}`);
      clearTimeout(IDEAS.timer);
      IDEAS.timer = setTimeout(ideaSave, 5000);             // (tried again)
    }
  })();
  IDEAS.saving = run;
  await run;
  IDEAS.saving = null;
}

async function ideaNew() {
  await ideaSave();
  try {
    const r = await fetch("/api/ideas", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const d = await r.json();
    if (!r.ok) throw new Error(d.detail || r.statusText);
    IDEAS.list.unshift(d.idea);
    IDEAS.open = d.idea.id;
    IDEAS.q = ""; $("#ideas-q").value = "";
    paintIdeas(); paintIdea();
    $("#idea-title").focus();
  } catch (e) { toast(`Could not start an idea: ${e.message}`, 4000); }
}

async function ideaDelete() {
  const i = IDEAS.list.find((x) => x.id === IDEAS.open);
  if (!i) return;
  if (!confirm(`Delete the idea “${ideaTitle(i)}”?\n\nIt is moved to .paper-map/ideas/.trash in your library folder.`)) return;
  clearTimeout(IDEAS.timer);
  IDEAS.dirty = false;
  try {
    const r = await fetch(`/api/ideas/${encodeURIComponent(i.id)}`, { method: "DELETE" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
    const k = IDEAS.list.indexOf(i);
    IDEAS.list.splice(k, 1);
    IDEAS.open = (IDEAS.list[k] || IDEAS.list[k - 1])?.id ?? null;
    paintIdeas(); paintIdea();
  } catch (e) { toast(`Could not delete it: ${e.message}`, 4000); }
}

function setupIdeas() {
  $("#btn-ideas").addEventListener("click", () => goPage(LIB.page === "ideas" && state.jobId ? null : "ideas"));
  $("#ideas-new").onclick = ideaNew;
  $("#idea-none-new").onclick = ideaNew;
  $("#idea-delete").onclick = ideaDelete;
  $("#idea-title").addEventListener("input", ideaChanged);
  setupIdeaEditor($("#idea-doc"), ideaChanged);
  $("#idea-title").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || (e.key === "ArrowDown")) {
      e.preventDefault();
      const doc = $("#idea-doc"), r = document.createRange();
      doc.focus();
      r.setStart(doc.firstElementChild || doc, 0);
      getSelection().removeAllRanges(); getSelection().addRange(r);
    }
  });
  for (const el of [$("#idea-title"), $("#idea-doc")]) el.addEventListener("blur", () => ideaSave());
  setupIdeaPanel();
  $("#ideas-list").addEventListener("click", async (e) => {
    const b = e.target.closest(".idea-item");
    if (!b || b.dataset.id === IDEAS.open) return;
    await ideaSave();
    IDEAS.open = b.dataset.id;
    paintIdeas(); paintIdea();
  });
  let t = 0;
  $("#ideas-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { IDEAS.q = e.target.value.trim(); paintIdeas(); }, 120); });
  addEventListener("beforeunload", () => {             // (written in the last moment: sent on the way out)
    const i = IDEAS.list.find((x) => x.id === IDEAS.open);
    if (IDEAS.dirty && i) fetch(`/api/ideas/${encodeURIComponent(i.id)}`, { method: "PUT", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: i.title, text: i.text, base: i.base ?? i.modified }) });
  });
}

// ---------------------------------------------------------------------------- notes and papers to drag in
const IDEAP = { tab: "notes", q: "", notes: null, open: (() => { try { return localStorage.getItem("paper-map-idea-panel") !== "0"; } catch { return true; } })() };
const IDEA_DRAG = "application/x-paperlib-idea";

async function ideaPanelLoad() {
  try {
    const [n, l] = await Promise.all([
      fetch("/api/library-notes").then((r) => r.json()),
      LIB.data ? null : fetch("/api/library").then((r) => r.json()),
    ]);
    IDEAP.notes = n.papers || [];
    if (l) LIB.data = l;
  } catch { IDEAP.notes = IDEAP.notes || []; }
  paintIdeaPanel();
}

function paintIdeaPanel() {
  $("#ideas-page").classList.toggle("panel-off", !IDEAP.open);
  $("#idea-panel-btn").classList.toggle("on", IDEAP.open);
  if (!IDEAP.open) return;
  $("#ip-tabs").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === IDEAP.tab));
  const box = $("#ip-list");
  const words = IDEAP.q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (...t) => { const x = t.join("\n").toLowerCase(); return words.every((w) => x.includes(w)); };
  if (IDEAP.tab === "papers") {
    const ps = (LIB.data?.papers || []).filter((p) => has(p.title, (p.authors || []).join(" "), p.venue, p.year))
      .sort((a, b) => (b.opened || b.added || 0) - (a.opened || a.added || 0)).slice(0, 120);
    box.innerHTML = ps.length ? ps.map((p) => `<div class="ip-paper" draggable="true" data-drag="paper" data-key="${esc(p.key)}" title="Drag into the idea: a link to this paper">
        <div class="ip-pimg">${p.teaser ? `<img src="${teaserUrl(p)}" alt="" loading="lazy" draggable="false">` : ""}</div>
        <div class="ip-pt">${venueTag(p)}<span>${esc(p.title)}</span></div></div>`).join("")
      : `<p class="ip-empty">${LIB.data ? "No paper found." : "Reading your library…"}</p>`;
    return;
  }
  if (!IDEAP.notes) { box.innerHTML = `<p class="ip-empty">Reading your notes…</p>`; return; }
  const html = [];
  for (const p of IDEAP.notes) {
    const about = [p.title, p.venue, p.year].join(" ");
    const notes = p.notes.filter((n) => has(n.text, n.quote, about));
    const general = p.general.filter((b) => has(b, about));
    if (!notes.length && !general.length) continue;
    html.push(`<section class="ip-group" data-key="${esc(p.key)}">
      <div class="ip-head" draggable="true" data-drag="paper" data-key="${esc(p.key)}" title="Drag into the idea: a link to this paper">${esc(p.title)}</div>`);
    for (const n of notes) {
      const page = n.rects[0][0];
      const src = n.box ? `/api/library/${p.key}/region?p=${page}&${noteRegionQuery(n)}` : "";
      html.push(`<div class="ip-note${n.box ? " box" : ""}" draggable="true" data-drag="${n.box ? "box" : "text"}" data-key="${esc(p.key)}" data-n="${esc(n.id)}" title="Drag into the idea">
        ${n.box ? `<img src="${esc(themedSrc(src))}" alt="" loading="lazy" draggable="false">` : `<div class="ip-quote">${esc(n.quote || "")}</div>`}
        ${n.text ? `<div class="ip-text">${esc(n.text)}</div>` : ""}</div>`);
    }
    if (general.length) {
      html.push(`<div class="ip-note general" draggable="true" data-drag="general" data-key="${esc(p.key)}" title="Drag into the idea: the paper notes as a list">
        <b>Paper notes</b><ul>${general.map((b) => `<li>${esc(b)}</li>`).join("")}</ul></div>`);
    }
    html.push(`</section>`);
  }
  box.innerHTML = html.join("") || `<p class="ip-empty">${IDEAP.notes.length ? "No note found." : "No notes yet: notes you write in papers show here, to drag into your ideas."}</p>`;
}

// what a dragged note or paper becomes in the idea
function ideaDropHtml(d) {
  const lib = (k) => LIB.data?.papers.find((p) => p.key === k) || IDEAP.notes?.find((p) => p.key === k);
  const p = lib(d.key) || {}, title = p.title || "paper";
  const np = IDEAP.notes?.find((x) => x.key === d.key);
  if (d.kind === "paper") return { inline: ideaChip(title, d.key) + "&nbsp;" };
  if (d.kind === "general") {
    return { block: `<ul>${(np?.general || []).map((b) => `<li>${esc(b)}</li>`).join("")}</ul><p>— ${ideaChip(title, d.key)}</p>` };
  }
  const n = np?.notes.find((x) => x.id === d.n);
  if (!n) return null;
  const page = n.rects[0][0] + 1;
  if (d.kind === "box") return { block: ideaFigure(`/api/library/${d.key}/region?p=${page - 1}&${noteRegionQuery(n)}`, n.text || "", d.key, title, page, 0, n.id) };
  return { block: `<blockquote>${esc(n.quote || "")}<br>— ${ideaChip(`${title}, p. ${page}`, d.key, n.id)}</blockquote>${n.text ? `<p>${esc(n.text)}</p>` : ""}` };
}

function setupIdeaPanel() {
  $("#idea-panel-btn").onclick = () => {
    IDEAP.open = !IDEAP.open;
    try { localStorage.setItem("paper-map-idea-panel", IDEAP.open ? "1" : "0"); } catch { /* private */ }
    paintIdeaPanel();
    if (IDEAP.open && !IDEAP.notes) ideaPanelLoad();
  };
  $("#ip-tabs").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { IDEAP.tab = b.dataset.v; paintIdeaPanel(); } });
  let t = 0;
  $("#ip-q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { IDEAP.q = e.target.value.trim(); paintIdeaPanel(); }, 120); });
  $("#ip-list").addEventListener("dragstart", (e) => {
    const el = e.target.closest("[data-drag]");
    if (!el) return;
    e.dataTransfer.setData(IDEA_DRAG, JSON.stringify({ kind: el.dataset.drag, key: el.dataset.key, n: el.dataset.n }));
    e.dataTransfer.setData("text/plain", el.textContent.trim().slice(0, 200));
    e.dataTransfer.effectAllowed = "copy";
    $("#idea-doc").classList.add("drop-ready");
  });
  $("#ip-list").addEventListener("dragend", () => { $("#idea-doc").classList.remove("drop-ready"); ideaDropMark(null); });

  // the drop: a block (image, quote, list) goes between the blocks of the idea, where the line shows; a
  // link to a paper goes where the caret is put
  const doc = $("#idea-doc");
  const isOurs = (e) => [...(e.dataTransfer?.types || [])].includes(IDEA_DRAG);
  const blockAt = (y) => {
    const kids = [...doc.children];
    for (const k of kids) { const r = k.getBoundingClientRect(); if (y < r.top + r.height / 2) return { el: k, before: true }; }
    return { el: kids.at(-1), before: false };
  };
  doc.addEventListener("dragover", (e) => {
    if (!isOurs(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    ideaDropMark(blockAt(e.clientY));
  });
  doc.addEventListener("dragleave", (e) => { if (!doc.contains(e.relatedTarget)) ideaDropMark(null); });
  doc.addEventListener("drop", (e) => {
    if (!isOurs(e)) return;
    e.preventDefault();
    ideaDropMark(null);
    doc.classList.remove("drop-ready");
    let d;
    try { d = JSON.parse(e.dataTransfer.getData(IDEA_DRAG)); } catch { return; }
    const out = ideaDropHtml(d);
    if (!out) return;
    if (!IDEAS.open) return;
    ideaHistFlush(doc);
    if (out.inline) {
      const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      const sel = getSelection();
      if (r && doc.contains(r.startContainer)) { sel.removeAllRanges(); sel.addRange(r); } else { doc.focus(); }
      document.execCommand("insertHTML", false, out.inline);
    } else {
      const at = blockAt(e.clientY);
      const tmp = document.createElement("div");
      tmp.innerHTML = out.block;
      const nodes = [...tmp.childNodes];
      const empty = at.el && at.el.tagName === "P" && !at.el.textContent.trim() && !at.el.querySelector("img,a");
      if (!at.el) nodes.forEach((n) => doc.appendChild(n));
      else if (empty) { nodes.forEach((n) => doc.insertBefore(n, at.el)); at.el.remove(); }
      else if (at.before) nodes.forEach((n) => doc.insertBefore(n, at.el));
      else { let ref = at.el; nodes.forEach((n) => { ref.after(n); ref = n; }); }
    }
    ideaEnsureBlocks(doc);
    doc.classList.toggle("empty", ideaEmpty(doc));
    ideaChanged();
    ideaHistRecord(doc, true);
  });
}

function ideaDropMark(at) {
  const doc = $("#idea-doc");
  doc.querySelectorAll(".drop-before,.drop-after").forEach((x) => x.classList.remove("drop-before", "drop-after"));
  if (at?.el) at.el.classList.add(at.before ? "drop-before" : "drop-after");
}

// a click on an image: the paper opened at its box. (An image put in before images knew their note: the note
// found by the part of the page the image shows. A note deleted since: the paper alone.)
async function ideaOpenFigure(fig) {
  const key = fig.dataset.key;
  let note = fig.dataset.note;
  if (!note) {
    if (!IDEAP.notes) await ideaPanelLoad();
    const q = new URLSearchParams(fig.dataset.src.split("?")[1] || "");
    const same = (a, b) => Math.abs(a - +b) < 0.05;
    const n = IDEAP.notes?.find((p) => p.key === key)?.notes.find((x) => {
      const [pg, x0, y0, x1, y1] = x.rects[0] || [];
      return x.box && pg === +q.get("p") && same(x0, q.get("x0")) && same(y0, q.get("y0")) && same(x1, q.get("x1")) && same(y1, q.get("y1"));
    });
    note = n?.id;
  } else if (IDEAP.notes && !IDEAP.notes.find((p) => p.key === key)?.notes.some((x) => x.id === note)) note = null;
  if (note) openNote(key, note); else openLibraryPaper(key);
}
