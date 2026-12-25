// All notes: the notes of every paper of the library on one page: those on lines of text, those on a box
// around a figure or formula (with that part of the page as an image), and the paper notes. A click opens
// the paper at the note. Uses the globals of app.js, reader.js and library.js.
"use strict";

const ALLNOTES = {
  papers: null, run: 0, q: "",
  kind: (() => { try { const v = localStorage.getItem("paper-map-allnotes-kind"); return ["text", "box", "general"].includes(v) ? v : "all"; } catch { return "all"; } })(),
};

async function renderAllNotes() {
  const run = ++ALLNOTES.run;
  if (!ALLNOTES.papers) $("#an-body").innerHTML = `<p class="np-empty">Reading your notes…</p>`;
  // what was typed a moment ago is saved first
  await Promise.allSettled([flushNotes(), ...[...GEN.pending].map((m) => m.flush())]);
  let papers;
  try {
    const r = await fetch("/api/library-notes");
    if (!r.ok) throw new Error();
    papers = (await r.json()).papers;
  } catch {
    if (run === ALLNOTES.run) $("#an-body").innerHTML = `<p class="np-empty">Could not read the notes.</p>`;
    return;
  }
  if (run !== ALLNOTES.run) return;
  ALLNOTES.papers = papers;
  paintAllNotes();
}

// text with the searched words marked
function anMark(text, terms) {
  const t = String(text ?? "");
  if (!terms.length) return esc(t);
  const re = new RegExp(terms.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gi");
  let out = "", at = 0;
  for (const m of t.matchAll(re)) { out += esc(t.slice(at, m.index)) + `<mark>${esc(m[0])}</mark>`; at = m.index + m[0].length; }
  return out + esc(t.slice(at));
}

function paintAllNotes() {
  const { papers, kind } = ALLNOTES;
  $("#an-kind").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === kind));
  if (!papers) return;
  const terms = ALLNOTES.q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (...texts) => { const t = texts.join("\n").toLowerCase(); return terms.every((x) => t.includes(x)); };
  let count = 0;
  const html = [];
  for (const p of papers) {
    // every word must be in the note, or in the paper's title, conference or folder
    const about = [p.title, p.venue, p.year, p.folder].join(" ");
    const general = kind === "all" || kind === "general" ? p.general.filter((b) => has(b, about)) : [];
    const notes = kind === "general" ? [] : p.notes.filter((n) => (kind === "all" || (kind === "box") === !!n.box)
      && has(n.text, n.quote, READER.categories[noteColor(n.color).id], about));
    if (!general.length && !notes.length) continue;
    count += general.length + notes.length;
    html.push(`<section class="an-paper an-block" data-key="${esc(p.key)}">
      <div class="an-paper-head">${p.teaser ? `<button class="an-teaser" type="button" title="Open this paper"><img src="${teaserUrl(p)}" alt="" loading="lazy" draggable="false"></button>` : ""}
        <div class="an-head-text"><button class="an-title" type="button" title="Open this paper">${anMark(p.title, terms)}</button>${venueTag(p)}
        <span class="an-where">${esc(folderLabel(p.folder))}</span></div></div>`);
    // one block for the paper: its title and teaser, then all of its notes (a note's color is only the dot in front of it)
    if (general.length) {
      html.push(`<div class="an-general" title="Open the paper with its paper notes"><b>Paper notes</b>
        <ul>${general.map((b) => `<li>${anMark(b, terms)}</li>`).join("")}</ul></div>`);
    }
    for (const n of notes) {
      const c = noteColor(n.color), page = n.rects[0][0];
      const at = p.pages && page >= p.pages ? `Supp. page ${page - p.pages + 1}` : `Page ${page + 1}`;
      const cat = READER.categories[c.id];
      html.push(`<div class="an-note" data-n="${esc(n.id)}" title="Show in the paper" style="${noteColorVars(c)}">
        <span class="np-dot"${cat ? ` title="${esc(cat)}"` : ""}></span><div class="an-note-body">
        ${n.box ? noteRegionImg(n, `/api/library/${p.key}/region?p=${page}&${noteRegionQuery(n)}`) : `<div class="an-quote">${anMark(n.quote, terms)}</div>`}
        <div class="an-text"><span class="an-page">${esc(at)}</span>${anMark(n.text, terms)}</div></div></div>`);
    }
    html.push(`</section>`);
  }
  const shown = html.length > 0;
  $("#an-count").textContent = shown ? (count === 1 ? "1 note" : `${count} notes`) : "";
  $("#an-body").innerHTML = shown ? html.join("")
    : papers.length ? `<p class="np-empty">No notes found.</p>`
      : `<p class="np-empty">No notes yet. In a paper, select text to write a note about it, draw a box around a figure or formula with <b>Box note</b>, or write <b>Paper notes</b> on the paper as a whole.</p>`;
}

// open a paper, at a note if one is given
async function openNote(key, id) {
  READER.goNote = id ? { key, id } : null;
  await openLibraryPaper(key);
  showWaitingNote();                  // the paper was open already; else its notes show it when they are read
}

function setupAllNotes() {
  $("#btn-allnotes").addEventListener("click", () => goPage(LIB.page === "notes" && state.jobId ? null : "notes"));
  $("#an-kind").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    ALLNOTES.kind = b.dataset.v;
    try { localStorage.setItem("paper-map-allnotes-kind", ALLNOTES.kind); } catch { /* private */ }
    paintAllNotes();
  });
  $("#an-q").addEventListener("input", (e) => { ALLNOTES.q = e.target.value; paintAllNotes(); });
  $("#an-body").addEventListener("click", (e) => {
    if (String(window.getSelection() || "").trim()) return;            // text selected to copy it
    const key = e.target.closest(".an-paper")?.dataset.key;
    if (!key) return;
    const note = e.target.closest(".an-note");
    if (note) openNote(key, note.dataset.n);
    else if (e.target.closest(".an-title, .an-teaser")) openNote(key);
    else if (e.target.closest(".an-general")) {
      GENERAL.open = true;
      openNote(key).then(showGeneralPanel);
    }
  });
  // notes saved in another tab: shown here too, once they are on disk
  let t = 0;
  noteChannel?.addEventListener("message", (e) => {
    if (e.data?.type !== "notes" || LIB.page !== "notes") return;
    clearTimeout(t);
    t = setTimeout(renderAllNotes, 800);
  });
}
