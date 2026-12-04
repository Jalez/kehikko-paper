import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TICKET, answerAt } from '../doors.ts'
import { forgetAllProposals, restartProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceEditor, type EditorProps } from '../src/editor/source-editor.tsx'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { press, row as item } from './menu.ts'

/**
 * The view moves only when the person asks to go somewhere (2.26.4).
 *
 *  - A click anywhere in the source or the PDF — on a changed part, on its
 *    tag, on Accept or Decline — scrolls nothing and turns nothing, in either
 *    pane. It places the caret where it is.
 *  - A go-to the person pressed elsewhere (a row of the list, Next, Previous,
 *    a jump link) makes exactly ONE scroll-into-view, `nearest`.
 *  - A save, something landing or arriving, a rebuild, Undo: no scroll at all.
 *
 * Every scroll is counted: the DOM's own (`scrollBy`, `scrollTo`,
 * `scrollIntoView`, a `scrollTop` written) and the editor's (CodeMirror's
 * `EditorView.scrollIntoView`), and every time the PDF was asked to turn.
 */

/* ---- The editor: what a jump asks of it ------------------------------------ */

describe('a jump in the editor', () => {
  const LINES = Array.from({ length: 200 }, (_, i) => `Line ${i} of the paper.`).join('\n')
  let asks: { y?: string }[] = []
  let undo: (() => void) | null = null
  beforeEach(() => {
    asks = []
    const was = EditorView.scrollIntoView
    EditorView.scrollIntoView = ((pos: Parameters<typeof was>[0], options?: Parameters<typeof was>[1]) => {
      asks.push({ y: options?.y })
      return was(pos, options)
    }) as typeof was
    undo = () => (EditorView.scrollIntoView = was)
  })
  afterEach(() => {
    undo?.()
    cleanup()
  })
  const mount = () => {
    const props = (jump: EditorProps['jump']): EditorProps => ({
      value: LINES, onChange: () => {}, onSelect: () => {}, onSave: () => {}, jump, mark: null, problems: [], theme: 'light',
    })
    const out = render(<SourceEditor {...props(null)} />)
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!
    return { view, go: (jump: EditorProps['jump']) => act(() => { out.rerender(<SourceEditor {...props(jump)} />) }) }
  }
  const at = (line: number) => LINES.split('\n').slice(0, line).join('\n').length + 1

  test('a place gone to: the caret there, and exactly one scroll-into-view, nearest', async () => {
    const { view, go } = mount()
    await go({ from: at(40), to: at(40), nonce: 1 })
    expect(view.state.selection.main.from).toBe(at(40))
    expect(asks).toEqual([{ y: 'nearest' }])
    /* The same nonce again is nothing. */
    await go({ from: at(40), to: at(40), nonce: 1 })
    expect(asks).toHaveLength(1)
  })

  test('with `stay`: the caret, and no scroll at all', async () => {
    const { view, go } = mount()
    await go({ from: at(40), to: at(40), nonce: 1, stay: true })
    expect(view.state.selection.main.from).toBe(at(40))
    expect(asks).toEqual([])
  })

  test('a place put back: one scroll, its row at the top', async () => {
    const { go } = mount()
    await go({ from: at(40), to: at(40), nonce: 1, top: at(30) })
    expect(asks).toEqual([{ y: 'start' }])
  })
})

/* ---- The page ---------------------------------------------------------------- */

const SOURCE = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{First part}',
  'A claim with a tpyo in it and no more.',
  'The frist heading here.',
  '\\section{Second part}',
  'Another claim is made here.',
  'The secnd heading here.',
  '\\section{Third part}',
  'The thrid heading here.',
  'And a lsat word.',
  '\\end{document}',
  '',
].join('\n')
const EPIC = 'a-paper'

let root = ''
let project = ''
const fetchWas = globalThis.fetch
const main = () => join(project, '.kehikot', 'paper', EPIC, 'main.tex')
const disk = () => readFileSync(main(), 'utf8')
const write = (text: string) => {
  mkdirSync(dirname(main()), { recursive: true })
  writeFileSync(main(), text)
}

/** Every render of the editor: the text at its caret (where it is, by what it is next to), and how far it was scrolled. */
let samples: Spot[] = []
interface Spot { at: string; span: number; scroll: number }
/** Every place the page asked the editor to go, by nonce. */
let jumps = new Map<number, { from: number; to: number; keep?: boolean; stay?: boolean }>()
/** Every time the page asked the PDF to turn. */
let turns = new Set<number>()
/** Every scroll made by script, anywhere on the page, and what it was asked. */
let scrolled: string[] = []
/** Every scroll the editor was asked to make (CodeMirror's own `scrollIntoView`), by its `y`. */
let editorScrolls: string[] = []
let undoScrolls: (() => void)[] = []
/** What the PDF was handed last: how a press on it is made here. */
let preview: PreviewProps | null = null
/** What the server says is printed where the PDF is pressed. */
let printed: { file: string; line: number } | null = null

const spotOf = (view: EditorView): Spot => {
  const main = view.state.selection.main
  return { at: view.state.doc.sliceString(Math.max(0, main.from - 10), main.from + 10), span: main.to - main.from, scroll: view.scrollDOM.scrollTop }
}
const sample = () => {
  const node = document.querySelector('.cm-editor') as HTMLElement | null
  const view = node ? EditorView.findFromDOM(node) : null
  if (!view) return
  samples.push(spotOf(view))
}
const Spied = (props: EditorProps) => {
  sample()
  if (props.jump && !jumps.has(props.jump.nonce)) jumps.set(props.jump.nonce, { from: props.jump.from, to: props.jump.to, keep: props.jump.keep, stay: props.jump.stay })
  return <SourceEditor {...props} />
}
const Stub = (props: PreviewProps) => {
  preview = props
  if (props.reveal) turns.add(props.reveal.nonce)
  return <div data-testid="preview" />
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kehikko-paper-stays-')))
  project = join(root, 'work')
  write(SOURCE)
  forgetAllProposals()
  samples = []
  jumps = new Map()
  turns = new Set()
  scrolled = []
  editorScrolls = []
  preview = null
  printed = null
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(project)}&epic=${EPIC}`)
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const method = (init?.method ?? 'GET').toUpperCase()
    /* A PDF of the text on disk, so that the PDF pane is there to be pressed. */
    const pdf = { id: 'b1', at: 1, pages: 3, hashes: { 'main.tex': createHash('sha256').update(disk()).digest('hex') }, map: { 'main.tex': [{ page: 1, from: 1, to: 99 }] } }
    if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf } }), { headers: { 'content-type': 'application/json' } })
    /* A press on the PDF: what is printed there. */
    if (url.pathname === '/api/sync' && url.searchParams.has('page')) return new Response(JSON.stringify({ ok: true, found: printed }), { headers: { 'content-type': 'application/json' } })
    const reply = answerAt(method, url.pathname, url.searchParams, body, TICKET)
    return new Response(JSON.stringify(reply?.body ?? { ok: false }), { status: reply?.status ?? 404, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  /* A scroll made by script anywhere: what moves a view, whatever moves it. */
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  for (const name of ['scrollBy', 'scrollTo', 'scrollIntoView'] as const) {
    const was = proto[name]
    proto[name] = function (this: HTMLElement, ...args: unknown[]) {
      scrolled.push(`${name} ${JSON.stringify(args[0] ?? null)} ${this.getAttribute('data-change-row') !== null ? 'row' : this.className}`)
      return typeof was === 'function' ? was.apply(this, args) : undefined
    }
    undoScrolls.push(() => (proto[name] = was))
  }
  const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
  if (top?.set) {
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get: top.get,
      set(this: Element, value: number) {
        if (value !== top.get!.call(this)) scrolled.push(`scrollTop ${(this as HTMLElement).className}`)
        top.set!.call(this, value)
      },
    })
    undoScrolls.push(() => Object.defineProperty(Element.prototype, 'scrollTop', top))
  }
  const into = EditorView.scrollIntoView
  EditorView.scrollIntoView = ((pos: Parameters<typeof into>[0], options?: Parameters<typeof into>[1]) => {
    editorScrolls.push(options?.y ?? 'nearest')
    return into(pos, options)
  }) as typeof into
  undoScrolls.push(() => (EditorView.scrollIntoView = into))
})
afterEach(() => {
  cleanup()
  for (const undo of undoScrolls.reverse()) undo()
  undoScrolls = []
  delete (document as { dispatchEvent?: unknown }).dispatchEvent
  globalThis.fetch = fetchWas
  standIn(null)
  forgetAllProposals()
  forgetReview(project, EPIC)
  rmSync(root, { recursive: true, force: true })
})

const tool = (name: string, args: Record<string, unknown>): string =>
  (answerAt('POST', '/mcp', new URLSearchParams(), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project, epic: EPIC, ...args } } })!.body as { result: { content: { text: string }[] } }).result.content[0]!.text
const propose = (find: string, replace: string, extra: Record<string, unknown> = {}) => {
  const said = tool('propose_edit', { file: 'main.tex', find, replace, why: `Why ${find}`, agent: find, ...extra })
  const id = /Filed as (\S+)\./.exec(said)?.[1]
  if (!id) throw new Error(said)
  return { id, token: /token: (\S+)/.exec(said)![1]! }
}
const wait = (ms = 30) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const $ = (what: string) => document.querySelector<HTMLElement>(what)
const click = (el: HTMLElement | null) => act(() => { el!.click() })
const view = () => EditorView.findFromDOM($('.cm-editor')!)!
const rows = () => [...document.querySelectorAll('[data-change-row]')].length
const tags = () => document.querySelectorAll('.cm-content [data-sugg-tag]').length
/** Something the server answers: how the page hears here, having no watch stream. */
const hear = async () => {
  press('jump', item('jump')!.getAttribute('aria-checked') !== 'true')
  await wait()
  press('jump', item('jump')!.getAttribute('aria-checked') !== 'true')
  await wait()
}
const open = async (pane: 'source' | 'changes' = 'source') => {
  render(<App editor={Spied} preview={Stub} saveDelay={15} settle={5} />)
  await waitFor(() => expect($('.cm-content')?.textContent).toContain('First part'))
  if (pane === 'changes') press('pane', 'changes')
  await wait(60)
}
/** The person is reading somewhere: a caret placed by them, in the second section, and the editor left. Everything counted from here. */
const reading = async () => {
  const at = SOURCE.indexOf('Another claim') + 3
  act(() => { view().dispatch({ selection: { anchor: at } }) })
  act(() => { view().contentDOM.blur() })
  await wait(60)
  samples = []
  jumps = new Map()
  turns = new Set()
  scrolled = []
  editorScrolls = []
  return spotOf(view())
}
/** Nothing scrolled, in either pane, by anything: the DOM's scrolls, the editor's, the PDF's turning. */
const nothingMoved = () => {
  expect(scrolled).toEqual([])
  expect(editorScrolls).toEqual([])
  expect([...turns]).toEqual([])
  expect([...jumps.values()].filter((one) => !one.stay)).toEqual([])
}
/** And the caret and the editor's scroll stayed where the person had them, in every render. */
const stayed = (at: Spot) => {
  sample()
  expect(samples.filter((one) => one.at !== at.at || one.span !== at.span || one.scroll !== at.scroll)).toEqual([])
  expect([...jumps.values()]).toEqual([])
  nothingMoved()
}

describe('a save, a landing, an arrival, a rebuild, Undo: no scroll at all', () => {
  const table: [string, 'source' | 'changes', () => Promise<void>][] = [
    ['a change accepted in the list', 'changes', async () => {
      const a = propose('a tpyo in', 'a typo in')
      await hear()
      click($(`[data-change-accept="${a.id}"]`))
      await waitFor(() => expect(view().state.doc.toString()).toContain('a typo in'))
      await wait(120)
    }],
    ['a change declined in the list, and the decline undone', 'changes', async () => {
      const a = propose('a tpyo in', 'a typo in')
      await hear()
      click($(`[data-change-decline="${a.id}"]`))
      click($('[data-change-decline-submit]'))
      await waitFor(() => expect($('[data-decline-undo-press]')).not.toBeNull())
      click($('[data-decline-undo-press]'))
      await waitFor(() => expect(rows()).toBe(1))
      await wait(120)
    }],
    ['an agent’s edit landing on the disk', 'source', async () => {
      write(disk().replace('The thrid heading', 'The third heading'))
      await hear()
      await waitFor(() => expect(view().state.doc.toString()).toContain('The third heading'))
      await wait(120)
    }],
    ['an edit landing above where the person is', 'source', async () => {
      write(disk().replace('The frist heading here.', 'The first heading here.\nAnd a whole new line.'))
      await hear()
      await waitFor(() => expect(view().state.doc.toString()).toContain('a whole new line'))
      await wait(120)
    }],
    ['a suggestion arriving, with the source in front', 'source', async () => {
      propose('The thrid', 'The third')
      await hear()
      await waitFor(() => expect(tags()).toBe(1))
      await wait(120)
    }],
    ['a suggestion arriving, with the list in front', 'changes', async () => {
      propose('The thrid', 'The third')
      await hear()
      await waitFor(() => expect(rows()).toBe(1))
      await wait(120)
    }],
    ['a suggestion withdrawn', 'source', async () => {
      const a = propose('The thrid', 'The third')
      await hear()
      await waitFor(() => expect(tags()).toBe(1))
      await wait(60)
      samples = []
      tool('withdraw_edit', { id: a.id, token: a.token })
      await hear()
      await waitFor(() => expect(tags()).toBe(0))
      await wait(120)
    }],
    ['a compile asked for and landing', 'source', async () => {
      press('compile')
      await wait(120)
    }],
    ['the window resized', 'source', async () => {
      act(() => { window.dispatchEvent(new Event('resize')) })
      await wait(120)
    }],
    ['the server restarted and heard again', 'source', async () => {
      propose('The thrid', 'The third')
      await hear()
      restartProposals()
      await hear()
      await wait(120)
    }],
  ]
  for (const [what, pane, happen] of table) {
    test(what, async () => {
      await open(pane)
      const at = await reading()
      await happen()
      stayed(at)
    })
  }
})

describe('a click in the source scrolls nothing, in either pane', () => {
  test('on a changed part: the caret goes where it was pressed, it is armed, and nothing moves', async () => {
    const a = propose('The thrid', 'The third')
    await open('source')
    await waitFor(() => expect(tags()).toBe(1))
    await reading()
    const words = $(`.cm-content [data-sugg-come="${a.id}"]`) ?? $(`.cm-content [data-sugg="${a.id}"]`)
    expect(words).not.toBeNull()
    act(() => { fireEvent.mouseDown(words!) })
    await wait(120)
    const text = view().state.doc.toString()
    const caret = view().state.selection.main.from
    expect(caret).toBeGreaterThanOrEqual(text.indexOf('The thrid'))
    expect(caret).toBeLessThanOrEqual(text.indexOf('The thrid') + 'The thrid'.length)
    expect($(`.cm-content [data-sugg-tag="${a.id}"]`)!.classList.contains('cm-sugg-armed')).toBe(true)
    nothingMoved()
  })

  for (const how of ['accept', 'reject'] as const) {
    test(`${how} on its tag: answered where it is; nothing moves, and the caret is not walked to the next one`, async () => {
      const [a] = [propose('a tpyo in', 'a typo in'), propose('The frist', 'The first')]
      await open('source')
      await waitFor(() => expect(tags()).toBe(2))
      const at = await reading()
      click($(`.cm-content [data-sugg-tag="${a!.id}"] [data-sugg-answer="${how}"]`))
      if (how === 'reject') click($('[data-sugg-decline-submit]'))
      await waitFor(() => expect(tags()).toBe(1))
      if (how === 'accept') await waitFor(() => expect(view().state.doc.toString()).toContain('a typo in'))
      await wait(200)
      expect(spotOf(view()).at).toBe(at.at)
      nothingMoved()
      expect([...jumps.values()]).toEqual([])
    })
  }
})

describe('a click in the PDF scrolls nothing, in either pane', () => {
  test('a press selects what is printed there in the source, and nothing scrolls or takes the focus', async () => {
    await open('source')
    await reading()
    printed = { file: 'main.tex', line: 10 }
    await act(async () => { preview!.onPoint({ page: 1, x: 10, y: 10, word: 'thrid' }) })
    await waitFor(() => expect(jumps.size).toBe(1))
    await wait(60)
    const text = view().state.doc.toString()
    expect(view().state.selection.main.from).toBe(text.indexOf('thrid'))
    expect(view().hasFocus).toBe(false)
    expect([...jumps.values()][0]!.stay).toBe(true)
    nothingMoved()
  })

  test('a double press asks for the source: the tab, and one scroll-into-view, nearest, to what it selected', async () => {
    await open('source')
    press('pane', 'pdf')
    await wait(60)
    await reading()
    turns = new Set()
    printed = { file: 'main.tex', line: 10 }
    await act(async () => { preview!.onPoint({ page: 1, x: 10, y: 10, word: 'thrid' }) })
    await waitFor(() => expect(jumps.size).toBe(1))
    act(() => preview!.onOpen!())
    await wait(60)
    expect(editorScrolls).toEqual(['nearest'])
    expect([...turns]).toEqual([])
  })
})

describe('a go-to pressed elsewhere: exactly one scroll-into-view, nearest', () => {
  test('Show on a row of the list', async () => {
    const a = propose('The thrid', 'The third')
    await open('changes')
    await waitFor(() => expect(rows()).toBe(1))
    await reading()
    click($(`[data-change-show="${a.id}"]`))
    await wait(120)
    expect(editorScrolls).toEqual(['nearest'])
    expect(scrolled).toEqual([])
    expect([...turns]).toEqual([])
  })

  test('Next', async () => {
    propose('The thrid', 'The third')
    await open('source')
    await waitFor(() => expect(tags()).toBe(1))
    await reading()
    press('sg-next')
    await wait(120)
    expect(editorScrolls).toEqual(['nearest'])
    expect(scrolled).toEqual([])
    /* The go-to was the source's: the PDF is not turned. */
    expect([...turns]).toEqual([])
  })

  test('a row of the list gone to by key: the row, by one native scroll, nearest', async () => {
    propose('a tpyo in', 'a typo in')
    propose('The thrid', 'The third')
    await open('changes')
    await waitFor(() => expect(rows()).toBe(2))
    const first = $('[data-change-row]')!
    act(() => { first.focus() })
    scrolled = []
    act(() => { fireEvent.keyDown(first, { key: 'ArrowDown' }) })
    await wait(60)
    expect(scrolled).toEqual(['scrollIntoView {"block":"nearest"} row'])
  })
})
