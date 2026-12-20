# Paper Map

Drop a research paper PDF (CVPR, ICCV, ECCV, NeurIPS, ICLR, ICML, arXiv, …) and read it with a small card for every
work it cites in the margin, next to the line that cites it. Each card shows the cited paper's **teaser image
(Figure 1)**, **title**, **venue** and **year**. Select text to write notes, and see all notes in a list.

## Features

- **Reader** with a card for every cited paper in the margin (Figure 1 teaser, title, venue, year), next to the line
  that cites it; click a card for its abstract, or read the cited paper itself.
- **Notes** by selecting text, in colours you can name (e.g. strengths / weaknesses), listed by section or category.
- **Review** page with the official CVPR review form; drag notes into the answers.
- **Library** in a folder of your choice (e.g. OneDrive, iCloud Drive, Dropbox) with human-readable folders and PDFs
  named by title: list, grid and a **citation map** that clusters papers that cite each other; a **reading list**.
- **Cited by**: which papers in your library, and which papers anywhere (Semantic Scholar), cite the open paper.
- Conferences found automatically (also from arXiv comments such as "Accepted to CVPR 2025").

## Install

You need **git** and **[uv](https://docs.astral.sh/uv/)**. uv installs the right Python version and all
dependencies by itself, so no separate Python installation is needed.

1. Install uv (once):

   Windows (PowerShell):

   ```powershell
   powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"
   ```

   macOS / Linux:

   ```bash
   curl -LsSf https://astral.sh/uv/install.sh | sh
   ```

   Then open a new terminal, so that `uv` is found.

2. Get the code:

   ```bash
   git clone https://github.com/Florian-Barthel/paper_lib.git
   cd paper_lib
   ```

3. Start it (the first start downloads Python and the dependencies into `.venv`, which takes a minute):

   ```bash
   uv run python -m paper_map
   ```

Your browser opens at http://127.0.0.1:8765. Then drop a PDF on the page, pick one with **Choose PDF…**, or type an
arXiv ID / PDF link (e.g. `2304.02643`). PDFs up to 400 MB are downloaded (papers full of images can be 100 MB); a
larger one is refused with its size.

Options: `--port 9000` (another port), `--no-browser` (don't open a browser tab), `--host 0.0.0.0` (reachable from
other computers in your network; there is no login, so only on networks you trust).

To update later: `git pull`, then start it again as above.

**Where things are kept.** Open **Settings** (the gear, top right) and choose a **library folder**, ideally in a cloud
folder (OneDrive, iCloud Drive, Dropbox, Google Drive): your papers, notes, reviews and reading list are saved there,
so you can continue on another computer by pointing the app there to the same folder. Until you choose one, the
library is in `.cache/library` inside the app's folder. Lookups of cited papers are cached in `.cache` (and copied to
the library folder), so a paper opens instantly the second time.

**Optional API keys** make lookups of cited papers faster and more complete; see
[Speed and API keys](#speed-and-api-keys).

## Views

**Reader / Notes / Review** in the toolbar switches views (the choice is remembered):

- **Reader**: the paper, page by page from top to bottom, with a small card (thumbnail, title, venue, year) in the
  margin next to every citation and a line from the citation to its card. Hover a citation or a card to highlight
  the pair.
- **Notes**: the notes list on its own.
- **Review**: the official review form (currently CVPR's), with your notes beside it. See below.

Zoom with Ctrl + mouse wheel or a trackpad pinch (at the cursor), the − / + buttons, or the `+` / `-` keys;
`0` or a click on the percentage goes back to 100 %; the zoom level is remembered. Hold Ctrl and drag to pan
(or drag with the middle mouse button). A plain drag selects the paper's text, which can be copied; the line
numbers of review copies are left out.

**Notes.** Selecting text opens a note card right below it, on the page, so it stays in view when you are
zoomed in; click into it (or just start typing) to write. A note left empty disappears at the next click or
selection. Once it has text and you click somewhere else, it moves into the margin beside its text, as a coloured
note sized to its text (short notes take one card column next to the page, long ones up to the whole margin), with the
selected text highlighted on the page. Edit a note by clicking it, delete it with its × (or by clearing its
text). Notes are saved with the paper in the library (see below) and come back whenever the same paper is opened. With the paper open in several browser tabs (say the reader in one and the Notes list or Review in another), a note written, edited, recoloured or deleted in one tab shows up in the others right away; so do renamed categories and palette colours. The **Cards**
and **Notes** checkboxes in the toolbar show or hide the paper cards and the notes.

**Notes list.** The **Notes** view lists all notes on the paper, split by section and in
reading order, each with the text it is about. **Line numbers** writes the line in front of each note: the
printed line number of review copies (CVPR, ICCV, …), otherwise the page and the line within its column. Click a
note to jump to it in the paper.

**Colors and categories.** In the reader, the **Note color** palette floats in the top right corner: three colors
to start with (yellow, green, red), **+ Add color** for more (up to nine), × to take one off the palette (notes
keep their color). Click a color to select it: new notes get the selected color (an open, empty note switches to
it too). Type in the field next to a color to name it as a category (for example green = Strengths, red =
Weaknesses); the names are also editable on the notes page, kept in the browser and apply to every paper. The dot
next to a note's × changes that note's color.
**By section / By category** groups the notes either way; both keep reading order inside a group, and each note
shows the other grouping as a small tag.

**Review.** The **Review** view shows the conference's review questions with their instructions: text fields
for the title, summary, strengths, major and minor weaknesses, justification and confidential comments, and radio
buttons for the recommendation (6 Accept … 1 Reject) and confidence (5 Expert … 1 Not confident). Your notes are
listed beside the form, by category; drag one into a text field and it is added at the end as a bullet point
(`- L127: …`, with the line number unless **Line numbers** is off). Notes already used are marked ("✓ in Paper
Strengths"). The review is saved with the paper in the library as you type; **Copy** copies one answer and **Copy
all** the whole review, to paste into OpenReview. To add another conference's form, add it to `REVIEW_FORMS` in
`paper_map/static/review.js`.

- **Click a card** (or the citation in the text) to open the side panel with title, authors, teaser and abstract.
- **Read this paper** in the side panel reads that cited paper the same way: the app downloads
  its PDF (arXiv, open-access link or CVF; kept in `.cache/pdfs/`, so opening it again is instant) and opens it in
  the reader with its own citations. **← Back** in the toolbar (or the browser's back button) returns to the previous
  paper at the same place. References without a PDF (software, websites, paywalled papers) show "No PDF found for
  this paper."
- A paper cited again a few lines later on the same page shares one card. Papers cited together in one bracket,
  such as [11, 12, 28] or [Barron et al. 2022; Hedman et al. 2018], get their cards side by side in one box, in
  bracket order, with a single line to the box (the parser marks two citation links as one bracket when no word
  stands between them).

Two-column papers get a margin on each side: citations in the left column have their cards on the left, those in
the right column on the right (the parser counts the text columns of every page). Single-column papers, and windows
too narrow for two margins, use one margin on the right. Each margin has two columns of cards (1–3 under **Settings → Reader**) and the page
takes the remaining width. Cards are placed as close to their citation's line as possible: where they would
overlap, neighbouring cards move apart in both directions (earlier ones up, later ones down), single cards switch to
the other column when that brings them closer, and every card stays beside its own page as long as there is room
there. Brackets with more than two papers wrap into rows of two. Pages
are rendered on the server (PyMuPDF) to fit the window and kept in memory while the app runs.

## Library and settings

Every paper you add (a PDF dropped anywhere, **Add paper** with **Choose PDF…**, an arXiv ID or a link) is saved
in the **library folder** without being opened; click it in the library to read it. A cited paper can be saved
with **+ Add to library** in its side panel (its PDF is downloaded; the paper isn't opened), or, once opened with
**Read this paper**, with **+ Add to library** in the top bar; it also joins the library when you write a note or a
review on it. Its venue, year and authors are taken from the citing paper's lookup. A cited paper that is already in the library shows **✓ In library** instead, however it was saved (dropped in, by arXiv link, or from another paper's references): it is matched by arXiv ID, by title, or by a title that differs only in spelling (capitals, hyphens, a trailing year), so it is never downloaded twice. **Cited by** (top bar) lists the papers that cite the open paper: first those in your library (found in their reference lists, with how often each cites it; click one to open it), then all citing papers known to Semantic Scholar (OpenAlex if it doesn't answer), most cited or newest first, with a filter (every word must match), a link to each paper, **✓ In library** for ones you have and **+ Add** for arXiv papers (downloaded into the library, not opened). The online list is kept for 3 days (**Look up again** refreshes it); without an API key both services share a small budget with everyone, so the app asks Semantic Scholar a few times before giving up. **Library** (top left) opens the library as a page of its own, at its own address (`#library`; Settings is `#settings`), so reloading stays there and the browser's back button returns to it; it lists the saved papers with their Figure 1 as a preview, the title on one line with its conference and short year in front (e.g. `CVPR'26`; a title with a colon shows only the name before it, e.g. `KISS-GS`, the full title is the tooltip), authors (read from the PDF's
first page and properties, or looked up; anonymous review copies stay "Anonymous" and are not looked up), a small
`+ supp` badge when supplementary material is attached, and the number of notes and review answers. **List / Grid**
switches the layout (in the grid, the folders divide the whole window between them, each a coloured area without a box, sized by how many papers they hold, with every card the same fixed size); every folder has its own colour, all different however many folders there are (pale colours picked to be as far apart as a screen allows, handed out by folder name), and papers in a folder are sorted by publication date, newest first (by year, then by arXiv number). **Large / Small** sets the card size (small shows only the preview, conference and title); both
are remembered. Each card's options (add, replace or remove supplementary material, move to a folder, remove) are
behind the ⋯ button in its top right corner. Clicking a paper (in the list, the grid or the map) shows its preview in the side panel: teaser, title, authors, abstract (read from the PDF once and kept in `paper.json`), conference, folder and file; **Open paper** there, or a double click on the paper, opens it. Esc closes the preview. PDFs dropped on the Library page (several at once work too) are only added, not opened.
**Supplementary material:** drop its PDF on a paper in the list (the paper lights up), or use **Add
supplementary material** on the paper. The reader shows it after the paper's last page, below a
"Supplementary material" divider; notes on it are listed in their own section after the paper's (with "Supp.
page 2, line 5"). Citations in the supplement get no cards. Attaching another one replaces it, and × next to
"+ Supplementary" removes it (both move the old file to `.paper-map/trash`). **New folder** adds a folder (click its
name to rename it, × to delete it; its papers move to Unsorted); drag papers between folders, or onto the "+ New folder" area (below the folders in the list, a cell after the last folder in the grid; clicking it makes an empty folder) for a new folder (while dragging, the mouse wheel scrolls, and so does holding the paper near the top or bottom edge; in the grid, the folder the paper comes from stays open with the paper in view and every other folder becomes a compact tile, so all of them are in reach), or use the menu on a
paper. These are real folders in the library folder, so creating, renaming and moving here does the same on disk.
**Remove** moves a paper to `.paper-map/trash` inside the library folder, so nothing is deleted.

**Reading list**: the bookmark in a paper card's top left corner (shown on hover, always shown once set) puts the
paper on your reading list; so does **Reading list** in its preview, in the reader's top bar (the open paper; one not
in the library yet is saved first) and in a cited paper's side panel (saved to the library first if needed). The
**Reading list** button in the library's header (with the number of bookmarked papers) shows only those papers, in
their folders, in the list and the grid; click it again for all papers. The map always shows the whole library. The
bookmark is kept in the paper's `paper.json` (`reading`, the time it was set).

**Map** shows the library as a citation map: one card per paper, coloured by folder, and a line between two papers
when one cites the other. Papers form clusters: links pull papers together, the more often a paper is cited in the
other's text ("Cited 3× in this paper") the harder (and the thicker the line; papers only listed in a bibliography get a
weak link), and papers that don't cite each other push apart, so groups of papers that cite each other gather with
space between them (a LinLog layout; the push grows with how many links a paper has, so a paper cited by nearly
everything doesn't merge all clusters). Papers with no link to any other paper in the library sit in a row under the map.
Drag the background to pan, use the wheel to zoom (⤢ shows everything), drag a card to move it, and click a card for its
preview (double-click to open the paper). Hovering a card highlights its links and the papers it is linked to; hovering a folder name at the top
highlights that folder's papers. For this, each paper's reference list is kept in `.paper-map/papers/<key>/cites.json`
(written when a paper is read; papers saved earlier are read once in the background, which the map shows at the bottom).

The library folder is chosen under **Settings** (the gear): type a path, **Browse…** for a folder dialog, or pick one
of the cloud folders found on this computer (OneDrive, iCloud Drive, Dropbox, Google Drive; the app suggests a
`Paper Map` folder inside). With **Copy the papers of the current library** on, the current library is copied there
(files already in the new folder are kept, so libraries of two computers merge). Until you choose one, the library
is in `.cache/library`, on this computer only. To work on another computer, point the app there to the same cloud
folder: the papers, notes and reviews are there, and so is everything known about the cited papers (lookups,
abstracts, teaser images), which is copied into that computer's cache when a paper is opened, so nothing is fetched
again.

The library folder is laid out to be read by people as well: its folders are the library's folders and each paper
is a PDF named after its title (": " becomes " - ", characters Windows does not allow are dropped). The app's own
data is in one `.paper-map` folder:

```
<library folder>/
  CVPR Reviews/                                a folder of the library
    Some Paper Title.pdf                       a paper (renamed once its title is read from the PDF)
    Some Paper Title - Supplementary.pdf       its supplementary material
  Another Paper Title.pdf                      a paper in no folder (Unsorted)
  .paper-map/
    papers/<id>/paper.json     title, where its PDF and supplement are, source, dates
    papers/<id>/notes.json     your notes
    papers/<id>/review.json    your review
    papers/<id>/teaser.jpg     its Figure 1, for the list
    papers/<id>/cache.json     lookups and abstracts of the papers it cites
    papers/<id>/history/       earlier versions of notes.json and review.json
    settings.json              note colours and their category names
    thumbs/                    teaser images of cited papers (shared)
    trash/                     removed papers and supplements
```

`<id>` is the first 20 hex digits of the PDF's SHA-1. A PDF you move or rename yourself (in Explorer, Finder or the
cloud's web page) is found again by its content; a folder you create there shows up in the library. A library in the
app's first layout (`papers/<id>/paper.pdf`) is converted automatically the first time it is opened.

Everything you make lives in the library folder: papers, supplements, notes, reviews, note colours and category
names, and what was found about the cited papers (lookups, abstracts, teaser images). A paper you add without opening
still gets its cited papers looked up in the background, so that reaches the folder too. Before notes or a review are
overwritten, the previous version is kept in `history/` (always when notes disappear or an answer gets much shorter,
otherwise at most every 10 minutes; the last 50 are kept).

Only this computer's own things stay in `.cache`: which library folder to use (`settings.json`), a local copy of
lookups and teaser images (`cache.db`, `thumbs/`, filled from the library when a paper is opened), and downloaded PDFs
of cited papers you read but did not save (`pdfs/`). Display preferences (zoom, card columns, list or grid) are kept
in the browser. Files are written under a temporary name and then renamed; when a sync client holds a file for a
moment, the app tries again for a few seconds.

## How it works

1. **Parsing** (`paper_map/pdfparse.py`, PyMuPDF). Section headings come from font size/weight and numbering.
   Citations come from the PDF's hyperref links (`cite.*` destinations), which almost every LaTeX paper has and which
   work for both numeric `[12]` and author-year `(He et al., 2016)` styles. Without links it falls back to matching
   citation text. Reference strings are parsed for title, first author, year, venue and arXiv ID (`refparse.py`).
2. **Metadata** (`resolver.py`). Each reference is matched by title on Semantic Scholar, then OpenAlex, then the Hugging
   Face paper search, then the arXiv API, with a first-author/year check against same-title papers. Papers still known
   only as arXiv preprints are then looked up in one request on arXiv, where authors often note where the paper was
   published: the journal reference ("Proc. VISAPP 2025") or the comment ("Accepted to CVPR 2024"). That venue and
   its year are shown instead of arXiv; "submitted to" or "under review" don't count, and a workshop shows as e.g.
   "CVPR W". The same check runs for saved papers in the library. When arXiv is busy it is tried again later, and
   records that name no venue are checked again after 30 days.
3. **Teaser.** For arXiv papers, the app first reads arXiv's HTML version and takes the authors' own image file
   for Figure 1 (`html_teaser.py`). Multi-panel figures are laid out in a grid. If there's no HTML version, or
   Figure 1 is a vector graphic without an image there, it uses the PDF (`teaser.py`). The open PDF (arXiv, an
   open-access link, or CVF Open Access for CVPR/ICCV/WACV) is downloaded and the region above the `Figure 1`
   caption is rendered. If there's no such caption, it uses the largest image, or else the top of page 1.
4. **Abstract** (`abstracts.py`), shown in the side panel. Most come for free with the lookup (Semantic Scholar,
   OpenAlex, Hugging Face, arXiv) or from the arXiv HTML / PDF fetched for the teaser. The rest are fetched in the
   background once the teasers are done (the progress bar shows "abstracts n/m"): the arXiv abstract page, then by
   DOI on Semantic Scholar, OpenAlex and Crossref, then the open PDF.

Teaser images (`.cache/thumbs/`), lookups and abstracts (`.cache/cache.db`) are kept permanently, so opening a paper again,
or another paper citing the same works, loads directly without network requests. A lookup made while a service was
rate limiting is reused too and retried after a day only if it found no teaser. A failed PDF download is also
retried after a day. Delete the `.cache` folder to start fresh (your library stays wherever you put it; the default one is in `.cache/library`).

## Speed and API keys

No keys are needed. Lookups go to Semantic Scholar first, then OpenAlex, then the Hugging Face paper search
(about 50 searches per 5 minutes), then the arXiv API. Without keys,
Semantic Scholar often throttles requests and OpenAlex has a small shared daily budget per IP address. When a
service throttles, Paper Map skips it for a while and continues with the next one; references it couldn't look
up are tried again an hour later, and ones that weren't found anywhere a day later. A paper with 50–100 references
takes about 1–3 minutes the first time, and cards fill in as they resolve. References that are already in the cache
show up at once. Lookups for the paper you opened most recently go first, and a paper whose tab you
closed stops fetching after about 90 seconds (it picks up again when you reopen it).

For faster and more complete results, set free API keys before starting:

```powershell
$env:S2_API_KEY = "<your Semantic Scholar API key>"
```

```powershell
$env:OPENALEX_API_KEY = "<your OpenAlex API key>"
```

## Limitations

- Scanned PDFs (no text layer) are not supported.
- Some cited works (books, old or paywalled papers) have no open PDF, so their card shows the title instead of an image.
- Section detection relies on numbered headings, which is standard for these venues. Unusual templates may group less
  precisely.
