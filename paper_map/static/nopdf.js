// Papers saved without their PDF (a cited paper behind a paywall): the "No PDF" page lists them, to add each
// PDF when you have it (a button, or a PDF dropped on its row) or to look online again. A PDF that comes
// another way finds its paper by itself: one opened or added in the app, or put into the library folder by
// hand (recognised by the title on its first page). Uses the globals of app.js and library.js.
"use strict";

const NOPDF = { busy: new Set() };

const nopdfPapers = () => (LIB.data?.papers || []).filter((p) => p.nopdf);
const scholarUrl = (p) => `https://scholar.google.com/scholar?q=${encodeURIComponent(p.title || "")}`;

// the links to look for a paper's PDF yourself
function nopdfLinks(p) {
  return [`<a href="${scholarUrl(p)}" target="_blank" rel="noopener">Google Scholar ↗</a>`,
    p.doi ? `<a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener">DOI ↗</a>` : "",
    p.arxiv ? `<a href="https://arxiv.org/abs/${esc(p.arxiv)}" target="_blank" rel="noopener">arXiv ↗</a>` : ""].join("");
}

// the PDF of a waiting paper: chosen with a dialog (no file) or dropped
async function attachPdf(key, file = null) {
  if (!file) {
    const inp = Object.assign(document.createElement("input"), { type: "file", accept: "application/pdf,.pdf" });
    inp.onchange = () => inp.files[0] && attachPdf(key, inp.files[0]);
    inp.click();
    return;
  }
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") { toast("Please choose a PDF file.", 2500); return; }
  const p = (LIB.data?.papers || []).find((x) => x.key === key);
  toast(`Adding the PDF of “${p?.title || "the paper"}”…`);
  const fd = new FormData();
  fd.append("file", file);
  try {
    const r = await fetch(`/api/library/${key}/pdf`, { method: "POST", body: fd });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || r.statusText);
    toast(`The PDF of “${p?.title || "the paper"}” is in the library now.`, 3000);
    await nopdfDone(key, d.key);
  } catch (e) { toast(`Could not add the PDF: ${e.message}`, 5000); }
}

// look online again for a waiting paper's PDF; true if it was found
async function findPdfOnline(key, quiet = false) {
  NOPDF.busy.add(key);
  if (LIB.page === "nopdf") paintNoPdf();
  try {
    const r = await fetch(`/api/library/${key}/find-pdf`, { method: "POST" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || r.statusText);
    if (d.found) { await nopdfDone(key, d.key); return true; }
    if (!quiet) toast("No PDF found online. It may be behind a paywall: add the PDF yourself once you have it.", 5000);
  } catch (e) { if (!quiet) toast(e.message, 4000); }
  finally { NOPDF.busy.delete(key); if (LIB.page === "nopdf") paintNoPdf(); }
  return false;
}

// a waiting paper got its PDF (its key is now the PDF's): everything that shows it is drawn again
async function nopdfDone(oldKey, newKey) {
  await renderLibrary();
  if (LIB.previewKey === oldKey && !LIB.previewStack) previewLibraryPaper(newKey);
  if (LIB.page === "nopdf") paintNoPdf();
}

// the page
async function renderNoPdf() {
  if (!LIB.data) {
    $("#nopdf-body").innerHTML = `<p class="np-empty">Reading your library…</p>`;
    try { LIB.data = await (await fetch("/api/library")).json(); } catch { $("#nopdf-body").innerHTML = `<p class="np-empty">Could not read the library.</p>`; return; }
  } else {
    try { LIB.data = await (await fetch("/api/library")).json(); } catch { /* the known list */ }
  }
  paintNoPdf();
}

function paintNoPdf() {
  const list = nopdfPapers().sort((a, b) => (b.added || 0) - (a.added || 0));
  $("#nopdf-count").textContent = list.length ? `${list.length} paper${list.length === 1 ? "" : "s"}` : "";
  $("#nopdf-all").hidden = !list.length;
  $("#nopdf-all").disabled = NOPDF.busy.size > 0;
  if (!list.length) {
    $("#nopdf-body").innerHTML = `<p class="np-empty">Every paper in your library has its PDF. A cited paper whose PDF can't be found online (behind a paywall) is saved without it and waits here.</p>`;
    return;
  }
  $("#nopdf-body").innerHTML = list.map((p) => {
    const busy = NOPDF.busy.has(p.key);
    const meta = [authorLine(p.authors), p.year].filter(Boolean).join(" · ");
    return `<section class="nopdf-row" data-key="${esc(p.key)}">
      <div class="nopdf-img">${p.teaser ? `<img src="${teaserUrl(p)}" alt="" loading="lazy">` : `<span>No PDF</span>`}</div>
      <div class="nopdf-text">
        <div class="nopdf-title">${venueTag(p)}<button class="nopdf-name" title="Show it in the library">${esc(p.title)}</button></div>
        ${meta ? `<div class="nopdf-meta">${esc(meta)}</div>` : ""}
        <div class="nopdf-meta">${esc(p.folder ? p.folder.split("/").join(" / ") : "Unsorted")}${p.source ? ` · ${esc(p.source)}` : ""}</div>
        <div class="nopdf-links">${nopdfLinks(p)}</div>
      </div>
      <div class="nopdf-acts">
        <button class="btn primary nopdf-add" title="Choose the PDF (or drop it on this row)">Add PDF…</button>
        <button class="btn nopdf-find"${busy ? " disabled" : ""} title="Look for a PDF online again (arXiv, Semantic Scholar, …)">${busy ? "Looking…" : "Look online"}</button>
      </div>
    </section>`;
  }).join("");
}

function setupNoPdf() {
  $("#st-nopdf").onclick = () => goPage("nopdf");
  $("#nopdf-all").onclick = async () => {
    const keys = nopdfPapers().map((p) => p.key);
    let found = 0;
    for (const k of keys) if (await findPdfOnline(k, true)) found++;
    toast(found ? `Found ${found} of ${keys.length} PDFs online.` : "No PDF found online. Add them yourself once you have them.", 4000);
  };
  const body = $("#nopdf-body");
  body.addEventListener("click", (e) => {
    const row = e.target.closest(".nopdf-row");
    if (!row) return;
    const key = row.dataset.key;
    if (e.target.closest(".nopdf-add")) attachPdf(key);
    else if (e.target.closest(".nopdf-find")) findPdfOnline(key);
    else if (e.target.closest(".nopdf-name, .nopdf-img")) { goPage("library"); setTimeout(() => showKnownPaperQuiet(key), 300); }
  });
  // a PDF dropped on a row is that paper's
  body.addEventListener("dragover", (e) => {
    const row = e.target.closest(".nopdf-row");
    if (!row || ![...(e.dataTransfer?.types || [])].includes("Files")) return;
    e.preventDefault();
    e.stopPropagation();
    body.querySelectorAll(".nopdf-row.drop").forEach((r) => r !== row && r.classList.remove("drop"));
    row.classList.add("drop");
  });
  body.addEventListener("dragleave", (e) => { const row = e.target.closest(".nopdf-row"); if (row && !row.contains(e.relatedTarget)) row.classList.remove("drop"); });
  body.addEventListener("drop", (e) => {
    const row = e.target.closest(".nopdf-row");
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    row.classList.remove("drop");
    const f = e.dataTransfer.files[0];
    if (f) attachPdf(row.dataset.key, f);
  });
}

// the library with this paper's preview open (without the "already in your library" message)
function showKnownPaperQuiet(key) {
  if (LIB.data?.papers.some((p) => p.key === key)) previewLibraryPaper(key);
}

// (in the settings: how many papers wait for their PDF)
async function paintNoPdfButton() {
  const out = $("#st-nopdf-n");
  if (!out) return;
  if (!LIB.data && LIB.page === "settings") {
    try { LIB.data = await (await fetch("/api/library")).json(); } catch { return; }
  }
  if (!LIB.data) return;
  const n = nopdfPapers().length;
  out.textContent = n ? `${n} paper${n === 1 ? "" : "s"} waiting for a PDF` : "Every paper has its PDF.";
}
