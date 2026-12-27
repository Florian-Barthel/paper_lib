// The web links in a paper (not those of its bibliography), in the side views: the library's preview and the
// reader's "Paper notes" panel. The server finds them and says what they are (links.py): the paper's own project
// page, code, models, ... come first, then what it only mentions.

const PLINK_KIND = {
  project: ["Project page", "The paper's project page"], code: ["Code", "Source code"], demo: ["Demo", "A demo to try"],
  data: ["Data", "Models, datasets or files"], video: ["Video", "A video"], paper: ["Paper", "Another publication"], other: ["Link", "A web page"],
};
const PLINK_SHOWN = 5;          // of the ones only mentioned; the rest after a click

const plinkText = (url) => {
  let t = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
  try { t = decodeURIComponent(t); } catch { /* shown as it is */ }
  return t;
};

// el: where they go; url: what gives them; jump (reader): called with a place in the paper { p, y }
async function mountPaperLinks(el, url, jump = null) {
  if (!el) return;
  const want = el.dataset.want = String(Math.random());
  el.innerHTML = `<div class="p-h">Links in the paper</div><div class="p-note">Looking for links…</div>`;
  let d;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(r.status);
    d = await r.json();
  } catch { d = { links: [], failed: true }; }
  if (!el.isConnected || el.dataset.want !== want) return;
  const own = d.links.filter((l) => l.own), others = d.links.filter((l) => !l.own);
  let all = false;
  const row = (l) => {
    // (a github.io page that is not the paper's own is another project's)
    const [label, title] = l.kind === "project" && !l.own ? ["Project page", "Another project's page"] : PLINK_KIND[l.kind] || PLINK_KIND.other;
    const [p, y] = l.at;
    const where = `Page ${l.pages.map((n) => n + 1).join(", ")}`;
    return `<li class="pl-row"><span class="pl-kind pl-${esc(l.kind)}" title="${esc(title)}">${esc(label)}</span>
      <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}">${esc(plinkText(l.url))}</a>
      ${jump ? `<button class="pl-page" data-p="${p}" data-y="${y}" title="${esc(where)}: show it in the paper">p. ${p + 1}</button>` : `<span class="pl-page" title="${esc(where)}">p. ${p + 1}</span>`}</li>`;
  };
  const paint = () => {
    const some = all || others.length <= PLINK_SHOWN + 1 ? others : others.slice(0, PLINK_SHOWN);
    el.innerHTML = `<div class="p-h">Links in the paper</div>
      ${own.length ? `<ul class="pl-list pl-own">${own.map(row).join("")}</ul>` : ""}
      ${others.length ? `<div class="pl-sub">${own.length ? "Also mentioned" : "No own code or project page found. Mentioned:"}</div><ul class="pl-list">${some.map(row).join("")}</ul>` : ""}
      ${some.length < others.length ? `<button class="linkbtn pl-all">Show all ${others.length}</button>` : ""}
      ${d.links.length ? "" : `<div class="p-note">${d.failed ? "The links could not be read." : "None outside the bibliography."}</div>`}`;
  };
  paint();
  el.onclick = (e) => {
    if (e.target.closest(".pl-all")) { all = true; paint(); return; }
    const b = e.target.closest("button.pl-page");
    if (b && jump) jump({ p: +b.dataset.p, y: +b.dataset.y });
  };
}
