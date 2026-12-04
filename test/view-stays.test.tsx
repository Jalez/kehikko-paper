import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { EditorView } from '@codemirror/view'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TICKET, answerAt } from '../doors.ts'
import { forgetAllProposals, restartProposals } from '../proposals.ts'
import { forgetReview } from '../review.ts'
import { standIn } from '../src/api.ts'
import { App } from '../src/app.tsx'
import { SourceColumn, inSight } from '../src/editor/source-column.tsx'
import { SourceEditor, type EditorProps } from '../src/editor/source-editor.tsx'
import { leastScroll } from '../src/lib/scroll.ts'
import type { PreviewProps } from '../src/pdf/pdf-view.tsx'
import { press, row as item } from './menu.ts'

/**
 * Nothing in Paper moves the person's view unless they asked to go somewhere
 * (2.26.2). Accepting a change made the paper leap — to the top of the file,
 * to the place just accepted, then on to the next one centred — and so did
 * every change that landed or arrived while the source was in front.
 *
 * Three levels, because the real editor does not lay out here:
 *  - the page, with the real editor and the real doors: every render is
 *    sampled — the caret, the scroll, every place the page asked the editor to
 *    go, every time it asked the PDF to turn — through each thing that can
 *    happen to it;
 *  - the editor, with the geometry it reads faked: how far a jump moves it;
 *  - the column, likewise: an opened file in sight is not taken to its top.
 */

/* ---- How far: the one rule ------------------------------------------------ */

describe('leastScroll', () => {
  test('in sight: nothing', () => {
    expect(leastScroll(0, 300, 100, 120)).toBe(0)
    expect(leastScroll(0, 300, 0, 300)).toBe(0)
    expect(leastScroll(0, 300, 40, 60, 24)).toBe(0)
  })
  test('below: just inside the bottom; above: just inside the top; never the middle', () => {
    expect(leastScroll(0, 300, 400, 420, 24)).toBe(420 - 276)
    expect(leastScroll(500, 800, 100, 120, 24)).toBe(100 - 524)
    expect(leastScroll(0, 300, 290, 310)).toBe(10)
  })
  test('taller than the view: its top at the top', () => {
    expect(leastScroll(0, 300, 200, 900)).toBe(200)
  })
})

/* ---- The editor: a jump moves by the least distance ------------------------ */

describe('a jump in the editor', () => {
  const LINES = Array.from({ length: 200 }, (_, i) => `Line ${i} of the paper.`).join('\n')
  const ROW = 20
  let restore: (() => void)[] = []
  let moves: { top: number; behavior?: ScrollBehavior }[] = []
  afterEach(() => {
    for (const undo of restore.reverse()) undo()
    restore = []
    cleanup()
  })
  /** A scroller 300 pixels high whose rows are 20 pixels, scrolled to `at`; what scrolls it is recorded and done. */
  const lay = (view: EditorView, scroller: HTMLElement, at: { top: number }, shift: { by: number }) => {
    moves = []
    const was = { rect: scroller.getBoundingClientRect, by: scroller.scrollBy, coords: view.coordsAtPos }
    scroller.getBoundingClientRect = () => ({ top: 0, bottom: 300, height: 300, left: 0, right: 400, width: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
    scroller.scrollBy = ((options: ScrollToOptions) => {
      moves.push({ top: options.top ?? 0, behavior: options.behavior })
      at.top += options.top ?? 0
    }) as typeof scroller.scrollBy
    view.coordsAtPos = (pos: number) => {
      const line = view.state.doc.lineAt(pos).number - 1
      const top = line * ROW + shift.by - at.top
      return { top, bottom: top + ROW, left: 0, right: 10 }
    }
    restore.push(() => {
      scroller.getBoundingClientRect = was.rect
      scroller.scrollBy = was.by
      view.coordsAtPos = was.coords
    })
  }
  const offsetOf = (line: number) => LINES.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0)
  const mount = (embedded: boolean) => {
    const props = (jump: EditorProps['jump']): EditorProps => ({
      value: LINES, onChange: () => {}, onSelect: () => {}, onSave: () => {}, jump, mark: null, problems: [], theme: 'light', embedded,
    })
    const tree = (jump: EditorProps['jump']) =>
      embedded ? <div data-source-column><SourceEditor {...props(jump)} /></div> : <SourceEditor {...props(jump)} />
    const out = render(tree(null))
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!
    const scroller = embedded ? (document.querySelector('[data-source-column]') as HTMLElement) : view.scrollDOM
    return { view, scroller, go: (jump: EditorProps['jump']) => act(() => { out.rerender(tree(jump)) }) }
  }
  const frames = (ms = 120) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })

  for (const embedded of [false, true]) {
    const where = embedded ? 'in the column' : 'on its own'
    test(`${where}: to a place in sight, no scroll at all; the caret goes there`, async () => {
      const { view, scroller, go } = mount(embedded)
      const at = { top: 400 }
      lay(view, scroller, at, { by: 0 })
      /* Rows 20..35 are in sight; row 26 is gone to. */
      await go({ from: offsetOf(26), to: offsetOf(26), nonce: 1, smooth: true })
      await frames()
      expect(moves).toEqual([])
      expect(at.top).toBe(400)
      expect(view.state.selection.main.from).toBe(offsetOf(26))
    })

    test(`${where}: to a place below, one move by the least distance, smooth; never centred`, async () => {
      const { view, scroller, go } = mount(embedded)
      const at = { top: 400 }
      lay(view, scroller, at, { by: 0 })
      /* Row 40 is at 400 in the scroller: its bottom 420 is brought just inside the bottom (300 less 24). */
      await go({ from: offsetOf(40), to: offsetOf(40), nonce: 1, smooth: true })
      await frames()
      expect(moves).toEqual([{ top: 420 - 276, behavior: 'smooth' }])
      /* Centred would have been (400 + 10) - 150. */
      expect(moves[0]!.top).not.toBe(410 - 150)
    })

    test(`${where}: above, the same; and under reduced motion, at once`, async () => {
      const media = window.matchMedia
      window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
      restore.push(() => (window.matchMedia = media))
      const { view, scroller, go } = mount(embedded)
      const at = { top: 1000 }
      lay(view, scroller, at, { by: 0 })
      await go({ from: offsetOf(10), to: offsetOf(10), nonce: 1, smooth: true })
      await frames()
      const top = embedded ? 16 + 24 : 24
      expect(moves).toEqual([{ top: 10 * ROW - 1000 - top, behavior: 'instant' }])
    })
  }

  test('in the column, while what is above it is still being measured, the place gone to stays where it came to rest', async () => {
    const { view, scroller, go } = mount(true)
    const at = { top: 400 }
    const shift = { by: 0 }
    lay(view, scroller, at, shift)
    await go({ from: offsetOf(26), to: offsetOf(26), nonce: 1 })
    await frames(60)
    expect(moves).toEqual([])
    /* The regions above are measured: everything moves 60 pixels down. */
    shift.by = 60
    await frames(120)
    expect(at.top).toBe(460)
    /* Kept where it was in sight, not taken to the middle. */
    expect(view.coordsAtPos(offsetOf(26))!.top).toBe(26 * ROW - 400)
  })

  /* 2.26.3: the editor on its own (one file) was left to CodeMirror's own anchoring; this is the page's, the same as in the column. */
  test('on its own, an edit landing above what is in sight keeps the line that was at the top where it was', async () => {
    const control = new Map<string, import('../src/editor/source-editor.tsx').EditorControl>()
    const props = (value: string): EditorProps => ({
      value, onChange: () => {}, onSelect: () => {}, onSave: () => {}, jump: null, mark: null, problems: [], theme: 'light',
      memory: { state: new Map(), key: 'k', control }, onRedraw: () => { for (const one of control.values()) one.hold() },
    })
    const out = render(<SourceEditor {...props(LINES)} />)
    const view = EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement)!
    const at = { top: 400 }
    lay(view, view.scrollDOM, at, { by: 0 })
    const posWas = view.posAtCoords
    view.posAtCoords = ((coords: { x: number; y: number }) => view.state.doc.line(Math.floor((coords.y + at.top) / ROW) + 1).from) as typeof view.posAtCoords
    restore.push(() => (view.posAtCoords = posWas))
    /* Row 20 is at the top. Three lines land above it. */
    const viewed = 'Line 20 of the paper.'
    act(() => { out.rerender(<SourceEditor {...props(['New one.', 'New two.', 'New three.', LINES].join('\n'))} />) })
    await frames(120)
    const now = view.state.doc.toString().indexOf(viewed)
    expect(view.coordsAtPos(now)!.top).toBe(0)
    expect(at.top).toBe(460)
  })
})

/* ---- The column: an opened file in sight is not taken to its top ------------ */

describe('the column, when a file is opened', () => {
  let restore: (() => void)[] = []
  afterEach(() => {
    for (const undo of restore.reverse()) undo()
    restore = []
    cleanup()
  })
  const define = (name: string, get: (this: HTMLElement) => number) => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get })
    restore.push(() => (was ? Object.defineProperty(HTMLElement.prototype, name, was) : delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]))
  }
  const layout = () => {
    define('clientHeight', function () { return this.hasAttribute('data-source-column') ? 1000 : 0 })
    define('scrollHeight', function () { return this.hasAttribute('data-source-column') ? this.children.length * 1000 : 0 })
    const index = (el: HTMLElement) => [...(el.parentElement?.children ?? [])].indexOf(el)
    define('offsetTop', function () { return this.hasAttribute('data-region') ? index(this) * 1000 : 0 })
    define('offsetHeight', function () { return this.hasAttribute('data-region') ? 1000 : 0 })
  }
  const regions = Array.from({ length: 6 }, (_, i) => ({ file: `f${i}.tex`, text: 'x\n', heading: null }))

  test('in sight: the column stays; out of sight: brought to its top', () => {
    layout()
    const tree = (active: string, locate: { file: string; nonce: number } | null) => (
      <SourceColumn regions={regions} active={active} locate={locate} render={(f) => <i data-ed={f} />} onLabel={() => {}} onLook={() => {}} />
    )
    const out = render(tree('f2.tex', null))
    const column = document.querySelector('[data-source-column]') as HTMLElement
    column.scrollTop = 2500
    /* f3 starts at 3000, inside what is shown (2500..3500): a jump there is the editor's, by the least distance. */
    act(() => { out.rerender(tree('f3.tex', { file: 'f3.tex', nonce: 1 })) })
    expect(column.scrollTop).toBe(2500)
    /* f2, whose foot is in sight, the same. */
    act(() => { out.rerender(tree('f2.tex', { file: 'f2.tex', nonce: 2 })) })
    expect(column.scrollTop).toBe(2500)
    /* f5 is nowhere near: its top is brought in, so that its editor is drawn to land in. */
    act(() => { out.rerender(tree('f5.tex', { file: 'f5.tex', nonce: 3 })) })
    expect(column.scrollTop).toBe(5000)
  })

  /* 2.26.3: a far place was gone to by way of its file's first line. */
  describe('a place far away', () => {
    const LINES = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n')
    const far = Array.from({ length: 6 }, (_, i) => ({ file: `f${i}.tex`, text: LINES, heading: null }))
    const offset = (line: number) => LINES.split('\n').slice(0, line).join('\n').length + (line ? 1 : 0)
    const ROW = 18.7
    /** Every scroll the column made, and where it stood at every render. */
    let writes: number[] = []
    let seen: number[] = []
    const watch = () => {
      const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
      Object.defineProperty(Element.prototype, 'scrollTop', {
        configurable: true,
        get: top.get,
        set(this: Element, value: number) {
          if ((this as HTMLElement).hasAttribute('data-source-column')) writes.push(value)
          top.set!.call(this, value)
        },
      })
      restore.push(() => Object.defineProperty(Element.prototype, 'scrollTop', top))
      const to = HTMLElement.prototype.scrollTo
      HTMLElement.prototype.scrollTo = function (this: HTMLElement, options?: ScrollToOptions | number) {
        if (typeof options === 'object' && this.hasAttribute('data-source-column')) {
          writes.push(options.top ?? 0)
          top.set!.call(this, options.top ?? 0)
        }
      } as typeof HTMLElement.prototype.scrollTo
      restore.push(() => (HTMLElement.prototype.scrollTo = to))
    }
    const mount = () => {
      layout()
      watch()
      const tree = (active: string, locate: Parameters<typeof SourceColumn>[0]['locate']) => (
        <SourceColumn regions={far} active={active} locate={locate} onLabel={() => {}} onLook={() => {}}
          render={(f) => {
            const column = document.querySelector('[data-source-column]') as HTMLElement | null
            if (column) seen.push(column.scrollTop)
            return <i data-ed={f} />
          }} />
      )
      const out = render(tree('f2.tex', null))
      const column = document.querySelector('[data-source-column]') as HTMLElement
      column.scrollTop = 2500
      writes = []
      seen = []
      return { column, go: (active: string, locate: Parameters<typeof SourceColumn>[0]['locate']) => act(() => { out.rerender(tree(active, locate)) }) }
    }

    test('below: one move, the place just inside the bottom, never the file’s top', () => {
      const { column, go } = mount()
      go('f5.tex', { file: 'f5.tex', nonce: 1, at: offset(30) })
      const y = 5000 + 16 + 30 * ROW
      const want = 2500 + (y + ROW) - (3500 - 24)
      expect(writes).toHaveLength(1)
      /* To within the estimate of a row's height. */
      expect(Math.abs(writes[0]! - want)).toBeLessThan(2)
      expect(column.scrollTop).toBe(writes[0]!)
      expect([...writes, ...seen]).not.toContain(5000)
    })

    test('above: one move, just inside the top', () => {
      const { column, go } = mount()
      go('f0.tex', { file: 'f0.tex', nonce: 1, at: offset(10) })
      const y = 0 + 16 + 10 * ROW
      expect(writes).toHaveLength(1)
      expect(Math.abs(column.scrollTop - (y - (2500 + 16 + 24) + 2500))).toBeLessThan(2)
      expect([...writes, ...seen]).not.toContain(0)
    })

    test('a place put back: its row at the top, in one move', () => {
      const { column, go } = mount()
      go('f5.tex', { file: 'f5.tex', nonce: 1, at: offset(30), start: true })
      expect(writes).toHaveLength(1)
      expect(Math.abs(column.scrollTop - (5000 + 30 * ROW))).toBeLessThan(2)
    })

    test('a file opened with no place in it: its top, which is where it was asked to go', () => {
      const { column, go } = mount()
      go('f5.tex', { file: 'f5.tex', nonce: 1 })
      expect(writes).toEqual([5000])
      expect(column.scrollTop).toBe(5000)
    })
  })

  test('inSight', () => {
    const el = (props: Record<string, number>) => props as unknown as HTMLElement
    expect(inSight(el({ clientHeight: 1000, scrollTop: 2500 }), el({ offsetTop: 3000, offsetHeight: 1000 }))).toBe(true)
    expect(inSight(el({ clientHeight: 1000, scrollTop: 2500 }), el({ offsetTop: 1000, offsetHeight: 1000 }))).toBe(false)
    expect(inSight(el({ clientHeight: 1000, scrollTop: 2500 }), el({ offsetTop: 3500, offsetHeight: 1000 }))).toBe(false)
    /* Not laid out: nothing to scroll. */
    expect(inSight(el({ clientHeight: 0, scrollTop: 0 }), el({ offsetTop: 3000, offsetHeight: 1000 }))).toBe(true)
  })
})

/* ---- The page: every render sampled, through everything that can happen ----- */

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

/** Every render of the editor: the text at its caret (where it is, by what it is next to: text landing above moves the offset, not the place), and how far it was scrolled. */
let samples: Spot[] = []
interface Spot { at: string; span: number; scroll: number }
/** Every place the page asked the editor to go, by nonce. */
let jumps = new Map<number, { from: number; to: number; keep?: boolean }>()
/** Every time the page asked the PDF to turn. */
let turns = new Set<number>()
/** Every scroll made by script, anywhere on the page. */
let scrolled: string[] = []
let undoScrolls: (() => void)[] = []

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
  if (props.jump && !jumps.has(props.jump.nonce)) jumps.set(props.jump.nonce, { from: props.jump.from, to: props.jump.to, keep: props.jump.keep })
  return <SourceEditor {...props} />
}
const Stub = (props: PreviewProps) => {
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
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`http://127.0.0.1:7870/app?project=${encodeURIComponent(project)}&epic=${EPIC}`)
  document.dispatchEvent = (event: Event) => (event.type === 'selectionchange' ? true : EventTarget.prototype.dispatchEvent.call(document, event))
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://127.0.0.1:7870')
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null
    const method = (init?.method ?? 'GET').toUpperCase()
    if (url.pathname === '/api/build') return new Response(JSON.stringify({ ok: true, build: { engine: null, engines: [], how: '', running: false, last: null, pdf: null } }), { headers: { 'content-type': 'application/json' } })
    const reply = answerAt(method, url.pathname, url.searchParams, body, TICKET)
    return new Response(JSON.stringify(reply?.body ?? { ok: false }), { status: reply?.status ?? 404, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  /* A scroll made by script anywhere: what moves a view, whatever moves it. */
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>
  for (const name of ['scrollBy', 'scrollTo', 'scrollIntoView'] as const) {
    const was = proto[name]
    proto[name] = function (this: HTMLElement, ...args: unknown[]) {
      scrolled.push(`${name} ${this.className}`)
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
/** The person is reading somewhere: a caret placed by them, in the second section, and the editor left. */
const reading = async () => {
  const at = SOURCE.indexOf('Another claim') + 3
  act(() => { view().dispatch({ selection: { anchor: at } }) })
  act(() => { view().contentDOM.blur() })
  await wait(60)
  samples = []
  jumps = new Map()
  turns = new Set()
  scrolled = []
  return spotOf(view())
}
/** What every render saw, and what the page asked for: none of it may have left where the person was. */
const stayed = (at: Spot) => {
  /* And once more as it ended, for what drew nothing at all. */
  sample()
  expect(samples.filter((one) => one.at !== at.at || one.span !== at.span || one.scroll !== at.scroll)).toEqual([])
  expect([...jumps.values()]).toEqual([])
  expect([...turns]).toEqual([])
  expect(scrolled).toEqual([])
}

describe('the view stays where the person is', () => {
  /* Each thing that can happen to the page with nobody asking to go anywhere. */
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
    ['a reason given later, under Declined', 'changes', async () => {
      const a = propose('a tpyo in', 'a typo in')
      await hear()
      click($(`[data-change-decline="${a.id}"]`))
      click($('[data-change-decline-submit]'))
      await waitFor(() => expect($('[data-changes-filter="declined"]')).not.toBeNull())
      click($('[data-changes-filter="declined"]'))
      await waitFor(() => expect($('[data-declined-edit]')).not.toBeNull())
      click($('[data-declined-edit]'))
      await waitFor(() => expect($('[data-declined-why]')).not.toBeNull())
      fireEvent.change($('[data-declined-why]')!, { target: { value: 'Not this.' } })
      click($('[data-declined-save]'))
      await waitFor(() => expect($('[data-declined-reason]')?.textContent).toContain('Not this.'))
      await wait(120)
      click($('[data-changes-filter="all"]'))
      await wait(60)
    }],
    ['an agent’s edit landing on the disk, with the source in front', 'source', async () => {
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
      await waitFor(() => expect($('.cm-content [data-sugg-tag]')).not.toBeNull())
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
      await waitFor(() => expect($('.cm-content [data-sugg-tag]')).not.toBeNull())
      await wait(60)
      samples = []
      tool('withdraw_edit', { id: a.id, token: a.token })
      await hear()
      await waitFor(() => expect($('.cm-content [data-sugg-tag]')).toBeNull())
      await wait(120)
    }],
    ['switching to the list and back, and its filters', 'source', async () => {
      propose('The thrid', 'The third')
      await hear()
      press('pane', 'changes')
      await wait(60)
      for (const name of ['declined', 'all']) {
        const filter = $(`[data-changes-filter="${name}"]`)
        if (filter) click(filter)
        await wait(30)
      }
      press('pane', 'source')
      await wait(60)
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

describe('accepting or declining in the source, next change in it', () => {
  /* The first and the second are a line apart: the next is in sight of the one just answered. */
  const two = () => [propose('a tpyo in', 'a typo in'), propose('The frist', 'The first')]

  for (const how of ['accept', 'reject'] as const) {
    test(`${how}: the caret goes from the one answered to the next and nowhere else, in one jump; the PDF is not turned to the one answered`, async () => {
      const [a, b] = two()
      await open('source')
      await waitFor(() => expect(document.querySelectorAll('.cm-content [data-sugg-tag]')).toHaveLength(2))
      const at = await reading()
      click($(`.cm-content [data-sugg-tag="${a!.id}"] [data-sugg-answer="${how}"]`))
      if (how === 'reject') click($('[data-sugg-decline-submit]'))
      await waitFor(() => expect(document.querySelectorAll('.cm-content [data-sugg-tag]')).toHaveLength(1))
      if (how === 'accept') await waitFor(() => expect(view().state.doc.toString()).toContain('a typo in'))
      await wait(200)
      /* One place asked for: the next change. Not the one just accepted (where its text landed), not the file's top. */
      const text = view().state.doc.toString()
      const next = text.indexOf('The frist')
      const asked = [...jumps.values()]
      expect(asked).toHaveLength(1)
      expect(asked[0]!.from).toBeGreaterThanOrEqual(next)
      expect(asked[0]!.from).toBeLessThan(next + 'The frist'.length)
      expect(view().state.selection.main.from).toBe(asked[0]!.from)
      /* Every render: where the person was, then the next change. Nothing between. */
      const there = spotOf(view())
      expect(samples.filter((one) => one.at !== at.at && one.at !== there.at)).toEqual([])
      expect(samples.every((one) => one.scroll === at.scroll)).toBe(true)
      expect(scrolled).toEqual([])
      /* The one walked to is marked on the PDF, as Next always did; the one answered is not turned to as well. */
      expect(turns.size).toBeLessThanOrEqual(1)
      void b
    })
  }
})

describe('accepting a group in the source', () => {
  test('all its places are taken; the caret goes to the next change in one jump, and the view is not taken to any of the places that landed', async () => {
    const a = propose('a tpyo in', 'a typo in', { group: 'g' })
    propose('The secnd', 'The second', { group: 'g' })
    propose('The thrid', 'The third')
    await open('source')
    await waitFor(() => expect(document.querySelectorAll('.cm-content [data-sugg-tag]').length).toBeGreaterThan(0))
    const at = await reading()
    click($(`.cm-content [data-sugg-tag="${a.id}"] [data-sugg-answer="accept"]`))
    await waitFor(() => expect(view().state.doc.toString()).toContain('The second heading'))
    await wait(200)
    const text = view().state.doc.toString()
    expect(text).toContain('a typo in')
    const next = text.indexOf('The thrid')
    const asked = [...jumps.values()]
    expect(asked).toHaveLength(1)
    expect(asked[0]!.from).toBeGreaterThanOrEqual(next)
    expect(asked[0]!.from).toBeLessThan(next + 'The thrid'.length)
    const there = spotOf(view())
    expect(samples.filter((one) => one.at !== at.at && one.at !== there.at)).toEqual([])
    expect(scrolled).toEqual([])
  })
})
