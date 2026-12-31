// The Map, folders "By size" (Appearance): the folders fill one large rectangle without gaps, like the research
// areas of the Overview: the one with the most papers at the top left, the smallest at the bottom right. The
// sub-folders fill their folder in the same way, below its own papers. Nothing is placed by hand and no place is
// saved: they all follow from the folders' sizes.
// The folders do not move for every paper, though: they are laid out for the sizes they had when they were last
// organized (the plan, kept in the library). A folder keeps its place while papers come and go, its cards or tiles get
// smaller or larger instead; when that changed something, the Organize button shows up, which lays out all of it anew.
// Whatever changes place glides there (treeGlide). "By hand" (libfolders.js) keeps the places given by hand.
"use strict";

const TREE = {
  aspect: 1.7,        // the whole map: width / height
  grow: 1.6,          // the cards grow to fill their folder, up to this much
  ms: 850,            // how long the folders and cards glide
  made: new Map(),    // the last layouts, by what they were made from
  plan: {}, stamp: -1,     // the sizes the folders are laid out for ({id: [papers, cards]}), and when they were set (ms)
  small: 0.5,         // a folder whose cards would get smaller than this (of their size when organized) is made larger itself
  places: null,       // where everything was drawn last (world px), for when the Map is shown again
  from: null,         // the view the Map was arranged in last ("size" / "hand")
  anims: [],
  still: false,       // drawn without gliding (a slider of Appearance is being moved)
};
const treeOn = () => APPEAR.v.arrange !== "hand";

// ---------------------------------------------------------------------------- the places
// All in px. A folder of a given width needs a certain height (treeNeed): its title, its own papers in as many
// columns as fit, and its sub-folders packed below (treePlan). A folder with sub-folders is planned at a few widths
// only, each some 6 % wider than the one before (T.step), and then stretched to the width it gets.
const treeSubs = (n) => n.subs.filter((s) => !s.own);
const treeNow = (n) => [n.papers.length, n.cards.length];
const treeOrder = (list) => [...list].sort((a, b) => b.count - a.count || a.node.name.localeCompare(b.node.name));

// least: the narrowest it can be (one column of cards, in all folders it is in)
function treeItem(T, node) {
  const subs = treeOrder(treeSubs(node).map((s) => treeItem(T, s)));
  const [papers, cards] = (!T.now && TREE.plan[node.id]) || treeNow(node);
  return { node, count: papers + subs.reduce((t, s) => t + s.count, 0), cards, subs, plans: [], area: 0, least: 2 * T.px + Math.max(T.P.w, ...subs.map((s) => s.least)) };
}

const treeRows = (T, it, w) => Math.ceil(it.cards / Math.max(1, Math.floor((w - 2 * T.px) / T.P.w + 1e-6)));
const treeAt = (T, it, w) => Math.floor(Math.log(w / it.least) / Math.log(T.step) + 1e-6);      // which of its planned widths
const treeHead = (T) => T.P.h + 2 * T.py;

function treeNeed(T, it, w) {
  if (w < it.least - 1e-6) return Infinity;
  if (!it.subs.length) return treeHead(T) + T.tm + Math.max(1, treeRows(T, it, w)) * T.P.h;
  const i = Math.max(0, treeAt(T, it, w));
  if (!it.plans[i]) {
    const W = it.least * T.step ** i, own = it.cards ? treeRows(T, it, W) * T.P.h + T.tm : 0, plan = treePlan(T, it.subs, W - 2 * T.px);
    it.plans[i] = { ...plan, own, need: plan ? treeHead(T) + own + plan.H : Infinity };
  }
  return it.plans[i].need;
}

// the least room a folder takes: at the best number of columns, or (with sub-folders) at about square
function treeArea(T, it) {
  if (it.area) return it.area;
  let best = Infinity;
  if (!it.subs.length) {
    for (let c = 1; c <= Math.max(1, Math.min(it.cards, 60)); c++) { const w = c * T.P.w + 2 * T.px; best = Math.min(best, w * treeNeed(T, it, w)); }
  } else {
    const about = Math.sqrt((it.cards * T.P.w * T.P.h + it.subs.reduce((t, s) => t + treeArea(T, s), 0)) * 1.25);
    for (const f of [0.8, 1, 1.3]) { const w = Math.max(it.least, about * f); best = Math.min(best, w * treeNeed(T, it, w)); }
  }
  return (it.area = best);
}

// the least width (up to most) at which a folder is no higher than h
function treeWidth(T, it, h, most) {
  if (!it.subs.length) {
    const rows = Math.floor((h - treeHead(T) - T.tm) / T.P.h + 1e-6);
    return rows < 1 ? Infinity : Math.max(1, Math.ceil(it.cards / rows)) * T.P.w + 2 * T.px;
  }
  if (h < 2 * treeHead(T) + T.P.h) return Infinity;
  for (let i = Math.max(0, treeAt(T, it, Math.max(it.least, treeArea(T, it) * 0.7 / h))); ; i++) {
    const w = it.least * T.step ** i;
    if (w > most) return Infinity;
    if (treeNeed(T, it, w * 1.0001) <= h + 1e-6) return w * 1.0001;
  }
}

// the folders (largest first) in a rectangle of W x H, in strips: a column at the left when what is left is wide,
// a row at the top when it is high, each as thin as what is in it allows (even: with that share of the room to spare
// given to every strip alike, 0 to 1; what is left goes to the last one). null: they do not fit.
function treeFit(T, items, W, H, even = 0) {
  const out = [];
  let x = 0, y = 0, w = W, h = H, i = 0;
  while (i < items.length) {
    const col = w >= h, len = col ? h : w, room = col ? w : h;
    const rest = items.slice(i).reduce((t, it) => t + treeArea(T, it), 0), f = w * h / rest;
    if (f < 1) return null;
    // how many go into the strip: as the Overview does it, while they get closer to squares
    const worst = (r) => { const s = r.reduce((a, b) => a + b, 0); return Math.max(...r.map((a) => Math.max(len * len * a / (s * s), s * s / (len * len * a)))); };
    const row = [treeArea(T, items[i]) * f];
    let j = i + 1;
    while (j < items.length) { const a = treeArea(T, items[j]) * f; if (worst([...row, a]) > worst(row)) break; row.push(a); j++; }
    const strip = items.slice(i, j), size = (t) => strip.map((it) => (col ? treeNeed(T, it, t) : treeWidth(T, it, t, len)));
    const step = col ? T.sx : T.sy, sum = (l) => l.reduce((a, b) => a + b, 0);
    let t = room, lens;
    if (j < items.length) {
      t = Math.max(1, Math.floor(row.reduce((a, b) => a + b, 0) * (1 + even * (f - 1)) / f / len / step)) * step;
      if (t > room) return null;
      if (sum(lens = size(t)) > len + 1e-6) {            // as much thicker as it must be (looked for by halving)
        let no = 0, yes = Math.floor((room - t) / step + 1e-9);
        if (yes < 1 || sum(size(t + yes * step)) > len + 1e-6) return null;
        while (yes - no > 1) { const mid = (no + yes) >> 1; if (sum(size(t + mid * step)) > len + 1e-6) no = mid; else yes = mid; }
        t += yes * step;
        lens = size(t);
      }
    } else if (sum(lens = size(t)) > len + 1e-6) return null;
    const share = len / sum(lens);                       // (the room left in the strip, shared out)
    let at = 0;
    strip.forEach((it, k) => {
      const l = lens[k] * share;
      // (pw: the width the folder's inside is planned at; its own width when that fits as well)
      if (col) out.push({ it, x, y: y + at, w: t, h: l, pw: t });
      else out.push({ it, x: x + at, y, w: l, h: t, pw: treeNeed(T, it, l) <= t + 1e-6 ? l : lens[k] });
      at += l;
    });
    if (col) { x += t; w -= t; } else { y += t; h -= t; }
    i = j;
  }
  return out;
}

// the first size in which the folders fit, or one a little larger in which none of them gets much more room than it
// needs (so that a small folder is not a large one with a few papers): size(k) gives the sizes to try, from small on
function treeBest(T, items, size, most, more) {
  let best = null, last = most;
  for (let k = 0; k < Math.min(most, last); k++) {
    const { W, H } = size(k);
    for (const even of [0, 0.6, 1]) {
      const rects = treeFit(T, items, W, H, even);
      if (!rects) continue;
      if (!best) last = k + more;
      const spare = Math.max(...rects.map((r) => r.w * r.h / treeArea(T, r.it)));
      const score = Math.log(W * H) + 0.35 * Math.log(spare);
      if (!best || score < best.score - 1e-9) best = { score, W, H, rects };
    }
  }
  return best;
}

// sub-folders in a width, as low as they can be
function treePlan(T, items, W) {
  const H = items.reduce((t, it) => t + treeArea(T, it), 0) / W;
  return treeBest(T, items, (k) => ({ W, H: H * 1.03 ** k }), 200, 3);
}

// the places of the folders shown, for the sizes they had when last organized. A folder not known yet (a new one), or one that
// got so many papers that they would be tiny in it, is laid out for the size it has now.
function treeLayout(tops, P) {
  const d = LIB.data.map_plan || {};
  if (d.folders && d.stamp >= TREE.stamp) { TREE.plan = { ...d.folders }; TREE.stamp = d.stamp; }
  let changed = false;
  const know = (n) => { if (!n.own && !TREE.plan[n.id]) { TREE.plan[n.id] = treeNow(n); changed = true; } n.all.forEach(know); };
  tops.forEach(know);
  let made = treeMake(tops, P);
  for (let i = 0; i < 6 && made.small.length; i++) {
    for (const n of made.small) TREE.plan[n.id] = treeNow(n);
    changed = true;
    made = treeMake(tops, P);
  }
  if (changed) treeSavePlan();
  return made.L;
}
async function treeSavePlan(folders = null) {
  if (folders) TREE.plan = folders;
  TREE.stamp = Math.max(Date.now(), TREE.stamp + 1);
  try {
    const r = await fetch("/api/library-prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ map_plan: { stamp: TREE.stamp, folders: TREE.plan } }) });
    if (!r.ok) throw new Error();
  } catch { toast("Could not save the map's arrangement in the library folder.", 3000); }
}

// how large n cards are in a room of W x H, against their usual size
function treeScale(n, W, H, P) {
  let best = 0;
  for (let c = 1; c <= n; c++) best = Math.max(best, Math.min(W / c / P.w, H / Math.ceil(n / c) / P.h));
  return n ? best : 1;
}

// the places in the form the Map draws (cells; a sub-folder's from where its folder's begin)
// (small: the folders too small for what is in them now; now: laid out for the sizes of now, not for those of the plan)
function treeMake(tops, P, now = false) {
  const T = { P, now, sx: P.w / 4, sy: P.h / 4, step: 1.06, px: FMAP.pad * P.w, py: FMAP.padY * P.h,
    tm: APPEAR.v.tiles ? 2 * APPEAR.v.tileMargin : 0 };                  // (the margin above and below a grid of tiles)
  const items = treeOrder(tops.map((n) => treeItem(T, n)));
  const describe = (it) => [it.node.id, it.count, it.cards, it.node.cards.length, it.subs.map(describe)];
  const sig = JSON.stringify([P, T.px, T.py, T.tm, items.map(describe)]);
  if (TREE.made.has(sig)) return TREE.made.get(sig);
  const area = items.reduce((t, it) => t + treeArea(T, it), 0);
  const W0 = Math.sqrt(area * TREE.aspect);
  const rects = treeBest(T, items, (k) => ({ W: W0 * 1.01 ** k, H: W0 * 1.01 ** k / TREE.aspect }), 500, 6)?.rects;
  const L = {}, small = [];
  const check = (it, W, H) => { if (it.node.cards.length > it.cards && treeScale(it.node.cards.length, W, H, P) < TREE.small) small.push(it.node); };
  // (a folder's inside, planned at the width pw, is stretched to the room it got: never smaller than planned)
  const place = ({ it, w, h, pw }, x, y) => {
    L[it.node.id] = { x: x / P.w, y: y / P.h, w: w / P.w, h: h / P.h, z: 0 };
    const iw = w - 2 * T.px, ih = h - P.h - 2 * T.py, own = it.node.ownBox;
    if (!it.subs.length) { check(it, iw, ih - T.tm); if (own) L[own.id] = { x: 0, y: 0, w: iw / P.w, h: ih / P.h, z: 0 }; return; }
    // (the room of its own papers goes to its sub-folders when it has none any more; its first ones get a row of it)
    const plan = it.plans[Math.max(0, treeAt(T, it, pw))], mine = own ? plan.own || P.h + T.tm : 0;
    const fx = iw / plan.W, fy = ih / (mine + plan.H), top = mine * fy;
    if (own) { check(it, iw, top - T.tm); L[own.id] = { x: 0, y: 0, w: iw / P.w, h: top / P.h, z: 0 }; }
    if (own && !plan.own && plan.rects.some((r) => r.h * fy < treeHead(T) + T.tm + P.h * TREE.small)) small.push(it.node);
    for (const r of plan.rects) place({ ...r, w: r.w * fx, h: r.h * fy }, r.x * fx, top + r.y * fy);
  };
  (rects || []).forEach((r) => place(r, r.x, r.y));
  if (TREE.made.size > 6) TREE.made.clear();
  TREE.made.set(sig, { L, small });
  return TREE.made.get(sig);
}

// ---------------------------------------------------------------------------- Organize
// the button that lays out all folders for the sizes they have now: over the map, only while that would change something
function treeStale() {
  const out = [];
  const walk = (n) => { if (n.own) return; const p = TREE.plan[n.id], q = treeNow(n); if (p && (p[0] !== q[0] || p[1] !== q[1])) out.push([n, p[0], q[0]]); n.subs.forEach(walk); };
  const shown = (FMAP.tops || []).filter((n) => !LIB.hidden.has(n.id));
  shown.forEach(walk);
  if (!out.length) return out;
  const L = treeMake(shown.filter((n) => n.id || n.total), FMAP.P, true).L;
  return fmapSame(L, FMAP.layout) ? [] : out;
}
// asked a moment after the map was drawn (when all has glided to its place)
function treeOffer() {
  clearTimeout(TREE.offerTimer);
  const b = $("#map-organize"), map = LIB.view === "map";
  if (!map || !treeOn()) { b.hidden = true; if (!map) return; }
  TREE.offerTimer = setTimeout(() => {
    if (LIB.view !== "map" || !FMAP.layout) return;
    if (MAP.dragging) { treeOffer(); return; }
    if (!treeOn()) { paintCompact(); return; }
    const of = treeStale();
    b.hidden = !of.length;
    if (!of.length) return;
    b.querySelector("small").textContent = of.length === 1 ? `“${of[0][0].name}” changed` : `${of.length} folders changed`;
    b.title = `Sort the folders by size again and give each the room it needs. ${MOD}Z puts them back.\n\n${of.slice(0, 12).map(([n, p, q]) => `${n.label}: ${p === q ? "stacks" : `${p} → ${q} papers`}`).join("\n")}`;
  }, TREE.ms + 100);
}
function treeOrganize() {
  const was = TREE.plan, plan = {};
  const walk = (n) => { if (!n.own) plan[n.id] = treeNow(n); n.all.forEach(walk); };
  FMAP.tops.forEach(walk);
  $("#map-organize").hidden = true;
  fmapRemember("organizing the folders", null, () => treeSavePlan(was));
  treeSavePlan(plan);
  renderFolderMap();
  toast(`Organized. ${MOD}Z puts the folders back.`, 2500);
}

// a folder's cards in a room of W x H at (x0, y0): in the columns that let them be largest, spread over all of it
function treeCardsHtml(cards, x0, y0, W, H) {
  const n = cards.length, G = FMAP.G, base = fmapCard(), v = APPEAR.v;
  if (!n) return "";
  const rest = base.h - (v.cardW - 11) / v.aspect;                      // (a card's height without its image)
  let best = null;
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c), w = Math.min(W / c - G, (H / rows - G - rest) * v.aspect + 11, v.cardW * TREE.grow);
    if (!best || w > best.w + 0.01 || (w > best.w - 0.01 && W / c > H / rows * base.w / base.h)) best = { c, rows, w };
  }
  const w = Math.floor(Math.max(40, best.w)), card = { w, h: Math.floor((w - 11) / v.aspect + rest) };
  const px = W / best.c, py = Math.min(H / best.rows, (card.h + G) * 1.3);
  return cards.map((p, i) => fmapCardHtml(p, Math.round(x0 + (i % best.c) * px + (px - w) / 2), Math.round(y0 + Math.floor(i / best.c) * py + (py - card.h) / 2), card)).join("");
}

// is the whole map in view, as "Show all" puts it? (then it stays so when the map grows)
const treeFitted = () => MAP.view && MAP.fitted && ["x", "y", "k"].every((f) => Math.abs(MAP.view[f] - MAP.fitted[f]) < 1e-6);

// ---------------------------------------------------------------------------- the gliding
// Before the map is drawn anew, where every folder and card is on the screen is noted (treeSnapshot); after it, each is
// moved back there and glides to its new place (treeGlide). One that was not there fades in.
const treeKey = (el) => (el.classList.contains("map-card") ? "c" + el.dataset.key : el.classList.contains("fmap-tiles") ? "t" + el.parentElement.dataset.folder : "f" + el.dataset.folder);
const treeParts = (world) => [...world.querySelectorAll(".fmap-folder, .map-card, .fmap-tiles")];
function treeRects(world) {
  const out = new Map();
  for (const el of treeParts(world)) { const r = el.getBoundingClientRect(); if (r.width) out.set(treeKey(el), r); }
  return out;
}

function treeSnapshot() {
  const world = $("#lib-body .map-stage.fmap > .map-world");
  const live = world && world.offsetParent !== null && world.firstElementChild;
  const cards = new Map(live ? [...world.querySelectorAll(".map-card")].map((c) => [c.dataset.key, c]) : []);
  const rects = live ? treeRects(world) : null;
  if (rects && FMAP.dropped) rects.set("c" + FMAP.dropped.key, FMAP.dropped.at);     // (a paper carried there by hand glides from where it was let go)
  FMAP.dropped = null;
  return { rects, cards };
}

// the cards that look the same as before are kept, so their images need not be read again
function treeKeepCards(world, was) {
  world.querySelectorAll(".map-card").forEach((el) => {
    const old = was.get(el.dataset.key);
    if (!old || old.dataset.stack !== el.dataset.stack || old.className.replace(/ (previewed|nomatch|carried)/g, "") !== el.className || old.innerHTML !== el.innerHTML) return;
    old.setAttribute("style", el.getAttribute("style"));
    old.className = el.className;
    old.title = el.title;
    el.replaceWith(old);
  });
}

function treeGlide(snap) {
  const world = $("#lib-body .map-stage.fmap > .map-world"), k = MAP.view?.k;
  TREE.anims.forEach((a) => a.cancel());
  TREE.anims = [];
  if (!world || !k || world.offsetParent === null) return;
  const o = world.getBoundingClientRect(), now = treeRects(world);
  let was = snap.rects;
  if (!was && TREE.places) was = new Map([...TREE.places].map(([key, r]) => [key, { left: o.left + r.x * k, top: o.top + r.y * k, width: r.w * k, height: r.h * k }]));
  TREE.places = new Map([...now].map(([key, r]) => [key, { x: (r.left - o.left) / k, y: (r.top - o.top) / k, w: r.width / k, h: r.height / k }]));
  if (!was || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const s = world.parentElement.getBoundingClientRect(), seen = (r) => r.left < s.right && r.left + r.width > s.left && r.top < s.bottom && r.top + r.height > s.top;
  const opts = { duration: TREE.ms, easing: "cubic-bezier(.4, 0, .15, 1)" };
  for (const el of treeParts(world)) {
    const key = treeKey(el), N = now.get(key), O = was.get(key);
    if (!N || !(seen(N) || (O && seen(O)))) continue;            // (out of view)
    if (!O) { TREE.anims.push(el.animate([{ opacity: 0 }, { opacity: 0, offset: 0.4 }, { opacity: 1 }], opts)); continue; }
    // where it starts, seen from the folder it is in, which glides itself
    const up = el.parentElement.closest(".fmap-folder"), un = up && now.get(treeKey(up)), uo = up && (was.get(treeKey(up)) || un);
    const dx = (O.left - N.left - (up ? uo.left - un.left : 0)) / k, dy = (O.top - N.top - (up ? uo.top - un.top : 0)) / k;
    const sized = Math.abs(O.width - N.width) > 0.3 || Math.abs(O.height - N.height) > 0.3;
    if (Math.abs(dx * k) < 0.3 && Math.abs(dy * k) < 0.3 && !sized) continue;
    if (el.classList.contains("map-card")) {
      const at = el.style.transform;
      TREE.anims.push(el.animate([{ transform: `translate(${dx}px,${dy}px) ${at} scale(${O.width / N.width},${O.height / N.height})` }, { transform: `translate(0,0) ${at} scale(1,1)` }], opts));
      if (up && el.dataset.from !== up.dataset.folder && el.dataset.from !== undefined) treeLift(el);
    } else TREE.anims.push(el.animate([{ transform: `translate(${dx}px,${dy}px)`, width: O.width / k + "px", height: O.height / k + "px" }, { transform: "translate(0,0)", width: N.width / k + "px", height: N.height / k + "px" }], opts));
  }
  world.querySelectorAll(".map-card").forEach((c) => { c.dataset.from = c.closest(".fmap-folder").dataset.folder; });
}
// a card that changes folders is on top of the others on its way
function treeLift(card) {
  for (let el = card; el && !el.classList.contains("map-world"); el = el.parentElement) TREE.anims.push(el.animate([{ zIndex: 5 }, { zIndex: 5 }], { duration: TREE.ms }));
}

// a folder brought into view, its name large enough to read (one just made)
function treeShowFolder(id) {
  const el = $(`#lib-body .fmap-folder[data-folder="${CSS.escape(id)}"]`), stage = $("#lib-body .map-stage.fmap"), r = TREE.places?.get("f" + id), v = MAP.view;
  if (!el || !stage || !r || !v) return;
  const k = Math.min(3, Math.max(v.k, 24 / (parseFloat(el.querySelector(".fmap-name")?.style.fontSize) || 24)));
  const to = { k, x: stage.clientWidth / 2 - k * (r.x + r.w / 2), y: stage.clientHeight / 2 - k * (r.y + r.h / 2) }, from = { ...v }, t0 = performance.now();
  const step = (t) => {
    if (MAP.view !== v || MAP.dragging) return;
    const f = Math.min(1, Math.max(0, (t - t0) / 500)), e = f * f * (3 - 2 * f);
    v.k = from.k * (to.k / from.k) ** e;
    // (the point that ends in the middle goes there in a straight line)
    const mx = r.x + r.w / 2, my = r.y + r.h / 2, sx = from.x + from.k * mx, sy = from.y + from.k * my;
    v.x = sx + (stage.clientWidth / 2 - sx) * e - v.k * mx;
    v.y = sy + (stage.clientHeight / 2 - sy) * e - v.k * my;
    mapApplyView();
    if (f < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
