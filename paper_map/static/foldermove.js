// A folder of the library moved into another one: as a folder inside it, or merged with it (its papers and
// sub-folders go in there and it is gone). Asked in a dialog, opened by the ⇥ button on a folder in the list;
// a folder can also be dragged onto another one, in the list and on the Map (Edit mode), where
// a shorter dialog asks which of the two it should be. Undone with ⌘Z on the Map,
// or with the button of the message. Uses the globals of app.js and library.js.
"use strict";

const MOVE_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M3 12h11M10 7.5l4.5 4.5-4.5 4.5M20 4.5v15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const parentOf = (id) => (id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "");
const folderNamed = (parent, name) => LIB.data.folders.find((f) => (f.parent || "") === parent && f.name.toLowerCase() === name.toLowerCase());
const insideOf = (id, up) => id === up || id.startsWith(up + "/");
// whether a folder can be put inside another one ("" = the top of the library)
const canMoveFolder = (id, to) => !insideOf(to, id) && parentOf(id) !== to;

// was: the places of the folders to go back to when it is undone, if not the ones now
async function moveFolderTo(id, to, merge, was = null) {
  const name = id.split("/").pop(), layout = was || (isCanvasView() ? FMAP.layout : null);
  const d = await folderCall("/api/folder-move", "POST", { id, to, merge }).catch((e) => { toast(e.message, 5000); return null; });
  if (!d) { renderLibrary(); return false; }
  // the folder open in the list and the hidden folders go along (and back, when it is undone)
  const now = (x) => (insideOf(x, id) ? (d.id + x.slice(id.length)).replace(/^\//, "") : x);
  const path = FL.path, hidden = [...LIB.hidden];
  const there = path ? now(path) : path;
  FL.path = there;
  LIB.hidden = onlyTops(hidden.filter((x) => !(merge && x === id)).map(now));
  saveHidden();
  fmapRemember(merge ? `merging “${name}”` : `moving “${name}”`, layout, async () => {
    await folderCall(`/api/folder-move/${d.undo}/undo`, "POST");
    if (FL.path === there) FL.path = path;
    LIB.hidden = new Set(hidden);
    saveHidden();
  });
  const mine = FMAP.undo[FMAP.undo.length - 1];
  await renderLibrary();
  if (LIB.previewKey && !LIB.previewStack && $("#panel").classList.contains("open")) previewLibraryPaper(LIB.previewKey);     // (its folder)
  toastUndo(merge ? `“${name}” is merged into ${to ? `“${folderLabel(to)}”` : "the library"}.` : `“${name}” is now ${to ? `in “${folderLabel(to)}”` : "at the top of the library"}.`, mine);
  return true;
}
// a message with a button
function toastAct(msg, label, act) {
  toast(msg, 6000);
  const b = document.createElement("button");
  Object.assign(b, { className: "toast-act", textContent: label, type: "button" });
  b.onclick = () => { toast(""); act(); };
  $("#toast").append(" ", b);
}
// one that undoes the change it tells of, while that is the last one made
const toastUndo = (msg, change) => toastAct(msg, "Undo", () => { if (FMAP.undo[FMAP.undo.length - 1] === change) fmapUndo(); });

// On the Map a folder was dropped onto another one: a sub-folder of it, merged with it, or only placed there (as it
// is now; also with Esc or a click beside the dialog). was: the places from before the drag, so that one ⌘Z takes
// back all of it.
function dropFolderAsk(id, to, was) {
  const f = LIB.data?.folders.find((x) => x.id === id), t = LIB.data?.folders.find((x) => x.id === to);
  if (!f || !t) return;
  $("#folder-move")?.remove();
  const n = groupTree().find((g) => g.id === id)?.n || 0, papers = n === 1 ? "1 paper" : `${n} papers`;
  const subs = LIB.data.folders.some((x) => x.parent === id), same = folderNamed(to, f.name);
  const placed = FMAP.undo[FMAP.undo.length - 1];           // the drag itself, as ⌘Z knows it
  const dlg = document.createElement("dialog");
  dlg.id = "folder-move";
  dlg.setAttribute("aria-label", `Move the folder ${f.name} into ${t.name}`);
  dlg.innerHTML = `<form method="dialog">
    <h3>Move “${esc(f.name)}” into “${esc(folderLabel(to))}”?</h3>
    <button type="button" class="fm-opt" data-how="sub"><b>Make it a sub-folder</b><span>${same
      ? `There is a folder “${esc(same.name)}” in “${esc(t.name)}” already: the ${papers} go into it, and the two become one.`
      : `“${esc(f.name)}” becomes a folder in “${esc(t.name)}”, with its ${papers}.`}</span></button>
    <button type="button" class="fm-opt" data-how="merge"><b>Merge the contents</b><span>The ${papers}${subs ? " and the sub-folders" : ""} go into “${esc(t.name)}”. The folder “${esc(f.name)}” is then gone.</span></button>
    <div class="fm-foot">${treeOn() ? `<button type="submit" class="btn" autofocus>Cancel</button>` : `<button type="submit" class="btn" autofocus title="It only lies on top of the other folder on the map">Only place it here</button>`}</div>
  </form>`;
  document.body.appendChild(dlg);
  dlg.addEventListener("click", async (e) => {
    const how = e.target.closest("[data-how]")?.dataset.how;
    if (e.target === dlg) dlg.close();
    if (!how) return;
    dlg.querySelectorAll("button").forEach((b) => { b.disabled = true; });
    const last = FMAP.undo.length - 1, dragged = last >= 0 && FMAP.undo[last] === placed && placed.dragged === was;
    if (dragged) FMAP.undo.pop();                            // (one step back, not two)
    const ok = how === "sub" ? await moveFolderTo(id, same ? same.id : to, !!same, was) : await moveFolderTo(id, to, true, was);
    if (!ok && dragged) FMAP.undo.push(placed);
    dlg.close();
  });
  dlg.addEventListener("keydown", (e) => e.stopPropagation());
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

function moveFolderAsk(id, at = null) {
  const f = LIB.data?.folders.find((x) => x.id === id);
  if (!f) return;
  $("#folder-move")?.remove();
  const m = { merge: false, to: at, q: "" };
  const dlg = document.createElement("dialog");
  dlg.id = "folder-move";
  dlg.setAttribute("aria-label", `Move the folder ${f.name}`);
  dlg.innerHTML = `<form method="dialog">
    <h3>Move “${esc(f.name)}”</h3>
    <div class="seg"><button type="button" data-m="" class="on">Into a folder</button><button type="button" data-m="1">Merge with a folder</button></div>
    <input class="fm-q" type="search" placeholder="Find a folder…" autocomplete="off" spellcheck="false">
    <div class="fm-list"></div>
    <p class="fm-what"></p>
    <div class="fm-foot"><button type="button" class="btn" data-x>Cancel</button><button type="submit" class="btn primary" data-go>Move</button></div>
  </form>`;
  document.body.appendChild(dlg);
  const list = dlg.querySelector(".fm-list"), what = dlg.querySelector(".fm-what"), go = dlg.querySelector("[data-go]");
  const tree = groupTree(), colors = groupColors(LIB.data.folders.map((x) => x.id));
  const rows = [{ id: "", name: "", depth: 0, n: 0 }, ...tree.filter((g) => g.id)];
  const n = tree.find((g) => g.id === id)?.n || 0, papers = n === 1 ? "1 paper" : `${n} papers`;
  const allowed = (to) => (m.merge ? !insideOf(to, id) : canMoveFolder(id, to));

  const paint = () => {
    const q = m.q.trim().toLowerCase();
    list.innerHTML = rows.filter((g) => !q || (g.id && folderLabel(g.id).toLowerCase().includes(q))).map((g) => {
      const c = colors[g.id], label = g.id ? (q ? folderLabel(g.id) : g.name) : m.merge ? "Unsorted (no folder)" : "Top of the library";
      return `<button type="button" class="fm-to${m.to === g.id ? " on" : ""}" data-to="${esc(g.id)}" style="padding-left:${8 + (q ? 0 : g.depth * 18)}px"${allowed(g.id) ? "" : " disabled"} title="${esc(g.id ? folderLabel(g.id) : label)}">
        <span class="fm-dot" style="background:${c ? c[1] : "#c9ced6"}"></span><span class="fm-name">${esc(label)}</span><span class="fm-n">${g.id ? g.n : ""}</span></button>`;
    }).join("") || `<p class="fm-what">No folder of this name.</p>`;
    say();
  };
  // what will happen, before it does. Moved to where a folder of its name is already: the two are merged
  const same = () => (m.to !== null && !m.merge ? folderNamed(m.to, f.name) : null);
  const say = () => {
    const ok = m.to !== null && allowed(m.to), s = ok && same();
    dlg.querySelectorAll("[data-m]").forEach((b) => b.classList.toggle("on", !!b.dataset.m === m.merge));
    go.disabled = !ok;
    go.textContent = m.merge || s ? "Merge" : "Move";
    const where = m.to ? `“${folderLabel(m.to)}”` : "";
    what.textContent = !ok ? (m.merge ? `Choose the folder that gets the ${papers} of “${f.name}”.` : `Choose the folder that “${f.name}” (${papers}) goes into.`)
      : s ? `There is a folder “${s.name}” ${m.to ? `in ${where}` : "at the top"} already: the ${papers} go into it, and the two become one.`
      : m.merge ? (m.to ? `The ${papers} and the sub-folders of “${f.name}” go into ${where}; sub-folders with the same name become one. The folder “${f.name}” is then gone.`
        : `The ${papers} of “${f.name}” itself go to Unsorted, its sub-folders to the top of the library. The folder is then gone.`)
      : `“${f.name}” becomes a folder ${m.to ? `in ${where}` : "at the top of the library"}, with its ${papers}.`;
  };
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg || e.target.closest("[data-x]")) { dlg.close(); return; }
    const mode = e.target.closest("[data-m]"), to = e.target.closest("[data-to]");
    if (mode) { m.merge = !!mode.dataset.m; if (m.to !== null && !allowed(m.to)) m.to = null; paint(); }
    if (to) { m.to = to.dataset.to; list.querySelectorAll(".fm-to").forEach((x) => x.classList.toggle("on", x === to)); say(); }
  });
  dlg.querySelector(".fm-q").addEventListener("input", (e) => { m.q = e.target.value; paint(); });
  dlg.addEventListener("keydown", (e) => e.stopPropagation());             // (not the library's own keys)
  dlg.querySelector("form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    const s = same();
    go.disabled = true;
    go.textContent = "Moving…";
    await moveFolderTo(id, s ? s.id : m.to, m.merge || !!s);
    dlg.close();
  });
  dlg.addEventListener("close", () => dlg.remove());
  paint();
  dlg.showModal();
  dlg.querySelector(".fm-q").focus();
  list.querySelector(".fm-to.on")?.scrollIntoView({ block: "center" });
}
