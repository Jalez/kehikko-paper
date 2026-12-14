import { LIMITS, partsOfFile, spaceOfKehikotPath, type ActivityItem, type Passage as WirePassage } from 'kehikot-module-protocol'
import { useFocus } from 'kehikot-module-protocol/client/react'
import type { EditorState } from '@codemirror/state'
import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button.tsx'
import { cn } from '@/lib/utils.ts'

import type { PartStatus } from '../compile/build.ts'
import { NOT_CONFINED } from '../compile/confine.ts'
import type { Problem } from '../compile/log.ts'
import { pageOfLine, type PageRect } from '../compile/synctex.ts'
import { plainText } from '../latex/parse.ts'
import type { Proposal } from '../latex/propose.ts'
import type { Paper } from '../store.ts'
import { filesOf } from './lib/files.ts'
import { cardsOf, textOf, type Filter, type Text } from './change-list.ts'
import { ChangesPane, newMemory, type AnswerHow, type PaneControl } from './changes-pane.tsx'
import { apiUrl, json, standingAs, standingIn } from './api.ts'
import { CompilerOffer } from './compiler-offer.tsx'
import { SourceColumn, type ColumnRegion } from './editor/source-column.tsx'
import { packageSaid } from './lib/files.ts'
import { PROJECT_PAPER } from './lib/tree-paper.ts'
import { keepDraft, type Editor, type EditorControl } from './editor/source-editor.tsx'
import { MAIN_FILE, fileAfterTicks, fileOnOpening, filesShown, heldBy, inProject, narrowed, spaceNarrowed, noPage, pageOfSheet, pagesDrawn, pagesOfSheets, partOf, tabsOf, ticksOf } from './focus.ts'
import { HeaderFallback, type HeaderFallbackHost } from 'kehikot-module-protocol/client/header-fallback'
import { footerItems } from './footer.ts'
import { headerOf } from './header.ts'
import { byteAt, indexAt, lineAt, startOfLine, textOfLine, toDisk } from './lib/offsets.ts'
import { jumpsOf, sectionAt, sectionsOf } from './lib/sections.ts'
import { DECLINED, DeclineUndo, UNDO_SHOWN_MS, declinedWhat } from './declined.tsx'
import { pdfIsOf } from './pdf/of.ts'
import type { PdfMark, Preview } from './pdf/pdf-view.tsx'
import { endOfPick, placeWord, wholeWords } from './pdf/words.ts'
import { keyOf, received } from './pointed.ts'
import { LOOK_AGAIN, leftBehind, relatedTo, seenOf, wordsOf } from '../latex/seen.ts'
import { groupMembers, placement, position as positionOf, stepInGroup, stepPlace, stopKeyOf, stopsOf, type Stop } from './suggestions.ts'
import type { InlineSuggestion } from './editor/source-editor.tsx'
import { BrokeNotice } from './broke.tsx'
import { anchorWas, forgetAnchor, type Place, keptPlace, pdfWas, placeWas, rememberAnchor, rememberPdf, rememberPlace, rememberSaid, rememberSpot, saidWas, spotWas } from './remembered.ts'
import { useBuild } from './use-build.ts'
import { useChapters } from './use-chapters.ts'
import type { PressHandler, usePaper } from './use-paper.ts'
import { join, usePublishedPassage, type Highlighted, type Sheet } from './use-published-passage.ts'
import { useSource, type Landed } from './use-source.ts'
import { useTheme } from './use-theme.ts'

/**
 * A paper being worked on: its source in an editor, its compiled PDF beside it.
 *
 * ## What this screen is
 *
 * The file itself on the left, the thing it compiles to on the right, and four
 * lines between them: a save reaches the disk and the PDF follows; a selection
 * in the source shows where it came out; a press on the PDF goes to the line
 * it came from; an engine's complaint is a line to press. It is the shape
 * Overleaf has and the shape the module that shows slides has, and for
 * the same reason — what you edit is the document, and what you look at is
 * the result, and nothing stands in for either.
 *
 * It replaced a reader that parsed the LaTeX itself and drew it as prose. That
 * view could not show a figure it did not understand, a table it had not been
 * taught, or anybody's document class, and editing through it meant mapping a
 * change in rendered words back onto source — exact for plain prose and
 * refused for everything else. The parser is still here and still does what
 * other modules depend on (the section list); it no longer draws the paper.
 *
 * ## Narrow first
 *
 * A container is 220 to 400 pixels wide as often as it is wide. Below 720
 * pixels there is ONE pane and three tabs, and navigation switches tab for you:
 * pressing the PDF lands in the source, "show in PDF" lands in the PDF. From
 * 720 up two sit side by side: the source, and the PDF or the list of every
 * change waiting (`changes-pane.tsx`), which takes the PDF's place.
 *
 * ## Narrowed to the picked parts of the epic
 *
 * When a person has picked some of the epic's parts in the host's bar, this
 * screen shows only what those parts have: their files, the sections of those
 * files, and the pages those files printed. The rule is the protocol's, asked
 * through `useFocus(context).narrow`; `src/focus.ts` has what a file's anchor
 * is and the arithmetic. What is this screen's:
 *
 * **There is no chapter picker here.** What is shown follows the ticks, and
 * `fileAfterTicks` is how: nothing ticked is the whole paper with `main.tex`
 * in the editor; one part ticked opens that part's chapter; several ticked
 * are tabs, of those chapters and no others.
 *
 * Every file is still reachable, by the two ways that are about the PAPER
 * and not about a list of its files: a press on the PDF opens the file that
 * printed that spot, at that line; and the section list is grouped by file,
 * with an entry for a file that has no heading (`jumpsOf`). When either has
 * taken the editor away from `main.tex` with nothing ticked, one small press
 * beside the file's name goes back.
 *
 * **The line above the editor names the file an edit is saved to**, directly
 * over the text, with whether it is saved beside it.
 *
 * **The file in hand is kept, and nothing marks it.** Ticking a part while a
 * sentence in `main.tex` has not reached the disk would otherwise swap the
 * editor's file under a person mid-sentence; a note, a question or a slide may
 * point at a passage in a file no picked part has. Either way that file is the
 * one the person is in: it is passed to the rule as `keep`, stays open,
 * editable and saved, has its tab, and leaves when the person leaves it. No
 * word on the tab, in the section list or in the sentence about the passage
 * says it is "outside": the host's bar says what is picked.
 *
 * **The PDF is the picked files compiled on their own**, when the paper pulls
 * them in with `\include` (`compile/part.ts`): a second PDF, with fewer
 * sheets than the paper, its own SyncTeX table and its own record of which
 * text it is of. Whatever is asked about a place on screen is asked of the
 * PDF on screen (`screen`, `buildId`). Whatever is SAID about a place — to
 * the canvas, in the toolbar, on a sheet — is a page of the paper and never a
 * sheet of the part's PDF (`pageAt`, `partNumbers`). A save compiles the part
 * alone; the whole paper is compiled when the person leaves the part
 * (`recompile`, and the effects beside it). Only the sheets the picked files
 * printed are drawn: what `main.tex` writes around them — a title page, the
 * bibliography — is no part's. And nothing is drawn where sheets were left
 * out: no rule, no count. A sheet's own number says which page it is.
 *
 * **There is no "show everything" here, and no line about the pick.** One
 * sentence, inside a PDF pane the pick left with no page, is all this screen
 * ever says about it.
 *
 * **Which chapter is a part's is set here**, in the line that names the file:
 * "chapter of <part>". It is this module's to keep (`chapters.ts`), and the
 * epic's list of parts is the host's — so "a part for each chapter", for an
 * epic that has none, asks the host. See `use-chapters.ts`.
 *
 * ## The editor and the preview are passed in
 *
 * CodeMirror does not lay out in a DOM with no layout and pdf.js needs a
 * canvas and a worker, so neither runs under the test DOM. Everything that is
 * this screen's LOGIC — which bytes a selection is, what is said to the
 * canvas, what a foreign anchor does, when a compile is asked for — is
 * exercised with a textarea and a stub in their place. The two real components
 * are checked in a browser.
 */

type Wire = ReturnType<typeof usePaper>

/** Somewhere to take the editor, resolved once that file's text is here. */
interface Going {
  file: string
  /** A byte range of the file on disk… */
  bytes?: { from: number; to: number }
  /** …or a one-based line, optionally narrowed to a word printed there. */
  line?: number
  word?: string | null
  /** With `line`: the range runs on to here — a one-based line, and the last word on it, if known. A selection on the PDF. */
  until?: { line: number; word: string | null }
  select?: boolean
  focus?: boolean
  /** Mark it as somebody else's anchor rather than moving the selection onto it. */
  foreign?: boolean
  /** A byte to put at the top of the editor, rather than the range in its middle: a place being put back. */
  top?: number | null
  /** Or a one-based line to put at the top of the column: where it was scrolled to (`anchorWas`). */
  topLine?: number
  topCol?: number
  /** How many pixels of the row that byte is on were above the top of the editor. */
  past?: number
  /** Only the caret (or selection) goes there: no pane is scrolled. A press or a drag on the PDF. */
  stay?: boolean
}

/** A space's own text on the tree (`SECTION` in `store.ts`, which the page does not import). */
const SECTION_FILE = 'section.tex'

/* Whether the page draws its own header control is decided once, in `usePaper` (`wire.fallback`, the protocol's rule): where it is asked for, it is drawn. */
const DECIDED: HeaderFallbackHost = { where: 'unhosted' }

export function Workspace({
  paper,
  wire,
  editor: EditorPane,
  preview: PreviewPane,
  saveDelay,
  settle = 220,
}: {
  paper: Paper
  wire: Wire
  editor: Editor
  preview: Preview
  /** How long typing has to pause before a save. */
  saveDelay?: number
  /** How long a selection has to hold still before the PDF is asked where it is. */
  settle?: number
}) {
  const theme = useTheme()
  const { build, part, compiling, compile, compilePart, seePart, refresh } = useBuild(paper.epic)
  const { setPaper, setProposals, setSaid, request, askAgain } = wire
  /* What "compile" means just now: the whole paper, or — with parts picked
     whose files can be compiled on their own — those files. Decided further
     down, where the pick is known, and reached from here through a ref because
     a save lands in a callback made before any of that. */
  const recompile = useRef<() => void>(() => void compile())

  const ownLanded = useRef(false)
  const onLanded = useCallback(
    (landed: Landed) => {
      if (landed.paper) setPaper(landed.paper)
      if (Array.isArray(landed.proposals)) {
        /* Words that are other than they were because of what was typed here are not news to the one who typed them. */
        ownLanded.current = true
        setProposals(landed.proposals)
        /* A list taken from a save's answer: asked again in full, so the tag the page keeps is of what it holds (#70). */
        askAgain()
      }
      if (landed.said) setSaid(landed.said)
      /* A chapter now pulls in another file, so what this module holds for a
         part changed: the canvas is told, and the host reads it again. */
      if (landed.published === true) void request('content.changed', { epic: paper.epic }).catch(() => {})
      /* The save reached the disk, so the PDF on screen is now of older text. */
      recompile.current()
    },
    [setPaper, setProposals, setSaid, request, askAgain, paper.epic],
  )
  const source = useSource({ paper, disk: wire.disk, onLanded, saveDelay })
  const { file, doc, fresh } = source

  /* ---- The parts the canvas is pointed at ------------------------------- */

  /* The one rule, asked of the protocol: `ticked.narrow` over this paper's
     files, each anchored by `anchorOf`, keeping the file in hand. It reads a
     part's `documents` and, from a host older than those, its `files`. */
  const ticked = useFocus({ parts: wire.parts, epic: paper.epic, projectPath: wire.projectPath })
  const parts = ticked.parts
  const pdf = build?.pdf ?? null
  /* Parts picked narrow the paper; on the tree of spaces, the space the canvas is on does (its subtree), the same way. */
  const focus = useMemo(
    () => narrowed(ticked, paper, pdf, file) ?? spaceNarrowed(wire.space ?? [], paper, pdf, file),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ticked, paper.epic, paper.files, paper.others, paper.pulls, pdf?.id, file, (wire.space ?? []).join('/')],
  )
  const focusRef = useRef(focus)
  focusRef.current = focus
  /* ---- The picked parts compiled on their own ---------------------------- */

  /* Whether the picked files can be compiled alone, and as what (`partOf`):
     `only` is what `\includeonly` is given, or null — nothing picked, a pick
     that owns no file, or files that cannot be (the pane then says which, in
     `plan.cannot`). Held as strings: the paper is re-read after every save,
     and a selection that has not changed must not look as though it had. */
  const plan = partOf(focus, paper)
  const cannot = plan?.cannot ?? null
  const onlyKey = plan?.only ? plan.only.join('\n') : null
  const pickedKey = onlyKey !== null && focus ? focus.files.join('\n') : null
  /* Every file the part's own PDF is of: the picked ones and what they pull in, which is what the rule already answered. */
  const covered = useMemo(() => (pickedKey ? pickedKey.split('\n') : NO_FILES), [pickedKey])
  /* What the server last said about THIS selection. */
  const heard = part !== null && part.files === pickedKey ? part : null
  const own = heard?.status ?? null
  /* The part's PDF to draw: this selection's own, once there is one. Until
     then the pages its files printed in the whole paper are what is on screen,
     as they always were under a pick — with `\include` those are the same
     sheets, of the last full build — so a tick shows the right chapter at
     once and the part's own PDF takes its place when it is made. Held in a
     ref so that a status re-read that changes nothing is the same object. */
  const drawn = useRef<DrawnPart | null>(null)
  if (pickedKey === null || onlyKey === null || !own?.pdf || !own.key) drawn.current = null
  else if (drawn.current?.pdf.id !== own.pdf.id || drawn.current.kind !== onlyKey || drawn.current.covered !== covered) {
    drawn.current = { kind: onlyKey, key: own.key, pdf: own.pdf, covered }
  }
  const partDrawn = drawn.current

  /* A pick is compiled once it has held still for a moment, the whole paper
     first when it is not of the text on disk (`full`): the pick changing is
     the person leaving the part they were in, and the next part reads every
     other chapter's numbers from the whole paper's last build. What stands
     from before — a reload, a selection come back to — is asked for at once
     and drawn while that is found out. */
  useEffect(() => {
    if (pickedKey === null) return
    const files = pickedKey.split('\n')
    void seePart(files)
    const timer = setTimeout(() => void compilePart(files, { full: true }), PICK_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [paper.epic, pickedKey, seePart, compilePart])

  /* A paper OPENED goes back to where its reader was — the file, the tab, and
     the caret and scroll in that file — and, with nothing remembered or the
     file no longer in what is shown, starts under a focus on a file that is in
     it. `fileOnOpening` has the rule and `remembered.ts` what is kept. A place
     in the file is put back only while the file is byte for byte the one it
     was a place in.

     Once per paper, which is what the dependency says: after this the open
     file moves only when the ticks do (below). Declared straight after
     `useSource` so that it runs after that hook's own "a new paper starts on
     main.tex" — and with no guard of its own beyond the dependency, so that
     it runs after it EVERY time that one runs. StrictMode, which is how the
     page is mounted, runs both twice; a ref that let this run once left the
     second "starts on main.tex" standing, and a reload with a part ticked
     opened `main.tex`. Nothing is REMEMBERED before a file's
     text is on screen (below), so the second run reads what the first did.

     Before the effect that walks to a passage the canvas holds, so that one
     has the last word: what somebody pointed at outranks where this was. */
  useEffect(() => {
    /* Whatever passage was walked to was walked to before this ran, and this
       is about to open a file over it: the walk is owed again. Without it the
       second of StrictMode's two runs left the page off the passage. */
    walkedFor.current = null
    const was = placeWas(standingIn(), paper.epic, wire.kept.current, standingAs())
    if (was) setTab(was.tab)
    const next = fileOnOpening(focusRef.current, paper.files, was?.file ?? null)
    /* Opened, not gone to: opening the paper scrolls nothing. */
    if (next !== null) source.open(next)
    /* The scroll is put back by the line and column that were at the top of the
       column (`anchorWas`): not by bytes, which only mean something against the
       very text they were counted in. One scroll of the editor's own; no hold.
       For a file that is still the one it was — a place is not guessed at. */
    const anchor = anchorWas(standingIn(), paper.epic)
    /* The file at the top of the column need not be the one being edited: in
       the continuous column the person scrolls from the chapter they were in
       up into the one before it, and that is where they were. Any file that
       could be opened under the same pick is put back there. */
    const opening = next ?? MAIN_FILE
    const shown = anchor !== null && (anchor.file === opening || fileOnOpening(focusRef.current, paper.files, anchor.file) === anchor.file)
    const own = anchor && shown ? spotWas(standingIn(), paper.epic, anchor.file) : null
    if (anchor && own && own.hash === paper.hashes[anchor.file]) {
      if (anchor.file !== opening) source.open(anchor.file)
      restoring.current = true
      setGoing({
        file: anchor.file,
        bytes: { from: own.from, to: own.to },
        topLine: anchor.line,
        topCol: anchor.col,
        past: anchor.past,
        select: anchor.file === was?.file,
        focus: false,
        foreign: anchor.file !== was?.file,
      })
      return
    }
    if (anchor) forgetAnchor(standingIn(), paper.epic)
    const spot = was && was.file === (next ?? MAIN_FILE) ? spotWas(standingIn(), paper.epic, was.file) : null
    if (!was || !spot || spot.hash !== paper.hashes[was.file]) return
    if (spot.top !== null) scrolled.current = { file: was.file, top: spot.top, past: spot.past }
    setGoing({ file: was.file, bytes: { from: spot.from, to: spot.to }, top: spot.top, past: spot.past, select: true, focus: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper.epic])

  /* The editor follows the ticks in the host's bar — see `fileAfterTicks` for
     the rule and for the one case it does not. Once per CHANGE of what is
     ticked: the ref holds what was ticked when this last ran, so a re-render,
     a re-read of the paper or a save never moves the editor, and neither does
     opening a paper (that is the effect above). */
  const ticks = ticksOf(parts)
  /* How far down the PDF was, read while drawing and before anything can have
     been written over it; only under the ticks it was scrolled under, since
     the same number of points down a different set of sheets is another page. */
  const pdfFrom = useMemo(() => {
    const was = pdfWas(standingIn(), paper.epic)
    return was && was.ticks === ticks ? was.top : 0
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper.epic])
  const ticksRef = useRef(ticks)
  ticksRef.current = ticks
  const onPdfScrolled = useCallback(
    (top: number) => {
      /* Not while the whole paper is on screen for a mark outside the picked part: that is a visit, at another length, and not where the reader was. */
      if (!calledNow.current) rememberPdf(standingIn(), paper.epic, { top, ticks: ticksRef.current })
    },
    [paper.epic],
  )
  const followed = useRef<{ epic: string; ticks: string } | null>(null)
  const midEdit = source.state !== 'saved'
  useEffect(() => {
    const was = followed.current
    followed.current = { epic: paper.epic, ticks }
    if (!was || was.epic !== paper.epic || was.ticks === ticks) return
    /* A tick is the person saying where they are, and it is not made in this
       frame: no pointer, wheel or key arrives here to end the quiet a passage
       from somebody else began (see `adopted`), and a collapsed paper can be
       given none at all. So the tick ends it, and the passage is said again
       whether or not the tick moved the editor — it may have been walked to
       this very file by the passage the canvas is still holding. Before the
       return below, for that case and for a file kept open under unsaved text. */
    setAdopted(false)
    sayAgain((n) => n + 1)
    const next = fileAfterTicks(focusRef.current, file, midEdit)
    if (next === null) return
    setOnPassage(false)
    notice(null)
    openAt(next)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper.epic, ticks])

  /* A suggestion is accepted against the file ON DISK. So the editor saves
     first, and the accept then splices into the text the person is looking at. */
  wire.before.current = source.flush

  /* The disk's text replaced the editor's — another editor saved, a suggestion
     was accepted. The PDF follows that too. */
  const taken = source.taken
  useEffect(() => {
    if (taken > 0) recompile.current()
  }, [taken])

  /* On opening: compile when there is an engine and no PDF of THIS text. Once
     per text, so a paper that does not compile is not retried in a loop. */
  const tried = useRef('')
  useEffect(() => {
    /* Not while parts are compiled on their own: their own request compiles
       the whole paper when it has to (above). Lifting the pick comes through
       here, and the paper — stale by then, if anything was typed — is made. */
    if (!build || !build.engine || compiling || pickedKey !== null) return
    /* The files as they are NOW (the poll's), not as this page last read the
       paper: a file somebody else wrote that this page holds no editor for —
       one a chapter `\input`s — moves only those, and nothing else would
       compile it. */
    const now = wire.disk ?? paper.hashes
    const stamp = `${paper.epic}\0${Object.entries(now).sort().join('|')}`
    if (tried.current === stamp) return
    const fresh = build.pdf !== null && sameHashes(build.pdf.hashes, now)
    if (fresh) {
      tried.current = stamp
      return
    }
    /* A moment's grace: a save of this page's own, or text taken from the
       disk, asks for its compile itself, and that one being under way is
       seen here before this one is sent as well. */
    const timer = setTimeout(() => {
      tried.current = stamp
      void compile()
    }, tried.current === '' ? 0 : 400)
    return () => clearTimeout(timer)
  }, [build, compiling, compile, paper.epic, paper.hashes, wire.disk, pickedKey])

  const [tab, setTab] = useState<Place['tab']>('source')
  const [starting, setStarting] = useState({ busy: false, said: '' })
  const tabRef = useRef(tab)
  tabRef.current = tab
  const unseen = useRef(false)
  const editorBox = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState({ from: 0, to: 0 })
  const [jump, setJump] = useState<{ file: string; from: number; to: number; nonce: number; select?: boolean; focus?: boolean; keep?: boolean; stay?: boolean } | null>(null)
  /** Whether the source is laid out beside whatever tab is in front: then going to a place in it needs no other tab. */
  const sourceInSight = () => (editorBox.current?.offsetWidth ?? 0) > 0
  /* A file picked (the header, the footer, the ticks, opening the paper): opened, and its first line brought into
     view like any place gone to — the caret is left alone. */
  const openAt = useCallback(
    (name: string) => {
      source.open(name)
      setGoing({ file: name, bytes: { from: 0, to: 0 }, foreign: true })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source.open],
  )
  /** What each region's editor has landed, which outlives the editor being unmounted and mounted again. */
  const landedJumps = useRef(new Map<string, { current: number }>())
  /** A selection placed in a region that was not the active one, which the change of file must not reset. */
  const selectedIn = useRef<string | null>(null)
  const [going, setGoing] = useState<Going | null>(null)
  /** While the column is being put back where it was: where it is meanwhile is not where the person left it. */
  const restoring = useRef(false)
  const restoringTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The byte at the top of the editor, as the editor last said it, the file it is a byte of, and how far past the top its row is. */
  const scrolled = useRef<{ file: string; top: number; past: number } | null>(null)
  /** Somebody else's anchor, in bytes of a file of this paper. */
  const [theirs, setForeign] = useState<{ file: string; from: number; to: number; quoted: string } | null>(null)
  /**
   * A change this page is drawing attention to: a suggestion that arrived, or
   * text that landed from the disk. In bytes of a file, like `theirs`.
   *
   * It is marked exactly as a passage somebody pointed at is — in the source
   * without touching the selection, on the PDF in the other colour — because
   * it IS that: a place somebody else chose. What the canvas points at
   * outranks it, and going anywhere of one's own accord takes it down.
   *
   * Unlike a passage somebody pointed at, it never turns the PDF to itself:
   * not one that arrived or landed, not one the person pressed on or walked
   * to in the source. The PDF moves only for a go-to that is the PDF's: Show
   * in PDF, a link in it, a passage the canvas points at.
   *
   * `parts` are the pieces of the change itself, when it is more than one: a
   * group of edits, the hunks one write made. Each is marked on the PDF where
   * ITS words are printed, and nothing between them is — `from`/`to` is the
   * first piece, which the editor is taken to. A piece that prints nothing (a
   * comment, a blank line) is not marked at all rather than marked beside.
   */
  const [noted, setNoted] = useState<Noted | null>(null)
  const notedRef = useRef(noted)
  notedRef.current = noted
  const foreign = theirs ?? noted
  const [adopted, setAdopted] = useState(false)
  /** How many times the ticks in the host's bar have changed under this paper: each is a reason to say the passage again. */
  const [again, sayAgain] = useState(0)
  /**
   * Whether what is on screen is still the passage somebody pointed at.
   *
   * Not the same question as `adopted`, which is about SPEAKING and is lifted
   * by any gesture at all, a wheel included. This one is about what the
   * toolbar reads out and whether the sentence about being pointed here is
   * still true, and it ends only when the person goes somewhere else: places
   * the caret, picks a file or a section, presses the PDF.
   *
   * It exists because walking to a foreign passage deliberately leaves the
   * caret alone — the passage is MARKED, the selection stays the person's —
   * so everything derived from the caret went on describing the place the
   * person had been. Paper opened a passage on page 12 and the toolbar said
   * "p. 11/20" and named the file's first section.
   */
  const [onPassage, setOnPassage] = useState(false)
  /**
   * The place a passage from the canvas walked this page to, kept for as long
   * as that is what is on screen (`onPassage`).
   *
   * `theirs` is the same place while the canvas holds their passage, and is
   * the MARK: it goes when the canvas lets go. This outlives it, because the
   * page does not move when the mark comes down. A person who scrolls here
   * after a note was pressed has not gone anywhere else, and what this page
   * then says to the canvas — and what the toolbar reads out — is this place,
   * not wherever the caret was left before the walk.
   */
  const [walked, setWalked] = useState<{ file: string; from: number; to: number } | null>(null)
  /* The sentence this page said about being pointed somewhere, while it is
     the one on screen. Kept so that it can be taken down again without
     taking down whatever else has been said since — a save's answer, a
     commit's — which share the one line. */
  const noticed = useRef<string | null>(null)
  const notice = useCallback(
    (words: string | null) => {
      const was = noticed.current
      noticed.current = words
      if (words !== null) setSaid(words)
      else if (was !== null) setSaid((now) => (now === was ? '' : now))
    },
    [setSaid],
  )
  /** The person went somewhere of their own accord: the passage is no longer what this page is showing. */
  const wandered = useCallback(() => {
    setOnPassage(false)
    setNoted(null)
    notice(null)
  }, [notice])

  useLayoutEffect(() => {
    if (selectedIn.current === file) {
      selectedIn.current = null
      return
    }
    setSelection({ from: 0, to: 0 })
  }, [file, paper.epic])

  /**
   * Go to a place the person asked for (a row of the list, Next or Previous, a jump link, a section): the file is
   * opened — made the active region of the column, so it is drawn, without scrolling anything — and once its text
   * is here the editor is told where (below), and brings it into view with ONE scroll of its own, by as little as
   * it takes. Nothing else moves the source.
   */
  const go = useCallback(
    (target: Going) => {
      userAt.current = Date.now()
      source.open(target.file)
      setGoing(target)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [source.open],
  )

  /* Resolve a pending `go` once the file it names is the one open and its text
     has arrived: bytes and lines only mean something against that text. */
  useEffect(() => {
    if (!going || going.file !== file || !doc) return
    let from = 0
    let to = 0
    if (going.bytes) {
      from = indexAt(doc.text, going.bytes.from, doc.eol)
      to = indexAt(doc.text, going.bytes.to, doc.eol)
    } else if (going.line) {
      const lines = [going.line - 2, going.line - 1, going.line, going.line + 1, going.line + 2].filter((n) => n >= 1)
      const named = lines.indexOf(going.line)
      const placed = going.word ? placeWord(lines.map((n) => textOfLine(doc.text, n)), named, going.word) : null
      if (placed && going.word) {
        from = startOfLine(doc.text, lines[placed.line]!) + placed.column
        to = from + going.word.length
      } else {
        /* The line, at its first ink: SyncTeX's answer with nothing finer. */
        const start = startOfLine(doc.text, going.line)
        const text = textOfLine(doc.text, going.line)
        from = to = start + (text.length - text.trimStart().length)
      }
      if (going.until) {
        const end = endOfPick(doc.text, going.until)
        if (end > from) to = end
      }
    }
    const top =
      typeof going.topLine === 'number'
        ? { top: Math.min(doc.text.length, startOfLine(doc.text, going.topLine) + (going.topCol ?? 0)), past: going.past ?? 0 }
        : typeof going.top === 'number'
          ? { top: indexAt(doc.text, going.top, doc.eol), past: going.past ?? 0 }
          : {}
    if (typeof going.topLine === 'number') {
      /* Held while the place settles: scrolling by itself in that time is not the person moving. */
      if (restoringTimer.current) clearTimeout(restoringTimer.current)
      restoringTimer.current = setTimeout(() => {
        restoring.current = false
      }, 13_000)
    }
    setJump((was) => ({ file: going.file, from, to, nonce: (was?.nonce ?? 0) + 1, select: going.select && to > from, focus: going.focus, keep: going.foreign, ...(going.stay ? { stay: true } : {}), ...top }))
    if (!going.stay && tabRef.current !== 'source' && !sourceInSight()) unseen.current = true
    setGoing(null)
  }, [going, file, doc])

  /* The editor was taken somewhere while the PDF tab was in front of it, and
     an editor with no layout scrolls nowhere. It is owed that scroll when its
     tab is next shown — only the scroll: the selection is already made. */
  useEffect(() => {
    if (tab !== 'source' || !unseen.current) return
    unseen.current = false
    setJump((was) => (was ? { ...was, nonce: was.nonce + 1, keep: true, focus: false } : was))
  }, [tab])

  /* ---- Where the caret is, in the three currencies ---------------------- */

  const sections = useMemo(() => sectionsOf(paper), [paper])
  /* Which chapter is which part's: this module's to keep, set in the line that names the file. */
  const chapters = useChapters({
    paper,
    parts,
    projectPath: wire.projectPath,
    hosted: wire.where === 'hosted',
    answers: wire.answers,
    request,
    say: setSaid,
    sections,
  })
  const text = doc?.text ?? ''
  const eol = doc?.eol ?? '\n'
  const from = Math.min(selection.from, text.length)
  const to = Math.min(selection.to, text.length)
  const fromByte = useMemo(() => byteAt(text, from, eol), [text, from, eol])
  const toByte = useMemo(() => byteAt(text, to, eol), [text, to, eol])
  const fromLine = useMemo(() => lineAt(text, from), [text, from])
  const toLine = useMemo(() => lineAt(text, to > from && text[to - 1] === '\n' ? to - 1 : to), [text, from, to])
  const here = useMemo(() => (doc ? sectionAt(sections, file, fromByte) : null), [doc, sections, file, fromByte])

  const map = build?.pdf?.map ?? null
  /* The page of the PAPER a line is on. Read off the part's own build when
     there is one and the file is in it — it is the newer of the two while
     somebody types in a part — and turned from a sheet of that PDF into a page
     of the paper, which is the only number that leaves this module. */
  const partMap = own?.pdf?.map ?? null
  const pageAt = useCallback(
    (name: string, line: number): number | null => {
      if (!map) return null
      if (partMap && covered.includes(name)) {
        const sheet = pageOfLine(partMap, name, line)
        const known = sheet === null ? null : pageOfSheet(sheet, partMap, map, covered)
        if (known !== null) return known
      }
      return pageOfLine(map, name, line)
    },
    [map, partMap, covered],
  )
  const page = useMemo(() => pageAt(file, fromLine), [pageAt, file, fromLine])

  /* ---- Remembering where this is, for the next time the page loads ------- */

  /* The file and the tab, once that file's text is on screen — not before, or
     the `main.tex` every paper starts on would be written over the place this
     is about to go back to. To this tab's session and, being one short line
     that changes when a person changes file, to the host. */
  const { keep } = wire
  useEffect(() => {
    if (!doc) return
    const place = { file, tab }
    rememberPlace(standingIn(), paper.epic, place)
    const line = keptPlace(standingIn(), paper.epic, place, standingAs())
    if (line !== null) keep(line)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper.epic, file, tab, doc === null, keep])

  /* The selection and the editor's scroll, in bytes of the file as it is on
     disk and with the hash that says which bytes those are. Not while there is
     unsaved text: the offsets would be into text the disk does not hold yet,
     and the save that follows changes the hash and comes through here. */
  const spot = useRef({ file, from: fromByte, to: toByte, text, eol, hash: doc && doc.text === doc.saved ? doc.hash : null })
  spot.current = { file, from: fromByte, to: toByte, text, eol, hash: doc && doc.text === doc.saved ? doc.hash : null }
  const rememberHere = useCallback(() => {
    const now = spot.current
    if (now.hash === null) return
    const at = scrolled.current?.file === now.file ? scrolled.current : null
    rememberSpot(standingIn(), paper.epic, now.file, { from: now.from, to: now.to, top: at?.top ?? null, past: at?.past ?? 0, hash: now.hash })
  }, [paper.epic])
  useEffect(rememberHere, [rememberHere, file, fromByte, toByte, spot.current.hash])
  const onEditorScrolled = useCallback(
    (top: number, past = 0, name?: string) => {
      const now = spot.current
      const held = name !== undefined && name !== now.file ? source.docs.get(name) : undefined
      if (name !== undefined && name !== now.file && !held) return
      scrolled.current = { file: name ?? now.file, top: byteAt(held ? held.text : now.text, top, held ? held.eol : now.eol), past }
      if (!restoring.current && Date.now() - userAt.current < 8000) rememberAnchor(standingIn(), paper.epic, { file: name ?? now.file, line: lineAt(held ? held.text : now.text, top), col: top - startOfLine(held ? held.text : now.text, lineAt(held ? held.text : now.text, top)), past })
      rememberHere()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rememberHere],
  )

  /* A caret that MOVED is the person going somewhere. Compared with what is
     held, because the editor also reports a selection when the disk's text
     replaces its own, and that is nobody navigating. */
  const held = useRef(selection)
  held.current = selection
  /* Until when the caret landing on a change this page walked to is not the person wandering off it. */
  const walkedUntil = useRef(0)
  const onSelect = useCallback(
    (next: { from: number; to: number }) => {
      if ((held.current.from !== next.from || held.current.to !== next.to) && Date.now() > walkedUntil.current) wandered()
      setSelection(next)
    },
    [wandered],
  )

  /* A region of the column says where ITS caret is. The active one is the
     page's selection as it always was. Another one that has the focus is the
     person going there: the file follows. One that does not is the editor
     reporting a selection because its text was replaced, which is nobody
     navigating, and is not heard. */
  /* When the person last scrolled, or went somewhere, by hand. A column that
     scrolls by itself — a region measured and the ones above it moved, a place
     being put back — is not the person leaving it somewhere, and what is
     remembered as "where I was" is only ever what they did. */
  const userAt = useRef(0)
  useEffect(() => {
    const el = editorBox.current
    if (!el) return
    const mark = () => {
      userAt.current = Date.now()
    }
    const names = ['wheel', 'touchstart', 'touchmove', 'keydown', 'pointerdown'] as const
    for (const name of names) el.addEventListener(name, mark, { capture: true, passive: true })
    return () => {
      for (const name of names) el.removeEventListener(name, mark, { capture: true })
    }
  }, [tab])
  /* The page is going (a reload, a tab closed): once more, from what is on screen now, so that what is remembered is where it ended and not where it was a moment ago. */
  useEffect(() => {
    const leaving = () => {
      if (Date.now() - userAt.current > 10 * 60_000) return
      userAt.current = Date.now()
      editorBox.current?.querySelector('[data-source-column]')?.dispatchEvent(new Event('scroll'))
    }
    window.addEventListener('pagehide', leaving)
    window.addEventListener('beforeunload', leaving)
    return () => {
      window.removeEventListener('pagehide', leaving)
      window.removeEventListener('beforeunload', leaving)
    }
  }, [])
  const fileNow = useRef(file)
  fileNow.current = file
  const selectIn = useCallback(
    (name: string, next: { from: number; to: number }) => {
      if (name === fileNow.current) {
        onSelect(next)
        return
      }
      const own = editorBox.current?.querySelector(`[data-region="${CSS.escape(name)}"]`)
      if (!own || !own.contains(document.activeElement)) return
      wandered()
      selectedIn.current = name
      source.open(name)
      setSelection(next)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onSelect, wandered],
  )

  const selecting = to > from
  /* ---- Which PDF is on screen --------------------------------------------- */

  /* With parts compiled on their own there are two PDFs: the part's, and the
     whole paper's. The part's is the one drawn — except while something is
     marked that it has no page for. A passage a neighbour pointed at in a file
     outside the picked ones, a change that landed in one, and the person's
     own selection or "Show in PDF" in a file kept open outside them: the
     whole paper is then shown, at that place, for as long as that mark is up,
     and the part's PDF comes back when it is taken down. Decided by WHICH FILE
     the mark is in and by nothing that arrives later — not by rectangles, not
     by a build finishing — so it cannot go back and forth by itself. A bare
     caret in a file outside is not a mark anybody asked for and calls nothing.

     The same holds for a pick that cannot be compiled on its own (`cannot`):
     nothing is in a part's PDF then, the pane says why, and a mark still
     brings the whole paper. */
  const [shownOutside, setShownOutside] = useState(false)
  useEffect(() => setShownOutside(false), [file, from, to, ticks])
  const called =
    plan !== null && ((foreign !== null && !covered.includes(foreign.file)) || ((selecting || shownOutside) && !covered.includes(file)))
  const onPart = partDrawn !== null && !called
  /* Everything asked about a place on screen is asked of the PDF on screen. */
  const buildId = onPart ? partDrawn.pdf.id : (build?.pdf?.id ?? null)
  const screen = useRef<DrawnPart | null>(null)
  screen.current = onPart ? partDrawn : null
  /* What the files hash to now. `paper.hashes` is what they were when this
     page last read the paper or saved: a file somebody else wrote since — an
     agent, another editor — moves the poll's hashes and not those, and a PDF
     compiled from the new text was said to be "of an earlier save" for good. */
  const onDisk = wire.disk ?? paper.hashes
  const wholeStale = build?.pdf ? !sameHashes(build.pdf.hashes, onDisk) : false

  recompile.current = () => {
    if (pickedKey === null) void compile()
    /* The whole paper is on screen for a mark outside the part: it is what has to follow the text. */
    else void compilePart(pickedKey.split('\n'), called ? { full: true } : {})
  }

  /* Where the table said the foreign passage is printed — WHICH passage that
     was asked about, and of WHICH PDF.

     The passage, because one pointed a moment ago must not lend its
     rectangles to the next one: for the tenth of a second before the new
     answer, the new words were looked for beside the old place, and marked
     there when they happened to be found.

     The PDF (`build`), because rectangles are in the sheets of the PDF they
     were asked of. They are drawn on that PDF and no other: when the pane
     turns from the whole paper to a part's own, what was asked of the one is
     not a place in the other, and is not shown for the moment it takes to ask
     again. */
  const [hint, setHint] = useState<Hint>(NO_HINT)
  /* The pieces asked about and marked: those of a change (`noted.parts`), else the one passage. */
  const pieces = useMemo(
    () => (foreign ? ('parts' in foreign && foreign.parts?.length ? foreign.parts : [{ from: foreign.from, to: foreign.to }]) : NO_PIECES),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [foreign?.file, foreign?.from, foreign?.to, foreign && 'parts' in foreign ? JSON.stringify(foreign.parts ?? null) : ''],
  )
  const foreignKey = foreign ? `${foreign.file}\0${pieces.map((one) => `${one.from}-${one.to}`).join(',')}` : ''
  const foreignEach = hint.of === foreignKey && hint.build === buildId ? hint.rects : NO_HINT.rects
  const foreignRects = useMemo(() => foreignEach.flat(), [foreignEach])
  const foreignDoc = foreign ? source.docs.get(foreign.file) : undefined
  const foreignText = foreignDoc?.text

  /* The whole paper was called onto the screen and is of older text than the
     disk's — as it is by design while a part is worked in, and as it is when
     the file the passage is in was changed by somebody else since the last
     full build. It is made current, with nothing pressed, and the mark that
     was waiting for it is put when it lands. Once per time it becomes so: a
     paper that does not compile is not retried in a loop. */
  const wholeBehind =
    called
    && pickedKey !== null
    && (wholeStale || (foreign !== null && build?.pdf != null && foreignDoc !== undefined && build.pdf.hashes[foreign.file] !== foreignDoc.hash))
  useEffect(() => {
    if (wholeBehind && pickedKey !== null) void compilePart(pickedKey.split('\n'), { full: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wholeBehind, pickedKey])

  /* ---- What the toolbar reads out ---------------------------------------- */

  /* The caret's page and section — unless this page is showing a passage it
     was pointed at, and then THAT passage's: see `onPassage`. The page is the
     one its mark is drawn on when SyncTeX has answered, and the one the page
     map gives its first line until then. */
  const showing = onPassage ? (theirs ?? walked ?? noted) : null
  const showingDoc = showing ? source.docs.get(showing.file) : undefined
  const showingText = showingDoc?.text
  /* The page the mark was drawn on, kept for the place after the mark has
     come down: the same page goes on being read out and said. */
  const markedOn = useRef<{ at: string; page: number } | null>(null)
  const showingAt = showing ? `${showing.file}\0${showing.from}` : ''
  if (showing && foreign === showing && foreignRects[0]) {
    /* A rectangle is in the sheets of the PDF it was asked of. On a part's own
       PDF that is not a page of the paper, and it is turned into one here. */
    const drawnOn = foreignRects[0].page
    const paged = !onPart ? drawnOn : map ? pageOfSheet(drawnOn, partDrawn.pdf.map, map, partDrawn.covered) : null
    markedOn.current = paged === null ? null : { at: showingAt, page: paged }
  }
  const marked = markedOn.current?.at === showingAt ? markedOn.current.page : null
  const shown = useMemo(
    () =>
      placeShown(
        { page, section: here?.title ?? null },
        showing && {
          section: sectionAt(sections, showing.file, showing.from)?.title ?? null,
          marked,
          mapped:
            map && showingText !== undefined && showingDoc
              ? pageAt(showing.file, lineAt(showingText, indexAt(showingText, showing.from, showingDoc.eol)))
              : null,
        },
      ),
    [page, here, showing, sections, marked, map, pageAt, showingText, showingDoc],
  )

  /* ---- What this page says to the canvas -------------------------------- */

  /* Where this page is, which is what it says. The caret's place — unless a
     passage from the canvas walked it somewhere and it is still there
     (`walked`): then THAT place, at the precision of a section and with no
     range, which is the very thing the toolbar is reading out. The caret was
     left where it was by the walk, on purpose, and saying its place would be
     saying the page is somewhere it is not showing — and would send a
     neighbour that follows the paper off to it. */
  const at = onPassage && walked && walked.file === file ? walked : null
  const there = useMemo(() => (at ? sectionAt(sections, at.file, at.from) : null), [at, sections])
  const sheet = useMemo<Sheet>(
    () =>
      at
        ? { page: shown.page, file: doc ? file : null, section: there ? { title: there.title, from: there.from, to: there.to } : null }
        : { page, file: doc ? file : null, section: here ? { title: here.title, from: here.from, to: here.to } : null },
    [page, doc, file, here, at, there, shown.page],
  )
  const highlighted = useMemo<Highlighted | null>(
    () => (!at && doc && to > from ? { file, srcStart: fromByte, srcEnd: toByte, text: toDisk(text.slice(from, to), eol) } : null),
    [at, doc, file, from, to, fromByte, toByte, text, eol],
  )

  /* What this page last said, which a reload would otherwise forget while the
     canvas goes on holding it: see `saidWas`. Read once, on mounting. */
  const [saidBefore] = useState(() => saidWas(standingIn(), paper.epic))
  const mine = useRef<string | null>(saidBefore)
  /* The last passage this page said, exactly — section span and all — and kept
     when somebody else's arrives, which `mine` is not. A host holds what each
     module said, and on a kehikko where the neighbour that walked this page is
     absent it hands back this page's own OLDER pointing. That is not somebody
     pointing: see where it is read. */
  const lastSaid = useRef<string | null>(null)
  const { point, pointed } = wire
  const publish = useCallback(
    (passage: WirePassage | null) => {
      mine.current = passage === null ? null : keyOf(passage)
      lastSaid.current = passage === null ? null : exactly(passage)
      rememberSaid(standingIn(), paper.epic, mine.current)
      point(passage)
    },
    [point, paper.epic],
  )
  usePublishedPassage(publish, paper, sheet, highlighted, pointed, adopted, again)

  /* Which FILES are on screen, beside the one place the passage names: the
     whole paper, or the picked parts' files — `filesShown` has the rule. Said
     when the answer changes and never otherwise: the list is held as a string,
     so the paper being re-read after every save, which rebuilds `paper.files`,
     says nothing. Each is a document with no page, range or quote, because a
     file being shown is not a place in it; the place is the passage's. And
     nothing at all once this paper is no longer on screen.

     Once it has held still for a moment, because a tick arrives one render
     ahead of the editor following it: for that render the open file is still
     the old one, which reads as a file kept open outside the new ticks, and
     said at once it would be a second broadcast to every container of a claim
     that was true for a frame. */
  const { show } = wire
  /* Every file a part of the epic has, ticked or not: what is said first when the paper has more files than fit. */
  const inParts = useMemo(
    () => heldBy(ticked.parts, paper, wire.projectPath),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ticked.parts, paper.epic, paper.files, wire.projectPath],
  )
  const shownFiles = filesShown(focus, paper.files, file, LIMITS.SHOWING_DOCUMENTS, inParts).join('\n')
  useEffect(() => {
    const timer = setTimeout(() => {
      show(
        (shownFiles ? shownFiles.split('\n') : [])
          .map((one) => ({ path: join(paper.dir, one), page: null, section: null, from: null, to: null, quoted: '' }))
          .filter((one) => one.path.length <= LIMITS.PATH),
      )
    }, SHOWN_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [show, shownFiles, paper.dir])
  useEffect(() => () => show([]), [show])

  /* ---- What the canvas says to this page -------------------------------- */

  const walkedFor = useRef<string | null>(null)
  useEffect(() => {
    const heard = received(paper, pointed, mine.current)
    /* This page's own pointing from BEFORE somebody walked it, handed back by a
       host that has nothing newer for this kehikko (the neighbour is not on
       it). Recognised by every field it was said with — a neighbour's section
       passage has no span, a note's has a range — and only without a range.
       It is not walked to: that would take the page back to where it was
       before the walk, mark its own old place as somebody else's and go quiet.
       It is answered instead: where this page is NOW is said, once. */
    const stale = !heard.own && pointed !== null && pointed.from === null && lastSaid.current !== null && exactly(pointed) === lastSaid.current
    const own = heard.own || stale
    const answer: typeof heard.answer = stale && heard.answer.at === 'here' ? { at: 'holding', file: heard.answer.file } : heard.answer
    if (stale) {
      mine.current = keyOf(pointed)
      sayAgain((n) => n + 1)
    }
    if (!own) mine.current = null
    if (answer.at !== 'here' || own) {
      /* Nothing to turn to — or it is this page's own selection coming back,
         which is already on screen as the selection. */
      walkedFor.current = null
      setForeign(null)
      setAdopted(false)
      /* A change being shown is not the canvas's passage, and the paper being
         re-read after it landed is no reason to stop showing it. */
      if (notedRef.current && answer.at !== 'elsewhere') return
      /* Its own passage coming back is this page having SAID the place it is
         showing — after a scroll, a key or a tick ended the quiet — and saying
         where it is does not move it: the mark comes down, the place stays
         (`walked`). Anything else is the canvas having let go or gone
         somewhere this page is not. A person who went somewhere of their own
         accord has already ended it, in `wandered`. */
      if (!own) setOnPassage(false)
      /* And the sentence about the last passage goes with it — the person
         selected something of their own, or the canvas let go — unless there
         is a new one to say. */
      notice(answer.at === 'elsewhere' ? answer.said : null)
      return
    }
    setForeign({ file: answer.file, from: answer.from, to: answer.to, quoted: pointed?.quoted ?? '' })
    /* Walk to it once per passage. The effect re-runs when the paper is
       re-read after a save, and the editor must not be dragged back then. */
    const stamp = `${paper.epic}\0${keyOf(pointed!)}`
    if (walkedFor.current !== stamp) {
      walkedFor.current = stamp
      go({ file: answer.file, bytes: { from: answer.from, to: answer.to }, foreign: true })
      /* In a file no picked part has, as often as not. It is opened all the
         same — somebody pressed a note and means that passage — and is then
         the file in hand; nothing is said about the pick. */
      notice(answer.said)
      setWalked({ file: answer.file, from: answer.from, to: answer.to })
      setOnPassage(true)
    }
    /* Everything this page does next is a consequence of that passage and is
       not news: quiet, until a person touches something. See `shouldPublish`. */
    setAdopted(true)
  }, [paper, pointed, go, notice])

  /* A gesture in this frame ends the quiet — and is a reason to SAY where this
     page is, once, when it has settled. It used to only lift the quiet, and a
     wheel or a key that moved no caret then changed nothing there was to say:
     the canvas went on holding the note's passage and this page went on
     drawing its mark, however far the person had scrolled from it. One
     message for the gesture that ends the quiet, not one per scroll: the
     listeners come off with `adopted`, and a gesture that also moves the
     caret restarts the same settle. */
  useEffect(() => {
    if (!adopted) return
    const woke = () => {
      setAdopted(false)
      sayAgain((n) => n + 1)
    }
    const kinds = ['pointerdown', 'wheel', 'keydown'] as const
    for (const kind of kinds) window.addEventListener(kind, woke, { passive: true, capture: true })
    return () => {
      for (const kind of kinds) window.removeEventListener(kind, woke, { capture: true })
    }
  }, [adopted])

  /* `kehikot.goto` carries a ref — text — and no place. It is looked for in
     what the paper SAYS, block by block, and the editor goes to the first
     block that names it. */
  const { goto } = wire
  useEffect(() => {
    goto.current = (message, answer) => {
      if (message.epic && message.epic !== paper.epic) {
        answer(false, `This container is showing the paper for ${paper.epic}, not ${message.epic}.`)
        return
      }
      if (message.step !== undefined && !message.ref) {
        answer(false, 'A paper has sections rather than steps, so there is no step to walk to here.')
        return
      }
      const needle = (message.ref ?? '').trim().toLowerCase()
      if (!needle) {
        answer(false, 'That reference has no text to look for.')
        return
      }
      for (const block of paper.blocks) {
        if (!saysOf(block).toLowerCase().includes(needle)) continue
        go({ file: block.file, bytes: { from: block.srcStart, to: block.srcEnd }, focus: false })
        answer(true)
        setSaid(`${message.ref ?? 'That reference'} is named in this paper, in ${block.file}.`)
        return
      }
      answer(false, `This paper does not name ${message.ref ?? 'that'}.`)
    }
  }, [paper, goto, go, setSaid])

  /* ---- Source to PDF ---------------------------------------------------- */

  const [ownHeld, setOwnRects] = useState<AskedRects>(NO_RECTS)
  const ownRects = ownHeld.of === buildId ? ownHeld.rects : NO_RECTS.rects
  /* `part` says which PDF the mark to go to is on: the other one is not scrolled. */
  const [reveal, setReveal] = useState<{ nonce: number; part: boolean } | null>(null)
  const turnTo = useCallback(() => setReveal((was) => ({ nonce: (was?.nonce ?? 0) + 1, part: screen.current !== null })), [])
  /* Set by "Show in PDF": the one thing in the source that turns the PDF. */
  const wanted = useRef(false)
  const [asked, setAsked] = useState(0)

  const ask = useCallback(
    async (name: string, first: number, last: number, nearest = false): Promise<PageRect[]> => {
      const on = screen.current
      const body = await json('/api/sync', { epic: paper.epic, file: name, line: String(first), to: String(last), ...(on ? { part: on.key } : {}) })
      const found = body.found as { rects?: PageRect[]; exact?: boolean } | null | undefined
      /* An inexact answer is SyncTeX's nearest recorded line — a caret on a
         comment or in the preamble has none of its own. Drawing a box round a
         neighbour would be a confident highlight of the wrong thing, so it is
         only shown when a person asked to be taken there anyway. */
      if (!found?.rects || (found.exact === false && !nearest)) return []
      return found.rects
    },
    [paper.epic],
  )

  useEffect(() => {
    if (!buildId || !doc) {
      setOwnRects(NO_RECTS)
      return
    }
    let stopped = false
    const timer = setTimeout(() => {
      void ask(file, fromLine, toLine, wanted.current)
        .then((rects) => {
          if (stopped) return
          setOwnRects({ of: buildId, rects })
          /* The caret or selection is MARKED on the PDF and the page is not turned to it: a click or a drag in
             the source moves nothing in either pane. Show in PDF is how it is gone to. */
          if (rects.length && wanted.current) turnTo()
          wanted.current = false
        })
        .catch(() => {})
    }, settle)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [buildId, doc === null, file, fromLine, toLine, selecting, ask, settle, asked, turnTo])

  /* A place somebody else chose — a passage from the canvas, a change that
     landed — is put on the PDF by this PDF's table only once the PDF is OF
     the text it is in (`pdfIsOf`, which says what that takes). Until then the
     page on screen is an older build: the lines are counted in text it was
     not made from, its table answers for other words, and what it named was
     drawn — the wrong printed lines, for a dozen seconds, and then the right
     ones. So the table is not asked. The source's mark does not wait, and
     nothing says the PDF's is waiting.

     A passage from the canvas is still LOOKED FOR meanwhile, by its own words
     and nothing else (`marks`, below): where they are printed once in the PDF
     on screen, that is where they are, whatever the table would have said —
     and where they are not, nothing is drawn until the build that has them.

     Asked of the PDF ON SCREEN, which is one of two. A part's own PDF is of
     the text the part was last compiled from; the whole paper's is of the
     text of its last full build, and while somebody works in a part that is
     older on purpose. A passage outside the part calls the whole paper up
     (`called`): if that file changed since the full build, its table is not
     asked, the full build that `called` starts is waited for, and the mark is
     put by the table when it lands — this effect runs again on the new build
     with nothing pressed. */
  const behind = foreign !== null && !pdfIsOf(onPart ? partDrawn.pdf : build?.pdf, foreign.file, foreignDoc)
  const turns = theirs !== null
  /* The passage the PDF was last turned to without its table, so that going
     behind again under the same passage — a key typed — does not turn it again. */
  const turnedFor = useRef('')
  useEffect(() => {
    if (!buildId || !foreign || foreignText === undefined || !foreignDoc || behind) {
      setHint(NO_HINT)
      if (behind && buildId && theirs !== null && turnedFor.current !== foreignKey) {
        turnedFor.current = foreignKey
        turnTo()
      }
      if (!foreign) turnedFor.current = ''
      return
    }
    let stopped = false
    const lines = pieces.slice(0, MAX_PIECES).map((one) => {
      const first = lineAt(foreignText, indexAt(foreignText, one.from, foreignDoc.eol))
      const last = lineAt(foreignText, Math.max(indexAt(foreignText, one.to, foreignDoc.eol) - 1, 0))
      return [first, Math.max(first, last)] as const
    })
    /* A passage somebody pointed at is shown near where SyncTeX has a record
       when its own lines have none. A change is not: one that prints nothing
       (a comment) is not on the page, and a box round the heading below it is
       a confident highlight of text nobody touched. */
    const nearest = theirs !== null
    /* The disk first (`fresh`): a byte range somebody else chose is of the
       file as it is NOW, and the poll may not have told this page yet that it
       moved. If it did, the text has just been taken, this effect runs again
       behind, and nothing was asked of a table that is not this text's. */
    void fresh(foreign.file)
      .then((same) => (same && !stopped ? Promise.all(lines.map(([first, last]) => ask(foreign.file, first, last, nearest))) : null))
      .then((each) => {
        if (stopped || !each) return
        setHint({ of: foreignKey, build: buildId, rects: each })
        if (each.some((rects) => rects.length) && turns) {
          turnedFor.current = foreignKey
          turnTo()
        }
      })
      .catch(() => {})
    return () => {
      stopped = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [buildId, foreign?.file, foreignKey, foreignText === undefined, ask, fresh, behind, turns, turnTo])

  const marks = useMemo<PdfMark[]>(() => {
    const out: PdfMark[] = []
    /* The foreign mark first: `reveal` scrolls to the first mark, and what
       somebody pointed at outranks where the caret happens to be. */
    if (foreign && (foreignRects.length || (behind && theirs !== null))) {
      /* One mark per piece, each looked for where SyncTeX put ITS lines. */
      pieces.slice(0, MAX_PIECES).forEach((one, i) => {
        const rects = foreignEach[i] ?? NO_RECTS.rects
        /* A piece of a change the table has nothing for prints nothing: no mark. */
        if (!rects.length && !(behind && theirs !== null)) return
        const whole = foreignText !== undefined && foreignDoc
          ? wholeWords(foreignText, indexAt(foreignText, one.from, foreignDoc.eol), indexAt(foreignText, one.to, foreignDoc.eol))
          : null
        const source = whole && foreignText !== undefined ? { text: foreignText, ...whole } : null
        /* With no rectangles — the PDF is not of this text, so its table was
           not asked — a mark is its words alone: `find.ts` draws them where
           they are printed once, and draws nothing otherwise. Without words to
           look for there is then no mark to make. */
        if (rects.length || source) out.push({ rects, source, foreign: true })
      })
    }
    /* With only a caret, the passage is the line it is on: what that line prints is what is marked.
       Not while a change is shown: the caret was put there by going to it,
       and the whole line round the changed words is a second, wider mark of
       the same place. */
    if (ownRects.length && !(noted && !theirs && !selecting)) {
      const start = startOfLine(text, fromLine)
      out.push({ rects: ownRects, source: selecting ? { text, from, to } : { text, from: start, to: start + textOfLine(text, fromLine).length } })
    }
    return out
  }, [foreign, pieces, foreignEach, foreignRects, foreignText, foreignDoc, behind, theirs, noted, ownRects, selecting, text, from, to, fromLine])

  /* The pages drawn under a focus: the rule again, over the sheets of the PDF
     on screen — each about the files that printed on it — keeping any a mark
     is on, so that nothing this page points at is ever on a sheet that is not
     there. Null when nothing is picked: every page, as always. */
  const wholeMap = pdf?.map
  const sheets = useMemo(() => {
    /* Called onto the screen for a mark outside the part: the whole paper, whole. */
    if (!focus || !wholeMap || called) return null
    return pagesDrawn(ticked, paper, wholeMap, marks.flatMap((mark) => mark.rects.map((rect) => rect.page)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, ticked, wholeMap, marks, called])
  /* The same for the part's own PDF, in ITS sheets: the ones its files
     printed — its title page and bibliography are `main.tex`'s, which is in
     no part — and what page of the paper each sheet is, for everything said
     about one. */
  const partSheets = useMemo(() => {
    if (!onPart || !focus || partDrawn.pdf.pages === null) return null
    return pagesDrawn(ticked, paper, partDrawn.pdf.map, marks.flatMap((mark) => mark.rects.map((rect) => rect.page)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onPart, partDrawn, focus, ticked, marks])
  const partNumbers = useMemo(
    () => (partDrawn && partDrawn.pdf.pages !== null && map ? pagesOfSheets(partDrawn.pdf.pages, partDrawn.pdf.map, map, partDrawn.covered) : null),
    [partDrawn, map],
  )

  const showInPdf = () => {
    setTab('pdf')
    if (!build?.pdf) {
      setSaid('There is no compiled PDF yet to show this in.')
      return
    }
    /* In a file the part's own PDF has no page for: the whole paper is called for. */
    if (plan !== null && !covered.includes(file)) setShownOutside(true)
    /* Asked again rather than reusing what is drawn: a caret on a line with
       no record of its own draws nothing until somebody asks for the nearest. */
    wanted.current = true
    setAsked((n) => n + 1)
  }

  /* ---- PDF to source ---------------------------------------------------- */

  /* A double press on the PDF is asking for the source (`onOpen`): the tab, and the place the press selected
     brought into view — the one go-to a press on the PDF makes. Its presses' answers may come before or after it. */
  const openedAt = useRef(0)
  const stayedAt = useRef(0)
  const openSource = useCallback(() => {
    openedAt.current = Date.now()
    setTab('source')
    if (Date.now() - stayedAt.current < OPEN_MS) setJump((was) => (was?.stay ? { ...was, nonce: was.nonce + 1, stay: false, keep: true } : was))
  }, [])

  const onPoint = useCallback(
    (at: { page: number; x: number; y: number; word: string | null }) => {
      /* `at.page` is a sheet of the PDF that was pressed, and that PDF is the one asked. */
      const on = screen.current
      void json('/api/sync', { epic: paper.epic, page: String(at.page), x: at.x.toFixed(2), y: at.y.toFixed(2), ...(on ? { part: on.key } : {}) })
        .then((body) => {
          const found = body.found as { file?: string; line?: number } | null | undefined
          if (!found?.file || !found.line) {
            setSaid('Nothing in this paper’s own files is recorded at that spot — it was set by the class or a package.')
            return
          }
          wandered()
          /* The tab is left where it is, and nothing scrolls or takes the focus, in either pane: the press
             selects the word in the source, and that selection is what is marked on the page that was
             pressed. A double press is how the source is asked for — see `onOpen`. */
          const opened = Date.now() - openedAt.current < OPEN_MS
          if (!opened) stayedAt.current = Date.now()
          go({ file: found.file, line: found.line, word: at.word, select: true, focus: false, ...(opened ? {} : { stay: true }) })
        })
        .catch(() => {})
    },
    [paper.epic, go, setSaid, wandered],
  )

  /* A drag over the PDF selected words: both ends asked of the source like a
     press, and the stretch between them selected there — which is what is
     pointed at for the canvas, as a press's word is. Ends in two files (a
     selection running over a chapter break) select from the first end to
     the end of its line: the source is shown one file at a time. */
  const onPick = useCallback(
    (pick: { from: { page: number; x: number; y: number; word: string | null }; to: { page: number; x: number; y: number; word: string | null } }) => {
      const on = screen.current
      const ask = (at: { page: number; x: number; y: number }) =>
        json('/api/sync', { epic: paper.epic, page: String(at.page), x: at.x.toFixed(2), y: at.y.toFixed(2), ...(on ? { part: on.key } : {}) })
          .then((body) => body.found as { file?: string; line?: number } | null | undefined)
          .catch(() => null)
      void Promise.all([ask(pick.from), ask(pick.to)]).then(([first, last]) => {
        const start = first?.file && first.line ? { file: first.file, line: first.line, word: pick.from.word } : null
        const end = last?.file && last.line ? { file: last.file, line: last.line, word: pick.to.word } : null
        const anchor = start ?? end
        if (!anchor) {
          setSaid('Nothing in this paper’s own files is recorded where that selection is — it was set by the class or a package.')
          return
        }
        wandered()
        const until = start && end && end.file === start.file && end.line >= start.line ? { line: end.line, word: end.word } : { line: anchor.line, word: null }
        /* Not focused and not scrolled: the person is reading the PDF, and the words they selected stay selected there to be copied. */
        go({ file: anchor.file, line: anchor.line, word: anchor.word, until, select: true, focus: false, stay: true })
      })
    },
    [paper.epic, go, setSaid, wandered],
  )
  /* A link to an address, handed to the canvas: the module there that shows pages opens it. Null outside a host. */
  const openAddress = wire.openAddress
  const onAddress = useMemo(() => (wire.where === 'hosted' && openAddress ? (url: string) => openAddress(url) : undefined), [wire.where, openAddress])

  /* ---- The engine's complaints ------------------------------------------ */

  /* The run whose words are on screen: the part's own while parts are compiled alone, the whole paper's otherwise. */
  const ran = (pickedKey !== null ? own?.last : null) ?? build?.last ?? null
  const problems = ran?.problems ?? NONE
  const problemsByFile = useMemo(() => {
    const out = new Map<string, { line: number; severity: 'error' | 'warning'; message: string }[]>()
    /* Only a complaint that NAMES a file. One with a line and no file — a
       classic `l.12`, a warning out of the log — is listed with its line and
       not drawn in a file, since which file's line 12 is exactly what it did
       not say. */
    for (const one of problems) {
      if (one.line === null || !one.file) continue
      const list = out.get(one.file) ?? []
      list.push({ line: one.line, severity: one.severity, message: one.message })
      out.set(one.file, list)
    }
    return out
  }, [problems])
  const failed = ran ? !ran.ok : false
  const errors = problems.filter((one) => one.severity === 'error')
  const warnings = problems.filter((one) => one.severity === 'warning')
  const [showLog, setShowLog] = useState(false)

  /* Of the PDF on screen. A part's own is of its own files and `main.tex`: another chapter edited since is not in it to be behind. */
  const stale = onPart ? [MAIN_FILE, ...partDrawn.covered].some((one) => partDrawn.pdf.hashes[one] !== onDisk[one]) : wholeStale
  const pdfUrl = build?.pdf ? apiUrl('/api/pdf', { epic: paper.epic, build: build.pdf.id }) : null
  const partUrl = partDrawn ? apiUrl('/api/pdf', { epic: paper.epic, part: partDrawn.key, build: partDrawn.pdf.id }) : null
  /* A pick that cannot be compiled on its own draws no page — `cannot` is said instead — until a mark calls the whole paper. */
  const silent = cannot !== null && !called
  /* On opening with a part picked, nothing is drawn until the server has said
     whether that part has a PDF of its own: the whole paper flashing up for a
     moment first is the reload this page is otherwise careful not to show. */
  const drew = useRef(false)
  const awaited = pickedKey !== null && heard === null && partDrawn === null && !drew.current
  const wholeShown = pdfUrl !== null && !onPart && !silent && !awaited
  useEffect(() => {
    if (wholeShown || onPart) drew.current = true
  }, [wholeShown, onPart])
  const partKind = partDrawn?.kind ?? null
  const partFrom = useMemo(
    () => (partKind === null ? 0 : (pdfWas(standingIn(), paper.epic, partKind)?.top ?? 0)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paper.epic, partKind],
  )
  const onPartScrolled = useCallback(
    (top: number, kind?: string) => {
      if (kind) rememberPdf(standingIn(), paper.epic, { top, ticks: ticksRef.current }, kind)
    },
    [paper.epic],
  )
  const calledNow = useRef(called)
  calledNow.current = called

  /* ---- Suggestions, and the Auto tick ----------------------------------- */

  const { proposals, answerOne, acceptAll, busy } = wire
  const proposalsNow = useRef(proposals)
  proposalsNow.current = proposals
  /* Auto accept is remembered on the machine, per project and epic (the server
     holds it; see `review.ts`). A change found in the files is taken in there;
     an agent's staged suggestion is accepted below, by this page, as a finger
     would. The checkbox is the person's: no tool reaches it. */
  const auto = wire.facts.auto
  const changeAuto = useCallback(
    (on: boolean) => {
      void wire.review({ action: 'auto', on })
    },
    [wire.review],
  )
  /* Auto accepts what ARRIVES while it is on. What was already waiting when it
     was ticked is left for a person: ticking a box is not reading a diff. */
  const seen = useRef<Set<string>>(new Set())
  const applying = useRef(false)
  const wasAuto = useRef(false)
  /** The words a suggestion came with, for those still waiting to be taken. */
  const arrivedAs = useRef(new Map<string, string>())
  useLayoutEffect(() => {
    if (auto && !wasAuto.current) seen.current = new Set(proposals.map((p) => p.id))
    wasAuto.current = auto
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto])
  useEffect(() => {
    if (!auto) {
      seen.current = new Set()
      arrivedAs.current.clear()
      return
    }
    if (applying.current) return
    /* Nor is one that would take with it what was left for a person: a newcomer to a group, or over the
       words of something, that was already waiting. It waits with them. */
    const leftFor = (p: Proposal) => relatedTo(proposals, p.id).some((one) => seen.current.has(one.id))
    for (const p of proposals) if (!seen.current.has(p.id) && leftFor(p)) seen.current.add(p.id)
    const arriving = proposals.filter((p) => (p.kind ?? 'staged') === 'staged' && !p.held && !seen.current.has(p.id))
    for (const p of arriving) {
      const words = wordsOf(p)
      const had = arrivedAs.current.get(p.id)
      if (had === undefined) arrivedAs.current.set(p.id, words)
      /* Revised while it was being found out whether it compiles: left for the person. */
      if (had !== undefined && had !== words) seen.current.add(p.id)
      /* The paper compiles now and would not with it: the person's to take (#90). With its group. */
      if (p.check?.state === 'breaks') for (const one of relatedTo(proposals, p.id)) seen.current.add(one.id)
    }
    /* Until it is known whether the paper compiles with it, it waits. */
    const fresh = arriving.filter((p) => !seen.current.has(p.id) && p.check?.state !== 'checking' && p.check?.state !== 'later')
    if (!fresh.length) return
    applying.current = true
    void (async () => {
      try {
        for (const one of fresh) {
          seen.current.add(one.id)
          /* The words as they arrived. One revised before it could be taken is left for the person. And one the
             paper does not compile with is refused there, and waits too. */
          await answerOne(one.id, 'accept', { seen: () => seenOf(proposals, one.id) })
          /* What was found out about the others was with the text before this one. */
          if (one.check && one.check.state !== 'none') break
        }
      } finally {
        applying.current = false
      }
    })()
  }, [auto, proposals, answerOne])

  /* An answer was given in the list of changes: until when what lands because of it moves nothing. */
  const quietUntil = useRef(0)
  /**
   * Draw attention to a change: mark it, and say so on the line at the foot. Nothing more.
   *
   * Nothing moves (2.26.2): not the tab, not the editor's scroll or caret, not
   * the PDF. A change that arrives or lands — a suggestion filed, one accepted
   * or undone, an agent's or another editor's save — is marked where it sits,
   * and the person goes to it when they choose: Next, a tag, the list's Show.
   * Taking the editor to every change that landed was the paper leaping to
   * the place just accepted and back to the next one, or away from what was
   * being read, with nobody having asked.
   */
  const attend = useCallback(
    (at: Noted, words: string | null) => {
      setNoted(at)
      notice(words)
    },
    [notice],
  )

  /* A suggestion that ARRIVES is shown. Those already waiting when the paper
     was opened are not: nobody asked to be taken anywhere by opening it. And
     under Auto nothing waits — it is accepted, and what lands is shown. */
  const known = useRef<Set<string> | null>(null)
  useEffect(() => {
    /* Until the list has been heard once, what is in it is not an arrival. */
    if (!wire.proposalsHeard) return
    const was = known.current
    known.current = new Set(proposals.map((one) => one.id))
    const waiting = notedRef.current?.proposal
    if (waiting && !known.current.has(waiting)) setNoted((now) => (now?.proposal === waiting ? null : now))
    if (was === null || auto) return
    /* A change found in the files is shown by the page taking the new text
       (`landedChange` below); only an agent's suggestion arrives here. */
    const fresh = proposals.filter((one) => (one.kind ?? 'staged') === 'staged' && !one.held && !was.has(one.id))
    const first = fresh[0]
    if (!first) return
    attend(
      { file: first.file, from: first.from, to: first.to, proposal: first.id },
      `${fresh.length === 1 ? 'A change was suggested' : `${fresh.length} changes were suggested`} in ${first.file}. `
        + 'It is marked where it sits; Accept or Reject it from the Run menu, under Suggestions.',
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposals, wire.proposalsHeard])
  /* Another paper: what was waiting in the last one is not news in this one. */
  useLayoutEffect(() => {
    known.current = null
    setNoted(null)
  }, [paper.epic])

  /* Text that landed from the disk — a suggestion accepted, another editor's
     save — is shown too: where it changed, marked, and on the PDF once the
     compile that follows has caught up. */
  const landedChange = source.changed
  /* A compile that failed may be the last accept's doing: the server knows, and is asked (`broke`). */
  const failedAt = build?.last && !build.last.ok ? build.last.at : null
  useEffect(() => {
    if (failedAt !== null) askAgain()
  }, [failedAt, askAgain])
  /* Set by a press on Accept: what lands next was asked for, and is not news on the line at the foot. */
  const accepted = useRef(false)
  useEffect(() => {
    if (!landedChange) return
    const held = source.docs.get(landedChange.file)
    if (!held) return
    const ours = accepted.current
    accepted.current = false
    /* What the accept left out of date is said on this line, and is news; that the text it wrote has landed is not. */
    const keeps = (ours || Date.now() < quietUntil.current) && leftBehind(wire.said)
    attend(
      {
        file: landedChange.file,
        from: byteAt(held.text, landedChange.from, held.eol),
        to: byteAt(held.text, landedChange.to, held.eol),
        parts: landedChange.parts?.map((one) => ({ from: byteAt(held.text, one.from, held.eol), to: byteAt(held.text, one.to, held.eol) })),
      },
      keeps ? null : `${landedChange.file} changed on disk. What changed is marked.`,
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landedChange?.n])

  /* The files offered: all of them, or under a focus what the rule left —
     the picked parts' own, and the one in hand. */
  /* `main.tex`'s files and then its other builds' (#71): a submission's `main_tuni.tex` and its abstracts. */
  const listed = useMemo(() => (focus ? focus.shown : filesOf(paper)), [focus, paper])
  /* The files a change that can be drawn is waiting on: a suggestion, or a change found in the file itself. */
  const waitedOn = useMemo(() => new Set(proposals.filter((p) => p.held !== 'gone' && p.kind !== 'deleted').map((p) => p.file)), [proposals])
  /* What suggestions are walked and listed about: the files listed, and under a pick also any file of another
     build (#71) that a suggestion waits on. No part can hold one — it is not `main.tex`'s document — so the
     narrowing rule would hide it for good, and a suggestion list_proposals and Accept all count as waiting would
     be nowhere on the page. It is listed after the files shown, its row saying which build it is of. */
  const reviewed = useMemo(() => {
    if (!focus) return listed
    const extra = (paper.others ?? []).filter((one) => !listed.includes(one) && proposals.some((p) => p.file === one))
    return extra.length ? [...listed, ...extra] : listed
  }, [focus, listed, paper.others, proposals])
  /* The files to switch among: the picked parts' chapters, and nothing when
     nothing is picked. One file is not a switch. See `tabsOf`. */
  const tabs = useMemo(
    () => tabsOf(focus, file, paper),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focus, file, paper.pulls],
  )
  /* The section list, file by file, limited to what is shown. */
  const jumps = useMemo(() => jumpsOf(listed, sections), [listed, sections])
  /* The way back, drawn only where it is the way back: nothing is picked, and
     a press on the PDF or a section has taken the editor into another file. */
  const awayFromMain = focus === null && file !== MAIN_FILE && paper.files.includes(MAIN_FILE)

  /* ---- The column: every file shown, one after another ------------------- */

  /* What is laid end to end: the files shown, in the paper's own order — the
     one the Go menu and the suggestion walk use — less those a chapter pulls
     in with `\input`, which stay inside that chapter's text. A file somebody
     is IN, or has unsaved words in, is never left out: it is a region of its
     own, in its place, for as long as that is so. */
  const dirtyFiles: string[] = []
  for (const [name, held] of source.docs) if (held.text !== held.saved || source.conflict?.file === name) dirtyFiles.push(name)
  const columnFiles = (() => {
    const pulls = paper.pulls ?? {}
    const base = new Set(reviewed)
    /* A file of another build is not `main.tex`'s document, so it is laid out only while it is in hand — or
       while a change waits on it (2.26.6). A change is shown and answered where it sits in the source, and a
       change found on disk in a standalone figure source or a submission's abstract is drawn nowhere else in
       this pane: left out, it was counted by the walk, the Inbox and Accept all, and not in sight. After
       `main.tex`'s files, whatever is picked. */
    const wanted = filesOf(paper).filter(
      (one) => (base.has(one) && (paper.files.includes(one) || one === file || waitedOn.has(one))) || dirtyFiles.includes(one),
    )
    const inList = new Set(wanted)
    /* A file a chapter pulls in with `\input` stays inside that chapter's text — but the chapter's text holds only
       the `\input` line, not the file's words. So one a change waits on is laid out as a region of its own, after
       the chapter (2.26.7): a generated table or a list of quotes regenerated on disk was otherwise counted by the
       walk, the Inbox and Accept all, and in sight only for the moment Next suggestion had it in hand. */
    return wanted.filter((one) => {
      const by = pulls[one]?.by
      return by === undefined || by === MAIN_FILE || !inList.has(by) || one === file || dirtyFiles.includes(one) || waitedOn.has(one)
    })
  })()
  /* A space on the tree whose own section is not there yet: offered to start, the same at every depth. Root's
     section is offered too; Root shows the whole paper, so it is offered only when Root has none. */
  const unstarted = paper.epic === PROJECT_PAPER && wire.space !== undefined && !paper.files.some((file) => {
    const at = spaceOfKehikotPath(file)
    return at !== null && at.rest === SECTION_FILE && at.ids.join('/') === (wire.space ?? []).join('/')
  })
  const columnKey = columnFiles.join('\n')
  const regions: ColumnRegion[] = columnFiles.map((name) => ({
    file: name,
    text: source.docs.get(name)?.text ?? null,
    heading: partsOfFile(parts, inProject(paper.epic, name), paper.epic, wire.projectPath)[0]?.heading || null,
    /* A section that loads a package: said where the file is, since only the preamble can. */
    warns: packageSaid(paper, name, '', source.docs.get(name)?.text ?? ''),
  }))
  /* The others are read once the file in hand has arrived, so the first paint
     is the one it was; each is a buffer like any other from then on. */
  const { load } = source
  useEffect(() => {
    if (!doc) return
    for (const name of columnKey.split('\n')) if (name) load(name)
  }, [doc === null, columnKey, load])
  const [mountedCount, setMountedCount] = useState(0)
  const columned = regions.length > 1
  /* Where a place is put, and a jump lands, only once every file's text is
     here: until then the blanks between are the size of no text at all and
     the place would be a few pixels from nothing. A file that never arrives
     does not hold the paper up. */
  const everyText = regions.every((one) => one.text !== null)
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    setWaited(false)
    const timer = setTimeout(() => setWaited(true), 2500)
    return () => clearTimeout(timer)
  }, [paper.epic])
  const steady = !columned || everyText || waited

  /* ---- Suggestions: drawn in the source, answered from the header -------- */

  /* What is walked is what is shown (the narrowing rule): a part pick leaves
     the suggestions about the files it shows. A group is one stop. */
  const walkable = useMemo(() => proposals.filter((p) => p.held !== 'gone' && p.kind !== 'deleted'), [proposals])
  const outOfDate = useMemo(() => proposals.filter((p) => p.held === 'gone'), [proposals])
  const deletedFiles = useMemo(() => proposals.filter((p) => p.kind === 'deleted'), [proposals])
  const rawStops = useMemo(() => stopsOf(walkable, reviewed), [walkable, reviewed])
  /* Which version of a passage is the one shown, for stops that are versions of one passage: the others are not drawn, and answering is of the one shown. */
  const [shownVersion, setShownVersion] = useState<ReadonlyMap<string, number>>(() => new Map())
  const stops = useMemo(
    () => rawStops.map((s) => (s.versions ? { ...s, lead: s.members[(shownVersion.get(s.key) ?? 0) % s.members.length]! } : s)),
    [rawStops, shownVersion],
  )
  const nextVersion = useCallback((key: string) => {
    setShownVersion((was) => new Map(was).set(key, (was.get(key) ?? 0) + 1))
  }, [])
  /* The place last walked to or pressed on: which stop, and which member of it. */
  const [navigated, setNavigated] = useState<{ key: string; id: string } | null>(null)
  /* The edit boxes that stand open although nobody is in them: what was typed there differs from what was suggested. */
  const [openBoxes, setOpenBoxes] = useState<ReadonlySet<string>>(() => new Set())
  /* Every change as it would read, with nothing of what leaves: for reading, from the View menu. Old and new together is how a change is judged, so this is never kept. */
  const [clean, setClean] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  /* Armed: the stop key of the suggestion the person PRESSED on (the marked
     passage, or the proposed text shown in place). Only a pointer press arms;
     walking, answering, landing, loading and typing never do. While armed,
     Enter accepts and Escape cancels it. See `disarm` below for what ends it. */
  const [armed, setArmed] = useState<string | null>(null)
  const drafts = useRef(new Map<string, string>())
  /* Which suggestions have words of the author's own, for what is drawn by the page and not by the editor; and a turn of it for each word typed. */
  const [ownWords, setOwnWords] = useState<ReadonlySet<string>>(() => new Set())
  const [drafted, setDrafted] = useState(0)
  const syncMine = useCallback(() => {
    const next = new Set(proposalsNow.current.filter((p) => drafts.current.has(p.id) && drafts.current.get(p.id) !== (p.asked?.replace ?? p.text)).map((p) => p.id))
    setOwnWords((was) => (was.size === next.size && [...next].every((id) => was.has(id)) ? was : next))
  }, [])
  useEffect(syncMine, [proposals, syncMine])
  const onDraft = useCallback(() => {
    syncMine()
    if (tabRef.current === 'changes') setDrafted((n) => n + 1)
  }, [syncMine])
  /* Where each suggestion sits in the text of ITS file, for every file in the column. */
  const placedBy = useMemo(() => {
    const out = new Map<string, { p: Proposal; at: ReturnType<typeof placement> }[]>()
    for (const p of proposals) {
      const held = source.docs.get(p.file)
      if (!held) continue
      const list = out.get(p.file) ?? []
      list.push({ p, at: placement(p, held.text, held.eol) })
      out.set(p.file, list)
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proposals, source.rev])
  const placed = placedBy.get(file) ?? NO_PLACED
  /* The one the caret is in, else the one last walked to. Compared by id, so a
     keystroke inside a passage changes nothing declared to the host. */
  const caretId = useMemo(() => {
    const hits = placed.filter(({ at }) => at !== null && selection.from >= at.from && selection.to <= at.to)
    /* Quotes may overlap: of those the caret is in, the one walked to, or the walk would never get past it. */
    return (hits.find(({ p }) => p.id === navigated?.id) ?? hits[0])?.p.id ?? null
  }, [placed, selection, navigated?.id])
  /* The one being edited is the one answered, wherever the source's own caret was left. */
  const editedOne = editing === null ? null : (proposals.find((p) => p.id === editing) ?? null)
  const caretStop = caretId ? stopKeyOf(proposals.find((p) => p.id === caretId)!) : null
  /* In the list of changes the row the person is on is the one meant, until they go into the source. */
  const [listAt, setListAt] = useState<string | null>(null)
  const listedAt = tab === 'changes' && listAt !== null && proposals.some((p) => p.id === listAt) ? listAt : null
  const listedStop = listedAt === null ? null : (stops.find((one) => one.ids.includes(listedAt)) ?? null)
  const currentKey = listedAt !== null ? (listedStop?.key ?? null) : (editedOne ? stopKeyOf(editedOne) : null) ?? caretStop ?? (navigated !== null && stops.some((one) => one.key === navigated.key) ? navigated.key : null)
  const currentStop = stops.find((one) => one.key === currentKey) ?? null
  const currentId = currentStop ? ([listedAt, editing, caretId, navigated?.id].find((id) => id && currentStop.ids.includes(id)) ?? currentStop.lead.id) : null

  /* Armed only while its stop still exists: answered, withdrawn or dropped ends it. */
  const armedKey = armed !== null && stops.some((one) => one.key === armed) ? armed : null
  useEffect(() => {
    if (armed !== null && armedKey === null) setArmed(null)
  }, [armed, armedKey])
  /* A file switch ends it too. */
  useEffect(() => {
    setArmed(null)
  }, [file])
  /* Accept was pressed once on a change the paper would not compile with: which (its words, and the author's where
     they are the ones taken), and when it was last pressed. The next press accepts it anyway (#90). */
  const [anyway, setAnyway] = useState<{ key: string; what: string; id: string } | null>(null)
  const anywayAt = useRef(0)
  useEffect(() => {
    if (anyway !== null && !stops.some((one) => one.key === anyway.key)) setAnyway(null)
  }, [anyway, stops])
  const inlineCache = useRef(new Map<string, { key: string; list: InlineSuggestion[] }>())
  const inlineBy = useMemo(() => {
    const result = new Map<string, InlineSuggestion[]>()
    for (const [name, here] of placedBy) {
      const list = inlineOf(here)
      /* The same list as it was while nothing in it changed, so an editor that is not being typed in is not redrawn. */
      const text = JSON.stringify(list)
      const had = inlineCache.current.get(name)
      if (had && had.key === text) result.set(name, had.list)
      else {
        inlineCache.current.set(name, { key: text, list })
        result.set(name, list)
      }
    }
    return result
    function inlineOf(items: { p: Proposal; at: ReturnType<typeof placement> }[]): InlineSuggestion[] {
      const out: InlineSuggestion[] = []
      for (const { p, at } of items) {
      if (!at) continue
      const key = stopKeyOf(p)
      const stop = stops.find((one) => one.key === key)
      if (!stop) continue
      /* Of several versions of one passage only the one shown is drawn. */
      if (stop.versions && stop.lead.id !== p.id) continue
      const group = groupMembers(stops, p)
      out.push({
        id: p.id,
        key,
        from: at.from,
        to: at.to,
        replacement: at.replacement,
        after: (p.kind ?? 'staged') === 'staged' && !p.held && (openBoxes.has(p.id) || editing === p.id),
        ...(clean ? { clean: true } : {}),
        ...((p.kind ?? 'staged') === 'staged' && !p.asked ? { noEdit: true } : {}),
        current: key === currentKey,
        armed: key === armedKey,
        why: p.why,
        revisions: p.revisions ?? 0,
        count: group.length,
        ...(group.length < 2 ? {} : { place: group.findIndex((m) => m.id === p.id) + 1 }),
        tag: true,
        mine: editing !== null && stop.ids.includes(editing),
        ...(stop.versions ? { versions: stop.members.length, version: stop.members.indexOf(stop.lead) + 1 } : {}),
        editing: editing === p.id,
        proposed: p.asked?.replace ?? p.text,
        kind: p.kind === 'disk' || p.kind === 'new' ? p.kind : 'staged',
        ...(p.held && p.held !== 'gone' ? { held: p.held } : {}),
        found: p.at,
        adjusted: p.adjusted === true,
        ...(p.check ? { check: p.check } : {}),
        ...(anyway?.key === key && (!stop.versions || anyway.id === p.id) ? { anyway: true } : {}),
      })
      }
      return out
    }
  }, [placedBy, stops, openBoxes, clean, editing, currentKey, armedKey, anyway?.key, anyway?.id])

  const stopsNow = useRef(stops)
  stopsNow.current = stops
  const editingNow = useRef(editing)
  editingNow.current = editing
  /* Out of the edit box, rejecting nothing. What was typed is kept and stays in
     sight: the passage goes on showing it, with Accept my version beside Accept. */
  const leaveEditing = useCallback(() => {
    const id = editingNow.current
    if (id === null) return
    const one = proposalsNow.current.find((p) => p.id === id)
    const typed = drafts.current.get(id)
    if (one && typed !== undefined && typed !== (one.asked?.replace ?? one.text)) setOpenBoxes((now) => new Set(now).add(id))
    setEditing(null)
  }, [])

  /* The tag the person is led to by "Jump to next change" is armed once the
     editor has taken the focus: the editor being left blurs, and a blur ends
     arming, so it is set after the jump has landed. */
  const armSoon = useRef<ReturnType<typeof setTimeout> | null>(null)
  const visit = useCallback(
    (stop: { key: string; file: string; lead: Proposal; members?: readonly Proposal[] }, options: { arm?: boolean; member?: Proposal; stay?: boolean } = {}) => {
      const member = options.member ?? stop.lead
      setNavigated({ key: stop.key, id: member.id })
      /* Gone elsewhere: what was pressed once there is not half accepted. */
      setAnyway((was) => (was?.key === stop.key ? was : null))
      leaveEditing()
      wandered()
      /* The same path as Go to a section: the file is opened (what was typed in
         the one left is held, not lost), the place brought into view by one
         scroll — none when it is in view already — and focused. */
      go({ file: member.file, bytes: { from: member.from, to: member.to }, focus: true })
      if (!options.stay) setTab('source')
      if (armSoon.current) clearTimeout(armSoon.current)
      /* The PDF is marked at the change itself — each member's own words, and
         not the text between them — and not turned to it: the go-to was the
         source's. The caret landing on it is the page going there, which would
         take that mark down: for a moment that is not the person wandering off. */
      walkedUntil.current = Date.now() + 5000
      setNoted(notedOf(stop, member))
      /* For a run begun with the pointer the tag is armed once the editor has taken the focus: the editor being left blurs, and a blur ends arming. */
      if (options.arm) {
        armSoon.current = setTimeout(() => {
          armSoon.current = null
          if (stopsNow.current.some((one) => one.key === stop.key)) setArmed(stop.key)
        }, 160)
      }
    },
    [go, wandered],
  )
  useEffect(() => () => {
    if (armSoon.current) clearTimeout(armSoon.current)
  }, [])
  /* "No more changes", said briefly in the header's result slot: no banner. */
  const [noMore, setNoMore] = useState(false)
  useEffect(() => {
    if (!noMore) return
    const timer = setTimeout(() => setNoMore(false), 3500)
    return () => clearTimeout(timer)
  }, [noMore])
  const jumpOn = wire.facts.jump && !auto
  const jumpNow = useRef(jumpOn)
  jumpNow.current = jumpOn
  const closeBox = useCallback((id: string) => {
    setOpenBoxes((now) => new Set([...now].filter((one) => one !== id)))
    setEditing((now) => (now === id ? null : now))
  }, [])
  /* When each change's words last became others than they were drawn with, other than by typing here.
     A press that follows at once was aimed at the words before: nobody reads and decides that fast. */
  const drawnWords = useRef(new Map<string, { words: string; changed: number }>())
  useLayoutEffect(() => {
    const next = new Map<string, { words: string; changed: number }>()
    for (const p of proposals) {
      const words = wordsOf(p)
      const had = drawnWords.current.get(p.id)
      next.set(p.id, { words, changed: had && had.words !== words && !(ownLanded.current && p.kind === 'disk') ? Date.now() : (had?.changed ?? 0) })
    }
    ownLanded.current = false
    drawnWords.current = next
  }, [proposals])
  const justChanged = (id: string) => Date.now() - (drawnWords.current.get(id)?.changed ?? 0) < JUST_CHANGED_MS
  /* Show a change where it stands, disarmed, for the person to look at: what differs is drawn, and their own words for it beside the new ones. */
  const lookAt = (stop: { key: string; members: readonly Proposal[] }, listed = false) => {
    if (!listed) {
      setArmed(null)
      setNavigated((was) => (was?.key === stop.key ? was : { key: stop.key, id: stop.members[0]!.id }))
    }
    const typed = stop.members.filter((m) => drafts.current.has(m.id) && drafts.current.get(m.id) !== (m.asked?.replace ?? m.text))
    if (typed.length) setOpenBoxes((now) => new Set([...now, ...typed.map((m) => m.id)]))
  }
  /* Answer a stop: the current one (header, keys), the one whose tag was
     pressed, or a row (`rowId`) of the list of changes. One path;
     `onKey` and `rowId` only say which it is, and what is done with the view
     afterwards: from the list nothing is gone to, and from a press in the
     source (`inPlace`: the tag's own Accept or Decline) nothing either — a
     click in the source moves nothing in either pane. */
  const answerCurrent = useCallback(
    async (decision: 'accept' | 'reject', onKey?: string, confirm?: boolean, reason?: string, asFiled?: boolean, rowId?: string, inPlace?: boolean) => {
      const row = rowId === undefined ? undefined : proposalsNow.current.find((p) => p.id === rowId)
      if (rowId !== undefined && !row) return
      const header = onKey === undefined && !row
      const wasArmed = armedNow.current !== null
      /* In the list are also those that are no stop of the walk: out of date with no place, a deleted file, a file not shown. */
      const stop = row
        ? (stopsNow.current.find((one) => one.ids.includes(row.id)) ?? aloneAs(row, proposalsNow.current))
        : header
          ? currentStop
          : stopsNow.current.find((one) => one.key === onKey)
      if (!stop || (header && !currentId)) return
      const asked = row ? row.id : header ? currentId! : stop.lead.id
      /* What Accept takes: this suggestion and the group it was filed in, wherever the rest of the group is read. */
      const me = proposalsNow.current.find((p) => p.id === asked) ?? stop.lead
      const taken = proposalsNow.current.filter((p) => p.id === me.id || (me.group !== undefined && p.group === me.group))
      /* The words changed under the finger: the press was on the ones before. */
      if ([...stop.members, ...taken].some((m) => justChanged(m.id))) {
        lookAt(stop, row !== undefined)
        setSaid(LOOK_AGAIN)
        return
      }
      const currentKey = stop.key
      /* What the author typed into the proposed text of any of them is what
         Accept applies: only where it differs from what was proposed. */
      const replaces: Record<string, string> = {}
      for (const m of taken) {
        const typed = drafts.current.get(m.id)
        if (!asFiled && typed !== undefined && typed !== (m.asked?.replace ?? m.text)) replaces[m.id] = typed
      }
      /* Compiled in a scratch copy, the paper would not compile with it: not on the first press. Which press is the
         second is said by what it would write, so a revision in between is a first press again; and one that
         follows at once is the same press (a double click, a key held down). */
      const what = JSON.stringify([stop.key, stop.versions ? asked : stop.lead.id, [...new Set([...stop.members, ...taken])].map(wordsOf), replaces])
      const own = Object.keys(replaces).length > 0
      const told = decision === 'accept' && anyway?.key === stop.key && anyway.what === what
      if (decision === 'accept' && (told || (!own && me.check?.state === 'breaks'))) {
        const soon = told && Date.now() - anywayAt.current < JUST_CHANGED_MS
        anywayAt.current = Date.now()
        if (!told || soon) {
          if (!told) {
            setAnyway({ key: stop.key, what, id: asked })
            if (!row) setNavigated((was) => (was?.key === stop.key ? was : { key: stop.key, id: asked }))
            setSaid(`Not accepted yet. ${me.check?.says ?? ''} Press Accept anyway to accept it.`)
          }
          return
        }
      }
      /* What is on the screen: the list as drawn; and, for a change that is in a file, the file's text
         in the editor. Accepting saves that text first, so a change the author has typed in reads
         otherwise after the save and is still what they had before them: as long as the file then
         holds exactly the text that was on the screen. */
      const list = proposalsNow.current
      const screens = new Map([...source.docs].map(([name, held]) => [name, { text: held.text, hash: held.hash }]))
      const seen = (now: readonly Proposal[]): Record<string, string> => {
        const out = seenOf(list, asked)
        for (const p of relatedTo(list, asked)) {
          /* The list is ahead of the editor: its words are not in the text on the screen yet. */
          const at = p.kind === 'disk' ? screens.get(p.file) : undefined
          if (at && at.hash !== p.was) delete out[p.id]
        }
        for (const p of relatedTo(now, asked)) {
          const held = source.docs.get(p.file)
          if (p.kind !== 'disk' || !held || held.text !== held.saved || held.text !== screens.get(p.file)?.text || held.hash !== p.was) continue
          const was = list.find((one) => one.id === p.id)
          /* What it replaces is not in the editor: that has to be as it was listed. */
          if (was && was.text === p.text) out[p.id] = wordsOf(p)
        }
        return out
      }
      const order = stopsNow.current.map((one) => one.key)
      quietUntil.current = row ? Date.now() + QUIET_MS : 0
      if (!row && decision === 'accept') accepted.current = true
      /* Cancelling a change that is already in the file, in an editor that is
         open: the old text goes back as ONE step of the person's own undo, and
         the save that follows is theirs like any other. The baseline is not
         touched, so the change is simply gone. */
      let left: Proposal[] | null = null
      if (decision === 'reject' && stop.members.every((m) => m.kind === 'disk') && taken.every((m) => stop.ids.includes(m.id))) {
        const control = controls.current.get(`${paper.epic}\0${stop.file}`)
        const spots = (placedBy.get(stop.file) ?? NO_PLACED).filter(({ p }) => stop.ids.includes(p.id))
        if (control && spots.length === stop.members.length && spots.every(({ at }) => at !== null)) {
          control.replace(spots.map(({ at }) => ({ from: at!.from, to: at!.to, insert: at!.replacement })))
          if (await source.flush()) {
            /* The offsets of what is still waiting are of the text before this: ask again. */
            left = (await wire.refreshProposals()) ?? proposalsNow.current.filter((p) => !stop.ids.includes(p.id))
          }
        }
      }
      if (left === null) {
        const done = await answerOne(asked, decision, {
          seen,
          ...(decision === 'accept' && own ? { replaces } : {}),
          ...(told ? { anyway: true } : {}),
          ...(confirm ? { confirm } : {}),
          ...(decision === 'reject' && reason ? { reason } : {}),
        })
        if (!done) return
        /* Not taken: what is still waiting stays where it is, with what was typed in it. Where its words
           are others now, they are shown. */
        if (!done.ok && (done.changed || done.left.some((p) => stop.ids.includes(p.id)))) {
          if (done.changed) lookAt(stop, row !== undefined)
          /* Found out since it was drawn. */
          if (done.breaks !== null) {
            anywayAt.current = Date.now()
            setAnyway({ key: stop.key, what, id: asked })
            setSaid(`Not accepted yet. ${done.breaks} Press Accept anyway to accept it.`)
          }
          return
        }
        left = done.left
        /* Declined, and gone from the view at once: Undo for a few seconds, then the agent is told. */
        if (decision === 'reject' && done.ok && done.undoes?.length) {
          setUndo({ ids: done.undoes, what: declinedWhat(me.file, me.asked?.find ?? me.was_text, me.asked?.replace ?? me.text, done.undoes.length), tells: done.tells === true, n: Date.now() })
        }
      }
      setAnyway((was) => (was?.key === stop.key ? null : was))
      /* A version that was not set aside is still waiting, with what was typed for it. */
      for (const m of [...stop.members, ...taken]) if (!left.some((p) => p.id === m.id)) drafts.current.delete(m.id)
      syncMine()
      if (editingNow.current && stop.ids.includes(editingNow.current)) {
        if (left.some((p) => p.id === editingNow.current)) leaveEditing()
        else setEditing(null)
      }
      if (row) return
      const remain = stopsOf(left.filter((p) => p.held !== 'gone' && p.kind !== 'deleted'), reviewed)
      if (!remain.length) {
        setNavigated(null)
        setArmed(null)
        if (jumpNow.current) {
          setNoMore(true)
          /* The header's result slot is shown on a pinned item only while it is
             hovered, and Enter was pressed in the editor: the line at the foot
             of the container is where it is read. */
          /* Not over what the accept has just said it left out of date. */
          setSaid((now) => (leftBehind(now) ? `${now} No more changes.` : 'No more changes.'))
        }
        return
      }
      /* Jump to next change is the person's setting (default on). Off: stay
         where the decision was made. The next one is the next in reading order
         after this one, in whatever file it is, wrapping to the first. */
      if (!jumpNow.current || inPlace) {
        setArmed(null)
        return
      }
      const at = order.indexOf(currentKey)
      let next = remain[0]!
      for (let n = 1; n <= order.length; n++) {
        const key = order[(at + n) % order.length]
        const found = remain.find((one) => one.key === key)
        if (found) {
          next = found
          break
        }
      }
      /* Arming is pointer-only, and a jump continues the run the person's
         pointer started: it stays armed if it was, or if the press was on a tag. */
      visit(next, { arm: wasArmed || onKey !== undefined })
    },
    [currentStop, currentId, answerOne, reviewed, visit, paper.epic, placedBy, source, wire, setSaid, anyway, leaveEditing],
  )
  const walk = useCallback(
    (by: 1 | -1) => {
      const to = stepPlace(stopsNow.current, currentId, by)
      if (to) visit(to.stop, { member: to.member })
    },
    [currentId, visit],
  )
  /** The next or previous place of the group this one is in, from its own tag. */
  const toPlace = useCallback(
    (id: string, by: 1 | -1) => {
      const to = stepInGroup(stopsNow.current, id, by)
      if (!to) return
      /* A place with versions is gone to as the group's own words, whichever was shown there. */
      if (to.stop.versions) setShownVersion((was) => new Map(was).set(to.stop.key, to.stop.members.indexOf(to.member)))
      visit(to.stop, { member: to.member })
    },
    [visit],
  )
  /* Header → Edit: the proposed text is always a live field once the new
     reading is shown; this shows it and puts the caret in it. */
  const editCurrent = useCallback((): string | null => {
    if (editing) {
      leaveEditing()
      return null
    }
    const one = proposals.find((p) => p.id === currentId)
    if (!one) return 'Choose a change first.'
    if ((one.kind ?? 'staged') !== 'staged') return 'That change is already in the file: edit the text where it stands.'
    if (one.held) return 'That suggestion is out of date, so there is nothing to edit; cancel it.'
    if (!one.asked) return 'That suggestion carries no quoted text to edit; accept or reject it as it is.'
    setEditing(one.id)
    return null
  }, [editing, proposals, currentId, leaveEditing])
  /* What was being edited is gone with the suggestion. */
  useEffect(() => {
    if (editing && !proposals.some((p) => p.id === editing)) {
      drafts.current.delete(editing)
      setEditing(null)
    }
  }, [proposals, editing])
  /* Nor is one that is nowhere to be seen: its text moved, or the files shown
     left it out. Given a moment, since a file and the list about it arrive apart. */
  const editedDrawn = editing === null || [...inlineBy.values()].some((list) => list.some((one) => one.id === editing && !one.held))
  useEffect(() => {
    if (editedDrawn) return
    const timer = setTimeout(leaveEditing, 1500)
    return () => clearTimeout(timer)
  }, [editedDrawn, leaveEditing])
  /* Editing is left by Escape wherever the focus is, and by clicking away: never
     a mode a person has to find the way out of (#90). On the click and not the
     press, so that closing the box moves nothing from under the pointer. The
     box, its own buttons and its reason are not away, nor is this page's own
     menu, which is the header where no host draws one and has Accept my version in it. */
  useEffect(() => {
    if (editing === null) return
    const key = editedOne ? stopKeyOf(editedOne) : null
    const since = performance.now()
    const within = (event: Event) =>
      event.composedPath().some(
        (el) => el instanceof Element && (el.getAttribute('data-sugg-edit') === editing || el.getAttribute('data-sugg') === editing || (key !== null && el.getAttribute('data-sugg-key') === key) || el.hasAttribute('data-header-fallback')),
      )
    const onClick = (event: MouseEvent) => {
      /* The very press that began it is not a press elsewhere. */
      if (event.timeStamp > since && !within(event)) leaveEditing()
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      const at = event.target
      /* Fields and menus of their own close themselves; the box leaves by its own handler. */
      if (at instanceof Element && at.closest('[data-sugg-edit], [data-sugg-decline], [data-sugg-why], [role="menu"], [role="dialog"]')) return
      event.preventDefault()
      event.stopPropagation()
      leaveEditing()
    }
    document.addEventListener('click', onClick)
    window.addEventListener('keydown', onEscape, true)
    return () => {
      document.removeEventListener('click', onClick)
      window.removeEventListener('keydown', onEscape, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, leaveEditing])
  useLayoutEffect(() => {
    setArmed(null)
    setNavigated(null)
    setEditing(null)
    setAnyway(null)
    setOpenBoxes(new Set())
    drafts.current.clear()
  }, [paper.epic])
  /* ---- The list of changes ---------------------------------------------- */

  /* Every change there is, in the files shown (the narrowing rule); with nothing picked, in whatever file. */
  const inList = useMemo(() => (focus ? proposals.filter((p) => reviewed.includes(p.file)) : proposals), [focus, reviewed, proposals])
  const cards = useMemo(() => cardsOf(inList, reviewed), [inList, reviewed])
  const [filter, setFilter] = useState<Filter | typeof DECLINED | null>(null)
  const listMemory = useRef(newMemory())
  const pane = useRef<PaneControl | null>(null)
  useLayoutEffect(() => {
    listMemory.current = newMemory()
    setFilter(null)
    setListAt(null)
  }, [paper.epic])
  const listOpen = tab === 'changes'
  useEffect(() => {
    if (!listOpen) setListAt(null)
  }, [listOpen])
  /* What went without being accepted is never drawn over the source (2.26.1): it piled up there and pushed the
     source down. A decline leaves the view at once, Undo is offered on one line at the foot for a few seconds,
     and the history is under the Changes pane's Declined. */
  const [undo, setUndo] = useState<{ ids: string[]; what: string; tells: boolean; n: number } | null>(null)
  useEffect(() => {
    if (!undo) return
    const timer = setTimeout(() => setUndo((was) => (was?.n === undo.n ? null : was)), UNDO_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [undo])
  useLayoutEffect(() => setUndo(null), [paper.epic])
  const undoDecline = useCallback(async (ids: string[]) => {
    setUndo(null)
    await wire.review({ action: 'undecline', ids })
  }, [wire])
  /* The text a change is drawn against, for every file one is in. Typing in the source beside the list is never held up by it. */
  const openable = useMemo(() => filesOf(paper), [paper])
  const listFiles = listOpen ? [...new Set(inList.map((p) => p.file))].filter((name) => openable.includes(name)).join('\n') : ''
  useEffect(() => {
    if (doc) for (const name of listFiles.split('\n')) if (name) load(name)
  }, [doc === null, listFiles, load])
  const textsHeld = useRef(new Map<string, Text>())
  const textsRev = useDeferredValue(listOpen ? source.rev : -1)
  const texts = useMemo(() => {
    const out = new Map<string, Text>()
    for (const name of listFiles.split('\n')) {
      const held = name ? source.docs.get(name) : undefined
      if (!held) continue
      const had = textsHeld.current.get(name)
      out.set(name, had && had.text === held.text && had.eol === held.eol ? had : textOf(held.text, held.eol))
    }
    textsHeld.current = out
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listFiles, textsRev])
  const sectionOf = useCallback((name: string, byte: number) => sectionAt(sections, name, byte)?.title ?? null, [sections])
  const canShow = useCallback((p: Proposal) => p.kind !== 'deleted' && p.held !== 'gone' && openable.includes(p.file), [openable])
  const answerListed = useCallback(
    (id: string, decision: 'accept' | 'reject', how: AnswerHow = {}) => void answerNow.current(decision, undefined, how.confirm, how.reason, how.asFiled, id),
    [],
  )
  const showListed = (id: string) => {
    const one = proposals.find((p) => p.id === id)
    if (!one || !canShow(one)) return
    quietUntil.current = 0
    const stay = sourceInSight()
    const stop = stopsNow.current.find((s) => s.ids.includes(id))
    if (stop) {
      /* Of several versions the source shows the one that was pressed. */
      if (stop.versions) setShownVersion((was) => new Map(was).set(stop.key, stop.members.findIndex((m) => m.id === id)))
      visit(stop, { member: one, stay })
      return
    }
    leaveEditing()
    wandered()
    go({ file: one.file, bytes: { from: one.from, to: one.to }, focus: true })
    if (!stay) setTab('source')
  }
  /* One box for a suggestion, here or in the source; what is typed is one draft. */
  const editListed = useCallback(
    (id: string) => {
      leaveEditing()
      closeBox(id)
    },
    [leaveEditing, closeBox],
  )
  const editedListed = useCallback((id: string) => {
    const one = proposalsNow.current.find((p) => p.id === id)
    const typed = drafts.current.get(id)
    if (one && typed !== undefined && typed !== (one.asked?.replace ?? one.text)) setOpenBoxes((now) => new Set(now).add(id))
  }, [])
  const draftListed = useCallback(
    (id: string, typed: string) => {
      const one = proposalsNow.current.find((p) => p.id === id)
      if (!one) return
      keepDraft(drafts.current, id, typed, one.asked?.replace ?? one.text)
      onDraft()
    },
    [onDraft],
  )
  /* What the header's items, the footer's and the keys act on: the list's row while the list is in front, unless the person is in the source beside it. */
  const inTheList = () => tabRef.current === 'changes' && !(editorBox.current?.contains(document.activeElement) ?? false)
  const answerHere = (decision: 'accept' | 'reject') => {
    if (!inTheList()) return answerCurrent(decision)
    if (listedAt === null) return setSaid('Choose a change in the list first.')
    return answerCurrent(decision, undefined, undefined, undefined, undefined, listedAt)
  }
  const walkHere = (by: 1 | -1) => (inTheList() && pane.current ? pane.current.step(by) : walk(by))
  const editHere = (): string | null => {
    if (!inTheList()) return editCurrent()
    const one = proposals.find((p) => p.id === listedAt)
    if (!one) return 'Choose a change in the list first.'
    if ((one.kind ?? 'staged') !== 'staged') return 'That change is already in the file: edit the text where it stands.'
    if (one.held) return 'That suggestion is out of date, so there is nothing to edit; decline it.'
    if (!one.asked) return 'That suggestion carries no quoted text to edit; accept or decline it as it is.'
    pane.current?.edit(one.id)
    return null
  }
  /* Going into the source beside the list is going from its row. */
  useEffect(() => {
    const el = editorBox.current
    if (!el || !listOpen) return
    const into = () => setListAt(null)
    el.addEventListener('focusin', into)
    return () => el.removeEventListener('focusin', into)
  }, [listOpen])

  /* Keys, with the editor focused or not: Alt-] and Alt-[ walk, Alt-Enter
     accepts, Alt-Shift-Enter rejects, Alt-E edits. By `code`, since Alt turns
     these into other characters on a Mac. None is in the editor's own keymap. */
  const acting = useRef({ walk: walkHere, answerCurrent: answerHere, editCurrent: editHere })
  acting.current = { walk: walkHere, answerCurrent: answerHere, editCurrent: editHere }
  /* Enter and Escape from the editor: act only while armed AND the caret is
     still inside that suggestion's passage (a group: any member's). Returns
     whether the key was consumed; unconsumed, the editor does what it always does. */
  const placedNow = useRef(placed)
  placedNow.current = placed
  const caretNow = useRef(selection)
  caretNow.current = selection
  const armedNow = useRef(armedKey)
  armedNow.current = armedKey
  const answerNow = useRef(answerCurrent)
  answerNow.current = answerCurrent
  const onArmedKey = useCallback((decision: 'accept' | 'reject'): boolean => {
    /* Escape while editing is out of the edit, whoever it reaches: never a decline. */
    if (decision === 'reject' && editingNow.current !== null) {
      leaveEditing()
      return true
    }
    const key = armedNow.current
    if (key === null) return false
    const at = caretNow.current
    const inside = placedNow.current.some(({ p, at: where }) => where !== null && stopKeyOf(p) === key && at.from >= where.from && at.to <= where.to)
    if (!inside) return false
    void answerNow.current(decision, key)
    return true
  }, [])
  const armOn = useCallback((id: string) => {
    const one = proposalsNow.current.find((p) => p.id === id)
    if (!one) return
    const key = stopKeyOf(one)
    setNavigated({ key, id })
    setArmed(key)
    /* The change the person pressed is the one the PDF marks. Nothing is scrolled or turned, in either pane. */
    const stop = stopsNow.current.find((s) => s.key === key)
    if (stop) {
      walkedUntil.current = Date.now() + 1500
      setNoted(notedOf(stop, one))
    }
  }, [])
  const disarm = useCallback(() => setArmed(null), [])
  const editBox = useCallback((id: string) => {
    if (editingNow.current !== id) setEditing(id)
  }, [])
  useEffect(() => {
    const on = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return
      const run = (fn: () => void) => {
        event.preventDefault()
        fn()
      }
      if (event.code === 'BracketRight') run(() => acting.current.walk(1))
      else if (event.code === 'BracketLeft') run(() => acting.current.walk(-1))
      else if (event.code === 'Enter') run(() => void acting.current.answerCurrent(event.shiftKey ? 'reject' : 'accept'))
      else if (event.code === 'KeyE' && !event.shiftKey) {
        run(() => {
          const why = acting.current.editCurrent()
          if (why !== null && tabRef.current === 'changes') setSaid(why)
        })
      }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [setSaid])

  const saved =
    source.state === 'saving' ? 'Saving…' : source.state === 'dirty' ? 'Unsaved' : source.state === 'failed' ? 'Not saved' : 'Saved'

  /* What is NEWS about the build, for the line over the editor: nothing once it has compiled — the seconds are the Run menu's. */
  const buildSays = !build ? '' : !build.engine ? 'No engine' : compiling || build.running ? 'Compiling…' : failed ? 'Failed' : ''

  /* ---- The header: what the host draws in the container's own row --------- */

  /* Whether the host draws this page's footer: then the line over the editor is
     declared to it instead (`footer.ts`), and the header leaves the readouts to it. */
  const footed = wire.where === 'hosted' && wire.drawsFooter === true

  const chapterOf = chapters.settable(file) ? chapters.partOf(file) : undefined
  /* Accept all: whether the paper compiles with all of them is one compile of its own. Until that is known, one that is known to stop it is said. */
  const together = wire.facts.together
  const allBreaks =
    together?.state === 'breaks' ? 'all' : together?.state === 'ok' || together?.state === 'fixes' || together?.state === 'already' ? null : stops.some((one) => one.lead.check?.state === 'breaks') ? 'one' : null
  const items = headerOf({
    footed,
    tab,
    proposals: walkable.length,
    changes: inList.length,
    suggest: {
      stops: stops.length,
      position: positionOf(stops, currentKey, currentId),
      editing: editing !== null,
      busy,
      noMore,
      heard: wire.proposalsHeard,
      unread: wire.facts.unread,
      breaks: currentStop?.lead.check?.state === 'breaks',
      anyway: currentStop !== null && anyway?.key === currentStop.key,
      allBreaks,
    },
    jump: wire.facts.jump,
    clean,
    baseline: wire.facts.unread ?? wire.facts.readOnly ?? wire.facts.baseline?.says ?? null,
    stale: outOfDate.length,
    deleted: deletedFiles.length,
    recent: {
      count: wire.facts.accepted.length,
      auto: wire.facts.accepted.filter((a) => a.by === 'auto').length,
      last: wire.facts.accepted[0]?.file ?? null,
      options: wire.facts.accepted.slice(0, 12).map((a) => ({
        n: a.n,
        label: `${a.file.split('/').pop()} · ${(a.old || '∅').replace(/\s+/g, ' ').slice(0, 22)} → ${(a.new || '∅').replace(/\s+/g, ' ').slice(0, 22)}`,
      })),
    },
    tabs,
    file,
    listed,
    jumps,
    auto,
    log: ran ? { open: showLog, warnings: warnings.length } : null,
    /* Each part with what choosing it would do to the chapter it has: the option says it before the press. */
    chapter: chapterOf === undefined ? null : { parts: parts.map((part) => ({ id: part.id, heading: part.heading, moves: chapters.moveOf(part.id, file) })), of: chapterOf },
    eachOffered: chapters.offer,
    chaptersBusy: chapters.busy,
    engine: build ? build.engine : undefined,
    compiling: compiling || build?.running === true,
    ran: ran ? { ok: ran.ok, ms: ran.ms, first: errors[0]?.message ?? null } : null,
    pages: build?.pdf?.pages ?? null,
    pdf: build?.pdf != null,
    /* Offered wherever there is a repository, with the reason it cannot be pressed when it cannot. */
    commit:
      wire.saving.at === 'nogit'
        ? null
        : {
            waiting: wire.facts.baseline?.mode === 'git' ? walkable.length + deletedFiles.length : 0,
            why: busy
              ? 'Something is being saved or decided just now.'
              : wire.saving.at === 'ready'
                ? null
                : wire.saving.at === 'clean'
                  ? 'Nothing in this paper has changed since the last commit.'
                  : wire.saving.why,
          },
  })
  /* Declared again when the list is a different list, and never otherwise:
     held as a string, so a keystroke — which changes none of the above — and a
     re-read of the paper that found the same sections say nothing. */
  const itemsKey = JSON.stringify(items)
  const { header } = wire
  useEffect(() => {
    header(items)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [header, itemsKey])
  useEffect(() => () => header([]), [header])

  /* ---- The footer: what is going on now, in the container's bottom row ---- */

  /* Declared only to a host that draws it, and again only when its JSON
     differs; to any other host nothing, and the page draws its own line. */
  const footerKey = footed
    ? JSON.stringify(
        footerItems({
          file,
          main: awayFromMain ? MAIN_FILE : null,
          saved: source.state === 'saving' ? 'saving' : source.state === 'dirty' ? 'dirty' : source.state === 'failed' ? 'failed' : 'clean',
          failure: source.conflict ? null : (source.failure ?? null),
          engine: build ? build.engine : undefined,
          compiling: compiling || build?.running === true,
          ran: ran ? { ok: ran.ok, ms: ran.ms, first: errors[0]?.message ?? null } : null,
          warnings: warnings.length,
          pages: build?.pdf?.pages ?? null,
          stale: Boolean(ran && stale && !compiling),
          unconfined: ran?.confined === false ? NOT_CONFINED : null,
          section: shown.section ?? null,
          page: shown.page,
          suggest: { stops: stops.length, position: positionOf(stops, currentKey, currentId), noMore },
          baseline: wire.facts.unread ?? wire.facts.readOnly ?? wire.facts.baseline?.says ?? null,
          readOnly: wire.facts.readOnly !== null || wire.facts.unread !== null,
          outOfDate: outOfDate.length,
          changes: listOpen ? null : inList.length,
          accepted: { count: wire.facts.accepted.length, auto: wire.facts.accepted.filter((a) => a.by === 'auto').length },
        }),
      )
    : null
  const { footer } = wire
  useEffect(() => {
    if (footerKey !== null) footer(JSON.parse(footerKey))
  }, [footer, footerKey])
  /* A footer this page declared is taken away with it, and when the host stops drawing one. */
  useEffect(() => {
    if (footed) return () => footer([])
  }, [footer, footed])

  /* ---- The host's Inbox: what is waiting for the person ----------------- */

  /* One item per paper and file for changes to review, one per paper for a
     failed compile; the whole list replaces the last (`activity.set`), so an
     item that is no longer true is simply absent. While Auto accept takes the
     changes in, only what it leaves for the person is. The client drops a list identical to the
     last and sends nothing to a host that does not answer the method. */
  /* When each thing entered the state it is in: the host decides what has been seen from it. */
  const since = useRef(new Map<string, number>())
  const failedBefore = useRef(false)
  const inboxKey = useMemo(() => {
    const items: ActivityItem[] = []
    const at = (id: string, state: string) => {
      const key = `${id}\0${state}`
      let when = since.current.get(key)
      if (when === undefined) {
        when = Date.now()
        since.current.set(key, when)
      }
      return when
    }
    const place = (name: string) => {
      const part = partsOfFile(parts, inProject(paper.epic, name), paper.epic, wire.projectPath)[0]
      return { epic: paper.epic, ...(part ? { parts: [part.id] } : {}) }
    }
    {
      const per = new Map<string, number>()
      /* Under Auto accept nothing waits, but one that would stop the paper compiling: that is left for the person (#90). */
      for (const one of walkable) if (!auto || one.check?.state === 'breaks') per.set(one.file, (per.get(one.file) ?? 0) + 1)
      for (const [name, n] of per) {
        items.push({
          id: `review:${paper.epic}:${name}`.slice(0, 128),
          state: 'attention',
          since: at(`review:${paper.epic}:${name}`.slice(0, 128), 'attention'),
          label: `${n} change${n === 1 ? '' : 's'} to review in ${name}`.slice(0, 120),
          /* Waiting for an answer, and nothing is blocked by it: the protocol's ordinary pressing. */
          priority: 'normal',
          place: place(name),
          ...(wire.facts.baseline ? { detail: wire.facts.baseline.says.slice(0, 200) } : {}),
        })
      }
    }
    if (failed && errors[0]) {
      const first = errors[0]
      items.push({
        id: `compile:${paper.epic}`.slice(0, 128),
        state: 'attention',
        since: at(`compile:${paper.epic}`, 'attention'),
        label: `Compile failed${first.file ? ` in ${first.file}${first.line ? `:${first.line}` : ''}` : ''}: ${first.message}`.slice(0, 120),
        /* Broken: no PDF of this text until it is fixed. */
        priority: 'urgent',
        place: place(first.file ?? MAIN_FILE),
        detail: first.message.slice(0, 200),
      })
    }
    /* What the move into one paper left for the person to settle: the frame lists it, and the item stands
       while the list does (`clashesIn`). Root's, since the frame is: a place of Root names no parts. */
    const settle = paper.clashes ?? []
    if (settle.length) {
      const frame = paper.files[0] ?? MAIN_FILE
      items.push({
        id: `settle:${paper.epic}`.slice(0, 128),
        state: 'attention',
        since: at(`settle:${paper.epic}`, 'attention'),
        label: `${settle.length} line${settle.length === 1 ? '' : 's'} to settle in ${frame}, from moving the papers into one`.slice(0, 120),
        priority: 'normal',
        place: { space: [] },
        detail: settle.join('; ').slice(0, 200),
      })
    }
    if (failed && errors[0]) failedBefore.current = true
    else if (failedBefore.current && ran?.ok) {
      /* It compiles again: the host keeps that marked until it has been seen. */
      items.push({ id: `compile:${paper.epic}`.slice(0, 128), state: 'done', since: at(`compile:${paper.epic}`, 'done'), label: 'Compiles again', place: { epic: paper.epic } })
    }
    return JSON.stringify(items)
  }, [walkable, auto, failed, ran?.ok, errors[0]?.message, errors[0]?.file, errors[0]?.line, parts, paper.epic, paper.clashes, paper.files, wire.projectPath, wire.facts.baseline])
  useEffect(() => {
    if (wire.answers && !wire.answers.includes('activity.set')) return
    wire.activity(JSON.parse(inboxKey) as ActivityItem[])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inboxKey, wire.answers])
  useEffect(
    () => () => {
      wire.activity([])
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paper.epic],
  )

  /* Since when Accept all has said what it says about compiling. */
  const allSince = useRef<{ said: string | null; at: number }>({ said: null, at: 0 })
  if (allSince.current.said !== allBreaks) allSince.current = { said: allBreaks, at: Date.now() }

  const press: PressHandler = ({ item, value, place }) => {
    const nth = (prefix: string) => (typeof value === 'string' && value.startsWith(prefix) ? Number(value.slice(prefix.length)) : -1)
    /* The footer's own: back to the file the paper starts from, beside the file it names. Previous and Next keep the header's ids. */
    if (place === 'footer' && item === 'main') {
      wandered()
      openAt(MAIN_FILE)
      return
    }
    if (item === 'pane') {
      if (value === 'pdf') showInPdf()
      else setTab(value === 'changes' ? 'changes' : 'source')
    } else if (item === 'changes') {
      setFilter(null)
      setTab('changes')
    } else if (item === 'reveal') {
      showInPdf()
    } else if (item === 'file') {
      const to = tabs[nth('t')]
      if (!to) return 'That file is no longer one of the picked parts’.'
      wandered()
      openAt(to.file)
    } else if (item === 'chapter') {
      const part = value === 'none' ? null : parts[nth('p')]
      if (part === undefined) return 'That part is no longer one of this epic’s.'
      void chapters.set(part === null ? null : part.id, file)
    } else if (item === 'clean') {
      setClean(value === true)
    } else if (item === 'auto') {
      changeAuto(value === true)
    } else if (item === 'jump') {
      if (auto) return 'Auto accept is on, so changes are taken in as they arrive and there is no next one to jump to.'
      void wire.review({ action: 'jump', on: value === true })
    } else if (item === 'sg-stale') {
      void (async () => {
        for (const one of outOfDate) await answerOne(one.id, 'reject', { seen: () => seenOf(proposals, one.id) })
      })()
    } else if (item === 'sg-deleted-accept' || item === 'sg-deleted-restore') {
      const decision = item === 'sg-deleted-accept' ? 'accept' : 'reject'
      void (async () => {
        for (const one of deletedFiles) await answerOne(one.id, decision, { seen: () => seenOf(proposals, one.id) })
      })()
    } else if (item === 'ac-undo') {
      const last = wire.facts.accepted[0]
      if (!last) return 'Nothing accepted lately can be cancelled.'
      void wire.review({ action: 'uncommit', n: last.n })
    } else if (item === 'accepted') {
      const one = wire.facts.accepted.find((a) => a.n === nth('a'))
      if (!one) return 'That change is no longer on the list.'
      setSaid(`${one.file}: “${one.old || '(nothing)'}” → “${one.new || '(nothing)'}”${one.why ? ` — ${one.why}` : ''}${one.by === 'auto' ? ' (accepted automatically)' : ''}`)
    } else if (item === 'log') {
      setShowLog(value === true)
      if (value === true) setTab('pdf')
    } else if (item === 'section') {
      const top = listed[nth('f')]
      const picked = sections[nth('s')]
      if (top === undefined && !picked) return 'That place is no longer in this paper.'
      wandered()
      go(top !== undefined ? { file: top, bytes: { from: 0, to: 0 }, focus: true } : { file: picked!.file, bytes: { from: picked!.at, to: picked!.at }, focus: true })
      setTab('source')
    } else if (item === 'compile') {
      /* Asked for by hand: the whole paper, and then the picked part from it. Answered at once; the header reports. */
      void source.flush().then(() => (pickedKey !== null ? compilePart(pickedKey.split('\n'), { force: true }) : compile()))
    } else if (item === 'commit') {
      void source.flush().then(() => wire.save())
    } else if (item === 'sg-next') {
      walkHere(1)
    } else if (item === 'sg-prev') {
      walkHere(-1)
    } else if (item === 'sg-accept') {
      void answerHere('accept')
    } else if (item === 'sg-reject') {
      void answerHere('reject')
    } else if (item === 'sg-all') {
      if (proposals.some((p) => justChanged(p.id))) return LOOK_AGAIN
      /* What it says had not been on it for long enough to be read. */
      if (allBreaks !== null && Date.now() - allSince.current.at < JUST_CHANGED_MS) return 'The paper would not compile with them: that was found out just now. Press it again to accept them anyway.'
      accepted.current = true
      /* Said on the item, which the host arms before it runs; or known to compile together, whatever one of them does alone. */
      void acceptAll(allBreaks !== null || together?.state === 'ok' || together?.state === 'fixes', stops.flatMap((one) => one.ids))
    } else if (item === 'sg-edit') {
      return editHere() ?? undefined
    } else if (item === 'parts-each') {
      void chapters.each()
    } else {
      return 'That is not something this paper has.'
    }
  }
  wire.press.current = press
  useEffect(
    () => () => {
      wire.press.current = () => 'No paper is open here.'
    },
    [wire.press],
  )
  /* Whether the page draws its own way to the items: no host draws them (`headerFallbackShows`, the protocol's one rule). */
  const fallback = wire.fallback

  /** One file's editor: the whole of what the page asks of an editor, for that file. */
  /* Each file's editor state, history included, kept for as long as this page
     lives, so that scrolling a region out of the mounted set and back does
     not lose its undo. A file the disk's text replaced starts afresh. */
  const histories = useRef(new Map<string, EditorState>())
  const controls = useRef(new Map<string, EditorControl>())
  useEffect(() => {
    if (source.changed) histories.current.delete(`${paper.epic}\0${source.changed.file}`)
  }, [source.changed?.n])
  const renderRegion = (name: string, embedded: boolean) => {
    const held = source.docs.get(name)
    if (!held) return null
    let landed = landedJumps.current.get(name)
    if (!landed) {
      landed = { current: 0 }
      landedJumps.current.set(name, landed)
    }
    return (
      <EditorPane
        key={`${paper.epic}\0${name}`}
        embedded={embedded}
        landed={landed}
        memory={{ state: histories.current, key: `${paper.epic}\0${name}`, control: controls.current }}
        value={held.text}
        onChange={(text) => {
          /* Typing, Backspace, Delete: the keys are the person's again. */
          disarm()
          source.edit(text, name)
        }}
        onSelect={(next) => {
          selectIn(name, next)
          /* The caret left the armed passage (arrow keys, a click elsewhere). */
          if (armedNow.current !== null && name === fileNow.current) {
            const stays = (placedBy.get(name) ?? NO_PLACED).some(
              ({ p, at }) => at !== null && stopKeyOf(p) === armedNow.current && next.from >= at.from && next.to <= at.to,
            )
            if (!stays) disarm()
          }
        }}
        onScrolled={(top, past) => onEditorScrolled(top, past, name)}
        onSave={() => void source.flush()}
        jump={jump && jump.file === name && (steady || !embedded) ? jump : null}
        mark={
          foreign && foreign.file === name
            ? { from: indexAt(held.text, foreign.from, held.eol), to: indexAt(held.text, foreign.to, held.eol) }
            : null
        }
        problems={problemsByFile.get(name) ?? NO_LINES}
        theme={theme}
        suggestions={inlineBy.get(name) ?? NO_SUGGESTIONS}
        drafts={drafts.current}
        onDraft={onDraft}
        onCloseBox={closeBox}
        onAnswerSuggestion={(key, decision, confirm, reason, asFiled) => void answerCurrent(decision, key, confirm, reason, asFiled, undefined, true)}
        onPlace={toPlace}
        onEditSuggestion={editBox}
        onWhy={(id, why) => void wire.review({ action: 'why', id, why })}
        onVersion={nextVersion}
        onPickSuggestion={armOn}
        onArmedKey={onArmedKey}
        onDisarm={disarm}
        onStopEditing={leaveEditing}
      />
    )
  }

  return (
    <div className="workspace relative flex min-h-0 flex-1 flex-col" data-pane={tab}>
      {/* No toolbar: the panes, the files, the sections, Compile, Commit, the
          log and the rest are declared to the host (`header.ts`) and drawn in
          the container's own row. A page no host draws that for has them
          behind one small control: at the end of the line over the editor,
          and over the PDF's corner when the PDF is the only pane. */}
      {source.conflict && (
        <div role="alert" className="bg-muted/60 flex shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1 text-[0.72rem]">
          <span className="min-w-0 flex-1">
            {source.conflict.file} changed on disk while you were editing it. Nothing was written. Which one stays?
          </span>
          <Button variant="outline" size="container" onClick={source.takeTheirs}>
            Take the disk’s
          </Button>
          <Button variant="ghost" size="container" onClick={source.keepMine}>
            Keep mine
          </Button>
        </div>
      )}
      <BrokeNotice
        broke={wire.facts.broke}
        onUndo={async (n) => {
          /* What is typed is saved first: then the file has moved on and the server says so, rather than the editor holding words over another text. */
          if (!(await source.flush())) return
          accepted.current = true
          await wire.review({ action: 'undo', n })
        }}
      />
      {source.failure && !source.conflict && !footed && (
        <p role="alert" className="shrink-0 border-b px-2 py-1 text-[0.72rem] text-(--gone)">
          {source.failure}
        </p>
      )}
      {unstarted && (
        <div role="status" data-unstarted className="bg-muted/60 flex shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1 text-[0.72rem]">
          <span className="min-w-0 flex-1">{starting.said || 'This space has no section of the paper yet.'}</span>
          <Button
            variant="outline"
            size="container"
            disabled={starting.busy}
            onClick={async () => {
              setStarting({ busy: true, said: '' })
              const why = await wire.start(PROJECT_PAPER)
              setStarting({ busy: false, said: why ?? '' })
            }}
          >
            Start its section
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className={cn('min-h-0 min-w-0 flex-1 flex-col @min-[720px]:flex @min-[720px]:border-r', tab === 'source' ? 'flex' : 'hidden')}>
          {/* Which file this is, directly over its text: what an edit below is
              saved to, and whether it has been. The only place the open file
              is named, now that no dropdown names it — and the editor changes
              file when a tick in the host's bar does, so it has to be here. */}
          {/* Drawn by the host in the footer when it draws one (`footer.ts`); then
              this line is here only for the page's own menu, if the host draws no header. */}
          {(!footed || fallback) && (
          <div
            /* One line, whatever the width: the file's name gives way first.
               Clipped sideways only — the page's own menu hangs below it. */
            className="flex shrink-0 items-center gap-x-2 overflow-x-clip border-b px-2 py-0.5 text-[0.72rem] leading-snug whitespace-nowrap"
            data-editing={file}
          >
            {!footed && awayFromMain && (
              <Button
                variant="outline"
                size="container"
                /* As tall as the words beside it: the line is one line of text and no taller for having this in it. */
                className="h-4 shrink-0 px-1 text-[0.68rem]"
                aria-label={`Back to ${MAIN_FILE}`}
                title={`Back to ${MAIN_FILE}, the file the whole paper starts from`}
                onClick={() => {
                  wandered()
                  openAt(MAIN_FILE)
                }}
              >
                ← {MAIN_FILE}
              </Button>
            )}
            {!footed && (
            <>
            <span className="min-w-0 shrink truncate" title={file}>
              <span className="text-muted-foreground hidden @min-[300px]:inline">Editing </span>
              <code className="text-foreground font-mono font-medium">{file}</code>
            </span>
            <span className={cn('text-muted-foreground shrink-0', source.state === 'failed' && 'text-(--gone)')} aria-live="polite" data-save={source.state}>
              {saved}
            </span>
            {/* What the toolbar read out, in the line that is already here:
                how the build stands when that is news, the section, the page.
                Which part this file is the chapter of is set in the host's
                View menu, and so is everything else that was a control. */}
            <span
              className={cn('text-muted-foreground ml-auto flex shrink-0 items-baseline gap-x-1', failed && 'text-(--gone)')}
              data-build={compiling ? 'running' : failed ? 'failed' : ran ? 'ok' : 'idle'}
              /* A fact about the run, said where the run is: no row of its own. */
              title={ran?.confined === false ? NOT_CONFINED : undefined}
              data-confined={ran?.confined === undefined ? undefined : String(ran.confined)}
            >
              {buildSays && <span className="shrink-0">{buildSays}</span>}
              {shown.section && (
                <span className="hidden max-w-[11rem] min-w-0 shrink-[99] truncate @min-[460px]:@max-[719px]:inline @min-[980px]:inline" data-section-now title={shown.section}>
                  {shown.section}
                </span>
              )}
              {shown.page !== null && build?.pdf?.pages ? <span className="shrink-0" data-page-now>{`p. ${shown.page}/${build.pdf.pages}`}</span> : null}
            </span>
            </>
            )}
            {fallback && <HeaderFallback host={DECIDED} items={items} onPress={press} className={cn('relative shrink-0', footed && 'ml-auto')} />}
          </div>
          )}
          <div ref={editorBox} className="min-h-0 flex-1" data-regions={columned ? regions.length : undefined} data-mounted={columned ? mountedCount : undefined}>
            {!doc && !columned ? (
              <p className="text-muted-foreground p-3 text-xs">Opening {file}…</p>
            ) : columned ? (
              <SourceColumn
                regions={regions}
                active={file}
                render={(name) => renderRegion(name, true)}
                /* A press in the source: the file is the one in hand; nothing scrolls, nothing takes the focus. */
                onLabel={(name) => {
                  wandered()
                  source.open(name)
                }}
                onLook={(name) => source.open(name)}
                onCount={setMountedCount}
              />
            ) : (
              renderRegion(file, false)
            )}
          </div>
        </div>

        {/* In the PDF's place while it is in front, so that with room for two the source is beside it for Show. */}
        {listOpen && (
          <ChangesPane
            cards={cards}
            proposals={proposals}
            outside={proposals.length - inList.length}
            filter={filter}
            onFilter={setFilter}
            heard={wire.proposalsHeard}
            unread={wire.facts.unread}
            readOnly={wire.facts.readOnly}
            auto={auto}
            busy={busy}
            texts={texts}
            sectionOf={sectionOf}
            {...(paper.builds ? { builds: paper.builds } : {})}
            drafts={drafts.current}
            drafted={drafted}
            mine={ownWords}
            anyway={anyway?.id ?? null}
            editingInSource={editing}
            memory={listMemory.current}
            control={pane}
            onCurrent={setListAt}
            onAnswer={answerListed}
            canShow={canShow}
            onShow={showListed}
            onEdit={editListed}
            onEdited={editedListed}
            onDraft={draftListed}
            declined={wire.facts.declined}
            onReason={(id, reason) => wire.review({ action: 'decline-reason', id, reason })}
            onShowDeclined={(name, from) => {
              if (!openable.includes(name)) return
              wandered()
              go({ file: name, bytes: { from, to: from }, focus: true })
              setTab('source')
            }}
          >
            {fallback && <HeaderFallback host={DECIDED} items={items} onPress={press} className="relative ml-auto shrink-0 @min-[720px]:hidden" />}
          </ChangesPane>
        )}
        <div className={cn('min-h-0 min-w-0 flex-1 flex-col', tab === 'pdf' ? 'flex' : 'hidden', !listOpen && '@min-[720px]:flex')}>
          {(errors.length > 0 || (showLog && ran)) && (
            <section className="problems max-h-[40%] shrink-0 overflow-auto border-b text-[0.72rem]" aria-label="Compile errors">
              {failed && (
                <p className="px-2 pt-1 font-medium text-(--gone)">
                  {ran?.engine} did not produce a PDF{(onPart ? partDrawn.pdf : build?.pdf) ? '. The one below is the last that compiled.' : '.'}
                </p>
              )}
              <ul>
                {[...errors, ...(showLog ? warnings : [])].map((one, i) => (
                  <li key={i} className="border-b px-2 py-1 last:border-b-0">
                    {one.file && one.line !== null ? (
                      <button
                        type="button"
                        className="mr-1.5 font-mono underline underline-offset-2"
                        data-problem={`${one.file}:${one.line}`}
                        onClick={() => {
                          wandered()
                          go({ file: one.file!, line: one.line!, focus: true })
                          setTab('source')
                        }}
                      >
                        {one.file}:{one.line}
                      </button>
                    ) : one.line !== null ? (
                      <span className="text-muted-foreground mr-1.5 font-mono">line {one.line}</span>
                    ) : null}
                    <span className={one.severity === 'error' ? '' : 'text-muted-foreground'}>{one.message}</span>
                  </li>
                ))}
              </ul>
              {showLog && ran?.tail && (
                <pre className="text-muted-foreground border-t px-2 py-1 font-mono text-[0.65rem] whitespace-pre-wrap">{ran.tail}</pre>
              )}
            </section>
          )}
          {build && (
            /* A compiler that has just arrived is found by asking again, and
               the effect above then compiles — asked even when the install
               stopped short, since it may have got as far as the compiler. A
               biber that has just arrived is a reason to compile at once. */
            <CompilerOffer build={build} onInstalled={(what, complete) => void (what === 'compiler' ? refresh() : complete ? compile() : undefined)} />
          )}
          {/* The one thing said about a focus, and only when it has left this pane empty: `noPage`. */}
          {((wholeShown && sheets && sheets.pages.length === 0) || (onPart && partSheets && partSheets.pages.length === 0)) && focus && (
            <p className="text-muted-foreground shrink-0 px-2 py-2 text-xs leading-relaxed" role="status" data-no-pages>
              {noPage(focus)}
            </p>
          )}
          {/* And the one sentence for a pick that cannot be compiled on its own, where its pages would have been. */}
          {silent && (
            <p className="text-muted-foreground shrink-0 px-2 py-2 text-xs leading-relaxed" role="status" data-no-pages data-cannot>
              {cannot}
            </p>
          )}
          <div className="relative min-h-0 flex-1">
            {fallback && <HeaderFallback host={DECIDED} items={items} onPress={press} align="left" className="absolute top-1 left-1 @min-[720px]:hidden" />}
            {/* Laid over the corner of the page it is about, where it takes no row. */}
            {ran && stale && !compiling && !footed && (
              <span className="bg-background/90 text-muted-foreground absolute right-1 bottom-1 z-10 rounded border px-1 text-[0.65rem]" data-stale>
                The PDF is of an earlier save.
              </span>
            )}
            {/* Two panes, one in front. Each keeps its own document and its own
                place in it, so going from the part's PDF to the whole paper
                and back is neither a load nor a lost scroll; the one behind
                has no layout, draws nothing and is handed no marks. */}
            {partUrl && partDrawn && (
              <div className={cn('h-full', !onPart && 'hidden')} data-pdf="part">
                <PreviewPane
                  url={partUrl}
                  kind={partDrawn.kind}
                  marks={onPart ? marks : NO_MARKS}
                  reveal={reveal?.part ? reveal : null}
                  onPoint={onPoint}
                  onOpen={openSource}
                  onPick={onPick}
                  {...(onAddress ? { onAddress } : {})}
                  from={partFrom}
                  onScrolled={onPartScrolled}
                  numbers={partNumbers}
                  total={build?.pdf?.pages ?? null}
                  {...(partSheets ? { pages: partSheets.pages } : {})}
                />
              </div>
            )}
            {pdfUrl ? (
              <div className={cn('h-full', !wholeShown && 'hidden')} data-pdf="whole">
                <PreviewPane
                  url={pdfUrl}
                  marks={wholeShown ? marks : NO_MARKS}
                  reveal={reveal && !reveal.part ? reveal : null}
                  onPoint={onPoint}
                  onOpen={openSource}
                  onPick={onPick}
                  {...(onAddress ? { onAddress } : {})}
                  from={pdfFrom}
                  onScrolled={onPdfScrolled}
                  {...(sheets ? { pages: sheets.pages } : {})}
                />
              </div>
            ) : (
              build?.engine && (
                <p className="text-muted-foreground p-3 pr-8 text-xs">
                  {compiling ? `Compiling with ${build.engine}…` : failed ? 'No PDF yet: the first compile failed. The errors are above.' : 'No PDF yet.'}
                </p>
              )
            )}
          </div>
        </div>
      </div>
      {/* At the foot, under both panes: nothing above it moves when it comes or goes. */}
      <DeclineUndo undo={undo} onUndo={undoDecline} onDone={() => setUndo(null)} />
    </div>
  )
}

const NONE: readonly Problem[] = []
const NO_PLACED: { p: Proposal; at: ReturnType<typeof placement> }[] = []
const NO_LINES: { line: number; severity: 'error' | 'warning'; message: string }[] = []
const NO_SUGGESTIONS: InlineSuggestion[] = []
const NO_FILES: string[] = []
const NO_MARKS: readonly PdfMark[] = []

/** What SyncTeX answered, and which build's PDF it answered about. */
interface AskedRects {
  of: string | null
  rects: PageRect[]
}
const NO_RECTS: AskedRects = { of: null, rects: [] }

/** How long after a change's words became others a press on it is taken to be about the words before. */
const JUST_CHANGED_MS = 800

/** How long after an answer in the list what lands because of it is marked and not gone to, should the person have turned to the source meanwhile. */
const QUIET_MS = 5000

/** A suggestion that is no stop of the walk, with the group it is answered with, as one. */
function aloneAs(p: Proposal, all: readonly Proposal[]): Stop {
  const members = all.filter((one) => one.id === p.id || (p.group !== undefined && one.group === p.group))
  return { key: stopKeyOf(p), ids: members.map((one) => one.id), file: p.file, lead: p, members }
}

/** How long a pick has to hold still before its files are compiled on their own: several ticks in a row are one selection. */
const PICK_SETTLE_MS = 250

/** A part's own PDF as it is drawn: which selection (`kind`, what `\includeonly` was given), where it is asked for (`key`), and the files it is of. */
interface DrawnPart {
  kind: string
  key: string
  pdf: NonNullable<PartStatus['pdf']>
  covered: string[]
}

/** How long the list of files on screen has to hold still before it is said. See where it is used. */
const SHOWN_SETTLE_MS = 60

/** One passage with every field it was said with: `keyOf` and the section's span. */
function exactly(passage: WirePassage): string {
  return `${keyOf(passage)}\0${passage.section?.from ?? ''}\0${passage.section?.to ?? ''}`
}

/**
 * The page and section the toolbar reads out.
 *
 * `caret` is where the person's caret is. `passage` is the passage this page
 * was pointed at and is still showing, or null when there is none or the
 * person has since gone somewhere else. While there is one it wins outright —
 * its section even when that is "none", since naming the caret's section over
 * somebody else's passage is the wrong answer this exists to stop.
 *
 * Its page is the one its mark is drawn on (`marked`, from SyncTeX), then the
 * one the page map gives its first line (`mapped`) while SyncTeX has not
 * answered, and null — nothing shown — rather than the caret's page when
 * neither is known.
 */
export function placeShown(
  caret: { page: number | null; section: string | null },
  passage: { section: string | null; marked: number | null; mapped: number | null } | null,
): { page: number | null; section: string | null } {
  if (!passage) return caret
  return { page: passage.marked ?? passage.mapped, section: passage.section }
}

/** What the table answered about a pointed passage: which passage (`of`), and which build's PDF the rectangles are sheets of. */
interface Hint {
  of: string
  build: string | null
  /** Per piece of the passage (`pieces`), in order. */
  rects: PageRect[][]
}
/** No rectangles, of no passage. One object, so a mark with none is the same mark again. */
const NO_HINT: Hint = { of: '', build: null, rects: [] }
/** A change this page draws attention to — see `noted`. Bytes of `file`. */
interface Noted {
  file: string
  from: number
  to: number
  parts?: readonly { from: number; to: number }[]
  proposal?: string
}
const NO_PIECES: readonly { from: number; to: number }[] = []
/**
 * A stop of the walk as a change to mark: its members in its file, in order,
 * each its own piece; the editor goes to the first. A member that only takes
 * text out is still a place (`from === to`).
 */
function notedOf(stop: { file: string; lead: Proposal; members?: readonly Proposal[]; versions?: boolean }, at: Proposal = stop.lead): Noted {
  /* Of several versions of one passage, the one shown is the change. */
  const members = (stop.versions || !stop.members ? [stop.lead] : stop.members).filter((m) => m.file === stop.file)
  /* The place gone to first. */
  const parts = [...members].sort((a, b) => Number(b.id === at.id) - Number(a.id === at.id) || a.from - b.from).map((m) => ({ from: m.from, to: m.to }))
  const lead = parts[0] ?? { from: stop.lead.from, to: stop.lead.to }
  return { file: stop.file, from: lead.from, to: lead.to, ...(parts.length > 1 ? { parts } : {}), proposal: at.id }
}
/** How long after a press on the PDF its double press is the same gesture: the source is asked for. */
const OPEN_MS = 1500
/** How many pieces of one change are looked for on the PDF: a burst of a hundred edits is marked at its first few dozen. */
const MAX_PIECES = 24

function sameHashes(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => a[key] === b[key])
}

/** What a block says, for `kehikot.goto` to look a reference up in. */
function saysOf(block: Paper['blocks'][number]): string {
  if (block.kind === 'heading' || block.kind === 'paragraph') return plainText(block.segments)
  if (block.kind === 'list') return block.items.map(plainText).join(' ')
  if (block.kind === 'figure' || block.kind === 'table') return plainText(block.caption)
  if (block.kind === 'comment') return block.text
  if (block.kind === 'verbatim' || block.kind === 'unknown') return block.raw
  if (block.kind === 'equation') return block.latex
  return ''
}
