// Back, at the left of the top bar on every page, goes through all that was shown before: the pages (Library, Notes,
// Ideas, History, Settings, …) and the papers, each paper in the view and at the place it was left. It is the
// browser's own way back (its button and Alt+← do the same); what each step was is kept with it, for the button's
// words. Also here: the menu at the right end of the bar. Uses the globals of app.js and library.js.
"use strict";

const PAGES = { start: "Start", history: "History", library: "Library", notes: "Notes", ideas: "Ideas", settings: "Settings", nopdf: "Papers without a PDF" };

const NAV = (() => {
  // the steps: [{hash, title, scroll, mode}], and which one is shown (its number is in the browser's history too)
  let list = [], i = -1;
  try { list = JSON.parse(sessionStorage.getItem("paper-map-nav") || "[]"); } catch { /* private window */ }
  const save = () => { try { sessionStorage.setItem("paper-map-nav", JSON.stringify(list)); } catch { /* private window */ } };
  const here = () => location.hash.replace(/^#/, "");
  const nameOf = (s) => (!s ? "" : s.hash.startsWith("job=") ? s.title || "Paper" : PAGES[s.hash || "start"] || "");

  // the paper on the screen is about to be left: where it was
  function leave() {
    const s = list[i];
    if (!s || !state.jobId || s.hash !== "job=" + state.jobId) return;
    s.title = state.paper?.title || $("#paper-title").textContent || s.title || "";
    if (state.paper) Object.assign(s, { scroll: $("#reader").scrollTop, mode: state.mode });
    save();
  }
  // the address has changed: a new step (what came after the one left is gone), or one gone back or forward to.
  // Returns the step if it was one from before.
  function arrive() {
    const k = history.state?.nav, before = Number.isInteger(k);
    if (before) i = k;
    else {
      i++;
      list.length = i;
      history.replaceState({ nav: i }, "");
    }
    if (list[i]?.hash !== here()) list[i] = { hash: here() };
    save();
    paint();
    return before ? list[i] : null;
  }
  // the page shown instead of the one asked for (a paper that is not open any more)
  function instead(hash) {
    history.replaceState(history.state, "", "#" + hash);
    if (i >= 0) list[i] = { hash };
    save();
    paint();
  }
  function paint() {
    const b = $("#btn-back"), to = i > 0 ? nameOf(list[i - 1]) || "Back" : "";
    b.disabled = i < 1;
    $("#back-title").textContent = to || "Back";
    b.title = i < 1 ? "Back: nothing visited before this" : to === "Back" ? "Back" : `Back to “${to}”`;
  }
  const back = () => { if (i > 0) history.back(); };
  return { leave, arrive, instead, paint, back };
})();

// ---------------------------------------------------------------------------- the menu
function closeMenu() {
  $("#main-menu").hidden = true;
  $("#btn-menu").setAttribute("aria-expanded", "false");
}
function openMenu() {
  const m = $("#main-menu"), r = $("#btn-menu").getBoundingClientRect();
  // the Map's own entries, only there
  $("#mm-lib").hidden = LIB.page !== "library" || ![...$("#mm-lib").children].some((b) => !b.hidden);
  m.hidden = false;
  m.style.top = r.bottom + 6 + "px";
  m.style.right = Math.max(8, innerWidth - r.right) + "px";
  $("#btn-menu").setAttribute("aria-expanded", "true");
}
// the menu's button is blue on the pages it leads to, and has a dot while something chosen in it changes the Map:
// edit mode is on, or folders are hidden
function paintMenuButton() {
  const b = $("#btn-menu"), canvas = LIB.page === "library" && isCanvasView();
  const edit = canvas && LIB.view === "map" && LIB.edit, hidden = canvas && $("#lib-groups").classList.contains("on");
  b.classList.toggle("on", ["settings", "nopdf", "history"].includes(LIB.page));
  b.classList.toggle("dot", edit || hidden);
  b.title = ["Menu: history, settings and more", edit && "edit mode is on", hidden && "some folders are hidden"].filter(Boolean).join(" · ");
}

function setupNav() {
  $("#btn-back").onclick = NAV.back;
  $("#btn-menu").onclick = () => ($("#main-menu").hidden ? openMenu() : closeMenu());
  $("#btn-history").onclick = () => goPage("history");
  $("#btn-settings").onclick = () => goPage("settings");
  $("#main-menu").addEventListener("click", (e) => { if (e.target.closest("button")) closeMenu(); }, true);
  document.addEventListener("pointerdown", (e) => { if (!$("#main-menu").hidden && !e.target.closest("#main-menu, #btn-menu")) closeMenu(); });
  document.addEventListener("keydown", (e) => {
    if ($("#main-menu").hidden) return;
    if (e.key === "Escape") { e.stopPropagation(); closeMenu(); $("#btn-menu").focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const all = [...$("#main-menu").querySelectorAll("button")].filter((b) => b.offsetParent), at = all.indexOf(document.activeElement);
    all[at < 0 ? (e.key === "ArrowDown" ? 0 : all.length - 1) : (at + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
  }, true);
  addEventListener("resize", () => { if (!$("#main-menu").hidden) closeMenu(); });
}
