// Appearance: a panel at the side (the Appearance button on the Map) with how the Map looks: cards or
// tiles, the cards' size and the room between them, the titles, the teasers' shape, the folders' room.
// Every change shows at once; the settings are kept in the library folder (so another computer has
// them too). Uses the globals of app.js, library.js and libfolders.js.
"use strict";

const APPEAR_DEFAULTS = {
  tiles: false,         // each folder's papers as one grid of image cells instead of cards
  cardW: 170,           // a card's width (px); its height follows from the teaser's shape and the title
  cardGap: 22,          // the space between two cards (px)
  titleSize: 14,        // the title's font size (px; the tiles' captions grow and shrink with it)
  titleLines: 1,        // the lines of a card's title: 0 (none), 1 or 2
  year: true,           // the year ('24) in front of a title (when no conference tag shows it)
  aspect: 2,            // the teaser's shape: width / height
  fit: "contain",       // the teaser image: whole ("contain") or filling its area, cropped ("cover")
  radius: 9,            // the cards' rounded corners (px)
  shadow: true,         // the cards' shadow
  folderPad: 0.25,      // the room inside a folder, around its cards (in cards: a quarter of one)
  folderMargin: 2,      // the space around a folder: its border drawn in from its box (px)
  folderName: 100,      // the folder names' size (% of the largest that fits)
  tileGap: 2,           // Tiles: the lines between the cells (px)
  tileMargin: 16,       // Tiles: the margin between the grid and its folder's border (px)
};

// the panel's rows: a heading ({ h }), a slider ({ min, max, step }), a choice ({ seg }) or a switch ({ toggle })
const APPEAR_ROWS = [
  { h: "Papers" },
  { key: "tiles", label: "Show papers as", seg: [[false, "Cards"], [true, "Tiles"]] },
  { key: "venues", label: "Conference tags", toggle: true, tip: "The conference tag (like CVPR'24) in front of each title" },
  { key: "year", label: "Year before the title", toggle: true, tip: "The year ('24) in front of a title that has no conference tag shown" },
  { key: "titleSize", label: "Title size", min: 9, max: 26, step: 0.5, unit: "px" },
  { key: "titleLines", label: "Title lines", seg: [[0, "None"], [1, "One"], [2, "Two"]] },
  { h: "Size" },
  { key: "cardW", label: "Card size", min: 100, max: 400, step: 2, unit: "px", tip: "The width of a card. With Tiles: how large the folders are" },
  { key: "cardGap", label: "Space between cards", min: 2, max: 80, step: 1, unit: "px", tip: "With Tiles: how large the folders are" },
  { h: "Teasers" },
  { key: "aspect", label: "Teaser shape", min: 0.75, max: 3, step: 0.05, fmt: (v) => `${+v.toFixed(2)} : 1`,
    presets: [[1, "1:1"], [4 / 3, "4:3"], [1.6, "16:10"], [2, "2:1"], [3, "3:1"]], tip: "Width to height of the teaser images (also the columns of Tiles)" },
  { key: "fit", label: "Teaser image", seg: [["contain", "Whole image"], ["cover", "Fill (cropped)"]] },
  { h: "Cards" },
  { key: "radius", label: "Rounded corners", min: 0, max: 24, step: 1, unit: "px" },
  { key: "shadow", label: "Card shadow", toggle: true },
  { h: "Tiles" },
  { key: "tileGap", label: "Lines between tiles", min: 0, max: 24, step: 1, unit: "px" },
  { key: "tileMargin", label: "Margin around the tiles", min: 0, max: 120, step: 1, unit: "px", tip: "Between the grid of tiles and its folder's border" },
  { h: "Folders" },
  { key: "folderPad", label: "Padding inside folders", min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)} % of a card`,
    tip: "The room between a folder's border and its cards and sub-folders. Folders grow to keep their papers." },
  { key: "folderMargin", label: "Space around folders", min: 0, max: 40, step: 1, unit: "px", tip: "Each folder's border drawn this far in from its place, so folders side by side stand apart" },
  { key: "folderName", label: "Folder name size", min: 30, max: 100, step: 5, unit: "%" },
];

const APPEAR = {
  v: { ...APPEAR_DEFAULTS },
  root: undefined,      // the library the settings were read from
  set: false,           // changed here (a read of the library on its way does not undo it)
  base: null,           // the folders' places before the changes of this panel (a slider moved back puts them back)
  mine: null,           // the places as last drawn here
  frame: 0, saveTimer: 0,
};

// a setting as kept, made safe: of the right kind, within its slider's range
function appearClean(v) {
  const out = { ...APPEAR_DEFAULTS };
  for (const [k, d] of Object.entries(APPEAR_DEFAULTS)) {
    const x = v?.[k], row = APPEAR_ROWS.find((r) => r.key === k);
    if (typeof d === "number" && typeof x === "number" && isFinite(x)) out[k] = row?.min != null ? Math.min(row.max, Math.max(row.min, x)) : x;
    else if (row?.seg && row.seg.some(([val]) => val === x)) out[k] = x;
    else if (typeof d === "boolean" && typeof x === "boolean") out[k] = x;
  }
  return out;
}

// the settings as the library keeps them: read once per library (Tiles, from before, kept in this browser)
function appearLoad(data) {
  if (APPEAR.root === data.root) return;
  const first = APPEAR.root === undefined;
  APPEAR.root = data.root;
  if (first && APPEAR.set) return;
  const kept = { ...(data.appearance || {}) };
  if (!("tiles" in kept)) { try { kept.tiles = localStorage.getItem("paper-map-lib-tiles") === "on"; } catch { /* private */ } }
  APPEAR.v = appearClean(kept);
  appearApply(false);
  appearPaintPanel();
}

// the settings on the page: the map's measures (libfolders.js) and the cards' styles (variables and classes on
// the library); redraw: the Map drawn anew, with the folders' places from before this panel's changes
function appearApply(redraw = true) {
  const v = APPEAR.v, box = $("#lib-body");
  FMAP.G = v.cardGap; FMAP.tileLine = v.tileGap; FMAP.tileAspect = v.aspect; FMAP.inset = v.folderMargin;
  box.style.setProperty("--card-title", v.titleSize + "px");
  box.style.setProperty("--teaser-aspect", String(v.aspect));
  box.style.setProperty("--teaser-fit", v.fit);
  box.style.setProperty("--card-radius", v.radius + "px");
  box.classList.toggle("t0", v.titleLines === 0);
  box.classList.toggle("t2", v.titleLines === 2);
  box.classList.toggle("no-year", !v.year);
  box.classList.toggle("no-shadow", !v.shadow);
  if (!redraw || LIB.page !== "library" || LIB.view !== "map" || !LIB.data) return;
  if (!APPEAR.base || FMAP.kept !== APPEAR.mine) APPEAR.base = JSON.parse(JSON.stringify(FMAP.kept || {}));
  // the point in the middle of the window stays there (the map grows or shrinks around it)
  const stage = $("#lib-body .map-stage.fmap"), view = MAP.views.map, P0 = FMAP.P;
  if (stage && view && P0) {
    const P1 = fmapPitch(fmapCard()), W = stage.clientWidth / 2, H = stage.clientHeight / 2;
    view.x = W - (W - view.x) * P1.w / P0.w;
    view.y = H - (H - view.y) * P1.h / P0.h;
  }
  FMAP.next = JSON.parse(JSON.stringify(APPEAR.base));
  renderFolderMap();
  APPEAR.mine = FMAP.kept;
}

// a change: shown with the next frame, saved in the library half a second after the last one
function appearSet(key, val) {
  if (key === "venues") { setVenues(val); return; }
  APPEAR.v[key] = val;
  APPEAR.set = true;
  appearPaintValues();
  if (key === "tiles") try { localStorage.setItem("paper-map-lib-tiles", val ? "on" : "off"); } catch { /* private */ }
  cancelAnimationFrame(APPEAR.frame);
  APPEAR.frame = requestAnimationFrame(() => appearApply());
  clearTimeout(APPEAR.saveTimer);
  APPEAR.saveTimer = setTimeout(appearSave, 500);
}
async function appearSave() {
  try {
    const r = await fetch("/api/library-prefs", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ appearance: APPEAR.v }) });
    if (!r.ok) throw new Error();
  } catch { toast("Could not save the appearance in the library folder.", 4000); }
}

// ---------------------------------------------------------------------------- the panel
const appearShown = () => $("#panel").classList.contains("open") && $("#panel").classList.contains("appearance");
const appearValue = (row, v) => (row.fmt ? row.fmt(v) : `${+v.toFixed(1)} ${row.unit || ""}`.trim());

function appearHtml() {
  const v = APPEAR.v;
  const rows = APPEAR_ROWS.map((r) => {
    if (r.h) return `<h3 class="ap-h">${esc(r.h)}</h3>`;
    const tip = r.tip ? ` title="${esc(r.tip)}"` : "";
    if (r.toggle) {
      const on = r.key === "venues" ? LIB.venues : v[r.key];
      return `<label class="ap-row ap-toggle"${tip}><span class="ap-label">${esc(r.label)}</span><input type="checkbox" id="ap-${r.key}" data-k="${r.key}"${on ? " checked" : ""}><span class="ap-switch"></span></label>`;
    }
    if (r.seg) return `<div class="ap-row"${tip}><span class="ap-label">${esc(r.label)}</span>
        <div class="seg ap-seg" data-k="${r.key}">${r.seg.map(([val, t], i) => `<button data-i="${i}">${esc(t)}</button>`).join("")}</div></div>`;
    return `<div class="ap-row ap-slider"${tip}>
        <span class="ap-label">${esc(r.label)}</span><span class="ap-val" data-v="${r.key}"></span>
        <input type="range" data-k="${r.key}" min="${r.min}" max="${r.max}" step="${r.step}" value="${v[r.key]}">
        ${r.presets ? `<div class="ap-presets" data-k="${r.key}">${r.presets.map(([val, t]) => `<button data-p="${val}">${esc(t)}</button>`).join("")}</div>` : ""}
      </div>`;
  }).join("");
  return `<h2 class="p-title">Appearance</h2>
    <p class="ap-note">How the papers look on the Map. Kept in the library folder, so your other computers show them the same.</p>
    ${rows}
    <div class="ap-foot"><button class="btn" id="ap-reset" title="Every setting back to how it was at first (Cards or Tiles and the conference tags stay)">Reset to defaults</button></div>`;
}

// the panel's controls showing the settings (after a change, or a read of the library)
function appearPaintValues() {
  const body = $("#panel-body");
  if (!appearShown()) return;
  const v = APPEAR.v;
  body.querySelectorAll(".ap-val").forEach((el) => { const r = APPEAR_ROWS.find((x) => x.key === el.dataset.v); el.textContent = appearValue(r, v[r.key]); });
  body.querySelectorAll("input[type=range]").forEach((el) => { if (+el.value !== v[el.dataset.k]) el.value = v[el.dataset.k]; });
  body.querySelectorAll(".ap-seg").forEach((el) => {
    const r = APPEAR_ROWS.find((x) => x.key === el.dataset.k);
    el.querySelectorAll("button").forEach((b) => b.classList.toggle("on", r.seg[+b.dataset.i][0] === v[r.key]));
  });
  body.querySelectorAll(".ap-presets button").forEach((b) => b.classList.toggle("on", Math.abs(+b.dataset.p - v[b.parentElement.dataset.k]) < 0.01));
  body.querySelectorAll(".ap-toggle input").forEach((el) => { el.checked = el.dataset.k === "venues" ? LIB.venues : !!v[el.dataset.k]; });
  // the settings of the other look are dimmed (they still apply when it is chosen)
  body.querySelectorAll(".ap-h").forEach((h) => {
    const off = (h.textContent === "Tiles" && !v.tiles) || (h.textContent === "Cards" && v.tiles);
    for (let el = h.nextElementSibling; el && !el.matches(".ap-h, .ap-foot"); el = el.nextElementSibling) el.classList.toggle("ap-dim", off);
    h.classList.toggle("ap-dim", off);
  });
}
function appearPaintPanel() {
  if (!appearShown()) return;
  appearPaintValues();
}

function openAppearance() {
  if (appearShown()) { closePanel(); return; }
  closePanel();
  $("#panel-body").innerHTML = appearHtml();
  const panel = $("#panel");
  panel.classList.add("open", "appearance");
  panel.setAttribute("aria-hidden", "false");
  panel.scrollTop = 0;
  APPEAR.base = null;                 // the places as they are now are where a slider moved back returns to
  appearPaintValues();
}

function setupAppearance() {
  $("#lib-appearance").addEventListener("click", (e) => { e.stopPropagation(); openAppearance(); });
  // the button is on while the panel shows Appearance (whatever closes it or shows a paper in it)
  new MutationObserver(() => paintAppearButton()).observe($("#panel"), { attributes: true, attributeFilter: ["class"] });
  const body = $("#panel-body");
  body.addEventListener("input", (e) => {
    const el = e.target;
    if (!appearShown() || !el.dataset.k) return;
    if (el.type === "range") appearSet(el.dataset.k, +el.value);
    else if (el.type === "checkbox") appearSet(el.dataset.k, el.checked);
  });
  body.addEventListener("click", (e) => {
    if (!appearShown()) return;
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "ap-reset") {
      const keep = { tiles: APPEAR.v.tiles };
      for (const [k, d] of Object.entries(APPEAR_DEFAULTS)) if (!(k in keep)) appearSet(k, d);
      return;
    }
    const seg = b.closest(".ap-seg");
    if (seg) { const r = APPEAR_ROWS.find((x) => x.key === seg.dataset.k); appearSet(r.key, r.seg[+b.dataset.i][0]); return; }
    const pre = b.closest(".ap-presets");
    if (pre) appearSet(pre.dataset.k, +b.dataset.p);
  });
  appearApply(false);
  paintAppearButton();
}
