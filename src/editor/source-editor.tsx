import { StreamLanguage } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { historyField } from '@codemirror/commands'
import { EditorSelection, Prec, StateEffect, StateField, Transaction, type Extension, type Range, type Text } from '@codemirror/state'
import { Decoration, EditorView, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import CodeMirror, { ExternalChange, type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { rewrapped, surroundings } from '../../latex/changes.ts'
import { DRAWN, diffClass, piecesOf, segmentsOf, unseen } from './drawn.ts'
import { type EditorProps, EMBED_TOP, type InlineSuggestion, type Suggesting, setSuggestions, resetEntry, ProposedWidget, WordsWidget } from './suggestion-widgets.tsx'
import { TagWidget } from './tag-widget.tsx'
export { type EditorProps, type EditorControl, EMBED_TOP, type Editor, type InlineSuggestion, DECLINE_REASON_MAX, keepDraft } from './suggestion-widgets.tsx'
export { TagWidget } from './tag-widget.tsx'


/** A passage this long (characters, or lines, with what is put in) may run past what is in sight: its buttons stand at both ends. */
const LONG_CHARS = 600
const LONG_LINES = 10

function buildSuggestions(doc: Text, on: Suggesting): DecorationSet {
  const ranges: Range<Decoration>[] = []
  let whereIs: ReturnType<typeof surroundings> | null = null
  let taken = 0
  /* What is replaced by another reading: a tag standing inside one is not drawn at all, so it stands after it. */
  const replaced: { from: number; to: number }[] = []
  const tags: { one: InlineSuggestion; from: number; to: number; chars: number; lines: number }[] = []
  resetEntry(on)
  const sorted = [...on.list].sort((a, b) => a.from - b.from || a.to - b.to)
  for (const one of sorted) {
    const from = Math.max(0, Math.min(one.from, doc.length))
    const to = Math.max(from, Math.min(one.to, doc.length))
    /* A reading in place replaces its words, and replacements cannot overlap:
       one that would is drawn as what differs (still tagged).
       A passage with no width (a pure insertion) shows it as text put in there. */
    const instead = one.kind === 'staged' && !one.held && (one.after || one.clean === true)
    const replaces = instead && from >= taken && to > from
    let drawn = one
    let extra = 0
    let breaks = 0
    if (replaces) {
      ranges.push(Decoration.replace({ widget: new ProposedWidget(one, on, one.after) }).range(from, to))
      taken = to
      replaced.push({ from, to })
    } else if (instead && to === from && one.replacement) {
      ranges.push(Decoration.widget({ widget: new ProposedWidget(one, on, one.after), side: 1 }).range(from))
    } else {
      const plain = one.held !== undefined || one.kind === 'new' || (one.clean === true && one.kind === 'disk')
      if (!plain) {
        whereIs ??= surroundings(doc.toString())
        const here = doc.sliceString(from, to)
        const side = one.kind === 'staged' ? 'staged' : 'disk'
        const segments = segmentsOf(side, here, one.replacement, whereIs(from))
        const wraps = rewrapped(segments)
        if (wraps) drawn = { ...one, wraps }
        let at = from
        /* What the document holds of it is marked; what it does not is put in, the old before the new. */
        for (const { how, text, held, beside } of piecesOf(side, segments)) {
          const end = held ? at + text.length : at
          if (how !== 'same' && held) {
            ranges.push(
              Decoration.mark({ tagName: DRAWN[how].tag, class: diffClass(how, false, one.current), attributes: { 'data-sugg': one.id, [`data-sugg-${how}`]: one.id, 'aria-roledescription': DRAWN[how].says } }).range(at, end),
            )
            /* A line break has no width of its own to be marked. */
            if (text.includes('\n') && unseen(text)) ranges.push(Decoration.widget({ widget: new WordsWidget(one, on, text, how), side: -1 }).range(at))
          } else if (how !== 'same') {
            ranges.push(Decoration.widget({ widget: new WordsWidget(one, on, text, how, beside), side: side === 'staged' ? 1 : -1 }).range(at))
            extra += text.length
            breaks += text.split('\n').length - 1
          }
          at = end
        }
      }
      if (to > from) {
        const cls = one.held ? ' cm-sugg-stale' : plain ? ' cm-sugg-new' : drawn.wraps === 'only' ? ' cm-sugg-wrap' : ''
        ranges.push(Decoration.mark({ class: `cm-sugg${cls}${one.current ? ' cm-sugg-current' : ''}`, attributes: { 'data-sugg': one.id } }).range(from, to))
      }
    }
    if (one.tag) tags.push({ one: drawn, from, to, chars: to - from + extra, lines: doc.lineAt(to).number - doc.lineAt(from).number + breaks })
  }
  const clear = (at: number, own: number, edge: 'from' | 'to') => {
    const under = replaced.find((r) => r.from < at && at < r.to)
    return under && under[edge] !== own ? under[edge] : at
  }
  /* Outside the words put in at the same place: the buttons come after what they are about. */
  for (const { one, from, to, chars, lines } of tags) {
    ranges.push(Decoration.widget({ widget: new TagWidget(one, on), side: 2 }).range(clear(to, to, 'to')))
    const long = !replaced.some((r) => r.from === from && r.to === to) && (chars > LONG_CHARS || lines >= LONG_LINES)
    if (long) ranges.push(Decoration.widget({ widget: new TagWidget(one, on, true), side: -2 }).range(clear(from, from, 'from')))
  }
  return Decoration.set(ranges, true)
}

const suggestField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setSuggestions)) return buildSuggestions(transaction.state.doc, effect.value)
    return value.map(transaction.changes)
  },
  provide: (field) => EditorView.decorations.from(field),
})

type Marks = { mark: EditorProps['mark']; problems: EditorProps['problems'] }

const setMarks = StateEffect.define<Marks>()

const marked = Decoration.mark({ class: 'cm-pointed' })

function build(doc: { length: number; lines: number; line(n: number): { from: number } }, marks: Marks): DecorationSet {
  const ranges = []
  /* Line decorations first, by line, then the mark: a decoration set has to be
     built in document order and a line's start sorts before a range inside it. */
  const lines = new Map<number, { severity: 'error' | 'warning'; message: string }>()
  for (const problem of marks.problems) {
    if (problem.line < 1 || problem.line > doc.lines) continue
    const had = lines.get(problem.line)
    if (!had || (had.severity === 'warning' && problem.severity === 'error')) lines.set(problem.line, problem)
  }
  for (const [line, problem] of lines) {
    ranges.push(
      Decoration.line({ class: problem.severity === 'error' ? 'cm-problem-error' : 'cm-problem-warning', attributes: { title: problem.message } }).range(
        doc.line(line).from,
      ),
    )
  }
  if (marks.mark) {
    const from = Math.max(0, Math.min(marks.mark.from, doc.length))
    const to = Math.max(from, Math.min(marks.mark.to, doc.length))
    if (to > from) ranges.push(marked.range(from, to))
  }
  return Decoration.set(ranges, true)
}

const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setMarks)) return build(transaction.state.doc, effect.value)
    return value.map(transaction.changes)
  },
  provide: (field) => EditorView.decorations.from(field),
})

export function SourceEditor({ value, onChange, onSelect, onSave, jump, onScrolled, mark, problems, theme, suggestions, drafts, onDraft, onCloseBox, onAnswerSuggestion, onWhy, onVersion, onPickSuggestion, onPlace, onEditSuggestion, onArmedKey, onDisarm, onStopEditing, embedded, landed, memory }: EditorProps) {
  const ref = useRef<ReactCodeMirrorRef>(null)
  const scrolled = useRef(onScrolled)
  scrolled.current = onScrolled
  const select = useRef(onSelect)
  select.current = onSelect
  const save = useRef(onSave)
  save.current = onSave
  const pick = useRef(onPickSuggestion)
  pick.current = onPickSuggestion
  const placing = useRef(onPlace)
  placing.current = onPlace
  const edited = useRef(onEditSuggestion)
  edited.current = onEditSuggestion
  const draftNow = useRef(onDraft)
  draftNow.current = onDraft
  const closed = useRef(onCloseBox)
  closed.current = onCloseBox
  const answered = useRef(onAnswerSuggestion)
  answered.current = onAnswerSuggestion
  const whyNow = useRef(onWhy)
  whyNow.current = onWhy
  const versionNow = useRef(onVersion)
  versionNow.current = onVersion
  const armedKey = useRef(onArmedKey)
  armedKey.current = onArmedKey
  const disarmed = useRef(onDisarm)
  disarmed.current = onDisarm
  const stopped = useRef(onStopEditing)
  stopped.current = onStopEditing
  const ownDrafts = useRef(new Map<string, string>())
  const typedAt = useRef(0)
  const remembered = useRef(memory)
  remembered.current = memory
  /* What the editor starts from: the state it had when it was last on screen,
     history included, if the text is still exactly what it ended with. */
  const [restored] = useState(() => {
    const saved = memory?.state.get(memory.key)
    if (!saved || saved.doc.toString() !== value) return undefined
    try {
      return { json: saved.toJSON({ history: historyField }), fields: { history: historyField } }
    } catch {
      return undefined
    }
  })

  const extensions = useMemo<Extension[]>(
    () => [
      StreamLanguage.define(stex),
      /* Wrapped, always. A paragraph of LaTeX is routinely one line a thousand
         characters long, and in a panel 280 pixels wide the alternative is
         reading it through a slot. */
      EditorView.lineWrapping,
      marksField,
      suggestField,
      EditorView.domEventHandlers({
        mousedown(event) {
          const hit = event.target instanceof Element ? event.target.closest('[data-sugg]') : null
          const id = hit?.getAttribute('data-sugg')
          if (id) pick.current?.(id)
          return false
        },
        blur(event, view) {
          /* Focus moving into the edit box (inside the editor) is not leaving it. */
          const to = event.relatedTarget
          if (to instanceof Node && view.dom.contains(to)) return false
          disarmed.current?.()
          return false
        },
      }),
      Prec.highest(
        keymap.of([
          {
            key: 'Enter',
            stopPropagation: true,
            run: () => armedKey.current?.('accept') ?? false,
          },
          {
            key: 'Escape',
            stopPropagation: true,
            run: () => armedKey.current?.('reject') ?? false,
          },
          {
            key: 'Mod-s',
            preventDefault: true,
            run: () => {
              save.current()
              return true
            },
          },
        ]),
      ),
      EditorView.updateListener.of((update: ViewUpdate) => {
        const kept = remembered.current
        if (kept && (update.docChanged || update.selectionSet)) kept.state.set(kept.key, update.state)
        if (update.docChanged && !update.transactions.some((tr) => tr.annotation(ExternalChange))) typedAt.current = Date.now()
        if (!update.selectionSet && !update.docChanged) return
        const main = update.state.selection.main
        select.current({ from: main.from, to: main.to })
      }),
    ],
    [],
  )

  /* A jump is applied once per nonce, by whichever comes second: the nonce
     changing, or the editor existing. The page opens another file and jumps in
     the same breath, and this component is then MOUNTING when the jump
     arrives — an effect alone would find no view and drop it. */
  const ownJumped = useRef(0)
  const jumped = landed ?? ownJumped
  const going = useRef(jump)
  going.current = jump
  const land = (view: EditorView | undefined) => {
    const to = going.current
    if (!to || !view || jumped.current === to.nonce) return
    jumped.current = to.nonce
    const length = view.state.doc.length
    const from = Math.min(to.from, length)
    const end = Math.min(Math.max(to.to, from), length)
    /* ONE scroll, CodeMirror's own (it scrolls the column round an embedded editor too), and only by as much
       as it takes: none when the place is in view. No second correction, no hold, no timer: what is drawn or
       measured later is the browser's scroll anchoring's to keep still. */
    const scroll = to.stay
      ? []
      : to.top === undefined
        ? [EditorView.scrollIntoView(EditorSelection.range(from, end), { y: 'nearest' })]
        : /* The row that STARTS at the offset (`assoc` 1): at a soft wrap the same offset is also the end of
             the row above. A negative margin is that many pixels of the row above the top. */
          [EditorView.scrollIntoView(EditorSelection.cursor(Math.min(to.top, length), 1), { y: 'start', yMargin: (embedded ? EMBED_TOP : 0) - Math.max(0, to.past ?? 0) })]
    view.dispatch({
      ...(to.keep ? {} : { selection: to.select ? { anchor: from, head: end } : { anchor: from } }),
      effects: scroll,
      scrollIntoView: false,
    })
    /* CodeMirror's own focus does not scroll. */
    if (to.focus) view.focus()
  }
  useEffect(() => {
    land(ref.current?.view)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jump?.nonce])

  /* After `value`: the decorations name offsets into the text now in the
     editor, and a mark set before the new text arrived would be clamped to the
     old one. `problems` is compared by content by the caller's memo. */
  useEffect(() => {
    const view = ref.current?.view
    if (!view) return
    view.dispatch({ effects: setMarks.of({ mark, problems }) })
  }, [mark, problems, value])

  /* The text changed from outside (the disk's version, a merge): put in as the
     SMALLEST change that makes the two equal, so the caret and the scroll stay
     where they are and what the person has typed is not replaced. Done before
     the wrapper's own whole-text replacement would be (a layout effect runs
     first), and not while the person is typing: the wrapper holds those back. */
  useLayoutEffect(() => {
    const view = ref.current?.view
    if (!view) return
    const now = view.state.doc.toString()
    if (now === value || Date.now() - typedAt.current < 500) return
    const room = Math.min(now.length, value.length)
    let a = 0
    while (a < room && now.charCodeAt(a) === value.charCodeAt(a)) a++
    if (a > 0 && now.charCodeAt(a - 1) >= 0xd800 && now.charCodeAt(a - 1) <= 0xdbff) a--
    let b = 0
    while (b < room - a && now.charCodeAt(now.length - 1 - b) === value.charCodeAt(value.length - 1 - b)) b++
    if (b > 0 && now.charCodeAt(now.length - b) >= 0xdc00 && now.charCodeAt(now.length - b) <= 0xdfff) b--
    view.dispatch({
      changes: { from: a, to: now.length - b, insert: value.slice(a, value.length - b) },
      annotations: [ExternalChange.of(true), Transaction.addToHistory.of(false)],
    })
  }, [value])

  /* Where the page can reach this editor to put text back as one undoable step. */
  useEffect(() => {
    const control = memory?.control
    if (!control || !memory) return
    const at = memory.key
    control.set(at, {
      replace(changes) {
        const view = ref.current?.view
        if (!view) return
        view.dispatch({ changes: changes.map((one) => ({ from: one.from, to: one.to, insert: one.insert })) })
      },
    })
    return () => {
      control.delete(at)
    }
  }, [memory?.control, memory?.key, embedded])

  /* Suggestions are decorations over the text, set after `value` for the same
     reason marks are, and mapped through typing by the editor itself — so a
     keystroke redraws nothing here and says nothing to the page. */
  const forDrafts = drafts ?? ownDrafts.current
  /** What the decorations are given: the list, and what a press on them does. */
  const suggesting = (view: EditorView, list: readonly InlineSuggestion[], draftsNow: Map<string, string>): Suggesting => ({
    list,
    drafts: draftsNow,
    close: (id) => closed.current?.(id),
    answer: (key, decision, confirm, reason, asFiled) => answered.current?.(key, decision, confirm, reason, asFiled),
    place: (id, by) => placing.current?.(id, by),
    edit: (id) => edited.current?.(id),
    draft: (id, text) => draftNow.current?.(id, text),
    why: (id, text) => whyNow.current?.(id, text),
    version: (key) => versionNow.current?.(key),
    stopEditing: () => stopped.current?.(),
    /* The caret is put where the words pressed are, and nothing scrolls: not this editor (`scrollIntoView`
       false; CodeMirror's focus does not scroll), not the column, not the PDF. */
    pick: (id, withCaret, on) => {
      if (withCaret) {
        const at = list.find((one) => one.id === id)
        let anchor = at ? at.from : null
        try {
          if (on && view.dom.contains(on)) anchor = view.posAtDOM(on)
        } catch {
          /* Not in the editor's own drawing: the passage's start. */
        }
        if (anchor !== null) view.dispatch({ selection: { anchor: Math.min(anchor, view.state.doc.length) }, scrollIntoView: false })
        view.focus()
      }
      pick.current?.(id)
    },
  })
  useEffect(() => {
    const view = ref.current?.view
    if (!view) return
    view.dispatch({ effects: setSuggestions.of(suggesting(view, suggestions ?? [], forDrafts)) })
  }, [suggestions, forDrafts, value])
  /* What the editor is to draw when it comes into being: an editor mounted
     with suggestions already in hand (a region scrolled into view) has no
     change of props to draw them on. */
  const drawn = useRef({ suggestions, forDrafts })
  drawn.current = { suggestions, forDrafts }

  return (
    <CodeMirror
      ref={ref}
      className={embedded ? 'source-editor source-editor-embedded' : 'source-editor h-full min-h-0'}
      /* The host's find bar searches the PDF; the source searches itself (its own ⌘F panel). See `pdf/finding.ts`. */
      data-kehikot-find-skip=""
      {...(embedded ? {} : { height: '100%' })}
      value={value}
      {...(restored ? { initialState: restored } : {})}
      theme={theme}
      extensions={extensions}
      onChange={onChange}
      onCreateEditor={(view) => {
        view.dispatch({
          effects: [
            setMarks.of({ mark, problems }),
            setSuggestions.of(suggesting(view, drawn.current.suggestions ?? [], drawn.current.forDrafts)),
          ],
        })
        /* Where the editor is scrolled to, as the offset at its top-left: a
           place in the text, which means the same at another width. Behind the
           other tab it has no height and is "at the top" — which is not where
           anybody put it, and is not said. */
        const report = () => {
          const box = scroller.getBoundingClientRect()
          if (box.height === 0) return
          if (embedded) {
            /* The column scrolls, not this editor: only the editor the column's
               top is inside says where, as the offset at that top. */
            const own = view.dom.getBoundingClientRect()
            if (own.top > box.top + 1 || own.bottom <= box.top) return
          }
          const lid = embedded ? EMBED_TOP : 0
          const top = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: box.top + lid + 1 }, false)
          const row = view.coordsAtPos(top, 1)
          scrolled.current?.(top, row ? Math.max(0, Math.round(box.top + lid - row.top)) : 0)
        }
        const scroller: HTMLElement = (embedded ? view.dom.closest<HTMLElement>('[data-source-column]') : null) ?? view.scrollDOM
        scroller.addEventListener('scroll', report, { passive: true })
        land(view)
      }}
      basicSetup={{
        /* Line numbers stay on: an engine's error is a line number, and so is
           everything SyncTeX says. Folding and completion are off — the first
           needs a parser this mode is not, the second would offer words. */
        lineNumbers: true,
        foldGutter: false,
        autocompletion: false,
        highlightActiveLine: true,
        highlightActiveLineGutter: true,
      }}
      aria-label="LaTeX source"
    />
  )
}
