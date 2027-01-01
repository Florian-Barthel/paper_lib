# Paper Lib

**TL;DR:** a paper reader and library for visual people. See it on the
[website](https://florian-barthel.github.io/paper_lib/).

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
  View it as a file-browser **list** or a zoomable **map** of all papers with every folder as a square. Add a
  **reading list** and supplementary material.
- **Add papers** by PDF, arXiv ID or link, or paste a text with many links to add them all at once.
- **Cited by**: which papers in your library cite the open paper (also shown below a paper's preview in the library),
  and, with **Load all citing papers**, which papers anywhere do (Semantic Scholar, kept for a few days). A citing
  paper opens here in the app: from your library, or from arXiv.
- Conferences are found automatically (also from arXiv comments such as "Accepted to CVPR 2025").

## Install

**As an app:** download it for Windows, Ubuntu (22.04 or later) or macOS (Apple silicon) from the
[releases page](https://github.com/Florian-Barthel/paper_lib/releases/latest). It is not signed, so the system warns you
the first time: on Windows click *More info*, then *Run anyway*; on macOS open *System Settings > Privacy & Security*
and click *Open Anyway*.

**From the code:** you need **git** and **[uv](https://docs.astral.sh/uv/)**. uv installs Python and all dependencies by itself.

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

Your browser opens at http://127.0.0.1:8765. Drop a PDF on the page, or click **Add paper** to pick one or type an arXiv
ID or PDF link (e.g. `2304.02643`). Options: `--port 9000`, `--no-browser`, `--host 0.0.0.0` (reachable from other
computers in your network; there is no login, so only on networks you trust). To update: `git pull` and start again.

**Where things are kept.** Open **Settings** (in the menu, top right) and choose a **library folder**, ideally inside a private
cloud folder (OneDrive, iCloud Drive, Dropbox, Google Drive): your papers, notes, reviews and reading list are saved
there, and your cloud syncs them. Install Paper Lib on another computer, point it to the same folder, and you
continue where you left off. Until you choose one, the library is in `.cache/library`. Lookups of cited papers are
cached in `.cache`, so a paper opens instantly the second time. (The installed app keeps these in your app data folder
instead: `%LOCALAPPDATA%\Paper Lib`, `~/Library/Application Support/Paper Lib` or `~/.local/share/paper-lib`.)
The page's own settings (note colours, the reader's zoom, hidden folders, …) are kept there too, in `ui-state.json`,
so they are the same in the app and in any browser.

**Coming from Zotero?** **Settings > Zotero > Copy once, without the sync** copies its papers with their PDFs into the library: choose the
collections, which become folders (sub-collections: folders inside them), in a folder "Zotero" or at the top of the
library. Notes and highlights come along: highlights are placed on the page, or go to the paper notes if your PDF here is
another one. A PDF that Zotero has not downloaded to this computer is looked for online; if none is found, the paper is
saved without it. Papers you have already stay where they are, a paper in several collections goes into the deepest one,
and importing again adds only what is new. Tags, web pages and notes that belong to no paper are not imported. Nothing in Zotero is
changed.

**Using Zotero in parallel?** **Settings > Zotero** keeps both in step while Zotero is open, and catches up on
what was missed when it is opened again. A paper you add here appears in Zotero, in the collection named like its folder;
a paper you add in Zotero (its browser button, for example) appears here, in the folder named like its collection. Each
PDF is saved once, in the library folder: Zotero gets a link to it, which follows when you move or rename the paper here.
For a paper that came from Zotero, Zotero's own copy goes into its bin once the link is there, and its highlights move to
the link. It needs Zotero 10 or newer with "Allow other applications on this computer to communicate with Zotero" ticked
(in Zotero: Settings, Advanced); choose "Always Allow" when Zotero asks. What was in Zotero before is left as it is, and
your older papers here are only sent if you ask for it. Deleting a paper on one side never deletes it on the other.
Folders and collections stay in step: move a paper, or
rename or move a folder, on one side and the other follows (if both changed, the folder here counts). Papers that lay in
different places when they were first matched stay there until you move them, a paper's other collections in Zotero are left
alone, and a collection whose folder you removed here stays in Zotero, empty.
Notes and highlights come from Zotero to here. To share yours with Zotero as well, tick "Notes and highlights, To Zotero"
under What is synced (off at first): highlights and boxes appear on the same PDF there, and your paper notes as one note,
"Notes from Paper Lib". Then what you write, change or delete on one side is changed on the other (if both changed the same
note, yours here counts). A note you delete here goes into Zotero's bin. Highlights can only go to a paper whose PDF in
Zotero is the same file, and reviews and ideas are not shared.
Under **What is synced**, new papers, moves, notes and links can be switched off one by one, for each direction, and
folders can be left out. **Differences** compares the two libraries: papers that are only in one of them, or in different
folders, different titles, years and venues, and PDFs saved twice. For each paper, or for a whole group, you choose which
side counts, or leave it as it is. Zotero's database is copied before larger changes there.
Changed titles, years and venues are not synced by themselves. Group libraries are left out, and Zotero's phone and
tablet apps can't open linked files.

**Building the app.** `uv run --group desktop python -m paper_map.desktop` runs it as an icon in the menu bar
(macOS) or tray (Windows, Ubuntu), and the pages open in your default browser; its menu opens them again or quits.
Where the desktop has no tray (plain GNOME), or with `PAPER_LIB_WINDOW=1`, it runs in a window of its own. And
`uv run --group build pyinstaller packaging/paper-lib.spec --noconfirm` bundles it for the system you are on, into
`dist/Paper Lib`. On GitHub, *Actions > Build the app* makes the installers for all three systems. For a release, set
the version in `paper_map/__init__.py` and `pyproject.toml` and push a tag such as `v0.2.0`: once all
builds and their tests have passed, it is published with the downloads.

## Using it

When the app is launched, its **start page** leads to your library, notes and ideas, and lists the papers you visited
last; a click opens one again. Later that list is under **History** in the menu (**☰**, top right). It is kept in the
library folder, so it is the same on all your computers.

**← Back** (top left, on every page) goes back through all you had open, pages and papers alike, each paper at the place
and in the view you left it; it names where it leads. The browser's own back button does the same.

The **menu** also has the **Settings**, **Dark mode** and, on the map, **Appearance** and **Visible groups**.
A blue dot on it says that some folders are hidden. **Edit**, for changing the folders on the map, is in the top bar.

**Dark mode** (in the menu) turns the whole app dark, the PDFs too: white text on black, while the images in
them keep their colours (figures drawn as lines and shapes turn dark with the page). The PDF files stay as they are. **Light
mode**, at the same place, switches back.

**Reader / Notes / Review** in the top bar switches views.

- **Reader**: the paper with a card next to every citation and a line to it. Papers cited together share one box.
  With **Cards** switched off, the card shows below a citation while you hover it.
  Zoom with Ctrl + wheel or `+` / `-`; hold Ctrl and drag to pan.
  The page buttons at the bottom right (or the keys `1` to `4`) put up to 4 pages next to each other. There are no
  margins then: hover a citation to see its card, and a highlighted text to see its note.
  Press `F` (or the button beside the zoom) for fullscreen; move the pointer to the top edge for the top bar.
  ⌘F (Ctrl+F on Windows and Linux) finds words in the whole paper, also where they are split at the end of a line:
  Enter goes to the next match, Shift+Enter to the one before, Esc closes it.
- **Notes**: select text to write a note; press Enter to save it (Shift+Enter for a new line). It moves into the
  margin beside its text. Pick a colour first to set the category. For a figure or formula, click **Box note** (or
  press `B`), drag a box around it and write; Esc cancels. The notes view shows that part of the page with the note.
  **Use as teaser image** below the box makes it the paper's image in the library, with or without a note; **Use
  automatic teaser** in the paper's preview goes back to Figure 1.
- **Review**: the conference's review questions beside your notes; drag a note into an answer to add it as a bullet.
  **Copy all** copies the whole review. Other conferences' forms go in `REVIEW_FORMS` in `paper_map/static/review.js`.
- **Read this paper** in a card's side panel opens that cited paper the same way; **← Back** (top left) returns.

**Notes** (top left) lists the notes of every paper on one page: those on text with the quoted lines, those on a
box with an image of the figure or formula, and the paper notes. Search them, or show one kind only; a click opens the
paper at the note.

**Ideas** (top left) holds notes of your own, not on a paper, written like a Notion page: at the start of a line `#`,
`##` or `###` and a space make a heading, `-` a bullet point, `1.` a numbered list, `[]` a to-do, `>` a quote and
` ``` ` code; `---` and Enter draw a line; `**bold**`, `*italic*` and `` `code` `` change as you type. Tab and
Shift+Tab move a list item in and out, and ⌘Z / ⌘⇧Z undo and redo. **Notes & papers** shows your notes and papers at
the side: drag a box note in as its image (resize it at its corner; a click opens the paper at the box), a note on text
as a quote, or a paper as a link to it. Each idea is a Markdown file in `.paper-map/ideas` in the library folder, so
ideas sync with it.

**Reading list** (top left) lists the papers you put on it, from all folders, in rows like the library's List view; each
row also says which folder its paper is in. The last one put on it is at the top; the column titles sort it, and the
search looks through titles, authors, folders and abstracts. Put a paper on it with the bookmark in its row in the
library's list, or with **Add to reading list** in its preview, in the reader or in a cited paper's side panel; the
bookmark in its row takes it off again (**Undo** in the message puts it back).

**Library** (top left) shows the saved papers with their Figure 1. The top bar holds the count
and the controls: **List / Map**, **Organize** (Map only, with the folders placed by hand, when there is something to organize), **New folder**,
**Add paper**; the menu (**☰**) has **Edit** (Map only), **Appearance** (a panel at the side with
Cards or Tiles, the conference tags and the year on the cards, the title's size and lines, the card size and the space
between cards, the teasers' shape (1:1 to 3:1) and whether they show whole or fill their area, **Remove white background** (the white of the paper is taken out of the
teasers, so they stand on their folder's colour; in dark mode their black text and lines are shown light, photos stay as
they are; made once per teaser and kept on this computer, not in the library folder), rounded corners and
shadows, the lines and margin of Tiles, and the padding inside folders, the space around them, a shadow under them and the
size of their names; every change shows at once and is kept in the library folder), **Visible groups** (an eye per top-level folder shows or hides it with all that is in it; Alt+click shows
only that one; the Map packs the folders still shown anew, without gaps, and keeps its places for when all are
shown again). Adding a paper that is in the library already adds nothing: the library says so, opens its
preview and shows where it is.

- **Links in the paper** (code, project page, demo, datasets, videos; not those of its bibliography) are listed in
  the side panel of the library and in the reader's **Paper notes** panel, the paper's own first.
- A click on a paper shows its preview in the side panel, with its folder (change it with the dropdown); double-click
  or **Open paper** opens it.
- Create a folder with **New folder** (in the list: inside the folder that is open), and a folder inside a folder with the
  **＋** on its title on the map (in Edit mode). Sub-folders are boxes inside their parent.
- Rename a folder on the map with a double-click on its name; Enter or a click anywhere else saves it, Escape does not.
- Move a folder into another one with the **⇥** in its row in the list: as a folder
  inside it, or **merged** with it: its papers and sub-folders go in there, sub-folders with the same name become one, and
  the folder is gone. You can also drag a folder onto another: in the list, and on the map in Edit mode, where it asks
  whether it should become a sub-folder or be merged. **Undo** in the message (or ⌘Z on the map) takes it back.
- An empty folder has a large **Remove** button on the map (it can be undone the same way).
- Drag papers between folders: onto a folder row (or the path above the list), or, on the map, carry the paper shown in
  the side panel onto a folder.
- A paper's preview in the side panel also adds supplementary material with **Add supplementary material** (a PDF
  chosen in a file dialog, shown after the paper's last page) or removes
  the paper. Removed papers go to `.paper-map/trash`, so nothing is deleted.
- **List**: the library as a file browser, one folder at a time on the full width. Each row has the teaser, title,
  conference and year, and authors (with "et al."), and the path is shown at the top. A click shows the preview,
  a double-click opens a paper or a folder; drag papers onto a folder, the `..` row or a part of the path to move
  them; **New folder** makes one in the open folder. The search box looks through the whole library (title,
  authors, conference and abstract; the abstracts are read from the PDFs in the background the first time), and
  the column titles sort by name, conference, date, authors or the day added.
- **Map, folders by size**: the folders fill one large rectangle without gaps, like the research areas of the Overview:
  the one with the most papers at the top left, the smallest at the bottom right. Sub-folders fill their folder in the
  same way, below its own papers, and the cards grow a little to use the room. The folders
  stay where they are while papers come and go: the tiles (or cards) of the folder get smaller or larger instead. When
  that changed something, an **Organize** button shows up over the map; it sorts the folders by size again and gives each
  the room it needs (⌘Z puts them back). Only a new, moved or deleted folder, or one that gets so many papers that they
  would be tiny, changes the others by itself. Everything that changes its place glides there. In Edit mode a folder can be
  dragged onto another one, to put it in there or to merge the two. **Folder places** in Appearance switches to **By
  hand**: then the folders are where you put them, as described next. Those places are kept while the map is by size.
- **Map, folders by hand**: all papers on one plane you can pan and zoom, each folder a square of its papers (newest first; tiles, or cards
  if you choose them in Appearance, each with its teaser image, cropped to 1.6 : 1; below it the year as two digits (when the
  conference tag, which has the year, is hidden) and the title),
  sub-folders as squares inside it (a folder's own papers always in its top-left corner, its sub-folders
  after them), the squares packed together. Boxes grow into the space
  next to them, so there are no gaps between them (a box may be a little larger than its papers need). The folders keep their places: adding a paper or
  two makes a folder grow in place (the folders under it move down by as much as it grew), and new folders go to the
  lowest free spot. A folder that is pushed down may move sideways instead, to a free spot nearby where it stays
  higher (also into a hole of at least its height next to it). If the places have become loose over time, a folder's inside (or, rarely, the whole map) is
  packed anew by itself; **↻** does that for all folders. The places are kept in the browser, per card size.
  To move a paper, click it (its preview opens) and then drag it onto another folder or sub-folder; dragging any
  other card pans the map. **Organize** trims every folder to what is in it (its height first, then its width) and closes the gaps between folders; the rest of the map stays as it is, and ⌘Z undoes it. **Tiles** (in Appearance) shows each folder's papers as one grid of cells instead of cards: the cells
  fill the folder, parted by thin lines, each one the teaser image (shown whole, as large as it fits) above a centred
  caption: the year as two digits (unless the conference tag is shown), then the title, on one line (a long one ends in "…"), smaller in very wide cells. The folders keep the same places either way.
- **Explore**: papers you don't have, in two columns. Left, those cited by most of your papers; right, those that cite
  most of your papers (**Look up** finds them online, in the background, one of your papers at a time). Click
  "Cited by 12 of yours" to see which ones. **Add** puts a paper in the library, **Read** opens it without saving it.
- **Overview**: the library on one page: its folders, years, topics, authors and conferences. A click on one of them
  shows the papers around it in Explore.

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

## License

Copyright (C) 2026 Florian Barthel. Paper Lib is free software under the [GNU AGPL-3.0](LICENSE): you may use, change
and share it, and whoever passes it on, or runs a changed version as a service for others, has to offer its source code
under the same license. It comes without any warranty. The PDFs are read with
[PyMuPDF](https://pymupdf.readthedocs.io), also under the AGPL-3.0. Your papers and notes are yours; the license is
about the app only.
