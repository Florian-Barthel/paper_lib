// General notes: notes on a paper as a whole (no text line in the paper), kept as one list of bullet
// points per paper. The same editor is used in the reader (the "Paper notes" panel) and in the side panel
// (a paper of the library, or a cited paper). Each editor loads and saves one paper's notes by itself:
//   mountGeneralNotes(box, { url: async (write) => "/api/.../general" | null }, onCount)
// `url(true)` is asked when something is to be saved (a cited paper is put into the library then).
const GEN = { pending: new Set() };      // editors with changes not saved yet

function mountGeneralNotes(box, src, onCount) {
  // m.bullets always ends with an empty one: the line to write the next note on
  // m.base: the notes as last loaded or saved; what was added elsewhere since then is kept (see _save_general in server.py)
  const m = { bullets: [""], base: [], loaded: false, dirty: false, timer: 0, url: null, chain: Promise.resolve() };
  box.classList.add("gn");
  box.innerHTML = `<ul class="gn-bullets"><li class="gn-wait">Loading…</li></ul>`;
  const ul = box.querySelector(".gn-bullets");
  const count = () => m.bullets.filter((b) => b.trim()).length;
  const fit = (ta) => { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + "px"; };
  m.fit = () => ul.querySelectorAll("textarea").forEach(fit);
  m.focus = () => ul.querySelector("li:last-child textarea")?.focus();
  let wide = 0;                    // drawn while hidden, the lines have no height: measured again once they are seen
  new ResizeObserver(() => { if (ul.clientWidth !== wide) { wide = ul.clientWidth; if (wide) m.fit(); } }).observe(ul);

  async function send() {
    if (!m.dirty) return;
    m.dirty = false;
    const bullets = m.bullets.map((b) => b.trim()).filter(Boolean);
    const body = JSON.stringify({ bullets, base: m.base });
    try {
      m.url = await src.url(true);
      if (!m.url) throw new Error("no place to save");
      const r = await fetch(m.url, { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: body.length < 60000 });
      if (!r.ok) throw new Error(r.statusText);
      m.base = bullets;
      src.saved?.(count());
    } catch {
      m.dirty = true;
      toast("Could not save the notes.", 3000);
    }
    if (!m.dirty) GEN.pending.delete(m);
  }
  m.flush = () => {
    clearTimeout(m.timer);
    m.chain = m.chain.then(send);
    return m.chain;
  };
  function changed() {
    if (!m.loaded) return;
    m.dirty = true;
    GEN.pending.add(m);
    clearTimeout(m.timer);
    m.timer = setTimeout(m.flush, 500);
    onCount?.(count());
  }

  const li = (text) => {
    const el = document.createElement("li");
    el.innerHTML = `<textarea rows="1" spellcheck="true"></textarea><button class="gn-del" type="button" tabindex="-1" title="Delete this note" aria-label="Delete this note">×</button>`;
    el.querySelector("textarea").value = text;
    return el;
  };
  function render(focus) {                       // focus: {i, caret}
    if (m.bullets[m.bullets.length - 1] !== "") m.bullets.push("");
    ul.replaceChildren(...m.bullets.map(li));
    ul.querySelector("li:last-child textarea").placeholder = m.bullets.length > 1 ? "Add a note…" : "Write a note…";
    m.fit();
    if (focus) {
      const ta = ul.children[focus.i]?.querySelector("textarea");
      if (ta) { ta.focus(); ta.setSelectionRange(focus.caret ?? ta.value.length, focus.caret ?? ta.value.length); }
    }
  }
  const indexOf = (el) => [...ul.children].indexOf(el.closest("li"));

  ul.addEventListener("input", (e) => {
    const ta = e.target, i = indexOf(ta);
    if (i < 0) return;
    m.bullets[i] = ta.value;
    fit(ta);
    if (i === m.bullets.length - 1 && ta.value) {          // writing on the last line: a new empty one below it
      m.bullets.push("");
      const next = li("");
      ul.appendChild(next);
      ta.placeholder = "";
      next.querySelector("textarea").placeholder = "Add a note…";
      fit(next.querySelector("textarea"));
    }
    changed();
  });
  ul.addEventListener("keydown", (e) => {
    const ta = e.target, i = indexOf(ta);
    if (i < 0) return;
    if (e.key === "Escape") { e.stopPropagation(); ta.blur(); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {         // a new bullet; the text after the caret moves into it
      e.preventDefault();
      if (!ta.value && i === m.bullets.length - 1) return;           // the empty line at the end is already a new one
      const at = ta.selectionStart;
      m.bullets.splice(i, 1, ta.value.slice(0, at), ta.value.slice(at));
      render({ i: i + 1, caret: 0 });
      changed();
    } else if (e.key === "Backspace" && ta.selectionStart === 0 && ta.selectionEnd === 0 && i > 0) {   // joins with the bullet above
      e.preventDefault();
      const prev = m.bullets[i - 1];
      m.bullets.splice(i - 1, 2, prev + ta.value);
      render({ i: i - 1, caret: prev.length });
      changed();
    }
  });
  ul.addEventListener("paste", (e) => {                               // pasted lines become bullets
    const ta = e.target, i = indexOf(ta);
    const text = e.clipboardData?.getData("text") || "";
    if (i < 0 || !/\r?\n/.test(text.trim())) return;
    e.preventDefault();
    const lines = text.split(/\r?\n/).map((l) => l.replace(/^\s*(?:[-*•–]|\d+[.)])\s+/, "").trim()).filter(Boolean);
    const before = ta.value.slice(0, ta.selectionStart), after = ta.value.slice(ta.selectionEnd);
    lines[0] = before + lines[0];
    lines[lines.length - 1] += after;
    m.bullets.splice(i, 1, ...lines);
    render({ i: i + lines.length - 1, caret: lines[lines.length - 1].length - after.length });
    changed();
  });
  ul.addEventListener("click", (e) => {
    const del = e.target.closest(".gn-del"), i = del ? indexOf(del) : -1;
    if (i < 0) return;
    m.bullets.splice(i, 1);
    render();
    changed();
  });
  ul.addEventListener("focusout", (e) => {                            // leaving the list: no empty lines but the last
    if (ul.contains(e.relatedTarget)) return;
    setTimeout(() => {
      if (ul.contains(document.activeElement)) return;
      const keep = m.bullets.filter((b, i) => b.trim() || i === m.bullets.length - 1);
      if (keep.length !== m.bullets.length) { m.bullets = keep; render(); }
    }, 0);
  });

  m.reload = async () => {
    m.loaded = false;
    await Promise.all([...GEN.pending].filter((x) => x !== m).map((x) => x.flush()));   // another editor's changes first
    let bullets = [];
    try {
      m.url = await src.url(false);
      if (m.url) {
        const r = await fetch(m.url);
        if (!r.ok) throw new Error(r.statusText);
        bullets = (await r.json()).bullets || [];
      }
    } catch {                                   // not loaded: nothing can be typed over what is saved
      ul.innerHTML = `<li class="gn-wait">Could not read the notes.</li>`;
      return;
    }
    m.bullets = bullets.map(String);
    m.base = m.bullets.map((b) => b.trim()).filter(Boolean);
    m.loaded = true;
    render();
    onCount?.(count());
  };
  // notes that came from Zotero: shown unless something is being typed here (then they are when it is opened next)
  m.refresh = () => { if (m.loaded && !m.dirty && !ul.contains(document.activeElement)) m.reload(); };
  box.gnEditor = m;
  m.reload();
  return m;
}

addEventListener("pagehide", () => { for (const m of GEN.pending) m.flush(); });

// ---- the "Paper notes" panel of the reader: the general notes of the open paper
const GENERAL = { editor: null, job: null, open: (() => { try { return localStorage.getItem("paper-map-general-open") === "1"; } catch { return false; } })() };

function generalForJob() {
  const job = state.jobId;
  if (GENERAL.job === job && GENERAL.editor) return;
  GENERAL.job = job;
  paintGeneralCount(null);
  GENERAL.editor = mountGeneralNotes($("#general-body"), {
    url: async () => `/api/jobs/${job}/general`,
    saved: (n) => { if (n && job === state.jobId) $("#btn-save-paper").hidden = true; },     // saving a note puts the paper in the library
  }, (n) => { if (GENERAL.job === job) paintGeneralCount(n); });
  showGeneralPanel();
}

function paintGeneralCount(n) {
  const b = $("#btn-general");
  b.querySelector(".gn-count").textContent = n ? ` (${n})` : "";
}

function showGeneralPanel() {
  $("#general-panel").hidden = !(GENERAL.open && state.paper);
  $("#btn-general").classList.toggle("on", GENERAL.open);
  if (!$("#general-panel").hidden && GENERAL.linksJob !== state.jobId) {
    GENERAL.linksJob = state.jobId;
    mountPaperLinks($("#general-links"), `/api/jobs/${state.jobId}/links`, ({ p, y }) => { if (!readerOn()) setMode("reader"); jumpTo(p, y); });
  }
  if (!$("#general-panel").hidden) { GENERAL.editor?.fit(); if (GENERAL.focusNext) GENERAL.editor?.focus(); }
  GENERAL.focusNext = false;
}

function setupGeneralPanel() {
  $("#btn-general").addEventListener("click", () => {
    GENERAL.open = !GENERAL.open;
    GENERAL.focusNext = GENERAL.open;
    try { localStorage.setItem("paper-map-general-open", GENERAL.open ? "1" : "0"); } catch { /* private */ }
    showGeneralPanel();
  });
  $("#general-close").addEventListener("click", () => { GENERAL.open = false; try { localStorage.setItem("paper-map-general-open", "0"); } catch { /* private */ } showGeneralPanel(); });
}
