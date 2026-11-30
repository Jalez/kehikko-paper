import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { history, redo, undo, undoDepth } from '@codemirror/commands'
import { EditorSelection } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { act, cleanup, render } from '@testing-library/react'

import { SourceEditor, type EditorProps, type InlineSuggestion } from '../src/editor/source-editor.tsx'

/**
 * What the editor's suggestions must never do to the editor: whatever is drawn
 * for them, the text is the person's. Written against the way they were drawn
 * before 2.25.0 and run before and after, so nothing in it is about how a change
 * looks: only about typing, undo, the caret, the box and its focus, the keys,
 * groups and moves.
 *
 * The random ones are from a fixed seed: the same runs every time.
 */

void history
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const TEXT = ['First line with a tpyo in it.', 'The päivä line, $x+1$ and \\cite{a}.', '', 'Second paragraph that goes on.', 'Third line here.', 'Last one.'].join('\n')

const suggestion = (id: string, find: string, replacement: string, extra: Partial<InlineSuggestion> = {}): InlineSuggestion => {
  const from = TEXT.indexOf(find)
  return {
    id, key: `p:${id}`, from, to: from + find.length, replacement, after: false, current: false, armed: false, why: `Why ${id}.`, revisions: 0, count: 1,
    tag: true, editing: false, proposed: replacement, kind: 'staged', found: 0, adjusted: false, ...extra,
  }
}
const ALL = (): InlineSuggestion[] => [
  suggestion('s1', 'with a tpyo in', 'with a typo in'),
  suggestion('s2', 'päivä line', 'day line', { current: true }),
  suggestion('s3', 'Second paragraph', 'The second paragraph', { key: 'g:g', count: 2, place: 1 }),
  suggestion('s4', 'Third line', '3rd line', { key: 'g:g', count: 2, place: 2 }),
  /* Put in and taken out: a passage with no width, and one with nothing in its place. */
  suggestion('s5', 'Last', 'At last, ', { to: TEXT.indexOf('Last') }),
  suggestion('s6', 'goes on', '', {}),
  suggestion('d1', 'First line', 'The line', { kind: 'disk' }),
  suggestion('d2', '$x+1$', '', { kind: 'disk' }),
  suggestion('d3', ' here', 'words that were there', { kind: 'disk', to: TEXT.indexOf(' here') }),
  suggestion('h1', 'one.', 'gone', { held: 'changed' }),
]

interface Seen {
  changes: string[]
  selected: { from: number; to: number }[]
  answers: unknown[][]
  armed: string[]
  picked: string[]
  edits: string[]
  stopped: number
  whys: unknown[][]
}
let seen: Seen
/** Whether the page takes an armed key. */
let takes = false
const props = (over: Partial<EditorProps> = {}): EditorProps => ({
  value: TEXT,
  onChange: (text) => seen.changes.push(text),
  onSelect: (at) => seen.selected.push(at),
  onSave() {},
  jump: null,
  mark: null,
  problems: [],
  theme: 'light',
  suggestions: ALL(),
  drafts: new Map(),
  onAnswerSuggestion: (...args) => seen.answers.push(args),
  onArmedKey: (decision) => {
    seen.armed.push(decision)
    return takes
  },
  onPickSuggestion: (id) => seen.picked.push(id),
  onEditSuggestion: (id) => seen.edits.push(id),
  onStopEditing: () => { seen.stopped += 1 },
  onWhy: (...args) => seen.whys.push(args),
  ...over,
})

const settle = (ms = 5) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const viewIn = (el: Element): EditorView => EditorView.findFromDOM(el.querySelector('.cm-editor') as HTMLElement)!
const open = async (over: Partial<EditorProps> = {}) => {
  const out = render(<SourceEditor {...props(over)} />)
  await settle()
  return { ...out, view: viewIn(out.container) }
}
/** A key as the editor hears it. */
const key = (view: EditorView, name: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...more })
  Object.defineProperty(event, 'keyCode', { value: { Enter: 13, Escape: 27 }[name] ?? 0 })
  act(() => { runScopeHandlers(view, event, 'editor') })
}
const box = (id: string) => document.querySelector<HTMLTextAreaElement>(`[data-sugg-edit="${id}"]`)
const tag = (id: string) => document.querySelector<HTMLElement>(`[data-sugg-tag="${id}"]`)
/** The marked words of a passage, as the document holds them. */
const marked = (id: string) => [...document.querySelectorAll(`.cm-content [data-sugg="${id}"]`)].filter((el) => !el.closest('[contenteditable="false"]')).map((el) => el.textContent).join('')

beforeEach(() => {
  seen = { changes: [], selected: [], answers: [], armed: [], picked: [], edits: [], stopped: 0, whys: [] }
  takes = false
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
})
afterEach(() => {
  cleanup()
  delete (document as { dispatchEvent?: unknown }).dispatchEvent
})

describe('typing, with everything drawn', () => {
  /** One thing a person does to a text, the same in two editors. */
  const doing = (next: () => number) => {
    const words = ['x', 'ä', ' ', '\n', 'word', '\\emph{y}', '😀', '']
    const at = next()
    const span = next() < 0.3 ? Math.floor(next() * 12) : 0
    const insert = words[Math.floor(next() * words.length)]!
    const what = next()
    return (view: EditorView) => {
      if (what < 0.12) return void undo(view)
      if (what < 0.18) return void redo(view)
      const length = view.state.doc.length
      let from = Math.floor(at * (length + 1))
      let to = Math.min(length, from + span)
      const text = view.state.doc.toString()
      const low = (i: number) => i > 0 && /[\uDC00-\uDFFF]/.test(text[i] ?? '')
      if (low(from)) from -= 1
      if (low(to)) to += 1
      if (what < 0.3) return view.dispatch({ selection: EditorSelection.single(from, to) })
      view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, userEvent: 'input.type' })
    }
  }

  for (let seed = 1; seed <= 12; seed++) {
    test(`run ${seed}: the text, the caret and the undo are those of an editor with nothing drawn`, async () => {
      const plain = await open({ suggestions: [] })
      const drawn = await open()
      const next = rng(seed)
      for (let i = 0; i < 40; i++) {
        const act1 = doing(next)
        act(() => { act1(plain.view); act1(drawn.view) })
        expect(drawn.view.state.doc.toString()).toBe(plain.view.state.doc.toString())
        expect(drawn.view.state.selection.toJSON()).toEqual(plain.view.state.selection.toJSON())
        expect(undoDepth(drawn.view.state)).toBe(undoDepth(plain.view.state))
      }
      act(() => { while (undo(drawn.view));  })
      expect(drawn.view.state.doc.toString()).toBe(TEXT)
      act(() => { while (redo(drawn.view));  })
      act(() => { while (redo(plain.view));  })
      expect(drawn.view.state.doc.toString()).toBe(plain.view.state.doc.toString())
    })
  }

  test('the page is told of exactly what was typed, and drawing a suggestion tells it nothing', async () => {
    const { view, rerender } = await open()
    expect(seen.changes).toEqual([])
    for (const current of [true, false, true]) {
      rerender(<SourceEditor {...props({ suggestions: ALL().map((one) => ({ ...one, current, after: false })) })} />)
      await settle()
    }
    expect(seen.changes).toEqual([])
    const at = TEXT.indexOf('tpyo') + 4
    act(() => { view.dispatch({ changes: { from: at, insert: '!' }, userEvent: 'input.type' }) })
    expect(seen.changes).toEqual([`${TEXT.slice(0, at)}!${TEXT.slice(at)}`])
  })

  test('nothing drawn is an undo step, and an undo is of the person’s own last edit', async () => {
    const { view, rerender } = await open()
    act(() => { view.dispatch({ changes: { from: 0, insert: 'A' }, userEvent: 'input.type' }) })
    const text = view.state.doc.toString()
    rerender(<SourceEditor {...props({ value: text, suggestions: ALL().map((one) => ({ ...one, from: one.from + 1, to: one.to + 1, current: !one.current })) })} />)
    await settle()
    expect(undoDepth(view.state)).toBe(1)
    act(() => { undo(view) })
    expect(view.state.doc.toString()).toBe(TEXT)
  })

  test('typed in front of it and inside it, what is marked stays on its words', async () => {
    const { view } = await open()
    const was = marked('s4')
    act(() => { view.dispatch({ changes: { from: 0, insert: 'Put in front. ' }, userEvent: 'input.type' }) })
    expect(view.state.doc.toString()).toStartWith('Put in front. First')
    expect(marked('s4')).toBe(was)
    expect(view.state.sliceDoc(0)).toContain('Third line here.')
  })

  test('the disk’s text put in leaves the caret where it was', async () => {
    const { view, rerender } = await open()
    const at = TEXT.indexOf('Third')
    act(() => { view.dispatch({ selection: { anchor: at } }) })
    rerender(<SourceEditor {...props({ value: `New top.\n${TEXT}`, suggestions: ALL().map((one) => ({ ...one, from: one.from + 9, to: one.to + 9 })) })} />)
    await settle()
    expect(view.state.selection.main.head).toBe(at + 9)
    expect(view.state.sliceDoc(at + 9, at + 14)).toBe('Third')
  })
})

describe('the box', () => {
  const editing = (extra: Partial<InlineSuggestion> = {}) => ALL().map((one) => (one.id === 's1' ? { ...one, after: true, editing: true, mine: true, ...extra } : one))

  test('keeps its focus, its words and itself through everything drawn around it', async () => {
    const drafts = new Map<string, string>()
    const { rerender } = await open({ suggestions: editing(), drafts })
    await settle()
    const area = box('s1')!
    expect(document.activeElement).toBe(area)
    act(() => { area.value = 'typed by hand'; area.dispatchEvent(new Event('input', { bubbles: true })) })
    const next = rng(7)
    for (let i = 0; i < 25; i++) {
      const pick = () => ALL()[Math.floor(next() * 10)]!.id
      const [a, b, c, d] = [pick(), pick(), pick(), pick()]
      rerender(
        <SourceEditor
          {...props({
            drafts,
            suggestions: editing({ check: { state: i % 2 ? 'ok' : 'breaks', says: `Says ${i}.` } })
              .filter((one) => one.id === 's1' || one.id !== d || i % 3)
              .map((one) => ({ ...one, why: one.id === a ? `Other ${i}` : one.why, armed: one.id === b && one.id !== 's1', check: one.id === c ? { state: 'ok', says: 'Compiles.' } : one.check })),
          })}
        />,
      )
      await settle(1)
      expect(box('s1')).toBe(area)
      expect(document.activeElement).toBe(area)
      expect(area.value).toBe('typed by hand')
    }
    expect(drafts.get('s1')).toBe('typed by hand')
    expect(seen.changes).toEqual([])
  })

  test('is the same box, with the caret and the words in it, as editing begins and ends', async () => {
    const list = (extra: Partial<InlineSuggestion>) => ALL().map((one) => (one.id === 's1' ? { ...one, after: true, ...extra } : one))
    const { rerender } = await open({ suggestions: list({}) })
    const area = box('s1')!
    act(() => { area.focus(); area.value = 'typed'; area.setSelectionRange(2, 4) })
    for (const editing of [true, false, true]) {
      rerender(<SourceEditor {...props({ suggestions: list({ editing, mine: editing }) })} />)
      await settle()
      expect(box('s1')).toBe(area)
      expect(document.activeElement).toBe(area)
      expect([area.value, area.selectionStart, area.selectionEnd]).toEqual(['typed', 2, 4])
    }
  })

  test('its keys: Escape leaves it and answers nothing, Cmd+Enter accepts, Enter is a newline', async () => {
    await open({ suggestions: editing() })
    await settle()
    const area = box('s1')!
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      act(() => { area.dispatchEvent(event) })
      return event.defaultPrevented
    }
    expect(press({ key: 'Enter' })).toBe(false)
    expect(seen.answers).toEqual([])
    expect(press({ key: 'Enter', metaKey: true })).toBe(true)
    expect(seen.answers).toEqual([['p:s1', 'accept', undefined, undefined, undefined]])
    expect(press({ key: 'Escape' })).toBe(true)
    expect(seen.stopped).toBe(1)
    expect(seen.answers).toHaveLength(1)
    expect(seen.armed).toEqual([])
  })

  test('a reason being written is not taken away by whether it compiles, nor by its own save', async () => {
    const list = (extra: Partial<InlineSuggestion>) => ALL().map((one) => (one.id === 's2' ? { ...one, ...extra } : one))
    const { rerender } = await open({ suggestions: list({}) })
    const field = tag('s2')!.querySelector<HTMLInputElement>('input[data-sugg-why]')!
    act(() => { field.focus(); field.value = 'half a rea' })
    for (const extra of [{ check: { state: 'checking', says: 'Checking…' } }, { check: { state: 'breaks', says: 'It would not.' } }, { why: 'half a rea' }, { check: { state: 'ok', says: 'Compiles.' }, why: 'half a rea' }]) {
      rerender(<SourceEditor {...props({ suggestions: list(extra) })} />)
      await settle()
      expect(tag('s2')!.querySelector('input[data-sugg-why]')).toBe(field)
      expect(document.activeElement).toBe(field)
      expect(field.value).toBe('half a rea')
    }
    expect(tag('s2')!.querySelector('[data-sugg-compiles]')!.textContent).toBe('Compiles.')
  })
})

describe('the keys', () => {
  test('armed: taken once for each press, the text untouched; not armed: what they always are', async () => {
    const { view } = await open()
    const at = TEXT.indexOf('tpyo')
    act(() => { view.focus(); view.dispatch({ selection: { anchor: at } }) })
    takes = true
    for (let i = 0; i < 3; i++) key(view, 'Enter', { repeat: i > 0 })
    key(view, 'Escape')
    expect(seen.armed).toEqual(['accept', 'accept', 'accept', 'reject'])
    expect(view.state.doc.toString()).toBe(TEXT)
    takes = false
    key(view, 'Enter')
    expect(view.state.doc.toString()).toBe(`${TEXT.slice(0, at)}\n${TEXT.slice(at)}`)
  })

  test('Shift+Enter is a newline whatever is armed', async () => {
    const { view } = await open()
    const at = TEXT.indexOf('tpyo')
    act(() => { view.dispatch({ selection: { anchor: at } }) })
    takes = true
    key(view, 'Enter', { shiftKey: true })
    expect(seen.armed).toEqual([])
    expect(view.state.doc.toString()).toBe(`${TEXT.slice(0, at)}\n${TEXT.slice(at)}`)
  })
})

describe('every place', () => {
  test('has its tag with both buttons, whatever it is and however it overlaps', async () => {
    await open({ suggestions: [...ALL(), suggestion('o1', 'a tpyo in it', 'a slip in it'), suggestion('o2', 'line with a tpyo', 'line with a slip')] })
    for (const { id } of [...ALL(), { id: 'o1' }, { id: 'o2' }]) {
      expect(tag(id)!.querySelector('[data-sugg-answer="accept"]')).not.toBeNull()
      expect(tag(id)!.querySelector('[data-sugg-answer="reject"]')).not.toBeNull()
      expect(tag(id)!.closest('[hidden]')).toBeNull()
    }
    expect(tag('h1')!.querySelector<HTMLButtonElement>('[data-sugg-answer="accept"]')!.disabled).toBe(true)
  })

  test('of a group answers the group, and a press on its words is a press on that place', async () => {
    await open()
    for (const id of ['s3', 's4']) {
      act(() => tag(id)!.querySelector<HTMLElement>('[data-sugg-answer="accept"]')!.click())
      expect(tag(id)!.textContent).toContain(`place ${id === 's3' ? 1 : 2} of 2`)
      act(() => { document.querySelector(`.cm-content [data-sugg="${id}"]`)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
    }
    expect(seen.answers.map((one) => one.slice(0, 2))).toEqual([['g:g', 'accept'], ['g:g', 'accept']])
    expect(seen.picked).toEqual(['s3', 's4'])
  })

  test('a change in a file is cancelled with one press; a suggestion asks why first', async () => {
    await open()
    const decline = (id: string) => act(() => tag(id)!.querySelector<HTMLElement>('[data-sugg-answer="reject"]')!.click())
    decline('d1')
    expect(seen.answers.map((one) => one.slice(0, 2))).toEqual([['p:d1', 'reject']])
    decline('s1')
    expect(seen.answers).toHaveLength(1)
    decline('s1')
    expect(seen.answers.map((one) => one.slice(0, 2))).toEqual([['p:d1', 'reject'], ['p:s1', 'reject']])
  })
})
