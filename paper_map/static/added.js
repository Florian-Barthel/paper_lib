// A paper just added to the library: a card in the top right for a few seconds, with its teaser, title,
// authors and folder (read by the server in the background, so the card fills in as they come), and a button
// to open it. Several added at once: a card each, the newest on top; past four, the oldest go.

const ADDED = { cards: [] };
const ADDED_SHOW = 9000;            // ms a card stays once its title is known (paused while the pointer is on it)
const ADDED_MAX = 4;

function showAdded(key, opts = {}) {
  if (!key) return;
  let box = $("#added-cards");
  if (!box) { box = document.createElement("div"); box.id = "added-cards"; document.body.appendChild(box); }
  const old = ADDED.cards.find((c) => c.key === key);
  if (old) old.close();
  const el = document.createElement("div");
  el.className = "added-card";
  el.innerHTML = `<div class="added-thumb loading"></div>
    <div class="added-body">
      <div class="added-h">${opts.nopdf ? "Added to your library, without its PDF" : "Added to your library"}<span class="added-where"></span></div>
      <div class="added-title">${esc(opts.title || "Reading its title…")}</div>
      <div class="added-meta"></div>
      <div class="added-acts">${opts.nopdf ? "" : `<button class="btn primary added-open">Open</button>`}<button class="btn added-show">Show in library</button></div>
    </div>
    <button class="added-x" title="Close">×</button>
    <div class="added-time"><i></i></div>`;
  box.prepend(el);
  const c = { key, el, left: ADDED_SHOW, ready: false, hover: false, t0: 0, tries: 0, timer: 0, poll: 0 };
  ADDED.cards.unshift(c);
  while (ADDED.cards.length > ADDED_MAX) ADDED.cards[ADDED.cards.length - 1].close();
  requestAnimationFrame(() => el.classList.add("in"));

  const bar = el.querySelector(".added-time i");
  const tick = () => {                       // the time left, as a bar along the bottom
    if (!c.ready || c.hover) { bar.style.width = (c.left / ADDED_SHOW) * 100 + "%"; return; }
    c.left -= 100;
    bar.style.width = Math.max(0, (c.left / ADDED_SHOW) * 100) + "%";
    if (c.left <= 0) c.close();
  };
  c.timer = setInterval(tick, 100);
  c.close = () => {
    clearInterval(c.timer); clearTimeout(c.poll);
    ADDED.cards = ADDED.cards.filter((x) => x !== c);
    el.classList.remove("in");
    el.classList.add("out");
    setTimeout(() => el.remove(), 250);
  };
  el.addEventListener("mouseenter", () => { c.hover = true; });
  el.addEventListener("mouseleave", () => { c.hover = false; c.left = Math.max(c.left, 2500); });
  el.querySelector(".added-x").onclick = () => c.close();
  el.querySelector(".added-open")?.addEventListener("click", () => { c.close(); openLibraryPaper(key); });
  el.querySelector(".added-show").onclick = () => { c.close(); showKnownPaper(key, false); };

  // what the server knows of it, again until its title and teaser are read (or about half a minute)
  const fill = async () => {
    let p = null;
    try { const r = await fetch(`/api/library/${encodeURIComponent(key)}/card`); if (r.ok) p = await r.json(); } catch { /* again */ }
    if (!el.isConnected) return;
    c.tries++;
    if (p) {
      const fresh = p.meta || !p.busy;
      if (p.title && (fresh || !opts.title)) el.querySelector(".added-title").textContent = p.title;
      el.querySelector(".added-title").title = p.title || "";
      const au = p.authors || [];
      el.querySelector(".added-meta").textContent = [au.length ? au.slice(0, 3).join(", ") + (au.length > 3 ? " et al." : "") : "", [p.venue, p.year].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
      el.querySelector(".added-where").textContent = ` · ${p.folder ? p.folder.split("/").pop() : "Unsorted"}`;
      const th = el.querySelector(".added-thumb");
      if (p.teaser && !th.querySelector("img")) {
        const img = new Image();
        img.onload = () => { th.classList.remove("loading"); th.appendChild(img); };
        img.src = teaserUrl(p) + "-c" + c.tries;
      } else if (!p.teaser && !p.busy) th.classList.remove("loading");
      if (p.title && !String(p.title).toLowerCase().endsWith(".pdf") && !c.ready) c.ready = true;
      if (!p.busy && (p.teaser || p.nopdf || c.tries > 3)) { th.classList.remove("loading"); c.ready = true; }
      if (c.ready && (p.meta || p.nopdf || c.tries > 14)) return;       // (authors and venue come a little later)
    }
    if (c.tries >= 25) { c.ready = true; el.querySelector(".added-thumb").classList.remove("loading"); return; }
    c.poll = setTimeout(fill, c.tries < 4 ? 700 : 1500);
  };
  fill();
}
