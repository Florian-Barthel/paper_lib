// The editor of an idea (ideas.js): one editable area that works like a Notion page, kept as Markdown (so the
// file in the library folder stays readable, and an idea written as plain text still opens).
//   typed at the start of a line, then a space:  #  ##  ###  headings · - * + bullets · 1. numbered ·
//   [] or [ ] a to-do · > a quote · ``` code;  --- then Enter: a line;  **bold** *italic* `code` ~~struck~~
//   Tab / Shift+Tab: a list item in / out · Backspace at the start: back to a plain line
// Notes and papers dragged in from the panel (box notes as their image, text notes as a quote, papers as a
// link to them) are kept as Markdown too: ![note](region image "paper:KEY|title|page"), [title](paper:KEY#note).

// ---------------------------------------------------------------------------- Markdown -> HTML
function mdInline(s) {
  let t = esc(s);
  const keep = [];
  const hold = (html) => { keep.push(html); return `\u0000${keep.length - 1}\u0000`; };
  t = t.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  t = t.replace(/\[([^\]\n]+)\]\(paper:([0-9a-f]{6,40})(?:#([\w-]+))?\)/g, (_, title, key, note) =>
    hold(ideaChip(title, key, note, true)));
  t = t.replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, (_, title, url) => hold(`<a href="${url}" target="_blank" rel="noopener">${title}</a>`));
  t = t.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>").replace(/__([^_\n]+)__/g, "<strong>$1</strong>");
  t = t.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>").replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>");
  t = t.replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
}

// a link to a paper of the library (and to one of its notes): opens it on a click
function ideaChip(title, key, note, escaped = false) {
  return `<a class="idea-paper" contenteditable="false" data-key="${esc(key)}"${note ? ` data-note="${esc(note)}"` : ""} href="#" title="Open the paper">${escaped ? title : esc(title)}</a>`;
}

// a dropped box note: its image, the note, the paper it is from
// (note: the box note it shows, so a click on it opens the paper at that box)
function ideaFigure(src, caption, key, ptitle, page, w, note) {
  w = Math.round(+w) || 0;
  return `<figure class="idea-embed" contenteditable="false" data-src="${esc(src)}" data-key="${esc(key || "")}"${note ? ` data-note="${esc(note)}"` : ""} data-ptitle="${esc(ptitle || "")}" data-page="${esc(String(page || ""))}"${w ? ` data-w="${w}" style="width:${w}px"` : ""}>
    <button class="idea-embed-x" title="Remove" tabindex="-1">×</button>
    <span class="idea-embed-size" title="Drag to resize (double-click: the size it came in)"></span>
    <img src="${esc(themedSrc(src))}" alt="" draggable="false" onerror="this.classList.add('gone')">
    <figcaption>${caption ? `<span class="idea-cap">${esc(caption)}</span>` : ""}${key ? `<span class="idea-src">— ${ideaChip(ptitle || "paper", key, note)}${page ? `, p. ${esc(String(page))}` : ""}</span>` : ""}</figcaption></figure>`;
}

function mdToHtml(md) {
  const lines = String(md || "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const listRe = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/;
  while (i < lines.length) {
    const ln = lines[i];
    if (/^```/.test(ln)) {                                   // code
      const body = [];
      for (i++; i < lines.length && !/^```\s*$/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(`<pre>${esc(body.join("\n")) || "<br>"}</pre>`);
      continue;
    }
    let m;
    if ((m = ln.match(/^(#{1,3})\s+(.*)$/))) { out.push(`<h${m[1].length}>${mdInline(m[2]) || "<br>"}</h${m[1].length}>`); i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(ln)) { out.push("<hr>"); i++; continue; }
    if ((m = ln.match(/^!\[([^\]]*)\]\((\S+?)(?:\s+"([^"]*)")?\)\s*$/))) {
      const [, cap, src, title] = m;
      const [kn, pt, pg, w] = (title || "").startsWith("paper:") ? title.slice(6).split("|") : ["", "", "", ""];
      const [k, note] = kn.split("#");
      out.push(ideaFigure(src, cap, k, pt, pg, w, note));
      i++;
      continue;
    }
    if (/^>\s?/.test(ln)) {                                  // quote (lines one after another)
      const body = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) body.push(mdInline(lines[i].replace(/^>\s?/, "")));
      out.push(`<blockquote>${body.join("<br>") || "<br>"}</blockquote>`);
      continue;
    }
    if (listRe.test(ln)) {                                   // lists, nested by their indent (2 spaces a level)
      const items = [];
      for (; i < lines.length && (m = lines[i].match(listRe)); i++) {
        items.push({ lvl: Math.floor(m[1].replace(/\t/g, "  ").length / 2), ol: /\d/.test(m[2]), todo: m[3] ? /x/i.test(m[3]) : null, html: mdInline(m[4]) });
      }
      out.push(ideaList(items, 0, { i: 0 }));
      continue;
    }
    if (!ln.trim()) { i++; continue; }
    out.push(`<p>${mdInline(ln)}</p>`);
    i++;
  }
  return out.join("") || "<p><br></p>";
}

function ideaList(items, lvl, at) {
  const first = items[at.i];
  const tag = first.ol ? "ol" : "ul", todo = first.todo !== null && !first.ol;
  let html = `<${tag}${todo ? ' class="todo"' : ""}>`;
  while (at.i < items.length && items[at.i].lvl >= lvl) {
    const it = items[at.i];
    if (it.lvl > lvl) { html = html.replace(/<\/li>$/, "") + ideaList(items, lvl + 1, at) + "</li>"; continue; }
    if (it.ol !== first.ol) break;
    html += `<li${todo ? ` data-checked="${it.todo ? "true" : "false"}"` : ""}>${it.html || "<br>"}</li>`;
    at.i++;
  }
  return html + `</${tag}>`;
}

// the text of an idea without its Markdown (for the list and the search)
function mdPlain(md) {
  return String(md || "")
    .replace(/^```.*$/gm, "")
    .replace(/^!\[([^\]]*)\]\(\S+?(?:\s+"paper:[^|"]*\|([^|"]*)[^"]*")?\)\s*$/gm, (_, cap, t) => `[image${cap ? ": " + cap : ""}${t ? " — " + t : ""}]`)
    .replace(/\[([^\]]+)\]\((?:paper:|https?:)[^)]*\)/g, "$1")
    .replace(/^\s*(#{1,6}|>|[-*+](\s+\[[ xX]\])?|\d+[.)])\s+/gm, "")
    .replace(/^\s*(-{3,}|\*{3,})\s*$/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "").replace(/(^|\W)[*_]([^*_\n]+)[*_](?=\W|$)/g, "$1$2");
}

// ---------------------------------------------------------------------------- HTML -> Markdown
function mdFromInline(node) {
  let s = "";
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { s += n.nodeValue.replace(/\u200b/g, "").replace(/\u00a0/g, " "); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.tagName.toLowerCase();
    if (n.classList.contains("idea-paper")) { s += `[${n.textContent.replace(/[[\]]/g, "")}](paper:${n.dataset.key}${n.dataset.note ? "#" + n.dataset.note : ""})`; continue; }
    if (tag === "br") { s += "\n"; continue; }
    if (tag === "ul" || tag === "ol") continue;               // (nested lists: written by their item)
    const inner = mdFromInline(n);
    if (!inner.trim()) { s += inner; continue; }
    const wrap = (m) => { const a = inner.match(/^\s*/)[0], b = inner.match(/\s*$/)[0]; return a + m + inner.trim() + m + b; };
    if (tag === "strong" || tag === "b" || n.style?.fontWeight >= 600) s += wrap("**");
    else if (tag === "em" || tag === "i") s += wrap("*");
    else if (tag === "code") s += "`" + inner + "`";
    else if (tag === "s" || tag === "strike" || tag === "del") s += wrap("~~");
    else if (tag === "a" && /^https?:/.test(n.getAttribute("href") || "")) s += `[${inner}](${n.getAttribute("href")})`;
    else s += inner;
  }
  return s;
}

function mdFromList(el, lvl) {
  const ol = el.tagName === "OL", todo = el.classList.contains("todo");
  const out = [];
  let k = 1;
  for (const li of el.children) {
    if (li.tagName !== "LI") { if (/^(UL|OL)$/.test(li.tagName)) out.push(...mdFromList(li, lvl + 1)); continue; }
    const mark = ol ? `${k++}.` : todo ? `- [${li.dataset.checked === "true" ? "x" : " "}]` : "-";
    out.push(`${"  ".repeat(lvl)}${mark} ${mdFromInline(li).replace(/\n+/g, " ").trim()}`);
    for (const sub of li.children) if (/^(UL|OL)$/.test(sub.tagName)) out.push(...mdFromList(sub, lvl + 1));
  }
  return out;
}

function htmlToMd(root) {
  const blocks = [];
  for (const el of root.children) {
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) { const t = mdFromInline(el).replace(/\n+/g, " ").trim(); if (t) blocks.push(`${"#".repeat(Math.min(3, +tag[1]))} ${t}`); }
    else if (tag === "ul" || tag === "ol") { const l = mdFromList(el, 0); if (l.length) blocks.push(l.join("\n")); }
    else if (tag === "blockquote") {
      const t = mdFromInline(el).trim();
      if (t) blocks.push(t.split("\n").map((x) => `> ${x}`.trimEnd()).join("\n"));
    } else if (tag === "pre") blocks.push("```\n" + el.textContent.replace(/\u200b/g, "").replace(/\n+$/, "") + "\n```");
    else if (tag === "hr") blocks.push("---");
    else if (tag === "figure" && el.classList.contains("idea-embed")) {
      const cap = (el.querySelector(".idea-cap")?.textContent || "").replace(/[[\]\n]/g, " ").trim();
      const w = el.dataset.w ? `|${el.dataset.w}` : "";
      const title = el.dataset.key || w ? ` "paper:${el.dataset.key || ""}${el.dataset.note ? "#" + el.dataset.note : ""}|${(el.dataset.ptitle || "").replace(/["|]/g, "'")}|${el.dataset.page || ""}${w}"` : "";
      blocks.push(`![${cap}](${el.dataset.src}${title})`);
    } else {
      const t = mdFromInline(el).trim();
      if (t) blocks.push(t.split("\n").map((x) => x.trim()).filter(Boolean).join("\n\n"));
    }
  }
  return blocks.join("\n\n");
}

// ---------------------------------------------------------------------------- the editing
const IDEA_BLOCKS = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,div,figure";

function ideaBlockAt(node, root) {
  let el = node?.nodeType === 3 ? node.parentElement : node;
  while (el && el !== root && !el.matches(IDEA_BLOCKS)) el = el.parentElement;
  return el && el !== root ? el : null;
}

// the text of the block before the caret
function ideaTextBefore(block, sel) {
  const r = document.createRange();
  r.setStart(block, 0);
  r.setEnd(sel.anchorNode, sel.anchorOffset);
  return r.toString();
}

function ideaSelectStart(block, len) {          // the first len characters of the block, selected
  const sel = getSelection(), r = document.createRange();
  const walk = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let left = len, node;
  r.setStart(block, 0);
  while ((node = walk.nextNode())) {
    if (node.nodeValue.length >= left) { r.setEnd(node, left); sel.removeAllRanges(); sel.addRange(r); return true; }
    left -= node.nodeValue.length;
  }
  return false;
}

const IDEA_MARKS = { "#": "h1", "##": "h2", "###": "h3", "-": "ul", "*": "ul", "+": "ul", "1.": "ol", "1)": "ol", "[]": "todo", "[ ]": "todo", ">": "blockquote", "```": "pre" };

// the caret: n characters into el (0: at its start)
function ideaCaretSet(el, n) {
  const sel = getSelection(), r = document.createRange();
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node, left = n;
  r.setStart(el, 0);
  while (n > 0 && (node = walk.nextNode())) {
    if (node.parentElement.closest("ul,ol") !== el.closest("ul,ol") && el.tagName === "LI" && node.parentElement.closest("li") !== el) continue;
    if (node.nodeValue.length >= left) { r.setStart(node, left); break; }
    left -= node.nodeValue.length;
  }
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

const ideaBlank = (el) => !el.textContent.replace(/\u200b/g, "").trim() && !el.querySelector("img,a,code");
const ideaIsList = (el) => el && (el.tagName === "UL" || el.tagName === "OL");
// the text of a list item, without the items nested in it
const ideaOwnText = (li) => [...li.childNodes].filter((c) => !ideaIsList(c)).map((c) => c.textContent).join("").replace(/\u200b/g, "");

function ideaRetag(el, tag) {                   // the same content in another kind of block
  const n = document.createElement(tag);
  if (tag === "pre") n.textContent = el.textContent.replace(/\u200b/g, "");
  else while (el.firstChild) n.appendChild(el.firstChild);
  if (ideaBlank(n)) n.innerHTML = "<br>";
  el.replaceWith(n);
  return n;
}

// a line made a list item (joining the list right before or after it, if of the same kind)
function ideaToList(block, kind) {
  const tag = kind === "ol" ? "OL" : "UL", todo = kind === "todo";
  const fits = (l) => l && l.tagName === tag && l.classList.contains("todo") === todo;
  const li = document.createElement("li");
  while (block.firstChild) li.appendChild(block.firstChild);
  if (ideaBlank(li)) li.innerHTML = "<br>";
  if (todo) li.dataset.checked = "false";
  let list = block.previousElementSibling;
  if (fits(list)) { list.appendChild(li); block.remove(); }
  else { list = document.createElement(tag); if (todo) list.className = "todo"; list.appendChild(li); block.replaceWith(list); }
  const next = list.nextElementSibling;
  if (fits(next)) { while (next.firstChild) list.appendChild(next.firstChild); next.remove(); }
  return li;
}

// a list item one level in: into the item before it
function ideaIndent(li) {
  const prev = li.previousElementSibling;
  if (!prev || prev.tagName !== "LI") return false;
  const list = li.parentElement;
  let sub = [...prev.children].filter(ideaIsList).at(-1);
  if (!sub) { sub = document.createElement(list.tagName); sub.className = list.className; prev.appendChild(sub); }
  sub.appendChild(li);
  if (sub.classList.contains("todo")) li.dataset.checked ||= "false"; else delete li.dataset.checked;
  return true;
}

// a list item one level out; out of the list it becomes a plain line. The items after it go with it (nested
// in it), so the order stays.
function ideaOutdent(li) {
  const list = li.parentElement, outer = list.parentElement?.tagName === "LI" ? list.parentElement : null;
  const rest = [];
  for (let n = li.nextElementSibling; n; n = n.nextElementSibling) rest.push(n);
  if (rest.length) {
    let sub = [...li.children].filter(ideaIsList).at(-1);
    if (!sub) { sub = document.createElement(list.tagName); sub.className = list.className; li.appendChild(sub); }
    rest.forEach((x) => sub.appendChild(x));
  }
  if (outer) {
    outer.after(li);
    if (!list.children.length) list.remove();
    const pl = li.parentElement;
    if (pl.classList.contains("todo")) li.dataset.checked ||= "false"; else delete li.dataset.checked;
    return li;
  }
  const subs = [...li.children].filter(ideaIsList);
  subs.forEach((x) => x.remove());
  const p = document.createElement("p");
  while (li.firstChild) p.appendChild(li.firstChild);
  if (ideaBlank(p)) p.innerHTML = "<br>";
  list.after(p);
  let ref = p;
  subs.forEach((x) => { ref.after(x); ref = x; });
  li.remove();
  if (!list.children.length) list.remove();
  return p;
}

// Enter: the block split at the caret, the rest in a new block of kind tag after it
function ideaSplit(block, tag) {
  const sel = getSelection(), r = document.createRange();
  r.setStart(sel.anchorNode, sel.anchorOffset);
  r.setEnd(block, block.childNodes.length);
  const rest = r.extractContents();
  const n = document.createElement(tag);
  n.appendChild(rest);
  [n, block].forEach((x) => {               // (a line break left at the end, or nothing: an empty line)
    const own = [...x.childNodes].filter((c) => !ideaIsList(c));
    if (!own.some((c) => c.textContent.replace(/\u200b/g, "") || (c.nodeType === 1 && c.matches("img,a,code"))))
      { own.forEach((c) => c.remove()); x.insertBefore(document.createElement("br"), x.firstChild); }
  });
  block.after(n);
  ideaCaretSet(n, 0);
  return n;
}

// the line made a heading, list, to-do, quote or code (its marker, the first len characters, taken away)
function ideaApplyMark(root, block, len, kind) {
  const sel = getSelection();
  const keep = sel.rangeCount ? ideaTextBefore(block, sel).length - len : 0;
  if (ideaSelectStart(block, len)) getSelection().deleteFromDocument();
  let now;
  if (kind === "todo" && block.tagName === "LI") {
    const list = block.parentElement;
    if (list.tagName === "UL") { list.classList.add("todo"); list.querySelectorAll(":scope > li").forEach((x) => { x.dataset.checked ||= "false"; }); }
    now = block;
  } else if (/^(ul|ol|todo)$/.test(kind)) now = ideaToList(block, kind);
  else now = ideaRetag(block, kind);
  ideaCaretSet(now, Math.max(0, keep));
}

// a paragraph with lists or other blocks in it (as some pastes leave it): made blocks side by side again
function ideaFlatten(root) {
  for (const el of [...root.children]) {
    if (!/^(P|DIV|H[1-6])$/.test(el.tagName)) continue;
    if (el.tagName === "DIV" && !el.querySelector("ul,ol,p,div,h1,h2,h3,blockquote,pre,hr,figure")) { ideaRetag(el, "p"); continue; }
    if (![...el.children].some((c) => /^(UL|OL|P|DIV|H[1-6]|BLOCKQUOTE|PRE|HR|FIGURE)$/.test(c.tagName))) continue;
    let run = null;
    for (const c of [...el.childNodes]) {
      if (c.nodeType === 1 && /^(UL|OL|P|DIV|H[1-6]|BLOCKQUOTE|PRE|HR|FIGURE)$/.test(c.tagName)) { el.before(c); run = null; }
      else if (c.nodeType === 3 && !c.nodeValue.trim() && !run) c.remove();
      else { if (!run) { run = document.createElement(el.tagName === "DIV" ? "p" : el.tagName); el.before(run); } run.appendChild(c); }
    }
    el.remove();
  }
}

function ideaEnsureBlocks(root) {               // text typed into the empty page goes into a paragraph
  ideaFlatten(root);
  for (const n of [...root.childNodes]) {
    if (n.nodeType === 3 ? n.nodeValue.trim() : n.nodeType === 1 && /^(SPAN|B|I|STRONG|EM|A|CODE|BR)$/.test(n.tagName)) {
      if (n.nodeType === 1 && n.tagName === "BR" && root.childNodes.length > 1) { n.remove(); continue; }
      const p = document.createElement("p");
      root.insertBefore(p, n);
      p.appendChild(n);
      const sel = getSelection();
      if (sel.rangeCount && p.contains(sel.anchorNode)) { /* the caret stays where it is */ }
    } else if (n.nodeType === 3 && !n.nodeValue.trim()) n.remove();
  }
  if (!root.firstElementChild) root.innerHTML = "<p><br></p>";
  const last = root.lastElementChild;           // always a line to write in after an image or a line
  if (last && /^(FIGURE|HR|PRE|UL|OL|BLOCKQUOTE)$/.test(last.tagName)) root.insertAdjacentHTML("beforeend", "<p><br></p>");
}

function ideaEmpty(root) {
  return !root.textContent.trim() && !root.querySelector("figure,hr,li,img");
}

function setupIdeaEditor(root, changed) {
  try { document.execCommand("defaultParagraphSeparator", false, "p"); } catch { /* old browser */ }
  const cmd = (c, v = null) => document.execCommand(c, false, v);
  // after a change: kept for undo a moment later (so typing is undone a stretch at a time), or at once (now)
  const after = (now = false) => { ideaEnsureBlocks(root); root.classList.toggle("empty", ideaEmpty(root)); changed(); ideaHistRecord(root, now); };
  const flush = () => ideaHistFlush(root);     // (before a change of the page's structure: the typing before it, its own step)

  // Cmd+Z / Cmd+Shift+Z (Ctrl+Z / Ctrl+Y): the idea's own history, as the changes made here are not the browser's
  const undoKey = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return 0;
    const k = e.key.toLowerCase();
    return k === "z" ? (e.shiftKey ? 1 : -1) : k === "y" && !e.shiftKey ? 1 : 0;
  };
  root.addEventListener("keydown", (e) => {
    const d = undoKey(e);
    if (!d) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    ideaHistStep(root, d, changed);
  });
  root.addEventListener("beforeinput", (e) => {      // (Edit › Undo in the menu)
    if (e.inputType === "historyUndo" || e.inputType === "historyRedo") { e.preventDefault(); ideaHistStep(root, e.inputType === "historyUndo" ? -1 : 1, changed); }
  });
  document.addEventListener("keydown", (e) => {      // also with nothing focused (after a drop, say)
    const d = undoKey(e);
    if (!d || LIB.page !== "ideas" || !IDEAS.open || root.contains(e.target) || e.target.closest?.("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    ideaHistStep(root, d, changed);
  });

  // an image: resized at its bottom right corner
  root.addEventListener("pointerdown", (e) => {
    const hd = e.target.closest(".idea-embed-size");
    if (!hd || e.button !== 0) return;
    e.preventDefault();
    flush();
    const fig = hd.closest("figure"), x0 = e.clientX, w0 = fig.getBoundingClientRect().width, max = root.clientWidth;
    hd.setPointerCapture(e.pointerId);
    fig.classList.add("sizing");
    const move = (ev) => {
      const w = Math.round(Math.min(max, Math.max(140, w0 + ev.clientX - x0)));
      fig.style.width = w + "px";
      fig.dataset.w = w;
    };
    const up = () => {
      hd.removeEventListener("pointermove", move);
      hd.removeEventListener("pointerup", up);
      hd.removeEventListener("pointercancel", up);
      fig.classList.remove("sizing");
      if (fig.dataset.w) after(true);
    };
    hd.addEventListener("pointermove", move);
    hd.addEventListener("pointerup", up);
    hd.addEventListener("pointercancel", up);
  });
  root.addEventListener("dblclick", (e) => {
    const fig = e.target.closest(".idea-embed-size")?.closest("figure");
    if (!fig || !fig.dataset.w) return;
    flush();
    delete fig.dataset.w;
    fig.style.width = "";
    after(true);
  });

  root.addEventListener("beforeinput", (e) => {
    const sel = getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    const block = ideaBlockAt(sel.anchorNode, root);
    if (e.inputType === "insertText" && e.data === " " && block) {
      const before = ideaTextBefore(block, sel);
      const kind = IDEA_MARKS[before];
      if (!kind || (block.tagName === "LI" && kind !== "todo") || block.tagName === "PRE") return;
      e.preventDefault();
      flush();
      ideaApplyMark(root, block, before.length, kind);
      after(true);
    }
  });

  root.addEventListener("keydown", (e) => {
    if (e.isComposing || undoKey(e)) return;
    const sel = getSelection();
    if (!sel.rangeCount) return;
    if (e.key === "Enter" || e.key === "Tab" || e.key === "Backspace" && sel.isCollapsed && ideaBlockAt(sel.anchorNode, root) && !ideaTextBefore(ideaBlockAt(sel.anchorNode, root), sel).length) flush();
    const block = ideaBlockAt(sel.anchorNode, root);
    if (e.key === "Tab") {
      e.preventDefault();
      const li = block?.closest("li");
      if (li && root.contains(li)) {
        const keep = ideaTextBefore(li, sel).length;
        const moved = e.shiftKey ? ideaOutdent(li) : ideaIndent(li) && li;
        if (moved) ideaCaretSet(moved, keep);
        after(true);
      }
      return;
    }
    if (!sel.isCollapsed || !block) return;
    const before = ideaTextBefore(block, sel);
    if (e.key === "Backspace" && !before.length) {
      if (/^(H[1-6]|BLOCKQUOTE|PRE)$/.test(block.tagName)) { e.preventDefault(); ideaCaretSet(ideaRetag(block, "p"), 0); after(true); return; }
      if (block.tagName === "LI") { e.preventDefault(); ideaCaretSet(ideaOutdent(block), 0); after(true); return; }
      const prev = block.previousElementSibling;           // an image or a line right before: removed
      if (prev && /^(FIGURE|HR)$/.test(prev.tagName)) { e.preventDefault(); prev.remove(); after(true); return; }
    }
    if (e.key !== "Enter" || e.shiftKey) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "e") { e.preventDefault(); ideaWrapCode(); after(true); }
      return;
    }
    const tag = block.tagName;
    if (tag === "P" && /^\s*(-{3,}|\*{3,})\s*$/.test(block.textContent)) {    // --- : a line
      e.preventDefault();
      const hr = document.createElement("hr"), p = document.createElement("p");
      p.innerHTML = "<br>";
      block.replaceWith(hr);
      hr.after(p);
      ideaCaretSet(p, 0);
      after(true);
      return;
    }
    if (tag === "LI") {                                   // a new item; Enter on an empty one: a level out
      e.preventDefault();
      if (!ideaOwnText(block).trim() && !block.querySelector(":scope > img, :scope > a")) ideaCaretSet(ideaOutdent(block), 0);
      else {
        const n = ideaSplit(block, "li");
        if (block.parentElement.classList.contains("todo")) n.dataset.checked = "false";
      }
      after(true);
      return;
    }
    if (tag === "BLOCKQUOTE") {                           // a quote: Enter on an empty one, or at the end of an empty line, leaves it
      e.preventDefault();
      if (ideaBlank(block)) { ideaCaretSet(ideaRetag(block, "p"), 0); after(true); return; }
      const restEmpty = !block.textContent.slice(before.length).replace(/\u200b/g, "").trim();
      if (restEmpty) {
        while (block.lastChild && (block.lastChild.nodeName === "BR" || (block.lastChild.nodeType === 3 && !block.lastChild.nodeValue.replace(/\u200b/g, "").trim()))) block.lastChild.remove();
        const p = document.createElement("p"); p.innerHTML = "<br>";
        block.after(p);
        ideaCaretSet(p, 0);
      } else document.execCommand("insertLineBreak");
      after(true);
      return;
    }
    if (/^H[1-6]$/.test(tag)) { e.preventDefault(); ideaSplit(block, "p"); after(true); return; }
    if (tag === "PRE") {                                  // code: new lines in it; Enter on an empty last line leaves it
      e.preventDefault();
      if (before.endsWith("\n") && !block.textContent.slice(before.length).trim()) {
        block.textContent = block.textContent.replace(/\n+$/, "");
        const p = document.createElement("p"); p.innerHTML = "<br>";
        block.after(p);
        ideaCaretSet(p, 0);
      } else document.execCommand("insertText", false, block.textContent.length === before.length && !before.endsWith("\n") ? "\n\n" : "\n");
      after(true);
      return;
    }
    if (tag === "P" || tag === "DIV") { e.preventDefault(); ideaSplit(block, "p"); after(true); }
  });

  // **bold**, *italic*, `code`, ~~struck~~ when the closing marks are typed
  root.addEventListener("input", (e) => {
    // (text that came in one piece, as from dictation: a marker at the start of a plain line still counts)
    if (e.inputType === "insertText" && (e.data || "").length > 1 && (e.data || "").includes(" ")) {
      const sel = getSelection(), block = sel.rangeCount && ideaBlockAt(sel.anchorNode, root);
      const m = block && block.tagName === "P" && block.textContent.match(/^(#{1,3}|[-*+]|1[.)]|\[ ?\]|>|```) /);
      if (m) ideaApplyMark(root, block, m[0].length, IDEA_MARKS[m[1]]);
      const b = ideaBlockAt(getSelection().anchorNode, root);     // **bold** etc. in it: shown as such
      if (b && !b.closest("pre") && b.children.length === b.querySelectorAll("br").length && /(\*\*|__|~~|`|\*|_)[^*_~`]+\1/.test(b.textContent)) {
        b.innerHTML = mdInline(b.textContent) + "&#8203;";
        const r = document.createRange(); r.selectNodeContents(b); r.collapse(false);
        getSelection().removeAllRanges(); getSelection().addRange(r);
      }
      after();
      return;
    }
    if (e.inputType === "insertText" && /[*`~_]/.test(e.data || "")) ideaInlineMarks(root);
    after();
  });

  root.addEventListener("paste", (e) => {
    const text = e.clipboardData?.getData("text/plain");
    if (text == null) return;
    e.preventDefault();
    flush();
    const sel = getSelection();
    if (!sel.isCollapsed) sel.deleteFromDocument();
    const block = sel.rangeCount && ideaBlockAt(sel.anchorNode, root);
    const md = /\n|^\s*(#{1,3}|[-*+]|\d+\.|>)\s|\*\*|`|\]\(paper:/.test(text);
    if (!md || !block || /^(PRE|LI)$/.test(block.tagName) || !text.includes("\n")) {
      if (md && block?.tagName !== "PRE") cmd("insertHTML", mdInline(text.replace(/\n+/g, " ")));
      else cmd("insertText", text);
      after(true);
      return;
    }
    // several lines: their blocks go between the blocks of the idea (the line split at the caret)
    const tmp = document.createElement("div");
    tmp.innerHTML = mdToHtml(text);
    const nodes = [...tmp.children];
    const before = ideaTextBefore(block, sel), restEmpty = !block.textContent.slice(before.length).replace(/\u200b/g, "").trim();
    let at = block;
    if (ideaBlank(block)) { nodes.forEach((n) => block.before(n)); block.remove(); at = null; }
    else if (!before.trim()) nodes.forEach((n) => block.before(n));
    else {
      if (!restEmpty) ideaSplit(block, block.tagName === "BLOCKQUOTE" ? "blockquote" : "p");
      let ref = at;
      nodes.forEach((n) => { ref.after(n); ref = n; });
    }
    const last = nodes.at(-1);
    if (last) ideaCaretSet(last, last.textContent.length);
    after(true);
  });

  root.addEventListener("click", (e) => {
    const chip = e.target.closest(".idea-paper");
    if (chip) {
      e.preventDefault();
      ideaSave();
      if (chip.dataset.note) openNote(chip.dataset.key, chip.dataset.note); else openLibraryPaper(chip.dataset.key);
      return;
    }
    if (e.target.closest(".idea-embed-x")) { flush(); e.target.closest("figure").remove(); after(true); return; }
    const fig = e.target.closest("figure.idea-embed");
    if (fig && fig.dataset.key && e.target.tagName === "IMG") { ideaSave(); ideaOpenFigure(fig); return; }
    const li = e.target.closest("ul.todo > li");               // the box in front of a to-do
    if (li && e.clientX < li.getBoundingClientRect().left + 22 && e.clientY < li.getBoundingClientRect().top + 26) {
      flush();
      li.dataset.checked = li.dataset.checked === "true" ? "false" : "true";
      after(true);
    }
  });
}

function ideaWrapCode() {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  document.execCommand("insertHTML", false, `<code>${esc(sel.toString())}</code>&#8203;`);
}

function ideaInlineMarks(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return;
  const node = sel.anchorNode;
  if (node.nodeType !== 3 || node.parentElement.closest("code,pre")) return;
  const before = node.nodeValue.slice(0, sel.anchorOffset);
  const rules = [[/\*\*([^*]+)\*\*$/, "strong"], [/__([^_]+)__$/, "strong"], [/~~([^~]+)~~$/, "s"], [/`([^`]+)`$/, "code"],
    [/(?<![*\w])\*([^*\s][^*]*)\*$/, "em"], [/(?<![_\w])_([^_\s][^_]*)_$/, "em"]];
  for (const [re, tag] of rules) {
    const m = before.match(re);
    if (!m) continue;
    const start = sel.anchorOffset - m[0].length;
    const r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, sel.anchorOffset);
    sel.removeAllRanges();
    sel.addRange(r);
    document.execCommand("insertHTML", false, `<${tag}>${esc(m[1])}</${tag}>&#8203;`);
    return;
  }
}

// ---------------------------------------------------------------------------- undo
// Each idea's own history while the app is open: the page and where the caret was, after each change.
const IDEA_HIST = { by: new Map(), id: null, t: 0 };
const IDEA_HIST_MAX = 300;

function ideaCaretGet(root) {
  const sel = getSelection();
  if (!sel.rangeCount || !root.contains(sel.anchorNode)) return null;
  const b = ideaBlockAt(sel.anchorNode, root);
  if (!b || b.matches("figure")) return null;
  return { b: [...root.querySelectorAll(IDEA_BLOCKS)].indexOf(b), n: ideaTextBefore(b, sel).length };
}

function ideaCaretPut(root, c) {
  const b = c && [...root.querySelectorAll(IDEA_BLOCKS)][c.b];
  if (!b || b.matches("figure")) return;
  root.focus({ preventScroll: true });
  ideaCaretSet(b, Math.min(c.n, b.textContent.length));
}

// an idea opened (or read again): its history kept if it ends where the idea is, else started anew
function ideaHistLoad(id, root, md) {
  clearTimeout(IDEA_HIST.t);
  IDEA_HIST.t = 0;
  IDEA_HIST.id = id;
  const h = IDEA_HIST.by.get(id);
  if (h && h.stack[h.i]?.md === md) { root.innerHTML = h.stack[h.i].html; return; }
  IDEA_HIST.by.set(id, { stack: [{ html: root.innerHTML, md, caret: null }], i: 0 });
}

function ideaHistPush(root) {
  const h = IDEA_HIST.by.get(IDEA_HIST.id);
  if (!h) return;
  const html = root.innerHTML;
  if (h.stack[h.i]?.html === html) return;
  h.stack.splice(h.i + 1);
  h.stack.push({ html, md: htmlToMd(root), caret: ideaCaretGet(root) });
  if (h.stack.length > IDEA_HIST_MAX) h.stack.shift();
  h.i = h.stack.length - 1;
}

function ideaHistRecord(root, now) {
  clearTimeout(IDEA_HIST.t);
  IDEA_HIST.t = 0;
  if (now) ideaHistPush(root);
  else IDEA_HIST.t = setTimeout(() => { IDEA_HIST.t = 0; ideaHistPush(root); }, 700);
}

function ideaHistFlush(root) {                 // typing not kept yet: kept now
  if (!IDEA_HIST.t) return;
  clearTimeout(IDEA_HIST.t);
  IDEA_HIST.t = 0;
  ideaHistPush(root);
}

// d = -1: undo, 1: redo
function ideaHistStep(root, d, changed) {
  ideaHistFlush(root);
  const h = IDEA_HIST.by.get(IDEA_HIST.id);
  const j = h ? h.i + d : -1;
  if (!h || j < 0 || j >= h.stack.length) return;
  const caret = d < 0 ? h.stack[h.i].caret : h.stack[j].caret;     // where the change undone or done again was made
  h.i = j;
  root.innerHTML = h.stack[j].html;
  root.classList.toggle("empty", ideaEmpty(root));
  ideaCaretPut(root, caret);
  changed();
}
