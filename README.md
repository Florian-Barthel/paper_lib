# Paper Lib

**TL;DR:** a paper reader and library for visual people.

Clicking on a reference no longer jumps to the bibliography on the final page: it opens a preview of the paper with
its teaser and abstract.

<img src="assets/reader.png" width="720" alt="The reader: the paper in the middle, a card for every cited work in the margin, and a cited paper's details in the side panel">

*The reader, with a cited paper open in the side panel.*

I never remember a paper's title, but I always remember its teaser image. That is why every paper in the library is
saved with a small teaser thumbnail.

<img src="assets/teaser.jpg" width="720" alt="The library on the Map: every folder a coloured box of its papers, sub-folders inside it, each paper with its Figure 1">

*The library on the Map: every folder a coloured box of its papers (sub-folders inside it), every paper with its Figure 1.*

## Features

- **Reader** with a card for every cited paper in the margin; click a card for its abstract, authors and your notes, or
  read the cited paper itself. Links and figure references in the PDF work. Cards of papers already in your library
  have a green border, and authors who also wrote the open paper are highlighted.
- **Notes** on selected text, in colours you can name (strengths, weaknesses, …), plus a bullet list of notes on the
  paper as a whole. All notes are listed by section or category.
- **Review** page with the official CVPR review form; drag notes into the answers.
- **Library** in a plain folder that you can **sync across your computers through your own private cloud** (OneDrive,
  iCloud Drive, Dropbox, Google Drive): papers, notes and reviews live there, not on anyone's server. Every paper is a
  PDF **named after its title**, in real folders and sub-folders, so the library makes sense without the app too.
  View it as a list, a grid, a zoomable **map** of all papers with every folder as a square, or a **connections**
  map that clusters papers that cite each other. Add a **reading list**
  and supplementary material.
- **Add papers** by PDF, arXiv ID or link, or paste a text with many links to add them all at once.
- **Cited by**: which papers in your library, and which papers anywhere (Semantic Scholar), cite the open paper.
- Conferences are found automatically (also from arXiv comments such as "Accepted to CVPR 2025").

## Install

You need **git** and **[uv](https://docs.astral.sh/uv/)**. uv installs Python and all dependencies by itself.

1. Install uv (once), then open a new terminal:

   ```powershell
   powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"   # Windows
   ```

   ```bash
   curl -LsSf https://astral.sh/uv/install.sh | sh                                        # macOS / Linux
   ```

2. Get the code and start it (the first start downloads Python and the dependencies, which takes a minute):

   ```bash
   git clone https://github.com/Florian-Barthel/paper_lib.git
   cd paper_lib
   uv run python -m paper_map
   ```

Your browser opens at http://127.0.0.1:8765. Drop a PDF on the page, pick one with **Choose PDF…**, or type an arXiv ID
or PDF link (e.g. `2304.02643`). Options: `--port 9000`, `--no-browser`, `--host 0.0.0.0` (reachable from other
computers in your network; there is no login, so only on networks you trust). To update: `git pull` and start again.

**Where things are kept.** Open **Settings** (the gear) and choose a **library folder**, ideally inside a private
cloud folder (OneDrive, iCloud Drive, Dropbox, Google Drive): your papers, notes, reviews and reading list are saved
there, and your cloud syncs them. Install Paper Lib on another computer, point it to the same folder, and you
continue where you left off. Until you choose one, the library is in `.cache/library`. Lookups of cited papers are
cached in `.cache`, so a paper opens instantly the second time.

## Using it

**Reader / Notes / Review** in the top bar switches views.

- **Reader**: the paper with a card next to every citation and a line to it. Papers cited together share one box.
  Zoom with Ctrl + wheel or `+` / `-`; hold Ctrl and drag to pan.
- **Notes**: select text to write a note; press Enter to save it (Shift+Enter for a new line). It moves into the
  margin beside its text. Pick a colour first to set the category.
- **Review**: the conference's review questions beside your notes; drag a note into an answer to add it as a bullet.
  **Copy all** copies the whole review. Other conferences' forms go in `REVIEW_FORMS` in `paper_map/static/review.js`.
- **Read this paper** in a card's side panel opens that cited paper the same way; **← Back** returns.

**Library** (top left) shows the saved papers with their Figure 1. The top bar holds the count, the library folder
and the controls: **List / Grid / Map / Connections**, **Large / Small**, **Conferences** (shows or hides the conference
tags on the cards), **Tiles** (Map only), **Visible groups** (an eye per folder and sub-folder shows or hides it; Alt+click shows
only that one; the Map packs the folders still shown anew, without gaps, and keeps its places for when all are
shown again), **Collapse all**, **Reading list**, **New folder**,
**Add paper**. Adding a paper that is in the library already adds nothing: the library says so, opens its
preview and shows where it is.

- A click on a paper shows its preview in the side panel, with its folder (change it with the dropdown); double-click
  or **Open paper** opens it.
- Create a folder with **New folder**, and a folder inside a folder with the **＋** on a folder's header. In the grid,
  sub-folders are boxes inside their parent. Papers are sorted by date, newest first.
- Fold a folder shut with the arrow on its header (or a click on an empty part of the header); **Collapse all** /
  **Expand all** in the top bar (or **Alt+click** on an arrow) folds or opens all folders at once. A folded folder shows only its name and how many papers it holds (with its sub-folders);
  in the grid it shrinks to a small tile, so all folders fit on one screen. Which folders are folded is remembered.
  To drop a paper into a sub-folder of a folded folder, hold it over the folded folder for a moment: it opens and
  shows its sub-folders (in the grid, while you drag, they show at once); it folds shut again after the drop.
- Drag papers between folders. While you drag in the grid, all cards fold away so every folder and sub-folder is a
  drop target; hold Ctrl to keep everything open.
- A card's **⋯** menu adds supplementary material (shown after the paper's last page), moves or removes the paper.
  Removed papers go to `.paper-map/trash`, so nothing is deleted.
- **Map**: all papers on one plane you can pan and zoom, each folder a square of its papers (newest first; wide cards whose image area
  has the usual teaser shape, 2 : 1, so the images fill it; below it the year as two digits (when the
  conference tag, which has the year, is hidden) and the title),
  sub-folders as squares inside it (a folder's own papers always in its top-left corner, its sub-folders
  after them), the squares packed together. Boxes grow into the space
  next to them, so there are no gaps between them (a box may be a little larger than its papers need). The folders keep their places: adding a paper or
  two makes a folder grow in place (the folders under it move down by as much as it grew), and new folders go to the
  lowest free spot. A folder that is pushed down may move sideways instead, to a free spot nearby where it stays
  higher (also into a hole of at least its height next to it). If the places have become loose over time, a folder's inside (or, rarely, the whole map) is
  packed anew by itself; **↻** does that for all folders. The places are kept in the browser, per card size.
  To move a paper, click it (its preview opens) and then drag it onto another folder or sub-folder; dragging any
  other card pans the map. **Tiles** shows each folder's papers as one grid of cells instead of cards: the cells
  fill the folder, parted by thin lines, each one the teaser image (shown whole, as large as it fits) above a centred
  caption: the year as two digits (unless the conference tag is shown), then the title, as large as the cell allows. The folders keep the same places either way.
- **Connections**: one card per paper, a line when one cites the other; papers that cite each other gather in clusters.
  Drag to pan, wheel to zoom, hover a card to highlight its links.

The library folder is meant to be read by people too: folders are real folders, and every PDF is named after the
paper's title (renamed once the title is read from the PDF):

```
<library folder>/
  CVPR Reviews/                           a folder (folders can contain folders)
    Some Paper Title.pdf                  a paper
    Some Paper Title - Supplementary.pdf  its supplementary material
  Another Paper Title.pdf                 a paper in no folder (Unsorted)
  .paper-map/                             the app's own data: notes, reviews, teasers, lookups, trash
```

A PDF you move or rename yourself is found again by its content, and folders you create there show up in the app.
Notes and reviews keep their earlier versions in `history/`.

## How it works

1. **Parsing** (`pdfparse.py`, PyMuPDF): section headings from fonts and numbering; citations from the PDF's hyperref
   links (numeric and author-year styles), with a text-matching fallback; references parsed into title, authors, year,
   venue and arXiv ID.
2. **Metadata** (`resolver.py`): each reference is matched by title on Semantic Scholar, OpenAlex, Hugging Face and
   the arXiv API. Preprints get their venue from the authors' arXiv comment or journal reference.
3. **Teaser**: for arXiv papers, Figure 1 from arXiv's HTML version; otherwise the region above the `Figure 1` caption
   in the open PDF, or its largest image.
4. **Abstract**: from the lookups, the arXiv HTML or the PDF, fetched in the background.

Everything found is kept permanently, so opening a paper again, or another paper citing the same works, makes no
network requests. Delete `.cache` to start fresh (your library stays where you put it).

## Speed and API keys

No keys are needed. When a service throttles, Paper Lib skips it for a while and tries the next; a paper with 50–100
references takes about 1–3 minutes the first time, and cards fill in as they resolve. For faster and more complete
results, set free API keys before starting:

```powershell
$env:S2_API_KEY = "<your Semantic Scholar API key>"
$env:OPENALEX_API_KEY = "<your OpenAlex API key>"
```

## Limitations

- Scanned PDFs (no text layer) are not supported.
- Some cited works (books, old or paywalled papers) have no open PDF, so their card shows the title instead of an image.
- Section detection relies on numbered headings, which is standard for these venues.
