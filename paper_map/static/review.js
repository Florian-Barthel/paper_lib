// Review view: the official review form of a conference, filled in next to your notes. Drag a note
// into a text field to add it there as a bullet point. Uses the globals of app.js and reader.js.
"use strict";

// The forms, field by field. type: "line" (one line), "text" (a text box) or "radio" (options).
const REVIEW_FORMS = {
  cvpr: {
    name: "CVPR",
    fields: [
      { id: "title", label: "Title", required: true, type: "line", help: "Brief summary of your review." },
      {
        id: "summary", label: "Paper Summary", required: true, type: "text",
        help: "Summarize in your own words the paper, its key ideas, its contributions and their significance. This summary will help the AC and the authors understand the rest of your review and be confident that you understand the paper.",
      },
      {
        id: "strengths", label: "Paper Strengths", required: true, type: "text",
        help: "List anything that you think could be of interest to readers and explain why. For example:",
        bullets: [
          "What did you learn from the paper?",
          "Is there a key idea that could inspire others (remember that simple but powerful ideas can be more impactful than overly complicated architectures)?",
          "Does the paper present significant results that are likely of interest to people in the community?",
        ],
      },
      {
        id: "major_weaknesses", label: "Major Weaknesses", required: true, type: "text",
        help: "Describe here as carefully as possible the weaknesses that you think could justify a rejection. Major weaknesses include:",
        bullets: [
          "The paper does not provide sufficient evidence to support the claims it makes.",
          "The claims made by the paper are not novel. (you have to provide citations)",
          "The claims made by the paper are not meaningful or of possible interest to the community.",
        ],
        after: "Remember that a submission is not required to compare to closed source papers per a recent PAMI-TC motion, or papers that are only on arxiv (per earlier PAMI-TC motion).",
      },
      {
        id: "minor_weaknesses", label: "Minor Weaknesses", required: true, type: "text",
        help: "Mention here the weaknesses that are easy to fix in a revision of the paper, such as occasional typographic errors and minor unclear points.",
      },
      {
        id: "recommendation", label: "Preliminary Recommendation", required: true, type: "radio",
        options: [["6", "Accept"], ["5", "Weak Accept"], ["4", "Borderline Accept"], ["3", "Borderline Reject"], ["2", "Weak Reject"], ["1", "Reject"]],
      },
      {
        id: "justification", label: "Justification For Recommendation And Suggestions For Rebuttal", required: true, type: "text",
        help: "Carefully balance in your answer the strengths and weaknesses to justify your recommendation. Explain to the authors what you would like to see clarified in order to change your opinion about the paper. You may request clarifications, additional illustrations, or small experiments that could be reasonably run within the rebuttal phase with academic resources. You should not request substantial additional experiments for the rebuttal, or penalize for lack of additional experiments. Please see the reviewer guidelines for more details.",
      },
      {
        id: "confidence", label: "Confidence Level", required: true, type: "radio",
        options: [
          ["5", "Expert", "The reviewer is an authority in the specific subfield addressed by the paper. They are extremely confident in their evaluation and understanding of the work."],
          ["4", "High Confidence", "The reviewer has strong expertise in the area. They are highly familiar with the relevant literature and can critically evaluate the paper."],
          ["3", "Moderate Confidence", "The reviewer is reasonably knowledgeable about the topic. They understand the paper's methodology and results but may not be a leading expert in the specific subfield."],
          ["2", "Low Confidence", "The reviewer has some familiarity with the topic but does not have deep expertise. They might understand the paper but feel unsure about their evaluation"],
          ["1", "Not Confident", "The reviewer is unfamiliar with the topic, had difficulty understanding the paper, or is outside their area of expertise. Their judgment is likely unreliable."],
        ],
      },
      { id: "confidential_comments", label: "Confidential Comments To AC", required: false, type: "text" },
    ],
  },
};

const REVIEW = { job: null, loaded: null, data: { form: "cvpr", fields: {} }, saveTimer: null };

function reviewForm() { return REVIEW_FORMS[REVIEW.data.form] || REVIEW_FORMS.cvpr; }

function loadReview() {
  flushReview();                      // a save still waiting goes to its own paper first
  const job = state.jobId;
  REVIEW.job = job;
  REVIEW.data = { form: "cvpr", fields: {} };
  REVIEW.loaded = fetch(`/api/jobs/${job}/review`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((d) => {
    if (state.jobId !== job) return;
    REVIEW.data = { form: d.form in REVIEW_FORMS ? d.form : "cvpr", fields: d.fields || {} };
  });
  return REVIEW.loaded;
}

// Saved a moment after the last change; the review is taken right away, for the paper it belongs to
// (REVIEW.job), so switching papers meanwhile can never save one paper's review to another.
let pendingReview = null;
function saveReview() {
  const job = REVIEW.job;
  if (!job || job !== state.jobId) return;
  clearTimeout(REVIEW.saveTimer);
  $("#rv-saved").textContent = "Saving…";
  pendingReview = { job, body: JSON.stringify({ ...REVIEW.data, updated: Date.now() }) };
  REVIEW.saveTimer = setTimeout(flushReview, 500);
}

async function flushReview() {
  clearTimeout(REVIEW.saveTimer);
  const p = pendingReview;
  pendingReview = null;
  if (!p) return;
  try {
    const r = await fetch(`/api/jobs/${p.job}/review`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: p.body, keepalive: true,
    });
    if (!r.ok) throw new Error();
    if (state.jobId === p.job) $("#rv-saved").textContent = "Saved";
  } catch {
    $("#rv-saved").textContent = "Not saved";
    toast("Could not save the review.", 4000);
  }
}
addEventListener("pagehide", flushReview);

let reviewRun = 0;
async function renderReviewPage() {
  if (!state.paper) return;
  const run = ++reviewRun, job = state.jobId;
  if (REVIEW.job !== job) loadReview();
  if (READER.notesJob !== job) loadNotes();
  await Promise.all([REVIEW.loaded, READER.notesLoaded]);
  const notes = READER.notes.filter((n) => !n.draft && n.text.trim());
  await locateNotes(notes, job);
  if (run !== reviewRun || state.mode !== "review") return;
  renderReviewFields();
  renderReviewNotes();
}

function renderReviewFields() {
  const form = reviewForm(), vals = REVIEW.data.fields;
  $("#rv-form-name").textContent = `${form.name} review form`;
  const help = (f) => (f.help || f.bullets || f.after ? `<div class="rv-help">${f.help ? `<p>${esc(f.help)}</p>` : ""}${f.bullets ? `<ul>${f.bullets.map((b) => `<li>${esc(b)}</li>`).join("")}</ul>` : ""}${f.after ? `<p>${esc(f.after)}</p>` : ""}</div>` : "");
  $("#rv-fields").innerHTML = form.fields.map((f) => {
    const v = vals[f.id] || "";
    let input;
    if (f.type === "line") input = `<input class="rv-input" data-f="${f.id}" value="${esc(v)}">`;
    else if (f.type === "radio") {
      input = `<div class="rv-radios">${f.options.map(([val, label, desc]) => `
        <label class="rv-radio${v === val ? " on" : ""}"><input type="radio" name="rv-${f.id}" data-f="${f.id}" value="${esc(val)}"${v === val ? " checked" : ""}>
          <span class="rv-val">${esc(val)}</span><span class="rv-opt"><b>${esc(label)}</b>${desc ? `<span>${esc(desc)}</span>` : ""}</span></label>`).join("")}</div>`;
    } else input = `<textarea class="rv-text" data-f="${f.id}" rows="3" placeholder="Drag notes here, or write">${esc(v)}</textarea>`;
    return `<section class="rv-field" data-f="${f.id}">
      <div class="rv-label">${esc(f.label)}${f.required ? `<span class="rv-req">*</span>` : ""}
        <button class="rv-copy" data-f="${f.id}" title="Copy this answer">Copy</button></div>
      ${help(f)}${input}</section>`;
  }).join("");
  $("#rv-fields").querySelectorAll("textarea").forEach(fitReviewText);
  $("#rv-saved").textContent = "";
}

function fitReviewText(ta) {
  ta.style.height = "auto";
  ta.style.height = Math.max(84, ta.scrollHeight + 2) + "px";
}

// "L127" (printed line number) or "p. 3, l. 21"
function noteLineLabel(w) {
  if (!w) return "";
  if (w.line != null) return `L${w.line}`;
  if (w.supp_page) return `Supp. p. ${w.supp_page}${w.page_line != null ? `, l. ${w.page_line}` : ""}`;
  if (w.page_line != null) return `p. ${w.page}, l. ${w.page_line}`;
  return w.page ? `p. ${w.page}` : "";
}

// a note on a box (a figure, a formula) is on a page, not on a line
const noteAt = (n) => {
  const w = noteWhere.get(noteWhereKey(n, state.jobId));
  return noteLineLabel(n.box && w ? { ...w, line: null, page_line: null } : w);
};

function noteBullet(n) {
  const line = $("#rv-lines").checked ? noteAt(n) : "";
  const text = n.text.trim().replace(/\s*\n\s*/g, " ");
  return `- ${line ? line + ": " : ""}${text}`;
}

// the notes, by category in the palette's order, each in reading order; draggable
function renderReviewNotes() {
  const job = state.jobId;
  const notes = READER.notes.filter((n) => !n.draft && n.text.trim());
  const list = $("#rv-notes-list");
  if (!notes.length) {
    list.innerHTML = `<p class="rv-empty">No notes yet. In the reader, select text in the paper to write a note about it.</p>`;
    return;
  }
  const rank = (id) => { const i = READER.activeColors.indexOf(id); return i < 0 ? 100 + NOTE_COLORS.findIndex((c) => c.id === id) : i; };
  const order = (n) => (noteWhere.get(noteWhereKey(n, job)) || {}).order || [Infinity];
  const groups = new Map();
  for (const n of notes) {
    const c = noteColor(n.color).id;
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(n);
  }
  const html = [];
  for (const c of [...groups.keys()].sort((a, b) => rank(a) - rank(b))) {
    const col = noteColor(c);
    html.push(`<div class="rv-group" style="${noteColorVars(col)}"><div class="rv-group-head"><span class="np-dot"></span>${esc(categoryLabel(c))}</div>`);
    for (const n of groups.get(c).sort((a, b) => { const p = order(a), q = order(b); return p[0] - q[0] || (p[1] ?? 0) - (q[1] ?? 0); })) {
      const line = noteAt(n);
      html.push(`<div class="rv-note" draggable="true" data-n="${esc(n.id)}" title="Drag into a field">
        <div class="rv-note-text">${line ? `<span class="np-line">${esc(line)}</span>` : ""}${esc(n.text)}</div>
        <div class="rv-note-used"></div></div>`);
    }
    html.push(`</div>`);
  }
  list.innerHTML = html.join("");
  markUsedNotes();
}

// tag the notes already in a field ("in Strengths")
function markUsedNotes() {
  const form = reviewForm(), vals = REVIEW.data.fields;
  const norm = (t) => t.toLowerCase().replace(/\s+/g, " ").trim();
  $("#rv-notes-list").querySelectorAll(".rv-note").forEach((el) => {
    const n = READER.notes.find((x) => x.id === el.dataset.n);
    if (!n) return;
    const t = norm(n.text);
    const used = form.fields.filter((f) => f.type !== "radio" && vals[f.id] && norm(vals[f.id]).includes(t)).map((f) => f.label);
    el.classList.toggle("used", used.length > 0);
    el.querySelector(".rv-note-used").textContent = used.length ? "✓ in " + used.join(", ") : "";
  });
}

function reviewAnswerText(f) {
  const v = REVIEW.data.fields[f.id] || "";
  if (f.type !== "radio") return v;
  const o = f.options.find((x) => x[0] === v);
  return o ? `${o[0]}: ${o[1]}` : "";
}

function setupReviewPage() {
  const fields = $("#rv-fields");
  let usedTimer = null;
  fields.addEventListener("input", (e) => {
    const el = e.target.closest("[data-f]");
    if (!el) return;
    REVIEW.data.fields[el.dataset.f] = el.value;
    if (el.tagName === "TEXTAREA") fitReviewText(el);
    if (el.type === "radio") el.closest(".rv-radios").querySelectorAll(".rv-radio").forEach((l) => l.classList.toggle("on", l.contains(el)));
    saveReview();
    clearTimeout(usedTimer);
    usedTimer = setTimeout(markUsedNotes, 300);
  });
  fields.addEventListener("click", async (e) => {
    const b = e.target.closest(".rv-copy");
    if (!b) return;
    const f = reviewForm().fields.find((x) => x.id === b.dataset.f);
    try { await navigator.clipboard.writeText(reviewAnswerText(f)); toast("Copied.", 1200); } catch { toast("Could not copy.", 2000); }
  });
  $("#rv-copy-all").addEventListener("click", async () => {
    const text = reviewForm().fields.map((f) => `${f.label}\n${reviewAnswerText(f)}`).join("\n\n");
    try { await navigator.clipboard.writeText(text); toast("Review copied.", 1500); } catch { toast("Could not copy.", 2000); }
  });

  // drag a note into a text field: it is added there as a bullet point, at the end
  const list = $("#rv-notes-list");
  list.addEventListener("dragstart", (e) => {
    const el = e.target.closest(".rv-note");
    if (!el) return;
    const n = READER.notes.find((x) => x.id === el.dataset.n);
    if (!n) return;
    e.dataTransfer.setData("application/x-paper-note", n.id);
    e.dataTransfer.setData("text/plain", noteBullet(n));
    e.dataTransfer.effectAllowed = "copy";
    el.classList.add("dragging");
    document.body.classList.add("rv-dragging");
  });
  list.addEventListener("dragend", (e) => {
    e.target.closest(".rv-note")?.classList.remove("dragging");
    document.body.classList.remove("rv-dragging");
    fields.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop"));
  });
  const target = (e) => e.target.closest?.("textarea.rv-text");
  fields.addEventListener("dragover", (e) => {
    const ta = target(e);
    if (!ta || !Array.from(e.dataTransfer.types || []).includes("application/x-paper-note")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    fields.querySelectorAll(".drop").forEach((x) => x !== ta && x.classList.remove("drop"));
    ta.classList.add("drop");
  });
  fields.addEventListener("dragleave", (e) => { const ta = target(e); if (ta && !ta.contains(e.relatedTarget)) ta.classList.remove("drop"); });
  fields.addEventListener("drop", (e) => {
    const ta = target(e);
    if (!ta) return;
    const n = READER.notes.find((x) => x.id === e.dataTransfer.getData("application/x-paper-note"));
    if (!n) return;
    e.preventDefault();
    ta.classList.remove("drop");
    const before = ta.value.replace(/\s+$/, "");
    ta.value = (before ? before + "\n" : "") + noteBullet(n);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    ta.classList.add("added");
    setTimeout(() => ta.classList.remove("added"), 700);
  });

  const lines = $("#rv-lines");
  try { lines.checked = localStorage.getItem("paper-map-review-lines") !== "0"; } catch { /* private */ }
  lines.addEventListener("change", () => {
    try { localStorage.setItem("paper-map-review-lines", lines.checked ? "1" : "0"); } catch { /* private */ }
  });
}
