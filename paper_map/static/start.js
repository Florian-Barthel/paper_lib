// The start page: Library, Notes, Ideas and Reading list, and below them the papers visited last (kept by the server, see
// history.py). Shown when the app is launched. The list alone is the History page (in the menu).
"use strict";

const START = { papers: null, shown: 12, seq: 0, opening: false };

// "just now", "25 min ago", "3 h ago", "yesterday", "Tuesday", "12 Dec"
function visitedWhen(t) {
  const d = new Date(t * 1000), now = new Date(), min = Math.floor((now - d) / 60000);
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86400000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (days < 1) return `${Math.floor(min / 60)} h ago`;
  if (days === 1) return "yesterday";
  if (days < 7) return d.toLocaleDateString("en", { weekday: "long" });
  return d.toLocaleDateString("en", { day: "numeric", month: "short", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

const startShown = () => LIB.page === "start" || LIB.page === "history";

async function renderStart() {
  $("#start-page").classList.toggle("history", LIB.page === "history");
  $("#start-title").textContent = LIB.page === "history" ? "History" : "Last visited";
  const seq = ++START.seq;
  if (START.papers) paintStart();                // at once from what is known, then read again
  let d;
  try {
    const r = await fetch("/api/history");
    if (!r.ok) throw new Error(r.statusText);
    d = await r.json();
  } catch {
    if (seq === START.seq && !START.papers) $("#start-list").innerHTML = `<p class="start-none">The list of visited papers could not be read.</p>`;
    return;
  }
  if (seq !== START.seq) return;
  START.papers = d.papers;
  paintStart();
}

function paintStart() {
  const ps = START.papers, list = $("#start-list");
  $("#start-clear").hidden = !ps.length;
  if (!ps.length) {
    list.innerHTML = `<p class="start-none">No papers visited yet. Open one from the library, or drop a PDF here to add it.</p>`;
    return;
  }
  list.innerHTML = ps.slice(0, START.shown).map((p) => {
    const names = p.authors || [];
    const by = names.length > 3 ? `${names[0]} et al.` : names.join(", ");
    const where = p.library ? (p.folder ? p.folder.split("/").join(" › ") : "") : "not in your library";
    return `<div class="start-row" data-key="${esc(p.key)}" role="button" tabindex="0" title="${esc(p.title)}">
      ${p.thumb ? `<img class="start-thumb" src="${esc(p.thumb)}" alt="" loading="lazy" draggable="false">` : `<span class="start-thumb none"></span>`}
      <div class="start-text">
        <div class="start-title">${esc(p.title)}</div>
        <div class="start-sub">${venueTag(p)}${[by, where].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join("")}${p.notes ? `<span>${p.notes} note${p.notes === 1 ? "" : "s"}</span>` : ""}</div>
      </div>
      <span class="start-when" title="${esc(new Date(p.at * 1000).toLocaleString())}">${visitedWhen(p.at)}</span>
      <button class="start-del" title="Take it off this list (the paper itself stays)" aria-label="Take off the list">×</button>
    </div>`;
  }).join("") + (ps.length > START.shown ? `<button class="btn start-more">Show more</button>` : "");
}

async function openVisited(key) {
  const p = START.papers?.find((x) => x.key === key);
  if (!p || START.opening) return;
  START.opening = true;
  startError("");
  toast(`Opening “${p.title}”…`);
  try {
    const r = await fetch(`/api/history/${key}/open`, { method: "POST" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.detail || r.statusText);
    toast("");
    if (!startShown()) return;                        // went somewhere else meanwhile
    if (d.id !== state.jobId) goToJob(d.id, p.title);
    else { if (!readerOn()) setMode("reader"); goPage(null); refreshOpenPaper(); }
  } catch (e) {
    toast("");
    startError(`Could not open “${p.title}”: ${e.message}`);
  } finally {
    START.opening = false;
  }
}

// a paper is on the screen: it goes to the top of the list
function noteVisit(job) {
  fetch(`/api/jobs/${job}/visit`, { method: "POST" }).catch(() => {});
}

function startError(msg) {
  const el = $("#start-error");
  el.textContent = msg;
  el.hidden = !msg;
}

// a paper that could not be shown: the History page instead, which says why
function paperFailed(msg) {
  resetPaper();
  $("#paper-info").hidden = true;
  $("#paper-title").textContent = "";
  NAV.instead("history");
  showPage("history");
  startError(msg);
}

function setupStart() {
  $("#start-page").addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) { goPage(go.dataset.go); return; }
    if (e.target.closest(".start-more")) { START.shown += 24; paintStart(); return; }
    const row = e.target.closest(".start-row");
    if (!row) return;
    if (e.target.closest(".start-del")) {
      START.seq++;                                     // (a list being read still has it)
      START.papers = START.papers.filter((p) => p.key !== row.dataset.key);
      paintStart();
      fetch(`/api/history/${row.dataset.key}`, { method: "DELETE" }).catch(() => {});
    } else openVisited(row.dataset.key);
  });
  $("#start-page").addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches(".start-row")) { e.preventDefault(); openVisited(e.target.dataset.key); }
  });
  $("#start-add").onclick = () => openStart();
  $("#start-clear").onclick = async () => {
    if (!confirm("Clear the list of visited papers?\n\nThe papers themselves and your notes stay.")) return;
    await fetch("/api/history", { method: "DELETE" }).catch(() => {});
    renderStart();
  };
  // back in this tab: papers may have been opened in another one
  document.addEventListener("visibilitychange", () => { if (!document.hidden && startShown()) renderStart(); });
}
