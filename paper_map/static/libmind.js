// Library, Mindmap: every folder a box: its name in the middle of the box, its papers around the name, the newest at the
// top left, the oldest at the bottom right. A sub-folder is a box of its own, in a lighter shade of its folder's color;
// a folder's sub-folders stand all around it, at equal angles, each joined to it by a line from middle to middle.
// A paper is a flat card: the teaser at its left, beside it the title (up to its colon, like on the Map), as large as
// fits on two lines; a long one is cut off.
// The cards' shape (height : width, 1 : 5 at first), width, spacing, columns and largest title are in Appearance (appearance.js).
// Pan, zoom, search, preview and carrying a paper to another folder are the Map's (libmap.js, libfolders.js).
//
// A main folder with its sub-folders is a family; the families are placed so that the whole map fills a 16:9 screen, with no
// line through another box. Where each stands is remembered: when a box grows, all move a little further
// apart, and none changes its place among the others. ↻ arranges them anew.
"use strict";

const MIND = {
  bounds: null,         // the map's extent (px)
  places: null,         // the folders' boxes as drawn, by id: {x, y, w, h, font}
  kept: null,           // where the boxes stand: {look, area, at: {a main folder's id: [x, y] of its middle}, spin: see mindFamily}
  part: null,           // the same while folders are hidden: {of: the folders shown, kept}
  before: new Map(),    // the last arrangements, by the boxes' sizes: what is undone finds its places again
  seed: 7,              // another one with every ↻: another arrangement
  shape: 1920 / 1024,   // the width : height the map is made to fill: a whole 16:9 screen below the top bar
  KEY: "paper-map-mindmap-wide",
};

// a card's measures: its size, the teaser's width and the room for the title
function mindCard() {
  const { mindW: w, mindRatio, mindGap: gap } = APPEAR.v;
  const h = Math.round(w / mindRatio), inner = h - 11;                   // (border and padding)
  const teaser = Math.round(Math.min(inner * 1.6, w * 0.4));
  return { w, h, gap, teaser, textW: w - 11 - teaser - 16, textH: inner };   // (16: the room around the title)
}

// the largest font at which a title fits its room on at most two lines, broken between its words (and after a hyphen);
// most: Appearance's largest title. A long title is not made ever smaller: once a line holds about MIND_CHARS letters
// it is cut off after the second line (by style.css)
const MIND_LINES = 2, MIND_CHARS = 17;
const MIND_LINE = 1.29;                 // (the line height, as in style.css)
const mindFont = (() => {
  const wide = new Map(), known = new Map();
  let ctx = null;
  const width = (t) => {                // a word's width at a font size of 100
    if (!wide.has(t)) {
      if (!ctx) { ctx = document.createElement("canvas").getContext("2d"); ctx.font = `600 100px ${getComputedStyle(document.body).fontFamily}`; }
      wide.set(t, ctx.measureText(t).width * 1.015);
    }
    return wide.get(t);
  };
  return (title, W, H, most) => {
    const id = [W, H, most, title].join("|");
    if (known.has(id)) return known.get(id);
    const words = title.split(/\s+/).map((w) => w.split(/(?<=[^-]-)(?=[^-])/).map(width)), space = width("n n") - width("nn");
    // (cut: is it right for a title that is cut off, so that only the words on the two lines count?)
    const fits = (f, cut) => {
      const room = W * 100 / f;
      let lines = 1, x = 0;
      for (const parts of words) for (let i = 0; i < parts.length; i++) {
        const p = parts[i], gap = x && !i ? space : 0;
        if (x && x + gap + p > room) {
          if (++lines > MIND_LINES) return !!cut;
          x = p;
        } else x += gap + p;
        if (p > room) return false;
      }
      return lines * MIND_LINE * f <= H;
    };
    let lo = 7, hi = Math.max(7, Math.min(most, H / MIND_LINE));
    const full = Math.min(hi, H / MIND_LINES / MIND_LINE, W / MIND_CHARS / 0.54);   // (0.54: a letter's width)
    if (fits(hi)) lo = hi;
    else if (!fits(full)) for (lo = full; lo > 7 && !fits(lo, true);) lo = Math.max(7, lo * 0.97);
    else for (let i = 0; i < 9; i++) { const m = (lo + hi) / 2; if (fits(m)) lo = m; else hi = m; }
    if (known.size > 20000) known.clear();
    known.set(id, Math.floor(lo * 10) / 10);
    return known.get(id);
  };
})();

function mindCardHtml(p, x, y, c) {
  const title = shortTitle(fmapTitle(p)), most = APPEAR.v.mindTitle, font = mindFont(title, c.textW, c.textH, most < MIND_FILL ? most : 1e4);
  return `<div class="map-card mind-card${p.nopdf ? " nopdf" : ""}${fmapStackAttrs(p)}" data-key="${esc(p.key)}" style="transform:translate(${x}px,${y}px);width:${c.w}px;height:${c.h}px" title="${fmapTip(p)}">
      <div class="map-teaser" style="width:${c.teaser}px">${p.teaser ? `<img src="${teaserUrl(p)}" alt="" loading="lazy" draggable="false">` : ""}${fmapBadge(p)}${NOPDF_BADGE(p)}</div>
      <div class="mind-title" style="font-size:${font}px"><span>${esc(title)}</span></div>
    </div>`;
}

// the folders shown, as a tree: the main ones by name, Unsorted last
function mindNodes() {
  const { papers, folders } = LIB.data, nodes = new Map();
  const make = (id, name) => nodes.set(id, { id, name, label: id ? id.split("/").join(" / ") : name, papers: [], subs: [] });
  for (const f of folders) make(f.id, f.name);
  make("", "Unsorted");
  for (const p of papers) (nodes.get(p.folder || "") || nodes.get("")).papers.push(p);
  const tops = [];
  for (const f of folders) {
    const up = f.parent && nodes.get(f.parent);
    (up ? up.subs : tops).push(nodes.get(f.id));
  }
  const done = (n, depth) => {
    n.depth = depth;
    n.papers.sort(libByDate);
    n.cards = stackItems(n.papers).map((it) => (it.stack ? { ...it.papers[0], stackId: it.stack, stackPapers: it.papers } : it.paper));
    n.subs.sort((a, b) => a.name.localeCompare(b.name));
    n.total = n.papers.length + n.subs.reduce((t, s) => t + done(s, depth + 1), 0);
    n.subs = n.subs.filter((s) => !LIB.hidden.has(s.id));                // (counted, but not drawn)
    return n.total;
  };
  tops.sort((a, b) => a.name.localeCompare(b.name));
  if (nodes.get("").papers.length) tops.push(nodes.get(""));             // Unsorted only when it holds papers
  tops.forEach((n) => done(n, 0));
  return { tops, shown: tops.filter((n) => !LIB.hidden.has(n.id)) };
}

// ---------------------------------------------------------------------------- a folder's box
// the ways to write a name, on one line up to three (each broken where its lines are shortest); w: how wide it is at a
// font size of 100
const mindNames = (() => {
  const known = new Map();
  let ctx = null;
  return (name) => {
    if (known.has(name)) return known.get(name);
    if (!ctx) { ctx = document.createElement("canvas").getContext("2d"); ctx.font = `700 100px ${getComputedStyle(document.body).fontFamily}`; }
    const wide = (t) => ctx.measureText(t).width * 1.02, words = name.split(/\s+/);
    const split = (from, n) => {        // words from here on, on n lines
      if (n === 1) { const t = words.slice(from).join(" "); return { lines: [t], w: wide(t) }; }
      let best = null;
      for (let to = from + 1; to <= words.length - n + 1; to++) {
        const t = words.slice(from, to).join(" "), rest = split(to, n - 1), w = Math.max(wide(t), rest.w);
        if (!best || w < best.w) best = { lines: [t, ...rest.lines], w };
      }
      return best;
    };
    known.set(name, [1, 2, 3].filter((n) => n <= words.length).map((n) => split(0, n)));
    return known.get(name);
  };
})();

// how a folder's cards stand around its name: k columns and r rows with a hole of a × b cells in the middle for the name,
// or (few papers, a long name) the name across the box between the rows. Of all that fit, the one with the
// smallest box that is neither very wide nor very high. -> {w, h, font, lines, label: {x, y, w, h}, cells: [[x, y], ...]}
function mindBox(n, c, u) {
  const N = n.cards.length, gap = c.gap, cw = c.w + gap, ch = c.h + gap, pad = Math.max(14, Math.round(gap * 1.4));
  const F = u * (66 + 13 * Math.sqrt(Math.min(110, Math.max(N, n.total * 0.25))));      // (a larger name for a larger folder)
  let best = null;
  const take = (o) => {
    o.cost = o.w * o.h * (1 + 0.55 * Math.log(o.w / o.h / 1.45) ** 2) * (1 + 0.3 * o.empty) * o.more;
    if (!best || o.cost < best.cost) best = o;
  };
  for (const [size, dear] of [[1, 1], [0.85, 1.05], [0.7, 1.14]]) for (const t of mindNames(n.name)) {
    const f = F * size, nw = t.w * f / 100 + f * 0.5, nh = f * (1.14 * t.lines.length + 0.7), o = { font: f, lines: t.lines, nw, nh };
    if (!N) { take({ ...o, w: nw + 2 * pad, h: nh + 2 * pad, empty: 0, more: dear }); continue; }
    const most = APPEAR.v.mindCols ? Math.min(APPEAR.v.mindCols, N) : Math.min(N + 1, Math.ceil(Math.sqrt(N) * 2) + 2);
    for (let k = APPEAR.v.mindCols ? most : 1; k <= most; k++) {
      const wide = k * cw - gap;
      if (k <= N) {
        const r = Math.ceil(N / k);
        take({ ...o, k, r, band: true, w: Math.max(wide, nw) + 2 * pad, h: r * ch + nh + 2 * pad, empty: (k * r - N) / k, more: dear * (r % 2 ? 1.15 : 1) });
      }
      for (let a = k - 2; a > 0 && a * cw - gap >= nw; a -= 2) {
        const b0 = Math.ceil((nh + gap) / ch);
        for (const b of [b0, b0 + 1]) {
          let r = Math.max(b, Math.ceil((N + a * b) / k));
          if ((r - b) % 2) r++;
          const empty = k * r - a * b - N;
          if (empty >= k || (r === b && empty)) continue;
          take({ ...o, k, r, a, b, w: wide + 2 * pad, h: r * ch - gap + 2 * pad, empty: empty / k, more: dear * 0.92 });
        }
      }
    }
  }
  const o = best, cells = [], label = { x: pad, y: pad, w: o.w - 2 * pad, h: o.h - 2 * pad };
  if (N) {
    const { k, r } = o, x0 = (o.w - k * cw + gap) / 2, up = o.band ? Math.floor(r / 2) : 0, a0 = (k - o.a) / 2, b0 = (r - o.b) / 2;
    for (let j = 0; j < r; j++) for (let i = 0; i < k && cells.length < N; i++) {
      if (!o.band && i >= a0 && i < a0 + o.a && j >= b0 && j < b0 + o.b) continue;
      const left = j === r - 1 && r > 1 ? k * r - (o.band ? 0 : o.a * o.b) - N : 0;             // (a last row that is not full: in the middle)
      cells.push([x0 + (i + (r === o.b ? 0 : left / 2)) * cw, pad + j * ch + (o.band && j >= up ? o.nh + (up ? 0 : gap) : 0)]);
    }
    if (o.band) Object.assign(label, { y: pad + up * ch - (up ? gap / 2 : 0), h: o.nh });
    else Object.assign(label, { x: x0 + a0 * cw, y: pad + b0 * ch, w: o.a * cw - gap, h: o.b * ch - gap });
    if (!o.band) o.font *= Math.min(1.25, label.w / o.nw, label.h / o.nh);                       // (as large as its hole allows)
  }
  return { id: n.id, n, w: Math.round(o.w), h: Math.round(o.h), font: Math.round(o.font), lines: o.lines, label, cells };
}

// ---------------------------------------------------------------------------- a folder with its sub-folders around it
// (a line: [x0, y0, x1, y1]; a box: x, y its middle) does a line come closer than m to a box?
const mindHits = (l, b, m) => {
  const x0 = l[0], y0 = l[1], dx = l[2] - x0, dy = l[3] - y0, hw = b.w / 2 + m, hh = b.h / 2 + m;
  if ((dx > 0 ? l[2] : x0) <= b.x - hw || (dx > 0 ? x0 : l[2]) >= b.x + hw || (dy > 0 ? l[3] : y0) <= b.y - hh || (dy > 0 ? y0 : l[3]) >= b.y + hh) return false;
  // (its box reaches into that of the line: hit unless all four corners are on one side of it)
  return Math.abs(dx * (b.y - y0) - dy * (b.x - x0)) < Math.abs(dx) * hh + Math.abs(dy) * hw;
};
const mindSide = (l, x, y) => (l[2] - l[0]) * (y - l[1]) - (l[3] - l[1]) * (x - l[0]);
const mindCross = (l, m) => mindSide(l, m[0], m[1]) * mindSide(l, m[2], m[3]) < 0 && mindSide(m, l[0], l[1]) * mindSide(m, l[2], l[3]) < 0;

// a main folder's family: the sub-folders all around their folder, at equal angles (a sub-folder's own ones at equal
// angles with the line to its folder), each as near as it can be with near between two boxes, by between a line and a box.
// spin: which stand where, by folder: {id: [the first one's angle, the sub-folders' ids in turn]}; what it does not know
// yet (all the first time) is tried out, for the smallest family. -> {id, rects, lines, x0, y0, x1, y1, spin}
function mindFamily(top, near, by, spin, rnd) {
  const all = (b) => [b, ...b.subs.flatMap(all)], list = all(top), parents = list.filter((b) => b.subs.length);
  const size = new Map(list.map((b) => [b, all(b).reduce((t, x) => t + x.w * x.h, 0)]));
  const lay = (way) => {
    const boxes = [top], lines = [];
    let far = 0, wrong = 0;
    top.x = top.y = 0;
    const around = (p, back) => {
      const { turn, subs } = way.get(p), step = 2 * Math.PI / (subs.length + (back === null ? 0 : 1));
      const rays = subs.map((c, i) => ({ c, a: back === null ? turn + i * step : back + (i + 1) * step }));
      rays.forEach((r) => { r.cx = Math.cos(r.a); r.cy = Math.sin(r.a); r.to = [p.x, p.y, p.x + r.cx * 1e5, p.y + r.cy * 1e5]; });
      for (const r of [...rays].sort((a, b) => size.get(b.c) - size.get(a.c))) {
        const c = r.c, least = Math.min((p.w / 2 + c.w / 2 + near) / Math.abs(r.cx), (p.h / 2 + c.h / 2 + near) / Math.abs(r.cy));
        let d = least, spare = 0, i = 0;
        for (; i < 160; i++, d += near * 0.35) {
          c.x = p.x + r.cx * d; c.y = p.y + r.cy * d;
          if (boxes.some((b) => Math.abs(b.x - c.x) < (b.w + c.w) / 2 + near - 0.5 && Math.abs(b.y - c.y) < (b.h + c.h) / 2 + near - 0.5)) continue;
          spare = spare || d;
          const l = [p.x, p.y, c.x, c.y];
          if (!rays.some((o) => o !== r && mindHits(o.to, c, by)) && !lines.some((m) => mindHits(m, c, by) || mindCross(m, l)) && !boxes.some((b) => b !== p && mindHits(l, b, by))) break;
        }
        if (i === 160) { wrong++; d = spare || d; c.x = p.x + r.cx * d; c.y = p.y + r.cy * d; }
        r.to = [p.x, p.y, c.x, c.y];
        far += d;
        boxes.push(c);
        lines.push(r.to);
      }
      for (const r of rays) if (r.c.subs.length) around(r.c, r.a + Math.PI);
    };
    if (top.subs.length) around(top, null);
    const x0 = Math.min(...list.map((b) => b.x - b.w / 2)), x1 = Math.max(...list.map((b) => b.x + b.w / 2)), y0 = Math.min(...list.map((b) => b.y - b.h / 2)), y1 = Math.max(...list.map((b) => b.y + b.h / 2));
    return { x0, y0, x1, y1, lines, cost: Math.max((x1 - x0) / 1.4, y1 - y0) + 0.3 * far / list.length + 1e6 * wrong };
  };
  // the ways to try: as remembered, with the new ones somewhere among them
  const way = new Map(), loose = [];
  let fresh = false;
  for (const p of parents) {
    const [turn, ids] = spin?.[p.id] || [0, []], by = new Map(p.subs.map((s) => [s.id, s])), known = ids.filter((id) => by.has(id)).map((id) => by.get(id));
    const news = p.subs.filter((s) => !known.includes(s));
    if (news.length || known.length !== ids.length) { fresh = true; news.forEach((s) => loose.push([p, s])); }
    way.set(p, { turn, subs: [...known, ...news] });
  }
  let best = lay(way);
  if (fresh) {
    const whole = loose.length === list.length - 1, copy = (w) => new Map([...w].map(([p, v]) => [p, { turn: v.turn, subs: [...v.subs] }]));
    let kept = copy(way);
    const till = performance.now() + (whole ? 40 * parents.length + 25 * list.length : 60);
    for (let round = 0; round < (whole ? 4 : 1); round++) {
      let now = copy(way), cost = Infinity;
      if (round) for (const v of now.values()) { v.turn = rnd() * 7; v.subs.sort(() => rnd() - 0.5); }
      for (let i = 0; i < 500 && performance.now() < till; i++) {
        const next = copy(now);
        if (i) {
          if (!loose.length || rnd() < 0.4) next.get(top).turn = whole && rnd() < 0.5 ? rnd() * 2 * Math.PI : now.get(top).turn + (rnd() - 0.5) * 0.5;
          else {
            const [p, s] = loose[Math.floor(rnd() * loose.length)], subs = next.get(p).subs;
            subs.splice(subs.indexOf(s), 1);
            subs.splice(Math.floor(rnd() * (subs.length + 1)), 0, s);
          }
        }
        const r = lay(next);
        if (r.cost <= cost) { cost = r.cost; now = next; }
      }
      if (cost < best.cost || !round) { best = { cost }; kept = now; }
    }
    best = lay(kept);
    kept.forEach((v, p) => way.set(p, v));
  }
  return { id: top.id, rects: list.map((b) => ({ b, x: b.x, y: b.y, w: b.w, h: b.h })), ...best, spin: Object.fromEntries([...way].map(([p, v]) => [p.id, [v.turn, v.subs.map((s) => s.id)]])) };
}

// ---------------------------------------------------------------------------- the families beside each other
// those placed so far (x, y: where a family's main folder has its middle); gap: the room between two of them
function mindPack(by) {
  const units = [];
  const free = (u, x, y, gap) => {
    for (const v of units) {
      const dx = v.x - x, dy = v.y - y;
      if (v.x0 + dx >= u.x1 + gap || v.x1 + dx <= u.x0 - gap || v.y0 + dy >= u.y1 + gap || v.y1 + dy <= u.y0 - gap) continue;
      const g = gap - 0.5;
      for (const a of u.rects) for (const b of v.rects) if (Math.abs(b.x + dx - a.x) < (a.w + b.w) / 2 + g && Math.abs(b.y + dy - a.y) < (a.h + b.h) / 2 + g) return false;
      const moved = v.lines.map((l) => [l[0] + dx, l[1] + dy, l[2] + dx, l[3] + dy]);
      if (moved.some((l) => u.rects.some((a) => mindHits(l, a, by)) || u.lines.some((m) => mindCross(l, m)))) return false;
      if (u.lines.length && v.rects.some((b) => { const at = { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h }; return u.lines.some((l) => mindHits(l, at, by)); })) return false;
    }
    return true;
  };
  const extent = () => units.reduce((e, u) => [Math.min(e[0], u.x + u.x0), Math.min(e[1], u.y + u.y0), Math.max(e[2], u.x + u.x1), Math.max(e[3], u.y + u.y1)], [Infinity, Infinity, -Infinity, -Infinity]);
  const large = (x0, y0, x1, y1) => Math.max((x1 - x0) / MIND.shape, y1 - y0) / 2;
  return {
    units, free, extent,
    // the free place, beside a box already there, at which the map stays smallest and it is nearest to the middle
    place(u, gap, rnd) {
      if (!units.length) { u.x = -(u.x0 + u.x1) / 2; u.y = -(u.y0 + u.y1) / 2; units.push(u); return; }
      const e = extent(), mx = (u.x0 + u.x1) / 2, my = (u.y0 + u.y1) / 2, ex = (e[0] + e[2]) / 2, ey = (e[1] + e[3]) / 2, places = [];
      const look = (x, y) => places.push([large(Math.min(e[0], x + u.x0), Math.min(e[1], y + u.y0), Math.max(e[2], x + u.x1), Math.max(e[3], y + u.y1)) + 0.16 * Math.hypot((x + mx - ex) / MIND.shape, y + my - ey), x, y]);
      const there = units.flatMap((v) => v.rects.map((b) => ({ x: b.x + v.x, y: b.y + v.y, w: b.w, h: b.h })));
      const own = u.rects.length > 3 ? [...u.rects].sort(() => rnd() - 0.5).slice(0, 3) : u.rects;
      for (const a of own) for (const b of there) {
        const dx = (a.w + b.w) / 2 + gap, dy = (a.h + b.h) / 2 + gap;
        for (const t of [-1, 0, 1, rnd() * 2 - 1]) {
          const ax = b.x + t * Math.abs(b.w - a.w) / 2, ay = b.y + t * Math.abs(b.h - a.h) / 2;
          look(b.x + dx - a.x, ay - a.y); look(b.x - dx - a.x, ay - a.y); look(ax - a.x, b.y + dy - a.y); look(ax - a.x, b.y - dy - a.y);
        }
        // and in the corner between it and another one
        for (const o of there) if (o !== b && Math.abs(o.x - b.x) < (o.w + b.w) / 2 + a.w + 2 * gap && Math.abs(o.y - b.y) < (o.h + b.h) / 2 + a.h + 2 * gap) {
          const oy = (o.h + a.h) / 2 + gap;
          for (const s of [1, -1]) for (const v of [1, -1]) look(b.x + s * dx - a.x, o.y + v * oy - a.y);
        }
      }
      places.sort((a, b) => a[0] - b[0]);
      const at = places.find((q) => free(u, q[1], q[2], gap)) || [0, ex - mx, e[3] - u.y0 + 2 * gap];
      u.x = at[1]; u.y = at[2];
      units.push(u);
    },
    score() {
      const e = extent();
      return large(...e) + 0.1 * units.reduce((t, u) => t + large(Math.min(0, u.x + u.x0), Math.min(0, u.y + u.y0), Math.max(0, u.x + u.x1), Math.max(0, u.y + u.y1)), 0) / units.length;
    },
  };
}

// arranged anew: placed one after the other, the large ones first; then, again and again, some taken out and placed
// otherwise, kept when the map gets smaller by it
function mindArrange(list, gap, by, ms, rnd) {
  const area = (u) => u.rects.reduce((t, b) => t + b.w * b.h, 0), pack = mindPack(by), units = pack.units;
  const put = (some, wild) => some.map((u) => [u, area(u) * Math.exp((rnd() - 0.5) * wild)]).sort((a, b) => b[1] - a[1]).forEach(([u]) => pack.place(u, gap, rnd));
  const save = () => units.map((u) => [u, u.x, u.y]), load = (k) => { units.length = 0; for (const [u, x, y] of k) { u.x = x; u.y = y; units.push(u); } };
  const start = performance.now();
  let best = null, score = Infinity;
  for (let i = 0; i < 6 && (!i || performance.now() < start + ms * 0.3); i++) {
    units.length = 0;
    put(list, i ? 1.2 : 0);
    if (pack.score() < score) { score = pack.score(); best = save(); }
  }
  load(best);
  while (performance.now() < start + ms && list.length > 1) {
    const from = save(), e = pack.extent(), out = new Set();
    // one of those at the edge of the map, and others, some of them near by
    const edge = (u) => Math.max(...[(u.x + u.x1 - e[2]), (e[0] - u.x - u.x0)].map((v) => v / MIND.shape), u.y + u.y1 - e[3], e[1] - u.y - u.y0);
    const first = [...units].sort((a, b) => edge(b) - edge(a))[Math.floor(rnd() ** 2 * Math.min(8, units.length))];
    out.add(first);
    const others = rnd() < 0.5 ? units.filter((u) => u !== first).sort((a, b) => Math.hypot(a.x - first.x, a.y - first.y) - Math.hypot(b.x - first.x, b.y - first.y)) : [...units].sort(() => rnd() - 0.5);
    others.slice(0, Math.floor(rnd() * 7)).forEach((u) => out.add(u));
    for (const u of out) units.splice(units.indexOf(u), 1);
    put([...out], 2.5);
    const s = pack.score();
    if (s <= score) score = s; else load(from);
  }
  return pack;
}

// the families spread over the whole of the screen's shape: each moved, little by little, to where it is furthest from
// those beside it, and up to the edges
function mindSpread(pack, gap) {
  const units = pack.units, e = pack.extent(), w = Math.max(e[2] - e[0], (e[3] - e[1]) * MIND.shape) / 2, h = w / MIND.shape, cx = (e[0] + e[2]) / 2, cy = (e[1] + e[3]) / 2;
  const reach = gap * 8, crowd = (u, x, y) => {
    let t = 0;
    for (const v of units) for (const b of v.rects) for (const a of u.rects) {
      const dx = Math.abs(b.x + v.x - a.x - x) - (a.w + b.w) / 2, dy = Math.abs(b.y + v.y - a.y - y) - (a.h + b.h) / 2;
      if (dx < reach && dy < reach) t += 1 / (Math.hypot(Math.max(0, dx), Math.max(0, dy)) + gap * 0.2) ** 2;
    }
    return t;
  };
  for (let i = 0; i < 60; i++) {
    const step = gap * (1.6 * (1 - i / 60) + 0.08);
    for (const u of [...units]) {
      units.splice(units.indexOf(u), 1);
      let least = crowd(u, u.x, u.y), at = null;
      for (let k = 0; k < 8; k++) {
        const x = Math.min(cx + w - u.x1, Math.max(cx - w - u.x0, u.x + step * Math.cos(k * Math.PI / 4))), y = Math.min(cy + h - u.y1, Math.max(cy - h - u.y0, u.y + step * Math.sin(k * Math.PI / 4)));
        const c = crowd(u, x, y);
        if (c < least && pack.free(u, x, y, gap)) { least = c; at = [x, y]; }
      }
      if (at) [u.x, u.y] = at;
      units.push(u);
    }
  }
}

// where the boxes stand: as before (all a little further out when one has grown; a new one gets a place beside them), or
// anew: the first time, after ↻, and when the folders shown changed (then remembered only until they change again).
// Sets the boxes' x, y (their middles) -> the lines, by sub-folder
function mindLayout(boxes, u, look, whole) {
  const near = 110 * u, by = 26 * u, gap = APPEAR.v.mindApart * u, tops = boxes.filter((b) => !b.up), area = Math.sqrt(boxes.reduce((t, b) => t + b.w * b.h, 0));
  let seed = MIND.seed;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const of = boxes.map((b) => b.id).join("\n"), sizes = JSON.stringify([look, boxes.map((b) => [b.id, b.w, b.h])]);
  let kept = null;
  if (!whole) kept = MIND.part?.of === of ? MIND.part.kept : null;
  else try { kept = MIND.kept || JSON.parse(localStorage.getItem(MIND.KEY)); } catch { /* none, or a private window */ }
  if (kept && MIND.before.has(sizes)) kept = JSON.parse(MIND.before.get(sizes));
  if (!kept?.at || !kept.spin) kept = null;
  if (kept && whole) {
    // a folder with another name: its place, and that of its sub-folders, goes with it
    const has = new Set(boxes.map((b) => b.id)), known = new Set([...Object.keys(kept.at), ...Object.values(kept.spin).flatMap((s) => s[1])]);
    const gone = [...known].filter((id) => !has.has(id)), fresh = [...has].filter((id) => !known.has(id));
    const short = (l) => l.reduce((a, b) => (b.length < a.length ? b : a)), up = (id) => id.slice(0, id.lastIndexOf("/") + 1);
    if (gone.length && gone.length === fresh.length) {
      const a = short(gone), b = short(fresh), now = (id) => (id === a || id.startsWith(a + "/") ? b + id.slice(a.length) : id);
      if (up(a) === up(b) && gone.every((id) => fresh.includes(now(id)))) {
        kept.at = Object.fromEntries(Object.entries(kept.at).map(([id, v]) => [now(id), v]));
        kept.spin = Object.fromEntries(Object.entries(kept.spin).map(([id, [t, ids]]) => [now(id), [t, ids.map(now)]]));
      }
    }
  }
  const list = tops.map((t) => mindFamily(t, near, by, kept?.spin, rnd)), spin = Object.assign({}, ...list.map((f) => f.spin));
  const old = kept ? list.filter((f) => kept.at[f.id]) : [];
  let pack = null, at = null;
  if (old.length && old.length >= list.length * 0.6) {
    const same = kept.look === look, room = gap * (same ? 0.35 : 0.8);
    let f = same ? 1 : area / kept.area * 0.7;
    const stand = (skip) => {
      pack = mindPack(by);
      for (const v of old) {
        const [x, y] = kept.at[v.id].map((z) => z * f);
        if (!pack.free(v, x, y, room)) { if (!skip) return false; skip.push(v); continue; }
        v.x = x; v.y = y;
        pack.units.push(v);
      }
      return true;
    };
    const f0 = f, lost = [];
    for (let i = 0; i < (same ? 14 : 90) && !(at = stand()); i++) f *= 1.012;
    if (!at) { f = f0; stand(lost); }                // (one that has grown much: it gets another place, the others stay)
    for (const v of [...lost, ...list.filter((v) => !kept.at[v.id])].sort((a, b) => b.rects.length - a.rects.length)) pack.place(v, gap, () => 0.5);
    at = Object.fromEntries(list.map((v) => [v.id, lost.includes(v) || !kept.at[v.id] ? [v.x / f, v.y / f] : kept.at[v.id]]));
    if (same) keep({ look, area: kept.area, at, spin });
    else {
      mindSpread(pack, gap);
      keep({ look, area, at: Object.fromEntries(list.map((v) => [v.id, [v.x, v.y]])), spin });
    }
  } else {
    pack = mindArrange(list, gap, by, Math.min(900, 100 + 25 * list.length), rnd);
    mindSpread(pack, gap);
    keep({ look, area, at: Object.fromEntries(list.map((v) => [v.id, [v.x, v.y]])), spin });
  }
  for (const v of pack.units) for (const r of v.rects) { r.b.x = r.x + v.x; r.b.y = r.y + v.y; }
  function keep(k) {
    MIND.before.delete(sizes);
    MIND.before.set(sizes, JSON.stringify(k));
    if (MIND.before.size > 30) MIND.before.delete(MIND.before.keys().next().value);
    if (!whole) { MIND.part = { of, kept: k }; return; }
    MIND.kept = k;
    try { const now = JSON.stringify(k); if (localStorage.getItem(MIND.KEY) !== now) localStorage.setItem(MIND.KEY, now); } catch { /* private window */ }
  }
}

// ---------------------------------------------------------------------------- drawing
function renderMind() {
  const box = $("#lib-body"), c = mindCard();
  const { tops, shown } = mindNodes();
  if (!shown.length) {
    box.innerHTML = `<p class="lib-empty">All folders are hidden. Choose some with <b>Visible groups</b> in the top bar.</p>`;
    return;
  }
  const u = Math.sqrt(c.w * c.h / (400 * 133));          // (names and spacing grow with the cards)
  // a sub-folder has the color of its main folder, the deeper the lighter (in dark mode: the darker)
  const colors = groupColors(LIB.data.folders.map((f) => f.id)), boxes = [];
  const pale = (hex, t) => "#" + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - t) + 255 * t).toString(16).padStart(2, "0")).join("");
  const make = (n, up, c0) => {
    const t = Math.min(0.75, n.depth * 0.42);
    const tint = !c0 || !n.depth ? groupVars(c0) : groupVars([pale(c0[0], t), c0[1], c0[2]]) + `--gd-bg:${darkShade(c0[1], 0.27 - 0.07 * t, 0.036 - 0.012 * t)};`;
    const b = { ...mindBox(n, c, u), up, tint, subs: [] };
    boxes.push(b);
    if (up) up.subs.push(b);
    n.subs.forEach((s) => make(s, b, c0));
  };
  shown.forEach((n) => make(n, null, colors[n.id]));
  const look = JSON.stringify([c.w, c.h, c.gap, APPEAR.v.mindCols, APPEAR.v.mindApart]);
  mindLayout(boxes, u, look, boxes.length === LIB.data.folders.length + (shown.some((n) => !n.id) ? 1 : 0));
  const n1 = (v) => Math.round(v * 10) / 10;
  let lines = "", html = "";
  const E = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  MIND.places = new Map();
  for (const b of boxes) {
    const n = b.n, x = Math.round(b.x - b.w / 2), y = Math.round(b.y - b.h / 2), L = b.label;
    E.x0 = Math.min(E.x0, x); E.y0 = Math.min(E.y0, y); E.x1 = Math.max(E.x1, x + b.w); E.y1 = Math.max(E.y1, y + b.h);
    MIND.places.set(n.id, { x, y, w: b.w, h: b.h, font: b.font });
    if (b.up) lines += `<path data-for="${esc(n.id)}" style="${b.tint}" d="M${n1(b.up.x)} ${n1(b.up.y)}L${n1(b.x)} ${n1(b.y)}"/>`;
    html += `<div class="fmap-folder mind-box" data-folder="${esc(n.id)}" style="${b.tint}left:${x}px;top:${y}px;width:${b.w}px;height:${b.h}px">
        <div class="fmap-head" style="left:${n1(L.x)}px;top:${n1(L.y)}px;width:${n1(L.w)}px;height:${n1(L.h)}px;font-size:${b.font}px" title="${esc(n.label)}${n.id ? " · double-click to rename it" : ""}"><span class="fmap-name" style="font-size:${b.font}px">${b.lines.map(esc).join("<br>")}</span><span class="mind-n">${n.total} paper${n.total === 1 ? "" : "s"}</span></div>
        ${n.cards.map((p, i) => mindCardHtml(p, Math.round(b.cells[i][0]), Math.round(b.cells[i][1]), c)).join("")}
      </div>`;
  }
  MIND.bounds = E;
  const hidden = tops.length - shown.length;
  MAP.view = MAP.views.mindmap || null;
  box.innerHTML = `<div class="map-stage fmap mind">
    <div class="map-world">
      <svg class="mind-lines" width="1" height="1" aria-hidden="true">${lines}</svg>
      ${html}
    </div>
    ${mapSearchHtml()}
    <div class="map-help">${shown.reduce((t, n) => t + n.total, 0)} papers in ${shown.length} main folders${hidden ? ` (${hidden} hidden)` : ""} · drag to pan, wheel to zoom · double-click a paper to open it · drag the selected paper onto a folder to move it there</div>
    <div class="map-zoom"><button data-z="in" title="Zoom in">+</button><button data-z="fit" title="Show the whole mindmap">⤢</button><button data-z="out" title="Zoom out">−</button><button data-z="pack" title="Place all folders anew, as closely as possible">↻</button></div>
  </div>`;
  mapApplySearch();
  markPreviewed();
  if (!MAP.view) mapFit();
  else mapApplyView();
}

// ↻: the boxes placed anew
function mindAnew() {
  MIND.kept = MIND.part = null;
  MIND.before.clear();
  MIND.seed++;
  try { localStorage.removeItem(MIND.KEY); } catch { /* private window */ }
  renderMind();
  mapFit();
}

// the search: a folder with no match in it or below it is faded, with its line
function mindApplySearch(stage) {
  const on = stage.classList.contains("searching"), hits = new Set();
  if (on) stage.querySelectorAll(".mind-box").forEach((f) => {
    if (!f.querySelector(".map-card:not(.nomatch)")) return;
    for (let id = f.dataset.folder; ; id = id.slice(0, id.lastIndexOf("/"))) { hits.add(id); if (!id.includes("/")) break; }
  });
  stage.querySelectorAll(".mind-box").forEach((f) => f.classList.toggle("nohit", on && !hits.has(f.dataset.folder)));
  stage.querySelectorAll(".mind-lines path").forEach((l) => l.classList.toggle("nohit", on && !hits.has(l.dataset.for)));
}

// Appearance changed: drawn anew, the point in the middle of the window staying where it is in the map
function mindRestyle() {
  const was = MIND.bounds, v = MAP.views.mindmap, stage = $("#lib-body .map-stage.mind");
  renderMind();
  if (!was || !v || !stage) return;
  const W = stage.clientWidth / 2, H = stage.clientHeight / 2;
  v.x = W - (W - v.x) * (MIND.bounds.x1 - MIND.bounds.x0) / (was.x1 - was.x0);
  v.y = H - (H - v.y) * (MIND.bounds.y1 - MIND.bounds.y0) / (was.y1 - was.y0);
  mapApplyView();
}

// a folder brought into the middle of the window (a new one, about to be named, or one with a new name); ifGone:
// only when it is out of view
function mindShowFolder(id, ifGone = false) {
  const q = MIND.places?.get(id), stage = $("#lib-body .map-stage.mind"), v = MAP.view;
  if (!q || !stage || !v) return;
  const x = q.x + q.w / 2, y = q.y + q.h / 2, at = { x: v.x + v.k * x, y: v.y + v.k * y };
  if (ifGone && at.x > 0 && at.x < stage.clientWidth && at.y > 0 && at.y < stage.clientHeight) return;
  v.k = Math.max(v.k, 22 / q.font);
  v.x = stage.clientWidth / 2 - v.k * x;
  v.y = stage.clientHeight / 2 - v.k * y;
  mapApplyView();
}
