import { EditorState, StateEffect } from '@codemirror/state'
import { WidgetType } from '@codemirror/view'
import { type ComponentType } from 'react'
import { DRAWN, diffClass, unseen } from './drawn.ts'


/**
 * The `.tex` file, in an editor.
 *
 * ## Why CodeMirror 6, and what was weighed
 *
 * The page needs four things of an editor: LaTeX that reads as LaTeX, a
 * selection it can be told about in character offsets, decorations it can draw
 * for somebody else's anchor and for the line an engine complained about, and
 * to behave in a container 220 pixels wide.
 *
 *  - **A `<textarea>`** costs nothing and gives none of the middle two: no
 *    highlighting, and no way to mark a range that is not the selection.
 *  - **Monaco** is the editor people mean by "like VS Code", and it is two to
 *    four megabytes with its workers, has no LaTeX grammar of its own, and was
 *    built for a window rather than a panel.
 *  - **CodeMirror 6** is around 150 kB gzipped with everything used here, is
 *    made of extensions so nothing unused ships, and is what the module that shows
 *    slides already edits its decks in — through the same
 *    `@uiw/react-codemirror` wrapper — so a person moving between the two
 *    panels meets one editor with one set of keys.
 *
 * The LaTeX highlighting is CodeMirror's port of the `stex` mode: a tokenizer,
 * not a parser. It colours commands, braces, maths and comments, and it does
 * not understand the document — which is fine, because understanding the
 * document is the engine's job and its verdict is drawn here as `problems`.
 *
 * ## The narrow prop set is on purpose
 *
 * The page's logic — caret to section, anchor to mark, error to line — is
 * tested with a plain textarea standing in for this component, because
 * CodeMirror does not lay out in a DOM that has no layout. So everything the
 * page needs crosses this boundary as plain numbers: offsets into `value`,
 * never a CodeMirror type.
 */
export interface EditorProps {
  value: string
  onChange(text: string): void
  /** The selection moved, or the text under it changed. Offsets into `value`; `from === to` is a caret. */
  onSelect(selection: { from: number; to: number }): void
  /** ⌘S / Ctrl-S. */
  onSave(): void
  /**
   * Go there, once per new `nonce`: put the caret (or, with `select`, the selection) on it and bring it into
   * view with ONE `scrollIntoView` of the editor's own, `y: 'nearest'` — nothing at all when it is in view.
   * With `keep`, only the scroll: the caret and selection are the person's. With `stay`, only the caret: the
   * view does not move. With `top`, that offset is put at the top instead (a place being put back), and with
   * `past` its row that many pixels above the top, as it was: see `onScrolled`.
   */
  jump: { from: number; to: number; nonce: number; select?: boolean; focus?: boolean; keep?: boolean; stay?: boolean; top?: number; past?: number } | null
  /**
   * The editor was scrolled: the offset now at its top, and how many pixels of
   * the row that offset is on are above the top. Never said by an editor that
   * is not laid out.
   *
   * The second number is what makes a place put back the SAME place. An offset
   * names a row, and a scroll rarely stops on a row's edge: put back by the
   * offset alone, the editor came back with that row whole — up to a row's
   * height short of where it had been, every time.
   */
  onScrolled?(top: number, past: number): void
  /** A range somebody ELSE pointed at — a note's anchor, a question's — drawn without touching the selection. */
  mark: { from: number; to: number } | null
  /**
   * Changes drawn IN the text, where they sit, as what differs (2.25.0): the
   * words that leave struck through where they stand, the words that come after
   * them, and the rest of the passage as it is. The document itself is never
   * touched: what it holds is marked, and what it does not is a widget. With
   * `after` the passage is the author's edit box instead, and with `clean` it
   * reads as suggested.
   */
  suggestions?: readonly InlineSuggestion[]
  /** The author's drafts of suggested text, by suggestion id: read when a field is drawn, written as it is typed. */
  drafts?: Map<string, string>
  /** The author typed in a suggestion's box: their words for it, as `drafts` holds them now. */
  onDraft?(id: string, text: string): void
  /** Put the edit box of a suggestion away. What was typed in it is kept. */
  onCloseBox?(id: string): void
  /** Accept change / Cancel change on a tag: answers THAT suggestion (its group, by stop key), not the current one. `confirm` is said by the second press that deletes a new file. */
  /** `asFiled`: Accept as the agent suggested it, without what the author typed. */
  onAnswerSuggestion?(key: string, decision: 'accept' | 'reject', confirm?: boolean, reason?: string, asFiled?: boolean): void
  /** Go to the next or previous place of the group this suggestion is in. */
  onPlace?(id: string, by: 1 | -1): void
  /** The author's caret went into a suggestion's edit box: that one is being edited. */
  onEditSuggestion?(id: string): void
  /** Show the next version of a passage that has several (two filers, or a suggestion and a change in the file). */
  onVersion?(key: string): void
  /** The author wrote (or changed) the reason on a tag: saved beside the change, by its id. */
  onWhy?(id: string, why: string): void
  /** The author pressed on a marked passage: it becomes the one answered. */
  onPickSuggestion?(id: string): void
  /**
   * Enter ('accept') or Escape ('reject') with the editor focused: true when
   * the page took it (an armed suggestion, the caret inside it), so the key is
   * consumed and nothing else handles it; false leaves it to the editor.
   */
  onArmedKey?(decision: 'accept' | 'reject'): boolean
  /** The editor lost focus: the keys above are not the person's to give. */
  onDisarm?(): void
  /** Escape in the author's edit box: stop editing, reject nothing. */
  onStopEditing?(): void
  /** One-based lines the engine complained about. */
  problems: readonly { line: number; severity: 'error' | 'warning'; message: string }[]
  theme: 'light' | 'dark'
  /**
   * One of several editors stacked in the continuous column (`source-column.tsx`):
   * it is as tall as its text and does not scroll itself; the column's scroller
   * does, and `onScrolled` is said while the top of THAT is inside this editor.
   */
  embedded?: boolean
  /**
   * Where the editor's last state is kept for the file, so that undo survives
   * the editor being unmounted (a region scrolled far away) and mounted again.
   * Kept in memory only; the page drops a file's entry when the disk's text
   * replaces the editor's.
   */
  memory?: { state: Map<string, EditorState>; key: string; control?: Map<string, EditorControl> }
  /** The nonce of the last jump this editor's file has landed, kept by the page: an editor mounted again does not land it twice. */
  landed?: { current: number }
}

/**
 * What the page may ask an open editor to do on its own behalf: put text back
 * as one undoable step (Cancel on a change that is already in the file), so
 * that the person's own history holds it and nothing is replaced under them.
 */
export interface EditorControl {
  /** All of these, in one transaction: one step of undo. Offsets into the text as it is now. */
  replace(changes: readonly { from: number; to: number; insert: string }[]): void
}

/** The height, in pixels, of the boundary label that lies over the top of the column: a row put at the top is put under it. */
export const EMBED_TOP = 16

export type Editor = ComponentType<EditorProps>

/** A suggestion as the editor draws it: offsets into `value`, never a CodeMirror type. */
export interface InlineSuggestion {
  id: string
  /** Shared by the members of a group, which are answered together. */
  key: string
  from: number
  to: number
  /** What would stand where `from..to` is. */
  replacement: string
  /** The author's edit box stands in its place. */
  after: boolean
  /** Shown as it would read, with nothing of what leaves. */
  clean?: boolean
  /** Its words cannot be edited: it was filed without the passage it quotes. */
  noEdit?: boolean
  current: boolean
  /** The person pressed on it: Enter accepts, Escape cancels, and the tag says so. */
  armed: boolean
  why: string
  revisions: number
  /** Members of its group (1 = not in one), and which of them this is, from 1. Every one has a tag: a place without buttons is a change that cannot be answered where it is read. */
  count: number
  place?: number
  tag: boolean
  editing: boolean
  /** This one, or another of its group, is being edited: Accept my version is offered beside Accept. */
  mine?: boolean
  /** What the agent proposed, to tell an adjusted draft from it. */
  proposed: string
  /**
   * What is being reviewed:
   *  - `staged`: an agent's suggestion; the file does not hold it yet. The
   *    passage is what the file holds, `replacement` what would stand there.
   *  - `disk`: a change already in the file. The passage is what the file
   *    holds now; `replacement` is what the baseline had there.
   *  - `new`: a whole new file (nothing is marked; the tag stands at the top).
   */
  kind: 'staged' | 'disk' | 'new'
  /** The quoted text changed since it was suggested: Accept is held back; Cancel is not. */
  held?: 'changed' | 'ambiguous'
  /** When a change on disk was found (ms), for the tag. */
  found: number
  /** Versions of one passage: how many, and which this is. Answering the item answers them all; Accept takes the one shown. */
  versions?: number
  version?: number
  /** The author changed the reason or the new text. */
  adjusted: boolean
  /** Whether the paper compiles with it, in words (`Check`). Absent when nothing is said of it. */
  check?: { state: string; says: string }
  /** Accept was pressed once on one the paper would not compile with: the next press accepts it anyway. */
  anyway?: boolean
  /** Lines are broken elsewhere and that is not drawn: beside what is, or it is all there is. Worked out as it is drawn. */
  wraps?: 'also' | 'only'
}

export type Suggesting = {
  list: readonly InlineSuggestion[]
  drafts: Map<string, string>
  close(id: string): void
  answer(key: string, decision: 'accept' | 'reject', confirm?: boolean, reason?: string, asFiled?: boolean): void
  /** Go to another place of the group, and: the edit box took the caret. */
  place?(id: string, by: 1 | -1): void
  edit?(id: string): void
  /** Tags whose Decline field is open, by suggestion id, with what is typed in it. */
  declining?: Map<string, string>
  draft(id: string, text: string): void
  why(id: string, text: string): void
  version(key: string): void
  stopEditing(): void
  /** A press on the proposed text shown in place: the caret goes where it was pressed (`on`, the drawn words), and it is armed. */
  pick(id: string, withCaret: boolean, on?: Node): void
}
export const setSuggestions = StateEffect.define<Suggesting>()

/** How long a reason for declining may be, as the server keeps it (`MAX_DECLINE_REASON`). */
export const DECLINE_REASON_MAX = 1000

/**
 * The open Decline fields, by suggestion id, with what is typed:
 * outside any one editor, so a tag drawn again (or an editor mounted again)
 * keeps the field open and its words.
 */
export const decliningNow = new Map<string, string>()

/** Whether the author's own words are to be had for this stop: one of its members is being edited, or was changed. */
export function hasMine(on: Suggesting, one: InlineSuggestion): boolean {
  return on.list.some((m) => m.key === one.key && m.kind === 'staged' && (m.mine === true || m.editing || (on.drafts.get(m.id) ?? m.proposed) !== m.proposed)) || one.mine === true || one.editing
}

/**
 * Whose words the buttons of a tag take. With the author's own to be had there
 * are two ways to accept and each says which it is; with none there is one.
 * Painted on the tags as they stand, since typing in the box rebuilds none.
 */
export function paintMine(tag: Element, mine: boolean): void {
  const own = tag.querySelector<HTMLElement>('[data-sugg-mine]')
  const accept = tag.querySelector<HTMLElement>('[data-sugg-answer="accept"]')
  if (!accept) return
  if (own) own.hidden = !mine
  const breaks = tag.getAttribute('data-sugg-check') === 'breaks'
  const anyway = breaks && tag.hasAttribute('data-sugg-anyway')
  /* What pressing it does, whole: the first press on one that stops the paper compiling accepts nothing. */
  const plain = own && mine ? 'Accept as suggested' : 'Accept change'
  const says = anyway ? 'Accept anyway' : breaks ? `${plain} (would not compile)` : plain
  const word = accept.querySelector('[data-sugg-word]')
  if (word) word.textContent = says
  const about = accept.getAttribute('data-sugg-about') ?? ''
  accept.setAttribute('aria-label', `${says}: ${about}`)
  if (!(accept as HTMLButtonElement).disabled) {
    const held = accept.getAttribute('data-sugg-title') ?? ''
    const note = tag.querySelector('[data-sugg-compiles]')?.textContent ?? ''
    accept.title = breaks ? `${note}${anyway ? '' : ' Pressing this asks once more.'}${held ? ` — ${held}` : ''}` : held
  }
  const key = accept.querySelector<HTMLElement>('kbd')
  if (key) key.hidden = own !== null && mine
}

/** Beside the buttons: whether the paper compiles with this. Painted on a tag as it stands, since it arrives while somebody may be writing in it. */
export function paintCheck(tag: Element, one: InlineSuggestion): void {
  if (one.check) tag.setAttribute('data-sugg-check', one.check.state)
  else tag.removeAttribute('data-sugg-check')
  tag.toggleAttribute('data-sugg-anyway', one.anyway === true)
  const note = tag.querySelector<HTMLElement>('[data-sugg-compiles]')
  if (!note) return
  note.hidden = !one.check
  note.textContent = one.check ? `${one.anyway ? 'Not accepted yet. ' : ''}${one.check.says}` : ''
}

/** The suggested words an author's draft was begun on, by suggestion id: what is suggested may be other words by now. */
const draftedOn = new Map<string, string>()

/** Keep the author's words for a suggestion that reads `suggested` while they type them. From its box here, and from the list's. */
export function keepDraft(drafts: Map<string, string>, id: string, text: string, suggested: string): void {
  if (!drafts.has(id)) draftedOn.set(id, suggested)
  drafts.set(id, text)
}

/**
 * The edit the caret has been put in, by suggestion id. Once per edit: a box is
 * drawn again whenever its line is (a click on another line does it), and one
 * that took the caret each time could not be clicked away from.
 */
let entered: string | null = null
function enter(id: string, area: HTMLElement): void {
  if (entered === id) return
  entered = id
  area.focus()
}

/** What a drawn box was made for, so that one drawn again for the same words keeps its box, its caret and its undo. */
const boxes = new WeakMap<HTMLElement, InlineSuggestion>()

export class ProposedWidget extends WidgetType {
  constructor(
    readonly one: InlineSuggestion,
    readonly on: Suggesting,
    /** The author's edit box, or only the words. */
    readonly box: boolean,
  ) {
    super()
  }
  eq(other: ProposedWidget): boolean {
    return (
      other.one.id === this.one.id &&
      other.one.replacement === this.one.replacement &&
      other.one.editing === this.one.editing &&
      other.one.current === this.one.current &&
      other.one.kind === this.one.kind &&
      other.box === this.box
    )
  }
  /* Going into or out of editing is not another box: the one there keeps what is typed in it. */
  updateDOM(dom: HTMLElement): boolean {
    const had = boxes.get(dom)
    const { one } = this
    if (!had || had.id !== one.id || had.key !== one.key || had.replacement !== one.replacement || had.current !== one.current || had.kind !== one.kind || had.held !== one.held || this.box !== dom.hasAttribute('data-sugg-box')) return false
    boxes.set(dom, one)
    if (one.editing && !had.editing) {
      queueMicrotask(() => {
        const area = dom.isConnected ? dom.querySelector('textarea') : null
        if (area) enter(one.id, area)
      })
    }
    return true
  }
  toDOM(): HTMLElement {
    const { one, on } = this
    const span = document.createElement('span')
    boxes.set(span, one)
    span.className = `cm-sugg-after${one.current ? ' cm-sugg-current' : ''}`
    span.setAttribute('data-sugg', one.id)
    span.setAttribute('data-sugg-after', '')
    /* The editor ignores events from a widget (`ignoreEvent`), so its own
       mousedown handler never sees a press here: the widget says it itself. A
       press in the edit box leaves the box its focus. */
    span.addEventListener('mousedown', (event) => {
      const inBox = event.target instanceof Element && event.target.closest('textarea') !== null
      if (!inBox) event.preventDefault()
      on.pick(one.id, !inBox, span)
    })
    /* Read clean, the words are only shown. The box is a live field: typing in
       it changes what Accept will apply. */
    if (!this.box) {
      span.textContent = one.replacement
      return span
    }
    span.setAttribute('data-sugg-box', '')
    const area = document.createElement('textarea')
    area.className = 'cm-sugg-edit'
    area.setAttribute('aria-label', 'Proposed text, editable')
    area.setAttribute('data-sugg-edit', one.id)
    area.value = on.drafts.get(one.id) ?? one.replacement
    area.rows = Math.min(10, Math.max(1, area.value.split('\n').length))
    area.addEventListener('input', () => {
      keepDraft(on.drafts, one.id, area.value, one.replacement)
      on.draft(one.id, area.value)
      for (const mark of area.ownerDocument.querySelectorAll<HTMLElement>(`[data-sugg-tag="${CSS.escape(one.id)}"] .cm-sugg-adj`)) {
        mark.hidden = area.value === one.proposed && !one.adjusted
      }
      const now = boxes.get(span) ?? one
      for (const tag of area.ownerDocument.querySelectorAll(`[data-sugg-key="${CSS.escape(one.key)}"]`)) paintMine(tag, hasMine(on, now))
    })
    area.addEventListener('focus', () => on.edit?.(one.id))
    span.append(area)
    /* The agent revised it while the author's own words are in the box: Accept as suggested takes these, so these are shown. */
    if (on.drafts.has(one.id) && draftedOn.get(one.id) !== undefined && draftedOn.get(one.id) !== one.replacement) {
      const newer = document.createElement('span')
      newer.className = 'cm-sugg-newer'
      newer.setAttribute('data-sugg-newer', one.id)
      const says = document.createElement('span')
      says.className = 'cm-sugg-note'
      says.textContent = 'The suggestion changed while you edited it. It now reads:'
      const words = document.createElement('span')
      words.className = 'cm-sugg-newer-text'
      words.textContent = one.replacement || '(nothing: it deletes the passage)'
      newer.append(says, words)
      span.append(newer)
    }
    const grow = () => {
      area.style.height = 'auto'
      area.style.height = `${area.scrollHeight + 2}px`
    }
    area.addEventListener('input', grow)
    /* A text field: Enter is a newline. Cmd/Ctrl+Enter accepts the edited text;
       Escape leaves the field and rejects nothing. */
    area.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault()
        event.stopPropagation()
        on.answer(one.key, 'accept')
      } else if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        on.stopEditing()
        area.blur()
      }
    })
    queueMicrotask(() => {
      if (!area.isConnected) return
      grow()
      if (one.editing) enter(one.id, area)
    })
    return span
  }
  ignoreEvent(): boolean {
    return true
  }
}

/**
 * Words the document does not hold, where they were or would be: what a
 * suggestion adds, and what is gone from a file. `del` and `ins`, so that it is
 * not the colour alone that says which, to an eye or to a screen reader.
 */
export class WordsWidget extends WidgetType {
  constructor(
    readonly one: InlineSuggestion,
    readonly on: Suggesting,
    readonly text: string,
    readonly how: 'gone' | 'come',
    /** What it is put beside, with nothing between them in the text: old and new are still two things to read. */
    readonly beside = false,
  ) {
    super()
  }
  eq(other: WordsWidget): boolean {
    return other.beside === this.beside && other.one.id === this.one.id && other.one.current === this.one.current && other.text === this.text && other.how === this.how
  }
  /* Drawn in a line, and as tall as the lines it has: what the editor guesses with until it has measured. */
  get lineBreaks(): number {
    return unseen(this.text) ? 0 : this.text.split('\n').length - 1
  }
  toDOM(): HTMLElement {
    const { one, on, text, how } = this
    const el = document.createElement(DRAWN[how].tag)
    el.className = diffClass(how, this.beside, one.current)
    el.setAttribute('data-sugg', one.id)
    el.setAttribute(`data-sugg-${how}`, one.id)
    el.setAttribute('aria-roledescription', DRAWN[how].says)
    el.textContent = unseen(text) || text
    /* As in `ProposedWidget`: a press here is a press on the passage. */
    el.addEventListener('mousedown', (event) => {
      event.preventDefault()
      on.pick(one.id, true, el)
    })
    return el
  }
  ignoreEvent(): boolean {
    return true
  }
}

export function resetEntry(on: Suggesting) {
  if (on.list.some((one) => one.id === entered && !one.editing)) entered = null
}
