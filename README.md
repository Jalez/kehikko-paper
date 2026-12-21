# Paper

The paper an epic is aimed at: its LaTeX source in an editor, and beside it the
PDF a real engine compiles it to.

An app: a page, a store over a project's `.tex` files, a build queue and an MCP
door. A host may frame it and then it follows whichever epic the canvas is on —
but nothing here needs one. Open
`http://127.0.0.1:7870/app?project=/path/to/project&epic=thesis` and the whole
thing is there, working on that one paper on this machine.

```bash
./run.sh                # 7870, and there is nothing to configure
bun run register        # tell a host on this machine where this answers
bun test
bun run typecheck
```

It shows **the paper for the epic the canvas is on, and nothing else**: no list
of other papers, no rail. The container's header already carries this module's
name and the canvas already says which epic it is on.

## What it is, and what it replaced

The left pane is the `.tex` file itself. The right pane is that file compiled
the way LaTeX compiles it — figures, tables, references, and whatever document
class the paper declares — so what is on screen is what will be submitted.
Between them:

- **A save reaches the disk and the PDF follows.** Typing pauses, the file is
  saved, the paper is compiled, the new PDF replaces the old one in place.
- **A selection in the source is marked where it came out** in the PDF, and
  **a press on the PDF selects the line it came from**; neither scrolls the
  other pane (*Show in PDF* and a double press do).
- **An engine's complaint is a line to press.** A compile that fails shows the
  error with its file and line, and the last PDF that compiled stays on screen.
- **A change an agent suggests is drawn in the `.tex`**, where it sits, which a person accepts
  or rejects.

Until version 2 this module parsed LaTeX itself and drew it as prose, and
editing meant typing into that prose. It could not show a figure, a table or a
document class it had not been taught, and mapping a change in rendered words
back onto source was exact for plain text and refused for everything else. That
reader and its in-prose editing are gone. **The parser is not**: `latex/parse.ts`
still reads every paper, because the section list other modules depend on — and
`read_paper`, `list_sections` on the MCP door — come from it. It no longer draws
anything.

There is no read-only fallback view for a machine with no engine. Without one
the source is still edited and saved, the PDF pane offers to install one (see
"The managed compiler"), and that is all: a second, approximate rendering of the paper is the
thing this version removed.

## Where the papers come from

**The open project.** A paper is a folder with a `main.tex` in it, at
`<project>/.kehikot/paper/<epic>/`, named for the epic it belongs to. That is
the whole rule, found with the protocol's `moduleDir` like every other module's
material. A thesis is not a special case: it is one paper in that folder, with
its `chapters/`, `figures/`, `.cls` and `references.bib` beside it.

**On the tree of spaces, one paper per project.** Once Kehikot has moved a
project to its tree of spaces, the project has one paper, and its files mirror
the tree: Root's folder, `.kehikot/modules/paper/`, holds the frame,
`frame.tex` — the one preamble, from `\documentclass` to `\begin{document}` —
and every space, Root among them, keeps its own text in its own folder,
`<space>/modules/paper/section.tex`, with whatever that text names beside it.
The sections are read in the tree's order, each under its space's name at the
level its depth gives (`\section` for a top-level space, one deeper per level,
a styled paragraph past `\subparagraph`; Root's own text has none). A section
names its own files relative to its own folder. A section cannot load a
package — LaTeX allows that only in the preamble — so a package a section needs
goes in the frame. Every file of that paper is named relative to `.kehikot/`
(`spaces/auth/modules/paper/section.tex`), and the confinement root is
`.kehikot/` with only the paper's folders in it readable or writable. Which
spaces there are, and their order and names, are asked of Kehikot
(`spaces.tree`, `tree.ts`), never read from the folders.

It is compiled from a folder of links under the build folder (`compile/tree.ts`):
each paper folder of the tree linked in at its own name, and a driver,
`main.tex`, that includes Root's frame and, at the end of its document, each
section with the `import` package's `\import{<folder>/}{section}` under its
space's heading. Narrowed to a space, the same driver holds only that space's
subtree, built as a part of its own. Nothing is written into the project.

A space's `section.tex` is its front part, read before its sub-spaces; its
optional `back.tex` is its back part, read after all of them — one rule at
every depth (`rollUp`), so Root's `back.tex` is where a bibliography goes, and
the move puts the papers' bibliography lines there. The page re-reads only
for writes under a `modules/paper/` folder (`writesPaper`).

Viewing a space narrows the page to its section and every section under it
(`filesOfSpace`, `spaceNarrowed`); Root shows the whole paper.
Paper follows the open space by default. At Root it stays visible without
pinning and keeps listening for changes across the project. The door's
reading tools take `space` (a path of ids, `[]` for Root) and narrow the same
way; `epic` is not needed. Starting a paper in a space starts that space's
section (and Root's frame, when there is none yet). A suggestion or a file
that loads a package in a section is told it belongs in the frame
(`packageSaid`). The part → chapter mapping is retired on the tree: a part is
a space, and its section is its own. The `document.proposals` descriptor is
ONE, at Root: `root: '{space}'` filled with `[]` is `.kehikot`, `main` is
`modules/paper/frame.tex`, and a reader narrows by the files' folders.

The first time Paper sees such a project, each epic's paper is moved in once
(`move.ts`): to the space that holds its epic now (Root for an epic no longer
in the tree), its `main.tex`'s document becoming that space's `section.tex` and
its other files going beside it; every preamble's lines go into the frame, each
once. A real clash (a macro defined differently, a package with other options,
two titles) is not guessed: neither side goes in, both are listed in a block at
the top of the frame, and the Inbox asks the person to settle them until the
block is gone. A second paper for the same space is not moved and is listed
there too. Through the protocol's `copyIntoTree`, switched by Root's
`moved.json`; the old `.kehikot/paper/` is kept for the person to remove.

| Where                                        | Means                                              |
| -------------------------------------------- | -------------------------------------------------- |
| `<project>/.kehikot/paper/<epic>/main.tex`   | a paper. The only place one is looked for          |
| `<project>/.kehikot/modules/paper/frame.tex` | on the tree: the project's one paper, its preamble |
| `<space>/modules/paper/section.tex`          | on the tree: that space's own text                 |
| `PORT`                                       | 7870 by default                                    |
| `KEHIKOT_ORIGINS`                            | who may frame this page; every local host origin by default |

Nothing is cached: a file is opened on every read. Every door takes a project
and none of them defaults one. The confinement root is the **paper's** folder,
not the project's, so one paper's `\input` cannot reach into the next one's —
see `confine` in `store.ts`.

A paper is `main.tex` plus every file it `\input`s, `\include`s or `\subfile`s,
followed to any depth (it was one level before version 2), with a file that
includes itself read once. A target is resolved against the paper's folder, as
TeX does. An `\input` in the middle of a paragraph is not seen by the parser;
put it on its own line.

`\IfFileExists{f}{…}{…}` at the start of a line is resolved the way the engine
resolves it: the true branch is read when `f` (or `f.tex`) is in the paper's
folder, the false branch when it is not. So a part pulled in with
`\IfFileExists{generated/t}{\input{generated/t}}{}` is a file of the paper
exactly when it is on disk.

There is one walk of the includes (`walk` in `store.ts`), and the file list,
the section list, `read_paper`, the hashes the page polls and the count
`list_papers` reports all come from it, so none of them can name a different
set of files from another.

## The editor

CodeMirror 6, through `@uiw/react-codemirror` — the same editor, wrapper and
keys as the module that shows slides. It was chosen over a `<textarea>`
(no highlighting, and no way to mark a range that is not the selection) and
over Monaco (megabytes, no LaTeX grammar of its own, built for a window rather
than a panel 280 pixels wide). LaTeX highlighting is CodeMirror's `stex` mode:
a tokenizer that colours commands, braces, maths and comments. It does not
understand the document; the engine does, and its verdict is drawn on the lines
it names.

**Saving.** A pause in typing saves, and so does ⌘S. A save sends the whole
file and the SHA-256 of the file as the editor last read it. The server writes
to a temporary beside the file and renames it over — the whole new file or the
whole old one, never part of either — and writes **nothing** if the file on
disk no longer hashes to what the editor read.

**A file that moved on disk.** Somebody saved from another editor, an agent
rewrote a paragraph, `git checkout` changed branch. If nothing has been typed
here since the last save, the disk's text is taken at once. If something has,
nothing is touched and a person chooses: *Take the disk's*, or *Keep mine*.

**Line endings.** The editor holds `\n`. A file that used `\r\n` gets it back
on save, and byte offsets account for it. A file that mixes the two is saved
with whichever it had first; that normalisation happens on its first save.

## The compiled PDF

**An engine, found on this machine.** `compile/engine.ts` looks for
`tectonic`, `latexmk`, `pdflatex`, `xelatex` and `lualatex` on `PATH`, where
Homebrew and MacTeX install (`/opt/homebrew/bin`, `/usr/local/bin`,
`/Library/TeX/texbin`, `/usr/bin`), and where a TeX Live installs when nothing
has put it on `PATH` — `/usr/local/texlive/<year>/bin/<platform>` and
`/opt/texlive/<year>/bin/<platform>`, newest year first — because an app started
from the Dock does not inherit a terminal's `PATH`. When there is none, the PDF
pane offers to fetch one: see "The managed compiler" below.

**Which one, when there are several.** In this order:

1. The engine the paper names (next paragraph).
2. The person's own Tectonic — unless the paper's bibliography is biber's
   (`biblatex` without `backend=bibtex`) and there is a `latexmk`, which then
   goes first: a TeX Live ships biber and biblatex as a matched pair, and a
   Tectonic uses whichever biber the machine happens to have.
3. `latexmk`, which is a TeX Live. Found, it is used ahead of anything this
   module fetched.
4. The Tectonic this module fetched.
5. `pdflatex`, `xelatex`, `lualatex`, bare.

**A paper names its engine with a magic comment, and that is the only knob a
template needs.** `% !TEX program = pdflatex`, `xelatex` or `lualatex` (or
`latexmk`, `tectonic`) in the first twenty lines of `main.tex` — the comment
TeXShop, TeXstudio, VS Code's LaTeX Workshop and Overleaf already read, so a
template that says so for one of them needs nothing more said for Paper. No
template, class or file layout is known to this module by name; the comment is
the whole of what it reads to decide. If that engine is not installed the page
says so rather than using another.

**A named engine is driven by `latexmk` when there is one.** For
`pdflatex`, `xelatex` and `lualatex`, when a TeX Live's `latexmk` is found as
well, the paper is compiled with `latexmk -pdf`, `-xelatex` or `-lualatex` —
the engine it named, with biber or BibTeX, `makeindex` and as many reruns as it
takes between its runs. For a named `lualatex` that is

    latexmk -norc -lualatex -no-shell-escape -interaction=nonstopmode -halt-on-error -file-line-error -synctex=1 -outdir=<build> main.tex

Which bibliography tool runs is `latexmk`'s to see from what the engine wrote
(a `.bcf` is biber's, `\bibdata` in the `.aux` BibTeX's), so the
`% !BIB program = biber|bibtex` comment some editors read needs nothing here:
it says what `latexmk` finds out anyway. Without a `latexmk`, the named engine
runs bare (below), and the problems list says that its citations print as “?”
because the bibliography needs `latexmk`. A glossary that `glossaries` builds
with `automake` is not made: that option runs `makeindex` through shell escape,
which is off for every engine (next paragraph).

**A `.tex` file is a program, and it is somebody else's.** Every engine is
spawned from an argument array — there is no shell anywhere — with shell escape
explicitly off, a closed stdin, a three-minute timeout, a cap on how much
output is kept, and an environment holding `HOME`, `PATH` and little else.
Tectonic runs `--untrusted` (and `--keep-intermediates`, into its output
folder: see "A picked part, compiled on its own"); `latexmk` runs `-norc`,
since a `.latexmkrc` is Perl. Engines run in a process group of their own so that stopping one stops
what it started.

**The engines read only the paper, the build folder and the TeX
installation** (`compile/confine.ts`). On macOS every engine — and whatever it
starts: `biber`, `makeindex`, the font generators — runs under a
`sandbox-exec` profile; on Linux under `bwrap` where there is one. Readable:
the paper's folder and the project it is in (a paper draws figures and tables
from elsewhere in its own repository; not the project's `.git` folders or
`.env` files), the build folder, the TeX installation with the person's own
TeX trees, system and personal fonts, and the system's libraries. Writable: the
build folder and this module's cache for the engines in the temporary
directory, where generated fonts, LuaTeX's font cache and an unpacked biber go
— not the paper, and not the person's TeX trees. No network, except Tectonic's
one run that may fetch a package. So a paper that draws on a file OUTSIDE its
project — a figure linked in from another folder — does not compile until the
file is copied in, and the problems list says which file. Where a machine has
nothing to confine an engine with, the engine runs as it did before and the
status line's tooltip says "Not confined".

**One compile at a time per paper, and the latest save wins.** A newer request
kills the compile in flight — by the pid of the child this process spawned,
never by name — and starts again.

**Tectonic is asked cached-first.** Its first run uses `--only-cached`, which
skips a network round trip on every compile; only when that fails for want of a
file is it run again allowed to fetch. A paper's first compile on a machine may
therefore take as long as downloading its packages does.

**The bare engines** (`pdflatex`, `xelatex`, `lualatex`), run only when the
paper names one and there is no `latexmk`, are run twice and do not run BibTeX
or biber; a bibliography wants `latexmk` or Tectonic, and a paper with one is
told so in its problems list. The TeX Live argument lists are pinned by tests;
`latexmk -lualatex` has been run, confined, on an 82-page LuaLaTeX thesis with
biber on TeX Live 2026.

**Class and style files beside `main.tex` are found**, as are files in
subfolders that the paper names with their folder (`\input{chapters/a}`,
`\usepackage{style/shout}`). A `.sty` in a subfolder named WITHOUT its folder
is not found, because an extra search path is one of the things `--untrusted`
turns off, and safe is the default worth keeping.

### The managed compiler

A person should not have to install a TeX distribution to see their PDF. When
no engine is found, the PDF pane says what a compiler is and offers one button,
**Install the compiler**, with what it will download, how much, from where and
into which folder written under it. Nothing is downloaded until that button is
pressed: opening a paper fetches nothing.

**What is downloaded** — and it is all in `compile/toolchain.ts`, as literals:

| Piece | Version | From | Size (macOS, Apple silicon) |
| --- | --- | --- | --- |
| Tectonic | 0.17.0 | `github.com/tectonic-typesetting/tectonic` releases | 21.7 MB |
| biber | 2.17 | `downloads.sourceforge.net/project/biblatex-biber` | 89.4 MB |

About 111 MB, against several gigabytes for a TeX Live. Tectonic is one file
and fetches the LaTeX packages a paper uses the first time it compiles it, into
its own cache. biber is the bibliography tool `biblatex` needs, and it has to be
the release that matches the `biblatex` in Tectonic's bundle: that is 3.17, so
biber 2.17. There are rows for macOS (Apple silicon and Intel), Linux x86-64,
and Linux ARM64 (Tectonic only — the biber project published no 2.17 for it).
Windows has rows and is not offered, because the rest of this module's engine
code is POSIX.

**The same button for the biber alone.** A machine that has Tectonic and a
biber of another release — Homebrew's, say — fails a `biblatex` paper with
biber's refusal, and one with no biber at all fails it with "No such file". The pane then offers to install biber 2.17, which Tectonic is
given ahead of the machine's own, in place of advice to install it by hand.

**How it is fetched** (`compile/install.ts`). Only the address in the table is
asked, and a redirect is followed only to a host the row names
(`release-assets.githubusercontent.com`; `*.dl.sourceforge.net`). The download
must be exactly the pinned length and SHA-256, or it is deleted before anything
is unpacked. Then the ONE file wanted is read out of the archive by this module
— no `tar`, no shell, and no path from an archive is ever a path on disk — made
executable, and renamed into place. One install at a time; Cancel keeps what
arrived and the next press asks for the rest; the checksum is of the whole file
either way. There is no "latest" anywhere: installing a different version is a
change to the table.

**Where the checksums came from.** Tectonic's are the SHA-256 digests GitHub
reports for each release asset. biber's project publishes only SHA-1 (through
SourceForge), so each archive was downloaded, its SHA-1 compared with the
published one, and the SHA-256 computed from those bytes — which guards every
later download against the file changing, and rests on that first download for
the rest. `toolchain.ts` says so beside the table.

**Where it is kept: `<tmpdir>/kehikot-paper-tools/`**, shared by every project
(`tectonic-0.17.0/tectonic`, `biber-2.17/biber`), or wherever
`KEHIKOT_PAPER_TOOLS_DIR` points. Not under any project's `.kehikot/` — a
compiler is the machine's — and not under the home directory, which the
workspace's storage rule keeps modules out of. The temporary directory is the
one machine-level place that rule allows a module, and it is not the right
one: the system may clear it (macOS removes what has not been used for a few
days, Linux empties it on reboot), after which the button is back and the
download is made again. The proper home is a machine-level directory the
protocol hands a module; `toolsDir()` in `install.ts` is the one line that
would change. The folder is created for the current user alone and nothing is
run out of it unless it still is.

**To remove it**, delete that folder — the pane shows its path, and
`node -p "require('os').tmpdir()"` prints the first half. Tectonic's package
cache is separate and its own (`~/Library/Caches/Tectonic` on a Mac,
`~/.cache/Tectonic` on Linux); biber unpacks itself into a `par-…` folder in
the temporary directory on first run.

**Who can start a download.** A person pressing the button, and nothing else:
`POST /api/toolchain/install` needs the page's ticket like every write here,
takes no address, version or path — only which pieces — and there is no MCP
tool for it.

**One thing to expect.** A paper's first compile with a fresh Tectonic
downloads its packages one by one, and for a long document that can outlast
the three-minute limit on a compile (a 61-page thesis took 3 min 18 s here).
What was fetched is kept, the page says so, and the next compile finishes.

### Where the build goes

**The user's cache directory**: `~/Library/Caches/Kehikot/paper/<hash of the
paper's real path>/` on a Mac (`$XDG_CACHE_HOME/kehikot/paper/` or
`~/.cache/kehikot/paper/` on Linux, `%LOCALAPPDATA%\Kehikot\Cache\paper\` on
Windows, or wherever `KEHIKOT_PAPER_BUILD_DIR` points; `compile/cache.ts` is the
one place it is spelled), holding `work/` (the engine's output directory, kept
from run to run so `latexmk` runs only the passes it needs, and emptied only
after a run that was stopped or ended in a fatal error), `good/` (the PDF,
SyncTeX file and a small `meta.json` from the last run that produced a PDF, and
under `good/aux/` what that run wrote for the next one to read: every `.aux`,
the `.bbl`, the `.toc`) `parts/` (one folder per picked selection compiled on
its own — see "A picked part, compiled on its own") and, while one is running,
`check/<pid>/` (the scratch copy a suggestion is compiled in — see "Whether the
paper compiles with it"). The engines' own caches are beside them, in
`tex-cache/`.

Not beside the paper, and not elsewhere under `.kehikot/`: a build is derived —
losing it costs one compile — it is per machine, and the paper's folder may be
committed, where an `.aux`, a `.log` and a PDF would be in every `git status`
and every commit this module offers to make. No engine is ever given the
paper's folder as its output directory. Not the temporary directory either:
macOS empties it of what has not been used for a few days, which made the
first compile after a weekend a compile from nothing, and one cache folder is
one path a work machine's IT can leave out of an antivirus scan.

**No change, no write.** A compile waits a moment and a half for the next save,
so a run of saves is one compile of the newest text. A compile of the very files
the kept PDF was made from runs nothing. A run whose PDF, SyncTeX file or
intermediates came out the same as the kept ones leaves those where they are.

## Between the source and the PDF

Through **SyncTeX**, which the engine writes and `compile/synctex.ts` reads —
there is no `synctex` binary on a machine with only Tectonic, the format is
text behind gzip, and it is parsed here.

SyncTeX records boxes and the glue between words, with the source **line** each
was read on. It does not record glyphs and it has no columns. So:

- **PDF to source** is exact to the source line under the click. A press selects the
  word in the source and marks it on the page pressed; the PDF tab stays in
  front, and nothing scrolls in either pane. A double press turns to the Source
  tab and brings the word into view. Finer than the line is
  done by reading the page (`src/pdf/words.ts`): the word under the press is
  looked for on the line SyncTeX named, and selected.
- **Dragging over the PDF selects its text**, as in any PDF reader: pdf.js's
  text layer lies over each page, so a selection runs across lines, columns
  and pages and copies. A drag is not a press (`src/pdf/gesture.ts`: the
  pointer moved, or words are selected). A drag that selected words is a pick:
  both its ends are asked of SyncTeX like a press, and the stretch of source
  between them is selected — which is what the canvas is told is pointed at.
- **Links in the PDF can be followed** (`src/pdf/links.ts`). An `\href` or
  `\url` is handed to the canvas (`address.open`), for the module there that
  shows pages; with no host, or a host that declines, it opens in a new tab.
  Only `http:` and `https:` are links at all. A `\ref` or a line of the
  contents scrolls the PDF to its place.
- **Source to PDF is not SyncTeX's answer at all: the passage is looked for in
  the PDF's own text** (`src/pdf/find.ts`). The source is turned into the
  letters it prints (`src/pdf/printed.ts`) — markup dropped, an `\emph{x}` as
  `x`, and a gap wherever it prints something that cannot be spelled: a
  citation, a reference, maths, a command nobody has heard of — and those
  letters are found on the page, across line breaks and hyphens, over the foot
  of one page and the running head of the next, round a float, down one column
  of two. The mark is drawn round the characters that were found, so it begins
  on the passage's first letter and ends on its last, whatever SyncTeX's
  rectangle for those source lines did.
- **SyncTeX is the hint, the tie-breaker and the fallback.** Its rectangles say
  which pages to read first. When the same words are printed twice, the ones
  beside its rectangles are meant. And when the words are not found — the
  passage is a figure, a display, a comment; or the PDF is older than the
  text — what is drawn is the printed lines SyncTeX named, WHOLE and a shade
  lighter: "about here", as Overleaf draws it, and never a tight mark in a
  guessed place.
- **A line being typed on keeps its mark.** The PDF does not have the new
  letters, so the whole passage is not there to be found; the longest
  beginning and the longest ending that are, with a little of what stands
  before and after it, still pin it between them.
- **Where a letter is on the page** is measured, not estimated. pdf.js gives a
  printed line as a string and a width; a line a mark is drawn on is measured
  in the font it is printed in (`offsetsOf` in `src/pdf/pdf-view.tsx`), with
  what is left of its width shared among its spaces, as TeX shared it. When a
  line cannot be measured an edge is found by proportion along it.
- **What it costs.** A page's text is one question to pdf.js, asked once per
  compiled PDF and only for the pages beside where SyncTeX pointed; the whole
  PDF is read only when a passage is not found there. On a 61-page thesis in
  WebKit that is about a millisecond a page — 0.11 s for all 61 — and looking
  for a passage in what was read is under a millisecond (two, across the whole
  PDF, for one that is not there). Measuring a page's letters is the slow part,
  as it always was, and is only done for the pages a mark is drawn on.

Measured on that thesis (pdfLaTeX through latexmk), in WebKit, by pointing at
every passage as a neighbour does and reading back — with Ghostscript, not
pdf.js — the characters that lie under the mark drawn. Of the 180 real passages
the project's slides, questions and notes point at that print anything, the mark
covered the passage's letters and nothing else, within two letters, for 180; of
801 more nobody had tuned anything on — every other sentence of every chapter,
short runs of words, whole paragraphs; 96 with citations, 163 with maths or
commands, 25 across a page break, 20 in tables and captions — for 801. The
method this replaced, which narrowed SyncTeX's rectangles to the passage's
first and last words, scored 177 and 746 on the same passages. Median time
from the pointing to a settled mark: 85 ms, as before.

What it does not do: a fixed-pitch listing is measured by proportion, and the
end of a mark in one can be a letter short; a passage that is only a figure,
or prints nothing — a comment, a `\label`, an `\input` — is the lines SyncTeX
named; and a passage whose words are printed more than once with the same
words round them, away from where SyncTeX points, is those lines too.

For PDF to source, measured on a 20-page paper (661 prose lines, 1,177 words clicked), with

Tectonic: every source line's rectangles were on the printed lines holding its
words; 91% covered both its first and last word within one character's slop; a
click landed on the word's own source line 97.4% of the time, on the adjacent
line 2.2%, and elsewhere 0.4%; 95% of clicks were then placed on the exact word.

Where it is coarser, and why:

- **Text inside a macro argument that spans lines** — an `\emph{…}` wrapped
  over two source lines — is attributed by TeX to the line the argument ENDS
  on. That is most of the "adjacent line" clicks; the word match usually
  recovers the right line.
- **Maths** is one lump: inline maths answers with its line, and nothing inside
  a formula is told apart. A passage with maths IN it is marked from the words
  before to the words after; a passage that is ONLY maths is its printed lines.
- **Floats** answer from where they landed. A caption goes to its line; the
  image itself and the cells of a table go to the line of the environment or
  nearby.
- **What a macro typeset** — the title block, a table of contents, a
  bibliography printed from a `.bbl` — answers with the line of the command
  that called it (`\maketitle`), or not at all when it came from the class.
- **A caret on a line that printed nothing** — a comment, a `\label` — draws
  nothing until the PDF is asked for by name (View → PDF, or Run → *Show this
  line in the PDF*), which goes to the nearest line that
  did.

The table also yields, per file of the paper, which pages it reached and with
which lines (`pageMap`). The page uses it to say which page the caret is on,
and to show only the pages of the parts a person picked — the next section.

Every build has a table of its own, and a mark is asked of the one whose PDF
is on screen. A rectangle answered about the whole paper is not drawn on a
part's own PDF, or the other way round, for the moment it takes to ask again.

## Narrowed to the picked parts of the epic

An epic can be divided into parts, and a person can point the whole canvas at
some of them in the host's bar. A part belongs to the epic and names no module:
the host keeps the list, and each part has `documents` — project-relative
paths, `.kehikot/paper/<epic>/chapters/design.tex` — which the host unions from
what every module publishes for it (protocol 1.2.0). A host older than that
sends the paper-relative `files` instead (`chapters/design.tex`), and this
module is narrowed the same by either.

**One rule, and it is the protocol's.** Every file of the paper says what ties
it to a part with one function, `anchorOf` in `src/focus.ts` — its own
project-relative name, and that of every file that pulls it in short of
`main.tex`, so a chapter's tables come with the chapter — and
`useFocus(context).narrow(files, anchorOf, { noun: 'page', keep })` decides.
`keep` is the file in hand: the one the editor is on. A sheet of the PDF is an
item too, about the files that printed on it, and a sheet a mark is on is kept.
`main.tex` is a file like the others: in a part only when a part lists it, so
the title page and the bibliography it prints are not drawn under a pick.

### Which chapter is a part's

This module's to keep: `<project>/.kehikot/paper/chapters.json`, `part id →
file`, one chapter to a part and a chapter in at most one part (`chapters.ts`).
What it PUBLISHES from that is the protocol's `parts.json` beside it — for each
part the chapter and every file the chapter pulls in — written with
`writeHoldings` after every change to the record or to the paper, and the
canvas is then told (`content.changed`). The record is the decision; the
publication is derived, and can be made again.

- **Reading never writes.** For an epic the record says nothing about, a
  part's chapter is what the parts the host sends already say, and the page is
  narrowed by exactly those. The first time a person SETS a chapter, the whole
  of what the parts said is kept with the one change: adopted once, on a
  deliberate act, so every part keeps the chapter it had.
- **Where it is set.** In the line over the editor, for a file `main.tex`
  pulls in: "Editing `chapters/3_methods.tex` · Saved · *chapter of Methods ▾*".
  No row of its own.
- **A press never quietly takes a chapter from another part.** One chapter to
  a part, so giving a file to a part that already has a chapter does something
  with that one. If the file was another part's chapter the two swap, and
  pressing the old part again restores the record exactly. If the file was no
  part's, the other chapter is left with none — and the option says which
  before it is pressed: "Results · swaps with 4_results.tex", "Results · no
  part for 4_results.tex". Afterwards the page's one line says what else
  moved ("3_methods.tex is now the chapter of Results, and 4_results.tex of
  Methods."), for twelve seconds; a press that moved nothing else says nothing.
- **A part for each chapter.** For an epic with a paper and no parts, the same
  line offers it: one press asks the host for a part to each chapter
  (`parts.set`, under `parts:set`), named by the chapter's first heading, and
  files each chapter under the id the host made.
- **Only on a host that keeps the parts.** The host is asked about an id no
  part of the epic has, which changes nothing (it answers `no-such-part`); one
  that answers `unknown-method`, or declines, is shown neither control. Asked
  once a page load at most, and not at all once this host has said yes in
  this tab (`sessionStorage`, under the host's origin).
- A host goes on unioning what an epic's record said for a part before it kept
  the list. A chapter taken FROM such a part here is taken out of what this
  module publishes, and stays in the part for as long as that record lists it.

**This page has no chapter picker of its own.** It used to have a dropdown of
the paper's files, and under a focus that was a second, private place to choose
a chapter that had already been ticked in the host's bar. It is gone. What is
shown follows the ticks (`fileAfterTicks` and `tabsOf` in `src/focus.ts`):

- **Nothing ticked** is the whole paper: every page of the PDF, and `main.tex`
  in the editor. Every file is still one step away by the two ways that are
  about the paper rather than about a list of its files — a press on the PDF
  opens the file that printed that spot, at that line, and the section list is
  grouped by file, with an entry for a file that has no heading (an abstract, a
  file of tables). When either has taken the editor out of `main.tex`, a small
  `← main.tex` beside the file's name goes back.
- **One part ticked** opens that part's file in the editor, and the PDF shows
  its pages.
- **Several ticked** are tabs above the editor — of those parts' files and no
  others — and the PDF shows the pages of all of them.

**The line over the editor names the file an edit is saved to** — "Editing
`chapters/3_methods.tex` · Saved" — because the editor now changes file when a
tick changes, and nothing else on the page says which file is open.

With some picked (`reacts: ['parts']`):

- **The section list** holds only the files a picked part has, and the file in
  hand; **the tabs** are the picked parts' chapters (a table a chapter pulls in
  is reached by the section list, and has a tab only while it is open).
- **The PDF** is those files compiled on their own, when `main.tex` pulls
  them in with `\include` — the next section. Only the sheets they printed are
  drawn, read off the page map. Every sheet carries its number IN THE PAPER
  (`p. 7 of 20`), because other modules store page numbers and page 7 must
  stay page 7. Nothing is drawn where sheets were left out: no rule, no count.
- **Nothing about the pick while anything is shown.** No line, no "outside"
  on a tab, a sheet or a section group, no "shown anyway". The host's bar says
  which parts are picked, and the narrowed pages and files are the message. There is no "show everything" on this page; the
  focus is lifted where it was set.

The one sentence, and where: when the pick leaves the PDF pane with no page to
draw, the pane says so — inside itself, where there is nothing else (`noPage`
in `src/focus.ts`):

- the protocol's own (`emptySaid`, `narrow(...).empty`) — `No page is in the
  picked part.` — for a part with no chapter, and for files that printed
  nothing;
- they name only files the paper does not include — `No page of this paper is
  in the picked part: it names chapters/desing.tex, which main.tex does not
  include.`
- a file of theirs is pulled in with `\input` — `No page is shown for the
  picked part: main.tex pulls chapters/rule.tex in with \input, and only a
  file pulled in with \include can be compiled on its own.`

Three decisions that are this module's own:

- **A file with unsaved text in it is never taken away by a change of focus.**
  The editor follows the ticks, except out from under somebody typing: a file
  whose text has not reached the disk stays open and editable, and is saved as
  it always is. It is the file in hand, which the rule keeps: the last tab,
  a tab like the others, and the tab of a file in the focus is the way back. It leaves when
  the person leaves it. (Nothing typed is lost either way — every file's text
  is kept and saved whichever is on screen.) A file that is already in the new
  focus is left open too: ticking a second part must not move the reader.
- **A pointer from another module still arrives.** A note or a slide pointing
  at a passage in a file no picked part has is opened and marked as
  before — it is then the file in hand — and the WHOLE PAPER
  is shown at that place for as long as the mark is up; the part's own PDF
  comes back when it is taken down. (A paper narrowed by its pages only — see
  the end of the next section — draws that one page among the picked ones.)
- **A change of focus re-reads nothing of the paper.** `context.parts` is
  carried beside the paper, not into it: no `/api/paper` and no compile. The
  one read is the source of the file the editor moves to, the first time it is
  opened.

Not narrowed, on purpose:

- **The passage this page publishes.** `passage.set` is the same in every
  field. (What it says it is SHOWING does follow the ticks — see "What other
  modules are told".)
- **The MCP door.** `list_papers`, `list_sections`, `read_paper` and
  `read_source` answer about the whole paper whatever is picked. An agent has
  no canvas and no focus; narrowing its reading by what a person happens to be
  looking at would be a tool whose answer changes for a reason it cannot see.

Not done yet: a one-step "pull this paper's chapters in with `\include`"; and
a paper folder that is itself a symlink, whose files the protocol cannot place
in a part (they are counted outside a focus rather than guessed into one).

## A picked part, compiled on its own

Picking a part used to hide the pages of the whole paper its file had not
printed on. With chapters pulled in by `\input` those pages are mostly
somebody else's — the title and the introduction above the chapter, the next
chapter below it — and the pick read as having done nothing.

**It is done the LaTeX way.** A paper pulls its chapters in with `\include`,
and the engine is given `\includeonly{chapters/methods}` AHEAD of `main.tex`,
from outside it. LaTeX then typesets that chapter alone, with its real chapter,
section, figure and page numbers and every reference to another chapter
resolved, because each `\include`d file has an `.aux` of its own and the ones
left out are read from theirs. Nothing is generated and nothing is copied: the
source is the same whichever part is picked, and `main.tex` is never edited.

| Engine | How `\includeonly` is given from outside |
| --- | --- |
| `latexmk` | `-usepretex=\includeonly{…}` with the same `-pdf`, `-xelatex` or `-lualatex` as the whole paper, and `-bibtex-`: the bibliography is the whole paper's, and a biber run over one part's citations would renumber it |
| `pdflatex`, `xelatex`, `lualatex` | `\includeonly{…}\input{main.tex}` in place of the file name, with `-jobname=main` |
| Tectonic | a two-line file saying the same, in a mirror of the paper's folder — below |

**What a paper has to do: `\include`, not `\input`.** `\includeonly` filters
the files `main.tex` pulls in with `\include` and nothing else. So:

- a picked file `main.tex` pulls in with `\include` is compiled on its own,
  and anything that file pulls in (its tables, a section in a file of its own)
  comes with it;
- a picked file pulled in with `\input` cannot be, and the pane says so in one
  sentence, in place of the pages, naming the file and who pulls it in. It does
  NOT fall back to the pages of the whole paper that file printed on: they look
  like the part and are mostly not it. One such file in a selection makes the
  whole selection one that cannot be shown — a part with a hole in it and
  nothing saying so would be worse;
- `\include` starts each chapter on a sheet of its own. That is the price, and
  it is the paper's to decide: this module never rewrites an `\input`.

The same sentence is said for `main.tex` itself, for a paper that has an
`\includeonly` of its own (the paper's overrules one given from outside), and
for a file whose name `\includeonly` cannot carry — a space, a comma.

**What is still on the part's PDF, and not drawn.** Whatever `main.tex` writes
in its own body — a title page, an abstract, the table of contents, the
bibliography — is typeset under `\includeonly` too. The page map leaves those
sheets out exactly as it leaves them out of the whole paper: only the sheets
the picked files (and what they pull in) printed are drawn.

**Sheets are not pages, and no sheet number leaves this module.** The methods
chapter alone is a PDF of 22 sheets; its ninth is page 19 of the paper. Other
modules store pages of the paper. So everything SAID about a place — the
label on a sheet, the runs left out, the toolbar's `p. 19/61`, the `page` of
`passage.set` — is the page of the paper, through `pageOfSheet` in
`src/focus.ts`, and everything asked about a place on screen (`/api/sync`,
`/api/pdf`) names the PDF that is on screen with `part=<key>`.

**Which build runs when.** The numbers of the chapters left out are those the
last FULL build saved. An edit that makes the picked chapter a page longer
shows at once in that chapter; that the next chapter now starts a page later
is not known until the whole paper is compiled again. So:

- **a save, with parts picked**, compiles the picked chapters only;
- **the whole paper** is compiled when the pick changes or is lifted and the
  paper is not of the text on disk — that is the person leaving the part —
  when *Compile* is pressed, when a passage outside the part calls the whole
  paper onto the screen, when there is no full build to read numbers from at
  all, and when the part's own log says a reference or citation could not be
  resolved from numbers older than the text (a `\cite` of a key the last full
  build never saw). There is no export in this module to compile before; a
  PDF taken out of the build folder is as old as the last of those;
- one queue for both kinds, so one paper has one engine running, and a newer
  request of either kind kills the one in flight.

**Kept, per selection.** A part's PDF lives in `parts/<key>/` beside the
whole paper's build — `<key>` a hash of what `\includeonly` was given — with
its own SyncTeX and its own record of which text and which full build's
numbers it was made from. The same again is not compiled again: coming back to
a selection is a read of a folder. Its output folder is not emptied between
runs either, so `latexmk` runs the engine once for an edit where a fresh folder
costs three passes. The last four selections used are kept per paper and
older ones removed; one that went is made again when asked for.

Measured on a 61-page thesis (`report`, seven `\include`d chapters, biber,
figures, pgfplots) with `latexmk`, and on a 13-page article with Tectonic:

| | thesis, `latexmk` | article, Tectonic |
| --- | --- | --- |
| the whole paper | 12.2 s | 2.1 s |
| a part, first time | 3.6–3.8 s | 1.8 s |
| a part, after an edit in it | 2.0–2.5 s | 1.8 s |
| a part come back to | 0.02 s | under 0.01 s |

**Tectonic reads only the folder it runs in**, and the `.aux` files may not be
put in the paper's. So for Tectonic the part is compiled in
`parts/<key>/tree/`: the paper's folder mirrored with links — every entry a
link to the paper's own, except the folders an `.aux` has to sit in, which are
real folders of links — with the last full build's intermediates and the
two-line file copied into the MIRROR. Tectonic is also run with
`--keep-intermediates` now, for every build, since it otherwise drops the
`.aux` files a part needs. It runs its own bibliography tool and cannot be told
not to: with BibTeX that is the whole paper's bibliography still (the chapters
left out keep their `\citation` lines), with biber it is the part's alone.

**While the part's own PDF is being made** — a few seconds, the first time a
selection is picked — the pane shows the pages those files printed in the
whole paper, which with `\include` are the same sheets, of the last full
build. It is never blank, and the part's PDF takes their place when it is
there. Each PDF keeps its own scroll: coming back to a selection lands where
it was left, and the whole paper where IT was.

**A paper read by a server that does not say how its files are pulled in** is
narrowed by its pages, as before this existed.

## What other modules are told

Two things. Where the reader is — `passage.set`, with
`{ path, page, from, to, quoted, section }`, its shape unchanged — and which
files are on screen, `showing.set` (below).

- `path` is the absolute path of the `.tex` file, `from`/`to` are byte offsets
  into it, `section` is the heading the caret is under with the title exactly
  as `list_sections` spells it. With nothing selected, `from`, `to` are null
  and `quoted` is empty.
- **`quoted` is now the selected SOURCE**, not rendered prose. It is the bytes
  of the file between `from` and `to`. A module that keeps notes verifies an anchor by comparing
  the quote with the file's bytes, so a source quote verifies exactly where a
  rendered one across markup never did.
- **`page` is now a page of the compiled PDF**, or null when nothing has
  compiled. It was a page of this module's own estimated pagination. A note
  stored with an old estimated page number is filtered by a number that may no
  longer match under a notes module's page scope; it still shows under its document and
  passage scopes.

`showing.set` says which FILES are on screen, since a passage names only the
one the caret is in: `{ refs: [], documents }`, each document a file's absolute
path with no page, range or quote. The file the editor is on is first, since a
list is read from its head, and the rest are in the paper's order. Nothing
ticked is every file of the paper; ticked parts are the files those parts own that the paper
includes, plus the open file when it is kept open outside them; ticked parts
that own no file of the paper are `[]`. It is said when the ticks, the open file or the
paper's file list change, never on a keystroke. The protocol carries sixteen
documents per container: a paper with more says the files some part of the epic
owns after the open one, in its own order, then as many of the rest as fit.

What arrives is one thing: the passage the canvas holds. A range in one of
this paper's files is opened, scrolled to and marked in the source — exactly,
since the anchor is in bytes of the very file the editor holds — and shown in
the PDF through SyncTeX. A section with no range goes to its heading. After
adopting somebody else's passage this page says nothing until a person touches
it, so it cannot answer its own echo (`shouldPublish`, with tests). A part
ticked in the host's bar is a person touching it: the quiet ends and the
passage of the file the tick opened is said. And the passage this page said
before a reload is still its own after it, not somebody else's to walk to.

The caret is left where it was — the passage is marked, not selected — so
while that passage is what this page is showing, the toolbar reads out the
PASSAGE's page and section rather than the caret's. That, and the sentence
saying something pointed here, last until the person goes somewhere of their
own accord: places the caret, picks a file or a section, presses the PDF.

## Changes waiting for review

**Review is triggered by the state of the files**, not by a call. Whatever
changes a `.tex` Paper shows — an agent's file tools, another editor,
`git checkout`, a formatter — is a change to review, drawn in the source where
it sits with the same tag a suggestion has. An agent's `propose_edit` is the
explained route (the filer has to say why, and the file is untouched until the
author accepts), not the only one.

One computation (`review.ts`) from three inputs, for every file Paper shows:

- the **baseline**: what the author last saw or accepted;
- the **disk**: what the file holds now;
- the **staged** suggestions: edits proposed and not applied (`proposals.ts`).

A hunk where the disk differs from the baseline is a change, labelled
*changed on disk* and the time. A staged suggestion is one too (its text is not
in the file yet). Both are drawn the same way, as what differs, and have the one
tag: *Accept change* / *Cancel change*, armed Enter / Esc, Next / Previous
across files, and the count.

### What differs, old and new together

(2.25.0, #90.) The words that leave are struck through, red, where they stand;
the words that come are underlined, green, after them; the rest of the passage
is plain text. For a suggestion the file holds the old words and the new ones are
put in beside them; for a change in the files it is the other way round, and
words somebody deleted from a file are there to read, struck through, where they
stood. What only adds paints nothing as removed. `del` and `ins`, so never the
colour alone, and said as *removed* / *added* to a screen reader. Nothing is
clipped, and nothing of it is in the document: the text, its undo and the caret
are the person's.

`latex/changes.ts` works it out, on the page, from the passage as it is and as it
would read (`asked.find` / `asked.replace`; the baseline's words for a change in
the files) and from what the passage begins in. Nothing of it is stored or sent,
and `suggestions.json` is as it was. The answer is always the whole of both texts,
cut into what is the same and what is not:

- **Units**: words in any alphabet, numbers, control sequences; a citation or a
  reference with its keys, a formula, `\verb`: whole, old and new.
- **Two changes are read as one** where words replace words on both sides and at
  most three words, and no more than were changed, stand between them.
- **Line breaks**: a break and a space are the same, except a blank line, the end
  of a comment, and anywhere in `verbatim` and its kind. A change that only breaks
  lines elsewhere says so on its tag, and so does one that also does.
- **Tables**: cell for cell while rows and cells agree, whole rows where they do
  not.
- **Long passages**: lines and sentences first, words inside them; past a limit all
  of it old and all of it new. Coarser, never wrong.

*Show changes as suggested* (View) reads everything clean, as it would be, with
nothing of what leaves; it is off every time Paper opens. A suggestion that is out
of date is marked where it was, as before, and no diff of it is guessed.

### Every change in one list: the Changes pane

(2.26.0, #90.) *Source · Changes · PDF*. Every change waiting on the paper, once
each: suggestions, changes in the files, new and deleted files, the ones that are
out of date with why in words, and of several versions of one passage all of them,
of which the source draws one. Opened from the pane switch, or with *All changes*
beside the footer's count. It is in the PDF's place, so that where there is room for
two panes (720 pixels) the source is beside it.

It is a view and nothing else (`src/change-list.ts`, pure; `src/changes-pane.tsx`):
no store, no route, no second way to answer. What differs is drawn by what draws it
in the source (`src/editor/drawn.ts`): the same segments, order, marks and words for
a screen reader. With it: one line before and after, the file, the section and the
line, the reason, who, whether it compiles, *Removed 4 words, added 6* (or *Removes
only*, *Adds only*), and *text moves from here* / *to here* where 40 characters or
more leave one place of a group and come in another.

- **What goes together is one card**: a group with its places in reading order, and
  changes whose words overlap, as versions. A card is never split, by a filter
  neither. Accept at any place takes the group; *Decline all 3 versions* says what it
  takes with it.
- **Out of date**: the passage it quoted against what it would have said, as they were
  kept; Accept is off, Decline is not. One place out of date holds its group back.
- **Answering** is the page's one answer (`answerCurrent`), as from a tag, the header
  or a key, with every check that has: the words seen, the press that follows a change
  of words, *Accept anyway*, the file saved first. A row that went up because the one
  above it was answered takes no press for half a second.
- **Edit** opens the whole new text in a box in the row. It is the same draft as in the
  source: typed in one, shown in the other, and one box at a time.
- **The source is not moved** (what is in sight of it stays where it is, though tags
  above it come and go): not by opening the list, an answer, what lands because
  of one, or what arrives — whichever tab is in front (see *Nothing moves unasked*).
  *Show in the source* goes there
  (and to that version), and keeps the list where the source is beside it.
- **Keys**: one row is current and in the tab order with its buttons. `↑` `↓` `Home`
  `End` go between rows; `⌥]` `⌥[`, `⌥↵`, `⌥⇧↵` and `⌥E` are the row's while the list
  is in front and the person is not in the source beside it, and so are the header's
  items. After an answer, here or anywhere, the focus goes to the next row and not to
  its button.
- **Which are listed**: the files shown (a part pick narrows it, and nothing is said
  of it but where it leaves none), all or one of *Suggested*, *In the files*, *Out of date*, with how many.
- **Long**: what leaves and comes is whole; more than 600 characters that stay are
  folded to their ends, and a new file to its first 3,000, until pressed. Hundreds of
  rows are drawn 40 at a time, and one further down is gone to at once. Rows that come
  or go above what is being read move nothing on the screen.

The host's find bar does not search it.

### What the baseline is

- **In a git work tree where the paper is tracked** (`main.tex` is in the index
  or in HEAD): the baseline of a file is its content in the git **index**, or
  in **HEAD** when the index has none. *Accept change* stages it (a blob written
  with `git hash-object -w`, pointed at with `git update-index --cacheinfo`, no
  patch machinery); *Cancel change* writes the baseline's text back into the
  file. A file unmodified against HEAD has no hunks. Untracked: one change,
  *new file* (Accept is `git add` of that file; Cancel deletes it, only after a
  second, explicit press). Tracked and now missing: one change, *deleted*
  (Accept stages the deletion, Cancel restores it from the index). A branch
  switch, `git checkout`, `stash` or pull just change HEAD, the index and the
  working tree, and the view follows by recomputing. While git is in the middle
  of a merge, rebase, cherry-pick, revert or bisect Paper stages and restores
  nothing: changes are shown, answering them is refused with *Git is in the
  middle of a merge — finish it to review here*, and a file with conflict
  markers is left out of the comparison. It recovers when the operation ends.
- **Everywhere else** (no repository, git missing, the paper untracked or its
  folder ignored): a **snapshot kept on this machine**, never in the project —
  the first time a file is seen its current text is its baseline, so nothing is
  ever flagged wholesale. Accepting moves the snapshot forward.

The status line in the Run menu says which is in use: *compared with what is
staged or committed in git* or *compared with what you last accepted in Paper*.
Line endings are compared as git would check them out (a CRLF working file is
not flagged against an LF blob); `.gitattributes` filters are not applied.

### The author's own typing is not a change to review

A save from Paper's editor moves the baseline by the **author's edit
operations only** (`ownSave` in `latex/hunks.ts`): the lines the author changed
are carried into the baseline (in git: staged), and a change somebody else made
in the same file is never staged or accepted by it. An author's edit that
touches a foreign change leaves the baseline alone there, so the change stays
reviewable (now including what was typed in it) and is marked *adjusted*. If two
writers change one file from the same starting point, changes to different
lines are both kept (`latex/merge.ts`: the typed text stays and the disk's text
is added); changes that touch are a conflict a person chooses in, as before.

### Hunks, groups, ids

A hunk is a changed stretch tightened to the words that differ (a changed word
in a thousand-character line is that word). Hunks in one paragraph, and hunks
first seen within three seconds of one another (one agent edit is not forty
tags), are one stop: accepted or cancelled together. A hunk's id is made from the
**baseline** side (the file, the words before it, the words it replaced), so it
is the same across re-reads and while the author edits its new text in place;
that is what a reason is keyed by. There is no cap on the number of changes. A
huge rewrite degrades to one whole block that still has Accept and Cancel.

### Reasons, and editing in place

Every change has a *why*: the agent's for a suggestion, empty for a change in
the file. On the tag the author is on (current, armed, or with its edit box
open) it is a growing single-line field, placeholder **Why?**, saved with the
change in the machine store (keyed by the hunk's stable id; it survives reload
and re-diff). *Edit* on a suggestion's tag (or in the header) opens its whole new
text as a live field in the place of the passage, with the caret in it: typing
changes what Accept applies (the tag says *adjusted*). *Close* puts the box away
and keeps what was typed. The
new text of a change in the file is simply the file's text: edit it where it
stands; the baseline stays, so it remains a change until accepted. `explain_change` lets the agent that
edited directly explain it afterwards.

### Auto accept changes, and Jump to next change

Two checkboxes in the **View** menu, both person-only and remembered per
project and epic on this machine. **Auto accept changes** (default off): changes
found in the files after it was turned on are taken in as they arrive (the
baseline moves; nothing is written to the paper) and an agent's staged
suggestions are accepted as they arrive; what was already waiting is left for a
person. That is the one way words are taken unseen: it is the person's yes in
advance, to the words as they arrived. A suggestion revised before it could be
taken is left for the person, and so is a newcomer to a group, or over the words
of something, that was already waiting. They stay listed (*N accepted automatically · cancel the last*, and an
*Accepted changes* list in Run); the 40 most recent are kept on the machine
(old text, new text, why, time) and the last can be cancelled, which restores the
old words in the file and in the baseline. **Jump to next change** (default
on): after the person accepts or cancels one from the header, Enter / Esc, `⌥↵` /
`⌥⇧↵`, go to the next unresolved one in reading order, across files, wrapping:
the caret and the mark move there, and the view by one `scrollIntoView`,
`nearest` — not at all when it is in sight. Accept or Decline pressed on a
change's own tag in the source is a click in the source, and moves nothing: the
change is answered where it is and the caret stays. If the run began with
a pointer press, left armed so Enter / Esc go on through the list. With none
left, *No more changes* is said briefly on the *Next* item. Under Auto accept it
has nothing to do and its label says so. Cancelling a change that is in the file
puts the old text back as one step of the editor's own undo.

### Nothing moves unasked

(2.26.4.) There is no code that steers the view, only these three rules.

- **A click in the source or the PDF scrolls nothing, in either pane.** Not on a
  changed part, its tag, its Accept or Decline, a file's boundary in the
  column, a selection made, a press or a drag on the PDF. It places the caret
  (or opens the change's controls) where it is. A selection in the source is
  marked on the PDF and the PDF is not turned to it.
- **A go-to the person pressed elsewhere moves one pane, once.** A row of the
  list (*Show in the source*), Next and Previous, a place of a group, a section,
  a file picked, a passage the canvas points at, *Show in PDF*, a link in the
  PDF, a double press on the PDF. The file is made the active region of the
  column (drawn, nothing scrolled), and the editor makes ONE `scrollIntoView`
  of CodeMirror's own, `y: 'nearest'`, which scrolls the column for it; the
  PDF one native `scrollIntoView({ block: 'nearest' })` on its first mark. No
  centring, no glide, no hold, no estimate, no second correction. A go-to in
  the source does not turn the PDF.
- **A save, a landing, an arrival, a rebuild, Undo: no scroll code at all.**
  Each is marked and said on the line at the foot. What is drawn or measured
  above the place being read is left to the browser's own scroll anchoring
  (CSS `overflow-anchor`) and to the column's own bookkeeping of the regions it
  has not drawn yet.

### Whether the paper compiles with it

(2.24.0, #90.) An agent's suggestion — a group as one — is compiled into the
paper before the person is asked about it, and its tag says what came of it, in
words, at every place (`compile/check.ts`):

| Says | When |
| --- | --- |
| *Compiles.* | it does |
| *The paper compiles now and would not with this change. First error: main.tex, line 3: …* | it stops the paper compiling |
| *The paper already does not compile, with or without this change. …* | it was broken already: the suggestion is not blamed, and takes one press |
| *The paper does not compile now. With this change it does.* | it mends it |
| *Not checked yet whether it compiles.* / *Checking whether it compiles…* | it is waiting, or running |
| *Not checked (no LaTeX).* / *Not checked whether it compiles: …* | there is no engine, or the reason it cannot be told: another build's file, a package that could not be fetched, the time limit, a folder of over 4000 files or a paper of over 12 MB of text |

- **In a scratch copy.** The paper's folder is mirrored with links into the build
  folder, with the one file the suggestion changes a real file there; the folders
  above it, up to the project, are mirrored too, so `../../figures/plot.pdf` is
  found. No engine runs in the person's folder and nothing is written there; a
  file of the copy is only ever made new, never written through a link. Engine,
  arguments, confinement, time limit and the reading of the errors are the
  person's own compile's. What compiles is the exit code and a PDF, as there.
- **Behind the person's own compile, one at a time.** One check runs at a time,
  over all papers. It stops when the person's compile (of any paper) begins and
  is made again after; it stops for good when the text moves or the suggestion is
  answered or revised. It begins 1.2 s after the last thing that happened.
- **Kept by content.** A text of the paper is named by every `.tex` in the folder
  and everything beside them, and what is known of it is kept in memory
  (`compile/verdicts.ts`), the person's own compiles included. An unchanged
  suggestion costs nothing to read again, and the paper as it is has usually been
  compiled already. What a paper draws from elsewhere in its project is not part
  of the name, except that a file the engine did not find is looked for again.
- **Bounded.** A change to the text makes every suggestion another text: for one
  text at most 12 checks, and two minutes together. The rest say *Not checked yet*
  and are checked when the text is another (one of them was answered).
- **What it costs** is one compile of the paper per suggestion, and per change of
  the text: about 1.5 s on a one-page article with Tectonic.
- **Accept** on one that stops the paper compiling reads *Accept change (would
  not compile)*, and the first press accepts nothing: it becomes *Accept anyway*,
  and a press after that accepts. A press within 0.8 s is taken to be the same
  press (a double click, a held key), and one after the suggestion changed or the
  person went elsewhere is a first press again. The same by the tag, the header
  and the keys: the door refuses the first (409, `breaks: true`) and takes
  `anyway: true`. *Decline* is as it was. *Accept my version* is measured as what
  would be written, and is refused only when exactly that text is known to fail.
- **Accept all** is checked as all of them together, taken as Accept all takes
  them. Its item says *Accept all 3 anyway · would not compile* (or *one would
  not compile*) before the press that its confirmation asks for. One that the page
  had not heard of is left, and the page says so.
- **Auto accept** waits until it is known, takes one at a time (the next is found
  out about with the text as it then is), and leaves one that stops the paper
  compiling to the person, with its group; the Inbox says so.
- **After an accept that stopped it compiling** a line over both panes says so,
  with the first error, *Cancel the last accepted change* and *Keep it*
  (`took.ts`). Cancel puts back the bytes of every file that accept changed (all of
  them, when several were accepted with one press), and the baseline with them.
  It is refused when one of those files has changed since. Offered when the paper
  compiled before that accept, or before earlier ones with nothing but accepts
  between; not when it was broken already. In memory: a restart forgets it, and
  *Cancel the last accepted change* in the Run menu is then what there is.
- **Agents** are told it when it is known and never wait for it: `list_proposals`
  has `compiles: yes`, `compiles: no, and without it the paper does: "…"` or
  `compiles: not known yet` on the line, and `propose_edit` and `revise_edit` say
  it in their answer when that very text has been tried. The error is a JSON
  string, and only where LaTeX words it itself; of any other an agent is told
  where it is. A suggestion is a program, and an error can be made to say what
  the engine can read, which is more than this door hands out (`errorForAgent`).
  The person sees it whole.

A change already in the files is not checked: accepting it writes nothing, and
the person's own compile is of it. Nothing is checked by a module that is only
imported: `serve.ts` and `vite.config.ts` turn it on.

### Where it is kept

All of this is on the machine, never in the project, under the Kehikot folder's
`module-state/paper/id-<project id>/<epic>/` — or, while the host has given
the project no id (`.kehikot/project.json`, protocol 2.1.0), under
`<hash of the project's path>/<epic>/`: `suggestions.json` (pending
suggestions and what became of them: quoted text, replacement, why, the **hash**
of each revision token, group, revision count), `review.json` (Auto accept, Jump,
reasons, the accepted records, first-seen times; bounded: 40 accepted, 400
reasons, 600 first-seen), and `baseline/` (the snapshots, only without git;
files of the paper that are gone are pruned). `PAPER_STATE_DIR` moves it.

**A `suggestions.json` that cannot be read is never written over.** Only a
missing file is an empty one. Half a file, one this process may not open, or one
in a form (`version`) other than 1, which a newer Paper may write, is left byte
for byte as it is; the header, the footer and `list_proposals` say why instead of
*none is waiting*, and until it can be read nothing is filed, revised, withdrawn
or answered on that paper. Put right, it is read without a restart. A record, or
a field, in it that this version does not know is carried along and written back.

Keyed by the id, it survives the project folder being renamed or moved. The
first time a project is seen with an id, the folder kept under the hash of its
CURRENT path is moved to the id (epic by epic when the id already has some).
A folder kept under a path the project no longer has — it was renamed before
it had an id — cannot be matched, since the hash does not say which path it
was, and is left where it is.

A
suggestion survives a restart of the module; one whose quoted text no longer
matches is **never dropped**: found again where it moved, or marked *out of date*
(*the text changed since this was suggested*: drawn at the nearest match with
Accept held back), or — when nothing of it is left — listed in the header (*N out
of date · cancel them*). Accept on text that changed underneath accepts
nothing and measures the suggestion again: it is where its words are now, to be
accepted there, or it is named and listed as out of date. An accept is such a
change for the others: one that quotes words it changed, or words right beside
them, is looked for again by its whole quote and stays only where that is in the
file once and whole: "two agents want" is not whole in "two agents wanted". What
is elsewhere moves by the change in length. A file over 4 MB
is not part of a paper and is not tracked; the comparison says so.

### One passage, one review item

`propose_edit` from the same filer over words it already has pending is a
**revision** of that suggestion (same id and tag, *revised*; the reply says
*Revised <id> (was pending)*), whether or not the agent has `revise_edit`: an
agent whose tool list was fixed before that tool existed only has
`propose_edit`. The door sees no session, so the filer is the optional `agent`
name, and without one every caller counts as one filer (the reply says which).
Each call's token still works. Suggestions from different filers, or a
suggestion beside a change already in the file, over the same words are
**versions of one item**: one tag (*N versions of these words*, *Other version*
cycles), Accept takes the one shown and the others go with it, Cancel cancels
them all. The door cannot push a tool-list change over its plain POST transport,
so it does not claim `listChanged`; the descriptions say all of this instead.

### The MCP door

`list_papers`, `list_sections`, `read_paper`, `read_source`, `list_proposals`,
`propose_edit`, `revise_edit`, `withdraw_edit` and `explain_change`, and **no
tool that writes a `.tex`, accepts or cancels a change, or toggles Auto accept**.
`list_proposals` lists everything waiting, staged and in the files:
`id<TAB>file<TAB>old -> new<TAB>why<TAB>(kind: staged|disk|new|deleted, state:
pending|out of date (changed|ambiguous|gone), order: n of m, revised, group,
no reason yet…, compiles: …)`, and under a suggestion two more lines, `  find: "…"` and
`  replace: "…"` — the whole stored pair as JSON strings, since *old -> new* is
only the words that differ — then recent outcomes and what Auto accept took in.
`explain_change { project, epic, id, why }` records the reason of a change in
the files.

## A change an agent suggests

`propose_edit { project, epic, file?, find, replace, why, group?, agent? }` names
the text to replace and what replaces it. `propose_edit { project, epic, file?, text, why, group?, agent? }`
(2.28.0, #90) sends instead the whole file as the agent suggests it: Paper compares it with the
file as it is and files each place that differs as a suggestion of its own (with `group`, one
group), so every removed word is in a place and each is accepted or declined where it sits. Sending
the file again is the revision: it withdraws the filer's own pending suggestions on that file (same
`agent`, same group or none) and files what differs now, so a revision cannot lose what it leaves
alone. The places are worked out by `latex/whole.ts`, from two texts only. The suggestion is kept on this
machine (it survives a restart) and drawn **in the source, where it sits**, as
what differs: the words that leave and the words that come, together (the
document itself is not changed). The agent's reason is beside it. The result is text: `Filed as <id>.`
(or `Revised <id> (was pending)`), then the resulting change — the lines that go
(`-`) and come (`+`), and *Removed:* with every stretch that leaves the paper —
then `Revision token: <token>`, then one line per overlapping suggestion, and a
line for the group. A quote or replacement
over 200,000 characters is refused in words that point at editing the file
directly, which Paper then shows for review.

- **Which files** (2.19.0, #71): every file of the paper — what `main.tex`
  reaches with `\input` and `\include`, and the files of the paper's other
  builds. Any `.tex` file in the paper's folder that starts a document
  (`\documentclass` on a line that is not a comment), such as a submission's
  `main_tuni.tex`, is a root, and every `.tex` file of the folder it names in
  braces (`\input{f}`, `\include{f}`, a template's `\abstract{abstract_en}`) is
  one of its files, to the same depth. They are not in the reading view; they
  are in `Paper.others` and `hashes`, the editor opens them, the walk and the
  Go menu list them after `main.tex`'s files, review compares them, and
  `read_source` reads them. A file no root names, or a path outside the folder
  (a symbolic link is not followed), is refused. No part can hold one of
  these files, so a change waiting on one is listed and walked whatever parts
  are picked (2.26.5), and its row in the Changes list names the build it is of
  (`Paper.builds`, e.g. `main_tuni.tex`) and says the PDF shown does not print
  it; the count on the page stays the count `list_proposals` gives. While a
  change — a suggestion or one made on disk — waits on such a file, the source
  column lays it out after `main.tex`'s files, picked part or not, so the
  change is marked where it sits (2.26.6); otherwise it is laid out only while
  it is in hand. The same holds for a file a chapter pulls in with `\input`
  (a generated table, a list of quotes): the chapter's text holds only the
  `\input` line, so while a change waits on that file it is laid out as a
  region of its own right after the chapter (2.26.7).
- **Revise or withdraw.** The token is the proof that the same agent is
  asking. `revise_edit { project, id, token, replace?, why? }` changes the
  replacement and/or the reason of a still pending suggestion, keeping its id
  (`find` is fixed; a different `find` is a new suggestion). `replace` takes the
  place of the whole `find`, so a revision that would delete text of the paper
  the suggestion so far keeps, or leave a brace unbalanced, is refused (2.22.7,
  #90): the refusal names the text and gives the stored pair in full, and the
  same call with `deletes: true` does it. Text the suggestion itself added may
  go freely, and re-wrapping is nothing; a blank line and the end of a comment
  are text (`latex/kept.ts`). `propose_edit` revising the filer's own pending
  suggestion is held to the same, except that putting words in the place of
  words is let through. Both answer with the resulting change. `withdraw_edit
  { project, id, token }` takes it back. Both refuse in words unless the
  suggestion is pending and the token is its own. A revised suggestion is marked
  *revised*. Withdrawing one of a group withdraws the group. Only the token's
  SHA-256 is kept, on the machine beside the suggestion; no read ever returns it.
- **Group.** Suggestions filed with the same `group` (a move is an insertion
  and a deletion) are one decision: one mark says *2 changes*, they are
  accepted or rejected together, and applied in one atomic write of one file —
  if any no longer applies none does. A group lives in one file.

### Answering one: on its tag, and from the header

How a person reaches each action:

- **On the suggestion's tag**: *Edit* on an agent's suggestion, then *Accept change* (green,
  `--arrived`, check) and *Cancel change* (red, `--gone`, x). They act on THAT
  suggestion, not on the current one. In a group EVERY place has its tag (2.23.0,
  #90): *N changes · place 2 of 6*, with `‹` and `›` to the other places and that
  place's own reason; the buttons at any of them act on the whole group. A tag
  that would stand inside another suggestion's edit box stands after it, and
  a passage longer than about a screenful (600 characters or 10 lines, with the
  words put in) has the
  buttons at its start too. One press.
- **While editing** (2.23.0, #90), Accept and Decline stay: *Accept as suggested*
  takes the agent's words, *Accept my version* (beside it, with `⌘↵`) the typed
  ones, *Decline* neither. The same stands for as long as typed words differ from
  the suggested ones (*adjusted*), editing or not. `Esc` wherever the focus is,
  or a click anywhere but the box, its tags and this page's own menu, leaves
  editing: nothing is declined, and what was typed is kept and stays shown.
  Walking on leaves it too. A box the caret goes into is being edited, however
  it was opened, and the one being edited is the current one for the header and
  the keys. One that can no longer be drawn (its text moved, its file is not
  shown) stops being edited after a moment, so there is no edit out of sight.
- **Declining with a reason** (2.19.0, #72): on an agent's suggestion (staged,
  not a change found in the files) the red button is *Decline*, and its first
  press opens a field under the tag, beside the diff ("Why? (optional)"), with
  the caret in it and *Decline* / *Decline with reason* and *Back*. `Enter` or
  *Decline* pressed again declines (an empty field declines without a reason);
  `Esc` or *Back* closes it and declines nothing. The keys (`Esc` on an armed
  suggestion, `⌥⇧↵`) and the header's Reject still decline at once, without a
  reason. A change found in the files keeps its one-press *Cancel change*. The reason (plain text, at most 1000 characters) is kept with the
  outcome (`declinedReason`, `declinedBy`, `declinedAt`), returned by
  `list_proposals`, and said to the filing session (when its `propose_edit`
  call carried a place token) through `messages.notify` at once (2.26.1): the
  declined suggestion leaves the view, one line at the foot offers *Undo* for
  a few seconds (`POST /api/review`, `action: 'undecline'`; the server takes it
  for `DECLINE_UNDO_MS`), and when those are over the session is told the
  file, the section, a short excerpt of the passage and of what it proposed,
  its id and the reason — declines in one burst in one message. A reason given
  later follows once. What was accepted is still said in ONE summary once the
  person has answered every suggestion that session has open on the file and
  decided nothing more for 30 s — the protocol's follow-up digest
  (`proposalDigester`, `tell.ts`), which no longer repeats a decline. Nothing
  that went without being accepted is drawn over the source (it piled up there
  until 2.26.1): the history is under the Changes pane's *Declined* filter,
  newest first, each folded to a line saying which it was —
  *Declined by you*, *Set aside: it overlapped a change you accepted* (#70), or
  *Withdrawn by the agent* — with its file, section and when; open, the passage
  as quoted and as proposed, and *Show*, which goes back to it. On one you declined a
  reason can be added, changed or cleared (`POST /api/review`, `action:
  'decline-reason'`).
- **Only words the person has seen are answered** (2.23.1, #90). `POST
  /api/proposal` carries `seen`: for the change answered, its group and its other
  versions, a fingerprint of the words the page drew (`latex/seen.ts`; not the
  place, not the reason). When one reads otherwise now, or there is one more, the
  answer is 409 with `changed: true` and the list as it is, and nothing is
  accepted, declined or put back; an answer without `seen` is refused the same.
  Accept needs the version taken and its group seen; other versions of the
  passage are set aside as before. The page then shows the new words in place with
  their buttons, and says so; typed words are kept, with the new suggestion shown
  under them. A press within 0.8 s of the words changing is taken to be about the
  ones before. What is seen is taken before the editor's text is saved, except
  that a change in a file the author was typing in is as the editor shows it. All
  ways of answering go through this: the tag, the header, the keys, *Accept all*
  (which takes what still reads as it did when pressed, and says what it left).
- **Accepting one version of a passage** sets aside only the versions about the
  same words as it (#70): they are kept as `dropped` with `supersededBy`, never
  as declined by the author, and `list_proposals` says *superseded*. Other
  suggestions tied to the item only through those stay pending, moved onto the
  file as it now is. *Cancel change* on the item still declines every version.
- **In the Changes pane**, every change there is, each with the same answers: see above.
- **In the header**, only the walk is pinned: `sg-prev`, `sg-next`. Accept,
  Reject and Edit are in the Run menu (under *Suggestions*), with their keys,
  and run the same functions as the tag's buttons: Run menu, then the item
  (two presses), or the key (one).

| item | what it does | key |
|---|---|---|
| `sg-prev`, `sg-next` | walk the suggestions in reading order: the files as `main.tex` pulls them in (the Go menu's order), then position; a group is one decision and each of its places is gone to; wraps; the label carries *2 of 5*, and for a group *1 of 6 places* (*2 of 5 · place 1 of 6* among others). A stop in another file opens that file, scrolls to it and focuses it (typing in the file left is held). Under a part pick only the shown files are walked | `⌥[`, `⌥]` |
| `sg-accept` | accept the current one (its group, atomically). While editing, *Accept my version*. Not pinned: the tag has *Accept change* | `⌥↵` |
| `sg-reject` | reject the current one (its group). The file is untouched. Not pinned: the tag has *Cancel change* | `⌥⇧↵` |
| `sg-edit` | the proposed text becomes editable in place; Accept applies the author's text. The record keeps the agent's text and reason; the commit message says it was adjusted; the reader shows *adjusted* | `⌥E` |
| `sg-all` | accept all, when more than one | |

**Enter and Escape, only when the person pressed on it.** A suggestion is
*armed* by one thing: a pointer press (click or tap) inside its passage, on the
words that leave or come, or in its edit box. Nothing else arms it: not
loading or reloading, not the caret happening to sit in it, not a file switch,
not typing, not *Previous* / *Next* (`⌥[`, `⌥]`, the header buttons), and not the
move to the next suggestion after an answer (the view goes there as before; it
is not armed, so a person presses on it to review the next one). One is armed at
a time; a group is armed as a whole.

| | |
|---|---|
| armed, editor focused, caret in the passage | `Enter` = *Accept change*, `Esc` = *Cancel change* (same code path as the buttons; consumed, so no newline and no other Escape handling). `Shift+Enter` still inserts a newline |
| the tag while armed | a ring on the tag, a small `⏎` keycap on *Accept change* and `Esc` on *Cancel change*, the keys in the buttons' titles and `aria-keyshortcuts`. Not armed: no keycaps |
| edit box open (its text field) | `Enter` is a newline; `⌘↵` / `Ctrl+↵` = accept the edited text (the keycap shows it on *Accept my version*); `Esc` stops editing and rejects nothing (no keycap on *Cancel change*) |
| disarmed by | typing a character, Backspace or Delete; the caret leaving the passage (arrow keys out, a click elsewhere; arrows inside keep it); the editor losing focus; the suggestion answered, withdrawn or dropped; a file or paper switch |
| unaffected | `⌥↵`, `⌥⇧↵`, `⌥E`, `⌥]`, `⌥[` work armed or not |

The current one is the one the caret is in, else the one last walked to, and is
drawn a little stronger; the one being edited comes before both. With none current, Accept and Reject are disabled and
say how to choose. After an answer the view moves to the next remaining
suggestion. All of these are person-only (no `agents`). The keys are handled by
the page (`event.code`, with the editor focused or not) and none is in the
editor's own keymap. If the text the agent quoted has changed, accepting an
adjusted text says so in words and accepts nothing; where it is still there it
applies to it.

A suggestion is accepted by an HTTP POST carrying a ticket printed into this
page and never emitted on the MCP door. Accepting saves what the editor holds
first, then splices, and moves the baseline by it (in git: stages it). It does
**not** commit: *Commit* does, and what it commits is what was accepted.

*Auto accept changes* (View) is the person saying yes in advance, for this paper
on this machine; nothing an agent can call sets it (it is `POST /api/review`,
ticketed). See above.

## The controls are the container's menus

The page has no toolbar. What used to be one — the Source / PDF tabs (and since 2.26.0 Changes), the
section list, the picked parts' file tabs, Compile, *Show in PDF*, Commit, the
Auto tick, the log, "chapter of" — is declared to the host
(`kehikot.header`, `src/header.ts`) and drawn in the container's own header
row as View, Go and Run. The page spends no row on any of it; the one line
over the editor names the file, whether it is saved, and the section and page.

| item | kind | menu | |
|---|---|---|---|
| `pane` | switch | View | Source / Changes / PDF. Changes is every change in one list; choosing PDF shows the caret's line there |
| `file` | switch | View | the picked parts' chapters, when more than one is picked |
| `chapter` | switch | View | which part the open file is the chapter of |
| `auto` | toggle | View | accept suggestions as they arrive. Person-only |
| `clean` | toggle | View | show changes as suggested: read without what leaves. Off whenever Paper opens |
| `log` | toggle | View | the last compile's warnings and log |
| `section` | go | Go | every file offered and its sections |
| `compile` | run | Run | `agents: true`; busy and failed show on the trigger; its `result` is the seconds and pages, or the first error |
| `reveal` | run | Run | show the caret's line in the PDF — the switch cannot be pressed twice, this can |
| `commit` | run | Run | `confirm: true`, so never an agent's; disabled with the reason when nothing has changed |
| `sg-prev`, `sg-next`, `sg-accept`, `sg-reject`, `sg-edit`, `sg-all` | run | Run, group *Suggestions* | walk and answer suggestions; see above. Person-only; only `sg-prev` and `sg-next` are `pinned` |
| `parts-each` | run | Run | a part for each chapter, in an epic that has none |

The list is declared again only when it is a different list: typing declares
nothing. A compile starting and finishing declares two.

**A host that draws no header.** A page cannot be told whether its host draws
these: the greeting carries the wire protocol's whole number and nothing else,
and an older host drops `kehikot.header` in silence. So the page keeps ONE
control — a small "⋯" at the end of the line over the editor, and over the
PDF's top left corner when the PDF is the only pane; no row either way — with
the same items behind it (`src/header-fallback.tsx`). It is there on a
page opened by its address, and on a framed page until the first
`kehikot.press` arrives, which only a host that draws the header sends; that
is remembered in the browser, and from then on it is gone.

## Templates

The engine compiles whatever the document declares, so a paper in any class —
a venue's, a university's, one sitting beside `main.tex` — already works. A
template is only for the first minute, when an epic has no paper:

- **Built in**: *Article*, *Article in parts* (sections in their own files),
  *IEEE conference* (`IEEEtran`) and *Report or thesis* (`report`, chapters in
  their own files). They are strings in `templates.ts`.
- **From a folder** the person names: a venue's template, another paper. It is
  copied — never followed through symlinks, without dot-folders or build
  products, bounded in files and bytes — and needs a `main.tex`, or exactly one
  top-level `.tex` with a `\documentclass`, which becomes `main.tex`.

Starting a paper refuses when anything is already at that path. Nothing
converts a paper from one template to another: that is editing
`\documentclass` and fixing what the engine then says.

## Commits

A paper lives in somebody's repository. *Commit* commits **what was accepted**:
where the paper is tracked, the index's entries under the paper's folder, built
in a scratch index so what is staged elsewhere in the repository is not in it
and a change still waiting for review is not either (the item's label says how
many are left out). Without a tracked paper it commits the paper's files as they
are. The message lists the changes accepted since the last commit with their
reasons (*adjusted by the author*, *accepted automatically*, who proposed them),
bounded in length. Authored by the person, hooks run, never amending, never
pushing. `git.ts` says what it refuses and why.

## Doors

| Door | |
| --- | --- |
| `GET /api/paper`, `/api/papers`, `/api/source`, `/api/figure` | the paper's shape, a file's text and hash, a figure |
| `POST /api/paper` | start a paper: empty, `template`, or `folder` |
| `POST /api/file` | save one file whole; 409 with the disk's text when it moved |
| `GET /api/build`, `/api/pdf` | where the build stands; the last good PDF — with `part=<key>`, one selection's own |
| `POST /api/compile` | compile, superseding a compile in flight |
| `GET /api/part`, `POST /api/part` | where the picked files' own build stands; compile them on their own (and the whole paper first when it has to be) |
| `GET /api/toolchain` | the compiler this module can fetch: pieces, sizes, hosts, folder, progress |
| `POST /api/toolchain/install`, `/api/toolchain/cancel` | start fetching the missing pieces (answers at once); stop |
| `GET /api/sync` | `file`+`line`[+`to`] → rectangles; `page`+`x`+`y` → file and line; `part=<key>` asks one selection's own PDF |
| `GET /api/proposals`, `POST /api/proposal` | everything waiting for review (staged and in the files, with Auto accept, the baseline in words and what was accepted lately); accept or cancel one |
| `POST /api/review` | the person's own settings and notes: Auto accept, Jump to next change, a reason, cancel a change accepted lately, put back the last accept (`undo`) |
| `GET /api/uncommitted`, `POST /api/save` | where the repository stands; commit |
| `GET /api/changes` | both of the above reads in one, with a `tag`; `since=<tag>` that is still the tag answers `{ ok, same: true, tag }` |
| `GET /api/watch` | server-sent events: `ready`, then `changed` with the new tag whenever the paper's files, its repository's `HEAD`/`index` or this process's suggestions and review state move |
| `GET /api/templates` | the built-in starting points |
| `POST /mcp` | the nine tools |

Every POST but `/mcp` demands the ticket printed into this process's page, in
the `x-module-ticket` header. There is no CORS header and the manifest declares
`storage: true`, so the page keeps a real origin and the ticket is not readable
from another one.

The doors are served by `doors()` from `kehikot-module-protocol` (pinned to a
tag), which also prints this process's build into the page and stamps every
answer with it. The page uses the protocol's `useHost`, `ask` and `Cover`: a
page that finds it is older than its server reloads itself once, and one whose
server has stopped says so with a Try again. Whatever was typed and not yet
saved is written to this tab as it changes (`held`), so it is back in the same
file after a reload — and if that file was written by somebody else meanwhile,
it comes back as the ordinary conflict rather than over their version.

### Keeping up with a paper

The page asks `/api/changes` only while it is shown: not when its container is
folded (the host's `containers[].folded`), not under "All epics", not when it
is drawn at no size (a kehikko switched away from), not scrolled off the
canvas, not in a hidden tab. While shown it listens to `/api/watch`
(`watch.ts`), which watches the paper's folder recursively, the repository's
`HEAD` and `index`, and this process's own state, and says `changed` only when
the answer's tag moved. It then asks once, naming the tag it holds. It never
asks on a clock: the stream is followed with the protocol's `subscribe`, which
reopens it after a drop and closes it while the tab is hidden, and every
(re)open says `ready` with the server's tag, which is asked about only when it
is not the page's. The stream is the same `before` door on Vite
(`beforeDoors`) and on `run`.

An install of the compiler is followed the same way: while it runs the page
subscribes to `/api/toolchain/events` (the protocol's `events` door, on Vite's
`doors({ stream })` and `run({ stream })` alike), which sends the status as it
opens, progress at most every 250 ms, and the end at once.

## Layout

```
manifest.ts          what a host reads
doors.ts             every door, as functions; the protocol's doors() serves them
store.ts             papers on disk: reading, the two writers, starting one
templates.ts         the built-in starting points
compile/engine.ts    which engine and its arguments (pure)
compile/log.ts       an engine's errors as file and line (pure)
compile/synctex.ts   the SyncTeX reader, both directions, the page map (pure)
compile/build.ts     the queue, the build folder, the spawn
compile/check.ts     whether the paper compiles with a suggestion in it: the scratch copy and its queue
compile/verdicts.ts  what is known of which text of a paper compiles
compile/part.ts      a picked part on its own: what can be, and how it is asked for (pure)
compile/toolchain.ts the compiler this module can fetch: pinned addresses, sizes, checksums (pure)
compile/install.ts   fetching it: download, verify, extract one file, rename into place
latex/               the parser, labels, bibliography, proposals, diff
proposals.ts, git.ts suggestions in memory; commits
took.ts              the suggestions accepted lately, kept so the last can be put back exactly
src/                 the page: workspace.tsx, editor/, pdf/, the hooks
src/change-list.ts   every change waiting, as the Changes pane lists it (pure); changes-pane.tsx draws it
src/focus.ts         the paper narrowed to the picked parts of the epic (pure)
```
