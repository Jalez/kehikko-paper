import { StreamLanguage } from '@codemirror/language'
import { stex } from '@codemirror/legacy-modes/mode/stex'
import { historyField } from '@codemirror/commands'
import { EditorSelection, EditorState, Prec, StateEffect, StateField, Transaction, type Extension, type Range, type Text } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import CodeMirror, { ExternalChange, type ReactCodeMirrorRef } from '@uiw/react-codemirror'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from 'react'

import { rewrapped, surroundings } from '../../latex/changes.ts'
import { DRAWN, diffClass, piecesOf, segmentsOf, unseen } from './drawn.ts'
import { glide, leastScroll } from '../lib/scroll.ts'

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
  /** Go there, once per new `nonce`: scroll it into view and put the caret (or, with `select`, the selection) on it. */
  /** With `keep`, only scroll there: the caret and selection are the person's and stay where they put them. */
  /** With `top`, that offset is put at the top of the editor instead of the range in its middle: a place being put back. */
  /** And with `past`, the row it is on is put that many pixels above the top, as it was: see `onScrolled`. */
  /** With `smooth`, a move it takes is one short glide (none under reduced motion). However it goes, it is by the least distance: a place in sight is not scrolled to. */
  jump: { from: number; to: number; nonce: number; select?: boolean; focus?: boolean; keep?: boolean; top?: number; past?: number; smooth?: boolean } | null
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
  /** Text or changes from outside are about to be drawn in it. */
  onRedraw?(): void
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
  /** Keep the row that is at the top of what is in sight where it is, for a moment, whatever comes or goes above it. Nothing when the top is in another editor, or none of it is in sight. */
  hold(): void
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

type Suggesting = {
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
  /** A press on the proposed text shown in place: the caret goes into the passage, and it is armed. */
  pick(id: string, withCaret: boolean): void
}
const setSuggestions = StateEffect.define<Suggesting>()

/** How long a reason for declining may be, as the server keeps it (`MAX_DECLINE_REASON`). */
export const DECLINE_REASON_MAX = 1000

/**
 * The open Decline fields, by suggestion id, with what is typed:
 * outside any one editor, so a tag drawn again (or an editor mounted again)
 * keeps the field open and its words.
 */
const decliningNow = new Map<string, string>()

/** Whether the author's own words are to be had for this stop: one of its members is being edited, or was changed. */
function hasMine(on: Suggesting, one: InlineSuggestion): boolean {
  return on.list.some((m) => m.key === one.key && m.kind === 'staged' && (m.mine === true || m.editing || (on.drafts.get(m.id) ?? m.proposed) !== m.proposed)) || one.mine === true || one.editing
}

/**
 * Whose words the buttons of a tag take. With the author's own to be had there
 * are two ways to accept and each says which it is; with none there is one.
 * Painted on the tags as they stand, since typing in the box rebuilds none.
 */
function paintMine(tag: Element, mine: boolean): void {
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
function paintCheck(tag: Element, one: InlineSuggestion): void {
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

class ProposedWidget extends WidgetType {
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
      on.pick(one.id, !inBox)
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
class WordsWidget extends WidgetType {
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
      on.pick(one.id, true)
    })
    return el
  }
  ignoreEvent(): boolean {
    return true
  }
}

/** The tag whose Accept had the focus when it was about to be drawn anew. */
let refocus: string | null = null

export class TagWidget extends WidgetType {
  constructor(
    readonly one: InlineSuggestion,
    readonly on: Suggesting,
    /** The one at the start of a passage too long for its end to be in sight: the buttons and nothing else. */
    readonly start = false,
  ) {
    super()
  }
  eq(other: TagWidget): boolean {
    const a = this.one
    const b = other.one
    return (
      this.start === other.start && a.place === b.place && a.mine === b.mine && a.key === b.key &&
      a.check?.state === b.check?.state && a.check?.says === b.check?.says && a.anyway === b.anyway &&
      a.id === b.id && a.after === b.after && a.current === b.current && a.armed === b.armed && a.why === b.why &&
      a.revisions === b.revisions && a.count === b.count && a.editing === b.editing && a.held === b.held &&
      a.adjusted === b.adjusted && a.kind === b.kind && a.found === b.found && a.versions === b.versions && a.version === b.version &&
      a.noEdit === b.noEdit && a.wraps === b.wraps
    )
  }
  /* A tag whose reason changed is patched, not rebuilt: a field the person is
     typing in must not be replaced under their hands by their own save. */
  updateDOM(dom: HTMLElement): boolean {
    const kept = this.patched(dom)
    /* Drawn anew under a key press on Accept (which asks for a second one): the new button has the focus. */
    const at = document.activeElement
    refocus = !kept && at instanceof HTMLElement && at.matches('[data-sugg-answer="accept"]') && dom.contains(at) ? `${this.one.id}|${this.start}` : null
    return kept
  }
  private patched(dom: HTMLElement): boolean {
    /* Only whether it compiles is news: said on the tag as it stands, whatever is open in it. */
    if (dom.getAttribute('data-sugg-rest') === this.rest()) {
      paintCheck(dom, this.one)
      paintMine(dom, hasMine(this.on, this.one))
      return true
    }
    const field = dom.querySelector<HTMLInputElement>('input.cm-sugg-why-edit')
    const here = this.one
    if (!field || dom.getAttribute('data-sugg-tag') !== here.id) return false
    if (dom.classList.contains('cm-sugg-armed') !== here.armed || dom.classList.contains('cm-sugg-current') !== here.current) return false
    const anew = dom.getAttribute('data-sugg-state') !== this.state()
    if (anew) return false
    if (document.activeElement !== field && field.value !== here.why) field.value = here.why
    paintCheck(dom, here)
    paintMine(dom, hasMine(this.on, here))
    return true
  }
  /** Everything a tag is drawn from but whether it compiles. */
  private rest(): string {
    const { check: _check, anyway: _anyway, from: _from, to: _to, ...rest } = this.one
    return JSON.stringify([this.start, rest])
  }
  private state(): string {
    const { one } = this
    return `${one.after}|${one.held ?? ''}|${one.adjusted}|${one.count}|${one.place ?? ''}|${one.revisions}|${one.kind}|${one.editing}|${one.mine ?? ''}|${one.key}|${this.start}`
  }
  toDOM(): HTMLElement {
    const { one, on, start } = this
    const again = refocus === `${one.id}|${start}`
    refocus = null
    const openKey = start ? `${one.id}\0start` : one.id
    const tag = document.createElement('span')
    tag.className = `cm-sugg-tag${one.current ? ' cm-sugg-current' : ''}${one.armed ? ' cm-sugg-armed' : ''}`
    tag.setAttribute('data-sugg-tag', one.id)
    tag.setAttribute('data-sugg-key', one.key)
    tag.setAttribute('data-sugg-kind', one.kind)
    tag.setAttribute('data-sugg-state', this.state())
    tag.setAttribute('data-sugg-rest', this.rest())
    const controls = document.createElement('span')
    controls.className = 'cm-sugg-controls'
    /* The author's own words for it, in a box in its place. A change already in the file is edited where it stands. */
    if (one.kind === 'staged' && !one.held && !one.noEdit) {
      const edit = document.createElement('button')
      edit.type = 'button'
      edit.className = 'cm-sugg-toggle'
      edit.setAttribute('data-sugg-open', one.id)
      edit.textContent = one.after ? 'Close' : 'Edit'
      edit.title = one.after ? 'Close the box: what was typed is kept' : 'Edit the new text before you accept it'
      edit.setAttribute('aria-label', `${one.after ? 'Close the box' : 'Edit'}: ${(one.why.trim().split(/\s+/).slice(0, 6).join(' ') || 'change').slice(0, 60)}`)
      edit.setAttribute('aria-pressed', String(one.after))
      edit.addEventListener('mousedown', (event) => event.preventDefault())
      edit.addEventListener('click', () => (one.after ? on.close(one.id) : on.edit?.(one.id)))
      controls.append(edit)
    }
    if ((one.versions ?? 0) > 1) {
      const other = document.createElement('button')
      other.type = 'button'
      other.className = 'cm-sugg-toggle cm-sugg-version'
      other.setAttribute('data-sugg-version', '')
      other.textContent = `Other version \u00b7 ${one.version ?? 1} of ${one.versions}`
      other.title = 'Several versions are about these words: Accept takes the one shown and the others go with it; Cancel cancels them all'
      other.addEventListener('mousedown', (event) => event.preventDefault())
      other.addEventListener('click', () => on.version(one.key))
      controls.append(other)
    }
    tag.append(controls)
    /* Answering THIS change (its group as one): the same function the
       header's Accept and Reject run, so there is one code path. The words
       carry the meaning; the colour only agrees with them. */
    const about = (one.why.trim().split(/\s+/).slice(0, 6).join(' ') || 'change').slice(0, 60)
    const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
    const mineNow = hasMine(on, one)
    const hint = (decision: 'accept' | 'reject') => {
      if (one.editing || one.mine) {
        if (decision !== 'accept') return null
        return mac ? { label: '\u2318\u23CE', name: 'Cmd+Enter', aria: 'Meta+Enter' } : { label: 'Ctrl+\u23CE', name: 'Ctrl+Enter', aria: 'Control+Enter' }
      }
      if (!one.armed) return null
      return decision === 'accept' ? { label: '\u23CE', name: 'Enter', aria: 'Enter' } : { label: 'Esc', name: 'Escape', aria: 'Escape' }
    }
    /*
     * Declining an agent's suggestion asks why, right here (#72): the first press on Decline opens a
     * field under this tag, beside the diff it is about, with the caret in it. Nothing has to be
     * written: Enter on the empty field, or Decline pressed again, declines without a reason; with
     * words, they are kept with the decision for the agent to read. Escape (or Back) closes the field
     * and declines nothing. A change found in the file is not an agent's, so its Cancel change stays
     * one press with no field. Text only.
     */
    const asksWhy = one.kind === 'staged'
    const open = on.declining ?? decliningNow
    let declineForm: HTMLElement | null = null
    let declineButton: HTMLButtonElement | null = null
    const field = document.createElement('input')
    const decline = () => {
      const reason = field.value.trim().slice(0, DECLINE_REASON_MAX)
      open.delete(openKey)
      on.answer(one.key, 'reject', undefined, reason || undefined)
    }
    const showWhy = (yes: boolean) => {
      if (!declineForm) return
      declineForm.hidden = !yes
      declineButton?.setAttribute('aria-expanded', String(yes))
      if (yes) {
        if (!open.has(openKey)) open.set(openKey, field.value)
        queueMicrotask(() => field.isConnected && field.focus())
      } else open.delete(openKey)
    }
    let deleting = false
    const answer = (decision: 'accept' | 'reject', cls: string, icon: string, word: string) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = `cm-sugg-toggle cm-sugg-answer ${cls}`
      button.setAttribute('data-sugg-answer', decision)
      button.setAttribute('aria-label', `${word}: ${about}`)
      button.setAttribute('data-sugg-about', about)
      const glyph = document.createElement('span')
      glyph.setAttribute('aria-hidden', 'true')
      glyph.className = 'cm-sugg-glyph'
      glyph.textContent = icon
      const label = document.createElement('span')
      label.setAttribute('data-sugg-word', '')
      label.textContent = word
      button.append(glyph, label)
      if (decision === 'accept' && one.held) {
        button.disabled = true
        button.title = 'Held back: the text this was about changed since it was suggested'
      }
      /* The key, only where it would work: armed (Enter / Escape), or editing
         (Cmd/Ctrl+Enter accepts the edit; Escape there is not Cancel change). */
      const cap = button.disabled || (decision === 'accept' && one.mine) ? null : hint(decision)
      if (cap) {
        const kbd = document.createElement('kbd')
        kbd.className = 'cm-sugg-key'
        kbd.setAttribute('aria-hidden', 'true')
        kbd.textContent = cap.label
        button.append(kbd)
        button.title = `${word} \u2014 ${cap.name}`
        button.setAttribute('aria-keyshortcuts', cap.aria)
      } else if (decision === 'reject' && asksWhy) {
        button.title = 'Decline this change: say why if you like, the agent that suggested it can read it'
      }
      if (decision === 'reject' && asksWhy) {
        declineButton = button
        button.setAttribute('aria-expanded', String(open.has(openKey)))
      }
      if (one.count > 1) button.title = `${button.title || word} \u2014 all ${one.count} places together`
      button.setAttribute('data-sugg-title', button.title)
      button.addEventListener('mousedown', (event) => event.preventDefault())
      button.addEventListener('click', () => {
        /* A new file is deleted by Cancel, and only on a second, explicit press. */
        if (decision === 'reject' && one.kind === 'new') {
          if (!deleting) {
            deleting = true
            label.textContent = 'Delete this file? Press again'
            button.setAttribute('data-sugg-confirm', '')
            return
          }
          on.answer(one.key, decision, true)
          return
        }
        /* The first press asks why; the second declines, with whatever was written. */
        if (decision === 'reject' && asksWhy && declineForm?.hidden) {
          showWhy(true)
          return
        }
        if (decision === 'reject' && asksWhy) {
          decline()
          return
        }
        /* With words of the author's own beside it, this one says whose it takes: the agent's. */
        if (decision === 'accept' && asksWhy && hasMine(on, one)) on.answer(one.key, decision, undefined, undefined, true)
        else on.answer(one.key, decision)
      })
      controls.append(button)
    }
    answer('accept', 'cm-sugg-accept', '\u2713', 'Accept change')
    /* Beside Accept and never in its place (#90): what the author typed, taken only by the button that says so. */
    if (asksWhy && !one.held) {
      const own = document.createElement('button')
      own.type = 'button'
      own.className = 'cm-sugg-toggle cm-sugg-answer cm-sugg-accept'
      own.setAttribute('data-sugg-mine', '')
      own.setAttribute('aria-label', `Accept my version: ${about}`)
      own.title = 'Accept the text as you edited it'
      const glyph = document.createElement('span')
      glyph.setAttribute('aria-hidden', 'true')
      glyph.className = 'cm-sugg-glyph'
      glyph.textContent = '\u270E'
      own.append(glyph, 'Accept my version')
      const cap = hint('accept')
      if (cap) {
        const kbd = document.createElement('kbd')
        kbd.className = 'cm-sugg-key'
        kbd.setAttribute('aria-hidden', 'true')
        kbd.textContent = cap.label
        own.append(kbd)
        own.title = `Accept my version \u2014 ${cap.name}`
        own.setAttribute('aria-keyshortcuts', cap.aria)
      }
      own.addEventListener('mousedown', (event) => event.preventDefault())
      own.addEventListener('click', () => on.answer(one.key, 'accept'))
      controls.append(own)
    }
    if (asksWhy) {
      const form = document.createElement('span')
      form.className = 'cm-sugg-decline'
      form.setAttribute('data-sugg-decline', one.id)
      form.hidden = !open.has(openKey)
      field.type = 'text'
      field.className = 'cm-sugg-why cm-sugg-decline-why'
      field.placeholder = 'Why? (optional) \u2014 Enter declines'
      field.maxLength = DECLINE_REASON_MAX
      field.value = open.get(openKey) ?? ''
      field.setAttribute('aria-label', 'Why decline this change? (optional; Enter declines)')
      field.setAttribute('data-sugg-decline-why', one.id)
      const submit = document.createElement('button')
      submit.type = 'button'
      submit.className = 'cm-sugg-toggle cm-sugg-answer cm-sugg-cancel'
      submit.setAttribute('data-sugg-decline-submit', '')
      const said = () => (submit.textContent = field.value.trim() ? 'Decline with reason' : 'Decline')
      said()
      const back = document.createElement('button')
      back.type = 'button'
      back.className = 'cm-sugg-toggle'
      back.setAttribute('data-sugg-decline-cancel', '')
      back.textContent = 'Back'
      back.title = 'Close this and decline nothing \u2014 Escape'
      submit.addEventListener('mousedown', (event) => event.preventDefault())
      submit.addEventListener('click', decline)
      back.addEventListener('mousedown', (event) => event.preventDefault())
      back.addEventListener('click', () => {
        showWhy(false)
        declineButton?.focus()
      })
      field.addEventListener('input', () => {
        open.set(openKey, field.value)
        said()
      })
      field.addEventListener('mousedown', (event) => event.stopPropagation())
      field.addEventListener('keydown', (event) => {
        event.stopPropagation()
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault()
          decline()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          showWhy(false)
          declineButton?.focus()
        }
      })
      form.append(field, submit, back)
      declineForm = form
    }
    answer('reject', 'cm-sugg-cancel', '\u2715', asksWhy ? 'Decline' : 'Cancel change')
    if (declineForm && !declineForm.hidden) queueMicrotask(() => field.isConnected && document.activeElement !== field && field.focus())
    const compiles = document.createElement('span')
    compiles.className = 'cm-sugg-note cm-sugg-compiles'
    compiles.setAttribute('data-sugg-compiles', '')
    tag.append(compiles)
    paintCheck(tag, one)
    const note = (cls: string, text: string, hidden = false) => {
      const el = document.createElement('span')
      el.className = `cm-sugg-note ${cls}`
      el.textContent = text
      el.hidden = hidden
      tag.append(el)
    }
    if (one.kind === 'disk') {
      const when = new Date(one.found)
      const time = Number.isNaN(when.getTime()) ? '' : ` \u00b7 ${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
      note('cm-sugg-disk', `changed on disk${time}`)
    } else if (one.kind === 'new') note('cm-sugg-disk', 'new file')
    if (one.wraps) note('cm-sugg-wraps', one.wraps === 'only' ? 'only where the lines are broken changes' : 'its lines are broken elsewhere too')
    if (one.held) {
      note('cm-sugg-held', one.held === 'ambiguous' ? 'the text now appears more than once' : 'the text changed since this was suggested')
    }
    /* A group is answered as one and read in several places: which one this is, and the way to the others. */
    if (one.count > 1) {
      const places = document.createElement('span')
      places.className = 'cm-sugg-places'
      const says = document.createElement('span')
      says.className = 'cm-sugg-note cm-sugg-group'
      says.textContent = `${one.count} changes \u00b7 place ${one.place ?? 1} of ${one.count}`
      places.append(says)
      tag.append(places)
      for (const [by, word, glyph] of [[-1, 'prev', '\u2039'], [1, 'next', '\u203a']] as const) {
        const to = document.createElement('button')
        to.type = 'button'
        to.className = 'cm-sugg-toggle cm-sugg-place'
        to.setAttribute('data-sugg-place', word)
        to.textContent = glyph
        to.title = by === 1 ? 'Next place of this change' : 'Previous place of this change'
        to.setAttribute('aria-label', to.title)
        to.addEventListener('mousedown', (event) => event.preventDefault())
        to.addEventListener('click', () => on.place?.(one.id, by))
        places.append(to)
      }
    }
    if (start) {
      paintMine(tag, mineNow)
      if (declineForm) tag.append(declineForm)
      return tag
    }
    if ((one.versions ?? 0) > 1) note('cm-sugg-group', `${one.versions} versions of these words`)
    if (one.revisions) note('cm-sugg-revised', one.revisions > 1 ? `revised ${one.revisions}\u00d7` : 'revised')
    const drafted = on.drafts.get(one.id)
    note('cm-sugg-adj', 'adjusted', !(one.adjusted || (drafted !== undefined && drafted !== one.proposed)))
    /* The reason. Where the person is (the tag that is current, armed, or
       showing the new reading) it is a field they can write in; elsewhere it
       is just the words, so a long paper is not a column of input boxes. */
    if (one.current || one.armed || one.after) {
      const field = document.createElement('input')
      field.type = 'text'
      field.className = 'cm-sugg-why cm-sugg-why-edit'
      field.placeholder = 'Why?'
      field.value = one.why
      field.setAttribute('aria-label', 'Why this change')
      field.setAttribute('data-sugg-why', one.id)
      field.maxLength = 240
      const size = () => {
        field.style.width = `${Math.min(36, Math.max(6, field.value.length + 2))}ch`
      }
      size()
      let timer: ReturnType<typeof setTimeout> | null = null
      field.addEventListener('input', () => {
        size()
        if (timer) clearTimeout(timer)
        timer = setTimeout(() => on.why(one.id, field.value), 500)
      })
      field.addEventListener('blur', () => {
        if (timer) {
          clearTimeout(timer)
          timer = null
          on.why(one.id, field.value)
        }
      })
      field.addEventListener('keydown', (event) => {
        event.stopPropagation()
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault()
          field.blur()
        }
      })
      field.addEventListener('mousedown', (event) => event.stopPropagation())
      tag.append(field)
    } else if (one.why) {
      const why = document.createElement('span')
      why.className = 'cm-sugg-why'
      why.textContent = one.why
      tag.append(why)
    }
    /* Under everything else on the tag: a line of its own. */
    if (declineForm) tag.append(declineForm)
    paintMine(tag, mineNow)
    if (again) queueMicrotask(() => tag.isConnected && tag.querySelector<HTMLElement>('[data-sugg-answer="accept"]')?.focus())
    return tag
  }
  ignoreEvent(): boolean {
    return true
  }
}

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
  if (on.list.some((one) => one.id === entered && !one.editing)) entered = null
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

/**
 * Keep a place put back where it was put until the layout under it has settled.
 *
 * ## Why one scroll is not enough
 *
 * An editor draws the lines near the viewport and ESTIMATES the height of the
 * rest, so where an offset is on the page is only a guess until the lines
 * above it have been drawn and measured. A place put back with one scroll lands
 * where the estimate said, and then the lines come into view, are measured, and
 * everything below them moves — by a few lines, or by thousands of pixels in a
 * long chapter. So after the scroll the place is asked for again each frame:
 * where is that offset NOW, and how far is it from where it was meant to be?
 * — and the difference is scrolled away, until it has stayed under a pixel for
 * a moment. Anything the person does to the scroll (wheel, touch, a key, a
 * press) ends it at once: it is theirs again.
 */
let releaseHold: (() => void) | null = null

function holdPlace(view: EditorView, place: number | (() => number), margin: number | 'nearest', column: boolean, until = 12_000, gliding = false): () => void {
  /* One place is held at a time: going anywhere else (another jump lands) lets go of this one. */
  releaseHold?.()
  const scroller: HTMLElement = (column ? view.dom.closest<HTMLElement>('[data-source-column]') : null) ?? view.scrollDOM
  /* A jump that scrolls smoothly is let finish its glide before it is held:
     correcting it on every frame of the glide would make it a lurch. */
  const glide = gliding || (typeof getComputedStyle === 'function' && getComputedStyle(scroller).scrollBehavior === 'smooth') ? 950 : 0
  let stopped = false
  const stop = () => {
    if (releaseHold === stop) releaseHold = null
    stopped = true
    for (const name of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) scroller.removeEventListener(name, stop)
  }
  for (const name of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) scroller.addEventListener(name, stop, { passive: true })
  releaseHold = stop
  const started = performance.now()
  /** With 'nearest': where the place came to rest in the scroller, once it was brought into sight. */
  let pinned: number | null = null
  const step = () => {
    if (stopped || !view.dom.isConnected) return stop()
    if (performance.now() - started >= glide) {
      const offset = typeof place === 'number' ? place : Math.min(place(), view.state.doc.length)
      const row = view.coordsAtPos(offset, 1)
      const box = scroller.getBoundingClientRect()
      if (row && box.height > 0) {
        /* A place gone to is brought into sight by the least it takes (`leastScroll`), never pulled to the
           middle; and from then on held where that left it, so what is measured or redrawn above it does not
           push it about. */
        if (margin === 'nearest' && pinned === null) {
          const delta = leastScroll(box.top + (column ? EMBED_TOP : 0), box.bottom, row.top, row.bottom, IN_SIGHT_PX)
          if (Math.abs(delta) > 1) scroller.scrollBy({ top: delta, behavior: 'instant' })
          pinned = row.top - delta - box.top
        } else {
          const delta = row.top - (box.top + (margin === 'nearest' ? pinned! : margin))
          if (Math.abs(delta) > 1) scroller.scrollBy({ top: delta, behavior: 'instant' })
        }
      } else if (!row) {
        /* Not drawn — the layout moved it out of what the editor renders: asked for again, by the least distance. */
        view.dispatch({ effects: EditorView.scrollIntoView(offset, { y: 'nearest', yMargin: IN_SIGHT_PX }) })
      }
    }
    /* Held for as long as the layout may still be moving — a long chapter measures itself as it is looked at — and let go the moment the person does anything. */
    if (performance.now() - started > until) return stop()
    requestAnimationFrame(step)
  }
  requestAnimationFrame(step)
  return stop
}

/** How far inside an edge of the editor a place has to be to count as in sight. */
const IN_SIGHT_PX = 24

/**
 * Bring an offset into sight for a jump the person asked for, by the least
 * distance (`leastScroll`): nothing when it is in sight already, else one move
 * that puts it just inside the nearer edge — a short glide when `smooth`,
 * unless the person asked for reduced motion. Never centred, never by way of
 * anywhere else. An editor that is not laid out is not scrolled.
 */
function bringIntoSight(view: EditorView, from: number, end: number, column: boolean, smooth: boolean): void {
  const scroller: HTMLElement = (column ? view.dom.closest<HTMLElement>('[data-source-column]') : null) ?? view.scrollDOM
  const box = scroller.getBoundingClientRect()
  if (box.height <= 0) return
  const first = view.coordsAtPos(from, 1)
  if (!first) {
    view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.range(from, end), { y: 'nearest', yMargin: IN_SIGHT_PX }) })
    return
  }
  const last = end > from ? view.coordsAtPos(end, -1) : null
  const delta = leastScroll(box.top + (column ? EMBED_TOP : 0), box.bottom, first.top, Math.max(first.bottom, last?.bottom ?? first.bottom), IN_SIGHT_PX)
  if (delta !== 0) scroller.scrollBy({ top: delta, behavior: smooth ? glide() : 'instant' })
}

/** How long a row is kept where it is after something was drawn round it: an editor measures what it drew a frame or two later. */
const STILL_MS = 800

export function SourceEditor({ value, onChange, onSelect, onSave, jump, onScrolled, mark, problems, theme, suggestions, drafts, onDraft, onRedraw, onCloseBox, onAnswerSuggestion, onWhy, onVersion, onPickSuggestion, onPlace, onEditSuggestion, onArmedKey, onDisarm, onStopEditing, embedded, landed, memory }: EditorProps) {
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
  const redrawn = useRef(onRedraw)
  redrawn.current = onRedraw
  /* The row kept where it is (`hold`), as an offset that follows the text, and what lets go of it. */
  const still = useRef<{ offset: number; margin: number; stop: () => void } | null>(null)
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
        if (update.docChanged && still.current) still.current.offset = update.changes.mapPos(still.current.offset, 1)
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
    /* Going somewhere lets go of any place being held. */
    releaseHold?.()
    const length = view.state.doc.length
    const from = Math.min(to.from, length)
    const end = Math.min(Math.max(to.to, from), length)
    view.dispatch({
      ...(to.keep ? {} : { selection: to.select ? { anchor: from, head: end } : { anchor: from } }),
      /* The row that STARTS at the offset (`assoc` 1): at a soft wrap the same offset is also the end of
         the row above. A negative margin is that many pixels of the row above the top. */
      ...(to.top === undefined ? {} : { effects: EditorView.scrollIntoView(EditorSelection.cursor(Math.min(to.top, length), 1), { y: 'start', yMargin: (embedded ? EMBED_TOP : 0) - Math.max(0, to.past ?? 0) }) }),
      /* The caret put on it is no reason for the editor to scroll by its own rule: how far it moves is `bringIntoSight`'s. */
      scrollIntoView: false,
    })
    /* CodeMirror's own focus does not scroll. */
    if (to.focus) view.focus()
    if (to.top !== undefined) holdPlace(view, Math.min(to.top, length), (embedded ? EMBED_TOP : 0) - Math.max(0, to.past ?? 0), embedded === true)
    else {
      bringIntoSight(view, from, end, embedded === true, to.smooth === true)
      /* A place gone to — a change, a section, a passage — is kept in sight
         while the column round it is still being measured: in the continuous
         column the regions above are estimates, and one scroll landed a change
         in chapter 3 a chapter further down once they had been measured. */
      if (embedded) holdPlace(view, from, 'nearest', true, 3000, to.smooth === true)
    }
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
    redrawn.current?.()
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
      hold() {
        const view = ref.current?.view
        if (!view) return
        const scroller: HTMLElement = (embedded ? view.dom.closest<HTMLElement>('[data-source-column]') : null) ?? view.scrollDOM
        const box = scroller.getBoundingClientRect()
        if (box.height === 0) return
        const own = view.dom.getBoundingClientRect()
        if (embedded && (own.top > box.top + 1 || own.bottom <= box.top)) return
        /* Held already: where it is this moment may be on its way back. */
        const at = still.current
        if (at && releaseHold === at.stop) {
          at.stop = holdPlace(view, () => at.offset, at.margin, embedded === true, STILL_MS)
          return
        }
        const lid = embedded ? EMBED_TOP : 0
        const offset = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: box.top + lid + 1 }, false)
        const row = view.coordsAtPos(offset, 1)
        if (!row) return
        const kept = { offset, margin: row.top - box.top, stop: () => {} }
        still.current = kept
        kept.stop = holdPlace(view, () => kept.offset, kept.margin, embedded === true, STILL_MS)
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
    pick: (id, withCaret) => {
      if (withCaret) {
        const at = list.find((one) => one.id === id)
        if (at) view.dispatch({ selection: { anchor: Math.min(at.from, view.state.doc.length) } })
        view.focus()
      }
      pick.current?.(id)
    },
  })
  useEffect(() => {
    const view = ref.current?.view
    if (!view) return
    redrawn.current?.()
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
