// Find in the open paper (⌘F or Ctrl+F in the reader). The browser's own find sees only the pages that were scrolled
// near, and misses words split at the end of a line; this one reads the text of every page (the lines of the selectable
// text, see fillText in reader.js). Case, accents and ligatures don't matter, and a hyphen at a line's end is skipped.
// Every match is marked on the page, and Enter goes from one to the next, beginning at the part of the paper in view.
"use strict";

const FIND = { open: false, q: "", hits: [], at: -1, pages: null, job: null, run: 0 };      // hits: {n: page, rects: [[x0, y0, x1, y1]] in PDF points}
const findOn = () => readerOn() && !!state.paper && !LIB.page;

// letters without accents, small, ligatures taken apart, one kind of quotes and hyphens
const findPlain = (s) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2010-\u2015\u2212]/g, "-").toLowerCase();

// what was read belongs to this paper, with this supplementary material
const findKey = () => { const n = state.paper.pages.length; return `${state.jobId}:${n}:${suppVersion(n - 1)}`; };

// a page's text in one string of such letters; where[i]: [line, from, to], the characters that letter i comes from
function findPage(lines, n) {
  const pw = state.paper.pages[n][0], where = [], used = [];
  let text = "";
  for (const line of lines) {
    if (isLineNumber(line, pw)) continue;
    const l = used.push(line) - 1;
    let i = 0;
    for (const c of line[5]) {
      const end = i + c.length, x = c !== "\u00ad" ? findPlain(c) : line[5].slice(end).trim() ? "" : "-";      // (a soft hyphen)
      text += x;
      for (let k = 0; k < x.length; k++) where.push([l, i, end]);
      i = end;
    }
    text += "\n";
    where.push(null);
  }
  return { text, where, lines: used };
}

function findPattern(q) {
  const safe = (c) => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"), cs = [...findPlain(q).trim().replace(/\s+/g, " ")];
  return cs.map((c, i) => (c === " " ? "\\s+" : safe(c) + (c === "-" ? "\\s*" : cs[i + 1] && cs[i + 1] !== " " && cs[i + 1] !== "-" ? "(?:-\\s*\\n\\s*)?" : ""))).join("");
}

// the part of each line from one letter to another, as boxes on the page
function findRects(page, from, to) {
  const part = new Map();
  for (let i = from; i < to; i++) {
    const w = page.where[i];
    if (!w) continue;
    const p = part.get(w[0]);
    if (p) { p[0] = Math.min(p[0], w[1]); p[1] = Math.max(p[1], w[2]); } else part.set(w[0], [w[1], w[2]]);
  }
  return [...part].map(([l, [a, b]]) => {
    const [x0, y0, x1, y1, , text] = page.lines[l], all = textWidth(text) || 1, at = (i) => x0 + (textWidth(text.slice(0, i)) / all) * (x1 - x0);
    return [at(a), y0, at(b), y1];
  });
}

async function findRun(stay = false) {
  const run = ++FIND.run, job = findKey(), q = FIND.q = $("#find-q").value;
  if (!q.trim()) { FIND.hits = []; FIND.at = -1; findPaint(); return; }
  if (FIND.job !== job || !FIND.pages) {
    $("#find-n").textContent = "Reading…";
    const all = state.paper.pages.map((_, n) => n), pages = [];
    await Promise.all(Array.from({ length: 5 }, async () => {
      for (let n; (n = all.shift()) !== undefined && findKey() === job;) pages[n] = findPage(await pageText(n), n);
    }));
    if (findKey() !== job) return;
    FIND.job = job;
    FIND.pages = pages;
  }
  if (run !== FIND.run) return;
  const was = FIND.hits[FIND.at], hits = [], re = new RegExp(findPattern(q), "gu");
  FIND.pages.forEach((p, n) => {
    for (const m of p.text.matchAll(re)) if (m[0]) hits.push({ n, rects: findRects(p, m.index, m.index + m[0].length) });
  });
  FIND.hits = hits.filter((h) => h.rects.length);
  // the match it was at, when a letter was added to it; else the first one from the top of the window on
  const top = $("#reader").scrollTop / READER.zoom, y = (h) => READER.pageBoxes[h.n].y + h.rects[0][1] * READER.pageBoxes[h.n].scale;
  const same = was ? FIND.hits.findIndex((h) => h.n === was.n && Math.abs(h.rects[0][0] - was.rects[0][0]) < 2 && Math.abs(h.rects[0][1] - was.rects[0][1]) < 1) : -1;
  const next = FIND.hits.findIndex((h) => y(h) >= top);
  FIND.at = same >= 0 ? same : next >= 0 ? next : FIND.hits.length ? 0 : -1;
  findPaint();
  if (!stay) findShow();
}

// the marks on the pages (drawn anew when the reader was)
function findPaint() {
  const doc = $("#reader-doc"), n = FIND.hits.length;
  let layer = doc.querySelector(".r-finds");
  $("#find-n").textContent = !FIND.q.trim() ? "" : n ? `${FIND.at + 1} of ${n}` : "No match";
  $("#find-bar").classList.toggle("none", !!FIND.q.trim() && !n);
  $("#find-prev").disabled = $("#find-next").disabled = !n;
  if (!FIND.open || !n) { layer?.remove(); return; }
  if (!layer) { layer = document.createElement("div"); layer.className = "r-finds"; doc.appendChild(layer); }
  layer.innerHTML = FIND.hits.map((h, i) => {
    const b = READER.pageBoxes[h.n], s = b.scale;
    return h.rects.map(([x0, y0, x1, y1]) => `<i data-h="${i}"${i === FIND.at ? ` class="on"` : ""} style="left:${(b.x + x0 * s - 1).toFixed(1)}px;top:${(b.y + y0 * s).toFixed(1)}px;width:${((x1 - x0) * s + 2).toFixed(1)}px;height:${((y1 - y0) * s).toFixed(1)}px"></i>`).join("");
  }).join("");
}

// scroll to the match it is at, if it is not well in view
function findShow() {
  const el = $("#reader-doc").querySelector(".r-finds .on"), root = $("#reader");
  if (!el) return;
  const r = el.getBoundingClientRect(), w = root.getBoundingClientRect(), right = $("#panel").classList.contains("open") ? w.right - 430 : w.right;
  if (r.top < w.top + 70 || r.bottom > w.bottom - 60) root.scrollTop += r.top - w.top - root.clientHeight * 0.35;
  if (r.left < w.left + 10 || r.right > right - 10) root.scrollLeft += (r.left + r.right) / 2 - (w.left + right) / 2;
}

function findStep(by) {
  const n = FIND.hits.length;
  if (!n) return;
  const layer = $("#reader-doc").querySelector(".r-finds");
  layer?.querySelectorAll(".on").forEach((x) => x.classList.remove("on"));
  FIND.at = (FIND.at + by + n) % n;
  layer?.querySelectorAll(`[data-h="${FIND.at}"]`).forEach((x) => x.classList.add("on"));
  $("#find-n").textContent = `${FIND.at + 1} of ${n}`;
  findShow();
}

function findOpen() {
  const picked = String(getSelection() || "").replace(/\s+/g, " ").trim(), q = $("#find-q");
  FIND.open = true;
  $("#find-bar").hidden = false;
  if (picked && picked.length <= 80 && !document.activeElement?.matches("input, textarea")) q.value = picked;
  q.focus();
  q.select();
  if (q.value) findRun(true);
}
function findClose() {
  if (!FIND.open) return;
  FIND.open = false;
  FIND.run++;
  FIND.hits = [];
  FIND.at = -1;
  $("#find-bar").hidden = true;
  $("#find-q").blur();
  findPaint();
}

// called when the reader was drawn anew: another size, or another paper (the same words are looked for in it)
function findRedraw() {
  if (!FIND.open) return;
  if (FIND.job === findKey()) findPaint();
  else { FIND.hits = []; FIND.at = -1; findRun(true); }
}

function setupFind() {
  let t = 0;
  const q = $("#find-q"), soon = () => { clearTimeout(t); t = 0; };
  q.addEventListener("input", () => { soon(); t = setTimeout(() => { t = 0; findRun(); }, 120); });
  $("#find-prev").onclick = () => findStep(-1);
  $("#find-next").onclick = () => findStep(1);
  $("#find-close").onclick = findClose;
  addEventListener("keydown", (e) => {
    const key = e.key.toLowerCase();
    if (modKey(e) && !e.altKey && !e.shiftKey && key === "f" && findOn()) { e.preventDefault(); e.stopPropagation(); findOpen(); return; }
    if (!FIND.open || !findOn()) return;
    if (modKey(e) && !e.altKey && key === "g") { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return; }
    if (e.key === "Escape" && (e.target === q || !e.target.matches?.("input, textarea"))) { e.preventDefault(); e.stopPropagation(); findClose(); return; }
    if (e.target !== q) return;
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      if (t) { soon(); findRun(); } else findStep(e.shiftKey ? -1 : 1);       // (typed just now: not looked for yet)
    }
  }, true);
}
